import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { loadCachedGltf } from './assetCache';
import { optimizeObjectMaterialsAndTextures, traverseIterative } from './gltfUtils';
import { createHeldVisualAttachment } from './heldVisuals';
import { createSheepVisualRig, type SheepPrototype, type SheepVisualRig } from './sheep';
import type { HeldPose } from './types';

const characterGlob = import.meta.glob('./Objet/personnage/**/*.{glb,GLB}', {
  eager: true,
  query: '?url',
  import: 'default',
}) as Record<string, string>;

export interface SkinOption {
  id: string;
  label: string;
  subtitle: string;
  accentHex: string;
  modelUrl: string;
}

const KNOWN_SKIN_META: Record<
  string,
  { order: number; label: string; subtitle: string; accentHex: string }
> = {
  skinemc: {
    order: 0,
    label: 'Skin MC',
    subtitle: 'Personnage Minecraft',
    accentHex: '#22c55e',
  },
  allameenx_mii: {
    order: 1,
    label: 'Mii',
    subtitle: 'Personnage Mii',
    accentHex: '#38bdf8',
  },
  'jax_-_fortnite_skin': {
    order: 2,
    label: 'Jax',
    subtitle: 'Personnage Fortnite',
    accentHex: '#f59e0b',
  },
  'bonnie_the_rabbit_-_fortnite': {
    order: 3,
    label: 'Bonnie',
    subtitle: 'Skin Fortnite',
    accentHex: '#a855f7',
  },
  mrbeast_fortnite_skin: {
    order: 4,
    label: 'MrBeast',
    subtitle: 'Skin Fortnite',
    accentHex: '#06b6d4',
  },
  fall_guys_trice_skin: {
    order: 5,
    label: 'Trice',
    subtitle: 'Skin Fall Guys',
    accentHex: '#f43f5e',
  },
};

function buildAvailableSkins(): SkinOption[] {
  const entries = Object.entries(characterGlob);
  const palette = ['#22c55e', '#38bdf8', '#f59e0b', '#a855f7', '#f97316'];

  const mapped = entries.map(([path, url], idx) => {
    const baseName =
      path
        .split('/')
        .pop()
        ?.replace(/\.(glb|GLB)$/i, '') ?? `skin_${idx + 1}`;
    const known = KNOWN_SKIN_META[baseName.toLowerCase()];
    const pretty =
      known?.label ??
      baseName
        .replace(/[_-]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/\b\w/g, (c) => c.toUpperCase());
    return {
      order: known?.order ?? 100 + idx,
      option: {
        id: baseName,
        label: pretty,
        subtitle: known?.subtitle ?? `Personnage #${idx + 1}`,
        accentHex: known?.accentHex ?? palette[idx % palette.length],
        modelUrl: url,
      },
    };
  });

  mapped.sort((a, b) => a.order - b.order || a.option.id.localeCompare(b.option.id));
  if (mapped.length > 0) {
    return mapped.map((m) => m.option);
  }

  return [
    {
      id: 'skinemc',
      label: 'Skin MC',
      subtitle: 'Personnage Minecraft',
      accentHex: '#22c55e',
      modelUrl: '',
    },
  ];
}

export const AVAILABLE_SKINS: SkinOption[] = buildAvailableSkins();
export const DEFAULT_SKIN_ID = AVAILABLE_SKINS[0].id;

export function normalizeSkinId(raw?: string | null): string {
  if (typeof raw === 'string') {
    const found = AVAILABLE_SKINS.find((s) => s.id === raw);
    if (found) return found.id;
  }
  return DEFAULT_SKIN_ID;
}

export function getSkinOption(raw?: string | null): SkinOption {
  const id = normalizeSkinId(raw);
  return AVAILABLE_SKINS.find((s) => s.id === id) ?? AVAILABLE_SKINS[0];
}

export const DEFAULT_CHARACTER_POSE: HeldPose = {
  posX: 0,
  posY: 0,
  posZ: 0,
  rotX: 0,
  rotY: 0,
  rotZ: 0,
  scale: 1.08,
};

export const DEFAULT_SHEEP_RIDER_POSE: HeldPose = {
  posX: 0,
  posY: 0.2,
  posZ: 0,
  rotX: 0,
  rotY: 0,
  rotZ: 0,
  scale: 1.63,
};

export interface RigBoneLayout {
  hipsPos: [number, number, number];
  spinePos: [number, number, number];
  headPos: [number, number, number];
  leftLegPos: [number, number, number];
  rightLegPos: [number, number, number];
  leftArmPos: [number, number, number];
  rightArmPos: [number, number, number];
  leftShinPos: [number, number, number];
  rightShinPos: [number, number, number];
  leftForearmPos: [number, number, number];
  rightForearmPos: [number, number, number];
  armRestFixZ: number;
  hasForearms: boolean;
  hasShins: boolean;
  headHitOffset: number;
  headHitRadius: number;
  bodyHitRadius: number;
}

const DEFAULT_BONE_LAYOUT: RigBoneLayout = {
  hipsPos: [0, 0.64, 0],
  spinePos: [0, 0.30, 0],
  headPos: [0, 0.32, 0],
  leftLegPos: [-0.10, -0.01, 0],
  rightLegPos: [0.10, -0.01, 0],
  leftArmPos: [-0.26, 0.21, 0],
  rightArmPos: [0.26, 0.21, 0],
  leftShinPos: [0, -0.32, 0],
  rightShinPos: [0, -0.32, 0],
  leftForearmPos: [0, -0.26, 0],
  rightForearmPos: [0, -0.26, 0],
  armRestFixZ: 0,
  hasForearms: false,
  hasShins: false,
  headHitOffset: 0.14,
  headHitRadius: 0.23,
  bodyHitRadius: 0.30,
};

export interface CharacterPrototype {
  skinId: string;
  geometry: THREE.BufferGeometry;
  material: THREE.Material | THREE.Material[];
  height: number;
  layout: RigBoneLayout;
  fromCache: boolean;
}

export interface PlayerRigInstance {
  root: THREE.Group;
  skinnedMesh: THREE.SkinnedMesh;
  skeleton: THREE.Skeleton;
  hips: THREE.Bone;
  spine: THREE.Bone;
  head: THREE.Bone;
  leftLeg: THREE.Bone;
  rightLeg: THREE.Bone;
  leftArm: THREE.Bone;
  rightArm: THREE.Bone;
  leftShin: THREE.Bone;
  rightShin: THREE.Bone;
  leftForearm: THREE.Bone;
  rightForearm: THREE.Bone;
  nameSprite: THREE.Sprite;
  updateNameTag: (name: string, pain: number, maxPain: number, team?: 'blue' | 'red' | null) => void;
  updateAnimation: (
    dt: number,
    horizSpeed: number,
    crouching: boolean,
    sprinting: boolean,
    grounded: boolean,
    pitch: number,
    heldKind: string | null,
    aiming: boolean,
    eliminated: boolean,
    ridingSheep?: boolean,
    hidden?: boolean,
  ) => void;
  getHitVolumes: (
    outHeadCenter: THREE.Vector3,
    outBodyStart: THREE.Vector3,
    outBodyEnd: THREE.Vector3,
  ) => { headRadius: number; bodyRadius: number };
  setPose: (pose: HeldPose) => void;
  setSheepRiderPose: (pose: HeldPose) => void;
  setSheepModelPose: (pose: HeldPose) => void;
  setSlimeEncased: (active: boolean) => void;
  setCryoEncased: (active: boolean) => void;
  dispose: () => void;
}

