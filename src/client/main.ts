import './style.css';
import { Vector3 } from '@babylonjs/core';
import {
  BallOn,
  GameState,
  PLAY_AREA,
  PlayerType,
  STICK_SPECS,
  SimEvent,
  computeRemainingPoints,
  getFoulDescription,
  type AimPose,
  type GContext,
  type PlayerSnapshot,
  type RefResult,
} from '../shared/constants.js';
import { Vec3 } from '../shared/math.js';
import { createAIById, type SnookerAI } from '../shared/ai.js';
import { StandardSnookerReferee } from '../shared/rules/referee.js';
import { SnookerSimulator } from '../shared/rules/simulator.js';
import type { ServerMessage } from '../shared/protocol.js';
import { SnookerAudio } from './audio.js';
import { PersonCueController } from './controls/cameraCue.js';
import { InputEventManager } from './controls/input.js';
import { Easing } from './controls/tween.js';
import { NetworkClient } from './network.js';
import { ReplayRecorder } from './replay/movieClip.js';
import { GameView } from './scene/gameView.js';
import { UILayer } from './ui/uiLayer.js';

type AppMode = 'home' | 'practice' | 'ai' | 'online';
type SubMode = 'gaming' | 'inHand' | 'replay';

class PCOLApp {
  private readonly view: GameView;
  private readonly sim: SnookerSimulator;
  private readonly referee: StandardSnookerReferee;
  private readonly audio: SnookerAudio;
  private readonly personCue: PersonCueController;
  private readonly input: InputEventManager;
  private readonly replay: ReplayRecorder;
  private readonly net: NetworkClient;
  private readonly ui: UILayer;

  private mode: AppMode = 'home';
  private subMode: SubMode = 'gaming';
  private gState: number = GameState.NO_GAME;
  private paused = false;
  private matchTime = 0;

  private gCtx: GContext = { nRounds: 0, inHand: 2, playerIndex: 0, ballOn: BallOn.RED };
  private players: PlayerSnapshot[] = [];
  private localSlot: 0 | 1 = 0;
  private ai: SnookerAI | null = null;
  private aiId = 'ai2';
  private aiThinkTimer = -1;
  private aiShootTimer = -1;
  private breakerCounter = 0;

  private pendingReconnectCode: string | null = null;
  private standUpDelay = -1;
  private inHandHover: { x: number; z: number; valid: boolean } | null = null;
  private homeOrbitAngle = -Math.PI * 0.4;
  private lastAimSendTime = 0;
  private remoteAimPose: AimPose | null = null;
  private waitingForServerResult = false;
  private activeShotSeq = 0;
  private keysHeld = { left: false, right: false };

  private lastFrameMs = performance.now();
  private camPosTmp = new Vector3();
  private lookTmp = new Vector3();
  private aiCamPos = new Vector3();
  private aiCamLook = new Vector3();
  private aiCamRaw = 0; // normalized [0..1] for C2 smootherstep Player <-> AI overview glide
  private aiHasDecision = false;
  // Unified one-shot C2 smootherstep camera transition for mode/replay/cut switches
  private camFromPos = new Vector3();
  private camFromLook = new Vector3();
  private camTransRaw = 1;
  private camTransDur = 0.85;
  private hasRenderedFrame = false;
  private lastPrediction: ReturnType<SnookerSimulator['predict']> | null = null;
  private lastPredAt = 0;

