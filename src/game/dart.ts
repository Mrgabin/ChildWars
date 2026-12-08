import * as THREE from 'three';
import { fetchCachedAssetBytes, loadCachedGltf } from './assetCache';
import type { BombProp } from './bomb';
import { FirstPersonController } from './physics';
import { evaluateCursorPickup } from './pickup';
import type { RandomProp, RandomPropManager } from './props';
import type { RemotePlayerHit, RemotePlayerManager } from './remotePlayers';
import {
  pickRoomItemSpot,
  scanRoomSpawnPools,
  type DiningRoomTableBudget,
  type RoomSpawnPools,
} from './spawn';
import type { HeldPose } from './types';
import type { LoadedMap } from './world';
import dartUrl from './Objet/utiliter/dart.glb?url';

export function prefetchDartAsset(): Promise<unknown> {
  return fetchCachedAssetBytes(dartUrl);
}

export const DEFAULT_DART_HELD_POSE: HeldPose = {
  posX: 0.26,
  posY: -0.18,
  posZ: -0.45,
  rotX: 8,
  rotY: 175,
  rotZ: -6,
  scale: 1.0,
};

export type DartState = 'ground' | 'held' | 'stashed' | 'thrown' | 'stuck';

const _ray = new THREE.Ray();
const _raycaster = new THREE.Raycaster();
const _centerNdc = new THREE.Vector2(0, 0);
const _down = new THREE.Vector3(0, -1, 0);
const _up = new THREE.Vector3(0, 1, 0);
const _stepVec = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _lookTarget = new THREE.Vector3();
const _v = new THREE.Vector3();
const _invMat = new THREE.Matrix4();

export class DartProp {
  public readonly kind = 'dart' as const;
  public readonly label = 'Fléchette';
  public readonly promptLabel = 'la fléchette';

  public state: DartState = 'ground';
  public root = new THREE.Group();
  private meshPivot = new THREE.Group();

  public x = 0;
  public y = 0;
  public z = 0;
  private flyPos = new THREE.Vector3();
  private flyVel = new THREE.Vector3();
  private flyAge = 0;

  private spawnX = 0;
  private spawnY = 0;
  private spawnZ = 0;
  public cursorTargeted = false;

  private heldPose: HeldPose = { ...DEFAULT_DART_HELD_POSE };
  private currentPose: HeldPose = { ...DEFAULT_DART_HELD_POSE };
  private outlineMeshes: THREE.Mesh[] = [];
  private disposables: { dispose: () => void }[] = [];

  private static readonly PICKUP_RANGE = 2.8;
  private static readonly THROW_SPEED = 36;
  private static readonly GRAVITY = -6.5;

  private constructor() {
    this.root.add(this.meshPivot);
  }

  /**
   * Computes lethal dart pain: headshot (top 26% of height) = maxPain (instant loss),
   * body hit = half of maxPain (50% life).
   */
  public static evaluateHitPain(
    hitY: number,
    entityBaseY: number,
    entityHeight: number,
    maxPain = 200,
  ): number {
    const relY = hitY - entityBaseY;
    return relY >= entityHeight * 0.74 ? maxPain : Math.round(maxPain * 0.5);
  }

  public loadedFromCache = false;

