import type { AimPose } from '../shared/constants.js';
import type { ClientMessage, RoomInfo, RoomSummary, ServerMessage } from '../shared/protocol.js';

type MsgHandler = (msg: ServerMessage) => void;

export class NetworkClient {
  private ws: WebSocket | null = null;
  private handlers: MsgHandler[] = [];
  private pingTimer: number | null = null;
  public connected = false;
  public pingMs = 0;
  public room: RoomInfo | null = null;
  public yourSlot: 0 | 1 = 0;
  public reconnectToken: string | null = null;
  public onStatusChange: ((connected: boolean, pingMs: number) => void) | null = null;

  public onMessage(fn: MsgHandler): () => void {
    this.handlers.push(fn);
    return () => {
      const idx = this.handlers.indexOf(fn);
      if (idx >= 0) this.handlers.splice(idx, 1);
    };
  }

  public connect(): Promise<void> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) return Promise.resolve();
    if (this.ws && this.ws.readyState === WebSocket.CONNECTING) {
      return new Promise((resolve, reject) => {
        const ws = this.ws!;
        ws.addEventListener('open', () => resolve(), { once: true });
        ws.addEventListener('error', (e) => reject(e), { once: true });
      });
    }

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${window.location.host}/ws`;

    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      this.ws = ws;

      ws.onopen = () => {
        this.connected = true;
        this.onStatusChange?.(true, this.pingMs);
        this.startPing();
        resolve();
      };

      ws.onmessage = (ev) => {
        let msg: ServerMessage;
        try {
          msg = JSON.parse(String(ev.data)) as ServerMessage;
        } catch {
          return;
        }
        if (msg.type === 'pong') {
          this.pingMs = Math.max(0, Math.round(performance.now() - msg.t));
          this.onStatusChange?.(true, this.pingMs);
          return;
        }
        if (msg.type === 'room_joined') {
          this.room = msg.room;
          this.yourSlot = msg.yourSlot;
          this.reconnectToken = msg.reconnectToken;
          this.saveToken(msg.room.code, msg.reconnectToken);
        } else if (msg.type === 'room_updated' || msg.type === 'game_start') {
          this.room = msg.room;
        }
        for (const h of this.handlers) h(msg);
      };

      ws.onclose = () => {
        this.connected = false;
        this.stopPing();
        this.onStatusChange?.(false, 0);
      };

      ws.onerror = (e) => {
        if (!this.connected) reject(e);
      };
    });
  }

  private startPing(): void {
    this.stopPing();
    this.pingTimer = window.setInterval(() => {
      if (this.ws?.readyState === WebSocket.OPEN) {
        this.send({ type: 'ping', t: performance.now() });
      }
    }, 3000);
  }

  private stopPing(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  public send(msg: ClientMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  public async listRooms(): Promise<RoomSummary[]> {
    // Prefer instant HTTP fetch so users see live rooms immediately before opening a WebSocket
    try {
      const res = await fetch('/rooms', { cache: 'no-store' });
      if (res.ok) {
        const data = (await res.json()) as { rooms?: RoomSummary[] };
        if (Array.isArray(data.rooms)) return data.rooms;
      }
    } catch {
      // fall through to WS if already connected
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.send({ type: 'list_rooms' });
    }
    return [];
  }

  public async createRoom(displayName: string): Promise<void> {
    await this.connect();
    this.send({ type: 'create_room', displayName });
  }

  public async joinRoom(code: string, displayName: string): Promise<void> {
    await this.connect();
    this.send({ type: 'join_room', code, displayName });
  }

  public async quickMatch(displayName: string): Promise<void> {
    await this.connect();
    this.send({ type: 'quick_match', displayName });
  }

  public cancelQuickMatch(): void {
    this.send({ type: 'cancel_quick_match' });
  }

  private readTokenMap(): Record<string, string> {
    try {
      const raw = localStorage.getItem('pcol_room_tokens');
      return raw ? (JSON.parse(raw) as Record<string, string>) : {};
    } catch {
      return {};
    }
  }

  private saveToken(code: string, token: string): void {
    try {
      const map = this.readTokenMap();
      map[code.toUpperCase()] = token;
      localStorage.setItem('pcol_room_tokens', JSON.stringify(map));
    } catch {
      // ignore
    }
  }

  public getSavedToken(code: string): string | null {
    return this.readTokenMap()[code.toUpperCase()] ?? null;
  }

  public clearSavedToken(code: string): void {
    try {
      const map = this.readTokenMap();
      delete map[code.toUpperCase()];
      localStorage.setItem('pcol_room_tokens', JSON.stringify(map));
    } catch {
      // ignore
    }
  }

  public async reconnect(code: string, token: string): Promise<void> {
    await this.connect();
    this.send({ type: 'reconnect', code, token });
  }

  public leaveRoom(): void {
    const prevCode = this.room?.code;
    this.send({ type: 'leave_room' });
    this.room = null;
    this.reconnectToken = null;
    if (prevCode) this.clearSavedToken(prevCode);
  }

  public sendRespot(x: number, z: number): void {
    this.send({ type: 'respot_cueball', x, z });
  }

  public sendShoot(strokeVars: Float32Array): void {
    this.send({ type: 'shoot', strokeVars: Array.from(strokeVars) });
  }

  public sendAimUpdate(pose: AimPose): void {
    this.send({ type: 'aim_update', pose });
  }

  public sendConcede(): void {
    this.send({ type: 'concede' });
  }

  public sendRematch(): void {
    this.send({ type: 'request_rematch' });
  }
}
