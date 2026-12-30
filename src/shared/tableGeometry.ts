import { Vec3 } from './math.js';
import { CollisionGroup, PHYSICS, RESTITUTION_ORDER } from './constants.js';

export class Edge {
  public readonly va: Vec3;
  public readonly vb: Vec3;
  public readonly vab: Vec3;
  public readonly abDotAb: number;

  constructor(va: Vec3, vb: Vec3) {
    this.va = va;
    this.vb = vb;
    this.vab = new Vec3().subVectors(vb, va);
    this.abDotAb = this.vab.lengthSq();
  }
}

export type NormalHandler = (contactPoint: Vec3, out: Vec3) => void;

export class Polygon {
  public readonly uid: number;
  public readonly normal: Vec3;
  public readonly edges: Edge[];
  public readonly edgeXNormals: Vec3[];
  public readonly centerPosition: Vec3;
  public readonly a: number;
  public readonly b: number;
  public readonly c: number;
  public readonly d: number;
  public readonly bCenter: Vec3;
  public readonly bR: number;
  public readonly bRSq: number;

  public ground = false;
  public sidesoft = false;
  public sidehard = false;
  public pocket = false;
  public tunnel = false;
  public end = false;

  public restitution: number = PHYSICS.restitution.default;
  public friction: number = PHYSICS.frictionP;
  public collisionGroup: number = CollisionGroup.DEFAULT;

  public hasCustomNormalHandler = false;
  public customNormalHandler: NormalHandler | null = null;

  public readonly size: Vec3;

  constructor(
    uid: number,
    verts: Vec3[],
    normal: Vec3,
    flags: string[],
    collisionGroup: number,
    sphereBound?: [number, number, number, number],
    customNormalHandler?: NormalHandler
  ) {
    this.uid = uid;
    this.normal = normal.clone().normalize();
    this.edges = [];
    this.edgeXNormals = [];
    this.centerPosition = new Vec3();

    let minX = Number.MAX_VALUE, minY = Number.MAX_VALUE, minZ = Number.MAX_VALUE;
    let maxX = -Number.MAX_VALUE, maxY = -Number.MAX_VALUE, maxZ = -Number.MAX_VALUE;

    for (let i = 0; i < verts.length; i++) {
      const va = verts[i];
      const vb = verts[(i + 1) % verts.length];
      const edge = new Edge(va, vb);
      this.edges.push(edge);
      this.edgeXNormals.push(new Vec3().crossVectors(edge.vab, this.normal));
      this.centerPosition.add(va);
      if (va.x < minX) minX = va.x;
      if (va.x > maxX) maxX = va.x;
      if (va.y < minY) minY = va.y;
      if (va.y > maxY) maxY = va.y;
      if (va.z < minZ) minZ = va.z;
      if (va.z > maxZ) maxZ = va.z;
    }
    this.centerPosition.scale(1 / verts.length);
    this.size = new Vec3(maxX - minX, maxY - minY, maxZ - minZ);

    this.a = this.normal.x;
    this.b = this.normal.y;
    this.c = this.normal.z;
    this.d = -this.normal.dot(verts[0]);

    if (sphereBound) {
      this.bCenter = new Vec3(sphereBound[0], sphereBound[1], sphereBound[2]);
      this.bR = sphereBound[3];
      this.bRSq = this.bR * this.bR;
    } else {
      this.bCenter = new Vec3();
      this.bR = 0;
      this.bRSq = 0;
    }

    for (const f of flags) {
      if (f === 'ground') this.ground = true;
      else if (f === 'sidesoft') this.sidesoft = true;
      else if (f === 'sidehard') this.sidehard = true;
      else if (f === 'pocket') this.pocket = true;
      else if (f === 'tunnel') this.tunnel = true;
      else if (f === 'end') this.end = true;
    }

    this.collisionGroup = collisionGroup;
    this.friction = PHYSICS.frictionP;

    // Exact PCOL priority order across restitution keys
    let chosen: number = PHYSICS.restitution.default;
    for (const key of RESTITUTION_ORDER) {
      if (key === 'ground' && this.ground) { chosen = PHYSICS.restitution.ground; break; }
      if (key === 'sidehard' && this.sidehard) { chosen = PHYSICS.restitution.sidehard; break; }
      if (key === 'sidesoft' && this.sidesoft) { chosen = PHYSICS.restitution.sidesoft; break; }
      if (key === 'tunnel' && this.tunnel) { chosen = PHYSICS.restitution.tunnel; break; }
      if (key === 'pocket' && this.pocket) { chosen = PHYSICS.restitution.pocket; break; }
      if (key === 'default') { chosen = PHYSICS.restitution.default; break; }
    }
    this.restitution = chosen;

    if (customNormalHandler) {
      this.hasCustomNormalHandler = true;
      this.customNormalHandler = customNormalHandler;
    }
  }

