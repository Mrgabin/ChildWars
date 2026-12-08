import * as THREE from 'three';
import { loadCachedGltf } from './assetCache';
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
import bombUrl from './Objet/utiliter/bomb.glb?url';
import { getBombVariant, type BombVariantId } from './bombVariants';

export const DEFAULT_BOMB_HELD_POSE: HeldPose = {
  posX: 0.25,
  posY: -0.21,
  posZ: -0.46,
  rotX: -8,
  rotY: -15,
  rotZ: 4,
  scale: 0.95,
};

export type BombState = 'ground' | 'held' | 'stashed' | 'thrown' | 'respawning' | 'spent';

const _capsuleSeg = new THREE.Line3();
const _capsuleBox = new THREE.Box3();
const _triPoint = new THREE.Vector3();
const _segPoint = new THREE.Vector3();
const _delta = new THREE.Vector3();
const _normal = new THREE.Vector3();
const _triNormal = new THREE.Vector3();
const _ray = new THREE.Ray();
const _raycaster = new THREE.Raycaster();
const _centerNdc = new THREE.Vector2(0, 0);
const _down = new THREE.Vector3(0, -1, 0);
const _up = new THREE.Vector3(0, 1, 0);
const _projRaycaster = new THREE.Raycaster();
const _bombCenter = new THREE.Vector3();

export interface BombUpdateEvents {
  tick?: boolean;
  urgentTick?: boolean;
  explodedAt?: THREE.Vector3;
}

export class BombProp {
  public readonly kind = 'bomb' as const;
  public label = 'Grenade';
  public promptLabel = 'la grenade';
  public variantId: BombVariantId = 'classic';
  public isOneShot = false;
  public stickyAttached = false;

  public state: BombState = 'ground';
  public root = new THREE.Group();
  private meshPivot = new THREE.Group();
  private fuseGlowMat: THREE.MeshBasicMaterial;
  private fuseGlowMesh: THREE.Mesh;

  public x = 0;
  public y = 0;
  public z = 0;
  public vx = 0;
  public vy = 0;
  public vz = 0;
  private rotVelX = 0;
  private rotVelY = 0;
  private rotVelZ = 0;
  private grounded = false;

  private spawnX = 0;
  private spawnY = 0;
  private spawnZ = 0;

  public armed = false;
  public fuseTimer = 0;
  private tickAccumulator = 0;
  private respawnTimer = 0;
  public cursorTargeted = false;

  private heldPose: HeldPose = { ...DEFAULT_BOMB_HELD_POSE };
  private currentPose: HeldPose = { ...DEFAULT_BOMB_HELD_POSE };
  private outlineMeshes: THREE.Mesh[] = [];
  private disposables: { dispose: () => void }[] = [];

  public static readonly FUSE_DURATION = 3.2;
  private static readonly RESPAWN_DURATION = 3.5;
  public static readonly COLLIDER_RADIUS = 0.11;
  private static readonly REST_HALF_HEIGHT = 0.11;
  private static readonly PICKUP_RANGE = 2.8;
  private static readonly GRAVITY = -20.5;

