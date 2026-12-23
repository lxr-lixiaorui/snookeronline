import {
  DynamicTexture,
  Engine,
  RawCubeTexture,
  Texture,
  type Scene,
} from '@babylonjs/core';
import { D_AREA, PLAY_AREA } from '../shared/constants.js';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Smooth 2D value noise for organic wood grain & cloth nap (no harsh stripes!). */
function makeNoise2D(seed: number, gridW: number, gridH: number): (u: number, v: number) => number {
  const rng = mulberry32(seed);
  const g = new Float32Array(gridW * gridH);
  for (let i = 0; i < g.length; i++) g[i] = rng();
  const sample = (x: number, y: number) => {
    const xi = ((Math.floor(x) % gridW) + gridW) % gridW;
    const yi = ((Math.floor(y) % gridH) + gridH) % gridH;
    const x1 = (xi + 1) % gridW;
    const y1 = (yi + 1) % gridH;
    const fx = x - Math.floor(x);
    const fy = y - Math.floor(y);
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const n00 = g[yi * gridW + xi];
    const n10 = g[yi * gridW + x1];
    const n01 = g[y1 * gridW + xi];
    const n11 = g[y1 * gridW + x1];
    return (n00 + (n10 - n00) * sx) + ((n01 + (n11 - n01) * sx) - (n00 + (n10 - n00) * sx)) * sy;
  };
  return (u: number, v: number) =>
    sample(u * gridW, v * gridH) * 0.55 +
    sample(u * gridW * 2.1, v * gridH * 2.1) * 0.30 +
    sample(u * gridW * 4.3, v * gridH * 4.3) * 0.15;
}

export const TABLE_UI_FRAMES = {
  shadow: { x: 43, y: 307, w: 162, h: 162, headH: 0 },
  gs1: { x: 286, y: 14, w: 208, h: 208, headH: 0 },
  gs2: { x: 148, y: 12, w: 125, h: 176, headH: 30 },
  gs3: { x: 12, y: 12, w: 125, h: 176, headH: 30 },
  powerTrack: { x: 12, y: 200, w: 16, h: 40, headH: 0 },
  respot0: { x: 221, y: 244, w: 166, h: 166, headH: 0 },
  respot1: { x: 383, y: 383, w: 120, h: 120, headH: 0 },
} as const;

export type TableUIFrameKey = keyof typeof TABLE_UI_FRAMES;

export function getAtlasUVs(key: TableUIFrameKey, flipY = true): [number, number, number, number] {
  const f = TABLE_UI_FRAMES[key];
  const s = 512;
  const u0 = f.x / s;
  const u1 = (f.x + f.w) / s;
  if (flipY) {
    return [u0, (s - (f.y + f.h)) / s, u1, (s - f.y) / s];
  }
  return [u0, f.y / s, u1, (f.y + f.h) / s];
}

export interface ProceduralAssets {
  carpetDiffuseBase: DynamicTexture;
  carpetNormal: DynamicTexture;
  carpetOverlay: DynamicTexture;
  carpetLightmap: DynamicTexture;
  woodDiffuse: DynamicTexture;
  woodNormal: DynamicTexture;
  woodRoughness: DynamicTexture;
  wallPanelTex: DynamicTexture;
  leatherBump: DynamicTexture;
  leatherDiffuse: DynamicTexture;
  stickColor: DynamicTexture;
  stickGloss: DynamicTexture;
  tableUI: DynamicTexture;
  tableMask: DynamicTexture;
  floorTex: DynamicTexture;
  roomEnvCube: RawCubeTexture;
  woodEnvCube: RawCubeTexture;
  wallPlasterTex: DynamicTexture;
  sconceGlowTex: DynamicTexture;
  netTex: DynamicTexture;
  scoreboardTex: DynamicTexture;
  plaqueTex: DynamicTexture;
  dartboardTex: DynamicTexture;
  blindsTex: DynamicTexture;
  ballShadowTex: DynamicTexture;
  posterTex: DynamicTexture;
}

export function createAllProceduralAssets(scene: Scene): ProceduralAssets {
  const { color: stickColor, gloss: stickGloss } = createCueStickTextures(scene);
  return {
    carpetDiffuseBase: createCarpetBaseTexture(scene),
    carpetNormal: createCarpetNormalTexture(scene),
    carpetOverlay: createCarpetOverlayTexture(scene),
    carpetLightmap: createCarpetLightmapTexture(scene),
    woodDiffuse: createWoodDiffuseTexture(scene),
    woodNormal: createWoodNormalTexture(scene),
    woodRoughness: createWoodRoughnessTexture(scene),
    wallPanelTex: createWallPanelTexture(scene),
    leatherBump: createLeatherBumpTexture(scene),
    leatherDiffuse: createLeatherDiffuseTexture(scene),
    stickColor,
    stickGloss,
    tableUI: createTableUITexture(scene),
    tableMask: createTableMaskTexture(scene),
    floorTex: createFloorCarpetTexture(scene),
    roomEnvCube: createClubRoomEnvCube(scene, true),
    woodEnvCube: createClubRoomEnvCube(scene, false),
    wallPlasterTex: createWallPlasterTexture(scene),
    sconceGlowTex: createSconceGlowTexture(scene),
    netTex: createPocketNetTexture(scene),
    scoreboardTex: createScoreboardTexture(scene),
    plaqueTex: createBrassPlaqueTexture(scene),
    dartboardTex: createDartboardTexture(scene),
    blindsTex: createBlindsWindowTexture(scene),
    ballShadowTex: createBallShadowTexture(scene),
    posterTex: createClubArtTexture(scene),
  };
}

