export type GamePhase = 'playing' | 'paused';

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
}

export const DEFAULT_GAME_SETTINGS: GameSettings = {
  maxDecals: 64,
  splatScale: 1,
  mouseSensitivity: 1,
  fov: 75,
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

export type WeaponKind = 'watergun' | 'woodgun';

export interface HudState {
  pointerLocked: boolean;
  loaded: boolean;
  loadError: string | null;
  noclip: boolean;
  crouching: boolean;
  sprinting: boolean;
  heldWeaponKind: WeaponKind | null;
  heldItemLabel: string | null;
  pickupPromptLabel: string | null;
  calibratingGun: boolean;
  calibratingProp: boolean;
  heldPropId: string | null;
  heldPropScale: number;
  heldPropSizeMeters: number;
  aimingGun: boolean;
  waterGunAmmo: number;
  waterGunMaxAmmo: number;
  reloadingWaterGun: boolean;
  x: number;
  y: number;
  z: number;
}
