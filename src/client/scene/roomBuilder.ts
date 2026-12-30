import {
  Color3,
  Mesh,
  MeshBuilder,
  PBRMetallicRoughnessMaterial,
  ShaderMaterial,
  StandardMaterial,
  TransformNode,
  Vector2,
  Vector3,
  VertexData,
  type Scene,
} from '@babylonjs/core';
import { PLAY_AREA, STICK_SPECS } from '../../shared/constants.js';
import type { ProceduralAssets } from '../textures.js';

export interface BuiltRoom {
  tableBed: Mesh;
  root: TransformNode;
  cueStick: Mesh;
  opponentStick: Mesh;
}

/**
 * Helper: Sweeps a closed 2D cross-section profile [(outwardOffset, y), ...] along a polyline
 * path of XZ points [(x, z), ...] with smooth mitered outward normals (clean beveled snooker rails!).
 */
function buildSweptProfileMesh(
  name: string,
  path: Array<[number, number]>,
  outwardSign: number, // +1 = outward away from centerRef (default table origin [0,0])
  profile: Array<[number, number]>, // (offset along outward normal, absolute Y)
  scene: Scene,
  uvScale = 0.65,
  closedEnds = false,
  centerRef: [number, number] = [0, 0]
): Mesh {
  const np = path.length;
  const nr = profile.length;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  // Compute outward normals deterministically away from table origin (0,0),
  // tracking whether the majority of normals flipped relative to (-tz, tx) so triangle
  // winding (and therefore computed vertex normals & shading!) stays consistent on ALL 4 sides!
  const normals: Array<[number, number]> = [];
  const cumLen: number[] = [0];
  let flipCount = 0;
  for (let i = 0; i < np; i++) {
    if (i > 0) {
      cumLen.push(cumLen[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]));
    }
    const prev = path[Math.max(0, i - 1)];
    const next = path[Math.min(np - 1, i + 1)];
    let tx = next[0] - prev[0];
    let tz = next[1] - prev[1];
    const tl = Math.hypot(tx, tz) || 1;
    tx /= tl; tz /= tl;
    let nx = -tz;
    let nz = tx;
    // Flip automatically so normal points outward from centerRef (table center for rails, pocket center for arches!)
    const rx = path[i][0] - centerRef[0];
    const rz = path[i][1] - centerRef[1];
    const dotOrigin = nx * rx + nz * rz;
    if (outwardSign !== -2 && dotOrigin < 0) {
      nx = -nx; nz = -nz;
      flipCount++;
    }
    if (i > 0 && i < np - 1) {
      const d1x = path[i][0] - path[i - 1][0], d1z = path[i][1] - path[i - 1][1];
      const l1 = Math.hypot(d1x, d1z) || 1;
      let n1x = -d1z / l1, n1z = d1x / l1;
      if (outwardSign !== -2 && n1x * rx + n1z * rz < 0) { n1x = -n1x; n1z = -n1z; }
      const dot = nx * n1x + nz * n1z;
      const miter = dot > 0.45 ? Math.min(1.45, 1 / dot) : 1;
      nx *= miter; nz *= miter;
    }
    normals.push([nx, nz]);
  }
  const invertWinding = flipCount > np / 2;

  for (let i = 0; i < np; i++) {
    const [px, pz] = path[i];
    const [nx, nz] = normals[i];
    const u = cumLen[i] * uvScale;
    for (let j = 0; j < nr; j++) {
      const [off, py] = profile[j];
      positions.push(px + nx * off, py, pz + nz * off);
      uvs.push(u, j / (nr - 1));
    }
  }

  for (let i = 0; i < np - 1; i++) {
    for (let j = 0; j < nr - 1; j++) {
      const a = i * nr + j;
      const b = a + 1;
      const c = (i + 1) * nr + j;
      const d = c + 1;
      if (invertWinding) {
        indices.push(a, b, c, b, d, c);
      } else {
        indices.push(a, c, b, b, c, d);
      }
    }
  }

  // Optional simple fan caps at ends (winding matches main sweep)
  if (closedEnds && nr >= 3) {
    const cStart = positions.length / 3;
    let sx = 0, sy = 0, sz = 0;
    for (let j = 0; j < nr; j++) {
      sx += positions[j * 3]; sy += positions[j * 3 + 1]; sz += positions[j * 3 + 2];
    }
    positions.push(sx / nr, sy / nr, sz / nr);
    uvs.push(0.5, 0.5);
    for (let j = 0; j < nr - 1; j++) {
      if (invertWinding) indices.push(cStart, j + 1, j);
      else indices.push(cStart, j, j + 1);
    }
    const base = (np - 1) * nr;
    const cEnd = positions.length / 3;
    sx = 0; sy = 0; sz = 0;
    for (let j = 0; j < nr; j++) {
      sx += positions[(base + j) * 3]; sy += positions[(base + j) * 3 + 1]; sz += positions[(base + j) * 3 + 2];
    }
    positions.push(sx / nr, sy / nr, sz / nr);
    uvs.push(0.5, 0.5);
    for (let j = 0; j < nr - 1; j++) {
      if (invertWinding) indices.push(cEnd, base + j, base + j + 1);
      else indices.push(cEnd, base + j + 1, base + j);
    }
  }

  const outNormals: number[] = [];
  VertexData.ComputeNormals(positions, indices, outNormals);

  const mesh = new Mesh(name, scene);
  const vd = new VertexData();
  vd.positions = positions;
  vd.normals = outNormals;
  vd.uvs = uvs;
  vd.indices = indices;
  vd.applyToMesh(mesh);
  return mesh;
}

/** Builds a smooth curved pocket jaw + horseshoe arc path given start/control/end points. */
function sampleQuadBezier(
  p0: [number, number],
  p1: [number, number],
  p2: [number, number],
  steps: number
): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const it = 1 - t;
    out.push([
      it * it * p0[0] + 2 * it * t * p1[0] + t * t * p2[0],
      it * it * p0[1] + 2 * it * t * p1[1] + t * t * p2[1],
    ]);
  }
  return out;
}

function sampleArcXZ(
  cx: number,
  cz: number,
  r: number,
  a0: number,
  a1: number,
  steps: number
): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let i = 0; i <= steps; i++) {
    const a = a0 + (a1 - a0) * (i / steps);
    out.push([cx + Math.cos(a) * r, cz + Math.sin(a) * r]);
  }
  return out;
}