function createCarpetBaseTexture(scene: Scene): DynamicTexture {
  const size = 512;
  const tex = new DynamicTexture('carpetBase', size, scene, true);
  const ctx = tex.getContext() as CanvasRenderingContext2D;
  const img = ctx.createImageData(size, size);
  const rng = mulberry32(1337);
  const nBroad = makeNoise2D(101, 10, 10);
  const nFine = makeNoise2D(709, 32, 32);
  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const i = (y * size + x) * 4;
      // Rich Strachan #6811 tournament worsted nap: directional brushed wool pile + micro weave
      const twill = ((x + y * 2) % 3 === 0 ? 11 : -7);
      const streak = Math.sin((y / size) * Math.PI * 192 + nBroad(u * 3, v) * 5.0) * 6;
      const mottle = (nBroad(u * 2, v * 2) - 0.5) * 26 + (nFine(u * 4, v * 4) - 0.5) * 28;
      const grain = (rng() - 0.5) * 34;
      const base = Math.max(132, Math.min(250, 204 + twill + streak + mottle + grain));
      img.data[i] = Math.max(120, Math.round(base * 0.96));
      img.data[i + 1] = Math.min(255, Math.round(base * 1.04));
      img.data[i + 2] = Math.max(115, Math.round(base * 0.92));
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  tex.update(true);
  tex.anisotropicFilteringLevel = 16;
  tex.wrapU = Texture.WRAP_ADDRESSMODE;
  tex.wrapV = Texture.WRAP_ADDRESSMODE;
  return tex;
}

function createCarpetNormalTexture(scene: Scene): DynamicTexture {
  const size = 512;
  const tex = new DynamicTexture('carpetNormal', size, scene, true);
  const ctx = tex.getContext() as CanvasRenderingContext2D;
  const img = ctx.createImageData(size, size);
  const rng = mulberry32(4242);
  const h = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      h[y * size + x] =
        rng() * 0.72 +
        (((x + y) & 1) ? 0.30 : 0) +
        (((x * 2 + y) % 3 === 0) ? 0.14 : 0) +
        Math.sin((x / size) * Math.PI * 160) * 0.12 +
        Math.cos((y / size) * Math.PI * 128) * 0.08;
    }
  }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const hL = h[y * size + ((x - 1 + size) % size)];
      const hR = h[y * size + ((x + 1) % size)];
      const hD = h[((y - 1 + size) % size) * size + x];
      const hU = h[((y + 1) % size) * size + x];
      const nx = (hL - hR) * 2.35;
      const ny = (hD - hU) * 2.35;
      const nz = 1.0;
      const inv = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
      const i = (y * size + x) * 4;
      img.data[i] = Math.round((nx * inv * 0.5 + 0.5) * 255);
      img.data[i + 1] = Math.round((ny * inv * 0.5 + 0.5) * 255);
      img.data[i + 2] = Math.round((nz * inv * 0.5 + 0.5) * 255);
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  tex.update(true);
  tex.anisotropicFilteringLevel = 16;
  tex.wrapU = Texture.WRAP_ADDRESSMODE;
  tex.wrapV = Texture.WRAP_ADDRESSMODE;
  return tex;
}

