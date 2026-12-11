import { BOMB_VARIANT_IDS, type BombVariantId } from './bombVariants';

export type GamePhase = 'playing' | 'paused';

export type AimMode = 'hold' | 'toggle';

export type KeyAction =
  | 'forward'
  | 'backward'
  | 'left'
  | 'right'
  | 'jump'
  | 'sprint'
  | 'crouch'
  | 'pickup'
  | 'drop'
  | 'reload'
  | 'slot1'
  | 'slot2'
  | 'dismount'
  | 'droneDetonate'
  | 'calibrate'
  | 'noclip';

export interface KeyBinding {
  code: string;
  label: string;
}

export type KeyBindings = Record<KeyAction, KeyBinding>;

export const DEFAULT_KEY_BINDINGS: KeyBindings = {
  forward: { code: 'KeyW', label: 'Z / W' },
  backward: { code: 'KeyS', label: 'S' },
  left: { code: 'KeyA', label: 'Q / A' },
  right: { code: 'KeyD', label: 'D' },
  jump: { code: 'Space', label: 'Espace' },
  sprint: { code: 'ShiftLeft', label: 'Maj' },
  crouch: { code: 'ControlLeft', label: 'Ctrl' },
  pickup: { code: 'KeyE', label: 'E' },
  drop: { code: 'KeyF', label: 'F' },
  reload: { code: 'KeyR', label: 'R' },
  slot1: { code: 'Digit1', label: '1' },
  slot2: { code: 'Digit2', label: '2' },
  dismount: { code: 'KeyX', label: 'X' },
  droneDetonate: { code: 'KeyB', label: 'B' },
  calibrate: { code: 'KeyG', label: 'G' },
  noclip: { code: 'KeyN', label: 'N' },
};

export interface AudioVolumes {
  ambiance: number;
  musique: number;
  armes: number;
  objets: number;
  mouvements: number;
}

export type GraphicsQuality = 'low' | 'medium' | 'high';

export type GrenadeQuality = 'low' | 'medium' | 'high';

export interface GameSettings {
  maxDecals: number;
  splatScale: number;
  mouseSensitivity: number;
  fov: number;
  aimMode: AimMode;
  graphicsQuality: GraphicsQuality;
  grenadeQuality: GrenadeQuality;
  grenadeFlashLight: boolean;
  grenadeDecals: boolean;
}

export const DEFAULT_GAME_SETTINGS: GameSettings = {
  maxDecals: 150,
  splatScale: 1,
  mouseSensitivity: 1,
  fov: 75,
  aimMode: 'hold',
  graphicsQuality: 'high',
  grenadeQuality: 'medium',
  grenadeFlashLight: true,
  grenadeDecals: true,
};

export interface HeldPose {
  posX: number;
  posY: number;
  posZ: number;
  rotX: number;
  rotY: number;
  rotZ: number;
  scale: number;
}

export type WeaponKind =
  | 'watergun'
  | 'woodgun'
  | 'nerfgun'
  | 'knife'
  | 'bomb'
  | 'dart'
  | 'minicar'
  | 'fakegrenade'
  | 'drone';

export type MatchMode =
  | '1v1'
  | '2v2'
  | '3v3'
  | '1v1_knife'
  | 'only_sheriff'
  | 'ffa'
  | 'kamikaze'
  | 'custom';

export type KamikazeTeamSize = 1 | 2 | 3 | 4 | 5;

export type QueueMode =
  | '1v1'
  | '2v2'
  | '3v3'
  | 'ffa'
  | '1v1_knife'
  | 'only_sheriff'
  | 'kamikaze_1v1'
  | 'kamikaze_2v2'
  | 'kamikaze_3v3'
  | 'kamikaze_4v4'
  | 'kamikaze_5v5';

export type TeamId = 'blue' | 'red';

export type MapId = 'diningroom' | 'basketball' | 'cuisine' | 'squidgamemap';

