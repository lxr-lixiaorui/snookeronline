import { Quaternion as BQuat, Vector3 } from '@babylonjs/core';
import { PLAY_AREA } from '../../shared/constants.js';
import type { Ball } from '../../shared/physics/body.js';
import type { PocketInfo } from '../../shared/tableGeometry.js';

interface BallSample {
  active: boolean;
  x: number;
  y: number;
  z: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  shadow: boolean;
}

interface CamSample {
  px: number; py: number; pz: number;
  tx: number; ty: number; tz: number;
}

interface StickSample {
  visible: boolean;
  px: number; py: number; pz: number;
  ry: number; rz: number;
}

export interface ReplayAudioEvent {
  t: number;
  kind: 'cue' | 'bb' | 'cushion' | 'pot';
  strength: number;
}

export interface ReplayFrame {
  t: number;
  balls: BallSample[];
  cam: CamSample;
  stick: StickSample;
}

export interface PocketCameraRig {
  label: string;
  camPos: Vector3;
  lookAt: Vector3;
  pocketIdx: number;
  targetBall: number;
}

const _qA = new BQuat();
const _qB = new BQuat();
const _qOut = new BQuat();

/**
 * Championship-grade Replay Recorder & Player:
 * - Up to 25 seconds @ 30 Hz (750 frames) with smooth position lerp + quaternion slerp
 * - Timestamped acoustic event replay (cue strike, ball clicks, cushions, pocket drops)
 * - Unobstructed TV BROADCAST overview, interpolated SHOT CAM, and inward close-up POCKET cams
 * - Speed cycling (1x / 0.5x / 0.25x), hold-S slow-mo, scrubbing, restart, and loop playback
 */
export class ReplayRecorder {
  public frames: ReplayFrame[] = [];
  public audioEvents: ReplayAudioEvent[] = [];
  public duration = 0;
  public playHead = 0;
  public playing = false;
  public slowMo = false;
  public speedMode: 1 | 0.5 | 0.25 = 1;
  public loop = false;
  public camIndex = 0; // 0 = broadcast, -1 = shot cam, 1..N = pocket cams
  public pocketCams: PocketCameraRig[] = [];

  private recording = false;
  private elapsed = 0;
  private lastSample = 0;
  private readonly maxFrames = 750; // 25s @ 30 Hz
  private readonly minDt = 1 / 30;
  private lastAudioTime = -1;

  public start(balls: Ball[], cam: CamSample, stick: StickSample): void {
    this.frames = [];
    this.audioEvents = [];
    this.duration = 0;
    this.playHead = 0;
    this.playing = false;
    this.recording = true;
    this.elapsed = 0;
    this.lastSample = -1;
    this.lastAudioTime = -1;
    this.pocketCams = [];
    this.pushFrame(0, balls, cam, stick);
  }

  public recordAudio(kind: ReplayAudioEvent['kind'], strength: number): void {
    if (!this.recording) return;
    this.audioEvents.push({ t: this.elapsed, kind, strength });
  }

  public sample(dt: number, balls: Ball[], cam: CamSample, stick: StickSample, pockets?: PocketInfo[]): void {
    if (!this.recording) return;
    this.elapsed += dt;
    if (this.elapsed - this.lastSample < this.minDt) return;
    if (this.frames.length >= this.maxFrames) {
      this.stop(pockets);
      return;
    }
    this.pushFrame(this.elapsed, balls, cam, stick);
  }

  private pushFrame(t: number, balls: Ball[], cam: CamSample, stick: StickSample): void {
    this.lastSample = t;
    this.frames.push({
      t,
      balls: balls.map((b) => ({
        active: b.active,
        x: b.states.position.x,
        y: b.states.position.y,
        z: b.states.position.z,
        qx: b.states.orientation.x,
        qy: b.states.orientation.y,
        qz: b.states.orientation.z,
        qw: b.states.orientation.w,
        shadow: b.states.position.y >= PLAY_AREA.y - 0.002,
      })),
      cam: { ...cam },
      stick: { ...stick },
    });
    this.duration = t;
  }

