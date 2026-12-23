import { Vector3 } from '@babylonjs/core';
import {
  CUSHION_POLYGON_2D,
  CUSHION_POLYGON_Y,
  DEFAULT_SETTINGS,
  PHYSICS,
  PLAY_AREA,
  STICK_SPECS,
  TRACK_INFO,
  getSlowDownDistance,
  getStrokeSpdWithPower,
  getTouchSpdWithPower,
  type AimPose,
} from '../../shared/constants.js';
import { clamp, Ellipse2D, Line2D, Vec2 } from '../../shared/math.js';
import type { Ball } from '../../shared/physics/body.js';
import { Easing, SmoothFollower, SpringFollower } from './tween.js';

export type TipMotionPhase = 'idle' | 'pullback' | 'strike' | 'follow';

const _lineTmp = new Line2D();
const _hit0 = new Vec2();
const _hit1 = new Vec2();

class OrbitTrack {
  public cx = 0;
  public cz = 0;
  public radius = 2.05;
  public scaleX = 1.55;
  public angle = 0;
  private ellipse = new Ellipse2D();

  public reset(cx: number, cz: number, radius: number, scaleX: number): void {
    this.cx = cx;
    this.cz = cz;
    this.radius = radius;
    this.scaleX = scaleX;
    this.ellipse.set(cx, cz, radius * scaleX, radius);
  }

  public resetCenter(cx: number, cz: number): void {
    this.cx = cx;
    this.cz = cz;
    this.ellipse.set(cx, cz, this.radius * this.scaleX, this.radius);
  }

  public getPointXZ(out: Vec2): Vec2 {
    out.set(
      this.cx + Math.cos(this.angle) * this.radius * this.scaleX,
      this.cz + Math.sin(this.angle) * this.radius
    );
    return out;
  }

  /** Intersects ray from (ax, az) toward (bx, bz) with this ellipse, choosing hit closest to direction. */
  public setAngleFromRay(ax: number, az: number, bx: number, bz: number): void {
    const dx = bx - ax;
    const dz = bz - az;
    if (Math.hypot(dx, dz) < 1e-6) return;
    _lineTmp.setWithPointAndDir(ax, az, dx, dz);
    const n = this.ellipse.intersectLine(_lineTmp, _hit0, _hit1);
    if (n === 0) {
      this.angle = Math.atan2(az - this.cz, (ax - this.cx) / this.scaleX);
      return;
    }
    let best = _hit0;
    if (n === 2) {
      const d0 = (_hit0.x - ax) * dx + (_hit0.y - az) * dz;
      const d1 = (_hit1.x - ax) * dx + (_hit1.y - az) * dz;
      best = d1 > d0 ? _hit1 : _hit0;
    }
    this.angle = Math.atan2(best.y - this.cz, (best.x - this.cx) / this.scaleX);
  }

  public getCrossedPoint(ax: number, az: number, bx: number, bz: number, out: Vec2): boolean {
    const dx = bx - ax;
    const dz = bz - az;
    if (Math.hypot(dx, dz) < 1e-6) return false;
    _lineTmp.setWithPointAndDir(ax, az, dx, dz);
    const n = this.ellipse.intersectLine(_lineTmp, _hit0, _hit1);
    if (n === 0) return false;
    let best = _hit0;
    if (n === 2) {
      const d0 = (_hit0.x - ax) * dx + (_hit0.y - az) * dz;
      const d1 = (_hit1.x - ax) * dx + (_hit1.y - az) * dz;
      best = d1 > d0 ? _hit1 : _hit0;
    }
    out.copy(best);
    return true;
  }
}

/**
 * Exact 1:1 recreation of PCOL Snooker's silky-smooth camera & cue rig:
 * - ni: Dual orbital tracks (outer ellipse 2.05 / 1.55x + inner cue circle 0.38m)
 *       with exact 0.82 inertia accumulator, SmoothFollower(15, 0.001), chord transition & slowdown.
 * - ri: Smooth crouch (y=1.7 -> 1.0, Power1.easeInOut, 0.6s).
 * - ai: Second-order spring look-at damper (bias 0.5, gain 0.25, damping 0.5) + ball follow ramp.
 * - Ui: Chin-on-cue aiming camera (-0.38m back, +0.12m up) with exact elevation curve (wi=-0.9, Ri=-0.3...).
 * - Ci: Smooth cue stick tip lerp + automatic clearance lift over nearby balls & cushion rails.
 * - $i: Exact 3-phase tip stroke animation (pullback -> strike -> follow-through).
 */
export class PersonCueController {
  // Dual-track orbital engine (ni)
  private outerTrack = new OrbitTrack();
  private innerTrack = new OrbitTrack();
  private activeTrack = 0; // 0 = stand, 1 = aim
  private orbitDirs: [number, number] = [0, 0];
  private orbitSpd = new SmoothFollower(0, 15, 0.0002);
  private angularSpd = 0;
  private readonly inertia = 0.82;
  private fineAim = false;

