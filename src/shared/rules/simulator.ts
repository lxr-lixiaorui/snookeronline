import {
  PHYSICS,
  STD_SNOOKER_BALL_SET,
  SimEvent,
  type SimulatorResult,
  type WorldSerialData,
} from '../constants.js';
import { Vec3 } from '../math.js';
import { Ball } from '../physics/body.js';
import type { BaseContactLike, SPContact, SSContact } from '../physics/contacts.js';
import { WorldClient, type PredictionContext } from '../physics/world.js';
import { buildSnookerTableMeshBody, type MeshBody } from '../tableGeometry.js';

export type SimEventListener = (event: string, ballIndex: number, extra?: number) => void;

/**
 * Clean-room wrapper around WorldClient mirroring PCOL's Simulator (mod_050.js).
 * Runs identically in browser client and Node.js authoritative multiplayer server.
 */
export class SnookerSimulator {
  public readonly world: WorldClient;
  public meshBody: MeshBody | null = null;
  public ballRadius: number = PHYSICS.ballRadius;
  public ballMass: number = PHYSICS.ballMass;
  public spotY = 0.88 + PHYSICS.ballRadius;
  public nPhxAwakened = 0;

  public readonly result: SimulatorResult = {
    nKissed: 0,
    firstKissIndex: 0,
    pottedIndices: [],
    outOfBoundsIndices: [],
  };

  private listeners: SimEventListener[] = [];

  constructor(world?: WorldClient) {
    this.world = world ?? new WorldClient();
    this.world.touchPresolveHandler = (c) => this.onTouch(c);
    this.world.outOfBoundsHandler = (b) => this.onOutOfBounds(b);
  }

  public onEvent(fn: SimEventListener): () => void {
    this.listeners.push(fn);
    return () => {
      const idx = this.listeners.indexOf(fn);
      if (idx >= 0) this.listeners.splice(idx, 1);
    };
  }

  private emit(event: string, ballIndex: number, extra?: number): void {
    for (let i = 0; i < this.listeners.length; i++) {
      this.listeners[i](event, ballIndex, extra);
    }
  }

  public syncDefault(): void {
    const mesh = buildSnookerTableMeshBody();
    this.meshBody = mesh;
    this.ballRadius = PHYSICS.ballRadius;
    this.ballMass = PHYSICS.ballMass;
    this.spotY = mesh.groundPolygon.centerPosition.y + this.ballRadius;

    const balls: Ball[] = [];
    const set = STD_SNOOKER_BALL_SET;
    for (let i = 0; i < set.length; i += 3) {
      const num = set[i];
      const x = set[i + 1];
      const z = set[i + 2];
      balls.push(new Ball(i / 3, num, this.ballRadius, this.ballMass, x, this.spotY, z));
    }
    this.world.initEnvironment(mesh, balls);
    this.clearResult();
    this.nPhxAwakened = this.world.nAwakened;
  }

  public getBalls(): Ball[] {
    return this.world.getBalls();
  }

  public getBallAtIndex(index: number): Ball {
    return this.world.getBalls()[index];
  }

  public get evolution(): number {
    return this.world.evolution;
  }

  public get nAwakened(): number {
    return this.world.nAwakened;
  }

  public clearResult(): void {
    this.result.nKissed = 0;
    this.result.firstKissIndex = 0;
    this.result.pottedIndices.length = 0;
    this.result.outOfBoundsIndices.length = 0;
  }

  public reset(resetPositions = true, resetResult = true): void {
    const balls = this.getBalls();
    if (resetPositions) {
      for (let i = 0; i < balls.length; i++) {
        const b = balls[i];
        b.active = true;
        b.collisionMask = 0;
        b.orientation.identity();
        b.reset(b.spot.x, b.spot.y, b.spot.z);
        b.syncStates(0);
      }
    }
    if (resetResult) this.clearResult();
    this.world.reset();
    this.nPhxAwakened = this.world.nAwakened;
  }

  public stroke(strokeVars: ArrayLike<number>): void {
    this.clearResult();
    const cue = this.getBallAtIndex(0);
    this.world.shoot(cue, strokeVars);
    this.nPhxAwakened = Math.max(this.world.nAwakened, 1);
  }

  public step(dt: number): number {
    const ret = this.world.step(dt);
    this.nPhxAwakened = this.world.nAwakened;
    return ret;
  }

