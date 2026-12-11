import * as THREE from 'three';
import { loadCachedGltf } from './assetCache';
import {
  cloneObjectHierarchyIterative,
  computeIterativeBox3,
  optimizeObjectMaterialsAndTextures,
  traverseIterative,
} from './gltfUtils';
import cutUrl from './Objet/utiliter/cut.glb?url';
import watergunUrl from './Objet/utiliter/watergun.glb?url';
import woodgunUrl from './Objet/utiliter/woodgun.glb?url';
import nerfUrl from './Objet/utiliter/nerf_jolt_pistol.glb?url';
import bombUrl from './Objet/utiliter/bomb.glb?url';
import dartUrl from './Objet/utiliter/dart.glb?url';
import fakeGrenadeUrl from './Objet/utiliter/Fakegrenade.glb?url';
import droneUrl from './Objet/utiliter/drone-craft.glb?url';

export type ThirdPersonItemKind =
  | 'knife'
  | 'watergun'
  | 'woodgun'
  | 'nerfgun'
  | 'bomb'
  | 'dart'
  | 'fakegrenade'
  | 'drone';

interface ItemSpec {
  url: string;
  targetSize: number;
  /** Canonical alignment onto (+Z forward, +Y up) before attaching to forearm */
  preRotDeg: [number, number, number];
  offset: [number, number, number];
  /** Forearm space rotation: (+68°, 180°, 0) aims canonical +Z strictly forward (-Z character) with +Y up */
  rotDeg: [number, number, number];
}

const ITEM_SPECS: Record<ThirdPersonItemKind, ItemSpec> = {
  knife: {
    url: cutUrl,
    targetSize: 0.34,
    preRotDeg: [0, 90, 0], // raw blade (-X) -> +Z forward
    offset: [0.01, -0.23, -0.05],
    rotDeg: [60, 180, 0],
  },
  watergun: {
    url: watergunUrl,
    targetSize: 0.36,
    preRotDeg: [0, 0, 0], // barrel already +Z
    offset: [0.01, -0.24, -0.06],
    rotDeg: [66, 180, 0],
  },
  woodgun: {
    url: woodgunUrl,
    targetSize: 0.34,
    preRotDeg: [0, 90, 0], // raw barrel (-X) -> +Z forward
    offset: [0.01, -0.24, -0.06],
    rotDeg: [66, 180, 0],
  },
  nerfgun: {
    url: nerfUrl,
    targetSize: 0.28,
    preRotDeg: [0, 0, 0], // barrel already +Z
    offset: [0.01, -0.23, -0.05],
    rotDeg: [66, 180, 0],
  },
  bomb: {
    url: bombUrl,
    targetSize: 0.22,
    preRotDeg: [0, 0, 0],
    offset: [0.01, -0.23, -0.05],
    rotDeg: [48, 180, 0],
  },
  fakegrenade: {
    url: fakeGrenadeUrl,
    targetSize: 0.22,
    preRotDeg: [0, 0, 0],
    offset: [0.01, -0.23, -0.05],
    rotDeg: [48, 180, 0],
  },
  dart: {
    url: dartUrl,
    targetSize: 0.24,
    preRotDeg: [0, 180, 0], // raw sharp needle (-Z) -> +Z forward
    offset: [0.01, -0.23, -0.05],
    rotDeg: [62, 180, 0],
  },
  drone: {
    url: droneUrl,
    targetSize: 0.30,
    preRotDeg: [0, 0, 0],
    offset: [0.01, -0.25, -0.07],
    rotDeg: [52, 180, 0],
  },
};

const prototypeCache = new Map<ThirdPersonItemKind, Promise<THREE.Group | null>>();

function normalizeHeldKind(kind: string | null): ThirdPersonItemKind | null {
  if (!kind) return null;
  if (kind.startsWith('bomb')) return 'bomb';
  if (
    kind === 'knife' ||
    kind === 'watergun' ||
    kind === 'woodgun' ||
    kind === 'nerfgun' ||
    kind === 'dart' ||
    kind === 'fakegrenade' ||
    kind === 'drone'
  ) {
    return kind;
  }
  return null;
}