  // Transition chord endpoints (ii / si)
  private ctlStart = new Vec2();
  private ctlDelta = new Vec2();
  private ctlDirty = true;

  // Stand <-> Aim transition (C2 smootherstep Steadicam chord glide)
  public isAiming = false;
  public stateRatio = 0; // eased [0..1]
  private rawRatio = 0;  // uneased [0..1]
  private transitionTimeScale = 1;
  private readonly transitionDur = 0.92;

  // Crouch (ri)
  private crouching = false;
  private crouchRatio = 0;

  // Critically damped look-at spring (zero overshoot across 60/120/144 Hz!)
  private lookX = new SpringFollower(PLAY_AREA.x, 0.095, 0.62);
  private lookZ = new SpringFollower(PLAY_AREA.z, 0.095, 0.62);
  private lookY = PLAY_AREA.y + PHYSICS.ballRadius + 0.03;
  private followingBall: Ball | null = null;
  private followGain = 0.095;

  // Cue ball & aim kinematics (Ci)
  private cuePos = new Vector3(-1.04, PLAY_AREA.y + PHYSICS.ballRadius, -0.145);
  public aimAngleH = 0; // direction toward target (rad in XZ: +X = 0, +Z = PI/2)
  public angleV = 0;    // elevation [0 .. 45°]
  private effectiveAngleV = 0; // auto-lifted for cushion/ball clearance
  private smoothedAngleV = 0;
  public tipX = 0;      // side spin offset (meters)
  public tipY = 0;      // top/bottom spin offset (meters)
  private smoothedTipX = 0;
  private smoothedTipY = 0;
  public power = 0.5;   // [0..1]
  private smoothedPull = 0;

  // Cached body world XZ
  private bodyX = -2.2;
  private bodyZ = 1.6;
  private azimuthFwd = new Vec2(1, 0);
  private azimuthSide = new Vec2(0, 1);

  // Cue clearance context
  private nearbyBalls: Ball[] = [];

  // Tip stroke animation ($i)
  public tipPhase: TipMotionPhase = 'idle';
  private tipTime = 0;
  private pullback = 0;
  private pullDist = 0;
  private pullDur = 0;
  private strikeDur = 0;
  private followDur = 0;
  private followDist = 0;
  private strikeFired = false;
  private strokeVars = new Float32Array(8);
  private onPhysicsStroke: ((vars: Float32Array) => void) | null = null;
  private onTipMotionDone: (() => void) | null = null;

  public aimDirty = true;

  // Cached stick visual state
  private stickAnimatedPos = new Vector3();
  private stickAnimatedRotY = 0;
  private stickAnimatedRotZ = 0;

  constructor() {
    this.outerTrack.reset(PLAY_AREA.x, PLAY_AREA.z, TRACK_INFO.radius, TRACK_INFO.scaleX);
    this.outerTrack.angle = -Math.PI * 0.72;
    this.innerTrack.reset(
      this.cuePos.x,
      this.cuePos.z,
      DEFAULT_SETTINGS.personController.innerTrackRadius,
      1.0
    );
    this.innerTrack.angle = Math.PI;
    const p = this.outerTrack.getPointXZ(new Vec2());
    this.bodyX = p.x;
    this.bodyZ = p.y;
  }

  public setBallsForClearance(balls: Ball[]): void {
    this.nearbyBalls = balls;
  }

  public setCueBallPosition(x: number, y: number, z: number): void {
    if (
      Math.abs(this.cuePos.x - x) > 1e-6 ||
      Math.abs(this.cuePos.y - y) > 1e-6 ||
      Math.abs(this.cuePos.z - z) > 1e-6
    ) {
      this.cuePos.set(x, y, z);
      this.innerTrack.resetCenter(x, z);
      this.ctlDirty = true;
      this.aimDirty = true;
    }
  }

  public setOrbit(left: boolean, right: boolean): void {
    this.orbitDirs[0] = left ? 1 : 0;
    this.orbitDirs[1] = right ? 1 : 0;
    const scale = this.fineAim ? 0.32 : 1.0;
    this.orbitSpd.tgt = 0.0018 * scale * (this.orbitDirs[1] - this.orbitDirs[0]);
  }

  public setFineAim(fine: boolean): void {
    this.fineAim = fine;
    const scale = fine ? 0.32 : 1.0;
    this.orbitSpd.tgt = 0.0018 * scale * (this.orbitDirs[1] - this.orbitDirs[0]);
  }

  /** Feeds inertial mouse-drag angular speed right into PCOL's 0.82 accumulator! */
  public applyOrbitImpulse(deltaRad: number): void {
    this.angularSpd += deltaRad;
    this.ctlDirty = true;
    this.aimDirty = true;
  }

  public setCrouch(down: boolean): void {
    this.crouching = down;
  }

