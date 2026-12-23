import { Vec3 } from '../math.js';
import { PHYSICS } from '../constants.js';
import type { Ball } from './body.js';
import type { Edge, MeshBody, Polygon } from '../tableGeometry.js';
import type { SPContact, SSContact } from './contacts.js';
import type { ObjectPool } from './pool.js';
import type { IslandList } from './islands.js';
import type { PendingContactStack } from './pendingStack.js';

const EPS = Vec3.EPSILON;
const _v0 = new Vec3();
const _v1 = new Vec3();
const _v2 = new Vec3();
const _v3 = new Vec3();
const _v4 = new Vec3();
const _cp = new Vec3();
const _p = new Vec3();
const _negV = new Vec3();

export function pRaySphereToi(
  dir: Vec3,
  dirSq: number,
  sphereMinusOrigin: Vec3,
  dSq: number,
  rSq: number
): number {
  const b = sphereMinusOrigin.dot(dir);
  const c = dSq - rSq;
  if (c > 0 && b > 0) return Number.MAX_VALUE;
  const disc = b * b - dirSq * c;
  if (disc <= 0) return Number.MAX_VALUE;
  const t = (-b - Math.sqrt(disc)) / dirSq;
  return t < EPS ? 0 : t;
}

function raySphereHits(
  origin: Vec3,
  dir: Vec3,
  dirSq: number,
  center: Vec3,
  rSq: number
): boolean {
  _v4.subVectors(center, origin);
  const a = _v4.dot(dir);
  const o = _v4.lengthSq() - rSq;
  if (a < 0 && o > 0) return false;
  return a * a - dirSq * o >= 0;
}

export function pointInPolygon(edges: Edge[], edgeXNormals: Vec3[], point: Vec3): boolean {
  let sign = 0;
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    _v3.subVectors(point, e.va);
    const s = edgeXNormals[i].dot(_v3);
    if (i === 0) {
      sign = s > 0 ? 1 : -1;
    } else if ((s > 0 ? 1 : -1) !== sign) {
      return false;
    }
  }
  return true;
}

export function closestPointOnEdges(edges: Edge[], point: Vec3, out: Vec3): number {
  let minDistSq = Number.MAX_VALUE;
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    _v3.subVectors(point, e.va);
    let t = e.abDotAb > EPS ? _v3.dot(e.vab) / e.abDotAb : 0;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    _v2.copy(e.va).addScaled(e.vab, t);
    const dSq = _v2.distanceToSq(point);
    if (dSq < minDistSq) {
      minDistSq = dSq;
      out.copy(_v2);
    }
  }
  return minDistSq;
}

export function dcdSS(contact: SSContact): boolean {
  const bi = contact.bi;
  const bj = contact.bj;
  _v0.subVectors(bi.position, bj.position);
  const distSq = _v0.lengthSq();
  const rSum = bi.radius + bj.radius;
  if (distSq - rSum * rSum > EPS) return false;
  const dist = Math.sqrt(distSq);
  contact.resetRestingWithPene(0.5 * (dist - rSum));
  return true;
}

export function dcdSP(contact: SPContact): boolean {
  const ball = contact.bi;
  const poly = contact.bj;
  const d = poly.distanceFromPointToPlane(ball.position);
  const h = d - ball.radius;
  if (h > EPS || h < EPS - 2 * ball.radius) return false;
  if (pointInPolygon(poly.edges, poly.edgeXNormals, ball.position)) {
    if (poly.hasCustomNormalHandler) {
      contact.resetRestingWithPeneCP(h, ball.position);
    } else {
      contact.resetRestingWithPeneNormal(h, poly.normal);
    }
    return true;
  }
  const dSq = closestPointOnEdges(poly.edges, ball.position, _cp);
  if (dSq - ball.radiusSq > EPS) return false;
  contact.resetRestingWithPeneCP(Math.sqrt(dSq) - ball.radius, _cp);
  return true;
}

export function ccdSS(
  bi: Ball,
  bj: Ball,
  maxToi: number,
  pool: ObjectPool<SSContact>,
  out: PendingContactStack
): boolean {
  _v0.subVectors(bi.position, bj.position);
  _v1.subVectors(bi.v, bj.v);
  if (_v1.dot(_v0) > 0) return false;
  const rSum = bi.radius + bj.radius;
  const rSumSq = rSum * rSum;
  const dSq = _v0.lengthSq();
  if (dSq < rSumSq) {
    const c = pool.alloc();
    c.resetPendingWithToiPene(bi, bj, 0, 0.5 * (Math.sqrt(dSq) - rSum));
    out.add(c);
    return true;
  }
  const vSq = _v1.lengthSq();
  if (vSq < EPS) return false;
  // Note: sphereMinusOrigin = bj.pos - bi.pos = -relPos; wait verify sign!
  // Let's check exact PCOL math: |relPos + relVel * t|^2 = rSum^2
  // => relVel^2 t^2 + 2 relPos.relVel t + (relPos^2 - rSum^2) = 0
  // Using pRaySphereToi(dir=relVel, sphereMinusOrigin=relPos): b = relPos.relVel < 0 => t = (-b - sqrt(disc))/dirSq > 0!
  const t = pRaySphereToi(_v1, vSq, _v0, dSq, rSumSq);
  if (t < maxToi) {
    const c = pool.alloc();
    c.resetPendingWithToiPene(bi, bj, t, 0);
    out.add(c);
    return true;
  }
  return false;
}

