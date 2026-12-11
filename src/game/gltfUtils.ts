import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

/**
 * Stack-based iterative traversal so deep/cyclic GLTF hierarchies can never overflow the call stack.
 */
export function traverseIterative(
  root: THREE.Object3D,
  visit: (obj: THREE.Object3D) => void,
): void {
  const stack: THREE.Object3D[] = [root];
  const visited = new Set<THREE.Object3D>();
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (visited.has(node)) continue;
    visited.add(node);
    visit(node);
    for (let i = node.children.length - 1; i >= 0; i--) {
      stack.push(node.children[i]);
    }
  }
}

/**
 * Iterative world-matrix update (avoids deep recursive updateMatrixWorld calls).
 */
export function updateWorldMatricesIterative(root: THREE.Object3D): void {
  const stack: THREE.Object3D[] = [root];
  const visited = new Set<THREE.Object3D>();
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (visited.has(node)) continue;
    visited.add(node);
    node.updateMatrix();
    if (node.parent) {
      node.matrixWorld.multiplyMatrices(node.parent.matrixWorld, node.matrix);
    } else {
      node.matrixWorld.copy(node.matrix);
    }
    for (let i = node.children.length - 1; i >= 0; i--) {
      stack.push(node.children[i]);
    }
  }
}

/**
 * Iterative Box3 computation across all meshes & instanced meshes (safe for any scene depth).
 */
export function computeIterativeBox3(root: THREE.Object3D): THREE.Box3 {
  updateWorldMatricesIterative(root);
  const box = new THREE.Box3();
  const v = new THREE.Vector3();
  const instMat = new THREE.Matrix4();
  const worldMat = new THREE.Matrix4();

  traverseIterative(root, (obj) => {
    if (!(obj as THREE.Mesh).isMesh) return;
    const mesh = obj as THREE.Mesh;
    const pos = mesh.geometry?.attributes?.position;
    if (!pos) return;

    if ((mesh as THREE.InstancedMesh).isInstancedMesh) {
      const inst = mesh as THREE.InstancedMesh;
      for (let idx = 0; idx < inst.count; idx++) {
        inst.getMatrixAt(idx, instMat);
        worldMat.multiplyMatrices(mesh.matrixWorld, instMat);
        for (let i = 0; i < pos.count; i++) {
          v.fromBufferAttribute(pos, i).applyMatrix4(worldMat);
          if (Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)) {
            box.expandByPoint(v);
          }
        }
      }
      return;
    }

    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
      if (Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)) {
        box.expandByPoint(v);
      }
    }
  });

  if (box.isEmpty()) {
    box.set(new THREE.Vector3(-0.5, -0.5, -0.5), new THREE.Vector3(0.5, 0.5, 0.5));
  }
  return box;
}

/**
 * Iterative Object3D hierarchy clone sharing Geometry and Material references (low RAM, stack-safe).
 */
export function cloneObjectHierarchyIterative(source: THREE.Object3D): THREE.Group {
  const map = new Map<THREE.Object3D, THREE.Object3D>();
  const stack: THREE.Object3D[] = [source];
  const visited = new Set<THREE.Object3D>();

  while (stack.length > 0) {
    const node = stack.pop()!;
    if (visited.has(node)) continue;
    visited.add(node);

    const clonedNode = node.clone(false);
    map.set(node, clonedNode);
    if (node.parent && map.has(node.parent)) {
      map.get(node.parent)!.add(clonedNode);
    }
    for (let i = node.children.length - 1; i >= 0; i--) {
      stack.push(node.children[i]);
    }
  }

  const rootClone = map.get(source);
  if (rootClone instanceof THREE.Group) {
    return rootClone;
  }
  const wrapper = new THREE.Group();
  if (rootClone) {
    wrapper.add(rootClone);
  }
  return wrapper;
}

/**
 * Registers KHR_materials_pbrSpecularGlossiness so legacy Sketchfab GLBs (Fakegrenade, watergun, props)
 * render full diffuse textures instead of plain white fallback surfaces.
 */
export function registerExtendedGltfPlugins(loader: GLTFLoader): GLTFLoader {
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
  return loader;
}

export function createExtendedGltfLoader(): GLTFLoader {
  return registerExtendedGltfPlugins(new GLTFLoader());
}

