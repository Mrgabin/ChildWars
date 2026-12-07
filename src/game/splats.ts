import * as THREE from 'three';
import { DecalGeometry } from 'three/addons/geometries/DecalGeometry.js';
import type { BombProp } from './bomb';
import { getBombVariant, type BombVariantId } from './bombVariants';
import type { PropProjectileHit, RandomPropManager } from './props';
import type { RemotePlayerHit, RemotePlayerManager } from './remotePlayers';
import type { GraphicsQuality, GrenadeQuality } from './types';
import type { LoadedMap } from './world';

const SPLAT_PALETTE = [
  0x22d3ee, // cyan eau vif
  0x38bdf8, // bleu ciel
  0x2dd4bf, // turquoise
  0x60a5fa, // bleu azur
  0xa78bfa, // violet lavande
  0xf472b6, // rose vif
  0xfbbf24, // ambre doré
  0x4ade80, // vert menthe
];

const CONFETTI_PALETTE = [
  0xf43f5e, // rose vif
  0xfacc15, // jaune or
  0x22d3ee, // cyan
  0x4ade80, // vert
  0xa855f7, // violet
  0xfb923c, // orange
  0x38bdf8, // bleu ciel
  0xf472b6, // magenta
];

interface ActivePearl {
  mesh: THREE.Mesh;
  material: THREE.MeshStandardMaterial;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  color: number;
  age: number;
  fromRemote: boolean;
}

interface ActiveDecal {
  mesh: THREE.Mesh;
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  sharedMaterial?: boolean;
  createdAt: number;
}

interface ActiveSmokePuff {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  vel: THREE.Vector3;
  age: number;
  maxAge: number;
  startScale: number;
  endScale: number;
  startOpacity: number;
}

interface ActiveExplosionLightSlot {
  light: THREE.PointLight;
  active: boolean;
  age: number;
  maxAge: number;
  peakIntensity: number;
}

interface ActiveShockwave {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  age: number;
  maxAge: number;
  startScale: number;
  endScale: number;
}

interface SparkSlot {
  active: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  maxAge: number;
  baseScale: number;
  vortexCenter: THREE.Vector3 | null;
}

interface ConfettiSlot {
  active: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  rotX: number;
  rotY: number;
  rotZ: number;
  spinX: number;
  spinY: number;
  spinZ: number;
  flutterPhase: number;
  flutterFreq: number;
  scale: number;
  age: number;
  maxAge: number;
}

export type HazardZoneKind =
  | 'slime'
  | 'electric'
  | 'cryo'
  | 'vortex'
  | 'fire'
  | 'toxic'
  | 'heal';

export interface HazardZoneState {
  id: number;
  kind: HazardZoneKind;
  center: THREE.Vector3;
  radius: number;
  age: number;
  maxAge: number;
  group: THREE.Group;
  ringMesh: THREE.Mesh;
  discMesh: THREE.Mesh;
  ringMat: THREE.MeshBasicMaterial;
  discMat: THREE.MeshBasicMaterial;
  extraMaterials: THREE.Material[];
  slimeDome?: THREE.Mesh;
  slimeCore?: THREE.Mesh;
  slimeBubbles?: { mesh: THREE.Mesh; baseX: number; baseY: number; baseZ: number; phase: number }[];
  vortexGroup?: THREE.Group;
  vortexDisk?: THREE.Mesh;
  vortexLensing?: THREE.Mesh;
  vortexHalo?: THREE.Mesh;
  electricBolts?: THREE.LineSegments[];
  toxicBubbles?: { mesh: THREE.Mesh; baseX: number; baseZ: number; phase: number; speed: number }[];
  healRing?: THREE.Mesh;
  particleTimer: number;
  fromRemote: boolean;
}

export interface HazardZoneEffectSummary {
  inSlime: boolean;
  inCryo: boolean;
  inElectric: boolean;
  inFire: boolean;
  inToxic: boolean;
  inHeal: boolean;
  vortexPull: THREE.Vector3 | null;
}

export interface VortexCenterInfo {
  center: THREE.Vector3;
  radius: number;
}

const _ray = new THREE.Ray();
const _stepVec = new THREE.Vector3();
const _rayDir = new THREE.Vector3();
const _lookTarget = new THREE.Vector3();
const _decalBox = new THREE.Box3();
const _v0 = new THREE.Vector3();
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _e1 = new THREE.Vector3();
const _e2 = new THREE.Vector3();
const _triNormal = new THREE.Vector3();
const _hitNormal = new THREE.Vector3();
const _helper = new THREE.Object3D();
const _invMatrix = new THREE.Matrix4();
const _instDummy = new THREE.Object3D();
const _instColor = new THREE.Color();
const _vortexPullVec = new THREE.Vector3();
const _vortexTangent = new THREE.Vector3();

