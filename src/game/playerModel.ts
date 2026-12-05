import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import characterUrl from './Objet/personnage/personage_oscar_et_diana_35.glb?url';
import type { HeldPose } from './types';

export const DEFAULT_CHARACTER_POSE: HeldPose = {
  posX: 0,
  posY: 0,
  posZ: 0,
  rotX: 0,
  rotY: 0,
  rotZ: 0,
  scale: 1,
};

export interface CharacterPrototype {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  height: number;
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
  nameSprite: THREE.Sprite;
  updateNameTag: (name: string, pain: number, maxPain: number) => void;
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
  ) => void;
  getHitVolumes: (
    outHeadCenter: THREE.Vector3,
    outBodyStart: THREE.Vector3,
    outBodyEnd: THREE.Vector3,
  ) => { headRadius: number; bodyRadius: number };
  setPose: (pose: HeldPose) => void;
  dispose: () => void;
}

const STAND_HEIGHT = 1.72;

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(1e-5, edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

let cachedProtoPromise: Promise<CharacterPrototype> | null = null;

export async function loadCharacterPrototype(
  maxAnisotropy: number,
): Promise<CharacterPrototype> {
  if (cachedProtoPromise) return cachedProtoPromise;

  cachedProtoPromise = (async () => {
    const loader = new GLTFLoader();
    const gltf = await loader.loadAsync(characterUrl);
    const raw = gltf.scene;

    const geometries: THREE.BufferGeometry[] = [];
    const partBones: number[] = [];
    let chosenMaterial: THREE.Material | null = null;

    const inferBoneFromAncestors = (obj: THREE.Object3D): number => {
      let cur: THREE.Object3D | null = obj;
      while (cur) {
        const n = cur.name;
        if (/head|hat/i.test(n)) return 2;
        if (/left\s*leg/i.test(n)) return 3;
        if (/right\s*leg/i.test(n)) return 4;
        if (/left\s*arm/i.test(n)) return 5;
        if (/right\s*arm/i.test(n)) return 6;
        if (/body/i.test(n)) return 1;
        cur = cur.parent;
      }
      return -1;
    };

    raw.updateMatrixWorld(true);
    raw.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        const mesh = child as THREE.Mesh;
        const g = mesh.geometry.clone();
        g.applyMatrix4(mesh.matrixWorld);
        if (!g.attributes.normal) {
          g.computeVertexNormals();
        }
        const assignedBone = inferBoneFromAncestors(mesh);
        const count = g.attributes.position.count;
        for (let i = 0; i < count; i++) {
          partBones.push(assignedBone);
        }
        geometries.push(g);

        if (!chosenMaterial) {
          const srcMat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
          if (srcMat) {
            const cloned = srcMat.clone();
            const std = cloned as THREE.MeshStandardMaterial;
            if (std.map) {
              std.map.anisotropy = Math.min(4, maxAnisotropy);
              std.map.needsUpdate = true;
            }
            std.side = THREE.DoubleSide;
            std.roughness = std.roughness ?? 0.68;
            std.needsUpdate = true;
            chosenMaterial = cloned;
          }
        }
      }
    });

    if (geometries.length === 0) {
      throw new Error('Aucun maillage trouvé dans le modèle du personnage.');
    }

    const merged =
      geometries.length === 1 ? geometries[0] : mergeGeometries(geometries, false);
    if (!merged) {
      throw new Error('Impossible de fusionner le maillage du personnage.');
    }
    if (geometries.length > 1) {
      for (const g of geometries) g.dispose();
    }

    // Model is already Y-up and faces -Z; normalize scale to STAND_HEIGHT with feet at Y=0
    merged.computeBoundingBox();
    const box = merged.boundingBox!;
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const scale = STAND_HEIGHT / Math.max(0.001, size.y);

    const alignMat = new THREE.Matrix4().makeTranslation(
      -center.x,
      -box.min.y,
      -center.z,
    );
    const scaleMat = new THREE.Matrix4().makeScale(scale, scale, scale);
    merged.applyMatrix4(alignMat);
    merged.applyMatrix4(scaleMat);
    merged.computeVertexNormals();
    merged.computeBoundingBox();

    // Compute procedural anatomical skin weights for our 7-bone rig:
    // 0: hips, 1: spine, 2: head, 3: leftLeg, 4: rightLeg, 5: leftArm, 6: rightArm
    const pos = merged.attributes.position;
    const vertCount = pos.count;
    const skinIndices = new Uint16Array(vertCount * 4);
    const skinWeights = new Float32Array(vertCount * 4);

    for (let i = 0; i < vertCount; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const absX = Math.abs(x);
      const taggedBone = partBones[i] ?? -1;

      const w = [0, 0, 0, 0, 0, 0, 0];

      if (taggedBone === 2 || taggedBone === 3 || taggedBone === 4 || taggedBone === 5 || taggedBone === 6) {
        w[taggedBone] = 1;
      } else if (taggedBone === 1) {
        const spineT = smoothstep(0.64, 0.88, y);
        w[1] = spineT;
        w[0] = 1 - spineT;
      } else if (y < 0.72) {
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
        if (x < 0) {
          w[5] = armBlend;
        } else {
          w[6] = armBlend;
        }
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

      const pairs = w
        .map((weight, boneIdx) => ({ boneIdx, weight }))
        .filter((p) => p.weight > 1e-4)
        .sort((a, b) => b.weight - a.weight)
        .slice(0, 4);

      let sum = 0;
      for (const p of pairs) sum += p.weight;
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

    merged.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
    merged.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));

    if (!chosenMaterial) {
      chosenMaterial = new THREE.MeshStandardMaterial({
        color: 0xff4c12,
        roughness: 0.65,
        metalness: 0.05,
        side: THREE.DoubleSide,
      });
    }

    return {
      geometry: merged,
      material: chosenMaterial,
      height: STAND_HEIGHT,
    };
  })();

  return cachedProtoPromise;
}