const downscaledCanvasCache = new WeakMap<object, HTMLCanvasElement>();

function resizeImageToCanvas(
  img: CanvasImageSource & { width?: number; height?: number },
  maxDim: number,
): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const w = Number((img as { width?: number }).width ?? 0);
  const h = Number((img as { height?: number }).height ?? 0);
  if (!w || !h || (w <= maxDim && h <= maxDim)) return null;

  const existing = downscaledCanvasCache.get(img as object);
  if (existing && existing.width <= maxDim && existing.height <= maxDim) {
    return existing;
  }

  const ratio = Math.min(maxDim / w, maxDim / h);
  const targetW = Math.max(16, Math.round(w * ratio));
  const targetH = Math.max(16, Math.round(h * ratio));
  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0, targetW, targetH);
  downscaledCanvasCache.set(img as object, canvas);
  return canvas;
}

/**
 * Downscales oversized embedded GLTF textures in-place to cap VRAM usage in 4–10 player matches
 * while applying safe anisotropy and migrating emissive-only albedo textures when needed.
 */
export function optimizeObjectMaterialsAndTextures(
  root: THREE.Object3D,
  maxAnisotropy: number,
  maxTextureDim: number,
): void {
  const aniso = Math.min(4, Math.max(1, maxAnisotropy));
  const processedTextures = new Set<THREE.Texture>();

  const processTexture = (tex: THREE.Texture | null | undefined) => {
    if (!tex || processedTextures.has(tex)) return;
    processedTextures.add(tex);
    tex.anisotropy = aniso;

    const srcImg = tex.image as (CanvasImageSource & { width?: number; height?: number }) | undefined;
    if (srcImg && (srcImg.width || srcImg.height)) {
      const resized = resizeImageToCanvas(srcImg, maxTextureDim);
      if (resized) {
        tex.image = resized;
      }
    }
    tex.needsUpdate = true;
  };

  traverseIterative(root, (obj) => {
    if (!(obj as THREE.Mesh).isMesh) return;
    const mesh = obj as THREE.Mesh;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const mat of mats) {
      if (!mat) continue;
      const std = mat as THREE.MeshStandardMaterial;
      if (std.emissiveMap && !std.map) {
        std.map = std.emissiveMap;
        std.map.colorSpace = THREE.SRGBColorSpace;
        std.color.setHex(0xffffff);
        if (std.emissiveIntensity === 0) {
          std.emissiveIntensity = 0.15;
        }
      }
      processTexture(std.map);
      processTexture(std.emissiveMap);
      processTexture(std.normalMap);
      processTexture(std.roughnessMap);
      processTexture(std.metalnessMap);
      processTexture(std.aoMap);
      std.needsUpdate = true;
    }
  });
}

/**
 * Attaches cursor-target outline meshes safely using existing sub-mesh geometry
 * (never renders wireframe bounding-box cubes around items).
 */
export function attachSafeOutline(
  sourceMeshes: THREE.Mesh[],
  outlineMat: THREE.ShaderMaterial,
  _fallbackParent: THREE.Object3D,
  outlineMeshesOut: THREE.Mesh[],
  _disposablesOut?: { dispose: () => void }[],
  maxVertices = 160000,
): void {
  const budget = Math.max(maxVertices, 85000);
  const sorted = [...sourceMeshes].sort(
    (a, b) =>
      (b.geometry?.attributes?.position?.count ?? 0) -
      (a.geometry?.attributes?.position?.count ?? 0),
  );

  let usedVerts = 0;
  for (const mesh of sorted) {
    const count = mesh.geometry?.attributes?.position?.count ?? 0;
    if (count <= 0) continue;
    // Always allow at least the primary sub-mesh so every targetable object gets a clean silhouette outline
    if (outlineMeshesOut.length > 0 && usedVerts + count > budget) continue;
    usedVerts += count;
    if (!mesh.geometry.attributes.normal) {
      mesh.geometry.computeVertexNormals();
    }
    const ol = new THREE.Mesh(mesh.geometry, outlineMat);
    ol.visible = false;
    ol.castShadow = false;
    ol.receiveShadow = false;
    ol.raycast = () => {};
    mesh.add(ol);
    outlineMeshesOut.push(ol);
  }
}
