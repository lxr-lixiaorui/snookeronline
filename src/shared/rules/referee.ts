import {
  BallOn,
  D_AREA,
  FoulCode,
  type GContext,
  type RefResult,
} from '../constants.js';
import { Vec3 } from '../math.js';
import type { Ball } from '../physics/body.js';
import {
  SpotArea,
  findCenterOfLongestInSections,
  findClosestTInSections,
  sectionsBallsAB,
} from './geometry.js';
import type { SnookerSimulator } from './simulator.js';

/** Faithful clean-room recreation of PCOL's std-sno referee (mod_054.js). */
export class StandardSnookerReferee {
  public readonly dArea = new SpotArea();
  private tableMinX = -1.7969;
  private tableMaxX = 1.7969;
  private tableCenterZ = 0;

  public syncAreaWithSimulator(sim: SnookerSimulator): void {
    const mesh = sim.meshBody;
    if (!mesh) return;
    const g = mesh.groundPolygon;
    const cx = g.centerPosition.x;
    const cy = g.centerPosition.y;
    const cz = g.centerPosition.z;
    this.tableMinX = cx - 0.5 * g.size.x;
    this.tableMaxX = cx + 0.5 * g.size.x;
    this.tableCenterZ = cz;
    this.dArea.reset(D_AREA.cx, cy, D_AREA.cz, D_AREA.sx, cy, D_AREA.sz, g.normal);
  }

  public resetGContext(ctx: GContext): void {
    ctx.inHand = 2;
    ctx.ballOn = BallOn.RED;
  }

  public projectionInsideValidRegion(x: number, y: number, z: number): boolean {
    return this.dArea.projectionInside(x, y, z);
  }

  public getValidRegionGeoCenter(): Vec3 {
    return this.dArea.geoCenter;
  }

  public countActiveReds(sim: SnookerSimulator): number {
    let count = 0;
    const balls = sim.getBalls();
    for (let i = 0; i < balls.length; i++) {
      if (balls[i].number === 1 && balls[i].active) count++;
    }
    return count;
  }

  public checkResult(ctx: GContext, sim: SnookerSimulator, refRes: RefResult): void {
    refRes.score = 0;
    refRes.foulCode = 0;
    const res = sim.result;
    let potPoints = 0;
    const firstKissNum = sim.getBallAtIndex(res.firstKissIndex).number;

    // Editor / free-practice mode
    if (ctx.ballOn === BallOn.EDITOR_FREE) {
      this.liveRespot(res.pottedIndices, res.outOfBoundsIndices, sim);
      ctx.inHand = 1;
      return;
    }

    // 1. First-hit validation
    let firstHitPenalty = 0;
    let legalTargetNum = 0;
    if (ctx.ballOn === BallOn.COLOR_ALL) {
      if (firstKissNum <= 1) {
        refRes.foulCode |= firstKissNum === 0 ? FoulCode.MISS_TARGET : FoulCode.ILLEGAL_FIRST_HIT;
        firstHitPenalty = -7;
      } else {
        legalTargetNum = firstKissNum;
      }
    } else {
      if (Math.pow(2, firstKissNum) !== ctx.ballOn) {
        refRes.foulCode |= firstKissNum === 0 ? FoulCode.MISS_TARGET : FoulCode.ILLEGAL_FIRST_HIT;
        firstHitPenalty = Math.min(-firstKissNum, -Math.log2(ctx.ballOn), -4);
      } else {
        legalTargetNum = firstKissNum;
      }
    }

    // 2. Out-of-bounds validation
    let oobPenalty = 0;
    for (const idx of res.outOfBoundsIndices) {
      const num = sim.getBallAtIndex(idx).number;
      oobPenalty = Math.min(oobPenalty, -num, -legalTargetNum, -4);
      refRes.foulCode |= FoulCode.OFF_TABLE;
    }

    // 3. Potted balls validation
    let potPenalty = 0;
    for (const idx of res.pottedIndices) {
      const num = sim.getBallAtIndex(idx).number;
      if (num !== 0 && num === legalTargetNum) {
        potPoints += num;
      } else {
        potPenalty = Math.min(potPenalty, -num, -legalTargetNum, -4);
        refRes.foulCode |= num === 0 ? FoulCode.POTTING_CUE_BALL : FoulCode.ILLEGAL_POTTING;
      }
    }

    // 4. Final score
    const minPenalty = Math.min(firstHitPenalty, oobPenalty, potPenalty);
    refRes.score = minPenalty === 0 ? potPoints : minPenalty;

    // 5. Post-shot transitions & respots
    ctx.inHand = 0;
    if (ctx.ballOn === BallOn.BLACK && refRes.score !== 0) {
      ctx.ballOn = BallOn.GAME_OVER;
    } else {
      if (refRes.score <= 0 || ctx.ballOn === BallOn.RED || ctx.ballOn === BallOn.COLOR_ALL) {
        if (!sim.getBallAtIndex(0).active) {
          ctx.inHand = 2;
        }
        this.liveRespot(res.pottedIndices, res.outOfBoundsIndices, sim);
      }
      if (refRes.score > 0) {
        if (ctx.ballOn === BallOn.RED) {
          ctx.ballOn = BallOn.COLOR_ALL;
        } else if (ctx.ballOn === BallOn.COLOR_ALL) {
          ctx.ballOn = this.countActiveReds(sim) === 0 ? BallOn.YELLOW : BallOn.RED;
        } else {
          ctx.ballOn = ctx.ballOn << 1;
        }
      } else if (ctx.ballOn === BallOn.RED || ctx.ballOn === BallOn.COLOR_ALL) {
        ctx.ballOn = this.countActiveReds(sim) === 0 ? BallOn.YELLOW : BallOn.RED;
      }
    }
  }