  public distanceFromPointToPlane(p: Vec3): number {
    return this.a * p.x + this.b * p.y + this.c * p.z + this.d;
  }
}

export class PolyGroup {
  public readonly name: string;
  public readonly polys: Polygon[];

  constructor(name: string, polys: Polygon[]) {
    this.name = name;
    this.polys = polys;
  }

  public getPolygonByID(uid: number): Polygon | null {
    for (const p of this.polys) {
      if (p.uid === uid) return p;
    }
    return null;
  }
}

export class MeshBody {
  public readonly id: string;
  public readonly groups: PolyGroup[];
  public readonly groundPolygon: Polygon;
  public readonly sidePolyGroup: PolyGroup | null;
  public readonly lowestPositionY: number;
  public readonly nPolygons: number;

  constructor(id: string, groups: PolyGroup[]) {
    this.id = id;
    this.groups = groups;
    let total = 0;
    let ground: Polygon | null = null;
    let sideGroup: PolyGroup | null = null;
    let minY = Number.MAX_VALUE;
    for (const g of groups) {
      if (g.name === 'side') sideGroup = g;
      for (const p of g.polys) {
        total++;
        if (p.ground && !ground) ground = p;
        if (p.centerPosition.y < minY) minY = p.centerPosition.y;
      }
    }
    this.nPolygons = total;
    this.groundPolygon = ground!;
    this.sidePolyGroup = sideGroup;
    this.lowestPositionY = minY;
  }

  public createGroundOnlyClone(): MeshBody {
    const groundGroups = this.groups.filter((g) => g.name === 'ground');
    return new MeshBody(this.id + '_ground', groundGroups);
  }
}

interface SideSegmentSpec {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  flag: 'sidehard' | 'sidesoft' | 'pocket';
  smooth: boolean;
}

/**
 * Generates a continuous smooth horizontal normal interpolation handler
 * matching the rounded cushion jaw and pocket backing curves of a 12ft Snooker table.
 */
function makeSmoothQuadNormalHandler(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  na: Vec3,
  nb: Vec3
): NormalHandler {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz;
  const invLenSq = lenSq > 1e-12 ? 1 / lenSq : 0;
  return (cp: Vec3, out: Vec3) => {
    let t = ((cp.x - ax) * dx + (cp.z - az) * dz) * invLenSq;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    out.set(
      na.x + (nb.x - na.x) * t,
      0,
      na.z + (nb.z - na.z) * t
    ).normalize();
  };
}

/**
 * Builds the exact parametric 4-fold symmetric 12ft Snooker table MeshBody
 * (8-vertex octagonal bed, 5-quad ball-catch tunnel, 60-quad side cushions/jaws/pockets).
 * Pure geometric construction — no external binary assets or image maps required.
 */
