import * as THREE from 'three';
import { DecalGeometry } from 'three/addons/geometries/DecalGeometry.js';
import type { BombProp } from './bomb';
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
  material: THREE.MeshStandardMaterial;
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

interface ActiveSpark {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  maxAge: number;
}

const _ray = new THREE.Ray();
const _stepVec = new THREE.Vector3();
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

function createRandomSplatTexture(seed: number): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return new THREE.CanvasTexture(canvas);
  }

  // Deterministic-ish pseudo-random helper per texture variant
  let s = (seed + 1) * 9301 + 49297;
  const rand = () => {
    s = (s * 9301 + 49297) % 233280;
    return s / 233280;
  };

  const cx = size * 0.5;
  const cy = size * 0.5;
  ctx.clearRect(0, 0, size, size);

  // Build an organic irregular splat silhouette with lobes and splash spikes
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

  // Subtle wet gradient (slightly denser rim, translucent glossy body)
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

  // Add 8-14 satellite splash droplets and streaks around the main stain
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

  // Soft wispy central soot & smoke cloud dispersion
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

  // Fine radial ash/cinder streaks & speckles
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

export class WaterSplatSystem {
  private scene: THREE.Scene;
  private pearlGeometry: THREE.BufferGeometry;
  private smokeGeometry: THREE.BufferGeometry;
  private shockwaveGeometry: THREE.BufferGeometry;
  private sparkGeometry: THREE.BufferGeometry;
  private splatTextures: THREE.CanvasTexture[] = [];
  private sootTextures: THREE.CanvasTexture[] = [];
  private pearls: ActivePearl[] = [];
  private decals: ActiveDecal[] = [];
  private ashDecals: ActiveDecal[] = [];
  private smokePuffs: ActiveSmokePuff[] = [];
  private lightPool: ActiveExplosionLightSlot[] = [];
  private shockwaves: ActiveShockwave[] = [];
  private sparks: ActiveSpark[] = [];
  private colorCursor = 0;
  private maxDecals = 150;
  private splatScale = 1;
  private graphicsQuality: GraphicsQuality = 'high';
  private grenadeQuality: GrenadeQuality = 'medium';
  private grenadeFlashLight = true;
  private grenadeDecals = true;

  private static readonly MAX_PEARLS = 130;
  private static readonly MAX_ASH_DECALS = 90;
  private static readonly PEARL_SPEED = 28;
  private static readonly PEARL_GRAVITY = -9.5;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    // Elongated bead/pearl geometry (stretched along +Z so lookAt aims tip forward)
    this.pearlGeometry = new THREE.SphereGeometry(0.022, 10, 8);
    this.pearlGeometry.scale(1, 1, 2.75);
    this.smokeGeometry = new THREE.SphereGeometry(0.32, 9, 7);
    this.shockwaveGeometry = new THREE.RingGeometry(0.68, 1.0, 28);
    this.shockwaveGeometry.rotateX(-Math.PI / 2);
    this.sparkGeometry = new THREE.SphereGeometry(0.02, 6, 5);
    this.sparkGeometry.scale(1, 1, 4.2);

    for (let i = 0; i < 8; i++) {
      this.splatTextures.push(createRandomSplatTexture(i));
    }
    for (let i = 0; i < 4; i++) {
      this.sootTextures.push(createSootTexture(i));
    }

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
        oldest.material.dispose();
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
        oldest.material.dispose();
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

