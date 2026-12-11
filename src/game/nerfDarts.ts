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
const nerfDartGlob = import.meta.glob('./Objet/utiliter/nerf_dartbullet.{glb,GLB}', {
  eager: true,
  query: '?url',
  import: 'default',
}) as Record<string, string>;

interface FlyingNerfDart {
  mesh: THREE.Group;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  fromRemote: boolean;
}

interface StuckNerfDart {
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

export class NerfDartSystem {
  private scene: THREE.Scene;
  private prototype: THREE.Group;
  private flying: FlyingNerfDart[] = [];
  private stuck: StuckNerfDart[] = [];
  private disposables: { dispose: () => void }[] = [];

  private static readonly MAX_FLYING = 32;
  private static readonly SPEED = 30;
  private static readonly GRAVITY = -8.5;

  private constructor(
    scene: THREE.Scene,
    prototype: THREE.Group,
    disposables: { dispose: () => void }[],
  ) {
    this.scene = scene;
    this.prototype = prototype;
    this.disposables = disposables;
  }

  public loadedFromCache = false;

  public static async load(
    scene: THREE.Scene,
    maxAnisotropy: number,
    isSoftwareGl: boolean,
  ): Promise<NerfDartSystem> {
    const nerfDartUrl = Object.values(nerfDartGlob)[0];
    if (!nerfDartUrl) {
      const prototype = new THREE.Group();
      const foamGeo = new THREE.CylinderGeometry(0.0085, 0.0085, 0.088, 12);
      foamGeo.rotateX(Math.PI / 2);
      const foamMat = new THREE.MeshStandardMaterial({
        color: 0x1d4ed8,
        roughness: 0.72,
        metalness: 0.04,
      });
      const foamMesh = new THREE.Mesh(foamGeo, foamMat);
      foamMesh.position.z = -0.011;
      foamMesh.castShadow = !isSoftwareGl;
      foamMesh.receiveShadow = true;
      foamMesh.raycast = () => {};

      const tipGeo = new THREE.CylinderGeometry(0.0055, 0.0088, 0.022, 12);
      tipGeo.rotateX(Math.PI / 2);
      const tipMat = new THREE.MeshStandardMaterial({
        color: 0xf97316,
        roughness: 0.45,
        metalness: 0.05,
      });
      const tipMesh = new THREE.Mesh(tipGeo, tipMat);
      tipMesh.position.z = 0.044;
      tipMesh.castShadow = !isSoftwareGl;
      tipMesh.receiveShadow = true;
      tipMesh.raycast = () => {};

      const capGeo = new THREE.SphereGeometry(0.0055, 10, 8);
      const capMesh = new THREE.Mesh(capGeo, tipMat);
      capMesh.position.z = 0.055;
      capMesh.castShadow = !isSoftwareGl;
      capMesh.receiveShadow = true;
      capMesh.raycast = () => {};

      prototype.add(foamMesh, tipMesh, capMesh);
      const disposables: { dispose: () => void }[] = [
        {
          dispose: () => {
            foamGeo.dispose();
            tipGeo.dispose();
            capGeo.dispose();
            foamMat.dispose();
            tipMat.dispose();
          },
        },
      ];
      return new NerfDartSystem(scene, prototype, disposables);
    }

    const { gltf, fromCache } = await loadCachedGltf(nerfDartUrl);
    const raw = gltf.scene;
    const disposables: { dispose: () => void }[] = [];

    const sourceMeshes: THREE.Mesh[] = [];
    const tipMeshes: THREE.Mesh[] = [];

    optimizeObjectMaterialsAndTextures(raw, maxAnisotropy, 512);
    traverseIterative(raw, (child) => {
      if ((child as THREE.Mesh).isMesh) {
        const mesh = child as THREE.Mesh;
        mesh.castShadow = !isSoftwareGl;
        mesh.receiveShadow = true;
        mesh.raycast = () => {};
        sourceMeshes.push(mesh);

        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const m of mats) {
          if (!m) continue;
          if (/Material\.002/i.test(m.name)) {
            tipMeshes.push(mesh);
          }
        }
      }
    });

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

    // Ensure rubber tip (Material.002) points forward along +longAxis
    if (tipMeshes.length > 0) {
      const tipCentroid = new THREE.Vector3();
      let tipVerts = 0;
      for (const mesh of tipMeshes) {
        const posAttr = mesh.geometry.attributes.position;
        if (!posAttr) continue;
        for (let i = 0; i < posAttr.count; i++) {
          _v.fromBufferAttribute(posAttr, i).applyMatrix4(mesh.matrixWorld);
          tipCentroid.add(_v);
          tipVerts += 1;
        }
      }
      if (tipVerts > 0) {
        tipCentroid.divideScalar(tipVerts);
        if (tipCentroid.sub(centroid).dot(longAxis) < 0) {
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
    const scale = 0.11 / span;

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

    const sys = new NerfDartSystem(scene, prototype, disposables);
    sys.loadedFromCache = fromCache;
    return sys;
  }

  public spawnShot(origin: THREE.Vector3, direction: THREE.Vector3, fromRemote = false): void {
    if (this.flying.length >= NerfDartSystem.MAX_FLYING) {
      const oldest = this.flying.shift();
      if (oldest) oldest.mesh.removeFromParent();
    }

    const mesh = cloneObjectHierarchyIterative(this.prototype);
    mesh.position.copy(origin);
    _lookTarget.copy(origin).add(direction);
    mesh.lookAt(_lookTarget);
    this.scene.add(mesh);

    this.flying.push({
      mesh,
      pos: origin.clone(),
      vel: direction.clone().normalize().multiplyScalar(NerfDartSystem.SPEED),
      age: 0,
      fromRemote,
    });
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

      shot.vel.y += NerfDartSystem.GRAVITY * dt;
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
              b.applyProjectileImpact(_dir, 4.0);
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
          propHit.prop.applyProjectileImpact(_dir, 3.8);
          this.stickDart(shot.mesh, propHit.point, _dir, propHit.prop);
          this.flying.splice(i, 1);
          continue;
        }

        if (mapHit && mapHit.distance <= stepLen + 0.03) {
          this.stickDart(shot.mesh, mapHit.point, _dir, null);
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

  private stickDart(
    mesh: THREE.Group,
    hitPoint: THREE.Vector3,
    flightDir: THREE.Vector3,
    ownerProp: RandomProp | null,
  ): void {
    const worldPos = hitPoint.clone().addScaledVector(flightDir, -0.035);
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
        if (idx !== -1) this.stuck.splice(idx, 1);
        oldest.mesh.removeFromParent();
      },
    };
  }

  public clear(): void {
    for (const f of this.flying) f.mesh.removeFromParent();
    this.flying = [];
    for (const s of this.stuck) s.mesh.removeFromParent();
    this.stuck = [];
  }

  public dispose(): void {
    this.clear();
    for (const d of this.disposables) d.dispose();
    this.disposables = [];
  }
}
