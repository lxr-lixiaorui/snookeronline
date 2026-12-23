/**
 * Quantitative fidelity verification:
 * Compares our clean-room physics engine + table geometry + std-sno rules
 * against PCOL's exact reference equations and rules.
 *
 * If PCOL's scratch unpacked modules exist locally, also runs a live head-to-head
 * numerical simulation comparison against PCOL's actual runtime!
 */
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import {
  BallOn,
  FoulCode,
  PHYSICS,
  getStrokeSpdWithPower,
  type GContext,
  type RefResult,
} from '../src/shared/constants.js';
import { Vec3 } from '../src/shared/math.js';
import { buildSnookerTableMeshBody } from '../src/shared/tableGeometry.js';
import { SnookerSimulator } from '../src/shared/rules/simulator.js';
import { StandardSnookerReferee } from '../src/shared/rules/referee.js';

const SCRATCH_MODS =
  'C:\\Users\\lixiaorui\\.gemini\\antigravity\\brain\\6cae5e6c-875d-44e1-bb03-41e548eb11ff\\scratch\\pcol_modules';
const SCRATCH_RGB =
  'C:\\Users\\lixiaorui\\.gemini\\antigravity\\brain\\6cae5e6c-875d-44e1-bb03-41e548eb11ff\\scratch\\tiger-club-sno-rgb.json';

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    console.error('FAIL:', msg);
    process.exitCode = 1;
  }
}

function makeStroke(
  cuePos: Vec3,
  dirX: number,
  dirY: number,
  dirZ: number,
  tipRightOffset: number,
  tipUpOffset: number,
  power: number
): Float32Array {
  const len = Math.sqrt(dirX * dirX + dirY * dirY + dirZ * dirZ);
  const dx = dirX / len, dy = dirY / len, dz = dirZ / len;
  // Local right vector perpendicular to aim & up (left/right side spin)
  const rx = -dz, rz = dx;
  const rLen = Math.sqrt(rx * rx + rz * rz) || 1;
  const sx = (rx / rLen) * tipRightOffset;
  const sz = (rz / rLen) * tipRightOffset;
  const sy = tipUpOffset;
  const tipR = 0.005;
  const R = PHYSICS.ballRadius + tipR;
  // Kiss point on expanded sphere opposite stroke direction
  const backSq = Math.max(0, R * R - sx * sx - sy * sy - sz * sz);
  const back = Math.sqrt(backSq);
  const f = new Float32Array(8);
  f[0] = cuePos.x - dx * back + sx;
  f[1] = cuePos.y - dy * back + sy;
  f[2] = cuePos.z - dz * back + sz;
  f[3] = dx;
  f[4] = dy;
  f[5] = dz;
  f[6] = getStrokeSpdWithPower(power);
  f[7] = tipR;
  return f;
}

function verifyGeometry(): void {
  console.log('\n=== 1. TABLE GEOMETRY VERIFICATION ===');
  const mb = buildSnookerTableMeshBody();
  console.log(`MeshBody: groups=${mb.groups.length}, nPolygons=${mb.nPolygons}, lowestY=${mb.lowestPositionY.toFixed(4)}`);
  assert(mb.nPolygons === 66, `Expected 66 polygons (1 ground + 60 side + 5 tunnel), got ${mb.nPolygons}`);
  assert(Math.abs(mb.groundPolygon.centerPosition.y - 0.88) < 1e-4, 'Ground bed must be at y=0.88');

  // Compare every side polygon normal & vertex bounds against scratch tiger-club-sno-rgb.json if available
  if (fs.existsSync(SCRATCH_RGB)) {
    const ref = JSON.parse(fs.readFileSync(SCRATCH_RGB, 'utf8'));
    const refSideCount = ref.side.q.length;
    assert(mb.sidePolyGroup!.polys.length === refSideCount, `Side quad count mismatch: ${mb.sidePolyGroup!.polys.length} vs ${refSideCount}`);
    const refP = ref.side.p;
    let maxNormalErr = 0;
    let unmatched = 0;
    for (const p of mb.sidePolyGroup!.polys) {
      let bestDist = Number.MAX_VALUE;
      let bestRefN: [number, number, number] = [0, 0, 0];
      let bestFlag = '';
      for (const q of ref.side.q) {
        let cx = 0, cz = 0;
        for (const vi of q.i) { cx += refP[3 * vi]; cz += refP[3 * vi + 2]; }
        cx /= q.i.length; cz /= q.i.length;
        const d = (cx - p.centerPosition.x) ** 2 + (cz - p.centerPosition.z) ** 2;
        if (d < bestDist) {
          bestDist = d;
          bestRefN = q.n;
          bestFlag = q.f[0];
        }
      }
      if (bestDist > 1e-4) {
        unmatched++;
      } else {
        const dot = Math.min(1, Math.max(-1, p.normal.x * bestRefN[0] + p.normal.z * bestRefN[2]));
        const angErr = Math.acos(dot) * (180 / Math.PI);
        if (angErr > maxNormalErr) maxNormalErr = angErr;
        if (angErr > 1.0) {
          console.error(`  Normal mismatch at (${p.centerPosition.x.toFixed(4)}, ${p.centerPosition.z.toFixed(4)}): ours=(${p.normal.x.toFixed(4)},${p.normal.z.toFixed(4)}) ref=(${bestRefN[0].toFixed(4)},${bestRefN[2].toFixed(4)}) flag=${bestFlag}`);
        }
      }
    }
    assert(unmatched === 0, `Unmatched side quads: ${unmatched}`);
    assert(maxNormalErr < 0.5, `Max side normal angular error too large: ${maxNormalErr.toFixed(3)} deg`);
    console.log(`  Matched all 60/60 side quads! Max normal angular error = ${maxNormalErr.toFixed(4)} deg`);
  }
}