  public followBall(ball: Ball | null): void {
    this.followingBall = ball;
    this.followGain = ball ? 0.045 : 0.095;
  }

  public resetLookAt(): void {
    this.followingBall = null;
    this.lookX.tgt = PLAY_AREA.x;
    this.lookZ.tgt = PLAY_AREA.z;
    this.followGain = 0.085;
  }

  public lookAtWorldPoint(x: number, _y: number, z: number): void {
    this.followingBall = null;
    const hw = PLAY_AREA.w * 0.5;
    const hh = PLAY_AREA.h * 0.5;
    this.lookX.tgt = clamp(x, PLAY_AREA.x - hw, PLAY_AREA.x + hw);
    this.lookZ.tgt = clamp(z, PLAY_AREA.z - hh, PLAY_AREA.z + hh);
    this.followGain = 0.095;
  }

  /** Exact PCOL drag handling: standing pans smoothly with spring damper; aiming glides orbit! */
  public panByDrag(dx: number, dy: number): void {
    if (this.isAiming) {
      // Smooth inertial orbit rotation around cue ball!
      const sens = this.fineAim ? 0.00028 : 0.00115;
      // Moving mouse right walks player left around ball -> aim rotates right (+angle)!
      this.applyOrbitImpulse(-dx * sens);
    } else {
      // Pan look target in camera forward/side basis (exact PCOL moveLookAt)
      this.followingBall = null;
      const hw = PLAY_AREA.w * 0.5;
      const hh = PLAY_AREA.h * 0.5;
      const sideStep = dx * 0.0028;
      const fwdStep = dy * 0.0028 * 1.5;
      const mx = fwdStep * this.azimuthFwd.x + sideStep * this.azimuthSide.x;
      const mz = fwdStep * this.azimuthFwd.y + sideStep * this.azimuthSide.y;
      this.lookX.tgt = clamp(this.lookX.tgt - mx, PLAY_AREA.x - hw, PLAY_AREA.x + hw);
      this.lookZ.tgt = clamp(this.lookZ.tgt - mz, PLAY_AREA.z - hh, PLAY_AREA.z + hh);
    }
  }

  /** Exact PCOL Alt+Drag spin control: -dx/-dy, 1.5 axis-snap ratio, 8e-5 sensitivity. */
  public adjustSpinByDrag(dx: number, dy: number): void {
    let tx = -dx;
    let ty = -dy;
    const ratio = Math.abs(ty) > 1e-5 ? Math.abs(tx / ty) : 999;
    if (ratio > 1.5) ty = 0;
    else if (ratio < 1 / 1.5) tx = 0;
    this.setTipOffset(this.tipX + 8e-5 * tx, this.tipY + 8e-5 * ty);
  }

  public setTipPercent(px: number, py: number): void {
    const maxR = STICK_SPECS.maxTipOffset;
    this.setTipOffset(px * maxR, py * maxR);
  }

  public setTipOffset(x: number, y: number): void {
    const maxR = STICK_SPECS.maxTipOffset;
    const len = Math.hypot(x, y);
    if (len > maxR) {
      x = (x / len) * maxR;
      y = (y / len) * maxR;
    }
    this.tipX = x;
    this.tipY = y;
    this.aimDirty = true;
  }

  public clearSpin(): void {
    this.tipX = 0;
    this.tipY = 0;
    this.aimDirty = true;
  }

  public adjustPower(delta: number): void {
    this.power = clamp(this.power + delta, 0, 1);
    this.aimDirty = true;
  }

  public setPower(p: number): void {
    this.power = clamp(p, 0, 1);
    this.aimDirty = true;
  }

  public adjustElevation(delta: number): void {
    this.angleV = clamp(this.angleV + delta, STICK_SPECS.angleVMin, STICK_SPECS.angleVMax);
    this.aimDirty = true;
  }

  public setElevation(rad: number): void {
    this.angleV = clamp(rad, STICK_SPECS.angleVMin, STICK_SPECS.angleVMax);
    this.aimDirty = true;
  }

  /** Aligns dual tracks behind cue ball looking straight along (dx, dz) (used by AI & shots). */
  public resetWithAimDir(dx: number, dz: number): void {
    const len = Math.hypot(dx, dz) || 1;
    const ndx = dx / len;
    const ndz = dz / len;
    this.innerTrack.angle = Math.atan2(-ndz, -ndx);
    this.outerTrack.setAngleFromRay(this.cuePos.x, this.cuePos.z, this.cuePos.x - ndx, this.cuePos.z - ndz);
    this.aimAngleH = Math.atan2(ndz, ndx);
    this.angularSpd = 0;
    this.orbitSpd.snap(0);
    this.ctlDirty = true;
    this.aimDirty = true;
  }

