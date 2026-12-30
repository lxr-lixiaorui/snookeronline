import { spawn } from 'child_process';
import { WebSocket } from 'ws';
import { PHYSICS, getStrokeSpdWithPower } from '../src/shared/constants.js';
import type { ServerMessage } from '../src/shared/protocol.js';
import { SnookerSimulator } from '../src/shared/rules/simulator.js';

const PORT = 3099;
const WS_URL = `ws://127.0.0.1:${PORT}/ws`;

class TestClient {
  public readonly ws: WebSocket;
  public readonly inbox: ServerMessage[] = [];
  private waiters: Array<{ pred: (m: ServerMessage) => boolean; resolve: (m: ServerMessage) => void; reject: (e: Error) => void }> = [];

  constructor(ws: WebSocket) {
    this.ws = ws;
    ws.on('message', (data) => {
      const msg = JSON.parse(String(data)) as ServerMessage;
      this.inbox.push(msg);
      for (let i = this.waiters.length - 1; i >= 0; i--) {
        const w = this.waiters[i];
        if (w.pred(msg)) {
          this.waiters.splice(i, 1);
          w.resolve(msg);
        }
      }
    });
  }

  public static async connect(): Promise<TestClient> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(WS_URL);
      ws.once('open', () => resolve(new TestClient(ws)));
      ws.once('error', reject);
    });
  }

  public send(obj: unknown): void {
    this.ws.send(JSON.stringify(obj));
  }

  public waitFor<T extends ServerMessage['type']>(
    type: T,
    timeoutMs = 15000,
    extraPred?: (m: Extract<ServerMessage, { type: T }>) => boolean
  ): Promise<Extract<ServerMessage, { type: T }>> {
    // Check already-received unread? No, check from fresh or matching call pattern
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Timeout waiting for message type "${type}"`));
      }, timeoutMs);
      this.waiters.push({
        pred: (m) => m.type === type && (!extraPred || extraPred(m as Extract<ServerMessage, { type: T }>)),
        resolve: (m) => {
          clearTimeout(timer);
          resolve(m as Extract<ServerMessage, { type: T }>);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
    });
  }

  public close(): void {
    this.ws.close();
  }
}

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    throw new Error(`ASSERTION FAILED: ${msg}`);
  }
}

async function waitForHealth(): Promise<void> {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/health`);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Server did not start in time');
}

