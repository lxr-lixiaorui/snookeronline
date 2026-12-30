import crypto from 'crypto';
import type { WebSocket } from 'ws';
import {
  BallOn,
  GameState,
  PHYSICS,
  PlayerType,
  STICK_SPECS,
  getStrokeSpdWithPower,
  type GContext,
  type PlayerSnapshot,
  type RefResult,
} from '../shared/constants.js';
import { Vec3 } from '../shared/math.js';
import { StandardSnookerReferee } from '../shared/rules/referee.js';
import { SnookerSimulator } from '../shared/rules/simulator.js';
import {
  sanitizeDisplayName,
  sanitizeRoomCode,
  type ClientMessage,
  type RoomInfo,
  type RoomStatus,
  type RoomSummary,
  type ServerMessage,
} from '../shared/protocol.js';

interface Seat {
  slot: 0 | 1;
  userId: string;
  displayName: string;
  token: string;
  ws: WebSocket | null;
  connected: boolean;
  ready: boolean;
  pts: number;
  penalty: number;
  brk: number;
  maxBrk: number;
  shootingCount: number;
  scoreCount: number;
  disconnectTimer: NodeJS.Timeout | null;
}

const ROOM_IDLE_TTL_MS = 30 * 60 * 1000; // Keep rooms alive 30 min after last activity / disconnect!
const SIM_TICK_MS = 16; // polling cadence; wall-clock accumulator guarantees exact 1.0x speed on Windows!
const SNAPSHOT_EVERY_N_TICKS = 6; // ~10Hz catchup keyframes during motion
const MAX_SIM_SECONDS = 35;

function genRoomCode(existing: Set<string>): string {
  // 4-char unambiguous uppercase alphanumeric code (32^4 = 1,048,576 combinations, no I/O/0/1)
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let tries = 0; tries < 200; tries++) {
    let code = '';
    for (let i = 0; i < 4; i++) {
      code += alphabet[crypto.randomInt(0, alphabet.length)];
    }
    if (!existing.has(code)) return code;
  }
  return String(Date.now()).slice(-4);
}

class MatchRoom {
  public readonly code: string;
  public readonly isQuickMatch: boolean;
  public status: RoomStatus = 'waiting';
  public seats: [Seat | null, Seat | null] = [null, null];

  private readonly sim = new SnookerSimulator();
  private readonly referee = new StandardSnookerReferee();
  private gState: number = GameState.NO_GAME;
  private gContext: GContext = { nRounds: 0, inHand: 2, playerIndex: 0, ballOn: BallOn.RED };
  private breakerCounter = 0;
  private shotSeq = 0;
  private simTimer: NodeJS.Timeout | null = null;
  private simTicks = 0;
  private rematchVotes = new Set<0 | 1>();
  private lastAimSend = [0, 0];
  private idleTimer: NodeJS.Timeout | null = null;
  public lastActivityAt = Date.now();
  private onEmpty: (code: string) => void;

  constructor(code: string, isQuickMatch: boolean, onEmpty: (code: string) => void) {
    this.code = code;
    this.isQuickMatch = isQuickMatch;
    this.onEmpty = onEmpty;
    this.sim.syncDefault();
    this.referee.syncAreaWithSimulator(this.sim);
    this.sim.onEvent((event, ballIndex) => {
      if (event === 'fk' || event === 'ppt' || event === 'ptd' || event === 'oob') {
        this.broadcast({
          type: 'sim_event',
          shotSeq: this.shotSeq,
          event,
          ballIndex,
        });
      }
    });
    this.touchActivity();
  }

  public touchActivity(): void {
    this.lastActivityAt = Date.now();
    this.resetIdleTimer();
  }