export function ccdSSSingle(
  contact: SSContact,
  maxToi: number
): boolean {
  const bi = contact.bi;
  const bj = contact.bj;
  _v0.subVectors(bi.position, bj.position);
  _v1.subVectors(bi.v, bj.v);
  if (_v1.dot(_v0) > 0) return false;
  const rSum = bi.radius + bj.radius;
  const rSumSq = rSum * rSum;
  const dSq = _v0.lengthSq();
  if (dSq < rSumSq) {
    contact.resetPendingWithToiPene(bi, bj, 0, 0.5 * (Math.sqrt(dSq) - rSum));
    return true;
  }
  const vSq = _v1.lengthSq();
  if (vSq < EPS) return false;
  const t = pRaySphereToi(_v1, vSq, _v0, dSq, rSumSq);
  if (t < maxToi) {
    contact.resetPendingWithToiPene(bi, bj, t, 0);
    return true;
  }
  return false;
}

export function ccdSP(
  ball: Ball,
  poly: Polygon,
  maxToi: number,
  outContact: SPContact | null,
  pool: ObjectPool<SPContact> | null
): { hit: boolean; toi: number; contact: SPContact | null } {
  if (ball.collisionMask & poly.collisionGroup) {
    return { hit: false, toi: Number.MAX_VALUE, contact: null };
  }
  const vSq = ball.vSq;
  if (vSq === 0) return { hit: false, toi: Number.MAX_VALUE, contact: null };

  if (poly.bR !== 0) {
    const combinedR = ball.radius + poly.bR;
    if (!raySphereHits(ball.position, ball.v, vSq, poly.bCenter, combinedR * combinedR)) {
      return { hit: false, toi: Number.MAX_VALUE, contact: null };
    }
  }

  const d = poly.distanceFromPointToPlane(ball.position);
  const r = ball.radius;

  // Back-face cull
  if (d <= EPS - r) return { hit: false, toi: Number.MAX_VALUE, contact: null };

  if (d - r >= -EPS) {
    // Far branch
    const vn = ball.v.dot(poly.normal);
    if (vn >= 0) return { hit: false, toi: Number.MAX_VALUE, contact: null };
    let t = (r - d) / vn;
    if (t < EPS) t = 0;
    if (t > maxToi) return { hit: false, toi: Number.MAX_VALUE, contact: null };
    _p.copy(ball.position).addScaled(ball.v, t).addScaled(poly.normal, -r);
    if (pointInPolygon(poly.edges, poly.edgeXNormals, _p)) {
      const c = outContact ?? pool!.alloc();
      if (poly.hasCustomNormalHandler) {
        c.resetPendingWithToiPeneCP(ball, poly, t, 0, _p);
      } else {
        c.resetPendingWithToiPeneNormal(ball, poly, t, 0, poly.normal);
      }
      return { hit: true, toi: t, contact: c };
    }
    // Edge / vertex fallback (faithful to PCOL)
    closestPointOnEdges(poly.edges, _p, _cp);
    _v0.subVectors(_cp, ball.position);
    _negV.copy(ball.v).negate();
    const te = pRaySphereToi(_negV, vSq, _v0, _v0.lengthSq(), ball.radiusSq);
    if (te <= maxToi && te !== Number.MAX_VALUE) {
      const c = outContact ?? pool!.alloc();
      c.resetPendingWithToiPeneCP(ball, poly, te, 0, _cp);
      return { hit: true, toi: te, contact: c };
    }
    return { hit: false, toi: Number.MAX_VALUE, contact: null };
  }

  // Near branch: EPS - r < d < r - EPS
  _p.copy(ball.position).addScaled(poly.normal, -r);
  if (pointInPolygon(poly.edges, poly.edgeXNormals, _p)) {
    const c = outContact ?? pool!.alloc();
    if (poly.hasCustomNormalHandler) {
      c.resetPendingWithToiPeneCP(ball, poly, 0, d - r, _p);
    } else {
      c.resetPendingWithToiPeneNormal(ball, poly, 0, d - r, poly.normal);
    }
    return { hit: true, toi: 0, contact: c };
  }

  const dSq = closestPointOnEdges(poly.edges, _p, _cp);
  _v0.subVectors(_cp, ball.position);
  const cpDistSq = _v0.lengthSq();
  if (cpDistSq <= ball.radiusSq) {
    const c = outContact ?? pool!.alloc();
    c.resetPendingWithToiPeneCP(ball, poly, 0, Math.sqrt(cpDistSq) - r, _cp);
    return { hit: true, toi: 0, contact: c };
  }
  if (dSq >= 0) {
    _negV.copy(ball.v).negate();
    const te = pRaySphereToi(_negV, vSq, _v0, cpDistSq, ball.radiusSq);
    if (te <= maxToi && te !== Number.MAX_VALUE) {
      const c = outContact ?? pool!.alloc();
      c.resetPendingWithToiPeneCP(ball, poly, te, 0, _cp);
      return { hit: true, toi: te, contact: c };
    }
  }
  return { hit: false, toi: Number.MAX_VALUE, contact: null };
}

