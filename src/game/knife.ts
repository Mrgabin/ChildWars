import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { HeldPose } from './types';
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

export class KnifeProp {
  public readonly kind = 'knife' as const;
  public readonly label = 'Couteau';

  public root = new THREE.Group();
  private meshPivot = new THREE.Group();
  private equipped = false;

  private heldPose: HeldPose = { ...DEFAULT_KNIFE_HELD_POSE };
  private currentPose: HeldPose = { ...DEFAULT_KNIFE_HELD_POSE };
  private slashTimer = 0;
  private slashCooldown = 0;

  private static readonly SLASH_DURATION = 0.28;
  private static readonly SLASH_COOLDOWN = 0.34;
  private disposables: { dispose: () => void }[] = [];

  private constructor() {
    this.root.add(this.meshPivot);
  }

  public static async load(maxAnisotropy: number, isSoftwareGl: boolean): Promise<KnifeProp> {
    const knife = new KnifeProp();
    const loader = new GLTFLoader();
    const gltf = await loader.loadAsync(cutUrl);
    const raw = gltf.scene;

    const sourceMeshes: THREE.Mesh[] = [];
    raw.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        const mesh = child as THREE.Mesh;
        sourceMeshes.push(mesh);
        mesh.castShadow = !isSoftwareGl;
        mesh.receiveShadow = true;
        mesh.raycast = () => {};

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

    knife.disposables.push({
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

    return knife;
  }

  public isEquipped(): boolean {
    return this.equipped;
  }

  public equip(camera: THREE.Camera): void {
    if (this.equipped) return;
    this.equipped = true;
    this.slashTimer = 0;
    this.currentPose = {
      ...this.heldPose,
      posY: this.heldPose.posY - 0.14,
      rotX: this.heldPose.rotX + 20,
    };
    this.root.removeFromParent();
    camera.add(this.root);
    this.applyTransform(0, 0);
  }

  public holster(): void {
    if (!this.equipped) return;
    this.equipped = false;
    this.slashTimer = 0;
    this.root.removeFromParent();
  }

  public setHeldPose(pose: HeldPose): void {
    this.heldPose = { ...pose };
    if (this.equipped) {
      this.currentPose = { ...pose };
      this.applyTransform(0, 0);
    }
  }

  public getHeldPose(): HeldPose {
    return { ...this.heldPose };
  }

  public trySlash(): boolean {
    if (!this.equipped || this.slashCooldown > 0) return false;
    this.slashTimer = KnifeProp.SLASH_DURATION;
    this.slashCooldown = KnifeProp.SLASH_COOLDOWN;
    return true;
  }

  private applyTransform(bobX: number, bobY: number): void {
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

  public update(dt: number, walkCycle: number, isMoving: boolean): void {
    if (!this.equipped) return;
    if (this.slashCooldown > 0) {
      this.slashCooldown = Math.max(0, this.slashCooldown - dt);
    }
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
    this.applyTransform(bobX, bobY);
  }

  public dispose(): void {
    this.holster();
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables = [];
  }
}
