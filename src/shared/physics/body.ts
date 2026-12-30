import { Mat3, Quaternion, Vec3 } from '../math.js';
import { PHYSICS } from '../constants.js';

export const VState = {
  ZERO: 0,
  SLOWER: 1,
  FASTER: 2,
  DIR_CHANGE: 3,
} as const;

const _tmpDw = new Vec3();
const _tmpZero = new Vec3();

export class Body {
  // Exact derived sleep/energy thresholds for stepSize = 0.0167, |g| = 19
  public static minEnergy = 0.003;
  public static maxEnergy = 0.0135;
  public static wakeUpEnergy = 0.0042;

  public uid = 0;
  public active = true;
  public serializable = true;
  public collisionGroup = 1;
  public collisionMask = 0;
  public userData: unknown = null;

  public mass: number;
  public invMass: number;
  public invInertia: Mat3;

  public acc = PHYSICS.gravity.clone();
  public v = new Vec3();
  private vPropDir = new Vec3();
  private vPropSq = 0;
  public vPropDirty = true;
  public vChangedCount = 0;
  public vProp0Dir = new Vec3();
  public vProp0Sq = 0;
  private _vState: number = VState.ZERO;
  private _vStateDirty = true;

  public w = new Vec3();
  private wPropSq = 0;
  public wPropDirty = true;

  public position = new Vec3();
  public orientation = new Quaternion();

  public rfPower = 0;
  public rfDir = new Vec3();

  public cdRound = 0;
  public predictionDirty = false;
  public steppedLenSq = 0;
  public canSleep = true;
  public asleep = false;
  public energy = Body.minEnergy;

  public restitution = 0.5;
  public friction: number = PHYSICS.frictionS;
  public airAngularDamping: number = PHYSICS.airAngularDamping;

  public peneOffset = new Vec3();
  public penetration = 0;

  constructor(mass = 1, x = 0, y = 0, z = 0) {
    this.mass = mass;
    this.invMass = mass > 0 ? 1 / mass : 0;
    this.invInertia = new Mat3();
    this.position.set(x, y, z);
  }

  public get vSq(): number {
    if (this.vPropDirty) this.updateVProps();
    return this.vPropSq;
  }

  public get vDir(): Vec3 {
    if (this.vPropDirty) this.updateVProps();
    return this.vPropDir;
  }

  public get wSq(): number {
    if (this.wPropDirty) {
      this.wPropSq = this.w.lengthSq();
      this.wPropDirty = false;
    }
    return this.wPropSq;
  }

  public get vState(): number {
    if (this._vStateDirty) {
      this.updateVState();
    }
    return this._vState;
  }

  public updateVProps(): void {
    const sq = this.v.lengthSq();
    if (sq < Vec3.EPSILON) {
      this.v.set(0, 0, 0);
      this.vPropSq = 0;
      this.vPropDir.set(0, 0, 0);
    } else {
      this.vPropSq = sq;
      const inv = 1 / Math.sqrt(sq);
      this.vPropDir.set(this.v.x * inv, this.v.y * inv, this.v.z * inv);
    }
    this.vPropDirty = false;
    this._vStateDirty = true;
  }

  public updateVState(): void {
    const sq = this.vSq;
    if (sq === 0) {
      this._vState = VState.ZERO;
    } else if (sq > this.vProp0Sq) {
      this._vState = VState.FASTER;
    } else if (this.vPropDir.dot(this.vProp0Dir) < 1 - Vec3.EPSILON) {
      this._vState = VState.DIR_CHANGE;
    } else {
      this._vState = VState.SLOWER;
    }
    this._vStateDirty = false;
  }

  public getMotion(): number {
    return this.vSq + this.wSq;
  }

  public predVelocities(dt: number): void {
    this.predictionDirty = false;
    if (this.asleep) return;
    this.v.addScaled(this.acc, dt);
    if (this.rfPower !== 0) {
      const w = this.w;
      const rfLen = this.rfDir.length();
      if (rfLen > Vec3.EPSILON) {
        const rfScale = this.rfPower / rfLen;
        // Scale horizontal roll axes proportionally so diagonal shots NEVER hook sideways near rest!
        const wHorizSq = w.x * w.x + w.z * w.z;
        const rfHoriz = Math.hypot(this.rfDir.x * rfScale, this.rfDir.z * rfScale);
        if (wHorizSq > 0 && rfHoriz > 0) {
          const wHoriz = Math.sqrt(wHorizSq);
          const next = Math.max(0, wHoriz - rfHoriz) / wHoriz;
          w.x *= next;
          w.z *= next;
        }
        // Realistic felt pivoting/drilling friction decays vertical sidespin (w.y) cleanly during table contact
        const ay = Math.max(0.28, Math.abs(this.rfDir.y * rfScale));
        w.y = w.y > ay ? w.y - ay : w.y < -ay ? w.y + ay : 0;
      } else {
        // Pure vertical sidespin while resting dead still on felt (v=0, wx=wz=0 => rfDir=0!):
        // without this branch, spinning in place hangs the turn for 20-30s!
        const ay = 0.28;
        w.y = w.y > ay ? w.y - ay : w.y < -ay ? w.y + ay : 0;
      }
      this.rfPower = 0;
      this.rfDir.set(0, 0, 0);
      this.wPropDirty = true;
    }
    this.w.scale(this.airAngularDamping);
    this.wPropDirty = true;
    this.vPropDirty = true;
    this._vStateDirty = true;
    this.vChangedCount++;
  }