  public gotoAim(immediate = false): void {
    if (this.tipPhase !== 'idle') return;
    if (!this.isAiming) {
      // Lock inner track straight behind cue ball on the player's side (exact PCOL ti)
      this.innerTrack.setAngleFromRay(this.cuePos.x, this.cuePos.z, this.bodyX, this.bodyZ);
      this.aimAngleH = this.innerTrack.angle + Math.PI;
      this.activeTrack = 1;
      this.ctlDirty = true;
      this.lookX.tgt = this.cuePos.x;
      this.lookZ.tgt = this.cuePos.z;
      this.followingBall = null;
      this.followGain = 0.25;
    }
    this.isAiming = true;
    this.crouching = false;
    this.aimDirty = true;
    if (immediate) {
      this.rawRatio = 1;
      this.stateRatio = 1;
      this.lookX.snap(this.cuePos.x);
      this.lookZ.snap(this.cuePos.z);
    }
  }

  public gotoStand(immediate = false): void {
    if (this.isAiming) {
      // Align outer track along ray extending back from cue ball through inner eye (exact PCOL ei)
      this.outerTrack.setAngleFromRay(this.cuePos.x, this.cuePos.z, this.bodyX, this.bodyZ);
      this.activeTrack = 0;
      this.ctlDirty = true;
    }
    this.isAiming = false;
    if (immediate) {
      this.rawRatio = 0;
      this.stateRatio = 0;
      this.activeTrack = 0;
      const p = this.outerTrack.getPointXZ(new Vec2());
      this.bodyX = p.x;
      this.bodyZ = p.y;
    }
  }

  public isReadyToStroke(): boolean {
    return this.isAiming && this.rawRatio >= 0.99 && this.tipPhase === 'idle';
  }

  public isTransitioning(): boolean {
    return (this.isAiming && this.rawRatio < 0.99) || (!this.isAiming && this.rawRatio > 0.01);
  }

  public getPullbackProgress(): number {
    return this.pullback;
  }

  public getEffectiveAngleV(): number {
    return this.effectiveAngleV;
  }

  /**
   * Computes exact minimum cue elevation angle to clear nearby balls, rounded cushions,
   * sculpted mahogany top rails (bedY + 0.051), and brass pocket collars (bedY + 0.054).
   * Accounts for the TRUE 3D rotated tip origin (tip lifts +tipDist*sin(θ) and pulls inward
   * tipDist*cos(θ) as elevation rises!) plus exact tapered shaft radius along the entire length.
   */
  private computeClearedElevation(dirH: number): number {
    const cosH = Math.cos(dirH);
    const sinH = Math.sin(dirH);
    const backX = -cosH;
    const backZ = -sinH;
    const rightX = -sinH;
    const rightZ = cosH;
    const cueR = PHYSICS.ballRadius;
    const tipR = STICK_SPECS.tipRadius;
    const buttR = STICK_SPECS.buttRadius;
    const stickLen = STICK_SPECS.len;
    const tipDist = cueR + tipR - STICK_SPECS.defaultGap; // exact distance used in update()
    const tipLatX = rightX * this.tipX;
    const tipLatZ = rightZ * this.tipX;
    const tipYOff = this.tipY;
    const bedY = PLAY_AREA.y;

    // Collect all rail & ball obstacle checks as (horizDistFromCueCenter, topHeightY)
    const obstacles: Array<{ dist: number; height: number }> = [];

    // 1. Nearby active object balls behind cue ball
    for (let i = 1; i < this.nearbyBalls.length; i++) {
      const b = this.nearbyBalls[i];
      if (!b.active) continue;
      const rx = b.position.x - (this.cuePos.x + tipLatX);
      const rz = b.position.z - (this.cuePos.z + tipLatZ);
      const along = rx * backX + rz * backZ;
      if (along < 0.01 || along > stickLen * 0.96) continue;
      const perp = Math.abs(rx * -backZ + rz * backX);
      const rShaft = tipR + (buttR - tipR) * clamp(along / stickLen, 0, 1);
      if (perp < cueR + rShaft + 0.004) {
        obstacles.push({ dist: along, height: b.position.y + cueR + 0.004 });
      }
    }

    // 2. Sculpted cushions, mahogany top rails & brass pocket collars (real roomBuilder heights)
    const railCrossChecks: ReadonlyArray<[number, number]> = [
      [0.000, bedY + 0.042], // cushion inner nose
      [0.024, bedY + 0.044], // cushion top shoulder
      [0.068, bedY + 0.054], // mahogany inner lip / brass collar peak
      [0.148, bedY + 0.054], // mahogany top rail crest
      [0.184, bedY + 0.047], // mahogany outer bevel
    ];
    const cPts = CUSHION_POLYGON_2D;
    const rayOx = this.cuePos.x + tipLatX;
    const rayOz = this.cuePos.z + tipLatZ;

    for (let i = 0; i < cPts.length; i += 2) {
      const ax = cPts[i];
      const az = cPts[i + 1];
      const bx = cPts[(i + 2) % cPts.length];
      const bz = cPts[(i + 3) % cPts.length];
      const ex = bx - ax;
      const ez = bz - az;
      const segLen = Math.hypot(ex, ez);
      if (segLen < 1e-6) continue;
      const denom = backX * ez - backZ * ex;
      if (Math.abs(denom) < 1e-6) continue;
      const dx = ax - rayOx;
      const dz = az - rayOz;
      const tHit = (dx * ez - dz * ex) / denom;
      const u = (dx * backZ - dz * backX) / denom;
      if (tHit < -0.02 || tHit > stickLen || u < -0.01 || u > 1.01) continue;

      const perpCos = Math.max(0.28, Math.abs(denom) / segLen);
      for (const [railOff, railH] of railCrossChecks) {
        const dCheck = tHit + railOff / perpCos;
        if (dCheck > 0.002 && dCheck <= stickLen) {
          obstacles.push({ dist: dCheck, height: railH + 0.004 });
        }
      }
    }

    if (obstacles.length === 0) {
      return clamp(this.angleV, STICK_SPECS.angleVMin, STICK_SPECS.angleVMax);
    }

    // Exact clearance predicate matching update()'s stick transform (s1x, s1y, s1z) & rotation (-elev)
    const clearsAt = (elev: number): boolean => {
      const cosV = Math.cos(elev);
      const sinV = Math.sin(elev);
      const tanV = sinV / Math.max(0.05, cosV);
      const tipHoriz = tipDist * cosV + tipYOff * sinV;
      const tipWorldY = this.cuePos.y + tipDist * sinV + tipYOff * cosV;
      for (let i = 0; i < obstacles.length; i++) {
        const ob = obstacles[i];
        const sHoriz = ob.dist - tipHoriz;
        if (sHoriz < -0.002) continue;
        const sAxis = Math.max(0, sHoriz / Math.max(0.05, cosV));
        if (sAxis > stickLen) continue;
        const rShaft = tipR + (buttR - tipR) * (sAxis / stickLen);
        const shaftBottomY = tipWorldY + Math.max(0, sHoriz) * tanV - rShaft / Math.max(0.05, cosV);
        if (shaftBottomY < ob.height) return false;
      }
      return true;
    };

    const minElev = clamp(this.angleV, STICK_SPECS.angleVMin, STICK_SPECS.angleVMax);
    if (clearsAt(minElev)) return minElev;

    // Binary search smallest angle up to ~68 deg that cleanly clears EVERY rail profile point
    const maxAutoElev = 0.38 * Math.PI;
    if (!clearsAt(maxAutoElev)) return maxAutoElev;
    let lo = minElev;
    let hi = maxAutoElev;
    for (let i = 0; i < 14; i++) {
      const mid = 0.5 * (lo + hi);
      if (clearsAt(mid)) hi = mid;
      else lo = mid;
    }
    return hi;
  }

