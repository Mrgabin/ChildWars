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
import type { MapId } from './types';
import type { LoadedMap } from './world';

const rdmGlbModules = import.meta.glob(
  ['./Objet/Objetrdm/**/*.glb', './Objet/Objetrdm/**/*.GLB'],
  {
    eager: true,
    query: '?url',
    import: 'default',
  },
) as Record<string, string>;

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
const _rollAxis = new THREE.Vector3();
const _rollDeltaQ = new THREE.Quaternion();
const _projRaycaster = new THREE.Raycaster();
const _projCenter = new THREE.Vector3();
const _projNormal = new THREE.Vector3();

export interface PropProjectileHit {
  prop: RandomProp;
  distance: number;
  point: THREE.Vector3;
  normal: THREE.Vector3;
  hitMesh: THREE.Mesh;
}

export type RandomPropState = 'ground' | 'held' | 'stashed';

function inferPropMeta(path: string): { label: string; targetSize: number; restitution: number } {
  const filename = path.split('/').pop()?.replace(/\.glb$/i, '') ?? 'Objet';
  if (/tennis/i.test(filename)) {
    return { label: 'Balle de tennis', targetSize: 0.24, restitution: 0.78 };
  }
  if (/adidas|teamgeist|match_ball|soccer|foot/i.test(filename)) {
    return { label: 'Ballon de foot', targetSize: 0.84, restitution: 0.66 };
  }
  if (/furia/i.test(filename)) {
    return { label: 'Furia (Colère)', targetSize: 0.34, restitution: 0.48 };
  }
  if (/malfoid|malfoy|draco/i.test(filename)) {
    return { label: 'Drago Malefoy', targetSize: 0.34, restitution: 0.48 };
  }
  if (/toy_paper_globe|paper_globe|globe/i.test(filename)) {
    return { label: 'Globe en papier', targetSize: 0.32, restitution: 0.52 };
  }
  const clean = filename.replace(/[_-]+/g, ' ').trim();
  return {
    label: clean.charAt(0).toUpperCase() + clean.slice(1),
    targetSize: 0.3,
    restitution: 0.55,
  };
}

export class RandomProp {
  public readonly id: string;
  public readonly label: string;
  public state: RandomPropState = 'ground';
  public root = new THREE.Group();
  private meshPivot = new THREE.Group();

  public x = 0;
  public y = 0;
  public z = 0;
  public vx = 0;
  public vy = 0;
  public vz = 0;
  public readonly baseRadius: number;
  public readonly baseTargetSize: number;
  public scaleMultiplier = 1;
  public radius: number;
  private readonly restitution: number;
  private grounded = false;
  private rollQuat = new THREE.Quaternion();

  private spawnX = 0;
  private spawnY = 0;
  private spawnZ = 0;

  public cursorTargeted = false;
  private thrownStunTimer = 0;
  private thrownAge = 0;

  public heldScale = 1;
  public loadedFromCache = false;
  private outlineMat: THREE.ShaderMaterial | null = null;
  private modelScale = 1;
  private outlineMeshes: THREE.Mesh[] = [];
  private attachedDecals: {
    mesh: THREE.Mesh;
    geometry: THREE.BufferGeometry;
    material: THREE.MeshStandardMaterial;
  }[] = [];
  private disposables: { dispose: () => void }[] = [];

  private static readonly PICKUP_RANGE = 2.8;
  private static readonly GRAVITY = -20.5;

  private constructor(
    id: string,
    label: string,
    baseTargetSize: number,
    baseRadius: number,
    restitution: number,
  ) {
    this.id = id;
    this.label = label;
    this.baseTargetSize = baseTargetSize;
    this.baseRadius = baseRadius;
    this.radius = baseRadius;
    this.restitution = restitution;
    this.root.add(this.meshPivot);
  }

