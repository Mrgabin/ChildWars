import * as THREE from 'three';
import { loadCachedGltf } from './assetCache';
import { evaluateCursorPickup } from './pickup';
import { scanRoomSpawnPools, shuffleInPlace, type RoomSpawnPools } from './spawn';
import type { HeldPose } from './types';
import type { LoadedMap } from './world';

export const DEFAULT_SHEEP_MODEL_POSE: HeldPose = {
  posX: 0,
  posY: -0.12,
  posZ: -0.49,
  rotX: 0,
  rotY: -180,
  rotZ: 0,
  scale: 2.23,
};

const sheepGlbModules = import.meta.glob('./Objet/utiliter/*sheep*.{glb,GLB}', {
  eager: true,
  query: '?url',
  import: 'default',
}) as Record<string, string>;

export type SheepSlotMode = 'hidden' | 'ground' | 'ridden';

export interface SheepSlotState {
  slot: 0 | 1;
  mode: SheepSlotMode;
  ownerId: string | null;
  x: number;
  y: number;
  z: number;
  yaw: number;
}

export interface SheepBatchEntry {
  slot: 0 | 1;
  x: number;
  y: number;
  z: number;
  yaw: number;
}

export interface SheepPrototype {
  templateScene: THREE.Group | null;
  outlineMat: THREE.ShaderMaterial;
  fromCache: boolean;
  isProcedural: boolean;
}

export interface SheepVisualRig {
  root: THREE.Group;
  bodyPivot: THREE.Group;
  setCursorTargeted: (active: boolean) => void;
  setModelPose: (pose: HeldPose) => void;
  updateAnimation: (
    dt: number,
    horizSpeed: number,
    grounded: boolean,
    isRiding: boolean,
  ) => void;
  dispose: () => void;
}

const _ray = new THREE.Ray();
const _down = new THREE.Vector3(0, -1, 0);
const _up = new THREE.Vector3(0, 1, 0);

const SHEEP_TARGET_LENGTH = 1.12;
const SHEEP_PICKUP_RANGE = 3.0;

const cachedSheepProtoPromises = new Map<string, Promise<SheepPrototype>>();

function createSheepOutlineMaterial(offset: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uOffset: { value: offset },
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
}

