import {
  AI_PROFILES,
  PHYSICS,
  STICK_SPECS,
  getStrokeSpdWithPower,
  type AIProfile,
  type GContext,
} from './constants.js';
import { clamp } from './math.js';
import type { Ball } from './physics/body.js';
import type { BaseContactLike, SPContact, SSContact } from './physics/contacts.js';
import type { SnookerSimulator } from './rules/simulator.js';

export interface AIShotDecision {
  dx: number;
  dz: number;
  /** Exact calibrated power in [0..1] (NOT offset by +0.25!). */
  power: number;
  fbSpin: number;
  angleV: number;
  kind: 'pot' | 'break' | 'safety' | 'escape' | 'fallback';
}

interface AIPocket {
  x: number;
  z: number;
  /** Inward unit normal pointing from pocket back toward table center */
  inx: number;
  inz: number;
  isMiddle: boolean;
  /** Minimum cos(angle) between object-ball travel dir and pocket opening axis */
  minEntryDot: number;
}

/** Exact pocket entry target points tuned against the 60-quad tableGeometry.ts mouths. */
const AI_POCKETS: ReadonlyArray<AIPocket> = (() => {
  const s = 1 / Math.SQRT2;
  return [
    { x: -1.788, z: -0.888, inx: s, inz: s, isMiddle: false, minEntryDot: 0.42 },
    { x: -1.788, z: 0.888, inx: s, inz: -s, isMiddle: false, minEntryDot: 0.42 },
    { x: 0, z: -0.922, inx: 0, inz: 1, isMiddle: true, minEntryDot: 0.62 },
    { x: 0, z: 0.922, inx: 0, inz: -1, isMiddle: true, minEntryDot: 0.62 },
    { x: 1.788, z: -0.888, inx: -s, inz: s, isMiddle: false, minEntryDot: 0.42 },
    { x: 1.788, z: 0.888, inx: -s, inz: -s, isMiddle: false, minEntryDot: 0.42 },
  ];
})();

interface DifficultyTuning {
  /** Gaussian-like angular sigma (radians) */
  aimSigmaRad: number;
  /** Power noise fraction */
  powerNoise: number;
  /** Use physics predict() verification & throw-cancellation refinement */
  usePredictVerify: boolean;
  /** Use silent full-physics rollout to eliminate scratches & verify pots/escapes */
  useRolloutVerify: boolean;
  refineIters: number;
  maxCandidatesToVerify: number;
  maxRolloutsPerCandidate: number;
  /** Minimum cut cos(theta) attempted */
  minCutDot: number;
  /** Use follow/stun spin for positional play & in-off avoidance */
  usePositionSpin: boolean;
}

const TUNINGS: Readonly<Record<string, DifficultyTuning>> = {
  ai1: {
    aimSigmaRad: 0.024,
    powerNoise: 0.08,
    usePredictVerify: false,
    useRolloutVerify: false,
    refineIters: 0,
    maxCandidatesToVerify: 0,
    maxRolloutsPerCandidate: 0,
    minCutDot: 0.34,
    usePositionSpin: false,
  },
  ai2: {
    aimSigmaRad: 0.014,
    powerNoise: 0.04,
    usePredictVerify: true,
    useRolloutVerify: true,
    refineIters: 1,
    maxCandidatesToVerify: 6,
    maxRolloutsPerCandidate: 3,
    minCutDot: 0.24,
    usePositionSpin: false,
  },
  ai3: {
    aimSigmaRad: 0.0005,
    powerNoise: 0.008,
    usePredictVerify: true,
    useRolloutVerify: true,
    refineIters: 3,
    maxCandidatesToVerify: 16,
    maxRolloutsPerCandidate: 6,
    minCutDot: 0.16,
    usePositionSpin: true,
  },
};

