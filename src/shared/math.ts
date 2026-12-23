// Clean-room math primitives matching PCOL's exact numeric precision:
// Vec3 / Quaternion use JS float64; Mat3 stores row-major Float32Array(9) just like PCOL.

export class Vec3 {
  public static readonly EPSILON = 1e-6;
  public static readonly ZERO = new Vec3(0, 0, 0);
  public static readonly UNIT_X = new Vec3(1, 0, 0);
  public static readonly UNIT_Y = new Vec3(0, 1, 0);
  public static readonly UNIT_Z = new Vec3(0, 0, 1);

  public x: number;
  public y: number;
  public z: number;

  constructor(x = 0, y = 0, z = 0) {
    this.x = x;
    this.y = y;
    this.z = z;
  }

  public set(x: number, y: number, z: number): this {
    this.x = x;
    this.y = y;
    this.z = z;
    return this;
  }

  public copy(v: Vec3): this {
    this.x = v.x;
    this.y = v.y;
    this.z = v.z;
    return this;
  }

  public clone(): Vec3 {
    return new Vec3(this.x, this.y, this.z);
  }

  public add(v: Vec3): this {
    this.x += v.x;
    this.y += v.y;
    this.z += v.z;
    return this;
  }

  public addVectors(a: Vec3, b: Vec3): this {
    this.x = a.x + b.x;
    this.y = a.y + b.y;
    this.z = a.z + b.z;
    return this;
  }

  public addScaled(v: Vec3, s: number): this {
    this.x += v.x * s;
    this.y += v.y * s;
    this.z += v.z * s;
    return this;
  }

  public sub(v: Vec3): this {
    this.x -= v.x;
    this.y -= v.y;
    this.z -= v.z;
    return this;
  }

  public subVectors(a: Vec3, b: Vec3): this {
    this.x = a.x - b.x;
    this.y = a.y - b.y;
    this.z = a.z - b.z;
    return this;
  }

  public scale(s: number): this {
    this.x *= s;
    this.y *= s;
    this.z *= s;
    return this;
  }

  public scaleVectors(v: Vec3, s: number): this {
    this.x = v.x * s;
    this.y = v.y * s;
    this.z = v.z * s;
    return this;
  }

  public dot(v: Vec3): number {
    return this.x * v.x + this.y * v.y + this.z * v.z;
  }

  public cross(v: Vec3): this {
    const ax = this.x, ay = this.y, az = this.z;
    this.x = ay * v.z - az * v.y;
    this.y = az * v.x - ax * v.z;
    this.z = ax * v.y - ay * v.x;
    return this;
  }

  public crossVectors(a: Vec3, b: Vec3): this {
    const ax = a.x, ay = a.y, az = a.z;
    const bx = b.x, by = b.y, bz = b.z;
    this.x = ay * bz - az * by;
    this.y = az * bx - ax * bz;
    this.z = ax * by - ay * bx;
    return this;
  }

  public lengthSq(): number {
    return this.x * this.x + this.y * this.y + this.z * this.z;
  }

  public length(): number {
    return Math.sqrt(this.lengthSq());
  }

  public distanceToSq(v: Vec3): number {
    const dx = this.x - v.x;
    const dy = this.y - v.y;
    const dz = this.z - v.z;
    return dx * dx + dy * dy + dz * dz;
  }

  public distanceTo(v: Vec3): number {
    return Math.sqrt(this.distanceToSq(v));
  }

  public normalize(): this {
    const len = this.length();
    if (len > Vec3.EPSILON) {
      const inv = 1 / len;
      this.x *= inv;
      this.y *= inv;
      this.z *= inv;
    } else {
      this.x = 0;
      this.y = 0;
      this.z = 0;
    }
    return this;
  }

  public negate(): this {
    this.x = -this.x;
    this.y = -this.y;
    this.z = -this.z;
    return this;
  }

  public almostEquals(v: Vec3, eps = Vec3.EPSILON): boolean {
    return (
      Math.abs(this.x - v.x) <= eps &&
      Math.abs(this.y - v.y) <= eps &&
      Math.abs(this.z - v.z) <= eps
    );
  }

  public isZero(eps = Vec3.EPSILON): boolean {
    return this.lengthSq() <= eps * eps;
  }

  public toArray(out: number[], offset = 0): number[] {
    out[offset] = this.x;
    out[offset + 1] = this.y;
    out[offset + 2] = this.z;
    return out;
  }

  public fromArray(arr: ArrayLike<number>, offset = 0): number {
    this.x = arr[offset];
    this.y = arr[offset + 1];
    this.z = arr[offset + 2];
    return offset + 3;
  }
}

export class Mat3 {
  public data: Float32Array;

  constructor() {
    this.data = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  }