  private resetIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    this.idleTimer = setTimeout(() => {
      const anyConnected = this.seats.some((s) => s && s.connected);
      const idleMs = Date.now() - this.lastActivityAt;
      if (!anyConnected && idleMs >= ROOM_IDLE_TTL_MS - 100) {
        this.cleanup();
        this.onEmpty(this.code);
      } else {
        this.resetIdleTimer();
      }
    }, ROOM_IDLE_TTL_MS);
  }

  public addSeat(slot: 0 | 1, ws: WebSocket, displayName: string): Seat {
    const seat: Seat = {
      slot,
      userId: crypto.randomUUID(),
      displayName,
      token: crypto.randomBytes(16).toString('hex'),
      ws,
      connected: true,
      ready: true,
      pts: 0,
      penalty: 0,
      brk: 0,
      maxBrk: 0,
      shootingCount: 0,
      scoreCount: 0,
      disconnectTimer: null,
    };
    this.seats[slot] = seat;
    this.touchActivity();
    return seat;
  }

  public getInfo(): RoomInfo {
    const players: RoomInfo['players'] = [];
    for (const s of this.seats) {
      if (s) {
        players.push({
          slot: s.slot,
          displayName: s.displayName,
          ready: s.ready,
          connected: s.connected,
        });
      }
    }
    return {
      code: this.code,
      status: this.status,
      players,
      isQuickMatch: this.isQuickMatch,
    };
  }

  public getPlayerSnapshots(): [PlayerSnapshot, PlayerSnapshot] {
    const mk = (s: Seat | null, idx: number): PlayerSnapshot =>
      s
        ? {
            userId: s.userId,
            displayName: s.displayName,
            type: PlayerType.USER,
            pts: s.pts,
            penalty: s.penalty,
            brk: s.brk,
            maxBrk: s.maxBrk,
            shootingCount: s.shootingCount,
            scoreCount: s.scoreCount,
            accuracy: s.shootingCount === 0 ? 0 : s.scoreCount / s.shootingCount,
            connected: s.connected,
          }
        : {
            userId: 'empty_' + idx,
            displayName: 'WAITING...',
            type: PlayerType.REMOTE,
            pts: 0,
            penalty: 0,
            brk: 0,
            maxBrk: 0,
            shootingCount: 0,
            scoreCount: 0,
            accuracy: 0,
            connected: false,
          };
    return [mk(this.seats[0], 0), mk(this.seats[1], 1)];
  }

  public send(ws: WebSocket | null, msg: ServerMessage): void {
    if (ws && ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }

  public broadcast(msg: ServerMessage, exceptSlot?: 0 | 1): void {
    const payload = JSON.stringify(msg);
    for (const s of this.seats) {
      if (s && s.connected && s.ws && s.ws.readyState === s.ws.OPEN && s.slot !== exceptSlot) {
        s.ws.send(payload);
      }
    }
  }

  public startNewMatch(): void {
    this.stopSimTimer();
    this.rematchVotes.clear();
    this.status = 'playing';
    this.shotSeq = 0;

    for (const s of this.seats) {
      if (!s) continue;
      s.pts = 0;
      s.penalty = 0;
      s.brk = 0;
      s.maxBrk = 0;
      s.shootingCount = 0;
      s.scoreCount = 0;
    }

    this.gContext = {
      nRounds: 0,
      inHand: 2,
      playerIndex: this.breakerCounter++ % 2,
      ballOn: BallOn.RED,
    };
    this.referee.resetGContext(this.gContext);
    this.sim.reset(true, true);
    this.sim.fastForwardToSleep(0.1, 200);
    this.sim.save(true);
    this.gState = GameState.READY;

    this.broadcast({
      type: 'game_start',
      room: this.getInfo(),
      gContext: { ...this.gContext },
      players: this.getPlayerSnapshots(),
      world: this.sim.makeSnapshot(true),
    });
  }

  public handleRespot(slot: 0 | 1, x: number, z: number): void {
    const ws = this.seats[slot]?.ws ?? null;
    if (this.status !== 'playing' || this.gState !== GameState.READY || this.gContext.playerIndex !== slot) {
      this.send(ws, {
        type: 'respot_result',
        ok: false,
        reason: 'Not your turn',
        gContext: { ...this.gContext },
        world: this.sim.makeSnapshot(true),
      });
      return;
    }
    if (this.gContext.inHand <= 0 || !Number.isFinite(x) || !Number.isFinite(z)) {
      this.send(ws, {
        type: 'respot_result',
        ok: false,
        reason: 'Cue ball is not in hand',
        gContext: { ...this.gContext },
        world: this.sim.makeSnapshot(true),
      });
      return;
    }
    const y = this.sim.spotY;
    if (!this.referee.projectionInsideValidRegion(x, y, z)) {
      this.send(ws, {
        type: 'respot_result',
        ok: false,
        reason: 'Outside the D area',
        gContext: { ...this.gContext },
        world: this.sim.makeSnapshot(true),
      });
      return;
    }
    const pos = new Vec3(x, y, z);
    if (this.sim.touchBalls(0, pos)) {
      this.send(ws, {
        type: 'respot_result',
        ok: false,
        reason: 'Overlaps another ball',
        gContext: { ...this.gContext },
        world: this.sim.makeSnapshot(true),
      });
      return;
    }

    this.sim.respotIndexXYZ(0, x, y, z);
    this.sim.fastForwardToSleep(0.1, 20);
    if (this.gContext.inHand > 1) this.gContext.inHand = 1;
    this.sim.save(true);
    this.touchActivity();
    this.broadcast({
      type: 'respot_result',
      ok: true,
      gContext: { ...this.gContext },
      world: this.sim.makeSnapshot(true),
    });
  }

  public handleShoot(slot: 0 | 1, rawVars: number[]): void {
    const ws = this.seats[slot]?.ws ?? null;
    if (this.status !== 'playing' || this.gState !== GameState.READY || this.gContext.playerIndex !== slot) {
      this.send(ws, { type: 'error', code: 'INVALID_TURN', message: 'Not ready for your shot.' });
      return;
    }
    if (!Array.isArray(rawVars) || rawVars.length !== 8 || rawVars.some((n) => !Number.isFinite(n))) {
      this.send(ws, { type: 'error', code: 'INVALID_SHOT', message: 'Malformed stroke vector.' });
      return;
    }

    // Clamp into Float32Array to match PCOL's exact client precision
    const f32 = new Float32Array(8);
    const cue = this.sim.getBallAtIndex(0);
    const maxSpd = getStrokeSpdWithPower(1) * 1.05;
    let dx = rawVars[3], dy = rawVars[4], dz = rawVars[5];
    const dLen = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (dLen < 1e-5) {
      this.send(ws, { type: 'error', code: 'INVALID_SHOT', message: 'Zero stroke direction.' });
      return;
    }
    dx /= dLen; dy /= dLen; dz /= dLen;

    // Validate kiss point stays near cue ball surface
    const maxKissDist = this.sim.ballRadius + STICK_SPECS.tipRadius + 0.015;
    const kx = rawVars[0], ky = rawVars[1], kz = rawVars[2];
    const distFromCue = Math.sqrt(
      (kx - cue.position.x) ** 2 + (ky - cue.position.y) ** 2 + (kz - cue.position.z) ** 2
    );
    if (distFromCue > maxKissDist) {
      this.send(ws, { type: 'error', code: 'INVALID_SHOT', message: 'Invalid cue tip contact.' });
      return;
    }

    f32[0] = kx;
    f32[1] = ky;
    f32[2] = kz;
    f32[3] = dx;
    f32[4] = dy;
    f32[5] = dz;
    f32[6] = Math.max(0.5, Math.min(maxSpd, rawVars[6]));
    f32[7] = Math.max(0.002, Math.min(0.012, rawVars[7]));

    const seat = this.seats[slot];
    if (seat) seat.shootingCount++;
    this.touchActivity();

    this.gState = GameState.SIMULATING;
    this.shotSeq++;
    const worldBefore = this.sim.makeSnapshot(true);

    this.broadcast({
      type: 'shot_fired',
      shotSeq: this.shotSeq,
      playerIndex: slot,
      strokeVars: Array.from(f32),
      worldBefore,
      gContext: { ...this.gContext },
      players: this.getPlayerSnapshots(),
    });

    this.sim.stroke(f32);
    this.simTicks = 0;
    this.stopSimTimer();

    // Wall-clock accumulator guarantees exact 1.0x real-time physics even when Windows setInterval fires at ~31ms!
    const maxTicks = Math.ceil(MAX_SIM_SECONDS / PHYSICS.stepSize);
    let lastNow = performance.now();
    let accSec = 0;
    this.simTimer = setInterval(() => {
      const now = performance.now();
      const dt = Math.min(0.1, Math.max(0, (now - lastNow) / 1000));
      lastNow = now;
      accSec += dt;

      let steps = 0;
      while (accSec >= PHYSICS.stepSize && steps < 6) {
        accSec -= PHYSICS.stepSize;
        this.sim.world.internalStep();
        this.sim.nPhxAwakened = this.sim.world.nAwakened;
        this.simTicks++;
        steps++;

        const done = this.sim.nAwakened === 0 || this.simTicks >= maxTicks;
        if (done) {
          this.stopSimTimer();
          if (this.sim.nAwakened > 0) {
            this.sim.fastForwardToSleep(0.1, 40);
          }
          this.finishShot();
          return;
        }
        if (this.simTicks % SNAPSHOT_EVERY_N_TICKS === 0) {
          this.broadcast({
            type: 'sim_snapshot',
            shotSeq: this.shotSeq,
            world: this.sim.makeSnapshot(true),
            simTime: this.simTicks * PHYSICS.stepSize,
          });
        }
      }
    }, SIM_TICK_MS);
  }

  private finishShot(): void {
    const refRes: RefResult = { score: 0, foulCode: 0 };
    this.referee.checkResult(this.gContext, this.sim, refRes);
    const activeIdx = this.gContext.playerIndex;
    const seat = this.seats[activeIdx];
    this.gContext.nRounds++;

    if (refRes.score > 0) {
      if (seat) {
        seat.pts += refRes.score;
        seat.scoreCount++;
        seat.brk += refRes.score;
        if (seat.brk > seat.maxBrk) seat.maxBrk = seat.brk;
      }
    } else {
      if (seat) {
        seat.penalty += refRes.score;
        seat.brk = 0;
      }
      this.gContext.playerIndex = (activeIdx + 1) % 2;
    }

    this.sim.fastForwardToSleep(0.1, 100);
    this.sim.save(true);

    if (this.gContext.ballOn === BallOn.GAME_OVER) {
      this.status = 'ended';
      this.gState = GameState.NO_GAME;
    } else {
      this.gState = GameState.READY;
    }

    this.broadcast({
      type: 'round_result',
      shotSeq: this.shotSeq,
      refResult: refRes,
      gContext: { ...this.gContext },
      players: this.getPlayerSnapshots(),
      world: this.sim.makeSnapshot(true),
    });
  }

  public handleConcede(slot: 0 | 1): void {
    if (this.status !== 'playing') return;
    this.touchActivity();
    this.stopSimTimer();
    this.gContext.ballOn = BallOn.GAME_OVER;
    this.status = 'ended';
    this.gState = GameState.NO_GAME;
    this.broadcast({
      type: 'round_result',
      shotSeq: this.shotSeq,
      refResult: { score: 0, foulCode: 0 },
      gContext: { ...this.gContext },
      players: this.getPlayerSnapshots(),
      world: this.sim.makeSnapshot(true),
      concededBy: slot,
    });
  }

  public handleRematch(slot: 0 | 1): void {
    if (this.status !== 'ended') return;
    this.touchActivity();
    this.rematchVotes.add(slot);
    const votes = Array.from(this.rematchVotes);
    this.broadcast({ type: 'rematch_state', requestedBy: votes });
    if (this.seats[0]?.connected && this.seats[1]?.connected && this.rematchVotes.size === 2) {
      this.startNewMatch();
    }
  }

  public handleAimUpdate(slot: 0 | 1, msg: Extract<ClientMessage, { type: 'aim_update' }>): void {
    if (this.status !== 'playing' || this.gContext.playerIndex !== slot) return;
    const now = Date.now();
    if (now - this.lastAimSend[slot] < 45) return; // ~20Hz throttle
    this.lastAimSend[slot] = now;
    this.lastActivityAt = now;
    this.broadcast({ type: 'opponent_aim', fromSlot: slot, pose: msg.pose }, slot);
  }

  public handleSetName(slot: 0 | 1, rawName: string): void {
    const seat = this.seats[slot];
    if (!seat) return;
    this.touchActivity();
    seat.displayName = sanitizeDisplayName(rawName);
    this.broadcast({ type: 'room_updated', room: this.getInfo() });
  }

  public handleDisconnect(slot: 0 | 1): void {
    const seat = this.seats[slot];
    if (!seat) return;
    seat.connected = false;
    seat.ws = null;
    if (seat.disconnectTimer) {
      clearTimeout(seat.disconnectTimer);
      seat.disconnectTimer = null;
    }
    this.touchActivity();
    this.broadcast({ type: 'room_updated', room: this.getInfo() });

    const anyConnected = this.seats.some((s) => s && s.connected);
    if (!anyConnected) {
      // Keep the room alive for 30 min so both players can close their PCs & resume!
      return;
    }

    if (this.status === 'playing' || this.status === 'ended') {
      this.broadcast({
        type: 'opponent_disconnected',
        slot,
        graceSeconds: Math.round(ROOM_IDLE_TTL_MS / 1000),
      });
    }
  }

  public handleReconnect(token: string, ws: WebSocket): Seat | null {
    for (const s of this.seats) {
      if (s && s.token === token) {
        if (s.disconnectTimer) {
          clearTimeout(s.disconnectTimer);
          s.disconnectTimer = null;
        }
        s.ws = ws;
        s.connected = true;
        this.touchActivity();
        this.send(ws, {
          type: 'room_joined',
          room: this.getInfo(),
          yourSlot: s.slot,
          reconnectToken: s.token,
        });
        this.broadcast({ type: 'room_updated', room: this.getInfo() });
        this.broadcast({ type: 'opponent_reconnected', slot: s.slot }, s.slot);
        if (this.status === 'playing' || this.status === 'ended') {
          this.send(ws, {
            type: 'game_start',
            room: this.getInfo(),
            gContext: { ...this.gContext },
            players: this.getPlayerSnapshots(),
            world: this.sim.makeSnapshot(true),
          });
        }
        return s;
      }
    }
    return null;
  }

  public removeSeatImmediately(slot: 0 | 1): void {
    const seat = this.seats[slot];
    if (!seat) return;
    if (seat.disconnectTimer) clearTimeout(seat.disconnectTimer);
    if (this.status === 'playing') {
      this.handleConcede(slot);
    }
    this.seats[slot] = null;
    this.touchActivity();
    this.broadcast({ type: 'room_updated', room: this.getInfo() });
    if (!this.seats.some((s) => s !== null)) {
      this.cleanup();
      this.onEmpty(this.code);
    }
  }

  private stopSimTimer(): void {
    if (this.simTimer) {
      clearInterval(this.simTimer);
      this.simTimer = null;
    }
  }

  public cleanup(): void {
    this.stopSimTimer();
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    for (const s of this.seats) {
      if (s?.disconnectTimer) clearTimeout(s.disconnectTimer);
    }
  }
}