function createRandomSplatTexture(seed: number): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return new THREE.CanvasTexture(canvas);
  }

  let s = (seed + 1) * 9301 + 49297;
  const rand = () => {
    s = (s * 9301 + 49297) % 233280;
    return s / 233280;
  };

  const cx = size * 0.5;
  const cy = size * 0.5;
  ctx.clearRect(0, 0, size, size);

  const pointsCount = 24 + Math.floor(rand() * 8);
  const baseRadius = size * (0.24 + rand() * 0.05);
  const lobePhase1 = rand() * Math.PI * 2;
  const lobePhase2 = rand() * Math.PI * 2;
  const lobeFreq1 = 3 + Math.floor(rand() * 3);
  const lobeFreq2 = 5 + Math.floor(rand() * 4);

  const pts: { x: number; y: number }[] = [];
  for (let i = 0; i < pointsCount; i++) {
    const angle = (i / pointsCount) * Math.PI * 2;
    const wave =
      Math.sin(angle * lobeFreq1 + lobePhase1) * 0.22 +
      Math.cos(angle * lobeFreq2 + lobePhase2) * 0.16;
    const spike = rand() < 0.24 ? 0.2 + rand() * 0.32 : (rand() - 0.5) * 0.18;
    const r = Math.max(baseRadius * 0.45, Math.min(size * 0.44, baseRadius * (1 + wave + spike)));
    pts.push({
      x: cx + Math.cos(angle) * r,
      y: cy + Math.sin(angle) * r,
    });
  }

  const grad = ctx.createRadialGradient(cx, cy, baseRadius * 0.15, cx, cy, size * 0.46);
  grad.addColorStop(0, 'rgba(255, 255, 255, 0.88)');
  grad.addColorStop(0.65, 'rgba(255, 255, 255, 0.96)');
  grad.addColorStop(1, 'rgba(255, 255, 255, 0.82)');

  ctx.fillStyle = grad;
  ctx.beginPath();
  const last = pts[pts.length - 1];
  const first = pts[0];
  ctx.moveTo((last.x + first.x) * 0.5, (last.y + first.y) * 0.5);
  for (let i = 0; i < pts.length; i++) {
    const curr = pts[i];
    const next = pts[(i + 1) % pts.length];
    const midX = (curr.x + next.x) * 0.5;
    const midY = (curr.y + next.y) * 0.5;
    ctx.quadraticCurveTo(curr.x, curr.y, midX, midY);
  }
  ctx.closePath();
  ctx.fill();

  const drops = 8 + Math.floor(rand() * 7);
  for (let d = 0; d < drops; d++) {
    const angle = rand() * Math.PI * 2;
    const dist = baseRadius * (1.05 + rand() * 0.72);
    const dx = cx + Math.cos(angle) * dist;
    const dy = cy + Math.sin(angle) * dist;
    const rx = 3 + rand() * 8;
    const ry = 2 + rand() * 5;

    ctx.save();
    ctx.translate(dx, dy);
    ctx.rotate(angle);
    ctx.fillStyle = `rgba(255, 255, 255, ${(0.72 + rand() * 0.25).toFixed(2)})`;
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createSootTexture(seed: number): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return new THREE.CanvasTexture(canvas);
  }

  let s = (seed + 11) * 7919 + 31337;
  const rand = () => {
    s = (s * 9301 + 49297) % 233280;
    return s / 233280;
  };

  const cx = size * 0.5;
  const cy = size * 0.5;
  ctx.clearRect(0, 0, size, size);

  const puffs = 10;
  for (let i = 0; i < puffs; i++) {
    const angle = (i / puffs) * Math.PI * 2 + rand() * 0.6;
    const dist = i === 0 ? 0 : size * (0.06 + rand() * 0.17);
    const px = cx + Math.cos(angle) * dist;
    const py = cy + Math.sin(angle) * dist;
    const r = size * (i === 0 ? 0.34 : 0.16 + rand() * 0.14);

    const grad = ctx.createRadialGradient(px, py, r * 0.08, px, py, r);
    const peakAlpha = i === 0 ? 0.85 : 0.48 + rand() * 0.25;
    grad.addColorStop(0, `rgba(255, 255, 255, ${peakAlpha.toFixed(2)})`);
    grad.addColorStop(0.45, `rgba(255, 255, 255, ${(peakAlpha * 0.55).toFixed(2)})`);
    grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(px, py, r, 0, Math.PI * 2);
    ctx.fill();
  }

  const specks = 42;
  for (let i = 0; i < specks; i++) {
    const angle = rand() * Math.PI * 2;
    const dist = size * (0.14 + rand() * 0.31);
    const sx = cx + Math.cos(angle) * dist;
    const sy = cy + Math.sin(angle) * dist;
    const rx = 2 + rand() * 8;
    const ry = 1 + rand() * 3.5;

    ctx.save();
    ctx.translate(sx, sy);
    ctx.rotate(angle);
    ctx.fillStyle = `rgba(255, 255, 255, ${(0.18 + rand() * 0.35).toFixed(2)})`;
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createAccretionDiskTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return new THREE.CanvasTexture(canvas);
  }

  const cx = size * 0.5;
  const cy = size * 0.5;
  ctx.clearRect(0, 0, size, size);

  const grad = ctx.createRadialGradient(cx, cy, size * 0.14, cx, cy, size * 0.5);
  grad.addColorStop(0.0, 'rgba(0, 0, 0, 0)');
  grad.addColorStop(0.24, 'rgba(255, 255, 255, 0.96)');
  grad.addColorStop(0.36, 'rgba(232, 121, 249, 0.92)');
  grad.addColorStop(0.55, 'rgba(147, 51, 234, 0.72)');
  grad.addColorStop(0.78, 'rgba(56, 189, 248, 0.36)');
  grad.addColorStop(1.0, 'rgba(15, 23, 42, 0)');

  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // Swirling spiral streaks for rotation readability
  for (let i = 0; i < 22; i++) {
    const startAngle = (i / 22) * Math.PI * 2;
    ctx.strokeStyle =
      i % 3 === 0
        ? 'rgba(255, 255, 255, 0.68)'
        : i % 2 === 0
          ? 'rgba(244, 114, 182, 0.55)'
          : 'rgba(56, 189, 248, 0.48)';
    ctx.lineWidth = 2 + (i % 3);
    ctx.beginPath();
    for (let t = 0; t <= 12; t++) {
      const u = t / 12;
      const r = size * (0.16 + u * 0.3);
      const a = startAngle + u * 2.1;
      const x = cx + Math.cos(a) * r;
      const y = cy + Math.sin(a) * r;
      if (t === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createLightningBoltGeometry(): THREE.BufferGeometry {
  const pts: number[] = [];
  const segs = 6;
  let x = 0;
  let y = 0.08;
  let z = 0;
  for (let i = 0; i < segs; i++) {
    const nextY = y + 0.36;
    const nextX = (Math.random() - 0.5) * 0.55;
    const nextZ = (Math.random() - 0.5) * 0.55;
    pts.push(x, y, z, nextX, nextY, nextZ);
    x = nextX;
    y = nextY;
    z = nextZ;
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  return geom;
}

export class WaterSplatSystem {
  private scene: THREE.Scene;
  private pearlGeometry: THREE.BufferGeometry;
  private smokeGeometry: THREE.BufferGeometry;
  private shockwaveGeometry: THREE.BufferGeometry;
  private sparkGeometry: THREE.BufferGeometry;
  private confettiGeometry: THREE.BufferGeometry;
  private zoneDiscGeometry: THREE.BufferGeometry;
  private zoneRingGeometry: THREE.BufferGeometry;

  // Shared hazard zone geometries
  private slimeDomeGeometry: THREE.BufferGeometry;
  private slimeBubbleGeometry: THREE.BufferGeometry;
  private blackHoleCoreGeometry: THREE.BufferGeometry;
  private blackHoleHaloGeometry: THREE.BufferGeometry;
  private blackHoleDiskGeometry: THREE.BufferGeometry;
  private blackHoleLensingGeometry: THREE.BufferGeometry;
  private cryoSpikeGeometry: THREE.BufferGeometry;
  private electricBoltGeometry: THREE.BufferGeometry;
  private accretionTexture: THREE.CanvasTexture;

  private splatTextures: THREE.CanvasTexture[] = [];
  private sootTextures: THREE.CanvasTexture[] = [];
  private sharedSootMaterials: THREE.MeshBasicMaterial[] = [];

  private pearls: ActivePearl[] = [];
  private decals: ActiveDecal[] = [];
  private ashDecals: ActiveDecal[] = [];
  private smokePuffs: ActiveSmokePuff[] = [];
  private lightPool: ActiveExplosionLightSlot[] = [];
  private shockwaves: ActiveShockwave[] = [];
  private hazardZones: HazardZoneState[] = [];
  private nextHazardId = 1;

  // Instanced Sparks
  private sparkSlots: SparkSlot[] = [];
  private sparkInstancedMat: THREE.MeshBasicMaterial;
  private sparkMesh: THREE.InstancedMesh;
  private sparkCursor = 0;

  // Instanced Confetti
  private confettiSlots: ConfettiSlot[] = [];
  private confettiInstancedMat: THREE.MeshBasicMaterial;
  private confettiMesh: THREE.InstancedMesh;
  private confettiCursor = 0;

  private colorCursor = 0;
  private maxDecals = 150;
  private splatScale = 1;
  private graphicsQuality: GraphicsQuality = 'high';
  private grenadeQuality: GrenadeQuality = 'medium';
  private grenadeFlashLight = true;
  private grenadeDecals = true;

  private static readonly MAX_PEARLS = 80;
  private static readonly MAX_ASH_DECALS = 48;
  private static readonly MAX_SMOKE_PUFFS = 95;
  private static readonly MAX_SHOCKWAVES = 28;
  private static readonly MAX_HAZARD_ZONES = 10;
  private static readonly MAX_SPARKS = 180;
  private static readonly MAX_CONFETTI = 260;
  private static readonly PEARL_SPEED = 28;
  private static readonly PEARL_GRAVITY = -9.5;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.pearlGeometry = new THREE.SphereGeometry(0.022, 10, 8);
    this.pearlGeometry.scale(1, 1, 2.75);
    this.smokeGeometry = new THREE.SphereGeometry(0.32, 9, 7);
    this.shockwaveGeometry = new THREE.RingGeometry(0.68, 1.0, 28);
    this.shockwaveGeometry.rotateX(-Math.PI / 2);
    this.sparkGeometry = new THREE.SphereGeometry(0.024, 6, 5);
    this.sparkGeometry.scale(1, 1, 4.2);
    this.confettiGeometry = new THREE.PlaneGeometry(0.14, 0.07);
    this.zoneDiscGeometry = new THREE.CircleGeometry(1, 28);
    this.zoneDiscGeometry.rotateX(-Math.PI / 2);
    this.zoneRingGeometry = new THREE.RingGeometry(0.86, 1.0, 32);
    this.zoneRingGeometry.rotateX(-Math.PI / 2);

    // Shared 3D hazard geometries
    this.slimeDomeGeometry = new THREE.SphereGeometry(1, 20, 14, 0, Math.PI * 2, 0, Math.PI * 0.56);
    this.slimeBubbleGeometry = new THREE.SphereGeometry(0.24, 10, 8);
    this.blackHoleCoreGeometry = new THREE.SphereGeometry(0.48, 22, 16);
    this.blackHoleHaloGeometry = new THREE.SphereGeometry(0.64, 20, 14);
    this.blackHoleDiskGeometry = new THREE.RingGeometry(0.56, 2.15, 42);
    this.blackHoleDiskGeometry.rotateX(-Math.PI / 2);
    this.blackHoleLensingGeometry = new THREE.TorusGeometry(0.86, 0.045, 10, 40);
    this.cryoSpikeGeometry = new THREE.ConeGeometry(0.22, 1.15, 5);
    this.electricBoltGeometry = createLightningBoltGeometry();
    this.accretionTexture = createAccretionDiskTexture();

    for (let i = 0; i < 8; i++) {
      this.splatTextures.push(createRandomSplatTexture(i));
    }
    for (let i = 0; i < 4; i++) {
      const tex = createSootTexture(i);
      this.sootTextures.push(tex);
      for (const shade of [0x101114, 0x1c1917]) {
        this.sharedSootMaterials.push(
          new THREE.MeshBasicMaterial({
            color: shade,
            map: tex,
            transparent: true,
            opacity: 0.62,
            depthWrite: false,
            side: THREE.DoubleSide,
            polygonOffset: true,
            polygonOffsetFactor: -2,
            polygonOffsetUnits: -2,
          }),
        );
      }
    }

    // InstancedMesh for sparks (1 draw call total regardless of 6-7 explosions)
    this.sparkInstancedMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.96,
      depthWrite: false,
    });
    this.sparkMesh = new THREE.InstancedMesh(
      this.sparkGeometry,
      this.sparkInstancedMat,
      WaterSplatSystem.MAX_SPARKS,
    );
    this.sparkMesh.frustumCulled = false;
    this.sparkMesh.raycast = () => {};
    this.sparkMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    _instDummy.position.set(0, -500, 0);
    _instDummy.scale.setScalar(0);
    _instDummy.updateMatrix();
    _instColor.setHex(0xffffff);
    for (let i = 0; i < WaterSplatSystem.MAX_SPARKS; i++) {
      this.sparkMesh.setMatrixAt(i, _instDummy.matrix);
      this.sparkMesh.setColorAt(i, _instColor);
      this.sparkSlots.push({
        active: false,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        age: 0,
        maxAge: 1,
        baseScale: 1,
        vortexCenter: null,
      });
    }
    this.sparkMesh.instanceMatrix.needsUpdate = true;
    if (this.sparkMesh.instanceColor) this.sparkMesh.instanceColor.needsUpdate = true;
    this.scene.add(this.sparkMesh);

    // InstancedMesh for real tumbling 3D paper confetti (1 draw call total)
    this.confettiInstancedMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      side: THREE.DoubleSide,
    });
    this.confettiMesh = new THREE.InstancedMesh(
      this.confettiGeometry,
      this.confettiInstancedMat,
      WaterSplatSystem.MAX_CONFETTI,
    );
    this.confettiMesh.frustumCulled = false;
    this.confettiMesh.raycast = () => {};
    this.confettiMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < WaterSplatSystem.MAX_CONFETTI; i++) {
      this.confettiMesh.setMatrixAt(i, _instDummy.matrix);
      this.confettiMesh.setColorAt(i, _instColor);
      this.confettiSlots.push({
        active: false,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        rotX: 0,
        rotY: 0,
        rotZ: 0,
        spinX: 0,
        spinY: 0,
        spinZ: 0,
        flutterPhase: 0,
        flutterFreq: 6,
        scale: 1,
        age: 0,
        maxAge: 3,
      });
    }
    this.confettiMesh.instanceMatrix.needsUpdate = true;
    if (this.confettiMesh.instanceColor) this.confettiMesh.instanceColor.needsUpdate = true;
    this.scene.add(this.confettiMesh);

    // Pre-attach persistent PointLights so explosions never trigger mid-frame WebGL shader recompiles
    for (let i = 0; i < 2; i++) {
      const light = new THREE.PointLight(0xff7a1a, 0, 14, 1.6);
      light.position.set(0, -100, 0);
      this.scene.add(light);
      this.lightPool.push({
        light,
        active: false,
        age: 0,
        maxAge: 0.55,
        peakIntensity: 18,
      });
    }
  }

  public setMaxDecals(limit: number): void {
    this.maxDecals = Math.max(10, Math.min(400, Math.round(limit)));
    while (this.decals.length > this.maxDecals) {
      const oldest = this.decals.shift();
      if (oldest) {
        oldest.mesh.removeFromParent();
        oldest.geometry.dispose();
        if (!oldest.sharedMaterial) oldest.material.dispose();
      }
    }
  }

  public getDecalsCount(): number {
    return this.decals.length;
  }

  public getOldestDecal(): { createdAt: number; remove: () => void } | null {
    if (this.decals.length === 0) return null;
    const oldest = this.decals[0];
    return {
      createdAt: oldest.createdAt,
      remove: () => {
        const idx = this.decals.indexOf(oldest);
        if (idx !== -1) {
          this.decals.splice(idx, 1);
        }
        oldest.mesh.removeFromParent();
        oldest.geometry.dispose();
        if (!oldest.sharedMaterial) oldest.material.dispose();
      },
    };
  }

  public setSplatScale(scale: number): void {
    this.splatScale = Math.max(0.4, Math.min(2.5, scale));
  }

  public setExplosionSettings(
    graphicsQuality: GraphicsQuality,
    grenadeQuality: GrenadeQuality,
    grenadeFlashLight: boolean,
    grenadeDecals: boolean,
  ): void {
    this.graphicsQuality = graphicsQuality;
    this.grenadeQuality = grenadeQuality;
    this.grenadeFlashLight = grenadeFlashLight;
    this.grenadeDecals = grenadeDecals;
    if (!grenadeFlashLight) {
      for (const slot of this.lightPool) {
        slot.active = false;
        slot.light.intensity = 0;
      }
    }
  }

  private getEffectiveBlastTier(): 'low' | 'medium' | 'high' {
    if (this.graphicsQuality === 'low' || this.grenadeQuality === 'low') return 'low';
    if (this.graphicsQuality === 'medium' || this.grenadeQuality === 'medium') return 'medium';
    return 'high';
  }

  private pushShockwave(
    origin: THREE.Vector3,
    color: number,
    endScale: number,
    maxAge = 0.42,
    yOffset = 0.08,
  ): void {
    while (this.shockwaves.length >= WaterSplatSystem.MAX_SHOCKWAVES) {
      const oldest = this.shockwaves.shift();
      if (oldest) {
        oldest.mesh.removeFromParent();
        oldest.material.dispose();
      }
    }
    const mat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.88,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(this.shockwaveGeometry, mat);
    mesh.position.set(origin.x, origin.y + yOffset, origin.z);
    mesh.scale.setScalar(0.35);
    mesh.raycast = () => {};
    this.scene.add(mesh);
    this.shockwaves.push({
      mesh,
      material: mat,
      age: 0,
      maxAge,
      startScale: 0.35,
      endScale,
    });
  }

  private pushSmokePuff(
    color: number,
    pos: THREE.Vector3,
    vel: THREE.Vector3,
    maxAge: number,
    startScale: number,
    endScale: number,
    startOpacity: number,
  ): void {
    while (this.smokePuffs.length >= WaterSplatSystem.MAX_SMOKE_PUFFS) {
      const oldest = this.smokePuffs.shift();
      if (oldest) {
        oldest.mesh.removeFromParent();
        oldest.material.dispose();
      }
    }
    const mat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: startOpacity,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(this.smokeGeometry, mat);
    mesh.position.copy(pos);
    mesh.scale.setScalar(startScale);
    mesh.raycast = () => {};
    this.scene.add(mesh);
    this.smokePuffs.push({
      mesh,
      material: mat,
      vel,
      age: 0,
      maxAge,
      startScale,
      endScale,
      startOpacity,
    });
  }

  private emitSparkBurst(
    origin: THREE.Vector3,
    colors: number[],
    count: number,
    minSpeed: number,
    maxSpeed: number,
    scale = 1,
  ): void {
    const sDir = new THREE.Vector3();
    for (let i = 0; i < count; i++) {
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(THREE.MathUtils.lerp(-0.32, 0.96, Math.random()));
      sDir
        .set(Math.sin(phi) * Math.cos(theta), Math.cos(phi), Math.sin(phi) * Math.sin(theta))
        .normalize();

      const slotIdx = this.sparkCursor;
      this.sparkCursor = (this.sparkCursor + 1) % WaterSplatSystem.MAX_SPARKS;
      const slot = this.sparkSlots[slotIdx];
      slot.active = true;
      slot.pos.copy(origin).addScaledVector(sDir, 0.14);
      slot.vel.copy(sDir).multiplyScalar(minSpeed + Math.random() * (maxSpeed - minSpeed));
      slot.age = 0;
      slot.maxAge = 0.42 + Math.random() * 0.5;
      slot.baseScale = scale;
      slot.vortexCenter = null;

      _instColor.setHex(colors[i % colors.length]);
      this.sparkMesh.setColorAt(slotIdx, _instColor);
    }
    if (this.sparkMesh.instanceColor) {
      this.sparkMesh.instanceColor.needsUpdate = true;
    }
  }

  private emitVortexSuckParticle(holeCenter: THREE.Vector3, radius: number): void {
    const slotIdx = this.sparkCursor;
    this.sparkCursor = (this.sparkCursor + 1) % WaterSplatSystem.MAX_SPARKS;
    const slot = this.sparkSlots[slotIdx];

    const ang = Math.random() * Math.PI * 2;
    const dist = radius * (0.42 + Math.random() * 0.56);
    const yOff = (Math.random() - 0.3) * 1.9;
    slot.active = true;
    slot.pos.set(
      holeCenter.x + Math.cos(ang) * dist,
      holeCenter.y + yOff,
      holeCenter.z + Math.sin(ang) * dist,
    );
    // Initial tangential + slight inward swirl velocity
    const tangentSpeed = 5.5 + Math.random() * 4.5;
    slot.vel.set(-Math.sin(ang) * tangentSpeed, -yOff * 0.8, Math.cos(ang) * tangentSpeed);
    slot.age = 0;
    slot.maxAge = 0.72 + Math.random() * 0.45;
    slot.baseScale = 1.25;
    slot.vortexCenter = holeCenter;

    const palette = [0xe879f9, 0xc084fc, 0x38bdf8, 0xffffff];
    _instColor.setHex(palette[Math.floor(Math.random() * palette.length)]);
    this.sparkMesh.setColorAt(slotIdx, _instColor);
    if (this.sparkMesh.instanceColor) {
      this.sparkMesh.instanceColor.needsUpdate = true;
    }
  }

  private emitConfettiBurst(origin: THREE.Vector3, count: number): void {
    const dir = new THREE.Vector3();
    for (let i = 0; i < count; i++) {
      const slotIdx = this.confettiCursor;
      this.confettiCursor = (this.confettiCursor + 1) % WaterSplatSystem.MAX_CONFETTI;
      const slot = this.confettiSlots[slotIdx];

      const ang = Math.random() * Math.PI * 2;
      const upBias = 0.35 + Math.random() * 0.65;
      const horizSpread = Math.sqrt(Math.max(0.05, 1 - upBias * upBias));
      dir.set(Math.cos(ang) * horizSpread, upBias, Math.sin(ang) * horizSpread).normalize();

      const speed = 7.5 + Math.random() * 11.5;
      slot.active = true;
      slot.pos.copy(origin).add(new THREE.Vector3(0, 0.25, 0));
      slot.vel.copy(dir).multiplyScalar(speed);
      slot.rotX = Math.random() * Math.PI * 2;
      slot.rotY = Math.random() * Math.PI * 2;
      slot.rotZ = Math.random() * Math.PI * 2;
      slot.spinX = (Math.random() - 0.5) * 18;
      slot.spinY = (Math.random() - 0.5) * 18;
      slot.spinZ = (Math.random() - 0.5) * 18;
      slot.flutterPhase = Math.random() * Math.PI * 2;
      slot.flutterFreq = 5 + Math.random() * 6;
      slot.scale = 0.85 + Math.random() * 0.65;
      slot.age = 0;
      slot.maxAge = 2.6 + Math.random() * 1.4;

      _instColor.setHex(CONFETTI_PALETTE[i % CONFETTI_PALETTE.length]);
      this.confettiMesh.setColorAt(slotIdx, _instColor);
    }
    if (this.confettiMesh.instanceColor) {
      this.confettiMesh.instanceColor.needsUpdate = true;
    }
  }

  public spawnShot(origin: THREE.Vector3, direction: THREE.Vector3, fromRemote = false): void {
    if (this.pearls.length >= WaterSplatSystem.MAX_PEARLS) {
      this.removePearlAt(0);
    }

    const color = SPLAT_PALETTE[this.colorCursor % SPLAT_PALETTE.length];
    this.colorCursor += 1;

    const material = new THREE.MeshStandardMaterial({
      color,
      emissive: color,
      emissiveIntensity: 0.35,
      roughness: 0.14,
      metalness: 0.05,
      transparent: true,
      opacity: 0.92,
    });

    const mesh = new THREE.Mesh(this.pearlGeometry, material);
    mesh.position.copy(origin);
    _lookTarget.copy(origin).add(direction);
    mesh.lookAt(_lookTarget);
    this.scene.add(mesh);

    this.pearls.push({
      mesh,
      material,
      pos: origin.clone(),
      vel: direction.clone().normalize().multiplyScalar(WaterSplatSystem.PEARL_SPEED),
      color,
      age: 0,
      fromRemote,
    });
  }

  public spawnExplosion(
    origin: THREE.Vector3,
    map: LoadedMap,
    _randomProps?: RandomPropManager | null,
  ): void {
    const tier = this.getEffectiveBlastTier();

    if (this.grenadeFlashLight) {
      const slot =
        this.lightPool.find((s) => !s.active) ??
        this.lightPool.reduce((oldest, cur) => (cur.age > oldest.age ? cur : oldest));
      slot.light.color.setHex(0xff7a1a);
      slot.light.position.set(origin.x, origin.y + 0.35, origin.z);
      slot.light.intensity = 18;
      slot.active = true;
      slot.age = 0;
      slot.maxAge = 0.55;
      slot.peakIntensity = 18;
    }

    this.pushShockwave(origin, 0xffc864, 5.8, 0.38);

    // White-hot inner core flash
    this.pushSmokePuff(0xfff0b3, origin.clone(), new THREE.Vector3(0, 0.7, 0), 0.28, 0.75, 4.4, 0.96);

    const flameColors = [0xff5500, 0xff7b00, 0xffa61a, 0xef4444];
    const flameCount = tier === 'low' ? 4 : tier === 'medium' ? 7 : 10;
    for (let i = 0; i < flameCount; i++) {
      const ang = (i / flameCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.45;
      const spd = 1.6 + Math.random() * 4.2;
      this.pushSmokePuff(
        flameColors[i % flameColors.length],
        new THREE.Vector3(
          origin.x + (Math.random() - 0.5) * 0.42,
          origin.y + Math.random() * 0.3,
          origin.z + (Math.random() - 0.5) * 0.42,
        ),
        new THREE.Vector3(Math.cos(ang) * spd, 1.8 + Math.random() * 3.6, Math.sin(ang) * spd),
        0.42 + Math.random() * 0.3,
        0.7 + Math.random() * 0.5,
        3.0 + Math.random() * 1.7,
        0.9,
      );
    }

    const sparkCount = tier === 'low' ? 8 : tier === 'medium' ? 14 : 22;
    this.emitSparkBurst(origin, [0xffd166, 0xff7b1a], sparkCount, 11, 25);

    const smokeCount = tier === 'low' ? 4 : tier === 'medium' ? 7 : 11;
    for (let i = 0; i < smokeCount; i++) {
      const dark = Math.random() < 0.72;
      const ang = Math.random() * Math.PI * 2;
      const spd = 1.4 + Math.random() * 4.0;
      this.pushSmokePuff(
        dark ? 0x16161a : 0x36322f,
        new THREE.Vector3(
          origin.x + (Math.random() - 0.5) * 0.55,
          origin.y + Math.random() * 0.35,
          origin.z + (Math.random() - 0.5) * 0.55,
        ),
        new THREE.Vector3(Math.cos(ang) * spd, 1.2 + Math.random() * 2.4, Math.sin(ang) * spd),
        1.4 + Math.random() * 0.9,
        0.8 + Math.random() * 0.6,
        3.4 + Math.random() * 2.0,
        0.56 + Math.random() * 0.2,
      );
    }

    // Burst of flying paint pearls in 3D
    const dir = new THREE.Vector3();
    const pearlCount = tier === 'low' ? 7 : tier === 'medium' ? 13 : 20;
    for (let i = 0; i < pearlCount; i++) {
      if (this.pearls.length >= WaterSplatSystem.MAX_PEARLS) {
        this.removePearlAt(0);
      }
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(THREE.MathUtils.lerp(-0.45, 0.96, Math.random()));
      dir
        .set(Math.sin(phi) * Math.cos(theta), Math.cos(phi), Math.sin(phi) * Math.sin(theta))
        .normalize();

      const color = SPLAT_PALETTE[this.colorCursor % SPLAT_PALETTE.length];
      this.colorCursor += 1;

      const material = new THREE.MeshStandardMaterial({
        color,
        emissive: color,
        emissiveIntensity: 0.4,
        roughness: 0.14,
        metalness: 0.05,
        transparent: true,
        opacity: 0.95,
      });

      const startPos = origin.clone().addScaledVector(dir, 0.12);
      const mesh = new THREE.Mesh(this.pearlGeometry, material);
      mesh.position.copy(startPos);
      _lookTarget.copy(startPos).add(dir);
      mesh.lookAt(_lookTarget);
      this.scene.add(mesh);

      const speed = 10 + Math.random() * 16;
      this.pearls.push({
        mesh,
        material,
        pos: startPos,
        vel: dir.clone().multiplyScalar(speed),
        color,
        age: 0,
        fromRemote: false,
      });
    }

    if (!this.grenadeDecals) return;

    // Radial ash/soot dispersion (map BVH only + shared soot materials = zero shader stall)
    const ashOrigin = origin.clone();
    ashOrigin.y += 0.12;
    const ashRays = tier === 'low' ? 3 : tier === 'medium' ? 5 : 8;
    for (let i = 0; i < ashRays; i++) {
      if (i < 2) {
        const a = i * Math.PI + Math.random() * 0.6;
        dir.set(Math.cos(a) * 0.35, -0.94, Math.sin(a) * 0.35).normalize();
      } else {
        const theta = Math.random() * Math.PI * 2;
        const phi = Math.acos(THREE.MathUtils.lerp(-0.92, 0.82, Math.random()));
        dir
          .set(Math.sin(phi) * Math.cos(theta), Math.cos(phi), Math.sin(phi) * Math.sin(theta))
          .normalize();
      }

      _ray.set(ashOrigin, dir);
      const hit = map.bvh.raycastFirst(_ray, THREE.DoubleSide);
      const maxAshDist = 5.6;
      if (hit && hit.distance <= maxAshDist) {
        if (hit.face) {
          _hitNormal.copy(hit.face.normal);
          if (_hitNormal.dot(dir) > 0) _hitNormal.negate();
        } else {
          _hitNormal.copy(dir).negate();
        }
        _hitNormal.normalize();
        const falloff = Math.max(0.3, 1 - hit.distance / maxAshDist);
        this.createAshDecal(hit.point, _hitNormal, falloff, map);
      }
    }

    // Close-range paint splatters in the blast zone
    const splatRays = tier === 'low' ? 2 : tier === 'medium' ? 4 : 6;
    for (let i = 0; i < splatRays; i++) {
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(THREE.MathUtils.lerp(-0.88, 0.85, Math.random()));
      dir
        .set(Math.sin(phi) * Math.cos(theta), Math.cos(phi), Math.sin(phi) * Math.sin(theta))
        .normalize();
      _ray.set(ashOrigin, dir);
      const hit = map.bvh.raycastFirst(_ray, THREE.DoubleSide);
      if (hit && hit.distance <= 4.6) {
        if (hit.face) {
          _hitNormal.copy(hit.face.normal);
          if (_hitNormal.dot(dir) > 0) _hitNormal.negate();
        } else {
          _hitNormal.copy(dir).negate();
        }
        _hitNormal.normalize();
        const color = SPLAT_PALETTE[this.colorCursor % SPLAT_PALETTE.length];
        this.colorCursor += 1;
        this.createConformalSplat(hit.point, _hitNormal, color, map);
      }
    }
  }

  public spawnVariantExplosion(
    variantId: BombVariantId,
    origin: THREE.Vector3,
    map: LoadedMap,
    randomProps?: RandomPropManager | null,
    fromRemote = false,
  ): void {
    if (variantId === 'classic') {
      this.spawnExplosion(origin, map, randomProps);
      return;
    }

    const def = getBombVariant(variantId);
    const tier = this.getEffectiveBlastTier();

    if (this.grenadeFlashLight) {
      const slot =
        this.lightPool.find((s) => !s.active) ??
        this.lightPool.reduce((oldest, cur) => (cur.age > oldest.age ? cur : oldest));
      slot.light.color.setHex(def.lightColor);
      slot.light.position.set(origin.x, origin.y + 0.4, origin.z);
      slot.light.intensity = variantId === 'flash' ? 32 : variantId === 'mega' ? 24 : 15;
      slot.active = true;
      slot.age = 0;
      slot.maxAge = variantId === 'flash' ? 0.45 : 0.6;
      slot.peakIntensity = slot.light.intensity;
    }

    switch (variantId) {
      case 'smoke': {
        this.pushShockwave(origin, 0xcbd5e1, 6.2, 0.5);
        const count = tier === 'low' ? 14 : tier === 'medium' ? 22 : 30;
        for (let i = 0; i < count; i++) {
          const ang = Math.random() * Math.PI * 2;
          const dist = Math.random() * 2.4;
          const p = new THREE.Vector3(
            origin.x + Math.cos(ang) * dist,
            origin.y + 0.15 + Math.random() * 1.4,
            origin.z + Math.sin(ang) * dist,
          );
          const v = new THREE.Vector3(
            Math.cos(ang) * (0.4 + Math.random() * 1.2),
            0.22 + Math.random() * 0.45,
            Math.sin(ang) * (0.4 + Math.random() * 1.2),
          );
          this.pushSmokePuff(
            i % 3 === 0 ? 0xe2e8f0 : i % 2 === 0 ? 0x94a3b8 : 0x64748b,
            p,
            v,
            6.5 + Math.random() * 2.2,
            1.6 + Math.random() * 0.9,
            5.0 + Math.random() * 2.5,
            0.82,
          );
        }
        break;
      }

      case 'paint': {
        this.pushShockwave(origin, 0xf472b6, 6.4, 0.4);
        this.pushShockwave(origin, 0x22d3ee, 4.8, 0.34, 0.18);
        const dir = new THREE.Vector3();
        const count = tier === 'low' ? 20 : tier === 'medium' ? 34 : 48;
        for (let i = 0; i < count; i++) {
          if (this.pearls.length >= WaterSplatSystem.MAX_PEARLS) {
            this.removePearlAt(0);
          }
          const theta = Math.random() * Math.PI * 2;
          const phi = Math.acos(THREE.MathUtils.lerp(-0.4, 0.96, Math.random()));
          dir
            .set(Math.sin(phi) * Math.cos(theta), Math.cos(phi), Math.sin(phi) * Math.sin(theta))
            .normalize();
          const color = SPLAT_PALETTE[i % SPLAT_PALETTE.length];
          const mat = new THREE.MeshStandardMaterial({
            color,
            emissive: color,
            emissiveIntensity: 0.42,
            roughness: 0.14,
            metalness: 0.05,
            transparent: true,
            opacity: 0.95,
          });
          const startPos = origin.clone().addScaledVector(dir, 0.12);
          const mesh = new THREE.Mesh(this.pearlGeometry, mat);
          mesh.position.copy(startPos);
          _lookTarget.copy(startPos).add(dir);
          mesh.lookAt(_lookTarget);
          this.scene.add(mesh);
          this.pearls.push({
            mesh,
            material: mat,
            pos: startPos,
            vel: dir.clone().multiplyScalar(9 + Math.random() * 16),
            color,
            age: 0,
            fromRemote,
          });
        }
        if (this.grenadeDecals) {
          const decalRays = tier === 'low' ? 6 : 10;
          for (let i = 0; i < decalRays; i++) {
            const theta = Math.random() * Math.PI * 2;
            const phi = Math.acos(THREE.MathUtils.lerp(-0.92, 0.78, Math.random()));
            dir
              .set(Math.sin(phi) * Math.cos(theta), Math.cos(phi), Math.sin(phi) * Math.sin(theta))
              .normalize();
            _ray.set(origin.clone().add(new THREE.Vector3(0, 0.15, 0)), dir);
            const hit = map.bvh.raycastFirst(_ray, THREE.DoubleSide);
            if (hit && hit.distance <= 5.4) {
              if (hit.face) {
                _hitNormal.copy(hit.face.normal);
                if (_hitNormal.dot(dir) > 0) _hitNormal.negate();
              } else {
                _hitNormal.copy(dir).negate();
              }
              _hitNormal.normalize();
              this.createConformalSplat(
                hit.point,
                _hitNormal,
                SPLAT_PALETTE[i % SPLAT_PALETTE.length],
                map,
              );
            }
          }
        }
        break;
      }

      case 'speed': {
        this.pushShockwave(origin, 0x22d3ee, 6.2, 0.45);
        this.pushShockwave(origin, 0x67e8f9, 4.5, 0.35, 0.32);
        this.emitSparkBurst(origin, [0x22d3ee, 0x06b6d4, 0xffffff], 22, 10, 20);
        this.pushSmokePuff(0x22d3ee, origin.clone(), new THREE.Vector3(0, 1.4, 0), 0.45, 0.8, 3.6, 0.65);
        break;
      }

      case 'slime': {
        this.pushShockwave(origin, 0xa3e635, 6.4, 0.48);
        this.pushShockwave(origin, 0x4d7c0f, 4.8, 0.38, 0.25);
        this.emitSparkBurst(origin, [0x84cc16, 0xbef264, 0x4d7c0f], 24, 6, 15, 1.35);
        for (let i = 0; i < 6; i++) {
          const ang = (i / 6) * Math.PI * 2;
          this.pushSmokePuff(
            i % 2 === 0 ? 0x84cc16 : 0xbef264,
            origin.clone().add(new THREE.Vector3(Math.cos(ang) * 0.4, 0.3, Math.sin(ang) * 0.4)),
            new THREE.Vector3(Math.cos(ang) * 2.4, 2.2 + Math.random() * 1.4, Math.sin(ang) * 2.4),
            0.75,
            0.45,
            1.4,
            0.75,
          );
        }
        this.spawnHazardZone('slime', origin, 5.2, 6.5, 0x84cc16, 0xbef264, map, fromRemote);
        break;
      }

      case 'electric': {
        this.pushShockwave(origin, 0x38bdf8, 6.8, 0.32);
        this.pushShockwave(origin, 0xffffff, 5.0, 0.24, 0.22);
        this.emitSparkBurst(origin, [0x7dd3fc, 0x38bdf8, 0xffffff], 32, 14, 28, 1.2);
        this.spawnHazardZone('electric', origin, 5.4, 4.2, 0x0ea5e9, 0xe0f2fe, map, fromRemote);
        break;
      }

      case 'mega': {
        this.spawnExplosion(origin, map, randomProps);
        this.pushShockwave(origin, 0xff2e2e, 9.4, 0.56);
        this.pushShockwave(origin, 0xfef08a, 7.6, 0.42, 0.28);
        this.emitSparkBurst(origin, [0xff2e2e, 0xfacc15, 0xffffff], 28, 15, 30, 1.3);
        break;
      }

      case 'cluster': {
        this.pushShockwave(origin, 0xfb923c, 5.2, 0.38);
        this.emitSparkBurst(origin, [0xf97316, 0xfef08a, 0xef4444], 20, 10, 20);
        this.pushSmokePuff(0xfb923c, origin.clone(), new THREE.Vector3(0, 1.2, 0), 0.4, 0.8, 3.8, 0.85);
        if (this.grenadeDecals) {
          this.spawnAshExplosion(origin, map, randomProps);
        }
        break;
      }

      case 'cryo': {
        this.pushShockwave(origin, 0xbae6fd, 6.6, 0.48);
        this.pushShockwave(origin, 0xffffff, 4.8, 0.36, 0.2);
        this.emitSparkBurst(origin, [0xe0f2fe, 0x93c5fd, 0xffffff], 26, 8, 18);
        this.spawnHazardZone('cryo', origin, 5.5, 6.0, 0x7dd3fc, 0xe0f2fe, map, fromRemote);
        break;
      }

      case 'vortex': {
        this.pushShockwave(origin, 0xc084fc, 8.2, 0.55);
        this.pushShockwave(origin, 0x38bdf8, 6.2, 0.42, 0.9);
        this.spawnHazardZone('vortex', origin, 7.6, 3.8, 0x7e22ce, 0xe879f9, map, fromRemote);
        break;
      }

      case 'bounce': {
        this.pushShockwave(origin, 0xfde047, 6.8, 0.44);
        this.pushShockwave(origin, 0xfacc15, 4.8, 0.34, 0.35);
        this.pushShockwave(origin, 0xfef08a, 3.4, 0.26, 0.7);
        this.emitSparkBurst(origin, [0xfde047, 0xfef9c3, 0xf59e0b], 26, 12, 22);
        break;
      }

      case 'repulse': {
        this.pushShockwave(origin, 0x60a5fa, 8.8, 0.36);
        this.pushShockwave(origin, 0xffffff, 7.0, 0.28, 0.25);
        this.emitSparkBurst(origin, [0x60a5fa, 0x93c5fd, 0xffffff], 28, 18, 32);
        break;
      }

      case 'fire': {
        this.pushShockwave(origin, 0xff5a1f, 6.2, 0.44);
        this.pushShockwave(origin, 0xfbbf24, 4.6, 0.34, 0.22);
        this.emitSparkBurst(origin, [0xff5a1f, 0xfbbf24, 0xef4444], 26, 8, 18);
        this.spawnHazardZone('fire', origin, 5.0, 5.5, 0xea580c, 0xfbbf24, map, fromRemote);
        if (this.grenadeDecals) {
          this.spawnAshExplosion(origin, map, randomProps);
        }
        break;
      }

      case 'flash': {
        this.pushShockwave(origin, 0xffffff, 8.8, 0.34);
        this.pushShockwave(origin, 0xfef9c3, 6.2, 0.26, 0.3);
        this.pushSmokePuff(0xffffff, origin.clone(), new THREE.Vector3(0, 0.4, 0), 0.36, 1.2, 5.6, 0.98);
        this.emitSparkBurst(origin, [0xffffff, 0xf8fafc, 0xe2e8f0], 26, 12, 24);
        break;
      }

      case 'toxic': {
        this.pushShockwave(origin, 0x4ade80, 6.4, 0.46);
        this.pushShockwave(origin, 0xa855f7, 4.9, 0.36, 0.25);
        this.emitSparkBurst(origin, [0x4ade80, 0xa855f7, 0x86efac], 24, 7, 15);
        this.spawnHazardZone('toxic', origin, 5.6, 6.5, 0x22c55e, 0xa855f7, map, fromRemote);
        break;
      }

      case 'heal': {
        this.pushShockwave(origin, 0x34d399, 6.6, 0.5);
        this.pushShockwave(origin, 0xffffff, 4.8, 0.38, 0.35);
        this.emitSparkBurst(origin, [0x34d399, 0x6ee7b7, 0xffffff], 24, 6, 14);
        this.spawnHazardZone('heal', origin, 5.6, 5.0, 0x10b981, 0xa7f3d0, map, fromRemote);
        break;
      }

      case 'seismic': {
        this.pushShockwave(origin, 0xf59e0b, 8.6, 0.54);
        this.pushShockwave(origin, 0x92400e, 6.8, 0.45, 0.14);
        this.pushShockwave(origin, 0xd97706, 4.8, 0.36, 0.28);
        this.emitSparkBurst(origin, [0xd97706, 0xf59e0b, 0x78350f], 30, 12, 24, 1.4);
        if (this.grenadeDecals) {
          this.spawnAshExplosion(origin, map, randomProps);
        }
        break;
      }

      case 'confetti': {
        const confettiCount = tier === 'low' ? 80 : tier === 'medium' ? 120 : 165;
        this.pushShockwave(origin, 0xf43f5e, 6.2, 0.44);
        this.pushShockwave(origin, 0xfacc15, 4.9, 0.36, 0.28);
        this.pushShockwave(origin, 0x22d3ee, 3.6, 0.28, 0.56);
        this.emitConfettiBurst(origin, confettiCount);
        this.emitSparkBurst(origin, CONFETTI_PALETTE, 24, 9, 20);
        for (let i = 0; i < 6; i++) {
          const ang = (i / 6) * Math.PI * 2;
          this.pushSmokePuff(
            CONFETTI_PALETTE[i % CONFETTI_PALETTE.length],
            origin.clone().add(new THREE.Vector3(Math.cos(ang) * 0.35, 0.25, Math.sin(ang) * 0.35)),
            new THREE.Vector3(Math.cos(ang) * 2.5, 2.2 + Math.random() * 1.6, Math.sin(ang) * 2.5),
            0.55,
            0.4,
            1.4,
            0.8,
          );
        }
        break;
      }

      case 'sticky': {
        this.spawnExplosion(origin, map, randomProps);
        this.pushShockwave(origin, 0xfacc15, 5.8, 0.4);
        break;
      }

      case 'chaos': {
        this.pushShockwave(origin, 0xe879f9, 7.2, 0.48);
        this.pushShockwave(origin, 0x22d3ee, 5.4, 0.38, 0.35);
        this.emitSparkBurst(origin, [0xd946ef, 0xe879f9, 0x22d3ee, 0xfacc15], 32, 10, 22, 1.25);
        this.pushSmokePuff(0xa855f7, origin.clone(), new THREE.Vector3(0, 1.0, 0), 0.7, 1.0, 4.4, 0.78);
        break;
      }
    }
  }

  private disposeHazardZone(z: HazardZoneState): void {
    z.group.removeFromParent();
    z.discMat.dispose();
    z.ringMat.dispose();
    for (const mat of z.extraMaterials) {
      mat.dispose();
    }
  }

  private spawnHazardZone(
    kind: HazardZoneKind,
    origin: THREE.Vector3,
    radius: number,
    maxAge: number,
    discColor: number,
    ringColor: number,
    map: LoadedMap,
    fromRemote: boolean,
  ): void {
    while (this.hazardZones.length >= WaterSplatSystem.MAX_HAZARD_ZONES) {
      const oldest = this.hazardZones.shift();
      if (oldest) {
        this.disposeHazardZone(oldest);
      }
    }

    const _downRay = new THREE.Ray(
      new THREE.Vector3(origin.x, origin.y + 1.2, origin.z),
      new THREE.Vector3(0, -1, 0),
    );
    const groundHit = map.bvh.raycastFirst(_downRay, THREE.DoubleSide);
    const floorY = groundHit ? groundHit.point.y + 0.035 : origin.y + 0.035;
    const center = new THREE.Vector3(origin.x, floorY, origin.z);

    const group = new THREE.Group();
    group.position.copy(center);

    const discMat = new THREE.MeshBasicMaterial({
      color: discColor,
      transparent: true,
      opacity: kind === 'slime' ? 0.56 : 0.36,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const discMesh = new THREE.Mesh(this.zoneDiscGeometry, discMat);
    discMesh.scale.setScalar(radius);
    discMesh.raycast = () => {};
    group.add(discMesh);

    const ringMat = new THREE.MeshBasicMaterial({
      color: ringColor,
      transparent: true,
      opacity: 0.82,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const ringMesh = new THREE.Mesh(this.zoneRingGeometry, ringMat);
    ringMesh.position.y = 0.015;
    ringMesh.scale.setScalar(radius);
    ringMesh.raycast = () => {};
    group.add(ringMesh);

    const extraMaterials: THREE.Material[] = [];
    const zoneState: HazardZoneState = {
      id: this.nextHazardId++,
      kind,
      center,
      radius,
      age: 0,
      maxAge,
      group,
      ringMesh,
      discMesh,
      ringMat,
      discMat,
      extraMaterials,
      particleTimer: 0,
      fromRemote,
    };

    if (kind === 'slime') {
      // Giant translucent wobbling gelatin dome + glowing core + floating bubbles
      const domeMat = new THREE.MeshStandardMaterial({
        color: 0x84cc16,
        emissive: 0x4d7c0f,
        emissiveIntensity: 0.45,
        roughness: 0.12,
        metalness: 0.04,
        transparent: true,
        opacity: 0.42,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      extraMaterials.push(domeMat);
      const domeMesh = new THREE.Mesh(this.slimeDomeGeometry, domeMat);
      domeMesh.scale.set(radius * 0.74, 2.35, radius * 0.74);
      domeMesh.position.y = -0.05;
      domeMesh.raycast = () => {};
      group.add(domeMesh);
      zoneState.slimeDome = domeMesh;

      const coreMat = new THREE.MeshBasicMaterial({
        color: 0xbef264,
        transparent: true,
        opacity: 0.24,
        depthWrite: false,
      });
      extraMaterials.push(coreMat);
      const coreMesh = new THREE.Mesh(this.slimeDomeGeometry, coreMat);
      coreMesh.scale.set(radius * 0.48, 1.55, radius * 0.48);
      coreMesh.position.y = -0.02;
      coreMesh.raycast = () => {};
      group.add(coreMesh);
      zoneState.slimeCore = coreMesh;

      const bubbleMat = new THREE.MeshBasicMaterial({
        color: 0xd9f99d,
        transparent: true,
        opacity: 0.6,
        depthWrite: false,
      });
      extraMaterials.push(bubbleMat);
      const bubbles: {
        mesh: THREE.Mesh;
        baseX: number;
        baseY: number;
        baseZ: number;
        phase: number;
      }[] = [];
      for (let i = 0; i < 6; i++) {
        const ang = (i / 6) * Math.PI * 2 + Math.random() * 0.4;
        const rDist = 0.65 + Math.random() * (radius * 0.45);
        const bx = Math.cos(ang) * rDist;
        const bz = Math.sin(ang) * rDist;
        const by = 0.38 + Math.random() * 1.15;
        const bMesh = new THREE.Mesh(this.slimeBubbleGeometry, bubbleMat);
        bMesh.position.set(bx, by, bz);
        bMesh.scale.setScalar(0.65 + Math.random() * 0.85);
        bMesh.raycast = () => {};
        group.add(bMesh);
        bubbles.push({ mesh: bMesh, baseX: bx, baseY: by, baseZ: bz, phase: i * 1.1 });
      }
      zoneState.slimeBubbles = bubbles;
    } else if (kind === 'vortex') {
      // Hovering miniature 3D Black Hole: pitch-black core + photon halo + swirling accretion disk + lensing ring
      const vortexGroup = new THREE.Group();
      vortexGroup.position.set(0, 1.15, 0);
      group.add(vortexGroup);
      zoneState.vortexGroup = vortexGroup;

      const coreMat = new THREE.MeshBasicMaterial({ color: 0x000000 });
      extraMaterials.push(coreMat);
      const coreMesh = new THREE.Mesh(this.blackHoleCoreGeometry, coreMat);
      coreMesh.raycast = () => {};
      vortexGroup.add(coreMesh);

      const haloMat = new THREE.MeshBasicMaterial({
        color: 0xc084fc,
        transparent: true,
        opacity: 0.72,
        side: THREE.BackSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      extraMaterials.push(haloMat);
      const haloMesh = new THREE.Mesh(this.blackHoleHaloGeometry, haloMat);
      haloMesh.raycast = () => {};
      vortexGroup.add(haloMesh);
      zoneState.vortexHalo = haloMesh;

      const diskMat = new THREE.MeshBasicMaterial({
        map: this.accretionTexture,
        color: 0xffffff,
        transparent: true,
        opacity: 0.95,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      extraMaterials.push(diskMat);
      const diskMesh = new THREE.Mesh(this.blackHoleDiskGeometry, diskMat);
      diskMesh.rotation.x = 0.28;
      diskMesh.rotation.z = -0.18;
      diskMesh.raycast = () => {};
      vortexGroup.add(diskMesh);
      zoneState.vortexDisk = diskMesh;

      const lensMat = new THREE.MeshBasicMaterial({
        color: 0xe879f9,
        transparent: true,
        opacity: 0.65,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      extraMaterials.push(lensMat);
      const lensMesh = new THREE.Mesh(this.blackHoleLensingGeometry, lensMat);
      lensMesh.rotation.x = Math.PI * 0.42;
      lensMesh.raycast = () => {};
      vortexGroup.add(lensMesh);
      zoneState.vortexLensing = lensMesh;

      // Seed immediate inward-sucking plasma particles
      const worldBH = new THREE.Vector3(center.x, center.y + 1.15, center.z);
      for (let i = 0; i < 18; i++) {
        this.emitVortexSuckParticle(worldBH, radius);
      }
    } else if (kind === 'cryo') {
      // Ring of translucent ice crystal spikes jutting out of the frost zone
      const spikeMat = new THREE.MeshStandardMaterial({
        color: 0xbae6fd,
        emissive: 0x38bdf8,
        emissiveIntensity: 0.35,
        roughness: 0.14,
        metalness: 0.1,
        transparent: true,
        opacity: 0.72,
      });
      extraMaterials.push(spikeMat);
      for (let i = 0; i < 8; i++) {
        const ang = (i / 8) * Math.PI * 2 + Math.random() * 0.2;
        const dist = radius * (0.42 + (i % 2) * 0.32);
        const spike = new THREE.Mesh(this.cryoSpikeGeometry, spikeMat);
        spike.position.set(Math.cos(ang) * dist, 0.42, Math.sin(ang) * dist);
        spike.rotation.y = ang;
        spike.rotation.z = (i % 2 === 0 ? 1 : -1) * 0.28;
        spike.scale.setScalar(0.85 + (i % 3) * 0.25);
        spike.raycast = () => {};
        group.add(spike);
      }
    } else if (kind === 'electric') {
      const boltMat = new THREE.LineBasicMaterial({
        color: 0x7dd3fc,
        transparent: true,
        opacity: 0.92,
      });
      extraMaterials.push(boltMat);
      const bolts: THREE.LineSegments[] = [];
      for (let i = 0; i < 5; i++) {
        const ang = (i / 5) * Math.PI * 2;
        const dist = radius * (0.28 + Math.random() * 0.4);
        const bolt = new THREE.LineSegments(this.electricBoltGeometry, boltMat);
        bolt.position.set(Math.cos(ang) * dist, 0, Math.sin(ang) * dist);
        bolt.rotation.y = Math.random() * Math.PI * 2;
        bolt.raycast = () => {};
        group.add(bolt);
        bolts.push(bolt);
      }
      zoneState.electricBolts = bolts;
    } else if (kind === 'toxic') {
      const bioMat = new THREE.MeshBasicMaterial({
        color: 0xa855f7,
        transparent: true,
        opacity: 0.58,
        depthWrite: false,
      });
      extraMaterials.push(bioMat);
      const bubbles: {
        mesh: THREE.Mesh;
        baseX: number;
        baseZ: number;
        phase: number;
        speed: number;
      }[] = [];
      for (let i = 0; i < 6; i++) {
        const ang = (i / 6) * Math.PI * 2;
        const dist = radius * (0.2 + Math.random() * 0.55);
        const bx = Math.cos(ang) * dist;
        const bz = Math.sin(ang) * dist;
        const bMesh = new THREE.Mesh(this.slimeBubbleGeometry, bioMat);
        bMesh.position.set(bx, 0.25, bz);
        bMesh.scale.setScalar(0.6 + Math.random() * 0.65);
        bMesh.raycast = () => {};
        group.add(bMesh);
        bubbles.push({
          mesh: bMesh,
          baseX: bx,
          baseZ: bz,
          phase: Math.random() * Math.PI * 2,
          speed: 1.6 + Math.random() * 1.2,
        });
      }
      zoneState.toxicBubbles = bubbles;
    } else if (kind === 'heal') {
      const innerRingMat = new THREE.MeshBasicMaterial({
        color: 0x6ee7b7,
        transparent: true,
        opacity: 0.72,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      extraMaterials.push(innerRingMat);
      const innerRing = new THREE.Mesh(this.zoneRingGeometry, innerRingMat);
      innerRing.position.y = 0.45;
      innerRing.scale.setScalar(radius * 0.6);
      innerRing.raycast = () => {};
      group.add(innerRing);
      zoneState.healRing = innerRing;
    }

    this.scene.add(group);
    this.hazardZones.push(zoneState);
  }

  public getActiveVortexCenters(): VortexCenterInfo[] {
    const res: VortexCenterInfo[] = [];
    for (const z of this.hazardZones) {
      if (z.kind === 'vortex') {
        res.push({
          center: new THREE.Vector3(z.center.x, z.center.y + 1.15, z.center.z),
          radius: z.radius,
        });
      }
    }
    return res;
  }

  public sampleHazardZones(px: number, py: number, pz: number): HazardZoneEffectSummary {
    let inSlime = false;
    let inCryo = false;
    let inElectric = false;
    let inFire = false;
    let inToxic = false;
    let inHeal = false;
    let hasVortex = false;
    _vortexPullVec.set(0, 0, 0);

    for (const z of this.hazardZones) {
      const dx = z.center.x - px;
      const dz = z.center.z - pz;
      const horizDistSq = dx * dx + dz * dz;
      const vertDiff = Math.abs(py - z.center.y);
      if (horizDistSq > z.radius * z.radius || vertDiff > 3.2) continue;

      switch (z.kind) {
        case 'slime':
          inSlime = true;
          break;
        case 'cryo':
          inCryo = true;
          break;
        case 'electric':
          inElectric = true;
          break;
        case 'fire':
          inFire = true;
          break;
        case 'toxic':
          inToxic = true;
          break;
        case 'heal':
          inHeal = true;
          break;
        case 'vortex': {
          const bhY = z.center.y + 1.0;
          const dy = bhY - (py + 0.7);
          const dist3D = Math.sqrt(horizDistSq + dy * dy);
          if (dist3D > 0.35) {
            const pull = (1 - Math.min(1, dist3D / z.radius)) * 16.5 + 4.0;
            _vortexPullVec.x += (dx / dist3D) * pull;
            _vortexPullVec.y += (dy / dist3D) * pull * 0.55;
            _vortexPullVec.z += (dz / dist3D) * pull;
            hasVortex = true;
          }
          break;
        }
      }
    }

    return {
      inSlime,
      inCryo,
      inElectric,
      inFire,
      inToxic,
      inHeal,
      vortexPull: hasVortex ? _vortexPullVec : null,
    };
  }

  public spawnAshExplosion(
    origin: THREE.Vector3,
    map: LoadedMap,
    _randomProps?: RandomPropManager | null,
  ): void {
    if (!this.grenadeDecals) return;
    const tier = this.getEffectiveBlastTier();
    const dir = new THREE.Vector3();
    const ashOrigin = origin.clone();
    ashOrigin.y += 0.14;
    const ashRays = tier === 'low' ? 3 : tier === 'medium' ? 5 : 8;
    for (let i = 0; i < ashRays; i++) {
      if (i < 2) {
        const a = i * Math.PI + Math.random() * 0.6;
        dir.set(Math.cos(a) * 0.38, -0.92, Math.sin(a) * 0.38).normalize();
      } else {
        const theta = Math.random() * Math.PI * 2;
        const phi = Math.acos(THREE.MathUtils.lerp(-0.92, 0.82, Math.random()));
        dir
          .set(Math.sin(phi) * Math.cos(theta), Math.cos(phi), Math.sin(phi) * Math.sin(theta))
          .normalize();
      }

      _ray.set(ashOrigin, dir);
      const hit = map.bvh.raycastFirst(_ray, THREE.DoubleSide);
      const maxAshDist = 5.4;
      if (hit && hit.distance <= maxAshDist) {
        if (hit.face) {
          _hitNormal.copy(hit.face.normal);
          if (_hitNormal.dot(dir) > 0) _hitNormal.negate();
        } else {
          _hitNormal.copy(dir).negate();
        }
        _hitNormal.normalize();
        const falloff = Math.max(0.28, 1 - hit.distance / maxAshDist);
        this.createAshDecal(hit.point, _hitNormal, falloff, map);
      }
    }
  }

  public update(
    dt: number,
    map: LoadedMap,
    randomProps?: RandomPropManager | null,
    bombs?: BombProp[],
    remotePlayers?: RemotePlayerManager | null,
    onHitRemotePlayer?: (hit: RemotePlayerHit) => void,
  ): void {
    // 1. Paint pearls
    for (let i = this.pearls.length - 1; i >= 0; i--) {
      const p = this.pearls[i];
      p.age += dt;
      if (p.age > 3.5) {
        this.removePearlAt(i);
        continue;
      }

      p.vel.y += WaterSplatSystem.PEARL_GRAVITY * dt;
      _stepVec.copy(p.vel).multiplyScalar(dt);
      const stepLen = _stepVec.length();

      if (stepLen > 1e-5) {
        _rayDir.copy(_stepVec).divideScalar(stepLen);
        _ray.set(p.pos, _rayDir);
        const hit = map.bvh.raycastFirst(_ray, THREE.DoubleSide);
        const mapDist = hit ? hit.distance : Infinity;

        if (!p.fromRemote && remotePlayers) {
          const rHit = remotePlayers.raycastProjectile(p.pos, _rayDir, stepLen + 0.04);
          if (rHit && rHit.distance < mapDist) {
            remotePlayers.spawnImpactBurst(rHit.point, rHit.isHeadshot);
            onHitRemotePlayer?.(rHit);
            this.removePearlAt(i);
            continue;
          }
        }

        if (bombs) {
          let hitBomb = false;
          for (const b of bombs) {
            const bHit = b.raycastProjectile(p.pos, _rayDir, stepLen + 0.03);
            if (bHit && bHit.distance < mapDist) {
              b.applyProjectileImpact(_rayDir, 5.2);
              this.removePearlAt(i);
              hitBomb = true;
              break;
            }
          }
          if (hitBomb) continue;
        }

        const propHit = randomProps
          ? randomProps.raycastProjectile(p.pos, _rayDir, stepLen + 0.03)
          : null;

        if (propHit && propHit.distance < mapDist && propHit.distance <= stepLen + 0.03) {
          this.createPropConformalSplat(propHit, p.color);
          propHit.prop.applyProjectileImpact(_rayDir, 5.4);
          this.removePearlAt(i);
          continue;
        }

        if (hit && hit.distance <= stepLen + 0.025) {
          if (hit.face) {
            _hitNormal.copy(hit.face.normal);
            if (_hitNormal.dot(_rayDir) > 0) {
              _hitNormal.negate();
            }
          } else {
            _hitNormal.copy(_rayDir).negate();
          }
          _hitNormal.normalize();

          this.createConformalSplat(hit.point, _hitNormal, p.color, map);
          this.removePearlAt(i);
          continue;
        }
      }

      p.pos.add(_stepVec);
      p.mesh.position.copy(p.pos);
      _lookTarget.copy(p.pos).add(p.vel);
      p.mesh.lookAt(_lookTarget);
    }

    // 2. Smoke & fire puffs
    for (let i = this.smokePuffs.length - 1; i >= 0; i--) {
      const puff = this.smokePuffs[i];
      puff.age += dt;
      if (puff.age >= puff.maxAge) {
        puff.mesh.removeFromParent();
        puff.material.dispose();
        this.smokePuffs.splice(i, 1);
        continue;
      }
      const t = puff.age / puff.maxAge;
      puff.mesh.position.addScaledVector(puff.vel, dt);
      puff.vel.multiplyScalar(Math.exp(-2.1 * dt));
      const scale = THREE.MathUtils.lerp(puff.startScale, puff.endScale, 1 - Math.pow(1 - t, 2));
      puff.mesh.scale.setScalar(scale);
      puff.material.opacity = puff.startOpacity * (1 - t);
    }

    // 3. Pooled flash lights
    for (const slot of this.lightPool) {
      if (!slot.active) continue;
      slot.age += dt;
      if (slot.age >= slot.maxAge) {
        slot.active = false;
        slot.light.intensity = 0;
        slot.light.position.set(0, -100, 0);
        continue;
      }
      const t = slot.age / slot.maxAge;
      slot.light.intensity = slot.peakIntensity * Math.pow(1 - t, 2);
    }

    // 4. Shockwaves
    for (let i = this.shockwaves.length - 1; i >= 0; i--) {
      const wave = this.shockwaves[i];
      wave.age += dt;
      if (wave.age >= wave.maxAge) {
        wave.mesh.removeFromParent();
        wave.material.dispose();
        this.shockwaves.splice(i, 1);
        continue;
      }
      const t = wave.age / wave.maxAge;
      const ease = 1 - Math.pow(1 - t, 2.2);
      wave.mesh.scale.setScalar(THREE.MathUtils.lerp(wave.startScale, wave.endScale, ease));
      wave.material.opacity = 0.88 * Math.pow(1 - t, 1.5);
    }

    // 5. Instanced sparks (explosion embers + black-hole inward plasma streams)
    let anySparkUpdated = false;
    for (let i = 0; i < WaterSplatSystem.MAX_SPARKS; i++) {
      const sp = this.sparkSlots[i];
      if (!sp.active) continue;
      anySparkUpdated = true;
      sp.age += dt;
      if (sp.age >= sp.maxAge) {
        sp.active = false;
        _instDummy.position.set(0, -500, 0);
        _instDummy.scale.setScalar(0);
        _instDummy.updateMatrix();
        this.sparkMesh.setMatrixAt(i, _instDummy.matrix);
        continue;
      }

      if (sp.vortexCenter) {
        _stepVec.subVectors(sp.vortexCenter, sp.pos);
        const dist = _stepVec.length();
        if (dist < 0.38) {
          sp.active = false;
          _instDummy.position.set(0, -500, 0);
          _instDummy.scale.setScalar(0);
          _instDummy.updateMatrix();
          this.sparkMesh.setMatrixAt(i, _instDummy.matrix);
          continue;
        }
        _stepVec.divideScalar(dist);
        // Swirling inward acceleration + tangential orbit
        _vortexTangent.set(-_stepVec.z, 0, _stepVec.x);
        sp.vel.addScaledVector(_stepVec, 24 * dt);
        sp.vel.addScaledVector(_vortexTangent, 10 * dt);
        sp.vel.multiplyScalar(Math.exp(-1.5 * dt));
      } else {
        sp.vel.y -= 15.0 * dt;
        sp.vel.multiplyScalar(Math.exp(-0.9 * dt));
      }

      sp.pos.addScaledVector(sp.vel, dt);
      const lifeRatio = 1 - sp.age / sp.maxAge;
      _instDummy.position.copy(sp.pos);
      _lookTarget.copy(sp.pos).add(sp.vel);
      _instDummy.lookAt(_lookTarget);
      _instDummy.scale.setScalar(sp.baseScale * (0.35 + 0.65 * lifeRatio));
      _instDummy.updateMatrix();
      this.sparkMesh.setMatrixAt(i, _instDummy.matrix);
    }
    if (anySparkUpdated) {
      this.sparkMesh.instanceMatrix.needsUpdate = true;
    }

    // 6. Instanced 3D fluttering paper confetti
    let anyConfettiUpdated = false;
    for (let i = 0; i < WaterSplatSystem.MAX_CONFETTI; i++) {
      const cf = this.confettiSlots[i];
      if (!cf.active) continue;
      anyConfettiUpdated = true;
      cf.age += dt;
      if (cf.age >= cf.maxAge) {
        cf.active = false;
        _instDummy.position.set(0, -500, 0);
        _instDummy.scale.setScalar(0);
        _instDummy.updateMatrix();
        this.confettiMesh.setMatrixAt(i, _instDummy.matrix);
        continue;
      }

      // Strong air drag slows initial launch into slow fluttering paper descent
      const drag = Math.exp(-3.4 * dt);
      cf.vel.x *= drag;
      cf.vel.z *= drag;
      cf.vel.y = Math.max(-2.1, (cf.vel.y - 4.2 * dt) * Math.exp(-1.8 * dt));

      const flutter = Math.sin(cf.age * cf.flutterFreq + cf.flutterPhase) * 1.45;
      cf.pos.x += (cf.vel.x + Math.cos(cf.flutterPhase) * flutter) * dt;
      cf.pos.y += cf.vel.y * dt;
      cf.pos.z += (cf.vel.z + Math.sin(cf.flutterPhase) * flutter) * dt;

      cf.rotX += cf.spinX * dt;
      cf.rotY += cf.spinY * dt;
      cf.rotZ += cf.spinZ * dt;

      const fadeScale = cf.age > cf.maxAge - 0.45 ? Math.max(0, (cf.maxAge - cf.age) / 0.45) : 1;
      _instDummy.position.copy(cf.pos);
      _instDummy.rotation.set(cf.rotX, cf.rotY, cf.rotZ);
      _instDummy.scale.setScalar(cf.scale * fadeScale);
      _instDummy.updateMatrix();
      this.confettiMesh.setMatrixAt(i, _instDummy.matrix);
    }
    if (anyConfettiUpdated) {
      this.confettiMesh.instanceMatrix.needsUpdate = true;
    }

    // 7. Hazard zones (3D Slime gelatin dome, Black Hole vortex, Ice spikes, Lightning arcs...)
    for (let i = this.hazardZones.length - 1; i >= 0; i--) {
      const z = this.hazardZones[i];
      z.age += dt;
      if (z.age >= z.maxAge) {
        this.disposeHazardZone(z);
        this.hazardZones.splice(i, 1);
        continue;
      }

      const fade = Math.min(1, (z.maxAge - z.age) / 0.9);
      const pulse =
        0.5 + 0.5 * Math.sin(z.age * (z.kind === 'electric' || z.kind === 'vortex' ? 14 : 6));
      z.discMat.opacity = (z.kind === 'slime' ? 0.44 : 0.26 + pulse * 0.12) * fade;
      z.ringMat.opacity = (0.55 + pulse * 0.3) * fade;
      z.ringMesh.scale.setScalar(z.radius * (0.94 + pulse * 0.06));

      if (z.kind === 'slime') {
        if (z.slimeDome) {
          const wobbleXZ = 1 + Math.sin(z.age * 4.5) * 0.055;
          const wobbleY = 1 + Math.cos(z.age * 4.5) * 0.09;
          const domeFade = Math.min(1, z.age / 0.18) * fade;
          z.slimeDome.scale.set(
            z.radius * 0.74 * wobbleXZ * domeFade,
            2.35 * wobbleY * domeFade,
            z.radius * 0.74 * wobbleXZ * domeFade,
          );
          (z.slimeDome.material as THREE.MeshStandardMaterial).opacity = 0.44 * fade;
        }
        if (z.slimeCore) {
          const corePulse = 1 + Math.sin(z.age * 5.2 + 1.0) * 0.08;
          const domeFade = Math.min(1, z.age / 0.18) * fade;
          z.slimeCore.scale.set(
            z.radius * 0.48 * corePulse * domeFade,
            1.55 * corePulse * domeFade,
            z.radius * 0.48 * corePulse * domeFade,
          );
          (z.slimeCore.material as THREE.MeshBasicMaterial).opacity = 0.25 * fade;
        }
        if (z.slimeBubbles) {
          for (const b of z.slimeBubbles) {
            b.mesh.position.y = b.baseY + Math.sin(z.age * 3.2 + b.phase) * 0.18;
            b.mesh.position.x = b.baseX + Math.cos(z.age * 2.1 + b.phase) * 0.1;
          }
        }
      } else if (z.kind === 'vortex') {
        z.group.rotation.y += dt * 3.4;
        if (z.vortexDisk) {
          z.vortexDisk.rotation.z += dt * 7.5;
        }
        if (z.vortexLensing) {
          z.vortexLensing.rotation.y -= dt * 5.8;
          z.vortexLensing.rotation.z += dt * 3.1;
        }
        if (z.vortexGroup) {
          const bhScale = Math.min(1, z.age / 0.16) * fade * (0.95 + pulse * 0.08);
          z.vortexGroup.scale.setScalar(bhScale);
        }
      } else if (z.kind === 'electric' && z.electricBolts) {
        for (let b = 0; b < z.electricBolts.length; b++) {
          const bolt = z.electricBolts[b];
          bolt.rotation.y += dt * (b % 2 === 0 ? 12 : -15);
          bolt.visible = Math.sin(z.age * 38 + b * 2.1) > -0.35;
        }
      } else if (z.kind === 'toxic' && z.toxicBubbles) {
        for (const b of z.toxicBubbles) {
          const cycle = (z.age * b.speed + b.phase) % 1.8;
          b.mesh.position.y = 0.15 + cycle * 1.1;
          b.mesh.scale.setScalar(Math.max(0.1, (1 - cycle / 1.8) * 0.9));
        }
      } else if (z.kind === 'heal' && z.healRing) {
        z.healRing.position.y = 0.25 + ((z.age * 1.1) % 1.6);
        const hrMat = z.healRing.material as THREE.MeshBasicMaterial;
        hrMat.opacity = 0.72 * fade * (1 - ((z.age * 1.1) % 1.6) / 1.6);
      }

      z.particleTimer += dt;
      const emitInterval =
        z.kind === 'vortex' ? 0.055 : z.kind === 'fire' || z.kind === 'electric' ? 0.14 : 0.24;
      if (z.particleTimer >= emitInterval) {
        z.particleTimer = 0;
        if (z.kind === 'vortex') {
          this.emitVortexSuckParticle(
            new THREE.Vector3(z.center.x, z.center.y + 1.15, z.center.z),
            z.radius,
          );
        } else if (this.smokePuffs.length < WaterSplatSystem.MAX_SMOKE_PUFFS) {
          const ang = Math.random() * Math.PI * 2;
          const dist = Math.random() * z.radius * 0.85;
          const px = z.center.x + Math.cos(ang) * dist;
          const pz = z.center.z + Math.sin(ang) * dist;
          const puffCol =
            z.kind === 'slime'
              ? 0xa3e635
              : z.kind === 'cryo'
                ? 0xe0f2fe
                : z.kind === 'electric'
                  ? 0x7dd3fc
                  : z.kind === 'fire'
                    ? Math.random() < 0.5
                      ? 0xff5a1f
                      : 0xfbbf24
                    : z.kind === 'toxic'
                      ? Math.random() < 0.6
                        ? 0x4ade80
                        : 0xa855f7
                      : 0x34d399;
          this.pushSmokePuff(
            puffCol,
            new THREE.Vector3(px, z.center.y + 0.14, pz),
            new THREE.Vector3((Math.random() - 0.5) * 0.5, 0.9 + Math.random() * 1.1, (Math.random() - 0.5) * 0.5),
            0.75,
            0.3,
            z.kind === 'toxic' || z.kind === 'fire' ? 1.15 : 0.7,
            0.55 * fade,
          );
        }
      }
    }
  }

  private removePearlAt(index: number): void {
    const p = this.pearls[index];
    p.mesh.removeFromParent();
    p.material.dispose();
    this.pearls.splice(index, 1);
  }

  private createConformalSplat(
    hitPoint: THREE.Vector3,
    hitNormal: THREE.Vector3,
    color: number,
    map: LoadedMap,
  ): void {
    const splatW = (0.24 + Math.random() * 0.16) * this.splatScale;
    const splatH = (0.24 + Math.random() * 0.16) * this.splatScale;
    const splatDepth = 0.14 * Math.max(1, this.splatScale);
    const size = new THREE.Vector3(splatW, splatH, splatDepth);

    _helper.position.copy(hitPoint);
    _lookTarget.copy(hitPoint).add(hitNormal);
    _helper.lookAt(_lookTarget);
    _helper.rotateZ(Math.random() * Math.PI * 2);

    const halfMax = Math.max(splatW, splatH, splatDepth) * 0.72;
    _decalBox.min.set(hitPoint.x - halfMax, hitPoint.y - halfMax, hitPoint.z - halfMax);
    _decalBox.max.set(hitPoint.x + halfMax, hitPoint.y + halfMax, hitPoint.z + halfMax);

    const posArr: number[] = [];
    const normArr: number[] = [];

    map.bvh.shapecast({
      intersectsBounds: (box) => _decalBox.intersectsBox(box),
      intersectsTriangle: (tri) => {
        _v0.copy(tri.a);
        _v1.copy(tri.b);
        _v2.copy(tri.c);
        _e1.subVectors(_v1, _v0);
        _e2.subVectors(_v2, _v0);
        _triNormal.crossVectors(_e1, _e2);
        const len = _triNormal.length();
        if (len < 1e-8) return false;
        _triNormal.divideScalar(len);

        posArr.push(_v0.x, _v0.y, _v0.z, _v1.x, _v1.y, _v1.z, _v2.x, _v2.y, _v2.z);
        normArr.push(
          _triNormal.x,
          _triNormal.y,
          _triNormal.z,
          _triNormal.x,
          _triNormal.y,
          _triNormal.z,
          _triNormal.x,
          _triNormal.y,
          _triNormal.z,
        );
        return false;
      },
    });

    if (posArr.length === 0) return;

    const localSurface = new THREE.BufferGeometry();
    localSurface.setAttribute('position', new THREE.Float32BufferAttribute(posArr, 3));
    localSurface.setAttribute('normal', new THREE.Float32BufferAttribute(normArr, 3));

    const proxyMesh = new THREE.Mesh(localSurface);
    proxyMesh.updateMatrixWorld(true);

    const decalGeom = new DecalGeometry(proxyMesh, hitPoint, _helper.rotation, size);
    localSurface.dispose();

    const posAttr = decalGeom.attributes.position;
    if (!posAttr || posAttr.count === 0) {
      decalGeom.dispose();
      return;
    }

    for (let i = 0; i < posAttr.count; i++) {
      posAttr.setXYZ(
        i,
        posAttr.getX(i) + hitNormal.x * 0.002,
        posAttr.getY(i) + hitNormal.y * 0.002,
        posAttr.getZ(i) + hitNormal.z * 0.002,
      );
    }
    posAttr.needsUpdate = true;

    const tex = this.splatTextures[Math.floor(Math.random() * this.splatTextures.length)];
    const material = new THREE.MeshStandardMaterial({
      color,
      map: tex,
      transparent: true,
      alphaTest: 0.08,
      depthWrite: false,
      roughness: 0.16,
      metalness: 0.04,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    });

    const decalMesh = new THREE.Mesh(decalGeom, material);
    decalMesh.renderOrder = 2;
    this.scene.add(decalMesh);

    this.decals.push({
      mesh: decalMesh,
      geometry: decalGeom,
      material,
      createdAt: performance.now(),
    });
  }

  private createPropConformalSplat(propHit: PropProjectileHit, color: number): void {
    const prop = propHit.prop;
    const hitPoint = propHit.point;
    const hitNormal = propHit.normal;
    const maxSplat = Math.max(0.14, prop.radius * 1.45);
    const splatW = Math.min(maxSplat, (0.22 + Math.random() * 0.14) * this.splatScale);
    const splatH = Math.min(maxSplat, (0.22 + Math.random() * 0.14) * this.splatScale);
    const splatDepth = Math.min(0.14 * Math.max(1, this.splatScale), prop.radius * 1.1);
    const size = new THREE.Vector3(splatW, splatH, splatDepth);

    _helper.position.copy(hitPoint);
    _lookTarget.copy(hitPoint).add(hitNormal);
    _helper.lookAt(_lookTarget);
    _helper.rotateZ(Math.random() * Math.PI * 2);

    propHit.hitMesh.updateMatrixWorld(true);
    const decalGeom = new DecalGeometry(propHit.hitMesh, hitPoint, _helper.rotation, size);
    const posAttr = decalGeom.attributes.position;
    if (!posAttr || posAttr.count === 0) {
      decalGeom.dispose();
      return;
    }

    for (let i = 0; i < posAttr.count; i++) {
      posAttr.setXYZ(
        i,
        posAttr.getX(i) + hitNormal.x * 0.0025,
        posAttr.getY(i) + hitNormal.y * 0.0025,
        posAttr.getZ(i) + hitNormal.z * 0.0025,
      );
    }
    _invMatrix.copy(propHit.hitMesh.matrixWorld).invert();
    decalGeom.applyMatrix4(_invMatrix);
    decalGeom.computeBoundingSphere();

    const tex = this.splatTextures[Math.floor(Math.random() * this.splatTextures.length)];
    const material = new THREE.MeshStandardMaterial({
      color,
      map: tex,
      transparent: true,
      alphaTest: 0.08,
      depthWrite: false,
      roughness: 0.16,
      metalness: 0.04,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    });

    const decalMesh = new THREE.Mesh(decalGeom, material);
    decalMesh.renderOrder = 2;
    decalMesh.raycast = () => {};
    propHit.hitMesh.add(decalMesh);
    prop.addAttachedDecal(decalMesh, decalGeom, material);
  }

  private createAshDecal(
    hitPoint: THREE.Vector3,
    hitNormal: THREE.Vector3,
    intensity: number,
    map: LoadedMap,
  ): void {
    while (this.ashDecals.length >= WaterSplatSystem.MAX_ASH_DECALS) {
      const oldest = this.ashDecals.shift();
      if (oldest) {
        oldest.mesh.removeFromParent();
        oldest.geometry.dispose();
        if (!oldest.sharedMaterial) oldest.material.dispose();
      }
    }

    const baseSize = (0.95 + Math.random() * 1.1) * (0.65 + 0.55 * intensity);
    const size = new THREE.Vector3(baseSize, baseSize, 0.28);

    _helper.position.copy(hitPoint);
    _lookTarget.copy(hitPoint).add(hitNormal);
    _helper.lookAt(_lookTarget);
    _helper.rotateZ(Math.random() * Math.PI * 2);

    const halfMax = baseSize * 0.72;
    _decalBox.min.set(hitPoint.x - halfMax, hitPoint.y - halfMax, hitPoint.z - halfMax);
    _decalBox.max.set(hitPoint.x + halfMax, hitPoint.y + halfMax, hitPoint.z + halfMax);

    const posArr: number[] = [];
    const normArr: number[] = [];

    map.bvh.shapecast({
      intersectsBounds: (box) => _decalBox.intersectsBox(box),
      intersectsTriangle: (tri) => {
        _v0.copy(tri.a);
        _v1.copy(tri.b);
        _v2.copy(tri.c);
        _e1.subVectors(_v1, _v0);
        _e2.subVectors(_v2, _v0);
        _triNormal.crossVectors(_e1, _e2);
        const len = _triNormal.length();
        if (len < 1e-8) return false;
        _triNormal.divideScalar(len);

        posArr.push(_v0.x, _v0.y, _v0.z, _v1.x, _v1.y, _v1.z, _v2.x, _v2.y, _v2.z);
        normArr.push(
          _triNormal.x,
          _triNormal.y,
          _triNormal.z,
          _triNormal.x,
          _triNormal.y,
          _triNormal.z,
          _triNormal.x,
          _triNormal.y,
          _triNormal.z,
        );
        return false;
      },
    });

    if (posArr.length === 0) return;

    const localSurface = new THREE.BufferGeometry();
    localSurface.setAttribute('position', new THREE.Float32BufferAttribute(posArr, 3));
    localSurface.setAttribute('normal', new THREE.Float32BufferAttribute(normArr, 3));

    const proxyMesh = new THREE.Mesh(localSurface);
    proxyMesh.updateMatrixWorld(true);

    const decalGeom = new DecalGeometry(proxyMesh, hitPoint, _helper.rotation, size);
    localSurface.dispose();

    const posAttr = decalGeom.attributes.position;
    if (!posAttr || posAttr.count === 0) {
      decalGeom.dispose();
      return;
    }

    for (let i = 0; i < posAttr.count; i++) {
      posAttr.setXYZ(
        i,
        posAttr.getX(i) + hitNormal.x * 0.0014,
        posAttr.getY(i) + hitNormal.y * 0.0014,
        posAttr.getZ(i) + hitNormal.z * 0.0014,
      );
    }
    posAttr.needsUpdate = true;

    const material =
      this.sharedSootMaterials[Math.floor(Math.random() * this.sharedSootMaterials.length)];
    const decalMesh = new THREE.Mesh(decalGeom, material);
    decalMesh.renderOrder = 1;
    decalMesh.raycast = () => {};
    this.scene.add(decalMesh);

    this.ashDecals.push({
      mesh: decalMesh,
      geometry: decalGeom,
      material,
      sharedMaterial: true,
      createdAt: performance.now(),
    });
  }

  public clear(randomProps?: RandomPropManager | null): void {
    for (const p of this.pearls) {
      p.mesh.removeFromParent();
      p.material.dispose();
    }
    this.pearls = [];

    for (const d of this.decals) {
      d.mesh.removeFromParent();
      d.geometry.dispose();
      if (!d.sharedMaterial) d.material.dispose();
    }
    this.decals = [];

    for (const a of this.ashDecals) {
      a.mesh.removeFromParent();
      a.geometry.dispose();
      if (!a.sharedMaterial) a.material.dispose();
    }
    this.ashDecals = [];

    for (const s of this.smokePuffs) {
      s.mesh.removeFromParent();
      s.material.dispose();
    }
    this.smokePuffs = [];

    for (const slot of this.lightPool) {
      slot.active = false;
      slot.light.intensity = 0;
      slot.light.position.set(0, -100, 0);
    }

    for (const w of this.shockwaves) {
      w.mesh.removeFromParent();
      w.material.dispose();
    }
    this.shockwaves = [];

    _instDummy.position.set(0, -500, 0);
    _instDummy.scale.setScalar(0);
    _instDummy.updateMatrix();
    for (let i = 0; i < WaterSplatSystem.MAX_SPARKS; i++) {
      this.sparkSlots[i].active = false;
      this.sparkSlots[i].vortexCenter = null;
      this.sparkMesh.setMatrixAt(i, _instDummy.matrix);
    }
    this.sparkMesh.instanceMatrix.needsUpdate = true;

    for (let i = 0; i < WaterSplatSystem.MAX_CONFETTI; i++) {
      this.confettiSlots[i].active = false;
      this.confettiMesh.setMatrixAt(i, _instDummy.matrix);
    }
    this.confettiMesh.instanceMatrix.needsUpdate = true;

    for (const z of this.hazardZones) {
      this.disposeHazardZone(z);
    }
    this.hazardZones = [];

    randomProps?.clearAllDecals();
  }

  public dispose(): void {
    this.clear();
    for (const slot of this.lightPool) {
      slot.light.removeFromParent();
      slot.light.dispose();
    }
    this.lightPool = [];

    this.sparkMesh.removeFromParent();
    this.sparkInstancedMat.dispose();
    this.confettiMesh.removeFromParent();
    this.confettiInstancedMat.dispose();

    this.pearlGeometry.dispose();
    this.smokeGeometry.dispose();
    this.shockwaveGeometry.dispose();
    this.sparkGeometry.dispose();
    this.confettiGeometry.dispose();
    this.zoneDiscGeometry.dispose();
    this.zoneRingGeometry.dispose();
    this.slimeDomeGeometry.dispose();
    this.slimeBubbleGeometry.dispose();
    this.blackHoleCoreGeometry.dispose();
    this.blackHoleHaloGeometry.dispose();
    this.blackHoleDiskGeometry.dispose();
    this.blackHoleLensingGeometry.dispose();
    this.cryoSpikeGeometry.dispose();
    this.electricBoltGeometry.dispose();
    this.accretionTexture.dispose();

    for (const m of this.sharedSootMaterials) {
      m.dispose();
    }
    this.sharedSootMaterials = [];

    for (const t of this.splatTextures) {
      t.dispose();
    }
    this.splatTextures = [];
    for (const t of this.sootTextures) {
      t.dispose();
    }
    this.sootTextures = [];
  }
}