export function buildSnookerTableMeshBody(): MeshBody {
  const yBot = 0.88;
  const yTop = 1.0;
  let uid = 0;

  // 1. Ground bed octagon (exact regulation playing bed: 3.594m x 1.794m)
  const gx = 1.7969;
  const gz = 0.8971;
  const gc = 0.0323; // corner chamfer
  const groundVerts = [
    new Vec3(-(gx - gc), yBot, gz),
    new Vec3(-gx, yBot, gz - gc),
    new Vec3(-gx, yBot, -(gz - gc)),
    new Vec3(-(gx - gc), yBot, -gz),
    new Vec3(gx - gc, yBot, -gz),
    new Vec3(gx, yBot, -(gz - gc)),
    new Vec3(gx, yBot, gz - gc),
    new Vec3(gx - gc, yBot, gz),
  ];
  const groundPoly = new Polygon(uid++, groundVerts, new Vec3(0, 1, 0), ['ground'], CollisionGroup.GROUND);
  const groundGroup = new PolyGroup('ground', [groundPoly]);

  // 2. Side cushions, curved jaws & leather pocket backings (closed 60-segment CCW loop in XZ)
  // Defined monotonically clockwise around the perimeter so inward normals point toward table center.
  const loop: Array<[number, number, 'sidehard' | 'sidesoft' | 'pocket']> = [
    // +Z long rail (from -X corner jaw toward +X corner jaw)
    [-1.6714, 0.8966, 'sidehard'], // -> middle left jaw (-0.0820, 0.8966)
    [-0.0820, 0.8966, 'sidehard'], // straight main rail (WPBSA-tuned 164mm mouth flare, down from 205mm)
    [-0.0620, 0.9025, 'sidehard'], // middle pocket left jaw curve 1 (124mm)
    [-0.0450, 0.9200, 'sidesoft'], // jaw throat / fall (90mm = 1.71 ball Ø, standard tournament spec!)
    [-0.0410, 0.9720, 'pocket'],   // jaw throat -> pocket left cheek (82mm)
    [-0.0210, 0.9940, 'pocket'],   // pocket back left
    [0.0210, 0.9940, 'pocket'],    // pocket back center
    [0.0410, 0.9720, 'pocket'],    // pocket back right
    [0.0450, 0.9200, 'sidesoft'],  // middle pocket right jaw curve 2
    [0.0620, 0.9025, 'sidehard'],  // curve 1
    [0.0820, 0.8966, 'sidehard'],  // straight main rail
    [1.6714, 0.8966, 'sidehard'],  // +Z,+X corner pocket jaw start
    [1.7056, 0.9000, 'sidesoft'],
    [1.7503, 0.9219, 'sidesoft'],
    [1.7949, 0.9632, 'pocket'],
    [1.8389, 0.9741, 'pocket'],
    [1.8749, 0.9380, 'pocket'],
    [1.8612, 0.8922, 'sidesoft'],
    [1.8219, 0.8501, 'sidesoft'],
    [1.7986, 0.8035, 'sidehard'],
    // +X short rail (top cushion)
    [1.7970, 0.7473, 'sidehard'],
    [1.7970, -0.7473, 'sidehard'],
    [1.7986, -0.8035, 'sidesoft'],
    [1.8219, -0.8501, 'sidesoft'],
    [1.8612, -0.8922, 'pocket'],
    [1.8749, -0.9380, 'pocket'],
    [1.8389, -0.9741, 'pocket'],
    [1.7949, -0.9632, 'sidesoft'],
    [1.7503, -0.9219, 'sidesoft'],
    [1.7056, -0.9000, 'sidehard'],
    // -Z long rail (from +X corner jaw toward -X corner jaw)
    [1.6714, -0.8966, 'sidehard'],
    [0.0820, -0.8966, 'sidehard'],
    [0.0620, -0.9025, 'sidehard'],
    [0.0450, -0.9200, 'sidesoft'],
    [0.0410, -0.9720, 'pocket'],
    [0.0210, -0.9940, 'pocket'],
    [-0.0210, -0.9940, 'pocket'],
    [-0.0410, -0.9720, 'pocket'],
    [-0.0450, -0.9200, 'sidesoft'],
    [-0.0620, -0.9025, 'sidehard'],
    [-0.0820, -0.8966, 'sidehard'],
    [-1.6714, -0.8966, 'sidehard'],
    [-1.7056, -0.9000, 'sidesoft'],
    [-1.7503, -0.9219, 'sidesoft'],
    [-1.7949, -0.9632, 'pocket'],
    [-1.8389, -0.9741, 'pocket'],
    [-1.8749, -0.9380, 'pocket'],
    [-1.8612, -0.8922, 'sidesoft'],
    [-1.8219, -0.8501, 'sidesoft'],
    [-1.7986, -0.8035, 'sidehard'],
    // -X short rail (baulk cushion)
    [-1.7970, -0.7473, 'sidehard'],
    [-1.7970, 0.7473, 'sidehard'],
    [-1.7986, 0.8035, 'sidesoft'],
    [-1.8219, 0.8501, 'sidesoft'],
    [-1.8612, 0.8922, 'pocket'],
    [-1.8749, 0.9380, 'pocket'],
    [-1.8389, 0.9741, 'pocket'],
    [-1.7949, 0.9632, 'sidesoft'],
    [-1.7503, 0.9219, 'sidesoft'],
    [-1.7056, 0.9000, 'sidehard'],
  ];

  // Build segments & inward normals (going +X along +Z rail means inward normal is -Z: (dz, 0, -dx))
  const segCount = loop.length;
  const segs: SideSegmentSpec[] = [];
  const segNormals: Vec3[] = [];

  for (let i = 0; i < segCount; i++) {
    const a = loop[i];
    const b = loop[(i + 1) % segCount];
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    // For clockwise-in-(+X,+Z)? Let's verify sign: on +Z rail from -1.67 to -0.10, dx > 0, dz = 0.
    // We want normal (0, 0, -1) => (dz, 0, -dx) normalized!
    // Check +X rail from +0.747 to -0.747: dx = 0, dz < 0 => (dz, 0, -dx) = (-1, 0, 0)! Correct!
    // Check -Z rail from +1.67 to +0.10: dx < 0, dz = 0 => (0, 0, +1)! Correct!
    // Check -X rail from -0.747 to +0.747: dx = 0, dz > 0 => (+1, 0, 0)! Correct!
    const n = new Vec3(dz, 0, -dx).normalize();
    segNormals.push(n);

    // Determine exact rail flag for segment (a -> b)
    let flag: 'sidehard' | 'sidesoft' | 'pocket' = a[2];
    const len = Math.sqrt(dx * dx + dz * dz);
    const isStraightRail = len > 1.0;
    if (isStraightRail) {
      flag = 'sidehard';
    } else if (Math.abs(a[1]) > 0.990 && Math.abs(b[1]) > 0.990) {
      flag = 'pocket';
    } else if (Math.abs(a[0]) > 1.825 && Math.abs(b[0]) > 1.825) {
      flag = 'pocket';
    } else if (Math.abs(a[0]) < 0.043 && Math.abs(b[0]) < 0.043) {
      flag = 'pocket';
    }
    segs.push({
      ax: a[0],
      az: a[1],
      bx: b[0],
      bz: b[1],
      flag,
      smooth: !isStraightRail,
    });
  }

  // Smooth vertex normals between consecutive curved segments
  const vertNormals: Vec3[] = [];
  for (let i = 0; i < segCount; i++) {
    const prevIdx = (i - 1 + segCount) % segCount;
    const prevN = segNormals[prevIdx];
    const currN = segNormals[i];
    if (!segs[prevIdx].smooth && !segs[i].smooth) {
      vertNormals.push(currN.clone());
    } else {
      vertNormals.push(new Vec3().addVectors(prevN, currN).normalize());
    }
  }

  const sidePolys: Polygon[] = [];
  for (let i = 0; i < segCount; i++) {
    const s = segs[i];
    const n = segNormals[i];
    const verts = [
      new Vec3(s.ax, yBot, s.az),
      new Vec3(s.ax, yTop, s.az),
      new Vec3(s.bx, yTop, s.bz),
      new Vec3(s.bx, yBot, s.bz),
    ];
    const dx = s.bx - s.ax;
    const dz = s.bz - s.az;
    const halfLen = 0.5 * Math.sqrt(dx * dx + dz * dz);
    const halfH = 0.5 * (yTop - yBot);
    const sphereBound: [number, number, number, number] | undefined = s.smooth
      ? [0.5 * (s.ax + s.bx), 0.5 * (yBot + yTop), 0.5 * (s.az + s.bz), Math.sqrt(halfLen * halfLen + halfH * halfH) + 0.002]
      : undefined;

    const customHandler = s.smooth
      ? makeSmoothQuadNormalHandler(s.ax, s.az, s.bx, s.bz, vertNormals[i], vertNormals[(i + 1) % segCount])
      : undefined;

    sidePolys.push(new Polygon(uid++, verts, n, [s.flag], CollisionGroup.SIDE, sphereBound, customHandler));
  }
  const sideGroup = new PolyGroup('side', sidePolys);

  // 3. Catch tunnel under the table for potted balls
  const tyTop = 0.8843;
  const tyBot = 0.6033;
  const tTopX = 1.94, tTopZ = 1.0401;
  const tBotX = 1.8456, tBotZ = 1.0;

  const p0 = new Vec3(tTopX, tyTop, -tTopZ);
  const p1 = new Vec3(tBotX, tyBot, tBotZ);
  const p2 = new Vec3(tBotX, tyBot, -tBotZ);
  const p3 = new Vec3(-tBotX, tyBot, tBotZ);
  const p4 = new Vec3(-tTopX, tyTop, -tTopZ);
  const p5 = new Vec3(-tBotX, tyBot, -tBotZ);
  const p6 = new Vec3(-tTopX, tyTop, tTopZ);
  const p7 = new Vec3(tTopX, tyTop, tTopZ);

  const tunnelPolys = [
    new Polygon(uid++, [p3, p5, p2, p1], new Vec3(0, 1, 0), ['tunnel', 'end'], CollisionGroup.TUNNEL),
    new Polygon(uid++, [p5, p4, p0, p2], new Vec3(0, 0.141273, 0.989971), ['tunnel'], CollisionGroup.TUNNEL),
    new Polygon(uid++, [p6, p3, p1, p7], new Vec3(0, 0.141273, -0.989971), ['tunnel'], CollisionGroup.TUNNEL),
    new Polygon(uid++, [p3, p6, p4, p5], new Vec3(0.947939, 0.318453, 0), ['tunnel'], CollisionGroup.TUNNEL),
    new Polygon(uid++, [p0, p7, p1, p2], new Vec3(-0.947939, 0.318453, 0), ['tunnel'], CollisionGroup.TUNNEL),
  ];
  const tunnelGroup = new PolyGroup('tunnel', tunnelPolys);

  // Exact PCOL group order: ground (0), side (1), tunnel (2)
  return new MeshBody('tigerClubSno', [groundGroup, sideGroup, tunnelGroup]);
}

export interface PocketInfo {
  x: number;
  z: number;
  nx: number;
  nz: number;
  radius: number;
  maxHalfOpen: number;
}

export function buildPlayAreaPockets(x = 0, z = 0, w = 3.66, h = 1.859, radius = 0.05): PocketInfo[] {
  const a = 0.5 * w - radius;
  const o = 0.5 * h - radius;
  const l = 0.5 * h - 0.4 * radius;
  const invSq2 = 1 / Math.sqrt(2);
  const midOpen = -Math.cos((65 * Math.PI) / 180);
  return [
    { x: x - a, z: z - o, nx: -invSq2, nz: -invSq2, radius, maxHalfOpen: 0 },
    { x: x - a, z: z + o, nx: -invSq2, nz: invSq2, radius, maxHalfOpen: 0 },
    { x, z: z - l, nx: 0, nz: -1, radius, maxHalfOpen: midOpen },
    { x, z: z + l, nx: 0, nz: 1, radius, maxHalfOpen: midOpen },
    { x: x + a, z: z - o, nx: invSq2, nz: -invSq2, radius, maxHalfOpen: 0 },
    { x: x + a, z: z + o, nx: invSq2, nz: invSq2, radius, maxHalfOpen: 0 },
  ];
}
