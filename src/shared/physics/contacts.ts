import { Mat3, Vec3 } from '../math.js';
import { PHYSICS } from '../constants.js';
import type { Ball } from './body.js';
import type { PooledItem, ObjectPool } from './pool.js';
import type { Polygon } from '../tableGeometry.js';

const _t1 = new Vec3();
const _t2 = new Vec3();
const _rot = new Vec3();
const _skewI = new Mat3();
const _skewJ = new Mat3();
const _delta = new Mat3();
const _tmpMat = new Mat3();
const _tmpMat2 = new Mat3();
const _kMat = new Mat3();

export interface BaseContactLike extends PooledItem {
  next: BaseContactLike | null;
  prev: BaseContactLike | null;
  isSS: boolean;
  markedAsKilled: boolean;
  bi: Ball;
  idi: number;
  idj: number;
  restitution: number;
  friction: number;
  rollingFriction: number;
  toi: number;
  life: number;
  penetration: number;
  readonly normal: Vec3;
  readonly armI: Vec3;
  armLenI: number;
  readonly bounceThreshold: number;
  readonly loc2Wor: Mat3;
  readonly wor2Loc: Mat3;
  readonly locVel2Imp: Mat3;
  getRelativeVelocity(): Vec3;
  getCloseSpeed(): number;
  isOutdated(): boolean;
  free(): void;
}

export class BaseContact implements BaseContactLike {
  public static gt = new Vec3(0, -19 * 2.3 * PHYSICS.stepSize, 0);

  public static updateGt(stepSize: number): void {
    BaseContact.gt.set(
      PHYSICS.gravity.x * 2.3 * stepSize,
      PHYSICS.gravity.y * 2.3 * stepSize,
      PHYSICS.gravity.z * 2.3 * stepSize
    );
  }

  public poolIndex: number;
  public inUse = false;
  protected readonly weakParent: ObjectPool<any> | null;

  public next: BaseContactLike | null = null;
  public prev: BaseContactLike | null = null;
  public isSS = false;
  public markedAsKilled = false;

  public bi: Ball = null as unknown as Ball;
  public idi = -1;
  public idj = -1;
  public cdRoundI = 0;

  public restitution = 0;
  public friction = 0;
  public rollingFriction: number = PHYSICS.rollingFriction;

  public toi = Number.MAX_VALUE;
  public life = 0;
  public penetration = 0;
  public restingCheckPosI = new Vec3();

  protected _normal = new Vec3(0, 1, 0);
  protected normalDirty = true;
  protected useCPNormal = false;

  public armI = new Vec3();
  public armLenI = 0;
  protected armDirty = true;

  protected _bounceThreshold = 0;
  protected btDirty = true;

  protected relativeVelW = new Vec3();
  protected _closeSpeed = 0;
  protected vChangedCountI = -1;

  protected _loc2Wor = new Mat3();
  protected _wor2Loc = new Mat3();
  protected spaceDirty = true;

  protected _locVel2Imp = new Mat3();
  protected impDirty = true;

  constructor(pool: ObjectPool<any> | null, id: number) {
    this.weakParent = pool;
    this.poolIndex = id;
  }

  protected markNormalRelatedDirty(): void {
    this.armDirty = true;
    this.btDirty = true;
    this.spaceDirty = true;
    this.impDirty = true;
    this.vChangedCountI = -1;
  }

  protected updateNormal(): void {
    this.normalDirty = false;
  }

  public get normal(): Vec3 {
    if (this.normalDirty) {
      this.updateNormal();
      this.markNormalRelatedDirty();
    }
    return this._normal;
  }

  public get bounceThreshold(): number {
    if (this.btDirty) {
      this._bounceThreshold = BaseContact.gt.dot(this.normal);
      this.btDirty = false;
    }
    return this._bounceThreshold;
  }

  protected updateSpaceTransform(): void {
    const n = this.normal;
    if (Math.abs(n.x) > Math.abs(n.y)) {
      const inv = 1 / Math.sqrt(n.z * n.z + n.x * n.x);
      _t1.set(n.z * inv, 0, -n.x * inv);
    } else {
      const inv = 1 / Math.sqrt(n.z * n.z + n.y * n.y);
      _t1.set(0, -n.z * inv, n.y * inv);
    }
    _t2.crossVectors(n, _t1);
    this._loc2Wor.setComponents(n, _t1, _t2);
    this._wor2Loc.transposeOf(this._loc2Wor);
    this.spaceDirty = false;
  }

