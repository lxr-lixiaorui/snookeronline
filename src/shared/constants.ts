import { Vec3 } from './math.js';

/** Exact PCOL Snooker physics constants (mod_016.js + inline constants). */
export const PHYSICS = {
  gravity: new Vec3(0, -19, 0),
  gravityDir: new Vec3(0, -1, 0),
  gravityMag: 19,
  tPrecision: 3e-4,
  islandUpdMinDisSq: 0.1,
  // Tuned to fast heated Strachan #6811 worsted snooker cloth feel:
  // - Removes PCOL's heavy exponential spin drag (0.99 lost 45%/s at speed -> felt muddy/uneven!)
  // - Keeps crisp sliding friction (0.11) for responsive screw/draw & PCOL's 0.013 rollingFriction
  //   (~0.15 m/s² rolling decel: p=0.25 reaches ~1 table length, smooth glide without endless roll)
  airAngularDamping: 0.998,
  frictionS: 0.01,
  frictionP: 0.11,
  rollingFriction: 0.013,
  restitution: {
    ball: 0.985,
    ground: 0.3,
    sidehard: 0.92,
    sidesoft: 0.45,
    tunnel: 0,
    pocket: 0.002,
    default: 0.5,
  } as const,
  stepSize: 0.0167,
  maxSteps: 10,
  maxIter: 4,
  maxCcdSubIters: 100,
  baseSleepBias: 0.3,
  penetrationFactor: 0.5,
  penetrationWakeThreshold: -0.001,
  tipMass: 0.15,
  tipRestitution: 0,
  tipFriction: 1.25,
  ballRadius: 0.02625,
  ballMass: 1.5,
  predictionMaxDist: 1.6,
  predictionMaxIters: 70,
  predictionStopMotion: 1,
} as const;

export const RESTITUTION_ORDER = [
  'ball',
  'ground',
  'sidehard',
  'sidesoft',
  'tunnel',
  'pocket',
  'default',
] as const;

export const CollisionGroup = {
  DEFAULT: 1,
  GROUND: 2,
  SIDE: 4,
  TUNNEL: 8,
} as const;

export const GameState = {
  ERROR: 0,
  NO_GAME: 1,
  PENDING: 2,
  READY: 4,
  SIMULATING: 8,
  JUDGING: 16,
} as const;

export const FoulCode = {
  MISS_TARGET: 1,
  ILLEGAL_FIRST_HIT: 2,
  ILLEGAL_POTTING: 4,
  POTTING_CUE_BALL: 8,
  OFF_TABLE: 16,
} as const;

export const FOUL_DESCRIPTIONS: ReadonlyArray<[number, string]> = [
  [FoulCode.MISS_TARGET, 'MISS TARGET'],
  [FoulCode.ILLEGAL_FIRST_HIT, 'ILLEGAL FIRST HIT'],
  [FoulCode.ILLEGAL_POTTING, 'ILLEGAL POTTING'],
  [FoulCode.POTTING_CUE_BALL, 'POTTING THE CUE BALL'],
  [FoulCode.OFF_TABLE, 'OFF TABLE'],
];

export function getFoulDescription(mask: number): string {
  const parts: string[] = [];
  for (const [code, label] of FOUL_DESCRIPTIONS) {
    if (mask & code) parts.push(label);
  }
  return parts.length > 0 ? parts.join(', ') + '.' : '';
}

export const SimEvent = {
  FIRST_KISS: 'fk',
  OUT_OF_BOUNDS: 'oob',
  POTTED: 'ptd',
  PREPOT: 'ppt',
} as const;

export const PlayerType = {
  USER: 0,
  AI: 1,
  REMOTE: 2,
} as const;

export const BallOn = {
  GAME_OVER: 0,
  RED: 2,
  YELLOW: 4,
  GREEN: 8,
  BROWN: 16,
  BLUE: 32,
  PINK: 64,
  BLACK: 128,
  COLOR_ALL: 252,
  EDITOR_FREE: 65535,
} as const;

export const BALL_COLORS_LINEAR: Readonly<Record<number, readonly [number, number, number]>> = {
  0: [0.8, 0.6, 0.4],
  1: [0.2, 0, 0.001],
  2: [0.5, 0.2, 0],
  3: [0, 0.058546, 0.015527],
  4: [0.1, 0.017188, 0],
  5: [0.005218, 0.048421, 0.23805],
  6: [0.535055, 0.077231, 0.102762],
  7: [0, 0, 0],
};

export const PALETTE = {
  RED: [1, 80 / 255, 15 / 255] as const,
  BLUE: [32 / 255, 179 / 255, 1] as const,
  YELLOW: [237 / 255, 181 / 255, 30 / 255] as const,
  GREEN: [25 / 255, 205 / 255, 84 / 255] as const,
  WHITE: [218 / 255, 218 / 255, 218 / 255] as const,
};

export const PLAY_AREA = {
  x: 0,
  y: 0.88,
  z: 0,
  w: 3.66,
  h: 1.859,
  pocketRadius: 0.05,
} as const;

export const D_AREA = {
  cx: -1.04,
  cz: 0,
  sx: -1.33,
  sz: 0,
  radius: 0.29,
} as const;

export const TRACK_INFO = {
  radius: 2.05,
  scaleX: 1.55,
} as const;

export const CAM_INITIAL_POS = { x: -4.5, y: 1.7, z: 5 } as const;