const STAND_HEIGHT = 1.72;
const RIG_BONE_COUNT = 11;

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(1e-5, edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

// Map a GLB bone or node name to one of our 11 canonical rig bones:
// 0: hips, 1: spine, 2: head,
// 3: leftLeg (thigh), 4: rightLeg (thigh),
// 5: leftArm (upperarm), 6: rightArm (upperarm),
// 7: leftShin (calf/foot), 8: rightShin (calf/foot),
// 9: leftForearm (lowerarm/hand), 10: rightForearm (lowerarm/hand)
function mapNameToRigBone(name: string): number {
  if (/^facial_/i.test(name)) return 2;
  if (
    /^(?:head|hat|faceline|hair|mask|nose|forehead|neck|faceattach|fx_visor|fx_eye|earpiece|teeth)/i.test(
      name,
    ) ||
    /(?:^|_)(?:head|hat|faceline|hair|mask|nose|forehead|neck)(?:_|\d|\b)/i.test(name)
  ) {
    return 2;
  }
  if (/(?:calf|foot|ball|ankle).*_l(?:_|\b)|leg_2_l/i.test(name)) return 7;
  if (/(?:calf|foot|ball|ankle).*_r(?:_|\b)|leg_2_r/i.test(name)) return 8;
  if (
    /left\s*leg|thigh.*_l(?:_|\b)|leg_1_l/i.test(name) ||
    (!/deform/i.test(name) && /leg.*_l(?:_|\b)/i.test(name))
  ) {
    return 3;
  }
  if (
    /right\s*leg|thigh.*_r(?:_|\b)|leg_1_r/i.test(name) ||
    (!/deform/i.test(name) && /leg.*_r(?:_|\b)/i.test(name))
  ) {
    return 4;
  }
  if (
    /lowerarm.*_l(?:_|\b)|hand.*_l(?:_|\b)|weapon_l|wrist.*_l(?:_|\b)|arm_2_l|(?:thumb|index|middle|ring|pinky).*_l(?:_|\b)/i.test(
      name,
    )
  ) {
    return 9;
  }
  if (
    /lowerarm.*_r(?:_|\b)|hand.*_r(?:_|\b)|weapon_r|wrist.*_r(?:_|\b)|arm_2_r|(?:thumb|index|middle|ring|pinky).*_r(?:_|\b)/i.test(
      name,
    )
  ) {
    return 10;
  }
  if (
    /left\s*arm|upperarm_(?:twist_\d+_)?l(?:_|\b)|arm_1_l/i.test(name) ||
    (!/deform/i.test(name) && /arm.*_l(?:_|\b)/i.test(name))
  ) {
    return 5;
  }
  if (
    /right\s*arm|upperarm_(?:twist_\d+_)?r(?:_|\b)|arm_1_r/i.test(name) ||
    (!/deform/i.test(name) && /arm.*_r(?:_|\b)/i.test(name))
  ) {
    return 6;
  }
  if (/clavicle|spine_0[2-5]|spine_2|acce_spine_2|body|cape|backpack/i.test(name)) return 1;
  if (/pelvis|waist|skirt|spine_1|spine_01|skl_root|root_04|_rootjoint/i.test(name)) return 0;
  return -1;
}

function inferRigBoneFromAncestors(obj: THREE.Object3D): number {
  let cur: THREE.Object3D | null = obj;
  while (cur) {
    const mapped = mapNameToRigBone(cur.name);
    if (mapped >= 0) return mapped;
    cur = cur.parent;
  }
  return -1;
}

function normalizeMaterial(srcMat: THREE.Material, maxAnisotropy: number): THREE.Material {
  const cloned = srcMat.clone();
  const std = cloned as THREE.MeshStandardMaterial;
  const aniso = Math.min(4, maxAnisotropy);
  for (const tex of [std.map, std.normalMap, std.roughnessMap, std.aoMap]) {
    if (tex) {
      tex.anisotropy = aniso;
      tex.needsUpdate = true;
    }
  }
  std.side = THREE.DoubleSide;
  if (std.roughness === undefined || std.roughness === null) {
    std.roughness = 0.68;
  }
  if (std.transparent) {
    std.depthWrite = false;
  }
  std.needsUpdate = true;
  return cloned;
}

const cachedProtoPromises = new Map<string, Promise<CharacterPrototype>>();

export async function loadCharacterPrototype(
  maxAnisotropy: number,
  skinId?: string,
): Promise<CharacterPrototype> {
  const skin = getSkinOption(skinId);
  const existingPromise = cachedProtoPromises.get(skin.id);
  if (existingPromise) return existingPromise;

  const promise = (async () => {
    if (!skin.modelUrl) {
      throw new Error(`Aucun modèle 3D trouvé pour le skin "${skin.label}".`);
    }

    const { gltf, fromCache } = await loadCachedGltf(skin.modelUrl);
    const raw = gltf.scene;
    raw.updateMatrixWorld(true);
    optimizeObjectMaterialsAndTextures(raw, maxAnisotropy, 512);

    // Update any embedded SkinnedMesh skeletons before sampling rest pose
    traverseIterative(raw, (child) => {
      const sm = child as THREE.SkinnedMesh;
      if (sm.isSkinnedMesh && sm.skeleton) {
        sm.skeleton.update();
      }
    });

    // Detect if model faces +Z (e.g. Mii / Unreal-Fortnite models with Nose at +Z and Left side at +X)
    let leftWorldXSum = 0;
    let leftWorldXCount = 0;
    let rightWorldXSum = 0;
    let rightWorldXCount = 0;
    let noseWorldZSum = 0;
    let noseWorldZCount = 0;

    const jointWorldPositions = new Map<number, THREE.Vector3>();
    const _tmpPos = new THREE.Vector3();

    traverseIterative(raw, (child) => {
      const mapped = mapNameToRigBone(child.name);
      if (mapped >= 0) {
        child.getWorldPosition(_tmpPos);
        if (mapped === 5 || mapped === 3 || mapped === 7 || mapped === 9) {
          leftWorldXSum += _tmpPos.x;
          leftWorldXCount++;
        } else if (mapped === 6 || mapped === 4 || mapped === 8 || mapped === 10) {
          rightWorldXSum += _tmpPos.x;
          rightWorldXCount++;
        }
        if (
          /^(?:waist_36|spine_2_20|head(?:_\d+)?|head_19|leg_1_l|leg_1_r|leg_2_l|leg_2_r|arm_1_l|arm_1_r|arm_2_l|arm_2_r|pelvis(?:_\d+)?|spine_02(?:_\d+)?|thigh_[lr](?:_\d+)?|calf_[lr](?:_\d+)?|upperarm_[lr](?:_\d+)?|lowerarm_[lr](?:_\d+)?)$/i.test(
            child.name,
          )
        ) {
          jointWorldPositions.set(mapped, _tmpPos.clone());
        } else if (mapped === 2 && !jointWorldPositions.has(2) && /^neck_01(?:_\d+)?$/i.test(child.name)) {
          jointWorldPositions.set(2, _tmpPos.clone());
        }
        if (/nose/i.test(child.name) && !(child as THREE.Mesh).isMesh) {
          noseWorldZSum += _tmpPos.z;
          noseWorldZCount++;
        }
      }
      if ((child as THREE.Mesh).isMesh) {
        const mesh = child as THREE.Mesh;
        const ancestorNames = `${mesh.name} ${mesh.parent?.name ?? ''} ${mesh.parent?.parent?.name ?? ''}`;
        if (/nose/i.test(ancestorNames)) {
          mesh.geometry.computeBoundingBox();
          if (mesh.geometry.boundingBox) {
            mesh.geometry.boundingBox.getCenter(_tmpPos).applyMatrix4(mesh.matrixWorld);
            noseWorldZSum += _tmpPos.z;
            noseWorldZCount++;
          }
        }
      }
    });

    const avgLeftX = leftWorldXCount > 0 ? leftWorldXSum / leftWorldXCount : 0;
    const avgRightX = rightWorldXCount > 0 ? rightWorldXSum / rightWorldXCount : 0;
    const avgNoseZ = noseWorldZCount > 0 ? noseWorldZSum / noseWorldZCount : 0;
    const facesPlusZ =
      avgLeftX > 0.04 || avgRightX < -0.04 || avgNoseZ > 0.04;

    interface CollectedPart {
      geo: THREE.BufferGeometry;
      material: THREE.Material;
      isOverlay: boolean;
      hasExplicitJointWeights: boolean;
      hasExplicitHipsWeights: boolean;
      vertexWeights: Float32Array; // RIG_BONE_COUNT floats per vertex
    }

    const parts: CollectedPart[] = [];
    const sourceMaterialCache = new Map<THREE.Material, THREE.Material>();
    const getClonedMaterial = (srcMat: THREE.Material): THREE.Material => {
      let cached = sourceMaterialCache.get(srcMat);
      if (!cached) {
        cached = normalizeMaterial(srcMat, maxAnisotropy);
        sourceMaterialCache.set(srcMat, cached);
      }
      return cached;
    };

    const _v = new THREE.Vector3();
    const _n = new THREE.Vector3();
    const _normalMat = new THREE.Matrix3();
    let anyLowerArmWeights = false;
    let anyShinWeights = false;

    traverseIterative(raw, (child) => {
      if (!(child as THREE.Mesh).isMesh) return;
      const mesh = child as THREE.Mesh;
      const isSkinned = Boolean((mesh as THREE.SkinnedMesh).isSkinnedMesh);
      const skinnedMesh = mesh as THREE.SkinnedMesh;

      const srcMat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
      if (!srcMat) return;
      const clonedMat = getClonedMaterial(srcMat);

      const isOverlay =
        Boolean((clonedMat as THREE.MeshStandardMaterial).transparent) &&
        /mask|noseline/i.test(`${mesh.name} ${mesh.parent?.name ?? ''} ${srcMat.name}`);

      // Extract rest-pose world positions and normals into a clean non-indexed geometry
      const cloned = mesh.geometry.clone();
      const posAttr = cloned.attributes.position;
      const vertCount = posAttr.count;

      // Capture 11-bone weights per vertex BEFORE converting to non-indexed
      const rawWeights = new Float32Array(vertCount * RIG_BONE_COUNT);
      let hasExplicitJointWeights = false;
      let hasExplicitHipsWeights = false;

      if (
        isSkinned &&
        skinnedMesh.skeleton &&
        cloned.attributes.skinIndex &&
        cloned.attributes.skinWeight
      ) {
        hasExplicitJointWeights = true;
        const si = cloned.attributes.skinIndex;
        const sw = cloned.attributes.skinWeight;
        const glbBoneToRig = skinnedMesh.skeleton.bones.map((b) => inferRigBoneFromAncestors(b));

        for (let i = 0; i < vertCount; i++) {
          const base = i * RIG_BONE_COUNT;
          for (let k = 0; k < 4; k++) {
            const w = sw.getComponent(i, k);
            if (w <= 1e-5) continue;
            const jIdx = si.getComponent(i, k);
            const rigBone = glbBoneToRig[jIdx] ?? -1;
            if (rigBone >= 0) {
              rawWeights[base + rigBone] += w;
              if (rigBone === 0) hasExplicitHipsWeights = true;
              if (rigBone === 7 || rigBone === 8) anyShinWeights = true;
              if (rigBone === 9 || rigBone === 10) anyLowerArmWeights = true;
            }
          }
        }
      } else {
        const assignedBone = inferRigBoneFromAncestors(mesh);
        if (assignedBone >= 0) {
          hasExplicitJointWeights = true;
          if (assignedBone === 0) hasExplicitHipsWeights = true;
          if (assignedBone === 7 || assignedBone === 8) anyShinWeights = true;
          if (assignedBone === 9 || assignedBone === 10) anyLowerArmWeights = true;
          for (let i = 0; i < vertCount; i++) {
            rawWeights[i * RIG_BONE_COUNT + assignedBone] = 1;
          }
        }
      }

      // Bake posed vertex positions into scene world space
      const worldPositions = new Float32Array(vertCount * 3);
      for (let i = 0; i < vertCount; i++) {
        if (isSkinned) {
          skinnedMesh.getVertexPosition(i, _v);
        } else {
          _v.fromBufferAttribute(posAttr, i);
        }
        _v.applyMatrix4(mesh.matrixWorld);
        worldPositions[i * 3] = _v.x;
        worldPositions[i * 3 + 1] = _v.y;
        worldPositions[i * 3 + 2] = _v.z;
      }
      cloned.setAttribute('position', new THREE.BufferAttribute(worldPositions, 3));

      if (cloned.attributes.normal) {
        const normAttr = cloned.attributes.normal;
        const worldNormals = new Float32Array(vertCount * 3);
        _normalMat.getNormalMatrix(mesh.matrixWorld);
        for (let i = 0; i < vertCount; i++) {
          _n.fromBufferAttribute(normAttr, i).applyMatrix3(_normalMat).normalize();
          worldNormals[i * 3] = _n.x;
          worldNormals[i * 3 + 1] = _n.y;
          worldNormals[i * 3 + 2] = _n.z;
        }
        cloned.setAttribute('normal', new THREE.BufferAttribute(worldNormals, 3));
      } else {
        cloned.computeVertexNormals();
      }

      if (!cloned.attributes.uv) {
        cloned.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(vertCount * 2), 2));
      }

      // Temporarily store the 11 weights across three vec4 attributes so .toNonIndexed() expands them cleanly
      const w03 = new Float32Array(vertCount * 4);
      const w47 = new Float32Array(vertCount * 4);
      const w8a = new Float32Array(vertCount * 4);
      for (let i = 0; i < vertCount; i++) {
        const b = i * RIG_BONE_COUNT;
        w03[i * 4] = rawWeights[b];
        w03[i * 4 + 1] = rawWeights[b + 1];
        w03[i * 4 + 2] = rawWeights[b + 2];
        w03[i * 4 + 3] = rawWeights[b + 3];
        w47[i * 4] = rawWeights[b + 4];
        w47[i * 4 + 1] = rawWeights[b + 5];
        w47[i * 4 + 2] = rawWeights[b + 6];
        w47[i * 4 + 3] = rawWeights[b + 7];
        w8a[i * 4] = rawWeights[b + 8];
        w8a[i * 4 + 1] = rawWeights[b + 9];
        w8a[i * 4 + 2] = rawWeights[b + 10];
        w8a[i * 4 + 3] = 0;
      }
      cloned.setAttribute('_w03', new THREE.BufferAttribute(w03, 4));
      cloned.setAttribute('_w47', new THREE.BufferAttribute(w47, 4));
      cloned.setAttribute('_w8a', new THREE.BufferAttribute(w8a, 4));

      // Strip extraneous attributes that may differ between meshes
      for (const key of Object.keys(cloned.attributes)) {
        if (
          key !== 'position' &&
          key !== 'normal' &&
          key !== 'uv' &&
          key !== '_w03' &&
          key !== '_w47' &&
          key !== '_w8a'
        ) {
          cloned.deleteAttribute(key);
        }
      }

      const nonIndexed = cloned.index ? cloned.toNonIndexed() : cloned;
      if (nonIndexed !== cloned) cloned.dispose();

      const niCount = nonIndexed.attributes.position.count;
      const niW03 = nonIndexed.attributes._w03;
      const niW47 = nonIndexed.attributes._w47;
      const niW8a = nonIndexed.attributes._w8a;
      const expandedWeights = new Float32Array(niCount * RIG_BONE_COUNT);
      for (let i = 0; i < niCount; i++) {
        const b = i * RIG_BONE_COUNT;
        expandedWeights[b] = niW03.getX(i);
        expandedWeights[b + 1] = niW03.getY(i);
        expandedWeights[b + 2] = niW03.getZ(i);
        expandedWeights[b + 3] = niW03.getW(i);
        expandedWeights[b + 4] = niW47.getX(i);
        expandedWeights[b + 5] = niW47.getY(i);
        expandedWeights[b + 6] = niW47.getZ(i);
        expandedWeights[b + 7] = niW47.getW(i);
        expandedWeights[b + 8] = niW8a.getX(i);
        expandedWeights[b + 9] = niW8a.getY(i);
        expandedWeights[b + 10] = niW8a.getZ(i);
      }
      nonIndexed.deleteAttribute('_w03');
      nonIndexed.deleteAttribute('_w47');
      nonIndexed.deleteAttribute('_w8a');

      parts.push({
        geo: nonIndexed,
        material: clonedMat,
        isOverlay,
        hasExplicitJointWeights,
        hasExplicitHipsWeights,
        vertexWeights: expandedWeights,
      });
    });

    if (parts.length === 0) {
      throw new Error(`Aucun maillage trouvé dans le modèle "${skin.label}".`);
    }

    // Group opaque vs overlay parts in consistent order (opaque first, transparent overlays last)
    parts.sort((a, b) => Number(a.isOverlay) - Number(b.isOverlay));

    // Compute normalization box from solid (non-overlay) parts so transparent face halos don't distort height/feet
    const solidBox = new THREE.Box3();
    let hasSolid = false;
    for (const p of parts) {
      if (p.isOverlay) continue;
      p.geo.computeBoundingBox();
      if (p.geo.boundingBox) {
        solidBox.union(p.geo.boundingBox);
        hasSolid = true;
      }
    }
    if (!hasSolid) {
      for (const p of parts) {
        p.geo.computeBoundingBox();
        if (p.geo.boundingBox) solidBox.union(p.geo.boundingBox);
      }
    }

    const isFallGuysSkin = skin.id.toLowerCase().includes('fall_guys');
    const targetStandHeight = isFallGuysSkin ? 1.48 : STAND_HEIGHT;
    const size = solidBox.getSize(new THREE.Vector3());
    const center = solidBox.getCenter(new THREE.Vector3());
    let effectiveHeight = Math.max(0.001, size.y);
    const headJointRaw = jointWorldPositions.get(2);
    if (headJointRaw && solidBox.max.y - headJointRaw.y > 0.22 * size.y) {
      // Preserve body proportion for skins with tall ears/hats (e.g. Bonnie rabbit ears)
      effectiveHeight = Math.max(0.5, (headJointRaw.y - solidBox.min.y) * 1.13);
    }
    const normScale = targetStandHeight / effectiveHeight;

    const alignMat = new THREE.Matrix4().makeTranslation(
      -center.x,
      -solidBox.min.y,
      -center.z,
    );
    const scaleMat = new THREE.Matrix4().makeScale(normScale, normScale, normScale);
    const normMatrix = new THREE.Matrix4().multiplyMatrices(scaleMat, alignMat);
    if (facesPlusZ) {
      const faceMat = new THREE.Matrix4().makeRotationY(Math.PI);
      normMatrix.premultiply(faceMat);
    }

    // Consolidate parts sharing the exact same material to minimize draw calls
    const uniqueMaterials: THREE.Material[] = [];
    for (const p of parts) {
      if (!uniqueMaterials.includes(p.material)) {
        uniqueMaterials.push(p.material);
      }
    }

    const geosToMerge = parts.map((p) => {
      p.geo.applyMatrix4(normMatrix);
      return p.geo;
    });

    const useMultiMat = uniqueMaterials.length > 1;
    const merged =
      geosToMerge.length === 1
        ? geosToMerge[0]
        : mergeGeometries(geosToMerge, useMultiMat);

    if (!merged) {
      throw new Error(`Impossible de fusionner le maillage du skin "${skin.label}".`);
    }

    const totalVerts = merged.attributes.position.count;
    const pos = merged.attributes.position;
    const skinIndices = new Uint16Array(totalVerts * 4);
    const skinWeights = new Float32Array(totalVerts * 4);

    // Flatten explicit weights & compute fallback weights for any unweighted vertices
    let cursor = 0;
    for (const p of parts) {
      const count = p.geo.attributes.position.count;
      for (let localI = 0; localI < count; localI++) {
        const i = cursor + localI;
        const w = new Array<number>(RIG_BONE_COUNT).fill(0);

        if (p.hasExplicitJointWeights) {
          const base = localI * RIG_BONE_COUNT;
          let explicitSum = 0;
          for (let b = 0; b < RIG_BONE_COUNT; b++) {
            w[b] = p.vertexWeights[base + b];
            explicitSum += w[b];
          }
          // If vertex was assigned wholly to torso/body (bone 1) in a blocky model without hips weights, blend hips near waist
          if (!p.hasExplicitHipsWeights && w[1] > 0.99 && explicitSum < 1.01) {
            const y = pos.getY(i);
            const spineT = smoothstep(0.64, 0.88, y);
            w[1] = spineT;
            w[0] = 1 - spineT;
          }
        } else if (isFallGuysSkin) {
          const h = targetStandHeight;
          const x = pos.getX(i);
          const y = pos.getY(i);
          const absX = Math.abs(x);
          if (absX > 0.23 * h && y < 0.72 * h) {
            // Evaluate arms BEFORE legs so hanging bean arms/hands never bind to legs
            const armBlend = smoothstep(0.20 * h, 0.29 * h, absX);
            const torsoBlend = 1 - armBlend;
            const spineT = smoothstep(0.26 * h, 0.44 * h, y);
            if (x < 0) w[5] = armBlend;
            else w[6] = armBlend;
            w[1] = torsoBlend * spineT;
            w[0] = torsoBlend * (1 - spineT);
          } else if (y < 0.26 * h) {
            const hipBlend = smoothstep(0.18 * h, 0.28 * h, y);
            const legWeight = 1 - hipBlend;
            const sideT = smoothstep(-0.03 * h, 0.03 * h, x);
            w[3] = legWeight * (1 - sideT);
            w[4] = legWeight * sideT;
            w[0] = hipBlend;
          } else if (y >= 0.66 * h && (absX <= 0.34 * h || y >= 0.74 * h)) {
            const headBlend = smoothstep(0.62 * h, 0.74 * h, y);
            w[2] = headBlend;
            w[1] = 1 - headBlend;
          } else {
            const spineT = smoothstep(0.26 * h, 0.44 * h, y);
            w[1] = spineT;
            w[0] = 1 - spineT;
          }
        } else {
          const x = pos.getX(i);
          const y = pos.getY(i);
          const absX = Math.abs(x);
          if (y < 0.72) {
            const hipBlend = smoothstep(0.58, 0.75, y);
            const legWeight = 1 - hipBlend;
            const sideT = smoothstep(-0.045, 0.045, x);
            w[3] = legWeight * (1 - sideT);
            w[4] = legWeight * sideT;
            w[0] = hipBlend;
          } else if (absX > 0.215 && y >= 0.74) {
            const armBlend = smoothstep(0.20, 0.30, absX);
            const torsoBlend = 1 - armBlend;
            const spineT = smoothstep(0.72, 0.88, y);
            if (x < 0) w[5] = armBlend;
            else w[6] = armBlend;
            w[1] = torsoBlend * spineT;
            w[0] = torsoBlend * (1 - spineT);
          } else if (y >= 1.25 && absX <= 0.215) {
            const headBlend = smoothstep(1.22, 1.36, y);
            w[2] = headBlend;
            w[1] = 1 - headBlend;
          } else {
            const spineT = smoothstep(0.72, 0.90, y);
            w[1] = spineT;
            w[0] = 1 - spineT;
          }
        }

        const pairs = w
          .map((weight, boneIdx) => ({ boneIdx, weight }))
          .filter((pair) => pair.weight > 1e-4)
          .sort((a, b) => b.weight - a.weight)
          .slice(0, 4);

        let sum = 0;
        for (const pair of pairs) sum += pair.weight;
        if (sum <= 1e-5) {
          pairs.push({ boneIdx: 1, weight: 1 });
          sum = 1;
        }
        for (let k = 0; k < 4; k++) {
          if (k < pairs.length) {
            skinIndices[i * 4 + k] = pairs[k].boneIdx;
            skinWeights[i * 4 + k] = pairs[k].weight / sum;
          } else {
            skinIndices[i * 4 + k] = 0;
            skinWeights[i * 4 + k] = 0;
          }
        }
      }
      cursor += count;
    }

    if (geosToMerge.length > 1) {
      for (const g of geosToMerge) g.dispose();
    }

    merged.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
    merged.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));
    merged.computeBoundingBox();

    // Derive exact rig bone layout from GLB joints if available (Mii, Fortnite/Unreal, etc.)
    let layout: RigBoneLayout = { ...DEFAULT_BONE_LAYOUT };
    if (
      jointWorldPositions.has(0) &&
      jointWorldPositions.has(1) &&
      jointWorldPositions.has(2) &&
      jointWorldPositions.has(5) &&
      jointWorldPositions.has(6)
    ) {
      const transformJoint = (boneIdx: number): THREE.Vector3 =>
        jointWorldPositions.get(boneIdx)!.clone().applyMatrix4(normMatrix);

      const hipsW = transformJoint(0);
      const spineW = transformJoint(1);
      const headW = transformJoint(2);
      const lArmW = transformJoint(5);
      const rArmW = transformJoint(6);
      const lLegW = jointWorldPositions.has(3)
        ? transformJoint(3)
        : new THREE.Vector3(-0.08, hipsW.y - 0.08, 0);
      const rLegW = jointWorldPositions.has(4)
        ? transformJoint(4)
        : new THREE.Vector3(0.08, hipsW.y - 0.08, 0);

      const lShinW = jointWorldPositions.has(7)
        ? transformJoint(7)
        : new THREE.Vector3(lLegW.x, lLegW.y * 0.52, lLegW.z);
      const rShinW = jointWorldPositions.has(8)
        ? transformJoint(8)
        : new THREE.Vector3(rLegW.x, rLegW.y * 0.52, rLegW.z);
      const lForearmW = jointWorldPositions.has(9)
        ? transformJoint(9)
        : new THREE.Vector3(lArmW.x, lArmW.y - 0.25, lArmW.z);
      const rForearmW = jointWorldPositions.has(10)
        ? transformJoint(10)
        : new THREE.Vector3(rArmW.x, rArmW.y - 0.25, rArmW.z);

      // Gentle A-pose relaxation so rigged coats/shoulders never twist or collapse inward
      let armRestFixZ = 0;
      if (jointWorldPositions.has(9) || jointWorldPositions.has(10)) {
        const dxL = lForearmW.x - lArmW.x;
        const dyL = lForearmW.y - lArmW.y;
        const outRadL = Math.atan2(-dxL, -dyL);
        const dxR = rForearmW.x - rArmW.x;
        const dyR = rForearmW.y - rArmW.y;
        const outRadR = Math.atan2(dxR, -dyR);
        const avgOutRad = (Math.max(0, outRadL) + Math.max(0, outRadR)) * 0.5;
        if (avgOutRad > 0.38) {
          armRestFixZ = Math.min(0.22, Math.max(0, (avgOutRad - 0.38) * 0.45));
        }
      }

      const headTop = targetStandHeight;
      const headRadius = THREE.MathUtils.clamp((headTop - headW.y) * 0.44, 0.22, 0.34);

      layout = {
        hipsPos: [hipsW.x, hipsW.y, hipsW.z],
        spinePos: [spineW.x - hipsW.x, spineW.y - hipsW.y, spineW.z - hipsW.z],
        headPos: [headW.x - spineW.x, headW.y - spineW.y, headW.z - spineW.z],
        leftLegPos: [lLegW.x - hipsW.x, lLegW.y - hipsW.y, lLegW.z - hipsW.z],
        rightLegPos: [rLegW.x - hipsW.x, rLegW.y - hipsW.y, rLegW.z - hipsW.z],
        leftArmPos: [lArmW.x - spineW.x, lArmW.y - spineW.y, lArmW.z - spineW.z],
        rightArmPos: [rArmW.x - spineW.x, rArmW.y - spineW.y, rArmW.z - spineW.z],
        leftShinPos: [lShinW.x - lLegW.x, lShinW.y - lLegW.y, lShinW.z - lLegW.z],
        rightShinPos: [rShinW.x - rLegW.x, rShinW.y - rLegW.y, rShinW.z - rLegW.z],
        leftForearmPos: [lForearmW.x - lArmW.x, lForearmW.y - lArmW.y, lForearmW.z - lArmW.z],
        rightForearmPos: [rForearmW.x - rArmW.x, rForearmW.y - rArmW.y, rForearmW.z - rArmW.z],
        armRestFixZ,
        hasForearms: anyLowerArmWeights && jointWorldPositions.has(9) && jointWorldPositions.has(10),
        hasShins: anyShinWeights && jointWorldPositions.has(7) && jointWorldPositions.has(8),
        headHitOffset: Math.max(0.14, (headTop - headW.y) * 0.48),
        headHitRadius: headRadius,
        bodyHitRadius: 0.28,
      };
    } else if (isFallGuysSkin) {
      const h = targetStandHeight;
      layout = {
        hipsPos: [0, 0.26 * h, 0],
        spinePos: [0, 0.20 * h, 0],
        headPos: [0, 0.24 * h, 0],
        leftLegPos: [-0.09 * h, -0.02 * h, 0],
        rightLegPos: [0.09 * h, -0.02 * h, 0],
        leftArmPos: [-0.21 * h, 0.14 * h, 0],
        rightArmPos: [0.21 * h, 0.14 * h, 0],
        leftShinPos: [0, -0.14 * h, 0],
        rightShinPos: [0, -0.14 * h, 0],
        leftForearmPos: [0, -0.16 * h, 0],
        rightForearmPos: [0, -0.16 * h, 0],
        armRestFixZ: 0,
        hasForearms: false,
        hasShins: false,
        headHitOffset: 0.16 * h,
        headHitRadius: 0.20 * h,
        bodyHitRadius: 0.25 * h,
      };
    }

    const materialResult: THREE.Material | THREE.Material[] = useMultiMat
      ? parts.map((p) => p.material)
      : uniqueMaterials[0];

    return {
      skinId: skin.id,
      geometry: merged,
      material: materialResult,
      height: targetStandHeight,
      layout,
      fromCache,
    };
  })();

  cachedProtoPromises.set(skin.id, promise);
  return promise;
}