  public identity(): this {
    const d = this.data;
    d[0] = 1; d[1] = 0; d[2] = 0;
    d[3] = 0; d[4] = 1; d[5] = 0;
    d[6] = 0; d[7] = 0; d[8] = 1;
    return this;
  }

  /** Accepts columns (c0, c1, c2) element-wise and stores row-major. */
  public set(
    m00: number, m10: number, m20: number,
    m01: number, m11: number, m21: number,
    m02: number, m12: number, m22: number
  ): this {
    const d = this.data;
    d[0] = m00; d[1] = m01; d[2] = m02;
    d[3] = m10; d[4] = m11; d[5] = m12;
    d[6] = m20; d[7] = m21; d[8] = m22;
    return this;
  }

  public setComponents(c0: Vec3, c1: Vec3, c2: Vec3): this {
    const d = this.data;
    d[0] = c0.x; d[1] = c1.x; d[2] = c2.x;
    d[3] = c0.y; d[4] = c1.y; d[5] = c2.y;
    d[6] = c0.z; d[7] = c1.z; d[8] = c2.z;
    return this;
  }

  public setDiagonal(dx: number, dy: number, dz: number): this {
    const d = this.data;
    d[0] = dx; d[1] = 0;  d[2] = 0;
    d[3] = 0;  d[4] = dy; d[5] = 0;
    d[6] = 0;  d[7] = 0;  d[8] = dz;
    return this;
  }

  public setSkewSymmetric(r: Vec3): this {
    const d = this.data;
    d[0] = 0;    d[1] = -r.z; d[2] = r.y;
    d[3] = r.z;  d[4] = 0;    d[5] = -r.x;
    d[6] = -r.y; d[7] = r.x;  d[8] = 0;
    return this;
  }

  public copy(m: Mat3): this {
    this.data.set(m.data);
    return this;
  }

  public clone(): Mat3 {
    const m = new Mat3();
    m.data.set(this.data);
    return m;
  }

  public transpose(): this {
    const d = this.data;
    let t = d[1]; d[1] = d[3]; d[3] = t;
    t = d[2]; d[2] = d[6]; d[6] = t;
    t = d[5]; d[5] = d[7]; d[7] = t;
    return this;
  }

  public transposeOf(m: Mat3): this {
    const s = m.data;
    const d = this.data;
    d[0] = s[0]; d[1] = s[3]; d[2] = s[6];
    d[3] = s[1]; d[4] = s[4]; d[5] = s[7];
    d[6] = s[2]; d[7] = s[5]; d[8] = s[8];
    return this;
  }

  public transform(v: Vec3, out: Vec3): Vec3 {
    const d = this.data;
    const vx = v.x, vy = v.y, vz = v.z;
    out.x = d[0] * vx + d[1] * vy + d[2] * vz;
    out.y = d[3] * vx + d[4] * vy + d[5] * vz;
    out.z = d[6] * vx + d[7] * vy + d[8] * vz;
    return out;
  }

  public transformTranspose(v: Vec3, out: Vec3): Vec3 {
    const d = this.data;
    const vx = v.x, vy = v.y, vz = v.z;
    out.x = d[0] * vx + d[3] * vy + d[6] * vz;
    out.y = d[1] * vx + d[4] * vy + d[7] * vz;
    out.z = d[2] * vx + d[5] * vy + d[8] * vz;
    return out;
  }

  public multiplyMatrices(a: Mat3, b: Mat3): this {
    const A = a.data;
    const B = b.data;
    const d = this.data;
    const a00 = A[0], a01 = A[1], a02 = A[2];
    const a10 = A[3], a11 = A[4], a12 = A[5];
    const a20 = A[6], a21 = A[7], a22 = A[8];
    const b00 = B[0], b01 = B[1], b02 = B[2];
    const b10 = B[3], b11 = B[4], b12 = B[5];
    const b20 = B[6], b21 = B[7], b22 = B[8];
    d[0] = a00 * b00 + a01 * b10 + a02 * b20;
    d[1] = a00 * b01 + a01 * b11 + a02 * b21;
    d[2] = a00 * b02 + a01 * b12 + a02 * b22;
    d[3] = a10 * b00 + a11 * b10 + a12 * b20;
    d[4] = a10 * b01 + a11 * b11 + a12 * b21;
    d[5] = a10 * b02 + a11 * b12 + a12 * b22;
    d[6] = a20 * b00 + a21 * b10 + a22 * b20;
    d[7] = a20 * b01 + a21 * b11 + a22 * b21;
    d[8] = a20 * b02 + a21 * b12 + a22 * b22;
    return this;
  }

  public addScaled(m: Mat3, s: number): this {
    const d = this.data;
    const o = m.data;
    for (let i = 0; i < 9; i++) d[i] += o[i] * s;
    return this;
  }

