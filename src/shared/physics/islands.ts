import { ObjectPool, type PooledItem } from './pool.js';
import type { BaseContactLike, SPContact } from './contacts.js';

export class Island implements PooledItem {
  public poolIndex: number;
  public inUse = false;
  public next: Island | null = null;
  public prev: Island | null = null;
  public itemEntry: BaseContactLike | null = null;
  public itemTail: BaseContactLike | null = null;
  public totalItems = 0;
  public dirty = false;
  public needsUpdate = false;
  public needsPure = false;

  constructor(_pool: ObjectPool<Island>, id: number) {
    this.poolIndex = id;
  }

  public clear(): void {
    this.itemEntry = null;
    this.itemTail = null;
    this.totalItems = 0;
    this.dirty = false;
    this.needsUpdate = false;
    this.needsPure = false;
    this.next = null;
    this.prev = null;
  }

  public push(c: BaseContactLike): void {
    c.next = null;
    c.prev = this.itemTail;
    if (this.itemTail) {
      this.itemTail.next = c;
    } else {
      this.itemEntry = c;
    }
    this.itemTail = c;
    this.totalItems++;
  }

  public remove(c: BaseContactLike): void {
    if (c.prev) c.prev.next = c.next;
    else this.itemEntry = c.next;
    if (c.next) c.next.prev = c.prev;
    else this.itemTail = c.prev;
    c.prev = null;
    c.next = null;
    this.totalItems--;
  }

  public getGroundContact(uid: number): SPContact | null {
    let cur = this.itemEntry;
    while (cur) {
      if (!cur.isSS && cur.idi === uid && (cur as SPContact).bj.ground) {
        return cur as SPContact;
      }
      cur = cur.next;
    }
    return null;
  }
}

export class IslandList {
  public readonly pool: ObjectPool<Island>;
  private _entry: Island | null = null;
  private _tail: Island | null = null;
  public ssIdStart = 0;
  public nBalls = 0;
  private idMap = new Int8Array(0);
  private pureMap = new Int8Array(0);
  private ssIdCounter = new Uint8Array(0);
  private restingGrid: Uint8Array[] = [];
  private _totalIslands = 0;

  constructor(initialSize = 44) {
    this.pool = new ObjectPool<Island>('island', (p, id) => new Island(p, id), initialSize);
  }

  public reset(nPolygons: number, nBalls: number): void {
    this.freeAll();
    this.ssIdStart = nPolygons;
    this.nBalls = nBalls;
    this.idMap = new Int8Array(nBalls);
    this.idMap.fill(-1);
    this.pureMap = new Int8Array(nBalls);
    this.ssIdCounter = new Uint8Array(nBalls);
    this.restingGrid = new Array(nBalls);
    const width = nPolygons + nBalls;
    for (let i = 0; i < nBalls; i++) {
      this.restingGrid[i] = new Uint8Array(width);
    }
  }

  public get entry(): Island | null {
    this.pureAll();
    return this._entry;
  }

  public get totalIslands(): number {
    return this._totalIslands;
  }

  public isResting(idi: number, idj: number): boolean {
    const ri = idi - this.ssIdStart;
    if (ri < 0 || ri >= this.nBalls) return false;
    return this.restingGrid[ri][idj] === 1;
  }

  public hasContacts(uid: number): boolean {
    const ri = uid - this.ssIdStart;
    if (ri < 0 || ri >= this.nBalls) return false;
    return this.ssIdCounter[ri] > 0;
  }

  public markReupdate(uid: number): void {
    const ri = uid - this.ssIdStart;
    if (ri < 0 || ri >= this.nBalls) return;
    const id = this.idMap[ri];
    if (id !== -1) {
      const isl = this.pool.pool[id];
      isl.needsUpdate = true;
      isl.dirty = true;
    }
  }

  public getGroundContact(uid: number): SPContact | null {
    const ri = uid - this.ssIdStart;
    if (ri < 0 || ri >= this.nBalls) return null;
    const id = this.idMap[ri];
    if (id === -1) return null;
    return this.pool.pool[id].getGroundContact(uid);
  }

  private linkIsland(isl: Island): void {
    isl.prev = this._tail;
    isl.next = null;
    if (this._tail) this._tail.next = isl;
    else this._entry = isl;
    this._tail = isl;
    this._totalIslands++;
  }

  private unlinkIsland(isl: Island): void {
    if (isl.prev) isl.prev.next = isl.next;
    else this._entry = isl.next;
    if (isl.next) isl.next.prev = isl.prev;
    else this._tail = isl.prev;
    isl.prev = null;
    isl.next = null;
    this._totalIslands--;
  }

  private setResting(c: BaseContactLike, val: 0 | 1): void {
    const ri = c.idi - this.ssIdStart;
    this.restingGrid[ri][c.idj] = val;
    if (c.isSS) {
      const rj = c.idj - this.ssIdStart;
      this.restingGrid[rj][c.idi] = val;
    }
  }