  public spawnShot(origin: THREE.Vector3, direction: THREE.Vector3, fromRemote = false): void {
    if (this.pearls.length >= WaterSplatSystem.MAX_PEARLS) {
      const oldest = this.pearls.shift();
      if (oldest) {
        oldest.mesh.removeFromParent();
        oldest.material.dispose();
      }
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
    randomProps?: RandomPropManager | null,
  ): void {
    const tier = this.getEffectiveBlastTier();

    // 1. Pooled blast light illuminating the dining room without recompile hitches
    if (this.grenadeFlashLight) {
      const slot =
        this.lightPool.find((s) => !s.active) ??
        this.lightPool.reduce((oldest, cur) => (cur.age > oldest.age ? cur : oldest));
      slot.light.position.set(origin.x, origin.y + 0.35, origin.z);
      slot.light.intensity = 18;
      slot.active = true;
      slot.age = 0;
      slot.maxAge = 0.55;
      slot.peakIntensity = 18;
    }

    // 2. Expanding shockwave ring
    const waveMat = new THREE.MeshBasicMaterial({
      color: 0xffc864,
      transparent: true,
      opacity: 0.88,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const waveMesh = new THREE.Mesh(this.shockwaveGeometry, waveMat);
    waveMesh.position.set(origin.x, origin.y + 0.08, origin.z);
    waveMesh.scale.setScalar(0.35);
    waveMesh.raycast = () => {};
    this.scene.add(waveMesh);
    this.shockwaves.push({
      mesh: waveMesh,
      material: waveMat,
      age: 0,
      maxAge: 0.38,
      startScale: 0.35,
      endScale: 5.8,
    });

    // 3. White-hot inner core flash + rising stylized fireballs/flames (lightweight unlit materials)
    const coreMat = new THREE.MeshBasicMaterial({
      color: 0xfff0b3,
      transparent: true,
      opacity: 0.96,
      depthWrite: false,
    });
    const coreMesh = new THREE.Mesh(this.smokeGeometry, coreMat);
    coreMesh.position.copy(origin);
    coreMesh.scale.setScalar(0.75);
    coreMesh.raycast = () => {};
    this.scene.add(coreMesh);
    this.smokePuffs.push({
      mesh: coreMesh,
      material: coreMat,
      vel: new THREE.Vector3(0, 0.7, 0),
      age: 0,
      maxAge: 0.28,
      startScale: 0.75,
      endScale: 4.5,
      startOpacity: 0.96,
    });

    const flameColors = [0xff5500, 0xff7b00, 0xffa61a, 0xef4444];
    const flameCount = tier === 'low' ? 5 : tier === 'medium' ? 9 : 14;
    for (let i = 0; i < flameCount; i++) {
      const fColor = flameColors[i % flameColors.length];
      const flameMat = new THREE.MeshBasicMaterial({
        color: fColor,
        transparent: true,
        opacity: 0.9,
        depthWrite: false,
      });
      const flame = new THREE.Mesh(this.smokeGeometry, flameMat);
      const ang = (i / flameCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.45;
      const spd = 1.6 + Math.random() * 4.4;
      flame.position.set(
        origin.x + (Math.random() - 0.5) * 0.42,
        origin.y + Math.random() * 0.3,
        origin.z + (Math.random() - 0.5) * 0.42,
      );
      flame.raycast = () => {};
      this.scene.add(flame);
      this.smokePuffs.push({
        mesh: flame,
        material: flameMat,
        vel: new THREE.Vector3(Math.cos(ang) * spd, 1.8 + Math.random() * 3.8, Math.sin(ang) * spd),
        age: 0,
        maxAge: 0.44 + Math.random() * 0.34,
        startScale: 0.7 + Math.random() * 0.55,
        endScale: 3.1 + Math.random() * 1.9,
        startOpacity: 0.9,
      });
    }

    // 4. Glowing fiery sparks / embers shooting outward
    const sparkDir = new THREE.Vector3();
    const sparkCount = tier === 'low' ? 8 : tier === 'medium' ? 16 : 26;
    for (let i = 0; i < sparkCount; i++) {
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(THREE.MathUtils.lerp(-0.25, 0.96, Math.random()));
      sparkDir.set(
        Math.sin(phi) * Math.cos(theta),
        Math.cos(phi),
        Math.sin(phi) * Math.sin(theta),
      ).normalize();
      const sparkMat = new THREE.MeshBasicMaterial({
        color: Math.random() < 0.5 ? 0xffd166 : 0xff7b1a,
        transparent: true,
        opacity: 1.0,
      });
      const startPos = origin.clone().addScaledVector(sparkDir, 0.12);
      const spark = new THREE.Mesh(this.sparkGeometry, sparkMat);
      spark.position.copy(startPos);
      _lookTarget.copy(startPos).add(sparkDir);
      spark.lookAt(_lookTarget);
      spark.raycast = () => {};
      this.scene.add(spark);
      const speed = 11 + Math.random() * 15;
      this.sparks.push({
        mesh: spark,
        material: sparkMat,
        pos: startPos,
        vel: sparkDir.clone().multiplyScalar(speed),
        age: 0,
        maxAge: 0.45 + Math.random() * 0.5,
      });
    }

    // 5. Dark ash & smoke clouds
    const smokeCount = tier === 'low' ? 6 : tier === 'medium' ? 11 : 18;
    for (let i = 0; i < smokeCount; i++) {
      const dark = Math.random() < 0.72;
      const mat = new THREE.MeshBasicMaterial({
        color: dark ? 0x16161a : 0x36322f,
        transparent: true,
        opacity: 0.65,
        depthWrite: false,
      });
      const puff = new THREE.Mesh(this.smokeGeometry, mat);
      const ang = Math.random() * Math.PI * 2;
      const spd = 1.4 + Math.random() * 4.2;
      puff.position.set(
        origin.x + (Math.random() - 0.5) * 0.55,
        origin.y + Math.random() * 0.35,
        origin.z + (Math.random() - 0.5) * 0.55,
      );
      puff.raycast = () => {};
      this.scene.add(puff);
      this.smokePuffs.push({
        mesh: puff,
        material: mat,
        vel: new THREE.Vector3(Math.cos(ang) * spd, 1.2 + Math.random() * 2.5, Math.sin(ang) * spd),
        age: 0,
        maxAge: 1.5 + Math.random() * 1.1,
        startScale: 0.8 + Math.random() * 0.65,
        endScale: 3.6 + Math.random() * 2.2,
        startOpacity: 0.56 + Math.random() * 0.2,
      });
    }

    // 6. Burst of flying paint pearls in 3D
    const dir = new THREE.Vector3();
    const pearlCount = tier === 'low' ? 10 : tier === 'medium' ? 22 : 36;
    for (let i = 0; i < pearlCount; i++) {
      if (this.pearls.length >= WaterSplatSystem.MAX_PEARLS) {
        const oldest = this.pearls.shift();
        if (oldest) {
          oldest.mesh.removeFromParent();
          oldest.material.dispose();
        }
      }
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(THREE.MathUtils.lerp(-0.45, 0.96, Math.random()));
      dir.set(
        Math.sin(phi) * Math.cos(theta),
        Math.cos(phi),
        Math.sin(phi) * Math.sin(theta),
      ).normalize();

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

    // 7. Radial ash/soot dispersion on nearby surfaces
    const ashOrigin = origin.clone();
    ashOrigin.y += 0.12;
    const ashRays = tier === 'low' ? 5 : tier === 'medium' ? 10 : 18;
    for (let i = 0; i < ashRays; i++) {
      if (i < 4) {
        const a = (i / 4) * Math.PI * 2 + Math.random() * 0.45;
        dir.set(Math.cos(a) * 0.4, -0.9, Math.sin(a) * 0.4).normalize();
      } else {
        const theta = Math.random() * Math.PI * 2;
        const phi = Math.acos(THREE.MathUtils.lerp(-0.92, 0.82, Math.random()));
        dir.set(
          Math.sin(phi) * Math.cos(theta),
          Math.cos(phi),
          Math.sin(phi) * Math.sin(theta),
        ).normalize();
      }

      _ray.set(ashOrigin, dir);
      const hit = map.bvh.raycastFirst(_ray, THREE.DoubleSide);
      const maxAshDist = 5.8;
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

      const propHit = randomProps?.raycastProjectile(ashOrigin, dir, maxAshDist) ?? null;
      if (propHit && (!hit || propHit.distance < hit.distance)) {
        const falloff = Math.max(0.32, 1 - propHit.distance / maxAshDist);
        this.createPropAshDecal(propHit, falloff);
      }
    }

    // 8. Close-range paint splatters in the blast zone
    const splatRays = tier === 'low' ? 4 : tier === 'medium' ? 8 : 14;
    for (let i = 0; i < splatRays; i++) {
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(THREE.MathUtils.lerp(-0.88, 0.85, Math.random()));
      dir.set(
        Math.sin(phi) * Math.cos(theta),
        Math.cos(phi),
        Math.sin(phi) * Math.sin(theta),
      ).normalize();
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

  public spawnAshExplosion(
    origin: THREE.Vector3,
    map: LoadedMap,
    randomProps?: RandomPropManager | null,
  ): void {
    if (!this.grenadeDecals) return;
    const tier = this.getEffectiveBlastTier();
    const dir = new THREE.Vector3();
    const ashOrigin = origin.clone();
    ashOrigin.y += 0.14;
    const ashRays = tier === 'low' ? 6 : tier === 'medium' ? 12 : 20;
    for (let i = 0; i < ashRays; i++) {
      if (i < 4) {
        const a = (i / 4) * Math.PI * 2 + Math.random() * 0.45;
        dir.set(Math.cos(a) * 0.45, -0.9, Math.sin(a) * 0.45).normalize();
      } else {
        const theta = Math.random() * Math.PI * 2;
        const phi = Math.acos(THREE.MathUtils.lerp(-0.92, 0.82, Math.random()));
        dir.set(
          Math.sin(phi) * Math.cos(theta),
          Math.cos(phi),
          Math.sin(phi) * Math.sin(theta),
        ).normalize();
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

      const propHit = randomProps?.raycastProjectile(ashOrigin, dir, maxAshDist) ?? null;
      if (propHit && (!hit || propHit.distance < hit.distance)) {
        const falloff = Math.max(0.32, 1 - propHit.distance / maxAshDist);
        this.createPropAshDecal(propHit, falloff);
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
        const dir = _stepVec.clone().divideScalar(stepLen);
        _ray.set(p.pos, dir);
        const hit = map.bvh.raycastFirst(_ray, THREE.DoubleSide);
        const mapDist = hit ? hit.distance : Infinity;

        if (!p.fromRemote && remotePlayers) {
          const rHit = remotePlayers.raycastProjectile(p.pos, dir, stepLen + 0.04);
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
            const bHit = b.raycastProjectile(p.pos, dir, stepLen + 0.03);
            if (bHit && bHit.distance < mapDist) {
              b.applyProjectileImpact(dir, 5.2);
              this.removePearlAt(i);
              hitBomb = true;
              break;
            }
          }
          if (hitBomb) continue;
        }

        const propHit = randomProps
          ? randomProps.raycastProjectile(p.pos, dir, stepLen + 0.03)
          : null;

        if (propHit && propHit.distance < mapDist && propHit.distance <= stepLen + 0.03) {
          this.createPropConformalSplat(propHit, p.color);
          propHit.prop.applyProjectileImpact(dir, 5.4);
          this.removePearlAt(i);
          continue;
        }

        if (hit && hit.distance <= stepLen + 0.025) {
          if (hit.face) {
            _hitNormal.copy(hit.face.normal);
            if (_hitNormal.dot(dir) > 0) {
              _hitNormal.negate();
            }
          } else {
            _hitNormal.copy(dir).negate();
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

    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const sp = this.sparks[i];
      sp.age += dt;
      if (sp.age >= sp.maxAge) {
        sp.mesh.removeFromParent();
        sp.material.dispose();
        this.sparks.splice(i, 1);
        continue;
      }
      sp.vel.y -= 15.0 * dt;
      sp.vel.multiplyScalar(Math.exp(-0.9 * dt));
      sp.pos.addScaledVector(sp.vel, dt);
      sp.mesh.position.copy(sp.pos);
      _lookTarget.copy(sp.pos).add(sp.vel);
      sp.mesh.lookAt(_lookTarget);
      const t = sp.age / sp.maxAge;
      sp.material.opacity = 1 - t;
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

    // Orient projector along surface normal with random roll so each stain orientation varies
    _helper.position.copy(hitPoint);
    _lookTarget.copy(hitPoint).add(hitNormal);
    _helper.lookAt(_lookTarget);
    _helper.rotateZ(Math.random() * Math.PI * 2);

    // Extract only the nearby BVH triangles within the decal bounding box (<0.1ms even on 150k tri meshes)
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

    // Tiny offset along impact normal + polygonOffset prevents z-fighting while conforming to curves/edges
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

    // Offset slightly along world normal before converting into hitMesh's local space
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
        oldest.material.dispose();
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

    const tex = this.sootTextures[Math.floor(Math.random() * this.sootTextures.length)];
    const material = new THREE.MeshStandardMaterial({
      color: Math.random() < 0.5 ? 0x101114 : 0x1a1715,
      map: tex,
      transparent: true,
      opacity: THREE.MathUtils.clamp(0.32 + intensity * 0.48, 0.25, 0.8),
      depthWrite: false,
      roughness: 0.96,
      metalness: 0.0,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });

    const decalMesh = new THREE.Mesh(decalGeom, material);
    decalMesh.renderOrder = 1;
    this.scene.add(decalMesh);

    this.ashDecals.push({
      mesh: decalMesh,
      geometry: decalGeom,
      material,
      createdAt: performance.now(),
    });
  }

  private createPropAshDecal(propHit: PropProjectileHit, intensity: number): void {
    const prop = propHit.prop;
    const hitPoint = propHit.point;
    const hitNormal = propHit.normal;
    const maxSplat = Math.max(0.2, prop.radius * 1.8);
    const splatSize = Math.min(maxSplat, (0.35 + Math.random() * 0.25) * (0.7 + intensity * 0.5));
    const size = new THREE.Vector3(splatSize, splatSize, Math.min(0.2, prop.radius * 1.1));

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
        posAttr.getX(i) + hitNormal.x * 0.0018,
        posAttr.getY(i) + hitNormal.y * 0.0018,
        posAttr.getZ(i) + hitNormal.z * 0.0018,
      );
    }
    _invMatrix.copy(propHit.hitMesh.matrixWorld).invert();
    decalGeom.applyMatrix4(_invMatrix);
    decalGeom.computeBoundingSphere();

    const tex = this.sootTextures[Math.floor(Math.random() * this.sootTextures.length)];
    const material = new THREE.MeshStandardMaterial({
      color: 0x121214,
      map: tex,
      transparent: true,
      opacity: THREE.MathUtils.clamp(0.35 + intensity * 0.45, 0.25, 0.78),
      depthWrite: false,
      roughness: 0.96,
      metalness: 0.0,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });

    const decalMesh = new THREE.Mesh(decalGeom, material);
    decalMesh.renderOrder = 1;
    decalMesh.raycast = () => {};
    propHit.hitMesh.add(decalMesh);
    prop.addAttachedDecal(decalMesh, decalGeom, material);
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
      d.material.dispose();
    }
    this.decals = [];

    for (const a of this.ashDecals) {
      a.mesh.removeFromParent();
      a.geometry.dispose();
      a.material.dispose();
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

    for (const sp of this.sparks) {
      sp.mesh.removeFromParent();
      sp.material.dispose();
    }
    this.sparks = [];

    randomProps?.clearAllDecals();
  }

  public dispose(): void {
    this.clear();
    for (const slot of this.lightPool) {
      slot.light.removeFromParent();
      slot.light.dispose();
    }
    this.lightPool = [];
    this.pearlGeometry.dispose();
    this.smokeGeometry.dispose();
    this.shockwaveGeometry.dispose();
    this.sparkGeometry.dispose();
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