function buildStrokeVars(
  cue: Ball,
  dx: number,
  dz: number,
  power: number,
  fbSpin: number,
  angleV: number
): Float32Array {
  const l = Math.hypot(dx, dz) || 1;
  const ndx = dx / l;
  const ndz = dz / l;
  const cosV = Math.cos(angleV);
  const sinV = Math.sin(angleV);
  const dirX = ndx * cosV;
  const dirY = -sinV;
  const dirZ = ndz * cosV;
  const tipOffset = fbSpin * STICK_SPECS.maxTipOffset;
  const upX = -ndx * sinV;
  const upY = cosV;
  const upZ = -ndz * sinV;
  const ox = upX * tipOffset;
  const oy = upY * tipOffset;
  const oz = upZ * tipOffset;
  const tipR = STICK_SPECS.tipRadius;
  const R = PHYSICS.ballRadius + tipR;
  const back = Math.sqrt(Math.max(0, R * R - ox * ox - oy * oy - oz * oz));
  const f = new Float32Array(8);
  f[0] = cue.position.x - dirX * back + ox;
  f[1] = cue.position.y - dirY * back + oy;
  f[2] = cue.position.z - dirZ * back + oz;
  f[3] = dirX;
  f[4] = dirY;
  f[5] = dirZ;
  f[6] = getStrokeSpdWithPower(clamp(power, 0.05, 1));
  f[7] = tipR;
  return f;
}

/**
 * Inverts PCOL's stroke power curve to hit a desired cue-ball initial speed v0 (m/s).
 * Exact inverse of TipContact central elastic-less transfer (m_tip=0.15, m_ball=1.5, e=0):
 *   v_ball = strokeSpd / 11 = 0.090909 * strokeSpd
 */
function solvePowerForCueSpeed(targetCueSpeed: number): number {
  const neededStrokeSpd = targetCueSpeed * 11.0;
  let lo = 0.05;
  let hi = 1.0;
  for (let i = 0; i < 14; i++) {
    const mid = 0.5 * (lo + hi);
    if (getStrokeSpdWithPower(mid) < neededStrokeSpd) lo = mid;
    else hi = mid;
  }
  return clamp(0.5 * (lo + hi), 0.1, 0.92);
}

/** Estimates cue launch power so object ball drops comfortably into pocket; adds draw drag margin when fbSpin < 0. */
function estimatePotPower(dAB: number, dBC: number, cutDot: number, fbSpin = 0): number {
  const decel = 0.72;
  const arrivalObjSpd = 0.58 + Math.min(0.75, 0.25 * dBC);
  const neededObjSpd = Math.sqrt(arrivalObjSpd * arrivalObjSpd + 2 * decel * dBC);
  const neededCueImpactSpd = neededObjSpd / Math.max(0.22, cutDot * 0.96);
  // Extra energy needed to carry backspin/stun across sliding felt friction without falling short!
  const spinDrag = fbSpin < 0 ? 1 + Math.abs(fbSpin) * 0.55 : 1.0;
  const neededCueLaunchSpd = Math.sqrt(neededCueImpactSpd * neededCueImpactSpd + 2 * decel * dAB * spinDrag) *
    (fbSpin < 0 ? 1 + Math.abs(fbSpin) * 0.28 : 1.0);
  return solvePowerForCueSpeed(neededCueLaunchSpd);
}

function segmentClear(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  balls: Ball[],
  ignoreA: Ball,
  ignoreB: Ball | null,
  clearance: number
): boolean {
  const vx = bx - ax;
  const vz = bz - az;
  const lenSq = vx * vx + vz * vz;
  if (lenSq < 1e-8) return true;
  const cSq = clearance * clearance;
  for (let i = 0; i < balls.length; i++) {
    const b = balls[i];
    if (!b.active || b === ignoreA || b === ignoreB) continue;
    const t = clamp(((b.position.x - ax) * vx + (b.position.z - az) * vz) / lenSq, 0, 1);
    const px = ax + vx * t;
    const pz = az + vz * t;
    const dx = b.position.x - px;
    const dz = b.position.z - pz;
    if (dx * dx + dz * dz < cSq) return false;
  }
  return true;
}

function approxNormal(): number {
  return (Math.random() + Math.random() + Math.random() - 1.5) * 1.15;
}

interface RolloutOutcome {
  firstKissNumber: number;
  targetPotted: boolean;
  cueScratched: boolean;
  illegalPot: boolean;
  cueEndX: number;
  cueEndZ: number;
}

/**
 * Runs a silent, side-effect-free physics rollout on the real table without firing
 * client audio listeners or mutating sim.result!
 */
