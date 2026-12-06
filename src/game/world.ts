import * as THREE from 'three';
import { MeshBVH, StaticGeometryGenerator } from 'three-mesh-bvh';
import { loadCachedGltf } from './assetCache';
import basketballMapUrl from './map/Basketball.glb?url';
import diningRoomMapUrl from './map/DiningRoom.glb?url';
import type { MapId } from './types';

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

function findSpawnPoint(
  model: THREE.Object3D,
  bvh: MeshBVH,
  bounds: THREE.Box3,
): { spawnPoint: THREE.Vector3; isIndoor: boolean } {
  const roadsObj = model.getObjectByName('Roads');
  const buildingsObj = model.getObjectByName('Buildings');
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
  const skyColor = new THREE.Color(mapId === 'basketball' ? 0x9bd2f5 : 0xc7d9e8);
  scene.background = skyColor;
  scene.fog = new THREE.FogExp2(skyColor.getHex(), mapId === 'basketball' ? 0.0022 : 0.0032);

  const hemi = new THREE.HemisphereLight(0xd8e8f8, 0x6a645a, mapId === 'basketball' ? 1.3 : 1.15);
  hemi.position.set(0, 60, 0);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(0xfff3d8, mapId === 'basketball' ? 2.0 : 1.85);
  sun.position.set(48, 68, 38);
  scene.add(sun);
  scene.add(sun.target);

  const fillLight = new THREE.DirectionalLight(0xb8d4f0, 0.65);
  fillLight.position.set(-40, 28, -42);
  scene.add(fillLight);

  const selectedMapUrl = mapId === 'basketball' ? basketballMapUrl : diningRoomMapUrl;
  const { gltf, fromCache } = await loadCachedGltf(selectedMapUrl, { onProgress });
  const model = gltf.scene;

  const collisionRoots: THREE.Object3D[] = [];

  model.traverse((child) => {
    if ((child as THREE.Mesh).isMesh) {
      const mesh = child as THREE.Mesh;
      const isColliderOnly = /^COL_/i.test(mesh.name);
      if (isColliderOnly) {
        mesh.visible = false;
      }

      const isGroundLike =
        mesh.name === 'Terrain' || mesh.name === 'Roads' || mesh.name === 'Base';
      mesh.castShadow = !isSoftwareGl && !isColliderOnly && !isGroundLike;
      mesh.receiveShadow = !isColliderOnly;

      if (mesh.name !== 'Base') {
        collisionRoots.push(mesh);
      }

      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats) {
        if (m && 'map' in m && m.map) {
          const tex = m.map as THREE.Texture;
          tex.anisotropy = Math.min(4, maxAnisotropy);
          tex.needsUpdate = true;
        }
      }
    }
  });

  if (mapId === 'basketball') {
    model.updateMatrixWorld(true);
    const rawBounds = new THREE.Box3().setFromObject(model);
    const rawCenter = rawBounds.getCenter(new THREE.Vector3());
    const scaleFactor = 2.15;
    model.scale.setScalar(scaleFactor);
    model.position.set(
      -rawCenter.x * scaleFactor,
      -rawBounds.min.y * scaleFactor - 0.5,
      -rawCenter.z * scaleFactor,
    );
  }

  scene.add(model);
  model.updateMatrixWorld(true);

  const bounds = new THREE.Box3().setFromObject(model);
  const center = bounds.getCenter(new THREE.Vector3());
  const size = bounds.getSize(new THREE.Vector3());

  // Merge positions into a single BVH for fast capsule collisions
  const generator = new StaticGeometryGenerator(
    collisionRoots.length > 0 ? collisionRoots : model,
  );
  generator.attributes = ['position'];
  generator.applyWorldTransforms = true;
  const colliderGeometry = generator.generate();
  const bvh = new MeshBVH(colliderGeometry);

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
    model.traverse((child) => {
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
    mapId,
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
