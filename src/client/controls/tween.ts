export type EaseFn = (t: number) => number;

export const Easing = {
  linear: (t: number) => t,
  power1In: (t: number) => t * t,
  power1Out: (t: number) => 1 - (1 - t) * (1 - t),
  power1InOut: (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2),
  power2Out: (t: number) => 1 - Math.pow(1 - t, 3),
  power3InOut: (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  /** C2-continuous quintic curve: zero velocity AND zero acceleration at both ends. */
  smootherStep: (t: number) => t * t * t * (t * (t * 6 - 15) + 10),
};

/** Proportional easing follower matching PCOL's Ke class. */
export class SmoothFollower {
  public crt: number;
  public tgt: number;
  public step: number;
  public eps: number;

  constructor(initial = 0, step = 15, eps = 1e-4) {
    this.crt = initial;
    this.tgt = initial;
    this.step = step;
    this.eps = eps;
  }

  public snap(v: number): void {
    this.crt = v;
    this.tgt = v;
  }

  public update(dt: number): boolean {
    const diff = this.tgt - this.crt;
    if (Math.abs(diff) <= this.eps) {
      this.crt = this.tgt;
      return false;
    }
    const factor = Math.min(1, this.step * dt);
    this.crt += diff * factor;
    return true;
  }
}

/** 2nd-order critically smoothed spring/damper matching PCOL's Ze class. */
export class SpringFollower {
  public crt: number;
  public tgt: number;
  public vel = 0;
  public gain: number;
  public damping: number;

  constructor(initial = 0, gain = 0.2, damping = 0.45) {
    this.crt = initial;
    this.tgt = initial;
    this.gain = gain;
    this.damping = damping;
  }

  public snap(v: number): void {
    this.crt = v;
    this.tgt = v;
    this.vel = 0;
  }

  public update(dt: number): boolean {
    const scale = Math.min(2.5, dt / 0.0167);
    const diff = this.tgt - this.crt;
    this.vel = (this.vel + diff * this.gain * scale) * Math.pow(this.damping, scale);
    this.crt += this.vel * scale;
    if (Math.abs(diff) < 1e-5 && Math.abs(this.vel) < 1e-5) {
      this.crt = this.tgt;
      this.vel = 0;
      return false;
    }
    return true;
  }
}