export const STICK_SPECS = {
  len: 1.45,
  tipRadius: 0.005,
  buttRadius: 0.015,
  midRadius: 0.01,
  maxPullback: 0.25,
  defaultGap: -0.015,
  bridgeX: -0.66,
  angleVMin: 0,
  angleVMax: 0.25 * Math.PI,
  // Account for tipRadius (0.005) so contact point on cue ball reaches true ~0.64*R miscue limit (enables crisp screw/draw!)
  maxTipOffset: 0.64 * (PHYSICS.ballRadius + 0.005),
} as const;

export const DEFAULT_SETTINGS = {
  camera: { fov: 0.88, minZ: 0.01 },
  personController: {
    eyeStandHeight: 1.7,
    eyeSquatHeight: 1.0,
    innerTrackRadius: 0.38,
  },
} as const;

export function getTouchSpdWithPower(p: number): number {
  return 0.5 + 11 * p;
}

export function getKissSpdMulWithPower(p: number): number {
  return 3.2 + 6 * p;
}

export function getStrokeSpdWithPower(p: number): number {
  return getTouchSpdWithPower(p) * getKissSpdMulWithPower(p);
}

export function getSlowDownDistance(p: number, kissToTable = 0.25): number {
  return Math.min(0.015 + 0.225 * p, kissToTable);
}

export const AI_PROFILES = [
  { id: 'ai1', displayName: 'AI-1', level: 2.5, tier: 'easy', label: 'EASY', range: 1.9, abf: 1.2, bcf: 1.6, chaoticSeed: 3, mpm: 0.8, bpm: 1.2 },
  { id: 'ai2', displayName: 'AI-2', level: 4.0, tier: 'normal', label: 'NORMAL', range: 2.5, abf: 1.0, bcf: 1.0, chaoticSeed: 3, mpm: 0.7, bpm: 1.0 },
  { id: 'ai3', displayName: 'AI-3', level: 5.0, tier: 'hard', label: 'HARD', range: 3.3, abf: 0.72, bcf: 0.82, chaoticSeed: 2, mpm: 0.45, bpm: 0.8 },
] as const;

export type AIProfile = (typeof AI_PROFILES)[number];

/** Exact 22-ball standard snooker initial rack: [number, x, z] triples (mod_096.js). */
export const STD_SNOOKER_BALL_SET: ReadonlyArray<number> = (() => {
  const r = PHYSICS.ballRadius;
  const rowDx = Math.sqrt(3) * r;
  const apexX = 0.86 + 2.1 * r; // 0.915125
  const arr: number[] = [
    // Cue ball (index 0)
    0, -1.04, -0.145,
  ];
  // 15 reds (indices 1..15)
  for (let row = 0; row < 5; row++) {
    const x = apexX + row * rowDx;
    for (let col = 0; col <= row; col++) {
      const z = (col - row / 2) * (2 * r);
      arr.push(1, x, z);
    }
  }
  // 6 colors (indices 16..21)
  arr.push(
    2, -1.04, -0.29, // Yellow
    3, -1.04, 0.29,  // Green
    4, -1.04, 0,     // Brown
    5, 0, 0,         // Blue
    6, 0.86, 0,      // Pink
    7, 1.42, 0       // Black
  );
  return arr;
})();

/** Exact 24-vertex 2D cushion inner boundary polygon (mod_010.js). */
export const CUSHION_POLYGON_2D: ReadonlyArray<number> = [
  1.713, 0.897, 0.074, 0.897, 0.028, 1.005, -0.028, 1.005, -0.074, 0.897, -1.713, 0.897,
  -1.824, 0.978, -1.876, 0.925, -1.797, 0.808, -1.797, -0.808, -1.876, -0.925, -1.824, -0.978,
  -1.713, -0.897, -0.074, -0.897, -0.028, -1.005, 0.028, -1.005, 0.074, -0.897, 1.713, -0.897,
  1.824, -0.978, 1.876, -0.925, 1.797, -0.808, 1.797, 0.808, 1.876, 0.925, 1.824, 0.978,
];

export const CUSHION_POLYGON_Y = 0.92;

export interface UserInfo {
  userId: string;
  displayName: string;
  level: number;
  stickName: string;
}

export interface GContext {
  nRounds: number;
  inHand: number; // 0 = none, 1 = optional (P), 2 = forced D-area placement
  playerIndex: number;
  ballOn: number;
}

export interface RefResult {
  score: number;
  foulCode: number;
}

export interface SimulatorResult {
  nKissed: number;
  firstKissIndex: number;
  pottedIndices: number[];
  outOfBoundsIndices: number[];
}

export interface PlayerSnapshot {
  userId: string;
  displayName: string;
  type: number;
  pts: number;
  penalty: number;
  brk: number;
  maxBrk: number;
  shootingCount: number;
  scoreCount: number;
  accuracy: number;
  connected: boolean;
}

export interface WorldSerialData {
  balls: number[];
  mbid: string;
  evolution: number;
}

export interface AimPose {
  angleH: number;
  angleV: number;
  tipX: number;
  tipY: number;
  power: number;
  isAiming: boolean;
  isCrouching: boolean;
  pullback: number;
  camX: number;
  camY: number;
  camZ: number;
  lookX: number;
  lookY: number;
  lookZ: number;
}

export interface BallNetState {
  index: number;
  active: boolean;
  asleep: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  wx: number;
  wy: number;
  wz: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
}

/** Remaining points on table given active ball numbers (also supports issue #17). */
export function computeRemainingPoints(activeBallNumbers: number[]): number {
  let reds = 0;
  let colorSum = 0;
  for (const n of activeBallNumbers) {
    if (n === 1) reds++;
    else if (n >= 2 && n <= 7) colorSum += n;
  }
  return reds * 8 + colorSum;
}