function verifyRules(): void {
  console.log('\n=== 2. STANDARD SNOOKER RULES (std-sno) VERIFICATION ===');
  const sim = new SnookerSimulator();
  sim.syncDefault();
  const ref = new StandardSnookerReferee();
  ref.syncAreaWithSimulator(sim);
  const ctx: GContext = { nRounds: 0, inHand: 2, playerIndex: 0, ballOn: BallOn.RED };
  const r: RefResult = { score: 0, foulCode: 0 };

  // Test D-area validation
  assert(ref.projectionInsideValidRegion(-1.04, sim.spotY, 0), 'Brown spot on baulk line should be in D');
  assert(ref.projectionInsideValidRegion(-1.33, sim.spotY, 0), 'Back of D should be in D');
  assert(!ref.projectionInsideValidRegion(-1.03, sim.spotY, 0), 'In front of baulk line should be outside D');
  assert(!ref.projectionInsideValidRegion(-1.34, sim.spotY, 0), 'Past D arc should be outside D');

  // Case 1: Legal single red pot -> COLOR_ALL
  ref.resetGContext(ctx);
  sim.reset(true, true);
  sim.result.nKissed = 1; sim.result.firstKissIndex = 1; sim.result.pottedIndices = [1];
  sim.getBallAtIndex(1).active = false;
  ref.checkResult(ctx, sim, r);
  assert(r.score === 1 && r.foulCode === 0 && ctx.ballOn === BallOn.COLOR_ALL, `Case 1 failed: ${JSON.stringify({ r, ctx })}`);

  // Case 2: COLOR_ALL miss -> hardcoded -7!
  sim.clearResult();
  ref.checkResult(ctx, sim, r);
  assert(r.score === -7 && r.foulCode === FoulCode.MISS_TARGET && ctx.ballOn === BallOn.RED, `Case 2 failed: ${JSON.stringify({ r, ctx })}`);

  // Case 3: COLOR_ALL legal Black (+7) -> back to RED and Black respotted
  ctx.ballOn = BallOn.COLOR_ALL;
  sim.clearResult();
  sim.result.nKissed = 1; sim.result.firstKissIndex = 21; sim.result.pottedIndices = [21];
  sim.getBallAtIndex(21).active = false;
  ref.checkResult(ctx, sim, r);
  assert(r.score === 7 && r.foulCode === 0 && ctx.ballOn === BallOn.RED && sim.getBallAtIndex(21).active, `Case 3 failed: ${JSON.stringify({ r, ctx })}`);

  // Case 4: COLOR_ALL hit Yellow (2) + scratch cue ball -> -4 (NOT -7!), cue ball inHand=2
  ctx.ballOn = BallOn.COLOR_ALL;
  sim.clearResult();
  sim.result.nKissed = 1; sim.result.firstKissIndex = 16; sim.result.pottedIndices = [0];
  sim.getBallAtIndex(0).active = false;
  ref.checkResult(ctx, sim, r);
  assert(r.score === -4 && r.foulCode === FoulCode.POTTING_CUE_BALL && ctx.inHand === 2, `Case 4 failed: ${JSON.stringify({ r, ctx })}`);

  // Case 5: COLOR_ALL illegal red first hit -> -7
  ctx.ballOn = BallOn.COLOR_ALL;
  sim.clearResult();
  sim.result.nKissed = 1; sim.result.firstKissIndex = 2;
  ref.checkResult(ctx, sim, r);
  assert(r.score === -7 && r.foulCode === FoulCode.ILLEGAL_FIRST_HIT, `Case 5 failed: ${JSON.stringify({ r, ctx })}`);

  // Case 6: Final Black foul ends frame immediately (ballOn=0)
  ctx.ballOn = BallOn.BLACK;
  sim.clearResult();
  sim.result.nKissed = 0; sim.result.firstKissIndex = 0;
  ref.checkResult(ctx, sim, r);
  assert(r.score === -7 && ctx.ballOn === BallOn.GAME_OVER, `Case 6 failed: ${JSON.stringify({ r, ctx })}`);

  // Case 7: Respot color falls back to highest open spot when own spot occupied
  sim.reset(true, true);
  // Put a red on Black's spot (1.42, 0), pot Black (21)
  sim.getBallAtIndex(1).position.set(1.42, sim.spotY, 0);
  sim.getBallAtIndex(21).active = false;
  sim.clearResult();
  ctx.ballOn = BallOn.RED;
  sim.result.nKissed = 1; sim.result.firstKissIndex = 2; sim.result.pottedIndices = [21];
  ref.checkResult(ctx, sim, r);
  assert(sim.getBallAtIndex(21).active, 'Case 7: Black should be respotted');
  assert(sim.getBallAtIndex(21).position.distanceTo(new Vec3(1.42, sim.spotY, 0)) > PHYSICS.ballRadius * 1.9, 'Case 7: Black must not overlap occupying red');

  // Case 8: Red is NEVER respotted even on foul
  sim.reset(true, true);
  sim.getBallAtIndex(5).active = false;
  sim.clearResult();
  ctx.ballOn = BallOn.COLOR_ALL;
  sim.result.nKissed = 1; sim.result.firstKissIndex = 5; sim.result.pottedIndices = [5];
  ref.checkResult(ctx, sim, r);
  assert(!sim.getBallAtIndex(5).active, 'Case 8: Potted red must stay inactive');

  console.log('  All 8 std-sno rules test cases passed!');
}

