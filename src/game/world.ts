import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { loadCachedGltf } from './assetCache';
import {
  computeIterativeBox3,
  optimizeObjectMaterialsAndTextures,
  traverseIterative,
} from './gltfUtils';
import basketballMapUrl from './map/Basketball.glb?url';
import type { MapId } from './types';

const diningRoomMapGlob = import.meta.glob('./map/DiningRoom.{glb,GLB}', {
  eager: true,
  query: '?url',
  import: 'default',
}) as Record<string, string>;
const diningRoomMapUrl = Object.values(diningRoomMapGlob)[0] ?? null;

const cuisineMapGlob = import.meta.glob('./map/cuisine.{glb,GLB}', {
  eager: true,
  query: '?url',
  import: 'default',
}) as Record<string, string>;
const cuisineMapUrl = Object.values(cuisineMapGlob)[0] ?? null;

const squidGameMapGlob = import.meta.glob('./map/{squidgame,squidgamemap}.{glb,GLB}', {
  eager: true,
  query: '?url',
  import: 'default',
}) as Record<string, string>;
const squidGameMapUrl = Object.values(squidGameMapGlob)[0] ?? null;

export interface LoadedMap {
  mapId: MapId;
  model: THREE.Object3D;
  bvh: MeshBVH;
  colliderGeometry: THREE.BufferGeometry;
  bounds: THREE.Box3;
  spawnPoint: THREE.Vector3;
  isIndoor: boolean;
  fromCache: boolean;
  dispose: () => void;
}

const _ray = new THREE.Ray();
const _down = new THREE.Vector3(0, -1, 0);
const _up = new THREE.Vector3(0, 1, 0);

function updateWorldMatricesIterative(root: THREE.Object3D): void {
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

function findObjectByNameIterative(root: THREE.Object3D, name: string): THREE.Object3D | null {
  const stack: THREE.Object3D[] = [root];
  const visited = new Set<THREE.Object3D>();
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (visited.has(node)) continue;
    visited.add(node);
    if (node.name === name) return node;
    for (let i = node.children.length - 1; i >= 0; i--) {
      stack.push(node.children[i]);
    }
  }
  return null;
}

function computeObjectWorldBoundsIterative(root: THREE.Object3D): THREE.Box3 {
  updateWorldMatricesIterative(root);
  const bounds = new THREE.Box3();
  const v = new THREE.Vector3();
  const instMat = new THREE.Matrix4();
  const worldMat = new THREE.Matrix4();

  traverseIterative(root, (obj) => {
    if (!(obj as THREE.Mesh).isMesh) return;
    const mesh = obj as THREE.Mesh;
    const geo = mesh.geometry;
    const posAttr = geo?.attributes?.position;
    if (!posAttr) return;

    if ((mesh as THREE.InstancedMesh).isInstancedMesh) {
      const inst = mesh as THREE.InstancedMesh;
      const count = inst.count;
      for (let idx = 0; idx < count; idx++) {
        inst.getMatrixAt(idx, instMat);
        worldMat.multiplyMatrices(mesh.matrixWorld, instMat);
        for (let i = 0; i < posAttr.count; i++) {
          v.fromBufferAttribute(posAttr, i).applyMatrix4(worldMat);
          if (Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)) {
            bounds.expandByPoint(v);
          }
        }
      }
      return;
    }

    for (let i = 0; i < posAttr.count; i++) {
      v.fromBufferAttribute(posAttr, i).applyMatrix4(mesh.matrixWorld);
      if (Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)) {
        bounds.expandByPoint(v);
      }
    }
  });

  if (bounds.isEmpty()) {
    bounds.set(new THREE.Vector3(-15, 0, -15), new THREE.Vector3(15, 10, 15));
  }
  return bounds;
}