  public setInverseOf(m: Mat3): this {
    const s = m.data;
    const d = this.data;
    const t4 = s[0] * s[4];
    const t6 = s[0] * s[5];
    const t8 = s[1] * s[3];
    const t10 = s[2] * s[3];
    const t12 = s[1] * s[6];
    const t14 = s[2] * s[6];
    const det = t4 * s[8] - t6 * s[7] - t8 * s[8] + t10 * s[7] + t12 * s[5] - t14 * s[4];
    if (Math.abs(det) < 1e-12) return this.identity();
    const invd = 1 / det;
    const s0 = s[0], s1 = s[1], s2 = s[2];
    const s3 = s[3], s4 = s[4], s5 = s[5];
    const s6 = s[6], s7 = s[7], s8 = s[8];
    d[0] = (s4 * s8 - s5 * s7) * invd;
    d[1] = -(s1 * s8 - s2 * s7) * invd;
    d[2] = (s1 * s5 - s2 * s4) * invd;
    d[3] = -(s3 * s8 - s5 * s6) * invd;
    d[4] = (s0 * s8 - t14) * invd;
    d[5] = -(t6 - t10) * invd;
    d[6] = (s3 * s7 - s4 * s6) * invd;
    d[7] = -(s0 * s7 - t12) * invd;
    d[8] = (t4 - t8) * invd;
    return this;
  }
}

export class Quaternion {
  public x: number;
  public y: number;
  public z: number;
  public w: number;

  constructor(x = 0, y = 0, z = 0, w = 1) {
    this.x = x;
    this.y = y;
    this.z = z;
    this.w = w;
  }

  public set(x: number, y: number, z: number, w: number): this {
    this.x = x;
    this.y = y;
    this.z = z;
    this.w = w;
    return this;
  }

  public identity(): this {
    this.x = 0;
    this.y = 0;
    this.z = 0;
    this.w = 1;
    return this;
  }

  public copy(q: Quaternion): this {
    this.x = q.x;
    this.y = q.y;
    this.z = q.z;
    this.w = q.w;
    return this;
  }

  public clone(): Quaternion {
    return new Quaternion(this.x, this.y, this.z, this.w);
  }

  public normalize(): this {
    let len = Math.sqrt(this.x * this.x + this.y * this.y + this.z * this.z + this.w * this.w);
    if (len < Vec3.EPSILON) {
      this.x = 0;
      this.y = 0;
      this.z = 0;
      this.w = 1;
    } else {
      len = 1 / len;
      this.x *= len;
      this.y *= len;
      this.z *= len;
      this.w *= len;
    }
    return this;
  }

  /** PCOL exact angular velocity integration: q += 0.5*dt*(0, w) ⊗ q, normalized. */
  public integrate(w: Vec3, dt: number): this {
    const h = 0.5 * dt;
    const wx = w.x, wy = w.y, wz = w.z;
    const qx = this.x, qy = this.y, qz = this.z, qw = this.w;
    const nw = qw + (-wx * qx - wy * qy - wz * qz) * h;
    const nx = qx + (wx * qw + wy * qz - wz * qy) * h;
    const ny = qy + (-wx * qz + wy * qw + wz * qx) * h;
    const nz = qz + (wx * qy - wy * qx + wz * qw) * h;
    this.x = nx;
    this.y = ny;
    this.z = nz;
    this.w = nw;
    return this.normalize();
  }

  public integrateFrom(src: Quaternion, w: Vec3, dt: number): this {
    const h = 0.5 * dt;
    const wx = w.x, wy = w.y, wz = w.z;
    const qx = src.x, qy = src.y, qz = src.z, qw = src.w;
    this.w = qw + (-wx * qx - wy * qy - wz * qz) * h;
    this.x = qx + (wx * qw + wy * qz - wz * qy) * h;
    this.y = qy + (-wx * qz + wy * qw + wz * qx) * h;
    this.z = qz + (wx * qy - wy * qx + wz * qw) * h;
    return this.normalize();
  }

  public toArray(out: number[], offset = 0): number[] {
    out[offset] = this.x;
    out[offset + 1] = this.y;
    out[offset + 2] = this.z;
    out[offset + 3] = this.w;
    return out;
  }

  public fromArray(arr: ArrayLike<number>, offset = 0): number {
    this.x = arr[offset];
    this.y = arr[offset + 1];
    this.z = arr[offset + 2];
    this.w = arr[offset + 3];
    return offset + 4;
  }
}

export class Vec2 {
  public static readonly EPSILON = 1e-6;
  public x: number;
  public y: number;

  constructor(x = 0, y = 0) {
    this.x = x;
    this.y = y;
  }

  public set(x: number, y: number): this {
    this.x = x;
    this.y = y;
    return this;
  }

  public copy(v: Vec2): this {
    this.x = v.x;
    this.y = v.y;
    return this;
  }

