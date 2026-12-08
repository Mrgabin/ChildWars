import * as THREE from 'three';
import { loadCachedGltf } from './assetCache';
import { FirstPersonController } from './physics';
import { evaluateCursorPickup } from './pickup';
import type { BombProp } from './bomb';
import type { RandomPropManager } from './props';
import { pickSeparatedSpot, scanRoomSpawnPools, type RoomSpawnPools } from './spawn';
import type { GraphicsQuality, GrenadeQuality, HeldPose } from './types';
import type { LoadedMap } from './world';
import miniCarUrl from './Objet/utiliter/minivoiture.glb?url';

export const DEFAULT_MINICAR_HELD_POSE: HeldPose = {
  posX: 0.27,
  posY: -0.24,
  posZ: -0.52,
  rotX: 8,
  rotY: -125,
  rotZ: 4,
  scale: 0.65,
};

export type MiniCarState = 'hidden' | 'ground' | 'held' | 'stashed' | 'driving';

export interface MiniCarDriveInput {
  forward: number;
  right: number;
  sprint: boolean;
  jumpJustPressed: boolean;
  yaw: number;
}

export interface MiniCarUpdateEvents {
  spawnedAt?: { x: number; y: number; z: number; yaw: number };
  tick?: boolean;
  urgentTick?: boolean;
  explodedAt?: THREE.Vector3;
}

const _capsuleSeg = new THREE.Line3();
const _capsuleBox = new THREE.Box3();
const _triPoint = new THREE.Vector3();
const _segPoint = new THREE.Vector3();
const _delta = new THREE.Vector3();
const _normal = new THREE.Vector3();
const _triNormal = new THREE.Vector3();
const _ray = new THREE.Ray();
const _stepVec = new THREE.Vector3();
const _stepDir = new THREE.Vector3();
const _lookTarget = new THREE.Vector3();
const _carCenter = new THREE.Vector3();
const _projRaycaster = new THREE.Raycaster();
const _down = new THREE.Vector3(0, -1, 0);

function lerpAngle(current: number, target: number, alpha: number): number {
  let diff = ((target - current + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return current + diff * alpha;
}

function createGearGeometry(teeth: number, outerR: number, innerR: number, depth: number): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  const rootR = outerR * 0.76;
  const step = (Math.PI * 2) / teeth;

  for (let i = 0; i < teeth; i++) {
    const a0 = i * step;
    const a1 = a0 + step * 0.18;
    const a2 = a0 + step * 0.3;
    const a3 = a0 + step * 0.62;
    const a4 = a0 + step * 0.74;

    if (i === 0) {
      shape.moveTo(Math.cos(a0) * rootR, Math.sin(a0) * rootR);
    } else {
      shape.lineTo(Math.cos(a0) * rootR, Math.sin(a0) * rootR);
    }
    shape.lineTo(Math.cos(a1) * rootR, Math.sin(a1) * rootR);
    shape.lineTo(Math.cos(a2) * outerR, Math.sin(a2) * outerR);
    shape.lineTo(Math.cos(a3) * outerR, Math.sin(a3) * outerR);
    shape.lineTo(Math.cos(a4) * rootR, Math.sin(a4) * rootR);
  }
  shape.closePath();

  const hole = new THREE.Path();
  hole.absarc(0, 0, innerR, 0, Math.PI * 2, true);
  shape.holes.push(hole);

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelThickness: depth * 0.22,
    bevelSize: outerR * 0.04,
    bevelSegments: 1,
    curveSegments: 8,
  });
  geo.center();
  return geo;
}

type DebrisLayMode = 'flat_xy' | 'flat_xz' | 'wheel' | 'rod' | 'shard';

interface DebrisPiece {
  mesh: THREE.Mesh;
  material: THREE.MeshStandardMaterial;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  rotVel: THREE.Vector3;
  radius: number;
  restHeight: number;
  layMode: DebrisLayMode;
  restitution: number;
  settled: boolean;
  groundTime: number;
}

interface FlamePiece {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  vel: THREE.Vector3;
  age: number;
  maxAge: number;
  startScale: number;
  endScale: number;
  flickerPhase: number;
}

interface SmokePiece {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  vel: THREE.Vector3;
  age: number;
  maxAge: number;
  startScale: number;
  endScale: number;
  startOpacity: number;
}

interface EmberSpark {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  maxAge: number;
}

interface ShockRing {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  age: number;
  maxAge: number;
  endScale: number;
}

interface BlastLightSlot {
  light: THREE.PointLight;
  active: boolean;
  age: number;
  maxAge: number;
  peakIntensity: number;
}

/**
 * Renders mechanical mini-car explosions: spinning toothed gears, chassis/wheel/glass
 * car fragments bouncing off the room, licking little flames, embers, smoke & shockwave.
 */
export class MiniCarExplosionSystem {
  private scene: THREE.Scene;
  private isSoftwareGl: boolean;

  private gearGeo8: THREE.BufferGeometry;
  private gearGeo10: THREE.BufferGeometry;
  private panelGeo: THREE.BufferGeometry;
  private wheelGeo: THREE.BufferGeometry;
  private bumperGeo: THREE.BufferGeometry;
  private shardGeo: THREE.BufferGeometry;
  private flameConeGeo: THREE.BufferGeometry;
  private smokeGeo: THREE.BufferGeometry;
  private sparkGeo: THREE.BufferGeometry;
  private ringGeo: THREE.BufferGeometry;

  private static readonly MAX_PERSISTENT_DEBRIS = 140;

  private debris: DebrisPiece[] = [];
  private flames: FlamePiece[] = [];
  private smoke: SmokePiece[] = [];
  private sparks: EmberSpark[] = [];
  private rings: ShockRing[] = [];
  private lightPool: BlastLightSlot[] = [];
  private graphicsQuality: GraphicsQuality = 'high';
  private grenadeQuality: GrenadeQuality = 'medium';
  private flashLightEnabled = true;

  constructor(scene: THREE.Scene, isSoftwareGl: boolean) {
    this.scene = scene;
    this.isSoftwareGl = isSoftwareGl;

    this.gearGeo8 = createGearGeometry(8, 0.068, 0.02, 0.022);
    this.gearGeo10 = createGearGeometry(10, 0.052, 0.015, 0.018);
    this.panelGeo = new THREE.BoxGeometry(0.14, 0.025, 0.11);
    this.wheelGeo = new THREE.CylinderGeometry(0.055, 0.055, 0.036, 12);
    this.wheelGeo.rotateZ(Math.PI / 2);
    this.bumperGeo = new THREE.CylinderGeometry(0.014, 0.014, 0.16, 8);
    this.shardGeo = new THREE.ConeGeometry(0.045, 0.09, 4);
    this.flameConeGeo = new THREE.ConeGeometry(0.19, 0.48, 8);
    this.smokeGeo = new THREE.SphereGeometry(0.26, 9, 8);
    this.sparkGeo = new THREE.SphereGeometry(0.022, 6, 5);
    this.sparkGeo.scale(1, 1, 4.4);
    this.ringGeo = new THREE.RingGeometry(0.65, 1.0, 28);
    this.ringGeo.rotateX(-Math.PI / 2);

    // Pre-attach persistent PointLights to avoid mid-round WebGL shader recompilations
    for (let i = 0; i < 2; i++) {
      const light = new THREE.PointLight(0xff6b1a, 0, 15, 1.5);
      light.position.set(0, -100, 0);
      this.scene.add(light);
      this.lightPool.push({
        light,
        active: false,
        age: 0,
        maxAge: 0.65,
        peakIntensity: 20,
      });
    }
  }