  public static async load(
    id: string,
    url: string,
    meta: { label: string; targetSize: number; restitution: number },
    scene: THREE.Scene,
    spawnPos: THREE.Vector3,
    maxAnisotropy: number,
    isSoftwareGl: boolean,
  ): Promise<RandomProp> {
    const loader = new GLTFLoader();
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

    const { gltf, fromCache } = await loadCachedGltf(url, { loader });
    const raw = gltf.scene;

    const sourceMeshes: THREE.Mesh[] = [];
    const nonMeshToRemove: THREE.Object3D[] = [];
    raw.traverse((child) => {
      if ((child as THREE.Light).isLight || (child as THREE.Camera).isCamera) {
        nonMeshToRemove.push(child);
        return;
      }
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
          if (std.emissiveMap && !std.map) {
            std.map = std.emissiveMap;
            std.map.colorSpace = THREE.SRGBColorSpace;
            std.map.anisotropy = Math.min(4, maxAnisotropy);
            std.map.needsUpdate = true;
            std.color.setHex(0xffffff);
            std.emissiveIntensity = 0.15;
          }
          std.needsUpdate = true;
        }
      }
    });
    for (const obj of nonMeshToRemove) {
      obj.removeFromParent();
    }

    raw.updateMatrixWorld(true);
    const box = new THREE.Box3();
    for (const mesh of sourceMeshes) {
      box.expandByObject(mesh);
    }
    if (box.isEmpty()) {
      box.setFromObject(raw);
    }
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 0.001);
    const scale = meta.targetSize / maxDim;

    raw.scale.setScalar(scale);
    raw.position.set(-center.x * scale, -center.y * scale, -center.z * scale);

    const radius = Math.max(0.05, meta.targetSize * 0.5);
    const prop = new RandomProp(id, meta.label, meta.targetSize, radius, meta.restitution);
    prop.modelScale = scale;
    prop.loadedFromCache = fromCache;
    prop.meshPivot.add(raw);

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
    prop.outlineMat = outlineMat;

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

    prop.spawnX = spawnPos.x;
    prop.spawnY = spawnPos.y + radius + 0.01;
    prop.spawnZ = spawnPos.z;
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

  public setSpawnSpot(spawnPos: THREE.Vector3): void {
    this.spawnX = spawnPos.x;
    this.spawnY = spawnPos.y + this.baseRadius + 0.01;
    this.spawnZ = spawnPos.z;
  }

  public resetToGround(scene: THREE.Scene): void {
    this.state = 'ground';
    this.setCursorTargeted(false);
    this.thrownStunTimer = 0;
    this.thrownAge = 0;
    this.x = this.spawnX;
    this.y = this.spawnY + (this.radius - this.baseRadius) + 0.025;
    this.z = this.spawnZ;
    this.vx = 0;
    this.vy = 0;
    this.vz = 0;
    this.grounded = false;
    this.rollQuat.setFromAxisAngle(_up, Math.random() * Math.PI * 2);

    this.root.removeFromParent();
    scene.add(this.root);
    this.root.visible = true;
    this.applyWorldTransform();
  }

  public setScaleMultiplier(scale: number): void {
    const clamped = Math.max(0.25, Math.min(3.5, scale));
    const prevRadius = this.radius;
    this.scaleMultiplier = clamped;
    this.radius = this.baseRadius * clamped;
    this.meshPivot.scale.setScalar(clamped);
    if (this.outlineMat) {
      this.outlineMat.uniforms.uOffset.value = 0.009 / (this.modelScale * clamped);
    }
    if (this.state === 'ground') {
      this.y += this.radius - prevRadius;
      this.applyWorldTransform();
    } else {
      const extra = Math.max(0, this.radius - 0.14);
      this.root.position.set(0.26 + extra * 0.65, -0.2 - extra * 0.35, -0.48 - extra * 1.4);
    }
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
      maxRange: RandomProp.PICKUP_RANGE,
      approxRadius: this.radius,
    });
  }

  public pickup(camera: THREE.Camera): void {
    if (this.state === 'held') return;
    this.state = 'held';
    this.setCursorTargeted(false);
    this.thrownStunTimer = 0;
    this.thrownAge = 0;
    this.vx = 0;
    this.vy = 0;
    this.vz = 0;

    this.root.removeFromParent();
    camera.add(this.root);
    this.root.visible = true;
    const extra = Math.max(0, this.radius - 0.14);
    this.root.position.set(0.26 + extra * 0.65, -0.2 - extra * 0.35, -0.48 - extra * 1.4);
    this.root.rotation.set(0, 0, 0);
    this.meshPivot.quaternion.identity();
    this.meshPivot.scale.setScalar(this.scaleMultiplier);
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
    this.root.removeFromParent();
    camera.add(this.root);
    this.root.visible = true;
    const extra = Math.max(0, this.radius - 0.14);
    this.root.position.set(0.26 + extra * 0.65, -0.2 - extra * 0.35, -0.48 - extra * 1.4);
    this.root.rotation.set(0, 0, 0);
    this.meshPivot.quaternion.identity();
    this.meshPivot.scale.setScalar(this.scaleMultiplier);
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

  public throwProp(
    scene: THREE.Scene,
    camera: THREE.Camera,
    player: FirstPersonController,
    yaw: number,
    pitch: number,
    map?: LoadedMap,
  ): void {
    this.releaseFromHand(scene, camera, player, yaw, pitch, true, map);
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
    this.state = 'ground';

    const forward = new THREE.Vector3(0, 0, -1).applyEuler(new THREE.Euler(pitch, yaw, 0, 'YXZ'));
    const spawnPos = new THREE.Vector3();
    camera.getWorldPosition(spawnPos);
    let releaseDist = (isThrow ? 0.65 : 0.55) + Math.max(0, this.radius - 0.12);
    if (map) {
      _ray.set(spawnPos, forward);
      const wallHit = map.bvh.raycastFirst(_ray, THREE.DoubleSide);
      if (wallHit && wallHit.distance < releaseDist + this.radius + 0.1) {
        releaseDist = Math.max(0.05, wallHit.distance - this.radius - 0.1);
      }
    }
    spawnPos.addScaledVector(forward, releaseDist);
    if (!isThrow) {
      spawnPos.y = Math.max(player.y + 0.12, spawnPos.y - 0.14);
    }

    this.x = spawnPos.x;
    this.y = spawnPos.y;
    this.z = spawnPos.z;

    if (isThrow) {
      this.vx = player.vx * 0.4 + forward.x * 15.5;
      this.vy = forward.y * 15.5 + 2.6;
      this.vz = player.vz * 0.4 + forward.z * 15.5;
      this.thrownStunTimer = 2.0;
      this.thrownAge = 0;
    } else {
      this.vx = player.vx * 0.6 + forward.x * 2.4;
      this.vy = Math.max(0.4, forward.y * 2.0 + 0.7);
      this.vz = player.vz * 0.6 + forward.z * 2.4;
      this.thrownStunTimer = 0;
      this.thrownAge = 0;
    }

    this.grounded = false;
    this.root.removeFromParent();
    scene.add(this.root);
    this.root.visible = true;
    this.applyWorldTransform();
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
      const bobX = isMoving ? Math.cos(walkCycle * 0.5) * 0.008 : 0;
      const bobY = isMoving ? Math.abs(Math.sin(walkCycle * 0.5)) * -0.01 : 0;
      const extra = Math.max(0, this.radius - 0.14);
      this.root.position.set(
        0.26 + extra * 0.65 + bobX,
        -0.2 - extra * 0.35 + bobY,
        -0.48 - extra * 1.4,
      );
      return;
    }

    if (this.thrownStunTimer > 0) {
      this.thrownStunTimer = Math.max(0, this.thrownStunTimer - dt);
      this.thrownAge += dt;
    }

    // 1. Solid player-pushes-object interaction (player cannot walk over these props)
    this.resolvePlayerPush(player);

    // 2. Gravity, bounce, rolling & BVH substeps
    const subSteps = Math.min(4, Math.max(1, Math.ceil(dt / (1 / 120))));
    const subDt = dt / subSteps;

    for (let s = 0; s < subSteps; s++) {
      const prevX = this.x;
      const prevZ = this.z;

      this.vy += RandomProp.GRAVITY * subDt;
      this.x += this.vx * subDt;
      this.y += this.vy * subDt;
      this.z += this.vz * subDt;

      const pad = this.radius + 0.12;
      this.x = Math.max(map.bounds.min.x + pad, Math.min(map.bounds.max.x - pad, this.x));
      this.z = Math.max(map.bounds.min.z + pad, Math.min(map.bounds.max.z - pad, this.z));

      const r = this.radius;
      _capsuleSeg.start.set(this.x, this.y, this.z);
      _capsuleSeg.end.set(this.x, this.y + 0.005, this.z);
      _capsuleBox.makeEmpty();
      _capsuleBox.expandByPoint(_capsuleSeg.start);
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
              this.vy = -vn > 1.4 ? -vn * this.restitution : 0;
            } else {
              const bounce = 1 + this.restitution;
              this.vx -= bounce * vn * _normal.x;
              this.vy -= bounce * vn * _normal.y;
              this.vz -= bounce * vn * _normal.z;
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

      const damp = this.grounded ? 2.4 : 0.25;
      const alpha = Math.exp(-damp * subDt);
      this.vx *= alpha;
      this.vz *= alpha;

      // Roll ball smoothly along its horizontal displacement
      const moveX = this.x - prevX;
      const moveZ = this.z - prevZ;
      const moveDist = Math.hypot(moveX, moveZ);
      if (moveDist > 1e-5) {
        _rollAxis.set(moveZ, 0, -moveX).normalize();
        _rollDeltaQ.setFromAxisAngle(_rollAxis, moveDist / this.radius);
        this.rollQuat.premultiply(_rollDeltaQ).normalize();
      }
    }

    // Keep player from walking onto the prop even if the prop hits a wall/leg
    this.resolvePlayerSolidBarrier(player);

    if (this.y < map.bounds.min.y - 5) {
      this.x = this.spawnX;
      this.y = this.spawnY;
      this.z = this.spawnZ;
      this.vx = 0;
      this.vy = 0;
      this.vz = 0;
    }

    this.applyWorldTransform();
  }

  private resolvePlayerPush(player: FirstPersonController): void {
    if (player.noclip) return;

    const playerTop = player.y + (player.crouching ? 1.06 : 1.72);
    if (this.y + this.radius < player.y - 0.05 || this.y - this.radius > playerTop) {
      return;
    }

    const dx = this.x - player.x;
    const dz = this.z - player.z;
    const minDist = FirstPersonController.RADIUS + this.radius + 0.03;
    const distSq = dx * dx + dz * dz;
    if (distSq >= minDist * minDist) return;

    const speed = Math.hypot(this.vx, this.vy, this.vz);
    if (this.thrownStunTimer > 0 && this.thrownAge > 0.18 && speed > 4.5) {
      player.triggerMicroStun(0.28);
      this.thrownStunTimer = 0;
    }

    const dist = Math.sqrt(distSq) || 0.001;
    const nx = dx / dist;
    const nz = dz / dist;
    const overlap = minDist - dist;

    // Push the prop firmly forward instead of letting the player step onto it
    this.x += nx * overlap;
    this.z += nz * overlap;

    const playerSpeed = Math.hypot(player.vx, player.vz);
    const pushMag = Math.max(2.4, playerSpeed * 1.45);
    const dirX = playerSpeed > 0.4 ? nx * 0.55 + (player.vx / playerSpeed) * 0.45 : nx;
    const dirZ = playerSpeed > 0.4 ? nz * 0.55 + (player.vz / playerSpeed) * 0.45 : nz;
    const dLen = Math.hypot(dirX, dirZ) || 1;

    this.vx = (dirX / dLen) * pushMag;
    this.vz = (dirZ / dLen) * pushMag;
  }

  private resolvePlayerSolidBarrier(player: FirstPersonController): void {
    if (player.noclip) return;

    const pRadius = FirstPersonController.RADIUS;
    const pHeight = player.crouching
      ? FirstPersonController.CROUCH_HEIGHT
      : FirstPersonController.STAND_HEIGHT;
    const segBottom = player.y + pRadius;
    const segTop = player.y + pHeight - pRadius;
    const clampedY = Math.max(segBottom, Math.min(segTop, this.y));

    const dx = player.x - this.x;
    const dy = clampedY - this.y;
    const dz = player.z - this.z;
    const minDist = pRadius + this.radius + 0.01;
    const distSq = dx * dx + dy * dy + dz * dz;
    if (distSq >= minDist * minDist) return;

    const dist = Math.sqrt(distSq) || 0.001;
    const nx = dx / dist;
    const ny = dy / dist;
    const nz = dz / dist;
    const overlap = minDist - dist;

    if (ny > 0.52) {
      // Jumping/stepping onto top hemisphere gently lifts player instead of sideways teleport
      player.y += ny * overlap;
      if (player.vy < 0) {
        player.vy = 0;
      }
      player.grounded = true;
      return;
    }

    const clampedOverlap = Math.min(overlap, 0.22);
    player.x += nx * clampedOverlap;
    player.z += nz * clampedOverlap;
    const vn = player.vx * nx + player.vz * nz;
    if (vn < 0) {
      player.vx -= vn * nx;
      player.vz -= vn * nz;
    }
  }

  public getAttachmentParent(): THREE.Group {
    return this.meshPivot;
  }

  public applyProjectileImpact(impulseDir: THREE.Vector3, strength: number): void {
    if (this.state !== 'ground') return;
    const massScale = THREE.MathUtils.clamp(0.2 / Math.max(0.08, this.radius), 0.45, 1.45);
    const kick = strength * massScale;
    this.vx += impulseDir.x * kick;
    this.vy += Math.max(0.85, impulseDir.y * kick * 0.65 + 1.35 * massScale);
    this.vz += impulseDir.z * kick;
    this.grounded = false;
  }

  public applyVortexPull(ax: number, ay: number, az: number, dt: number): void {
    if (this.state !== 'ground') return;
    const massScale = THREE.MathUtils.clamp(0.24 / Math.max(0.08, this.radius), 0.4, 1.35);
    this.vx += ax * massScale * dt;
    this.vy += ay * massScale * dt;
    this.vz += az * massScale * dt;
    this.grounded = false;
  }

  public addAttachedDecal(
    mesh: THREE.Mesh,
    geometry: THREE.BufferGeometry,
    material: THREE.MeshStandardMaterial,
  ): void {
    const MAX_PROP_DECALS = 28;
    while (this.attachedDecals.length >= MAX_PROP_DECALS) {
      const oldest = this.attachedDecals.shift();
      if (oldest) {
        oldest.mesh.removeFromParent();
        oldest.geometry.dispose();
        oldest.material.dispose();
      }
    }
    this.attachedDecals.push({ mesh, geometry, material });
  }

  public clearAttachedDecals(): void {
    for (const d of this.attachedDecals) {
      d.mesh.removeFromParent();
      d.geometry.dispose();
      d.material.dispose();
    }
    this.attachedDecals = [];
  }

  private applyWorldTransform(): void {
    this.root.position.set(this.x, this.y, this.z);
    this.root.rotation.set(0, 0, 0);
    this.meshPivot.quaternion.copy(this.rollQuat);
  }

  public dispose(): void {
    this.clearAttachedDecals();
    this.root.removeFromParent();
    for (const d of this.disposables) {
      d.dispose();
    }
  }
}