  public clone(): Vec2 {
    return new Vec2(this.x, this.y);
  }

  public add(v: Vec2): this {
    this.x += v.x;
    this.y += v.y;
    return this;
  }

  public sub(v: Vec2): this {
    this.x -= v.x;
    this.y -= v.y;
    return this;
  }

  public subVectors(a: Vec2, b: Vec2): this {
    this.x = a.x - b.x;
    this.y = a.y - b.y;
    return this;
  }

  public scale(s: number): this {
    this.x *= s;
    this.y *= s;
    return this;
  }

  public dot(v: Vec2): number {
    return this.x * v.x + this.y * v.y;
  }

  public lengthSq(): number {
    return this.x * this.x + this.y * this.y;
  }

  public length(): number {
    return Math.sqrt(this.lengthSq());
  }

  public distanceTo(v: Vec2): number {
    const dx = this.x - v.x;
    const dy = this.y - v.y;
    return Math.sqrt(dx * dx + dy * dy);
  }

  public distanceToSq(v: Vec2): number {
    const dx = this.x - v.x;
    const dy = this.y - v.y;
    return dx * dx + dy * dy;
  }

  public normalize(): this {
    const l = this.length();
    if (l > Vec2.EPSILON) {
      this.x /= l;
      this.y /= l;
    } else {
      this.x = 0;
      this.y = 0;
    }
    return this;
  }
}

export class Line2D {
  public isVertical = false;
  public k = 0;
  public b = 0;

  public setWithPoints(ax: number, ay: number, bx: number, by: number): this {
    const dx = bx - ax;
    if (Math.abs(dx) <= Vec2.EPSILON) {
      this.isVertical = true;
      this.k = 0;
      this.b = ax;
    } else {
      this.isVertical = false;
      this.k = (by - ay) / dx;
      this.b = ay - this.k * ax;
    }
    return this;
  }

  public setWithPointAndDir(px: number, py: number, dx: number, dy: number): this {
    if (Math.abs(dx) <= Vec2.EPSILON) {
      this.isVertical = true;
      this.k = 0;
      this.b = px;
    } else {
      this.isVertical = false;
      this.k = dy / dx;
      this.b = py - this.k * px;
    }
    return this;
  }

  public intersectionWithLine(other: Line2D, out: Vec2): boolean {
    if (this.isVertical && other.isVertical) return false;
    if (this.isVertical) {
      out.set(this.b, other.k * this.b + other.b);
      return true;
    }
    if (other.isVertical) {
      out.set(other.b, this.k * other.b + this.b);
      return true;
    }
    const dk = this.k - other.k;
    if (Math.abs(dk) <= Vec2.EPSILON) return false;
    const x = (other.b - this.b) / dk;
    out.set(x, this.k * x + this.b);
    return true;
  }
}

export class Ellipse2D {
  public cx: number;
  public cy: number;
  public a: number;
  public b: number;

  constructor(cx = 0, cy = 0, a = 1, b = 1) {
    this.cx = cx;
    this.cy = cy;
    this.a = a;
    this.b = b;
  }

  public set(cx: number, cy: number, a: number, b: number): this {
    this.cx = cx;
    this.cy = cy;
    this.a = a;
    this.b = b;
    return this;
  }

  public intersectLine(line: Line2D, out0: Vec2, out1: Vec2): number {
    const { cx, cy, a, b } = this;
    const a2 = a * a;
    const b2 = b * b;
    if (line.isVertical) {
      const dx = line.b - cx;
      const val = 1 - (dx * dx) / a2;
      if (val < 0) return 0;
      if (val <= Vec2.EPSILON) {
        out0.set(line.b, cy);
        return 1;
      }
      const dy = Math.sqrt(val * b2);
      out0.set(line.b, cy - dy);
      out1.set(line.b, cy + dy);
      return 2;
    }
    const k = line.k;
    const d = line.b - cy;
    const A = b2 + a2 * k * k;
    const B = 2 * a2 * k * d - 2 * b2 * cx;
    const C = b2 * cx * cx + a2 * d * d - a2 * b2;
    const disc = B * B - 4 * A * C;
    if (disc < 0) return 0;
    if (disc <= Vec2.EPSILON) {
      const x = -B / (2 * A);
      out0.set(x, k * x + line.b);
      return 1;
    }
    const sq = Math.sqrt(disc);
    const x0 = (-B - sq) / (2 * A);
    const x1 = (-B + sq) / (2 * A);
    out0.set(x0, k * x0 + line.b);
    out1.set(x1, k * x1 + line.b);
    return 2;
  }
}

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function formatTime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => (n < 10 ? '0' + n : '' + n);
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export function wrapAngleShortest(from: number, to: number): number {
  let diff = to - from;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return from + diff;
}
