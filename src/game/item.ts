import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { fetchCachedAssetBytes, loadCachedGltf } from './assetCache';
import { FirstPersonController } from './physics';
import { evaluateCursorPickup } from './pickup';
import {
  pickRoomItemSpot,
  scanRoomSpawnPools,
  type DiningRoomTableBudget,
  type RoomSpawnPools,
} from './spawn';
import type { HeldPose, WeaponKind } from './types';
import type { LoadedMap } from './world';
import watergunUrl from './Objet/utiliter/watergun.glb?url';
import woodgunUrl from './Objet/utiliter/woodgun.glb?url';
import nerfgunUrl from './Objet/utiliter/nerf_jolt_pistol.glb?url';

export type GunKind = 'watergun' | 'woodgun' | 'nerfgun';

const GUN_ASSET_URLS: Record<GunKind, string> = {
  watergun: watergunUrl,
  woodgun: woodgunUrl,
  nerfgun: nerfgunUrl,
};

export function prefetchWeaponAssets(
  kinds: GunKind[] = ['watergun', 'woodgun', 'nerfgun'],
): Promise<unknown>[] {
  return kinds.map((kind) => fetchCachedAssetBytes(GUN_ASSET_URLS[kind]));
}

export const DEFAULT_HELD_POSE: HeldPose = {
  posX: 0.28,
  posY: -0.17,
  posZ: -0.52,
  rotX: -16,
  rotY: -174,
  rotZ: -6,
  scale: 0.92,
};

export const DEFAULT_AIM_POSE: HeldPose = {
  posX: 0.13,
  posY: -0.16,
  posZ: -0.44,
  rotX: -18,
  rotY: -170,
  rotZ: 0,
  scale: 0.92,
};

export const DEFAULT_WOODGUN_HELD_POSE: HeldPose = {
  posX: 0.28,
  posY: -0.17,
  posZ: -0.52,
  rotX: -14,
  rotY: -174,
  rotZ: -6,
  scale: 0.92,
};

export const DEFAULT_WOODGUN_AIM_POSE: HeldPose = {
  posX: 0.13,
  posY: -0.16,
  posZ: -0.44,
  rotX: -16,
  rotY: -170,
  rotZ: 0,
  scale: 0.92,
};

export const DEFAULT_NERFGUN_HELD_POSE: HeldPose = {
  posX: 0.27,
  posY: -0.23,
  posZ: -0.73,
  rotX: -14,
  rotY: -164,
  rotZ: -4,
  scale: 1.8,
};

export const DEFAULT_NERFGUN_AIM_POSE: HeldPose = {
  posX: 0.12,
  posY: -0.17,
  posZ: -0.4,
  rotX: -16,
  rotY: -170,
  rotZ: 0,
  scale: 0.95,
};

interface WeaponSpec {
  url: string;
  label: string;
  promptLabel: string;
  targetSize: number;
  preRotY: number;
  muzzleLocal: [number, number, number];
  maxAmmo: number;
  reloadDuration: number;
  fireCooldown: number;
  defaultHeldPose: HeldPose;
  defaultAimPose: HeldPose;
}

const WEAPON_SPECS: Record<GunKind, WeaponSpec> = {
  watergun: {
    url: watergunUrl,
    label: 'Pistolet à eau',
    promptLabel: 'le pistolet à eau',
    targetSize: 0.52,
    preRotY: 0,
    muzzleLocal: [0, 0.055, 0.24],
    maxAmmo: 40,
    reloadDuration: 4.0,
    fireCooldown: 0.1,
    defaultHeldPose: DEFAULT_HELD_POSE,
    defaultAimPose: DEFAULT_AIM_POSE,
  },
  woodgun: {
    url: woodgunUrl,
    label: 'Pistolet en bois',
    promptLabel: 'le pistolet en bois',
    targetSize: 0.42,
    preRotY: Math.PI / 2,
    muzzleLocal: [0, 0.06, 0.21],
    maxAmmo: 35,
    reloadDuration: 2.0,
    fireCooldown: 0.1,
    defaultHeldPose: DEFAULT_WOODGUN_HELD_POSE,
    defaultAimPose: DEFAULT_WOODGUN_AIM_POSE,
  },
  nerfgun: {
    url: nerfgunUrl,
    label: 'Pistolet Nerf',
    promptLabel: 'le pistolet Nerf',
    targetSize: 0.28,
    preRotY: 0,
    muzzleLocal: [0, 0.045, 0.14],
    maxAmmo: 1,
    reloadDuration: 1.2,
    fireCooldown: 0.1,
    defaultHeldPose: DEFAULT_NERFGUN_HELD_POSE,
    defaultAimPose: DEFAULT_NERFGUN_AIM_POSE,
  },
};