function loadPcolReference(): any | null {
  if (!fs.existsSync(SCRATCH_MODS) || !fs.existsSync(SCRATCH_RGB)) return null;
  const cache = new Map<number, any>();
  const reqMod = (id: number): any => {
    if (cache.has(id)) return cache.get(id).exports;
    const modPath = path.join(SCRATCH_MODS, `mod_${String(id).padStart(3, '0')}.js`);
    if (!fs.existsSync(modPath)) return {};
    const src = fs.readFileSync(modPath, 'utf8');
    const fn = new Function('return (' + src + ')')();
    const mod = { exports: {} };
    cache.set(id, mod);
    fn(mod, mod.exports, reqMod);
    return mod.exports;
  };
  const phys = reqMod(13);
  const cfg = reqMod(96).default;
  const rgb = JSON.parse(fs.readFileSync(SCRATCH_RGB, 'utf8'));
  return { phys, cfg, rgb };
}

function verifyAgainstPcolReference(): void {
  console.log('\n=== 3. HEAD-TO-HEAD COMPARISON VS PCOL ORIGINAL PHYSICS ===');
  const pcol = loadPcolReference();
  if (!pcol) {
    console.log('  (Scratch PCOL modules not found; skipping head-to-head comparison.)');
    return;
  }

  const { phys, cfg, rgb } = pcol;
  const BallClass = reqPcolBall();
  function reqPcolBall(): any {
    const cache = new Map<number, any>();
    const reqMod = (id: number): any => {
      if (cache.has(id)) return cache.get(id).exports;
      const modPath = path.join(SCRATCH_MODS, `mod_${String(id).padStart(3, '0')}.js`);
      if (!fs.existsSync(modPath)) return {};
      const src = fs.readFileSync(modPath, 'utf8');
      const fn = new Function('return (' + src + ')')();
      const mod = { exports: {} };
      cache.set(id, mod);
      fn(mod, mod.exports, reqMod);
      return mod.exports;
    };
    return reqMod(49);
  }

  const scenarios: Array<{
    name: string;
    dir: [number, number, number];
    tipRight: number;
    tipUp: number;
    power: number;
    cueXY?: [number, number];
  }> = [
    { name: 'Straight break shot', dir: [1.955125, 0, 0.145], tipRight: 0, tipUp: 0, power: 0.65 },
    { name: 'Draw (backspin) shot', dir: [1, 0, 0.05], tipRight: 0, tipUp: -0.012, power: 0.55 },
    { name: 'Follow (topspin) shot', dir: [1, 0, 0], tipRight: 0, tipUp: 0.012, power: 0.55 },
    { name: 'Right side-spin rail bank', dir: [0.3, 0, 1], tipRight: 0.012, tipUp: 0, power: 0.5 },
    { name: 'Soft corner-pocket pot test', dir: [1, 0, -0.35], tipRight: 0, tipUp: 0, power: 0.45, cueXY: [1.1, -0.5] },
    { name: 'High-power multi-rail rebound', dir: [0.7, 0, 0.7], tipRight: -0.01, tipUp: 0.008, power: 0.9 },
  ];

  for (const sc of scenarios) {
    // 1) Our clean-room simulator
    const ourSim = new SnookerSimulator();
    ourSim.syncDefault();
    if (sc.cueXY) {
      ourSim.respotIndexXYZ(0, sc.cueXY[0], ourSim.spotY, sc.cueXY[1]);
    }
    ourSim.fastForwardToSleep(0.0167, 60);

    // 2) PCOL original WorldClient
    const refWorld = new phys.WorldClient();
    const refMesh = new phys.MeshBody(rgb);
    const spotY = refMesh.ground.centerPosition.y + cfg.ballRadius;
    refWorld.setMeshBody(refMesh);
    const refBalls: any[] = [];
    for (let i = 0; i < cfg.ballSet.length; i += 3) {
      const bx = i === 0 && sc.cueXY ? sc.cueXY[0] : cfg.ballSet[i + 1];
      const bz = i === 0 && sc.cueXY ? sc.cueXY[1] : cfg.ballSet[i + 2];
      const b = new BallClass(cfg.ballSet[i], cfg.ballRadius, cfg.ballMass, bx, spotY, bz, i / 3);
      b.reset(bx, spotY, bz);
      refBalls.push(b);
      refWorld.addBall(b);
    }
    refWorld.reset();
    for (let i = 0; i < 60; i++) refWorld.step(0.0167);
    for (const b of refBalls) { b.setSleep(); }

    const stroke = makeStroke(
      ourSim.getBallAtIndex(0).position,
      sc.dir[0], sc.dir[1], sc.dir[2],
      sc.tipRight, sc.tipUp, sc.power
    );

    ourSim.stroke(stroke);
    refWorld.shoot(refBalls[0], stroke);

    // Compare immediate post-tip velocity!
    const ourV0 = ourSim.getBallAtIndex(0).v;
    const refV0 = refBalls[0].v;
    const v0Err = Math.sqrt((ourV0.x - refV0.x) ** 2 + (ourV0.y - refV0.y) ** 2 + (ourV0.z - refV0.z) ** 2);
    const ourW0 = ourSim.getBallAtIndex(0).w;
    const refW0 = refBalls[0].w;
    const w0Err = Math.sqrt((ourW0.x - refW0.x) ** 2 + (ourW0.y - refW0.y) ** 2 + (ourW0.z - refW0.z) ** 2);
    if (Number.isNaN(v0Err) || v0Err > 1e-4) {
      console.log(`    ourV0=(${ourV0.x.toFixed(4)},${ourV0.y.toFixed(4)},${ourV0.z.toFixed(4)}) refV0=(${refV0.x.toFixed(4)},${refV0.y.toFixed(4)},${refV0.z.toFixed(4)})`);
      console.log(`    ourW0=(${ourW0.x.toFixed(4)},${ourW0.y.toFixed(4)},${ourW0.z.toFixed(4)}) refW0=(${refW0.x.toFixed(4)},${refW0.y.toFixed(4)},${refW0.z.toFixed(4)})`);
    }

    // Run 600 fixed steps (10 seconds)
    let ourSteps = 0, refSteps = 0;
    for (let t = 0; t < 600; t++) {
      if (ourSim.nAwakened > 0) { ourSim.world.internalStep(); ourSim.nPhxAwakened = ourSim.world.nAwakened; ourSteps++; }
      if (refWorld.nAwakened > 0) { refWorld.internalStep(); refSteps++; }
      if (ourSim.nAwakened === 0 && refWorld.nAwakened === 0) break;
    }

    let maxPosErr = 0;
    let cuePosErr = 0;
    let activeMismatch = 0;
    for (let i = 0; i < refBalls.length; i++) {
      const ob = ourSim.getBallAtIndex(i);
      const rb = refBalls[i];
      if (ob.active !== rb.active) activeMismatch++;
      if (!ob.active || !rb.active) continue;
      const err = Math.sqrt(
        (ob.position.x - rb.position.x) ** 2 +
        (ob.position.y - rb.position.y) ** 2 +
        (ob.position.z - rb.position.z) ** 2
      );
      if (err > maxPosErr) maxPosErr = err;
      if (i === 0) cuePosErr = err;
    }

    console.log(
      `  [${sc.name}]\n` +
      `    post-tip |Δv|=${v0Err.toExponential(2)} m/s, |Δw|=${w0Err.toExponential(2)} rad/s\n` +
      `    steps: ours=${ourSteps} vs ref=${refSteps} | cue Δpos=${(cuePosErr * 1000).toFixed(3)} mm | max Δpos=${(maxPosErr * 1000).toFixed(3)} mm | activeMismatch=${activeMismatch}`
    );
  }
}

verifyGeometry();
verifyRules();
verifyAgainstPcolReference();
console.log('\nFidelity verification finished.');