function buildProceduralLowPolySheep(
  outlineMat: THREE.ShaderMaterial,
  isSoftwareGl: boolean,
): {
  root: THREE.Group;
  bodyPivot: THREE.Group;
  legs: { fl: THREE.Group; fr: THREE.Group; bl: THREE.Group; br: THREE.Group };
  outlineMeshes: THREE.Mesh[];
  disposables: { dispose: () => void }[];
} {
  const root = new THREE.Group();
  const bodyPivot = new THREE.Group();
  root.add(bodyPivot);

  const outlineMeshes: THREE.Mesh[] = [];
  const disposables: { dispose: () => void }[] = [];

  const woolMat = new THREE.MeshStandardMaterial({
    color: 0xf4efe2,
    roughness: 0.92,
    metalness: 0.02,
    flatShading: true,
  });
  const darkMat = new THREE.MeshStandardMaterial({
    color: 0x262930,
    roughness: 0.82,
    metalness: 0.05,
    flatShading: true,
  });
  const muzzleMat = new THREE.MeshStandardMaterial({
    color: 0x3b3f4a,
    roughness: 0.78,
    metalness: 0.04,
    flatShading: true,
  });
  const eyeMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.35,
  });
  const pupilMat = new THREE.MeshStandardMaterial({
    color: 0x0f172a,
    roughness: 0.25,
  });
  const collarMat = new THREE.MeshStandardMaterial({
    color: 0xe11d48,
    roughness: 0.6,
  });
  disposables.push(woolMat, darkMat, muzzleMat, eyeMat, pupilMat, collarMat);

  const addPart = (
    parent: THREE.Object3D,
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    pos: [number, number, number],
    rot?: [number, number, number],
    scale?: [number, number, number],
    withOutline = true,
  ): THREE.Mesh => {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(...pos);
    if (rot) mesh.rotation.set(...rot);
    if (scale) mesh.scale.set(...scale);
    mesh.castShadow = !isSoftwareGl;
    mesh.receiveShadow = true;
    parent.add(mesh);
    disposables.push(geo);

    if (withOutline) {
      if (!geo.attributes.normal) {
        geo.computeVertexNormals();
      }
      const ol = new THREE.Mesh(geo, outlineMat);
      ol.visible = false;
      ol.castShadow = false;
      ol.receiveShadow = false;
      ol.raycast = () => {};
      mesh.add(ol);
      outlineMeshes.push(ol);
    }
    return mesh;
  };

  // Fluffy wool torso (aligned so head points toward -Z like player model)
  addPart(bodyPivot, new THREE.IcosahedronGeometry(0.32, 1), woolMat, [0, 0.44, 0.03], [0, 0, 0], [0.92, 0.82, 1.38]);
  addPart(bodyPivot, new THREE.IcosahedronGeometry(0.22, 1), woolMat, [0, 0.56, -0.14], [0, 0.4, 0], [1.05, 0.8, 1.0]);
  addPart(bodyPivot, new THREE.IcosahedronGeometry(0.22, 1), woolMat, [0, 0.54, 0.19], [0.2, 0.1, 0], [1.02, 0.82, 0.96]);
  addPart(bodyPivot, new THREE.IcosahedronGeometry(0.18, 1), woolMat, [-0.18, 0.46, 0.02], [0, 0, 0.2], [0.85, 0.85, 1.25]);
  addPart(bodyPivot, new THREE.IcosahedronGeometry(0.18, 1), woolMat, [0.18, 0.46, 0.02], [0, 0, -0.2], [0.85, 0.85, 1.25]);

  // Fluffy tail at +Z
  addPart(bodyPivot, new THREE.IcosahedronGeometry(0.10, 0), woolMat, [0, 0.44, 0.48], [0.35, 0, 0], [0.9, 0.9, 1.15]);

  // Collar + small bell accent
  addPart(bodyPivot, new THREE.CylinderGeometry(0.155, 0.175, 0.06, 10), collarMat, [0, 0.49, -0.34], [Math.PI * 0.42, 0, 0], [1, 1, 1], false);

  // Head group at -Z
  const headPivot = new THREE.Group();
  headPivot.position.set(0, 0.55, -0.44);
  bodyPivot.add(headPivot);

  addPart(headPivot, new THREE.BoxGeometry(0.24, 0.23, 0.30), darkMat, [0, 0.02, -0.04]);
  addPart(headPivot, new THREE.BoxGeometry(0.18, 0.14, 0.13), muzzleMat, [0, -0.04, -0.20]);
  // Wool crown puff on top of head
  addPart(headPivot, new THREE.IcosahedronGeometry(0.13, 1), woolMat, [0, 0.14, 0.01], [0, 0, 0], [1.15, 0.72, 1.05]);
  // Floppy ears
  addPart(headPivot, new THREE.BoxGeometry(0.12, 0.06, 0.09), darkMat, [-0.16, 0.04, 0.02], [0.15, 0.2, 0.42]);
  addPart(headPivot, new THREE.BoxGeometry(0.12, 0.06, 0.09), darkMat, [0.16, 0.04, 0.02], [0.15, -0.2, -0.42]);
  // Cute stuffed-toy button eyes
  addPart(headPivot, new THREE.BoxGeometry(0.05, 0.055, 0.03), eyeMat, [-0.085, 0.055, -0.18], undefined, undefined, false);
  addPart(headPivot, new THREE.BoxGeometry(0.05, 0.055, 0.03), eyeMat, [0.085, 0.055, -0.18], undefined, undefined, false);
  addPart(headPivot, new THREE.BoxGeometry(0.026, 0.03, 0.02), pupilMat, [-0.085, 0.052, -0.193], undefined, undefined, false);
  addPart(headPivot, new THREE.BoxGeometry(0.026, 0.03, 0.02), pupilMat, [0.085, 0.052, -0.193], undefined, undefined, false);

  const makeLeg = (px: number, pz: number): THREE.Group => {
    const legPivot = new THREE.Group();
    legPivot.position.set(px, 0.26, pz);
    addPart(legPivot, new THREE.BoxGeometry(0.095, 0.26, 0.095), darkMat, [0, -0.13, 0]);
    bodyPivot.add(legPivot);
    return legPivot;
  };

  const legs = {
    fl: makeLeg(-0.15, -0.24),
    fr: makeLeg(0.15, -0.24),
    bl: makeLeg(-0.15, 0.25),
    br: makeLeg(0.15, 0.25),
  };

  return { root, bodyPivot, legs, outlineMeshes, disposables };
}