interface ConnState {
  ws: WebSocket;
  room: MatchRoom | null;
  slot: 0 | 1;
  displayName: string;
}

export class RoomManager {
  private readonly rooms = new Map<string, MatchRoom>();
  private readonly conns = new Map<WebSocket, ConnState>();
  private quickQueue: ConnState[] = [];

  public get activeRoomCount(): number {
    return this.rooms.size;
  }

  public get activeConnectionCount(): number {
    return this.conns.size;
  }

  public listRooms(): RoomSummary[] {
    const statusOrder: Record<RoomStatus, number> = { waiting: 0, playing: 1, ended: 2 };
    const out: RoomSummary[] = [];
    for (const r of this.rooms.values()) {
      const s0 = r.seats[0];
      const s1 = r.seats[1];
      const playerCount = (s0 ? 1 : 0) + (s1 ? 1 : 0);
      const hostName = s0?.displayName ?? s1?.displayName ?? 'PLAYER';
      out.push({
        code: r.code,
        status: r.status,
        playerCount,
        maxPlayers: 2,
        hostName,
        isQuickMatch: r.isQuickMatch,
      });
    }
    out.sort((a, b) => statusOrder[a.status] - statusOrder[b.status] || a.code.localeCompare(b.code));
    return out;
  }

  public attach(ws: WebSocket): void {
    const state: ConnState = { ws, room: null, slot: 0, displayName: 'PLAYER' };
    this.conns.set(ws, state);

    ws.on('message', (data) => {
      let msg: ClientMessage;
      try {
        msg = JSON.parse(String(data)) as ClientMessage;
      } catch {
        return;
      }
      this.onMessage(state, msg);
    });

    ws.on('close', () => {
      this.removeFromQuickQueue(state);
      if (state.room) {
        state.room.handleDisconnect(state.slot);
        state.room = null;
      }
      this.conns.delete(ws);
    });
  }