  public setExplosionSettings(
    graphicsQuality: GraphicsQuality,
    grenadeQuality: GrenadeQuality,
    flashLightEnabled: boolean,
  ): void {
    this.graphicsQuality = graphicsQuality;
    this.grenadeQuality = grenadeQuality;
    this.flashLightEnabled = flashLightEnabled;
    if (!flashLightEnabled) {
      for (const slot of this.lightPool) {
        slot.active = false;
        slot.light.intensity = 0;
      }
    }
  }

  private getQualityTier(): 'low' | 'medium' | 'high' {
    if (this.graphicsQuality === 'low' || this.grenadeQuality === 'low') return 'low';
    if (this.graphicsQuality === 'medium' || this.grenadeQuality === 'medium') return 'medium';
    return 'high';
  }

  public spawnExplosion(origin: THREE.Vector3): void {
    const tier = this.getQualityTier();

    // 1. Pooled warm orange-yellow blast light (never added/removed mid-round)
    if (this.flashLightEnabled && !this.isSoftwareGl) {
      const slot =
        this.lightPool.find((s) => !s.active) ??
        this.lightPool.reduce((oldest, cur) => (cur.age > oldest.age ? cur : oldest));
      slot.light.position.set(origin.x, origin.y + 0.35, origin.z);
      slot.light.intensity = 20;
      slot.active = true;
      slot.age = 0;
      slot.maxAge = 0.65;
      slot.peakIntensity = 20;
    }

    // 2. Ground shockwave ring
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xffc857,
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const ring = new THREE.Mesh(this.ringGeo, ringMat);
    ring.position.set(origin.x, origin.y + 0.06, origin.z);
    ring.scale.setScalar(0.25);
    ring.raycast = () => {};
    this.scene.add(ring);
    this.rings.push({ mesh: ring, material: ringMat, age: 0, maxAge: 0.42, endScale: 6.2 });

    // 3. Hot core flash + licking little flames (lightweight unlit materials to prevent shader hitches)
    const flameColors = [0xff4500, 0xff7700, 0xffaa00, 0xffd166, 0xef4444];
    const flameCount = tier === 'low' ? 10 : tier === 'medium' ? 16 : 22;
    for (let i = 0; i < flameCount; i++) {
      const fColor = flameColors[i % flameColors.length];
      const mat = new THREE.MeshBasicMaterial({
        color: fColor,
        transparent: true,
        opacity: 0.94,
        depthWrite: false,
      });
      const isCone = i % 2 === 0;
      const mesh = new THREE.Mesh(isCone ? this.flameConeGeo : this.smokeGeo, mat);
      const ang = (i / flameCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.4;
      const spd = 1.1 + Math.random() * 4.1;
      mesh.position.set(
        origin.x + (Math.random() - 0.5) * 0.36,
        origin.y + 0.05 + Math.random() * 0.25,
        origin.z + (Math.random() - 0.5) * 0.36,
      );
      mesh.rotation.set(
        (Math.random() - 0.5) * 0.7,
        Math.random() * Math.PI * 2,
        (Math.random() - 0.5) * 0.7,
      );
      mesh.raycast = () => {};
      this.scene.add(mesh);

      this.flames.push({
        mesh,
        material: mat,
        vel: new THREE.Vector3(Math.cos(ang) * spd, 2.2 + Math.random() * 3.8, Math.sin(ang) * spd),
        age: 0,
        maxAge: 0.42 + Math.random() * 0.42,
        startScale: isCone ? 0.65 + Math.random() * 0.55 : 0.48 + Math.random() * 0.4,
        endScale: isCone ? 1.7 + Math.random() * 1.1 : 1.9 + Math.random() * 1.2,
        flickerPhase: Math.random() * Math.PI * 2,
      });
    }

    // 4. Spinning toothed gears flying out ("petits engrenages") — stay on floor
    const gearColors = [0xcbd5e1, 0x94a3b8, 0xd97706, 0x475569];
    const gearCount = tier === 'low' ? 8 : tier === 'medium' ? 12 : 16;
    for (let i = 0; i < gearCount; i++) {
      const mat = new THREE.MeshStandardMaterial({
        color: gearColors[i % gearColors.length],
        roughness: 0.28,
        metalness: 0.86,
      });
      const geo = i % 2 === 0 ? this.gearGeo8 : this.gearGeo10;
      const mesh = new THREE.Mesh(geo, mat);
      const startPos = origin.clone().add(
        new THREE.Vector3(
          (Math.random() - 0.5) * 0.24,
          0.12 + Math.random() * 0.14,
          (Math.random() - 0.5) * 0.24,
        ),
      );
      const pieceScale = 0.8 + Math.random() * 0.7;
      mesh.position.copy(startPos);
      mesh.scale.setScalar(pieceScale);
      mesh.castShadow = !this.isSoftwareGl;
      mesh.receiveShadow = true;
      mesh.raycast = () => {};
      this.scene.add(mesh);

      const ang = (i / gearCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.45;
      const horizSpd = 2.6 + Math.random() * 5.2;
      this.pushDebris({
        mesh,
        material: mat,
        pos: startPos,
        vel: new THREE.Vector3(
          Math.cos(ang) * horizSpd,
          3.0 + Math.random() * 5.2,
          Math.sin(ang) * horizSpd,
        ),
        rotVel: new THREE.Vector3(
          (Math.random() - 0.5) * 20,
          (Math.random() - 0.5) * 20,
          (Math.random() - 0.5) * 24,
        ),
        radius: 0.042 * pieceScale,
        restHeight: 0.012 * pieceScale,
        layMode: 'flat_xy',
        restitution: 0.45,
        settled: false,
        groundTime: 0,
      });
    }

    // 5. Car debris chunks ("petits bouts de voiture": body panels, tires, bumper bars, glass shards) — stay on floor
    const partCount = tier === 'low' ? 12 : tier === 'medium' ? 16 : 20;
    for (let i = 0; i < partCount; i++) {
      let geo: THREE.BufferGeometry;
      let color: number;
      let roughness = 0.42;
      let metalness = 0.25;
      let startOpacity = 1;
      let transparent = false;
      let radius = 0.045;
      let baseRestHeight = 0.014;
      let layMode: DebrisLayMode = 'flat_xz';

      if (i < 4) {
        // 4 mini wheels / tires
        geo = this.wheelGeo;
        color = 0x18181b;
        roughness = 0.85;
        metalness = 0.1;
        radius = 0.048;
        baseRestHeight = 0.019;
        layMode = 'wheel';
      } else if (i < 12) {
        // Painted car hood / fender panels (matches minivoiture.glb lime-yellow + white accents)
        geo = this.panelGeo;
        color = i % 3 === 0 ? 0xf8fafc : i % 2 === 0 ? 0xc8e818 : 0x9eb812;
        roughness = 0.34;
        metalness = 0.22;
        radius = 0.042;
        baseRestHeight = 0.013;
        layMode = 'flat_xz';
      } else if (i < 16) {
        // Metallic bumper / axle rods
        geo = this.bumperGeo;
        color = 0x334155;
        roughness = 0.32;
        metalness = 0.8;
        radius = 0.032;
        baseRestHeight = 0.014;
        layMode = 'rod';
      } else {
        // Blue-tinted windshield glass shards
        geo = this.shardGeo;
        color = 0x67c7ff;
        roughness = 0.12;
        metalness = 0.15;
        startOpacity = 0.82;
        transparent = true;
        radius = 0.035;
        baseRestHeight = 0.02;
        layMode = 'shard';
      }

      const mat = new THREE.MeshStandardMaterial({
        color,
        roughness,
        metalness,
        transparent,
        opacity: startOpacity,
      });
      const mesh = new THREE.Mesh(geo, mat);
      const startPos = origin.clone().add(
        new THREE.Vector3(
          (Math.random() - 0.5) * 0.28,
          0.12 + Math.random() * 0.16,
          (Math.random() - 0.5) * 0.28,
        ),
      );
      const pieceScale = 0.75 + Math.random() * 0.55;
      mesh.position.copy(startPos);
      mesh.rotation.set(Math.random() * Math.PI, Math.random() * Math.PI, Math.random() * Math.PI);
      mesh.scale.setScalar(pieceScale);
      mesh.castShadow = !this.isSoftwareGl;
      mesh.receiveShadow = true;
      mesh.raycast = () => {};
      this.scene.add(mesh);

      const ang = Math.random() * Math.PI * 2;
      const horizSpd = 2.4 + Math.random() * 5.8;
      this.pushDebris({
        mesh,
        material: mat,
        pos: startPos,
        vel: new THREE.Vector3(
          Math.cos(ang) * horizSpd,
          2.8 + Math.random() * 5.6,
          Math.sin(ang) * horizSpd,
        ),
        rotVel: new THREE.Vector3(
          (Math.random() - 0.5) * 18,
          (Math.random() - 0.5) * 18,
          (Math.random() - 0.5) * 18,
        ),
        radius: radius * pieceScale,
        restHeight: baseRestHeight * pieceScale,
        layMode,
        restitution: i < 4 ? 0.52 : 0.36,
        settled: false,
        groundTime: 0,
      });
    }

    // 6. Hot fiery sparks / embers
    const sparkDir = new THREE.Vector3();
    const sparkCount = tier === 'low' ? 12 : tier === 'medium' ? 20 : 30;
    for (let i = 0; i < sparkCount; i++) {
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(THREE.MathUtils.lerp(-0.2, 0.96, Math.random()));
      sparkDir.set(
        Math.sin(phi) * Math.cos(theta),
        Math.cos(phi),
        Math.sin(phi) * Math.sin(theta),
      ).normalize();
      const mat = new THREE.MeshBasicMaterial({
        color: Math.random() < 0.5 ? 0xffd166 : 0xff7b1a,
        transparent: true,
        opacity: 1,
      });
      const startPos = origin.clone().addScaledVector(sparkDir, 0.14);
      const spark = new THREE.Mesh(this.sparkGeo, mat);
      spark.position.copy(startPos);
      _lookTarget.copy(startPos).add(sparkDir);
      spark.lookAt(_lookTarget);
      spark.raycast = () => {};
      this.scene.add(spark);
      this.sparks.push({
        mesh: spark,
        material: mat,
        pos: startPos,
        vel: sparkDir.clone().multiplyScalar(9 + Math.random() * 14),
        age: 0,
        maxAge: 0.45 + Math.random() * 0.5,
      });
    }

    // 7. Dark oily smoke puffs rising above the wreckage
    const smokeCount = tier === 'low' ? 7 : tier === 'medium' ? 12 : 18;
    for (let i = 0; i < smokeCount; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: Math.random() < 0.65 ? 0x18181b : 0x33302e,
        transparent: true,
        opacity: 0.62,
        depthWrite: false,
      });
      const puff = new THREE.Mesh(this.smokeGeo, mat);
      const ang = Math.random() * Math.PI * 2;
      const spd = 1.0 + Math.random() * 3.4;
      puff.position.set(
        origin.x + (Math.random() - 0.5) * 0.45,
        origin.y + 0.1 + Math.random() * 0.25,
        origin.z + (Math.random() - 0.5) * 0.45,
      );
      puff.raycast = () => {};
      this.scene.add(puff);
      this.smoke.push({
        mesh: puff,
        material: mat,
        vel: new THREE.Vector3(Math.cos(ang) * spd, 1.3 + Math.random() * 2.5, Math.sin(ang) * spd),
        age: 0,
        maxAge: 1.4 + Math.random() * 1.1,
        startScale: 0.6 + Math.random() * 0.45,
        endScale: 3.1 + Math.random() * 2.0,
        startOpacity: 0.55 + Math.random() * 0.2,
      });
    }
  }