function getRdmEntriesForMap(mapId?: MapId): [string, string][] {
  return Object.entries(rdmGlbModules)
    .filter(([path]) => !(mapId === 'basketball' && /toy_paper_globe/i.test(path)))
    .sort(([a], [b]) => a.localeCompare(b));
}

export function getRandomPropDescriptors(mapId?: MapId): { id: string; label: string }[] {
  const entries = getRdmEntriesForMap(mapId);
  return entries.map(([path], index) => ({
    id: `rdm_${index}`,
    label: inferPropMeta(path).label,
  }));
}

export function prefetchRandomPropAssets(mapId?: MapId): Promise<unknown>[] {
  return getRdmEntriesForMap(mapId).map(([, url]) => fetchCachedAssetBytes(url));
}

export class RandomPropManager {
  public props: RandomProp[] = [];
  public targetedProp: RandomProp | null = null;
  public heldProp: RandomProp | null = null;

  private constructor() {}

  public static async loadAll(
    scene: THREE.Scene,
    map: LoadedMap,
    avoidSpots: THREE.Vector3[],
    maxAnisotropy: number,
    isSoftwareGl: boolean,
    pools?: RoomSpawnPools,
    onPropProgress?: (id: string, label: string, phase: 'start' | 'done', fromCache?: boolean) => void,
    tableBudget?: DiningRoomTableBudget,
    rng: () => number = Math.random,
  ): Promise<RandomPropManager> {
    const mgr = new RandomPropManager();
    const entries = getRdmEntriesForMap(map.mapId);
    if (entries.length === 0) return mgr;

    const metas = entries.map(([path]) => inferPropMeta(path));
    const activePools = pools ?? scanRoomSpawnPools(map, rng);
    const spots = RandomPropManager.pickSpotsForMetas(map, activePools, avoidSpots, metas, tableBudget, rng);

    const loadedProps = await Promise.all(
      entries.map(async ([, url], i) => {
        const meta = metas[i];
        const id = `rdm_${i}`;
        onPropProgress?.(id, meta.label, 'start');
        const spot = spots[i] ?? map.spawnPoint.clone();
        const prop = await RandomProp.load(
          id,
          url,
          meta,
          scene,
          spot,
          maxAnisotropy,
          isSoftwareGl,
        );
        onPropProgress?.(id, meta.label, 'done', prop.loadedFromCache);
        return prop;
      }),
    );

    mgr.props.push(...loadedProps);
    return mgr;
  }