  public getStrokeVars(): Float32Array {
    const cosH = Math.cos(this.aimAngleH);
    const sinH = Math.sin(this.aimAngleH);
    const elev = this.effectiveAngleV;
    const cosV = Math.cos(elev);
    const sinV = Math.sin(elev);
    const dx = cosH * cosV;
    const dy = -sinV;
    const dz = sinH * cosV;

    const rx = -sinH;
    const rz = cosH;
    const upX = -cosH * sinV;
    const upY = cosV;
    const upZ = -sinH * sinV;

    const ox = rx * this.tipX + upX * this.tipY;
    const oy = upY * this.tipY;
    const oz = rz * this.tipX + upZ * this.tipY;

    const tipR = STICK_SPECS.tipRadius;
    const R = PHYSICS.ballRadius + tipR;
    const back = Math.sqrt(Math.max(0, R * R - ox * ox - oy * oy - oz * oz));

    this.strokeVars[0] = this.cuePos.x - dx * back + ox;
    this.strokeVars[1] = this.cuePos.y - dy * back + oy;
    this.strokeVars[2] = this.cuePos.z - dz * back + oz;
    this.strokeVars[3] = dx;
    this.strokeVars[4] = dy;
    this.strokeVars[5] = dz;
    this.strokeVars[6] = getStrokeSpdWithPower(this.power);
    this.strokeVars[7] = tipR;
    return this.strokeVars;
  }

  public launchStroke(
    onPhysicsStroke: (vars: Float32Array) => void,
    onDone: () => void
  ): Float32Array {
    this.effectiveAngleV = this.computeClearedElevation(this.aimAngleH);
    this.getStrokeVars();
    this.onPhysicsStroke = onPhysicsStroke;
    this.onTipMotionDone = onDone;
    this.strikeFired = false;

    const pEase = Easing.power1Out(this.power);
    this.pullDist = pEase * STICK_SPECS.maxPullback;
    this.pullDur = 0.3 + 0.3 * pEase;
    const touchSpd = getTouchSpdWithPower(this.power);
    const strikeLen = this.pullDist + Math.abs(STICK_SPECS.defaultGap);
    this.strikeDur = Math.max(0.035, (2 * strikeLen) / touchSpd);
    const v0 = 0.92 * touchSpd;
    const slowDist = getSlowDownDistance(this.power, 0.25);
    const dec = (0.5 * v0 * v0) / Math.max(0.015, slowDist);
    this.followDist = slowDist;
    this.followDur = Math.max(0.08, v0 / dec);

    this.tipPhase = 'pullback';
    this.tipTime = 0;
    this.pullback = 0;
    return new Float32Array(this.strokeVars);
  }