  constructor() {
    const canvas = document.getElementById('game-view') as HTMLCanvasElement;
    const container = document.getElementById('game-container') as HTMLElement;

    this.view = new GameView(canvas);
    this.sim = new SnookerSimulator();
    this.sim.syncDefault();
    this.referee = new StandardSnookerReferee();
    this.referee.syncAreaWithSimulator(this.sim);

    this.audio = new SnookerAudio();
    this.personCue = new PersonCueController();
    this.input = new InputEventManager(canvas);
    this.replay = new ReplayRecorder();
    this.net = new NetworkClient();

    this.ui = new UILayer(container, {
      onOpenOnline: () => {
        this.audio.unlock();
        this.ui.openOnlineLobby(null, false);
      },
      onOpenSingle: () => {
        this.audio.unlock();
        this.ui.openDifficultyModal();
      },
      onStartPractice: () => {
        this.audio.unlock();
        this.startLocalMatch('practice');
      },
      onOpenAbout: () => this.ui.openAbout(),
      onSelectAI: (id) => {
        this.aiId = id;
        this.startLocalMatch('ai');
      },
      onCreateRoom: (name) => void this.createOnlineRoom(name),
      onJoinRoom: (code, name) => void this.joinOnlineRoom(code, name),
      onRefreshRooms: () => void this.refreshOnlineRooms(),
      onQuickMatch: (name) => void this.startQuickMatch(name),
      onCancelQuickMatch: () => this.net.cancelQuickMatch(),
      onLeaveRoom: () => {
        this.net.leaveRoom();
        this.enterHome();
      },
      onToggleMute: () => {
        const m = this.audio.toggleMute();
        this.ui.setMuteIcon(m);
      },
      onPauseClick: () => this.togglePause(),
      onReplayClick: () => this.enterReplay(),
      onOpenControls: () => {
        if (this.mode !== 'home' && !this.paused) {
          this.paused = this.mode !== 'online';
          this.input.setEnabled(false);
          this.ui.openControlsGuide();
        }
      },
      onResume: () => {
        this.paused = false;
        this.input.setEnabled(this.mode !== 'home');
      },
      onRestart: () => {
        if (this.mode === 'online') return;
        this.paused = false;
        this.startLocalMatch(this.mode === 'ai' ? 'ai' : 'practice');
      },
      onConcede: () => {
        this.paused = false;
        if (this.mode === 'online') {
          this.net.sendConcede();
        } else {
          this.finishLocalFrame(0);
        }
      },
      onQuit: () => {
        this.paused = false;
        if (this.mode === 'online') this.net.leaveRoom();
        this.enterHome();
      },
      onRetry: () => {
        if (this.mode === 'online') {
          this.net.sendRematch();
        } else {
          this.startLocalMatch(this.mode === 'ai' ? 'ai' : 'practice');
        }
      },
      onBackHome: () => {
        if (this.mode === 'online') this.net.leaveRoom();
        this.enterHome();
      },
      onSpinChange: (px, py) => {
        this.personCue.setTipPercent(px, py);
        this.syncSpinHUD();
      },
      onPowerChange: (p) => {
        this.personCue.setPower(p);
        this.syncSpinHUD();
      },
      onReplayPlayPause: () => {
        if (this.subMode !== 'replay') return;
        if (this.replay.playHead >= this.replay.duration - 0.01) {
          this.replay.restart();
          return;
        }
        this.replay.playing = !this.replay.playing;
      },
      onReplayRestart: () => {
        if (this.subMode !== 'replay') return;
        this.replay.restart();
      },
      onReplaySpeedToggle: () => {
        if (this.subMode !== 'replay') return;
        this.replay.cycleSpeed();
      },
      onReplayCamCycle: () => {
        if (this.subMode !== 'replay') return;
        this.startCamTransition(0.55);
        this.replay.cycleCamera();
      },
      onReplayLoopToggle: () => {
        if (this.subMode !== 'replay') return;
        this.replay.loop = !this.replay.loop;
      },
      onReplaySeek: (pct) => {
        if (this.subMode !== 'replay') return;
        this.replay.seek(pct);
        this.replay.playing = false;
      },
      onReplayClose: () => this.exitReplay(),
    });

    this.ui.setMuteIcon(this.audio.isMuted());

    // Bind simulator events for audio & replay (keep camera rock-steady on impact — no dizzying ball whip!)
    this.sim.onEvent((event, _ballIndex, extra) => {
      if (event === 'sfx_bb') {
        this.audio.playBallClick(extra ?? 1);
        this.replay.recordAudio('bb', extra ?? 1);
      } else if (event === 'sfx_cushion') {
        this.audio.playCushionThud(extra ?? 1);
        this.replay.recordAudio('cushion', extra ?? 1);
      } else if (event === SimEvent.POTTED) {
        this.audio.playPocketDrop();
        this.replay.recordAudio('pot', 1);
      }
    });

    this.bindInputs();
    this.bindNetwork();

    window.addEventListener('resize', () => this.view.resize());
    window.addEventListener('pointerdown', () => this.audio.unlock(), { once: true });

    // Bind balls into cue clearance detector & initial visual sync
    this.personCue.setBallsForClearance(this.sim.getBalls());
    this.sim.reset(true, true);
    this.sim.fastForwardToSleep(0.0167, 60);
    this.view.syncBallsFromSim(this.sim.getBalls());
    this.view.setTargetOpacity(1);
    this.enterHome();

    // Auto-join / auto-reconnect if URL is /CODE (4 chars) or legacy ?room=CODE
    const pathMatch = window.location.pathname.match(/^\/([A-Za-z0-9]{4})\/?$/);
    const rawUrlCode = pathMatch?.[1] ?? new URLSearchParams(window.location.search).get('room') ?? '';
    const urlCode = rawUrlCode.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
    if (urlCode.length === 4) {
      const savedToken = this.net.getSavedToken(urlCode);
      if (savedToken) {
        this.pendingReconnectCode = urlCode;
        void this.net.reconnect(urlCode, savedToken).catch(() => {
          this.pendingReconnectCode = null;
          this.ui.openOnlineLobby(null, false, 'Could not reconnect to server.', urlCode);
        });
      } else {
        this.ui.openOnlineLobby(null, false, undefined, urlCode);
      }
    }

    this.view.engine.runRenderLoop(() => this.tick());
  }

  private isMyTurn(): boolean {
    if (this.mode === 'practice') return true;
    if (this.mode === 'ai') return this.gCtx.playerIndex === 0;
    return this.gCtx.playerIndex === this.localSlot;
  }

  private isAITurn(): boolean {
    return this.mode === 'ai' && this.gCtx.playerIndex === 1;
  }

