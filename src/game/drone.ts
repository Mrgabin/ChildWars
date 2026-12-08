import * as THREE from 'three';
import { fetchCachedAssetBytes, loadCachedGltf } from './assetCache';
import { FirstPersonController } from './physics';
import { evaluateCursorPickup } from './pickup';
import {
  pickRoomItemSpot,
  scanRoomSpawnPools,
  type DiningRoomTableBudget,
  type RoomSpawnPools,
} from './spawn';
import type { HeldPose } from './types';
import type { LoadedMap } from './world';
import droneUrl from './Objet/utiliter/drone-craft.glb?url';

export function prefetchDroneAsset(): Promise<unknown> {
  return fetchCachedAssetBytes(droneUrl);
}

export const DEFAULT_DRONE_HELD_POSE: HeldPose = {
  posX: 0.28,
  posY: -0.22,
  posZ: -0.48,
  rotX: 10,
  rotY: 165,
  rotZ: -4,
  scale: 0.72,
};

export type DroneState = 'ground' | 'held' | 'stashed' | 'piloting' | 'spent';

export interface DroneFlightInput {
  forward: number;
  right: number;
  vertical: number;
  sprint: boolean;
  yaw: number;
  pitch: number;
}

const _ray = new THREE.Ray();
const _down = new THREE.Vector3(0, -1, 0);
const _move = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _forward = new THREE.Vector3();
const _right = new THREE.Vector3();

/**
 * Pilotable Kamikaze Drone ("drone-craft.glb"):
 * - Left-click when held activates Drone POV: player becomes invisible & invincible.
 * - Flies freely in all 6 directions for max 60 seconds.
 * - Dedicated manual detonation key (or Left Click while flying) triggers area explosion.
 * - If 60s expires without detonation, disappears harmlessly (0 explosion, 0 damage).
 */
export class DroneProp {
  public readonly kind = 'drone' as const;
  public readonly label = 'Drone kamikaze';
  public readonly promptLabel = 'le drone kamikaze';

  public state: DroneState = 'ground';
  public root = new THREE.Group();
  private meshPivot = new THREE.Group();
  private ledMat: THREE.MeshBasicMaterial;
  private ledMesh: THREE.Mesh;

  public x = 0;
  public y = 0;
  public z = 0;
  public yaw = 0;
  public pitch = 0;
  public flightRemainingSec = 0;

  private spawnX = 0;
  private spawnY = 0;
  private spawnZ = 0;
  public cursorTargeted = false;
  public loadedFromCache = false;

  private heldPose: HeldPose = { ...DEFAULT_DRONE_HELD_POSE };
  private currentPose: HeldPose = { ...DEFAULT_DRONE_HELD_POSE };
  private outlineMeshes: THREE.Mesh[] = [];
  private disposables: { dispose: () => void }[] = [];

  public static readonly MAX_FLIGHT_SEC = 60.0;
  private static readonly PICKUP_RANGE = 2.9;
  private static readonly TARGET_SIZE = 0.42;
  private static readonly COLLIDER_RADIUS = 0.16;
  private static readonly FLIGHT_SPEED = 7.4;
  private static readonly BOOST_SPEED = 10.6;