export type WaterGunState = 'ground' | 'held' | 'stashed';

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

export class WaterGunProp {
  public readonly kind: GunKind;
  public readonly label: string;
  public readonly promptLabel: string;
  public readonly maxAmmo: number;
  public readonly reloadDuration: number;
  public readonly fireCooldown: number;
  private readonly muzzleLocal: THREE.Vector3;

  public state: WaterGunState = 'ground';
  public root = new THREE.Group();
  private meshPivot = new THREE.Group();

  public x = 0;
  public y = 0;
  public z = 0;
  public vx = 0;
  public vy = 0;
  public vz = 0;
  public yaw = 0.4;
  private angVel = 0;
  private grounded = false;

  public static readonly MAX_AMMO = 40;

  private spawnX = 0;
  private spawnY = 0;
  private spawnZ = 0;
  private heldPose: HeldPose;
  private aimPose: HeldPose;
  private currentPose: HeldPose;
  public aiming = false;
  public cursorTargeted = false;
  public loadedFromCache = false;
  public ammo: number;
  public reloadTimer = 0;
  private fireCooldownTimer = 0;
  private recoilKick = 0;

  public get isReloading(): boolean {
    return this.reloadTimer > 0;
  }

  private static readonly COLLIDER_RADIUS = 0.13;
  private static readonly REST_HALF_HEIGHT = 0.065; // lying flat on its side
  private static readonly PICKUP_RANGE = 2.8;
  private static readonly GRAVITY = -20.0;

  private outlineMeshes: THREE.Mesh[] = [];
  private disposables: { dispose: () => void }[] = [];

  private constructor(kind: GunKind, spec: WeaponSpec) {
    this.kind = kind;
    this.label = spec.label;
    this.promptLabel = spec.promptLabel;
    this.maxAmmo = spec.maxAmmo;
    this.reloadDuration = spec.reloadDuration;
    this.fireCooldown = spec.fireCooldown;
    this.muzzleLocal = new THREE.Vector3(...spec.muzzleLocal);
    this.heldPose = { ...spec.defaultHeldPose };
    this.aimPose = { ...spec.defaultAimPose };
    this.currentPose = { ...spec.defaultHeldPose };
    this.ammo = spec.maxAmmo;
    this.root.add(this.meshPivot);
  }

