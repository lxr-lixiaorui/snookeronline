import { Vec3 } from '../math.js';
import { PHYSICS } from '../constants.js';
import type { BaseContactLike, SSContact } from './contacts.js';
import type { Island, IslandList } from './islands.js';

const _desiredDV = new Vec3();
const _impLoc = new Vec3();
const _impWorld = new Vec3();
const _locVel = new Vec3();
const _pene = new Vec3();

export class ContactSolver {
  public static readonly shared = new ContactSolver();

  public solveContact(c: BaseContactLike): void {
    const relVel = c.getRelativeVelocity();
    c.wor2Loc.transform(relVel, _locVel);
    const r = _locVel.x >= c.bounceThreshold ? -_locVel.x : (-1 - c.restitution) * _locVel.x;
    _desiredDV.set(r, -_locVel.y, -_locVel.z);
    c.locVel2Imp.transform(_desiredDV, _impLoc);

    const tLen = Math.sqrt(_impLoc.y * _impLoc.y + _impLoc.z * _impLoc.z);
    const maxT = _impLoc.x * c.friction;
    if (tLen > maxT && tLen > Vec3.EPSILON) {
      const s = maxT / tLen;
      _impLoc.y *= s;
      _impLoc.z *= s;
    }

    const rf = _impLoc.x * c.rollingFriction;
    c.loc2Wor.transform(_impLoc, _impWorld);
    c.bi.applyImpulseAtPoint(_impWorld, c.armI, c.armLenI > 0 ? rf / c.armLenI : 0);
    if (c.isSS) {
      const ssc = c as SSContact;
      _impWorld.negate();
      ssc.bj.applyImpulseAtPoint(_impWorld, ssc.armJ, ssc.armLenJ > 0 ? rf / ssc.armLenJ : 0);
    }
  }

  protected onContactSolved(_c: BaseContactLike): void {
    // hook for PredictorSolver
  }

  protected shouldAbortIsland(): boolean {
    return false;
  }

  public solveIsland(isl: Island): number {
    let solved = 0;
    const maxIter = PHYSICS.maxIter;
    const nItems = isl.totalItems;
    if (nItems === 0) return 0;

    for (let iter = 0; iter < maxIter; iter++) {
      let didAny = false;
      for (let step = 0; step < nItems; step++) {
        let worst: BaseContactLike | null = null;
        let worstSpd = -Vec3.EPSILON;
        let cur = isl.itemEntry;
        while (cur) {
          const spd = cur.getCloseSpeed();
          if (spd < worstSpd) {
            worstSpd = spd;
            worst = cur;
          }
          cur = cur.next;
        }
        if (!worst) break;
        this.solveContact(worst);
        this.onContactSolved(worst);
        solved++;
        didAny = true;
        if (this.shouldAbortIsland()) break;
        if (nItems === 1) break;
      }
      if (!didAny || this.shouldAbortIsland()) break;
    }

    // Penetration resolution (PCOL applies 0.5 even for static SP contacts!)
    let cur = isl.itemEntry;
    while (cur) {
      if (cur.penetration < -Vec3.EPSILON) {
        _pene.scaleVectors(cur.normal, PHYSICS.penetrationFactor * (-cur.penetration));
        cur.bi.addPeneOffset(cur.penetration, _pene);
        if (cur.isSS) {
          _pene.negate();
          (cur as SSContact).bj.addPeneOffset(cur.penetration, _pene);
        }
      }
      cur = cur.next;
    }

    return solved;
  }

  public solveList(islands: IslandList, solveAll: boolean): number {
    let total = 0;
    let isl = islands.entry;
    while (isl) {
      if (solveAll || isl.dirty) {
        isl.dirty = false;
        total += this.solveIsland(isl);
      }
      isl = isl.next;
    }
    return total;
  }
}

export class PredictorSolver extends ContactSolver {
  public static readonly sharedPredictor = new PredictorSolver();
  public interrupt = false;
  private callback: ((c: BaseContactLike) => void) | null = null;

  public reset(cb: (c: BaseContactLike) => void): void {
    this.interrupt = false;
    this.callback = cb;
  }

  protected override onContactSolved(c: BaseContactLike): void {
    if (this.callback) {
      this.callback(c);
    }
  }

  protected override shouldAbortIsland(): boolean {
    return this.interrupt;
  }
}