/** Builds a flat horizontal polygon mesh at y from an ordered XZ loop (exact pocket recess wells / octagon bed). */
function buildFlatPolygonXZ(
  name: string,
  pts: Array<[number, number]>,
  y: number,
  scene: Scene,
  planarUvBounds?: { halfW: number; halfH: number }
): Mesh {
  const n = pts.length;
  let cx = 0, cz = 0;
  for (let i = 0; i < n; i++) {
    cx += pts[i][0];
    cz += pts[i][1];
  }
  cx /= n;
  cz /= n;

  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const pushVert = (x: number, z: number) => {
    positions.push(x, y, z);
    normals.push(0, 1, 0);
    if (planarUvBounds) {
      uvs.push(
        (x + planarUvBounds.halfW) / (2 * planarUvBounds.halfW),
        (z + planarUvBounds.halfH) / (2 * planarUvBounds.halfH)
      );
    } else {
      uvs.push(0.5, 0.5);
    }
  };

  pushVert(cx, cz);
  for (let i = 0; i < n; i++) pushVert(pts[i][0], pts[i][1]);

  // Fan triangles (double-sided mat guarantees visible regardless of winding)
  for (let i = 0; i < n; i++) {
    indices.push(0, 1 + i, 1 + ((i + 1) % n));
  }

  const mesh = new Mesh(name, scene);
  const vd = new VertexData();
  vd.positions = positions;
  vd.normals = normals;
  vd.uvs = uvs;
  vd.indices = indices;
  vd.applyToMesh(mesh);
  return mesh;
}

/**
 * High-detail procedural Tiger Club Snooker table & lounge room:
 * - Sculpted multi-bevel cushion noses swept accurately around rounded jaws matching physics to 0.1 mm
 * - Beveled varnished English mahogany top rails with inlaid brass sights & stepped skirt molding
 * - Hollow arched brushed brass pocket collars, saddle-stitched curved leather falls & hanging nets
 * - Fluted mahogany apron panels & 8 turned Victorian legs on brass leveling cups
 * - Trapezoidal green-shaded tournament snooker light canopy with brass trim & glowing diffuser
 */