export const ALL_MAP_IDS: MapId[] = [
  'diningroom',
  'basketball',
  'cuisine',
  'squidgamemap',
];

export const MAP_LABELS: Record<MapId, string> = {
  diningroom: 'Salle à manger',
  basketball: 'Terrain de Basket',
  cuisine: 'Cuisine',
  squidgamemap: 'Squid Game',
};

export const PUBLIC_MATCHMAKING_MAP_POOLS: Record<QueueMode, MapId[]> = {
  '1v1': ['diningroom', 'basketball', 'cuisine'],
  '2v2': ['diningroom', 'basketball', 'cuisine'],
  '3v3': ['diningroom', 'basketball', 'cuisine'],
  ffa: ['diningroom', 'basketball', 'cuisine'],
  '1v1_knife': ['diningroom', 'basketball'],
  only_sheriff: ['diningroom', 'basketball', 'cuisine', 'squidgamemap'],
  kamikaze_1v1: ['squidgamemap'],
  kamikaze_2v2: ['squidgamemap'],
  kamikaze_3v3: ['squidgamemap'],
  kamikaze_4v4: ['squidgamemap'],
  kamikaze_5v5: ['squidgamemap'],
};

export function pickPublicMatchmakingMap(
  queueMode: QueueMode,
  previousMapId?: MapId | null,
): MapId {
  const pool = PUBLIC_MATCHMAKING_MAP_POOLS[queueMode] ?? ['diningroom'];
  if (pool.length <= 1) return pool[0] ?? 'diningroom';
  const filtered = previousMapId ? pool.filter((m) => m !== previousMapId) : pool;
  const candidates = filtered.length > 0 ? filtered : pool;
  return candidates[Math.floor(Math.random() * candidates.length)] ?? pool[0];
}

export type RoomItemId =
  | 'watergun'
  | 'woodgun'
  | 'nerfgun'
  | 'knife'
  | 'bomb'
  | 'fakegrenade'
  | 'dart'
  | 'minicar'
  | 'drone'
  | 'sheep'
  | 'randomProps';

export const ALL_ROOM_ITEMS: RoomItemId[] = [
  'watergun',
  'woodgun',
  'nerfgun',
  'knife',
  'bomb',
  'fakegrenade',
  'dart',
  'minicar',
  'drone',
  'sheep',
  'randomProps',
];

export const DEFAULT_CLASSIC_ROOM_ITEMS: RoomItemId[] = ALL_ROOM_ITEMS.filter(
  (id) => id !== 'fakegrenade',
);

export const ROOM_ITEM_LABELS: Record<RoomItemId, string> = {
  watergun: 'Pistolet peinture',
  woodgun: 'Pistolet cure-dents',
  nerfgun: 'Pistolet Nerf',
  knife: 'Couteau',
  bomb: 'Grenades',
  fakegrenade: 'Grenade piégée',
  dart: 'Fléchette',
  minicar: 'Mini voiture RC',
  drone: 'Drone kamikaze',
  sheep: 'Mouton montable',
  randomProps: 'Objets du décor',
};

export type TeamFormat = 'ffa' | 'symmetric' | 'asymmetric';

export interface RoomConfig {
  mode: MatchMode;
  kamikazeTeamSize?: KamikazeTeamSize;
  teamFormat?: TeamFormat;
  customTeamMode?: boolean;
  customRules?: boolean;
  customKamikazeLoadout?: boolean;
  maxPlayers: number;
  roundDurationSec: number;
  maxPain: number;
  mapId: MapId;
  randomItemsMode: boolean;
  allowedItems: RoomItemId[];
  activeItems: RoomItemId[];
  kamikazeBombs?: BombVariantId[];
}