  private liveRespot(
    pottedIndices: number[],
    oobIndices: number[],
    sim: SnookerSimulator
  ): void {
    const colorsToRespot: Ball[] = [];
    let needCueRespot = false;
    const seen = new Set<number>();

    const collect = (list: number[]) => {
      for (const idx of list) {
        if (seen.has(idx)) continue;
        seen.add(idx);
        const b = sim.getBallAtIndex(idx);
        if (b.number === 0) needCueRespot = true;
        else if (b.number > 1) colorsToRespot.push(b);
      }
    };
    collect(pottedIndices);
    collect(oobIndices);

    if (colorsToRespot.length > 0) {
      this.liveRespotColorBalls(colorsToRespot, sim);
    }
    if (needCueRespot) {
      this.liveRespotCueBall(sim);
    }
  }

  private liveRespotColorBalls(ballsToRespot: Ball[], sim: SnookerSimulator): void {
    const clearance = 1.05 * sim.ballRadius;
    const occupiedSpots = new Uint8Array(8);

    // Pass 1: own spot (reverse order)
    for (let i = ballsToRespot.length - 1; i >= 0; i--) {
      const b = ballsToRespot[i];
      if (!sim.touchBalls(b.index, b.spot, clearance)) {
        sim.respotIndexDefault(b.index);
        ballsToRespot.splice(i, 1);
      }
      occupiedSpots[b.number] = 1;
    }

    if (ballsToRespot.length === 0) return;

    // Pass 2: highest available color spot (Black 7 -> Yellow 2)
    ballsToRespot.sort((a, b) => a.number - b.number);
    const allBalls = sim.getBalls();
    for (let i = allBalls.length - 1; i >= 0 && ballsToRespot.length > 0; i--) {
      const spotBall = allBalls[i];
      if (spotBall.number < 2) break;
      if (occupiedSpots[spotBall.number]) continue;
      const waiting = ballsToRespot[ballsToRespot.length - 1];
      if (!sim.touchBalls(waiting.index, spotBall.spot, clearance)) {
        ballsToRespot.pop();
        sim.respotIndexXYZ(waiting.index, spotBall.spot.x, spotBall.spot.y, spotBall.spot.z);
        occupiedSpots[spotBall.number] = 1;
      }
    }

    // Pass 3: full X-axis line search (closest to own spot), shifting +Z up to 10 times
    const h = new Vec3();
    const c = new Vec3();
    const sections: number[] = [];
    for (let i = ballsToRespot.length - 1; i >= 0; i--) {
      const b = ballsToRespot[i];
      h.set(this.tableMinX + clearance, b.spot.y, b.spot.z);
      c.set(this.tableMaxX - clearance, b.spot.y, b.spot.z);
      let placed = false;
      for (let attempt = 0; attempt < 10; attempt++) {
        if (sectionsBallsAB(h, c, Vec3.UNIT_Z, allBalls, b, clearance, sections)) {
          const t = findClosestTInSections(b.spot.x - h.x, sections);
          sim.respotIndexXYZ(b.index, h.x + t, h.y, h.z);
          placed = true;
          break;
        }
        const shift = sections[0];
        h.z += shift;
        c.z += shift;
        if (Math.abs(h.z - this.tableCenterZ) > 0.86) break;
      }
      if (!placed) {
        sim.respotIndexDefault(b.index);
      }
    }
  }

  private liveRespotCueBall(sim: SnookerSimulator): void {
    const cue = sim.getBallAtIndex(0);
    const clearance = 1.05 * sim.ballRadius;
    if (!sim.touchBalls(0, cue.spot, clearance)) {
      sim.respotIndexDefault(0);
      return;
    }

    const allBalls = sim.getBalls();
    const a = new Vec3(this.dArea.diameterA.x, cue.spot.y, this.dArea.diameterA.z);
    const b = new Vec3(this.dArea.diameterB.x, cue.spot.y, this.dArea.diameterB.z);
    const dir = new Vec3();
    const sections: number[] = [];
    let depth = 0;
    const R = this.dArea.radius;

    while (depth <= R) {
      if (sectionsBallsAB(a, b, this.dArea.arcDir, allBalls, cue, clearance, sections)) {
        const t = findCenterOfLongestInSections(sections, 0);
        dir.subVectors(b, a).normalize();
        sim.respotIndexXYZ(0, a.x + dir.x * t, cue.spot.y, a.z + dir.z * t);
        return;
      }
      const step = Math.max(sections[0], sim.ballRadius * 0.25);
      depth += step;
      if (depth > R) break;
      const halfSpan = Math.sqrt(Math.max(0, R * R - depth * depth));
      a.copy(this.dArea.center).addScaled(this.dArea.arcDir, depth).addScaled(this.dArea.diameterDir, -halfSpan);
      b.copy(this.dArea.center).addScaled(this.dArea.arcDir, depth).addScaled(this.dArea.diameterDir, halfSpan);
      a.y = cue.spot.y;
      b.y = cue.spot.y;
    }
    sim.respotIndexDefault(0);
  }
}