function buildUnifiedColliderGeometry(meshes: THREE.Mesh[]): THREE.BufferGeometry {
  const _a = new THREE.Vector3();
  const _b = new THREE.Vector3();
  const _c = new THREE.Vector3();
  const _instMat = new THREE.Matrix4();
  const _worldMat = new THREE.Matrix4();

  let maxFloatCount = 0;
  for (const mesh of meshes) {
    const geo = mesh.geometry;
    const pos = geo?.attributes?.position;
    if (!pos) continue;
    const idxCount = geo.index ? geo.index.count : pos.count;
    const drawStart = Math.max(0, geo.drawRange.start);
    const drawEnd =
      geo.drawRange.count === Infinity
        ? idxCount
        : Math.min(idxCount, drawStart + Math.max(0, geo.drawRange.count));
    const triCount = Math.floor(Math.max(0, drawEnd - drawStart) / 3);
    const instances = (mesh as THREE.InstancedMesh).isInstancedMesh
      ? Math.max(0, (mesh as THREE.InstancedMesh).count)
      : 1;
    maxFloatCount += triCount * instances * 9;
  }

  if (maxFloatCount <= 0) {
    const fallback = new THREE.BoxGeometry(30, 1, 30);
    fallback.translate(0, -0.5, 0);
    return fallback;
  }

  const outPositions = new Float32Array(maxFloatCount);
  let cursor = 0;
  const colBounds = new THREE.Box3();

  const pushMeshTris = (mesh: THREE.Mesh, mat: THREE.Matrix4) => {
    const geo = mesh.geometry;
    const pos = geo.attributes.position;
    const index = geo.index;
    const totalCount = index ? index.count : pos.count;
    const drawStart = Math.max(0, geo.drawRange.start);
    const drawEnd =
      geo.drawRange.count === Infinity
        ? totalCount
        : Math.min(totalCount, drawStart + Math.max(0, geo.drawRange.count));
    const flipWinding = mat.determinant() < 0;
    const skinned = (mesh as THREE.SkinnedMesh).isSkinnedMesh ? (mesh as THREE.SkinnedMesh) : null;

    for (let i = drawStart; i + 2 < drawEnd; i += 3) {
      const i0 = index ? index.getX(i) : i;
      const i1 = index ? index.getX(i + (flipWinding ? 2 : 1)) : i + (flipWinding ? 2 : 1);
      const i2 = index ? index.getX(i + (flipWinding ? 1 : 2)) : i + (flipWinding ? 1 : 2);

      if (skinned) {
        skinned.getVertexPosition(i0, _a);
        skinned.getVertexPosition(i1, _b);
        skinned.getVertexPosition(i2, _c);
      } else {
        _a.fromBufferAttribute(pos, i0);
        _b.fromBufferAttribute(pos, i1);
        _c.fromBufferAttribute(pos, i2);
      }
      _a.applyMatrix4(mat);
      _b.applyMatrix4(mat);
      _c.applyMatrix4(mat);

      if (
        !Number.isFinite(_a.x) ||
        !Number.isFinite(_a.y) ||
        !Number.isFinite(_a.z) ||
        !Number.isFinite(_b.x) ||
        !Number.isFinite(_b.y) ||
        !Number.isFinite(_b.z) ||
        !Number.isFinite(_c.x) ||
        !Number.isFinite(_c.y) ||
        !Number.isFinite(_c.z)
      ) {
        continue;
      }

      outPositions[cursor++] = _a.x;
      outPositions[cursor++] = _a.y;
      outPositions[cursor++] = _a.z;
      outPositions[cursor++] = _b.x;
      outPositions[cursor++] = _b.y;
      outPositions[cursor++] = _b.z;
      outPositions[cursor++] = _c.x;
      outPositions[cursor++] = _c.y;
      outPositions[cursor++] = _c.z;

      colBounds.expandByPoint(_a);
      colBounds.expandByPoint(_b);
      colBounds.expandByPoint(_c);
    }
  };

  for (const mesh of meshes) {
    const geo = mesh.geometry;
    if (!geo?.attributes?.position) continue;
    if ((mesh as THREE.InstancedMesh).isInstancedMesh) {
      const inst = mesh as THREE.InstancedMesh;
      for (let idx = 0; idx < inst.count; idx++) {
        inst.getMatrixAt(idx, _instMat);
        _worldMat.multiplyMatrices(mesh.matrixWorld, _instMat);
        pushMeshTris(mesh, _worldMat);
      }
    } else {
      pushMeshTris(mesh, mesh.matrixWorld);
    }
  }

  if (cursor === 0) {
    const fallback = new THREE.BoxGeometry(30, 1, 30);
    fallback.translate(0, -0.5, 0);
    return fallback;
  }

  const finalPositions = cursor === outPositions.length ? outPositions : outPositions.slice(0, cursor);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(finalPositions, 3));
  geometry.boundingBox = colBounds;
  return geometry;
}