  private bindInputs(): void {
    // D / Right Arrow (step forward during replay)
    this.input.registerKey({
      codes: ['68', '39'],
      down: () => {
        if (this.subMode === 'replay') {
          this.replay.stepBy(0.25);
          return;
        }
        this.keysHeld.right = true;
        this.personCue.setOrbit(this.keysHeld.left, this.keysHeld.right);
      },
      up: () => {
        this.keysHeld.right = false;
        this.personCue.setOrbit(this.keysHeld.left, this.keysHeld.right);
      },
    });
    // A / Left Arrow (step backward during replay)
    this.input.registerKey({
      codes: ['65', '37'],
      down: () => {
        if (this.subMode === 'replay') {
          this.replay.stepBy(-0.25);
          return;
        }
        this.keysHeld.left = true;
        this.personCue.setOrbit(this.keysHeld.left, this.keysHeld.right);
      },
      up: () => {
        this.keysHeld.left = false;
        this.personCue.setOrbit(this.keysHeld.left, this.keysHeld.right);
      },
    });
    // F -> Replay last shot
    this.input.registerKey({
      codes: ['70'],
      down: () => {
        if (this.subMode === 'gaming' && this.gState === GameState.READY && this.replay.canReplay()) {
          this.enterReplay();
        }
      },
    });
    // Shift (fine aim)
    this.input.registerKey({
      codes: ['16'],
      down: () => this.personCue.setFineAim(true),
      up: () => this.personCue.setFineAim(false),
    });
    // W / Up Arrow -> Aim
    this.input.registerKey({
      codes: ['87', '38'],
      down: () => {
        if (this.subMode === 'replay') return;
        if (this.gState === GameState.READY && this.isMyTurn()) {
          if (this.subMode === 'inHand') this.exitInHand();
          this.ui.hideMessage();
          this.personCue.gotoAim();
          this.lastPrediction = null;
        }
      },
    });
    // S / Down Arrow -> Stand (or 0.25x slow-mo during replay!)
    this.input.registerKey({
      codes: ['83', '40'],
      down: () => {
        if (this.subMode === 'replay') {
          this.replay.slowMo = true;
          return;
        }
        if (this.personCue.tipPhase === 'idle') {
          this.personCue.gotoStand();
        }
      },
      up: () => {
        if (this.subMode === 'replay') {
          this.replay.slowMo = false;
        }
      },
    });
    // X -> Crouch
    this.input.registerKey({
      codes: ['88'],
      down: () => this.personCue.setCrouch(true),
      up: () => this.personCue.setCrouch(false),
    });
    // R -> Reset look-at
    this.input.registerKey({
      codes: ['82'],
      down: () => this.personCue.resetLookAt(),
    });
    // C -> Clear spin (or cycle replay camera!)
    this.input.registerKey({
      codes: ['67'],
      down: () => {
        if (this.subMode === 'replay') {
          this.startCamTransition(0.55);
          this.replay.cycleCamera();
          return;
        }
        if (this.gState === GameState.READY && this.isMyTurn()) {
          this.personCue.clearSpin();
          this.syncSpinHUD();
        }
      },
    });
    // Q / E -> Keyboard power adjust (issue #14!)
    this.input.registerKey({
      codes: ['81'],
      down: () => {
        if (this.gState === GameState.READY && this.isMyTurn()) {
          this.personCue.adjustPower(-0.06);
          this.syncSpinHUD();
        }
      },
    });
    this.input.registerKey({
      codes: ['69'],
      down: () => {
        if (this.gState === GameState.READY && this.isMyTurn()) {
          this.personCue.adjustPower(0.06);
          this.syncSpinHUD();
        }
      },
    });
    // [ / ] -> Keyboard cue elevation adjust (issue #14!)
    this.input.registerKey({
      codes: ['219'],
      down: () => {
        if (this.gState === GameState.READY && this.isMyTurn()) {
          this.personCue.adjustElevation(-0.045);
          this.syncSpinHUD();
        }
      },
    });
    this.input.registerKey({
      codes: ['221'],
      down: () => {
        if (this.gState === GameState.READY && this.isMyTurn()) {
          this.personCue.adjustElevation(0.045);
          this.syncSpinHUD();
        }
      },
    });
    // P -> Place cue ball in hand
    this.input.registerKey({
      codes: ['80'],
      down: () => {
        if (this.subMode === 'inHand') {
          this.exitInHand();
        } else if (this.gState === GameState.READY && this.isMyTurn() && this.gCtx.inHand > 0) {
          this.enterInHand();
        }
      },
    });
    // Space -> Shoot (or play/pause replay!)
    this.input.registerKey({
      codes: ['32'],
      down: () => {
        if (this.subMode === 'replay') {
          if (this.replay.playHead >= this.replay.duration - 0.01) {
            this.replay.restart();
          } else {
            this.replay.playing = !this.replay.playing;
          }
          return;
        }
        if (this.gState === GameState.READY && this.isMyTurn() && this.personCue.isReadyToStroke()) {
          this.launchCurrentPlayerShot();
        }
      },
    });
    // / -> Controls guide
    this.input.registerKey({
      codes: ['191'],
      down: () => {
        if (this.mode !== 'home') {
          this.paused = this.mode !== 'online';
          this.input.setEnabled(false);
          this.ui.openControlsGuide();
        }
      },
    });
    // Esc -> Cancel inHand / Exit replay / Toggle Pause
    this.input.registerKey({
      codes: ['27'],
      down: () => {
        if (this.subMode === 'replay') {
          this.exitReplay();
        } else if (this.subMode === 'inHand') {
          this.exitInHand();
        } else if (this.mode !== 'home') {
          this.togglePause();
        }
      },
    });

    // Pointer / Mouse / Wheel
    this.input.onPress = (x, y) => {
      if (this.subMode !== 'inHand' || !this.isMyTurn()) return;
      const pt = this.view.pickTablePoint(x, y);
      if (!pt) return;
      const valid = this.isValidPlacement(pt.x, pt.z);
      if (!valid) return;
      if (this.mode === 'online') {
        this.net.sendRespot(pt.x, pt.z);
      } else {
        this.sim.respotIndexXYZ(0, pt.x, this.sim.spotY, pt.z);
        this.sim.fastForwardToSleep(0.05, 10);
        if (this.gCtx.inHand > 1) this.gCtx.inHand = 1;
        this.exitInHand();
        this.refreshHUD();
      }
    };

    this.input.onMove = (x, y) => {
      if (this.subMode !== 'inHand') {
        this.inHandHover = null;
        return;
      }
      const pt = this.view.pickTablePoint(x, y);
      if (!pt) {
        this.inHandHover = null;
        return;
      }
      this.inHandHover = {
        x: pt.x,
        z: pt.z,
        valid: this.isValidPlacement(pt.x, pt.z),
      };
    };

    this.input.onDrag = (dx, dy, mod) => {
      if (this.subMode === 'replay') return;
      if (mod && this.personCue.isAiming && this.isMyTurn() && this.gState === GameState.READY) {
        this.personCue.adjustSpinByDrag(dx, dy);
        this.syncSpinHUD();
      } else {
        this.personCue.panByDrag(dx, dy);
      }
    };

    this.input.onWheel = (delta, mod) => {
      if (this.subMode === 'replay') return;
      if (!this.personCue.isAiming || !this.isMyTurn() || this.gState !== GameState.READY) return;
      if (mod) {
        // Exact PCOL: Alt+Wheel raises/lowers cue elevation
        this.personCue.adjustElevation(-delta * 0.0002);
      } else {
        // Exact PCOL: Wheel down adds power (+5e-4 * delta)
        this.personCue.adjustPower(delta * 0.0005);
      }
      this.syncSpinHUD();
    };
  }