  public cancelTipMotion(): void {
    this.tipPhase = 'idle';
    this.pullback = 0;
    this.onPhysicsStroke = null;
    this.onTipMotionDone = null;
  }

  public exportAimPose(camPos: Vector3, lookAt: Vector3): AimPose {
    return {
      angleH: this.aimAngleH,
      angleV: this.smoothedAngleV,
      tipX: this.smoothedTipX,
      tipY: this.smoothedTipY,
      power: this.power,
      isAiming: this.isAiming && this.stateRatio > 0.25,
      isCrouching: this.crouching,
      pullback: this.pullback,
      camX: camPos.x,
      camY: camPos.y,
      camZ: camPos.z,
      lookX: lookAt.x,
      lookY: lookAt.y,
      lookZ: lookAt.z,
    };
  }

  private recomputeChord(): void {
    this.ctlDirty = false;
    const outerPt = this.outerTrack.getPointXZ(new Vec2());
    const innerPt = this.innerTrack.getPointXZ(new Vec2());
    const cross = new Vec2();
    if (this.activeTrack === 1) {
      // Switching toward inner track: start from outer ray crossing
      if (this.outerTrack.getCrossedPoint(this.innerTrack.cx, this.innerTrack.cz, innerPt.x, innerPt.y, cross)) {
        this.ctlStart.copy(cross);
      } else {
        this.ctlStart.copy(outerPt);
      }
      this.ctlDelta.subVectors(innerPt, this.ctlStart);
    } else {
      // Switching toward outer track: start from outer point, end at inner ray crossing
      if (this.innerTrack.getCrossedPoint(this.innerTrack.cx, this.innerTrack.cz, outerPt.x, outerPt.y, cross)) {
        this.ctlDelta.subVectors(cross, outerPt);
      } else {
        this.ctlDelta.subVectors(innerPt, outerPt);
      }
      this.ctlStart.copy(outerPt);
    }
    // Exact PCOL chord-length transition slowdown
    const d2 = this.ctlDelta.lengthSq();
    this.transitionTimeScale = d2 < 4 ? 1 : 1 - 0.0125 * (Math.min(16, d2) - 4);
  }