  private static pickSpotsForMetas(
    map: LoadedMap,
    pools: RoomSpawnPools,
    avoidSpots: THREE.Vector3[],
    metas: { targetSize: number }[],
    tableBudget?: DiningRoomTableBudget,
    rng: () => number = Math.random,
  ): THREE.Vector3[] {
    const sp = map.spawnPoint;
    const found: THREE.Vector3[] = [];

    for (let i = 0; i < metas.length; i++) {
      const isLarge = metas[i].targetSize >= 0.45;
      const fallback = new THREE.Vector3(
        sp.x + (rng() - 0.5) * 3.0,
        sp.y,
        sp.z - 1.4 + (rng() - 0.5) * 1.6,
      );
      found.push(
        pickRoomItemSpot(pools, map, avoidSpots, {
          minSeparation: isLarge ? 1.15 : 0.8,
          fallback,
          tableBudget,
          allowTable: !isLarge,
          rng,
        }),
      );
    }

    return found;
  }

  public findBestCursorTarget(
    camera: THREE.Camera,
    map: LoadedMap,
  ): { prop: RandomProp; score: number } | null {
    let bestProp: RandomProp | null = null;
    let bestScore = Infinity;

    for (const p of this.props) {
      const score = p.raycastCursor(camera, map);
      if (score !== null && score < bestScore) {
        bestScore = score;
        bestProp = p;
      }
    }

    return bestProp ? { prop: bestProp, score: bestScore } : null;
  }