  public static async load(
    kind: GunKind,
    scene: THREE.Scene,
    map: LoadedMap,
    maxAnisotropy: number,
    isSoftwareGl: boolean,
    avoidSpots: THREE.Vector3[] = [],
    pools?: RoomSpawnPools,
    tableBudget?: DiningRoomTableBudget,
  ): Promise<WaterGunProp> {
    const spec = WEAPON_SPECS[kind];
    const prop = new WaterGunProp(kind, spec);
    const loader = new GLTFLoader();
    if (kind === 'watergun') {
      loader.register((parser) => ({
        name: 'KHR_materials_pbrSpecularGlossiness',
        extendMaterialParams(materialIndex: number, materialParams: Record<string, unknown>) {
          const matDef = parser.json.materials?.[materialIndex];
          const ext = matDef?.extensions?.KHR_materials_pbrSpecularGlossiness as
            | {
                diffuseFactor?: [number, number, number, number];
                diffuseTexture?: { index: number };
                glossinessFactor?: number;
              }
            | undefined;
          if (!ext) return Promise.resolve();
          const pending: Promise<unknown>[] = [];
          if (ext.diffuseFactor) {
            const [r, g, b, a] = ext.diffuseFactor;
            materialParams.color = new THREE.Color(r, g, b);
            if (a !== undefined && a < 1) {
              materialParams.opacity = a;
              materialParams.transparent = true;
            }
          }
          if (ext.diffuseTexture) {
            pending.push(
              parser.assignTexture(
                materialParams,
                'map',
                ext.diffuseTexture,
                THREE.SRGBColorSpace,
              ),
            );
          }
          if (ext.glossinessFactor !== undefined) {
            materialParams.roughness = THREE.MathUtils.clamp(
              1 - ext.glossinessFactor * 0.65,
              0.2,
              0.95,
            );
          }
          materialParams.metalness = 0.05;
          return Promise.all(pending);
        },
      }));
    }
    const { gltf, fromCache } = await loadCachedGltf(spec.url, { loader });
    prop.loadedFromCache = fromCache;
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
          if (kind === 'watergun') {
            // Convert KHR_materials_pbrSpecularGlossiness emissive-baked skin cleanly
            if (std.emissiveMap) {
              std.map = std.emissiveMap;
              std.map.colorSpace = THREE.SRGBColorSpace;
              std.map.anisotropy = Math.min(4, maxAnisotropy);
              std.map.needsUpdate = true;
              std.color.setHex(0xffffff);
              std.emissive.setHex(0xffffff);
              std.emissiveIntensity = 0.25;
            } else {
              std.color.setHex(0xd96b34);
              std.emissiveIntensity = 0.25;
            }
            std.roughness = 0.36;
            std.metalness = 0.1;
          } else if (std.map) {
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
    const scale = spec.targetSize / maxDim;

    raw.scale.setScalar(scale);
    raw.position.set(-center.x * scale, -center.y * scale, -center.z * scale);

    const alignWrapper = new THREE.Group();
    alignWrapper.rotation.y = spec.preRotY;
    alignWrapper.add(raw);
    prop.meshPivot.add(alignWrapper);

    const outlineMat = new THREE.ShaderMaterial({
      uniforms: {
        uOffset: { value: 0.01 / scale },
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
      prop.outlineMeshes.push(outlineMesh);
    }

    // Find a randomized open spot in the room
    const activePools = pools ?? scanRoomSpawnPools(map);
    prop.randomizeSpawn(activePools, map, avoidSpots, tableBudget);
    prop.resetToGround(scene);

    prop.disposables.push({
      dispose: () => {
        outlineMat.dispose();
        for (const mesh of sourceMeshes) {
          mesh.geometry.dispose();
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          for (const mat of mats) {
            if (!mat) continue;
            const std = mat as THREE.MeshStandardMaterial;
            std.map?.dispose();
            std.emissiveMap?.dispose();
            mat.dispose();
          }
        }
      },
    });

    return prop;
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
      sp.x + (rng() - 0.5) * 2.4,
      sp.y,
      sp.z - 1.2 - rng() * 1.2,
    );
    const spot = pickRoomItemSpot(pools, map, avoidSpots, {
      minSeparation: 0.85,
      fallback,
      tableBudget,
      rng,
    });
    this.spawnX = spot.x;
    this.spawnY = spot.y + WaterGunProp.REST_HALF_HEIGHT;
    this.spawnZ = spot.z;
  }

  public resetToGround(scene: THREE.Scene, rng: () => number = Math.random): void {
    this.state = 'ground';
    this.aiming = false;
    this.setCursorTargeted(false);
    this.ammo = this.maxAmmo;
    this.reloadTimer = 0;
    this.fireCooldownTimer = 0;
    this.recoilKick = 0;
    this.x = this.spawnX;
    this.y = this.spawnY + 0.03;
    this.z = this.spawnZ;
    this.vx = 0;
    this.vy = 0;
    this.vz = 0;
    this.yaw = rng() * Math.PI * 2;
    this.angVel = 0;
    this.grounded = false;

    this.root.removeFromParent();
    scene.add(this.root);
    this.root.visible = true;
    this.meshPivot.scale.setScalar(1);
    this.applyGroundTransform();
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
      maxRange: WaterGunProp.PICKUP_RANGE,
      approxRadius: 0.22,
    });
  }