function evaluateTrialShot(
  sim: SnookerSimulator,
  gCtx: GContext,
  cue: Ball,
  target: Ball | null,
  dx: number,
  dz: number,
  power: number,
  fbSpin: number,
  angleV: number,
  maxSteps = 220
): RolloutOutcome {
  const world = sim.world;
  const savedTouch = world.touchPresolveHandler;
  const savedOob = world.outOfBoundsHandler;
  const savedSnap = world.makeSerialData(true);
  const savedAwakened = sim.nPhxAwakened;

  let firstKissNumber = 0;
  let targetPotted = false;
  let cueScratched = false;
  let illegalPot = false;

  const sv = buildStrokeVars(cue, dx, dz, power, fbSpin, angleV);

  world.touchPresolveHandler = (c: BaseContactLike) => {
    if (c.isSS) {
      const ssc = c as SSContact;
      if (firstKissNumber === 0 && (ssc.bi.number === 0 || ssc.bj.number === 0)) {
        firstKissNumber = ssc.bi.number === 0 ? ssc.bj.number : ssc.bi.number;
      }
    } else {
      const spc = c as SPContact;
      if (spc.bj.end) {
        const b = spc.bi;
        world.inactivateBall(b);
        if (b.number === 0) cueScratched = true;
        else {
          if (target && b === target) targetPotted = true;
          if ((Math.pow(2, b.number) & gCtx.ballOn) === 0) illegalPot = true;
        }
      }
    }
  };
  world.outOfBoundsHandler = (b: Ball) => {
    if (b.number === 0) cueScratched = true;
    else illegalPot = true;
  };

  let cueEndX = cue.position.x;
  let cueEndZ = cue.position.z;

  try {
    world.shoot(cue, sv);
    const dt = 0.0167;
    for (let step = 0; step < maxSteps; step++) {
      world.step(dt);
      if (cueScratched || illegalPot) break;
      if (world.nAwakened === 0) break;
    }
    cueEndX = cue.position.x;
    cueEndZ = cue.position.z;
  } finally {
    world.touchPresolveHandler = savedTouch;
    world.outOfBoundsHandler = savedOob;
    world.applySerialData(savedSnap, true);
    for (const b of sim.getBalls()) {
      if (b.active) b.syncStates(0);
    }
    sim.nPhxAwakened = savedAwakened;
  }

  return { firstKissNumber, targetPotted, cueScratched, illegalPot, cueEndX, cueEndZ };
}

interface PotCandidate {
  target: Ball;
  pocket: AIPocket;
  pocketIdx: number;
  dx: number;
  dz: number;
  power: number;
  fbSpin: number;
  angleV: number;
  dAB: number;
  dBC: number;
  cutDot: number;
  entryDot: number;
  samePocketDanger: boolean;
  score: number;
}

/**
 * High-IQ SnookerAI using physics-calibrated shot speed, exact pocket-jaw entry angles,
 * WorldClient.predict() throw-cancellation, silent full-physics rollout verification
 * (catching 30-degree-rule in-offs & stun shortfalls!), baulk-return opening breaks,
 * defensive baulk safeties, and exact 4-rail 1-cushion snooker escapes.
 */
export class SnookerAI {
  public readonly profile: AIProfile;
  private readonly tuning: DifficultyTuning;
  public taskRunning = false;
  private phase = 0;
  private candidates: PotCandidate[] = [];

  constructor(profile: AIProfile) {
    this.profile = profile;
    this.tuning = TUNINGS[profile.id] ?? TUNINGS.ai2;
  }

  public checkRestart(): boolean {
    this.phase = 0;
    this.candidates = [];
    this.taskRunning = true;
    return true;
  }

