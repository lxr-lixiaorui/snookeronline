import { PHYSICS } from '../constants.js';
import type { BaseContactLike } from './contacts.js';

/** Descending sort by TOI, then descending penetration, then deterministic (idi, idj) tie-breaker. */
function toiSorter(a: BaseContactLike, b: BaseContactLike): number {
  const dt = b.toi - a.toi;
  if (dt !== 0) return dt;
  const dp = b.penetration - a.penetration;
  if (dp !== 0) return dp;
  const di = b.idi - a.idi;
  if (di !== 0) return di;
  return b.idj - a.idj;
}

export class PendingContactStack {
  private stack1: BaseContactLike[] = [];
  private stack2: BaseContactLike[] = [];
  public stack: BaseContactLike[];
  private idleStack: BaseContactLike[];
  private orderDirty = false;

  constructor() {
    this.stack = this.stack1;
    this.idleStack = this.stack2;
  }

  public get length(): number {
    return this.stack.length;
  }

  public add(c: BaseContactLike): void {
    c.markedAsKilled = false;
    this.orderDirty = true;
    this.stack.push(c);
  }

  public removeAllSS(): void {
    const src = this.stack;
    const dst = this.idleStack;
    dst.length = 0;
    for (let i = 0; i < src.length; i++) {
      const c = src[i];
      if (c.isSS) c.free();
      else dst.push(c);
    }
    src.length = 0;
    this.stack = dst;
    this.idleStack = src;
  }

  public outdateAllSSWithId(uid: number): void {
    const s = this.stack;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c.isSS && (c.idi === uid || c.idj === uid)) {
        c.markedAsKilled = true;
      }
    }
  }

  public resort(): void {
    const src = this.stack;
    const dst = this.idleStack;
    dst.length = 0;
    for (let i = 0; i < src.length; i++) {
      const c = src[i];
      if (c.isOutdated()) c.free();
      else dst.push(c);
    }
    src.length = 0;
    this.stack = dst;
    this.idleStack = src;
    this.stack.sort(toiSorter);
    this.orderDirty = false;
  }

  public step2(maxDt: number, out: BaseContactLike[]): number {
    if (this.orderDirty) this.resort();
    const s = this.stack;
    let len = s.length;
    if (len === 0) return maxDt;

    // Pop earliest valid contact within maxDt
    let first: BaseContactLike | null = null;
    while (len > 0) {
      const c = s[len - 1];
      if (c.isOutdated()) {
        s.pop();
        len--;
        c.free();
        continue;
      }
      if (c.toi <= maxDt) {
        first = c;
        s.pop();
        len--;
        break;
      }
      break;
    }

    let dt = maxDt;
    if (first) {
      out.push(first);
      const windowEnd = Math.min(maxDt, first.toi + PHYSICS.tPrecision);
      while (len > 0) {
        const c = s[len - 1];
        if (c.isOutdated()) {
          s.pop();
          len--;
          c.free();
          continue;
        }
        if (c.toi <= windowEnd) {
          out.push(c);
          s.pop();
          len--;
        } else {
          break;
        }
      }
      dt = out[out.length - 1].toi;
    }

    if (dt > 0) {
      for (let i = 0; i < len; i++) {
        const c = s[i];
        c.toi -= dt;
        c.life += dt;
      }
    }
    return dt;
  }

  public freeAll(): void {
    const s = this.stack;
    for (let i = 0; i < s.length; i++) {
      s[i].free();
    }
    s.length = 0;
    this.orderDirty = false;
  }
}