  public applyImpulseAtPoint(impulse: Vec3, arm: Vec3, rfPower = 0): void {
    this.v.addScaled(impulse, this.invMass);
    _tmpZero.crossVectors(arm, impulse);
    this.invInertia.transform(_tmpZero, _tmpDw);
    this.w.add(_tmpDw);
    if (rfPower > this.rfPower) {
      this.rfPower = rfPower;
    }
    this.rfDir.add(_tmpDw);
    this.vPropDirty = true;
    this.wPropDirty = true;
    this._vStateDirty = true;
    this.vChangedCount++;
    this.wakeUp();
    this.canSleep = true;
  }

  public addPeneOffset(pen: number, offset: Vec3): void {
    if (pen < this.penetration) {
      this.penetration = pen;
      this.peneOffset.copy(offset);
      if (pen < PHYSICS.penetrationWakeThreshold && this.asleep) {
        this.wakeUp();
      }
    }
  }

  public step(dt: number): boolean {
    if (this.asleep) {
      this.steppedLenSq = 0;
      this.penetration = 0;
      return true;
    }
    this.position.addScaled(this.v, dt);
    if (this.penetration !== 0) {
      this.position.add(this.peneOffset);
      this.penetration = 0;
      this.canSleep = false;
    }
    this.orientation.integrate(this.w, dt);
    this.acc.copy(PHYSICS.gravity);
    // Faithful to PCOL: steppedLenSq = vSq * dt
    this.steppedLenSq = this.vSq * dt;
    const bias = Math.pow(PHYSICS.baseSleepBias, dt);
    const motion = this.getMotion();
    let e = bias * this.energy + (1 - bias) * motion;
    // Fast-settle truly motionless balls resting on the felt (eliminates ~1.03s dead hang
    // where all balls are already frozen at 0 m/s waiting for the slow energy filter).
    // Jump shots at apex have |y| > felt + radius + margin or active gravity/contact next step.
    if (motion < 1e-5 && this.canSleep && this.position.y >= 0.90 && this.position.y < 0.912) {
      e = Math.min(e, this.energy * Math.pow(1e-4, dt));
    }
    if (e > Body.maxEnergy) {
      e = Body.maxEnergy;
    } else if (e < Body.minEnergy && this.canSleep) {
      this.setSleep();
      return true;
    }
    this.energy = e;
    this.vProp0Dir.copy(this.vDir);
    this.vProp0Sq = this.vSq;
    return false;
  }

  public setSleep(): void {
    if (this.asleep) return;
    this.asleep = true;
    this.energy = 0;
    this.vProp0Dir.set(0, 0, 0);
    this.vProp0Sq = 0;
    this.v.set(0, 0, 0);
    this.w.set(0, 0, 0);
    this.vPropDirty = true;
    this.wPropDirty = true;
    this._vStateDirty = true;
    this.vChangedCount++;
  }

  public wakeUp(): void {
    if (this.asleep) {
      this.asleep = false;
      this.energy = Body.wakeUpEnergy;
    }
  }

  public reset(x: number, y: number, z: number): void {
    this.position.set(x, y, z);
    this.v.set(0, 0, 0);
    this.w.set(0, 0, 0);
    this.vProp0Dir.set(0, 0, 0);
    this.vProp0Sq = 0;
    this.acc.copy(PHYSICS.gravity);
    this.rfPower = 0;
    this.rfDir.set(0, 0, 0);
    this.peneOffset.set(0, 0, 0);
    this.penetration = 0;
    this.steppedLenSq = 0;
    this.predictionDirty = false;
    this.vPropDirty = true;
    this.wPropDirty = true;
    this._vStateDirty = true;
    this.vChangedCount++;
    this.wakeUp();
  }

