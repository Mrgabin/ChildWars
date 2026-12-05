export type GamePhase = 'playing' | 'paused';

export interface HudState {
  pointerLocked: boolean;
  loaded: boolean;
  loadError: string | null;
  noclip: boolean;
  crouching: boolean;
  sprinting: boolean;
  x: number;
  y: number;
  z: number;
}
