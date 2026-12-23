import {
  AI_PROFILES,
  BallOn,
  type GContext,
  type PlayerSnapshot,
} from '../../shared/constants.js';
import { formatTime } from '../../shared/math.js';
import type { RoomInfo, RoomSummary } from '../../shared/protocol.js';

export type MsgType = 'info' | 'success' | 'warning' | 'error';

const BALL_ON_HEX: Readonly<Record<number, string>> = {
  [BallOn.RED]: 'radial-gradient(circle at 35% 32%, #ff5a4f 0%, #c01510 58%, #5e0505 100%)',
  [BallOn.YELLOW]: 'radial-gradient(circle at 35% 32%, #ffe65c 0%, #d4a100 58%, #6d4f00 100%)',
  [BallOn.GREEN]: 'radial-gradient(circle at 35% 32%, #44dd7a 0%, #0e7a34 58%, #043817 100%)',
  [BallOn.BROWN]: 'radial-gradient(circle at 35% 32%, #b86c36 0%, #6d3411 58%, #2e1406 100%)',
  [BallOn.BLUE]: 'radial-gradient(circle at 35% 32%, #4da6ff 0%, #0f4ab8 58%, #061f54 100%)',
  [BallOn.PINK]: 'radial-gradient(circle at 35% 32%, #ff99b8 0%, #d64974 58%, #6b1a34 100%)',
  [BallOn.BLACK]: 'radial-gradient(circle at 35% 32%, #666666 0%, #161616 58%, #000000 100%)',
  [BallOn.COLOR_ALL]: 'conic-gradient(#d4a100, #0e7a34, #6d3411, #0f4ab8, #d64974, #161616, #d4a100)',
};

const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.userAgent);
const MOD_LABEL = isMac ? 'cmd' : 'Alt';

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] || c));
}

export interface UIActions {
  onOpenOnline: () => void;
  onOpenSingle: () => void;
  onStartPractice: () => void;
  onOpenAbout: () => void;
  onSelectAI: (aiId: string) => void;
  onCreateRoom: (displayName: string) => void;
  onJoinRoom: (code: string, displayName: string) => void;
  onRefreshRooms: () => void;
  onQuickMatch: (displayName: string) => void;
  onCancelQuickMatch: () => void;
  onLeaveRoom: () => void;
  onToggleMute: () => void;
  onPauseClick: () => void;
  onReplayClick: () => void;
  onOpenControls: () => void;
  onResume: () => void;
  onRestart: () => void;
  onConcede: () => void;
  onQuit: () => void;
  onRetry: () => void;
  onBackHome: () => void;
  onSpinChange: (px: number, py: number) => void;
  onPowerChange: (p: number) => void;
  onReplayPlayPause: () => void;
  onReplayRestart: () => void;
  onReplaySpeedToggle: () => void;
  onReplayCamCycle: () => void;
  onReplayLoopToggle: () => void;
  onReplaySeek: (pct: number) => void;
  onReplayClose: () => void;
}

export class UILayer {
  private readonly root: HTMLElement;
  private readonly actions: UIActions;

  private homeLayer: HTMLElement;
  private scoreContainer: HTMLElement;
  private scoreLeft: HTMLElement;
  private scoreRight: HTMLElement;
  private centerPill: HTMLElement;
  private ingameControls: HTMLElement;
  private replayBtn: HTMLButtonElement;
  private pauseBtn: HTMLButtonElement;
  private muteBtn: HTMLButtonElement;
  private shortcutsBar: HTMLElement;
  private aimCluster: HTMLElement;
  private spinBall: HTMLElement;
  private spinDot: HTMLElement;
  private spinReadout: HTMLElement;
  private powerTrack: HTMLElement;
  private powerFill: HTMLElement;
  private powerLbl: HTMLElement;
  private replayBar: HTMLElement;
  private replayPlayBtn: HTMLElement;
  private replayProgress: HTMLElement;
  private replayTimeLbl: HTMLElement;
  private replaySpeedBtn: HTMLElement;
  private replayCamBtn: HTMLElement;
  private replayLoopBtn: HTMLElement;
  private messageBox: HTMLElement;
  private modalHost: HTMLElement;

  private messageTimer: number | null = null;
  private modalKind: string | null = null;
  private playerName = 'PLAYER 1';
  private cachedRooms: RoomSummary[] = [];
  private roomsPollTimer: number | null = null;
  private roomDropdownOpen = false;