export function createPlayerRigInstance(
  proto: CharacterPrototype,
  isSoftwareGl: boolean,
  sheepProto?: SheepPrototype | null,
): PlayerRigInstance {
  const root = new THREE.Group();
  const { layout } = proto;

  const hips = new THREE.Bone();
  hips.position.set(...layout.hipsPos);

  const spine = new THREE.Bone();
  spine.position.set(...layout.spinePos);
  hips.add(spine);

  const head = new THREE.Bone();
  head.position.set(...layout.headPos);
  spine.add(head);

  const leftLeg = new THREE.Bone();
  leftLeg.position.set(...layout.leftLegPos);
  hips.add(leftLeg);

  const rightLeg = new THREE.Bone();
  rightLeg.position.set(...layout.rightLegPos);
  hips.add(rightLeg);

  const leftArm = new THREE.Bone();
  leftArm.position.set(...layout.leftArmPos);
  spine.add(leftArm);

  const rightArm = new THREE.Bone();
  rightArm.position.set(...layout.rightArmPos);
  spine.add(rightArm);

  const leftShin = new THREE.Bone();
  leftShin.position.set(...layout.leftShinPos);
  leftLeg.add(leftShin);

  const rightShin = new THREE.Bone();
  rightShin.position.set(...layout.rightShinPos);
  rightLeg.add(rightShin);

  const leftForearm = new THREE.Bone();
  leftForearm.position.set(...layout.leftForearmPos);
  leftArm.add(leftForearm);

  const rightForearm = new THREE.Bone();
  rightForearm.position.set(...layout.rightForearmPos);
  rightArm.add(rightForearm);
  const heldVisual = createHeldVisualAttachment(rightForearm);

  const bones = [
    hips,
    spine,
    head,
    leftLeg,
    rightLeg,
    leftArm,
    rightArm,
    leftShin,
    rightShin,
    leftForearm,
    rightForearm,
  ];
  const skeleton = new THREE.Skeleton(bones);

  // Share prototype materials across rigs to avoid duplicate GPU shader/material allocations (BUG-01)
  const skinnedMesh = new THREE.SkinnedMesh(proto.geometry, proto.material);
  skinnedMesh.castShadow = !isSoftwareGl;
  skinnedMesh.receiveShadow = true;
  skinnedMesh.frustumCulled = false;
  skinnedMesh.raycast = () => {};
  skinnedMesh.add(hips);
  skinnedMesh.bind(skeleton);

  // Normalized character model already faces -Z (camera yaw=0 forward direction)
  const modelPivot = new THREE.Group();
  let currentPose: HeldPose = { ...DEFAULT_CHARACTER_POSE };
  let sheepRiderPose: HeldPose = { ...DEFAULT_SHEEP_RIDER_POSE };
  let lastRidingSheep = false;
  const applyModelPivotPose = (pose: HeldPose) => {
    modelPivot.position.set(pose.posX, pose.posY, pose.posZ);
    modelPivot.rotation.set(
      THREE.MathUtils.degToRad(pose.rotX),
      THREE.MathUtils.degToRad(pose.rotY),
      THREE.MathUtils.degToRad(pose.rotZ),
      'YXZ',
    );
    modelPivot.scale.setScalar(pose.scale);
  };
  applyModelPivotPose(currentPose);
  modelPivot.add(skinnedMesh);
  root.add(modelPivot);

  const sheepRig: SheepVisualRig | null = sheepProto
    ? createSheepVisualRig(sheepProto, isSoftwareGl)
    : null;
  if (sheepRig) {
    sheepRig.root.visible = false;
    sheepRig.root.traverse((obj) => {
      obj.raycast = () => {};
    });
    root.add(sheepRig.root);
  }

  // Floating overhead nameplate + pain bar
  const tagCanvas = document.createElement('canvas');
  tagCanvas.width = 256;
  tagCanvas.height = 68;
  const tagCtx = tagCanvas.getContext('2d')!;
  const tagTexture = new THREE.CanvasTexture(tagCanvas);
  tagTexture.colorSpace = THREE.SRGBColorSpace;
  const spriteMat = new THREE.SpriteMaterial({
    map: tagTexture,
    transparent: true,
    depthTest: true,
    depthWrite: false,
  });
  const nameBaseY = proto.height + 0.3;
  const nameSprite = new THREE.Sprite(spriteMat);
  nameSprite.scale.set(1.15, 0.30, 1);
  nameSprite.position.set(0, nameBaseY, 0);
  nameSprite.raycast = () => {};
  root.add(nameSprite);

  // Gelatinous slime encasement ball (lazy-created on first slime hit)
  let slimeGroup: THREE.Group | null = null;
  let slimeOuterMat: THREE.MeshStandardMaterial | null = null;
  let slimeInnerMat: THREE.MeshStandardMaterial | null = null;
  let slimeActive = false;
  let cryoMesh: THREE.Mesh | null = null;
  let cryoMat: THREE.MeshStandardMaterial | null = null;
  let cryoActive = false;

  const ensureSlimeVisual = () => {
    if (slimeGroup) return;
    slimeGroup = new THREE.Group();
    slimeGroup.position.set(0, 0.92, 0);
    slimeOuterMat = new THREE.MeshStandardMaterial({
      color: 0x84cc16,
      emissive: 0x4d7c0f,
      emissiveIntensity: 0.45,
      roughness: 0.08,
      metalness: 0.04,
      transparent: true,
      opacity: 0.48,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const outerBlob = new THREE.Mesh(SHARED_SLIME_BLOB_GEO, slimeOuterMat);
    outerBlob.scale.set(0.76, 1.08, 0.76);
    outerBlob.raycast = () => {};
    slimeGroup.add(outerBlob);

    slimeInnerMat = new THREE.MeshStandardMaterial({
      color: 0xd9f99d,
      emissive: 0x84cc16,
      emissiveIntensity: 0.55,
      roughness: 0.1,
      transparent: true,
      opacity: 0.65,
      depthWrite: false,
    });
    const bubbleOffsets: [number, number, number, number][] = [
      [0.34, 0.45, 0.22, 0.13],
      [-0.36, -0.22, 0.28, 0.16],
      [0.24, -0.45, -0.32, 0.11],
      [-0.28, 0.52, -0.26, 0.12],
      [0.05, 0.12, 0.46, 0.10],
    ];
    for (const [bx, by, bz, br] of bubbleOffsets) {
      const b = new THREE.Mesh(SHARED_SLIME_BUBBLE_GEO, slimeInnerMat);
      b.position.set(bx, by, bz);
      b.scale.setScalar(br);
      b.raycast = () => {};
      slimeGroup.add(b);
    }
    slimeGroup.visible = false;
    root.add(slimeGroup);
  };

  const ensureCryoVisual = () => {
    if (cryoMesh) return;
    cryoMat = new THREE.MeshStandardMaterial({
      color: 0xbae6fd,
      emissive: 0x38bdf8,
      emissiveIntensity: 0.45,
      roughness: 0.12,
      metalness: 0.18,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
      flatShading: true,
    });
    cryoMesh = new THREE.Mesh(SHARED_CRYO_CRYSTAL_GEO, cryoMat);
    cryoMesh.position.set(0, 0.92, 0);
    cryoMesh.scale.set(0.74, 1.05, 0.74);
    cryoMesh.raycast = () => {};
    cryoMesh.visible = false;
    root.add(cryoMesh);
  };

  let lastTagKey = '';
  const updateNameTag = (
    name: string,
    pain: number,
    maxPain: number,
    team?: 'blue' | 'red' | null,
  ) => {
    const key = `${name}|${pain}|${maxPain}|${team ?? ''}`;
    if (key === lastTagKey) return;
    lastTagKey = key;

    tagCtx.clearRect(0, 0, tagCanvas.width, tagCanvas.height);

    // Rounded badge backdrop
    tagCtx.fillStyle =
      team === 'blue'
        ? 'rgba(12, 34, 72, 0.86)'
        : team === 'red'
          ? 'rgba(72, 16, 28, 0.86)'
          : 'rgba(10, 15, 25, 0.78)';
    tagCtx.beginPath();
    tagCtx.roundRect(14, 6, 228, 54, 12);
    tagCtx.fill();
    tagCtx.strokeStyle =
      team === 'blue'
        ? '#38bdf8'
        : team === 'red'
          ? '#fb7185'
          : 'rgba(148, 163, 184, 0.45)';
    tagCtx.lineWidth = team ? 3.5 : 2;
    tagCtx.stroke();

    // Name text
    tagCtx.fillStyle = team === 'blue' ? '#bae6fd' : team === 'red' ? '#fecdd3' : '#f8fafc';
    tagCtx.font = 'bold 24px system-ui, -apple-system, sans-serif';
    tagCtx.textAlign = 'center';
    tagCtx.textBaseline = 'middle';
    tagCtx.fillText(name.slice(0, 16), 128, 25);

    // Mini pain bar (0..maxPain)
    const barW = 180;
    const barX = 38;
    const barY = 44;
    tagCtx.fillStyle = 'rgba(30, 41, 59, 0.95)';
    tagCtx.fillRect(barX, barY, barW, 8);
    const ratio = Math.max(0, Math.min(1, pain / Math.max(1, maxPain)));
    tagCtx.fillStyle = ratio < 0.4 ? '#34d399' : ratio < 0.75 ? '#fbbf24' : '#ef4444';
    tagCtx.fillRect(barX, barY, Math.round(barW * ratio), 8);

    tagTexture.needsUpdate = true;
  };
  updateNameTag('Joueur', 0, 200);

  let gaitPhase = 0;
  let crouchBlend = 0;
  let airBlend = 0;
  let speedBlend = 0;
  const baseHipsY = layout.hipsPos[1];
  const restFixZ = layout.armRestFixZ;

  const updateAnimation = (
    dt: number,
    horizSpeed: number,
    crouching: boolean,
    sprinting: boolean,
    grounded: boolean,
    pitch: number,
    heldKind: string | null,
    aiming: boolean,
    eliminated: boolean,
    ridingSheep = false,
    hidden = false,
  ) => {
    if (eliminated || hidden) {
      root.visible = false;
      if (sheepRig) sheepRig.root.visible = false;
      if (slimeGroup) slimeGroup.visible = false;
      if (cryoMesh) cryoMesh.visible = false;
      return;
    }
    root.visible = true;

    if (slimeGroup) {
      slimeGroup.visible = slimeActive;
      if (slimeActive) {
        const t = performance.now() * 0.006;
        const wx = 1 + Math.sin(t) * 0.09;
        const wy = 1 - Math.sin(t * 1.15) * 0.08;
        const wz = 1 + Math.cos(t * 0.9) * 0.09;
        slimeGroup.scale.set(wx, wy, wz);
        slimeGroup.position.y = (crouching ? 0.62 : 0.92) + Math.sin(t * 1.4) * 0.03;
        slimeGroup.rotation.y += dt * 0.85;
      }
    }
    if (cryoMesh) {
      cryoMesh.visible = cryoActive;
      if (cryoActive) {
        cryoMesh.position.y = crouching ? 0.62 : 0.92;
        cryoMesh.rotation.y += dt * 0.55;
      }
    }

    if (sheepRig) {
      sheepRig.root.visible = ridingSheep;
      if (ridingSheep) {
        sheepRig.updateAnimation(dt, horizSpeed, grounded, true);
      }
    }

    const effectiveCrouch = crouching && !ridingSheep;
    crouchBlend = THREE.MathUtils.damp(crouchBlend, effectiveCrouch ? 1 : 0, 14, dt);
    airBlend = THREE.MathUtils.damp(airBlend, grounded ? 0 : 1, 14, dt);
    const movingRatio = Math.min(1, horizSpeed / 5.2);
    speedBlend = THREE.MathUtils.damp(speedBlend, movingRatio, 12, dt);

    const strideRate = ridingSheep ? 16.0 : sprinting ? 14.5 : effectiveCrouch ? 7.5 : 10.5;
    if (horizSpeed > 0.25 && grounded) {
      gaitPhase += dt * strideRate * (0.45 + 0.55 * Math.min(1.5, horizSpeed / 5.5));
    } else if (grounded) {
      gaitPhase += dt * 1.8;
    }

    const swingAmp =
      (sprinting ? 0.85 : effectiveCrouch ? 0.45 : 0.62) * speedBlend * (1 - airBlend * 0.75);
    const stride = Math.sin(gaitPhase);
    const bob =
      Math.abs(Math.sin(gaitPhase)) *
      (ridingSheep ? 0.055 : sprinting ? 0.065 : 0.035) *
      speedBlend *
      (1 - airBlend);

    lastRidingSheep = ridingSheep;
    const activePose = ridingSheep ? sheepRiderPose : currentPose;
    applyModelPivotPose(activePose);

    // Hips height & crouch squat (articulated knees squat cleanly without burying feet)
    const crouchDropFrac = layout.hasShins ? 0.36 : 0.32;
    hips.position.y = ridingSheep
      ? baseHipsY * 0.90 + (grounded ? bob : 0.03)
      : baseHipsY - crouchBlend * (baseHipsY * crouchDropFrac) + bob + airBlend * 0.06;
    const hipTwist = ridingSheep
      ? 0
      : Math.cos(gaitPhase) * (sprinting ? 0.11 : 0.07) * speedBlend * (1 - airBlend);
    hips.rotation.y = hipTwist;

    // Spine lean (model faces -Z, so negative X rotation leans forward) + subtle counter-twist
    const idleTime = performance.now() * 0.0026;
    const idleBreath = Math.sin(idleTime) * 0.024;
    spine.rotation.x = -(
      crouchBlend * 0.32 +
      ((sprinting || ridingSheep) && speedBlend > 0.4 ? 0.20 : 0) +
      idleBreath
    );
    spine.rotation.y = -hipTwist * 0.62;

    // Head tracks player's vertical look pitch cleanly (+pitch looks up toward +Y/-Z)
    head.rotation.x = THREE.MathUtils.clamp(pitch * 0.68, -0.75, 0.75) - spine.rotation.x * 0.45;
    head.rotation.y = -hipTwist * 0.25;
    nameSprite.position.y =
      (nameBaseY - crouchBlend * 0.55) * activePose.scale + activePose.posY;

    // Legs (seated straddle on sheep, or walk/sprint/crouch stride)
    if (ridingSheep) {
      leftLeg.rotation.x = 0.78 + bob * 0.35;
      rightLeg.rotation.x = 0.78 + bob * 0.35;
      leftLeg.rotation.z = -0.32;
      rightLeg.rotation.z = 0.32;
      leftShin.rotation.x = layout.hasShins ? -0.92 : 0;
      rightShin.rotation.x = layout.hasShins ? -0.92 : 0;
    } else {
      leftLeg.rotation.z = 0;
      rightLeg.rotation.z = 0;
      if (layout.hasShins) {
        const crouchThighTilt = crouchBlend * 0.64;
        leftLeg.rotation.x = stride * swingAmp + crouchThighTilt + airBlend * 0.42;
        rightLeg.rotation.x = -stride * swingAmp + crouchThighTilt - airBlend * 0.22;

        const leftSwingKnee = -Math.max(0, Math.sin(gaitPhase + 0.65)) * (sprinting ? 0.98 : 0.60) * speedBlend;
        const rightSwingKnee = -Math.max(0, -Math.sin(gaitPhase + 0.65)) * (sprinting ? 0.98 : 0.60) * speedBlend;
        const crouchKnee = -crouchBlend * 1.12;
        const idleKnee = -0.04 * (1 - speedBlend);
        leftShin.rotation.x = THREE.MathUtils.clamp(
          leftSwingKnee + crouchKnee + idleKnee - airBlend * 0.72,
          -1.55,
          0,
        );
        rightShin.rotation.x = THREE.MathUtils.clamp(
          rightSwingKnee + crouchKnee + idleKnee - airBlend * 0.44,
          -1.55,
          0,
        );
      } else {
        const crouchKneeTilt = crouchBlend * 0.58;
        leftLeg.rotation.x = stride * swingAmp + crouchKneeTilt + airBlend * 0.38;
        rightLeg.rotation.x = -stride * swingAmp + crouchKneeTilt - airBlend * 0.28;
        leftShin.rotation.x = 0;
        rightShin.rotation.x = 0;
      }
    }

    // Arms (opposite swing + raised aiming/weapon hold pose forward toward -Z + A-pose rest correction)
    const holdingGun =
      heldKind === 'watergun' || heldKind === 'woodgun' || heldKind === 'nerfgun';
    const holdingUtility = Boolean(heldKind) && !holdingGun;
    const armAimLift = aiming ? 1.15 : holdingGun ? 0.84 : holdingUtility ? 0.55 : 0;
    const idleArmSway = Math.cos(idleTime) * 0.015 * (1 - speedBlend);

    leftArm.rotation.x =
      -stride * swingAmp * 0.85 +
      (aiming ? 0.68 + THREE.MathUtils.clamp(pitch * 0.45, -0.5, 0.5) : 0.05 * (1 - speedBlend)) +
      airBlend * 0.34 -
      crouchBlend * 0.14;
    rightArm.rotation.x =
      armAimLift +
      (holdingGun
        ? THREE.MathUtils.clamp(pitch * 0.65, -0.7, 0.7)
        : stride * swingAmp * 0.75 + 0.05 * (1 - speedBlend)) +
      airBlend * 0.26;

    // Euler order is 'XYZ', so Z rotation pulls A-pose arms cleanly down to sides before X forward pitch
    const armRestIdleZ = restFixZ + 0.04 + idleArmSway;
    const armAirSpreadZ = airBlend * 0.16;
    leftArm.rotation.z =
      (aiming ? restFixZ * 0.85 + 0.22 : armRestIdleZ) - armAirSpreadZ;
    rightArm.rotation.z =
      -(holdingGun || aiming ? restFixZ * 0.85 + 0.14 : armRestIdleZ) + armAirSpreadZ;

    if (layout.hasForearms) {
      const baseElbow = 0.20;
      const leftElbowSwing =
        Math.max(0, -stride) * (sprinting ? 0.85 : 0.42) * speedBlend * (1 - airBlend);
      const rightElbowSwing =
        Math.max(0, stride) * (sprinting ? 0.85 : 0.42) * speedBlend * (1 - airBlend);

      leftForearm.rotation.x = aiming
        ? 0.56
        : THREE.MathUtils.clamp(baseElbow + leftElbowSwing + airBlend * 0.25, 0, 1.35);
      rightForearm.rotation.x =
        holdingGun || aiming
          ? 0.24
          : holdingUtility
            ? 0.42
            : THREE.MathUtils.clamp(baseElbow + rightElbowSwing + airBlend * 0.25, 0, 1.35);
    } else {
      leftForearm.rotation.x = 0;
      rightForearm.rotation.x = 0;
    }

    heldVisual.setHeldKind(eliminated ? null : heldKind);
  };

  const _headWorld = new THREE.Vector3();
  const getHitVolumes = (
    outHeadCenter: THREE.Vector3,
    outBodyStart: THREE.Vector3,
    outBodyEnd: THREE.Vector3,
  ) => {
    const activeScale = lastRidingSheep ? sheepRiderPose.scale : currentPose.scale;
    root.updateMatrixWorld(true);
    head.getWorldPosition(_headWorld);
    outHeadCenter.set(
      _headWorld.x,
      _headWorld.y + layout.headHitOffset * activeScale,
      _headWorld.z,
    );

    const feetY = root.position.y;
    outBodyStart.set(root.position.x, feetY + 0.24, root.position.z);
    outBodyEnd.set(
      root.position.x,
      Math.max(feetY + 0.55, outHeadCenter.y - 0.18),
      root.position.z,
    );

    return {
      headRadius: layout.headHitRadius * activeScale,
      bodyRadius: layout.bodyHitRadius * activeScale,
    };
  };

  const setPose = (pose: HeldPose) => {
    currentPose = { ...pose };
    if (!lastRidingSheep) {
      applyModelPivotPose(currentPose);
      nameSprite.position.y = (nameBaseY - crouchBlend * 0.55) * currentPose.scale + currentPose.posY;
    }
  };

  const setSheepRiderPose = (pose: HeldPose) => {
    sheepRiderPose = { ...pose };
    if (lastRidingSheep) {
      applyModelPivotPose(sheepRiderPose);
      nameSprite.position.y =
        (nameBaseY - crouchBlend * 0.55) * sheepRiderPose.scale + sheepRiderPose.posY;
    }
  };

  const setSheepModelPose = (pose: HeldPose) => {
    sheepRig?.setModelPose(pose);
  };

  const setSlimeEncased = (active: boolean) => {
    slimeActive = active;
    if (active) ensureSlimeVisual();
    if (slimeGroup) slimeGroup.visible = active;
  };

  const setCryoEncased = (active: boolean) => {
    cryoActive = active;
    if (active) ensureCryoVisual();
    if (cryoMesh) cryoMesh.visible = active;
  };

  const dispose = () => {
    heldVisual.dispose();
    sheepRig?.dispose();
    slimeOuterMat?.dispose();
    slimeInnerMat?.dispose();
    cryoMat?.dispose();
    root.removeFromParent();
    tagTexture.dispose();
    spriteMat.dispose();
  };

  return {
    root,
    skinnedMesh,
    skeleton,
    hips,
    spine,
    head,
    leftLeg,
    rightLeg,
    leftArm,
    rightArm,
    leftShin,
    rightShin,
    leftForearm,
    rightForearm,
    nameSprite,
    updateNameTag,
    updateAnimation,
    getHitVolumes,
    setPose,
    setSheepRiderPose,
    setSheepModelPose,
    setSlimeEncased,
    setCryoEncased,
    dispose,
  };
}

const SHARED_SLIME_BLOB_GEO = new THREE.SphereGeometry(1, 16, 12);
const SHARED_SLIME_BUBBLE_GEO = new THREE.SphereGeometry(1, 8, 6);
const SHARED_CRYO_CRYSTAL_GEO = new THREE.OctahedronGeometry(1, 0);