  private bindNetwork(): void {
    this.net.onStatusChange = () => {
      if (this.mode === 'online') this.refreshHUD();
    };

    this.net.onMessage((msg: ServerMessage) => {
      switch (msg.type) {
        case 'pong':
          break;

        case 'room_list':
          this.ui.updateRoomList(msg.rooms);
          break;

        case 'error':
          if (this.pendingReconnectCode && (msg.code === 'ROOM_NOT_FOUND' || msg.code === 'INVALID_TOKEN')) {
            const failedCode = this.pendingReconnectCode;
            this.pendingReconnectCode = null;
            this.net.clearSavedToken(failedCode);
            this.setRoomUrl(null);
            this.ui.openOnlineLobby(null, false, msg.message, failedCode);
          } else if (this.ui.openModalKind === 'online') {
            this.ui.openOnlineLobby(null, false, msg.message);
          } else {
            this.ui.showMessage('ERROR', msg.message, 'error', 3.5);
          }
          break;

        case 'quick_match_waiting':
          this.ui.openOnlineLobby(null, true);
          break;

        case 'room_joined':
          this.pendingReconnectCode = null;
          this.setRoomUrl(msg.room.code);
          if (msg.room.status === 'waiting') {
            this.ui.openOnlineLobby(msg.room, false);
          }
          break;

        case 'room_updated':
          if (msg.room.status === 'waiting') {
            this.ui.openOnlineLobby(msg.room, false);
          } else if (this.mode === 'online') {
            this.refreshHUD();
          }
          break;

        case 'game_start':
          this.mode = 'online';
          this.localSlot = this.net.yourSlot;
          this.setRoomUrl(msg.room.code);
          this.players = msg.players;
          this.gCtx = msg.gContext;
          this.sim.applySnapshot(msg.world, true);
          this.gState = GameState.READY;
          this.subMode = 'gaming';
          this.paused = false;
          this.matchTime = 0;
          this.waitingForServerResult = false;
          this.remoteAimPose = null;
          this.ai = null;
          this.standUpDelay = -1;
          this.personCue.cancelTipMotion();
          this.personCue.gotoStand(true);
          this.personCue.resetLookAt();
          this.startCamTransition(1.1);
          this.ui.closeModal();
          this.ui.showGameHUD(true);
          this.input.bind();
          this.input.setEnabled(true);
          this.refreshHUD();
          if (this.isMyTurn() && this.gCtx.inHand === 2) {
            this.enterInHand(true);
          } else if (this.isMyTurn()) {
            this.ui.showMessage('YOUR TURN', 'Press <span class="kb">W</span> to aim.', 'success', 3.5);
          } else {
            this.ui.showMessage('OPPONENT TURN', `${this.players[this.gCtx.playerIndex].displayName.toUpperCase()} breaks first.`, 'info', 3.5);
          }
          break;

        case 'respot_result':
          this.gCtx = msg.gContext;
          this.sim.applySnapshot(msg.world, true);
          if (msg.ok) {
            if (this.subMode === 'inHand') this.exitInHand();
            this.ui.showMessage('BALL PLACED', 'Press <span class="kb">W</span> to aim or <span class="kb">P</span> to adjust.', 'success', 2.6);
          } else if (msg.reason) {
            this.ui.showMessage('CANNOT PLACE', msg.reason, 'warning', 2.5);
          }
          this.refreshHUD();
          break;

        case 'shot_fired': {
          this.activeShotSeq = msg.shotSeq;
          this.gCtx = msg.gContext;
          this.players = msg.players;
          this.sim.applySnapshot(msg.worldBefore, true);
          this.gState = GameState.SIMULATING;
          this.waitingForServerResult = true;
          this.remoteAimPose = null;
          this.view.opponentStick.setEnabled(false);
          this.view.hideGunsight();
          this.lastPrediction = null;
          this.standUpDelay = -1;
          this.personCue.resetLookAt();

          const f32 = new Float32Array(msg.strokeVars);
          const cuePower = Math.min(1, Math.sqrt(f32[6] / 105));
          // Local shooter already heard the cue strike on tip contact; only play for remote spectator!
          if (msg.playerIndex !== this.localSlot) {
            this.audio.playCueStrike(cuePower);
          }
          this.startReplayCapture();
          this.replay.recordAudio('cue', cuePower);
          this.sim.stroke(f32);
          this.refreshHUD();
          break;
        }

        case 'sim_snapshot':
          // Client & server run bit-for-bit identical fixed-step physics from (worldBefore, strokeVars).
          // Do NOT rewind local simulation on normal delayed snapshots (causes rubberbanding / 抽搐)!
          // Only snap forward if this tab severely stalled (e.g. backgrounded > ~0.5s behind server).
          if (
            msg.shotSeq === this.activeShotSeq &&
            this.gState === GameState.SIMULATING &&
            msg.world.evolution > this.sim.evolution + 30
          ) {
            this.sim.applySnapshot(msg.world, true);
          }
          break;

        case 'round_result': {
          this.gCtx = msg.gContext;
          this.players = msg.players;
          this.sim.applySnapshot(msg.world, true);
          this.waitingForServerResult = false;
          this.replay.stop(this.view.pockets);
          this.personCue.cancelTipMotion();
          this.personCue.followBall(null);
          this.standUpDelay = -1;
          if (this.personCue.isAiming) this.personCue.gotoStand();

          this.announceRefResult(msg.refResult);

          if (this.gCtx.ballOn === BallOn.GAME_OVER || msg.concededBy !== undefined) {
            this.gState = GameState.NO_GAME;
            this.ui.openDuoResult(
              this.players[0],
              this.players[1],
              this.localSlot,
              this.matchTime,
              true,
              msg.concededBy
            );
          } else {
            this.gState = GameState.READY;
            if (this.isMyTurn() && this.gCtx.inHand === 2) {
              this.enterInHand(true);
            } else if (this.isMyTurn() && msg.refResult.score <= 0) {
              this.ui.showMessage('YOUR TURN', 'Press <span class="kb">W</span> to aim.', 'success', 3.0);
            }
          }
          this.refreshHUD();
          break;
        }

        case 'opponent_aim':
          if (msg.fromSlot !== this.localSlot && this.gState === GameState.READY) {
            this.remoteAimPose = msg.pose;
          }
          break;

        case 'rematch_state':
          if (this.mode === 'online' && this.gState === GameState.NO_GAME) {
            const txt =
              msg.requestedBy.includes(this.localSlot) && msg.requestedBy.length === 1
                ? 'Waiting for opponent to accept rematch…'
                : msg.requestedBy.length === 1
                ? 'Opponent wants a rematch! Click REMATCH.'
                : '';
            this.ui.openDuoResult(
              this.players[0],
              this.players[1],
              this.localSlot,
              this.matchTime,
              true,
              undefined,
              txt
            );
          }
          break;

        case 'opponent_disconnected': {
          const waitLabel =
            msg.graceSeconds >= 120
              ? `${Math.round(msg.graceSeconds / 60)}m`
              : `${msg.graceSeconds}s`;
          this.ui.showMessage(
            'OPPONENT DISCONNECTED',
            `Room stays open for ${waitLabel}. They can reopen the link to resume.`,
            'warning',
            10
          );
          break;
        }

        case 'opponent_reconnected':
          this.ui.showMessage('OPPONENT RECONNECTED', 'Match resumed.', 'success', 3);
          break;
      }
    });
  }

