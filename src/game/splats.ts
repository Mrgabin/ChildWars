import * as THREE from 'three';
import { DecalGeometry } from 'three/addons/geometries/DecalGeometry.js';
import type { PropProjectileHit, RandomPropManager } from './props';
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
}

interface ActiveDecal {
  mesh: THREE.Mesh;
  geometry: THREE.BufferGeometry;
  material: THREE.MeshStandardMaterial;
  createdAt: number;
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

export class WaterSplatSystem {
  private scene: THREE.Scene;
  private pearlGeometry: THREE.BufferGeometry;
  private splatTextures: THREE.CanvasTexture[] = [];
  private pearls: ActivePearl[] = [];
  private decals: ActiveDecal[] = [];
  private colorCursor = 0;
  private maxDecals = 64;
  private splatScale = 1;

  private static readonly MAX_PEARLS = 24;
  private static readonly PEARL_SPEED = 28;
  private static readonly PEARL_GRAVITY = -9.5;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    // Elongated bead/pearl geometry (stretched along +Z so lookAt aims tip forward)
    this.pearlGeometry = new THREE.SphereGeometry(0.022, 10, 8);
    this.pearlGeometry.scale(1, 1, 2.75);

    for (let i = 0; i < 8; i++) {
      this.splatTextures.push(createRandomSplatTexture(i));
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

  public spawnShot(origin: THREE.Vector3, direction: THREE.Vector3): void {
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
    });
  }

  public update(dt: number, map: LoadedMap, randomProps?: RandomPropManager | null): void {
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

    randomProps?.clearAllDecals();
  }

  public dispose(): void {
    this.clear();
    this.pearlGeometry.dispose();
    for (const t of this.splatTextures) {
      t.dispose();
    }
    this.splatTextures = [];
  }
}
