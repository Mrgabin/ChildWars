import * as THREE from 'three';
import type { LoadedMap } from './world';

export interface RoomSpawnPools {
  floorSpots: THREE.Vector3[];
  tableSpots: THREE.Vector3[];
}

const _ray = new THREE.Ray();
const _down = new THREE.Vector3(0, -1, 0);
const _up = new THREE.Vector3(0, 1, 0);

export function shuffleInPlace<T>(items: T[]): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = items[i];
    items[i] = items[j];
    items[j] = tmp;
  }
  return items;
}

/**
 * Scans the walkable floor and elevated tabletops inside the loaded room,
 * returning freshly shuffled candidate pools on every call so items spawn
 * in different randomized locations each game.
 */
export function scanRoomSpawnPools(map: LoadedMap): RoomSpawnPools {
  const sp = map.spawnPoint;
  const floorSpots: THREE.Vector3[] = [];
  const tableSpots: THREE.Vector3[] = [];

  const minX = Math.max(map.bounds.min.x + 0.55, sp.x - 7.5);
  const maxX = Math.min(map.bounds.max.x - 0.55, sp.x + 7.5);
  const minZ = Math.max(map.bounds.min.z + 0.55, sp.z - 7.5);
  const maxZ = Math.min(map.bounds.max.z - 0.55, sp.z + 7.5);

  const step = 0.52;
  const probeY = sp.y + 1.6;
  const cornerChecks = [
    [0.14, 0.14],
    [-0.14, 0.14],
    [0.14, -0.14],
    [-0.14, -0.14],
  ] as const;
  const floorCornerChecks = [
    [0.24, 0.24],
    [-0.24, 0.24],
    [0.24, -0.24],
    [-0.24, -0.24],
  ] as const;

  for (let px = minX; px <= maxX; px += step) {
    for (let pz = minZ; pz <= maxZ; pz += step) {
      // Keep immediate spawn origin clear of items
      const distSpSq = (px - sp.x) * (px - sp.x) + (pz - sp.z) * (pz - sp.z);
      if (distSpSq < 0.72 * 0.72) continue;

      _ray.set(new THREE.Vector3(px, probeY, pz), _down);
      const hit = map.bvh.raycastFirst(_ray, THREE.DoubleSide);
      if (!hit) continue;

      const dy = hit.point.y - sp.y;
      _ray.set(new THREE.Vector3(px, hit.point.y + 0.1, pz), _up);
      const upHit = map.bvh.raycastFirst(_ray, THREE.DoubleSide);

      // Inside an indoor room, require a ceiling above so we don't spawn outside walls
      if (map.isIndoor && !upHit) continue;

      if (dy > 0.5 && dy < 1.15) {
        if (upHit && upHit.distance < 0.65) continue;

        let flatTable = true;
        for (const [cx, cz] of cornerChecks) {
          _ray.set(new THREE.Vector3(px + cx, probeY, pz + cz), _down);
          const cHit = map.bvh.raycastFirst(_ray, THREE.DoubleSide);
          if (!cHit || Math.abs(cHit.point.y - hit.point.y) > 0.1) {
            flatTable = false;
            break;
          }
        }
        if (flatTable) {
          tableSpots.push(hit.point.clone());
        }
      } else if (Math.abs(dy) <= 0.35) {
        if (upHit && upHit.distance < 1.55) continue;

        let clearFloor = true;
        for (const [cx, cz] of floorCornerChecks) {
          _ray.set(new THREE.Vector3(px + cx, hit.point.y + 0.85, pz + cz), _down);
          const cHit = map.bvh.raycastFirst(_ray, THREE.DoubleSide);
          if (!cHit || Math.abs(cHit.point.y - hit.point.y) > 0.18) {
            clearFloor = false;
            break;
          }
        }
        if (clearFloor) {
          floorSpots.push(hit.point.clone());
        }
      }
    }
  }

  shuffleInPlace(floorSpots);
  shuffleInPlace(tableSpots);
  return { floorSpots, tableSpots };
}

/**
 * Picks a randomized spot from the ordered list of pools while keeping at least
 * `minSeparation` meters from every spot in `avoidSpots`, then records the chosen spot.
 */
