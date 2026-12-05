export type GamePhase = 'playing' | 'paused';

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
  x: number;
  y: number;
  z: number;
}