function loadItemPrototype(kind: ThirdPersonItemKind): Promise<THREE.Group | null> {
  const existing = prototypeCache.get(kind);
  if (existing) return existing;

  const spec = ITEM_SPECS[kind];
  const job = loadCachedGltf(spec.url)
    .then(({ gltf }) => {
      const root = new THREE.Group();
      const raw = cloneObjectHierarchyIterative(gltf.scene);
      optimizeObjectMaterialsAndTextures(raw, 2, 256);

      const box = computeIterativeBox3(raw);
      const size = box.getSize(new THREE.Vector3());
      const center = box.getCenter(new THREE.Vector3());
      const maxDim = Math.max(size.x, size.y, size.z, 0.001);
      const scale = spec.targetSize / maxDim;

      raw.scale.setScalar(scale);
      raw.position.set(-center.x * scale, -center.y * scale, -center.z * scale);
      traverseIterative(raw, (obj) => {
        obj.raycast = () => {};
        if ((obj as THREE.Mesh).isMesh) {
          const m = obj as THREE.Mesh;
          m.castShadow = false;
          m.receiveShadow = false;
        }
      });

      const canonicalPivot = new THREE.Group();
      canonicalPivot.rotation.set(
        THREE.MathUtils.degToRad(spec.preRotDeg[0]),
        THREE.MathUtils.degToRad(spec.preRotDeg[1]),
        THREE.MathUtils.degToRad(spec.preRotDeg[2]),
        'YXZ',
      );
      canonicalPivot.add(raw);

      root.add(canonicalPivot);
      root.position.set(...spec.offset);
      root.rotation.set(
        THREE.MathUtils.degToRad(spec.rotDeg[0]),
        THREE.MathUtils.degToRad(spec.rotDeg[1]),
        THREE.MathUtils.degToRad(spec.rotDeg[2]),
        'YXZ',
      );
      return root;
    })
    .catch(() => null);

  prototypeCache.set(kind, job);
  return job;
}

export function warmThirdPersonHeldVisuals(): void {
  for (const kind of Object.keys(ITEM_SPECS) as ThirdPersonItemKind[]) {
    void loadItemPrototype(kind);
  }
}

export interface HeldVisualAttachment {
  anchor: THREE.Group;
  setHeldKind: (heldKind: string | null) => void;
  dispose: () => void;
}

/**
 * Attaches lightweight shared-geometry third-person weapon/item meshes to a character rig's
 * right hand so opponents visibly hold the exact weapon/item pointed forward in the right hand.
 */
export function createHeldVisualAttachment(rightForearm: THREE.Bone): HeldVisualAttachment {
  const anchor = new THREE.Group();
  anchor.name = 'ThirdPersonHeldAnchor';
  rightForearm.add(anchor);

  const spawnedByKind = new Map<ThirdPersonItemKind, THREE.Group>();
  const loadingKinds = new Set<ThirdPersonItemKind>();
  let currentKind: ThirdPersonItemKind | null = null;
  let disposed = false;

  const propFallback = new THREE.Mesh(
    new THREE.BoxGeometry(0.16, 0.16, 0.16),
    new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.6 }),
  );
  propFallback.position.set(0.01, -0.23, -0.05);
  propFallback.raycast = () => {};
  propFallback.visible = false;
  anchor.add(propFallback);

  const syncVisibility = () => {
    for (const [k, group] of spawnedByKind.entries()) {
      group.visible = k === currentKind;
    }
    propFallback.visible = false;
  };

  const setHeldKind = (rawKind: string | null) => {
    if (disposed) return;
    if (rawKind && rawKind.startsWith('prop:')) {
      currentKind = null;
      for (const group of spawnedByKind.values()) group.visible = false;
      propFallback.visible = true;
      return;
    }

    const kind = normalizeHeldKind(rawKind);
    if (kind === currentKind) {
      if (kind !== null) syncVisibility();
      return;
    }
    currentKind = kind;
    syncVisibility();

    if (!kind || spawnedByKind.has(kind) || loadingKinds.has(kind)) {
      return;
    }
    loadingKinds.add(kind);
    void loadItemPrototype(kind).then((proto) => {
      loadingKinds.delete(kind);
      if (disposed || !proto) return;
      const clone = cloneObjectHierarchyIterative(proto);
      clone.visible = currentKind === kind;
      anchor.add(clone);
      spawnedByKind.set(kind, clone);
    });
  };

  const dispose = () => {
    disposed = true;
    propFallback.geometry.dispose();
    (propFallback.material as THREE.Material).dispose();
    anchor.removeFromParent();
    spawnedByKind.clear();
  };

  return { anchor, setHeldKind, dispose };
}