  public static async load(
    scene: THREE.Scene,
    map: LoadedMap,
    maxAnisotropy: number,
    isSoftwareGl: boolean,
    avoidSpots: THREE.Vector3[] = [],
    pools?: RoomSpawnPools,
    tableBudget?: DiningRoomTableBudget,
  ): Promise<DartProp> {
    const dart = new DartProp();
    const { gltf, fromCache } = await loadCachedGltf(dartUrl);
    dart.loadedFromCache = fromCache;
    const raw = gltf.scene;

    const sourceMeshes: THREE.Mesh[] = [];
    const flightMeshes: THREE.Mesh[] = [];

    raw.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        const mesh = child as THREE.Mesh;
        sourceMeshes.push(mesh);
        mesh.castShadow = !isSoftwareGl;
        mesh.receiveShadow = true;

        if (/cube/i.test(mesh.name)) {
          flightMeshes.push(mesh);
        }

        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const m of mats) {
          if (!m) continue;
          const std = m as THREE.MeshStandardMaterial;
          if (std.map) {
            std.map.anisotropy = Math.min(4, maxAnisotropy);
            std.map.needsUpdate = true;
          }
          std.needsUpdate = true;
        }
      }
    });

    // Align principal axis so the sharp needle tip points strictly toward +Z
    raw.updateMatrixWorld(true);
    const box = new THREE.Box3();
    const centroid = new THREE.Vector3();
    let totalVerts = 0;

    for (const mesh of sourceMeshes) {
      const posAttr = mesh.geometry.attributes.position;
      if (!posAttr) continue;
      for (let i = 0; i < posAttr.count; i++) {
        _v.fromBufferAttribute(posAttr, i).applyMatrix4(mesh.matrixWorld);
        box.expandByPoint(_v);
        centroid.add(_v);
        totalVerts += 1;
      }
    }

    if (totalVerts > 0) {
      centroid.divideScalar(totalVerts);
    } else {
      box.getCenter(centroid);
    }

    let maxDistSq = 0;
    const furthest = new THREE.Vector3(0, 0, 1);
    for (const mesh of sourceMeshes) {
      const posAttr = mesh.geometry.attributes.position;
      if (!posAttr) continue;
      for (let i = 0; i < posAttr.count; i++) {
        _v.fromBufferAttribute(posAttr, i).applyMatrix4(mesh.matrixWorld);
        const dSq = _v.distanceToSquared(centroid);
        if (dSq > maxDistSq) {
          maxDistSq = dSq;
          furthest.copy(_v);
        }
      }
    }

    const longAxis = furthest.clone().sub(centroid);
    if (longAxis.lengthSq() < 1e-8) {
      longAxis.set(0, 0, 1);
    } else {
      longAxis.normalize();
    }

    // Flights (Cube* meshes) sit at the tail: ensure +longAxis points AWAY from the flights (toward needle tip)
    if (flightMeshes.length > 0) {
      const flightCentroid = new THREE.Vector3();
      let flightVerts = 0;
      for (const mesh of flightMeshes) {
        const posAttr = mesh.geometry.attributes.position;
        if (!posAttr) continue;
        for (let i = 0; i < posAttr.count; i++) {
          _v.fromBufferAttribute(posAttr, i).applyMatrix4(mesh.matrixWorld);
          flightCentroid.add(_v);
          flightVerts += 1;
        }
      }
      if (flightVerts > 0) {
        flightCentroid.divideScalar(flightVerts);
        if (flightCentroid.sub(centroid).dot(longAxis) > 0) {
          longAxis.negate();
        }
      }
    }

    let minProj = Infinity;
    let maxProj = -Infinity;
    for (const mesh of sourceMeshes) {
      const posAttr = mesh.geometry.attributes.position;
      if (!posAttr) continue;
      for (let i = 0; i < posAttr.count; i++) {
        _v.fromBufferAttribute(posAttr, i).applyMatrix4(mesh.matrixWorld);
        const proj = _v.sub(centroid).dot(longAxis);
        if (proj < minProj) minProj = proj;
        if (proj > maxProj) maxProj = proj;
      }
    }
    const span = Math.max(0.001, maxProj - minProj);
    const scale = 0.24 / span;

    const centerWrapper = new THREE.Group();
    raw.scale.setScalar(scale);
    raw.position.set(-centroid.x * scale, -centroid.y * scale, -centroid.z * scale);
    centerWrapper.add(raw);

    const alignWrapper = new THREE.Group();
    alignWrapper.add(centerWrapper);
    alignWrapper.quaternion.setFromUnitVectors(longAxis, new THREE.Vector3(0, 0, 1));
    dart.meshPivot.add(alignWrapper);

    const outlineMat = new THREE.ShaderMaterial({
      uniforms: {
        uOffset: { value: 0.009 / scale },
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
      dart.outlineMeshes.push(outlineMesh);
    }

    const activePools = pools ?? scanRoomSpawnPools(map);
    dart.randomizeSpawn(activePools, map, avoidSpots, tableBudget);
    dart.resetToGround(scene);

    dart.disposables.push({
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

    return dart;
  }

  public randomizeSpawn(
    pools: RoomSpawnPools,
    map: LoadedMap,
    avoidSpots: THREE.Vector3[],
    tableBudget?: DiningRoomTableBudget,
    rng: () => number = Math.random,
  ): void {
    const sp = map.spawnPoint;
    const fallback = new THREE.Vector3(
      sp.x + (rng() - 0.5) * 2.2,
      sp.y,
      sp.z - 1.3 - rng() * 1.1,
    );
    const spot = pickRoomItemSpot(pools, map, avoidSpots, {
      minSeparation: 0.78,
      fallback,
      tableBudget,
      rng,
    });
    this.spawnX = spot.x;
    this.spawnY = spot.y + 0.025;
    this.spawnZ = spot.z;
  }

  public resetToGround(scene: THREE.Scene, rng: () => number = Math.random): void {
    this.state = 'ground';
    this.setCursorTargeted(false);
    this.flyAge = 0;

    this.x = this.spawnX;
    this.y = this.spawnY;
    this.z = this.spawnZ;

    this.root.removeFromParent();
    scene.add(this.root);
    this.root.visible = true;
    this.root.position.set(this.x, this.y, this.z);
    this.root.rotation.set(0, rng() * Math.PI * 2, 0);
    this.meshPivot.rotation.set(0, 0, 0);
    this.meshPivot.scale.setScalar(1);
  }

  public setCursorTargeted(active: boolean): void {
    if (this.cursorTargeted === active) return;
    this.cursorTargeted = active;
    for (const m of this.outlineMeshes) {
      m.visible = active;
    }
  }

  public raycastCursor(camera: THREE.Camera, map: LoadedMap): number | null {
    // Once thrown or stuck, it can NEVER be picked up again
    if (this.state !== 'ground') return null;
    this.root.updateMatrixWorld(true);
    return evaluateCursorPickup({
      camera,
      map,
      meshPivot: this.meshPivot,
      worldX: this.x,
      worldY: this.y,
      worldZ: this.z,
      maxRange: DartProp.PICKUP_RANGE,
      approxRadius: 0.13,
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

  public pickup(camera: THREE.Camera): void {
    if (this.state !== 'ground') return;
    this.state = 'held';
    this.setCursorTargeted(false);

    this.currentPose = {
      ...this.heldPose,
      posY: this.heldPose.posY - 0.14,
      rotX: this.heldPose.rotX + 18,
    };

    this.root.removeFromParent();
    camera.add(this.root);
    this.root.visible = true;
    this.applyHeldTransform(0, 0);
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
      rotX: this.heldPose.rotX + 18,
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
    map: LoadedMap,
  ): void {
    if (this.state !== 'held' && this.state !== 'stashed') return;
    this.state = 'ground';

    const forward = new THREE.Vector3(0, 0, -1).applyEuler(new THREE.Euler(pitch, yaw, 0, 'YXZ'));
    const dropOrigin = new THREE.Vector3();
    camera.getWorldPosition(dropOrigin);
    _ray.set(dropOrigin, forward);
    const wallHit = map.bvh.raycastFirst(_ray, THREE.DoubleSide);
    const dropDist = wallHit && wallHit.distance < 0.72 ? Math.max(0.05, wallHit.distance - 0.16) : 0.55;
    dropOrigin.addScaledVector(forward, dropDist);

    _ray.set(dropOrigin, _down);
    const floorHit = map.bvh.raycastFirst(_ray, THREE.DoubleSide);

    this.x = dropOrigin.x;
    this.y = floorHit ? floorHit.point.y + 0.025 : player.y + 0.025;
    this.z = dropOrigin.z;

    this.root.removeFromParent();
    scene.add(this.root);
    this.root.visible = true;
    this.root.position.set(this.x, this.y, this.z);
    this.root.rotation.set(0, yaw, 0);
    this.meshPivot.rotation.set(0, 0, 0);
    this.meshPivot.scale.setScalar(1);
  }

  public throwOnce(
    scene: THREE.Scene,
    camera: THREE.Camera,
    aimOrigin: THREE.Vector3,
    targetPoint: THREE.Vector3,
  ): void {
    if (this.state !== 'held' && this.state !== 'stashed') return;
    this.state = 'thrown';
    this.flyAge = 0;

    const handOrigin = new THREE.Vector3();
    this.meshPivot.updateMatrixWorld(true);
    this.meshPivot.getWorldPosition(handOrigin);
    if (handOrigin.distanceToSquared(aimOrigin) > 4) {
      handOrigin.copy(aimOrigin);
    }

    const dir = targetPoint.clone().sub(handOrigin).normalize();
    this.flyPos.copy(handOrigin);
    this.flyVel.copy(dir).multiplyScalar(DartProp.THROW_SPEED);

    this.root.removeFromParent();
    scene.add(this.root);
    this.root.visible = true;
    this.meshPivot.rotation.set(0, 0, 0);
    this.meshPivot.scale.setScalar(1);
    this.root.position.copy(this.flyPos);
    _lookTarget.copy(this.flyPos).add(dir);
    this.root.lookAt(_lookTarget);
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

  public update(
    dt: number,
    map: LoadedMap,
    walkCycle: number,
    isMoving: boolean,
    randomProps?: RandomPropManager | null,
    bombs?: BombProp[],
    remotePlayers?: RemotePlayerManager | null,
  ): { stuckNow: boolean; hitRemotePlayer?: RemotePlayerHit } {
    if (this.state === 'stashed' || this.state === 'ground' || this.state === 'stuck') {
      return { stuckNow: false };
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

      const bobX = isMoving ? Math.cos(walkCycle * 0.5) * 0.008 : 0;
      const bobY = isMoving ? Math.abs(Math.sin(walkCycle * 0.5)) * -0.01 : 0;
      this.applyHeldTransform(bobX, bobY);
      return { stuckNow: false };
    }

    // State === 'thrown'
    this.flyAge += dt;
    if (this.flyAge > 6) {
      this.state = 'stuck';
      return { stuckNow: false };
    }

    this.flyVel.y += DartProp.GRAVITY * dt;
    _stepVec.copy(this.flyVel).multiplyScalar(dt);
    const stepLen = _stepVec.length();

    if (stepLen > 1e-5) {
      _dir.copy(_stepVec).divideScalar(stepLen);
      _ray.set(this.flyPos, _dir);

      const mapHit = map.bvh.raycastFirst(_ray, THREE.DoubleSide);
      const mapDist = mapHit ? mapHit.distance : Infinity;

      if (remotePlayers) {
        const rHit = remotePlayers.raycastProjectile(this.flyPos, _dir, stepLen + 0.05);
        if (rHit && rHit.distance < mapDist) {
          remotePlayers.spawnImpactBurst(rHit.point, rHit.isHeadshot);
          this.plantInSurface(rHit.point, _dir, null);
          return { stuckNow: true, hitRemotePlayer: rHit };
        }
      }

      const propHit = randomProps
        ? randomProps.raycastProjectile(this.flyPos, _dir, stepLen + 0.05)
        : null;

      if (bombs) {
        for (const b of bombs) {
          const bHit = b.raycastProjectile(this.flyPos, _dir, stepLen + 0.05);
          if (bHit && bHit.distance < mapDist) {
            b.applyProjectileImpact(_dir, 9.0);
          }
        }
      }

      if (propHit && propHit.distance < mapDist && propHit.distance <= stepLen + 0.05) {
        propHit.prop.applyProjectileImpact(_dir, 8.0);
        this.plantInSurface(propHit.point, _dir, propHit.prop);
        return { stuckNow: true };
      }

      if (mapHit && mapHit.distance <= stepLen + 0.04) {
        this.plantInSurface(mapHit.point, _dir, null);
        return { stuckNow: true };
      }
    }

    this.flyPos.add(_stepVec);
    this.root.position.copy(this.flyPos);
    _lookTarget.copy(this.flyPos).add(this.flyVel);
    this.root.lookAt(_lookTarget);
    return { stuckNow: false };
  }

  private plantInSurface(
    hitPoint: THREE.Vector3,
    flightDir: THREE.Vector3,
    ownerProp: RandomProp | null,
  ): void {
    this.state = 'stuck';
    const worldPos = hitPoint.clone().addScaledVector(flightDir, -0.055);
    this.root.position.copy(worldPos);
    _lookTarget.copy(worldPos).add(flightDir);
    this.root.lookAt(_lookTarget);

    if (ownerProp) {
      const parent = ownerProp.getAttachmentParent();
      parent.updateMatrixWorld(true);
      _invMat.copy(parent.matrixWorld).invert();
      this.root.updateMatrixWorld(true);
      this.root.applyMatrix4(_invMat);
      this.root.removeFromParent();
      parent.add(this.root);
    }
  }

  public dispose(): void {
    this.root.removeFromParent();
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables = [];
  }
}