  public stop(pockets?: PocketInfo[]): void {
    if (!this.recording) return;
    this.recording = false;
    this.duration = this.frames.length > 0 ? this.frames[this.frames.length - 1].t : 0;
    if (pockets) {
      this.buildPocketCameras(pockets);
    }
  }

  public canReplay(): boolean {
    return this.duration > 0.45 && this.frames.length > 6;
  }

  private buildPocketCameras(pockets: PocketInfo[]): void {
    this.pocketCams = [];
    if (this.frames.length < 4) return;
    const usedPockets = new Set<number>();
    const firstFrame = this.frames[0];
    const lastFrame = this.frames[this.frames.length - 1];

    // Check which balls got potted during this specific shot
    for (let bi = lastFrame.balls.length - 1; bi >= 0 && this.pocketCams.length < 4; bi--) {
      if (!firstFrame.balls[bi]?.active || lastFrame.balls[bi].active) continue;
      let bestFrame = firstFrame;
      for (let fi = this.frames.length - 1; fi >= 0; fi--) {
        const s = this.frames[fi].balls[bi];
        if (s.active && s.y >= PLAY_AREA.y) {
          bestFrame = this.frames[fi];
          break;
        }
      }
      const bs = bestFrame.balls[bi];
      let nearestIdx = 0;
      let nearestD2 = Number.MAX_VALUE;
      for (let pi = 0; pi < pockets.length; pi++) {
        const pk = pockets[pi];
        const d2 = (pk.x - bs.x) ** 2 + (pk.z - bs.z) ** 2;
        if (d2 < nearestD2) {
          nearestD2 = d2;
          nearestIdx = pi;
        }
      }
      if (usedPockets.has(nearestIdx)) continue;
      usedPockets.add(nearestIdx);
      const pk = pockets[nearestIdx];

      // Position camera cleanly inward toward table center so it looks straight into the pocket cavity!
      const toCenterX = PLAY_AREA.x - pk.x;
      const toCenterZ = PLAY_AREA.z - pk.z;
      const dist = Math.hypot(toCenterX, toCenterZ) || 1;
      const inX = toCenterX / dist;
      const inZ = toCenterZ / dist;
      const camPos = new Vector3(
        pk.x + inX * 0.72,
        PLAY_AREA.y + 0.36,
        pk.z + inZ * 0.72
      );

      this.pocketCams.push({
        label: `POCKET ${this.pocketCams.length + 1}`,
        camPos,
        lookAt: new Vector3(pk.x, PLAY_AREA.y + 0.03, pk.z),
        pocketIdx: nearestIdx,
        targetBall: bi,
      });
    }
  }

  public getCameraLabel(): string {
    if (this.camIndex === 0) return 'BROADCAST';
    if (this.camIndex === -1) return 'SHOT CAM';
    const rig = this.pocketCams[this.camIndex - 1];
    return rig ? rig.label : 'BROADCAST';
  }

  public cycleCamera(): void {
    // Cycle: 0 (BROADCAST) -> -1 (SHOT CAM) -> 1..N (POCKET cams) -> 0
    if (this.camIndex === 0) {
      this.camIndex = -1;
    } else if (this.camIndex === -1) {
      this.camIndex = this.pocketCams.length > 0 ? 1 : 0;
    } else {
      this.camIndex = this.camIndex < this.pocketCams.length ? this.camIndex + 1 : 0;
    }
  }

  public cycleSpeed(): 1 | 0.5 | 0.25 {
    this.speedMode = this.speedMode === 1 ? 0.5 : this.speedMode === 0.5 ? 0.25 : 1;
    return this.speedMode;
  }

  public seek(pct: number): void {
    this.playHead = Math.max(0, Math.min(1, pct)) * this.duration;
    this.lastAudioTime = this.playHead;
  }