export function resolveRoomTeamFormat(
  config: Pick<RoomConfig, 'mode' | 'teamFormat' | 'customTeamMode'>,
): TeamFormat {
  if (
    config.teamFormat === 'ffa' ||
    config.teamFormat === 'symmetric' ||
    config.teamFormat === 'asymmetric'
  ) {
    return config.teamFormat;
  }
  if (config.mode === '2v2' || config.mode === '3v3' || config.mode === 'kamikaze') {
    return 'symmetric';
  }
  if (config.customTeamMode) {
    return 'asymmetric';
  }
  return 'ffa';
}

export function isTeamModeConfig(
  config: Pick<RoomConfig, 'mode' | 'teamFormat' | 'customTeamMode'>,
): boolean {
  return resolveRoomTeamFormat(config) !== 'ffa';
}

export function getMaxPlayersForMode(
  mode: MatchMode,
  kamikazeTeamSize: KamikazeTeamSize = 5,
  customMaxPlayers = 10,
  customRules = false,
  teamFormat?: TeamFormat,
): number {
  const clampCustomizable = (raw: number): number => {
    const clamped = Math.max(2, Math.min(12, Math.round(raw || 2)));
    if (teamFormat === 'symmetric') {
      return Math.max(2, Math.min(12, Math.floor(clamped / 2) * 2));
    }
    return clamped;
  };
  if (customRules) {
    return clampCustomizable(customMaxPlayers);
  }
  switch (mode) {
    case '1v1':
    case '1v1_knife':
      return 2;
    case 'only_sheriff':
      return clampCustomizable(customMaxPlayers);
    case '2v2':
      return 4;
    case '3v3':
      return 6;
    case 'ffa':
      return 6;
    case 'kamikaze':
      return Math.max(2, Math.min(10, kamikazeTeamSize * 2));
    case 'custom':
      return clampCustomizable(customMaxPlayers);
  }
}

export function getMaxPlayersForQueue(queueMode: QueueMode): number {
  if (queueMode === 'only_sheriff') return 2;
  if (queueMode.startsWith('kamikaze_')) {
    const n = Number(queueMode.split('_')[1]?.[0] ?? 5);
    return Math.max(2, Math.min(10, n * 2));
  }
  return getMaxPlayersForMode(queueMode as MatchMode);
}

export function resolveModeAndSizeFromQueue(queueMode: QueueMode): {
  mode: MatchMode;
  kamikazeTeamSize?: KamikazeTeamSize;
} {
  if (queueMode.startsWith('kamikaze_')) {
    const n = Math.max(1, Math.min(5, Number(queueMode.split('_')[1]?.[0] ?? 5))) as KamikazeTeamSize;
    return { mode: 'kamikaze', kamikazeTeamSize: n };
  }
  return { mode: queueMode as MatchMode };
}