  private constructor() {
    this.root.add(this.meshPivot);

    const ledGeo = new THREE.SphereGeometry(0.028, 8, 8);
    this.ledMat = new THREE.MeshBasicMaterial({
      color: 0xef4444,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    this.ledMesh = new THREE.Mesh(ledGeo, this.ledMat);
    this.ledMesh.position.set(0, 0.08, 0);
    this.ledMesh.raycast = () => {};
    this.meshPivot.add(this.ledMesh);
    this.disposables.push(ledGeo, this.ledMat);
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
  ): Promise<DroneProp> {
    const drone = new DroneProp();
    const { gltf, fromCache } = await loadCachedGltf(droneUrl);
    drone.loadedFromCache = fromCache;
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
    const scale = DroneProp.TARGET_SIZE / maxDim;

    raw.scale.setScalar(scale);
    raw.position.set(
      -center.x * scale,
      -box.min.y * scale - 0.08,
      -center.z * scale,
    );
    drone.meshPivot.add(raw);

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
      drone.outlineMeshes.push(outlineMesh);
    }

    const activePools = pools ?? scanRoomSpawnPools(map, rng);
    drone.randomizeSpawn(activePools, map, avoidSpots, tableBudget, rng);
    drone.resetToGround(scene, rng);

    drone.disposables.push({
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

    return drone;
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
      sp.z - 1.5 - rng() * 1.4,
    );
    const spot = pickRoomItemSpot(pools, map, avoidSpots, {
      minSeparation: 0.95,
      fallback,
      tableBudget,
      rng,
    });
    this.spawnX = spot.x;
    this.spawnY = spot.y + 0.09;
    this.spawnZ = spot.z;
  }

  public resetToGround(scene: THREE.Scene, rng: () => number = Math.random): void {
    this.state = 'ground';
    this.flightRemainingSec = 0;
    this.ledMat.opacity = 0;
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
      maxRange: DroneProp.PICKUP_RANGE,
      approxRadius: 0.22,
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
      rotX: this.heldPose.rotX + 14,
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

    const forward = new THREE.Vector3(0, 0, -1).applyEuler(new THREE.Euler(pitch, yaw, 0, 'YXZ'));
    const dropPos = new THREE.Vector3();
    camera.getWorldPosition(dropPos);
    let dropDist = 0.65;
    if (map) {
      _ray.set(dropPos, forward);
      const wallHit = map.bvh.raycastFirst(_ray, THREE.DoubleSide);
      if (wallHit && wallHit.distance < dropDist + 0.2) {
        dropDist = Math.max(0.05, wallHit.distance - 0.2);
      }
    }
    dropPos.addScaledVector(forward, dropDist);
    _ray.set(dropPos, _down);
    const floorHit = map?.bvh.raycastFirst(_ray, THREE.DoubleSide);

    this.x = dropPos.x;
    this.y = floorHit ? floorHit.point.y + 0.09 : player.y + 0.09;
    this.z = dropPos.z;

    this.root.removeFromParent();
    scene.add(this.root);
    this.root.visible = true;
    this.root.position.set(this.x, this.y, this.z);
    this.root.rotation.set(0, yaw, 0);
    this.meshPivot.rotation.set(0, 0, 0);
    this.meshPivot.scale.setScalar(1);
  }

  public activatePilot(
    scene: THREE.Scene,
    startX: number,
    startY: number,
    startZ: number,
    yaw: number,
    pitch: number,
  ): void {
    if (this.state !== 'held' && this.state !== 'stashed') return;
    this.state = 'piloting';
    this.flightRemainingSec = DroneProp.MAX_FLIGHT_SEC;
    this.x = startX;
    this.y = startY + 1.25;
    this.z = startZ;
    this.yaw = yaw;
    this.pitch = pitch;
    this.setCursorTargeted(false);

    this.root.removeFromParent();
    scene.add(this.root);
    // Keep drone mesh hidden for local pilot POV so rotor/frame never blocks camera view
    this.root.visible = false;
    this.root.position.set(this.x, this.y, this.z);
    this.root.rotation.set(0, this.yaw, 0);
    this.meshPivot.rotation.set(0, 0, 0);
    this.meshPivot.scale.setScalar(1);
  }

  public detonate(): THREE.Vector3 {
    const pos = new THREE.Vector3(this.x, this.y, this.z);
    this.state = 'spent';
    this.flightRemainingSec = 0;
    this.ledMat.opacity = 0;
    this.root.visible = false;
    this.root.removeFromParent();
    return pos;
  }

  public expireHarmlessly(): void {
    this.state = 'spent';
    this.flightRemainingSec = 0;
    this.ledMat.opacity = 0;
    this.root.visible = false;
    this.root.removeFromParent();
  }

  public consumeRemote(): void {
    if (this.state === 'piloting') return;
    this.state = 'spent';
    this.setCursorTargeted(false);
    this.root.visible = false;
    this.root.removeFromParent();
  }

  public getCameraPosition(out: THREE.Vector3): void {
    out.set(this.x, this.y, this.z);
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
    flightInput?: DroneFlightInput,
  ): { expiredNow: boolean } {
    if (this.state === 'stashed' || this.state === 'spent') {
      return { expiredNow: false };
    }

    if (this.state === 'ground') {
      this.root.rotation.y += dt * 0.7;
      return { expiredNow: false };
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
      return { expiredNow: false };
    }

    // State === 'piloting'
    this.flightRemainingSec = Math.max(0, this.flightRemainingSec - dt);
    if (this.flightRemainingSec <= 0) {
      this.expireHarmlessly();
      return { expiredNow: true };
    }

    if (flightInput) {
      this.yaw = flightInput.yaw;
      this.pitch = flightInput.pitch;

      const speed = flightInput.sprint ? DroneProp.BOOST_SPEED : DroneProp.FLIGHT_SPEED;
      _forward.set(0, 0, -1).applyEuler(new THREE.Euler(this.pitch, this.yaw, 0, 'YXZ')).normalize();
      _right.set(1, 0, 0).applyEuler(new THREE.Euler(0, this.yaw, 0, 'YXZ')).normalize();

      _move.set(0, 0, 0);
      _move.addScaledVector(_forward, flightInput.forward);
      _move.addScaledVector(_right, flightInput.right);
      _move.y += flightInput.vertical;

      if (_move.lengthSq() > 1e-6) {
        _move.normalize().multiplyScalar(speed * dt);
        const moveLen = _move.length();
        _dir.copy(_move).divideScalar(moveLen);
        _ray.set(new THREE.Vector3(this.x, this.y, this.z), _dir);
        const hit = map.bvh.raycastFirst(_ray, THREE.DoubleSide);
        const allowedDist =
          hit && hit.distance < moveLen + DroneProp.COLLIDER_RADIUS
            ? Math.max(0, hit.distance - DroneProp.COLLIDER_RADIUS)
            : moveLen;
        this.x += _dir.x * allowedDist;
        this.y += _dir.y * allowedDist;
        this.z += _dir.z * allowedDist;
      }

      // Clamp strictly within map bounds
      this.x = THREE.MathUtils.clamp(this.x, map.bounds.min.x + 0.35, map.bounds.max.x - 0.35);
      this.y = THREE.MathUtils.clamp(this.y, map.bounds.min.y + 0.25, map.bounds.max.y - 0.25);
      this.z = THREE.MathUtils.clamp(this.z, map.bounds.min.z + 0.35, map.bounds.max.z - 0.35);
    }

    this.root.position.set(this.x, this.y, this.z);
    this.root.rotation.set(0, this.yaw, 0);
    return { expiredNow: false };
  }

  public dispose(): void {
    this.root.removeFromParent();
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables = [];
  }
}

interface RemoteDroneEntry {
  playerId: string;
  mesh: THREE.Group;
  targetX: number;
  targetY: number;
  targetZ: number;
  targetYaw: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
}

/**
 * Renders active kamikaze drones flown by remote players in multiplayer matches.
 */
export class RemoteDroneManager {
  private scene: THREE.Scene;
  private entries = new Map<string, RemoteDroneEntry>();
  private templatePromise: Promise<THREE.Group | null> | null = null;
  private disposed = false;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
  }

  private getTemplate(): Promise<THREE.Group | null> {
    if (this.templatePromise) return this.templatePromise;
    this.templatePromise = loadCachedGltf(droneUrl)
      .then(({ gltf }) => {
        const group = new THREE.Group();
        const raw = gltf.scene.clone(true);
        raw.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(raw);
        const size = box.getSize(new THREE.Vector3());
        const center = box.getCenter(new THREE.Vector3());
        const maxDim = Math.max(size.x, size.y, size.z, 0.001);
        const scale = 0.44 / maxDim;
        raw.scale.setScalar(scale);
        raw.position.set(-center.x * scale, -center.y * scale, -center.z * scale);
        raw.traverse((obj) => {
          obj.raycast = () => {};
        });
        group.add(raw);
        const glow = new THREE.Mesh(
          new THREE.SphereGeometry(0.045, 8, 8),
          new THREE.MeshBasicMaterial({ color: 0xef4444 }),
        );
        glow.position.set(0, 0.09, 0);
        glow.raycast = () => {};
        group.add(glow);
        return group;
      })
      .catch(() => null);
    return this.templatePromise;
  }

  public upsertState(playerId: string, x: number, y: number, z: number, yaw: number): void {
    if (this.disposed) return;
    const existing = this.entries.get(playerId);
    if (existing) {
      existing.targetX = x;
      existing.targetY = y;
      existing.targetZ = z;
      existing.targetYaw = yaw;
      return;
    }

    const placeholder = new THREE.Group();
    placeholder.position.set(x, y, z);
    placeholder.rotation.y = yaw;
    this.scene.add(placeholder);

    const entry: RemoteDroneEntry = {
      playerId,
      mesh: placeholder,
      targetX: x,
      targetY: y,
      targetZ: z,
      targetYaw: yaw,
      x,
      y,
      z,
      yaw,
    };
    this.entries.set(playerId, entry);

    void this.getTemplate().then((tpl) => {
      if (this.disposed || !tpl || !this.entries.has(playerId)) return;
      placeholder.add(tpl.clone(true));
    });
  }

  public remove(playerId: string): void {
    const entry = this.entries.get(playerId);
    if (!entry) return;
    entry.mesh.removeFromParent();
    this.entries.delete(playerId);
  }

  public clearAll(): void {
    for (const entry of this.entries.values()) {
      entry.mesh.removeFromParent();
    }
    this.entries.clear();
  }

  public update(dt: number): void {
    const alpha = 1 - Math.exp(-18 * dt);
    const hover = Math.sin(performance.now() * 0.012) * 0.025;
    for (const entry of this.entries.values()) {
      entry.x += (entry.targetX - entry.x) * alpha;
      entry.y += (entry.targetY - entry.y) * alpha;
      entry.z += (entry.targetZ - entry.z) * alpha;
      let diff = ((entry.targetYaw - entry.yaw + Math.PI) % (Math.PI * 2)) - Math.PI;
      if (diff < -Math.PI) diff += Math.PI * 2;
      entry.yaw += diff * alpha;
      entry.mesh.position.set(entry.x, entry.y + hover, entry.z);
      entry.mesh.rotation.y = entry.yaw;
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.clearAll();
  }
}