  private removeFromQuickQueue(state: ConnState): void {
    const idx = this.quickQueue.indexOf(state);
    if (idx >= 0) this.quickQueue.splice(idx, 1);
  }

  private leaveCurrentRoom(state: ConnState): void {
    this.removeFromQuickQueue(state);
    if (state.room) {
      state.room.removeSeatImmediately(state.slot);
      state.room = null;
    }
  }

  private createRoomInternal(isQuickMatch: boolean): MatchRoom {
    const code = genRoomCode(new Set(this.rooms.keys()));
    const room = new MatchRoom(code, isQuickMatch, (emptyCode) => {
      this.rooms.delete(emptyCode);
    });
    this.rooms.set(code, room);
    return room;
  }

  private send(ws: WebSocket, msg: ServerMessage): void {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
  }

  private onMessage(state: ConnState, msg: ClientMessage): void {
    switch (msg.type) {
      case 'ping':
        this.send(state.ws, { type: 'pong', t: msg.t });
        return;

      case 'list_rooms':
        this.send(state.ws, { type: 'room_list', rooms: this.listRooms() });
        return;

      case 'create_room': {
        this.leaveCurrentRoom(state);
        state.displayName = sanitizeDisplayName(msg.displayName);
        const room = this.createRoomInternal(false);
        const seat = room.addSeat(0, state.ws, state.displayName);
        state.room = room;
        state.slot = 0;
        this.send(state.ws, {
          type: 'room_joined',
          room: room.getInfo(),
          yourSlot: 0,
          reconnectToken: seat.token,
        });
        return;
      }

      case 'join_room': {
        this.leaveCurrentRoom(state);
        const code = sanitizeRoomCode(msg.code);
        const room = this.rooms.get(code);
        if (!room) {
          this.send(state.ws, { type: 'error', code: 'ROOM_NOT_FOUND', message: `Room "${code}" not found.` });
          return;
        }
        const openSlot = room.seats[0] === null ? 0 : room.seats[1] === null ? 1 : -1;
        if (openSlot === -1) {
          this.send(state.ws, { type: 'error', code: 'ROOM_FULL', message: `Room "${code}" is full.` });
          return;
        }
        state.displayName = sanitizeDisplayName(msg.displayName);
        const seat = room.addSeat(openSlot as 0 | 1, state.ws, state.displayName);
        state.room = room;
        state.slot = openSlot as 0 | 1;
        this.send(state.ws, {
          type: 'room_joined',
          room: room.getInfo(),
          yourSlot: state.slot,
          reconnectToken: seat.token,
        });
        room.broadcast({ type: 'room_updated', room: room.getInfo() }, state.slot);
        if (room.seats[0] && room.seats[1] && room.status === 'waiting') {
          room.startNewMatch();
        }
        return;
      }

      case 'quick_match': {
        this.leaveCurrentRoom(state);
        state.displayName = sanitizeDisplayName(msg.displayName);
        // Find an existing waiting Quick Match room with an actively connected player
        let openRoom: MatchRoom | null = null;
        for (const r of this.rooms.values()) {
          const hasConnected = r.seats.some((s) => s && s.connected);
          if (r.status === 'waiting' && r.isQuickMatch && hasConnected && (r.seats[0] === null || r.seats[1] === null)) {
            openRoom = r;
            break;
          }
        }
        if (openRoom) {
          const openSlot = (openRoom.seats[0] === null ? 0 : 1) as 0 | 1;
          const oppSeat = openRoom.seats[openSlot === 0 ? 1 : 0];
          const seat = openRoom.addSeat(openSlot, state.ws, state.displayName);
          state.room = openRoom;
          state.slot = openSlot;
          if (oppSeat?.ws) {
            this.send(oppSeat.ws, {
              type: 'room_joined',
              room: openRoom.getInfo(),
              yourSlot: oppSeat.slot,
              reconnectToken: oppSeat.token,
            });
          }
          this.send(state.ws, {
            type: 'room_joined',
            room: openRoom.getInfo(),
            yourSlot: openSlot,
            reconnectToken: seat.token,
          });
          openRoom.startNewMatch();
        } else {
          const room = this.createRoomInternal(true);
          const seat = room.addSeat(0, state.ws, state.displayName);
          state.room = room;
          state.slot = 0;
          this.send(state.ws, { type: 'quick_match_waiting' });
          void seat;
        }
        return;
      }

      case 'cancel_quick_match':
        this.leaveCurrentRoom(state);
        this.send(state.ws, { type: 'quick_match_cancelled' });
        return;

      case 'leave_room':
        this.leaveCurrentRoom(state);
        return;

      case 'reconnect': {
        const code = sanitizeRoomCode(msg.code);
        const room = this.rooms.get(code);
        if (!room) {
          this.send(state.ws, { type: 'error', code: 'ROOM_NOT_FOUND', message: 'Room expired.' });
          return;
        }
        const seat = room.handleReconnect(msg.token, state.ws);
        if (!seat) {
          this.send(state.ws, { type: 'error', code: 'INVALID_TOKEN', message: 'Reconnect failed.' });
          return;
        }
        state.room = room;
        state.slot = seat.slot;
        state.displayName = seat.displayName;
        return;
      }

      case 'set_name':
        if (state.room) state.room.handleSetName(state.slot, msg.displayName);
        return;

      case 'respot_cueball':
        if (state.room) state.room.handleRespot(state.slot, msg.x, msg.z);
        return;

      case 'shoot':
        if (state.room) state.room.handleShoot(state.slot, msg.strokeVars);
        return;

      case 'aim_update':
        if (state.room) state.room.handleAimUpdate(state.slot, msg);
        return;

      case 'concede':
        if (state.room) state.room.handleConcede(state.slot);
        return;

      case 'request_rematch':
        if (state.room) state.room.handleRematch(state.slot);
        return;
    }
  }
}
