import {
  BallOn,
  PHYSICS,
  STICK_SPECS,
  getStrokeSpdWithPower,
  type GContext,
  type RefResult,
} from '../src/shared/constants.js';
import { createAIById } from '../src/shared/ai.js';
import { StandardSnookerReferee } from '../src/shared/rules/referee.js';
import { SnookerSimulator } from '../src/shared/rules/simulator.js';

function makeStroke(sim: SnookerSimulator, dx: number, dz: number, power: number, fbSpin: number, angleV: number): Float32Array {
  const cue = sim.getBallAtIndex(0);
  const l = Math.hypot(dx, dz) || 1;
  const ndx = dx / l, ndz = dz / l;
  const cosV = Math.cos(angleV), sinV = Math.sin(angleV);
  const dirX = ndx * cosV, dirY = -sinV, dirZ = ndz * cosV;
  const off = fbSpin * STICK_SPECS.maxTipOffset;
  const ox = -ndx * sinV * off, oy = cosV * off, oz = -ndz * sinV * off;
  const tipR = STICK_SPECS.tipRadius;
  const R = PHYSICS.ballRadius + tipR;
  const back = Math.sqrt(Math.max(0, R * R - ox * ox - oy * oy - oz * oz));
  return new Float32Array([
    cue.position.x - dirX * back + ox,
    cue.position.y - dirY * back + oy,
    cue.position.z - dirZ * back + oz,
    dirX, dirY, dirZ,
    getStrokeSpdWithPower(power),
    tipR,
  ]);
}

function runBench(aiId: string, trials: number) {
  const sim = new SnookerSimulator();
  sim.syncDefault();
  const ref = new StandardSnookerReferee();
  ref.syncAreaWithSimulator(sim);
  const ai = createAIById(aiId);

  let pots = 0;
  let legalHits = 0;
  let fouls = 0;
  let scratches = 0;

  // Deterministic spread of realistic snooker pot setups (straight, cut, medium, long, middle pocket)
  const setups: Array<{ cue: [number, number]; red: [number, number] }> = [
    { cue: [1.0, 0.25], red: [1.45, 0.58] },    // corner medium cut
    { cue: [0.2, 0.0], red: [0.9, 0.45] },      // long-ish corner cut
    { cue: [-0.3, -0.3], red: [0.0, -0.62] },   // middle pocket cut
    { cue: [1.1, -0.4], red: [1.45, -0.65] },   // straight corner pot
    { cue: [-1.1, 0.15], red: [-1.45, 0.5] },   // baulk corner pot
    { cue: [0.3, 0.5], red: [0.0, 0.72] },      // middle pocket angled
    { cue: [-0.6, -0.1], red: [0.85, -0.42] },  // long table corner pot
    { cue: [0.5, 0.1], red: [1.35, -0.52] },    // cross-table corner pot
    { cue: [-0.15, 0.1], red: [0.02, 0.55] },   // near-straight middle pot
    { cue: [-1.2, -0.35], red: [-1.52, -0.65] },// short corner pot
  ];

  for (let i = 0; i < trials; i++) {
    const s = setups[i % setups.length];
    sim.reset(true, true);
    // Clear all reds except red#1 placed cleanly on target spot
    for (let bi = 2; bi <= 15; bi++) {
      sim.world.inactivateBall(sim.getBallAtIndex(bi));
    }
    sim.respotIndexXYZ(0, s.cue[0], sim.spotY, s.cue[1]);
    sim.respotIndexXYZ(1, s.red[0], sim.spotY, s.red[1]);
    sim.fastForwardToSleep(0.05, 20);

    const gCtx: GContext = { nRounds: 0, inHand: 0, playerIndex: 1, ballOn: BallOn.RED };
    ai.checkRestart();
    let decision = null;
    for (let p = 0; p < 5 && !decision; p++) {
      decision = ai.step(sim, gCtx);
    }
    if (!decision) { fouls++; continue; }

    sim.stroke(makeStroke(sim, decision.dx, decision.dz, decision.power, decision.fbSpin, decision.angleV));
    sim.fastForwardToSleep(0.0167, 600);
    const rr: RefResult = { score: 0, foulCode: 0 };
    ref.checkResult(gCtx, sim, rr);
    if (rr.score > 0) pots++;
    if (rr.foulCode === 0) legalHits++;
    else {
      fouls++;
      if (!sim.getBallAtIndex(0).active || sim.result.pottedIndices.includes(0)) scratches++;
    }
    if (aiId === 'ai3' && (rr.score <= 0 || rr.foulCode !== 0)) {
      console.log(
        `  [miss #${i}] setup=${i % setups.length} kind=${decision.kind} p=${decision.power.toFixed(3)} ` +
        `fb=${decision.fbSpin.toFixed(2)} av=${decision.angleV.toFixed(2)} ` +
        `score=${rr.score} foul=${rr.foulCode} potted=[${sim.result.pottedIndices.join(',')}] ` +
        `cueActive=${sim.getBallAtIndex(0).active} redPos=(${sim.getBallAtIndex(1).position.x.toFixed(3)},${sim.getBallAtIndex(1).position.z.toFixed(3)})`
      );
    }
  }

  console.log(
    `[${ai.profile.displayName} ${ai.profile.label.padEnd(6)}] trials=${trials} | ` +
    `POT=${pots}/${trials} (${((pots / trials) * 100).toFixed(0)}%) | ` +
    `LEGAL=${legalHits}/${trials} (${((legalHits / trials) * 100).toFixed(0)}%) | ` +
    `FOUL=${fouls} (scratch=${scratches})`
  );
}