export function loadSheepPrototype(
  maxAnisotropy: number,
  isSoftwareGl: boolean,
): Promise<SheepPrototype> {
  const key = `${Math.min(4, maxAnisotropy)}:${isSoftwareGl ? 1 : 0}`;
  const existing = cachedSheepProtoPromises.get(key);
  if (existing) return existing;

  const entries = Object.entries(sheepGlbModules).sort(([a], [b]) => a.localeCompare(b));
  const promise = (async (): Promise<SheepPrototype> => {
    if (entries.length === 0) {
      const outlineMat = createSheepOutlineMaterial(0.012);
      return {
        templateScene: null,
        outlineMat,
        fromCache: true,
        isProcedural: true,
      };
    }

    const [, url] = entries[0];
    const { gltf, fromCache } = await loadCachedGltf(url);
    const raw = gltf.scene;

    const nonMesh: THREE.Object3D[] = [];
    raw.traverse((child) => {
      if ((child as THREE.Light).isLight || (child as THREE.Camera).isCamera) {
        nonMesh.push(child);
        return;
      }
      if ((child as THREE.Mesh).isMesh) {
        const mesh = child as THREE.Mesh;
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
        if (!mesh.geometry.attributes.normal) {
          mesh.geometry.computeVertexNormals();
        }
      }
    });
    for (const obj of nonMesh) obj.removeFromParent();

    raw.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(raw);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const maxHoriz = Math.max(size.x, size.z, 0.001);
    const scale = SHEEP_TARGET_LENGTH / maxHoriz;

    const wrapper = new THREE.Group();
    raw.scale.setScalar(scale);
    // Align longest horizontal dimension along Z (facing -Z)
    if (size.x > size.z * 1.15) {
      raw.rotation.y = Math.PI / 2;
      raw.updateMatrixWorld(true);
      const rotBox = new THREE.Box3().setFromObject(raw);
      const rotCenter = rotBox.getCenter(new THREE.Vector3());
      raw.position.set(-rotCenter.x, -rotBox.min.y, -rotCenter.z);
    } else {
      raw.position.set(-center.x * scale, -box.min.y * scale, -center.z * scale);
    }
    wrapper.add(raw);

    const outlineMat = createSheepOutlineMaterial(0.011 / scale);
    return {
      templateScene: wrapper,
      outlineMat,
      fromCache,
      isProcedural: false,
    };
  })().catch((err) => {
    cachedSheepProtoPromises.delete(key);
    throw err;
  });

  cachedSheepProtoPromises.set(key, promise);
  return promise;
}