export function buildClubRoomAndTable(scene: Scene, assets: ProceduralAssets): BuiltRoom {
  const root = new TransformNode('clubRoot', scene);
  const bedY = PLAY_AREA.y; // 0.88

  // ── 1. Exact 8-Vertex Octagonal Tournament Baize Bed (matches tableGeometry.ts groundPoly to 0.1mm!) ──
  const gx = 1.7969;
  const gz = 0.8971;
  const gc = 0.0323;
  const bedOctagon: Array<[number, number]> = [
    [-(gx - gc), gz],
    [-gx, gz - gc],
    [-gx, -(gz - gc)],
    [-(gx - gc), -gz],
    [gx - gc, -gz],
    [gx, -(gz - gc)],
    [gx, gz - gc],
    [gx - gc, gz],
  ];
  const tableBed = buildFlatPolygonXZ('TableInner', bedOctagon, bedY, scene, { halfW: gx, halfH: gz });
  tableBed.parent = root;

  const carpetMat = new ShaderMaterial(
    'TableInnerMat',
    scene,
    { vertex: 'pcolCarpet', fragment: 'pcolCarpet' },
    {
      attributes: ['position', 'normal', 'uv'],
      uniforms: [
        'world', 'viewProjection', 'vEyePosition', 'vDiffuseColor', 'vReflectivityColor',
        'vChaoticScale', 'vChaoticLevel', 'vBaseScale', 'vBaseLevel',
      ],
      samplers: ['chaoticSampler', 'diffuseBaseSampler', 'diffuseOverlaySampler', 'lightmapSampler'],
    }
  );
  carpetMat.setColor3('vDiffuseColor', new Color3(0.006, 0.092, 0.020));
  carpetMat.setColor3('vReflectivityColor', new Color3(0.018, 0.020, 0.018));
  carpetMat.setTexture('chaoticSampler', assets.carpetNormal);
  carpetMat.setTexture('diffuseBaseSampler', assets.carpetDiffuseBase);
  carpetMat.setTexture('diffuseOverlaySampler', assets.carpetOverlay);
  carpetMat.setTexture('lightmapSampler', assets.carpetLightmap);
  carpetMat.setVector2('vChaoticScale', new Vector2(34, 17));
  carpetMat.setFloat('vChaoticLevel', 0.92);
  carpetMat.setVector2('vBaseScale', new Vector2(24, 12));
  carpetMat.setFloat('vBaseLevel', 0.92);
  tableBed.material = carpetMat;

  // Materials
  const cushMat = new StandardMaterial('cushionFeltMat', scene);
  cushMat.diffuseColor = new Color3(0.018, 0.145, 0.042);
  cushMat.specularColor = new Color3(0.04, 0.07, 0.04);
  cushMat.specularPower = 14;
  cushMat.bumpTexture = assets.carpetNormal;
  cushMat.bumpTexture.level = 0.48;
  cushMat.emissiveColor = new Color3(0.003, 0.018, 0.005);
  cushMat.backFaceCulling = false;

  // Lacquered English rosewood / mahogany with pure warm woodEnvCube (ZERO green felt bleed!)
  const woodMat = new PBRMetallicRoughnessMaterial('FrameMat', scene);
  woodMat.baseTexture = assets.woodDiffuse;
  woodMat.normalTexture = assets.woodNormal;
  woodMat.normalTexture.level = 0.42;
  woodMat.metallic = 0.05;
  woodMat.roughness = 0.24;
  woodMat.environmentTexture = assets.woodEnvCube;
  woodMat.backFaceCulling = false;

  const brassMat = new PBRMetallicRoughnessMaterial('BrassMat', scene);
  brassMat.baseColor = new Color3(0.88, 0.68, 0.30);
  brassMat.metallic = 0.90;
  brassMat.roughness = 0.22;
  brassMat.environmentTexture = assets.woodEnvCube;
  brassMat.backFaceCulling = false;

  const leatherMat = new StandardMaterial('PocketLeatherMat', scene);
  leatherMat.diffuseTexture = assets.leatherDiffuse;
  leatherMat.diffuseColor = new Color3(0.45, 0.34, 0.26);
  leatherMat.bumpTexture = assets.leatherBump;
  leatherMat.bumpTexture.level = 0.5;
  leatherMat.specularColor = new Color3(0.10, 0.08, 0.06);
  leatherMat.specularPower = 24;
  leatherMat.backFaceCulling = false;

  const netMat = new StandardMaterial('PocketNetMat', scene);
  netMat.diffuseTexture = assets.netTex;
  netMat.specularColor = Color3.Black();
  netMat.backFaceCulling = false;

  const recessMat = new StandardMaterial('pocketInteriorMat', scene);
  recessMat.diffuseColor = new Color3(0.004, 0.004, 0.004);
  recessMat.specularColor = Color3.Black();
  recessMat.emissiveColor = Color3.Black();
  recessMat.backFaceCulling = false;

  // Also make sure cushion felt matches exact bed seam and doesn't leave a green floor under the pocket hole
  carpetMat.backFaceCulling = false;

  // ── 2. Sculpted Multi-Bevel Snooker Cushion Rails (6 smooth segments with curved jaws!) ──
  // Authentic K-profile cushion nose strictly inside [0.000, 0.054]
  const cushionProfile: Array<[number, number]> = [
    [0.012, bedY],
    [0.006, bedY + 0.014],
    [0.000, bedY + 0.025],
    [0.000, bedY + 0.032],
    [0.005, bedY + 0.038],
    [0.022, bedY + 0.042],
    [0.054, bedY + 0.042],
    [0.054, bedY + 0.002],
  ];

  // Beveled English Mahogany rail cross-section strictly outside [0.056, 0.190] (ZERO overlap/z-fighting!)
  const woodRailProfile: Array<[number, number]> = [
    [0.056, bedY + 0.041],
    [0.059, bedY + 0.047],
    [0.068, bedY + 0.051],
    [0.144, bedY + 0.051],
    [0.174, bedY + 0.047],
    [0.186, bedY + 0.038],
    [0.190, bedY + 0.020],
    [0.190, bedY - 0.012],
    [0.174, bedY - 0.016],
    [0.056, bedY - 0.016],
  ];

  // Helper to build one complete cushion rail segment (baize cushion + mahogany rail cap!)
  const makeRailSegment = (tag: string, pts: Array<[number, number]>, woodPts: Array<[number, number]>, outwardSign: number) => {
    const cush = buildSweptProfileMesh(`cush_${tag}`, pts, outwardSign, cushionProfile, scene, 1.2, true);
    cush.material = cushMat;
    cush.parent = root;

    const wood = buildSweptProfileMesh(`wood_${tag}`, woodPts, outwardSign, woodRailProfile, scene, 0.55, true);
    wood.material = woodMat;
    wood.parent = root;
  };

  // Exact curved cushion jaw paths matching our 60-quad physics contour!
  // +Z long rail left (-X -> middle pocket, exact WPBSA-tuned 90mm middle throat!)
  const longZP_L: Array<[number, number]> = [
    ...sampleQuadBezier([-1.7503, 0.9219], [-1.7056, 0.9000], [-1.6714, 0.8966], 6),
    [-0.0820, 0.8966],
    ...sampleQuadBezier([-0.0620, 0.9025], [-0.0450, 0.9200], [-0.0425, 0.950], 6),
  ];
  const woodZP_L: Array<[number, number]> = [[-1.70, 0.8966], [-0.072, 0.8966]];
  makeRailSegment('ZPL', longZP_L, woodZP_L, 1);

  // +Z long rail right (middle pocket -> +X)
  const longZP_R: Array<[number, number]> = [
    ...sampleQuadBezier([0.0425, 0.950], [0.0450, 0.9200], [0.0620, 0.9025], 6),
    [0.0820, 0.8966],
    ...sampleQuadBezier([1.6714, 0.8966], [1.7056, 0.9000], [1.7503, 0.9219], 6),
  ];
  const woodZP_R: Array<[number, number]> = [[0.072, 0.8966], [1.70, 0.8966]];
  makeRailSegment('ZPR', longZP_R, woodZP_R, 1);

  // -Z long rail left (mirrored Z)
  const longZN_L: Array<[number, number]> = longZP_L.map(([x, z]) => [x, -z]);
  const woodZN_L: Array<[number, number]> = woodZP_L.map(([x, z]) => [x, -z]);
  makeRailSegment('ZNL', longZN_L, woodZN_L, -1);

  // -Z long rail right
  const longZN_R: Array<[number, number]> = longZP_R.map(([x, z]) => [x, -z]);
  const woodZN_R: Array<[number, number]> = woodZP_R.map(([x, z]) => [x, -z]);
  makeRailSegment('ZNR', longZN_R, woodZN_R, -1);

  // +X short top rail (strictly symmetric around Z=0 so neither corner pocket gets clipped!)
  const shortXP: Array<[number, number]> = [
    ...sampleQuadBezier([1.8219, -0.8501], [1.7986, -0.8035], [1.7970, -0.7473], 6),
    ...sampleQuadBezier([1.7970, 0.7473], [1.7986, 0.8035], [1.8219, 0.8501], 6),
  ];
  const woodXP: Array<[number, number]> = [[1.797, -0.77], [1.797, 0.77]];
  makeRailSegment('XP', shortXP, woodXP, 1);

  // -X short baulk rail
  const shortXN: Array<[number, number]> = shortXP.map(([x, z]) => [-x, z]);
  const woodXN: Array<[number, number]> = woodXP.map(([x, z]) => [-x, z]);
  makeRailSegment('XN', shortXN, woodXN, -1);

  // ── 3. Inlaid Ivory / Brass Rail Sights along Mahogany Top Rails ──
  const sightMat = new StandardMaterial('railSightMat', scene);
  sightMat.diffuseColor = new Color3(0.92, 0.87, 0.72);
  sightMat.emissiveColor = new Color3(0.18, 0.16, 0.12);
  sightMat.specularColor = Color3.White();

  const sightXs = [-1.42, -1.04, -0.52, 0.52, 1.04, 1.42];
  for (const sz of [-1, 1]) {
    for (const sx of sightXs) {
      const dot = MeshBuilder.CreateCylinder(`sightZ_${sz}_${sx}`, { diameter: 0.011, height: 0.002, tessellation: 10 }, scene);
      dot.position.set(sx, bedY + 0.0505, sz * 1.002);
      dot.material = sightMat;
      dot.parent = root;
    }
  }
  const sightZs = [-0.52, 0, 0.52];
  for (const sx of [-1, 1]) {
    for (const sz of sightZs) {
      const dot = MeshBuilder.CreateCylinder(`sightX_${sx}_${sz}`, { diameter: 0.011, height: 0.002, tessellation: 10 }, scene);
      dot.position.set(sx * 1.902, bedY + 0.0505, sz);
      dot.material = sightMat;
      dot.parent = root;
    }
  }

  // ── 4. Exact Physics-Matched Brass Pocket Collars, Leather Falls, Deep Black Wells & Nets ──
  // Profiles start at exact physics contact wall (offset = 0.000) so the visible pocket opening matches
  // tableGeometry.ts's 60-quad collision contour to sub-millimeter precision!
  // Leather hood sits strictly outside offset=+0.003 so deep black inner throat wall (offset=0.000) never z-fights!
  const leatherArchProfile: Array<[number, number]> = [
    [0.003, bedY + 0.002],
    [0.003, bedY + 0.044],
    [0.012, bedY + 0.0545],
    [0.028, bedY + 0.0525],
    [0.030, bedY + 0.024],
    [0.018, bedY - 0.075],
  ];
  const brassArchProfile: Array<[number, number]> = [
    [0.014, bedY + 0.036],
    [0.014, bedY + 0.051],
    [0.028, bedY + 0.0535],
    [0.046, bedY + 0.051],
    [0.052, bedY + 0.034],
    [0.052, bedY - 0.018],
    [0.032, bedY - 0.018],
  ];

  // Exact +X,+Z corner pocket physics contour from tableGeometry.ts
  const cornerArcBase: Array<[number, number]> = [
    [1.7503, 0.9219],
    [1.7949, 0.9632],
    [1.8389, 0.9741],
    [1.8749, 0.9380],
    [1.8612, 0.8922],
    [1.8219, 0.8501],
  ];
  // Exact +X,+Z corner hole floor polygon: inner edge is the exact groundPoly chamfer, outer edge is pocket curve!
  const cornerWellBase: Array<[number, number]> = [
    [1.7056, 0.9000],
    [1.7503, 0.9219],
    [1.7949, 0.9632],
    [1.8389, 0.9741],
    [1.8749, 0.9380],
    [1.8612, 0.8922],
    [1.8219, 0.8501],
    [1.7986, 0.8035],
    [gx, gz - gc],
    [gx - gc, gz],
  ];

  // Corner pockets mirrored identically across all 4 quadrants
  const cornerSigns: Array<[number, number]> = [
    [1, 1], [1, -1], [-1, -1], [-1, 1],
  ];
  for (let i = 0; i < cornerSigns.length; i++) {
    const [sx, sz] = cornerSigns[i];
    const arcPts: Array<[number, number]> = cornerArcBase.map(([x, z]) => [x * sx, z * sz]);
    if (sx * sz < 0) arcPts.reverse();

    const pCenter: [number, number] = [sx * 1.825, sz * 0.925];

    const fall = buildSweptProfileMesh(`cornerLeatherFall_${i}`, arcPts, 1, leatherArchProfile, scene, 2.0, true, pCenter);
    fall.material = leatherMat;
    fall.parent = root;

    const collar = buildSweptProfileMesh(`cornerBrassCollar_${i}`, arcPts, 1, brassArchProfile, scene, 1.5, true, pCenter);
    collar.material = brassMat;
    collar.parent = root;

    // Exact recessed black pocket well strictly OUTSIDE the green playing bed octagon (sits at bedY - 0.002)
    const wellPts: Array<[number, number]> = cornerWellBase.map(([x, z]) => [x * sx, z * sz]);
    const well = buildFlatPolygonXZ(`cornerWell_${i}`, wellPts, bedY - 0.002, scene);
    well.material = recessMat;
    well.parent = root;

    // Crisp pitch-black inner pocket drop wall lining inside the leather hood (no z-fighting!)
    const dropWall = buildSweptProfileMesh(
      `cornerWellWall_${i}`,
      arcPts,
      1,
      [[0.000, bedY + 0.032], [0.000, bedY - 0.14]],
      scene,
      1.0,
      false,
      pCenter
    );
    dropWall.material = recessMat;
    dropWall.parent = root;

    // Woven hanging net tucked snugly underneath exact pocket center (1.825, 0.925)
    const netCup = MeshBuilder.CreateCylinder(`cornerNet_${i}`, { diameterTop: 0.104, diameterBottom: 0.074, height: 0.24, tessellation: 16 }, scene);
    netCup.position.set(sx * 1.825, bedY - 0.14, sz * 0.925);
    netCup.material = netMat;
    netCup.parent = root;
  }

  // Exact +Z middle pocket physics contour (90mm standard tournament throat!)
  const midArcBase: Array<[number, number]> = [
    [-0.0450, 0.9200],
    [-0.0410, 0.9720],
    [-0.0210, 0.9940],
    [0.0210, 0.9940],
    [0.0410, 0.9720],
    [0.0450, 0.9200],
  ];
  // Exact +Z middle hole floor polygon: inner straight edge sits strictly at z = +0.8971 (ZERO felt overhang!)
  const midWellBase: Array<[number, number]> = [
    [-0.0620, gz],
    [-0.0620, 0.9025],
    [-0.0450, 0.9200],
    [-0.0410, 0.9720],
    [-0.0210, 0.9940],
    [0.0210, 0.9940],
    [0.0410, 0.9720],
    [0.0450, 0.9200],
    [0.0620, 0.9025],
    [0.0620, gz],
  ];

  // Middle pockets mirrored across +Z and -Z
  for (const sz of [-1, 1]) {
    const arcPts: Array<[number, number]> = midArcBase.map(([x, z]) => [x, z * sz]);
    if (sz < 0) arcPts.reverse();

    const mCenter: [number, number] = [0, sz * 0.935];

    const fall = buildSweptProfileMesh(`midLeatherFall_${sz}`, arcPts, sz, leatherArchProfile, scene, 2.0, true, mCenter);
    fall.material = leatherMat;
    fall.parent = root;

    const collar = buildSweptProfileMesh(`midBrassCollar_${sz}`, arcPts, sz, brassArchProfile, scene, 1.5, true, mCenter);
    collar.material = brassMat;
    collar.parent = root;

    const wellPts: Array<[number, number]> = midWellBase.map(([x, z]) => [x, z * sz]);
    const well = buildFlatPolygonXZ(`midWell_${sz}`, wellPts, bedY - 0.002, scene);
    well.material = recessMat;
    well.parent = root;

    const dropWall = buildSweptProfileMesh(
      `midWellWall_${sz}`,
      arcPts,
      sz,
      [[0.000, bedY + 0.032], [0.000, bedY - 0.14]],
      scene,
      1.0,
      false,
      mCenter
    );
    dropWall.material = recessMat;
    dropWall.parent = root;

    const netCup = MeshBuilder.CreateCylinder(`midNet_${sz}`, { diameterTop: 0.080, diameterBottom: 0.060, height: 0.24, tessellation: 14 }, scene);
    netCup.position.set(0, bedY - 0.14, sz * 0.946);
    netCup.material = netMat;
    netCup.parent = root;
  }

  // ── 5. Sculpted Mahogany Apron, Carved Recessed Panels, Brass Plaque & Turned Legs ──
  const apronMat = new PBRMetallicRoughnessMaterial('ApronWoodMat', scene);
  apronMat.baseTexture = assets.woodDiffuse;
  apronMat.normalTexture = assets.woodNormal;
  apronMat.normalTexture.level = 0.36;
  apronMat.metallic = 0.04;
  apronMat.roughness = 0.28;
  apronMat.environmentTexture = assets.woodEnvCube;

  const apronDarkMat = new StandardMaterial('ApronInsetMat', scene);
  apronDarkMat.diffuseTexture = assets.woodDiffuse;
  apronDarkMat.diffuseColor = new Color3(0.58, 0.42, 0.34);
  apronDarkMat.specularColor = new Color3(0.22, 0.14, 0.08);
  apronDarkMat.specularPower = 26;

  const apron = MeshBuilder.CreateBox('tableApron', { width: 3.88, height: 0.25, depth: 2.08 }, scene);
  apron.position.set(0, bedY - 0.14, 0);
  apron.material = apronMat;
  apron.parent = root;

  // Lower stepped apron trim molding
  const lowerTrim = MeshBuilder.CreateBox('apronTrim', { width: 3.94, height: 0.034, depth: 2.14 }, scene);
  lowerTrim.position.set(0, bedY - 0.265, 0);
  lowerTrim.material = woodMat;
  lowerTrim.parent = root;

  // Decorative brass beading strip along lower skirt
  const skirtBead = MeshBuilder.CreateBox('skirtBead', { width: 3.95, height: 0.008, depth: 2.15 }, scene);
  skirtBead.position.set(0, bedY - 0.246, 0);
  skirtBead.material = brassMat;
  skirtBead.parent = root;

  // Carved inset side molding panels + antique brass rosettes along both long aprons
  for (const sz of [-1, 1]) {
    for (const px of [-1.18, 0, 1.18]) {
      const panel = MeshBuilder.CreateBox(`apronPanel_${sz}_${px}`, { width: 0.92, height: 0.145, depth: 0.016 }, scene);
      panel.position.set(px, bedY - 0.14, sz * 1.044);
      panel.material = apronDarkMat;
      panel.parent = root;
    }
    for (const bx of [-1.72, -0.60, 0.60, 1.72]) {
      const bolt = MeshBuilder.CreateCylinder(`bolt_${sz}_${bx}`, { diameter: 0.024, height: 0.010, tessellation: 14 }, scene);
      bolt.rotation.x = Math.PI / 2;
      bolt.position.set(bx, bedY - 0.14, sz * 1.046);
      bolt.material = brassMat;
      bolt.parent = root;
    }
  }

  // Engraved brass Tiger Club nameplate plaques on baulk & top short aprons
  const plaqueMat = new StandardMaterial('PlaqueMat', scene);
  plaqueMat.diffuseTexture = assets.plaqueTex;
  plaqueMat.specularColor = new Color3(0.9, 0.75, 0.42);
  plaqueMat.specularPower = 60;
  for (const sx of [-1, 1]) {
    const plaque = MeshBuilder.CreatePlane(`plaque_${sx}`, { width: 0.34, height: 0.085, sideOrientation: Mesh.DOUBLESIDE }, scene);
    plaque.position.set(sx * 1.948, bedY - 0.14, 0);
    plaque.rotation.y = sx > 0 ? Math.PI / 2 : -Math.PI / 2;
    plaque.material = plaqueMat;
    plaque.parent = root;
  }

  // Under-table dark floor liner
  const bot = MeshBuilder.CreateBox('TableBot', { width: 3.92, height: 0.02, depth: 2.12 }, scene);
  bot.position.set(0, 0.59, 0);
  bot.material = recessMat;
  bot.parent = root;

  // 8 Victorian fluted/turned mahogany legs with glossy woodEnvCube reflection & brass leveling cups
  const legMat = new PBRMetallicRoughnessMaterial('LegWoodMat', scene);
  legMat.baseTexture = assets.woodDiffuse;
  legMat.metallic = 0.06;
  legMat.roughness = 0.25;
  legMat.environmentTexture = assets.woodEnvCube;
  const legProfile = [
    new Vector3(0.056, 0.00, 0),
    new Vector3(0.068, 0.02, 0),
    new Vector3(0.078, 0.07, 0),
    new Vector3(0.060, 0.12, 0),
    new Vector3(0.095, 0.22, 0),
    new Vector3(0.112, 0.36, 0),
    new Vector3(0.098, 0.48, 0),
    new Vector3(0.082, 0.53, 0),
    new Vector3(0.116, 0.59, 0),
    new Vector3(0.116, 0.63, 0),
  ];
  const legPositions: Array<[number, number]> = [
    [-1.76, -0.86], [-1.76, 0.86],
    [-0.58, -0.86], [-0.58, 0.86],
    [0.58, -0.86], [0.58, 0.86],
    [1.76, -0.86], [1.76, 0.86],
  ];
  for (let i = 0; i < legPositions.length; i++) {
    const [lx, lz] = legPositions[i];
    const leg = MeshBuilder.CreateLathe(`leg_${i}`, { shape: legProfile, tessellation: 24 }, scene);
    leg.position.set(lx, 0, lz);
    leg.material = legMat;
    leg.parent = root;

    const brassFoot = MeshBuilder.CreateCylinder(`legFoot_${i}`, { diameterTop: 0.132, diameterBottom: 0.146, height: 0.032, tessellation: 20 }, scene);
    brassFoot.position.set(lx, 0.016, lz);
    brassFoot.material = brassMat;
    brassFoot.parent = root;
  }

  // ── 6. Trapezoidal Tournament Snooker Light Canopy (MainLight @ y=1.8326) ──
  const canopyMat = new PBRMetallicRoughnessMaterial('CanopyShadeMat', scene);
  canopyMat.baseColor = new Color3(0.036, 0.088, 0.048);
  canopyMat.metallic = 0.62;
  canopyMat.roughness = 0.24;
  canopyMat.environmentTexture = assets.woodEnvCube;

  const diffuserMat = new StandardMaterial('CanopyDiffuserMat', scene);
  diffuserMat.diffuseColor = Color3.White();
  diffuserMat.emissiveColor = new Color3(1.0, 0.94, 0.80);
  diffuserMat.disableLighting = true;

  // Classic angled canopy skirt
  const canopyPath: Array<[number, number]> = [
    [-1.16, -0.26], [1.16, -0.26], [1.16, 0.26], [-1.16, 0.26], [-1.16, -0.26],
  ];
  const canopyProfile: Array<[number, number]> = [
    [-0.14, 1.94],
    [-0.10, 1.92],
    [0.02, 1.79],
    [0.04, 1.785],
    [0.00, 1.785],
    [-0.08, 1.88],
  ];
  const canopySkirt = buildSweptProfileMesh('MainLight', canopyPath, 1, canopyProfile, scene, 1.0);
  canopySkirt.material = canopyMat;
  canopySkirt.parent = root;

  // Burnished brass rim trim framing the bottom lip of the canopy hood
  const rimProfile: Array<[number, number]> = [
    [0.032, 1.782],
    [0.048, 1.782],
    [0.048, 1.802],
    [0.032, 1.802],
  ];
  const canopyRim = buildSweptProfileMesh('MainLightRim', canopyPath, 1, rimProfile, scene, 1.0);
  canopyRim.material = brassMat;
  canopyRim.parent = root;

  const canopyTop = MeshBuilder.CreateBox('MainLightTop', { width: 2.08, height: 0.04, depth: 0.30 }, scene);
  canopyTop.position.set(0, 1.93, 0);
  canopyTop.material = canopyMat;
  canopyTop.parent = root;

  // Twin recessed louver diffuser strips with center brass divider (kills flat white box look!)
  for (const dz of [-0.115, 0.115]) {
    const tube = MeshBuilder.CreatePlane(`MainLightTube_${dz}`, { width: 2.22, height: 0.19, sideOrientation: Mesh.DOUBLESIDE }, scene);
    tube.rotation.x = Math.PI / 2;
    tube.position.set(0, 1.798, dz);
    tube.material = diffuserMat;
    tube.parent = root;
  }
  const baffleMid = MeshBuilder.CreateBox('MainLightBaffle', { width: 2.24, height: 0.022, depth: 0.026 }, scene);
  baffleMid.position.set(0, 1.795, 0);
  baffleMid.material = canopyMat;
  baffleMid.parent = root;

  for (const sx of [-0.88, 0.88]) {
    const rod = MeshBuilder.CreateCylinder(`canopyRod_${sx}`, { diameter: 0.015, height: 0.96, tessellation: 10 }, scene);
    rod.position.set(sx, 2.40, 0);
    rod.material = brassMat;
    rod.parent = root;
    const cap = MeshBuilder.CreateCylinder(`canopyCap_${sx}`, { diameter: 0.072, height: 0.032, tessellation: 14 }, scene);
    cap.position.set(sx, 2.83, 0);
    cap.material = brassMat;
    cap.parent = root;
  }

  // ── 7. Moody Tiger Club Snooker Lounge Room ──
  const floorMat = new StandardMaterial('GroundMat', scene);
  floorMat.diffuseTexture = assets.floorTex;
  floorMat.specularColor = new Color3(0.025, 0.020, 0.016);
  const floor = MeshBuilder.CreateGround('Ground', { width: 14, height: 15 }, scene);
  floor.position.set(0.4, 0, 1.2);
  floor.material = floorMat;
  floor.parent = root;

  const wallMat = new StandardMaterial('RoomWallMat', scene);
  wallMat.diffuseTexture = assets.wallPlasterTex;
  assets.wallPlasterTex.uScale = 3.5;
  wallMat.specularColor = new Color3(0.02, 0.015, 0.01);
  wallMat.emissiveColor = new Color3(0.052, 0.034, 0.020);

  const dadoMat = new StandardMaterial('DadoWoodMat', scene);
  dadoMat.diffuseTexture = assets.wallPanelTex;
  dadoMat.specularColor = new Color3(0.12, 0.08, 0.05);
  dadoMat.specularPower = 24;
  dadoMat.emissiveColor = new Color3(0.032, 0.019, 0.010);
  assets.wallPanelTex.uScale = 6;

  const trimWoodMat = new StandardMaterial('RoomTrimWoodMat', scene);
  trimWoodMat.diffuseColor = new Color3(0.14, 0.075, 0.038);
  trimWoodMat.specularColor = new Color3(0.12, 0.08, 0.05);

  const ceilMat = new StandardMaterial('CeilMat', scene);
  ceilMat.diffuseColor = new Color3(0.065, 0.046, 0.032);
  ceilMat.specularColor = Color3.Black();

  const roomW = 13.4, roomH = 2.85, roomD = 15.0;
  const cx = 0.4, cz = 1.2;

  const ceiling = MeshBuilder.CreatePlane('Ceiling', { width: roomW, height: roomD, sideOrientation: Mesh.DOUBLESIDE }, scene);
  ceiling.rotation.x = -Math.PI / 2;
  ceiling.position.set(cx, roomH, cz);
  ceiling.material = ceilMat;
  ceiling.parent = root;

  // Timber ceiling beams + crown molding for architectural depth
  for (const bx of [-3.4, 0.4, 4.2]) {
    const beam = MeshBuilder.CreateBox(`ceilBeam_${bx}`, { width: 0.24, height: 0.14, depth: roomD }, scene);
    beam.position.set(bx, roomH - 0.07, cz);
    beam.material = trimWoodMat;
    beam.parent = root;
  }

  const walls: Array<[string, number, number, number, number, number, StandardMaterial]> = [
    ['WallNorth', roomW, roomH, cx, cz + roomD / 2, Math.PI, wallMat],
    ['WallSouth', roomW, roomH, cx, cz - roomD / 2, 0, wallMat],
    ['WallEast', roomD, roomH, cx + roomW / 2, cz, Math.PI / 2, wallMat],
    ['WallWest', roomD, roomH, cx - roomW / 2, cz, -Math.PI / 2, wallMat],
  ];
  for (const [name, w, h, x, z, ry, mat] of walls) {
    const m = MeshBuilder.CreatePlane(name, { width: w, height: h, sideOrientation: Mesh.DOUBLESIDE }, scene);
    m.position.set(x, h / 2, z);
    m.rotation.y = ry;
    m.material = mat;
    m.parent = root;
  }

  for (const sz of [-1, 1]) {
    const d = MeshBuilder.CreateBox(`dadoZ_${sz}`, { width: roomW, height: 0.98, depth: 0.08 }, scene);
    d.position.set(cx, 0.49, cz + sz * (roomD / 2 - 0.05));
    d.material = dadoMat;
    d.parent = root;
    const crown = MeshBuilder.CreateBox(`crownZ_${sz}`, { width: roomW, height: 0.10, depth: 0.12 }, scene);
    crown.position.set(cx, roomH - 0.05, cz + sz * (roomD / 2 - 0.06));
    crown.material = trimWoodMat;
    crown.parent = root;
  }
  for (const sx of [-1, 1]) {
    const d = MeshBuilder.CreateBox(`dadoX_${sx}`, { width: 0.08, height: 0.98, depth: roomD }, scene);
    d.position.set(cx + sx * (roomW / 2 - 0.05), 0.49, cz);
    d.material = dadoMat;
    d.parent = root;
    const crown = MeshBuilder.CreateBox(`crownX_${sx}`, { width: 0.12, height: 0.10, depth: roomD }, scene);
    crown.position.set(cx + sx * (roomW / 2 - 0.06), roomH - 0.05, cz);
    crown.material = trimWoodMat;
    crown.parent = root;
  }

  // Structural column pillar with dark wood wainscot collar & crown ring (no harsh white blowout!)
  const pillarMat = new StandardMaterial('PillarMat', scene);
  pillarMat.diffuseTexture = assets.wallPlasterTex;
  pillarMat.specularColor = new Color3(0.02, 0.015, 0.01);
  const pillar = MeshBuilder.CreateBox('Pillar1', { width: 0.68, height: roomH, depth: 0.68 }, scene);
  pillar.position.set(0.4, roomH / 2, 5.6);
  pillar.material = pillarMat;
  pillar.parent = root;
  const pillarBase = MeshBuilder.CreateBox('PillarBase', { width: 0.74, height: 0.98, depth: 0.74 }, scene);
  pillarBase.position.set(0.4, 0.49, 5.6);
  pillarBase.material = dadoMat;
  pillarBase.parent = root;
  const pillarCap = MeshBuilder.CreateBox('PillarCap', { width: 0.76, height: 0.12, depth: 0.76 }, scene);
  pillarCap.position.set(0.4, roomH - 0.06, 5.6);
  pillarCap.material = trimWoodMat;
  pillarCap.parent = root;

  // Recessed dusk venetian blinds window with dark oak frame & deep sill
  const winMat = new StandardMaterial('WindowMat', scene);
  winMat.diffuseTexture = assets.blindsTex;
  winMat.emissiveTexture = assets.blindsTex;
  winMat.emissiveColor = new Color3(0.46, 0.52, 0.58);
  winMat.disableLighting = true;
  const winX = cx + roomW / 2 - 0.06;
  const win = MeshBuilder.CreatePlane('WindowBlinds', { width: 1.9, height: 1.35, sideOrientation: Mesh.DOUBLESIDE }, scene);
  win.position.set(winX, 1.62, 2.2);
  win.rotation.y = Math.PI / 2;
  win.material = winMat;
  win.parent = root;
  const sill = MeshBuilder.CreateBox('WindowSill', { width: 0.16, height: 0.055, depth: 2.08 }, scene);
  sill.position.set(winX - 0.04, 0.94, 2.2);
  sill.material = trimWoodMat;
  sill.parent = root;
  const topFrame = MeshBuilder.CreateBox('WindowTop', { width: 0.12, height: 0.08, depth: 2.04 }, scene);
  topFrame.position.set(winX - 0.03, 2.31, 2.2);
  topFrame.material = trimWoodMat;
  topFrame.parent = root;
  for (const dz of [-0.99, 0.99]) {
    const side = MeshBuilder.CreateBox(`WindowSide_${dz}`, { width: 0.12, height: 1.40, depth: 0.08 }, scene);
    side.position.set(winX - 0.03, 1.62, 2.2 + dz);
    side.material = trimWoodMat;
    side.parent = root;
  }

  // Framed Tiger Club artwork + wooden roller scoreboard
  const artMat = new StandardMaterial('ClubArtMat', scene);
  artMat.diffuseTexture = assets.posterTex;
  artMat.emissiveTexture = assets.posterTex;
  artMat.emissiveColor = new Color3(0.28, 0.22, 0.16);
  artMat.disableLighting = true;
  const art = MeshBuilder.CreatePlane('ClubArt', { width: 1.3, height: 0.96, sideOrientation: Mesh.DOUBLESIDE }, scene);
  art.position.set(winX, 1.72, -1.6);
  art.rotation.y = Math.PI / 2;
  art.material = artMat;
  art.parent = root;

  const scoreMat = new StandardMaterial('ScoreboardMat', scene);
  scoreMat.diffuseTexture = assets.scoreboardTex;
  scoreMat.emissiveTexture = assets.scoreboardTex;
  scoreMat.emissiveColor = new Color3(0.18, 0.14, 0.10);
  scoreMat.disableLighting = true;
  // Mount scoreboard on the South wall right beside dartboards so it never sits behind the Home menu title!
  const sb = MeshBuilder.CreateBox('WallScoreboard', { width: 1.12, height: 0.56, depth: 0.06 }, scene);
  sb.position.set(0, 1.72, cz - roomD / 2 + 0.09);
  sb.material = trimWoodMat;
  sb.parent = root;
  const sbFace = MeshBuilder.CreatePlane('WallScoreboardFace', { width: 1.04, height: 0.48, sideOrientation: Mesh.DOUBLESIDE }, scene);
  sbFace.position.set(0, 1.72, cz - roomD / 2 + 0.125);
  sbFace.rotation.y = Math.PI;
  sbFace.material = scoreMat;
  sbFace.parent = root;

  // Dual framed dartboards with dark walnut cabinets & warm downward amber glow cones!
  const glowMat = new StandardMaterial('SconceGlowMat', scene);
  glowMat.diffuseTexture = assets.sconceGlowTex;
  glowMat.emissiveTexture = assets.sconceGlowTex;
  glowMat.emissiveColor = new Color3(0.95, 0.65, 0.30);
  glowMat.opacityTexture = assets.sconceGlowTex;
  glowMat.useAlphaFromDiffuseTexture = true;
  glowMat.disableLighting = true;
  glowMat.zOffset = -2;

  const dartMat = new StandardMaterial('DartboardMat', scene);
  dartMat.diffuseTexture = assets.dartboardTex;
  dartMat.emissiveTexture = assets.dartboardTex;
  dartMat.emissiveColor = new Color3(0.42, 0.30, 0.18);
  dartMat.disableLighting = true;
  for (const dx of [-1.4, 1.4]) {
    const gz = cz - roomD / 2 + 0.07;
    const wash = MeshBuilder.CreatePlane(`dartWash_${dx}`, { width: 1.4, height: 1.8, sideOrientation: Mesh.DOUBLESIDE }, scene);
    wash.position.set(dx, 1.68, gz);
    wash.rotation.y = Math.PI;
    wash.material = glowMat;
    wash.parent = root;
    const cab = MeshBuilder.CreateBox(`dartCab_${dx}`, { width: 0.80, height: 0.82, depth: 0.06 }, scene);
    cab.position.set(dx, 1.68, gz + 0.02);
    cab.material = trimWoodMat;
    cab.parent = root;
    const db = MeshBuilder.CreateDisc(`dartboard_${dx}`, { radius: 0.34, tessellation: 28, sideOrientation: Mesh.DOUBLESIDE }, scene);
    db.position.set(dx, 1.68, gz + 0.056);
    db.rotation.y = Math.PI;
    db.material = dartMat;
    db.parent = root;
  }

  // Wall-mounted wooden cue rack with 4 resting cues on East/South wall
  const rackX = cx - roomW / 2 + 0.12;
  for (const ry of [1.10, 2.02]) {
    const bar = MeshBuilder.CreateBox(`cueRack_${ry}`, { width: 0.08, height: 0.05, depth: 0.92 }, scene);
    bar.position.set(rackX, ry, -1.6);
    bar.material = trimWoodMat;
    bar.parent = root;
  }
  const spareCueMat = new StandardMaterial('SpareCueMat', scene);
  spareCueMat.diffuseTexture = assets.stickColor;
  spareCueMat.specularColor = new Color3(0.45, 0.38, 0.28);
  for (let i = 0; i < 4; i++) {
    const sc = MeshBuilder.CreateCylinder(`rackCue_${i}`, { diameterTop: 0.011, diameterBottom: 0.028, height: 1.44, tessellation: 10 }, scene);
    sc.position.set(rackX + 0.02, 1.62, -1.9 + i * 0.20);
    sc.material = spareCueMat;
    sc.parent = root;
  }

  // Sculpted 3D brass-and-glass wall sconces + soft amber wall light cones!
  const sconceGlassMat = new StandardMaterial('SconceMat', scene);
  sconceGlassMat.emissiveColor = new Color3(1.0, 0.78, 0.44);
  sconceGlassMat.disableLighting = true;
  const sconceDefs: Array<[number, number, number, number]> = [
    [cx + roomW / 2 - 0.10, 1.72, -3.4, Math.PI / 2],
    [cx + roomW / 2 - 0.10, 1.72, 4.8, Math.PI / 2],
    [cx - roomW / 2 + 0.10, 1.72, -0.4, -Math.PI / 2],
    [cx - roomW / 2 + 0.10, 1.72, 4.4, -Math.PI / 2],
    [-3.2, 1.72, cz - roomD / 2 + 0.10, Math.PI],
    [3.8, 1.72, cz - roomD / 2 + 0.10, Math.PI],
  ];
  for (let i = 0; i < sconceDefs.length; i++) {
    const [sx, sy, sz, ry] = sconceDefs[i];
    const shade = MeshBuilder.CreateCylinder(`sconceGlass_${i}`, { diameterTop: 0.12, diameterBottom: 0.08, height: 0.24, tessellation: 14 }, scene);
    shade.position.set(sx, sy, sz);
    shade.material = sconceGlassMat;
    shade.parent = root;
    const plate = MeshBuilder.CreateCylinder(`sconcePlate_${i}`, { diameter: 0.15, height: 0.03, tessellation: 14 }, scene);
    plate.position.set(sx, sy - 0.12, sz);
    plate.material = brassMat;
    plate.parent = root;
    // Soft amber wall wash glow cone directly behind sconce
    const wx = sx + Math.sin(ry) * -0.025;
    const wz = sz + Math.cos(ry) * -0.025;
    const wash = MeshBuilder.CreatePlane(`sconceWash_${i}`, { width: 1.55, height: 1.65, sideOrientation: Mesh.DOUBLESIDE }, scene);
    wash.position.set(wx, sy, wz);
    wash.rotation.y = ry;
    wash.material = glowMat;
    wash.parent = root;
  }

  // Recessed ceiling gimbal downlights with dark bezel rings
  const bezelMat = new StandardMaterial('DownlightBezelMat', scene);
  bezelMat.diffuseColor = new Color3(0.08, 0.06, 0.05);
  for (let ix = -1; ix <= 1; ix++) {
    for (let iz = -1; iz <= 1; iz++) {
      if (ix === 0 && iz === 0) continue;
      const bez = MeshBuilder.CreateCylinder(`dlBez_${ix}_${iz}`, { diameter: 0.16, height: 0.022, tessellation: 16 }, scene);
      bez.position.set(ix * 2.1, roomH - 0.011, iz * 2.2);
      bez.material = bezelMat;
      bez.parent = root;
      const dl = MeshBuilder.CreateDisc(`dl_${ix}_${iz}`, { radius: 0.056, tessellation: 14, sideOrientation: Mesh.DOUBLESIDE }, scene);
      dl.position.set(ix * 2.1, roomH - 0.024, iz * 2.2);
      dl.rotation.x = Math.PI / 2;
      dl.material = sconceGlassMat;
      dl.parent = root;
    }
  }

  // ── 8. High-Detail Procedural Cue Sticks ──
  const cueStick = buildCueStickMesh('StickAlpha', scene, assets, false);
  const opponentStick = buildCueStickMesh('OpponentStick', scene, assets, true);
  opponentStick.setEnabled(false);

  return { tableBed, root, cueStick, opponentStick };
}