export function initIslands(
  balls: Ball[],
  meshBody: MeshBody,
  spPool: ObjectPool<SPContact>,
  ssPool: ObjectPool<SSContact>,
  islands: IslandList
): void {
  const n = balls.length;
  for (let i = 0; i < n; i++) {
    const bi = balls[i];
    if (!bi.active) continue;
    // Sphere - Polygon
    for (let g = 0; g < meshBody.groups.length; g++) {
      const polys = meshBody.groups[g].polys;
      for (let p = 0; p < polys.length; p++) {
        const poly = polys[p];
        if (bi.collisionMask & poly.collisionGroup) continue;
        const c = spPool.alloc();
        c.bi = bi;
        c.bj = poly;
        c.idi = bi.uid;
        c.idj = poly.uid;
        c.cdRoundI = bi.cdRound;
        c.restitution = Math.min(bi.restitution, poly.restitution);
        c.friction = Math.max(bi.friction, poly.friction);
        c.markedAsKilled = false;
        if (dcdSP(c)) {
          islands.add(c);
        } else {
          c.free();
        }
      }
    }
    // Sphere - Sphere
    for (let j = i + 1; j < n; j++) {
      const bj = balls[j];
      if (!bj.active) continue;
      if ((bi.collisionGroup & bj.collisionMask) || (bj.collisionGroup & bi.collisionMask)) continue;
      const c = ssPool.alloc();
      c.resetPendingWithToiPene(bi, bj, 0, 0);
      if (dcdSS(c)) {
        c.startResting();
        islands.add(c);
      } else {
        c.free();
      }
    }
  }
}

export function updateIslands(islands: IslandList, updateAll: boolean): void {
  let isl = islands.entry;
  while (isl) {
    const nxtIsl = isl.next;
    if (updateAll || isl.needsUpdate) {
      isl.needsUpdate = false;
      let c = isl.itemEntry;
      while (c) {
        const nxt = c.next;
        let remove = c.markedAsKilled || !c.bi.active;
        if (!remove && c.isSS) {
          const ssc = c as SSContact;
          if (!ssc.bj.active) remove = true;
          else if (ssc.needsUpdateResting()) {
            remove = !dcdSS(ssc);
          }
        } else if (!remove) {
          const spc = c as SPContact;
          if (spc.needsUpdateResting()) {
            remove = !dcdSP(spc);
          }
        }
        if (remove) {
          const bi = c.bi;
          const bj = c.isSS ? (c as SSContact).bj : null;
          islands.remove(isl, c);
          if (bi.active) {
            bi.wakeUp();
            bi.predictionDirty = true;
          }
          if (bj && bj.active) {
            bj.wakeUp();
            bj.predictionDirty = true;
          }
        }
        c = nxt;
      }
    }
    isl = nxtIsl;
  }
}

const _tmpSPList: SPContact[] = [];

export function updateSPToi(
  ball: Ball,
  meshBody: MeshBody,
  spPool: ObjectPool<SPContact>,
  islands: IslandList,
  pendings: PendingContactStack
): void {
  if (!ball.active || ball.vSq === 0) return;
  _tmpSPList.length = 0;
  let minToi = Number.MAX_VALUE;
  let limit = Number.MAX_VALUE;

  for (let g = 0; g < meshBody.groups.length; g++) {
    const polys = meshBody.groups[g].polys;
    for (let p = 0; p < polys.length; p++) {
      const poly = polys[p];
      if (ball.collisionMask & poly.collisionGroup) continue;
      if (islands.isResting(ball.uid, poly.uid)) continue;
      const res = ccdSP(ball, poly, limit, null, spPool);
      if (res.hit && res.contact) {
        _tmpSPList.push(res.contact);
        if (res.toi < minToi) {
          minToi = res.toi;
          limit = minToi + PHYSICS.tPrecision;
        }
      }
    }
  }

  for (let i = 0; i < _tmpSPList.length; i++) {
    const c = _tmpSPList[i];
    if (c.toi <= limit) {
      pendings.add(c);
    } else {
      c.free();
    }
  }
  _tmpSPList.length = 0;
}

export function updateSSToi(
  ball: Ball,
  balls: Ball[],
  ssPool: ObjectPool<SSContact>,
  islands: IslandList,
  ssSkips: Set<number>,
  maxToi: number,
  pendings: PendingContactStack
): void {
  if (!ball.active) return;
  for (let i = 0; i < balls.length; i++) {
    const other = balls[i];
    if (!other.active || other.uid === ball.uid) continue;
    if ((ball.collisionGroup & other.collisionMask) || (other.collisionGroup & ball.collisionMask)) continue;
    if (ssSkips.has(other.uid)) continue;
    if (islands.isResting(ball.uid, other.uid)) continue;
    ccdSS(ball, other, maxToi, ssPool, pendings);
  }
}