export function createSheepVisualRig(
  proto: SheepPrototype,
  isSoftwareGl: boolean,
): SheepVisualRig {
  const root = new THREE.Group();
  let bodyPivot = new THREE.Group();
  let legs: { fl: THREE.Group; fr: THREE.Group; bl: THREE.Group; br: THREE.Group } | null = null;
  const outlineMeshes: THREE.Mesh[] = [];
  const disposables: { dispose: () => void }[] = [];

  const modelTransformGroup = new THREE.Group();

  if (proto.templateScene) {
    const cloned = proto.templateScene.clone(true);
    const meshes: THREE.Mesh[] = [];
    cloned.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        meshes.push(child as THREE.Mesh);
      }
    });
    for (const mesh of meshes) {
      mesh.castShadow = !isSoftwareGl;
      mesh.receiveShadow = true;
      const ol = new THREE.Mesh(mesh.geometry, proto.outlineMat);
      ol.visible = false;
      ol.castShadow = false;
      ol.receiveShadow = false;
      ol.raycast = () => {};
      mesh.add(ol);
      outlineMeshes.push(ol);
    }
    modelTransformGroup.add(cloned);
    bodyPivot.add(modelTransformGroup);
    root.add(bodyPivot);
  } else {
    const built = buildProceduralLowPolySheep(proto.outlineMat, isSoftwareGl);
    modelTransformGroup.add(built.bodyPivot);
    bodyPivot.add(modelTransformGroup);
    root.add(bodyPivot);
    legs = built.legs;
    outlineMeshes.push(...built.outlineMeshes);
    disposables.push(...built.disposables);
  }

  let gallopPhase = Math.random() * Math.PI * 2;
  let idleTime = Math.random() * Math.PI * 2;
  let speedBlend = 0;

  const setCursorTargeted = (active: boolean) => {
    for (const ol of outlineMeshes) {
      ol.visible = active;
    }
  };

  const setModelPose = (pose: HeldPose) => {
    modelTransformGroup.position.set(pose.posX, pose.posY, pose.posZ);
    modelTransformGroup.rotation.set(
      THREE.MathUtils.degToRad(pose.rotX),
      THREE.MathUtils.degToRad(pose.rotY),
      THREE.MathUtils.degToRad(pose.rotZ),
      'YXZ',
    );
    modelTransformGroup.scale.setScalar(pose.scale);
  };
  setModelPose(DEFAULT_SHEEP_MODEL_POSE);

  const updateAnimation = (
    dt: number,
    horizSpeed: number,
    grounded: boolean,
    isRiding: boolean,
  ) => {
    idleTime += dt * 2.2;
    const movingRatio = isRiding ? Math.min(1, horizSpeed / 4.2) : 0;
    speedBlend = THREE.MathUtils.damp(speedBlend, movingRatio, 12, dt);

    if (isRiding && (horizSpeed > 0.25 || !grounded)) {
      gallopPhase += dt * (grounded ? 15.5 + horizSpeed * 1.15 : 8.5);
    }

    if (isRiding) {
      const gallopBounce = grounded
        ? Math.abs(Math.sin(gallopPhase)) * 0.085 * speedBlend
        : 0.04;
      const gallopPitch = grounded
        ? Math.cos(gallopPhase) * 0.14 * speedBlend
        : 0.16;
      bodyPivot.position.y = gallopBounce;
      bodyPivot.rotation.x = gallopPitch;
      bodyPivot.rotation.z = Math.sin(gallopPhase * 0.5) * 0.045 * speedBlend;

      if (legs) {
        const legSwing = (grounded ? 0.92 : 0.58) * (0.35 + 0.65 * speedBlend);
        const frontWave = Math.sin(gallopPhase);
        const backWave = Math.sin(gallopPhase - 1.15);
        legs.fl.rotation.x = frontWave * legSwing;
        legs.fr.rotation.x = Math.sin(gallopPhase + 0.35) * legSwing;
        legs.bl.rotation.x = -backWave * legSwing;
        legs.br.rotation.x = -Math.sin(gallopPhase - 0.8) * legSwing;
      }
    } else {
      bodyPivot.position.y = Math.sin(idleTime) * 0.012;
      bodyPivot.rotation.x = Math.sin(idleTime * 0.7) * 0.025;
      bodyPivot.rotation.z = 0;
      if (legs) {
        legs.fl.rotation.x = 0;
        legs.fr.rotation.x = 0;
        legs.bl.rotation.x = 0;
        legs.br.rotation.x = 0;
      }
    }
  };

  const dispose = () => {
    root.removeFromParent();
    for (const d of disposables) {
      d.dispose();
    }
  };

  return {
    root,
    bodyPivot,
    setCursorTargeted,
    setModelPose,
    updateAnimation,
    dispose,
  };
}