function runSpecialScenarios(aiId: string) {
  const sim = new SnookerSimulator();
  sim.syncDefault();
  const ref = new StandardSnookerReferee();
  ref.syncAreaWithSimulator(sim);
  const ai = createAIById(aiId);

  // 1. Opening break (full 22-ball frame)
  sim.reset(true, true);
  sim.respotIndexXYZ(0, -1.04, sim.spotY, 0.18);
  sim.fastForwardToSleep(0.05, 10);
  const breakCtx: GContext = { nRounds: 0, inHand: 0, playerIndex: 1, ballOn: BallOn.RED };
  ai.checkRestart();
  let bd = null;
  for (let p = 0; p < 5 && !bd; p++) bd = ai.step(sim, breakCtx);
  if (bd) {
    sim.stroke(makeStroke(sim, bd.dx, bd.dz, bd.power, bd.fbSpin, bd.angleV));
    sim.fastForwardToSleep(0.0167, 800);
    const rr: RefResult = { score: 0, foulCode: 0 };
    ref.checkResult(breakCtx, sim, rr);
    console.log(
      `[BREAK ${aiId}] kind=${bd.kind} p=${bd.power.toFixed(2)} foul=${rr.foulCode} score=${rr.score} ` +
      `cueEnd=(${sim.getBallAtIndex(0).position.x.toFixed(2)},${sim.getBallAtIndex(0).position.z.toFixed(2)})`
    );
  }

  // 2. Snookered behind Brown (blue/pink/black? No, ball on = RED blocked directly by Brown)
  sim.reset(true, true);
  for (let bi = 2; bi <= 15; bi++) sim.world.inactivateBall(sim.getBallAtIndex(bi));
  sim.respotIndexXYZ(0, -1.35, sim.spotY, 0.0);     // cue in baulk
  sim.respotIndexXYZ(19, -1.05, sim.spotY, 0.0);    // Brown directly blocking straight line
  sim.respotIndexXYZ(1, 0.2, sim.spotY, 0.0);       // single Red behind Brown
  sim.fastForwardToSleep(0.05, 10);
  const snkCtx: GContext = { nRounds: 1, inHand: 0, playerIndex: 1, ballOn: BallOn.RED };
  ai.checkRestart();
  let sd = null;
  for (let p = 0; p < 5 && !sd; p++) sd = ai.step(sim, snkCtx);
  if (sd) {
    sim.stroke(makeStroke(sim, sd.dx, sd.dz, sd.power, sd.fbSpin, sd.angleV));
    sim.fastForwardToSleep(0.0167, 800);
    const rr: RefResult = { score: 0, foulCode: 0 };
    ref.checkResult(snkCtx, sim, rr);
    console.log(`[ESCAPE ${aiId}] kind=${sd.kind} p=${sd.power.toFixed(2)} foul=${rr.foulCode} score=${rr.score}`);
  }
}

console.log('=== UPGRADED SNOOKER AI BENCHMARK ===');
runBench('ai1', 20);
runBench('ai2', 20);
runBench('ai3', 20);
runSpecialScenarios('ai3');
