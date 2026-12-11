import * as THREE from 'three';
import type { LoadedMap } from './world';

export interface RoomSpawnPools {
  floorSpots: THREE.Vector3[];
  furnitureSpots: THREE.Vector3[];
  tableSpots: THREE.Vector3[];
}

export interface DiningRoomTableBudget {
  remaining: number;
}

const _ray = new THREE.Ray();
const _down = new THREE.Vector3(0, -1, 0);
const _up = new THREE.Vector3(0, 1, 0);

export function shuffleInPlace<T>(items: T[], rng: () => number = Math.random): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = items[i];
    items[i] = items[j];
    items[j] = tmp;
  }
  return items;
}

/**
 * Scans the walkable floor, furniture surfaces (chairs, nightstands, baskets, side tables),
 * and central dining tabletops inside the loaded room, returning freshly shuffled candidate pools.
 */
export function scanRoomSpawnPools(map: LoadedMap, rng: () => number = Math.random): RoomSpawnPools {
  const sp = map.spawnPoint;
  const floorSpots: THREE.Vector3[] = [];
  const furnitureSpots: THREE.Vector3[] = [];
  const tableSpots: THREE.Vector3[] = [];

  const minX = Math.max(map.bounds.min.x + 0.5, sp.x - 24.0);
  const maxX = Math.min(map.bounds.max.x - 0.5, sp.x + 24.0);
  const minZ = Math.max(map.bounds.min.z + 0.5, sp.z - 24.0);
  const maxZ = Math.min(map.bounds.max.z - 0.5, sp.z + 24.0);

  const isDining = map.mapId === 'diningroom';
  const isCuisine = map.mapId === 'cuisine';
  const diningScale = 1.45;
  const step = map.mapId === 'basketball' || map.mapId === 'squidgamemap' ? 0.68 : 0.45;
  const probeY = sp.y + (isDining ? 2.4 : 2.1);
  const tableCenterX = (map.bounds.min.x + map.bounds.max.x) * 0.5;
  const tableCenterZ = (map.bounds.min.z + map.bounds.max.z) * 0.5;

  const tableCornerChecks = [
    [0.14, 0.14],
    [-0.14, 0.14],
    [0.14, -0.14],
    [-0.14, -0.14],
  ] as const;
  const furnitureCornerChecks = [
    [0.08, 0.08],
    [-0.08, 0.08],
    [0.08, -0.08],
    [-0.08, -0.08],
  ] as const;
  const floorCornerChecks = [
    [0.2, 0.2],
    [-0.2, 0.2],
    [0.2, -0.2],
    [-0.2, -0.2],
  ] as const;

  for (let px = minX; px <= maxX; px += step) {
    for (let pz = minZ; pz <= maxZ; pz += step) {
      // Only keep immediate default camera pivot clear; items can spawn near player spawn zones too
      const distSpSq = (px - sp.x) * (px - sp.x) + (pz - sp.z) * (pz - sp.z);
      if (distSpSq < 0.42 * 0.42) continue;

      _ray.set(new THREE.Vector3(px, probeY, pz), _down);
      const hit = map.bvh.raycastFirst(_ray, THREE.DoubleSide);
      if (!hit) continue;

      const dy = hit.point.y - sp.y;
      _ray.set(new THREE.Vector3(px, hit.point.y + 0.08, pz), _up);
      const upHit = map.bvh.raycastFirst(_ray, THREE.DoubleSide);

      // Inside an indoor room, require a ceiling above so we don't spawn outside walls
      if (map.isIndoor && !upHit) continue;

      if (dy > 0.16 && dy <= (isDining ? 1.85 : 1.48)) {
        if (upHit && upHit.distance < 0.34) continue;

        const nearCenterTable =
          isDining &&
          dy > 0.68 * diningScale &&
          dy < 1.15 * diningScale &&
          Math.abs(px - tableCenterX) < 3.6 * diningScale &&
          Math.abs(pz - tableCenterZ) < 2.2 * diningScale;

        if (nearCenterTable || (!isDining && dy > 0.5 && dy < 1.25)) {
          let flatTable = true;
          for (const [cx, cz] of tableCornerChecks) {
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
        } else if (isDining || isCuisine) {
          // Chairs, nightstands, counters, side tables, benches
          let flatSurface = true;
          for (const [cx, cz] of furnitureCornerChecks) {
            _ray.set(new THREE.Vector3(px + cx, hit.point.y + 0.35, pz + cz), _down);
            const cHit = map.bvh.raycastFirst(_ray, THREE.DoubleSide);
            if (!cHit || Math.abs(cHit.point.y - hit.point.y) > 0.12) {
              flatSurface = false;
              break;
            }
          }
          if (flatSurface) {
            furnitureSpots.push(hit.point.clone());
          }
        }
      } else if (Math.abs(dy) <= 0.38) {
        if (upHit && upHit.distance < 1.55) continue;

        let clearFloor = true;
        for (const [cx, cz] of floorCornerChecks) {
          _ray.set(new THREE.Vector3(px + cx, hit.point.y + 0.85, pz + cz), _down);
          const cHit = map.bvh.raycastFirst(_ray, THREE.DoubleSide);
          if (!cHit || Math.abs(cHit.point.y - hit.point.y) > 0.2) {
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

  shuffleInPlace(floorSpots, rng);
  shuffleInPlace(furnitureSpots, rng);
  shuffleInPlace(tableSpots, rng);
  return { floorSpots, furnitureSpots, tableSpots };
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

/**
 * Distributes items randomly across floor, furniture (chairs, nightstands, baskets),
 * and tabletops while enforcing a per-round table cap in DiningRoom so items never
 * cluster on the dining table.
 */
export function pickRoomItemSpot(
  pools: RoomSpawnPools,
  map: LoadedMap,
  avoidSpots: THREE.Vector3[],
  options: {
    minSeparation: number;
    fallback: THREE.Vector3;
    tableBudget?: DiningRoomTableBudget;
    allowTable?: boolean;
    rng?: () => number;
  },
): THREE.Vector3 {
  const { minSeparation, fallback, tableBudget, allowTable = true, rng = Math.random } = options;

  if (map.mapId !== 'diningroom') {
    return pickSeparatedSpot([pools.floorSpots, pools.tableSpots], avoidSpots, minSeparation, fallback);
  }

  const canUseTable =
    allowTable &&
    pools.tableSpots.length > 0 &&
    (!tableBudget || tableBudget.remaining > 0);

  const tryFromPool = (pool: THREE.Vector3[]): THREE.Vector3 | null => {
    if (pool.length === 0) return null;
    for (const sep of [minSeparation, minSeparation * 0.55, minSeparation * 0.25]) {
      const sepSq = sep * sep;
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
    return null;
  };

  if (canUseTable && rng() < 0.24) {
    const tableHit = tryFromPool(pools.tableSpots);
    if (tableHit) {
      if (tableBudget) {
        tableBudget.remaining = Math.max(0, tableBudget.remaining - 1);
      }
      return tableHit;
    }
  }

  const primaryPool =
    pools.furnitureSpots.length > 0 && (pools.floorSpots.length === 0 || rng() < 0.44)
      ? pools.furnitureSpots
      : pools.floorSpots;
  const secondaryPool = primaryPool === pools.furnitureSpots ? pools.floorSpots : pools.furnitureSpots;

  const picked = tryFromPool(primaryPool) ?? tryFromPool(secondaryPool);
  if (picked) {
    return picked;
  }

  if (canUseTable) {
    const tableFallback = tryFromPool(pools.tableSpots);
    if (tableFallback) {
      if (tableBudget) {
        tableBudget.remaining = Math.max(0, tableBudget.remaining - 1);
      }
      return tableFallback;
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
 * Computes a floor-level multiplayer spawn position for the active map:
 * - DiningRoom: opposite ends of the dining table (or perimeter for 3+ players)
 * - Basketball: opposite sides of the court (blue vs red, or ring for FFA)
 */
export function computeTableSpawnSpot(
  map: LoadedMap,
  slotIndex: number,
  totalPlayers: number,
  team?: 'blue' | 'red' | null,
): TableSpawnSpot {
  const count = Math.max(1, totalPlayers);
  const idx = ((slotIndex % count) + count) % count;

  const isDining = map.mapId === 'diningroom';
  const diningScale = 1.45;
  const refFloorY = isDining ? -3.0 * diningScale : map.spawnPoint.y;
  const halfSpanX = Math.max(3.2, (map.bounds.max.x - map.bounds.min.x) * 0.28);
  const twoPlayerSpots = isDining
    ? ([
        { x: 2.0 * diningScale, y: refFloorY, z: -5.1 * diningScale },
        { x: -9.3 * diningScale, y: refFloorY, z: -4.8 * diningScale },
      ] as const)
    : ([
        {
          x: Math.max(map.bounds.min.x + 1.8, map.spawnPoint.x - halfSpanX),
          y: refFloorY,
          z: map.spawnPoint.z,
        },
        {
          x: Math.min(map.bounds.max.x - 1.8, map.spawnPoint.x + halfSpanX),
          y: refFloorY,
          z: map.spawnPoint.z,
        },
      ] as const);

  const cx = isDining
    ? (twoPlayerSpots[0].x + twoPlayerSpots[1].x) * 0.5
    : (map.bounds.min.x + map.bounds.max.x) * 0.5;
  const cz = isDining
    ? (twoPlayerSpots[0].z + twoPlayerSpots[1].z) * 0.5
    : (map.bounds.min.z + map.bounds.max.z) * 0.5;

  const snapFloorNear = (px: number, pz: number, targetY: number): number => {
    _ray.set(new THREE.Vector3(px, targetY + 0.9, pz), _down);
    const hit = map.bvh.raycastFirst(_ray, THREE.DoubleSide);
    if (hit && Math.abs(hit.point.y - targetY) <= 0.7) {
      return hit.point.y + 0.04;
    }
    return targetY;
  };

  const isClearFloorSpot = (px: number, pz: number): number | null => {
    if (
      px < map.bounds.min.x + 0.65 ||
      px > map.bounds.max.x - 0.65 ||
      pz < map.bounds.min.z + 0.65 ||
      pz > map.bounds.max.z - 0.65
    ) {
      return null;
    }

    const probeY = refFloorY + 1.4;
    _ray.set(new THREE.Vector3(px, probeY, pz), _down);
    const hit = map.bvh.raycastFirst(_ray, THREE.DoubleSide);
    if (!hit) return null;
    if (Math.abs(hit.point.y - refFloorY) > 0.75) return null;

    _ray.set(new THREE.Vector3(px, hit.point.y + 0.15, pz), _up);
    const ceilHit = map.bvh.raycastFirst(_ray, THREE.DoubleSide);
    if (ceilHit && ceilHit.distance < 1.85) return null;

    const checkOffsets = [
      [0.36, 0],
      [-0.36, 0],
      [0, 0.36],
      [0, -0.36],
    ] as const;
    for (const [ox, oz] of checkOffsets) {
      _ray.set(new THREE.Vector3(px + ox, hit.point.y + 1.25, pz + oz), _down);
      const cHit = map.bvh.raycastFirst(_ray, THREE.DoubleSide);
      if (!cHit || Math.abs(cHit.point.y - hit.point.y) > 0.38) {
        return null;
      }
    }

    return hit.point.y + 0.06;
  };

  // Team-based opposite ends (1v1 through 6v6 / asymmetric up to 12 players)
  if (team === 'blue' || team === 'red') {
    const baseEnd = team === 'blue' ? twoPlayerSpots[0] : twoPlayerSpots[1];
    const dirToCenter = team === 'blue' ? 1 : -1;
    const memberOrder = Math.floor(idx / 2) % 6;
    const rowTier = Math.floor(idx / 12);
    const lateralOffsets = [0, -1.45, 1.45, -2.85, 2.85, -4.15];
    const teamSpread = lateralOffsets[memberOrder] ?? 0;
    const depthStep = (memberOrder >= 3 ? dirToCenter * 1.35 : 0) + rowTier * dirToCenter * 1.45;
    const candidates: [number, number][] = [
      [baseEnd.x + depthStep, baseEnd.z + teamSpread],
      [baseEnd.x, baseEnd.z + teamSpread],
      [baseEnd.x + dirToCenter * 1.4, baseEnd.z - teamSpread],
      [baseEnd.x, baseEnd.z],
      [cx + (team === 'blue' ? -4.5 : 4.5), cz + teamSpread],
      [cx + (team === 'blue' ? -3.0 : 3.0), cz - teamSpread],
    ];
    for (const [px, pz] of candidates) {
      const floorY = isClearFloorSpot(px, pz);
      if (floorY !== null) {
        return {
          x: px,
          y: floorY,
          z: pz,
          yaw: Math.atan2(-(cx - px), -(cz - pz)),
        };
      }
    }
  }

  if (count <= 2) {
    const spot = twoPlayerSpots[idx % 2];
    const other = twoPlayerSpots[(idx + 1) % 2];
    const floorY = isClearFloorSpot(spot.x, spot.z) ?? snapFloorNear(spot.x, spot.z, spot.y);
    const yaw = Math.atan2(-(other.x - spot.x), -(other.z - spot.z));
    return {
      x: spot.x,
      y: floorY,
      z: spot.z,
      yaw,
    };
  }

  const angle = (idx / count) * Math.PI * 2;
  const baseRx = isDining
    ? 5.65 * diningScale
    : Math.min(8.2, Math.max(3.2, (map.bounds.max.x - map.bounds.min.x) * 0.3));
  const baseRz = isDining
    ? 3.25 * diningScale
    : Math.min(6.0, Math.max(2.6, (map.bounds.max.z - map.bounds.min.z) * 0.28));
  const radialScaleOffsets = [1.0, 1.08, 0.92, 0.78, 1.15];
  const angleOffsets = [0, 0.16, -0.16, 0.32, -0.32];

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

  const fallback = twoPlayerSpots[idx % 2];
  return {
    x: fallback.x,
    y: snapFloorNear(fallback.x, fallback.z, fallback.y),
    z: fallback.z,
    yaw: Math.atan2(-(cx - fallback.x), -(cz - fallback.z)),
  };
}