  public updateCursorTarget(camera: THREE.Camera, map: LoadedMap, handsFree = true): boolean {
    if (!handsFree) {
      this.setCursorTargeted(false);
      return false;
    }
    const hit = this.raycastCursor(camera, map) !== null;
    this.setCursorTargeted(hit);
    return hit;
  }

  public canPickup(): boolean {
    return this.state === 'ground' && this.cursorTargeted;
  }

  public getMuzzleWorldPosition(out: THREE.Vector3): THREE.Vector3 {
    this.meshPivot.updateMatrixWorld(true);
    out.copy(this.muzzleLocal);
    return this.meshPivot.localToWorld(out);
  }

  public setHeldPose(pose: HeldPose): void {
    this.heldPose = { ...pose };
    if (this.state === 'held' && !this.aiming) {
      this.currentPose = { ...pose };
      this.applyHeldTransform(0, 0);
    }
  }

  public setAimPose(pose: HeldPose): void {
    this.aimPose = { ...pose };
    if (this.state === 'held' && this.aiming) {
      this.currentPose = { ...pose };
      this.applyHeldTransform(0, 0);
    }
  }

  public setAiming(active: boolean): void {
    this.aiming = active && this.state === 'held';
  }

  public getHeldPose(): HeldPose {
    return { ...this.heldPose };
  }

  public getAimPose(): HeldPose {
    return { ...this.aimPose };
  }

  public tryFire(): 'fired' | 'empty' | 'busy' {
    if (this.state !== 'held' || this.isReloading || this.fireCooldownTimer > 0) return 'busy';
    if (this.ammo <= 0) return 'empty';
    this.ammo -= 1;
    this.fireCooldownTimer = this.fireCooldown;
    this.recoilKick = 1;
    return 'fired';
  }

  public startReload(): boolean {
    if (this.state !== 'held' || this.isReloading || this.ammo >= this.maxAmmo) {
      return false;
    }
    this.reloadTimer = this.reloadDuration;
    this.aiming = false;
    return true;
  }

  private applyHeldTransform(bobX: number, bobY: number): void {
    const p = this.currentPose;
    const reloadProgress = this.reloadTimer > 0 ? 1 - this.reloadTimer / this.reloadDuration : 0;
    const reloadWave = this.reloadTimer > 0 ? Math.sin(reloadProgress * Math.PI) : 0;

    const kickZ = this.recoilKick * 0.032;
    const kickRotX = this.recoilKick * 6.5;
    const reloadY = reloadWave * -0.075;
    const reloadRotX = reloadWave * 24;
    const reloadRotZ = reloadWave * -16;

    this.root.position.set(p.posX + bobX, p.posY + bobY + reloadY, p.posZ + kickZ);
    this.root.rotation.set(0, 0, 0);
    this.meshPivot.rotation.set(
      THREE.MathUtils.degToRad(p.rotX + kickRotX + reloadRotX),
      THREE.MathUtils.degToRad(p.rotY),
      THREE.MathUtils.degToRad(p.rotZ + reloadRotZ),
      'YXZ',
    );
    this.meshPivot.scale.setScalar(p.scale);
  }

  public pickup(camera: THREE.Camera): void {
    if (this.state === 'held') return;
    this.state = 'held';
    this.aiming = false;
    this.setCursorTargeted(false);
    this.reloadTimer = 0;
    this.fireCooldownTimer = 0;
    this.recoilKick = 0;
    // Start slightly lowered for a crisp equip-raise motion into the hand
    this.currentPose = {
      ...this.heldPose,
      posY: this.heldPose.posY - 0.14,
      rotX: this.heldPose.rotX + 18,
    };
    this.vx = 0;
    this.vy = 0;
    this.vz = 0;
    this.angVel = 0;

    this.root.removeFromParent();
    camera.add(this.root);
    this.root.visible = true;
    this.applyHeldTransform(0, 0);
  }