  public add(c: BaseContactLike): void {
    if (this.isResting(c.idi, c.idj)) {
      c.free();
      return;
    }
    const ri = c.idi - this.ssIdStart;
    const rj = c.isSS ? c.idj - this.ssIdStart : -1;
    const idI = this.idMap[ri];
    const idJ = rj >= 0 ? this.idMap[rj] : -1;

    let target: Island;
    if (idI === -1 && idJ === -1) {
      target = this.pool.alloc();
      target.clear();
      this.linkIsland(target);
      this.idMap[ri] = target.poolIndex;
      if (rj >= 0) this.idMap[rj] = target.poolIndex;
    } else if (idI !== -1 && idJ === -1) {
      target = this.pool.pool[idI];
      if (rj >= 0) this.idMap[rj] = target.poolIndex;
    } else if (idI === -1 && idJ !== -1) {
      target = this.pool.pool[idJ];
      this.idMap[ri] = target.poolIndex;
    } else if (idI === idJ) {
      target = this.pool.pool[idI];
    } else {
      // Merge smaller or J into I
      target = this.pool.pool[idI];
      const other = this.pool.pool[idJ];
      let cur = other.itemEntry;
      while (cur) {
        const nxt = cur.next;
        this.idMap[cur.idi - this.ssIdStart] = target.poolIndex;
        if (cur.isSS) this.idMap[cur.idj - this.ssIdStart] = target.poolIndex;
        other.remove(cur);
        target.push(cur);
        cur = nxt;
      }
      this.unlinkIsland(other);
      other.clear();
      this.pool.free(other);
    }

    target.push(c);
    target.dirty = true;
    this.setResting(c, 1);
    this.ssIdCounter[ri]++;
    if (rj >= 0) this.ssIdCounter[rj]++;
  }

  public remove(isl: Island, c: BaseContactLike): void {
    isl.remove(c);
    this.setResting(c, 0);
    const ri = c.idi - this.ssIdStart;
    if (this.ssIdCounter[ri] > 0) this.ssIdCounter[ri]--;
    if (c.isSS) {
      const rj = c.idj - this.ssIdStart;
      if (this.ssIdCounter[rj] > 0) this.ssIdCounter[rj]--;
    }
    c.free();
    isl.dirty = true;
    isl.needsPure = true;
  }

  public removeAllContactsWithId(uid: number): void {
    const ri = uid - this.ssIdStart;
    if (ri < 0 || ri >= this.nBalls) return;
    const id = this.idMap[ri];
    if (id === -1) return;
    const isl = this.pool.pool[id];
    let cur = isl.itemEntry;
    while (cur) {
      const nxt = cur.next;
      if (cur.idi === uid || (cur.isSS && cur.idj === uid)) {
        this.remove(isl, cur);
      }
      cur = nxt;
    }
    if (this.ssIdCounter[ri] === 0) {
      this.idMap[ri] = -1;
    }
  }

  private pureAll(): void {
    let cur = this._entry;
    while (cur) {
      const nxt = cur.next;
      if (cur.needsPure) {
        this.pureIsland(cur);
      }
      cur = nxt;
    }
  }

  private pureIsland(isl: Island): void {
    isl.needsPure = false;
    if (isl.totalItems === 0) {
      for (let i = 0; i < this.nBalls; i++) {
        if (this.idMap[i] === isl.poolIndex) this.idMap[i] = -1;
      }
      this.unlinkIsland(isl);
      isl.clear();
      this.pool.free(isl);
      return;
    }

    // Connected-components BFS/label propagation (safe bounds guard for SP contacts!)
    const start = this.ssIdStart;
    this.pureMap.fill(-1);
    const items: BaseContactLike[] = [];
    let cur = isl.itemEntry;
    while (cur) {
      items.push(cur);
      const ri = cur.idi - start;
      this.idMap[ri] = -1;
      if (cur.isSS) this.idMap[cur.idj - start] = -1;
      cur = cur.next;
    }

    // Assign components via simple union-find over active body indices
    const parent = new Int16Array(this.nBalls);
    for (let i = 0; i < this.nBalls; i++) parent[i] = i;
    const find = (x: number): number => {
      while (parent[x] !== x) {
        parent[x] = parent[parent[x]];
        x = parent[x];
      }
      return x;
    };
    const union = (a: number, b: number): void => {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent[rb] = ra;
    };

    for (const c of items) {
      if (c.isSS) {
        union(c.idi - start, c.idj - start);
      }
    }

    // Clear old island list entries
    for (const c of items) isl.remove(c);

    // Group items by root component
    const compToIsland = new Map<number, Island>();
    let firstRoot = -1;
    for (const c of items) {
      const root = find(c.idi - start);
      let target: Island;
      if (firstRoot === -1) {
        firstRoot = root;
        target = isl;
        compToIsland.set(root, isl);
      } else {
        const existing = compToIsland.get(root);
        if (existing) {
          target = existing;
        } else {
          target = this.pool.alloc();
          target.clear();
          target.dirty = true;
          this.linkIsland(target);
          compToIsland.set(root, target);
        }
      }
      target.push(c);
      this.idMap[c.idi - start] = target.poolIndex;
      if (c.isSS) this.idMap[c.idj - start] = target.poolIndex;
    }
  }

  public freeAll(): void {
    this._entry = null;
    this._tail = null;
    this._totalIslands = 0;
    this.idMap.fill(-1);
    this.ssIdCounter.fill(0);
    for (let i = 0; i < this.restingGrid.length; i++) {
      this.restingGrid[i].fill(0);
    }
    this.pool.freeAll();
  }
}