interface InternalSheepSlot {
  slot: 0 | 1;
  mode: SheepSlotMode;
  ownerId: string | null;
  x: number;
  y: number;
  z: number;
  yaw: number;
  vy: number;
  grounded: boolean;
  cursorTargeted: boolean;
  rig: SheepVisualRig;
}

export class SheepManager {
  public readonly loadedFromCache: boolean;
  public readonly enabled: boolean;
  private scene: THREE.Scene;
  private slots: [InternalSheepSlot, InternalSheepSlot];
  private spawnTimer = 8.0;

  private constructor(
    scene: THREE.Scene,
    proto: SheepPrototype,
    isSoftwareGl: boolean,
    enabled: boolean,
  ) {
    this.scene = scene;
    this.loadedFromCache = proto.fromCache;
    this.enabled = enabled;

    const makeSlot = (slot: 0 | 1): InternalSheepSlot => {
      const rig = createSheepVisualRig(proto, isSoftwareGl);
      rig.root.visible = false;
      scene.add(rig.root);
      return {
        slot,
        mode: 'hidden',
        ownerId: null,
        x: 0,
        y: 0,
        z: 0,
        yaw: 0,
        vy: 0,
        grounded: false,
        cursorTargeted: false,
        rig,
      };
    };

    this.slots = [makeSlot(0), makeSlot(1)];
    this.spawnTimer = 6.5 + Math.random() * 5.5;
  }

  public setSheepModelPose(pose: HeldPose): void {
    for (const slot of this.slots) {
      slot.rig.setModelPose(pose);
    }
  }

  public static async create(
    scene: THREE.Scene,
    maxAnisotropy: number,
    isSoftwareGl: boolean,
    enabled: boolean,
  ): Promise<SheepManager | null> {
    if (!enabled) return null;
    const proto = await loadSheepPrototype(maxAnisotropy, isSoftwareGl);
    return new SheepManager(scene, proto, isSoftwareGl, enabled);
  }

  public getSlotStates(): [SheepSlotState, SheepSlotState] {
    return [
      {
        slot: 0,
        mode: this.slots[0].mode,
        ownerId: this.slots[0].ownerId,
        x: this.slots[0].x,
        y: this.slots[0].y,
        z: this.slots[0].z,
        yaw: this.slots[0].yaw,
      },
      {
        slot: 1,
        mode: this.slots[1].mode,
        ownerId: this.slots[1].ownerId,
        x: this.slots[1].x,
        y: this.slots[1].y,
        z: this.slots[1].z,
        yaw: this.slots[1].yaw,
      },
    ];
  }

  public syncFromServerStates(states: SheepSlotState[]): void {
    if (!this.enabled) return;
    for (const s of states) {
      const slot = this.slots[s.slot];
      if (!slot) continue;
      slot.mode = s.mode;
      slot.ownerId = s.ownerId;
      slot.x = s.x;
      slot.y = s.y;
      slot.z = s.z;
      slot.yaw = s.yaw;
      slot.vy = 0;
      slot.grounded = false;
      slot.rig.root.visible = s.mode === 'ground';
      slot.rig.root.position.set(s.x, s.y, s.z);
      slot.rig.root.rotation.y = s.yaw;
      if (s.mode !== 'ground') {
        slot.cursorTargeted = false;
        slot.rig.setCursorTargeted(false);
      }
    }
  }