  public step(sim: SnookerSimulator, gCtx: GContext): AIShotDecision | null {
    if (!this.taskRunning) return null;
    const balls = sim.getBalls();
    const cue = balls[0];
    if (!cue || !cue.active) {
      this.taskRunning = false;
      return { dx: 1, dz: 0, power: 0.35, fbSpin: 0, angleV: 0, kind: 'fallback' };
    }

    const r = sim.ballRadius;
    const targets: Ball[] = [];
    for (let i = 1; i < balls.length; i++) {
      const b = balls[i];
      if (!b.active) continue;
      if (Math.pow(2, b.number) & gCtx.ballOn) targets.push(b);
    }
    if (targets.length === 0) {
      this.taskRunning = false;
      return { dx: 1, dz: 0, power: 0.35, fbSpin: 0, angleV: 0, kind: 'fallback' };
    }

    // Phase 0: Opening break check, then generate & rank all legal pot candidates
    if (this.phase === 0) {
      if (this.isOpeningBreak(targets)) {
        this.taskRunning = false;
        return this.makeBreakShot(sim, gCtx, cue);
      }
      this.candidates = this.buildPotCandidates(cue, targets, balls, r);
      this.phase = 1;
      if (this.candidates.length > 0 && !this.tuning.usePredictVerify) {
        this.taskRunning = false;
        return this.applyNoise(this.toDecision(this.candidates[0], 'pot'));
      }
      return null;
    }

    // Phase 1: Verify & refine top pot candidates via predict() + silent rollout!
    if (this.phase === 1) {
      this.phase = 2;
      if (this.candidates.length > 0 && this.tuning.usePredictVerify) {
        const verified = this.verifyAndRefineBestPot(sim, cue, gCtx);
        if (verified) {
          this.taskRunning = false;
          return this.applyNoise(verified);
        }
      }
      return null;
    }

    // Phase 2: No clean pot -> play smart defensive safety OR 1-cushion snooker escape!
    this.taskRunning = false;
    const safety = this.findBestSafety(sim, cue, targets, balls, gCtx, r);
    if (safety) return this.applyNoise(safety, 0.45);

    const escape = this.findBestCushionEscape(sim, cue, targets, balls, gCtx, r);
    if (escape) return this.applyNoise(escape, 0.4);

    // Final fallback: hit closest legal target gently
    let nearest = targets[0];
    let bestD2 = Number.MAX_VALUE;
    for (const t of targets) {
      const d2 = cue.position.distanceToSq(t.position);
      if (d2 < bestD2) { bestD2 = d2; nearest = t; }
    }
    const dx = nearest.position.x - cue.position.x;
    const dz = nearest.position.z - cue.position.z;
    const l = Math.hypot(dx, dz) || 1;
    return { dx: dx / l, dz: dz / l, power: 0.36, fbSpin: 0, angleV: 0, kind: 'fallback' };
  }

  private isOpeningBreak(targets: Ball[]): boolean {
    if (targets.length < 15) return false;
    let onSpot = 0;
    for (const t of targets) {
      if (t.position.distanceToSq(t.spot) < 0.002) onSpot++;
    }
    return onSpot >= 14;
  }

  private makeBreakShot(sim: SnookerSimulator, gCtx: GContext, cue: Ball): AIShotDecision {
    // Always break down the SAME side as the cue ball so the path stays clear of Blue & Pink!
    const primarySide = cue.position.z >= 0 ? 1 : -1;
    const sides = [primarySide, -primarySide];
    if (this.tuning.useRolloutVerify) {
      let best: AIShotDecision | null = null;
      let bestScore = -Number.MAX_VALUE;
      const aimXs = [1.06, 1.095, 1.12];
      const aimZs = [0.118, 0.132, 0.148, 0.165];
      const powers = [0.46, 0.56, 0.66, 0.76];
      for (const side of sides) {
        for (const ax of aimXs) {
          for (const az of aimZs) {
            const dx = ax - cue.position.x;
            const dz = side * az - cue.position.z;
            const l = Math.hypot(dx, dz) || 1;
            const ndx = dx / l;
            const ndz = dz / l;
            for (const p of powers) {
              const out = evaluateTrialShot(sim, gCtx, cue, null, ndx, ndz, p, 0, 0, 800);
              if (out.firstKissNumber === 1 && !out.cueScratched && !out.illegalPot) {
                // Prefer deep baulk return safely away from the baulk corner pockets!
                const pocketDanger = out.cueEndX < -1.45 && Math.abs(out.cueEndZ) > 0.62 ? 2.5 : 0;
                const s = -out.cueEndX - pocketDanger - Math.abs(out.cueEndZ) * 0.25;
                if (s > bestScore) {
                  bestScore = s;
                  best = { dx: ndx, dz: ndz, power: p, fbSpin: 0, angleV: 0, kind: 'break' };
                }
              }
            }
          }
        }
        if (best && bestScore > 0.8) break;
      }
      if (best) return this.applyNoise(best, 0.2);
    }

    const aimX = 1.095;
    const aimZ = primarySide * 0.132;
    const dx = aimX - cue.position.x;
    const dz = aimZ - cue.position.z;
    const l = Math.hypot(dx, dz) || 1;
    const jitter = (Math.random() - 0.5) * this.tuning.aimSigmaRad;
    const c = Math.cos(jitter);
    const s = Math.sin(jitter);
    return {
      dx: (dx / l) * c - (dz / l) * s,
      dz: (dx / l) * s + (dz / l) * c,
      power: 0.56 + (Math.random() - 0.5) * this.tuning.powerNoise,
      fbSpin: 0,
      angleV: 0,
      kind: 'break',
    };
  }