  public setTargetedProp(target: RandomProp | null): RandomProp | null {
    for (const p of this.props) {
      p.setCursorTargeted(p === target);
    }
    this.targetedProp = target;
    return target;
  }

  public updateCursorTarget(camera: THREE.Camera, map: LoadedMap, handsFree: boolean): RandomProp | null {
    if (!handsFree) {
      return this.setTargetedProp(null);
    }
    const best = this.findBestCursorTarget(camera, map);
    return this.setTargetedProp(best?.prop ?? null);
  }

  public pickupTargeted(camera: THREE.Camera): RandomProp | null {
    if (this.heldProp || !this.targetedProp) return null;
    const p = this.targetedProp;
    p.pickup(camera);
    this.heldProp = p;
    this.targetedProp = null;
    return p;
  }

  public dropHeld(
    scene: THREE.Scene,
    camera: THREE.Camera,
    player: FirstPersonController,
    yaw: number,
    pitch: number,
    map?: LoadedMap,
  ): boolean {
    if (!this.heldProp) return false;
    this.heldProp.drop(scene, camera, player, yaw, pitch, map);
    this.heldProp = null;
    return true;
  }

  public throwHeld(
    scene: THREE.Scene,
    camera: THREE.Camera,
    player: FirstPersonController,
    yaw: number,
    pitch: number,
    map?: LoadedMap,
  ): boolean {
    if (!this.heldProp) return false;
    this.heldProp.throwProp(scene, camera, player, yaw, pitch, map);
    this.heldProp = null;
    return true;
  }