export function createPlayerRigInstance(
  proto: CharacterPrototype,
  isSoftwareGl: boolean,
): PlayerRigInstance {
  const root = new THREE.Group();

  const hips = new THREE.Bone();
  hips.position.set(0, 0.64, 0);

  const spine = new THREE.Bone();
  spine.position.set(0, 0.30, 0);
  hips.add(spine);

  const head = new THREE.Bone();
  head.position.set(0, 0.32, 0);
  spine.add(head);

  const leftLeg = new THREE.Bone();
  leftLeg.position.set(-0.10, -0.01, 0);
  hips.add(leftLeg);

  const rightLeg = new THREE.Bone();
  rightLeg.position.set(0.10, -0.01, 0);
  hips.add(rightLeg);

  const leftArm = new THREE.Bone();
  leftArm.position.set(-0.26, 0.21, 0);
  spine.add(leftArm);

  const rightArm = new THREE.Bone();
  rightArm.position.set(0.26, 0.21, 0);
  spine.add(rightArm);

  const bones = [hips, spine, head, leftLeg, rightLeg, leftArm, rightArm];
  const skeleton = new THREE.Skeleton(bones);

  const mat = proto.material.clone();
  const skinnedMesh = new THREE.SkinnedMesh(proto.geometry, mat);
  skinnedMesh.castShadow = !isSoftwareGl;
  skinnedMesh.receiveShadow = true;
  skinnedMesh.frustumCulled = false;
  skinnedMesh.raycast = () => {};
  skinnedMesh.add(hips);
  skinnedMesh.bind(skeleton);

  // Normalized character model already faces -Z (camera yaw=0 forward direction)
  const modelPivot = new THREE.Group();
  let currentPose: HeldPose = { ...DEFAULT_CHARACTER_POSE };
  const applyModelPivotPose = () => {
    modelPivot.position.set(currentPose.posX, currentPose.posY, currentPose.posZ);
    modelPivot.rotation.set(
      THREE.MathUtils.degToRad(currentPose.rotX),
      THREE.MathUtils.degToRad(currentPose.rotY),
      THREE.MathUtils.degToRad(currentPose.rotZ),
      'YXZ',
    );
    modelPivot.scale.setScalar(currentPose.scale);
  };
  applyModelPivotPose();
  modelPivot.add(skinnedMesh);
  root.add(modelPivot);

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
  const nameSprite = new THREE.Sprite(spriteMat);
  nameSprite.scale.set(1.15, 0.30, 1);
  nameSprite.position.set(0, 2.02, 0);
  nameSprite.raycast = () => {};
  root.add(nameSprite);

  let lastTagKey = '';
  const updateNameTag = (name: string, pain: number, maxPain: number) => {
    const key = `${name}|${pain}|${maxPain}`;
    if (key === lastTagKey) return;
    lastTagKey = key;

    tagCtx.clearRect(0, 0, tagCanvas.width, tagCanvas.height);

    // Rounded badge backdrop
    tagCtx.fillStyle = 'rgba(10, 15, 25, 0.78)';
    tagCtx.beginPath();
    tagCtx.roundRect(14, 6, 228, 54, 12);
    tagCtx.fill();
    tagCtx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
    tagCtx.lineWidth = 2;
    tagCtx.stroke();

    // Name text
    tagCtx.fillStyle = '#f8fafc';
    tagCtx.font = 'bold 24px system-ui, -apple-system, sans-serif';
    tagCtx.textAlign = 'center';
    tagCtx.textBaseline = 'middle';
    tagCtx.fillText(name.slice(0, 16), 128, 25);

    // Mini pain bar (0..200)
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
  ) => {
    if (eliminated) {
      root.visible = false;
      return;
    }
    root.visible = true;

    crouchBlend = THREE.MathUtils.damp(crouchBlend, crouching ? 1 : 0, 14, dt);
    airBlend = THREE.MathUtils.damp(airBlend, grounded ? 0 : 1, 14, dt);
    const movingRatio = Math.min(1, horizSpeed / 5.2);
    speedBlend = THREE.MathUtils.damp(speedBlend, movingRatio, 12, dt);

    const strideRate = sprinting ? 14.5 : crouching ? 7.5 : 10.5;
    if (horizSpeed > 0.25 && grounded) {
      gaitPhase += dt * strideRate * (0.45 + 0.55 * Math.min(1.5, horizSpeed / 5.5));
    } else if (grounded) {
      // Gently return toward neutral stride when idle
      gaitPhase += dt * 1.8;
    }

    const swingAmp = (sprinting ? 0.85 : crouching ? 0.45 : 0.62) * speedBlend * (1 - airBlend * 0.75);
    const stride = Math.sin(gaitPhase);
    const bob = Math.abs(Math.sin(gaitPhase)) * (sprinting ? 0.065 : 0.035) * speedBlend * (1 - airBlend);

    // Hips height & crouch squat
    hips.position.y = 0.64 - crouchBlend * 0.34 + bob + airBlend * 0.06;
    hips.rotation.y = Math.cos(gaitPhase) * 0.07 * speedBlend;

    // Spine lean (model faces -Z, so negative X rotation leans forward)
    const idleBreath = Math.sin(performance.now() * 0.0028) * 0.025;
    spine.rotation.x =
      -(crouchBlend * 0.34 + (sprinting && speedBlend > 0.4 ? 0.18 : 0) + idleBreath);

    // Head tracks player's vertical look pitch cleanly (+pitch looks up toward +Y/-Z)
    head.rotation.x = THREE.MathUtils.clamp(pitch * 0.68, -0.75, 0.75) - spine.rotation.x * 0.45;
    nameSprite.position.y = (2.02 - crouchBlend * 0.60) * currentPose.scale + currentPose.posY;

    // Legs (walk / sprint / crouch bend / airborne tuck)
    const crouchKneeTilt = crouchBlend * 0.58;
    leftLeg.rotation.x = stride * swingAmp + crouchKneeTilt + airBlend * 0.38;
    rightLeg.rotation.x = -stride * swingAmp + crouchKneeTilt - airBlend * 0.28;

    // Arms (opposite swing + raised aiming/weapon hold pose forward toward -Z)
    const holdingGun =
      heldKind === 'watergun' || heldKind === 'woodgun' || heldKind === 'nerfgun';
    const armAimLift = aiming ? 1.15 : holdingGun ? 0.82 : heldKind ? 0.55 : 0;

    leftArm.rotation.x =
      -stride * swingAmp * 0.85 +
      (aiming ? 0.45 : 0) +
      airBlend * 0.35 -
      crouchBlend * 0.15;
    rightArm.rotation.x =
      armAimLift +
      (holdingGun ? THREE.MathUtils.clamp(pitch * 0.65, -0.7, 0.7) : stride * swingAmp * 0.7) +
      airBlend * 0.25;
    rightArm.rotation.z = holdingGun ? -0.14 : -0.06;
    leftArm.rotation.z = aiming ? 0.22 : 0.06;
  };

  const _headWorld = new THREE.Vector3();
  const getHitVolumes = (
    outHeadCenter: THREE.Vector3,
    outBodyStart: THREE.Vector3,
    outBodyEnd: THREE.Vector3,
  ) => {
    root.updateMatrixWorld(true);
    head.getWorldPosition(_headWorld);
    // Head center sits ~0.16m above the neck/head bone pivot
    outHeadCenter.set(_headWorld.x, _headWorld.y + 0.14, _headWorld.z);

    const feetY = root.position.y;
    outBodyStart.set(root.position.x, feetY + 0.24, root.position.z);
    outBodyEnd.set(
      root.position.x,
      Math.max(feetY + 0.55, outHeadCenter.y - 0.18),
      root.position.z,
    );

    return {
      headRadius: 0.23,
      bodyRadius: 0.30,
    };
  };

  const setPose = (pose: HeldPose) => {
    currentPose = { ...pose };
    applyModelPivotPose();
    nameSprite.position.y = (2.02 - crouchBlend * 0.60) * currentPose.scale + currentPose.posY;
  };

  const dispose = () => {
    root.removeFromParent();
    mat.dispose();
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
    nameSprite,
    updateNameTag,
    updateAnimation,
    getHitVolumes,
    setPose,
    dispose,
  };
}