  private buildPotCandidates(cue: Ball, targets: Ball[], allBalls: Ball[], r: number): PotCandidate[] {
    const out: PotCandidate[] = [];
    for (const target of targets) {
      for (let pi = 0; pi < AI_POCKETS.length; pi++) {
        const pk = AI_POCKETS[pi];
        const bvx = pk.x - target.position.x;
        const bvz = pk.z - target.position.z;
        const dBC = Math.hypot(bvx, bvz);
        if (dBC < r * 1.5) continue;
        const bcx = bvx / dBC;
        const bcz = bvz / dBC;

        // Ensure object ball enters pocket cleanly away from outer jaws
        const entryDot = -(bcx * pk.inx + bcz * pk.inz);
        if (entryDot < pk.minEntryDot) continue;

        const gx = target.position.x - bcx * (2 * r);
        const gz = target.position.z - bcz * (2 * r);
        if (Math.abs(gx) > 1.78 || Math.abs(gz) > 0.88) continue;

        const avx = gx - cue.position.x;
        const avz = gz - cue.position.z;
        const dAB = Math.hypot(avx, avz);
        if (dAB < r * 1.5) continue;
        const abx = avx / dAB;
        const abz = avz / dAB;

        const cutDot = abx * bcx + abz * bcz;
        if (cutDot < this.tuning.minCutDot) continue;

        if (!segmentClear(cue.position.x, cue.position.z, gx, gz, allBalls, cue, target, 2.02 * r)) continue;
        if (!segmentClear(target.position.x, target.position.z, pk.x, pk.z, allBalls, target, cue, 2.00 * r)) continue;

        // Geometric tangent scratch check only applies to meaningful cut angles (for AI-1 without rollout check)
        let samePocketDanger = cutDot > 0.90 && dBC < 0.85;
        if (!this.tuning.useRolloutVerify && cutDot < 0.88) {
          const txBase = -bcz;
          const tzBase = bcx;
          const sign = abx * txBase + abz * tzBase >= 0 ? 1 : -1;
          const tx = txBase * sign;
          const tz = tzBase * sign;
          let scratchDanger = false;
          for (let pj = 0; pj < AI_POCKETS.length; pj++) {
            const p2 = AI_POCKETS[pj];
            const px = p2.x - gx;
            const pz = p2.z - gz;
            const pd = Math.hypot(px, pz);
            if (pd > 0.04 && pd < 1.8) {
              const aligned = (px / pd) * tx + (pz / pd) * tz;
              if (aligned > 0.965 && segmentClear(gx, gz, p2.x, p2.z, allBalls, cue, target, 1.95 * r)) {
                if (pj === pi) samePocketDanger = true;
                else scratchDanger = true;
              }
            }
          }
          if (scratchDanger) continue;
        }

        // Start cleanly with central hit (rollout verifier adds stun/draw/follow automatically if in-off happens!)
        const fbSpin = samePocketDanger && !this.tuning.useRolloutVerify ? -0.45 : 0;
        const angleV = fbSpin < 0 ? 0.03 : 0;
        const power = estimatePotPower(dAB, dBC, cutDot, fbSpin);

        const colorBonus = target.number > 1 ? 0.04 * (target.number - 1) : 0;
        const difficulty =
          (1 - cutDot) * 2.2 +
          dAB * 0.42 +
          dBC * 0.52 +
          (1 - entryDot) * 0.85 +
          (pk.isMiddle ? 0.14 : 0) -
          colorBonus;

        out.push({
          target,
          pocket: pk,
          pocketIdx: pi,
          dx: abx,
          dz: abz,
          power,
          fbSpin,
          angleV,
          dAB,
          dBC,
          cutDot,
          entryDot,
          samePocketDanger,
          score: difficulty,
        });
      }
    }
    out.sort((a, b) => a.score - b.score);
    return out;
  }

