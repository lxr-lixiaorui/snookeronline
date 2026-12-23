import {
  Color3,
  Color4,
  DirectionalLight,
  Engine,
  HemisphericLight,
  Mesh,
  MeshBuilder,
  PointLight,
  Quaternion as BQuat,
  Scene,
  ShaderMaterial,
  SpotLight,
  StandardMaterial,
  TargetCamera,
  Vector3,
  VertexData,
  type AbstractMesh,
} from '@babylonjs/core';
import {
  BALL_COLORS_LINEAR,
  CAM_INITIAL_POS,
  DEFAULT_SETTINGS,
  PALETTE,
  PHYSICS,
  PLAY_AREA,
  STICK_SPECS,
  type AimPose,
} from '../../shared/constants.js';
import type { Ball } from '../../shared/physics/body.js';
import type { PredictionContext } from '../../shared/physics/world.js';
import { buildPlayAreaPockets, type PocketInfo } from '../../shared/tableGeometry.js';
import { registerPcolShaders } from '../shaders.js';
import { createAllProceduralAssets, getAtlasUVs, type ProceduralAssets } from '../textures.js';
import { buildClubRoomAndTable } from './roomBuilder.js';

interface BallVisual {
  mesh: Mesh;
  shadow: Mesh;
  mat: ShaderMaterial;
  ballNum: number;
  linearCol: Color3;
}

/**
 * Owns the Babylon.js 3D scene, camera, glossy dynamic balls, contact shadows,
 * gunsight aiming guide, 3D power gauge, rotating respot rings, and cue sticks.
 */
export class GameView {
  public readonly canvas: HTMLCanvasElement;
  public readonly engine: Engine;
  public readonly scene: Scene;
  public readonly camera: TargetCamera;
  public readonly assets: ProceduralAssets;
  public readonly cueStick: Mesh;
  public readonly opponentStick: Mesh;
  public readonly pockets: PocketInfo[];
  public readonly ballVisuals: BallVisual[] = [];

  // Gunsight meshes (anti-aliased GLSL laser-silk lines & optical frosted reticles)
  private gsApproach!: Mesh;
  private gsGhost!: Mesh;
  private gsCueDeflect!: Mesh;
  private gsTargetRing!: Mesh;
  private gsTargetLine!: Mesh;
  private gsMatApproach!: ShaderMaterial;
  private gsMatGhost!: ShaderMaterial;
  private gsMatDeflect!: ShaderMaterial;
  private gsMatTargetRing!: ShaderMaterial;
  private gsMatTargetLine!: ShaderMaterial;

  // Power UI 3D gauge
  private powerMesh!: Mesh;
  private powerMat!: ShaderMaterial;

  // Respot icons
  private respot0!: Mesh;
  private respot1!: Mesh;
  private respotMat0!: StandardMaterial;
  private respotMat1!: StandardMaterial;
  private respotAngle = 0;

  // Ball fade / visibility
  private _opacity = 0;
  private _targetOpacity = 1;
  private neighborPosScratch = new Float32Array(6 * 3);
  private neighborColScratch = new Float32Array(6 * 3);

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.engine = new Engine(canvas, true, { preserveDrawingBuffer: true, stencil: false }, true);
    this.engine.enableOfflineSupport = false;
    this.engine.disablePerformanceMonitorInBackground = true;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.engine.setHardwareScalingLevel(Math.max(0.5, 1 / dpr));

    registerPcolShaders();

    this.scene = new Scene(this.engine);
    this.scene.clearColor = new Color4(0.03, 0.025, 0.02, 1);

    this.assets = createAllProceduralAssets(this.scene);
    this.pockets = buildPlayAreaPockets(
      PLAY_AREA.x,
      PLAY_AREA.z,
      PLAY_AREA.w,
      PLAY_AREA.h,
      PLAY_AREA.pocketRadius
    );

    // Camera matching PCOL exact FOV (0.88 rad) & minZ (0.01)
    this.camera = new TargetCamera(
      'defCam',
      new Vector3(CAM_INITIAL_POS.x, CAM_INITIAL_POS.y, CAM_INITIAL_POS.z),
      this.scene
    );
    this.camera.fov = DEFAULT_SETTINGS.camera.fov;
    this.camera.minZ = DEFAULT_SETTINGS.camera.minZ;
    this.camera.maxZ = 40;
    this.camera.setTarget(new Vector3(PLAY_AREA.x, PLAY_AREA.y, PLAY_AREA.z));