function findSpawnPoint(
  model: THREE.Object3D,
  bvh: MeshBVH,
  bounds: THREE.Box3,
): { spawnPoint: THREE.Vector3; isIndoor: boolean } {
  const roadsObj = findObjectByNameIterative(model, 'Roads');
  const buildingsObj = findObjectByNameIterative(model, 'Buildings');
  const raycaster = new THREE.Raycaster();
  raycaster.near = 0.05;
  raycaster.far = Math.max(120, bounds.max.y - bounds.min.y + 40);

  const centerX = (bounds.min.x + bounds.max.x) * 0.5;
  const centerZ = (bounds.min.z + bounds.max.z) * 0.5;
  const centerY = (bounds.min.y + bounds.max.y) * 0.5;
  const topY = bounds.max.y + 10;

  if (roadsObj) {
    for (let r = 0; r <= 36; r += 2.5) {
      const steps = r === 0 ? 1 : 16;
      for (let i = 0; i < steps; i++) {
        const a = (i / steps) * Math.PI * 2;
        const px = centerX + Math.cos(a) * r;
        const pz = centerZ + Math.sin(a) * r;

        raycaster.set(new THREE.Vector3(px, topY, pz), _down);
        const roadHits = raycaster.intersectObject(roadsObj, true);
        if (roadHits.length === 0) continue;

        const roadY = roadHits[0].point.y;
        if (buildingsObj) {
          const bldHits = raycaster.intersectObject(buildingsObj, true);
          if (bldHits.length > 0 && bldHits[0].point.y > roadY - 0.5) {
            continue;
          }
        }
        return { spawnPoint: new THREE.Vector3(px, roadY + 0.08, pz), isIndoor: false };
      }
    }
  }

  // Try spawning inside an indoor space first (raycast from mid-height & upper-mid downward)
  const sizeX = bounds.max.x - bounds.min.x;
  const sizeZ = bounds.max.z - bounds.min.z;
  const probeHeights = [
    bounds.min.y + (bounds.max.y - bounds.min.y) * 0.55,
    bounds.min.y + (bounds.max.y - bounds.min.y) * 0.35,
    bounds.min.y + (bounds.max.y - bounds.min.y) * 0.75,
  ];

  for (const py of probeHeights) {
    for (let r = 0; r <= Math.min(sizeX, sizeZ) * 0.35; r += 1.2) {
      const steps = r === 0 ? 1 : 12;
      for (let i = 0; i < steps; i++) {
        const a = (i / steps) * Math.PI * 2;
        const px = centerX + Math.cos(a) * r;
        const pz = centerZ + Math.sin(a) * r;

        _ray.set(new THREE.Vector3(px, py, pz), _down);
        const floorHit = bvh.raycastFirst(_ray, THREE.DoubleSide);
        if (!floorHit) continue;

        // Verify at least 1.85m vertical clearance above floorHit
        _ray.set(new THREE.Vector3(px, floorHit.point.y + 0.15, pz), _up);
        const ceilHit = bvh.raycastFirst(_ray, THREE.DoubleSide);
        if (ceilHit && ceilHit.distance < 1.85) continue;

        const isIndoor = Boolean(ceilHit);
        return {
          spawnPoint: new THREE.Vector3(px, floorHit.point.y + 0.08, pz),
          isIndoor,
        };
      }
    }
  }

  // Fallback: top-down BVH raycast at center
  _ray.set(new THREE.Vector3(centerX, topY, centerZ), _down);
  const hit = bvh.raycastFirst(_ray, THREE.DoubleSide);
  if (hit) {
    return {
      spawnPoint: new THREE.Vector3(hit.point.x, hit.point.y + 0.1, hit.point.z),
      isIndoor: false,
    };
  }
  return { spawnPoint: new THREE.Vector3(centerX, centerY, centerZ), isIndoor: false };
}