  /** Extended serialization includes rolling-friction & penetration fields for exact mid-shot sync. */
  public serialize(out: number[], includeTransient = false): void {
    out.push(this.uid, this.active ? 1 : 0);
    if (!this.active) return;
    out.push(
      this.acc.x, this.acc.y, this.acc.z,
      this.cdRound,
      this.v.x, this.v.y, this.v.z,
      this.vPropDir.x, this.vPropDir.y, this.vPropDir.z,
      this.vPropSq,
      this.vPropDirty ? 1 : 0,
      this.vChangedCount,
      this.vProp0Dir.x, this.vProp0Dir.y, this.vProp0Dir.z,
      this.vProp0Sq,
      this._vState,
      this._vStateDirty ? 1 : 0,
      this.w.x, this.w.y, this.w.z,
      this.wPropSq,
      this.wPropDirty ? 1 : 0,
      this.position.x, this.position.y, this.position.z,
      this.orientation.x, this.orientation.y, this.orientation.z, this.orientation.w,
      this.predictionDirty ? 1 : 0,
      this.steppedLenSq,
      this.canSleep ? 1 : 0,
      this.asleep ? 1 : 0,
      this.energy
    );
    if (includeTransient) {
      out.push(
        this.rfPower,
        this.rfDir.x, this.rfDir.y, this.rfDir.z,
        this.penetration,
        this.peneOffset.x, this.peneOffset.y, this.peneOffset.z
      );
    }
  }

  public deserialize(arr: ArrayLike<number>, offset: number, includeTransient = false): number {
    // skip uid
    offset++;
    this.active = arr[offset++] !== 0;
    if (!this.active) return offset;
    this.acc.set(arr[offset++], arr[offset++], arr[offset++]);
    this.cdRound = arr[offset++];
    this.v.set(arr[offset++], arr[offset++], arr[offset++]);
    this.vPropDir.set(arr[offset++], arr[offset++], arr[offset++]);
    this.vPropSq = arr[offset++];
    this.vPropDirty = arr[offset++] !== 0;
    this.vChangedCount = arr[offset++];
    this.vProp0Dir.set(arr[offset++], arr[offset++], arr[offset++]);
    this.vProp0Sq = arr[offset++];
    this._vState = arr[offset++];
    this._vStateDirty = arr[offset++] !== 0;
    this.w.set(arr[offset++], arr[offset++], arr[offset++]);
    this.wPropSq = arr[offset++];
    this.wPropDirty = arr[offset++] !== 0;
    this.position.set(arr[offset++], arr[offset++], arr[offset++]);
    this.orientation.set(arr[offset++], arr[offset++], arr[offset++], arr[offset++]);
    this.predictionDirty = arr[offset++] !== 0;
    this.steppedLenSq = arr[offset++];
    this.canSleep = arr[offset++] !== 0;
    this.asleep = arr[offset++] !== 0;
    this.energy = arr[offset++];
    if (includeTransient) {
      this.rfPower = arr[offset++];
      this.rfDir.set(arr[offset++], arr[offset++], arr[offset++]);
      this.penetration = arr[offset++];
      this.peneOffset.set(arr[offset++], arr[offset++], arr[offset++]);
    } else {
      this.rfPower = 0;
      this.rfDir.set(0, 0, 0);
      this.penetration = 0;
      this.peneOffset.set(0, 0, 0);
    }
    return offset;
  }
}

export class Sphere extends Body {
  public readonly radius: number;
  public readonly radiusSq: number;
  public readonly states = {
    position: new Vec3(),
    orientation: new Quaternion(),
  };

  constructor(radius: number, mass: number, x = 0, y = 0, z = 0) {
    super(mass, x, y, z);
    this.radius = radius;
    this.radiusSq = radius * radius;
    const invI = mass > 0 && radius > 0 ? 1 / (0.4 * mass * radius * radius) : 0;
    this.invInertia.setDiagonal(invI, invI, invI);
    this.restitution = PHYSICS.restitution.ball;
    this.friction = PHYSICS.frictionS;
    this.states.position.set(x, y, z);
    this.states.orientation.identity();
  }

  public override getMotion(): number {
    return this.vSq + this.wSq * this.radiusSq;
  }

  public syncStates(alpha: number): void {
    this.states.position.copy(this.position).addScaled(this.v, alpha);
    this.states.orientation.integrateFrom(this.orientation, this.w, alpha);
  }
}

export class Ball extends Sphere {
  public readonly index: number;
  public readonly number: number;
  public readonly spot: Vec3;

  constructor(
    index: number,
    ballNumber: number,
    radius: number,
    mass: number,
    x: number,
    spotY: number,
    z: number
  ) {
    super(radius, mass, x, spotY, z);
    this.index = index;
    this.number = ballNumber;
    this.spot = new Vec3(x, spotY, z);
  }
}