  private verifyAndRefineBestPot(
    sim: SnookerSimulator,
    cue: Ball,
    gCtx: GContext
  ): AIShotDecision | null {
    const limit = Math.min(this.candidates.length, this.tuning.maxCandidatesToVerify);
    let bestFallback: AIShotDecision | null = null;
    let bestErr = Number.MAX_VALUE;

    for (let i = 0; i < limit; i++) {
      const c = this.candidates[i];
      let angle = Math.atan2(c.dz, c.dx);
      const targetAngleToPocket = Math.atan2(
        c.pocket.z - c.target.position.z,
        c.pocket.x - c.target.position.x
      );
      let okHit = false;
      let errRad = 999;
      let refinedDx = c.dx;
      let refinedDz = c.dz;
      let refinedPower = c.power;

      for (let it = 0; it <= this.tuning.refineIters; it++) {
        const dx = Math.cos(angle);
        const dz = Math.sin(angle);
        const sv = buildStrokeVars(cue, dx, dz, refinedPower, 0, 0);
        const pred = sim.predict(sv, Math.min(2.6, c.dAB + 0.5));

        if (!pred.impactOccured) {
          // Stopped short -> bump power slightly and retry
          refinedPower = clamp(refinedPower + 0.08, 0.16, 0.85);
          continue;
        }
        if (!pred.hasImpactTarget || pred.b2 !== c.target) {
          okHit = false;
          break;
        }
        if ((Math.pow(2, pred.targetNumber) & gCtx.ballOn) === 0) {
          okHit = false;
          break;
        }
        const tx = pred.target.x - pred.p2.x;
        const tz = pred.target.z - pred.p2.z;
        const tl = Math.hypot(tx, tz);
        if (tl < 1e-4) {
          okHit = false;
          break;
        }

        const actualObjAngle = Math.atan2(tz, tx);
        let diff = targetAngleToPocket - actualObjAngle;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        errRad = Math.abs(diff);
        okHit = true;
        refinedDx = dx;
        refinedDz = dz;

        const lateralErr = Math.sin(errRad) * c.dBC;
        if (lateralErr < 0.022) {
          break;
        }
        // Proportional correction cancels cut-induced throw
        angle += diff * 0.52;
      }

      if (!okHit) continue;

      if (!this.tuning.useRolloutVerify) {
        if (errRad < bestErr) {
          bestErr = errRad;
          bestFallback = {
            dx: refinedDx,
            dz: refinedDz,
            power: refinedPower,
            fbSpin: c.fbSpin,
            angleV: c.angleV,
            kind: 'pot',
          };
        }
        continue;
      }

      // Silent full-physics rollout verification: guarantees pot drops AND catches 30°-rule in-offs!
      const trials: Array<{ p: number; fb: number; av: number }> = [
        { p: refinedPower, fb: 0, av: 0 },
        { p: estimatePotPower(c.dAB, c.dBC, c.cutDot, -0.45), fb: -0.45, av: 0.03 },
        { p: clamp(refinedPower + 0.09, 0.2, 0.85), fb: 0, av: 0 },
        { p: estimatePotPower(c.dAB, c.dBC, c.cutDot, -0.68), fb: -0.68, av: 0.05 },
        { p: clamp(refinedPower + 0.08, 0.2, 0.85), fb: 0.55, av: 0 },
        { p: clamp(refinedPower + 0.16, 0.26, 0.88), fb: -0.82, av: 0.06 },
      ];
      const maxRollouts = Math.min(trials.length, this.tuning.maxRolloutsPerCandidate);

      for (let ti = 0; ti < maxRollouts; ti++) {
        const tr = trials[ti];
        const out = evaluateTrialShot(
          sim,
          gCtx,
          cue,
          c.target,
          refinedDx,
          refinedDz,
          tr.p,
          tr.fb,
          tr.av,
          240
        );
        if (out.firstKissNumber === c.target.number && out.targetPotted && !out.cueScratched && !out.illegalPot) {
          return {
            dx: refinedDx,
            dz: refinedDz,
            power: tr.p,
            fbSpin: tr.fb,
            angleV: tr.av,
            kind: 'pot',
          };
        }
      }

      // Only remember a tight pot if it didn't fail every rollout with a scratch
      if (errRad < 0.025 && errRad < bestErr) {
        bestErr = errRad;
        bestFallback = {
          dx: refinedDx,
          dz: refinedDz,
          power: clamp(refinedPower + 0.06, 0.18, 0.82),
          fbSpin: -0.35,
          angleV: 0.02,
          kind: 'pot',
        };
      }
    }

    if (bestFallback && !this.tuning.useRolloutVerify && bestErr < 0.04) return bestFallback;
    return null;
  }