export async function loadGameMap(
  scene: THREE.Scene,
  maxAnisotropy: number,
  isSoftwareGl: boolean,
  onProgress?: (loadedBytes: number, totalBytes: number, fromCache: boolean) => void,
  mapId: MapId = 'diningroom',
): Promise<LoadedMap> {
  let effectiveMapId: MapId = 'diningroom';
  if (mapId === 'squidgamemap') {
    effectiveMapId = squidGameMapUrl ? 'squidgamemap' : 'basketball';
  } else if (mapId === 'cuisine') {
    effectiveMapId = cuisineMapUrl ? 'cuisine' : 'diningroom';
  } else if (mapId === 'basketball' || !diningRoomMapUrl) {
    effectiveMapId = 'basketball';
  }

  const skyColor = new THREE.Color(
    effectiveMapId === 'squidgamemap'
      ? 0xc8c2df
      : effectiveMapId === 'basketball'
        ? 0x9bd2f5
        : effectiveMapId === 'cuisine'
          ? 0xf3e8d8
          : 0xc7d9e8,
  );
  scene.background = skyColor;
  scene.fog = new THREE.FogExp2(
    skyColor.getHex(),
    effectiveMapId === 'basketball'
      ? 0.0022
      : effectiveMapId === 'squidgamemap'
        ? 0.0024
        : 0.0026,
  );

  const hemi = new THREE.HemisphereLight(
    effectiveMapId === 'squidgamemap'
      ? 0xf5d0fe
      : effectiveMapId === 'cuisine'
        ? 0xfff3de
        : 0xd8e8f8,
    0x6a645a,
    effectiveMapId === 'basketball' || effectiveMapId === 'squidgamemap' ? 1.3 : 1.25,
  );
  hemi.position.set(0, 60, 0);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(
    0xfff3d8,
    effectiveMapId === 'basketball' || effectiveMapId === 'squidgamemap' ? 2.0 : 1.85,
  );
  sun.position.set(48, 68, 38);
  scene.add(sun);
  scene.add(sun.target);

  const fillLight = new THREE.DirectionalLight(0xb8d4f0, 0.72);
  fillLight.position.set(-40, 28, -42);
  scene.add(fillLight);

  const selectedMapUrl =
    effectiveMapId === 'squidgamemap'
      ? squidGameMapUrl!
      : effectiveMapId === 'cuisine'
        ? cuisineMapUrl!
        : effectiveMapId === 'basketball'
          ? basketballMapUrl
          : diningRoomMapUrl!;
  const { gltf, fromCache } = await loadCachedGltf(selectedMapUrl, { onProgress });
  const model = gltf.scene;

  const allMeshes: THREE.Mesh[] = [];
  const collisionMeshes: THREE.Mesh[] = [];

  optimizeObjectMaterialsAndTextures(model, maxAnisotropy, 1024);
  traverseIterative(model, (child) => {
    if ((child as THREE.Mesh).isMesh) {
      const mesh = child as THREE.Mesh;
      allMeshes.push(mesh);
      const isColliderOnly = /^COL_/i.test(mesh.name);
      if (isColliderOnly) {
        mesh.visible = false;
      }

      const isGroundLike =
        mesh.name === 'Terrain' || mesh.name === 'Roads' || mesh.name === 'Base';
      mesh.castShadow = !isSoftwareGl && !isColliderOnly && !isGroundLike;
      mesh.receiveShadow = !isColliderOnly;

      if (mesh.name !== 'Base') {
        collisionMeshes.push(mesh);
      }
    }
  });

  if (effectiveMapId === 'diningroom') {
    model.scale.setScalar(1.45);
  } else if (effectiveMapId === 'cuisine') {
    const rawBounds = computeIterativeBox3(model);
    const rawSize = rawBounds.getSize(new THREE.Vector3());
    const rawCenter = rawBounds.getCenter(new THREE.Vector3());
    const maxHoriz = Math.max(rawSize.x, rawSize.z, 0.01);
    const scaleFactor = maxHoriz < 14 ? 17.5 / maxHoriz : 1.8;
    model.scale.setScalar(scaleFactor);
    model.position.set(
      -rawCenter.x * scaleFactor,
      -rawBounds.min.y * scaleFactor - 0.5,
      -rawCenter.z * scaleFactor,
    );
  } else if (effectiveMapId === 'basketball') {
    const rawBounds = computeObjectWorldBoundsIterative(model);
    const rawCenter = rawBounds.getCenter(new THREE.Vector3());
    const scaleFactor = 2.75;
    model.scale.setScalar(scaleFactor);
    model.position.set(
      -rawCenter.x * scaleFactor,
      -rawBounds.min.y * scaleFactor - 0.5,
      -rawCenter.z * scaleFactor,
    );
  } else if (effectiveMapId === 'squidgamemap') {
    const rawBounds = computeObjectWorldBoundsIterative(model);
    const rawSize = rawBounds.getSize(new THREE.Vector3());
    const rawCenter = rawBounds.getCenter(new THREE.Vector3());
    const maxHoriz = Math.max(rawSize.x, rawSize.z, 0.01);
    const scaleFactor = maxHoriz < 14 ? 28 / maxHoriz : maxHoriz > 90 ? 48 / maxHoriz : 1;
    model.scale.setScalar(scaleFactor);
    model.position.set(
      -rawCenter.x * scaleFactor,
      -rawBounds.min.y * scaleFactor - 0.5,
      -rawCenter.z * scaleFactor,
    );
  }

  scene.add(model);
  const bounds = computeObjectWorldBoundsIterative(model);
  const center = bounds.getCenter(new THREE.Vector3());
  const size = bounds.getSize(new THREE.Vector3());

  // Build one unified single-group collider geometry + bounded BVH iteratively (no deep recursion)
  const colliderGeometry = buildUnifiedColliderGeometry(
    collisionMeshes.length > 0 ? collisionMeshes : allMeshes,
  );
  let bvh: MeshBVH;
  try {
    bvh = new MeshBVH(colliderGeometry, {
      maxDepth: 36,
      targetLeafSize: 16,
      verbose: false,
    });
  } catch {
    bvh = new MeshBVH(colliderGeometry, {
      maxDepth: 20,
      targetLeafSize: 64,
      verbose: false,
    });
  }

  const { spawnPoint, isIndoor } = findSpawnPoint(model, bvh, bounds);

  // Indoor scenes shouldn't have exterior roof shadow blocking the entire room
  if (!isSoftwareGl && !isIndoor) {
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    const halfExtent = Math.max(40, Math.max(size.x, size.z) * 0.55);
    sun.position.set(center.x + 48, center.y + 68, center.z + 38);
    sun.target.position.copy(center);
    sun.shadow.camera.near = 10;
    sun.shadow.camera.far = Math.max(200, halfExtent * 3);
    sun.shadow.camera.left = -halfExtent;
    sun.shadow.camera.right = halfExtent;
    sun.shadow.camera.top = halfExtent;
    sun.shadow.camera.bottom = -halfExtent;
    sun.shadow.bias = -0.0005;
    sun.shadow.normalBias = 0.03;
  } else if (isIndoor) {
    // Soft interior ambient fill so rooms with roofs remain clearly lit
    const interiorPoint = new THREE.PointLight(0xfff4e0, 2.5, Math.max(size.x, size.z) * 2.2, 1.2);
    interiorPoint.position.set(spawnPoint.x, spawnPoint.y + 2.4, spawnPoint.z);
    scene.add(interiorPoint);
  }

  const dispose = () => {
    colliderGeometry.dispose();
    traverseIterative(model, (child) => {
      if ((child as THREE.Mesh).isMesh) {
        const mesh = child as THREE.Mesh;
        mesh.geometry.dispose();
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const mat of mats) {
          if (!mat) continue;
          const std = mat as THREE.MeshStandardMaterial;
          std.map?.dispose();
          std.normalMap?.dispose();
          std.roughnessMap?.dispose();
          std.metalnessMap?.dispose();
          mat.dispose();
        }
      }
    });
  };

  return {
    mapId: effectiveMapId,
    model,
    bvh,
    colliderGeometry,
    bounds,
    spawnPoint,
    isIndoor,
    fromCache,
    dispose,
  };
}