  public stashHeld(): void {
    this.heldProp?.stash();
  }

  public unstashHeld(camera: THREE.Camera): boolean {
    if (!this.heldProp) return false;
    this.heldProp.unstash(camera);
    return true;
  }

  public setHeldScale(scale: number): boolean {
    if (!this.heldProp) return false;
    this.heldProp.setScaleMultiplier(scale);
    return true;
  }

  public raycastProjectile(
    origin: THREE.Vector3,
    direction: THREE.Vector3,
    maxDistance: number,
  ): PropProjectileHit | null {
    _projRaycaster.set(origin, direction);
    _projRaycaster.near = 0;
    _projRaycaster.far = maxDistance;
    _ray.set(origin, direction);

    let bestHit: PropProjectileHit | null = null;
    let bestDist = Infinity;

    for (const p of this.props) {
      if (p.state !== 'ground') continue;
      _projCenter.set(p.x, p.y, p.z);
      const broadR = p.radius * 1.35 + 0.08;
      if (_ray.distanceSqToPoint(_projCenter) > broadR * broadR) continue;
      const centerDist = origin.distanceTo(_projCenter);
      if (centerDist - broadR > maxDistance) continue;

      p.root.updateMatrixWorld(true);
      const hits = _projRaycaster.intersectObject(p.getAttachmentParent(), true);
      if (hits.length === 0) continue;

      const hit = hits[0];
      if (hit.distance < bestDist && (hit.object as THREE.Mesh).isMesh) {
        bestDist = hit.distance;
        if (hit.face) {
          _projNormal.copy(hit.face.normal).transformDirection(hit.object.matrixWorld).normalize();
          if (_projNormal.dot(direction) > 0) {
            _projNormal.negate();
          }
        } else {
          _projNormal.copy(direction).negate();
        }
        bestHit = {
          prop: p,
          distance: hit.distance,
          point: hit.point.clone(),
          normal: _projNormal.clone(),
          hitMesh: hit.object as THREE.Mesh,
        };
      }
    }

    return bestHit;
  }

