import * as THREE from 'three';
import { loadCachedGltf } from './assetCache';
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
  offset: [number, number, number];
  rotDeg: [number, number, number];
}

const ITEM_SPECS: Record<ThirdPersonItemKind, ItemSpec> = {
  knife: {
    url: cutUrl,
    targetSize: 0.32,
    offset: [0.02, -0.22, -0.08],
    rotDeg: [-75, 0, -10],
  },
  watergun: {
    url: watergunUrl,
    targetSize: 0.34,
    offset: [0.02, -0.22, -0.14],
    rotDeg: [-85, 180, 0],
  },
  woodgun: {
    url: woodgunUrl,
    targetSize: 0.32,
    offset: [0.02, -0.22, -0.14],
    rotDeg: [-85, 180, 0],
  },
  nerfgun: {
    url: nerfUrl,
    targetSize: 0.28,
    offset: [0.02, -0.22, -0.12],
    rotDeg: [-85, 180, 0],
  },
  bomb: {
    url: bombUrl,
    targetSize: 0.22,
    offset: [0.02, -0.23, -0.06],
    rotDeg: [0, 0, 0],
  },
  fakegrenade: {
    url: fakeGrenadeUrl,
    targetSize: 0.22,
    offset: [0.02, -0.23, -0.06],
    rotDeg: [0, 0, 0],
  },
  dart: {
    url: dartUrl,
    targetSize: 0.22,
    offset: [0.02, -0.22, -0.08],
    rotDeg: [-80, 0, 0],
  },
  drone: {
    url: droneUrl,
    targetSize: 0.30,
    offset: [0.02, -0.24, -0.10],
    rotDeg: [15, 0, 0],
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
      const raw = gltf.scene.clone(true);
      raw.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(raw);
      const size = box.getSize(new THREE.Vector3());
      const center = box.getCenter(new THREE.Vector3());
      const maxDim = Math.max(size.x, size.y, size.z, 0.001);
      const scale = spec.targetSize / maxDim;

      raw.scale.setScalar(scale);
      raw.position.set(-center.x * scale, -center.y * scale, -center.z * scale);
      raw.traverse((obj) => {
        obj.raycast = () => {};
        if ((obj as THREE.Mesh).isMesh) {
          (obj as THREE.Mesh).castShadow = false;
          (obj as THREE.Mesh).receiveShadow = false;
        }
      });

      root.add(raw);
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
 * Attaches lazy-cloned third-person weapon/item meshes to a character rig's right hand
 * so opponents visibly hold the exact weapon/item matching `heldKind`.
 */
export function createHeldVisualAttachment(rightForearm: THREE.Bone): HeldVisualAttachment {
  const anchor = new THREE.Group();
  anchor.name = 'ThirdPersonHeldAnchor';
  rightForearm.add(anchor);

  const spawnedByKind = new Map<ThirdPersonItemKind, THREE.Group>();
  const loadingKinds = new Set<ThirdPersonItemKind>();
  let currentKind: ThirdPersonItemKind | null = null;
  let disposed = false;

  // Pre-build a lightweight generic box fallback for randomProps
  const propFallback = new THREE.Mesh(
    new THREE.BoxGeometry(0.16, 0.16, 0.16),
    new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.6 }),
  );
  propFallback.position.set(0.02, -0.22, -0.08);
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
      const clone = proto.clone(true);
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