  public fastForwardToSleep(stepDt = 0.1, maxSteps = 200): void {
    for (let i = 0; i < maxSteps; i++) {
      this.world.step(stepDt);
      if (this.world.nAwakened === 0) break;
    }
    for (const b of this.getBalls()) {
      if (b.active) {
        b.setSleep();
        b.syncStates(0);
      }
    }
    this.world.nAwakened = 0;
    this.nPhxAwakened = 0;
  }

  public predict(strokeVars: ArrayLike<number>, maxDist: number = PHYSICS.predictionMaxDist): PredictionContext {
    return this.world.predict(this.getBallAtIndex(0), strokeVars, maxDist);
  }

  public touchBalls(ballIndex: number, pos: Vec3, customRadius = 1.02 * this.ballRadius): boolean {
    const minDist = customRadius + this.ballRadius;
    const minDistSq = minDist * minDist - Vec3.EPSILON;
    const balls = this.getBalls();
    for (let i = 0; i < balls.length; i++) {
      if (i === ballIndex) continue;
      const b = balls[i];
      if (!b.active) continue;
      if (b.position.distanceToSq(pos) < minDistSq) return true;
    }
    return false;
  }

  public respotIndexXYZ(ballIndex: number, x: number, y: number, z: number): void {
    const b = this.getBallAtIndex(ballIndex);
    b.active = true;
    b.collisionMask = 0;
    b.reset(x, y, z);
    b.syncStates(0);
    this.world.reset();
    this.nPhxAwakened = this.world.nAwakened;
  }

  public respotIndexDefault(ballIndex: number): void {
    const b = this.getBallAtIndex(ballIndex);
    this.respotIndexXYZ(ballIndex, b.spot.x, b.spot.y, b.spot.z);
  }

  public save(includeTransient = true): void {
    this.world.save(includeTransient);
  }

  public restore(includeTransient = true): void {
    this.world.restore(includeTransient);
    for (const b of this.getBalls()) {
      if (b.active) b.syncStates(0);
    }
    this.nPhxAwakened = this.world.nAwakened;
  }

  public makeSnapshot(includeTransient = true): WorldSerialData {
    return this.world.makeSerialData(includeTransient);
  }

  public applySnapshot(data: WorldSerialData, includeTransient = true): void {
    this.world.applySerialData(data, includeTransient);
    for (const b of this.getBalls()) {
      if (b.active) b.syncStates(0);
    }
    this.nPhxAwakened = this.world.nAwakened;
  }

  public getActiveBallNumbers(): number[] {
    const nums: number[] = [];
    for (const b of this.getBalls()) {
      if (b.active) nums.push(b.number);
    }
    return nums;
  }

  private onTouch(c: BaseContactLike): void {
    if (c.isSS) {
      const ssc = c as SSContact;
      const bi = ssc.bi;
      const bj = ssc.bj;
      const impactSpeed = Math.abs(c.getCloseSpeed());
      if (bi.number === 0 || bj.number === 0) {
        this.result.nKissed++;
        if (this.result.nKissed === 1) {
          this.result.firstKissIndex = bi.number === 0 ? bj.index : bi.index;
          this.emit(SimEvent.FIRST_KISS, this.result.firstKissIndex, impactSpeed);
        }
      }
      if (impactSpeed > 0.05) {
        this.emit('sfx_bb', bi.index, impactSpeed);
      }
    } else {
      const spc = c as SPContact;
      const impactSpeed = Math.abs(c.getCloseSpeed());
      if (spc.bj.end) {
        this.world.inactivateBall(spc.bi);
        this.result.pottedIndices.push(spc.bi.index);
        this.emit(SimEvent.POTTED, spc.bi.index, impactSpeed);
      } else if (spc.bj.tunnel) {
        this.emit(SimEvent.PREPOT, spc.bi.index, impactSpeed);
      } else if (spc.bj.sidehard || spc.bj.sidesoft || spc.bj.pocket) {
        if (impactSpeed > 0.08) {
          this.emit('sfx_cushion', spc.bi.index, impactSpeed);
        }
      }
    }
  }

  private onOutOfBounds(b: Ball): void {
    this.result.outOfBoundsIndices.push(b.index);
    this.emit(SimEvent.OUT_OF_BOUNDS, b.index);
  }
}