function buildCueStickMesh(
  name: string,
  scene: Scene,
  assets: ProceduralAssets,
  isOpponent: boolean
): Mesh {
  const len = STICK_SPECS.len;
  const tipR = STICK_SPECS.tipRadius;
  const buttR = STICK_SPECS.buttRadius;
  const segs = 28;
  const rings = 3; // adds slight domed leather tip profile!

  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const ringData: Array<[number, number, number]> = [
    [-len, buttR, 0],
    [-0.008, tipR * 1.04, 0.992],
    [0.000, tipR * 0.85, 1.0],
  ];
  for (let r = 0; r < rings; r++) {
    const [x, radius, u] = ringData[r];
    for (let s = 0; s <= segs; s++) {
      const a = (s / segs) * Math.PI * 2;
      const cy = Math.cos(a), cz = Math.sin(a);
      positions.push(x, cy * radius, cz * radius);
      normals.push(r === rings - 1 ? 0.35 : 0.01, cy, cz);
      uvs.push(u, s / segs);
    }
  }
  const stride = segs + 1;
  for (let r = 0; r < rings - 1; r++) {
    for (let s = 0; s < segs; s++) {
      const a = r * stride + s;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  const mesh = new Mesh(name, scene);
  const vd = new VertexData();
  vd.positions = positions;
  vd.normals = normals;
  vd.uvs = uvs;
  vd.indices = indices;
  vd.applyToMesh(mesh);

  const mat = new StandardMaterial(`${name}Mat`, scene);
  mat.diffuseTexture = assets.stickColor;
  mat.specularTexture = assets.stickGloss;
  mat.specularColor = new Color3(0.58, 0.50, 0.36);
  mat.specularPower = 72;
  mat.emissiveColor = isOpponent ? new Color3(0.06, 0.14, 0.20) : new Color3(0.06, 0.045, 0.03);
  mat.backFaceCulling = false;
  if (isOpponent) mat.alpha = 0.78;
  mesh.material = mat;
  mesh.isPickable = false;
  // Prevent near-plane/bounding-sphere frustum culling from hiding cue stick on any GPU/browser!
  mesh.alwaysSelectAsActiveMesh = true;
  return mesh;
}