  private constructor() {
    this.root.add(this.meshPivot);

    const glowGeo = new THREE.SphereGeometry(0.044, 8, 8);
    this.fuseGlowMat = new THREE.MeshBasicMaterial({
      color: 0xff5a1f,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.fuseGlowMesh = new THREE.Mesh(glowGeo, this.fuseGlowMat);
    this.fuseGlowMesh.position.set(0, 0.11, 0);
    this.fuseGlowMesh.raycast = () => {};
    this.meshPivot.add(this.fuseGlowMesh);
    this.disposables.push(glowGeo, this.fuseGlowMat);
  }

  public loadedFromCache = false;
  private static resolvedProtoCache: {
    templateScene: THREE.Group;
    outlineMat: THREE.ShaderMaterial;
    fromCache: boolean;
  } | null = null;
  private static prototypeCache = new Map<
    string,
    Promise<{
      templateScene: THREE.Group;
      outlineMat: THREE.ShaderMaterial;
      fromCache: boolean;
    }>
  >();

  private static getOrLoadPrototype(
    maxAnisotropy: number,
    isSoftwareGl: boolean,
  ): Promise<{
    templateScene: THREE.Group;
    outlineMat: THREE.ShaderMaterial;
    fromCache: boolean;
  }> {
    const key = `${Math.min(4, maxAnisotropy)}:${isSoftwareGl ? 1 : 0}`;
    const existing = BombProp.prototypeCache.get(key);
    if (existing) return existing;

    const promise = (async () => {
      const { gltf, fromCache } = await loadCachedGltf(bombUrl);
      const raw = gltf.scene;

      raw.traverse((child) => {
        if ((child as THREE.Mesh).isMesh) {
          const mesh = child as THREE.Mesh;
          mesh.castShadow = !isSoftwareGl;
          mesh.receiveShadow = true;

          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          let isToonOutline = false;
          for (const m of mats) {
            if (!m) continue;
            if (/outline/i.test(m.name)) {
              isToonOutline = true;
            }
            const std = m as THREE.MeshStandardMaterial;
            if (std.map) {
              std.map.anisotropy = Math.min(4, maxAnisotropy);
              std.map.needsUpdate = true;
            }
            std.needsUpdate = true;
          }
          mesh.userData.__isToonOutline = isToonOutline;
          if (!isToonOutline && !mesh.geometry.attributes.normal) {
            mesh.geometry.computeVertexNormals();
          }
        }
      });

      raw.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(raw);
      const size = box.getSize(new THREE.Vector3());
      const center = box.getCenter(new THREE.Vector3());
      const maxDim = Math.max(size.x, size.y, size.z, 0.001);
      const scale = 0.22 / maxDim;

      raw.scale.setScalar(scale);
      raw.position.set(-center.x * scale, -center.y * scale, -center.z * scale);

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

      const result = { templateScene: raw, outlineMat, fromCache };
      BombProp.resolvedProtoCache = result;
      return result;
    })().catch((err) => {
      BombProp.prototypeCache.delete(key);
      throw err;
    });

    BombProp.prototypeCache.set(key, promise);
    return promise;
  }

  public static async preload(
    maxAnisotropy: number,
    isSoftwareGl: boolean,
  ): Promise<{ fromCache: boolean }> {
    const proto = await BombProp.getOrLoadPrototype(maxAnisotropy, isSoftwareGl);
    return { fromCache: proto.fromCache };
  }

  public static createDynamicSync(
    isSoftwareGl: boolean,
    variantId: BombVariantId = 'classic',
    showVariantName = true,
  ): BombProp | null {
    const proto = BombProp.resolvedProtoCache;
    if (!proto) return null;
    const bomb = new BombProp();
    bomb.isOneShot = true;
    bomb.loadedFromCache = proto.fromCache;
    bomb.populateFromProto(proto, isSoftwareGl);
    bomb.setVariant(variantId, showVariantName);
    return bomb;
  }

  private populateFromProto(
    proto: { templateScene: THREE.Group; outlineMat: THREE.ShaderMaterial; fromCache: boolean },
    isSoftwareGl: boolean,
  ): void {
    const raw = proto.templateScene.clone(true);
    const outlineCandidates: THREE.Mesh[] = [];
    raw.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        const mesh = child as THREE.Mesh;
        mesh.castShadow = !isSoftwareGl && !this.isOneShot;
        mesh.receiveShadow = !this.isOneShot;
        if (!mesh.userData.__isToonOutline) {
          outlineCandidates.push(mesh);
        }
      }
    });

    this.meshPivot.add(raw);