  private pushDebris(piece: DebrisPiece): void {
    while (this.debris.length >= MiniCarExplosionSystem.MAX_PERSISTENT_DEBRIS) {
      const oldest = this.debris.shift();
      if (oldest) {
        oldest.mesh.removeFromParent();
        oldest.material.dispose();
      }
    }
    this.debris.push(piece);
  }

  private settleDebrisOnSurface(d: DebrisPiece, floorY: number): void {
    d.settled = true;
    d.vel.set(0, 0, 0);
    d.rotVel.set(0, 0, 0);
    d.pos.y = floorY + d.restHeight;
    d.mesh.position.copy(d.pos);

    const spinYaw = d.mesh.rotation.y;
    if (d.layMode === 'flat_xy') {
      // ExtrudeGeometry gear lies flat when pitched ±90° around X
      d.mesh.rotation.set(Math.PI * 0.5, spinYaw, d.mesh.rotation.z);
    } else if (d.layMode === 'flat_xz') {
      // Body panels already lie thin along Y
      d.mesh.rotation.set(0, spinYaw, 0);
    } else if (d.layMode === 'wheel') {
      // Tire can lie flat on its side (rotZ=90° cancels the baked rotateZ) or lean slightly
      d.mesh.rotation.set(0, spinYaw, Math.PI * 0.5);
    } else if (d.layMode === 'rod') {
      // Bumper bar lies horizontally on floor
      d.mesh.rotation.set(Math.PI * 0.5, spinYaw, 0);
    } else {
      // Glass shard lies on its side
      d.mesh.rotation.set(Math.PI * 0.5, spinYaw, 0.25);
    }
  }