    // Moody Tiger Club Snooker lighting: focused canopy SpotLight over table, low warm ambient!
    this.scene.imageProcessingConfiguration.contrast = 1.14;
    this.scene.imageProcessingConfiguration.exposure = 1.04;

    const hemi = new HemisphericLight('hemi', new Vector3(0, 1, 0), this.scene);
    hemi.intensity = 0.24;
    hemi.diffuse = new Color3(0.92, 0.80, 0.64);
    hemi.groundColor = new Color3(0.06, 0.07, 0.05);

    const canopySpot = new SpotLight(
      'CanopySpot',
      new Vector3(0, 2.38, 0),
      new Vector3(0, -1, 0),
      2.12,
      3.8,
      this.scene
    );
    canopySpot.intensity = 2.9;
    canopySpot.diffuse = new Color3(1.0, 0.94, 0.84);
    canopySpot.specular = new Color3(1.0, 0.95, 0.86);
    canopySpot.range = 6.2;

    const dirLight = new DirectionalLight('GameDirLight', new Vector3(0.08, -1, 0.06), this.scene);
    dirLight.position.set(0, 3.6, 0);
    dirLight.intensity = 0.36;
    dirLight.diffuse = new Color3(1.0, 0.94, 0.85);

    // Subtle warm club sconce bounce lights near walls (reveals wood wainscoting without blowing out pillar!)
    for (const [lx, lz] of [[-4.6, -3.5], [4.6, -3.5], [-4.6, 3.8], [4.6, 3.8]]) {
      const pl = new PointLight(`sconceFill_${lx}_${lz}`, new Vector3(lx, 1.75, lz), this.scene);
      pl.intensity = 1.05;
      pl.diffuse = new Color3(1.0, 0.74, 0.42);
      pl.range = 8.5;
    }

    const built = buildClubRoomAndTable(this.scene, this.assets);
    this.cueStick = built.cueStick;
    this.opponentStick = built.opponentStick;