  public get loc2Wor(): Mat3 {
    if (this.normalDirty || this.spaceDirty) {
      if (this.normalDirty) this.normal;
      this.updateSpaceTransform();
    }
    return this._loc2Wor;
  }

  public get wor2Loc(): Mat3 {
    if (this.normalDirty || this.spaceDirty) {
      if (this.normalDirty) this.normal;
      this.updateSpaceTransform();
    }
    return this._wor2Loc;
  }

  protected updateImpulseTransform(): void {
    const w2l = this.wor2Loc;
    const l2w = this.loc2Wor;
    _skewI.setSkewSymmetric(this.armI);
    _tmpMat.multiplyMatrices(_skewI, this.bi.invInertia);
    _delta.multiplyMatrices(_tmpMat, _skewI);
    _delta.data[0] = -_delta.data[0];
    _delta.data[1] = -_delta.data[1];
    _delta.data[2] = -_delta.data[2];
    _delta.data[3] = -_delta.data[3];
    _delta.data[4] = -_delta.data[4];
    _delta.data[5] = -_delta.data[5];
    _delta.data[6] = -_delta.data[6];
    _delta.data[7] = -_delta.data[7];
    _delta.data[8] = -_delta.data[8];

    _tmpMat2.multiplyMatrices(w2l, _delta);
    _kMat.multiplyMatrices(_tmpMat2, l2w);
    _kMat.data[0] += this.bi.invMass;
    _kMat.data[4] += this.bi.invMass;
    _kMat.data[8] += this.bi.invMass;

    this._locVel2Imp.setInverseOf(_kMat);
    this.impDirty = false;
  }

  public get locVel2Imp(): Mat3 {
    if (this.normalDirty) this.normal;
    if (this.armDirty) this.updateArms();
    if (this.impDirty) this.updateImpulseTransform();
    return this._locVel2Imp;
  }

  protected updateArms(): void {
    this.armDirty = false;
  }

  public getRelativeVelocity(): Vec3 {
    if (this.normalDirty) this.normal;
    if (this.armDirty) this.updateArms();
    _rot.crossVectors(this.bi.w, this.armI);
    this.relativeVelW.addVectors(this.bi.v, _rot);
    this._closeSpeed = this.relativeVelW.dot(this.normal);
    this.vChangedCountI = this.bi.vChangedCount;
    return this.relativeVelW;
  }

  public getCloseSpeed(): number {
    if (this.normalDirty || this.vChangedCountI !== this.bi.vChangedCount) {
      this.getRelativeVelocity();
    }
    return this._closeSpeed;
  }

  public isOutdated(): boolean {
    return this.cdRoundI !== this.bi.cdRound || this.markedAsKilled;
  }

  public free(): void {
    this.next = null;
    this.prev = null;
    if (this.weakParent) {
      this.weakParent.free(this);
    }
  }
}

export class SPContact extends BaseContact {
  public bj: Polygon = null as unknown as Polygon;
  public contactPoint = new Vec3();

  constructor(pool: ObjectPool<SPContact> | null, id: number) {
    super(pool, id);
    this.isSS = false;
    this.rollingFriction = PHYSICS.rollingFriction;
  }

  private setupBase(bi: Ball, bj: Polygon): void {
    this.bi = bi;
    this.bj = bj;
    this.idi = bi.uid;
    this.idj = bj.uid;
    this.cdRoundI = bi.cdRound;
    this.restitution = Math.min(bi.restitution, bj.restitution);
    this.friction = Math.max(bi.friction, bj.friction);
    this.markedAsKilled = false;
    this.next = null;
    this.prev = null;
    this.markNormalRelatedDirty();
  }

  public resetPendingWithToiPeneNormal(
    bi: Ball,
    bj: Polygon,
    toi: number,
    pen: number,
    normal: Vec3
  ): void {
    this.setupBase(bi, bj);
    this.toi = toi;
    this.life = 0;
    this.penetration = pen;
    this._normal.copy(normal);
    this.normalDirty = false;
    this.useCPNormal = false;
  }

