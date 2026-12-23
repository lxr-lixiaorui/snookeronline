/**
 * Unified keyboard / pointer / wheel manager matching PCOL's Fe InputEventManager,
 * plus safe Mac/trackpad alt/meta handling.
 */
export interface KeyBinding {
  codes: string[]; // keyCodes e.g. ['68', '39']
  ss?: number;     // GameState bitmask filter
  down?: () => void;
  up?: () => void;
}

export class InputEventManager {
  private readonly target: HTMLElement;
  private keys = new Map<string, { binding: KeyBinding; triggered: boolean }>();
  private stateMask = 0xffff;
  private enabled = true;
  private dragging = false;
  private activePointerId: number | null = null;
  private lastX = 0;
  private lastY = 0;

  public onPress: ((x: number, y: number, mod: boolean) => void) | null = null;
  public onMove: ((x: number, y: number, mod: boolean) => void) | null = null;
  public onDrag: ((dx: number, dy: number, mod: boolean) => void) | null = null;
  public onWheel: ((delta: number, mod: boolean) => void) | null = null;

  private bound = false;

  private readonly handleKeyDown = (e: KeyboardEvent) => {
    if (!this.enabled || e.repeat) return;
    // Do not intercept keys while typing in an input box (e.g. room code / display name!)
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;

    if (e.key === 'Alt' || e.key === 'Meta') {
      e.preventDefault();
      this.cancelAllKeys();
      return;
    }
    const code = String(e.keyCode);
    const entry = this.keys.get(code);
    if (!entry) return;
    const mask = entry.binding.ss ?? 0xffff;
    if ((mask & this.stateMask) === 0 || entry.triggered) return;
    e.preventDefault();
    entry.triggered = true;
    entry.binding.down?.();
  };

  private readonly handleKeyUp = (e: KeyboardEvent) => {
    const code = String(e.keyCode);
    const entry = this.keys.get(code);
    if (!entry || !entry.triggered) return;
    entry.triggered = false;
    entry.binding.up?.();
  };

  private readonly handlePointerDown = (e: PointerEvent) => {
    if (!this.enabled || e.button !== 0) return;
    this.dragging = true;
    this.activePointerId = e.pointerId;
    this.lastX = e.clientX;
    this.lastY = e.clientY;
    try {
      this.target.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    this.onPress?.(e.clientX, e.clientY, e.altKey || e.metaKey);
  };

  private readonly handlePointerMove = (e: PointerEvent) => {
    if (!this.enabled) return;
    const mod = e.altKey || e.metaKey;
    if (this.dragging && (this.activePointerId === null || e.pointerId === this.activePointerId)) {
      e.preventDefault();
      const dx = e.clientX - this.lastX;
      const dy = e.clientY - this.lastY;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      this.onDrag?.(dx, dy, mod);
    } else {
      this.onMove?.(e.clientX, e.clientY, mod);
    }
  };

  private readonly handlePointerUp = (e: PointerEvent) => {
    if (!this.dragging) return;
    if (this.activePointerId !== null && e.pointerId === this.activePointerId) {
      try {
        this.target.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      this.activePointerId = null;
    }
    this.dragging = false;
  };

  private readonly handleWheel = (e: WheelEvent) => {
    if (!this.enabled) return;
    e.preventDefault();
    const norm = e.deltaY * (1 + 39 * e.deltaMode);
    this.onWheel?.(norm, e.altKey || e.metaKey);
  };

  private readonly handleBlur = () => {
    this.cancelAllKeys();
    this.dragging = false;
    this.activePointerId = null;
  };

  constructor(target: HTMLElement) {
    this.target = target;
  }

  public registerKey(binding: KeyBinding): void {
    const entry = { binding, triggered: false };
    for (const c of binding.codes) {
      this.keys.set(c, entry);
    }
  }

  public setState(mask: number): void {
    if (this.stateMask !== mask) {
      this.stateMask = mask;
      this.cancelAllKeys();
      this.dragging = false;
    }
  }

  public setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    if (!enabled) {
      this.cancelAllKeys();
      this.dragging = false;
    }
  }

  public cancelAllKeys(): void {
    const seen = new Set<object>();
    for (const entry of this.keys.values()) {
      if (seen.has(entry)) continue;
      seen.add(entry);
      if (entry.triggered) {
        entry.triggered = false;
        entry.binding.up?.();
      }
    }
  }

  public bind(): void {
    if (this.bound) return;
    this.bound = true;
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.handleBlur);
    this.target.addEventListener('pointerdown', this.handlePointerDown);
    this.target.addEventListener('pointermove', this.handlePointerMove);
    this.target.addEventListener('pointerup', this.handlePointerUp);
    this.target.addEventListener('pointercancel', this.handlePointerUp);
    this.target.addEventListener('wheel', this.handleWheel, { passive: false });
  }

  public unbind(): void {
    if (!this.bound) return;
    this.bound = false;
    this.cancelAllKeys();
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('blur', this.handleBlur);
    this.target.removeEventListener('pointerdown', this.handlePointerDown);
    this.target.removeEventListener('pointermove', this.handlePointerMove);
    this.target.removeEventListener('pointerup', this.handlePointerUp);
    this.target.removeEventListener('pointercancel', this.handlePointerUp);
    this.target.removeEventListener('wheel', this.handleWheel);
  }
}