  constructor(container: HTMLElement, actions: UIActions) {
    this.root = container;
    this.actions = actions;
    try {
      const saved = localStorage.getItem('pcol_display_name');
      if (saved) this.playerName = saved;
    } catch {
      // ignore
    }

    // Home brand + side menu
    this.homeLayer = document.createElement('div');
    this.homeLayer.innerHTML = `
      <div class="home-brand">
        <div class="title">PCOL</div>
        <div class="subtitle">SNOOKER · 3D &amp; ONLINE</div>
      </div>
      <nav class="game-side-menu">
        <button class="side-button accent" data-act="online">Online Play</button>
        <button class="side-button" data-act="single">Single Play</button>
        <button class="side-button" data-act="practice">Practice</button>
        <button class="side-button" data-act="about">About</button>
      </nav>
    `;
    this.homeLayer.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest('button[data-act]') as HTMLButtonElement | null;
      if (!btn) return;
      const act = btn.dataset.act;
      if (act === 'online') this.actions.onOpenOnline();
      else if (act === 'single') this.actions.onOpenSingle();
      else if (act === 'practice') this.actions.onStartPractice();
      else if (act === 'about') this.actions.onOpenAbout();
    });
    this.root.appendChild(this.homeLayer);

    // Scoreboard
    this.scoreContainer = document.createElement('div');
    this.scoreContainer.className = 'score-container no-drag';
    this.scoreContainer.style.display = 'none';
    this.scoreContainer.innerHTML = `
      <div class="score-bar left">
        <h2 class="head"></h2>
        <div class="ball-on-icon"></div>
        <div class="brk-label">BRK</div>
        <div class="brk">0</div>
        <div class="pts">0</div>
      </div>
      <div class="score-bar right">
        <h2 class="head"></h2>
        <div class="ball-on-icon"></div>
        <div class="brk-label">BRK</div>
        <div class="brk">0</div>
        <div class="pts">0</div>
      </div>
    `;
    this.scoreLeft = this.scoreContainer.querySelector('.left')!;
    this.scoreRight = this.scoreContainer.querySelector('.right')!;
    this.root.appendChild(this.scoreContainer);

    // Center info pill (Remaining pts, room code, ping)
    this.centerPill = document.createElement('div');
    this.centerPill.className = 'match-center-pill no-drag';
    this.centerPill.style.display = 'none';
    this.root.appendChild(this.centerPill);

    // Top-right controls (Replay, Mute, Pause)
    this.ingameControls = document.createElement('div');
    this.ingameControls.className = 'ingame-controls';
    this.ingameControls.style.display = 'none';
    this.ingameControls.innerHTML = `
      <button class="icon-btn replay-pill-btn" data-act="replay" title="Replay Last Shot (F)" style="display:none;">
        <svg viewBox="0 0 24 24"><path d="M12 5V1L7 6l5 5V7c3.31 0 6 2.69 6 6s-2.69 6-6 6-6-2.69-6-6H4c0 4.42 3.58 8 8 8s8-3.58 8-8-3.58-8-8-8z"/></svg>
        <span>REPLAY</span>
      </button>
      <button class="icon-btn" data-act="mute" title="Toggle Sound"></button>
      <button class="icon-btn" data-act="pause" title="Menu / Pause (Esc)">
        <svg viewBox="0 0 24 24"><path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/></svg>
      </button>
    `;
    this.replayBtn = this.ingameControls.querySelector('[data-act="replay"]')!;
    this.muteBtn = this.ingameControls.querySelector('[data-act="mute"]')!;
    this.pauseBtn = this.ingameControls.querySelector('[data-act="pause"]')!;
    this.replayBtn.addEventListener('click', () => this.actions.onReplayClick());
    this.muteBtn.addEventListener('click', () => this.actions.onToggleMute());
    this.pauseBtn.addEventListener('click', () => this.actions.onPauseClick());
    this.root.appendChild(this.ingameControls);

    // Aim HUD Cluster (interactive Spin Ball + vertical Power Track)
    this.aimCluster = document.createElement('div');
    this.aimCluster.className = 'hud-aim-cluster no-drag';
    this.aimCluster.style.display = 'none';
    this.aimCluster.innerHTML = `
      <div class="spin-widget">
        <div class="spin-ball" title="Click or drag to apply spin (C to clear)"><div class="spin-dot" style="left:50%;top:50%;"></div></div>
        <div class="spin-meta"><span>SPIN</span><span class="elev-val">0°</span></div>
      </div>
      <div class="power-hud">
        <div class="track" title="Drag or scroll wheel to adjust power"><div class="fill" style="height:50%;"></div></div>
        <div class="lbl">50%</div>
      </div>
    `;
    this.spinBall = this.aimCluster.querySelector('.spin-ball')!;
    this.spinDot = this.aimCluster.querySelector('.spin-dot')!;
    this.spinReadout = this.aimCluster.querySelector('.elev-val')!;
    this.powerTrack = this.aimCluster.querySelector('.track')!;
    this.powerFill = this.aimCluster.querySelector('.fill')!;
    this.powerLbl = this.aimCluster.querySelector('.lbl')!;
    this.bindSpinAndPowerControls();
    this.root.appendChild(this.aimCluster);

    // Shortcuts bar
    this.shortcutsBar = document.createElement('div');
    this.shortcutsBar.className = 'shortcuts-bar no-drag';
    this.shortcutsBar.style.display = 'none';
    this.shortcutsBar.innerHTML = `
      <div class="shortcut-group stand-group">
        <div class="shortcut-item aim-key"><span class="kb">W</span>AIM</div>
        <div class="shortcut-item"><span class="kb">X</span>CROUCH</div>
        <div class="shortcut-item pickup-key"><span class="kb">P</span>PLACE BALL</div>
        <div class="shortcut-item"><span class="kb">A/D</span>ORBIT</div>
      </div>
      <div class="shortcut-group aim-group" style="display:none;">
        <div class="shortcut-item"><span class="kb">S</span>STAND</div>
        <div class="shortcut-item"><span class="kb">SPACE</span>SHOT</div>
        <div class="shortcut-item"><span class="kb">${MOD_LABEL}+DRAG</span>SPIN</div>
        <div class="shortcut-item"><span class="kb">C</span>CLEAR SPIN</div>
        <div class="shortcut-item"><span class="kb">Q/E</span>POWER</div>
        <div class="shortcut-item"><span class="kb">${MOD_LABEL}+WHEEL</span>ELEV</div>
      </div>
      <a class="more-button" title="Controls Guide (/)">···</a>
    `;
    this.shortcutsBar.querySelector('.more-button')!.addEventListener('click', () => this.actions.onOpenControls());
    this.root.appendChild(this.shortcutsBar);

    // Replay control bar (full broadcast HUD)
    this.replayBar = document.createElement('div');
    this.replayBar.className = 'replay-control no-drag';
    this.replayBar.style.display = 'none';
    this.replayBar.innerHTML = `
      <h3 class="head">REPLAY</h3>
      <button class="icon-btn replay-ctrl-btn" data-act="restart" title="Restart">⏮</button>
      <button class="icon-btn replay-ctrl-btn" data-act="pp" title="Play / Pause (Space)">❚❚</button>
      <div class="progress-bar"><div class="progress-len"></div></div>
      <span class="replay-time" data-act="time">0.0 / 0.0s</span>
      <button class="replay-chip" data-act="speed" title="Playback Speed (hold S for 0.25×)">1×</button>
      <button class="replay-chip" data-act="cam" title="Cycle Camera (C)">BROADCAST</button>
      <button class="replay-chip" data-act="loop" title="Toggle Loop">LOOP</button>
      <button class="icon-btn replay-ctrl-btn" data-act="close" title="Close Replay (Esc)">✕</button>
    `;
    this.replayPlayBtn = this.replayBar.querySelector('[data-act="pp"]')!;
    this.replayProgress = this.replayBar.querySelector('.progress-len')!;
    this.replayTimeLbl = this.replayBar.querySelector('[data-act="time"]')!;
    this.replaySpeedBtn = this.replayBar.querySelector('[data-act="speed"]')!;
    this.replayCamBtn = this.replayBar.querySelector('[data-act="cam"]')!;
    this.replayLoopBtn = this.replayBar.querySelector('[data-act="loop"]')!;
    const pBar = this.replayBar.querySelector('.progress-bar') as HTMLElement;
    this.replayBar.querySelector('[data-act="restart"]')!.addEventListener('click', () => this.actions.onReplayRestart());
    this.replayPlayBtn.addEventListener('click', () => this.actions.onReplayPlayPause());
    this.replaySpeedBtn.addEventListener('click', () => this.actions.onReplaySpeedToggle());
    this.replayCamBtn.addEventListener('click', () => this.actions.onReplayCamCycle());
    this.replayLoopBtn.addEventListener('click', () => this.actions.onReplayLoopToggle());
    this.replayBar.querySelector('[data-act="close"]')!.addEventListener('click', () => this.actions.onReplayClose());
    let scrubbing = false;
    const seekEvt = (e: PointerEvent) => {
      const r = pBar.getBoundingClientRect();
      const pct = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
      this.actions.onReplaySeek(pct);
    };
    pBar.addEventListener('pointerdown', (e) => { scrubbing = true; pBar.setPointerCapture(e.pointerId); seekEvt(e); });
    pBar.addEventListener('pointermove', (e) => { if (scrubbing) seekEvt(e); });
    pBar.addEventListener('pointerup', () => { scrubbing = false; });
    this.root.appendChild(this.replayBar);

    // Toast message box
    this.messageBox = document.createElement('div');
    this.messageBox.className = 'game-box message-box';
    this.messageBox.style.display = 'none';
    this.root.appendChild(this.messageBox);

    // Modal host
    this.modalHost = document.createElement('div');
    this.root.appendChild(this.modalHost);

    this.setMuteIcon(false);
  }

  private bindSpinAndPowerControls(): void {
    let spinDragging = false;
    const updateSpin = (e: PointerEvent) => {
      const rect = this.spinBall.getBoundingClientRect();
      const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      const ny = -(((e.clientY - rect.top) / rect.height) * 2 - 1);
      const len = Math.hypot(nx, ny);
      const cx = len > 1 ? nx / len : nx;
      const cy = len > 1 ? ny / len : ny;
      this.actions.onSpinChange(cx, cy);
    };
    this.spinBall.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      spinDragging = true;
      this.spinBall.setPointerCapture(e.pointerId);
      updateSpin(e);
    });
    this.spinBall.addEventListener('pointermove', (e) => {
      if (spinDragging) {
        e.stopPropagation();
        updateSpin(e);
      }
    });
    this.spinBall.addEventListener('pointerup', () => { spinDragging = false; });

    let powerDragging = false;
    const updatePow = (e: PointerEvent) => {
      const rect = this.powerTrack.getBoundingClientRect();
      const p = Math.max(0, Math.min(1, 1 - (e.clientY - rect.top) / rect.height));
      this.actions.onPowerChange(p);
    };
    this.powerTrack.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      powerDragging = true;
      this.powerTrack.setPointerCapture(e.pointerId);
      updatePow(e);
    });
    this.powerTrack.addEventListener('pointermove', (e) => {
      if (powerDragging) {
        e.stopPropagation();
        updatePow(e);
      }
    });
    this.powerTrack.addEventListener('pointerup', () => { powerDragging = false; });
  }

  public setMuteIcon(muted: boolean): void {
    this.muteBtn.innerHTML = muted
      ? `<svg viewBox="0 0 24 24"><path d="M16.5 12c0-1.77-1.02-3.29-2.5-4.03v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51A8.796 8.796 0 0 0 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3 3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06a8.99 8.99 0 0 0 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4 9.91 6.09 12 8.18V4z"/></svg>`
      : `<svg viewBox="0 0 24 24"><path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z"/></svg>`;
  }

  public showHome(): void {
    this.homeLayer.style.display = '';
    this.scoreContainer.style.display = 'none';
    this.centerPill.style.display = 'none';
    this.ingameControls.style.display = 'none';
    this.shortcutsBar.style.display = 'none';
    this.aimCluster.style.display = 'none';
    this.replayBar.style.display = 'none';
    this.hideMessage();
    this.closeModal();
  }

  public showGameHUD(isDuo: boolean): void {
    this.homeLayer.style.display = 'none';
    this.scoreContainer.style.display = '';
    this.scoreContainer.classList.toggle('single', !isDuo);
    this.scoreRight.style.display = isDuo ? '' : 'none';
    this.centerPill.style.display = '';
    this.ingameControls.style.display = 'flex';
    this.ingameControls.classList.toggle('lower', isDuo);
    this.shortcutsBar.style.display = 'flex';
    this.replayBar.style.display = 'none';
  }

  public setReplayVisible(visible: boolean, canShowReplayBtn: boolean): void {
    this.replayBtn.style.display = canShowReplayBtn && !visible ? 'flex' : 'none';
    this.pauseBtn.style.display = visible ? 'none' : 'flex';
    this.replayBar.style.display = visible ? 'flex' : 'none';
    this.scoreContainer.style.display = visible ? 'none' : '';
    this.centerPill.style.display = visible ? 'none' : '';
    this.shortcutsBar.style.display = visible ? 'none' : 'flex';
    this.aimCluster.style.display = 'none';
  }

  public updateReplayUI(
    playing: boolean,
    progress: number,
    slowMo: boolean,
    currentTime = 0,
    duration = 0,
    speed = 1,
    camLabel = 'BROADCAST',
    loop = false
  ): void {
    this.replayPlayBtn.textContent = playing ? '❚❚' : '▶';
    this.replayProgress.style.width = `${Math.round(progress * 10000) / 100}%`;
    this.replayProgress.classList.toggle('slomo', slowMo || speed < 1);
    this.replayTimeLbl.textContent = `${currentTime.toFixed(1)} / ${duration.toFixed(1)}s`;
    this.replaySpeedBtn.textContent = `${slowMo ? 0.25 : speed}×`;
    this.replaySpeedBtn.classList.toggle('active', slowMo || speed < 1);
    this.replayCamBtn.textContent = camLabel;
    this.replayLoopBtn.classList.toggle('active', loop);
  }

  public updateScoreboard(
    players: PlayerSnapshot[],
    gCtx: GContext,
    remainingPts: number,
    onlineMeta?: { roomCode: string; pingMs: number; connected: boolean }
  ): void {
    const isDuo = players.length > 1;
    const p0 = players[0];
    const p1 = isDuo ? players[1] : null;
    const pts0 = isDuo ? p0.pts - p1!.penalty : p0.pts;
    const pts1 = isDuo ? p1!.pts - p0.penalty : 0;

    const fillBar = (el: HTMLElement, p: PlayerSnapshot, pts: number, active: boolean) => {
      el.classList.toggle('active-turn', active);
      el.querySelector('.head')!.textContent = p.displayName.toUpperCase();
      el.querySelector('.brk')!.textContent = String(p.brk);
      el.querySelector('.pts')!.textContent = String(pts);
      const icon = el.querySelector('.ball-on-icon') as HTMLElement;
      if (active && gCtx.ballOn > 0 && BALL_ON_HEX[gCtx.ballOn]) {
        icon.style.display = 'block';
        icon.style.background = BALL_ON_HEX[gCtx.ballOn];
      } else {
        icon.style.display = 'none';
      }
    };

    fillBar(this.scoreLeft, p0, pts0, gCtx.playerIndex === 0);
    if (p1) fillBar(this.scoreRight, p1, pts1, gCtx.playerIndex === 1);

    const diff = isDuo ? Math.abs(pts0 - pts1) : 0;
    const parts: string[] = [`<span>LEFT <span class="amber">${remainingPts}</span></span>`];
    if (isDuo && diff > 0) {
      parts.push(`<span class="muted">|</span><span>LEAD <span class="amber">${diff}</span></span>`);
    }
    if (onlineMeta) {
      parts.push(`<span class="muted">|</span><span>ROOM <span class="amber">${onlineMeta.roomCode}</span></span>`);
      parts.push(
        `<span class="${onlineMeta.connected ? 'ok' : 'error-copy'}">${
          onlineMeta.connected ? onlineMeta.pingMs + 'ms' : 'OFFLINE'
        }</span>`
      );
    }
    this.centerPill.innerHTML = parts.join('');
  }

  public updateShortcuts(isAiming: boolean, isMyTurn: boolean, canInHand: boolean, visible: boolean): void {
    this.shortcutsBar.style.opacity = visible ? '1' : '0';
    this.shortcutsBar.style.pointerEvents = visible ? 'auto' : 'none';
    const standG = this.shortcutsBar.querySelector('.stand-group') as HTMLElement;
    const aimG = this.shortcutsBar.querySelector('.aim-group') as HTMLElement;
    standG.style.display = isAiming ? 'none' : 'flex';
    aimG.style.display = isAiming ? 'flex' : 'none';
    const aimKey = standG.querySelector('.aim-key') as HTMLElement;
    const pickupKey = standG.querySelector('.pickup-key') as HTMLElement;
    aimKey.style.display = isMyTurn ? 'flex' : 'none';
    pickupKey.style.display = isMyTurn && canInHand ? 'flex' : 'none';
    this.aimCluster.style.display = isAiming && isMyTurn && visible ? 'flex' : 'none';
  }

  public updateSpinAndPower(tipPctX: number, tipPctY: number, elevDeg: number, power: number): void {
    this.spinDot.style.left = `${50 + tipPctX * 36}%`;
    this.spinDot.style.top = `${50 - tipPctY * 36}%`;
    this.spinReadout.textContent = `${Math.round(elevDeg)}°`;
    this.powerFill.style.height = `${Math.round(power * 100)}%`;
    this.powerLbl.textContent = `${Math.round(power * 100)}%`;
  }

  public showMessage(head: string, bodyHtml: string, type: MsgType = 'info', durationSec?: number): void {
    if (this.messageTimer !== null) {
      clearTimeout(this.messageTimer);
      this.messageTimer = null;
    }
    const cls = type === 'error' ? 'error-copy' : type === 'success' ? 'success-copy' : type === 'warning' ? 'warning-copy' : 'bright-copy';
    this.messageBox.className = `game-box message-box msg-${type}`;
    this.messageBox.innerHTML = `
      <h3 class="${cls}" style="padding:0 2rem;">${head}</h3>
      <div class="box-body-copy">${bodyHtml}</div>
    `;
    this.messageBox.style.display = 'block';
    const auto = durationSec ?? Math.min(12, 1.5 + 0.06 * (head.length + bodyHtml.length));
    if (auto > 0) {
      this.messageTimer = window.setTimeout(() => this.hideMessage(), auto * 1000);
    }
  }

  public hideMessage(): void {
    if (this.messageTimer !== null) {
      clearTimeout(this.messageTimer);
      this.messageTimer = null;
    }
    this.messageBox.style.display = 'none';
  }

  public setLoading(visible: boolean): void {
    const el = document.getElementById('game-loading');
    if (el) el.style.display = visible ? 'flex' : 'none';
  }

  private stopRoomsPolling(): void {
    if (this.roomsPollTimer !== null) {
      clearInterval(this.roomsPollTimer);
      this.roomsPollTimer = null;
    }
  }

  public closeModal(): void {
    this.stopRoomsPolling();
    this.roomDropdownOpen = false;
    this.modalHost.innerHTML = '';
    this.modalKind = null;
  }

  public get openModalKind(): string | null {
    return this.modalKind;
  }

  private renderModal(kind: string, boxClass: string, headHtml: string, bodyHtml: string, footHtml: string, lock = true): HTMLElement {
    this.stopRoomsPolling();
    this.modalKind = kind;
    this.modalHost.innerHTML = `
      ${lock ? '<div class="modal-backdrop"></div>' : ''}
      <div class="game-box stack-box ${boxClass}">
        ${headHtml ? `<h2 class="box-head bright-copy">${headHtml}</h2>` : ''}
        <div class="box-body">${bodyHtml}</div>
        ${footHtml ? `<div class="box-foot">${footHtml}</div>` : ''}
      </div>
    `;
    return this.modalHost.querySelector('.game-box')!;
  }

  public openDifficultyModal(): void {
    const items = AI_PROFILES.map((p) => {
      let dots = '';
      for (let i = 0; i < 5; i++) {
        const cls = p.level >= i + 1 ? 'full' : p.level >= i + 0.5 ? 'half' : '';
        dots += `<span class="diff-dot ${cls}"></span>`;
      }
      return `
        <section class="difficulty-item clickable-section" data-ai="${p.id}">
          <div class="ai-name ${p.tier}">${p.displayName}</div>
          <div>
            <div class="diff-dots">${dots}</div>
            <h3>${p.label}</h3>
          </div>
        </section>
      `;
    }).join('');
    const box = this.renderModal('difficulty', 'difficulty-box', 'SELECT LEVEL', items, '<button class="default-button" data-close>CANCEL</button>');
    box.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      const item = target.closest('[data-ai]') as HTMLElement | null;
      if (item) {
        this.closeModal();
        this.actions.onSelectAI(item.dataset.ai!);
        return;
      }
      if (target.closest('[data-close]')) this.closeModal();
    });
  }

  public updateRoomList(rooms: RoomSummary[]): void {
    this.cachedRooms = rooms;
    if (this.modalKind !== 'online') return;
    const countEl = this.modalHost.querySelector('[data-room-count]');
    if (countEl) {
      countEl.textContent = String(rooms.length);
    }
    const listEl = this.modalHost.querySelector('[data-room-list]');
    if (!listEl) return;
    if (rooms.length === 0) {
      listEl.innerHTML = `<div class="room-dd-empty">No open rooms yet. Create one or refresh.</div>`;
      return;
    }
    listEl.innerHTML = rooms
      .map((r) => {
        const joinable = r.status === 'waiting' && r.playerCount < r.maxPlayers;
        const statusCls = r.status === 'waiting' ? 'st-wait' : r.status === 'playing' ? 'st-play' : 'st-end';
        const statusLabel = r.status === 'waiting' ? 'WAITING' : r.status === 'playing' ? 'PLAYING' : 'ENDED';
        return `
          <div class="room-dd-item ${joinable ? 'joinable' : 'disabled'}" data-pick-code="${escapeHtml(r.code)}" data-joinable="${joinable ? '1' : '0'}">
            <div class="room-dd-left">
              <span class="room-dd-code">${escapeHtml(r.code)}</span>
              <span class="room-dd-host">HOST: ${escapeHtml(r.hostName)}</span>
            </div>
            <div class="room-dd-right">
              <span class="room-dd-count">${r.playerCount}/${r.maxPlayers}</span>
              <span class="room-dd-status ${statusCls}">${statusLabel}</span>
            </div>
          </div>
        `;
      })
      .join('');
  }

  public openOnlineLobby(
    room: RoomInfo | null,
    waitingQuick: boolean,
    errorMsg?: string,
    prefillCode = ''
  ): void {
    if (room) {
      const shareUrl = `${window.location.origin}${window.location.pathname}?room=${room.code}`;
      const seatsHtml = [0, 1]
        .map((slot) => {
          const p = room.players.find((pl) => pl.slot === slot);
          return `<div class="lobby-seat">
            <span class="bright-copy">PLAYER ${slot + 1}</span>
            <span class="${p ? 'success-copy' : 'dark-copy'}">${p ? escapeHtml(p.displayName.toUpperCase()) : 'WAITING...'}</span>
          </div>`;
        })
        .join('');
      const box = this.renderModal(
        'online_room',
        'online-box',
        'ONLINE ROOM',
        `
          <div class="room-code-display">
            <div class="dark-copy" style="font-size:1.1rem;">SHARE THIS CODE WITH YOUR FRIEND</div>
            <div class="code">${room.code}</div>
            <div style="display:flex;gap:8px;justify-content:center;margin-top:8px;">
              <button class="default-button" style="font-size:1.1rem;padding:4px 14px;" data-copy-code>COPY CODE</button>
              <button class="default-button" style="font-size:1.1rem;padding:4px 14px;" data-copy-link>COPY LINK</button>
            </div>
          </div>
          ${seatsHtml}
          <div class="box-body-copy" style="text-align:center;color:#aaa;">
            Waiting for opponent to join… match starts automatically.
          </div>
        `,
        '<button class="default-button" data-leave>LEAVE</button>'
      );
      box.querySelector('[data-copy-code]')?.addEventListener('click', () => {
        void navigator.clipboard?.writeText(room.code);
        this.showMessage('COPIED', `Room code <b class="bright-copy">${room.code}</b> copied to clipboard.`, 'success', 2.2);
      });
      box.querySelector('[data-copy-link]')?.addEventListener('click', () => {
        void navigator.clipboard?.writeText(shareUrl);
        this.showMessage('COPIED', 'Invite link copied to clipboard.', 'success', 2.2);
      });
      box.querySelector('[data-leave]')?.addEventListener('click', () => {
        this.closeModal();
        this.actions.onLeaveRoom();
      });
      return;
    }

    if (waitingQuick) {
      const box = this.renderModal(
        'online_quick',
        'online-box',
        'QUICK MATCH',
        `<div class="box-body-copy" style="text-align:center;padding:2rem;">
          <div class="loading-spinner endless-r" style="margin:0 auto 1rem;"></div>
          Searching for an opponent…
        </div>`,
        '<button class="default-button" data-cancel-qm>CANCEL</button>'
      );
      box.querySelector('[data-cancel-qm]')?.addEventListener('click', () => {
        this.actions.onCancelQuickMatch();
        this.openOnlineLobby(null, false);
      });
      return;
    }

    const box = this.renderModal(
      'online',
      'online-box',
      'ONLINE PLAY',
      `
        <div class="online-field">
          <label>DISPLAY NAME</label>
          <input class="online-input" data-name maxlength="14" value="${escapeHtml(this.playerName)}" placeholder="PLAYER 1" />
        </div>
        <div class="online-field room-select-wrap">
          <div class="room-label-row">
            <label>JOIN BY ROOM CODE</label>
            <button type="button" class="room-count-pill" data-toggle-rooms-lbl>
              OPEN ROOMS (<span data-room-count>${this.cachedRooms.length}</span>) ▾
            </button>
          </div>
          <div class="room-row">
            <div class="room-input-wrap">
              <input class="online-input" data-code maxlength="6" value="${escapeHtml(prefillCode)}" placeholder="E.G. SNK482" autocomplete="off" />
              <button type="button" class="room-dd-toggle" data-toggle-rooms title="Show open rooms">▾</button>
            </div>
            <button class="default-button primary" data-join>JOIN</button>
          </div>
          <div class="room-dropdown" data-room-dropdown style="display:${this.roomDropdownOpen ? 'block' : 'none'};">
            <div class="room-dd-head">
              <span>ACTIVE ROOMS</span>
              <button type="button" class="room-dd-refresh" data-refresh-rooms>↻ REFRESH</button>
            </div>
            <div class="room-dd-list" data-room-list></div>
          </div>
        </div>
        ${errorMsg ? `<div class="online-error">${escapeHtml(errorMsg)}</div>` : ''}
      `,
      `
        <button class="default-button primary" data-create>CREATE ROOM</button>
        <button class="default-button" data-quick>QUICK MATCH</button>
        <button class="default-button" data-close>CANCEL</button>
      `
    );

    const nameInput = box.querySelector('[data-name]') as HTMLInputElement;
    const codeInput = box.querySelector('[data-code]') as HTMLInputElement;
    const dropdown = box.querySelector('[data-room-dropdown]') as HTMLElement;
    const listEl = box.querySelector('[data-room-list]') as HTMLElement;
    const saveName = () => {
      const v = nameInput.value.trim().slice(0, 14) || 'PLAYER';
      this.playerName = v;
      try { localStorage.setItem('pcol_display_name', v); } catch { /* ignore */ }
      return v;
    };
    const setDropdownOpen = (open: boolean) => {
      this.roomDropdownOpen = open;
      dropdown.style.display = open ? 'block' : 'none';
      const chev = box.querySelector('[data-toggle-rooms]');
      if (chev) chev.textContent = open ? '▴' : '▾';
      const lbl = box.querySelector('[data-toggle-rooms-lbl]');
      if (lbl) lbl.innerHTML = `OPEN ROOMS (<span data-room-count>${this.cachedRooms.length}</span>) ${open ? '▴' : '▾'}`;
      if (open) this.actions.onRefreshRooms();
    };

    // Populate immediately & keep list live every 3s while online lobby stays open
    this.updateRoomList(this.cachedRooms);
    this.actions.onRefreshRooms();
    this.roomsPollTimer = window.setInterval(() => {
      if (this.modalKind === 'online') this.actions.onRefreshRooms();
    }, 3000);

    box.querySelector('[data-toggle-rooms]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      setDropdownOpen(!this.roomDropdownOpen);
    });
    box.querySelector('[data-toggle-rooms-lbl]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      setDropdownOpen(!this.roomDropdownOpen);
    });
    box.querySelector('[data-refresh-rooms]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.actions.onRefreshRooms();
    });
    listEl.addEventListener('click', (e) => {
      const row = (e.target as HTMLElement).closest('[data-pick-code]') as HTMLElement | null;
      if (!row) return;
      const picked = row.dataset.pickCode!;
      const joinable = row.dataset.joinable === '1';
      codeInput.value = picked;
      if (joinable) {
        setDropdownOpen(false);
        this.actions.onJoinRoom(picked, saveName());
      }
    });
    box.addEventListener('click', (e) => {
      if (this.roomDropdownOpen && !(e.target as HTMLElement).closest('.room-select-wrap')) {
        setDropdownOpen(false);
      }
    });

    box.querySelector('[data-create]')?.addEventListener('click', () => this.actions.onCreateRoom(saveName()));
    box.querySelector('[data-join]')?.addEventListener('click', () => {
      const code = codeInput.value.trim().toUpperCase();
      if (code.length < 4) {
        this.openOnlineLobby(null, false, 'Please enter a valid room code.', code);
        return;
      }
      this.actions.onJoinRoom(code, saveName());
    });
    box.querySelector('[data-quick]')?.addEventListener('click', () => this.actions.onQuickMatch(saveName()));
    box.querySelector('[data-close]')?.addEventListener('click', () => this.closeModal());
    codeInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') (box.querySelector('[data-join]') as HTMLButtonElement).click();
    });
  }

  public openPauseMenu(isOnline: boolean): void {
    const body = isOnline
      ? `
        <div class="line-section ss-l clickable-section" data-sid="resume">RESUME</div>
        <div class="line-section ss-l clickable-section" data-sid="controls">CONTROLS GUIDE</div>
        <div class="line-section ss-l clickable-section error-copy" data-sid="concede">CONCEDE FRAME</div>
        <div class="line-section ss-l clickable-section" data-sid="quit">LEAVE ROOM</div>
      `
      : `
        <div class="line-section ss-l clickable-section" data-sid="resume">RESUME</div>
        <div class="line-section ss-l clickable-section" data-sid="restart">RESTART</div>
        <div class="line-section ss-l clickable-section" data-sid="concede">CONCEDE FRAME</div>
        <div class="line-section ss-l clickable-section" data-sid="controls">CONTROLS GUIDE</div>
        <div class="line-section ss-l clickable-section" data-sid="quit">QUIT</div>
      `;
    const box = this.renderModal('pause', 'pause-box', 'PAUSED', body, '<button class="default-button" data-close>RESUME</button>');
    box.addEventListener('click', (e) => {
      const el = (e.target as HTMLElement).closest('[data-sid],[data-close]') as HTMLElement | null;
      if (!el) return;
      if (el.hasAttribute('data-close') || el.dataset.sid === 'resume') {
        this.closeModal();
        this.actions.onResume();
      } else if (el.dataset.sid === 'restart') {
        this.openConfirm('Are you sure to restart the game?', () => this.actions.onRestart());
      } else if (el.dataset.sid === 'concede') {
        this.openConfirm('Concede this frame?', () => this.actions.onConcede());
      } else if (el.dataset.sid === 'controls') {
        this.openControlsGuide();
      } else if (el.dataset.sid === 'quit') {
        this.openConfirm(isOnline ? 'Leave this online match?' : 'Are you sure to quit the game?', () => this.actions.onQuit());
      }
    });
  }

  public openConfirm(text: string, onYes: () => void): void {
    const box = this.renderModal(
      'confirm',
      'confirm-box',
      '',
      `<div class="box-body-copy" style="text-align:center;padding:1.4rem 2rem;">${text}</div>`,
      '<button class="default-button primary" data-yes>YES</button><button class="default-button" data-no>NO</button>'
    );
    box.querySelector('[data-yes]')?.addEventListener('click', () => { this.closeModal(); onYes(); });
    box.querySelector('[data-no]')?.addEventListener('click', () => { this.closeModal(); this.actions.onResume(); });
  }

  public openControlsGuide(): void {
    const body = `
      <h3 class="subhead-section">STANDING</h3>
      <div class="flex-section ss-s ali-ms46"><label>ORBIT</label><div><span class="kb">A / D</span> or <span class="kb">← / →</span></div></div>
      <div class="flex-section ss-s ali-ms46"><label>AIM</label><div><span class="kb">W</span> or <span class="kb">↑</span></div></div>
      <div class="flex-section ss-s ali-ms46"><label>CROUCH</label><div><span class="kb">X</span></div></div>
      <div class="flex-section ss-s ali-ms46"><label>PLACE BALL</label><div><span class="kb">P</span> (WHEN IN HAND)</div></div>
      <div class="flex-section ss-s ali-ms46"><label>RESET VIEW</label><div><span class="kb">R</span></div></div>
      <h3 class="subhead-section">AIMING</h3>
      <div class="flex-section ss-s ali-ms46"><label>SHOT</label><div><span class="kb">SPACE</span></div></div>
      <div class="flex-section ss-s ali-ms46"><label>ROTATE AIM</label><div><span class="kb">A/D</span> or <span class="kb">DRAG</span> (<span class="kb">SHIFT</span> FINE)</div></div>
      <div class="flex-section ss-s ali-ms46"><label>ADD SPIN</label><div><span class="kb">${MOD_LABEL}+DRAG</span> or Spin Ball</div></div>
      <div class="flex-section ss-s ali-ms46"><label>CLEAR SPIN</label><div><span class="kb">C</span></div></div>
      <div class="flex-section ss-s ali-ms46"><label>SET POWER</label><div><span class="kb">WHEEL</span> or <span class="kb">Q / E</span></div></div>
      <div class="flex-section ss-s ali-ms46"><label>ELEVATION</label><div><span class="kb">${MOD_LABEL}+WHEEL</span> or <span class="kb">[ / ]</span></div></div>
      <div class="flex-section ss-s ali-ms46"><label>STAND</label><div><span class="kb">S</span> or <span class="kb">↓</span></div></div>
      <h3 class="subhead-section">REPLAY</h3>
      <div class="flex-section ss-s ali-ms46"><label>OPEN REPLAY</label><div><span class="kb">F</span></div></div>
      <div class="flex-section ss-s ali-ms46"><label>PLAY / PAUSE</label><div><span class="kb">SPACE</span></div></div>
      <div class="flex-section ss-s ali-ms46"><label>SCRUB ±0.25s</label><div><span class="kb">A</span>/<span class="kb">D</span> or <span class="kb">←</span>/<span class="kb">→</span></div></div>
      <div class="flex-section ss-s ali-ms46"><label>SLOW MOTION</label><div>Hold <span class="kb">S</span> (0.25×)</div></div>
      <div class="flex-section ss-s ali-ms46"><label>CAMERA</label><div><span class="kb">C</span></div></div>
      <div class="flex-section ss-s ali-ms46"><label>EXIT</label><div><span class="kb">ESC</span></div></div>
    `;
    const box = this.renderModal('controls', 'controls-guide-box', 'CONTROLS GUIDE', body, '<button class="default-button" data-close>CLOSE</button>');
    box.querySelector('[data-close]')?.addEventListener('click', () => { this.closeModal(); this.actions.onResume(); });
  }

  public openAbout(): void {
    const body = `
      <div class="dark-copy">CLEAN-ROOM RECREATION &amp; 2-PLAYER ONLINE EDITION</div>
      <div style="font-size:2rem;color:#d5d5d5;margin:6px 0 18px;">PCOL — SNOOKER</div>
      <p style="color:#aaa;font-size:1.15rem;line-height:1.45;margin-bottom:16px;">
        Physics, rules (<code>std-sno</code>), AI, camera kinematics, and UI design faithfully reconstructed from
        Zhengxi Zhang's original <a href="https://github.com/heyzxz/all-about-pcol" target="_blank">PCOL Snooker</a>,
        rebuilt with procedural Babylon.js PBR/GLSL shaders, Web Audio acoustics, and authoritative WebSocket multiplayer.
      </p>
      <p class="dark-copy" style="font-size:1rem;">Powered by Babylon.js · TypeScript · WebSocket</p>
    `;
    const box = this.renderModal('about', 'about-box', 'ABOUT', body, '<button class="default-button" data-close>CLOSE</button>');
    box.querySelector('[data-close]')?.addEventListener('click', () => this.closeModal());
  }

  public openSingleResult(p: PlayerSnapshot, elapsedSec: number): void {
    const body = `
      <section class="multi-section-group single-result-box">
        <div class="flex-section ss-m ali-justify"><label class="dark-copy">TIME</label><div class="label-div-150 bright-copy">${formatTime(elapsedSec)}</div></div>
        <div class="flex-section ss-m ali-justify"><label class="dark-copy">POINTS</label><div class="label-div-150 bright-copy">${p.pts}</div></div>
        <div class="flex-section ss-m ali-justify"><label class="dark-copy">MAX BREAK</label><div class="label-div-150 bright-copy">${p.maxBrk}</div></div>
        <div class="flex-section ss-m ali-justify"><label class="${p.penalty < 0 ? 'error-copy' : 'dark-copy'}">FOULS</label><div class="label-div-150 ${p.penalty < 0 ? 'error-copy' : 'bright-copy'}">${p.penalty}</div></div>
        <div class="flex-section ss-m ali-justify"><label class="dark-copy">ACCURACY</label><div class="label-div-150 bright-copy">${(p.accuracy * 100).toFixed(1)}%</div></div>
      </section>
    `;
    const box = this.renderModal(
      'result',
      'single-result-box',
      'RESULTS',
      body,
      '<button class="default-button primary" data-retry>RETRY</button><button class="default-button" data-back>BACK</button>'
    );
    box.querySelector('[data-retry]')?.addEventListener('click', () => { this.closeModal(); this.actions.onRetry(); });
    box.querySelector('[data-back]')?.addEventListener('click', () => { this.closeModal(); this.actions.onBackHome(); });
  }

  public openDuoResult(
    p0: PlayerSnapshot,
    p1: PlayerSnapshot,
    mySlot: 0 | 1,
    elapsedSec: number,
    isOnline: boolean,
    concededBy?: 0 | 1,
    rematchStatus?: string
  ): void {
    const n0 = p0.pts - p1.penalty;
    const n1 = p1.pts - p0.penalty;
    const myNet = mySlot === 0 ? n0 : n1;
    const oppNet = mySlot === 0 ? n1 : n0;
    let headline = 'DRAW';
    let headCls = 'bright-copy';
    if (concededBy !== undefined) {
      headline = concededBy === mySlot ? 'YOU CONCEDED' : 'OPPONENT CONCEDED';
      headCls = concededBy === mySlot ? 'error-copy' : 'success-copy';
    } else if (myNet > oppNet) {
      headline = 'YOU WIN!';
      headCls = 'success-copy';
    } else if (myNet < oppNet) {
      headline = 'YOU LOSE';
      headCls = 'error-copy';
    }

    const body = `
      <section class="multi-section-group duo-result-box">
        <div class="flex-section ss-xxl ali-justify s-split">
          <div class="${n0 >= n1 && concededBy !== 0 ? 'success-copy' : 'bright-copy'}">${escapeHtml(p0.displayName.toUpperCase())}</div>
          <div class="${n1 >= n0 && concededBy !== 1 ? 'success-copy' : 'bright-copy'}">${escapeHtml(p1.displayName.toUpperCase())}</div>
        </div>
        <div class="flex-section ss-xl ali-justify-fixed">
          <div class="label-div-250 bright-copy">${n0}</div><label class="dark-copy">POINTS</label><div class="label-div-250 bright-copy">${n1}</div>
        </div>
        <div class="flex-section ss-m ali-justify-fixed">
          <div class="label-div-150 bright-copy">${p0.maxBrk}</div><label class="dark-copy">MAX BREAK</label><div class="label-div-150 bright-copy">${p1.maxBrk}</div>
        </div>
        <div class="flex-section ss-m ali-justify-fixed">
          <div class="label-div-150 bright-copy">${p0.penalty}</div><label class="dark-copy">FOULS</label><div class="label-div-150 bright-copy">${p1.penalty}</div>
        </div>
        <div class="flex-section ss-m ali-justify-fixed s-split">
          <div class="label-div-150 bright-copy">${(p0.accuracy * 100).toFixed(1)}%</div><label class="dark-copy">ACCURACY</label><div class="label-div-150 bright-copy">${(p1.accuracy * 100).toFixed(1)}%</div>
        </div>
        <div class="flex-section ss-l ali-justify-fixed">
          <label class="dark-copy">TIME</label><div class="label-div-150 bright-copy">${formatTime(elapsedSec)}</div>
        </div>
        ${rematchStatus ? `<div class="box-body-copy" style="text-align:center;color:#fca72e;">${escapeHtml(rematchStatus)}</div>` : ''}
      </section>
    `;
    const box = this.renderModal(
      'result',
      'duo-result-box',
      `<span class="${headCls}">${headline}</span>`,
      body,
      `<button class="default-button primary" data-retry>${isOnline ? 'REMATCH' : 'RETRY'}</button><button class="default-button" data-back>BACK</button>`
    );
    box.querySelector('[data-retry]')?.addEventListener('click', () => {
      if (!isOnline) this.closeModal();
      this.actions.onRetry();
    });
    box.querySelector('[data-back]')?.addEventListener('click', () => {
      this.closeModal();
      this.actions.onBackHome();
    });
  }
}
