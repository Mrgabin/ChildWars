import * as THREE from 'three';
import { loadCachedGltf } from './assetCache';
import {
  cloneObjectHierarchyIterative,
  optimizeObjectMaterialsAndTextures,
  traverseIterative,
  updateWorldMatricesIterative,
} from './gltfUtils';
import type { BombProp } from './bomb';
import type { RandomProp, RandomPropManager } from './props';
import type { RemotePlayerHit, RemotePlayerManager } from './remotePlayers';
import type { LoadedMap } from './world';
import toothpickUrl from './Objet/utiliter/toothpick.glb?url';

interface FlyingToothpick {
  mesh: THREE.Group;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  fromRemote: boolean;
}

interface StuckToothpick {
  mesh: THREE.Group;
  ownerProp: RandomProp | null;
  createdAt: number;
}

const _ray = new THREE.Ray();
const _stepVec = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _lookTarget = new THREE.Vector3();
const _v = new THREE.Vector3();
const _invMat = new THREE.Matrix4();

export class ToothpickSystem {
  private scene: THREE.Scene;
  private prototype: THREE.Group;
  private flying: FlyingToothpick[] = [];
  private stuck: StuckToothpick[] = [];
  private disposables: { dispose: () => void }[] = [];

  private static readonly MAX_FLYING = 64;
  private static readonly MAX_STUCK = 70;
  private static readonly SPEED = 34;
  private static readonly GRAVITY = -9.5;

  private constructor(scene: THREE.Scene, prototype: THREE.Group, disposables: { dispose: () => void }[]) {
    this.scene = scene;
    this.prototype = prototype;
    this.disposables = disposables;
  }

  public loadedFromCache = false;

  public static async load(
    scene: THREE.Scene,
    maxAnisotropy: number,
    isSoftwareGl: boolean,
  ): Promise<ToothpickSystem> {
    const { gltf, fromCache } = await loadCachedGltf(toothpickUrl);
    const raw = gltf.scene;
    const disposables: { dispose: () => void }[] = [];

    const sourceMeshes: THREE.Mesh[] = [];
    optimizeObjectMaterialsAndTextures(raw, maxAnisotropy, 512);
    traverseIterative(raw, (child) => {
      if ((child as THREE.Mesh).isMesh) {
        const mesh = child as THREE.Mesh;
        mesh.castShadow = false;
        mesh.receiveShadow = true;
        mesh.raycast = () => {};
        sourceMeshes.push(mesh);

        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const m of mats) {
          if (!m) continue;
          const std = m as THREE.MeshStandardMaterial;
          if (!std.map) {
            // Natural warm birch wood tint when toothpick GLB uses flat initialShadingGroup
            std.color.setHex(0xe5c185);
            std.roughness = 0.65;
            std.metalness = 0.02;
          }
          std.needsUpdate = true;
        }
      }
    });

    // Measure actual world-space vertices to find true principal axis (since GLB may be diagonal/rotated)
    updateWorldMatricesIterative(raw);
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

    // Measure exact span along longAxis so we scale reliably to ~0.22m projectile length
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
    const scale = 0.22 / span;

    // Wrap raw -> centerWrapper (centered & scaled) -> alignWrapper (rotates longAxis -> +Z forward)
    const centerWrapper = new THREE.Group();
    raw.scale.setScalar(scale);
    raw.position.set(-centroid.x * scale, -centroid.y * scale, -centroid.z * scale);
    centerWrapper.add(raw);

    const alignWrapper = new THREE.Group();
    alignWrapper.add(centerWrapper);
    alignWrapper.quaternion.setFromUnitVectors(longAxis, new THREE.Vector3(0, 0, 1));

    const prototype = new THREE.Group();
    prototype.add(alignWrapper);