  public stash(): void {
    if (this.state !== 'held' && this.state !== 'stashed') return;
    this.state = 'stashed';
    this.aiming = false;
    this.reloadTimer = 0;
    this.recoilKick = 0;
    this.root.visible = false;
    this.root.removeFromParent();
  }

  public unstash(camera: THREE.Camera): void {
    if (this.state !== 'stashed') return;
    this.state = 'held';
    this.aiming = false;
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

  public applyBlastImpulse(impulseDir: THREE.Vector3, strength: number): void {
    if (this.state !== 'ground') return;
    this.vx += impulseDir.x * strength;
    this.vy += Math.max(1.2, impulseDir.y * strength * 0.7 + 1.8);
    this.vz += impulseDir.z * strength;
    this.angVel += (Math.random() - 0.5) * 6;
    this.grounded = false;
  }

  public applyVortexPull(ax: number, ay: number, az: number, dt: number): void {
    if (this.state !== 'ground') return;
    this.vx += ax * dt;
    this.vy += ay * dt;
    this.vz += az * dt;
    this.angVel += (Math.random() - 0.5) * 3 * dt;
    this.grounded = false;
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
    this.aiming = false;
    this.reloadTimer = 0;
    this.fireCooldownTimer = 0;
    this.recoilKick = 0;
    this.meshPivot.scale.setScalar(1);

    const forward = new THREE.Vector3(0, 0, -1).applyEuler(new THREE.Euler(pitch, yaw, 0, 'YXZ'));
    const spawnPos = new THREE.Vector3();
    camera.getWorldPosition(spawnPos);
    let dropDist = 0.55;
    if (map) {
      const wallHit = map.bvh.raycastFirst(new THREE.Ray(spawnPos, forward), THREE.DoubleSide);
      if (wallHit && wallHit.distance < dropDist + 0.18) {
        dropDist = Math.max(0.05, wallHit.distance - 0.18);
      }
    }
    spawnPos.addScaledVector(forward, dropDist);
    spawnPos.y = Math.max(player.y + 0.12, spawnPos.y - 0.18);

    this.x = spawnPos.x;
    this.y = spawnPos.y;
    this.z = spawnPos.z;
    this.vx = player.vx * 0.65 + forward.x * 2.6;
    this.vy = Math.max(0.6, forward.y * 2.2 + 0.9);
    this.vz = player.vz * 0.65 + forward.z * 2.6;
    this.yaw = yaw;
    this.angVel = (Math.random() - 0.5) * 2.2;
    this.grounded = false;

    this.root.removeFromParent();
    scene.add(this.root);
    this.root.visible = true;
    this.applyGroundTransform();
  }

  public update(
    dt: number,
    player: FirstPersonController,
    map: LoadedMap,
    walkCycle: number,
    isMoving: boolean,
  ): void {
    if (this.state === 'stashed') return;
    if (this.state === 'held') {
      if (this.fireCooldownTimer > 0) {
        this.fireCooldownTimer = Math.max(0, this.fireCooldownTimer - dt);
      }
      if (this.reloadTimer > 0) {
        this.reloadTimer = Math.max(0, this.reloadTimer - dt);
        if (this.reloadTimer === 0) {
          this.ammo = this.maxAmmo;
        }
      }
      this.recoilKick = THREE.MathUtils.damp(this.recoilKick, 0, 18, dt);

      const target = this.aiming ? this.aimPose : this.heldPose;
      const damp = 18;
      this.currentPose.posX = THREE.MathUtils.damp(this.currentPose.posX, target.posX, damp, dt);
      this.currentPose.posY = THREE.MathUtils.damp(this.currentPose.posY, target.posY, damp, dt);
      this.currentPose.posZ = THREE.MathUtils.damp(this.currentPose.posZ, target.posZ, damp, dt);
      this.currentPose.rotX = THREE.MathUtils.damp(this.currentPose.rotX, target.rotX, damp, dt);
      this.currentPose.rotY = THREE.MathUtils.damp(this.currentPose.rotY, target.rotY, damp, dt);
      this.currentPose.rotZ = THREE.MathUtils.damp(this.currentPose.rotZ, target.rotZ, damp, dt);
      this.currentPose.scale = THREE.MathUtils.damp(this.currentPose.scale, target.scale, damp, dt);

      // Subtle natural hand sway & walk bob (minimal while aiming down sights)
      const bobScale = this.aiming ? 0.25 : 1;
      const bobX = isMoving ? Math.cos(walkCycle * 0.5) * 0.008 * bobScale : 0;
      const bobY = isMoving ? Math.abs(Math.sin(walkCycle * 0.5)) * -0.01 * bobScale : 0;
      this.applyHeldTransform(bobX, bobY);
      return;
    }

    // 1. Player can walk over utility guns; stepping on them shifts them lightly underfoot
    const dx = this.x - player.x;
    const dz = this.z - player.z;
    const dy = this.y - (player.y + 0.12);
    const stepRadius = FirstPersonController.RADIUS + 0.14;
    const distSq = dx * dx + dz * dz;

    if (Math.abs(dy) < 0.45 && distSq < stepRadius * stepRadius) {
      const playerSpeed = Math.hypot(player.vx, player.vz);
      if (playerSpeed > 0.25) {
        const dist = Math.sqrt(distSq) || 0.001;
        const nx = dx / dist;
        const nz = dz / dist;
        this.vx = THREE.MathUtils.damp(this.vx, player.vx * 0.28 + nx * 0.45, 10, dt);
        this.vz = THREE.MathUtils.damp(this.vz, player.vz * 0.28 + nz * 0.45, 10, dt);
        this.angVel = (nx * player.vz - nz * player.vx) * 0.45;
      }
    }

    // 2. Gravity, friction & BVH collision substeps
    const subSteps = Math.min(3, Math.max(1, Math.ceil(dt / (1 / 90))));
    const subDt = dt / subSteps;

    for (let s = 0; s < subSteps; s++) {
      this.vy += WaterGunProp.GRAVITY * subDt;
      this.x += this.vx * subDt;
      this.y += this.vy * subDt;
      this.z += this.vz * subDt;

      // Keep inside map bounds
      const pad = 0.25;
      this.x = Math.max(map.bounds.min.x + pad, Math.min(map.bounds.max.x - pad, this.x));
      this.z = Math.max(map.bounds.min.z + pad, Math.min(map.bounds.max.z - pad, this.z));

      const r = WaterGunProp.COLLIDER_RADIUS;
      _capsuleSeg.start.set(this.x, this.y, this.z);
      _capsuleSeg.end.set(this.x, this.y + 0.01, this.z);
      _capsuleBox.makeEmpty();
      _capsuleBox.expandByPoint(_capsuleSeg.start);
      _capsuleBox.expandByScalar(r + 0.15);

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
              this.vy = -vn > 2.2 ? -vn * 0.28 : 0;
            } else {
              // Bounce slightly off walls / furniture legs
              this.vx -= 1.35 * vn * _normal.x;
              this.vy -= 1.15 * vn * _normal.y;
              this.vz -= 1.35 * vn * _normal.z;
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

      const damp = this.grounded ? 7.5 : 0.9;
      const alpha = Math.exp(-damp * subDt);
      this.vx *= alpha;
      this.vz *= alpha;
      this.yaw += this.angVel * subDt;
      this.angVel *= Math.exp(-5.0 * subDt);
    }

    if (this.y < map.bounds.min.y - 5) {
      this.x = this.spawnX;
      this.y = this.spawnY;
      this.z = this.spawnZ;
      this.vx = 0;
      this.vy = 0;
      this.vz = 0;
    }

    this.applyGroundTransform();
  }

  private applyGroundTransform(): void {
    this.root.position.set(this.x, this.y, this.z);
    this.root.rotation.set(0, this.yaw, 0);
    // Lay gun flat on its side when resting on the floor/table
    this.meshPivot.rotation.set(0, 0, Math.PI / 2);
  }

  public dispose(): void {
    this.root.removeFromParent();
    for (const d of this.disposables) {
      d.dispose();
    }
  }
}
