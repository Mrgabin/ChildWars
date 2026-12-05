export type GamePhase = 'playing' | 'paused';

export type AimMode = 'hold' | 'toggle';

export interface AudioVolumes {
  ambiance: number;
  musique: number;
  armes: number;
  objets: number;
  mouvements: number;
}

export interface GameSettings {
  maxDecals: number;
  splatScale: number;
  mouseSensitivity: number;
  fov: number;
  aimMode: AimMode;
}

export const DEFAULT_GAME_SETTINGS: GameSettings = {
  maxDecals: 64,
  splatScale: 1,
  mouseSensitivity: 1,
  fov: 75,
  aimMode: 'hold',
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

export type WeaponKind = 'watergun' | 'woodgun' | 'nerfgun' | 'knife' | 'bomb' | 'dart';

export interface HudState {
  pointerLocked: boolean;
  loaded: boolean;
  loadError: string | null;
  noclip: boolean;
  crouching: boolean;
  sprinting: boolean;
  activeSlot: 1 | 2;
  slot2Label: string | null;
  heldWeaponKind: WeaponKind | null;
  heldItemLabel: string | null;
  pickupPromptLabel: string | null;
  calibratingGun: boolean;
  calibratingProp: boolean;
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
  playerPain: number;
  playerMaxPain: number;
  damageFlash: number;
  eliminated: boolean;
  x: number;
  y: number;
  z: number;
}