  public clearAllDecals(): void {
    for (const p of this.props) {
      p.clearAttachedDecals();
    }
  }

  public update(
    dt: number,
    player: FirstPersonController,
    map: LoadedMap,
    walkCycle: number,
    isMoving: boolean,
  ): void {
    for (const p of this.props) {
      p.update(dt, player, map, walkCycle, isMoving);
    }
  }

  public resetAll(
    scene: THREE.Scene,
    map?: LoadedMap,
    pools?: RoomSpawnPools,
    avoidSpots?: THREE.Vector3[],
    tableBudget?: DiningRoomTableBudget,
    rng: () => number = Math.random,
  ): void {
    this.heldProp = null;
    this.targetedProp = null;
    if (map && pools && avoidSpots) {
      const spots = RandomPropManager.pickSpotsForMetas(
        map,
        pools,
        avoidSpots,
        this.props.map((p) => ({ targetSize: p.baseTargetSize })),
        tableBudget,
        rng,
      );
      for (let i = 0; i < this.props.length; i++) {
        this.props[i].setSpawnSpot(spots[i]);
      }
    }
    for (const p of this.props) {
      p.clearAttachedDecals();
      p.resetToGround(scene);
    }
  }

  public dispose(): void {
    for (const p of this.props) {
      p.dispose();
    }
    this.props = [];
    this.heldProp = null;
    this.targetedProp = null;
  }
}
