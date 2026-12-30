import { Vec3 } from '../math.js';
import { PHYSICS, type WorldSerialData } from '../constants.js';
import type { MeshBody, Polygon } from '../tableGeometry.js';
import { Ball, VState } from './body.js';
import {
  BaseContact,
  SPContact,
  SSContact,
  TipContact,
  type BaseContactLike,
} from './contacts.js';
import { ObjectPool } from './pool.js';
import { IslandList } from './islands.js';
import { PendingContactStack } from './pendingStack.js';
import {
  ccdSP,
  ccdSSSingle,
  initIslands,
  updateIslands,
  updateSPToi,
  updateSSToi,
} from './collision.js';
import { ContactSolver, PredictorSolver } from './solver.js';

export type TouchPresolveHandler = (c: BaseContactLike) => void;
export type OutOfBoundsHandler = (ball: Ball) => void;

const noop = () => {};

export class PredictionContext {
  public impactOccured = false;
  public hasImpactTarget = false;
  public targetNumber = 0;
  public p0 = new Vec3();
  public p1 = new Vec3();
  public p2 = new Vec3();
  public cue = new Vec3();
  public target = new Vec3();
  public impactV1 = new Vec3();
  public cueVSq = 0;
  public targetVSq = 0;
  public b1: Ball | null = null;
  public b2: Ball | null = null;

  public reset(): void {
    this.impactOccured = false;
    this.hasImpactTarget = false;
    this.targetNumber = 0;
    this.p0.set(0, 0, 0);
    this.p1.set(0, 0, 0);
    this.p2.set(0, 0, 0);
    this.cue.set(0, 0, 0);
    this.target.set(0, 0, 0);
    this.impactV1.set(0, 0, 0);
    this.cueVSq = 0;
    this.targetVSq = 0;
    this.b1 = null;
    this.b2 = null;
  }

  public onPredictionStart(cueBall: Ball): void {
    this.reset();
    this.b1 = cueBall;
    this.p0.copy(cueBall.position);
  }
}

export class World {
  private _stepSize: number = PHYSICS.stepSize;
  public maxSteps: number = PHYSICS.maxSteps;
  public accumulator = 0;
  private _evolution = 0;
  public nAwakened = 0;
  public useStrictMode = true;

  public balls: Ball[] = [];
  public meshBody: MeshBody | null = null;
  protected spPool = new ObjectPool<SPContact>('sp', (p, id) => new SPContact(p, id), 70);
  protected ssPool = new ObjectPool<SSContact>('ss', (p, id) => new SSContact(p, id), 70);
  protected cActings = new IslandList(44);
  protected cPendings = new PendingContactStack();
  protected tipContact = new TipContact(PHYSICS.tipMass);
  protected solver: ContactSolver = ContactSolver.shared;

  public touchPresolveHandler: TouchPresolveHandler = noop;
  public outOfBoundsHandler: OutOfBoundsHandler = noop;

  private qCDSP: Ball[] = [];
  private qCDSS: Ball[] = [];
  private ssSkips = new Set<number>();
  private p2a: BaseContactLike[] = [];
  private rechecks: BaseContactLike[] = [];
  private cachedSerial: WorldSerialData | null = null;

  constructor() {
    this.stepSize = PHYSICS.stepSize;
  }

  public get stepSize(): number {
    return this._stepSize;
  }

  public set stepSize(t: number) {
    this._stepSize = t;
    const minE =
      Math.round(
        PHYSICS.gravityMag * t * (1 - Math.pow(PHYSICS.baseSleepBias, t)) * 0.5 * 1000
      ) / 1000;
    Ball.minEnergy = minE;
    Ball.maxEnergy = 4.5 * minE;
    Ball.wakeUpEnergy = 1.4 * minE;
    BaseContact.updateGt(t);
  }

  public get evolution(): number {
    return this._evolution;
  }

  public getBalls(): Ball[] {
    return this.balls;
  }

  public initEnvironment(meshBody: MeshBody, balls: Ball[]): void {
    this.meshBody = meshBody;
    this.balls = balls;
    for (let i = 0; i < balls.length; i++) {
      balls[i].uid = meshBody.nPolygons + i;
      balls[i].collisionGroup = 1;
      balls[i].collisionMask = 0;
    }
    this.reset();
  }