  public resetPendingWithToiPeneCP(
    bi: Ball,
    bj: Polygon,
    toi: number,
    pen: number,
    cp: Vec3
  ): void {
    this.setupBase(bi, bj);
    this.toi = toi;
    this.life = 0;
    this.penetration = pen;
    this.contactPoint.copy(cp);
    this.normalDirty = true;
    this.useCPNormal = true;
  }

  public resetRestingWithPeneNormal(pen: number, normal: Vec3): void {
    this.penetration = pen;
    this._normal.copy(normal);
    this.normalDirty = false;
    this.useCPNormal = false;
    this.restingCheckPosI.copy(this.bi.position);
    this.markNormalRelatedDirty();
  }

  public resetRestingWithPeneCP(pen: number, cp: Vec3): void {
    this.penetration = pen;
    this.contactPoint.copy(cp);
    this.normalDirty = true;
    this.useCPNormal = true;
    this.restingCheckPosI.copy(this.bi.position);
    this.markNormalRelatedDirty();
  }

  public startResting(): void {
    this.restingCheckPosI.copy(this.bi.position);
    this.normalDirty = this.useCPNormal;
    this.markNormalRelatedDirty();
  }

  public needsUpdateResting(): boolean {
    return !this.restingCheckPosI.almostEquals(this.bi.position);
  }

  protected override updateNormal(): void {
    if (this.useCPNormal) {
      if (this.bj.hasCustomNormalHandler && this.bj.customNormalHandler) {
        this.bj.customNormalHandler(this.contactPoint, this._normal);
      } else {
        this._normal.subVectors(this.bi.position, this.contactPoint);
        const lenSq = this._normal.lengthSq();
        if (lenSq < Vec3.EPSILON * Vec3.EPSILON) {
          this._normal.copy(this.bj.normal);
        } else {
          this._normal.scale(1 / Math.sqrt(lenSq));
        }
      }
    }
    this.normalDirty = false;
  }

  protected override updateArms(): void {
    this.armLenI = this.bi.radius;
    this.armI.scaleVectors(this.normal, -this.bi.radius);
    this.armDirty = false;
  }
}

export class SSContact extends BaseContact {
  public bj: Ball = null as unknown as Ball;
  public cdRoundJ = 0;
  public vChangedCountJ = -1;
  public restingCheckPosJ = new Vec3();
  public armJ = new Vec3();
  public armLenJ = 0;

  constructor(pool: ObjectPool<SSContact> | null, id: number) {
    super(pool, id);
    this.isSS = true;
    this.rollingFriction = 0;
  }

  public resetPendingWithToiPene(bi: Ball, bj: Ball, toi: number, pen: number): void {
    this.bi = bi;
    this.bj = bj;
    this.idi = bi.uid;
    this.idj = bj.uid;
    this.cdRoundI = bi.cdRound;
    this.cdRoundJ = bj.cdRound;
    this.restitution = Math.min(bi.restitution, bj.restitution);
    this.friction = Math.max(bi.friction, bj.friction);
    this.toi = toi;
    this.life = 0;
    this.penetration = pen;
    this.markedAsKilled = false;
    this.next = null;
    this.prev = null;
    this.normalDirty = true;
    this.vChangedCountJ = -1;
    this.markNormalRelatedDirty();
  }

  public resetRestingWithPene(pen: number): void {
    this.penetration = pen;
    this.restingCheckPosI.copy(this.bi.position);
    this.restingCheckPosJ.copy(this.bj.position);
    this.normalDirty = true;
    this.vChangedCountJ = -1;
    this.markNormalRelatedDirty();
  }

  public startResting(): void {
    this.restingCheckPosI.copy(this.bi.position);
    this.restingCheckPosJ.copy(this.bj.position);
    this.normalDirty = true;
    this.vChangedCountJ = -1;
    this.markNormalRelatedDirty();
  }

  public needsUpdateResting(): boolean {
    return (
      !this.restingCheckPosI.almostEquals(this.bi.position) ||
      !this.restingCheckPosJ.almostEquals(this.bj.position)
    );
  }

  protected override updateNormal(): void {
    this._normal.subVectors(this.bi.position, this.bj.position);
    const lenSq = this._normal.lengthSq();
    if (lenSq < Vec3.EPSILON * Vec3.EPSILON) {
      this._normal.set(0, 1, 0);
    } else {
      this._normal.scale(1 / Math.sqrt(lenSq));
    }
    this.normalDirty = false;
  }