  public update(dt: number, cameraPosOut: Vector3, lookTargetOut: Vector3): {
    stickPos: Vector3;
    stickRotY: number;
    stickRotZ: number;
    stickVisible: boolean;
    hudAlpha: number;
  } {
    const dt60 = Math.min(2.5, dt * 60); // normalize PCOL's per-60Hz inertia constants!

    // 1. Update stand <-> aim transition (C2 quintic smootherstep glide)
    const dir = this.isAiming ? 1 : -1;
    const prevRaw = this.rawRatio;
    this.rawRatio = clamp(this.rawRatio + (dir * dt * this.transitionTimeScale) / this.transitionDur, 0, 1);
    if (this.rawRatio !== prevRaw) {
      this.stateRatio = Easing.smootherStep(this.rawRatio);
    }

    // 2. Update PCOL's exact 0.82 orbital inertia accumulator
    this.orbitSpd.update(dt);
    const active = this.activeTrack === 0 ? this.outerTrack : this.innerTrack;
    this.angularSpd += this.orbitSpd.crt * dt60;
    if (this.angularSpd !== 0) {
      this.ctlDirty = true;
      const tSin = 1 - Math.abs(Math.sin(active.angle));
      const ratioScale = 0.2 * this.stateRatio + 0.8;
      this.angularSpd *= Math.pow(this.inertia, dt60);
      if (Math.abs(this.angularSpd) < 1e-4) this.angularSpd = 0;
      const step = (1 + active.scaleX * tSin - tSin) * this.angularSpd * ratioScale * dt60;
      active.angle += step;
      if (this.activeTrack === 1) {
        this.aimAngleH = this.innerTrack.angle + Math.PI;
        this.aimDirty = true;
      }
    }

    // 3. Evaluate horizontal body position along chord (exact PCOL ni.update)
    if (this.rawRatio === 0) {
      const p = this.outerTrack.getPointXZ(new Vec2());
      this.bodyX = p.x;
      this.bodyZ = p.y;
    } else if (this.rawRatio === 1) {
      const p = this.innerTrack.getPointXZ(new Vec2());
      this.bodyX = p.x;
      this.bodyZ = p.y;
      this.aimAngleH = this.innerTrack.angle + Math.PI;
    } else {
      if (this.ctlDirty) this.recomputeChord();
      this.bodyX = this.ctlStart.x + this.ctlDelta.x * this.stateRatio;
      this.bodyZ = this.ctlStart.y + this.ctlDelta.y * this.stateRatio;
    }

    // 4. Crouch eye height (ri: 0.6s Power1.easeInOut)
    const cTgt = this.crouching && !this.isAiming ? 1 : 0;
    const cStep = dt / 0.6;
    if (this.crouchRatio < cTgt) this.crouchRatio = Math.min(cTgt, this.crouchRatio + cStep);
    else if (this.crouchRatio > cTgt) this.crouchRatio = Math.max(cTgt, this.crouchRatio - cStep);
    const eyeStand = DEFAULT_SETTINGS.personController.eyeStandHeight;
    const eyeSquat = DEFAULT_SETTINGS.personController.eyeSquatHeight;
    const standY = eyeStand + (1 - this.stateRatio) * Easing.power1InOut(this.crouchRatio) * (eyeSquat - eyeStand);

    // 5. Critically damped spring look-at target (smooth ramp with zero snap)
    const targetFollowGain = this.followingBall && this.followingBall.active && !this.isAiming ? 0.11 : 0.095;
    if (this.followingBall && this.followingBall.active && !this.isAiming) {
      this.lookX.tgt = this.followingBall.states.position.x;
      this.lookZ.tgt = this.followingBall.states.position.z;
    }
    this.followGain += (targetFollowGain - this.followGain) * (1 - Math.exp(-3.2 * dt));
    this.lookX.gain = this.followGain;
    this.lookZ.gain = this.followGain;
    this.lookX.update(dt);
    this.lookZ.update(dt);

    // Update horizontal azimuth basis
    const adx = this.lookX.crt - this.bodyX;
    const adz = this.lookZ.crt - this.bodyZ;
    const alen = Math.hypot(adx, adz) || 1;
    this.azimuthFwd.set(adx / alen, adz / alen);
    this.azimuthSide.set(-adz / alen, adx / alen);

    // 6. Smooth tip offset & cue clearance elevation (instant lift-up prevents mid-drag rail clipping!)
    this.effectiveAngleV = this.computeClearedElevation(this.aimAngleH);
    const lerpRate = 1 - Math.exp(-14 * dt);
    const liftUpRate = 1 - Math.exp(-42 * dt);
    this.smoothedTipX += (this.tipX - this.smoothedTipX) * lerpRate;
    this.smoothedTipY += (this.tipY - this.smoothedTipY) * lerpRate;
    if (this.effectiveAngleV > this.smoothedAngleV) {
      this.smoothedAngleV += (this.effectiveAngleV - this.smoothedAngleV) * liftUpRate;
    } else {
      this.smoothedAngleV += (this.effectiveAngleV - this.smoothedAngleV) * lerpRate;
    }

    // 7. Chin-on-cue aiming camera (PCOL Ui full 3D pitch rotation around cue ball!)
    // Local eye vector (-locBack, +locUp) pitches UP as cue elevation angleV increases,
    // keeping a clear overhead view down the raised cue shaft so the butt never blocks sight!
    const cosH = Math.cos(this.aimAngleH);
    const sinH = Math.sin(this.aimAngleH);
    const pitch = this.smoothedAngleV; // [0 .. PI/4]
    const cosP = Math.cos(pitch);
    const sinP = Math.sin(pitch);

    const baseBack = DEFAULT_SETTINGS.personController.innerTrackRadius; // 0.38
    const elevRatio = clamp(pitch / (0.25 * Math.PI), 0, 1); // 0 @ 0°, 1 @ 45°
    // Smoothly step slightly back as cue rises steeply (like leaning up over the table)
    const locBack = baseBack + 0.24 * elevRatio;
    const locUp = 0.125 + 0.08 * elevRatio;

    // Rotate (-locBack, +locUp) upward around the cue ball by pitch:
    //   horizontal distance behind cue = locBack * cosP + locUp * sinP
    //   vertical height above cue      = locBack * sinP + locUp * cosP + extra lift
    const backHoriz = locBack * cosP + locUp * sinP;
    const upVert = locBack * sinP + locUp * cosP + 0.26 * elevRatio * elevRatio;

    const aimCamX = this.cuePos.x - cosH * backHoriz;
    const aimCamY = this.cuePos.y + upVert;
    const aimCamZ = this.cuePos.z - sinH * backHoriz;

    // Smooth camera position blending outer stand <-> exact chin-on-cue / elevated aim
    cameraPosOut.set(
      this.bodyX + (aimCamX - this.bodyX) * this.stateRatio,
      standY + (aimCamY - standY) * this.stateRatio,
      this.bodyZ + (aimCamZ - this.bodyZ) * this.stateRatio
    );

    // Pull look target smoothly closer to the cue ball / shot line when elevated
    const lookFwd = 0.48 - 0.34 * elevRatio;
    const aimLookX = this.cuePos.x + cosH * lookFwd;
    const aimLookY = this.cuePos.y - 0.01 - 0.02 * elevRatio;
    const aimLookZ = this.cuePos.z + sinH * lookFwd;
    lookTargetOut.set(
      this.lookX.crt + (aimLookX - this.lookX.crt) * this.stateRatio,
      this.lookY + (aimLookY - this.lookY) * this.stateRatio,
      this.lookZ.crt + (aimLookZ - this.lookZ.crt) * this.stateRatio
    );

    // 8. Tip motion state machine ($i)
    let tipDisp = STICK_SPECS.defaultGap;
    if (this.tipPhase === 'pullback') {
      this.tipTime += dt;
      const t = clamp(this.tipTime / this.pullDur, 0, 1);
      const e = Easing.power3InOut(t);
      tipDisp = STICK_SPECS.defaultGap - this.pullDist * e;
      this.pullback = e * this.power;
      if (t >= 1) {
        this.tipPhase = 'strike';
        this.tipTime = 0;
      }
    } else if (this.tipPhase === 'strike') {
      this.tipTime += dt;
      const t = clamp(this.tipTime / this.strikeDur, 0, 1);
      const startDisp = STICK_SPECS.defaultGap - this.pullDist;
      tipDisp = startDisp + (0 - startDisp) * (t * t);
      this.pullback = (1 - t) * this.power;
      if (t >= 1) {
        if (!this.strikeFired) {
          this.strikeFired = true;
          this.onPhysicsStroke?.(this.strokeVars);
        }
        this.tipPhase = 'follow';
        this.tipTime = 0;
      }
    } else if (this.tipPhase === 'follow') {
      this.tipTime += dt;
      const t = clamp(this.tipTime / this.followDur, 0, 1);
      tipDisp = this.followDist * Easing.power2Out(t);
      this.pullback = 0;
      if (t >= 1) {
        this.tipPhase = 'idle';
        this.pullback = 0;
        const done = this.onTipMotionDone;
        this.onPhysicsStroke = null;
        this.onTipMotionDone = null;
        done?.();
      }
    }
    this.smoothedPull += (tipDisp - this.smoothedPull) * (this.tipPhase === 'idle' ? lerpRate : 1);

    // 9. Cue stick world transform blended between standing carry (hi) and aiming (Ci)
    const cosV = Math.cos(this.smoothedAngleV);
    const sinV = Math.sin(this.smoothedAngleV);
    const dx = cosH * cosV;
    const dy = -sinV;
    const dz = sinH * cosV;
    const rx = -sinH;
    const rz = cosH;
    const upX = -cosH * sinV;
    const upY = cosV;
    const upZ = -sinH * sinV;

    const tipDist = PHYSICS.ballRadius + STICK_SPECS.tipRadius - this.smoothedPull;
    const s1x = this.cuePos.x - dx * tipDist + rx * this.smoothedTipX + upX * this.smoothedTipY;
    const s1y = this.cuePos.y - dy * tipDist + upY * this.smoothedTipY;
    const s1z = this.cuePos.z - dz * tipDist + rz * this.smoothedTipX + upZ * this.smoothedTipY;

    if (this.rawRatio >= 0.999) {
      this.stickAnimatedPos.set(s1x, s1y, s1z);
      this.stickAnimatedRotY = -this.aimAngleH;
      this.stickAnimatedRotZ = -this.smoothedAngleV;
    } else {
      // Swoop smoothly from carried position beside player (hi) onto the shot line (exact PCOL Ei.update)
      const s0x = this.bodyX - this.azimuthSide.x * 0.2;
      const s0y = 1.86;
      const s0z = this.bodyZ - this.azimuthSide.y * 0.2;
      const lH = Math.min(1, this.rawRatio / 0.9);
      const lR = Math.min(1, this.rawRatio / 0.7);
      const eXZ = Easing.power3InOut(lH);
      const eY = Easing.power1InOut(lH);
      const eRot = Easing.power1Out(lR);
      this.stickAnimatedPos.set(
        s0x + (s1x - s0x) * eXZ,
        s0y + (s1y - s0y) * eY,
        s0z + (s1z - s0z) * eXZ
      );
      this.stickAnimatedRotY = -this.aimAngleH;
      this.stickAnimatedRotZ = Math.PI * 0.5 + (-this.smoothedAngleV - Math.PI * 0.5) * eRot;
    }

    const i = (1 - (this.tipPhase === 'idle' ? 0 : this.pullback)) * this.rawRatio;
    const hudAlpha = i > 0.78 ? (i - 0.78) / 0.22 : 0;

    return {
      stickPos: this.stickAnimatedPos,
      stickRotY: this.stickAnimatedRotY,
      stickRotZ: this.stickAnimatedRotZ,
      stickVisible: this.rawRatio > 0.08,
      hudAlpha,
    };
  }
}