  private async refreshOnlineRooms(): Promise<void> {
    const rooms = await this.net.listRooms();
    this.ui.updateRoomList(rooms);
  }

  private async createOnlineRoom(displayName: string): Promise<void> {
    try {
      this.ui.setLoading(true);
      await this.net.createRoom(displayName);
    } catch {
      this.ui.openOnlineLobby(null, false, 'Cannot connect to game server. Start it with "npm run dev:server" or "npm start".');
    } finally {
      this.ui.setLoading(false);
    }
  }

  private async joinOnlineRoom(code: string, displayName: string): Promise<void> {
    try {
      this.ui.setLoading(true);
      await this.net.joinRoom(code, displayName);
    } catch {
      this.ui.openOnlineLobby(null, false, 'Cannot connect to game server. Start it with "npm run dev:server" or "npm start".', code);
    } finally {
      this.ui.setLoading(false);
    }
  }

  private async startQuickMatch(displayName: string): Promise<void> {
    try {
      this.ui.setLoading(true);
      await this.net.quickMatch(displayName);
    } catch {
      this.ui.openOnlineLobby(null, false, 'Cannot connect to game server. Start it with "npm run dev:server" or "npm start".');
    } finally {
      this.ui.setLoading(false);
    }
  }

  private startCamTransition(durationSec: number): void {
    if (!this.hasRenderedFrame) return;
    this.camFromPos.copyFrom(this.view.camera.position);
    this.camFromLook.copyFrom(this.view.camera.getTarget());
    this.camTransRaw = 0;
    this.camTransDur = Math.max(0.15, durationSec);
  }

  private applyCamTransition(dt: number, targetPos: Vector3, targetLook: Vector3): void {
    if (this.camTransRaw >= 1) return;
    this.camTransRaw = Math.min(1, this.camTransRaw + dt / this.camTransDur);
    const e = Easing.smootherStep(this.camTransRaw);
    Vector3.LerpToRef(this.camFromPos, targetPos, e, targetPos);
    Vector3.LerpToRef(this.camFromLook, targetLook, e, targetLook);
  }

  private setRoomUrl(code: string | null): void {
    try {
      const target = code ? `/${code.toUpperCase()}` : '/';
      if (window.location.pathname !== target || window.location.search) {
        window.history.replaceState(null, '', target);
      }
    } catch {
      // ignore
    }
  }

  private enterHome(): void {
    this.startCamTransition(0.95);
    this.setRoomUrl(null);
    this.mode = 'home';
    this.subMode = 'gaming';
    this.gState = GameState.NO_GAME;
    this.paused = false;
    this.ai = null;
    this.aiHasDecision = false;
    this.aiCamRaw = 0;
    this.remoteAimPose = null;
    this.view.opponentStick.setEnabled(false);
    this.view.cueStick.setEnabled(false);
    this.view.hideGunsight();
    this.view.hideRespotIcon();
    this.input.unbind();
    this.sim.reset(true, true);
    this.sim.fastForwardToSleep(0.0167, 60);
    this.ui.showHome();
  }

  private startLocalMatch(mode: 'practice' | 'ai'): void {
    this.mode = mode;
    this.subMode = 'gaming';
    this.localSlot = 0;
    this.paused = false;
    this.matchTime = 0;
    this.standUpDelay = -1;
    this.remoteAimPose = null;
    this.view.opponentStick.setEnabled(false);

    const savedName = (() => {
      try { return localStorage.getItem('pcol_display_name') || 'PLAYER 1'; } catch { return 'PLAYER 1'; }
    })();

    const p0: PlayerSnapshot = {
      userId: 'local_0',
      displayName: savedName,
      type: PlayerType.USER,
      pts: 0, penalty: 0, brk: 0, maxBrk: 0,
      shootingCount: 0, scoreCount: 0, accuracy: 0, connected: true,
    };

    if (mode === 'ai') {
      this.ai = createAIById(this.aiId);
      const p1: PlayerSnapshot = {
        userId: this.ai.profile.id,
        displayName: this.ai.profile.displayName,
        type: PlayerType.AI,
        pts: 0, penalty: 0, brk: 0, maxBrk: 0,
        shootingCount: 0, scoreCount: 0, accuracy: 0, connected: true,
      };
      this.players = [p0, p1];
      this.gCtx = {
        nRounds: 0,
        inHand: 2,
        playerIndex: this.breakerCounter++ % 2,
        ballOn: BallOn.RED,
      };
    } else {
      this.ai = null;
      this.players = [p0];
      this.gCtx = { nRounds: 0, inHand: 2, playerIndex: 0, ballOn: BallOn.RED };
    }

    this.referee.resetGContext(this.gCtx);
    this.sim.reset(true, true);
    this.sim.fastForwardToSleep(0.1, 100);
    this.sim.save(true);

    this.gState = GameState.READY;
    this.personCue.gotoStand(true);
    this.personCue.resetLookAt();
    this.personCue.clearSpin();
    this.personCue.setPower(0.5);
    this.personCue.setElevation(0);
    this.lastPrediction = null;
    this.aiThinkTimer = -1;
    this.aiShootTimer = -1;
    this.aiHasDecision = false;
    this.aiCamRaw = this.isAITurn() ? 1 : 0;
    this.startCamTransition(1.05);

    this.ui.showGameHUD(this.players.length > 1);
    this.input.bind();
    this.input.setEnabled(true);
    this.refreshHUD();

    if (this.isMyTurn()) {
      this.enterInHand(true);
    } else {
      this.beginAITurn();
    }
  }

  private isValidPlacement(x: number, z: number): boolean {
    if (!this.referee.projectionInsideValidRegion(x, this.sim.spotY, z)) return false;
    return !this.sim.touchBalls(0, new Vec3(x, this.sim.spotY, z));
  }

  private enterInHand(showTip = false): void {
    this.subMode = 'inHand';
    this.personCue.gotoStand();
    this.personCue.lookAtWorldPoint(this.referee.dArea.geoCenter.x, PLAY_AREA.y, this.referee.dArea.geoCenter.z);
    if (showTip) {
      this.ui.showMessage(
        'PLACE CUE BALL',
        'Click in the "D" area to place the cue ball. Press <span class="kb">ESC</span> or <span class="kb">W</span> to continue.',
        'success',
        8
      );
    }
  }

