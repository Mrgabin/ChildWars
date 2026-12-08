export type BombVariantId =
  | 'classic'
  | 'smoke'
  | 'paint'
  | 'speed'
  | 'slime'
  | 'electric'
  | 'mega'
  | 'cluster'
  | 'cryo'
  | 'vortex'
  | 'bounce'
  | 'repulse'
  | 'fire'
  | 'flash'
  | 'toxic'
  | 'heal'
  | 'seismic'
  | 'confetti'
  | 'sticky'
  | 'chaos';

export interface BombVariantDef {
  id: BombVariantId;
  name: string;
  shortEffect: string;
  colorHex: string;
  lightColor: number;
  fuseSec: number;
  radius: number;
  damage: number;
  selfDamageFactor: number;
  impulse: number;
  sticky?: boolean;
}

export const BOMB_VARIANTS: Record<BombVariantId, BombVariantDef> = {
  classic: {
    id: 'classic',
    name: 'Bombe Classique',
    shortEffect: 'Explosion standard à gros dégâts',
    colorHex: '#ff6a2b',
    lightColor: 0xff6a2b,
    fuseSec: 2.3,
    radius: 5.2,
    damage: 46,
    selfDamageFactor: 0.72,
    impulse: 11.5,
  },
  smoke: {
    id: 'smoke',
    name: 'Bombe Fumigène',
    shortEffect: 'Épais nuage de fumée occultant la vue',
    colorHex: '#94a3b8',
    lightColor: 0xcbd5e1,
    fuseSec: 1.6,
    radius: 6.8,
    damage: 4,
    selfDamageFactor: 0.2,
    impulse: 2.5,
  },
  paint: {
    id: 'paint',
    name: 'Bombe Peinture',
    shortEffect: 'Éclaboussures multicolores partout autour',
    colorHex: '#ec4899',
    lightColor: 0xf472b6,
    fuseSec: 1.9,
    radius: 6.4,
    damage: 24,
    selfDamageFactor: 0.5,
    impulse: 7.5,
  },
  speed: {
    id: 'speed',
    name: 'Bombe Turbo',
    shortEffect: '0 dégât · Boost de vitesse x1,55 pendant 6 s',
    colorHex: '#06b6d4',
    lightColor: 0x22d3ee,
    fuseSec: 1.4,
    radius: 6.2,
    damage: 0,
    selfDamageFactor: 0,
    impulse: 3.0,
  },
  slime: {
    id: 'slime',
    name: 'Bombe Slime',
    shortEffect: 'Zone de slime gluante qui ralentit fortement',
    colorHex: '#84cc16',
    lightColor: 0xa3e635,
    fuseSec: 1.8,
    radius: 6.0,
    damage: 10,
    selfDamageFactor: 0.3,
    impulse: 3.5,
  },
  electric: {
    id: 'electric',
    name: 'Bombe Éclair',
    shortEffect: 'Éclairs paralysants : secousses & ralentissement',
    colorHex: '#38bdf8',
    lightColor: 0x7dd3fc,
    fuseSec: 1.8,
    radius: 6.2,
    damage: 20,
    selfDamageFactor: 0.45,
    impulse: 6.5,
  },
  mega: {
    id: 'mega',
    name: 'Méga Bombe',
    shortEffect: 'Souffle titanesque et dégâts massifs',
    colorHex: '#ef4444',
    lightColor: 0xff2e2e,
    fuseSec: 2.8,
    radius: 8.4,
    damage: 68,
    selfDamageFactor: 0.78,
    impulse: 17.5,
  },
  cluster: {
    id: 'cluster',
    name: 'Fragmentation',
    shortEffect: 'Libère 4 mini-bombes secondaires à l’impact',
    colorHex: '#f97316',
    lightColor: 0xfb923c,
    fuseSec: 1.9,
    radius: 4.8,
    damage: 32,
    selfDamageFactor: 0.65,
    impulse: 8.5,
  },
  cryo: {
    id: 'cryo',
    name: 'Bombe Cryo',
    shortEffect: 'Zone glaciale : givre & déplacement ralenti',
    colorHex: '#bae6fd',
    lightColor: 0x93c5fd,
    fuseSec: 1.9,
    radius: 6.4,
    damage: 16,
    selfDamageFactor: 0.4,
    impulse: 4.5,
  },
  vortex: {
    id: 'vortex',
    name: 'Trou Noir',
    shortEffect: 'Aspire joueurs et objets avant d’imploser',
    colorHex: '#a855f7',
    lightColor: 0xc084fc,
    fuseSec: 1.7,
    radius: 8.2,
    damage: 34,
    selfDamageFactor: 0.55,
    impulse: 6.0,
  },
  bounce: {
    id: 'bounce',
    name: 'Trampoline',
    shortEffect: '0 dégât · Propulse tout le monde dans les airs',
    colorHex: '#facc15',
    lightColor: 0xfde047,
    fuseSec: 1.5,
    radius: 6.5,
    damage: 0,
    selfDamageFactor: 0,
    impulse: 21.0,
  },
  repulse: {
    id: 'repulse',
    name: 'Onde de Choc',
    shortEffect: 'Projection horizontale extrême à longue portée',
    colorHex: '#60a5fa',
    lightColor: 0x3b82f6,
    fuseSec: 1.6,
    radius: 7.6,
    damage: 14,
    selfDamageFactor: 0.3,
    impulse: 24.0,
  },
  fire: {
    id: 'fire',
    name: 'Bombe Incendiaire',
    shortEffect: 'Brasier persistant infligeant des brûlures',
    colorHex: '#fb923c',
    lightColor: 0xff5a1f,
    fuseSec: 1.9,
    radius: 5.8,
    damage: 22,
    selfDamageFactor: 0.5,
    impulse: 6.0,
  },
  flash: {
    id: 'flash',
    name: 'Flashbang',
    shortEffect: 'Éblouit les joueurs proches en blanc pendant 2,5 s',
    colorHex: '#f8fafc',
    lightColor: 0xffffff,
    fuseSec: 1.5,
    radius: 8.5,
    damage: 8,
    selfDamageFactor: 0.25,
    impulse: 3.0,
  },
  toxic: {
    id: 'toxic',
    name: 'Bombe Toxique',
    shortEffect: 'Nuage acide corrosif qui empoisonne la zone',
    colorHex: '#4ade80',
    lightColor: 0x22c55e,
    fuseSec: 1.9,
    radius: 6.4,
    damage: 15,
    selfDamageFactor: 0.45,
    impulse: 4.0,
  },
  heal: {
    id: 'heal',
    name: 'Bombe Soin',
    shortEffect: '0 dégât · Restaure les points de vie en zone',
    colorHex: '#34d399',
    lightColor: 0x10b981,
    fuseSec: 1.4,
    radius: 6.6,
    damage: 0,
    selfDamageFactor: 0,
    impulse: 1.5,
  },
  seismic: {
    id: 'seismic',
    name: 'Bombe Sismique',
    shortEffect: 'Tremblement de terre violents + saut forcé',
    colorHex: '#d97706',
    lightColor: 0xf59e0b,
    fuseSec: 2.1,
    radius: 8.0,
    damage: 30,
    selfDamageFactor: 0.6,
    impulse: 14.0,
  },
  confetti: {
    id: 'confetti',
    name: 'Bombe Confetti',
    shortEffect: 'Pluie festive arc-en-ciel & petit rebond',
    colorHex: '#f43f5e',
    lightColor: 0xfb7185,
    fuseSec: 1.7,
    radius: 6.0,
    damage: 26,
    selfDamageFactor: 0.5,
    impulse: 12.0,
  },
  sticky: {
    id: 'sticky',
    name: 'Bombe Collante',
    shortEffect: 'Se colle aux murs et sols avant d’exploser',
    colorHex: '#eab308',
    lightColor: 0xfacc15,
    fuseSec: 2.2,
    radius: 5.5,
    damage: 50,
    selfDamageFactor: 0.72,
    impulse: 12.0,
    sticky: true,
  },
  chaos: {
    id: 'chaos',
    name: 'Bombe Chaos',
    shortEffect: 'Inverse les contrôles ZQSD des cibles (3,5 s)',
    colorHex: '#d946ef',
    lightColor: 0xe879f9,
    fuseSec: 1.8,
    radius: 6.8,
    damage: 16,
    selfDamageFactor: 0.45,
    impulse: 8.0,
  },
};