    disposables.push({
      dispose: () => {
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

    const sys = new ToothpickSystem(scene, prototype, disposables);
    sys.loadedFromCache = fromCache;
    return sys;
  }

  public spawnShot(origin: THREE.Vector3, direction: THREE.Vector3, fromRemote = false): void {
    if (this.flying.length >= ToothpickSystem.MAX_FLYING) {
      const oldest = this.flying.shift();
      if (oldest) {
        oldest.mesh.removeFromParent();
      }
    }

    const mesh = cloneObjectHierarchyIterative(this.prototype);
    mesh.position.copy(origin);
    _lookTarget.copy(origin).add(direction);
    mesh.lookAt(_lookTarget);
    this.scene.add(mesh);

    this.flying.push({
      mesh,
      pos: origin.clone(),
      vel: direction.clone().normalize().multiplyScalar(ToothpickSystem.SPEED),
      age: 0,
      fromRemote,
    });
  }

  public spawnExplosionBurst(origin: THREE.Vector3, count = 24, fromRemote = false): void {
    const dir = new THREE.Vector3();
    for (let i = 0; i < count; i++) {
      if (this.flying.length >= ToothpickSystem.MAX_FLYING) {
        const oldest = this.flying.shift();
        if (oldest) oldest.mesh.removeFromParent();
      }
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(THREE.MathUtils.lerp(-0.35, 0.96, Math.random()));
      dir.set(
        Math.sin(phi) * Math.cos(theta),
        Math.cos(phi),
        Math.sin(phi) * Math.sin(theta),
      ).normalize();

      const startPos = origin.clone().addScaledVector(dir, 0.12);
      const speed = 18 + Math.random() * 16;

      const mesh = cloneObjectHierarchyIterative(this.prototype);
      mesh.position.copy(startPos);
      _lookTarget.copy(startPos).add(dir);
      mesh.lookAt(_lookTarget);
      this.scene.add(mesh);

      this.flying.push({
        mesh,
        pos: startPos,
        vel: dir.clone().multiplyScalar(speed),
        age: 0,
        fromRemote,
      });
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
    for (let i = this.flying.length - 1; i >= 0; i--) {
      const shot = this.flying[i];
      shot.age += dt;
      if (shot.age > 3.5) {
        shot.mesh.removeFromParent();
        this.flying.splice(i, 1);
        continue;
      }

      shot.vel.y += ToothpickSystem.GRAVITY * dt;
      _stepVec.copy(shot.vel).multiplyScalar(dt);
      const stepLen = _stepVec.length();

      if (stepLen > 1e-5) {
        _dir.copy(_stepVec).divideScalar(stepLen);
        _ray.set(shot.pos, _dir);

        const mapHit = map.bvh.raycastFirst(_ray, THREE.DoubleSide);
        const mapDist = mapHit ? mapHit.distance : Infinity;

        if (!shot.fromRemote && remotePlayers) {
          const rHit = remotePlayers.raycastProjectile(shot.pos, _dir, stepLen + 0.045);
          if (rHit && rHit.distance < mapDist) {
            remotePlayers.spawnImpactBurst(rHit.point, rHit.isHeadshot);
            onHitRemotePlayer?.(rHit);
            shot.mesh.removeFromParent();
            this.flying.splice(i, 1);
            continue;
          }
        }

        if (bombs) {
          let hitBomb = false;
          for (const b of bombs) {
            const bHit = b.raycastProjectile(shot.pos, _dir, stepLen + 0.04);
            if (bHit && bHit.distance < mapDist) {
              b.applyProjectileImpact(_dir, 4.4);
              shot.mesh.removeFromParent();
              this.flying.splice(i, 1);
              hitBomb = true;
              break;
            }
          }
          if (hitBomb) continue;
        }

        const propHit = randomProps
          ? randomProps.raycastProjectile(shot.pos, _dir, stepLen + 0.04)
          : null;

        if (propHit && propHit.distance < mapDist && propHit.distance <= stepLen + 0.04) {
          propHit.prop.applyProjectileImpact(_dir, 4.2);
          this.stickToothpick(shot.mesh, propHit.point, _dir, propHit.prop);
          this.flying.splice(i, 1);
          continue;
        }

        if (mapHit && mapHit.distance <= stepLen + 0.03) {
          this.stickToothpick(shot.mesh, mapHit.point, _dir, null);
          this.flying.splice(i, 1);
          continue;
        }
      }

      shot.pos.add(_stepVec);
      shot.mesh.position.copy(shot.pos);
      _lookTarget.copy(shot.pos).add(shot.vel);
      shot.mesh.lookAt(_lookTarget);
    }
  }

  private stickToothpick(
    mesh: THREE.Group,
    hitPoint: THREE.Vector3,
    flightDir: THREE.Vector3,
    ownerProp: RandomProp | null,
  ): void {
    // Embed slightly into surface along flight direction so tip sits realistically inside
    const worldPos = hitPoint.clone().addScaledVector(flightDir, -0.045);
    mesh.position.copy(worldPos);
    _lookTarget.copy(worldPos).add(flightDir);
    mesh.lookAt(_lookTarget);

    if (ownerProp) {
      const parent = ownerProp.getAttachmentParent();
      parent.updateMatrixWorld(true);
      _invMat.copy(parent.matrixWorld).invert();
      mesh.updateMatrixWorld(true);
      mesh.applyMatrix4(_invMat);
      mesh.removeFromParent();
      parent.add(mesh);
    }

    this.stuck.push({ mesh, ownerProp, createdAt: performance.now() });
  }

  public getStuckCount(): number {
    return this.stuck.length;
  }

  public getOldestStuck(): { createdAt: number; remove: () => void } | null {
    if (this.stuck.length === 0) return null;
    const oldest = this.stuck[0];
    return {
      createdAt: oldest.createdAt,
      remove: () => {
        const idx = this.stuck.indexOf(oldest);
        if (idx !== -1) {
          this.stuck.splice(idx, 1);
        }
        oldest.mesh.removeFromParent();
      },
    };
  }

  public clearForProp(prop: RandomProp): void {
    for (let i = this.stuck.length - 1; i >= 0; i--) {
      if (this.stuck[i].ownerProp === prop) {
        this.stuck[i].mesh.removeFromParent();
        this.stuck.splice(i, 1);
      }
    }
  }

  public clear(): void {
    for (const f of this.flying) {
      f.mesh.removeFromParent();
    }
    this.flying = [];

    for (const s of this.stuck) {
      s.mesh.removeFromParent();
    }
    this.stuck = [];
  }

  public dispose(): void {
    this.clear();
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables = [];
  }
}