  public applyBatchSpawn(entries: SheepBatchEntry[]): void {
    if (!this.enabled) return;
    this.hideAllSlots();
    for (const entry of entries) {
      const slot = this.slots[entry.slot];
      if (!slot) continue;
      slot.mode = 'ground';
      slot.ownerId = null;
      slot.x = entry.x;
      slot.y = entry.y;
      slot.z = entry.z;
      slot.yaw = entry.yaw;
      slot.vy = 0;
      slot.grounded = false;
      slot.cursorTargeted = false;
      slot.rig.setCursorTargeted(false);
      slot.rig.root.position.set(entry.x, entry.y, entry.z);
      slot.rig.root.rotation.y = entry.yaw;
      slot.rig.root.visible = true;
    }
  }

  public mountSlot(slotIndex: 0 | 1, ownerId: string): boolean {
    const slot = this.slots[slotIndex];
    if (!slot || slot.mode !== 'ground') return false;
    slot.mode = 'ridden';
    slot.ownerId = ownerId;
    slot.cursorTargeted = false;
    slot.rig.setCursorTargeted(false);
    slot.rig.root.visible = false;
    return true;
  }

  public dismountSlot(
    slotIndex: 0 | 1,
    x: number,
    y: number,
    z: number,
    yaw: number,
    map?: LoadedMap,
  ): { x: number; y: number; z: number; yaw: number } {
    const slot = this.slots[slotIndex];
    let dropY = y;
    if (map) {
      _ray.set(new THREE.Vector3(x, y + 0.6, z), _down);
      const hit = map.bvh.raycastFirst(_ray, THREE.DoubleSide);
      if (hit && Math.abs(hit.point.y - y) < 1.8) {
        dropY = hit.point.y + 0.01;
      }
    }
    slot.mode = 'ground';
    slot.ownerId = null;
    slot.x = x;
    slot.y = dropY;
    slot.z = z;
    slot.yaw = yaw;
    slot.vy = 0;
    slot.grounded = false;
    slot.cursorTargeted = false;
    slot.rig.setCursorTargeted(false);
    slot.rig.root.position.set(x, dropY, z);
    slot.rig.root.rotation.y = yaw;
    slot.rig.root.visible = true;
    return { x, y: dropY, z, yaw };
  }

  public hideAllSlots(): void {
    for (const slot of this.slots) {
      slot.mode = 'hidden';
      slot.ownerId = null;
      slot.cursorTargeted = false;
      slot.rig.setCursorTargeted(false);
      slot.rig.root.visible = false;
    }
  }

  public findBestCursorTarget(
    camera: THREE.Camera,
    map: LoadedMap,
  ): { slot: 0 | 1; score: number } | null {
    if (!this.enabled) return null;
    let bestSlot: 0 | 1 | null = null;
    let bestScore = Infinity;

    for (const slot of this.slots) {
      if (slot.mode !== 'ground') continue;
      slot.rig.root.updateMatrixWorld(true);
      const score = evaluateCursorPickup({
        camera,
        map,
        meshPivot: slot.rig.bodyPivot,
        worldX: slot.x,
        worldY: slot.y + 0.42,
        worldZ: slot.z,
        maxRange: SHEEP_PICKUP_RANGE,
        approxRadius: 0.42,
      });
      if (score !== null && score < bestScore) {
        bestScore = score;
        bestSlot = slot.slot;
      }
    }

    return bestSlot !== null ? { slot: bestSlot, score: bestScore } : null;
  }

  public setTargetedSlot(targetSlot: 0 | 1 | null): void {
    for (const slot of this.slots) {
      const active = targetSlot === slot.slot && slot.mode === 'ground';
      if (slot.cursorTargeted !== active) {
        slot.cursorTargeted = active;
        slot.rig.setCursorTargeted(active);
      }
    }
  }

