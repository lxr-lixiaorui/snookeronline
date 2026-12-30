import type {
  AimPose,
  GContext,
  PlayerSnapshot,
  RefResult,
  WorldSerialData,
} from './constants.js';

export type RoomStatus = 'waiting' | 'playing' | 'ended';

export interface RoomInfo {
  code: string;
  status: RoomStatus;
  players: Array<{ slot: 0 | 1; displayName: string; ready: boolean; connected: boolean }>;
  isQuickMatch: boolean;
}

export interface RoomSummary {
  code: string;
  status: RoomStatus;
  playerCount: number;
  maxPlayers: 2;
  hostName: string;
  isQuickMatch: boolean;
}

// Client -> Server messages
export type ClientMessage =
  | { type: 'ping'; t: number }
  | { type: 'list_rooms' }
  | { type: 'create_room'; displayName: string }
  | { type: 'join_room'; code: string; displayName: string }
  | { type: 'quick_match'; displayName: string }
  | { type: 'cancel_quick_match' }
  | { type: 'leave_room' }
  | { type: 'set_name'; displayName: string }
  | { type: 'respot_cueball'; x: number; z: number }
  | { type: 'shoot'; strokeVars: number[]; aimPose?: AimPose }
  | { type: 'aim_update'; pose: AimPose }
  | { type: 'concede' }
  | { type: 'request_rematch' }
  | { type: 'reconnect'; code: string; token: string };

// Server -> Client messages
export type ServerMessage =
  | { type: 'pong'; t: number }
  | { type: 'room_list'; rooms: RoomSummary[] }
  | { type: 'error'; code: string; message: string }
  | { type: 'quick_match_waiting' }
  | { type: 'quick_match_cancelled' }
  | {
      type: 'room_joined';
      room: RoomInfo;
      yourSlot: 0 | 1;
      reconnectToken: string;
    }
  | { type: 'room_updated'; room: RoomInfo }
  | {
      type: 'game_start';
      room: RoomInfo;
      gContext: GContext;
      players: [PlayerSnapshot, PlayerSnapshot];
      world: WorldSerialData;
    }
  | {
      type: 'respot_result';
      ok: boolean;
      reason?: string;
      gContext: GContext;
      world: WorldSerialData;
    }
  | {
      type: 'shot_fired';
      shotSeq: number;
      playerIndex: 0 | 1;
      strokeVars: number[];
      worldBefore: WorldSerialData;
      gContext: GContext;
      players: [PlayerSnapshot, PlayerSnapshot];
    }
  | {
      type: 'sim_event';
      shotSeq: number;
      event: 'fk' | 'ppt' | 'ptd' | 'oob';
      ballIndex: number;
    }
  | {
      type: 'sim_snapshot';
      shotSeq: number;
      world: WorldSerialData;
      simTime: number;
    }
  | {
      type: 'round_result';
      shotSeq: number;
      refResult: RefResult;
      gContext: GContext;
      players: [PlayerSnapshot, PlayerSnapshot];
      world: WorldSerialData;
      concededBy?: 0 | 1;
    }
  | {
      type: 'opponent_aim';
      fromSlot: 0 | 1;
      pose: AimPose;
    }
  | {
      type: 'rematch_state';
      requestedBy: Array<0 | 1>;
    }
  | {
      type: 'opponent_disconnected';
      slot: 0 | 1;
      graceSeconds: number;
    }
  | {
      type: 'opponent_reconnected';
      slot: 0 | 1;
    };

export function sanitizeDisplayName(raw: unknown): string {
  if (typeof raw !== 'string') return 'PLAYER';
  const cleaned = raw.trim().replace(/\s+/g, ' ').slice(0, 14);
  return cleaned.length > 0 ? cleaned : 'PLAYER';
}

export function sanitizeRoomCode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
}