  public reset(preserveTransient = false): void {
    if (this.rechecks.length > 0) {
      for (const c of this.rechecks) c.free();
      this.rechecks.length = 0;
    }
    this.qCDSP.length = 0;
    this.qCDSS.length = 0;
    this.ssSkips.clear();
    this.p2a.length = 0;
    this.cPendings.freeAll();
    this.cActings.freeAll();
    this.accumulator = 0;
    if (!this.meshBody) return;
    this.cActings.reset(this.meshBody.nPolygons, this.balls.length);
    for (let i = 0; i < this.balls.length; i++) {
      const b = this.balls[i];
      if (!preserveTransient) {
        b.cdRound = 0;
        b.predictionDirty = false;
        b.steppedLenSq = 0;
        b.penetration = 0;
        b.peneOffset.set(0, 0, 0);
        b.rfPower = 0;
        b.rfDir.set(0, 0, 0);
      }
      b.vPropDirty = true;
      b.wPropDirty = true;
    }
    initIslands(this.balls, this.meshBody, this.spPool, this.ssPool, this.cActings);
    let awake = 0;
    for (let i = 0; i < this.balls.length; i++) {
      if (this.balls[i].active && !this.balls[i].asleep) awake++;
    }
    this.nAwakened = awake;
    this._evolution++;
  }

  public inactivateBall(ball: Ball): void {
    if (!ball.active) return;
    ball.active = false;
    ball.setSleep();
    ball.cdRound++;
    this.cActings.removeAllContactsWithId(ball.uid);
    this.cPendings.outdateAllSSWithId(ball.uid);
  }

  public shoot(ball: Ball, strokeVars: ArrayLike<number>): void {
    if (!ball.active) return;
    this.tipContact.resetTip(ball, strokeVars);
    this.solver.solveContact(this.tipContact);
    this.tipContact.releaseBall();
    ball.wakeUp();
    ball.cdRound++;
    ball.vPropDirty = true;
    ball.wPropDirty = true;
    this.nAwakened = Math.max(this.nAwakened, 1);
  }

  public step(dt: number): number {
    this.accumulator += dt;
    let steps = 0;
    while (this.accumulator >= this._stepSize && steps < this.maxSteps) {
      this.accumulator -= this._stepSize;
      this.internalStep();
      steps++;
    }
    if (steps === 0) {
      let awake = 0;
      for (let i = 0; i < this.balls.length; i++) {
        if (this.balls[i].active && !this.balls[i].asleep) awake++;
      }
      this.nAwakened = awake;
    }
    return steps * this._stepSize;
  }