async function run(): Promise<void> {
  console.log('Starting authoritative multiplayer server on port', PORT, '...');
  const proc = spawn(process.execPath, ['dist-server/server/index.js'], {
    env: { ...process.env, PORT: String(PORT) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stdout?.on('data', (d) => process.stdout.write('  [srv] ' + d));
  proc.stderr?.on('data', (d) => process.stderr.write('  [srv-err] ' + d));

  try {
    await waitForHealth();
    console.log('1) Server healthy!');

    const c1 = await TestClient.connect();
    const c2 = await TestClient.connect();

    // Ping check
    const pWait = c1.waitFor('pong');
    c1.send({ type: 'ping', t: 1234 });
    const pong = await pWait;
    assert(pong.t === 1234, 'Pong timestamp echoed');
    console.log('2) Ping/Pong OK');

    // Create room
    const r1JoinedP = c1.waitFor('room_joined');
    c1.send({ type: 'create_room', displayName: 'Alice' });
    const r1Joined = await r1JoinedP;
    const code = r1Joined.room.code;
    assert(code.length === 4, `Room code should be 4 chars, got ${code}`);
    assert(r1Joined.yourSlot === 0, 'Creator gets slot 0');
    console.log(`3) Room created: ${code}`);

    // Verify open room listing via BOTH HTTP GET /rooms and WS list_rooms (hostName & 1/2 count!)
    const httpRoomsRes = await fetch(`http://127.0.0.1:${PORT}/rooms`);
    const httpRooms = (await httpRoomsRes.json()) as { rooms: Array<{ code: string; playerCount: number; maxPlayers: number; hostName: string; status: string }> };
    const foundHttp = httpRooms.rooms.find((r) => r.code === code);
    assert(!!foundHttp && foundHttp.playerCount === 1 && foundHttp.maxPlayers === 2 && foundHttp.hostName === 'Alice' && foundHttp.status === 'waiting', 'HTTP /rooms lists waiting room with host & 1/2 count');

    const wsListP = c2.waitFor('room_list');
    c2.send({ type: 'list_rooms' });
    const wsList = await wsListP;
    const foundWs = wsList.rooms.find((r) => r.code === code);
    assert(!!foundWs && foundWs.playerCount === 1 && foundWs.hostName === 'Alice', 'WS list_rooms matches waiting room');
    console.log(`   Room list OK: ${foundWs!.code} host=${foundWs!.hostName} (${foundWs!.playerCount}/${foundWs!.maxPlayers}) ${foundWs!.status}`);

    // Join room -> triggers game_start for both
    const gs1P = c1.waitFor('game_start');
    const gs2P = c2.waitFor('game_start');
    const r2JoinedP = c2.waitFor('room_joined');
    c2.send({ type: 'join_room', code, displayName: 'Bob' });
    const [r2Joined, gs1, gs2] = await Promise.all([r2JoinedP, gs1P, gs2P]);
    assert(r2Joined.yourSlot === 1, 'Joiner gets slot 1');
    assert(gs1.gContext.playerIndex === gs2.gContext.playerIndex, 'Both clients agree on starting player');
    assert(gs1.world.balls.length === gs2.world.balls.length, 'Initial snapshots match');
    console.log(`4) Both joined & game_start synced! Breaker slot=${gs1.gContext.playerIndex}`);

    const active = gs1.gContext.playerIndex === 0 ? c1 : c2;
    const waiting = gs1.gContext.playerIndex === 0 ? c2 : c1;

    // Invalid turn rejection
    const errP = waiting.waitFor('error');
    waiting.send({ type: 'shoot', strokeVars: [-1.07, 0.90625, -0.145, 1, 0, 0, 20, 0.005] });
    const err = await errP;
    assert(err.code === 'INVALID_TURN', `Expected INVALID_TURN, got ${err.code}`);
    console.log('5) Out-of-turn shoot rejected cleanly');

    // Out-of-D respot rejection
    const badRespotP = active.waitFor('respot_result');
    active.send({ type: 'respot_cueball', x: 0.0, z: 0.0 });
    const badRespot = await badRespotP;
    assert(!badRespot.ok, 'Outside D respot must fail');
    console.log('6) Outside-D respot rejected cleanly');

    // Legal D respot accepted & broadcast to both
    const okR1P = c1.waitFor('respot_result');
    const okR2P = c2.waitFor('respot_result');
    active.send({ type: 'respot_cueball', x: -1.12, z: -0.12 });
    const [okR1, okR2] = await Promise.all([okR1P, okR2P]);
    assert(okR1.ok && okR2.ok, 'Legal D respot accepted for both');
    assert(okR1.gContext.inHand === 1, 'inHand downgraded 2->1 after placement');
    console.log('7) Legal D respot synced to both clients');

    // Live aim_update relay
    const oppAimP = waiting.waitFor('opponent_aim');
    active.send({
      type: 'aim_update',
      pose: {
        angleH: 0.1, angleV: 0, tipX: 0, tipY: 0, power: 0.5,
        isAiming: true, isCrouching: false, pullback: 0,
        camX: -1.8, camY: 1.1, camZ: -0.2, lookX: 0, lookY: 0.9, lookZ: 0,
      },
    });
    const oppAim = await oppAimP;
    assert(Math.abs(oppAim.pose.angleH - 0.1) < 1e-6, 'Opponent aim pose relayed');
    console.log('8) Live opponent_aim relay OK');

    // Fire shot (soft straight roll down table) -> await shot_fired + round_result on both
    const R = PHYSICS.ballRadius + 0.005;
    const stroke = [-1.12 - R, 0.88 + PHYSICS.ballRadius, -0.12, 1, 0, 0.03, getStrokeSpdWithPower(0.28), 0.005];
    const sf1P = c1.waitFor('shot_fired');
    const sf2P = c2.waitFor('shot_fired');
    const rr1P = c1.waitFor('round_result', 25000);
    const rr2P = c2.waitFor('round_result', 25000);
    const shotT0 = performance.now();
    const snaps: Array<Extract<ServerMessage, { type: 'sim_snapshot' }>> = [];
    const onSnap = (data: Buffer) => {
      const m = JSON.parse(String(data)) as ServerMessage;
      if (m.type === 'sim_snapshot' && m.shotSeq === 1) snaps.push(m);
    };
    c1.ws.on('message', onSnap);
    active.send({ type: 'shoot', strokeVars: stroke });
    const [sf1, sf2] = await Promise.all([sf1P, sf2P]);
    assert(sf1.shotSeq === sf2.shotSeq && sf1.shotSeq === 1, 'Both received shot_fired seq=1');
    const [rr1, rr2] = await Promise.all([rr1P, rr2P]);
    c1.ws.off('message', onSnap);
    const wallSec = (performance.now() - shotT0) / 1000;
    const lastSimSec = snaps.length > 0 ? snaps[snaps.length - 1].simTime : 0;
    assert(rr1.refResult.foulCode === rr2.refResult.foulCode, 'Foul codes match across clients');
    assert(rr1.refResult.score === rr2.refResult.score, 'Scores match across clients');
    assert(rr1.gContext.playerIndex === rr2.gContext.playerIndex, 'Next turn matches across clients');
    assert(rr1.world.balls.length === rr2.world.balls.length, 'Final settled snapshots match');

    // Verify deterministic trajectory match: local client stepping from (worldBefore, strokeVars) === server snapshots!
    const localSim = new SnookerSimulator();
    localSim.syncDefault();
    localSim.applySnapshot(sf1.worldBefore, true);
    localSim.stroke(new Float32Array(sf1.strokeVars));
    const startEvo = localSim.evolution;
    let maxMidErrMm = 0;
    for (const sn of snaps) {
      const targetSteps = sn.world.evolution - startEvo;
      while (localSim.evolution - startEvo < targetSteps) {
        localSim.world.internalStep();
      }
      // Compare cue ball XYZ position (first active ball floats after uid/active/acc/cd/v/...)
      const cueLocal = localSim.getBallAtIndex(0).position;
      const srvSim = new SnookerSimulator();
      srvSim.syncDefault();
      srvSim.applySnapshot(sn.world, true);
      const cueSrv = srvSim.getBallAtIndex(0).position;
      const errMm = cueLocal.distanceTo(cueSrv) * 1000;
      if (errMm > 0.001 && maxMidErrMm <= 0.001) {
        console.log(
          `  [diag] first mismatch at step=${targetSteps} simTime=${sn.simTime.toFixed(3)} ` +
          `local=(${cueLocal.x.toFixed(5)},${cueLocal.z.toFixed(5)}) srv=(${cueSrv.x.toFixed(5)},${cueSrv.z.toFixed(5)}) ` +
          `err=${errMm.toFixed(4)}mm`
        );
      }
      if (errMm > maxMidErrMm) maxMidErrMm = errMm;
    }
    const paceRatio = lastSimSec > 0 ? lastSimSec / wallSec : 1;
    assert(maxMidErrMm < 0.001, `Mid-shot determinism mismatch: ${maxMidErrMm} mm`);
    assert(paceRatio > 0.85 && paceRatio < 1.15, `Server sim pacing off: ${paceRatio.toFixed(2)}x real time (sim=${lastSimSec.toFixed(2)}s vs wall=${wallSec.toFixed(2)}s)`);
    console.log(
      `9) Authoritative shot & round_result synced! score=${rr1.refResult.score}, foul=${rr1.refResult.foulCode}, nextTurn=${rr1.gContext.playerIndex} | ` +
      `pace=${paceRatio.toFixed(2)}x (${lastSimSec.toFixed(2)}s/${wallSec.toFixed(2)}s), midSnap Δpos=${maxMidErrMm.toFixed(4)} mm`
    );

    // Concede -> rematch voting (1/2 waits, 2/2 restarts!)
    const conc1P = c1.waitFor('round_result');
    const conc2P = c2.waitFor('round_result');
    c1.send({ type: 'concede' });
    const [conc1, conc2] = await Promise.all([conc1P, conc2P]);
    assert(conc1.concededBy === 0 && conc2.concededBy === 0, 'Concede synced to both');
    console.log('10) Concede frame synced');

    const rem1P = c1.waitFor('rematch_state');
    c1.send({ type: 'request_rematch' });
    const rem1 = await rem1P;
    assert(rem1.requestedBy.length === 1 && rem1.requestedBy[0] === 0, '1/2 rematch vote tracked');
    const rs1P = c1.waitFor('game_start');
    const rs2P = c2.waitFor('game_start');
    c2.send({ type: 'request_rematch' });
    await Promise.all([rs1P, rs2P]);
    console.log('11) 2/2 rematch started fresh frame!');

    c1.close();
    c2.close();
    await new Promise((r) => setTimeout(r, 250));

    // Verify 30-min persistent room survival: both closed -> room stays in /rooms & token reconnects!
    const afterCloseRoomsRes = await fetch(`http://127.0.0.1:${PORT}/rooms`);
    const afterCloseRooms = (await afterCloseRoomsRes.json()) as { rooms: Array<{ code: string }> };
    assert(afterCloseRooms.rooms.some((r) => r.code === code), 'Room persists after both players disconnect');

    // Verify /CODE SPA route fallback serves index.html
    const spaRes = await fetch(`http://127.0.0.1:${PORT}/${code}`);
    assert(spaRes.ok && (await spaRes.text()).includes('game-view'), '/CODE serves SPA index.html');

    // Reconnect Alice using her saved token -> resumes match!
    const c1Re = await TestClient.connect();
    const reJoinP = c1Re.waitFor('room_joined');
    const reGsP = c1Re.waitFor('game_start');
    c1Re.send({ type: 'reconnect', code, token: r1Joined.reconnectToken });
    const [reJoin, reGs] = await Promise.all([reJoinP, reGsP]);
    assert(reJoin.yourSlot === 0 && reGs.room.code === code, 'Reconnected right back into persistent room');
    c1Re.send({ type: 'leave_room' });
    c1Re.close();
    console.log('12) Persistent room + /CODE route + reconnect verified!');

    // Quick match test
    const q1 = await TestClient.connect();
    const q2 = await TestClient.connect();
    const qWaitP = q1.waitFor('quick_match_waiting');
    q1.send({ type: 'quick_match', displayName: 'Q1' });
    await qWaitP;
    const qgs1P = q1.waitFor('game_start');
    const qgs2P = q2.waitFor('game_start');
    q2.send({ type: 'quick_match', displayName: 'Q2' });
    await Promise.all([qgs1P, qgs2P]);
    console.log('13) Quick Match auto-paired & started!');
    q1.close();
    q2.close();

    console.log('\nALL 13 MULTIPLAYER E2E CHECKS PASSED!');
  } finally {
    proc.kill();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
