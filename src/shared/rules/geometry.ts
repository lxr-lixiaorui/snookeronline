import { Vec3 } from '../math.js';
import type { Ball } from '../physics/body.js';

const EPS = Vec3.EPSILON;

export class Plane {
  public normal = new Vec3(0, 1, 0);
  public d = 0;

  public setWithNormalAndPoint(normal: Vec3, point: Vec3): this {
    this.normal.copy(normal).normalize();
    this.d = -this.normal.dot(point);
    return this;
  }

  public setWithPointAnd2Dirs(point: Vec3, dirA: Vec3, dirB: Vec3): this {
    this.normal.crossVectors(dirA, dirB).normalize();
    this.d = -this.normal.dot(point);
    return this;
  }

  public signedDistance(p: Vec3): number {
    return this.normal.dot(p) + this.d;
  }

  public intersectionWithRay(origin: Vec3, dir: Vec3, out: Vec3, maxDist = 9999): boolean {
    const denom = this.normal.dot(dir);
    if (Math.abs(denom) <= EPS) return false;
    let t = -(this.normal.dot(origin) + this.d) / denom;
    if (t < -EPS || t > maxDist) return false;
    if (t < 0) t = 0;
    out.copy(origin).addScaled(dir, t);
    return true;
  }
}

export class SpotArea extends Plane {
  public center = new Vec3();
  public arcDir = new Vec3(-1, 0, 0);
  public diameterDir = new Vec3(0, 0, 1);
  public diameterA = new Vec3();
  public diameterB = new Vec3();
  public geoCenter = new Vec3();
  public radius = 0.29;
  public radiusSq = 0.29 * 0.29;

  public reset(cx: number, cy: number, cz: number, sx: number, sy: number, sz: number, normal: Vec3): this {
    this.center.set(cx, cy, cz);
    this.setWithNormalAndPoint(normal, this.center);
    this.arcDir.set(sx - cx, sy - cy, sz - cz);
    this.radius = this.arcDir.length();
    this.radiusSq = this.radius * this.radius;
    this.arcDir.normalize();
    this.diameterDir.crossVectors(this.normal, this.arcDir).normalize();
    this.diameterA.copy(this.center).addScaled(this.diameterDir, -this.radius);
    this.diameterB.copy(this.center).addScaled(this.diameterDir, this.radius);
    this.geoCenter.copy(this.center).addScaled(this.arcDir, 0.5 * this.radius);
    return this;
  }

  public projectionInside(x: number, y: number, z: number): boolean {
    const dx = x - this.center.x;
    const dy = y - this.center.y;
    const dz = z - this.center.z;
    // Reject if strictly behind the baulk line (toward +X)
    if (dx * this.arcDir.x + dy * this.arcDir.y + dz * this.arcDir.z < 0) return false;
    const dist = this.normal.x * dx + this.normal.y * dy + this.normal.z * dz;
    const px = x - dist * this.normal.x - this.center.x;
    const py = y - dist * this.normal.y - this.center.y;
    const pz = z - dist * this.normal.z - this.center.z;
    return px * px + py * py + pz * pz <= this.radiusSq;
  }
}

export function intersectRaySphere(
  origin: Vec3,
  dir: Vec3,
  center: Vec3,
  radius: number,
  out: [number, number]
): number {
  const ocx = origin.x - center.x;
  const ocy = origin.y - center.y;
  const ocz = origin.z - center.z;
  const b = ocx * dir.x + ocy * dir.y + ocz * dir.z;
  const c = ocx * ocx + ocy * ocy + ocz * ocz - radius * radius;
  const disc = b * b - c;
  if (disc < 0) return 0;
  if (disc <= EPS) {
    out[0] = -b;
    out[1] = -b;
    return 1;
  }
  const sq = Math.sqrt(disc);
  out[0] = -b - sq;
  out[1] = -b + sq;
  return 2;
}

/** Subtracts [cutA, cutB] from sorted flat interval array [a0, b0, a1, b1, ...]. */
export function sectionSub(sections: number[], cutA: number, cutB: number): void {
  let i = 0;
  while (i < sections.length) {
    const a = sections[i];
    const b = sections[i + 1];
    if (cutB <= a + EPS || cutA >= b - EPS) {
      i += 2;
      continue;
    }
    if (cutA <= a + EPS && cutB >= b - EPS) {
      sections.splice(i, 2);
      continue;
    }
    if (cutA > a + EPS && cutB < b - EPS) {
      sections.splice(i + 1, 0, cutA, cutB);
      return;
    }
    if (cutA <= a + EPS) {
      sections[i] = cutB;
      i += 2;
    } else {
      sections[i + 1] = cutA;
      i += 2;
    }
  }
}

export function sectionsBallsAB(
  a: Vec3,
  b: Vec3,
  shiftDir: Vec3,
  balls: Ball[],
  excludeBall: Ball | null,
  clearanceRadius: number,
  outSections: number[]
): boolean {
  const dir = new Vec3().subVectors(b, a);
  const len = dir.length();
  outSections.length = 0;
  if (len <= EPS) return false;
  dir.scale(1 / len);
  outSections.push(0, len);

  let minShift = Number.MAX_VALUE;
  const hit: [number, number] = [0, 0];
  const toBall = new Vec3();

  for (let i = 0; i < balls.length; i++) {
    const ball = balls[i];
    if (!ball.active || ball === excludeBall) continue;
    const n = intersectRaySphere(a, dir, ball.position, clearanceRadius + ball.radius, hit);
    if (n === 2 && hit[1] - hit[0] > EPS) {
      sectionSub(outSections, hit[0], hit[1]);
    }
    toBall.subVectors(a, ball.position);
    const shift = clearanceRadius + ball.radius - toBall.dot(shiftDir);
    if (shift > EPS && shift < minShift) {
      minShift = shift;
    }
  }

  if (outSections.length === 0) {
    outSections.push(minShift < Number.MAX_VALUE ? minShift : clearanceRadius * 2);
    return false;
  }
  return true;
}

export function findClosestTInSections(t: number, sections: number[]): number {
  let bestT = sections[0];
  let bestDist = Number.MAX_VALUE;
  for (let i = 0; i < sections.length; i += 2) {
    const a = sections[i];
    const b = sections[i + 1];
    if (t >= a && t <= b) return t;
    const da = Math.abs(t - a);
    if (da < bestDist) {
      bestDist = da;
      bestT = a;
    }
    const db = Math.abs(t - b);
    if (db < bestDist) {
      bestDist = db;
      bestT = b;
    }
  }
  return bestT;
}

export function findCenterOfLongestInSections(sections: number[], minDiff = 0): number {
  let bestLen = minDiff;
  let bestMid = 0;
  for (let i = 0; i < sections.length; i += 2) {
    const a = sections[i];
    const b = sections[i + 1];
    const len = b - a;
    if (len > bestLen) {
      bestLen = len;
      bestMid = 0.5 * (a + b);
    }
  }
  return bestMid;
}