  public internalStep(): void {
    const meshBody = this.meshBody;
    if (!meshBody) return;
    const T = this._stepSize;
    this._evolution++;

    let g: number;
    let m: number;
    if (this.useStrictMode) {
      this.cPendings.removeAllSS();
      g = VState.ZERO;
      m = VState.SLOWER;
    } else {
      g = VState.SLOWER;
      m = VState.SLOWER;
    }

    updateIslands(this.cActings, true);

    for (let i = 0; i < this.balls.length; i++) {
      const b = this.balls[i];
      if (b.active) b.predVelocities(T);
    }

    this.solver.solveList(this.cActings, true);

    this.qCDSP.length = 0;
    this.qCDSS.length = 0;
    this.ssSkips.clear();
    for (let i = 0; i < this.balls.length; i++) {
      const b = this.balls[i];
      if (!b.active) continue;
      const st = b.vState;
      if (st > m) {
        b.cdRound++;
        this.qCDSP.push(b);
        this.qCDSS.push(b);
      } else if (st > g) {
        this.qCDSS.push(b);
      }
    }

    let elapsed = 0;
    let subIter = 0;
    const lowestY = meshBody.lowestPositionY;

    while (elapsed < T || this.qCDSP.length > 0) {
      const rem = T - elapsed;
      const maxToi = this.useStrictMode ? rem : Number.MAX_VALUE;
      if (++subIter > PHYSICS.maxCcdSubIters) {
        // Safety cap prevents infinite loops on extreme degenerate shots
        break;
      }

      for (let i = 0; i < this.qCDSP.length; i++) {
        updateSPToi(this.qCDSP[i], meshBody, this.spPool, this.cActings, this.cPendings);
      }
      this.qCDSP.length = 0;

      if (this.rechecks.length > 0) {
        this.flushRechecks(this.qCDSS, maxToi);
      }

      for (let i = 0; i < this.qCDSS.length; i++) {
        const b = this.qCDSS[i];
        updateSSToi(b, this.balls, this.ssPool, this.cActings, this.ssSkips, maxToi, this.cPendings);
        this.ssSkips.add(b.uid);
      }
      this.qCDSS.length = 0;
      this.ssSkips.clear();

      this.p2a.length = 0;
      const adv = this.cPendings.step2(rem, this.p2a);

      if (this.p2a.length === 0) {
        let awake = 0;
        for (let i = 0; i < this.balls.length; i++) {
          const b = this.balls[i];
          if (!b.active) continue;
          if (!b.step(adv)) awake++;
          if (b.position.y < lowestY) {
            this.inactivateBall(b);
            this.outOfBoundsHandler(b);
          }
        }
        this.nAwakened = awake;
        if (awake === 0) {
          this.cPendings.freeAll();
          this.accumulator = 0;
        }
        break;
      }

      if (adv > 0) {
        elapsed += adv;
        let awake = 0;
        for (let i = 0; i < this.balls.length; i++) {
          const b = this.balls[i];
          if (!b.active) continue;
          if (!b.step(adv)) awake++;
        }
        this.nAwakened = awake;

        for (let i = 0; i < this.p2a.length; i++) {
          const c = this.p2a[i];
          if (c.bi.steppedLenSq > PHYSICS.islandUpdMinDisSq) {
            this.cActings.markReupdate(c.idi);
          }
          if (c.isSS && (c as SSContact).bj.steppedLenSq > PHYSICS.islandUpdMinDisSq) {
            this.cActings.markReupdate(c.idj);
          }
        }
        updateIslands(this.cActings, false);

        for (let i = 0; i < this.balls.length; i++) {
          const b = this.balls[i];
          if (b.active && b.predictionDirty) {
            b.predVelocities(T - elapsed);
          }
        }
      }

      for (let i = 0; i < this.p2a.length; i++) {
        const c = this.p2a[i];
        if (!c.bi.active || (c.isSS && !(c as SSContact).bj.active)) {
          c.free();
        } else if (c.life === 0) {
          this.cActings.add(c);
          if (c.isSS) {
            (c as SSContact).startResting();
          } else {
            (c as SPContact).startResting();
          }
          this.touchPresolveHandler(c);
        } else {
          this.rechecks.push(c);
        }
      }
      this.p2a.length = 0;

      this.solver.solveList(this.cActings, false);

      for (let i = 0; i < this.balls.length; i++) {
        const b = this.balls[i];
        if (!b.active) continue;
        const st = b.vState;
        if (st > m) {
          b.cdRound++;
          this.qCDSP.push(b);
          this.qCDSS.push(b);
        } else if (st > g) {
          this.cPendings.outdateAllSSWithId(b.uid);
          this.qCDSS.push(b);
        }
      }
    }

    // Ensure no stale rechecks survive across steps
    if (this.rechecks.length > 0) {
      for (const c of this.rechecks) c.free();
      this.rechecks.length = 0;
    }
  }

  private flushRechecks(qCDSS: Ball[], maxToi: number): void {
    const list = this.rechecks;
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      if (c.isOutdated()) {
        c.free();
        continue;
      }
      if (c.isSS) {
        const ssc = c as SSContact;
        if (
          !ssc.bi.active ||
          !ssc.bj.active ||
          qCDSS.includes(ssc.bi) ||
          qCDSS.includes(ssc.bj) ||
          (ssc.bi.vState === VState.ZERO && ssc.bj.vState === VState.ZERO)
        ) {
          ssc.free();
        } else if (ccdSSSingle(ssc, maxToi)) {
          this.cPendings.add(ssc);
        } else {
          ssc.free();
        }
      } else {
        const spc = c as SPContact;
        if (!spc.bi.active || spc.bi.vState === VState.ZERO) {
          spc.free();
        } else {
          const res = ccdSP(spc.bi, spc.bj as Polygon, Number.MAX_VALUE, spc, null);
          if (res.hit) {
            this.cPendings.add(spc);
          } else {
            spc.free();
          }
        }
      }
    }
    list.length = 0;
  }

  public makeSerialData(includeTransient = false): WorldSerialData {
    const data: number[] = [];
    for (let i = 0; i < this.balls.length; i++) {
      this.balls[i].serialize(data, includeTransient);
    }
    return {
      balls: data,
      mbid: this.meshBody ? this.meshBody.id : '',
      evolution: this._evolution,
    };
  }

  public applySerialData(data: WorldSerialData, includeTransient = false): void {
    let offset = 0;
    for (let i = 0; i < this.balls.length; i++) {
      offset = this.balls[i].deserialize(data.balls, offset, includeTransient);
    }
    this.reset(includeTransient);
    this._evolution = data.evolution;
  }

  public save(includeTransient = false): void {
    this.cachedSerial = this.makeSerialData(includeTransient);
  }

  public restore(includeTransient = false): void {
    if (this.cachedSerial) {
      this.applySerialData(this.cachedSerial, includeTransient);
    }
  }
}