  public update(dt: number, map: LoadedMap): void {
    // 1. Gears & car parts with BVH bounce — settle cleanly and remain persistently on the floor
    for (let i = this.debris.length - 1; i >= 0; i--) {
      const d = this.debris[i];
      if (d.settled) continue;

      if (d.pos.y < map.bounds.min.y - 6) {
        d.mesh.removeFromParent();
        d.material.dispose();
        this.debris.splice(i, 1);
        continue;
      }

      d.vel.y -= 19.0 * dt;
      _stepVec.copy(d.vel).multiplyScalar(dt);
      const stepLen = _stepVec.length();
      let restedFloorY: number | null = null;

      if (stepLen > 1e-5) {
        _stepDir.copy(_stepVec).divideScalar(stepLen);
        _ray.origin.copy(d.pos);
        _ray.direction.copy(_stepDir);
        const hit = map.bvh.raycastFirst(_ray, THREE.DoubleSide);
        if (hit && hit.distance <= stepLen + d.radius) {
          if (hit.face) {
            _normal.copy(hit.face.normal);
            if (_normal.dot(_stepDir) > 0) _normal.negate();
          } else {
            _normal.copy(_stepDir).negate();
          }
          _normal.normalize();
          d.pos.copy(hit.point).addScaledVector(_normal, d.radius + 0.004);

          const vn = d.vel.dot(_normal);
          if (vn < 0) {
            d.vel.addScaledVector(_normal, -(1 + d.restitution) * vn);
            d.vel.multiplyScalar(0.72);
            d.rotVel.multiplyScalar(0.66);
            if (_normal.y > 0.65 && Math.abs(d.vel.y) < 0.75) {
              d.vel.y = 0;
              d.vel.x *= 0.8;
              d.vel.z *= 0.8;
              d.rotVel.multiplyScalar(0.5);
              restedFloorY = hit.point.y;
            }
          } else if (_normal.y > 0.65) {
            restedFloorY = hit.point.y;
          }
        } else {
          d.pos.add(_stepVec);
        }
      }

      // Check downward floor contact so rolling pieces never clip and settle smoothly
      if (restedFloorY === null && d.vel.y <= 0.15) {
        _ray.origin.set(d.pos.x, d.pos.y + 0.04, d.pos.z);
        _ray.direction.copy(_down);
        const floorHit = map.bvh.raycastFirst(_ray, THREE.DoubleSide);
        if (floorHit && floorHit.distance <= d.radius + 0.048) {
          if (d.pos.y < floorHit.point.y + d.radius) {
            d.pos.y = floorHit.point.y + d.radius;
          }
          if (Math.abs(d.vel.y) < 0.75) {
            d.vel.y = 0;
            d.vel.x *= Math.exp(-8.5 * dt);
            d.vel.z *= Math.exp(-8.5 * dt);
            d.rotVel.multiplyScalar(Math.exp(-7.5 * dt));
            restedFloorY = floorHit.point.y;
          }
        }
      }

      if (restedFloorY !== null) {
        d.groundTime += dt;
        const horizSpd = Math.hypot(d.vel.x, d.vel.z);
        if ((horizSpd < 0.28 && d.groundTime > 0.12) || d.groundTime > 1.2) {
          this.settleDebrisOnSurface(d, restedFloorY);
          continue;
        }
      } else {
        d.groundTime = 0;
      }

      d.mesh.position.copy(d.pos);
      d.mesh.rotation.x += d.rotVel.x * dt;
      d.mesh.rotation.y += d.rotVel.y * dt;
      d.mesh.rotation.z += d.rotVel.z * dt;
    }

    // 2. Little flames
    for (let i = this.flames.length - 1; i >= 0; i--) {
      const f = this.flames[i];
      f.age += dt;
      if (f.age >= f.maxAge) {
        f.mesh.removeFromParent();
        f.material.dispose();
        this.flames.splice(i, 1);
        continue;
      }
      const t = f.age / f.maxAge;
      f.mesh.position.addScaledVector(f.vel, dt);
      f.vel.multiplyScalar(Math.exp(-2.8 * dt));
      f.vel.y += 1.4 * dt;
      const flicker = 0.85 + 0.25 * Math.sin(performance.now() * 0.035 + f.flickerPhase);
      const scale = THREE.MathUtils.lerp(f.startScale, f.endScale, 1 - Math.pow(1 - t, 2)) * flicker;
      f.mesh.scale.setScalar(scale);
      f.material.opacity = 0.94 * (1 - t * t);
    }

    // 3. Smoke puffs
    for (let i = this.smoke.length - 1; i >= 0; i--) {
      const s = this.smoke[i];
      s.age += dt;
      if (s.age >= s.maxAge) {
        s.mesh.removeFromParent();
        s.material.dispose();
        this.smoke.splice(i, 1);
        continue;
      }
      const t = s.age / s.maxAge;
      s.mesh.position.addScaledVector(s.vel, dt);
      s.vel.multiplyScalar(Math.exp(-2.0 * dt));
      const scale = THREE.MathUtils.lerp(s.startScale, s.endScale, 1 - Math.pow(1 - t, 2));
      s.mesh.scale.setScalar(scale);
      s.material.opacity = s.startOpacity * (1 - t);
    }

    // 4. Fiery sparks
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
      sp.material.opacity = 1 - sp.age / sp.maxAge;
    }

    // 5. Shockwaves
    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i];
      r.age += dt;
      if (r.age >= r.maxAge) {
        r.mesh.removeFromParent();
        r.material.dispose();
        this.rings.splice(i, 1);
        continue;
      }
      const t = r.age / r.maxAge;
      r.mesh.scale.setScalar(THREE.MathUtils.lerp(0.25, r.endScale, 1 - Math.pow(1 - t, 2.2)));
      r.material.opacity = 0.9 * Math.pow(1 - t, 1.5);
    }

    // 6. Pooled Lights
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
  }

  public clear(): void {
    for (const d of this.debris) {
      d.mesh.removeFromParent();
      d.material.dispose();
    }
    this.debris = [];

    for (const f of this.flames) {
      f.mesh.removeFromParent();
      f.material.dispose();
    }
    this.flames = [];

    for (const s of this.smoke) {
      s.mesh.removeFromParent();
      s.material.dispose();
    }
    this.smoke = [];

    for (const sp of this.sparks) {
      sp.mesh.removeFromParent();
      sp.material.dispose();
    }
    this.sparks = [];

    for (const r of this.rings) {
      r.mesh.removeFromParent();
      r.material.dispose();
    }
    this.rings = [];

    for (const slot of this.lightPool) {
      slot.active = false;
      slot.light.intensity = 0;
      slot.light.position.set(0, -100, 0);
    }
  }

  public dispose(): void {
    this.clear();
    for (const slot of this.lightPool) {
      slot.light.removeFromParent();
      slot.light.dispose();
    }
    this.lightPool = [];
    this.gearGeo8.dispose();
    this.gearGeo10.dispose();
    this.panelGeo.dispose();
    this.wheelGeo.dispose();
    this.bumperGeo.dispose();
    this.shardGeo.dispose();
    this.flameConeGeo.dispose();
    this.smokeGeo.dispose();
    this.sparkGeo.dispose();
    this.ringGeo.dispose();
  }
}

export class MiniCarProp {
  public readonly kind = 'minicar' as const;
  public readonly label = 'Mini voiture';
  public readonly promptLabel = 'la mini voiture';

  public state: MiniCarState = 'hidden';
  public root = new THREE.Group();
  private meshPivot = new THREE.Group();
  private beaconLight: THREE.PointLight;
  private beaconGlowMat: THREE.MeshBasicMaterial;
  private beaconGlowMesh: THREE.Mesh;
  private headlight: THREE.PointLight;
  private glassMaterials: THREE.MeshStandardMaterial[] = [];

  public x = 0;
  public y = 0;
  public z = 0;
  public vx = 0;
  public vy = 0;
  public vz = 0;
  public yaw = 0;
  public speed = 0;
  public grounded = false;

  // Remote smoothing targets when another player is driving
  private remoteTargetX = 0;
  private remoteTargetY = 0;
  private remoteTargetZ = 0;
  private remoteTargetYaw = 0;
  private remoteTargetSpeed = 0;

  public ownerId: string | null = null;
  public fuseTimer = 0;
  private tickAccumulator = 0;
  private spawnCooldown = 0;
  private tiltPitch = 0;
  public tiltRoll = 0;
  private coyoteTimer = 0;
  public cursorTargeted = false;
  public loadedFromCache = false;

  private modelHeight = 0.285;
  private heldPose: HeldPose = { ...DEFAULT_MINICAR_HELD_POSE };
  private currentPose: HeldPose = { ...DEFAULT_MINICAR_HELD_POSE };
  private outlineMeshes: THREE.Mesh[] = [];
  private disposables: { dispose: () => void }[] = [];

