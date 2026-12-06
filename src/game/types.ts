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

export type WeaponKind = 'watergun' | 'woodgun' | 'nerfgun' | 'knife' | 'bomb' | 'dart' | 'minicar';

export type RoundPhase = 'playing' | 'replay' | 'scoreboard' | 'match_end';

export interface RoundEndSummary {
  roundNumber: number;
  reason: 'elimination' | 'timeout' | 'draw';
  killerId: string | null;
  killerName: string | null;
  victimId: string | null;
  victimName: string | null;
  weaponKind: string | null;
  isHeadshot: boolean;
  matchWinnerId: string | null;
  matchWinnerName: string | null;
  replayDurationMs: number;
  scoreboardDurationMs: number;
}

export interface MultiplayerMatchState {
  roundNumber: number;
  roundPhase: RoundPhase;
  targetScore: number;
  roundDurationSec: number;
  remainingSec: number;
  lastRoundSummary: RoundEndSummary | null;
}

export interface RemotePlayerSnapshot {
  id: string;
  name: string;
  skin: string;
  spawnSlot: number;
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
  pain: number;
  maxPain: number;
  eliminated: boolean;
  score: number;
  kills: number;
  deaths: number;
  headshots: number;
}

export interface MultiplayerRoomState {
  connected: boolean;
  connecting: boolean;
  roomCode: string | null;
  selfId: string | null;
  hostId: string | null;
  maxPlayers: number;
  players: RemotePlayerSnapshot[];
  match: MultiplayerMatchState;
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

export interface HudState {
  pointerLocked: boolean;
  loaded: boolean;
  loadingProgress: LoadingProgress;
  loadError: string | null;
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
  carFuseRemaining: number;
  carSpeed: number;
  playerPain: number;
  playerMaxPain: number;
  damageFlash: number;
  eliminated: boolean;
  x: number;
  y: number;
  z: number;
  multiplayer: MultiplayerRoomState;
  replayInfo: ReplayHudInfo | null;
  hitFeedback: HitFeedback | null;
  killFeed: KillFeedEntry[];
}