export function createDefaultRoomConfig(
  mode: MatchMode = 'ffa',
  kamikazeTeamSize: KamikazeTeamSize = 5,
): RoomConfig {
  if (mode === '1v1_knife') {
    return {
      mode,
      teamFormat: 'ffa',
      customTeamMode: false,
      customRules: false,
      maxPlayers: 2,
      roundDurationSec: 300,
      maxPain: 200,
      mapId: 'basketball',
      randomItemsMode: false,
      allowedItems: ['knife'],
      activeItems: ['knife'],
    };
  }
  if (mode === 'only_sheriff') {
    return {
      mode,
      teamFormat: 'ffa',
      customTeamMode: false,
      customRules: false,
      maxPlayers: 10,
      roundDurationSec: 300,
      maxPain: 200,
      mapId: 'diningroom',
      randomItemsMode: false,
      allowedItems: ['nerfgun'],
      activeItems: ['nerfgun'],
    };
  }
  if (mode === 'kamikaze') {
    const clampedSize = Math.max(1, Math.min(5, kamikazeTeamSize)) as KamikazeTeamSize;
    return {
      mode,
      kamikazeTeamSize: clampedSize,
      teamFormat: 'symmetric',
      customTeamMode: true,
      customRules: false,
      maxPlayers: clampedSize * 2,
      roundDurationSec: 300,
      maxPain: 200,
      mapId: 'squidgamemap',
      randomItemsMode: false,
      allowedItems: ['bomb', 'fakegrenade'],
      activeItems: ['bomb', 'fakegrenade'],
      kamikazeBombs: [...BOMB_VARIANT_IDS],
    };
  }
  if (mode === 'custom') {
    return {
      mode: 'custom',
      teamFormat: 'ffa',
      customTeamMode: false,
      customRules: true,
      customKamikazeLoadout: false,
      maxPlayers: 10,
      roundDurationSec: 300,
      maxPain: 200,
      mapId: 'diningroom',
      randomItemsMode: false,
      allowedItems: [...DEFAULT_CLASSIC_ROOM_ITEMS],
      activeItems: [...DEFAULT_CLASSIC_ROOM_ITEMS],
      kamikazeBombs: [...BOMB_VARIANT_IDS],
    };
  }
  if (mode === '1v1') {
    return {
      mode,
      teamFormat: 'ffa',
      customTeamMode: false,
      customRules: false,
      maxPlayers: 2,
      roundDurationSec: 300,
      maxPain: 200,
      mapId: 'diningroom',
      randomItemsMode: false,
      allowedItems: [...DEFAULT_CLASSIC_ROOM_ITEMS],
      activeItems: [...DEFAULT_CLASSIC_ROOM_ITEMS],
    };
  }
  const defaultTeamMode = mode === '2v2' || mode === '3v3';
  return {
    mode,
    teamFormat: defaultTeamMode ? 'symmetric' : 'ffa',
    customTeamMode: defaultTeamMode,
    customRules: false,
    maxPlayers: getMaxPlayersForMode(mode),
    roundDurationSec: 300,
    maxPain: 200,
    mapId: 'diningroom',
    randomItemsMode: false,
    allowedItems: [...DEFAULT_CLASSIC_ROOM_ITEMS],
    activeItems: [...DEFAULT_CLASSIC_ROOM_ITEMS],
  };
}

export interface RemotePlayerSnapshot {
  id: string;
  name: string;
  skin: string;
  spawnSlot: number;
  team: TeamId | null;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  yaw: number;
  pitch: number;
  crouching: boolean;
  sprinting: boolean;
  grounded: boolean;
  activeSlot: 1 | 2;
  heldKind: string | null;
  aiming: boolean;
  drivingCar: boolean;
  drivingDrone: boolean;
  ridingSheep: boolean;
  pain: number;
  maxPain: number;
  eliminated: boolean;
  score: number;
  kills: number;
  deaths: number;
  headshots: number;
}

export type LobbyStatus = 'waiting' | 'in_game';

export interface MatchmakingState {
  searching: boolean;
  mode: QueueMode | null;
  foundCount: number;
  requiredCount: number;
  error: string | null;
}

export type RoundPhase = 'loading' | 'countdown' | 'playing' | 'replay' | 'scoreboard' | 'match_end';

export interface RoundEndSummary {
  roundNumber: number;
  reason: 'elimination' | 'timeout' | 'draw';
  killerId: string | null;
  killerName: string | null;
  victimId: string | null;
  victimName: string | null;
  weaponKind: string | null;
  isHeadshot: boolean;
  winnerTeam?: TeamId | null;
  matchWinnerId: string | null;
  matchWinnerName: string | null;
  matchWinnerTeam?: TeamId | null;
  replayDurationMs: number;
  scoreboardDurationMs: number;
}

export interface MultiplayerMatchState {
  roundNumber: number;
  roundPhase: RoundPhase;
  countdownSec: number;
  targetScore: number;
  roundDurationSec: number;
  remainingSec: number;
  roundSeed: number;
  readyCount: number;
  totalCount: number;
  readyPlayerIds: string[];
  lastRoundSummary: RoundEndSummary | null;
}

export interface LobbyChatMessage {
  id: string;
  senderId: string;
  senderName: string;
  text: string;
  timestamp: number;
  system?: boolean;
  moderated?: boolean;
}

