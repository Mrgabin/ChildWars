import * as THREE from 'three';
import type { LoadedMap } from './world';

const _raycaster = new THREE.Raycaster();
const _centerNdc = new THREE.Vector2(0, 0);
const _objPos = new THREE.Vector3();
const _toObj = new THREE.Vector3();
const _occlRay = new THREE.Ray();

export interface CursorPickupCandidate {
  camera: THREE.Camera;
  map: LoadedMap;
  meshPivot: THREE.Object3D;
  worldX: number;
  worldY: number;
  worldZ: number;
  maxRange: number;
  approxRadius: number;
}

/**
 * Evaluates whether a ground object is targeted by the player's crosshair,
 * allowing both exact mesh raycast hits and a generous proximity cone of
 * several centimeters around the object for fast-paced pickups.
 *
 * Returns a sortable priority score (lower is better), or null if out of reach/occluded:
 * - Direct crosshair hits return exact distance (0.05 .. maxRange)
 * - Proximity near-misses return >= 4.0 so direct hits always take precedence
 */
export function evaluateCursorPickup(c: CursorPickupCandidate): number | null {
  const dx = c.worldX - c.camera.position.x;
  const dy = c.worldY - c.camera.position.y;
  const dz = c.worldZ - c.camera.position.z;
  const broadLimit = c.maxRange + c.approxRadius + 0.45;
  if (dx * dx + dy * dy + dz * dz > broadLimit * broadLimit) {
    return null;
  }

  _raycaster.setFromCamera(_centerNdc, c.camera);
  _raycaster.near = 0.05;
  _raycaster.far = c.maxRange;

  const hits = _raycaster.intersectObject(c.meshPivot, true);
  if (hits.length > 0) {
    const hitDist = hits[0].distance;
    const mapHit = c.map.bvh.raycastFirst(_raycaster.ray, THREE.DoubleSide);
    if (!mapHit || mapHit.distance >= hitDist - 0.05) {
      return hitDist;
    }
  }

  _objPos.set(c.worldX, c.worldY, c.worldZ);
  _toObj.subVectors(_objPos, c.camera.position);
  const centerDist = _toObj.length();
  if (centerDist < 0.08 || centerDist > c.maxRange + c.approxRadius * 0.65) {
    return null;
  }

  const along = _toObj.dot(_raycaster.ray.direction);
  if (along <= 0.05) {
    return null;
  }

  const perpDist = Math.sqrt(Math.max(0, centerDist * centerDist - along * along));
  const effectiveRadius = Math.max(0.06, Math.min(0.42, c.approxRadius));
  const edgeDist = Math.max(0, perpDist - effectiveRadius);
  const toleranceMeters = Math.min(0.24, 0.13 + centerDist * 0.045);

  if (edgeDist > toleranceMeters) {
    return null;
  }

  _toObj.divideScalar(centerDist);
  _occlRay.set(c.camera.position, _toObj);
  const occlHit = c.map.bvh.raycastFirst(_occlRay, THREE.DoubleSide);
  if (occlHit && occlHit.distance < centerDist - effectiveRadius - 0.06) {
    return null;
  }

  return 4.0 + centerDist + edgeDist * 8.0;
}