export class WorldClient extends World {
  private simplifiedMeshBody: MeshBody | null = null;
  public readonly predictionCtx = new PredictionContext();

  public override initEnvironment(meshBody: MeshBody, balls: Ball[]): void {
    this.simplifiedMeshBody = meshBody.createGroundOnlyClone();
    super.initEnvironment(meshBody, balls);
  }

  public override step(dt: number): number {
    const stepped = super.step(dt);
    const alpha = this.accumulator;
    for (let i = 0; i < this.balls.length; i++) {
      if (this.balls[i].active) {
        this.balls[i].syncStates(alpha);
      }
    }
    return stepped;
  }

  public predict(
    cueBall: Ball,
    strokeVars: ArrayLike<number>,
    maxDist: number = PHYSICS.predictionMaxDist
  ): PredictionContext {
    if (!this.meshBody || !this.simplifiedMeshBody) return this.predictionCtx;
    const savedMesh = this.meshBody;
    const savedTouch = this.touchPresolveHandler;
    const savedOob = this.outOfBoundsHandler;
    const savedSolver = this.solver;
    const savedStrict = this.useStrictMode;
    const savedSnapshot = this.makeSerialData(true);

    const ctx = this.predictionCtx;
    const prevPos = new Vec3();
    const predSolver = PredictorSolver.sharedPredictor;

    predSolver.reset((contact) => {
      if (ctx.impactOccured) return;
      if (!contact.isSS && (contact as SPContact).bj.ground) return;
      this.meshBody = this.simplifiedMeshBody!;
      ctx.impactOccured = true;
      ctx.p1.copy(cueBall.position);
      cueBall.collisionMask = 12; // ignore side(4) + tunnel(8), keep ground(2)
      let otherBall: Ball | null = null;
      if (contact.isSS) {
        const ssc = contact as SSContact;
        otherBall = ssc.bi === cueBall ? ssc.bj : ssc.bi;
        ctx.hasImpactTarget = true;
        ctx.b2 = otherBall;
        ctx.p2.copy(otherBall.position);
        ctx.targetNumber = otherBall.number;
        otherBall.collisionMask = 12;
      }
      for (let i = 0; i < this.balls.length; i++) {
        const b = this.balls[i];
        if (b !== cueBall && b !== otherBall) {
          this.inactivateBall(b);
        }
      }
      predSolver.interrupt = true;
    });

    this.solver = predSolver;
    this.touchPresolveHandler = noop;
    this.outOfBoundsHandler = noop;
    this.useStrictMode = false;

    ctx.onPredictionStart(cueBall);
    this.shoot(cueBall, strokeVars);
    ctx.impactV1.copy(cueBall.v);

    let dist = 0;
    let iter = 0;
    while (dist < maxDist && ++iter < PHYSICS.predictionMaxIters) {
      predSolver.interrupt = false;
      prevPos.copy(cueBall.position);
      this.internalStep();
      dist += cueBall.position.distanceTo(prevPos);
      if (!ctx.impactOccured) {
        ctx.impactV1.copy(cueBall.v);
      }
      // Track target ball's live post-impact position/speed BEFORE it can fall off the
      // ground-only simplifiedMeshBody (which otherwise zeroes vSq and hides the yellow guide!).
      if (ctx.hasImpactTarget && ctx.b2 && ctx.b2.active) {
        ctx.target.copy(ctx.b2.position);
        if (ctx.b2.vSq > ctx.targetVSq) {
          ctx.targetVSq = ctx.b2.vSq;
        }
      }
      if (cueBall.getMotion() < PHYSICS.predictionStopMotion) break;
    }

    ctx.cue.copy(cueBall.position);
    ctx.cueVSq = cueBall.vSq;
    if (ctx.hasImpactTarget && ctx.b2 && ctx.b2.active) {
      ctx.target.copy(ctx.b2.position);
      if (ctx.b2.vSq > ctx.targetVSq) {
        ctx.targetVSq = ctx.b2.vSq;
      }
    }

    for (let i = 0; i < this.balls.length; i++) {
      this.balls[i].collisionMask = 0;
    }

    this.meshBody = savedMesh;
    this.touchPresolveHandler = savedTouch;
    this.outOfBoundsHandler = savedOob;
    this.solver = savedSolver;
    this.useStrictMode = savedStrict;
    this.applySerialData(savedSnapshot, true);
    return ctx;
  }
}