    this.buildGunsight();
    this.buildPowerUI();
    this.buildRespotIcons();
  }

  public syncBallsFromSim(balls: Ball[]): void {
    // Lazily construct 22 ball visuals with exact PCOL linear colors & contact shadows
    if (this.ballVisuals.length === 0) {
      const shadowMat = new StandardMaterial('ballShadowMat', this.scene);
      shadowMat.diffuseTexture = this.assets.ballShadowTex;
      shadowMat.opacityTexture = this.assets.ballShadowTex;
      shadowMat.emissiveColor = Color3.Black();
      shadowMat.diffuseColor = Color3.Black();
      shadowMat.specularColor = Color3.Black();
      shadowMat.disableLighting = true;
      shadowMat.useAlphaFromDiffuseTexture = true;
      shadowMat.zOffset = -1;

      for (let i = 0; i < balls.length; i++) {
        const b = balls[i];
        const segs = b.number === 0 ? 48 : 28;
        const mesh = MeshBuilder.CreateSphere(`ball_${i}`, { diameter: b.radius * 2, segments: segs }, this.scene);
        mesh.rotationQuaternion = new BQuat();
        mesh.isPickable = false;

        const rgb = BALL_COLORS_LINEAR[b.number] ?? [0.8, 0.8, 0.8];
        const mat = new ShaderMaterial(
          `ballMat_${i}`,
          this.scene,
          { vertex: 'pcolBall', fragment: 'pcolBall' },
          {
            attributes: ['position', 'normal'],
            uniforms: [
              'world',
              'viewProjection',
              'vEyePosition',
              'vDiffuseColor',
              'vRoughness',
              'vBallCenter',
              'vBallRadius',
              'vTableCenter',
              'vBedY',
              'vNeighborCount',
              'vNeighborPos',
              'vNeighborCol',
            ],
            samplers: ['envSampler'],
          }
        );
        const col = new Color3(rgb[0], rgb[1], rgb[2]);
        mat.setColor3('vDiffuseColor', col);
        mat.setFloat('vRoughness', 0.042);
        mat.setTexture('envSampler', this.assets.roomEnvCube);
        mat.setFloat('vBallRadius', b.radius);
        mat.setVector3('vTableCenter', new Vector3(PLAY_AREA.x, PLAY_AREA.y, PLAY_AREA.z));
        mat.setFloat('vBedY', PLAY_AREA.y);
        mat.setInt('vNeighborCount', 0);
        mat.setFloats('vNeighborPos', Array.from(this.neighborPosScratch));
        mat.setFloats('vNeighborCol', Array.from(this.neighborColScratch));
        mesh.material = mat;

        // Ground contact shadow decal (tighter dark core for heavy seated phenolic look)
        const shadowSize = b.radius * 2.85;
        const shadow = MeshBuilder.CreateGround(`bshadow_${i}`, { width: shadowSize, height: shadowSize }, this.scene);
        shadow.material = shadowMat;
        shadow.position.y = PLAY_AREA.y + 0.0012;
        shadow.isPickable = false;

        this.ballVisuals.push({ mesh, shadow, mat, ballNum: b.number, linearCol: col });
      }
    }

    const eyePos = this.camera.position;
    for (let i = 0; i < balls.length; i++) {
      const b = balls[i];
      const vis = this.ballVisuals[i];
      if (!b.active) {
        vis.mesh.setEnabled(false);
        vis.shadow.setEnabled(false);
        continue;
      }
      vis.mesh.setEnabled(true);
      const pos = b.states.position;
      const ori = b.states.orientation;
      vis.mesh.position.set(pos.x, pos.y, pos.z);
      vis.mesh.rotationQuaternion!.set(ori.x, ori.y, ori.z, ori.w);

      // Hide shadow when ball drops below bed level into pocket
      if (pos.y < PLAY_AREA.y - 0.001) {
        vis.shadow.setEnabled(false);
      } else {
        vis.shadow.setEnabled(true);
        vis.shadow.position.set(pos.x, PLAY_AREA.y + 0.0011, pos.z);
      }

      vis.mat.setVector3('vEyePosition', eyePos);
      vis.mat.setVector3('vBallCenter', vis.mesh.position);
    }

    // Populate top 6 nearest neighbor balls per visible ball for live inter-ball reflections & AO!
    for (let i = 0; i < balls.length; i++) {
      const bi = balls[i];
      if (!bi.active) continue;
      const vi = this.ballVisuals[i];
      const pi = bi.states.position;
      // Pick up to 6 active neighbors within 0.42m
      const candidates: Array<{ d2: number; idx: number }> = [];
      for (let j = 0; j < balls.length; j++) {
        if (i === j || !balls[j].active) continue;
        const pj = balls[j].states.position;
        const dx = pj.x - pi.x;
        const dz = pj.z - pi.z;
        const d2 = dx * dx + dz * dz;
        if (d2 < 0.18) {
          candidates.push({ d2, idx: j });
        }
      }
      candidates.sort((a, b) => a.d2 - b.d2);
      const nCount = Math.min(6, candidates.length);
      for (let k = 0; k < nCount; k++) {
        const nb = balls[candidates[k].idx];
        const np = nb.states.position;
        const nc = this.ballVisuals[candidates[k].idx].linearCol;
        this.neighborPosScratch[k * 3] = np.x;
        this.neighborPosScratch[k * 3 + 1] = np.y;
        this.neighborPosScratch[k * 3 + 2] = np.z;
        // Boost bright colors slightly for visible glossy reflections like pcol-poster.jpg
        this.neighborColScratch[k * 3] = Math.min(1, nc.r * 1.9 + 0.03);
        this.neighborColScratch[k * 3 + 1] = Math.min(1, nc.g * 1.9 + 0.03);
        this.neighborColScratch[k * 3 + 2] = Math.min(1, nc.b * 1.9 + 0.03);
      }
      vi.mat.setInt('vNeighborCount', nCount);
      vi.mat.setFloats('vNeighborPos', Array.from(this.neighborPosScratch));
      vi.mat.setFloats('vNeighborCol', Array.from(this.neighborColScratch));
    }
  }

  public syncBallFromReplay(
    index: number,
    active: boolean,
    x: number,
    y: number,
    z: number,
    shadowVisible: boolean,
    qx?: number,
    qy?: number,
    qz?: number,
    qw?: number
  ): void {
    const vis = this.ballVisuals[index];
    if (!vis) return;
    if (!active) {
      vis.mesh.setEnabled(false);
      vis.shadow.setEnabled(false);
      return;
    }
    vis.mesh.setEnabled(true);
    vis.mesh.position.set(x, y, z);
    if (qx !== undefined && qy !== undefined && qz !== undefined && qw !== undefined) {
      vis.mesh.rotationQuaternion?.set(qx, qy, qz, qw);
    }
    vis.mat.setVector3('vEyePosition', this.camera.position);
    vis.mat.setVector3('vBallCenter', vis.mesh.position);
    if (shadowVisible && y >= PLAY_AREA.y - 0.002) {
      vis.shadow.setEnabled(true);
      vis.shadow.position.set(x, PLAY_AREA.y + 0.0011, z);
    } else {
      vis.shadow.setEnabled(false);
    }
  }

  public updateCarpetUniforms(): void {
    const bed = this.scene.getMeshByName('TableInner');
    const mat = bed?.material as ShaderMaterial | null;
    if (mat) {
      mat.setVector3('vEyePosition', this.camera.position);
    }
  }

  private makeLineMat(
    name: string,
    color: readonly [number, number, number],
    dashFreq: number,
    fadeStart: number,
    coreWidth: number
  ): ShaderMaterial {
    const mat = new ShaderMaterial(
      name,
      this.scene,
      { vertex: 'gsLine', fragment: 'gsLine' },
      {
        attributes: ['position', 'uv'],
        uniforms: ['world', 'viewProjection', 'uColor', 'uAlpha', 'uDashFreq', 'uFadeStart', 'uCoreWidth'],
        needAlphaBlending: true,
      }
    );
    mat.setColor3('uColor', new Color3(color[0], color[1], color[2]));
    mat.setFloat('uAlpha', 0);
    mat.setFloat('uDashFreq', dashFreq);
    mat.setFloat('uFadeStart', fadeStart);
    mat.setFloat('uCoreWidth', coreWidth);
    mat.backFaceCulling = false;
    return mat;
  }

  private makeOpticalRingMat(
    name: string,
    color: readonly [number, number, number],
    mode: 0 | 1
  ): ShaderMaterial {
    const mat = new ShaderMaterial(
      name,
      this.scene,
      { vertex: 'gsRing', fragment: 'gsRing' },
      {
        attributes: ['position', 'uv'],
        uniforms: ['world', 'viewProjection', 'uColor', 'uAlpha', 'uMode'],
        needAlphaBlending: true,
      }
    );
    mat.setColor3('uColor', new Color3(color[0], color[1], color[2]));
    mat.setFloat('uAlpha', 0);
    mat.setFloat('uMode', mode);
    mat.backFaceCulling = false;
    return mat;
  }

  private buildGunsight(): void {
    const y = PLAY_AREA.y + 0.0022;
    const r = PHYSICS.ballRadius;

    // 1. Approach laser-silk beam (solid ivory core w/ feathered halo & dark contrast border)
    this.gsMatApproach = this.makeLineMat('gsApproachMat', [1.0, 0.99, 0.94], 0, 0.68, 0.19);
    this.gsApproach = MeshBuilder.CreatePlane('gsApproach', { width: 1, height: 0.018 }, this.scene);
    this.gsApproach.rotation.x = Math.PI / 2;
    this.gsApproach.position.y = y;
    this.gsApproach.material = this.gsMatApproach;
    this.gsApproach.isPickable = false;

    // 2. Frosted optical ghost ball disc w/ pinpoint center dot
    this.gsMatGhost = this.makeOpticalRingMat('gsGhostMat', [1.0, 0.99, 0.94], 0);
    this.gsGhost = MeshBuilder.CreatePlane('gsGhost', { width: r * 2.56, height: r * 2.56 }, this.scene);
    this.gsGhost.rotation.x = Math.PI / 2;
    this.gsGhost.position.y = y + 0.0002;
    this.gsGhost.material = this.gsMatGhost;
    this.gsGhost.isPickable = false;

    // 3. Cue ball deflection guide (crisp cool ice-cyan tapering dashes!)
    this.gsMatDeflect = this.makeLineMat('gsCueDeflectMat', [0.70, 0.90, 1.0], 5.0, 0.32, 0.24);
    this.gsCueDeflect = MeshBuilder.CreatePlane('gsCueDeflect', { width: 1, height: 0.022 }, this.scene);
    this.gsCueDeflect.rotation.x = Math.PI / 2;
    this.gsCueDeflect.position.y = y;
    this.gsCueDeflect.material = this.gsMatDeflect;
    this.gsCueDeflect.isPickable = false;

    // 4. Segmented optical target ball reticle (ivory-white = legal, warning red = foul!)
    this.gsMatTargetRing = this.makeOpticalRingMat('gsTargetRingMat', [0.95, 1.0, 0.95], 1);
    this.gsTargetRing = MeshBuilder.CreatePlane('gsTargetRing', { width: r * 2.56, height: r * 2.56 }, this.scene);
    this.gsTargetRing.rotation.x = Math.PI / 2;
    this.gsTargetRing.position.y = y + 0.0004;
    this.gsTargetRing.material = this.gsMatTargetRing;
    this.gsTargetRing.isPickable = false;

    // 5. Object ball travel line (championship amber-gold tapering beam!)
    this.gsMatTargetLine = this.makeLineMat('gsTargetLineMat', [1.0, 0.78, 0.24], 0, 0.16, 0.19);
    this.gsTargetLine = MeshBuilder.CreatePlane('gsTargetLine', { width: 1, height: 0.019 }, this.scene);
    this.gsTargetLine.rotation.x = Math.PI / 2;
    this.gsTargetLine.position.y = y;
    this.gsTargetLine.material = this.gsMatTargetLine;
    this.gsTargetLine.isPickable = false;

    this.hideGunsight();
  }

  public hideGunsight(): void {
    this.gsApproach.setEnabled(false);
    this.gsGhost.setEnabled(false);
    this.gsCueDeflect.setEnabled(false);
    this.gsTargetRing.setEnabled(false);
    this.gsTargetLine.setEnabled(false);
  }

  private placeLine(
    mesh: Mesh,
    x0: number,
    z0: number,
    dx: number,
    dz: number,
    length: number,
    y: number
  ): void {
    if (length <= 0.004) {
      mesh.setEnabled(false);
      return;
    }
    const len = Math.sqrt(dx * dx + dz * dz);
    if (len < 1e-6) {
      mesh.setEnabled(false);
      return;
    }
    const nx = dx / len;
    const nz = dz / len;
    mesh.setEnabled(true);
    mesh.scaling.x = length;
    mesh.position.set(x0 + nx * (length * 0.5), y, z0 + nz * (length * 0.5));
    // Plane rotated around X by +PI/2 lies in XZ with +X along world +X, +Y along world +Z
    mesh.rotation.y = -Math.atan2(nz, nx);
  }

  public syncGunsight(
    pred: PredictionContext | null,
    ballOnMask: number,
    alpha: number,
    maxGuideLen = 1.6
  ): void {
    if (!pred || alpha <= 0.01) {
      this.hideGunsight();
      return;
    }
    const r = PHYSICS.ballRadius;
    const y = PLAY_AREA.y + 0.0022;
    const a = 0.88 * alpha;

    this.gsMatApproach.setFloat('uAlpha', a);
    this.gsMatGhost.setFloat('uAlpha', a * 0.98);
    this.gsMatDeflect.setFloat('uAlpha', a * 0.94);
    this.gsMatTargetRing.setFloat('uAlpha', a * 0.98);
    this.gsMatTargetLine.setFloat('uAlpha', a * 0.96);

    const p0x = pred.p0.x;
    const p0z = pred.p0.z;

    if (!pred.impactOccured) {
      this.gsGhost.setEnabled(false);
      this.gsCueDeflect.setEnabled(false);
      this.gsTargetRing.setEnabled(false);
      this.gsTargetLine.setEnabled(false);
      const dx = pred.cue.x - p0x;
      const dz = pred.cue.z - p0z;
      const d = Math.hypot(dx, dz);
      this.placeLine(this.gsApproach, p0x + (dx / (d || 1)) * r, p0z + (dz / (d || 1)) * r, dx, dz, Math.max(0, d - r), y);
      return;
    }

    // Approach line p0 -> p1
    const adx = pred.p1.x - p0x;
    const adz = pred.p1.z - p0z;
    const ad = Math.hypot(adx, adz);
    if (ad > r * 2) {
      this.placeLine(
        this.gsApproach,
        p0x + (adx / ad) * r,
        p0z + (adz / ad) * r,
        adx,
        adz,
        ad - 2 * r,
        y
      );
    } else {
      this.gsApproach.setEnabled(false);
    }

    // Ghost ball frosted optical disc at p1
    this.gsGhost.setEnabled(true);
    this.gsGhost.position.set(pred.p1.x, y + 0.0002, pred.p1.z);

    // Cue deflection line from p1
    const cdx = pred.cue.x - pred.p1.x;
    const cdz = pred.cue.z - pred.p1.z;
    const cDist = Math.hypot(cdx, cdz);
    const cueGuideLen = Math.min(0.5 * cDist * cDist + 0.5 * pred.cueVSq, Math.max(0.08, maxGuideLen - ad));
    if (cDist > 1e-4 && cueGuideLen > r) {
      this.placeLine(
        this.gsCueDeflect,
        pred.p1.x + (cdx / cDist) * r,
        pred.p1.z + (cdz / cDist) * r,
        cdx,
        cdz,
        Math.min(0.62, cueGuideLen - r),
        y
      );
    } else {
      this.gsCueDeflect.setEnabled(false);
    }

    if (!pred.hasImpactTarget) {
      this.gsTargetRing.setEnabled(false);
      this.gsTargetLine.setEnabled(false);
      return;
    }

    const legal = (Math.pow(2, pred.targetNumber) & ballOnMask) !== 0;
    const col = legal ? [0.96, 1.0, 0.96] : [1.0, 0.30, 0.22];
    this.gsMatTargetRing.setColor3('uColor', new Color3(col[0], col[1], col[2]));
    this.gsTargetRing.setEnabled(true);
    this.gsTargetRing.position.set(pred.p2.x, y + 0.0004, pred.p2.z);

    const tdx = pred.target.x - pred.p2.x;
    const tdz = pred.target.z - pred.p2.z;
    const tDist = Math.hypot(tdx, tdz);
    const tgtLen = Math.min(0.5 * pred.targetVSq, 0.68);
    if (tDist > 1e-4 && tgtLen > r) {
      this.placeLine(
        this.gsTargetLine,
        pred.p2.x + (tdx / tDist) * r,
        pred.p2.z + (tdz / tDist) * r,
        tdx,
        tdz,
        tgtLen - r,
        y
      );
    } else {
      this.gsTargetLine.setEnabled(false);
    }
  }

  private buildPowerUI(): void {
    // Sleek glass-capsule 3D power gauge bar floating cleanly beside the cue shaft (zero ball overlap!)
    const mesh = new Mesh('powerUI', this.scene);
    const x0 = -0.235;
    const x1 = -0.068;
    const z0 = -0.031;
    const z1 = -0.022;
    const vd = new VertexData();
    vd.positions = [x0, 0.01, z0, x1, 0.01, z0, x1, 0.01, z1, x0, 0.01, z1];
    vd.uvs = [0, 0, 1, 0, 1, 1, 0, 1];
    vd.indices = [0, 1, 2, 0, 2, 3];
    vd.applyToMesh(mesh);

    const mat = new ShaderMaterial(
      'powerUIMat',
      this.scene,
      { vertex: 'powerview', fragment: 'powerview' },
      {
        attributes: ['position', 'uv'],
        uniforms: ['world', 'viewProjection', 'alpha', 'power'],
        needAlphaBlending: true,
      }
    );
    mat.setFloat('alpha', 0);
    mat.setFloat('power', 0.5);
    mat.backFaceCulling = false;
    mesh.material = mat;
    mesh.renderingGroupId = 1;
    mesh.isPickable = false;
    mesh.setEnabled(false);

    this.powerMesh = mesh;
    this.powerMat = mat;
  }

  public syncPowerUI(
    visible: boolean,
    percent: number,
    alpha: number,
    cuePos: Vector3,
    angleH: number
  ): void {
    if (!visible || alpha <= 0.01) {
      this.powerMesh.setEnabled(false);
      return;
    }
    this.powerMesh.setEnabled(true);
    this.powerMesh.position.set(cuePos.x, cuePos.y + 0.008, cuePos.z);
    this.powerMesh.rotation.y = -angleH;
    this.powerMat.setFloat('alpha', alpha);
    this.powerMat.setFloat('power', percent);
  }

  private buildRespotIcons(): void {
    const y = PLAY_AREA.y + 0.003;
    const mk = (name: string, size: number, frame: 'respot0' | 'respot1') => {
      const m = MeshBuilder.CreatePlane(name, { size }, this.scene);
      m.rotation.x = Math.PI / 2;
      m.position.y = y;
      const mat = new StandardMaterial(`${name}Mat`, this.scene);
      const tex = this.assets.tableUI;
      mat.diffuseTexture = tex;
      mat.opacityTexture = tex;
      mat.emissiveColor = new Color3(1, 1, 1);
      mat.disableLighting = true;
      mat.alpha = 0;
      const [u0, v0, u1, v1] = getAtlasUVs(frame, true);
      const uvArr = [u0, v0, u1, v0, u1, v1, u0, v1];
      m.setVerticesData('uv', uvArr);
      m.material = mat;
      m.isPickable = false;
      m.setEnabled(false);
      return { m, mat };
    };
    const r0 = mk('respot0', 0.11, 'respot0');
    const r1 = mk('respot1', 0.08, 'respot1');
    this.respot0 = r0.m;
    this.respotMat0 = r0.mat;
    this.respot1 = r1.m;
    this.respotMat1 = r1.mat;
  }

  public showRespotIcon(x: number, z: number, valid: boolean): void {
    const c = valid ? PALETTE.GREEN : PALETTE.RED;
    this.respotAngle += 0.06;
    this.respot0.setEnabled(true);
    this.respot1.setEnabled(true);
    this.respot0.position.set(x, PLAY_AREA.y + 0.003, z);
    this.respot1.position.set(x, PLAY_AREA.y + 0.0032, z);
    this.respot0.rotation.y = this.respotAngle;
    this.respotMat0.emissiveColor.set(c[0], c[1], c[2]);
    this.respotMat1.emissiveColor.set(c[0], c[1], c[2]);
    this.respotMat0.diffuseColor.set(c[0], c[1], c[2]);
    this.respotMat1.diffuseColor.set(c[0], c[1], c[2]);
    this.respotMat0.alpha = 0.85;
    this.respotMat1.alpha = 0.85;
  }

  public hideRespotIcon(): void {
    this.respot0.setEnabled(false);
    this.respot1.setEnabled(false);
  }

  public applyOpponentStickPose(cuePos: Vector3, pose: AimPose | null): void {
    if (!pose || !pose.isAiming) {
      this.opponentStick.setEnabled(false);
      return;
    }
    this.opponentStick.setEnabled(true);
    const gap = STICK_SPECS.defaultGap - pose.pullback * STICK_SPECS.maxPullback;
    const cosH = Math.cos(pose.angleH);
    const sinH = Math.sin(pose.angleH);
    const cosV = Math.cos(pose.angleV);
    const sinV = Math.sin(pose.angleV);
    // Aim direction vector
    const dx = cosH * cosV;
    const dy = -sinV;
    const dz = sinH * cosV;
    // Tip lateral offset (side spin & top/bottom spin)
    const rx = -sinH;
    const rz = cosH;
    const tipDist = PHYSICS.ballRadius + STICK_SPECS.tipRadius - gap;
    this.opponentStick.position.set(
      cuePos.x - dx * tipDist + rx * pose.tipX,
      cuePos.y - dy * tipDist + pose.tipY,
      cuePos.z - dz * tipDist + rz * pose.tipX
    );
    this.opponentStick.rotation.set(0, -pose.angleH, -pose.angleV);
  }

  public setTargetOpacity(v: number): void {
    this._targetOpacity = v;
  }

  public tickFade(dt: number): void {
    if (Math.abs(this._opacity - this._targetOpacity) > 0.002) {
      const speed = 2.6;
      if (this._opacity < this._targetOpacity) {
        this._opacity = Math.min(this._targetOpacity, this._opacity + dt * speed);
      } else {
        this._opacity = Math.max(this._targetOpacity, this._opacity - dt * speed);
      }
      this.canvas.style.opacity = this._opacity.toFixed(3);
      this.canvas.style.visibility = this._opacity > 0.01 ? 'inherit' : 'hidden';
    }
  }

  public pickTablePoint(clientX: number, clientY: number): Vector3 | null {
    const rect = this.canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const ray = this.scene.createPickingRay(x, y, null, this.camera);
    if (Math.abs(ray.direction.y) < 1e-5) return null;
    const t = (PLAY_AREA.y - ray.origin.y) / ray.direction.y;
    if (t < 0 || t > 20) return null;
    return ray.origin.add(ray.direction.scale(t));
  }

  public render(): void {
    this.updateCarpetUniforms();
    this.scene.render();
  }

  public resize(): void {
    this.engine.resize();
  }

  public dispose(): void {
    this.engine.dispose();
  }

  public getCueBallMesh(): AbstractMesh | null {
    return this.ballVisuals[0]?.mesh ?? null;
  }
}