/** Razor-sharp 2048x1024 tournament baulk line, D semicircle, and spot markings. */
function createCarpetOverlayTexture(scene: Scene): DynamicTexture {
  const W = 2048;
  const H = 1024;
  const tex = new DynamicTexture('carpetOverlay', { width: W, height: H }, scene, true);
  const ctx = tex.getContext() as CanvasRenderingContext2D;
  ctx.clearRect(0, 0, W, H);

  const toU = (wx: number) => ((wx + 1.797) / (2 * 1.797)) * W;
  const toV = (wz: number) => ((wz + 0.897) / (2 * 0.897)) * H;
  const scaleX = W / (2 * 1.797);
  const scaleZ = H / (2 * 0.897);

  // Subtle authentic chalked tailor's baulk line (no glowing vector starkness!)
  ctx.strokeStyle = 'rgba(214, 224, 210, 0.58)';
  ctx.lineWidth = 2.8;
  ctx.beginPath();
  ctx.moveTo(toU(D_AREA.cx), toV(-0.897));
  ctx.lineTo(toU(D_AREA.cx), toV(0.897));
  ctx.stroke();

  // Crisp D semicircle (bulges toward -X)
  ctx.beginPath();
  ctx.ellipse(
    toU(D_AREA.cx),
    toV(D_AREA.cz),
    D_AREA.radius * scaleX,
    D_AREA.radius * scaleZ,
    0,
    Math.PI * 0.5,
    Math.PI * 1.5
  );
  ctx.stroke();

  // Subtle black outer ring + crisp ivory spot dot for Y, G, Br, Bl, P, Bk
  const spots: Array<[number, number]> = [
    [-1.04, -0.29],
    [-1.04, 0.29],
    [-1.04, 0],
    [0, 0],
    [0.86, 0],
    [1.42, 0],
  ];
  for (const [sx, sz] of spots) {
    ctx.fillStyle = 'rgba(10, 22, 12, 0.65)';
    ctx.beginPath();
    ctx.arc(toU(sx), toV(sz), 7.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(232, 238, 230, 0.9)';
    ctx.beginPath();
    ctx.arc(toU(sx), toV(sz), 4.6, 0, Math.PI * 2);
    ctx.fill();
  }

  tex.hasAlpha = true;
  tex.update(true);
  tex.anisotropicFilteringLevel = 8;
  tex.wrapU = Texture.CLAMP_ADDRESSMODE;
  tex.wrapV = Texture.CLAMP_ADDRESSMODE;
  return tex;
}

/** Packed RGB lightmap with cushion undercut AO & 6 realistic pocket-mouth shadow wells. */
function createCarpetLightmapTexture(scene: Scene): DynamicTexture {
  const W = 512;
  const H = 256;
  const tex = new DynamicTexture('carpetLightmap', { width: W, height: H }, scene, true);
  const ctx = tex.getContext() as CanvasRenderingContext2D;
  const img = ctx.createImageData(W, H);

  const pockets: Array<[number, number, number]> = [
    [-1.80, -0.90, 0.14],
    [-1.80, 0.90, 0.14],
    [0, -0.92, 0.13],
    [0, 0.92, 0.13],
    [1.80, -0.90, 0.14],
    [1.80, 0.90, 0.14],
  ];

  for (let y = 0; y < H; y++) {
    const v = y / (H - 1);
    const wz = (v - 0.5) * 2 * 0.897;
    const edgeZ = Math.min(v, 1 - v);
    for (let x = 0; x < W; x++) {
      const u = x / (W - 1);
      const wx = (u - 0.5) * 2 * 1.797;
      const edgeX = Math.min(u, 1 - u);

      // Deep cushion nose undercut contact shadow hugging all 4 rails
      const railDist = Math.min(edgeX * 1.95, edgeZ);
      let railAO = Math.min(1, 0.14 + Math.pow(Math.min(1, railDist / 0.085), 0.65) * 0.86);

      // Deep dark AO wells dipping into the 6 pocket jaws
      for (const [px, pz, pr] of pockets) {
        const d = Math.hypot(wx - px, wz - pz);
        if (d < pr * 1.15) {
          const pao = 0.08 + 0.92 * Math.pow(d / (pr * 1.15), 1.35);
          if (pao < railAO) railAO = pao;
        }
      }

      // Dramatic elliptical canopy spotlight pool across playing bed
      const poolDist = Math.hypot(wx * 0.48, wz * 0.86);
      const centerGlow = Math.max(0.10, Math.exp(-poolDist * poolDist * 1.35));
      const specMask = Math.max(0, Math.min(1, 1 - railDist / 0.055));

      const i = (y * W + x) * 4;
      img.data[i] = Math.round(specMask * 255);
      img.data[i + 1] = Math.round(railAO * (0.44 + 0.56 * centerGlow) * 255);
      img.data[i + 2] = Math.round(centerGlow * 0.12 * 255);
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  tex.update(true);
  tex.wrapU = Texture.CLAMP_ADDRESSMODE;
  tex.wrapV = Texture.CLAMP_ADDRESSMODE;
  return tex;
}

/** Silky organic burled English mahogany / rosewood texture with fine pores. */
function createWoodDiffuseTexture(scene: Scene): DynamicTexture {
  const W = 512;
  const H = 512;
  const tex = new DynamicTexture('woodDiffuse', { width: W, height: H }, scene, true);
  const ctx = tex.getContext() as CanvasRenderingContext2D;
  const img = ctx.createImageData(W, H);
  const n1 = makeNoise2D(9911, 6, 20);
  const n2 = makeNoise2D(4422, 14, 42);
  const n3 = makeNoise2D(1777, 28, 6);
  const rng = mulberry32(5511);

  for (let y = 0; y < H; y++) {
    const v = y / H;
    for (let x = 0; x < W; x++) {
      const u = x / W;
      const flow = n1(u, v) * 0.58 + n2(u, v * 0.5) * 0.30 + n3(u, v * 2.0) * 0.12;
      const grain = Math.sin((v * 6.5 + flow * 2.8) * Math.PI * 2) * 0.5 + 0.5;
      const streak = Math.pow(grain, 1.45);
      const pore = (rng() - 0.5) * 0.07;
      const t = Math.max(0, Math.min(1, flow * 0.48 + streak * 0.44 + pore + 0.05));
      const i = (y * W + x) * 4;
      // Rich deep lacquered English rosewood / mahogany
      img.data[i] = Math.round(28 + t * 88);
      img.data[i + 1] = Math.round(11 + t * 38);
      img.data[i + 2] = Math.round(6 + t * 18);
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  tex.update(true);
  tex.anisotropicFilteringLevel = 16;
  tex.wrapU = Texture.WRAP_ADDRESSMODE;
  tex.wrapV = Texture.WRAP_ADDRESSMODE;
  return tex;
}

function createWoodNormalTexture(scene: Scene): DynamicTexture {
  const size = 256;
  const tex = new DynamicTexture('woodNormal', size, scene, true);
  const ctx = tex.getContext() as CanvasRenderingContext2D;
  const img = ctx.createImageData(size, size);
  const n = makeNoise2D(9911, 8, 24);
  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const dy = (n(u, v + 0.004) - n(u, v - 0.004)) * 2.2;
      const dx = (n(u + 0.004, v) - n(u - 0.004, v)) * 1.1;
      const i = (y * size + x) * 4;
      img.data[i] = Math.round(128 + dx * 60);
      img.data[i + 1] = Math.round(128 + dy * 60);
      img.data[i + 2] = 250;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  tex.update(true);
  tex.wrapU = Texture.WRAP_ADDRESSMODE;
  tex.wrapV = Texture.WRAP_ADDRESSMODE;
  return tex;
}

function createWoodRoughnessTexture(scene: Scene): DynamicTexture {
  const size = 256;
  const tex = new DynamicTexture('woodRough', size, scene, true);
  const ctx = tex.getContext() as CanvasRenderingContext2D;
  const img = ctx.createImageData(size, size);
  const n = makeNoise2D(2025, 8, 16);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const val = n(x / size, y / size);
      // Smooth satin-varnished mahogany (roughness ~0.26..0.40)
      const r = Math.round(68 + val * 38);
      const i = (y * size + x) * 4;
      img.data[i] = 0;
      img.data[i + 1] = r;
      img.data[i + 2] = 8;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  tex.update(true);
  tex.wrapU = Texture.WRAP_ADDRESSMODE;
  tex.wrapV = Texture.WRAP_ADDRESSMODE;
  return tex;
}

function createWallPanelTexture(scene: Scene): DynamicTexture {
  const W = 512;
  const H = 256;
  const tex = new DynamicTexture('wallPanel', { width: W, height: H }, scene, true);
  const ctx = tex.getContext() as CanvasRenderingContext2D;
  const rng = mulberry32(6012);
  // Warm aged walnut wainscot base with subtle vertical grain
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#3a2214');
  bg.addColorStop(0.10, '#2a170d');
  bg.addColorStop(0.88, '#23130a');
  bg.addColorStop(1, '#120a05');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);
  for (let i = 0; i < 650; i++) {
    ctx.fillStyle = rng() > 0.5 ? 'rgba(90,52,26,0.08)' : 'rgba(8,4,2,0.12)';
    ctx.fillRect(rng() * W, 0, 1 + rng() * 2, H);
  }
  // Top chair-rail molding lip
  ctx.fillStyle = '#4e2f1c';
  ctx.fillRect(0, 0, W, 10);
  ctx.fillStyle = 'rgba(0,0,0,0.65)';
  ctx.fillRect(0, 10, W, 6);
  // Multi-step recessed raised wainscoting panels
  for (let x = 0; x < W; x += 128) {
    ctx.fillStyle = 'rgba(0,0,0,0.52)';
    ctx.fillRect(x + 12, 26, 104, H - 54);
    ctx.fillStyle = '#2d190e';
    ctx.fillRect(x + 18, 32, 92, H - 66);
    ctx.strokeStyle = 'rgba(138,84,46,0.34)';
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 21, 35, 86, H - 72);
    ctx.strokeStyle = 'rgba(0,0,0,0.55)';
    ctx.lineWidth = 3;
    ctx.strokeRect(x + 13, 27, 102, H - 56);
    // Warm top bevel highlight inside panel
    ctx.fillStyle = 'rgba(180,120,72,0.12)';
    ctx.fillRect(x + 20, 32, 88, 3);
  }
  // Bottom baseboard trim
  ctx.fillStyle = '#180d07';
  ctx.fillRect(0, H - 16, W, 16);
  ctx.fillStyle = 'rgba(135,88,48,0.22)';
  ctx.fillRect(0, H - 17, W, 2);
  tex.update(true);
  tex.anisotropicFilteringLevel = 8;
  tex.wrapU = Texture.WRAP_ADDRESSMODE;
  tex.wrapV = Texture.CLAMP_ADDRESSMODE;
  return tex;
}

function createLeatherDiffuseTexture(scene: Scene): DynamicTexture {
  const size = 256;
  const tex = new DynamicTexture('leatherDiff', size, scene, true);
  const ctx = tex.getContext() as CanvasRenderingContext2D;
  const rng = mulberry32(777);
  ctx.fillStyle = '#18110c';
  ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 4200; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const v = 16 + Math.floor(rng() * 18);
    ctx.fillStyle = `rgb(${v + 4}, ${v}, ${Math.max(0, v - 4)})`;
    ctx.fillRect(x, y, 2.2, 2.2);
  }
  // Subtle saddle stitching line
  ctx.strokeStyle = 'rgba(130, 96, 62, 0.38)';
  ctx.lineWidth = 2;
  ctx.setLineDash([6, 5]);
  ctx.strokeRect(10, 10, size - 20, size - 20);
  tex.update(true);
  tex.wrapU = Texture.WRAP_ADDRESSMODE;
  tex.wrapV = Texture.WRAP_ADDRESSMODE;
  return tex;
}

function createLeatherBumpTexture(scene: Scene): DynamicTexture {
  const size = 128;
  const tex = new DynamicTexture('leatherBump', size, scene, true);
  const ctx = tex.getContext() as CanvasRenderingContext2D;
  const img = ctx.createImageData(size, size);
  const rng = mulberry32(777);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const pebble = Math.sin(x * 0.6) * Math.cos(y * 0.6) * 0.45 + (rng() - 0.5) * 0.5;
      const i = (y * size + x) * 4;
      img.data[i] = Math.round(128 + pebble * 48);
      img.data[i + 1] = Math.round(128 + pebble * 48);
      img.data[i + 2] = 240;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  tex.update(true);
  tex.wrapU = Texture.WRAP_ADDRESSMODE;
  tex.wrapV = Texture.WRAP_ADDRESSMODE;
  return tex;
}

function createCueStickTextures(scene: Scene): { color: DynamicTexture; gloss: DynamicTexture } {
  const W = 1024;
  const H = 128;
  const color = new DynamicTexture('stickColor', { width: W, height: H }, scene, true);
  const ctx = color.getContext() as CanvasRenderingContext2D;
  const rng = mulberry32(2028);

  // Butt at x=0 -> Tip at x=W: silky straight-grained kiln-dried English ash!
  const shaftGrad = ctx.createLinearGradient(0, 0, W, 0);
  shaftGrad.addColorStop(0, '#120d09');
  shaftGrad.addColorStop(0.28, '#1a110b');
  shaftGrad.addColorStop(0.32, '#c59e62');
  shaftGrad.addColorStop(0.65, '#dfc088');
  shaftGrad.addColorStop(0.95, '#e8cfa0');
  shaftGrad.addColorStop(1, '#d6b67d');
  ctx.fillStyle = shaftGrad;
  ctx.fillRect(0, 0, W, H);

  // Fine longitudinal wood-pore grain streaks running lengthwise (ZERO harsh bamboo cross-rings!)
  for (let i = 0; i < 240; i++) {
    const gy = rng() * H;
    const gLen = 180 + rng() * 520;
    const gx = 280 + rng() * (W - 310 - gLen * 0.4);
    ctx.strokeStyle = rng() > 0.35 ? 'rgba(148, 102, 46, 0.14)' : 'rgba(255, 240, 206, 0.16)';
    ctx.lineWidth = 0.8 + rng() * 1.4;
    ctx.beginPath();
    ctx.moveTo(gx, gy);
    ctx.bezierCurveTo(
      gx + gLen * 0.33, gy + (rng() - 0.5) * 4,
      gx + gLen * 0.66, gy + (rng() - 0.5) * 4,
      gx + gLen, gy
    );
    ctx.stroke();
  }

  // Subtle elongated natural ash feather darts (like pro Peradon/Parris cues!)
  for (let x = 350; x < 910; x += 68) {
    ctx.strokeStyle = 'rgba(128, 86, 36, 0.11)';
    ctx.lineWidth = 1.6;
    for (const cy of [H * 0.25, H * 0.75]) {
      ctx.beginPath();
      ctx.moveTo(x - 18, cy - 12);
      ctx.quadraticCurveTo(x + 28, cy, x - 18, cy + 12);
      ctx.stroke();
    }
  }

  // Hand-spliced 4-point ebony butt with maple & scarlet veneers
  ctx.fillStyle = '#120d09';
  ctx.fillRect(0, 0, 260, H);
  for (let p = 0; p < 4; p++) {
    const cy = ((p + 0.5) / 4) * H;
    ctx.fillStyle = '#7e1e12';
    ctx.beginPath();
    ctx.moveTo(256, cy - 18);
    ctx.lineTo(412, cy);
    ctx.lineTo(256, cy + 18);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#e7d2a4';
    ctx.beginPath();
    ctx.moveTo(256, cy - 14);
    ctx.lineTo(398, cy);
    ctx.lineTo(256, cy + 14);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#120d09';
    ctx.beginPath();
    ctx.moveTo(256, cy - 11);
    ctx.lineTo(382, cy);
    ctx.lineTo(256, cy + 11);
    ctx.closePath();
    ctx.fill();
  }

  // Butt cap + brass collar + brass ferrule + chalked matte blue Elk-Master leather tip
  ctx.fillStyle = '#080808';
  ctx.fillRect(0, 0, 14, H);
  ctx.fillStyle = '#d4af4c';
  ctx.fillRect(14, 0, 7, H);
  ctx.fillRect(508, 0, 14, H);
  ctx.fillStyle = '#deb856';
  ctx.fillRect(W - 26, 0, 16, H);
  ctx.fillStyle = '#1d5d8c';
  ctx.fillRect(W - 10, 0, 10, H);
  color.update(true);
  color.anisotropicFilteringLevel = 16;

  const gloss = new DynamicTexture('stickGloss', { width: W, height: H }, scene, true);
  const gctx = gloss.getContext() as CanvasRenderingContext2D;
  gctx.fillStyle = 'rgb(215, 215, 215)';
  gctx.fillRect(0, 0, 300, H);
  gctx.fillStyle = 'rgb(142, 138, 128)';
  gctx.fillRect(300, 0, W - 326, H);
  gctx.fillStyle = 'rgb(245, 224, 152)';
  gctx.fillRect(W - 26, 0, 16, H);
  gctx.fillStyle = 'rgb(18, 22, 26)';
  gctx.fillRect(W - 10, 0, 10, H);
  gloss.update(true);

  return { color, gloss };
}

function createTableUITexture(scene: Scene): DynamicTexture {
  const S = 512;
  const tex = new DynamicTexture('tableUI', S, scene, true);
  const ctx = tex.getContext() as CanvasRenderingContext2D;
  ctx.clearRect(0, 0, S, S);

  // 1. shadow
  {
    const f = TABLE_UI_FRAMES.shadow;
    const cx = f.x + f.w / 2, cy = f.y + f.h / 2;
    const g = ctx.createRadialGradient(cx, cy, f.w * 0.08, cx, cy, f.w * 0.49);
    g.addColorStop(0, 'rgba(255,255,255,0.98)');
    g.addColorStop(0.32, 'rgba(255,255,255,0.68)');
    g.addColorStop(0.62, 'rgba(255,255,255,0.22)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(f.x, f.y, f.w, f.h);
  }
  // 2. gs1 (ring)
  {
    const f = TABLE_UI_FRAMES.gs1;
    const cx = f.x + f.w / 2, cy = f.y + f.h / 2;
    ctx.strokeStyle = 'rgba(255,255,255,0.96)';
    ctx.lineWidth = 10;
    ctx.beginPath(); ctx.arc(cx, cy, f.w * 0.44, 0, Math.PI * 2); ctx.stroke();
  }
  // 3. gs2 / gs3
  {
    const f = TABLE_UI_FRAMES.gs2;
    ctx.fillStyle = 'rgba(255,255,255,0.95)';
    ctx.beginPath(); ctx.roundRect(f.x + f.w / 2 - 10, f.y + 8, 20, f.h - 16, 10); ctx.fill();
  }
  {
    const f = TABLE_UI_FRAMES.gs3;
    ctx.fillStyle = 'rgba(255,255,255,0.95)';
    ctx.fillRect(f.x + f.w / 2 - 12, f.y + 6, 24, f.h - 12);
  }
  // 4. powerTrack
  {
    const f = TABLE_UI_FRAMES.powerTrack;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath(); ctx.roundRect(f.x + 1, f.y + 1, f.w - 2, f.h - 2, 6); ctx.fill();
  }
  // 5. respot0
  {
    const f = TABLE_UI_FRAMES.respot0;
    const cx = f.x + f.w / 2, cy = f.y + f.h / 2;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 8;
    for (let i = 0; i < 4; i++) {
      ctx.beginPath();
      ctx.arc(cx, cy, f.w * 0.44, i * (Math.PI / 2) + 0.18, (i + 1) * (Math.PI / 2) - 0.18);
      ctx.stroke();
    }
  }
  // 6. respot1
  {
    const f = TABLE_UI_FRAMES.respot1;
    const cx = f.x + f.w / 2, cy = f.y + f.h / 2;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 10;
    ctx.beginPath(); ctx.arc(cx, cy, f.w * 0.4, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.22)';
    ctx.beginPath(); ctx.arc(cx, cy, f.w * 0.36, 0, Math.PI * 2); ctx.fill();
  }

  tex.hasAlpha = true;
  tex.update(true);
  tex.wrapU = Texture.CLAMP_ADDRESSMODE;
  tex.wrapV = Texture.CLAMP_ADDRESSMODE;
  return tex;
}

function createTableMaskTexture(scene: Scene): DynamicTexture {
  const W = 256, H = 128;
  const tex = new DynamicTexture('tableMask', { width: W, height: H }, scene, true);
  const ctx = tex.getContext() as CanvasRenderingContext2D;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, W, H);
  const padX = ((PLAY_AREA.w - 3.594) / 2 / PLAY_AREA.w) * W;
  const padY = ((PLAY_AREA.h - 1.794) / 2 / PLAY_AREA.h) * H;
  ctx.fillStyle = '#fff';
  ctx.beginPath(); ctx.roundRect(padX, padY, W - padX * 2, H - padY * 2, 5); ctx.fill();
  tex.update(true);
  return tex;
}

function createFloorCarpetTexture(scene: Scene): DynamicTexture {
  const size = 256;
  const tex = new DynamicTexture('floorTex', size, scene, true);
  const ctx = tex.getContext() as CanvasRenderingContext2D;
  const rng = mulberry32(8080);
  const img = ctx.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      // Subtle dark burgundy-charcoal damask woven club carpet
      const d1 = Math.abs(((x % 64) - 32) / 32) + Math.abs(((y % 64) - 32) / 32);
      const motif = d1 > 0.72 && d1 < 0.92 ? 9 : d1 < 0.25 ? 6 : 0;
      const weave = ((x + y) & 1) ? 2.5 : -2.5;
      const n = (rng() - 0.5) * 10 + weave;
      img.data[i] = Math.max(8, Math.min(48, 22 + motif + n));
      img.data[i + 1] = Math.max(6, Math.min(34, 12 + motif * 0.35 + n * 0.8));
      img.data[i + 2] = Math.max(6, Math.min(34, 12 + motif * 0.32 + n * 0.8));
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  tex.update(true);
  tex.anisotropicFilteringLevel = 8;
  tex.wrapU = Texture.WRAP_ADDRESSMODE;
  tex.wrapV = Texture.WRAP_ADDRESSMODE;
  tex.uScale = 14;
  tex.vScale = 14;
  return tex;
}

function createWallPlasterTexture(scene: Scene): DynamicTexture {
  const size = 256;
  const tex = new DynamicTexture('wallPlaster', size, scene, true);
  const ctx = tex.getContext() as CanvasRenderingContext2D;
  const img = ctx.createImageData(size, size);
  const n = makeNoise2D(333, 8, 8);
  const rng = mulberry32(444);
  for (let y = 0; y < size; y++) {
    const v = y / size;
    // Soft vertical falloff: moody dark near ceiling & above dado
    const vertGrad = 0.62 + 0.38 * Math.sin(v * Math.PI);
    for (let x = 0; x < size; x++) {
      const mottle = (n(x / size, v) - 0.5) * 18 + (rng() - 0.5) * 8;
      const lum = Math.max(0.28, vertGrad);
      const i = (y * size + x) * 4;
      img.data[i] = Math.max(10, Math.min(96, Math.round((64 + mottle) * lum)));
      img.data[i + 1] = Math.max(8, Math.min(72, Math.round((44 + mottle * 0.72) * lum)));
      img.data[i + 2] = Math.max(6, Math.min(50, Math.round((28 + mottle * 0.5) * lum)));
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  tex.update(true);
  tex.wrapU = Texture.WRAP_ADDRESSMODE;
  tex.wrapV = Texture.CLAMP_ADDRESSMODE;
  return tex;
}

function createSconceGlowTexture(scene: Scene): DynamicTexture {
  const size = 256;
  const tex = new DynamicTexture('sconceGlow', size, scene, true);
  const ctx = tex.getContext() as CanvasRenderingContext2D;
  ctx.clearRect(0, 0, size, size);
  // Up/down warm amber sconce wall wash cone (signature Tiger Club atmosphere!)
  const gTop = ctx.createRadialGradient(size / 2, size * 0.36, 4, size / 2, size * 0.28, size * 0.42);
  gTop.addColorStop(0, 'rgba(255, 198, 112, 0.72)');
  gTop.addColorStop(0.45, 'rgba(218, 134, 52, 0.28)');
  gTop.addColorStop(1, 'rgba(180, 92, 24, 0)');
  ctx.fillStyle = gTop;
  ctx.fillRect(0, 0, size, size);

  const gBot = ctx.createRadialGradient(size / 2, size * 0.64, 4, size / 2, size * 0.72, size * 0.46);
  gBot.addColorStop(0, 'rgba(255, 194, 108, 0.65)');
  gBot.addColorStop(0.45, 'rgba(208, 122, 42, 0.22)');
  gBot.addColorStop(1, 'rgba(160, 78, 18, 0)');
  ctx.fillStyle = gBot;
  ctx.fillRect(0, 0, size, size);
  tex.hasAlpha = true;
  tex.update(true);
  return tex;
}

function createPocketNetTexture(scene: Scene): DynamicTexture {
  const size = 128;
  const tex = new DynamicTexture('pocketNet', size, scene, true);
  const ctx = tex.getContext() as CanvasRenderingContext2D;
  ctx.fillStyle = '#090705';
  ctx.fillRect(0, 0, size, size);
  ctx.strokeStyle = 'rgba(160, 146, 118, 0.48)';
  ctx.lineWidth = 3;
  for (let i = -size; i < size * 2; i += 16) {
    ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i + size, size); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(i, size); ctx.lineTo(i + size, 0); ctx.stroke();
  }
  tex.update(true);
  tex.wrapU = Texture.WRAP_ADDRESSMODE;
  tex.wrapV = Texture.WRAP_ADDRESSMODE;
  tex.uScale = 2;
  tex.vScale = 1.5;
  return tex;
}

function createScoreboardTexture(scene: Scene): DynamicTexture {
  const W = 256, H = 128;
  const tex = new DynamicTexture('scoreboard', { width: W, height: H }, scene, true);
  const ctx = tex.getContext() as CanvasRenderingContext2D;
  ctx.fillStyle = '#24140b';
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = '#b98f3a';
  ctx.lineWidth = 4;
  ctx.strokeRect(4, 4, W - 8, H - 8);
  ctx.fillStyle = '#120d09';
  ctx.fillRect(16, 28, W - 32, 30);
  ctx.fillRect(16, 72, W - 32, 30);
  // Subtle cream scale numbers + brass pointer ticks
  ctx.fillStyle = '#d8c59e';
  ctx.font = 'bold 11px monospace';
  ctx.textAlign = 'center';
  for (let n = 0; n <= 10; n++) {
    const x = 28 + n * 20;
    ctx.fillText(String(n * 10), x, 47);
    ctx.fillText(String(n * 10), x, 91);
  }
  ctx.fillStyle = '#d8b24c';
  ctx.fillRect(28, 22, 6, 40);
  ctx.fillRect(28, 66, 6, 40);
  ctx.fillStyle = '#c8aa74';
  ctx.font = 'bold 11px Georgia, serif';
  ctx.fillText('MATCH SCOREBOARD', W / 2, 18);
  tex.update(true);
  return tex;
}

function createBrassPlaqueTexture(scene: Scene): DynamicTexture {
  const W = 256, H = 64;
  const tex = new DynamicTexture('brassPlaque', { width: W, height: H }, scene, true);
  const ctx = tex.getContext() as CanvasRenderingContext2D;
  const g = ctx.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, '#a67f32');
  g.addColorStop(0.5, '#e8cb76');
  g.addColorStop(1, '#8c6622');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = '#3c2a0c';
  ctx.lineWidth = 4;
  ctx.strokeRect(4, 4, W - 8, H - 8);
  ctx.fillStyle = '#2c1c06';
  ctx.font = 'bold 24px Georgia, serif';
  ctx.textAlign = 'center';
  ctx.fillText('TIGER CLUB · 12FT', W / 2, 40);
  tex.update(true);
  return tex;
}

function createDartboardTexture(scene: Scene): DynamicTexture {
  const size = 256;
  const tex = new DynamicTexture('dartboard', size, scene, true);
  const ctx = tex.getContext() as CanvasRenderingContext2D;
  const c = size / 2;
  ctx.fillStyle = '#0e0b09';
  ctx.fillRect(0, 0, size, size);
  const rOuter = 112;
  for (let i = 0; i < 20; i++) {
    const a0 = (i / 20) * Math.PI * 2 - Math.PI / 20;
    const a1 = ((i + 1) / 20) * Math.PI * 2 - Math.PI / 20;
    ctx.beginPath(); ctx.moveTo(c, c); ctx.arc(c, c, rOuter * 0.85, a0, a1); ctx.closePath();
    ctx.fillStyle = i % 2 === 0 ? '#161412' : '#d7c39d'; ctx.fill();
    ctx.beginPath(); ctx.arc(c, c, rOuter * 0.9, a0, a1); ctx.arc(c, c, rOuter * 0.82, a1, a0, true); ctx.closePath();
    ctx.fillStyle = i % 2 === 0 ? '#9c221b' : '#1b5f35'; ctx.fill();
    ctx.beginPath(); ctx.arc(c, c, rOuter * 0.56, a0, a1); ctx.arc(c, c, rOuter * 0.48, a1, a0, true); ctx.closePath();
    ctx.fillStyle = i % 2 === 0 ? '#9c221b' : '#1b5f35'; ctx.fill();
  }
  ctx.fillStyle = '#1b5f35'; ctx.beginPath(); ctx.arc(c, c, 12, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#9c221b'; ctx.beginPath(); ctx.arc(c, c, 6, 0, Math.PI * 2); ctx.fill();
  tex.update(true);
  return tex;
}

function createClubArtTexture(scene: Scene): DynamicTexture {
  const W = 256, H = 192;
  const tex = new DynamicTexture('clubArt', { width: W, height: H }, scene, true);
  const ctx = tex.getContext() as CanvasRenderingContext2D;
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#1e140c');
  g.addColorStop(1, '#0e1f14');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = '#c49b3b';
  ctx.lineWidth = 8;
  ctx.strokeRect(4, 4, W - 8, H - 8);
  ctx.fillStyle = '#d5c09b';
  ctx.font = 'bold 34px Georgia, serif';
  ctx.textAlign = 'center';
  ctx.fillText('TIGER CLUB', W / 2, H / 2 - 6);
  ctx.fillStyle = '#c49b3b';
  ctx.font = '600 18px Georgia, serif';
  ctx.fillText('EST. 1928 · SNOOKER', W / 2, H / 2 + 26);
  tex.update(true);
  return tex;
}

function createBlindsWindowTexture(scene: Scene): DynamicTexture {
  const size = 256;
  const tex = new DynamicTexture('blindsWin', size, scene, true);
  const ctx = tex.getContext() as CanvasRenderingContext2D;
  // Soft moody dusk glow behind louvered wooden slats (NO harsh B&W zebra stripes!)
  const sky = ctx.createLinearGradient(0, 0, 0, size);
  sky.addColorStop(0, '#2a3644');
  sky.addColorStop(0.55, '#596a7a');
  sky.addColorStop(0.88, '#8fa0aa');
  sky.addColorStop(1, '#3b3c3c');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, size, size);
  // Subtle slatted soft light diffusion
  for (let y = 0; y < size * 0.90; y += 9) {
    ctx.fillStyle = 'rgba(18, 15, 13, 0.72)';
    ctx.fillRect(0, y, size, 5);
    ctx.fillStyle = 'rgba(180, 198, 212, 0.14)';
    ctx.fillRect(0, y + 5, size, 1.5);
  }
  // Vertical cord strings
  ctx.fillStyle = 'rgba(30, 26, 22, 0.8)';
  ctx.fillRect(46, 0, 3, size * 0.9);
  ctx.fillRect(size - 49, 0, 3, size * 0.9);
  // Subtle vignette along recessed perimeter
  const edge = ctx.createLinearGradient(0, 0, size, 0);
  edge.addColorStop(0, 'rgba(0,0,0,0.45)');
  edge.addColorStop(0.12, 'rgba(0,0,0,0)');
  edge.addColorStop(0.88, 'rgba(0,0,0,0)');
  edge.addColorStop(1, 'rgba(0,0,0,0.45)');
  ctx.fillStyle = edge;
  ctx.fillRect(0, 0, size, size);
  tex.update(true);
  return tex;
}

function createBallShadowTexture(scene: Scene): DynamicTexture {
  const size = 128;
  const tex = new DynamicTexture('ballShadow', size, scene, true);
  const ctx = tex.getContext() as CanvasRenderingContext2D;
  ctx.clearRect(0, 0, size, size);
  const g = ctx.createRadialGradient(size / 2, size / 2, 2, size / 2, size / 2, size * 0.48);
  g.addColorStop(0, 'rgba(0,0,0,0.94)');
  g.addColorStop(0.28, 'rgba(0,0,0,0.72)');
  g.addColorStop(0.58, 'rgba(0,0,0,0.26)');
  g.addColorStop(0.85, 'rgba(0,0,0,0.06)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  tex.hasAlpha = true;
  tex.update(true);
  return tex;
}

function createClubRoomEnvCube(scene: Scene, includeGreenFelt: boolean): RawCubeTexture {
  const size = 128;
  const faces: Uint8Array[] = [];
  const evalDir = (dx: number, dy: number, dz: number): [number, number, number] => {
    const len = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
    const x = dx / len, y = dy / len, z = dz / len;
    let r = 0.055, g = 0.036, b = 0.024;
    if (y > 0.02) {
      const t = 1.0 / y;
      const hx = x * t, hz = z * t;
      r = 0.065; g = 0.044; b = 0.030;
      const spots: Array<[number, number]> = [
        [-2.8, -2.5], [-1.0, -2.5], [1.0, -2.5], [2.8, -2.5],
        [-2.8, 2.5], [-1.0, 2.5], [1.0, 2.5], [2.8, 2.5],
      ];
      for (const [sx, sz] of spots) {
        const d2 = (hx - sx) ** 2 + (hz - sz) ** 2;
        if (d2 < 0.08) {
          const glow = Math.exp(-d2 * 44);
          r += glow * 2.8; g += glow * 1.95; b += glow * 1.05;
        }
      }
      if (Math.abs(hx) < 1.15 && Math.abs(hz) < 0.25) {
        const edge = Math.min(1.15 - Math.abs(hx), 0.25 - Math.abs(hz));
        const soft = Math.min(1, edge / 0.035);
        r += soft * 4.6; g += soft * 4.3; b += soft * 3.7;
      }
    } else if (y < -0.02) {
      const t = -0.35 / y;
      const hx = x * t, hz = z * t;
      if (includeGreenFelt && Math.abs(hx) < 1.85 && Math.abs(hz) < 0.95) {
        r = 0.01; g = 0.22; b = 0.045;
      } else {
        r = 0.042; g = 0.025; b = 0.015;
      }
    } else {
      r = 0.11; g = 0.072; b = 0.044;
    }
    if (z > 0.35 && y > -0.08 && y < 0.42 && x > -0.25 && x < 0.55) {
      const slat = Math.sin(y * 120) > 0.15 ? 0.72 : 0.12;
      r += slat * 0.34; g += slat * 0.42; b += slat * 0.56;
    }
    if (Math.abs(x) > 0.7 && y > 0.05 && y < 0.28) {
      const s = Math.max(0, 1 - Math.abs(Math.abs(z) - 0.35) * 8) * Math.max(0, 1 - Math.abs(y - 0.16) * 8);
      r += s * 2.1; g += s * 1.38; b += s * 0.62;
    }
    const enc = (c: number) => Math.max(0, Math.min(255, Math.round(Math.pow(c / (1 + c * 0.22), 1 / 2.2) * 255)));
    return [enc(r), enc(g), enc(b)];
  };
  for (let axis = 0; axis < 6; axis++) {
    const data = new Uint8Array(size * size * 4);
    for (let j = 0; j < size; j++) {
      const v = (2 * (j + 0.5)) / size - 1;
      for (let i = 0; i < size; i++) {
        const u = (2 * (i + 0.5)) / size - 1;
        let dx = 0, dy = 0, dz = 0;
        switch (axis) {
          case 0: dx = 1; dy = -v; dz = -u; break;
          case 1: dx = -1; dy = -v; dz = u; break;
          case 2: dx = u; dy = 1; dz = v; break;
          case 3: dx = u; dy = -1; dz = -v; break;
          case 4: dx = u; dy = -v; dz = 1; break;
          case 5: dx = -u; dy = -v; dz = -1; break;
        }
        const [r, g, b] = evalDir(dx, dy, dz);
        const idx = (j * size + i) * 4;
        data[idx] = r; data[idx + 1] = g; data[idx + 2] = b; data[idx + 3] = 255;
      }
    }
    faces.push(data);
  }
  const cube = new RawCubeTexture(
    scene,
    faces,
    size,
    Engine.TEXTUREFORMAT_RGBA,
    Engine.TEXTURETYPE_UNSIGNED_BYTE,
    true,
    false
  );
  cube.coordinatesMode = Texture.CUBIC_MODE;
  cube.gammaSpace = true;
  return cube;
}