  protected override updateArms(): void {
    const n = this.normal;
    this.armLenI = this.bi.radius;
    this.armI.scaleVectors(n, -this.bi.radius);
    this.armLenJ = this.bj.radius;
    this.armJ.scaleVectors(n, this.bj.radius);
    this.armDirty = false;
  }

  protected override updateImpulseTransform(): void {
    const w2l = this.wor2Loc;
    const l2w = this.loc2Wor;

    _skewI.setSkewSymmetric(this.armI);
    _tmpMat.multiplyMatrices(_skewI, this.bi.invInertia);
    _delta.multiplyMatrices(_tmpMat, _skewI);
    for (let k = 0; k < 9; k++) _delta.data[k] = -_delta.data[k];

    _skewJ.setSkewSymmetric(this.armJ);
    _tmpMat.multiplyMatrices(_skewJ, this.bj.invInertia);
    _tmpMat2.multiplyMatrices(_tmpMat, _skewJ);
    for (let k = 0; k < 9; k++) _delta.data[k] -= _tmpMat2.data[k];

    _tmpMat2.multiplyMatrices(w2l, _delta);
    _kMat.multiplyMatrices(_tmpMat2, l2w);
    const invSum = this.bi.invMass + this.bj.invMass;
    _kMat.data[0] += invSum;
    _kMat.data[4] += invSum;
    _kMat.data[8] += invSum;

    this._locVel2Imp.setInverseOf(_kMat);
    this.impDirty = false;
  }

  public override getRelativeVelocity(): Vec3 {
    if (this.normalDirty) this.normal;
    if (this.armDirty) this.updateArms();
    _rot.crossVectors(this.bi.w, this.armI);
    this.relativeVelW.addVectors(this.bi.v, _rot);
    _rot.crossVectors(this.bj.w, this.armJ);
    this.relativeVelW.sub(this.bj.v).sub(_rot);
    this._closeSpeed = this.relativeVelW.dot(this.normal);
    this.vChangedCountI = this.bi.vChangedCount;
    this.vChangedCountJ = this.bj.vChangedCount;
    return this.relativeVelW;
  }

  public override getCloseSpeed(): number {
    if (
      this.normalDirty ||
      this.vChangedCountI !== this.bi.vChangedCount ||
      this.vChangedCountJ !== this.bj.vChangedCount
    ) {
      this.getRelativeVelocity();
    }
    return this._closeSpeed;
  }

  public override isOutdated(): boolean {
    return (
      this.cdRoundI !== this.bi.cdRound ||
      this.cdRoundJ !== this.bj.cdRound ||
      this.markedAsKilled
    );
  }
}

export class TipContact extends SSContact {
  private readonly fakeTip: Ball;

  constructor(tipMass = PHYSICS.tipMass) {
    super(null, 0);
    this.isSS = false;
    this.rollingFriction = 0;
    this.restitution = PHYSICS.tipRestitution;
    this.friction = PHYSICS.tipFriction;
    this.fakeTip = {
      v: new Vec3(),
      w: new Vec3(),
      radius: 0,
      mass: tipMass,
      invMass: tipMass > 0 ? 1 / tipMass : 0,
      invInertia: new Mat3().setDiagonal(0, 0, 0),
    } as unknown as Ball;
    this.bj = this.fakeTip;
  }

  public resetTip(ball: Ball, strokeVars: ArrayLike<number>): void {
    // strokeVars: [kissX, kissY, kissZ, dirX, dirY, dirZ, speed, tipRadius]
    this.bi = ball;
    this.bj = this.fakeTip;
    (this.fakeTip as { radius: number }).radius = strokeVars[7];
    const spd = strokeVars[6];
    this.fakeTip.v.set(strokeVars[3] * spd, strokeVars[4] * spd, strokeVars[5] * spd);
    this._normal
      .set(
        ball.position.x - strokeVars[0],
        ball.position.y - strokeVars[1],
        ball.position.z - strokeVars[2]
      )
      .normalize();
    this.normalDirty = false;
    this.restitution = PHYSICS.tipRestitution;
    this.friction = PHYSICS.tipFriction;
    this.rollingFriction = 0;
    this.markNormalRelatedDirty();
  }

  public releaseBall(): void {
    this.bi = null as unknown as Ball;
  }
}