  private exitInHand(): void {
    this.subMode = 'gaming';
    this.inHandHover = null;
    this.view.hideRespotIcon();
    this.ui.hideMessage();
    this.personCue.resetLookAt();
  }

  private togglePause(): void {
    if (this.mode === 'home' || this.subMode === 'replay' || this.gState === GameState.NO_GAME) return;
    if (this.ui.openModalKind === 'pause') {
      this.ui.closeModal();
      this.paused = false;
      this.input.setEnabled(true);
    } else {
      this.paused = this.mode !== 'online';
      this.input.setEnabled(false);
      this.ui.openPauseMenu(this.mode === 'online');
    }
  }

  private enterReplay(): void {
    if (!this.replay.canReplay() || this.gState !== GameState.READY) return;
    this.startCamTransition(0.65);
    this.keysHeld.left = false;
    this.keysHeld.right = false;
    this.personCue.setOrbit(false, false);
    this.subMode = 'replay';
    this.replay.camIndex = 0;
    this.replay.slowMo = false;
    this.replay.restart();
    this.ui.hideMessage();
    this.ui.setReplayVisible(true, false);
    this.view.hideGunsight();
    this.view.hideRespotIcon();
  }

  private exitReplay(): void {
    if (this.subMode !== 'replay') return;
    this.startCamTransition(0.65);
    this.keysHeld.left = false;
    this.keysHeld.right = false;
    this.personCue.setOrbit(false, false);
    this.subMode = 'gaming';
    this.replay.playing = false;
    this.replay.slowMo = false;
    this.ui.setReplayVisible(false, this.replay.canReplay());
    this.view.syncBallsFromSim(this.sim.getBalls());
    this.refreshHUD();
  }

  private startReplayCapture(): void {
    const stick = this.view.cueStick;
    this.replay.start(
      this.sim.getBalls(),
      {
        px: this.view.camera.position.x,
        py: this.view.camera.position.y,
        pz: this.view.camera.position.z,
        tx: this.view.camera.getTarget().x,
        ty: this.view.camera.getTarget().y,
        tz: this.view.camera.getTarget().z,
      },
      {
        visible: stick.isEnabled(),
        px: stick.position.x,
        py: stick.position.y,
        pz: stick.position.z,
        ry: stick.rotation.y,
        rz: stick.rotation.z,
      }
    );
  }

  private launchCurrentPlayerShot(): void {
    if (this.mode === 'online') {
      const vars = this.personCue.launchStroke(
        (sv) => {
          this.net.sendShoot(sv);
        },
        () => {
          this.standUpDelay = 0.2;
        }
      );
      this.ui.hideMessage();
      this.view.hideGunsight();
      this.audio.playCueStrike(this.personCue.power);
      void vars;
      return;
    }

    const p = this.players[this.gCtx.playerIndex];
    if (p) p.shootingCount++;
    this.gState = GameState.SIMULATING;
    this.ui.hideMessage();
    this.view.hideGunsight();
    this.lastPrediction = null;
    this.standUpDelay = -1;

    const isAI = this.isAITurn();
    this.personCue.launchStroke(
      (sv) => {
        const pwr = this.personCue.power;
        this.audio.playCueStrike(pwr);
        this.startReplayCapture();
        this.replay.recordAudio('cue', pwr);
        this.sim.stroke(sv);
        // Stay anchored calmly at the shot spot and gently look toward table center —
        // never strap the camera to the speeding cue ball!
        if (!isAI) {
          this.personCue.resetLookAt();
        }
      },
      () => {
        if (!isAI) this.standUpDelay = 0.2;
      }
    );
  }

  private beginAITurn(): void {
    if (!this.ai || this.gState !== GameState.READY) return;
    this.ai.checkRestart();
    this.aiThinkTimer = 0.45 + Math.random() * 0.35;
    this.aiShootTimer = -1;
    this.aiHasDecision = false;
    this.personCue.followBall(null);
    this.personCue.gotoStand();
  }

  private finishLocalShot(): void {
    const refRes: RefResult = { score: 0, foulCode: 0 };
    this.referee.checkResult(this.gCtx, this.sim, refRes);
    const idx = this.gCtx.playerIndex;
    const active = this.players[idx];
    this.gCtx.nRounds++;

    if (refRes.score > 0) {
      active.pts += refRes.score;
      active.scoreCount++;
      active.brk += refRes.score;
      if (active.brk > active.maxBrk) active.maxBrk = active.brk;
    } else {
      active.penalty += refRes.score;
      active.brk = 0;
      if (this.players.length > 1) {
        this.gCtx.playerIndex = (idx + 1) % this.players.length;
      }
    }

    this.sim.fastForwardToSleep(0.1, 100);
    this.sim.save(true);
    this.replay.stop(this.view.pockets);
    this.personCue.followBall(null);
    this.announceRefResult(refRes);

    if (this.gCtx.ballOn === BallOn.GAME_OVER) {
      this.finishLocalFrame();
      return;
    }

    this.gState = GameState.READY;
    this.refreshHUD();

    if (this.isMyTurn()) {
      if (this.gCtx.inHand === 2) {
        this.enterInHand(true);
      }
    } else {
      this.beginAITurn();
    }
  }

  private finishLocalFrame(concededBy?: 0 | 1): void {
    this.gState = GameState.NO_GAME;
    this.personCue.cancelTipMotion();
    this.personCue.gotoStand();
    if (this.players.length === 1) {
      this.ui.openSingleResult(this.players[0], this.matchTime);
    } else {
      this.ui.openDuoResult(this.players[0], this.players[1], 0, this.matchTime, false, concededBy);
    }
  }

  private announceRefResult(refRes: RefResult): void {
    if (refRes.foulCode !== 0) {
      this.audio.playFoul();
      this.ui.showMessage('FOUL', `${refRes.score}: ${getFoulDescription(refRes.foulCode)}`, 'error', 4.5);
    } else if (refRes.score > 0) {
      this.audio.playScoreChime();
    }
  }

  private syncSpinHUD(): void {
    const maxR = STICK_SPECS.maxTipOffset;
    this.ui.updateSpinAndPower(
      this.personCue.tipX / maxR,
      this.personCue.tipY / maxR,
      (this.personCue.angleV * 180) / Math.PI,
      this.personCue.power
    );
  }