export function pickSeparatedSpot(
  orderedPools: THREE.Vector3[][],
  avoidSpots: THREE.Vector3[],
  minSeparation: number,
  fallback: THREE.Vector3,
): THREE.Vector3 {
  for (const sep of [minSeparation, minSeparation * 0.55, minSeparation * 0.25]) {
    const sepSq = sep * sep;
    for (const pool of orderedPools) {
      for (const candidate of pool) {
        const tooClose = avoidSpots.some((u) => {
          const dx = u.x - candidate.x;
          const dz = u.z - candidate.z;
          return dx * dx + dz * dz < sepSq;
        });
        if (!tooClose) {
          const chosen = candidate.clone();
          avoidSpots.push(chosen);
          return chosen;
        }
      }
    }
  }

  const chosen = fallback.clone();
  avoidSpots.push(chosen);
  return chosen;
}

export interface TableSpawnSpot {
  x: number;
  y: number;
  z: number;
  yaw: number;
}

/**
 * Computes a floor-level multiplayer spawn position around the dining table
 * (never on top of the table):
 * - 2 players: one at each end of the table, facing each other
 * - 3+ players: evenly dispersed around the table perimeter facing the center
 */
export function computeTableSpawnSpot(
  map: LoadedMap,
  slotIndex: number,
  totalPlayers: number,
): TableSpawnSpot {
  const count = Math.max(1, totalPlayers);
  const idx = ((slotIndex % count) + count) % count;

  // Center & perimeter around the DiningRoom table (x in [-7.5..0.5], z in [2.7..7.0], floor y ~ -5.8)
  const sp = map.spawnPoint;
  const cx = -3.5;
  const cz = 5.0;
  const angle =
    count <= 2
      ? idx === 0
        ? Math.PI
        : 0
      : Math.PI + (idx / count) * Math.PI * 2;

  const baseRx = 4.95;
  const baseRz = 3.25;
  const radialScaleOffsets = [1.0, 1.08, 0.92, 1.15];
  const angleOffsets = [0, 0.14, -0.14, 0.28, -0.28];

  const isClearFloorSpot = (px: number, pz: number): number | null => {
    if (
      px < map.bounds.min.x + 0.55 ||
      px > map.bounds.max.x - 0.55 ||
      pz < map.bounds.min.z + 0.55 ||
      pz > map.bounds.max.z - 0.55
    ) {
      return null;
    }

    // Raycast from just below tabletop level downward to guarantee floor placement (not on table)
    const probeY = sp.y + 1.6;
    _ray.set(new THREE.Vector3(px, probeY, pz), _down);
    const hit = map.bvh.raycastFirst(_ray, THREE.DoubleSide);
    if (!hit) return null;
    if (Math.abs(hit.point.y - sp.y) > 0.65) return null;

    // Require standing headroom
    _ray.set(new THREE.Vector3(px, hit.point.y + 0.15, pz), _up);
    const ceilHit = map.bvh.raycastFirst(_ray, THREE.DoubleSide);
    if (ceilHit && ceilHit.distance < 1.85) return null;

    // Check 4-point capsule clearance around player feet/torso
    const checkOffsets = [
      [0.36, 0],
      [-0.36, 0],
      [0, 0.36],
      [0, -0.36],
    ] as const;
    for (const [ox, oz] of checkOffsets) {
      _ray.set(new THREE.Vector3(px + ox, hit.point.y + 1.25, pz + oz), _down);
      const cHit = map.bvh.raycastFirst(_ray, THREE.DoubleSide);
      if (!cHit || Math.abs(cHit.point.y - hit.point.y) > 0.35) {
        return null;
      }
    }

    return hit.point.y + 0.08;
  };

  for (const dA of angleOffsets) {
    for (const rScale of radialScaleOffsets) {
      const a = angle + dA;
      const px = cx + Math.cos(a) * baseRx * rScale;
      const pz = cz + Math.sin(a) * baseRz * rScale;
      const floorY = isClearFloorSpot(px, pz);
      if (floorY !== null) {
        const yaw = Math.atan2(-(cx - px), -(cz - pz));
        return { x: px, y: floorY, z: pz, yaw };
      }
    }
  }

  // Fallback relative to map.spawnPoint if a different map is loaded
  const fallbackDist = 2.6;
  const fx = sp.x + Math.cos(angle) * fallbackDist;
  const fz = sp.z + Math.sin(angle) * fallbackDist;
  const fy = isClearFloorSpot(fx, fz) ?? sp.y;
  return {
    x: fx,
    y: fy,
    z: fz,
    yaw: Math.atan2(-(sp.x - fx), -(sp.z - fz)),
  };
}

