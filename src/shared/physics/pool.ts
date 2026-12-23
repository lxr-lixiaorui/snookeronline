export interface PooledItem {
  poolIndex: number;
  inUse: boolean;
}

export class ObjectPool<T extends PooledItem> {
  public readonly name: string;
  public readonly pool: T[] = [];
  private readonly factory: (pool: ObjectPool<T>, id: number) => T;
  private freedIndices: Uint16Array;
  private freeTop = 0;
  private maxExpCount: number;
  private cursor = 0;

  constructor(
    name: string,
    factory: (pool: ObjectPool<T>, id: number) => T,
    initialSize: number,
    maxExpCount = 1024
  ) {
    this.name = name;
    this.factory = factory;
    this.maxExpCount = maxExpCount;
    this.freedIndices = new Uint16Array(Math.max(1, initialSize));
    for (let i = 0; i < initialSize; i++) {
      const item = factory(this, i);
      item.poolIndex = i;
      item.inUse = false;
      this.pool.push(item);
      this.freedIndices[this.freeTop++] = initialSize - 1 - i;
    }
  }

  public get size(): number {
    return this.pool.length;
  }

  public get nInUse(): number {
    return this.pool.length - this.freeTop;
  }

  public alloc(): T {
    if (this.freeTop > 0) {
      const idx = this.freedIndices[--this.freeTop];
      const item = this.pool[idx];
      item.inUse = true;
      return item;
    }
    const len = this.pool.length;
    // Circular fallback scan in case of un-tracked reuse
    for (let k = 0; k < len; k++) {
      const idx = (this.cursor + k) % len;
      if (!this.pool[idx].inUse) {
        this.cursor = (idx + 1) % len;
        this.pool[idx].inUse = true;
        return this.pool[idx];
      }
    }
    const exp = Math.max(1, Math.min(this.maxExpCount, Math.floor(Math.floor(len / 3) + 1)));
    const newFreed = new Uint16Array(len + exp);
    for (let i = 0; i < exp; i++) {
      const id = len + i;
      const item = this.factory(this, id);
      item.poolIndex = id;
      item.inUse = false;
      this.pool.push(item);
      if (i > 0) {
        newFreed[this.freeTop++] = id;
      }
    }
    this.freedIndices = newFreed;
    const allocated = this.pool[len];
    allocated.inUse = true;
    return allocated;
  }

  public free(item: T): void {
    if (!item.inUse) return;
    item.inUse = false;
    if (this.freeTop < this.freedIndices.length) {
      this.freedIndices[this.freeTop++] = item.poolIndex;
    }
  }

  public freeAll(): void {
    this.freeTop = 0;
    const len = this.pool.length;
    if (this.freedIndices.length < len) {
      this.freedIndices = new Uint16Array(len);
    }
    for (let i = 0; i < len; i++) {
      this.pool[i].inUse = false;
      this.freedIndices[this.freeTop++] = len - 1 - i;
    }
    this.cursor = 0;
  }
}