    for (const mesh of outlineCandidates) {
      const outlineMesh = new THREE.Mesh(mesh.geometry, proto.outlineMat);
      outlineMesh.visible = false;
      outlineMesh.castShadow = false;
      outlineMesh.receiveShadow = false;
      outlineMesh.raycast = () => {};
      mesh.add(outlineMesh);
      this.outlineMeshes.push(outlineMesh);
    }
  }

  public setVariant(variantId: BombVariantId, showVariantName = true): void {
    this.variantId = variantId;
    const def = getBombVariant(variantId);
    this.fuseGlowMat.color.setHex(def.lightColor);
    if (showVariantName) {
      this.label = def.name;
      this.promptLabel = def.name;
    } else {
      this.label = 'Grenade';
      this.promptLabel = 'la grenade';
    }
  }

  public attachHeld(camera: THREE.Camera, pose?: HeldPose): void {
    if (pose) {
      this.heldPose = { ...pose };
    }
    this.state = 'held';
    this.armed = false;
    this.stickyAttached = false;
    this.fuseTimer = 0;
    this.tickAccumulator = 0;
    this.setCursorTargeted(false);
    this.vx = 0;
    this.vy = 0;
    this.vz = 0;
    this.currentPose = {
      ...this.heldPose,
      posY: this.heldPose.posY - 0.12,
      rotX: this.heldPose.rotX + 14,
    };
    this.root.removeFromParent();
    camera.add(this.root);
    this.root.visible = true;
    this.applyHeldTransform(0, 0);
  }

  public launchFromWorld(
    scene: THREE.Scene,
    origin: THREE.Vector3,
    vx: number,
    vy: number,
    vz: number,
    fuseSec: number,
  ): void {
    this.state = 'thrown';
    this.armed = true;
    this.stickyAttached = false;
    this.fuseTimer = fuseSec;
    this.tickAccumulator = 0;
    this.x = origin.x;
    this.y = origin.y;
    this.z = origin.z;
    this.vx = vx;
    this.vy = vy;
    this.vz = vz;
    this.rotVelX = (Math.random() - 0.5) * 16;
    this.rotVelY = (Math.random() - 0.5) * 14;
    this.rotVelZ = (Math.random() - 0.5) * 16;
    this.grounded = false;
    this.root.removeFromParent();
    scene.add(this.root);
    this.root.visible = true;
    this.root.position.set(this.x, this.y, this.z);
    this.meshPivot.scale.setScalar(0.75);
  }

  public static async load(
    scene: THREE.Scene,
    map: LoadedMap,
    maxAnisotropy: number,
    isSoftwareGl: boolean,
    avoidSpots: THREE.Vector3[] = [],
    pools?: RoomSpawnPools,
    preferTable = false,
    tableBudget?: DiningRoomTableBudget,
    rng: () => number = Math.random,
  ): Promise<BombProp> {
    const bomb = new BombProp();
    const proto = await BombProp.getOrLoadPrototype(maxAnisotropy, isSoftwareGl);
    bomb.loadedFromCache = proto.fromCache;

    const raw = proto.templateScene.clone(true);
    const outlineCandidates: THREE.Mesh[] = [];
    raw.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        const mesh = child as THREE.Mesh;
        mesh.castShadow = !isSoftwareGl;
        mesh.receiveShadow = true;
        if (!mesh.userData.__isToonOutline) {
          outlineCandidates.push(mesh);
        }
      }
    });

    bomb.meshPivot.add(raw);

    for (const mesh of outlineCandidates) {
      const outlineMesh = new THREE.Mesh(mesh.geometry, proto.outlineMat);
      outlineMesh.visible = false;
      outlineMesh.castShadow = false;
      outlineMesh.receiveShadow = false;
      outlineMesh.raycast = () => {};
      mesh.add(outlineMesh);
      bomb.outlineMeshes.push(outlineMesh);
    }

    const activePools = pools ?? scanRoomSpawnPools(map, rng);
    bomb.randomizeSpawn(activePools, map, avoidSpots, preferTable, tableBudget, rng);
    bomb.resetToGround(scene);

    return bomb;
  }

  public randomizeSpawn(
    pools: RoomSpawnPools,
    map: LoadedMap,
    avoidSpots: THREE.Vector3[],
    _preferTable = false,
    tableBudget?: DiningRoomTableBudget,
    rng: () => number = Math.random,
  ): void {
    const sp = map.spawnPoint;
    const fallback = new THREE.Vector3(
      sp.x + (rng() - 0.5) * 2.6,
      sp.y,
      sp.z - 1.1 - rng() * 1.4,
    );
    const spot = pickRoomItemSpot(pools, map, avoidSpots, {
      minSeparation: 0.8,
      fallback,
      tableBudget,
      rng,
    });
    this.spawnX = spot.x;
    this.spawnY = spot.y + BombProp.REST_HALF_HEIGHT;
    this.spawnZ = spot.z;
  }

  public resetToGround(scene: THREE.Scene): void {
    this.state = 'ground';
    this.armed = false;
    this.stickyAttached = false;
    this.fuseTimer = 0;
    this.tickAccumulator = 0;
    this.respawnTimer = 0;
    this.setCursorTargeted(false);
    this.fuseGlowMat.opacity = 0;

    this.x = this.spawnX;
    this.y = this.spawnY + 0.03;
    this.z = this.spawnZ;
    this.vx = 0;
    this.vy = 0;
    this.vz = 0;
    this.rotVelX = 0;
    this.rotVelY = 0;
    this.rotVelZ = 0;
    this.grounded = false;

    this.root.removeFromParent();
    scene.add(this.root);
    this.root.visible = true;
    this.root.position.set(this.x, this.y, this.z);
    this.root.rotation.set(0, Math.random() * Math.PI * 2, 0);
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
      maxRange: BombProp.PICKUP_RANGE,
      approxRadius: 0.14,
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

  public pickup(camera: THREE.Camera): void {
    if (this.state !== 'ground') return;
    this.state = 'held';
    this.armed = false;
    this.fuseTimer = 0;
    this.tickAccumulator = 0;
    this.setCursorTargeted(false);
    this.vx = 0;
    this.vy = 0;
    this.vz = 0;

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

  public consumeToRespawn(delaySec = 6.0): void {
    this.armed = false;
    this.stickyAttached = false;
    this.fuseTimer = 0;
    this.tickAccumulator = 0;
    this.setCursorTargeted(false);
    this.fuseGlowMat.opacity = 0;
    this.root.visible = false;
    this.root.removeFromParent();
    this.state = 'respawning';
    this.respawnTimer = delaySec;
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

  public arm(customFuseSec?: number): boolean {
    if (this.state !== 'held' || this.armed) return false;
    this.armed = true;
    this.stickyAttached = false;
    this.fuseTimer = customFuseSec ?? BombProp.FUSE_DURATION;
    this.tickAccumulator = 0;
    return true;
  }

  public throwArmed(
    scene: THREE.Scene,
    camera: THREE.Camera,
    player: FirstPersonController,
    yaw: number,
    pitch: number,
    map?: LoadedMap,
  ): void {
    this.releaseFromHand(scene, camera, player, yaw, pitch, true, map);
  }

  public drop(
    scene: THREE.Scene,
    camera: THREE.Camera,
    player: FirstPersonController,
    yaw: number,
    pitch: number,
    map?: LoadedMap,
  ): void {
    this.releaseFromHand(scene, camera, player, yaw, pitch, false, map);
  }

  private releaseFromHand(
    scene: THREE.Scene,
    camera: THREE.Camera,
    player: FirstPersonController,
    yaw: number,
    pitch: number,
    isThrow: boolean,
    map?: LoadedMap,
  ): void {
    if (this.state !== 'held' && this.state !== 'stashed') return;
    this.state = this.armed ? 'thrown' : 'ground';

    const forward = new THREE.Vector3(0, 0, -1).applyEuler(new THREE.Euler(pitch, yaw, 0, 'YXZ'));
    const spawnPos = new THREE.Vector3();
    camera.getWorldPosition(spawnPos);
    let releaseDist = isThrow ? 0.55 : 0.45;
    if (map) {
      _ray.set(spawnPos, forward);
      const wallHit = map.bvh.raycastFirst(_ray, THREE.DoubleSide);
      if (wallHit && wallHit.distance < releaseDist + 0.16) {
        releaseDist = Math.max(0.05, wallHit.distance - 0.16);
      }
    }
    spawnPos.addScaledVector(forward, releaseDist);
    if (!isThrow) {
      spawnPos.y = Math.max(player.y + 0.12, spawnPos.y - 0.15);
    }

    this.x = spawnPos.x;
    this.y = spawnPos.y;
    this.z = spawnPos.z;

    if (isThrow) {
      this.vx = player.vx * 0.4 + forward.x * 14.5;
      this.vy = forward.y * 14.5 + 2.8;
      this.vz = player.vz * 0.4 + forward.z * 14.5;
      this.rotVelX = (Math.random() - 0.5) * 14;
      this.rotVelY = (Math.random() - 0.5) * 12;
      this.rotVelZ = (Math.random() - 0.5) * 14;
    } else {
      this.vx = player.vx * 0.6 + forward.x * 2.2;
      this.vy = Math.max(0.4, forward.y * 1.8 + 0.7);
      this.vz = player.vz * 0.6 + forward.z * 2.2;
      this.rotVelX = (Math.random() - 0.5) * 4;
      this.rotVelY = (Math.random() - 0.5) * 4;
      this.rotVelZ = 0;
    }

    this.grounded = false;
    this.root.removeFromParent();
    scene.add(this.root);
    this.root.visible = true;
    this.root.position.set(this.x, this.y, this.z);
    this.root.rotation.set(0, yaw, 0);
    this.meshPivot.scale.setScalar(1);
  }

  private applyHeldTransform(bobX: number, bobY: number): void {
    const p = this.currentPose;
    const jitter = this.armed ? Math.sin(performance.now() * 0.045) * 0.003 : 0;
    const armedOffsetZ = this.armed ? 0.03 : 0;
    this.root.position.set(p.posX + bobX + jitter, p.posY + bobY + jitter, p.posZ + armedOffsetZ);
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
    scene: THREE.Scene,
    camera: THREE.Camera,
    player: FirstPersonController,
    map: LoadedMap,
    walkCycle: number,
    isMoving: boolean,
  ): BombUpdateEvents {
    const events: BombUpdateEvents = {};

    if (this.state === 'respawning') {
      this.respawnTimer -= dt;
      if (this.respawnTimer <= 0) {
        this.resetToGround(scene);
      }
      return events;
    }

    if (this.armed) {
      this.fuseTimer = Math.max(0, this.fuseTimer - dt);
      const urgent = this.fuseTimer < 1.1;
      const tickInterval = urgent ? 0.18 : 0.42;
      this.tickAccumulator += dt;
      if (this.tickAccumulator >= tickInterval) {
        this.tickAccumulator -= tickInterval;
        if (urgent) events.urgentTick = true;
        else events.tick = true;
      }

      const pulse = 0.5 + 0.5 * Math.sin(performance.now() * (urgent ? 0.036 : 0.016));
      this.fuseGlowMat.opacity = 0.45 + pulse * 0.55;
      this.fuseGlowMesh.scale.setScalar(0.85 + pulse * 0.65);

      if (this.fuseTimer <= 0) {
        const boomPos = new THREE.Vector3();
        if (this.state === 'held' || this.state === 'stashed') {
          camera.getWorldPosition(boomPos);
          const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
          boomPos.addScaledVector(fwd, 0.35);
        } else {
          boomPos.set(this.x, this.y, this.z);
        }
        this.armed = false;
        this.stickyAttached = false;
        this.fuseGlowMat.opacity = 0;
        this.root.removeFromParent();
        if (this.isOneShot) {
          this.state = 'spent';
        } else {
          this.state = 'respawning';
          this.respawnTimer = BombProp.RESPAWN_DURATION;
        }
        events.explodedAt = boomPos;
        return events;
      }
    } else {
      this.fuseGlowMat.opacity = 0;
    }

    if (this.state === 'stashed' || this.state === 'spent') {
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

      const bobX = isMoving ? Math.cos(walkCycle * 0.5) * 0.008 : 0;
      const bobY = isMoving ? Math.abs(Math.sin(walkCycle * 0.5)) * -0.01 : 0;
      this.applyHeldTransform(bobX, bobY);
      return events;
    }

    if (this.stickyAttached && this.state === 'thrown') {
      this.root.position.set(this.x, this.y, this.z);
      return events;
    }

    // Player bumping/walking against ground grenades pushes them off tables/surfaces
    if (this.state === 'ground') {
      this.resolvePlayerPush(player);
    }

    const isSticky = this.state === 'thrown' && Boolean(getBombVariant(this.variantId).sticky);

    // Ground or Thrown physics
    const subSteps = Math.min(4, Math.max(1, Math.ceil(dt / (1 / 120))));
    const subDt = dt / subSteps;

    for (let s = 0; s < subSteps; s++) {
      if (this.stickyAttached) break;
      const prevX = this.x;
      const prevZ = this.z;

      this.vy += BombProp.GRAVITY * subDt;
      this.x += this.vx * subDt;
      this.y += this.vy * subDt;
      this.z += this.vz * subDt;

      const pad = BombProp.COLLIDER_RADIUS + 0.12;
      this.x = Math.max(map.bounds.min.x + pad, Math.min(map.bounds.max.x - pad, this.x));
      this.z = Math.max(map.bounds.min.z + pad, Math.min(map.bounds.max.z - pad, this.z));

      const r = BombProp.COLLIDER_RADIUS;
      _capsuleSeg.start.set(this.x, this.y, this.z);
      _capsuleSeg.end.set(this.x, this.y + 0.005, this.z);
      _capsuleBox.makeEmpty();
      _capsuleBox.expandByPoint(_capsuleSeg.start);
      _capsuleBox.expandByScalar(r + 0.15);

      let hitFloor = false;
      let hitSurface = false;
      map.bvh.shapecast({
        intersectsBounds: (box) => _capsuleBox.intersectsBox(box),
        intersectsTriangle: (tri) => {
          const dist = tri.closestPointToSegment(_capsuleSeg, _triPoint, _segPoint);
          if (dist >= r) return false;
          hitSurface = true;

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
              this.vy = -vn > 1.4 ? -vn * 0.42 : 0;
            } else {
              this.vx -= 1.45 * vn * _normal.x;
              this.vy -= 1.3 * vn * _normal.y;
              this.vz -= 1.45 * vn * _normal.z;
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

      if (isSticky && hitSurface) {
        this.vx = 0;
        this.vy = 0;
        this.vz = 0;
        this.rotVelX = 0;
        this.rotVelY = 0;
        this.rotVelZ = 0;
        this.stickyAttached = true;
        break;
      }

      const damp = this.grounded ? 3.2 : 0.35;
      const alpha = Math.exp(-damp * subDt);
      this.vx *= alpha;
      this.vz *= alpha;
      const rotDamp = Math.exp((this.grounded ? -5.0 : -0.6) * subDt);
      this.rotVelX *= rotDamp;
      this.rotVelY *= rotDamp;
      this.rotVelZ *= rotDamp;

      const moveX = this.x - prevX;
      const moveZ = this.z - prevZ;
      this.meshPivot.rotation.x += this.rotVelX * subDt + moveZ / r;
      this.meshPivot.rotation.y += this.rotVelY * subDt;
      this.meshPivot.rotation.z += this.rotVelZ * subDt - moveX / r;
    }

    if (this.y < map.bounds.min.y - 5) {
      this.x = this.spawnX;
      this.y = this.spawnY + 0.03;
      this.z = this.spawnZ;
      this.vx = 0;
      this.vy = 0;
      this.vz = 0;
      this.grounded = false;
    }

    this.root.position.set(this.x, this.y, this.z);
    return events;
  }

  private resolvePlayerPush(player: FirstPersonController): void {
    if (player.noclip) return;
    const playerTop = player.y + (player.crouching ? 1.06 : 1.72);
    const r = BombProp.COLLIDER_RADIUS;
    if (this.y + r < player.y - 0.05 || this.y - r > playerTop) {
      return;
    }

    const dx = this.x - player.x;
    const dz = this.z - player.z;
    const minDist = FirstPersonController.RADIUS + r + 0.03;
    const distSq = dx * dx + dz * dz;
    if (distSq >= minDist * minDist) return;

    const dist = Math.sqrt(distSq) || 0.001;
    const nx = dx / dist;
    const nz = dz / dist;
    const overlap = minDist - dist;

    this.x += nx * overlap;
    this.z += nz * overlap;

    const playerSpeed = Math.hypot(player.vx, player.vz);
    const pushMag = Math.max(2.2, playerSpeed * 1.4);
    const dirX = playerSpeed > 0.4 ? nx * 0.55 + (player.vx / playerSpeed) * 0.45 : nx;
    const dirZ = playerSpeed > 0.4 ? nz * 0.55 + (player.vz / playerSpeed) * 0.45 : nz;
    const dLen = Math.hypot(dirX, dirZ) || 1;

    this.vx = (dirX / dLen) * pushMag;
    this.vy = Math.max(this.vy, 0.75);
    this.vz = (dirZ / dLen) * pushMag;
    this.grounded = false;
  }

  public applyProjectileImpact(impulseDir: THREE.Vector3, strength: number): void {
    if (this.state !== 'ground' && this.state !== 'thrown') return;
    this.vx += impulseDir.x * strength;
    this.vy += Math.max(1.1, impulseDir.y * strength * 0.65 + 1.4);
    this.vz += impulseDir.z * strength;
    this.rotVelX += (Math.random() - 0.5) * 10;
    this.rotVelY += (Math.random() - 0.5) * 10;
    this.rotVelZ += (Math.random() - 0.5) * 10;
    this.grounded = false;
  }

  public applyVortexPull(ax: number, ay: number, az: number, dt: number): void {
    if ((this.state !== 'ground' && this.state !== 'thrown') || this.stickyAttached) return;
    this.vx += ax * dt;
    this.vy += ay * dt;
    this.vz += az * dt;
    this.grounded = false;
  }

  public raycastProjectile(
    origin: THREE.Vector3,
    direction: THREE.Vector3,
    maxDistance: number,
  ): { distance: number; point: THREE.Vector3 } | null {
    if (this.state !== 'ground') return null;
    _bombCenter.set(this.x, this.y, this.z);
    const broadR = BombProp.COLLIDER_RADIUS * 1.45 + 0.06;
    _ray.set(origin, direction);
    if (_ray.distanceSqToPoint(_bombCenter) > broadR * broadR) return null;
    if (origin.distanceTo(_bombCenter) - broadR > maxDistance) return null;

    this.root.updateMatrixWorld(true);
    _projRaycaster.set(origin, direction);
    _projRaycaster.near = 0;
    _projRaycaster.far = maxDistance;
    const hits = _projRaycaster.intersectObject(this.meshPivot, true);
    if (hits.length === 0) return null;
    return { distance: hits[0].distance, point: hits[0].point.clone() };
  }

  public dispose(): void {
    this.root.removeFromParent();
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables = [];
  }
}