export const BOMB_VARIANT_IDS: BombVariantId[] = Object.keys(BOMB_VARIANTS) as BombVariantId[];

export function isBombVariantId(value: string): value is BombVariantId {
  return Object.prototype.hasOwnProperty.call(BOMB_VARIANTS, value);
}

export function getBombVariant(id?: string | null): BombVariantDef {
  if (id && isBombVariantId(id)) {
    return BOMB_VARIANTS[id];
  }
  return BOMB_VARIANTS.classic;
}

export function normalizeBombPool(
  raw: unknown,
  fallback: BombVariantId[] = BOMB_VARIANT_IDS,
): BombVariantId[] {
  const cleanFallback = fallback.filter((id, idx, arr) => isBombVariantId(id) && arr.indexOf(id) === idx);
  const safeFallback = cleanFallback.length > 0 ? cleanFallback : [...BOMB_VARIANT_IDS];
  if (!Array.isArray(raw)) {
    return [...safeFallback];
  }
  const out: BombVariantId[] = [];
  for (const id of raw) {
    if (typeof id === 'string' && isBombVariantId(id) && !out.includes(id)) {
      out.push(id);
    }
  }
  return out.length > 0 ? out : [...safeFallback];
}

export function pickRandomBombVariant(
  allowedPool?: BombVariantId[],
  exclude?: BombVariantId[],
  rng: () => number = Math.random,
): BombVariantId {
  const basePool =
    allowedPool && allowedPool.length > 0
      ? normalizeBombPool(allowedPool)
      : BOMB_VARIANT_IDS;
  const filtered = exclude?.length
    ? basePool.filter((id) => !exclude.includes(id))
    : basePool;
  const source = filtered.length > 0 ? filtered : basePool;
  return source[Math.floor(rng() * source.length)];
}

/**
 * Computes how many bombs are delivered every 7s in Kamikaze mode
 * as the 5-minute (300s) timer winds down toward 0.
 */
export function getKamikazeSupplyCount(remainingSec: number): number {
  if (remainingSec > 210) return 1;
  if (remainingSec > 120) return 2;
  if (remainingSec > 45) return 3;
  return 4;
}
