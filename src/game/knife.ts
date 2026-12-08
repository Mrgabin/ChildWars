import * as THREE from 'three';
import { loadCachedGltf } from './assetCache';
import { FirstPersonController } from './physics';
import { evaluateCursorPickup } from './pickup';
import type { HeldPose } from './types';
import type { LoadedMap } from './world';
import cutUrl from './Objet/utiliter/cut.glb?url';

export const DEFAULT_KNIFE_HELD_POSE: HeldPose = {
  posX: 0.29,
  posY: -0.14,
  posZ: -0.56,
  rotX: -18,
  rotY: -69,
  rotZ: -38,
  scale: 1.2,
};

export type KnifeState = 'held' | 'stashed' | 'ground';

const _raycaster = new THREE.Raycaster();
const _centerNdc = new THREE.Vector2(0, 0);
const _capsuleSeg = new THREE.Line3();
const _capsuleBox = new THREE.Box3();
const _triPoint = new THREE.Vector3();
const _segPoint = new THREE.Vector3();
const _delta = new THREE.Vector3();
const _normal = new THREE.Vector3();
const _triNormal = new THREE.Vector3();

export class KnifeProp {
  public readonly kind = 'knife' as const;
  public readonly label = 'Couteau';
  public readonly promptLabel = 'le couteau';

  public root = new THREE.Group();
  private meshPivot = new THREE.Group();
  public state: KnifeState = 'stashed';

  public x = 0;
  public y = 0;
  public z = 0;
  private vx = 0;
  private vy = 0;
  private vz = 0;
  private yaw = 0;
  private angVel = 0;
  private grounded = false;
  public cursorTargeted = false;
  public loadedFromCache = false;

  private heldPose: HeldPose = { ...DEFAULT_KNIFE_HELD_POSE };
  private currentPose: HeldPose = { ...DEFAULT_KNIFE_HELD_POSE };
  private slashTimer = 0;
  private slashCooldown = 0;
  private outlineMeshes: THREE.Mesh[] = [];

  private static readonly SLASH_DURATION = 0.24;
  private static readonly SLASH_COOLDOWN = 0.26;
  private static readonly PICKUP_RANGE = 2.8;
  private static readonly COLLIDER_RADIUS = 0.06;
  private static readonly GRAVITY = -19;
  private disposables: { dispose: () => void }[] = [];

  private constructor() {
    this.root.add(this.meshPivot);
  }

  public static async load(maxAnisotropy: number, isSoftwareGl: boolean): Promise<KnifeProp> {
    const knife = new KnifeProp();
    const { gltf, fromCache } = await loadCachedGltf(cutUrl);
    knife.loadedFromCache = fromCache;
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
    const scale = 0.36 / maxDim;

    raw.scale.setScalar(scale);
    raw.position.set(-center.x * scale, -center.y * scale, -center.z * scale);

    knife.meshPivot.add(raw);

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
      knife.outlineMeshes.push(outlineMesh);
    }