  public stepBy(deltaSec: number): void {
    this.playing = false;
    this.playHead = Math.max(0, Math.min(this.duration, this.playHead + deltaSec));
    this.lastAudioTime = this.playHead;
  }

  public restart(): void {
    this.playHead = 0;
    this.lastAudioTime = -0.001;
    this.playing = true;
  }

  public getEffectiveSpeed(): number {
    return this.slowMo ? 0.25 : this.speedMode;
  }

  /** Advances playhead and returns any audio events crossed during forward playback. */
  public advance(dt: number): { ended: boolean; audio: ReplayAudioEvent[] } {
    const audio: ReplayAudioEvent[] = [];
    if (!this.playing) return { ended: false, audio };
    const prev = this.lastAudioTime < 0 ? this.playHead - 0.001 : this.lastAudioTime;
    const scale = this.getEffectiveSpeed();
    this.playHead += dt * scale;

    for (let i = 0; i < this.audioEvents.length; i++) {
      const ev = this.audioEvents[i];
      if (ev.t > prev && ev.t <= this.playHead) audio.push(ev);
    }
    this.lastAudioTime = this.playHead;

    if (this.playHead >= this.duration) {
      if (this.loop) {
        this.playHead = 0;
        this.lastAudioTime = -0.001;
        return { ended: false, audio };
      }
      this.playHead = this.duration;
      this.playing = false;
      return { ended: true, audio };
    }
    return { ended: false, audio };
  }

  public sampleAt(time: number): { frame: ReplayFrame; next: ReplayFrame; ratio: number } | null {
    const n = this.frames.length;
    if (n === 0) return null;
    if (time <= 0) return { frame: this.frames[0], next: this.frames[0], ratio: 0 };
    if (time >= this.duration) return { frame: this.frames[n - 1], next: this.frames[n - 1], ratio: 0 };
    let lo = 0;
    let hi = n - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (this.frames[mid].t <= time) lo = mid;
      else hi = mid;
    }
    const a = this.frames[lo];
    const b = this.frames[hi];
    const span = b.t - a.t;
    return { frame: a, next: b, ratio: span > 1e-6 ? (time - a.t) / span : 0 };
  }

  public slerpBallOrientation(a: BallSample, b: BallSample, ratio: number): [number, number, number, number] {
    _qA.set(a.qx, a.qy, a.qz, a.qw);
    _qB.set(b.qx, b.qy, b.qz, b.qw);
    BQuat.SlerpToRef(_qA, _qB, ratio, _qOut);
    return [_qOut.x, _qOut.y, _qOut.z, _qOut.w];
  }

  public getCameraForFrame(frame: ReplayFrame, next?: ReplayFrame, ratio = 0): { pos: Vector3; target: Vector3 } {
    if (this.camIndex === -1) {
      const n = next ?? frame;
      const lerp = (u: number, v: number) => u + (v - u) * ratio;
      return {
        pos: new Vector3(
          lerp(frame.cam.px, n.cam.px),
          lerp(frame.cam.py, n.cam.py),
          lerp(frame.cam.pz, n.cam.pz)
        ),
        target: new Vector3(
          lerp(frame.cam.tx, n.cam.tx),
          lerp(frame.cam.ty, n.cam.ty),
          lerp(frame.cam.tz, n.cam.tz)
        ),
      };
    }
    if (this.camIndex > 0 && this.camIndex <= this.pocketCams.length) {
      const rig = this.pocketCams[this.camIndex - 1];
      const bs = frame.balls[rig.targetBall];
      const tgt = bs && bs.active ? new Vector3(bs.x, Math.max(PLAY_AREA.y, bs.y), bs.z) : rig.lookAt;
      return { pos: rig.camPos, target: tgt };
    }
    // Unobstructed World-Snooker TV BROADCAST overview (clear sightline below canopy hood!)
    return {
      pos: new Vector3(0, 2.48, 3.05),
      target: new Vector3(0, PLAY_AREA.y, -0.05),
    };
  }
}
