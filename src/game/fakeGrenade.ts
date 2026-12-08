import * as THREE from 'three';
import { fetchCachedAssetBytes, loadCachedGltf } from './assetCache';
import { evaluateCursorPickup } from './pickup';
import {
  pickRoomItemSpot,
  scanRoomSpawnPools,
  type DiningRoomTableBudget,
  type RoomSpawnPools,
} from './spawn';
import type { LoadedMap } from './world';
import fakeGrenadeUrl from './Objet/utiliter/Fakegrenade.glb?url';

export function prefetchFakeGrenadeAsset(): Promise<unknown> {
  return fetchCachedAssetBytes(fakeGrenadeUrl);
}

export type FakeGrenadeState = 'ground' | 'respawning' | 'spent';

/**
 * Decoy grenade ("Grenade piégée") that visually mimics a normal grenade on the ground,
 * then detonates instantaneously on pickup — removing 50% of maxPain from the player.
 */
export class FakeGrenadeProp {
  public readonly kind = 'fakegrenade' as const;
  public readonly label = 'Grenade';
  public readonly promptLabel = 'la grenade';

  public state: FakeGrenadeState = 'ground';
  public root = new THREE.Group();
  private meshPivot = new THREE.Group();

  public x = 0;
  public y = 0;
  public z = 0;
  private spawnX = 0;
  private spawnY = 0;
  private spawnZ = 0;
  private respawnTimer = 0;
  public cursorTargeted = false;
  public loadedFromCache = false;

  private outlineMeshes: THREE.Mesh[] = [];
  private disposables: { dispose: () => void }[] = [];

  private static readonly PICKUP_RANGE = 2.8;
  private static readonly TARGET_HEIGHT = 0.24;
  private static readonly RESPAWN_DELAY_SEC = 14.0;

  private constructor() {
    this.root.add(this.meshPivot);
  }

  public static async load(
    scene: THREE.Scene,
    map: LoadedMap,
    maxAnisotropy: number,
    isSoftwareGl: boolean,
    avoidSpots: THREE.Vector3[] = [],
    pools?: RoomSpawnPools,
    tableBudget?: DiningRoomTableBudget,
    rng: () => number = Math.random,
  ): Promise<FakeGrenadeProp> {
    const trap = new FakeGrenadeProp();
    const { gltf, fromCache } = await loadCachedGltf(fakeGrenadeUrl);
    trap.loadedFromCache = fromCache;
    const raw = gltf.scene.clone(true);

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
    const scale = FakeGrenadeProp.TARGET_HEIGHT / maxDim;

    raw.scale.setScalar(scale);
    raw.position.set(
      -center.x * scale,
      -box.min.y * scale - 0.11,
      -center.z * scale,
    );
    trap.meshPivot.add(raw);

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
      trap.outlineMeshes.push(outlineMesh);
    }

    const activePools = pools ?? scanRoomSpawnPools(map, rng);
    trap.randomizeSpawn(activePools, map, avoidSpots, tableBudget, rng);
    trap.resetToGround(scene, rng);

    trap.disposables.push({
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

    return trap;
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
      sp.x + (rng() - 0.5) * 3.0,
      sp.y,
      sp.z - 1.2 - rng() * 1.4,
    );
    const spot = pickRoomItemSpot(pools, map, avoidSpots, {
      minSeparation: 0.78,
      fallback,
      tableBudget,
      rng,
    });
    this.spawnX = spot.x;
    this.spawnY = spot.y + 0.11;
    this.spawnZ = spot.z;
  }

  public resetToGround(scene: THREE.Scene, rng: () => number = Math.random): void {
    this.state = 'ground';
    this.respawnTimer = 0;
    this.setCursorTargeted(false);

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
    if (this.state !== 'ground') return null;
    this.root.updateMatrixWorld(true);
    return evaluateCursorPickup({
      camera,
      map,
      meshPivot: this.meshPivot,
      worldX: this.x,
      worldY: this.y,
      worldZ: this.z,
      maxRange: FakeGrenadeProp.PICKUP_RANGE,
      approxRadius: 0.14,
    });
  }

  public canPickup(): boolean {
    return this.state === 'ground' && this.cursorTargeted;
  }

  /**
   * Triggers instant pickup trap detonation and starts respawn cooldown.
   */
  public triggerTrap(respawnDelaySec = FakeGrenadeProp.RESPAWN_DELAY_SEC): THREE.Vector3 {
    const pos = new THREE.Vector3(this.x, this.y, this.z);
    this.setCursorTargeted(false);
    this.root.visible = false;
    this.root.removeFromParent();
    this.state = respawnDelaySec > 0 ? 'respawning' : 'spent';
    this.respawnTimer = respawnDelaySec;
    return pos;
  }

  public consumeRemote(): void {
    this.setCursorTargeted(false);
    this.root.visible = false;
    this.root.removeFromParent();
    this.state = 'respawning';
    this.respawnTimer = FakeGrenadeProp.RESPAWN_DELAY_SEC;
  }

  public update(dt: number, scene: THREE.Scene): void {
    if (this.state === 'respawning') {
      this.respawnTimer -= dt;
      if (this.respawnTimer <= 0) {
        this.resetToGround(scene);
      }
      return;
    }
    if (this.state === 'ground') {
      this.root.rotation.y += dt * 0.85;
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