  private findBestSafety(
    sim: SnookerSimulator,
    cue: Ball,
    targets: Ball[],
    allBalls: Ball[],
    gCtx: GContext,
    r: number
  ): AIShotDecision | null {
    // Prefer hitting the farthest (+X) legal target cleanly off a grazing edge to leave cue ball safe near baulk
    const sorted = [...targets].sort((a, b) => b.position.x - a.position.x);
    const offsets = [1.1 * r, -1.1 * r, 0.72 * r, -0.72 * r, 0];
    let bestDecision: AIShotDecision | null = null;
    let bestScore = -Number.MAX_VALUE;
    let checked = 0;

    for (const target of sorted) {
      const bx = target.position.x - cue.position.x;
      const bz = target.position.z - cue.position.z;
      const dist = Math.hypot(bx, bz);
      if (dist < r * 1.5) continue;
      const px = -bz / dist;
      const pz = bx / dist;

      for (const off of offsets) {
        const ax = target.position.x + px * off;
        const az = target.position.z + pz * off;
        if (!segmentClear(cue.position.x, cue.position.z, ax, az, allBalls, cue, target, 1.98 * r)) continue;
        const vl = Math.hypot(ax - cue.position.x, az - cue.position.z) || 1;
        const dx = (ax - cue.position.x) / vl;
        const dz = (az - cue.position.z) / vl;
        const power = clamp(0.20 + 0.09 * dist, 0.18, 0.44);

        if (!this.tuning.useRolloutVerify) {
          return { dx, dz, power, fbSpin: 0, angleV: 0, kind: 'safety' };
        }

        const out = evaluateTrialShot(sim, gCtx, cue, target, dx, dz, power, 0, 0, 220);
        checked++;
        if (
          out.firstKissNumber > 0 &&
          (Math.pow(2, out.firstKissNumber) & gCtx.ballOn) !== 0 &&
          !out.cueScratched &&
          !out.illegalPot
        ) {
          // Higher score = cue ball finishes closer to baulk (-X)
          const safetyScore = -out.cueEndX;
          if (safetyScore > bestScore) {
            bestScore = safetyScore;
            bestDecision = { dx, dz, power, fbSpin: 0, angleV: 0, kind: 'safety' };
          }
          if (checked >= 6) return bestDecision;
        }
        if (checked >= 10) return bestDecision;
      }
    }
    return bestDecision;
  }