  public static readonly DRIVE_DURATION = 5.0;
  public static readonly COLLIDER_RADIUS = 0.16;
  private static readonly TARGET_LENGTH = 0.62;
  private static readonly PICKUP_RANGE = 2.9;
  private static readonly GRAVITY = -22.0;
  public static readonly TOP_SPEED = 9.8;
  private static readonly TURBO_SPEED = 11.6;
  private static readonly REVERSE_SPEED = 5.6;

  private constructor() {
    this.root.add(this.meshPivot);

    this.beaconLight = new THREE.PointLight(0xff3b1f, 0, 3.2, 2);
    this.beaconLight.position.set(0, 0.22, 0.02);
    this.meshPivot.add(this.beaconLight);

    const glowGeo = new THREE.SphereGeometry(0.036, 8, 8);
    this.beaconGlowMat = new THREE.MeshBasicMaterial({
      color: 0xff3b1f,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    this.beaconGlowMesh = new THREE.Mesh(glowGeo, this.beaconGlowMat);
    this.beaconGlowMesh.position.set(0, 0.15, 0.02);
    this.beaconGlowMesh.raycast = () => {};
    this.meshPivot.add(this.beaconGlowMesh);

    this.headlight = new THREE.PointLight(0xfff1a8, 0, 4.5, 1.8);
    this.headlight.position.set(0, 0.04, -0.34);
    this.meshPivot.add(this.headlight);

    this.disposables.push(glowGeo, this.beaconGlowMat);
  }

  public static async load(
    maxAnisotropy: number,
    isSoftwareGl: boolean,
  ): Promise<MiniCarProp> {
    const car = new MiniCarProp();
    const { gltf, fromCache } = await loadCachedGltf(miniCarUrl);
    car.loadedFromCache = fromCache;
    const raw = gltf.scene;

    const sourceMeshes: THREE.Mesh[] = [];
    raw.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        const mesh = child as THREE.Mesh;
        sourceMeshes.push(mesh);
        mesh.castShadow = !isSoftwareGl;
        mesh.receiveShadow = true;

        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const m of mats) {
          if (!m) continue;
          const std = m as THREE.MeshStandardMaterial;
          if (/glass/i.test(std.name)) {
            std.transparent = true;
            std.opacity = 0.28;
            std.depthWrite = false;
            std.roughness = 0.12;
            std.side = THREE.DoubleSide;
            car.glassMaterials.push(std);
          } else if (/ligh_jaune/i.test(std.name)) {
            std.emissive = new THREE.Color(0xffe066);
            std.emissiveIntensity = 1.6;
          }
          if (std.map) {
            std.map.anisotropy = Math.min(4, maxAnisotropy);
            std.map.needsUpdate = true;
          }
          std.needsUpdate = true;
        }
      }
    });

    raw.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(raw);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 0.001);
    const scale = MiniCarProp.TARGET_LENGTH / maxDim;

    car.modelHeight = size.y * scale;
    raw.scale.setScalar(scale);
    // Align bottom of wheels cleanly with -COLLIDER_RADIUS so car sits flush on the floor
    raw.position.set(
      -center.x * scale,
      -box.min.y * scale - MiniCarProp.COLLIDER_RADIUS,
      -center.z * scale,
    );
    car.meshPivot.add(raw);

    const outlineMat = new THREE.ShaderMaterial({
      uniforms: {
        uOffset: { value: 0.0085 / scale },
        uColor: { value: new THREE.Color(0x38bdf8) },
      },
      vertexShader: `
        uniform float uOffset;
        void main() {
          vec3 pos = position + normal * uOffset;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 uColor;
        void main() {
          gl_FragColor = vec4(uColor, 1.0);
        }
      `,
      side: THREE.BackSide,
      depthWrite: false,
    });

    for (const mesh of sourceMeshes) {
      if (!mesh.geometry.attributes.normal) {
        mesh.geometry.computeVertexNormals();
      }
      const outlineMesh = new THREE.Mesh(mesh.geometry, outlineMat);
      outlineMesh.visible = false;
      outlineMesh.castShadow = false;
      outlineMesh.receiveShadow = false;
      outlineMesh.raycast = () => {};
      mesh.add(outlineMesh);
      car.outlineMeshes.push(outlineMesh);
    }

    car.disposables.push({
      dispose: () => {
        outlineMat.dispose();
        for (const mesh of sourceMeshes) {
          mesh.geometry.dispose();
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          for (const mat of mats) {
            if (!mat) continue;
            const std = mat as THREE.MeshStandardMaterial;
            std.map?.dispose();
            mat.dispose();
          }
        }
      },
    });

    return car;
  }

  public scheduleOccasionalSpawn(immediateChance: number, minDelaySec: number, maxDelaySec: number): void {
    if (Math.random() < immediateChance) {
      this.spawnCooldown = 0;
    } else {
      this.spawnCooldown = minDelaySec + Math.random() * Math.max(0.5, maxDelaySec - minDelaySec);
    }
  }

  public hideToCooldown(minDelaySec = 22, maxDelaySec = 38): void {
    this.state = 'hidden';
    this.ownerId = null;
    this.fuseTimer = 0;
    this.tickAccumulator = 0;
    this.speed = 0;
    this.beaconLight.intensity = 0;
    this.beaconGlowMat.opacity = 0;
    this.headlight.intensity = 0;
    this.setGlassDrivingOpacity(false);
    this.setCursorTargeted(false);
    this.root.removeFromParent();
    this.spawnCooldown = minDelaySec + Math.random() * Math.max(0.5, maxDelaySec - minDelaySec);
  }

  public spawnAtSpot(scene: THREE.Scene, x: number, y: number, z: number, yaw: number): void {
    this.state = 'ground';
    this.ownerId = null;
    this.fuseTimer = 0;
    this.tickAccumulator = 0;
    this.spawnCooldown = 0;
    this.speed = 0;
    this.vx = 0;
    this.vy = 0;
    this.vz = 0;
    this.x = x;
    this.y = y;
    this.z = z;
    this.yaw = yaw;
    this.grounded = true;
    this.tiltPitch = 0;
    this.tiltRoll = 0;
    this.beaconLight.intensity = 0;
    this.beaconGlowMat.opacity = 0;
    this.headlight.intensity = 0;
    this.setGlassDrivingOpacity(false);
    this.setCursorTargeted(false);

    this.root.removeFromParent();
    scene.add(this.root);
    this.root.visible = true;
    this.root.position.set(this.x, this.y, this.z);
    this.root.rotation.set(0, this.yaw, 0);
    this.meshPivot.rotation.set(0, 0, 0);
    this.meshPivot.scale.setScalar(1);
  }

  public pickRandomFloorSpot(
    map: LoadedMap,
    avoidSpots: THREE.Vector3[] = [],
    pools?: RoomSpawnPools,
  ): { x: number; y: number; z: number; yaw: number } {
    const activePools = pools ?? scanRoomSpawnPools(map);
    const sp = map.spawnPoint;
    const fallback = new THREE.Vector3(
      sp.x + (Math.random() - 0.5) * 3.2,
      sp.y,
      sp.z - 1.5 + (Math.random() - 0.5) * 1.6,
    );
    const spot = pickSeparatedSpot(
      [activePools.floorSpots, activePools.tableSpots],
      avoidSpots,
      1.2,
      fallback,
    );
    return {
      x: spot.x,
      y: spot.y + MiniCarProp.COLLIDER_RADIUS + 0.015,
      z: spot.z,
      yaw: Math.random() * Math.PI * 2,
    };
  }

  public setCursorTargeted(active: boolean): void {
    if (this.cursorTargeted === active) return;
    this.cursorTargeted = active;
    for (const m of this.outlineMeshes) {
      m.visible = active;
    }
  }

  public raycastCursor(camera: THREE.Camera, map: LoadedMap): number | null {
    if (this.state !== 'ground') return null;
    this.root.updateMatrixWorld(true);
    return evaluateCursorPickup({
      camera,
      map,
      meshPivot: this.meshPivot,
      worldX: this.x,
      worldY: this.y,
      worldZ: this.z,
      maxRange: MiniCarProp.PICKUP_RANGE,
      approxRadius: 0.34,
    });
  }

  public canPickup(): boolean {
    return this.state === 'ground' && this.cursorTargeted;
  }

  public setHeldPose(pose: HeldPose): void {
    this.heldPose = { ...pose };
    if (this.state === 'held') {
      this.currentPose = { ...pose };
      this.applyHeldTransform(0, 0);
    }
  }

  public getHeldPose(): HeldPose {
    return { ...this.heldPose };
  }

  public pickup(camera: THREE.Camera, ownerId: string | null): void {
    if (this.state !== 'ground') return;
    this.state = 'held';
    this.ownerId = ownerId;
    this.fuseTimer = 0;
    this.setCursorTargeted(false);
    this.setGlassDrivingOpacity(false);
    this.vx = 0;
    this.vy = 0;
    this.vz = 0;

    this.currentPose = {
      ...this.heldPose,
      posY: this.heldPose.posY - 0.14,
      rotX: this.heldPose.rotX + 14,
    };

    this.root.removeFromParent();
    camera.add(this.root);
    this.root.visible = true;
    this.applyHeldTransform(0, 0);
  }

  public setRemotePickedUp(ownerId: string | null): void {
    if (this.state === 'driving') return;
    this.state = 'stashed';
    this.ownerId = ownerId;
    this.setCursorTargeted(false);
    this.setGlassDrivingOpacity(false);
    this.root.removeFromParent();
  }

  public stash(): void {
    if (this.state !== 'held' && this.state !== 'stashed') return;
    this.state = 'stashed';
    this.root.visible = false;
    this.root.removeFromParent();
  }

  public unstash(camera: THREE.Camera): void {
    if (this.state !== 'stashed') return;
    this.state = 'held';
    this.currentPose = {
      ...this.heldPose,
      posY: this.heldPose.posY - 0.14,
      rotX: this.heldPose.rotX + 14,
    };
    this.root.removeFromParent();
    camera.add(this.root);
    this.root.visible = true;
    this.applyHeldTransform(0, 0);
  }

  public drop(
    scene: THREE.Scene,
    camera: THREE.Camera,
    player: FirstPersonController,
    yaw: number,
    pitch: number,
    map?: LoadedMap,
  ): void {
    if (this.state !== 'held' && this.state !== 'stashed') return;
    this.state = 'ground';
    this.ownerId = null;
    this.setGlassDrivingOpacity(false);

    const forward = new THREE.Vector3(0, 0, -1).applyEuler(new THREE.Euler(pitch, yaw, 0, 'YXZ'));
    const spawnPos = new THREE.Vector3();
    camera.getWorldPosition(spawnPos);
    let dropDist = 0.65;
    if (map) {
      _ray.set(spawnPos, forward);
      const wallHit = map.bvh.raycastFirst(_ray, THREE.DoubleSide);
      if (wallHit && wallHit.distance < dropDist + 0.22) {
        dropDist = Math.max(0.05, wallHit.distance - 0.22);
      }
    }
    spawnPos.addScaledVector(forward, dropDist);
    spawnPos.y = Math.max(player.y + 0.14, spawnPos.y - 0.16);

    this.x = spawnPos.x;
    this.y = spawnPos.y;
    this.z = spawnPos.z;
    this.vx = player.vx * 0.55 + forward.x * 2.4;
    this.vy = Math.max(0.4, forward.y * 1.8 + 0.6);
    this.vz = player.vz * 0.55 + forward.z * 2.4;
    this.yaw = yaw;
    this.grounded = false;

    this.root.removeFromParent();
    scene.add(this.root);
    this.root.visible = true;
    this.root.position.set(this.x, this.y, this.z);
    this.root.rotation.set(0, this.yaw, 0);
    this.meshPivot.rotation.set(0, 0, 0);
    this.meshPivot.scale.setScalar(1);
  }

  public startDriving(
    scene: THREE.Scene,
    startX: number,
    startY: number,
    startZ: number,
    startYaw: number,
    map: LoadedMap | null,
    driverId: string | null,
    isLocalDriver: boolean,
  ): void {
    this.state = 'driving';
    this.ownerId = driverId;
    this.fuseTimer = MiniCarProp.DRIVE_DURATION;
    this.tickAccumulator = 0;
    this.speed = 0;
    this.vx = 0;
    this.vy = 0;
    this.vz = 0;
    this.tiltPitch = 0;
    this.tiltRoll = 0;
    this.coyoteTimer = 0.1;
    this.setCursorTargeted(false);
    this.setGlassDrivingOpacity(isLocalDriver);
    this.headlight.intensity = 2.6;

    let spawnY = startY + MiniCarProp.COLLIDER_RADIUS + 0.02;
    if (map) {
      _ray.set(new THREE.Vector3(startX, startY + 0.9, startZ), _down);
      const hit = map.bvh.raycastFirst(_ray, THREE.DoubleSide);
      if (hit && Math.abs(hit.point.y - startY) <= 0.85) {
        spawnY = hit.point.y + MiniCarProp.COLLIDER_RADIUS + 0.01;
      }
    }

    this.x = startX;
    this.y = spawnY;
    this.z = startZ;
    this.yaw = startYaw;
    this.remoteTargetX = this.x;
    this.remoteTargetY = this.y;
    this.remoteTargetZ = this.z;
    this.remoteTargetYaw = this.yaw;
    this.remoteTargetSpeed = 0;
    this.grounded = true;

    this.root.removeFromParent();
    scene.add(this.root);
    this.root.visible = true;
    this.root.position.set(this.x, this.y, this.z);
    this.root.rotation.set(0, this.yaw, 0);
    this.meshPivot.rotation.set(0, 0, 0);
    this.meshPivot.scale.setScalar(1);
  }

  public applyRemoteDriveState(
    x: number,
    y: number,
    z: number,
    yaw: number,
    speed: number,
    fuseRemaining: number,
  ): void {
    if (this.state !== 'driving') return;
    this.remoteTargetX = x;
    this.remoteTargetY = y;
    this.remoteTargetZ = z;
    this.remoteTargetYaw = yaw;
    this.remoteTargetSpeed = speed;
    if (Number.isFinite(fuseRemaining)) {
      this.fuseTimer = Math.max(0, Math.min(MiniCarProp.DRIVE_DURATION, fuseRemaining));
    }
  }

  private setGlassDrivingOpacity(inside: boolean): void {
    const nextOpacity = inside ? 0.08 : 0.28;
    for (const mat of this.glassMaterials) {
      mat.opacity = nextOpacity;
    }
  }

  public getDriverCameraPosition(out: THREE.Vector3): void {
    const forwardX = -Math.sin(this.yaw);
    const forwardZ = -Math.cos(this.yaw);
    // Seated right inside the miniature cabin / upper windshield looking across the hood
    const camY = this.y - MiniCarProp.COLLIDER_RADIUS + this.modelHeight * 0.86;
    out.set(this.x + forwardX * 0.09, camY, this.z + forwardZ * 0.09);
  }

  private applyHeldTransform(bobX: number, bobY: number): void {
    const p = this.currentPose;
    this.root.position.set(p.posX + bobX, p.posY + bobY, p.posZ);
    this.root.rotation.set(0, 0, 0);
    this.meshPivot.rotation.set(
      THREE.MathUtils.degToRad(p.rotX),
      THREE.MathUtils.degToRad(p.rotY),
      THREE.MathUtils.degToRad(p.rotZ),
      'YXZ',
    );
    this.meshPivot.scale.setScalar(p.scale);
  }

  public update(params: {
    dt: number;
    scene: THREE.Scene;
    map: LoadedMap;
    player: FirstPersonController;
    walkCycle: number;
    isMoving: boolean;
    canSpawnNow: boolean;
    isSpawnAuthority: boolean;
    avoidSpots: THREE.Vector3[];
    pools?: RoomSpawnPools;
    isLocalDriver: boolean;
    driveInput?: MiniCarDriveInput;
    randomProps?: RandomPropManager | null;
    bombs?: BombProp[];
  }): MiniCarUpdateEvents {
    const events: MiniCarUpdateEvents = {};
    const { dt, scene, map, player } = params;

    if (this.state === 'hidden') {
      if (params.canSpawnNow && params.isSpawnAuthority) {
        this.spawnCooldown -= dt;
        if (this.spawnCooldown <= 0) {
          const spot = this.pickRandomFloorSpot(map, params.avoidSpots, params.pools);
          this.spawnAtSpot(scene, spot.x, spot.y, spot.z, spot.yaw);
          events.spawnedAt = spot;
        }
      }
      return events;
    }

    if (this.state === 'stashed') {
      return events;
    }

    if (this.state === 'held') {
      const damp = 18;
      this.currentPose.posX = THREE.MathUtils.damp(this.currentPose.posX, this.heldPose.posX, damp, dt);
      this.currentPose.posY = THREE.MathUtils.damp(this.currentPose.posY, this.heldPose.posY, damp, dt);
      this.currentPose.posZ = THREE.MathUtils.damp(this.currentPose.posZ, this.heldPose.posZ, damp, dt);
      this.currentPose.rotX = THREE.MathUtils.damp(this.currentPose.rotX, this.heldPose.rotX, damp, dt);
      this.currentPose.rotY = THREE.MathUtils.damp(this.currentPose.rotY, this.heldPose.rotY, damp, dt);
      this.currentPose.rotZ = THREE.MathUtils.damp(this.currentPose.rotZ, this.heldPose.rotZ, damp, dt);
      this.currentPose.scale = THREE.MathUtils.damp(this.currentPose.scale, this.heldPose.scale, damp, dt);

      const bobX = params.isMoving ? Math.cos(params.walkCycle * 0.5) * 0.008 : 0;
      const bobY = params.isMoving ? Math.abs(Math.sin(params.walkCycle * 0.5)) * -0.01 : 0;
      this.applyHeldTransform(bobX, bobY);
      return events;
    }

    if (this.state === 'driving') {
      this.fuseTimer = Math.max(0, this.fuseTimer - dt);
      const urgent = this.fuseTimer < 1.6;
      const tickInterval = urgent ? 0.19 : 0.45;
      this.tickAccumulator += dt;
      if (this.tickAccumulator >= tickInterval) {
        this.tickAccumulator -= tickInterval;
        if (urgent) events.urgentTick = true;
        else events.tick = true;
      }

      const pulse = 0.5 + 0.5 * Math.sin(performance.now() * (urgent ? 0.038 : 0.016));
      this.beaconLight.intensity = 0.9 + pulse * 2.2;
      this.beaconGlowMat.opacity = 0.45 + pulse * 0.55;

      if (params.isLocalDriver) {
        this.stepLocalDriving(
          dt,
          params.driveInput ?? {
            forward: 0,
            right: 0,
            sprint: false,
            jumpJustPressed: false,
            yaw: this.yaw,
          },
          map,
          params.randomProps,
          params.bombs,
        );

        if (this.fuseTimer <= 0) {
          events.explodedAt = new THREE.Vector3(this.x, this.y, this.z);
          this.hideToCooldown();
          return events;
        }
      } else {
        const posAlpha = 1 - Math.exp(-18 * dt);
        const jumpDist = Math.hypot(this.remoteTargetX - this.x, this.remoteTargetZ - this.z);
        if (jumpDist > 4.0) {
          this.x = this.remoteTargetX;
          this.y = this.remoteTargetY;
          this.z = this.remoteTargetZ;
        } else {
          this.x += (this.remoteTargetX - this.x) * posAlpha;
          this.y += (this.remoteTargetY - this.y) * posAlpha;
          this.z += (this.remoteTargetZ - this.z) * posAlpha;
        }
        this.yaw = lerpAngle(this.yaw, this.remoteTargetYaw, posAlpha);
        this.speed += (this.remoteTargetSpeed - this.speed) * posAlpha;

        this.root.position.set(this.x, this.y, this.z);
        this.root.rotation.set(0, this.yaw, 0);
      }
      return events;
    }

    // Ground physics (idle / dropped before picked up)
    this.resolvePlayerPush(player);
    this.stepBvhBody(dt, map, 0.35);

    if (this.y < map.bounds.min.y - 5) {
      const spot = this.pickRandomFloorSpot(map, params.avoidSpots, params.pools);
      this.spawnAtSpot(scene, spot.x, spot.y, spot.z, spot.yaw);
    }

    this.root.position.set(this.x, this.y, this.z);
    this.root.rotation.set(0, this.yaw, 0);
    this.meshPivot.rotation.set(0, 0, 0);
    return events;
  }

  private stepLocalDriving(
    dt: number,
    input: MiniCarDriveInput,
    map: LoadedMap,
    randomProps?: RandomPropManager | null,
    bombs?: BombProp[],
  ): void {
    const prevYaw = this.yaw;
    this.yaw = lerpAngle(this.yaw, input.yaw, 1 - Math.exp(-14 * dt));
    const yawDelta = ((this.yaw - prevYaw + Math.PI) % (Math.PI * 2)) - Math.PI;
    const yawRate = yawDelta / Math.max(0.001, dt);

    const maxFwd = input.sprint ? MiniCarProp.TURBO_SPEED : MiniCarProp.TOP_SPEED;
    const targetSpeed =
      input.forward > 0
        ? maxFwd * input.forward
        : input.forward < 0
          ? MiniCarProp.REVERSE_SPEED * input.forward
          : 0;

    const accelRate = Math.abs(targetSpeed) > 0.1 ? 9.5 : 5.2;
    this.speed = THREE.MathUtils.damp(this.speed, targetSpeed, accelRate, dt);

    const forwardX = -Math.sin(this.yaw);
    const forwardZ = -Math.cos(this.yaw);
    this.vx = forwardX * this.speed;
    this.vz = forwardZ * this.speed;

    if (this.grounded) {
      this.coyoteTimer = 0.1;
    } else if (this.coyoteTimer > 0) {
      this.coyoteTimer = Math.max(0, this.coyoteTimer - dt);
    }

    if (input.jumpJustPressed && this.coyoteTimer > 0) {
      this.vy = 5.2;
      this.grounded = false;
      this.coyoteTimer = 0;
    }

    this.stepBvhBody(dt, map, 0.12);

    // Push loose props & bombs if the RC car rams into them
    const ramSpeed = Math.hypot(this.vx, this.vz);
    if (ramSpeed > 0.8) {
      if (randomProps) {
        for (const p of randomProps.props) {
          if (p.state !== 'ground') continue;
          const dx = p.x - this.x;
          const dy = p.y - this.y;
          const dz = p.z - this.z;
          const minD = MiniCarProp.COLLIDER_RADIUS + p.radius + 0.05;
          if (Math.abs(dy) < p.radius + 0.28 && dx * dx + dz * dz < minD * minD) {
            const impulse = new THREE.Vector3(dx, 0.35, dz).normalize();
            p.applyProjectileImpact(impulse, Math.max(4.0, ramSpeed * 1.1));
          }
        }
      }
      if (bombs) {
        for (const b of bombs) {
          if (b.state !== 'ground') continue;
          const dx = b.x - this.x;
          const dy = b.y - this.y;
          const dz = b.z - this.z;
          const minD = MiniCarProp.COLLIDER_RADIUS + 0.16;
          if (Math.abs(dy) < 0.3 && dx * dx + dz * dz < minD * minD) {
            const impulse = new THREE.Vector3(dx, 0.35, dz).normalize();
            b.applyProjectileImpact(impulse, Math.max(4.0, ramSpeed * 1.05));
          }
        }
      }
    }

    // Dynamic chassis lean (pitch under acceleration/braking, roll into turns)
    const targetPitch = THREE.MathUtils.clamp((this.speed - targetSpeed) * 0.025, -0.14, 0.14);
    const targetRoll = THREE.MathUtils.clamp(yawRate * (this.speed * 0.008), -0.18, 0.18);
    this.tiltPitch = THREE.MathUtils.damp(this.tiltPitch, targetPitch, 14, dt);
    this.tiltRoll = THREE.MathUtils.damp(this.tiltRoll, targetRoll, 14, dt);

    this.root.position.set(this.x, this.y, this.z);
    this.root.rotation.set(0, this.yaw, 0);
    this.meshPivot.rotation.set(this.tiltPitch, 0, this.tiltRoll);
  }

  private stepBvhBody(dt: number, map: LoadedMap, bounceFactor: number): void {
    const subSteps = Math.min(5, Math.max(1, Math.ceil(dt / (1 / 120))));
    const subDt = dt / subSteps;

    for (let s = 0; s < subSteps; s++) {
      this.vy += MiniCarProp.GRAVITY * subDt;
      this.x += this.vx * subDt;
      this.y += this.vy * subDt;
      this.z += this.vz * subDt;

      const pad = MiniCarProp.COLLIDER_RADIUS + 0.18;
      this.x = Math.max(map.bounds.min.x + pad, Math.min(map.bounds.max.x - pad, this.x));
      this.z = Math.max(map.bounds.min.z + pad, Math.min(map.bounds.max.z - pad, this.z));

      const r = MiniCarProp.COLLIDER_RADIUS;
      _capsuleSeg.start.set(this.x, this.y, this.z);
      _capsuleSeg.end.set(this.x, this.y + 0.04, this.z);
      _capsuleBox.makeEmpty();
      _capsuleBox.expandByPoint(_capsuleSeg.start);
      _capsuleBox.expandByPoint(_capsuleSeg.end);
      _capsuleBox.expandByScalar(r + 0.18);

      let hitFloor = false;
      map.bvh.shapecast({
        intersectsBounds: (box) => _capsuleBox.intersectsBox(box),
        intersectsTriangle: (tri) => {
          const dist = tri.closestPointToSegment(_capsuleSeg, _triPoint, _segPoint);
          if (dist >= r) return false;

          _delta.subVectors(_segPoint, _triPoint);
          const d = _delta.length();
          if (d > 1e-6) {
            _normal.copy(_delta).divideScalar(d);
          } else {
            tri.getNormal(_triNormal);
            _normal.copy(_triNormal);
          }

          const pen = r - d;
          _capsuleSeg.start.addScaledVector(_normal, pen);
          _capsuleSeg.end.addScaledVector(_normal, pen);

          const vn = this.vx * _normal.x + this.vy * _normal.y + this.vz * _normal.z;
          if (vn < 0) {
            if (_normal.y > 0.55) {
              hitFloor = true;
              this.vy = -vn > 1.6 ? -vn * bounceFactor : 0;
            } else {
              const wallBounce = this.state === 'driving' ? 1.05 : 1 + bounceFactor;
              this.vx -= wallBounce * vn * _normal.x;
              this.vy -= wallBounce * vn * _normal.y;
              this.vz -= wallBounce * vn * _normal.z;
            }
          } else if (_normal.y > 0.55) {
            hitFloor = true;
          }
          return false;
        },
      });

      this.x = _capsuleSeg.start.x;
      this.y = _capsuleSeg.start.y;
      this.z = _capsuleSeg.start.z;
      this.grounded = hitFloor;

      if (this.state === 'ground') {
        const damp = this.grounded ? 3.5 : 0.35;
        const alpha = Math.exp(-damp * subDt);
        this.vx *= alpha;
        this.vz *= alpha;
      }
    }
  }

  private resolvePlayerPush(player: FirstPersonController): void {
    if (player.noclip || this.state !== 'ground') return;
    const playerTop = player.y + (player.crouching ? 1.06 : 1.72);
    const r = MiniCarProp.COLLIDER_RADIUS;
    if (this.y + r < player.y - 0.05 || this.y - r > playerTop) {
      return;
    }

    const dx = this.x - player.x;
    const dz = this.z - player.z;
    const minDist = FirstPersonController.RADIUS + r + 0.05;
    const distSq = dx * dx + dz * dz;
    if (distSq >= minDist * minDist) return;

    const dist = Math.sqrt(distSq) || 0.001;
    const nx = dx / dist;
    const nz = dz / dist;
    const overlap = minDist - dist;

    this.x += nx * overlap;
    this.z += nz * overlap;

    const playerSpeed = Math.hypot(player.vx, player.vz);
    const pushMag = Math.max(1.8, playerSpeed * 1.25);
    this.vx = nx * pushMag;
    this.vz = nz * pushMag;
  }

  public raycastProjectile(
    origin: THREE.Vector3,
    direction: THREE.Vector3,
    maxDistance: number,
  ): { distance: number; point: THREE.Vector3 } | null {
    if (this.state !== 'ground' && this.state !== 'driving') return null;
    _carCenter.set(this.x, this.y, this.z);
    const broadR = 0.42;
    _ray.set(origin, direction);
    if (_ray.distanceSqToPoint(_carCenter) > broadR * broadR) return null;
    if (origin.distanceTo(_carCenter) - broadR > maxDistance) return null;

    this.root.updateMatrixWorld(true);
    _projRaycaster.set(origin, direction);
    _projRaycaster.near = 0;
    _projRaycaster.far = maxDistance;
    const hits = _projRaycaster.intersectObject(this.meshPivot, true);
    if (hits.length === 0) return null;
    return { distance: hits[0].distance, point: hits[0].point.clone() };
  }

  public applyProjectileImpact(impulseDir: THREE.Vector3, strength: number): void {
    if (this.state !== 'ground') return;
    this.vx += impulseDir.x * strength * 0.7;
    this.vy += Math.max(0.7, impulseDir.y * strength * 0.45 + 0.9);
    this.vz += impulseDir.z * strength * 0.7;
    this.grounded = false;
  }

  public applyVortexPull(ax: number, ay: number, az: number, dt: number): void {
    if (this.state !== 'ground') return;
    this.vx += ax * dt * 0.75;
    this.vy += ay * dt * 0.75;
    this.vz += az * dt * 0.75;
    this.grounded = false;
  }

  public dispose(): void {
    this.root.removeFromParent();
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables = [];
  }
}