    knife.disposables.push({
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

    return knife;
  }

  public isEquipped(): boolean {
    return this.state === 'held';
  }

  public isOwned(): boolean {
    return this.state === 'held' || this.state === 'stashed';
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
      maxRange: KnifeProp.PICKUP_RANGE,
      approxRadius: 0.18,
    });
  }

  public canPickup(): boolean {
    return this.state === 'ground' && this.cursorTargeted;
  }

  public equip(camera: THREE.Camera): void {
    if (this.state === 'held') return;
    this.state = 'held';
    this.setCursorTargeted(false);
    this.slashTimer = 0;
    this.vx = 0;
    this.vy = 0;
    this.vz = 0;
    this.angVel = 0;
    this.currentPose = {
      ...this.heldPose,
      posY: this.heldPose.posY - 0.14,
      rotX: this.heldPose.rotX + 20,
    };
    this.root.removeFromParent();
    camera.add(this.root);
    this.root.visible = true;
    this.applyHeldTransform(0, 0);
  }

  public pickup(camera: THREE.Camera): void {
    if (this.state !== 'ground') return;
    this.equip(camera);
  }

  public holster(): void {
    if (this.state === 'ground') return;
    this.state = 'stashed';
    this.slashTimer = 0;
    this.root.visible = false;
    this.root.removeFromParent();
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
    this.slashTimer = 0;
    this.setCursorTargeted(false);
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
    this.angVel = (Math.random() - 0.5) * 2.4;
    this.grounded = false;

    this.root.removeFromParent();
    scene.add(this.root);
    this.root.visible = true;
    this.applyGroundTransform();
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

  public trySlash(): boolean {
    if (this.state !== 'held' || this.slashCooldown > 0) return false;
    this.slashTimer = KnifeProp.SLASH_DURATION;
    this.slashCooldown = KnifeProp.SLASH_COOLDOWN;
    return true;
  }

  private applyHeldTransform(bobX: number, bobY: number): void {
    const p = this.currentPose;
    const progress =
      this.slashTimer > 0 ? 1 - this.slashTimer / KnifeProp.SLASH_DURATION : 0;
    const swing = this.slashTimer > 0 ? Math.sin(progress * Math.PI) : 0;
    const snap = this.slashTimer > 0 ? Math.sin(Math.min(1, progress * 1.4) * Math.PI) : 0;

    const swingX = swing * -0.18;
    const swingY = swing * -0.04;
    const swingZ = snap * -0.16;
    const swingRotX = swing * 32;
    const swingRotY = swing * 48;
    const swingRotZ = swing * 38;

    this.root.position.set(
      p.posX + bobX + swingX,
      p.posY + bobY + swingY,
      p.posZ + swingZ,
    );
    this.root.rotation.set(0, 0, 0);
    this.meshPivot.rotation.set(
      THREE.MathUtils.degToRad(p.rotX + swingRotX),
      THREE.MathUtils.degToRad(p.rotY + swingRotY),
      THREE.MathUtils.degToRad(p.rotZ + swingRotZ),
      'YXZ',
    );
    this.meshPivot.scale.setScalar(p.scale);
  }

  private applyGroundTransform(): void {
    this.root.position.set(this.x, this.y, this.z);
    this.root.rotation.set(0, this.yaw, 0);
    this.meshPivot.rotation.set(0, 0, Math.PI / 2);
  }

  public update(
    dt: number,
    player: FirstPersonController,
    map: LoadedMap | null,
    walkCycle: number,
    isMoving: boolean,
  ): void {
    if (this.slashCooldown > 0) {
      this.slashCooldown = Math.max(0, this.slashCooldown - dt);
    }

    if (this.state === 'stashed') return;

    if (this.state === 'held') {
      if (this.slashTimer > 0) {
        this.slashTimer = Math.max(0, this.slashTimer - dt);
      }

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
      return;
    }

    if (!map) return;

    // Ground state: gentle underfoot nudge + BVH gravity/bounce physics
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

    const subSteps = Math.min(3, Math.max(1, Math.ceil(dt / (1 / 90))));
    const subDt = dt / subSteps;

    for (let s = 0; s < subSteps; s++) {
      this.vy += KnifeProp.GRAVITY * subDt;
      this.x += this.vx * subDt;
      this.y += this.vy * subDt;
      this.z += this.vz * subDt;

      const pad = 0.25;
      this.x = Math.max(map.bounds.min.x + pad, Math.min(map.bounds.max.x - pad, this.x));
      this.z = Math.max(map.bounds.min.z + pad, Math.min(map.bounds.max.z - pad, this.z));

      const r = KnifeProp.COLLIDER_RADIUS;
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
      this.x = map.spawnPoint.x;
      this.y = map.spawnPoint.y + 0.2;
      this.z = map.spawnPoint.z;
      this.vx = 0;
      this.vy = 0;
      this.vz = 0;
    }

    this.applyGroundTransform();
  }

  public dispose(): void {
    this.holster();
    this.root.removeFromParent();
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables = [];
  }
}