  private findBestCushionEscape(
    sim: SnookerSimulator,
    cue: Ball,
    targets: Ball[],
    allBalls: Ball[],
    gCtx: GContext,
    r: number
  ): AIShotDecision | null {
    // Exact straight cushion reflection planes from tableGeometry.ts: z = ±0.8966, x = ±1.7970
    const rails: Array<{ axis: 'x' | 'z'; val: number }> = [
      { axis: 'z', val: 0.8966 - r },
      { axis: 'z', val: -0.8966 + r },
      { axis: 'x', val: 1.797 - r },
      { axis: 'x', val: -1.797 + r },
    ];
    // Account for both cushion restitution and tangential rail friction shifting rebound angle
    const invEs = [1.0, 1.32];
    const angleTweaks = [0, -0.04, 0.04, -0.09, 0.09, -0.15, 0.15];

    for (const target of targets) {
      for (const rail of rails) {
        for (const invE of invEs) {
          const rx = rail.axis === 'x' ? rail.val + (rail.val - target.position.x) * invE : target.position.x;
          const rz = rail.axis === 'z' ? rail.val + (rail.val - target.position.z) * invE : target.position.z;
          const vx = rx - cue.position.x;
          const vz = rz - cue.position.z;
          const len = Math.hypot(vx, vz);
          if (len < r * 2) continue;
          const baseDx = vx / len;
          const baseDz = vz / len;
          const denom = rail.axis === 'z' ? baseDz : baseDx;
          if (Math.abs(denom) < 1e-4) continue;
          const t = rail.axis === 'z' ? (rail.val - cue.position.z) / baseDz : (rail.val - cue.position.x) / baseDx;
          if (t <= 0.05) continue;
          const bx = cue.position.x + baseDx * t;
          const bz = cue.position.z + baseDz * t;

          // Avoid pocket mouths only (NOT the rail plane itself!)
          if (rail.axis === 'z') {
            if (Math.abs(bx) > 1.66 || Math.abs(bx) < 0.13) continue;
          } else {
            if (Math.abs(bz) > 0.74) continue;
          }

          if (
            !segmentClear(cue.position.x, cue.position.z, bx, bz, allBalls, cue, null, 2.0 * r) ||
            !segmentClear(bx, bz, target.position.x, target.position.z, allBalls, target, null, 2.0 * r)
          ) {
            continue;
          }

          const basePower = clamp(0.30 + 0.11 * len, 0.34, 0.68);
          if (!this.tuning.useRolloutVerify) {
            return { dx: baseDx, dz: baseDz, power: basePower, fbSpin: 0, angleV: 0, kind: 'escape' };
          }

          const baseAng = Math.atan2(baseDz, baseDx);
          for (const delta of angleTweaks) {
            const dx = Math.cos(baseAng + delta);
            const dz = Math.sin(baseAng + delta);
            const out = evaluateTrialShot(sim, gCtx, cue, target, dx, dz, basePower, 0, 0, 300);
            if (
              out.firstKissNumber > 0 &&
              (Math.pow(2, out.firstKissNumber) & gCtx.ballOn) !== 0 &&
              !out.cueScratched &&
              !out.illegalPot
            ) {
              return { dx, dz, power: basePower, fbSpin: 0, angleV: 0, kind: 'escape' };
            }
          }
        }
      }
    }

    // Last resort for tight multi-ball snookers: sweep angles/powers around the table with rollout check
    if (this.tuning.useRolloutVerify) {
      const steps = 36;
      const powers = [0.54, 0.42];
      for (const p of powers) {
        for (let i = 0; i < steps; i++) {
          const ang = (i / steps) * Math.PI * 2;
          const dx = Math.cos(ang);
          const dz = Math.sin(ang);
          const out = evaluateTrialShot(sim, gCtx, cue, null, dx, dz, p, 0, 0, 340);
          if (
            out.firstKissNumber > 0 &&
            (Math.pow(2, out.firstKissNumber) & gCtx.ballOn) !== 0 &&
            !out.cueScratched &&
            !out.illegalPot
          ) {
            return { dx, dz, power: p, fbSpin: 0, angleV: 0, kind: 'escape' };
          }
        }
      }
    }
    return null;
  }

  private toDecision(c: PotCandidate, kind: AIShotDecision['kind']): AIShotDecision {
    return { dx: c.dx, dz: c.dz, power: c.power, fbSpin: c.fbSpin, angleV: c.angleV, kind };
  }

  private applyNoise(d: AIShotDecision, sigmaScale = 1): AIShotDecision {
    const sigma = this.tuning.aimSigmaRad * sigmaScale;
    const err = approxNormal() * sigma;
    const c = Math.cos(err);
    const s = Math.sin(err);
    return {
      ...d,
      dx: d.dx * c - d.dz * s,
      dz: d.dx * s + d.dz * c,
      power: clamp(d.power + (Math.random() - 0.5) * this.tuning.powerNoise, 0.1, 0.92),
    };
  }
}

export function createAIById(id: string): SnookerAI {
  const profile = AI_PROFILES.find((p) => p.id === id) ?? AI_PROFILES[1];
  return new SnookerAI(profile);
}
