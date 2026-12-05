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

export interface HudState {
  pointerLocked: boolean;
  loaded: boolean;
  loadError: string | null;
  noclip: boolean;
  crouching: boolean;
  sprinting: boolean;
  hasWaterGun: boolean;
  canPickupWaterGun: boolean;
  calibratingGun: boolean;
  aimingGun: boolean;
  waterGunAmmo: number;
  waterGunMaxAmmo: number;
  reloadingWaterGun: boolean;
  x: number;
  y: number;
  z: number;
}