  private refreshHUD(): void {
    const rem = computeRemainingPoints(this.sim.getActiveBallNumbers());
    const onlineMeta =
      this.mode === 'online' && this.net.room
        ? { roomCode: this.net.room.code, pingMs: this.net.pingMs, connected: this.net.connected }
        : undefined;
    this.ui.updateScoreboard(this.players, this.gCtx, rem, onlineMeta);
    this.ui.setReplayVisible(this.subMode === 'replay', this.replay.canReplay() && this.gState === GameState.READY);
    this.syncSpinHUD();
  }

  private tick(): void {
    const now = performance.now();
    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastFrameMs) / 1000));
    this.lastFrameMs = now;
    this.view.tickFade(dt);

    // 1. Home idle showcase orbit
    if (this.mode === 'home') {
      this.homeOrbitAngle += dt * 0.14;
      const rx = 3.25;
      const rz = 2.45;
      this.camPosTmp.set(
        Math.cos(this.homeOrbitAngle) * rx,
        1.52 + Math.sin(this.homeOrbitAngle * 0.5) * 0.12,
        Math.sin(this.homeOrbitAngle) * rz
      );
      this.lookTmp.set(0.05, PLAY_AREA.y + 0.02, 0);
      this.applyCamTransition(dt, this.camPosTmp, this.lookTmp);
      this.view.camera.position.copyFrom(this.camPosTmp);
      this.view.camera.setTarget(this.lookTmp);
      this.view.syncBallsFromSim(this.sim.getBalls());
      this.view.render();
      this.hasRenderedFrame = true;
      return;
    }

    // 2. Replay mode playback
    if (this.subMode === 'replay') {
      const adv = this.replay.advance(dt);
      for (let i = 0; i < adv.audio.length; i++) {
        const ev = adv.audio[i];
        if (ev.kind === 'cue') this.audio.playCueStrike(ev.strength);
        else if (ev.kind === 'bb') this.audio.playBallClick(ev.strength);
        else if (ev.kind === 'cushion') this.audio.playCushionThud(ev.strength);
        else if (ev.kind === 'pot') this.audio.playPocketDrop();
      }
      const sample = this.replay.sampleAt(this.replay.playHead);
      if (sample) {
        const f = sample.frame;
        const n = sample.next;
        const r = sample.ratio;
        for (let i = 0; i < f.balls.length; i++) {
          const a = f.balls[i];
          const b = n.balls[i] ?? a;
          const [qx, qy, qz, qw] = this.replay.slerpBallOrientation(a, b, r);
          this.view.syncBallFromReplay(
            i,
            a.active,
            a.x + (b.x - a.x) * r,
            a.y + (b.y - a.y) * r,
            a.z + (b.z - a.z) * r,
            a.shadow,
            qx,
            qy,
            qz,
            qw
          );
        }
        const cam = this.replay.getCameraForFrame(f, n, r);
        this.camPosTmp.copyFrom(cam.pos);
        this.lookTmp.copyFrom(cam.target);
        this.applyCamTransition(dt, this.camPosTmp, this.lookTmp);
        this.view.camera.position.copyFrom(this.camPosTmp);
        this.view.camera.setTarget(this.lookTmp);
        const showStick = f.stick.visible && this.replay.camIndex <= 0;
        this.view.cueStick.setEnabled(showStick);
        if (showStick) {
          const dRy = Math.atan2(Math.sin(n.stick.ry - f.stick.ry), Math.cos(n.stick.ry - f.stick.ry));
          this.view.cueStick.position.set(
            f.stick.px + (n.stick.px - f.stick.px) * r,
            f.stick.py + (n.stick.py - f.stick.py) * r,
            f.stick.pz + (n.stick.pz - f.stick.pz) * r
          );
          this.view.cueStick.rotation.set(
            0,
            f.stick.ry + dRy * r,
            f.stick.rz + (n.stick.rz - f.stick.rz) * r
          );
        }
      }
      this.ui.updateReplayUI(
        this.replay.playing,
        this.replay.duration > 0 ? this.replay.playHead / this.replay.duration : 0,
        this.replay.slowMo,
        this.replay.playHead,
        this.replay.duration,
        this.replay.speedMode,
        this.replay.getCameraLabel(),
        this.replay.loop
      );
      this.view.render();
      this.hasRenderedFrame = true;
      return;
    }

    if (!this.paused && this.gState !== GameState.NO_GAME) {
      this.matchTime += dt;
    }

    // 3. AI thinking / shot scheduling (camera stays in full-table overview — NEVER chases ball!)
    if (!this.paused && this.isAITurn() && this.gState === GameState.READY && this.ai) {
      if (this.aiThinkTimer >= 0) {
        this.aiThinkTimer -= dt;
      } else if (this.ai.taskRunning) {
        const decision = this.ai.step(this.sim, this.gCtx);
        if (decision) {
          this.personCue.resetWithAimDir(decision.dx, decision.dz);
          this.personCue.setPower(decision.power);
          this.personCue.setTipPercent(0, decision.fbSpin);
          this.personCue.setElevation(decision.angleV);
          this.aiHasDecision = true;
          this.aiShootTimer = 0.45 + Math.random() * 0.3;
        }
      } else if (this.aiShootTimer >= 0) {
        this.aiShootTimer -= dt;
        if (this.aiShootTimer < 0) {
          this.aiHasDecision = false;
          this.launchCurrentPlayerShot();
        }
      }
    }

    // 4. Simulation stepping
    if (!this.paused && this.gState === GameState.SIMULATING) {
      this.sim.step(dt);
      const stick = this.view.cueStick;
      this.replay.sample(
        dt,
        this.sim.getBalls(),
        {
          px: this.view.camera.position.x,
          py: this.view.camera.position.y,
          pz: this.view.camera.position.z,
          tx: this.view.camera.getTarget().x,
          ty: this.view.camera.getTarget().y,
          tz: this.view.camera.getTarget().z,
        },
        {
          visible: stick.isEnabled(),
          px: stick.position.x,
          py: stick.position.y,
          pz: stick.position.z,
          ry: stick.rotation.y,
          rz: stick.rotation.z,
        },
        this.view.pockets
      );

      if (this.mode !== 'online' && this.sim.nAwakened === 0 && this.personCue.tipPhase === 'idle' && this.personCue.stateRatio < 0.04) {
        this.finishLocalShot();
      }
    }

    // 5. Delayed stand-up after shot strike
    if (!this.paused && this.standUpDelay >= 0) {
      this.standUpDelay -= dt;
      if (this.standUpDelay < 0) {
        this.standUpDelay = -1;
        this.personCue.gotoStand();
      }
    }

    // 6. Camera & Cue stick update
    // Keep camera/stick anchor frozen at the shot origin while balls are rolling (prevents
    // violently riding the cue ball at 10+ m/s and keeps the follow-through physically planted!).
    const cueBall = this.sim.getBallAtIndex(0);
    if (cueBall?.active && this.gState !== GameState.SIMULATING) {
      this.personCue.setCueBallPosition(
        cueBall.states.position.x,
        cueBall.states.position.y,
        cueBall.states.position.z
      );
    }

    const rig = this.personCue.update(dt, this.camPosTmp, this.lookTmp);

    // During AI turn, smoothly glide along C2 smootherstep S-curve to unobstructed broadcast overview;
    // return swiftly to the player's view once the AI turn ends so input feels immediate.
    const aiDir = this.isAITurn() ? 1 : -1;
    const aiGlideDur = aiDir > 0 ? 0.72 : 0.48;
    this.aiCamRaw = Math.max(0, Math.min(1, this.aiCamRaw + (aiDir * dt) / aiGlideDur));
    if (this.aiCamRaw > 0.001) {
      const e = Easing.smootherStep(this.aiCamRaw);
      // Positioned clear in front of & below the canopy hood sightline to show all 6 pockets & rails
      this.aiCamPos.set(0, 2.48, 3.05);
      this.aiCamLook.set(0, PLAY_AREA.y, -0.05);
      Vector3.LerpToRef(this.camPosTmp, this.aiCamPos, e, this.camPosTmp);
      Vector3.LerpToRef(this.lookTmp, this.aiCamLook, e, this.lookTmp);
    }

    this.applyCamTransition(dt, this.camPosTmp, this.lookTmp);
    this.view.camera.position.copyFrom(this.camPosTmp);
    this.view.camera.setTarget(this.lookTmp);

    const showLocalStick = rig.stickVisible && this.isMyTurn() && this.subMode !== 'inHand';
    this.view.cueStick.setEnabled(showLocalStick);
    if (showLocalStick) {
      this.view.cueStick.position.copyFrom(rig.stickPos);
      this.view.cueStick.rotation.set(0, rig.stickRotY, rig.stickRotZ);
    }

    // Show opponent / AI cue stick smoothly in overview (or live multiplayer mirror)
    if (this.isAITurn() && cueBall?.active && (this.aiHasDecision || this.personCue.tipPhase !== 'idle')) {
      this.view.applyOpponentStickPose(
        new Vector3(cueBall.states.position.x, cueBall.states.position.y, cueBall.states.position.z),
        {
          angleH: this.personCue.aimAngleH,
          angleV: this.personCue.getEffectiveAngleV(),
          tipX: this.personCue.tipX,
          tipY: this.personCue.tipY,
          power: this.personCue.power,
          isAiming: true,
          isCrouching: false,
          pullback: this.personCue.getPullbackProgress(),
          camX: 0, camY: 0, camZ: 0, lookX: 0, lookY: 0, lookZ: 0,
        }
      );
    } else if (this.mode === 'online' && !this.isMyTurn() && this.remoteAimPose && cueBall?.active) {
      this.view.applyOpponentStickPose(
        new Vector3(cueBall.states.position.x, cueBall.states.position.y, cueBall.states.position.z),
        this.remoteAimPose
      );
    } else {
      this.view.opponentStick.setEnabled(false);
    }

    // Broadcast own aim pose (~18 Hz) when online & active turn
    if (this.mode === 'online' && this.isMyTurn() && this.gState === GameState.READY && now - this.lastAimSendTime > 55) {
      this.lastAimSendTime = now;
      this.net.sendAimUpdate(this.personCue.exportAimPose(this.camPosTmp, this.lookTmp));
    }

    // 7. Trajectory gunsight prediction & 3D power gauge
    const canShowAimGuides =
      this.gState === GameState.READY &&
      this.isMyTurn() &&
      this.personCue.isAiming &&
      this.subMode === 'gaming' &&
      rig.hudAlpha > 0.02 &&
      cueBall?.active;

    if (canShowAimGuides) {
      if (this.personCue.aimDirty || now - this.lastPredAt > 65) {
        this.personCue.aimDirty = false;
        this.lastPredAt = now;
        this.lastPrediction = this.sim.predict(this.personCue.getStrokeVars(), 1.6);
      }
      this.view.syncGunsight(this.lastPrediction, this.gCtx.ballOn, rig.hudAlpha, 1.6);
      this.view.syncPowerUI(
        true,
        this.personCue.power,
        rig.hudAlpha,
        new Vector3(cueBall.states.position.x, cueBall.states.position.y, cueBall.states.position.z),
        this.personCue.aimAngleH
      );
    } else {
      this.view.hideGunsight();
      this.view.syncPowerUI(false, 0, 0, Vector3.Zero(), 0);
    }

    // 8. In-hand placement cursor
    if (this.subMode === 'inHand' && this.inHandHover) {
      this.view.showRespotIcon(this.inHandHover.x, this.inHandHover.z, this.inHandHover.valid);
    } else if (this.subMode === 'inHand') {
      const c = this.referee.dArea.geoCenter;
      this.view.showRespotIcon(c.x, c.z, this.isValidPlacement(c.x, c.z));
    } else {
      this.view.hideRespotIcon();
    }

    // 9. Shortcuts visibility
    const showShortcuts = this.gState === GameState.READY && !this.paused && !this.personCue.isTransitioning();
    this.ui.updateShortcuts(this.personCue.isAiming, this.isMyTurn(), this.gCtx.inHand > 0, showShortcuts);

    // 10. Sync balls & render
    this.view.syncBallsFromSim(this.sim.getBalls());
    this.view.render();
    this.hasRenderedFrame = true;

    // Suppress unused field warnings
    void this.waitingForServerResult;
  }
}

window.addEventListener('DOMContentLoaded', () => {
  new PCOLApp();
});