  public pickRandomBatchSpots(
    map: LoadedMap,
    pools: RoomSpawnPools,
    avoidSpots: THREE.Vector3[],
  ): SheepBatchEntry[] {
    const candidates = shuffleInPlace([...pools.floorSpots]);
    const valid = (p: THREE.Vector3): boolean => {
      for (const avoid of avoidSpots) {
        const dx = avoid.x - p.x;
        const dz = avoid.z - p.z;
        if (dx * dx + dz * dz < 1.35 * 1.35) return false;
      }
      _ray.set(new THREE.Vector3(p.x, p.y + 0.2, p.z), _up);
      const ceilHit = map.bvh.raycastFirst(_ray, THREE.DoubleSide);
      if (ceilHit && ceilHit.distance < 1.65) return false;
      return true;
    };

    const first = candidates.find(valid) ?? map.spawnPoint.clone();
    const count = Math.random() < 0.5 ? 1 : 2;
    const result: SheepBatchEntry[] = [
      {
        slot: 0,
        x: first.x,
        y: first.y + 0.01,
        z: first.z,
        yaw: Math.random() * Math.PI * 2,
      },
    ];

    if (count === 2) {
      const partner = candidates.find((p) => {
        if (!valid(p)) return false;
        const dist = Math.hypot(p.x - first.x, p.z - first.z);
        return dist >= 1.0 && dist <= 2.8;
      });
      if (partner) {
        result.push({
          slot: 1,
          x: partner.x,
          y: partner.y + 0.01,
          z: partner.z,
          yaw: Math.random() * Math.PI * 2,
        });
      }
    }

    return result;
  }

  /**
   * Advances ground sheep physics/idle animation and, on authority when enabled,
   * triggers occasional spawns of 1–2 sheep in DiningRoom.
   */
  public update(
    dt: number,
    map: LoadedMap,
    pools: RoomSpawnPools | null,
    isAuthority: boolean,
    canSpawnNow: boolean,
    avoidSpots: THREE.Vector3[],
    onAuthoritySpawn?: (entries: SheepBatchEntry[]) => void,
  ): void {
    if (!this.enabled) return;

    let anyActive = false;
    for (const slot of this.slots) {
      if (slot.mode === 'hidden') continue;
      anyActive = true;
      if (slot.mode !== 'ground') continue;

      if (!slot.grounded) {
        slot.vy -= 18.0 * dt;
        slot.y += slot.vy * dt;
        _ray.set(new THREE.Vector3(slot.x, slot.y + 0.55, slot.z), _down);
        const hit = map.bvh.raycastFirst(_ray, THREE.DoubleSide);
        if (hit && slot.y <= hit.point.y + 0.015 && slot.vy <= 0) {
          slot.y = hit.point.y + 0.01;
          slot.vy = 0;
          slot.grounded = true;
        }
      }

      slot.rig.root.position.set(slot.x, slot.y, slot.z);
      slot.rig.root.rotation.y = slot.yaw;
      slot.rig.updateAnimation(dt, 0, true, false);
    }

    if (isAuthority && canSpawnNow && !anyActive) {
      this.spawnTimer -= dt;
      if (this.spawnTimer <= 0) {
        const activePools = pools ?? scanRoomSpawnPools(map);
        const batch = this.pickRandomBatchSpots(map, activePools, avoidSpots);
        this.applyBatchSpawn(batch);
        this.spawnTimer = 16.0 + Math.random() * 10.0;
        onAuthoritySpawn?.(batch);
      }
    } else if (anyActive) {
      this.spawnTimer = 16.0 + Math.random() * 10.0;
    }
  }

  public resetAll(): void {
    this.hideAllSlots();
    this.spawnTimer = 6.5 + Math.random() * 5.5;
  }

  public dispose(): void {
    for (const slot of this.slots) {
      slot.rig.dispose();
    }
  }
}