export interface RoomConfigSuggestion {
  id: string;
  proposerId: string;
  proposerName: string;
  config: RoomConfig;
  createdAt: number;
}

export interface MultiplayerRoomState {
  connected: boolean;
  connecting: boolean;
  roomCode: string | null;
  selfId: string | null;
  hostId: string | null;
  maxPlayers: number;
  lobbyStatus: LobbyStatus;
  isMatchmaking?: boolean;
  config: RoomConfig;
  matchmaking: MatchmakingState;
  players: RemotePlayerSnapshot[];
  match: MultiplayerMatchState;
  chatMessages: LobbyChatMessage[];
  pendingSuggestion: RoomConfigSuggestion | null;
  bannedNotice: string | null;
  error: string | null;
}

export interface HitFeedback {
  isHeadshot: boolean;
  damage: number;
  victimName: string;
  timestamp: number;
}

export interface KillFeedEntry {
  id: string;
  attackerName: string;
  victimName: string;
  weaponKind: string;
  isHeadshot: boolean;
  timestamp: number;
}

export interface ReplayHudInfo {
  killerId: string;
  killerName: string;
  victimName: string;
  weaponKind: string;
  isHeadshot: boolean;
  progress: number;
}

export interface LoadingAssetItem {
  id: string;
  label: string;
  category: 'Carte' | 'Arme' | 'Objet' | 'Personnage' | 'Audio' | 'Système';
  status: 'pending' | 'loading' | 'done';
  detail?: string;
}

export interface LoadingProgress {
  currentLabel: string;
  completedCount: number;
  totalCount: number;
  percent: number;
  items: LoadingAssetItem[];
}

export interface KamikazeHudState {
  enabled: boolean;
  inventory: BombVariantId[];
  activeIndex: number;
  supplyTimerSec: number;
  supplyNextBatch: number;
}

export interface DroneHudState {
  piloting: boolean;
  remainingSec: number;
  maxDurationSec: number;
  altitude: number;
}

export interface ActiveStatusEffects {
  flashAlpha: number;
  slimeAlpha: number;
  cryoAlpha: number;
  electricAlpha: number;
  speedAlpha: number;
  fireAlpha: number;
  toxicAlpha: number;
  healAlpha: number;
  chaosAlpha: number;
}

export interface HudState {
  pointerLocked: boolean;
  loaded: boolean;
  loadingProgress: LoadingProgress;
  loadError: string | null;
  adminUnlocked: boolean;
  noclip: boolean;
  crouching: boolean;
  sprinting: boolean;
  activeSlot: 1 | 2;
  slot1Label: string | null;
  slot2Label: string | null;
  heldWeaponKind: WeaponKind | null;
  heldItemLabel: string | null;
  pickupPromptLabel: string | null;
  calibratingGun: boolean;
  calibratingProp: boolean;
  calibratingCharacter: boolean;
  calibratingSheep: boolean;
  heldPropId: string | null;
  heldPropScale: number;
  heldPropSizeMeters: number;
  aimingGun: boolean;
  aimMode: AimMode;
  waterGunAmmo: number;
  waterGunMaxAmmo: number;
  reloadingWaterGun: boolean;
  bombArmed: boolean;
  bombFuseRemaining: number;
  drivingCar: boolean;
  ridingSheep: boolean;
  sheepMountPrompt: boolean;
  carFuseRemaining: number;
  carSpeed: number;
  droneHud: DroneHudState;
  playerPain: number;
  playerMaxPain: number;
  damageFlash: number;
  eliminated: boolean;
  spectating?: boolean;
  x: number;
  y: number;
  z: number;
  multiplayer: MultiplayerRoomState;
  replayInfo: ReplayHudInfo | null;
  hitFeedback: HitFeedback | null;
  killFeed: KillFeedEntry[];
  kamikazeHud: KamikazeHudState;
  activeStatusEffects: ActiveStatusEffects;
}


