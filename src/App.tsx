import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type User } from 'firebase/auth';
import { AnimatePresence, motion } from 'motion/react';
import { BasketballBackdrop3D } from './components/BasketballBackdrop3D';
import {
  HomeScreen,
  type CloudSyncStatus,
} from './components/HomeScreen';
import {
  loadOrCreateUserProfile,
  sanitizeAudioVolumes,
  sanitizeKeyBindings,
  sanitizePseudo,
  sanitizeSkinId,
  saveUserProfileUpdate,
  subscribeToAuth,
} from './firebase';
import { DEFAULT_AUDIO_VOLUMES } from './game/audio';
import { DEFAULT_BOMB_HELD_POSE } from './game/bomb';
import { DEFAULT_DART_HELD_POSE } from './game/dart';
import { GameEngine } from './game/engine';
import {
  createDefaultMatchmakingState,
  createDefaultMatchState,
  MultiplayerClient,
} from './game/multiplayer';
import {
  DEFAULT_AIM_POSE,
  DEFAULT_HELD_POSE,
  DEFAULT_NERFGUN_AIM_POSE,
  DEFAULT_NERFGUN_HELD_POSE,
  DEFAULT_WOODGUN_AIM_POSE,
  DEFAULT_WOODGUN_HELD_POSE,
} from './game/item';
import { DEFAULT_KNIFE_HELD_POSE } from './game/knife';
import { DEFAULT_MINICAR_HELD_POSE } from './game/minicar';
import {
  AVAILABLE_SKINS,
  DEFAULT_CHARACTER_POSE,
  getSkinOption,
  normalizeSkinId,
} from './game/playerModel';
import {
  createDefaultRoomConfig,
  DEFAULT_GAME_SETTINGS,
  DEFAULT_KEY_BINDINGS,
  type AudioVolumes,
  type GamePhase,
  type GameSettings,
  type HeldPose,
  type HudState,
  type KeyAction,
  type KeyBindings,
  type MultiplayerRoomState,
  type RoomConfig,
  type TeamId,
  type WeaponKind,
} from './game/types';

const KEYBIND_STORAGE_KEY = 'childwars_keybinds_v1';
const GAME_SETTINGS_STORAGE_KEY = 'childwars_settings_v1';
const AUDIO_VOLUMES_STORAGE_KEY = 'childwars_audio_volumes_v1';
const PLAYER_NAME_STORAGE_KEY = 'childwars_player_name_v1';
const PLAYER_SKIN_STORAGE_KEY = 'childwars_player_skin_v1';

const KEY_ACTION_ITEMS: { action: KeyAction; label: string; group: 'move' | 'actions' }[] = [
  { action: 'forward', label: 'Avancer', group: 'move' },
  { action: 'backward', label: 'Reculer', group: 'move' },
  { action: 'left', label: 'Gauche', group: 'move' },
  { action: 'right', label: 'Droite', group: 'move' },
  { action: 'jump', label: 'Sauter', group: 'move' },
  { action: 'sprint', label: 'Courir', group: 'move' },
  { action: 'crouch', label: 'S’accroupir', group: 'move' },
  { action: 'pickup', label: 'Ramasser', group: 'actions' },
  { action: 'drop', label: 'Lâcher', group: 'actions' },
  { action: 'reload', label: 'Recharger', group: 'actions' },
  { action: 'slot1', label: 'Équipement 1 (Couteau)', group: 'actions' },
  { action: 'slot2', label: 'Équipement 2 (Objet)', group: 'actions' },
  { action: 'calibrate', label: 'Ajuster position / taille', group: 'actions' },
  { action: 'noclip', label: 'Passe-murs', group: 'actions' },
];

const WEAPON_DISPLAY_NAMES: Record<string, string> = {
  watergun: 'Pistolet peinture',
  woodgun: 'Pistolet cure-dents',
  nerfgun: 'Nerf',
  knife: 'Couteau',
  bomb: 'Grenade',
  dart: 'Fléchette',
  minicar: 'Mini voiture',
};

function formatKeyLabel(e: KeyboardEvent): string {
  if (e.code === 'Space') return 'Espace';
  if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') return 'Maj';
  if (e.code === 'ControlLeft' || e.code === 'ControlRight') return 'Ctrl';
  if (e.code === 'AltLeft' || e.code === 'AltRight') return 'Alt';
  if (e.code === 'ArrowUp') return 'Flèche Haut';
  if (e.code === 'ArrowDown') return 'Flèche Bas';
  if (e.code === 'ArrowLeft') return 'Flèche Gauche';
  if (e.code === 'ArrowRight') return 'Flèche Droite';
  if (e.code.startsWith('Digit')) return e.code.slice(5);
  if (e.code.startsWith('Numpad')) return `Pavé ${e.code.slice(6)}`;
  if (e.key && e.key.length === 1 && e.key !== ' ') return e.key.toUpperCase();
  return e.code;
}

function loadSavedKeyBindings(): KeyBindings {
  try {
    const raw = localStorage.getItem(KEYBIND_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_KEY_BINDINGS };
    const parsed = JSON.parse(raw) as Partial<KeyBindings>;
    const merged: KeyBindings = { ...DEFAULT_KEY_BINDINGS };
    for (const item of KEY_ACTION_ITEMS) {
      const entry = parsed[item.action];
      if (entry && typeof entry.code === 'string' && typeof entry.label === 'string') {
        merged[item.action] = { code: entry.code, label: entry.label };
      }
    }
    return merged;
  } catch {
    return { ...DEFAULT_KEY_BINDINGS };
  }
}

function loadSavedGameSettings(): GameSettings {
  try {
    const raw = localStorage.getItem(GAME_SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_GAME_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<GameSettings>;
    return {
      maxDecals:
        typeof parsed.maxDecals === 'number' && Number.isFinite(parsed.maxDecals)
          ? Math.max(10, Math.min(400, Math.round(parsed.maxDecals)))
          : DEFAULT_GAME_SETTINGS.maxDecals,
      splatScale:
        typeof parsed.splatScale === 'number' && Number.isFinite(parsed.splatScale)
          ? Math.max(0.5, Math.min(2.0, parsed.splatScale))
          : DEFAULT_GAME_SETTINGS.splatScale,
      mouseSensitivity:
        typeof parsed.mouseSensitivity === 'number' && Number.isFinite(parsed.mouseSensitivity)
          ? Math.max(0.3, Math.min(2.5, parsed.mouseSensitivity))
          : DEFAULT_GAME_SETTINGS.mouseSensitivity,
      fov:
        typeof parsed.fov === 'number' && Number.isFinite(parsed.fov)
          ? Math.max(60, Math.min(105, Math.round(parsed.fov)))
          : DEFAULT_GAME_SETTINGS.fov,
      aimMode: parsed.aimMode === 'toggle' ? 'toggle' : 'hold',
      graphicsQuality:
        parsed.graphicsQuality === 'low' ||
        parsed.graphicsQuality === 'medium' ||
        parsed.graphicsQuality === 'high'
          ? parsed.graphicsQuality
          : DEFAULT_GAME_SETTINGS.graphicsQuality,
      grenadeQuality:
        parsed.grenadeQuality === 'low' ||
        parsed.grenadeQuality === 'medium' ||
        parsed.grenadeQuality === 'high'
          ? parsed.grenadeQuality
          : DEFAULT_GAME_SETTINGS.grenadeQuality,
      grenadeFlashLight:
        typeof parsed.grenadeFlashLight === 'boolean'
          ? parsed.grenadeFlashLight
          : DEFAULT_GAME_SETTINGS.grenadeFlashLight,
      grenadeDecals:
        typeof parsed.grenadeDecals === 'boolean'
          ? parsed.grenadeDecals
          : DEFAULT_GAME_SETTINGS.grenadeDecals,
    };
  } catch {
    return { ...DEFAULT_GAME_SETTINGS };
  }
}

function loadSavedPlayerName(): string {
  try {
    const raw = localStorage.getItem(PLAYER_NAME_STORAGE_KEY);
    const cleaned = raw?.trim().slice(0, 16);
    return cleaned || 'Joueur';
  } catch {
    return 'Joueur';
  }
}

function loadSavedPlayerSkin(): string {
  try {
    const raw = localStorage.getItem(PLAYER_SKIN_STORAGE_KEY);
    return normalizeSkinId(raw);
  } catch {
    return normalizeSkinId(null);
  }
}

function loadSavedAudioVolumes(): AudioVolumes {
  try {
    const raw = localStorage.getItem(AUDIO_VOLUMES_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_AUDIO_VOLUMES };
    return sanitizeAudioVolumes(JSON.parse(raw) as Partial<AudioVolumes>);
  } catch {
    return { ...DEFAULT_AUDIO_VOLUMES };
  }
}

function createInitialMultiplayerState(): MultiplayerRoomState {
  return {
    connected: false,
    connecting: false,
    roomCode: null,
    selfId: null,
    hostId: null,
    maxPlayers: 6,
    lobbyStatus: 'waiting',
    config: createDefaultRoomConfig('ffa'),
    matchmaking: createDefaultMatchmakingState(),
    players: [],
    match: createDefaultMatchState(),
    error: null,
  };
}

function createInitialHudState(roomConfig?: RoomConfig): HudState {
  const cfg = roomConfig ?? createDefaultRoomConfig('ffa');
  return {
    pointerLocked: false,
    loaded: false,
    loadingProgress: {
      currentLabel: 'Initialisation du moteur 3D...',
      completedCount: 0,
      totalCount: 0,
      percent: 0,
      items: [],
    },
    loadError: null,
    noclip: false,
    crouching: false,
    sprinting: false,
    activeSlot: 1,
    slot1Label: 'Couteau',
    slot2Label: null,
    heldWeaponKind: 'knife',
    heldItemLabel: 'Couteau',
    pickupPromptLabel: null,
    calibratingGun: false,
    calibratingProp: false,
    calibratingCharacter: false,
    heldPropId: null,
    heldPropScale: 1,
    heldPropSizeMeters: 0,
    aimingGun: false,
    aimMode: DEFAULT_GAME_SETTINGS.aimMode,
    waterGunAmmo: 40,
    waterGunMaxAmmo: 40,
    reloadingWaterGun: false,
    bombArmed: false,
    bombFuseRemaining: 0,
    drivingCar: false,
    carFuseRemaining: 0,
    carSpeed: 0,
    playerPain: 0,
    playerMaxPain: cfg.maxPain,
    damageFlash: 0,
    eliminated: false,
    x: 0,
    y: 0,
    z: 0,
    multiplayer: {
      ...createInitialMultiplayerState(),
      maxPlayers: cfg.maxPlayers,
      config: cfg,
    },
    replayInfo: null,
    hitFeedback: null,
    killFeed: [],
  };
}

function wrapDeg(deg: number): number {
  let d = ((deg + 180) % 360 + 360) % 360 - 180;
  if (d === -180 && deg > 0) d = 180;
  return Math.round(d);
}

function formatCountdown(totalSec: number): string {
  const clamped = Math.max(0, Math.round(totalSec));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export default function App() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<GameEngine | null>(null);
  const mpClientRef = useRef<MultiplayerClient | null>(null);

  const [appScreen, setAppScreen] = useState<'home' | 'game'>('home');
  const [phase, setPhase] = useState<GamePhase>('playing');
  const [pauseTab, setPauseTab] = useState<'general' | 'keys' | 'multiplayer'>('general');
  const [mpRoomState, setMpRoomState] = useState<MultiplayerRoomState>(() =>
    createInitialMultiplayerState(),
  );
  const [activeRoomConfig, setActiveRoomConfig] = useState<RoomConfig>(() =>
    createDefaultRoomConfig('ffa'),
  );
  const [hudState, setHudState] = useState<HudState>(() => createInitialHudState());

  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [syncStatus, setSyncStatus] = useState<CloudSyncStatus>('guest');
  const [syncError, setSyncError] = useState<string | null>(null);
  const [fatalFirestoreError, setFatalFirestoreError] = useState<Error | null>(null);

  const [weaponPoses, setWeaponPoses] = useState<
    Record<WeaponKind, { held: HeldPose; aim: HeldPose }>
  >(() => ({
    watergun: { held: { ...DEFAULT_HELD_POSE }, aim: { ...DEFAULT_AIM_POSE } },
    woodgun: { held: { ...DEFAULT_WOODGUN_HELD_POSE }, aim: { ...DEFAULT_WOODGUN_AIM_POSE } },
    nerfgun: { held: { ...DEFAULT_NERFGUN_HELD_POSE }, aim: { ...DEFAULT_NERFGUN_AIM_POSE } },
    knife: { held: { ...DEFAULT_KNIFE_HELD_POSE }, aim: { ...DEFAULT_KNIFE_HELD_POSE } },
    bomb: { held: { ...DEFAULT_BOMB_HELD_POSE }, aim: { ...DEFAULT_BOMB_HELD_POSE } },
    dart: { held: { ...DEFAULT_DART_HELD_POSE }, aim: { ...DEFAULT_DART_HELD_POSE } },
    minicar: { held: { ...DEFAULT_MINICAR_HELD_POSE }, aim: { ...DEFAULT_MINICAR_HELD_POSE } },
  }));
  const [audioVolumes, setAudioVolumes] = useState<AudioVolumes>(() => loadSavedAudioVolumes());
  const [gameSettings, setGameSettings] = useState<GameSettings>(() => loadSavedGameSettings());
  const [keyBindings, setKeyBindings] = useState<KeyBindings>(() => loadSavedKeyBindings());
  const [rebindingAction, setRebindingAction] = useState<KeyAction | null>(null);
  const [playerName, setPlayerName] = useState<string>(() => loadSavedPlayerName());
  const [playerSkin, setPlayerSkin] = useState<string>(() => loadSavedPlayerSkin());
  const [roomCodeInput, setRoomCodeInput] = useState<string>(() => {
    try {
      return new URLSearchParams(window.location.search).get('room')?.toUpperCase() ?? '';
    } catch {
      return '';
    }
  });
  const [characterPose, setCharacterPose] = useState<HeldPose>(() => ({
    ...DEFAULT_CHARACTER_POSE,
  }));
  const [copied, setCopied] = useState(false);
  const [copiedProp, setCopiedProp] = useState(false);
  const [copiedCharacter, setCopiedCharacter] = useState(false);
  const [copiedAudio, setCopiedAudio] = useState(false);
  const [copiedSettings, setCopiedSettings] = useState(false);
  const [copiedInvite, setCopiedInvite] = useState<'code' | 'link' | null>(null);

  const audioVolumesRef = useRef(audioVolumes);
  audioVolumesRef.current = audioVolumes;
  const gameSettingsRef = useRef(gameSettings);
  gameSettingsRef.current = gameSettings;
  const keyBindingsRef = useRef(keyBindings);
  keyBindingsRef.current = keyBindings;
  const playerNameRef = useRef(playerName);
  playerNameRef.current = playerName;
  const playerSkinRef = useRef(playerSkin);
  playerSkinRef.current = playerSkin;
  const appScreenRef = useRef(appScreen);
  appScreenRef.current = appScreen;
  const activeRoomConfigRef = useRef(activeRoomConfig);
  activeRoomConfigRef.current = activeRoomConfig;

  const pendingSignupPseudoRef = useRef<string | undefined>(undefined);
  const cloudLoadedForUidRef = useRef<string | null>(null);
  const lastSavedSnapshotRef = useRef<string>('');

  const phaseRef = useRef<GamePhase>(phase);
  phaseRef.current = phase;

  const activeWeaponKind: WeaponKind = hudState.heldWeaponKind ?? 'watergun';
  const isGunKind =
    activeWeaponKind === 'watergun' ||
    activeWeaponKind === 'woodgun' ||
    activeWeaponKind === 'nerfgun';
  const isAimMode = isGunKind && hudState.aimingGun;
  const activePose = isAimMode
    ? weaponPoses[activeWeaponKind].aim
    : weaponPoses[activeWeaponKind].held;

  const updatePoseField = useCallback(
    <K extends keyof HeldPose>(key: K, value: HeldPose[K]) => {
      const kind = activeWeaponKind;
      const slot = isAimMode ? 'aim' : 'held';
      setWeaponPoses((prev) => {
        const nextPose = { ...prev[kind][slot], [key]: value };
        if (slot === 'aim') {
          engineRef.current?.setAimPose(kind, nextPose);
        } else {
          engineRef.current?.setHeldPose(kind, nextPose);
        }
        return {
          ...prev,
          [kind]: {
            ...prev[kind],
            [slot]: nextPose,
          },
        };
      });
    },
    [activeWeaponKind, isAimMode],
  );

  const rotateAxisBy90 = useCallback(
    (axis: 'rotX' | 'rotY' | 'rotZ') => {
      const kind = activeWeaponKind;
      const slot = isAimMode ? 'aim' : 'held';
      setWeaponPoses((prev) => {
        const nextPose = { ...prev[kind][slot], [axis]: wrapDeg(prev[kind][slot][axis] + 90) };
        if (slot === 'aim') {
          engineRef.current?.setAimPose(kind, nextPose);
        } else {
          engineRef.current?.setHeldPose(kind, nextPose);
        }
        return {
          ...prev,
          [kind]: {
            ...prev[kind],
            [slot]: nextPose,
          },
        };
      });
    },
    [activeWeaponKind, isAimMode],
  );

  const resetActivePose = useCallback(() => {
    const kind = activeWeaponKind;
    const slot = isAimMode ? 'aim' : 'held';
    const base =
      kind === 'knife'
        ? DEFAULT_KNIFE_HELD_POSE
        : kind === 'bomb'
          ? DEFAULT_BOMB_HELD_POSE
          : kind === 'dart'
            ? DEFAULT_DART_HELD_POSE
            : kind === 'minicar'
              ? DEFAULT_MINICAR_HELD_POSE
              : kind === 'woodgun'
                ? slot === 'aim'
                  ? DEFAULT_WOODGUN_AIM_POSE
                  : DEFAULT_WOODGUN_HELD_POSE
                : kind === 'nerfgun'
                  ? slot === 'aim'
                    ? DEFAULT_NERFGUN_AIM_POSE
                    : DEFAULT_NERFGUN_HELD_POSE
                  : slot === 'aim'
                    ? DEFAULT_AIM_POSE
                    : DEFAULT_HELD_POSE;
    const nextPose = { ...base };
    if (slot === 'aim') {
      engineRef.current?.setAimPose(kind, nextPose);
    } else {
      engineRef.current?.setHeldPose(kind, nextPose);
    }
    setWeaponPoses((prev) => ({
      ...prev,
      [kind]: {
        ...prev[kind],
        [slot]: nextPose,
      },
    }));
  }, [activeWeaponKind, isAimMode]);

  const poseCode = useMemo(
    () =>
      JSON.stringify({
        weapon: activeWeaponKind,
        mode: isAimMode ? 'aim' : 'hip',
        pos: [
          Number(activePose.posX.toFixed(2)),
          Number(activePose.posY.toFixed(2)),
          Number(activePose.posZ.toFixed(2)),
        ],
        rotDeg: [activePose.rotX, activePose.rotY, activePose.rotZ],
        scale: Number(activePose.scale.toFixed(2)),
      }),
    [activePose, activeWeaponKind, isAimMode],
  );

  const copyTextWithFallback = useCallback(async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
  }, []);

  const copyPoseCode = useCallback(async () => {
    await copyTextWithFallback(poseCode);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  }, [copyTextWithFallback, poseCode]);

  const propSizeCode = useMemo(
    () =>
      JSON.stringify({
        objet: hudState.heldItemLabel ?? hudState.heldPropId ?? 'Objet',
        scale: Number(hudState.heldPropScale.toFixed(2)),
        sizeMeters: Number(hudState.heldPropSizeMeters.toFixed(2)),
      }),
    [hudState.heldItemLabel, hudState.heldPropId, hudState.heldPropScale, hudState.heldPropSizeMeters],
  );

  const copyPropSizeCode = useCallback(async () => {
    await copyTextWithFallback(propSizeCode);
    setCopiedProp(true);
    window.setTimeout(() => setCopiedProp(false), 2000);
  }, [copyTextWithFallback, propSizeCode]);

  const updateCharacterPoseField = useCallback(
    <K extends keyof HeldPose>(key: K, value: HeldPose[K]) => {
      setCharacterPose((prev) => {
        const nextPose = { ...prev, [key]: value };
        engineRef.current?.setCharacterPose(nextPose);
        return nextPose;
      });
    },
    [],
  );

  const rotateCharacterAxisBy90 = useCallback((axis: 'rotX' | 'rotY' | 'rotZ') => {
    setCharacterPose((prev) => {
      const nextPose = { ...prev, [axis]: wrapDeg(prev[axis] + 90) };
      engineRef.current?.setCharacterPose(nextPose);
      return nextPose;
    });
  }, []);

  const resetCharacterPose = useCallback(() => {
    const nextPose = { ...DEFAULT_CHARACTER_POSE };
    engineRef.current?.setCharacterPose(nextPose);
    setCharacterPose(nextPose);
  }, []);

  const characterPoseCode = useMemo(
    () =>
      JSON.stringify({
        character: playerSkin,
        pos: [
          Number(characterPose.posX.toFixed(2)),
          Number(characterPose.posY.toFixed(2)),
          Number(characterPose.posZ.toFixed(2)),
        ],
        rotDeg: [characterPose.rotX, characterPose.rotY, characterPose.rotZ],
        scale: Number(characterPose.scale.toFixed(2)),
      }),
    [characterPose, playerSkin],
  );

  const copyCharacterPoseCode = useCallback(async () => {
    await copyTextWithFallback(characterPoseCode);
    setCopiedCharacter(true);
    window.setTimeout(() => setCopiedCharacter(false), 2000);
  }, [characterPoseCode, copyTextWithFallback]);

  const updateAudioVolume = useCallback((key: keyof AudioVolumes, value: number) => {
    setAudioVolumes((prev) => {
      const next = { ...prev, [key]: value };
      engineRef.current?.setAudioVolumes(next);
      try {
        localStorage.setItem(AUDIO_VOLUMES_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage failures
      }
      return next;
    });
  }, []);

  const resetAudioVolumes = useCallback(() => {
    const next = { ...DEFAULT_AUDIO_VOLUMES };
    setAudioVolumes(next);
    engineRef.current?.setAudioVolumes(next);
    try {
      localStorage.setItem(AUDIO_VOLUMES_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage failures
    }
  }, []);

  const audioCode = useMemo(
    () =>
      JSON.stringify({
        audio: {
          ambiance: Number(audioVolumes.ambiance.toFixed(2)),
          musique: Number(audioVolumes.musique.toFixed(2)),
          armes: Number(audioVolumes.armes.toFixed(2)),
          objets: Number(audioVolumes.objets.toFixed(2)),
          mouvements: Number(audioVolumes.mouvements.toFixed(2)),
        },
      }),
    [audioVolumes],
  );

  const copyAudioCode = useCallback(async () => {
    await copyTextWithFallback(audioCode);
    setCopiedAudio(true);
    window.setTimeout(() => setCopiedAudio(false), 2000);
  }, [audioCode, copyTextWithFallback]);

  const updateGameSetting = useCallback(
    <K extends keyof GameSettings>(key: K, value: GameSettings[K]) => {
      setGameSettings((prev) => {
        const next = { ...prev, [key]: value };
        engineRef.current?.setGameSettings(next);
        try {
          localStorage.setItem(GAME_SETTINGS_STORAGE_KEY, JSON.stringify(next));
        } catch {
          // Ignore storage failures
        }
        return next;
      });
    },
    [],
  );

  const resetGameSettings = useCallback(() => {
    const next = { ...DEFAULT_GAME_SETTINGS };
    setGameSettings(next);
    engineRef.current?.setGameSettings(next);
    try {
      localStorage.setItem(GAME_SETTINGS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage failures
    }
  }, []);

  const settingsCode = useMemo(
    () =>
      JSON.stringify({
        settings: {
          graphicsQuality: gameSettings.graphicsQuality,
          grenadeQuality: gameSettings.grenadeQuality,
          grenadeFlashLight: gameSettings.grenadeFlashLight,
          grenadeDecals: gameSettings.grenadeDecals,
          maxDecals: gameSettings.maxDecals,
          splatScale: Number(gameSettings.splatScale.toFixed(2)),
          mouseSensitivity: Number(gameSettings.mouseSensitivity.toFixed(2)),
          fov: gameSettings.fov,
          aimMode: gameSettings.aimMode,
        },
      }),
    [gameSettings],
  );

  const copySettingsCode = useCallback(async () => {
    await copyTextWithFallback(settingsCode);
    setCopiedSettings(true);
    window.setTimeout(() => setCopiedSettings(false), 2000);
  }, [copyTextWithFallback, settingsCode]);

  const resetKeyBindings = useCallback(() => {
    const next = { ...DEFAULT_KEY_BINDINGS };
    setKeyBindings(next);
    setRebindingAction(null);
    engineRef.current?.setKeyBindings(next);
    try {
      localStorage.setItem(KEYBIND_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage failures
    }
  }, []);

  const handlePlayerNameChange = useCallback((value: string) => {
    const trimmed = value.slice(0, 16);
    setPlayerName(trimmed);
    const clean = trimmed || 'Joueur';
    if (engineRef.current) {
      engineRef.current.setPlayerName(clean);
    } else {
      mpClientRef.current?.setPlayerName(clean);
    }
    try {
      localStorage.setItem(PLAYER_NAME_STORAGE_KEY, trimmed.trim() || 'Joueur');
    } catch {
      // Ignore
    }
  }, []);

  const handlePlayerSkinChange = useCallback((skinId: string) => {
    const normalized = normalizeSkinId(skinId);
    setPlayerSkin(normalized);
    if (engineRef.current) {
      engineRef.current.setPlayerSkin(normalized);
    } else {
      mpClientRef.current?.setPlayerSkin(normalized);
    }
    try {
      localStorage.setItem(PLAYER_SKIN_STORAGE_KEY, normalized);
    } catch {
      // Ignore
    }
  }, []);

  const copyRoomCode = useCallback(async () => {
    if (!hudState.multiplayer.roomCode) return;
    await copyTextWithFallback(hudState.multiplayer.roomCode);
    setCopiedInvite('code');
    window.setTimeout(() => setCopiedInvite(null), 2000);
  }, [copyTextWithFallback, hudState.multiplayer.roomCode]);

  const copyInviteLink = useCallback(async () => {
    if (!hudState.multiplayer.roomCode) return;
    const url = new URL(window.location.href);
    url.searchParams.set('room', hudState.multiplayer.roomCode);
    await copyTextWithFallback(url.toString());
    setCopiedInvite('link');
    window.setTimeout(() => setCopiedInvite(null), 2000);
  }, [copyTextWithFallback, hudState.multiplayer.roomCode]);

  const resumeGame = useCallback(() => {
    setRebindingAction(null);
    setPhase('playing');
    engineRef.current?.setPhase('playing');
  }, []);

  const resetPosition = useCallback(() => {
    setRebindingAction(null);
    engineRef.current?.resetPlayer();
    setPhase('playing');
    engineRef.current?.setPhase('playing');
  }, []);

  const bindHomeMpCallbacks = useCallback((client: MultiplayerClient) => {
    client.setCallbacks({
      onStateChange: (state) => {
        setMpRoomState(state);
        if (appScreenRef.current === 'home' && state.roomCode && state.lobbyStatus === 'in_game') {
          activeRoomConfigRef.current = state.config;
          setActiveRoomConfig(state.config);
          setHudState(createInitialHudState(state.config));
          setPhase('playing');
          setAppScreen('game');
        }
      },
      onRemoteState: () => {},
      onRosterSync: (players, selfId) => {
        setMpRoomState((prev) => ({ ...prev, players, selfId }));
      },
      onRemoteRemoved: () => {},
      onRemoteAction: () => {},
      onCarEvent: () => {},
      onPlayerHit: () => {},
      onPlayerRespawned: () => {},
      onMatchmakingStatus: (matchmaking) => {
        setMpRoomState((prev) => ({ ...prev, matchmaking }));
      },
      onMatchmakingMatched: (_code, config) => {
        activeRoomConfigRef.current = config;
        setActiveRoomConfig(config);
        setHudState(createInitialHudState(config));
        setPhase('playing');
        setAppScreen('game');
      },
      onRoomConfigUpdated: (config, players) => {
        activeRoomConfigRef.current = config;
        setActiveRoomConfig(config);
        setMpRoomState((prev) => ({
          ...prev,
          config,
          maxPlayers: config.maxPlayers,
          players,
        }));
      },
      onRoomStarted: (config, players, match) => {
        activeRoomConfigRef.current = config;
        setActiveRoomConfig(config);
        setMpRoomState((prev) => ({
          ...prev,
          lobbyStatus: 'in_game',
          config,
          maxPlayers: config.maxPlayers,
          players,
          match,
        }));
        setHudState(createInitialHudState(config));
        setPhase('playing');
        setAppScreen('game');
      },
      onRoundStart: (players, selfId, match) => {
        setMpRoomState((prev) => ({ ...prev, players, selfId, match }));
      },
      onRoundEnded: (_summary, players, match) => {
        setMpRoomState((prev) => ({ ...prev, players, match }));
      },
      onRoundScoreboard: (match, players) => {
        setMpRoomState((prev) => ({ ...prev, players, match }));
      },
      onMatchTimer: (remainingSec) => {
        setMpRoomState((prev) => ({
          ...prev,
          match: { ...prev.match, remainingSec },
        }));
      },
    });
  }, []);

  useEffect(() => {
    const client = new MultiplayerClient({
      onStateChange: () => {},
      onRemoteState: () => {},
      onRosterSync: () => {},
      onRemoteRemoved: () => {},
      onRemoteAction: () => {},
      onCarEvent: () => {},
      onPlayerHit: () => {},
      onPlayerRespawned: () => {},
      onRoundStart: () => {},
      onRoundEnded: () => {},
      onRoundScoreboard: () => {},
      onMatchTimer: () => {},
    });
    mpClientRef.current = client;
    bindHomeMpCallbacks(client);
    return () => {
      client.dispose();
      mpClientRef.current = null;
    };
  }, [bindHomeMpCallbacks]);

  const handleStartSoloOrGuest = useCallback(() => {
    setRebindingAction(null);
    setPauseTab('general');
    mpClientRef.current?.leaveMatchmaking();
    mpClientRef.current?.leaveRoom();
    const soloCfg = createDefaultRoomConfig('ffa');
    activeRoomConfigRef.current = soloCfg;
    setActiveRoomConfig(soloCfg);
    setHudState(createInitialHudState(soloCfg));
    setPhase('playing');
    setAppScreen('game');
  }, []);

  const handleStartMatchmaking = useCallback((mode: '1v1' | '2v2' | '3v3') => {
    setRebindingAction(null);
    mpClientRef.current?.joinMatchmaking(
      mode,
      playerNameRef.current || 'Joueur',
      playerSkinRef.current,
    );
  }, []);

  const handleCancelMatchmaking = useCallback(() => {
    mpClientRef.current?.leaveMatchmaking();
  }, []);

  const handleCreateWaitingRoom = useCallback(() => {
    setRebindingAction(null);
    mpClientRef.current?.createRoom(
      playerNameRef.current || 'Joueur',
      playerSkinRef.current,
    );
  }, []);

  const handleJoinRoom = useCallback((code: string) => {
    setRebindingAction(null);
    mpClientRef.current?.joinRoom(
      code,
      playerNameRef.current || 'Joueur',
      playerSkinRef.current,
    );
  }, []);

  const handleUpdateRoomConfig = useCallback((config: Partial<RoomConfig>) => {
    mpClientRef.current?.updateRoomConfig(config);
  }, []);

  const handleSwitchTeam = useCallback((team: TeamId) => {
    mpClientRef.current?.switchTeam(team);
  }, []);

  const handleStartLobbyMatch = useCallback(() => {
    setRebindingAction(null);
    setPauseTab('general');
    mpClientRef.current?.startLobbyMatch();
  }, []);

  const handleLeaveLobby = useCallback(() => {
    mpClientRef.current?.leaveRoom();
  }, []);

  const returnToHome = useCallback(() => {
    setRebindingAction(null);
    setPauseTab('general');
    if (mpClientRef.current) {
      bindHomeMpCallbacks(mpClientRef.current);
      mpClientRef.current.leaveMatchmaking();
      mpClientRef.current.leaveRoom();
    } else {
      engineRef.current?.leaveMultiplayerRoom();
    }
    const defCfg = createDefaultRoomConfig('ffa');
    activeRoomConfigRef.current = defCfg;
    setActiveRoomConfig(defCfg);
    setPhase('playing');
    setAppScreen('home');
    setHudState(createInitialHudState(defCfg));
  }, [bindHomeMpCallbacks]);

  const handlePrepareSignupPseudo = useCallback((pseudo: string) => {
    pendingSignupPseudoRef.current = sanitizePseudo(pseudo, 'Joueur');
  }, []);

  const forceCloudSave = useCallback(async () => {
    if (!firebaseUser) return;
    const payload = {
      pseudo: sanitizePseudo(playerNameRef.current, 'Joueur'),
      skin: sanitizeSkinId(playerSkinRef.current),
      audioVolumes: sanitizeAudioVolumes(audioVolumesRef.current),
      keyBindings: sanitizeKeyBindings(keyBindingsRef.current),
    };
    setSyncStatus('saving');
    setSyncError(null);
    try {
      await saveUserProfileUpdate(firebaseUser.uid, payload);
      lastSavedSnapshotRef.current = JSON.stringify(payload);
      setSyncStatus('synced');
    } catch (err) {
      const errObj = err instanceof Error ? err : new Error(String(err));
      setSyncStatus('error');
      setSyncError(errObj.message);
      setFatalFirestoreError(errObj);
      throw errObj;
    }
  }, [firebaseUser]);

  useEffect(() => {
    let active = true;
    const unsubscribe = subscribeToAuth((user) => {
      if (!active) return;
      setAuthReady(true);

      if (!user) {
        setFirebaseUser(null);
        cloudLoadedForUidRef.current = null;
        lastSavedSnapshotRef.current = '';
        setSyncStatus('guest');
        setSyncError(null);
        return;
      }

      setFirebaseUser(user);
      setSyncStatus('loading');
      setSyncError(null);

      const localSeed = {
        pseudo: playerNameRef.current,
        skin: playerSkinRef.current,
        audioVolumes: audioVolumesRef.current,
        keyBindings: keyBindingsRef.current,
      };
      const preferredPseudo = pendingSignupPseudoRef.current;
      pendingSignupPseudoRef.current = undefined;

      void loadOrCreateUserProfile(user, localSeed, preferredPseudo)
        .then(({ profile }) => {
          if (!active) return;

          setPlayerName(profile.pseudo);
          setPlayerSkin(profile.skin);
          setAudioVolumes(profile.audioVolumes);
          setKeyBindings(profile.keyBindings);

          engineRef.current?.setPlayerName(profile.pseudo);
          engineRef.current?.setPlayerSkin(profile.skin);
          engineRef.current?.setAudioVolumes(profile.audioVolumes);
          engineRef.current?.setKeyBindings(profile.keyBindings);

          try {
            localStorage.setItem(PLAYER_NAME_STORAGE_KEY, profile.pseudo);
            localStorage.setItem(PLAYER_SKIN_STORAGE_KEY, profile.skin);
            localStorage.setItem(
              AUDIO_VOLUMES_STORAGE_KEY,
              JSON.stringify(profile.audioVolumes),
            );
            localStorage.setItem(KEYBIND_STORAGE_KEY, JSON.stringify(profile.keyBindings));
          } catch {
            // Ignore localStorage quota failures
          }

          lastSavedSnapshotRef.current = JSON.stringify({
            pseudo: profile.pseudo,
            skin: profile.skin,
            audioVolumes: profile.audioVolumes,
            keyBindings: profile.keyBindings,
          });
          cloudLoadedForUidRef.current = user.uid;
          setSyncStatus('synced');
        })
        .catch((err) => {
          if (!active) return;
          const errObj = err instanceof Error ? err : new Error(String(err));
          setSyncStatus('error');
          setSyncError(errObj.message);
          setFatalFirestoreError(errObj);
        });
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!firebaseUser || cloudLoadedForUidRef.current !== firebaseUser.uid) {
      return;
    }

    const payload = {
      pseudo: sanitizePseudo(playerName, 'Joueur'),
      skin: sanitizeSkinId(playerSkin),
      audioVolumes: sanitizeAudioVolumes(audioVolumes),
      keyBindings: sanitizeKeyBindings(keyBindings),
    };
    const serialized = JSON.stringify(payload);
    if (serialized === lastSavedSnapshotRef.current) {
      return;
    }

    const timer = window.setTimeout(() => {
      setSyncStatus('saving');
      setSyncError(null);
      void saveUserProfileUpdate(firebaseUser.uid, payload)
        .then(() => {
          lastSavedSnapshotRef.current = serialized;
          setSyncStatus('synced');
        })
        .catch((err) => {
          const errObj = err instanceof Error ? err : new Error(String(err));
          setSyncStatus('error');
          setSyncError(errObj.message);
          setFatalFirestoreError(errObj);
        });
    }, 1200);

    return () => window.clearTimeout(timer);
  }, [firebaseUser, playerName, playerSkin, audioVolumes, keyBindings]);

  useEffect(() => {
    if (appScreen !== 'game') return;
    const container = mountRef.current;
    if (!container) return;

    const mpClient = mpClientRef.current;
    const engine = new GameEngine(container, {
      onStateChange: (next) => setHudState(next),
      onRequestPause: () => {
        if (phaseRef.current === 'playing') {
          setPhase('paused');
          engine.setPhase('paused');
        }
      },
      existingMultiplayer: mpClient ?? undefined,
      roomConfig: activeRoomConfigRef.current,
    });

    engine.setAudioVolumes(audioVolumesRef.current);
    engine.setGameSettings(gameSettingsRef.current);
    engine.setKeyBindings(keyBindingsRef.current);
    engine.setPlayerName(playerNameRef.current || 'Joueur');
    engine.setPlayerSkin(playerSkinRef.current);

    engineRef.current = engine;
    return () => {
      engine.dispose();
      engineRef.current = null;
      if (mpClient) {
        bindHomeMpCallbacks(mpClient);
      }
    };
  }, [appScreen, bindHomeMpCallbacks]);

  useEffect(() => {
    if (!rebindingAction) return;
    const captureKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.code === 'Escape') {
        setRebindingAction(null);
        return;
      }
      const nextLabel = formatKeyLabel(e);
      setKeyBindings((prev) => {
        const next: KeyBindings = { ...prev };
        const oldBinding = prev[rebindingAction];
        // Swap if another action already uses this key code
        for (const item of KEY_ACTION_ITEMS) {
          if (item.action !== rebindingAction && next[item.action].code === e.code) {
            next[item.action] = oldBinding;
          }
        }
        next[rebindingAction] = { code: e.code, label: nextLabel };
        engineRef.current?.setKeyBindings(next);
        try {
          localStorage.setItem(KEYBIND_STORAGE_KEY, JSON.stringify(next));
        } catch {
          // Ignore storage failures
        }
        return next;
      });
      setRebindingAction(null);
    };
    window.addEventListener('keydown', captureKey, true);
    return () => window.removeEventListener('keydown', captureKey, true);
  }, [rebindingAction]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (rebindingAction) return;
      if (phaseRef.current === 'paused' && e.code === 'Escape') {
        e.preventDefault();
        resumeGame();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [rebindingAction, resumeGame]);

  const postureLabel = hudState.crouching
    ? `Accroupi [${keyBindings.crouch.label}]`
    : hudState.sprinting
      ? `Course [${keyBindings.sprint.label}]`
      : 'Debout';

  const mpMatch = hudState.multiplayer.match;
  const isRoundPlaying =
    !hudState.multiplayer.roomCode || mpMatch.roundPhase === 'playing';
  const isReplayPhase =
    Boolean(hudState.multiplayer.roomCode) && mpMatch.roundPhase === 'replay';
  const isScoreboardPhase =
    Boolean(hudState.multiplayer.roomCode) &&
    (mpMatch.roundPhase === 'scoreboard' || mpMatch.roundPhase === 'match_end');
  const sortedMatchPlayers = useMemo(() => {
    return [...hudState.multiplayer.players].sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (b.kills !== a.kills) return b.kills - a.kills;
      return a.deaths - b.deaths;
    });
  }, [hudState.multiplayer.players]);

  if (fatalFirestoreError) {
    throw fatalFirestoreError;
  }

  if (appScreen === 'home') {
    return (
      <div
        className="relative w-screen h-screen overflow-hidden bg-[#0e1318] text-slate-100"
        onContextMenu={(e) => e.preventDefault()}
      >
        <BasketballBackdrop3D />
        <HomeScreen
          user={firebaseUser}
          authReady={authReady}
          syncStatus={syncStatus}
          syncError={syncError}
          playerName={playerName}
          playerSkin={playerSkin}
          audioVolumes={audioVolumes}
          gameSettings={gameSettings}
          keyBindings={keyBindings}
          keyActionItems={KEY_ACTION_ITEMS}
          rebindingAction={rebindingAction}
          roomCodeInput={roomCodeInput}
          mpState={mpRoomState}
          onRoomCodeInputChange={setRoomCodeInput}
          onPlayerNameChange={handlePlayerNameChange}
          onPlayerSkinChange={handlePlayerSkinChange}
          onUpdateAudioVolume={updateAudioVolume}
          onResetAudioVolumes={resetAudioVolumes}
          onUpdateGameSetting={updateGameSetting}
          onResetGameSettings={resetGameSettings}
          onStartRebind={setRebindingAction}
          onResetKeyBindings={resetKeyBindings}
          onPrepareSignupPseudo={handlePrepareSignupPseudo}
          onForceCloudSave={forceCloudSave}
          onStartSolo={handleStartSoloOrGuest}
          onStartGuest={handleStartSoloOrGuest}
          onStartMatchmaking={handleStartMatchmaking}
          onCancelMatchmaking={handleCancelMatchmaking}
          onCreateWaitingRoom={handleCreateWaitingRoom}
          onJoinRoom={handleJoinRoom}
          onUpdateRoomConfig={handleUpdateRoomConfig}
          onSwitchTeam={handleSwitchTeam}
          onStartLobbyMatch={handleStartLobbyMatch}
          onLeaveLobby={handleLeaveLobby}
        />
      </div>
    );
  }

  const activeMapTitle =
    activeRoomConfig.mapId === 'basketball' ? 'Terrain Basketball' : 'DiningRoom';
  const isTeamHudMode =
    hudState.multiplayer.config.mode === '2v2' || hudState.multiplayer.config.mode === '3v3';
  const blueTeamScore = sortedMatchPlayers
    .filter((p) => p.team === 'blue')
    .reduce((max, p) => Math.max(max, p.score), 0);
  const redTeamScore = sortedMatchPlayers
    .filter((p) => p.team === 'red')
    .reduce((max, p) => Math.max(max, p.score), 0);

  return (
    <div
      className="relative w-screen h-screen overflow-hidden bg-[#0e1318] text-slate-100"
      onContextMenu={(e) => e.preventDefault()}
    >
      <div ref={mountRef} className="absolute inset-0 cursor-crosshair" />

      {!hudState.loaded && (
        <div className="absolute inset-0 flex items-center justify-center p-4 sm:p-6 pointer-events-auto bg-[#0a0e14]/92 backdrop-blur-md">
          {hudState.loadError ? (
            <div className="w-full max-w-md rounded-xl bg-red-950/90 border border-red-600/60 p-5 text-center shadow-2xl">
              <p className="text-sm font-semibold text-red-100 mb-1">
                Erreur de chargement
              </p>
              <p className="text-xs text-red-200/90">{hudState.loadError}</p>
            </div>
          ) : (
            <div className="w-full max-w-2xl rounded-xl bg-slate-950/90 border border-slate-700/70 shadow-2xl p-5 sm:p-6 flex flex-col gap-4">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h1 className="text-lg sm:text-xl font-bold tracking-tight text-slate-100">
                    {activeMapTitle}
                  </h1>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Chargement des ressources en temps réel
                  </p>
                </div>
                <div className="text-right shrink-0">
                  <div className="text-xl font-mono font-bold tabular-nums text-amber-300">
                    {hudState.loadingProgress.percent}%
                  </div>
                  <div className="text-[11px] font-mono tabular-nums text-slate-400">
                    {hudState.loadingProgress.completedCount} / {hudState.loadingProgress.totalCount} éléments
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                <div className="w-full h-2.5 rounded-full bg-slate-900 border border-slate-800 overflow-hidden">
                  <motion.div
                    className="h-full bg-gradient-to-r from-amber-500 via-amber-400 to-emerald-400"
                    initial={{ width: '0%' }}
                    animate={{ width: `${hudState.loadingProgress.percent}%` }}
                    transition={{ duration: 0.2, ease: 'easeOut' }}
                  />
                </div>
                <div className="flex items-center gap-2 text-xs text-amber-200 min-h-[18px]">
                  <span className="inline-block w-2 h-2 rounded-full bg-amber-400 animate-pulse shrink-0" />
                  <span className="truncate font-medium">
                    {hudState.loadingProgress.currentLabel}
                  </span>
                </div>
              </div>

              <div className="max-h-[48vh] overflow-y-auto pr-1 grid grid-cols-1 sm:grid-cols-2 gap-2">
                {hudState.loadingProgress.items.map((item) => {
                  const isDone = item.status === 'done';
                  const isLoading = item.status === 'loading';
                  return (
                    <div
                      key={item.id}
                      className={`px-3 py-2 rounded-lg border text-xs flex items-center justify-between gap-2 transition-colors ${
                        isDone
                          ? 'bg-emerald-950/35 border-emerald-500/35 text-emerald-100'
                          : isLoading
                            ? 'bg-amber-950/45 border-amber-400/60 text-amber-100'
                            : 'bg-slate-900/60 border-slate-800/80 text-slate-400'
                      }`}
                    >
                      <div className="min-w-0 flex items-center gap-2">
                        <span
                          className={`inline-block w-2 h-2 rounded-full shrink-0 ${
                            isDone
                              ? 'bg-emerald-400'
                              : isLoading
                                ? 'bg-amber-400 animate-pulse'
                                : 'bg-slate-600'
                          }`}
                        />
                        <div className="min-w-0">
                          <div className="truncate font-medium">{item.label}</div>
                          <div className="text-[10px] opacity-75 truncate">
                            {item.category}
                            {item.detail ? ` · ${item.detail}` : ''}
                          </div>
                        </div>
                      </div>
                      <span
                        className={`text-[10px] font-mono shrink-0 ${
                          isDone
                            ? 'text-emerald-300'
                            : isLoading
                              ? 'text-amber-300'
                              : 'text-slate-500'
                        }`}
                      >
                        {isDone ? 'Prêt' : isLoading ? 'En cours' : 'Attente'}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {hudState.loaded && phase === 'playing' && (
        <div className="absolute inset-0 pointer-events-none">
          {/* Top-left minimal posture, coords & passe-murs status */}
          <div className="absolute top-3 left-3 px-3 py-1.5 rounded bg-slate-950/75 border border-slate-700/60 text-[11px] font-mono tabular-nums text-slate-200 flex items-center gap-3">
            <span>
              X {hudState.x.toFixed(1)} · Y {hudState.y.toFixed(1)} · Z {hudState.z.toFixed(1)}
            </span>
            <span className={hudState.crouching || hudState.sprinting ? 'text-amber-300 font-semibold' : 'text-slate-300'}>
              {postureLabel}
            </span>
            <span className={hudState.noclip ? 'text-amber-300 font-semibold' : 'text-slate-400'}>
              [{keyBindings.noclip.label}] {hudState.noclip ? 'Passe-murs ACTIF' : 'Collisions'}
            </span>
          </div>

          {/* Top-center Multiplayer Match Timer & Score Bar */}
          {hudState.multiplayer.roomCode && (
            <div className="absolute top-3 left-1/2 -translate-x-1/2 flex flex-col items-center gap-1.5">
              <div className="px-3.5 py-1.5 rounded-lg bg-slate-950/85 border border-slate-700/75 shadow-lg flex items-center gap-3 text-xs font-mono">
                <span className="text-[11px] uppercase tracking-wider text-amber-300 font-bold">
                  Manche {mpMatch.roundNumber}
                </span>
                <span className="h-3.5 w-px bg-slate-700" />
                <span
                  className={`text-sm font-black tabular-nums tracking-wider ${
                    hudState.multiplayer.players.length < 2
                      ? 'text-slate-400'
                      : mpMatch.remainingSec <= 10
                        ? 'text-red-400 animate-pulse'
                        : mpMatch.remainingSec <= 30
                          ? 'text-amber-300'
                          : 'text-white'
                  }`}
                >
                  {formatCountdown(mpMatch.remainingSec)}
                </span>
                <span className="h-3.5 w-px bg-slate-700" />
                <span className="text-[11px] text-slate-300">
                  Premier à <strong className="text-emerald-300">{mpMatch.targetScore}</strong>
                </span>
              </div>

              {hudState.multiplayer.players.length < 2 ? (
                <div className="px-2.5 py-0.5 rounded bg-slate-950/75 border border-slate-800 text-[10px] text-slate-400">
                  En attente d’un autre joueur pour lancer le chrono...
                </div>
              ) : (
                <div className="flex flex-col items-center gap-1">
                  {isTeamHudMode && (
                    <div className="px-3 py-0.5 rounded bg-slate-950/85 border border-slate-700 text-[11px] font-mono flex items-center gap-2.5">
                      <span className="text-sky-300 font-bold">
                        Bleu {blueTeamScore}/{mpMatch.targetScore}
                      </span>
                      <span className="text-slate-500">vs</span>
                      <span className="text-rose-300 font-bold">
                        Rouge {redTeamScore}/{mpMatch.targetScore}
                      </span>
                    </div>
                  )}
                  <div className="flex flex-wrap items-center justify-center gap-1.5">
                    {sortedMatchPlayers.map((p) => {
                      const isSelf = p.id === hudState.multiplayer.selfId;
                      const skinOpt = getSkinOption(p.skin);
                      const teamStyle =
                        isTeamHudMode && p.team === 'blue'
                          ? 'bg-sky-950/80 border-sky-400/70 text-sky-100'
                          : isTeamHudMode && p.team === 'red'
                            ? 'bg-rose-950/80 border-rose-400/70 text-rose-100'
                            : isSelf
                              ? 'bg-emerald-950/80 border-emerald-500/60 text-emerald-100'
                              : 'bg-slate-950/80 border-slate-700/70 text-slate-200';
                      return (
                        <div
                          key={p.id}
                          className={`px-2.5 py-0.5 rounded border text-[11px] font-mono flex items-center gap-1.5 ${teamStyle}`}
                        >
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: skinOpt.accentHex }}
                          />
                          <span className="font-sans font-semibold max-w-20 truncate">{p.name}</span>
                          <span className="font-black text-amber-300 tabular-nums">
                            {p.score}/{mpMatch.targetScore}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Top-right multiplayer room badge & live killfeed */}
          {(hudState.multiplayer.roomCode || hudState.killFeed.length > 0) && (
            <div className="absolute top-3 right-3 flex flex-col items-end gap-1.5">
              {hudState.multiplayer.roomCode && (
                <div className="px-3 py-1.5 rounded bg-slate-950/80 border border-emerald-500/50 text-[11px] font-mono text-emerald-200 flex items-center gap-2.5">
                  <span>
                    Salon <strong className="text-white">{hudState.multiplayer.roomCode}</strong>
                  </span>
                  <span className="text-slate-300">
                    {hudState.multiplayer.players.length}/{hudState.multiplayer.maxPlayers} joueurs
                  </span>
                </div>
              )}
              {hudState.killFeed.map((entry) => (
                <div
                  key={entry.id}
                  className={`px-2.5 py-1 rounded bg-slate-950/85 border text-[11px] flex items-center gap-1.5 ${
                    entry.isHeadshot
                      ? 'border-amber-400/75 text-amber-200'
                      : 'border-slate-700/75 text-slate-200'
                  }`}
                >
                  <span className="font-semibold text-white">{entry.attackerName}</span>
                  <span className="text-slate-400">
                    [{WEAPON_DISPLAY_NAMES[entry.weaponKind] ?? entry.weaponKind}]
                  </span>
                  {entry.isHeadshot && (
                    <span className="px-1 rounded bg-amber-500/25 text-amber-300 font-bold text-[10px]">
                      TÊTE
                    </span>
                  )}
                  <span className="font-semibold text-red-300">{entry.victimName}</span>
                </div>
              ))}
            </div>
          )}

          {/* Left-side live weapon calibration drawer */}
          {hudState.heldWeaponKind && hudState.calibratingGun && (
            <div
              className="absolute top-12 left-3 w-72 max-h-[calc(100vh-5rem)] overflow-y-auto rounded-lg border border-slate-700/80 p-3 space-y-2.5 text-xs pointer-events-auto"
              style={{ background: 'rgba(10, 14, 22, 0.92)' }}
            >
              <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                <span className="font-semibold text-amber-300 truncate pr-2">
                  Réglage — {hudState.heldItemLabel}
                </span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.currentTarget.blur();
                    engineRef.current?.setCalibratingGun(false);
                  }}
                  className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-600 text-[11px] text-slate-200 cursor-pointer"
                >
                  Fermer [G]
                </button>
              </div>

              {isGunKind && (
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.currentTarget.blur();
                      engineRef.current?.setAimingGun(false);
                    }}
                    className={`py-1 rounded border text-[11px] font-semibold cursor-pointer transition-colors ${
                      !isAimMode
                        ? 'bg-amber-500 text-slate-950 border-amber-400'
                        : 'bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-700'
                    }`}
                  >
                    Position normale
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.currentTarget.blur();
                      engineRef.current?.setAimingGun(true);
                    }}
                    className={`py-1 rounded border text-[11px] font-semibold cursor-pointer transition-colors ${
                      isAimMode
                        ? 'bg-amber-500 text-slate-950 border-amber-400'
                        : 'bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-700'
                    }`}
                  >
                    Visée (Clic droit)
                  </button>
                </div>
              )}

              <div className="space-y-1.5">
                <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                  Position dans la main
                </div>
                {(
                  [
                    ['posX', 'Gauche / Droite (X)', -0.6, 0.6, 0.01],
                    ['posY', 'Bas / Haut (Y)', -0.6, 0.6, 0.01],
                    ['posZ', 'Avant / Arrière (Z)', -1.0, -0.1, 0.01],
                  ] as const
                ).map(([key, label, min, max, step]) => (
                  <label key={key} className="block space-y-0.5">
                    <div className="flex justify-between text-[11px]">
                      <span className="text-slate-300">{label}</span>
                      <span className="font-mono tabular-nums text-amber-200">
                        {activePose[key].toFixed(2)}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={min}
                      max={max}
                      step={step}
                      value={activePose[key]}
                      onChange={(e) => updatePoseField(key, Number(e.target.value))}
                      className="w-full accent-amber-400 cursor-pointer"
                    />
                  </label>
                ))}
              </div>

              <div className="space-y-1.5 pt-1 border-t border-slate-800">
                <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                  Rotation (degrés)
                </div>
                {(
                  [
                    ['rotX', 'Inclinaison (X)'],
                    ['rotY', 'Orientation (Y)'],
                    ['rotZ', 'Roulis (Z)'],
                  ] as const
                ).map(([key, label]) => (
                  <div key={key} className="space-y-0.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-slate-300">{label}</span>
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono tabular-nums text-amber-200">
                          {activePose[key]}°
                        </span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.currentTarget.blur();
                            rotateAxisBy90(key);
                          }}
                          className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[10px] text-slate-200 cursor-pointer"
                        >
                          +90°
                        </button>
                      </div>
                    </div>
                    <input
                      type="range"
                      min={-180}
                      max={180}
                      step={1}
                      value={activePose[key]}
                      onChange={(e) => updatePoseField(key, Number(e.target.value))}
                      className="w-full accent-amber-400 cursor-pointer"
                    />
                  </div>
                ))}
              </div>

              <div className="pt-1 border-t border-slate-800">
                <label className="block space-y-0.5">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-slate-300">Taille (Échelle)</span>
                    <span className="font-mono tabular-nums text-amber-200">
                      {activePose.scale.toFixed(2)}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.4}
                    max={2.4}
                    step={0.02}
                    value={activePose.scale}
                    onChange={(e) => updatePoseField('scale', Number(e.target.value))}
                    className="w-full accent-amber-400 cursor-pointer"
                  />
                </label>
              </div>

              <div className="pt-1.5 border-t border-slate-800 space-y-1.5">
                <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                  {isAimMode ? 'Code visée à me renvoyer' : 'Code normal à me renvoyer'}
                </div>
                <pre className="select-all font-mono text-[10px] leading-snug bg-slate-950 border border-slate-800 rounded p-2 text-amber-200 break-all whitespace-pre-wrap">
                  {poseCode}
                </pre>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.currentTarget.blur();
                      copyPoseCode();
                    }}
                    className="flex-1 py-1.5 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-[11px] cursor-pointer transition-colors"
                  >
                    {copied ? 'Code copié !' : 'Copier le code'}
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.currentTarget.blur();
                      resetActivePose();
                    }}
                    className="px-2.5 py-1.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-600 text-slate-200 font-medium text-[11px] cursor-pointer transition-colors"
                  >
                    Réinitialiser
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Left-side live size editor drawer for any held random prop [G] */}
          {!hudState.heldWeaponKind && hudState.heldItemLabel && hudState.calibratingProp && (
            <div
              className="absolute top-12 left-3 w-72 rounded-lg border border-slate-700/80 p-3 space-y-3 text-xs pointer-events-auto"
              style={{ background: 'rgba(10, 14, 22, 0.92)' }}
            >
              <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                <span className="font-semibold text-sky-300 truncate pr-2">
                  Taille — {hudState.heldItemLabel}
                </span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.currentTarget.blur();
                    engineRef.current?.setCalibratingGun(false);
                  }}
                  className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-600 text-[11px] text-slate-200 cursor-pointer shrink-0"
                >
                  Fermer [G]
                </button>
              </div>

              <label className="block space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span className="text-slate-300">Taille (Échelle)</span>
                  <span className="font-mono tabular-nums text-sky-200">
                    {hudState.heldPropScale.toFixed(2)}× ({hudState.heldPropSizeMeters.toFixed(2)} m)
                  </span>
                </div>
                <input
                  type="range"
                  min={0.25}
                  max={3.5}
                  step={0.05}
                  value={hudState.heldPropScale}
                  onChange={(e) => engineRef.current?.setHeldPropScale(Number(e.target.value))}
                  className="w-full accent-sky-400 cursor-pointer"
                />
              </label>

              <div className="grid grid-cols-4 gap-1.5">
                {[0.5, 1, 1.5, 2.5].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={(e) => {
                      e.currentTarget.blur();
                      engineRef.current?.setHeldPropScale(preset);
                    }}
                    className={`py-1 rounded border text-[11px] font-mono cursor-pointer transition-colors ${
                      Math.abs(hudState.heldPropScale - preset) < 0.03
                        ? 'bg-sky-500 text-slate-950 border-sky-400 font-bold'
                        : 'bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-700'
                    }`}
                  >
                    {preset}×
                  </button>
                ))}
              </div>

              <div className="pt-1.5 border-t border-slate-800 space-y-1.5">
                <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                  Code taille à me renvoyer
                </div>
                <pre className="select-all font-mono text-[10px] leading-snug bg-slate-950 border border-slate-800 rounded p-2 text-sky-200 break-all whitespace-pre-wrap">
                  {propSizeCode}
                </pre>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.currentTarget.blur();
                      copyPropSizeCode();
                    }}
                    className="flex-1 py-1.5 rounded bg-sky-500 hover:bg-sky-400 text-slate-950 font-bold text-[11px] cursor-pointer transition-colors"
                  >
                    {copiedProp ? 'Code copié !' : 'Copier le code'}
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.currentTarget.blur();
                      engineRef.current?.setHeldPropScale(1);
                    }}
                    className="px-2.5 py-1.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-600 text-slate-200 font-medium text-[11px] cursor-pointer transition-colors"
                  >
                    Réinitialiser
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Left-side live 3D Character calibration drawer [G with empty hands] */}
          {hudState.calibratingCharacter && (
            <div
              className="absolute top-12 left-3 w-72 max-h-[calc(100vh-5rem)] overflow-y-auto rounded-lg border border-emerald-700/80 p-3 space-y-2.5 text-xs pointer-events-auto"
              style={{ background: 'rgba(10, 14, 22, 0.92)' }}
            >
              <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                <span className="font-semibold text-emerald-300 truncate pr-2">
                  Réglage — Personnage 3D
                </span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.currentTarget.blur();
                    engineRef.current?.setCalibratingCharacter(false);
                  }}
                  className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-600 text-[11px] text-slate-200 cursor-pointer shrink-0"
                >
                  Fermer [{keyBindings.calibrate.label}]
                </button>
              </div>

              <div className="text-[11px] text-slate-400 leading-snug">
                Glissez sur l’écran pour tourner autour du personnage · Molette pour zoomer.
              </div>

              <div className="space-y-1.5">
                <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                  Position du modèle (m)
                </div>
                {(
                  [
                    ['posX', 'Gauche / Droite (X)', -1.5, 1.5, 0.01],
                    ['posY', 'Bas / Haut (Y)', -1.5, 1.5, 0.01],
                    ['posZ', 'Avant / Arrière (Z)', -1.5, 1.5, 0.01],
                  ] as const
                ).map(([key, label, min, max, step]) => (
                  <label key={key} className="block space-y-0.5">
                    <div className="flex justify-between text-[11px]">
                      <span className="text-slate-300">{label}</span>
                      <span className="font-mono tabular-nums text-emerald-200">
                        {characterPose[key].toFixed(2)}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={min}
                      max={max}
                      step={step}
                      value={characterPose[key]}
                      onChange={(e) => updateCharacterPoseField(key, Number(e.target.value))}
                      className="w-full accent-emerald-400 cursor-pointer"
                    />
                  </label>
                ))}
              </div>

              <div className="space-y-1.5 pt-1 border-t border-slate-800">
                <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                  Rotation (degrés)
                </div>
                {(
                  [
                    ['rotX', 'Inclinaison (X)'],
                    ['rotY', 'Orientation (Y)'],
                    ['rotZ', 'Roulis (Z)'],
                  ] as const
                ).map(([key, label]) => (
                  <div key={key} className="space-y-0.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-slate-300">{label}</span>
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono tabular-nums text-emerald-200">
                          {characterPose[key]}°
                        </span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.currentTarget.blur();
                            rotateCharacterAxisBy90(key);
                          }}
                          className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[10px] text-slate-200 cursor-pointer"
                        >
                          +90°
                        </button>
                      </div>
                    </div>
                    <input
                      type="range"
                      min={-180}
                      max={180}
                      step={1}
                      value={characterPose[key]}
                      onChange={(e) => updateCharacterPoseField(key, Number(e.target.value))}
                      className="w-full accent-emerald-400 cursor-pointer"
                    />
                  </div>
                ))}
              </div>

              <div className="pt-1 border-t border-slate-800">
                <label className="block space-y-0.5">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-slate-300">Taille (Échelle)</span>
                    <span className="font-mono tabular-nums text-emerald-200">
                      {characterPose.scale.toFixed(2)}×
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.2}
                    max={3.0}
                    step={0.02}
                    value={characterPose.scale}
                    onChange={(e) => updateCharacterPoseField('scale', Number(e.target.value))}
                    className="w-full accent-emerald-400 cursor-pointer"
                  />
                </label>
              </div>

              <div className="pt-1.5 border-t border-slate-800 space-y-1.5">
                <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                  Code personnage à me renvoyer
                </div>
                <pre className="select-all font-mono text-[10px] leading-snug bg-slate-950 border border-slate-800 rounded p-2 text-emerald-200 break-all whitespace-pre-wrap">
                  {characterPoseCode}
                </pre>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.currentTarget.blur();
                      copyCharacterPoseCode();
                    }}
                    className="flex-1 py-1.5 rounded bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-[11px] cursor-pointer transition-colors"
                  >
                    {copiedCharacter ? 'Code copié !' : 'Copier le code'}
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.currentTarget.blur();
                      resetCharacterPose();
                    }}
                    className="px-2.5 py-1.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-600 text-slate-200 font-medium text-[11px] cursor-pointer transition-colors"
                  >
                    Réinitialiser
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Explosion damage red screen flash */}
          {hudState.damageFlash > 0.01 && (
            <div
              className="absolute inset-0 pointer-events-none"
              style={{
                background: `radial-gradient(circle, rgba(220,38,38,0) 45%, rgba(220,38,38,${(hudState.damageFlash * 0.58).toFixed(2)}) 100%)`,
              }}
            />
          )}

          {/* Elimination notice (only when not showing killer POV replay or scoreboard) */}
          {hudState.eliminated && isRoundPlaying && (
            <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
              <div className="px-5 py-3 rounded-lg bg-red-950/90 border border-red-500/80 text-center space-y-1">
                <div className="text-base font-bold text-red-200">
                  Vous avez crié — Perdu !!
                </div>
                <div className="text-xs text-red-300">Réapparition imminente...</div>
              </div>
            </div>
          )}

          {/* Broadcast Action Replay / Killer-POV Overlay */}
          <AnimatePresence>
            {isReplayPhase && hudState.replayInfo && (
              <motion.div
                key="replay-hud"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.25 }}
                className="absolute inset-0 pointer-events-none flex flex-col justify-between"
              >
                <div className="h-12 bg-gradient-to-b from-black/85 to-transparent" />
                <motion.div
                  initial={{ y: 24, opacity: 0 }}
                  animate={{ y: 0, opacity: 1 }}
                  exit={{ y: 16, opacity: 0 }}
                  transition={{ type: 'spring', stiffness: 320, damping: 26 }}
                  className="mx-auto mb-16 w-full max-w-xl px-4"
                >
                  <div className="rounded-xl bg-slate-950/90 border border-red-500/60 shadow-2xl p-3.5 space-y-2 backdrop-blur-md">
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2">
                        <span className="w-2.5 h-2.5 rounded-full bg-red-500 animate-ping" />
                        <span className="text-[11px] font-mono font-black uppercase tracking-widest text-red-400">
                          REPLAY · POV DE {hudState.replayInfo.killerName}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <span className="px-2 py-0.5 rounded bg-slate-800 border border-slate-600 text-[10px] font-semibold text-slate-200">
                          {WEAPON_DISPLAY_NAMES[hudState.replayInfo.weaponKind] ??
                            hudState.replayInfo.weaponKind}
                        </span>
                        {hudState.replayInfo.isHeadshot && (
                          <span className="px-2 py-0.5 rounded bg-amber-500/25 border border-amber-400/70 text-[10px] font-black text-amber-300">
                            TIR DANS LA TÊTE
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center justify-between text-xs text-slate-300">
                      <span>
                        Action décisive sur{' '}
                        <strong className="text-red-300">{hudState.replayInfo.victimName}</strong>
                      </span>
                      <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                        {Math.round(hudState.replayInfo.progress * 100)}%
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                      <div
                        className="h-full bg-gradient-to-r from-red-500 via-amber-400 to-emerald-400 transition-all duration-75"
                        style={{
                          width: `${Math.min(100, Math.round(hudState.replayInfo.progress * 100))}%`,
                        }}
                      />
                    </div>
                  </div>
                </motion.div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Motion Design Round-End & Match-Win Scoreboard Overlay */}
          <AnimatePresence>
            {isScoreboardPhase && (
              <motion.div
                key={`scoreboard-${mpMatch.roundNumber}-${mpMatch.roundPhase}`}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.28 }}
                className="absolute inset-0 flex items-center justify-center p-4 pointer-events-none"
                style={{ background: 'rgba(8, 12, 20, 0.72)', backdropFilter: 'blur(6px)' }}
              >
                <motion.div
                  initial={{ opacity: 0, scale: 0.9, y: 26 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.94, y: -16 }}
                  transition={{ type: 'spring', stiffness: 280, damping: 24 }}
                  className="w-full max-w-2xl rounded-2xl bg-slate-950/95 border border-slate-700/80 shadow-2xl overflow-hidden"
                >
                  {/* Animated Header Banner */}
                  <div
                    className={`px-6 py-4 border-b border-slate-800 ${
                      mpMatch.roundPhase === 'match_end'
                        ? 'bg-gradient-to-r from-amber-500/25 via-yellow-500/15 to-emerald-500/20'
                        : mpMatch.lastRoundSummary?.reason === 'draw'
                          ? 'bg-gradient-to-r from-amber-500/25 via-slate-900 to-sky-500/25'
                          : mpMatch.lastRoundSummary?.reason === 'timeout'
                            ? 'bg-gradient-to-r from-sky-500/20 via-slate-900 to-amber-500/15'
                            : 'bg-gradient-to-r from-red-500/20 via-slate-900 to-amber-500/20'
                    }`}
                  >
                    <motion.div
                      initial={{ opacity: 0, y: -8 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ delay: 0.08 }}
                      className="flex items-center justify-between gap-2"
                    >
                      <span className="text-[11px] font-mono uppercase tracking-[0.22em] text-amber-300 font-bold">
                        {mpMatch.roundPhase === 'match_end'
                          ? 'FIN DE LA PARTIE · VICTOIRE EN 5'
                          : mpMatch.lastRoundSummary?.reason === 'draw'
                            ? `MANCHE ${mpMatch.roundNumber} · ÉGALITÉ`
                            : `MANCHE ${mpMatch.roundNumber} TERMINÉE`}
                      </span>
                      <span className="px-2.5 py-0.5 rounded bg-slate-900/90 border border-slate-700 text-[11px] font-mono text-slate-300">
                        Objectif : {mpMatch.targetScore} pts
                      </span>
                    </motion.div>

                    <motion.h2
                      initial={{ opacity: 0, x: -14 }}
                      animate={{ opacity: 1, x: 0 }}
                      transition={{ type: 'spring', stiffness: 320, damping: 25, delay: 0.14 }}
                      className={`mt-1.5 font-black tracking-tight text-white ${
                        mpMatch.lastRoundSummary?.reason === 'draw'
                          ? 'text-3xl sm:text-4xl tracking-wider text-amber-300'
                          : 'text-2xl sm:text-3xl'
                      }`}
                    >
                      {mpMatch.roundPhase === 'match_end' &&
                      mpMatch.lastRoundSummary?.matchWinnerName
                        ? `${mpMatch.lastRoundSummary.matchWinnerName} remporte la partie !`
                        : mpMatch.lastRoundSummary?.reason === 'draw'
                          ? 'ÉGALITÉ !'
                          : mpMatch.lastRoundSummary?.reason === 'timeout'
                            ? 'Coup de sifflet — Temps écoulé !'
                            : mpMatch.lastRoundSummary?.winnerTeam
                              ? mpMatch.lastRoundSummary.winnerTeam === 'blue'
                                ? 'L’Équipe Bleue remporte la manche !'
                                : 'L’Équipe Rouge remporte la manche !'
                              : mpMatch.lastRoundSummary?.killerName
                                ? mpMatch.lastRoundSummary.killerId ===
                                  mpMatch.lastRoundSummary.victimId
                                  ? `${mpMatch.lastRoundSummary.victimName} s’est fait exploser !`
                                  : `${mpMatch.lastRoundSummary.killerName} remporte la manche !`
                                : 'Fin de manche'}
                    </motion.h2>

                    <motion.p
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      transition={{ delay: 0.22 }}
                      className="mt-1 text-xs text-slate-300 flex flex-wrap items-center gap-2"
                    >
                      {mpMatch.lastRoundSummary?.reason === 'draw' ? (
                        <span>
                          Double élimination simultanée — aucun point attribué.
                        </span>
                      ) : mpMatch.lastRoundSummary?.reason === 'timeout' ? (
                        <span>
                          Le temps de la manche est écoulé — aucun point attribué.
                        </span>
                      ) : mpMatch.lastRoundSummary?.killerName &&
                        mpMatch.lastRoundSummary?.victimName ? (
                        <>
                          <span>
                            {mpMatch.lastRoundSummary.killerId ===
                            mpMatch.lastRoundSummary.victimId
                              ? `${mpMatch.lastRoundSummary.victimName} n’a pas survécu.`
                              : `${mpMatch.lastRoundSummary.killerName} a éliminé ${mpMatch.lastRoundSummary.victimName}`}
                          </span>
                          {mpMatch.lastRoundSummary.weaponKind && (
                            <span className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-[10px] font-semibold text-amber-200">
                              {WEAPON_DISPLAY_NAMES[mpMatch.lastRoundSummary.weaponKind] ??
                                mpMatch.lastRoundSummary.weaponKind}
                            </span>
                          )}
                          {mpMatch.lastRoundSummary.isHeadshot && (
                            <span className="px-2 py-0.5 rounded bg-red-500/25 border border-red-400/70 text-[10px] font-bold text-red-200">
                              TIR DANS LA TÊTE
                            </span>
                          )}
                        </>
                      ) : null}
                    </motion.p>
                  </div>

                  {/* Staggered Ranked Scoreboard Rows */}
                  <div className="p-5 space-y-2.5">
                    {sortedMatchPlayers.map((p, index) => {
                      const isSelf = p.id === hudState.multiplayer.selfId;
                      const isWinner =
                        mpMatch.lastRoundSummary?.matchWinnerId === p.id ||
                        (mpMatch.lastRoundSummary?.reason === 'elimination' &&
                          mpMatch.lastRoundSummary?.killerId === p.id &&
                          mpMatch.lastRoundSummary?.killerId !==
                            mpMatch.lastRoundSummary?.victimId);
                      const skinOpt = getSkinOption(p.skin);

                      return (
                        <motion.div
                          key={p.id}
                          initial={{ opacity: 0, x: -24, scale: 0.96 }}
                          animate={{ opacity: 1, x: 0, scale: 1 }}
                          transition={{
                            type: 'spring',
                            stiffness: 300,
                            damping: 24,
                            delay: 0.12 + index * 0.07,
                          }}
                          className={`rounded-xl border px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                            isWinner
                              ? 'bg-amber-950/35 border-amber-400/75'
                              : isSelf
                                ? 'bg-emerald-950/35 border-emerald-500/60'
                                : 'bg-slate-900/90 border-slate-800'
                          }`}
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <span
                              className={`w-7 h-7 rounded-lg flex items-center justify-center font-mono font-black text-xs shrink-0 ${
                                index === 0
                                  ? 'bg-amber-400 text-slate-950'
                                  : 'bg-slate-800 text-slate-300'
                              }`}
                            >
                              #{index + 1}
                            </span>
                            <span
                              className="w-3 h-3 rounded-full shrink-0 border border-white/40"
                              style={{ backgroundColor: skinOpt.accentHex }}
                            />
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="font-bold text-sm text-white truncate">
                                  {p.name}
                                </span>
                                {isTeamHudMode && p.team && (
                                  <span
                                    className={`px-1.5 py-0.5 rounded border text-[10px] font-bold ${
                                      p.team === 'blue'
                                        ? 'bg-sky-500/20 border-sky-400/60 text-sky-200'
                                        : 'bg-rose-500/20 border-rose-400/60 text-rose-200'
                                    }`}
                                  >
                                    {p.team === 'blue' ? 'Bleu' : 'Rouge'}
                                  </span>
                                )}
                                {isSelf && (
                                  <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-400/50 text-[10px] font-semibold text-emerald-300">
                                    Vous
                                  </span>
                                )}
                                {isWinner && (
                                  <span className="px-1.5 py-0.5 rounded bg-amber-500/25 border border-amber-400/60 text-[10px] font-bold text-amber-200">
                                    {mpMatch.roundPhase === 'match_end' ? 'CHAMPION' : '+1 PT'}
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] font-mono text-slate-400 flex items-center gap-2.5 mt-0.5">
                                <span>{p.kills} Élim.</span>
                                <span>{p.headshots} Tête</span>
                                <span>{p.deaths} Morts</span>
                              </div>
                            </div>
                          </div>

                          {/* Animated 5-pip Score Bar */}
                          <div className="flex items-center gap-3 shrink-0">
                            <div className="flex items-center gap-1.5">
                              {Array.from({ length: mpMatch.targetScore }).map((_, pipIdx) => {
                                const filled = pipIdx < p.score;
                                return (
                                  <motion.div
                                    key={pipIdx}
                                    initial={filled ? { scale: 0.4, opacity: 0.4 } : false}
                                    animate={{ scale: 1, opacity: 1 }}
                                    transition={{
                                      type: 'spring',
                                      stiffness: 420,
                                      damping: 18,
                                      delay: 0.2 + pipIdx * 0.05,
                                    }}
                                    className={`w-5 h-3 rounded-sm border ${
                                      filled
                                        ? 'bg-gradient-to-t from-amber-500 to-yellow-300 border-amber-200 shadow-sm shadow-amber-400/40'
                                        : 'bg-slate-800/90 border-slate-700'
                                    }`}
                                  />
                                );
                              })}
                            </div>
                            <span className="min-w-10 text-right font-mono font-black text-base text-amber-300 tabular-nums">
                              {p.score}/{mpMatch.targetScore}
                            </span>
                          </div>
                        </motion.div>
                      );
                    })}
                  </div>

                  {/* Animated Footer Transition Hint */}
                  <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    transition={{ delay: 0.35 }}
                    className="px-6 py-3 bg-slate-900/90 border-t border-slate-800 flex items-center justify-between text-xs text-slate-300"
                  >
                    <span>
                      {mpMatch.roundPhase === 'match_end'
                        ? 'Remise à zéro des scores (0/5) — Nouvelle partie imminente...'
                        : `Replacement autour de la table pour la manche ${mpMatch.roundNumber + 1}...`}
                    </span>
                    <span className="font-mono text-amber-300 font-semibold animate-pulse">
                      Coup de sifflet imminent
                    </span>
                  </motion.div>
                </motion.div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Crosshair + headshot/body hitmarker */}
          {isRoundPlaying && !hudState.drivingCar && (
          <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 opacity-90">
            <svg width="26" height="26" viewBox="0 0 26 26" aria-hidden="true">
              <circle cx="13" cy="13" r="1.5" fill="#f8fafc" />
              <line x1="13" y1="5" x2="13" y2="9" stroke="#f8fafc" strokeWidth="1.3" strokeLinecap="round" />
              <line x1="13" y1="17" x2="13" y2="21" stroke="#f8fafc" strokeWidth="1.3" strokeLinecap="round" />
              <line x1="5" y1="13" x2="9" y2="13" stroke="#f8fafc" strokeWidth="1.3" strokeLinecap="round" />
              <line x1="17" y1="13" x2="21" y2="13" stroke="#f8fafc" strokeWidth="1.3" strokeLinecap="round" />
              {hudState.hitFeedback && (
                <>
                  <line
                    x1="4"
                    y1="4"
                    x2="9.5"
                    y2="9.5"
                    stroke={hudState.hitFeedback.isHeadshot ? '#ef4444' : '#fbbf24'}
                    strokeWidth="2.1"
                    strokeLinecap="round"
                  />
                  <line
                    x1="22"
                    y1="4"
                    x2="16.5"
                    y2="9.5"
                    stroke={hudState.hitFeedback.isHeadshot ? '#ef4444' : '#fbbf24'}
                    strokeWidth="2.1"
                    strokeLinecap="round"
                  />
                  <line
                    x1="4"
                    y1="22"
                    x2="9.5"
                    y2="16.5"
                    stroke={hudState.hitFeedback.isHeadshot ? '#ef4444' : '#fbbf24'}
                    strokeWidth="2.1"
                    strokeLinecap="round"
                  />
                  <line
                    x1="22"
                    y1="22"
                    x2="16.5"
                    y2="16.5"
                    stroke={hudState.hitFeedback.isHeadshot ? '#ef4444' : '#fbbf24'}
                    strokeWidth="2.1"
                    strokeLinecap="round"
                  />
                </>
              )}
            </svg>
          </div>
          )}

          {hudState.hitFeedback && (
            <div
              className={`absolute left-1/2 top-[43%] -translate-x-1/2 px-2.5 py-0.5 rounded text-xs font-bold whitespace-nowrap ${
                hudState.hitFeedback.isHeadshot
                  ? 'bg-red-950/90 border border-red-400 text-red-200'
                  : 'bg-slate-950/85 border border-amber-400/70 text-amber-200'
              }`}
            >
              {hudState.hitFeedback.isHeadshot
                ? `TIR DANS LA TÊTE ! -${hudState.hitFeedback.damage}`
                : `Touché -${hudState.hitFeedback.damage}`}
            </div>
          )}

          {/* Contextual pickup prompt (only visible when cursor highlights the object in blue) */}
          {hudState.pickupPromptLabel && (
            <div className="absolute left-1/2 top-[56%] -translate-x-1/2 px-3.5 py-1.5 rounded bg-slate-950/90 border border-sky-400/80 text-xs font-semibold text-sky-200 whitespace-nowrap">
              [{keyBindings.pickup.label}] Ramasser {hudState.pickupPromptLabel}
            </div>
          )}

          {/* Armed bomb countdown alert */}
          {hudState.bombArmed && !hudState.drivingCar && (
            <div className="absolute left-1/2 top-[62%] -translate-x-1/2 px-3.5 py-1 rounded bg-red-950/90 border border-red-400/80 text-xs font-mono font-bold text-red-200 whitespace-nowrap">
              Grenade dégoupillée · {hudState.bombFuseRemaining.toFixed(1)}s
              {hudState.heldWeaponKind === 'bomb' ? ' · [Clic G] Lancer' : ''}
            </div>
          )}

          {/* Kamikaze RC Mini Car cockpit overlay */}
          {hudState.drivingCar && (
            <div className="absolute inset-0 pointer-events-none flex flex-col items-center justify-between py-16">
              <div className="mt-8 flex flex-col items-center gap-2">
                <div className="flex items-center gap-2">
                  <span className="px-2.5 py-0.5 rounded bg-orange-600/90 border border-orange-300/80 text-[11px] font-black uppercase tracking-widest text-white shadow-lg">
                    MINI VOITURE KAMIKAZE
                  </span>
                  <span className="px-2.5 py-0.5 rounded bg-emerald-950/90 border border-emerald-400/70 text-[10px] font-bold uppercase tracking-wider text-emerald-200">
                    INVULNÉRABLE · PERSONNAGE MASQUÉ
                  </span>
                </div>
                <div className="w-72 rounded-lg bg-slate-950/90 border border-orange-500/75 px-3.5 py-2 shadow-2xl space-y-1.5">
                  <div className="flex items-center justify-between text-xs font-mono">
                    <span className="text-orange-200 font-semibold">EXPLOSION DANS</span>
                    <span
                      className={`text-base font-black tabular-nums ${
                        hudState.carFuseRemaining <= 1.5
                          ? 'text-red-400 animate-pulse'
                          : 'text-amber-300'
                      }`}
                    >
                      {hudState.carFuseRemaining.toFixed(1)}s / 5.0s
                    </span>
                  </div>
                  <div className="w-full h-2 rounded-full bg-slate-800 overflow-hidden">
                    <div
                      className={`h-full transition-all duration-75 ${
                        hudState.carFuseRemaining <= 1.5 ? 'bg-red-500' : 'bg-orange-400'
                      }`}
                      style={{
                        width: `${Math.max(0, Math.min(100, (hudState.carFuseRemaining / 5) * 100))}%`,
                      }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[10px] font-mono text-slate-300">
                    <span>Vitesse: {Math.round(hudState.carSpeed * 12)} km/h</span>
                    <span className="text-amber-200">Dégât conducteur: 1</span>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Bottom-left Player Pain ("Douleur") & Equipment Slots [1] / [2] */}
          <div className="absolute bottom-3 left-3 flex flex-col gap-1.5">
            <div className="px-3 py-1.5 rounded bg-slate-950/80 border border-slate-700/70 flex items-center gap-2.5">
              <span className="text-[10px] uppercase tracking-wider font-semibold text-slate-400">
                Douleur
              </span>
              <div className="w-24 h-2 rounded-full bg-slate-800 overflow-hidden">
                <div
                  className={`h-full transition-all duration-150 ${
                    hudState.playerPain / hudState.playerMaxPain < 0.4
                      ? 'bg-emerald-400'
                      : hudState.playerPain / hudState.playerMaxPain < 0.75
                        ? 'bg-amber-400'
                        : 'bg-red-500'
                  }`}
                  style={{
                    width: `${Math.round((hudState.playerPain / hudState.playerMaxPain) * 100)}%`,
                  }}
                />
              </div>
              <span className="text-xs font-mono font-bold tabular-nums text-slate-100">
                {hudState.playerPain} / {hudState.playerMaxPain}
              </span>
            </div>

            <div className="flex items-center gap-1.5 text-[11px] font-mono">
              <div
                className={`px-2.5 py-1 rounded border ${
                  hudState.activeSlot === 1
                    ? 'bg-amber-500/20 border-amber-400 text-amber-200 font-semibold'
                    : hudState.slot1Label
                      ? 'bg-slate-950/75 border-slate-700/70 text-slate-400'
                      : 'bg-slate-950/55 border-slate-800/70 text-slate-500'
                }`}
              >
                [{keyBindings.slot1.label}] {hudState.slot1Label ?? 'Vide'}
              </div>
              <div
                className={`px-2.5 py-1 rounded border ${
                  hudState.activeSlot === 2
                    ? 'bg-sky-500/20 border-sky-400 text-sky-200 font-semibold'
                    : hudState.slot2Label
                      ? 'bg-slate-950/75 border-slate-700/70 text-slate-300'
                      : 'bg-slate-950/55 border-slate-800/70 text-slate-500'
                }`}
              >
                [{keyBindings.slot2.label}] {hudState.slot2Label ?? 'Vide'}
              </div>
            </div>
          </div>

          {/* Bottom-right ammo readout when holding a gun */}
          {(hudState.heldWeaponKind === 'watergun' ||
            hudState.heldWeaponKind === 'woodgun' ||
            hudState.heldWeaponKind === 'nerfgun') && (
            <div className="absolute bottom-3 right-3 px-3 py-1.5 rounded bg-slate-950/80 border border-slate-700/70 text-xs font-mono tabular-nums flex items-center gap-2.5">
              {hudState.reloadingWaterGun ? (
                <span className="text-amber-300 font-semibold">Rechargement...</span>
              ) : (
                <>
                  <span
                    className={
                      hudState.waterGunAmmo === 0
                        ? 'text-red-400 font-bold'
                        : 'text-slate-100 font-semibold'
                    }
                  >
                    {hudState.waterGunAmmo} / {hudState.waterGunMaxAmmo}
                  </span>
                  {hudState.waterGunAmmo < hudState.waterGunMaxAmmo && (
                    <span className="text-[10px] text-amber-300">
                      [{keyBindings.reload.label}] Recharger
                    </span>
                  )}
                </>
              )}
            </div>
          )}

          <div className="absolute bottom-3 left-1/2 -translate-x-1/2 px-3.5 py-1.5 rounded bg-slate-950/75 border border-slate-700/60 text-[11px] text-slate-200 whitespace-nowrap">
            {hudState.drivingCar
              ? `Conduire [${keyBindings.forward.label}/${keyBindings.backward.label}/${keyBindings.left.label}/${keyBindings.right.label} + Souris] · Turbo [${keyBindings.sprint.label}] · Saut [${keyBindings.jump.label}] · Explosion auto à 0.0s (1 dégât subi)`
              : hudState.calibratingCharacter
                ? `Réglage Personnage 3D · Glisser pour tourner · Molette zoom · [${keyBindings.calibrate.label}] Fermer et reprendre`
                : hudState.calibratingGun
                  ? `Réglage actif${isGunKind ? ' · Clic droit Visée/Normal' : ''} · [${keyBindings.calibrate.label}] Fermer et reprendre la vue`
                  : hudState.calibratingProp
                    ? `Réglage de la taille actif · [${keyBindings.calibrate.label}] Fermer et reprendre la vue`
                    : hudState.heldWeaponKind === 'knife'
                      ? `Couteau · [Clic G] Couper · ${hudState.slot2Label ? `[${keyBindings.slot2.label}] ${hudState.slot2Label}` : `[${keyBindings.slot2.label}] Mains vides · [${keyBindings.pickup.label}] Ramasser`} · [${keyBindings.calibrate.label}] Ajuster · Échap Pause`
                      : hudState.heldWeaponKind === 'bomb'
                        ? `Grenade · ${hudState.bombArmed ? '[Clic G] Lancer' : '[Clic G] Dégoupiller'} · [${keyBindings.slot1.label}] Couteau · [${keyBindings.drop.label}] Lâcher · [${keyBindings.calibrate.label}] Ajuster`
                        : hudState.heldWeaponKind === 'dart'
                          ? `Fléchette (1 lancer) · [Clic G] Lancer · [${keyBindings.slot1.label}] Couteau · [${keyBindings.drop.label}] Lâcher · [${keyBindings.calibrate.label}] Ajuster`
                          : hudState.heldWeaponKind === 'minicar'
                            ? `Mini voiture RC · [Clic G] Conduire (explosion 5s kamikaze) · [${keyBindings.slot1.label}] Couteau · [${keyBindings.drop.label}] Lâcher · [${keyBindings.calibrate.label}] Ajuster`
                            : hudState.heldWeaponKind === 'watergun' ||
                                hudState.heldWeaponKind === 'woodgun' ||
                                hudState.heldWeaponKind === 'nerfgun'
                              ? `${hudState.aimingGun ? 'Visée active' : hudState.heldItemLabel} · [Clic G] Tirer · [Clic D] Viser (${hudState.aimMode === 'hold' ? 'Maintenir' : 'Basculer'}) · [${keyBindings.reload.label}] Recharger · [${keyBindings.drop.label}] Lâcher · [${keyBindings.slot1.label}] Couteau`
                              : hudState.heldItemLabel
                                ? `${hudState.heldItemLabel} en main · [Clic G] Lancer · [${keyBindings.drop.label}] Lâcher · [${keyBindings.slot1.label}] Couteau · [${keyBindings.calibrate.label}] Taille`
                                : hudState.pointerLocked
                                  ? `Mains vides · [${keyBindings.calibrate.label}] Régler perso 3D · [${keyBindings.pickup.label}] Ramasser · [${keyBindings.slot1.label}] Couteau · Échap Pause`
                                  : `Mains vides · Cliquez pour orienter · [${keyBindings.calibrate.label}] Régler perso 3D · [${keyBindings.pickup.label}] Ramasser`}
          </div>
        </div>
      )}

      {hudState.loaded && phase === 'paused' && (
        <div
          className="absolute inset-0 flex items-center justify-center p-4 pointer-events-auto"
          style={{ background: 'rgba(10, 14, 20, 0.72)' }}
        >
          <div className="w-full max-w-3xl max-h-[calc(100vh-2rem)] overflow-y-auto rounded-lg bg-slate-900/95 border border-slate-700/80 p-4 space-y-3.5">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 border-b border-slate-800 pb-3">
              <h2 className="text-lg font-bold text-slate-100">Pause — {activeMapTitle}</h2>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setRebindingAction(null);
                    setPauseTab('general');
                  }}
                  className={`px-3 py-1.5 rounded text-xs font-semibold border cursor-pointer transition-colors ${
                    pauseTab === 'general'
                      ? 'bg-amber-500 text-slate-950 border-amber-400'
                      : 'bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-700'
                  }`}
                >
                  Paramètres & Sons
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRebindingAction(null);
                    setPauseTab('keys');
                  }}
                  className={`px-3 py-1.5 rounded text-xs font-semibold border cursor-pointer transition-colors ${
                    pauseTab === 'keys'
                      ? 'bg-sky-500 text-slate-950 border-sky-400'
                      : 'bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-700'
                  }`}
                >
                  Touches
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRebindingAction(null);
                    setPauseTab('multiplayer');
                  }}
                  className={`px-3 py-1.5 rounded text-xs font-semibold border cursor-pointer transition-colors ${
                    pauseTab === 'multiplayer'
                      ? 'bg-emerald-500 text-slate-950 border-emerald-400'
                      : 'bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-700'
                  }`}
                >
                  Multijoueur
                  {hudState.multiplayer.roomCode
                    ? ` (${hudState.multiplayer.players.length}/${hudState.multiplayer.maxPlayers})`
                    : ''}
                </button>
              </div>
            </div>

            {pauseTab === 'general' && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {/* Audio volume mixer + copyable config code */}
              <div className="rounded bg-slate-950/85 border border-slate-800 p-3 flex flex-col justify-between gap-2.5">
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold uppercase tracking-wider text-amber-300">
                      Réglages des sons
                    </span>
                    <button
                      type="button"
                      onClick={resetAudioVolumes}
                      className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[10px] text-slate-300 cursor-pointer"
                    >
                      Réinitialiser
                    </button>
                  </div>

                  <div className="space-y-1.5">
                    {(
                      [
                        ['ambiance', 'Son ambiance'],
                        ['musique', 'Son musique'],
                        ['armes', 'Son armes'],
                        ['objets', 'Son objets'],
                        ['mouvements', 'Son déplacements & sauts'],
                      ] as const
                    ).map(([key, label]) => (
                      <label key={key} className="block space-y-0.5">
                        <div className="flex justify-between text-[11px]">
                          <span className="text-slate-300">{label}</span>
                          <span className="font-mono tabular-nums text-amber-200">
                            {Math.round(audioVolumes[key] * 100)}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={1}
                          step={0.01}
                          value={audioVolumes[key]}
                          onChange={(e) => updateAudioVolume(key, Number(e.target.value))}
                          className="w-full accent-amber-400 cursor-pointer"
                        />
                      </label>
                    ))}
                  </div>
                </div>

                <div className="pt-1.5 border-t border-slate-800 space-y-1.5">
                  <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                    Code audio à me renvoyer
                  </div>
                  <pre className="select-all font-mono text-[10px] leading-snug bg-slate-900 border border-slate-800 rounded p-2 text-amber-200 break-all whitespace-pre-wrap">
                    {audioCode}
                  </pre>
                  <button
                    type="button"
                    onClick={copyAudioCode}
                    className="w-full py-1.5 rounded bg-amber-500/90 hover:bg-amber-400 text-slate-950 font-bold text-[11px] cursor-pointer transition-colors"
                  >
                    {copiedAudio ? 'Code audio copié !' : 'Copier le code audio'}
                  </button>
                </div>
              </div>

              {/* Gameplay & splat performance settings + copyable code */}
              <div className="rounded bg-slate-950/85 border border-slate-800 p-3 flex flex-col justify-between gap-2.5">
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold uppercase tracking-wider text-sky-300">
                      Paramètres du jeu
                    </span>
                    <button
                      type="button"
                      onClick={resetGameSettings}
                      className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[10px] text-slate-300 cursor-pointer"
                    >
                      Réinitialiser
                    </button>
                  </div>

                  <div className="space-y-2">
                    <label className="block space-y-0.5">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-slate-300">Impacts max (tâches & cure-dents)</span>
                        <span className="font-mono tabular-nums text-sky-200">
                          {gameSettings.maxDecals} éléments
                        </span>
                      </div>
                      <input
                        type="range"
                        min={10}
                        max={400}
                        step={10}
                        value={gameSettings.maxDecals}
                        onChange={(e) => updateGameSetting('maxDecals', Number(e.target.value))}
                        className="w-full accent-sky-400 cursor-pointer"
                      />
                    </label>

                    <label className="block space-y-0.5">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-slate-300">Taille des taches</span>
                        <span className="font-mono tabular-nums text-sky-200">
                          {gameSettings.splatScale.toFixed(2)}×
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0.5}
                        max={2.0}
                        step={0.05}
                        value={gameSettings.splatScale}
                        onChange={(e) => updateGameSetting('splatScale', Number(e.target.value))}
                        className="w-full accent-sky-400 cursor-pointer"
                      />
                    </label>

                    <label className="block space-y-0.5">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-slate-300">Sensibilité souris</span>
                        <span className="font-mono tabular-nums text-sky-200">
                          {gameSettings.mouseSensitivity.toFixed(2)}×
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0.3}
                        max={2.5}
                        step={0.05}
                        value={gameSettings.mouseSensitivity}
                        onChange={(e) =>
                          updateGameSetting('mouseSensitivity', Number(e.target.value))
                        }
                        className="w-full accent-sky-400 cursor-pointer"
                      />
                    </label>

                    <label className="block space-y-0.5">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-slate-300">Champ de vision (FOV)</span>
                        <span className="font-mono tabular-nums text-sky-200">
                          {gameSettings.fov}°
                        </span>
                      </div>
                      <input
                        type="range"
                        min={60}
                        max={105}
                        step={1}
                        value={gameSettings.fov}
                        onChange={(e) => updateGameSetting('fov', Number(e.target.value))}
                        className="w-full accent-sky-400 cursor-pointer"
                      />
                    </label>

                    <div className="space-y-1 pt-0.5">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-slate-300">Qualité graphique</span>
                        <span className="font-mono text-sky-200">
                          {gameSettings.graphicsQuality === 'low'
                            ? 'Basse (Fluide)'
                            : gameSettings.graphicsQuality === 'medium'
                              ? 'Normale'
                              : 'Haute'}
                        </span>
                      </div>
                      <div className="grid grid-cols-3 gap-1.5">
                        {(
                          [
                            ['low', 'Basse'],
                            ['medium', 'Normale'],
                            ['high', 'Haute'],
                          ] as const
                        ).map(([tier, label]) => (
                          <button
                            key={tier}
                            type="button"
                            onClick={() => updateGameSetting('graphicsQuality', tier)}
                            className={`py-1 rounded border text-[11px] font-semibold cursor-pointer transition-colors ${
                              gameSettings.graphicsQuality === tier
                                ? 'bg-sky-500 text-slate-950 border-sky-400'
                                : 'bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-700'
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-1 pt-0.5">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-slate-300">Effets des grenades</span>
                        <span className="font-mono text-sky-200">
                          {gameSettings.grenadeQuality === 'low'
                            ? 'Léger (Anti-freeze)'
                            : gameSettings.grenadeQuality === 'medium'
                              ? 'Équilibré'
                              : 'Complet'}
                        </span>
                      </div>
                      <div className="grid grid-cols-3 gap-1.5">
                        {(
                          [
                            ['low', 'Léger'],
                            ['medium', 'Équilibré'],
                            ['high', 'Complet'],
                          ] as const
                        ).map(([tier, label]) => (
                          <button
                            key={tier}
                            type="button"
                            onClick={() => updateGameSetting('grenadeQuality', tier)}
                            className={`py-1 rounded border text-[11px] font-semibold cursor-pointer transition-colors ${
                              gameSettings.grenadeQuality === tier
                                ? 'bg-amber-500 text-slate-950 border-amber-400'
                                : 'bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-700'
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-1.5 pt-0.5">
                      <button
                        type="button"
                        onClick={() =>
                          updateGameSetting('grenadeFlashLight', !gameSettings.grenadeFlashLight)
                        }
                        className={`py-1 px-2 rounded border text-[11px] font-semibold cursor-pointer transition-colors ${
                          gameSettings.grenadeFlashLight
                            ? 'bg-emerald-500/20 text-emerald-200 border-emerald-500/60'
                            : 'bg-slate-800 text-slate-400 border-slate-700 hover:bg-slate-700'
                        }`}
                      >
                        Flash explosion : {gameSettings.grenadeFlashLight ? 'OUI' : 'NON'}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          updateGameSetting('grenadeDecals', !gameSettings.grenadeDecals)
                        }
                        className={`py-1 px-2 rounded border text-[11px] font-semibold cursor-pointer transition-colors ${
                          gameSettings.grenadeDecals
                            ? 'bg-emerald-500/20 text-emerald-200 border-emerald-500/60'
                            : 'bg-slate-800 text-slate-400 border-slate-700 hover:bg-slate-700'
                        }`}
                      >
                        Traces au sol : {gameSettings.grenadeDecals ? 'OUI' : 'NON'}
                      </button>
                    </div>

                    <div className="space-y-1 pt-0.5">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-slate-300">Mode de visée (Clic droit)</span>
                        <span className="font-mono text-sky-200">
                          {gameSettings.aimMode === 'hold' ? 'Maintenir' : 'Basculer'}
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-1.5">
                        <button
                          type="button"
                          onClick={() => updateGameSetting('aimMode', 'hold')}
                          className={`py-1 rounded border text-[11px] font-semibold cursor-pointer transition-colors ${
                            gameSettings.aimMode === 'hold'
                              ? 'bg-sky-500 text-slate-950 border-sky-400'
                              : 'bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-700'
                          }`}
                        >
                          Maintenir
                        </button>
                        <button
                          type="button"
                          onClick={() => updateGameSetting('aimMode', 'toggle')}
                          className={`py-1 rounded border text-[11px] font-semibold cursor-pointer transition-colors ${
                            gameSettings.aimMode === 'toggle'
                              ? 'bg-sky-500 text-slate-950 border-sky-400'
                              : 'bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-700'
                          }`}
                        >
                          Basculer
                        </button>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => engineRef.current?.clearSplats()}
                      className="w-full py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] text-slate-200 cursor-pointer transition-colors"
                    >
                      Nettoyer toutes les taches
                    </button>
                  </div>
                </div>

                <div className="pt-1.5 border-t border-slate-800 space-y-1.5">
                  <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                    Code paramètres à me renvoyer
                  </div>
                  <pre className="select-all font-mono text-[10px] leading-snug bg-slate-900 border border-slate-800 rounded p-2 text-sky-200 break-all whitespace-pre-wrap">
                    {settingsCode}
                  </pre>
                  <button
                    type="button"
                    onClick={copySettingsCode}
                    className="w-full py-1.5 rounded bg-sky-500/90 hover:bg-sky-400 text-slate-950 font-bold text-[11px] cursor-pointer transition-colors"
                  >
                    {copiedSettings ? 'Code paramètres copié !' : 'Copier le code paramètres'}
                  </button>
                </div>
              </div>
            </div>
            )}

            {pauseTab === 'keys' && (
              <div className="rounded bg-slate-950/85 border border-slate-800 p-3 space-y-3">
                <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                  <div>
                    <div className="text-xs font-semibold uppercase tracking-wider text-sky-300">
                      Configuration des touches
                    </div>
                    <div className="text-[11px] text-slate-400">
                      Cliquez sur une touche puis appuyez sur la nouvelle touche (Échap pour annuler).
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={resetKeyBindings}
                    className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] text-slate-200 cursor-pointer shrink-0"
                  >
                    Réinitialiser
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {(['move', 'actions'] as const).map((group) => (
                    <div key={group} className="space-y-1.5">
                      <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                        {group === 'move' ? 'Déplacements' : 'Actions & Équipement'}
                      </div>
                      {KEY_ACTION_ITEMS.filter((it) => it.group === group).map((item) => {
                        const isListening = rebindingAction === item.action;
                        return (
                          <div
                            key={item.action}
                            className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-slate-900/90 border border-slate-800 text-xs"
                          >
                            <span className="text-slate-200">{item.label}</span>
                            <button
                              type="button"
                              onClick={() =>
                                setRebindingAction(isListening ? null : item.action)
                              }
                              className={`min-w-24 px-2.5 py-1 rounded font-mono text-[11px] font-semibold border cursor-pointer transition-colors ${
                                isListening
                                  ? 'bg-amber-500 text-slate-950 border-amber-300 animate-pulse'
                                  : 'bg-slate-800 hover:bg-slate-700 text-amber-200 border-slate-600'
                              }`}
                            >
                              {isListening ? 'Appuyez...' : keyBindings[item.action].label}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {pauseTab === 'multiplayer' && (
              <div className="rounded bg-slate-950/85 border border-slate-800 p-3 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-end gap-2.5 border-b border-slate-800 pb-3">
                  <label className="flex-1 space-y-1">
                    <span className="text-[11px] uppercase tracking-wider font-semibold text-emerald-300 block">
                      Votre pseudo
                    </span>
                    <input
                      type="text"
                      maxLength={16}
                      value={playerName}
                      onChange={(e) => handlePlayerNameChange(e.target.value)}
                      placeholder="Joueur"
                      className="w-full px-3 py-1.5 rounded bg-slate-900 border border-slate-700 text-sm text-slate-100 focus:outline-none focus:border-emerald-400"
                    />
                  </label>
                  {!hudState.multiplayer.roomCode && (
                    <button
                      type="button"
                      onClick={() =>
                        engineRef.current?.createMultiplayerRoom(
                          playerName || 'Joueur',
                          playerSkin,
                        )
                      }
                      disabled={hudState.multiplayer.connecting}
                      className="px-4 py-1.5 rounded bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 text-slate-950 font-bold text-sm cursor-pointer transition-colors"
                    >
                      {hudState.multiplayer.connecting
                        ? 'Connexion...'
                        : 'Créer un salon'}
                    </button>
                  )}
                </div>

                {/* Skin selector */}
                <div className="space-y-1.5 border-b border-slate-800 pb-3">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] uppercase tracking-wider font-semibold text-emerald-300">
                      Choix du skin
                    </span>
                    <span className="text-[11px] text-slate-400">
                      Visible par les autres joueurs
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    {AVAILABLE_SKINS.map((skinOpt, idx) => {
                      const active = playerSkin === skinOpt.id;
                      return (
                        <button
                          key={skinOpt.id}
                          type="button"
                          onClick={() => handlePlayerSkinChange(skinOpt.id)}
                          className={`flex items-center gap-2.5 px-3 py-2 rounded border text-left cursor-pointer transition-colors ${
                            active
                              ? 'bg-emerald-950/55 border-emerald-400 text-slate-100'
                              : 'bg-slate-900/90 border-slate-700 hover:bg-slate-800 text-slate-300'
                          }`}
                        >
                          <span
                            className="w-4 h-4 rounded shrink-0 border border-white/30"
                            style={{ backgroundColor: skinOpt.accentHex }}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-semibold truncate">
                              Skin {idx + 1} · {skinOpt.label}
                            </div>
                            <div className="text-[10px] text-slate-400 truncate">
                              {skinOpt.subtitle}
                            </div>
                          </div>
                          {active && (
                            <span className="px-1.5 py-0.5 rounded bg-emerald-500/25 border border-emerald-400/50 text-[10px] text-emerald-300 font-semibold shrink-0">
                              Actif
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {hudState.multiplayer.error && (
                  <div className="px-3 py-2 rounded bg-red-950/80 border border-red-500/60 text-xs text-red-200">
                    {hudState.multiplayer.error}
                  </div>
                )}

                {!hudState.multiplayer.roomCode ? (
                  <div className="space-y-2">
                    <div className="text-xs font-semibold text-slate-300">
                      Rejoindre un salon d’amis avec un code
                    </div>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        maxLength={8}
                        value={roomCodeInput}
                        onChange={(e) =>
                          setRoomCodeInput(
                            e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''),
                          )
                        }
                        placeholder="Ex: K7P9W2"
                        className="flex-1 px-3 py-1.5 rounded bg-slate-900 border border-slate-700 font-mono uppercase tracking-widest text-sm text-slate-100 focus:outline-none focus:border-sky-400"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          engineRef.current?.joinMultiplayerRoom(
                            roomCodeInput,
                            playerName || 'Joueur',
                            playerSkin,
                          )
                        }
                        disabled={hudState.multiplayer.connecting || !roomCodeInput.trim()}
                        className="px-4 py-1.5 rounded bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-slate-950 font-bold text-sm cursor-pointer transition-colors"
                      >
                        Rejoindre
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded bg-slate-900 border border-emerald-500/40">
                      <div className="space-y-0.5">
                        <div className="text-[10px] uppercase tracking-wider text-slate-400">
                          Code d’invitation du salon
                        </div>
                        <div className="text-lg font-mono font-bold tracking-widest text-emerald-300">
                          {hudState.multiplayer.roomCode}
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          onClick={copyRoomCode}
                          className="px-2.5 py-1.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-600 text-xs text-slate-100 cursor-pointer"
                        >
                          {copiedInvite === 'code' ? 'Code copié !' : 'Copier le code'}
                        </button>
                        <button
                          type="button"
                          onClick={copyInviteLink}
                          className="px-2.5 py-1.5 rounded bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs cursor-pointer"
                        >
                          {copiedInvite === 'link' ? 'Lien copié !' : 'Copier le lien d’invitation'}
                        </button>
                        <button
                          type="button"
                          onClick={() => engineRef.current?.leaveMultiplayerRoom()}
                          className="px-2.5 py-1.5 rounded bg-red-950/80 hover:bg-red-900 border border-red-700/70 text-xs text-red-200 cursor-pointer"
                        >
                          Quitter
                        </button>
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
                        <span>
                          Joueurs dans le salon ({hudState.multiplayer.players.length}/
                          {hudState.multiplayer.maxPlayers})
                        </span>
                        <span>Éliminations · Tête · Douleur</span>
                      </div>
                      <div className="space-y-1">
                        {hudState.multiplayer.players.map((p) => {
                          const isSelf = p.id === hudState.multiplayer.selfId;
                          const isHost = p.id === hudState.multiplayer.hostId;
                          const skinOpt = getSkinOption(p.skin);
                          return (
                            <div
                              key={p.id}
                              className={`flex items-center justify-between px-3 py-1.5 rounded border text-xs ${
                                isSelf
                                  ? 'bg-emerald-950/40 border-emerald-600/60 text-slate-100'
                                  : 'bg-slate-900/90 border-slate-800 text-slate-200'
                              }`}
                            >
                              <div className="flex items-center gap-2">
                                <span
                                  className="w-2.5 h-2.5 rounded-full shrink-0 border border-white/30"
                                  style={{ backgroundColor: skinOpt.accentHex }}
                                  title={skinOpt.label}
                                />
                                <span className="font-semibold">{p.name}</span>
                                {isHost && (
                                  <span className="px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-400/50 text-[10px] text-amber-300 font-semibold">
                                    Hôte
                                  </span>
                                )}
                                {isSelf && (
                                  <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-400/50 text-[10px] text-emerald-300 font-semibold">
                                    Vous
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center gap-3 font-mono text-[11px]">
                                <span className="px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-400/50 text-amber-200 font-bold">
                                  {p.score}/{mpMatch.targetScore} pts
                                </span>
                                <span className="text-amber-300">{p.kills} K</span>
                                <span className="text-red-300">{p.headshots} Tête</span>
                                <span className="text-slate-400">{p.deaths} M</span>
                                <span className="text-slate-200">
                                  {p.pain}/{p.maxPain}
                                </span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Compact controls summary */}
            <div className="rounded bg-slate-950/80 border border-slate-800 p-2.5 text-[11px] text-slate-300 grid grid-cols-2 sm:grid-cols-4 gap-x-4 gap-y-1">
              <div className="flex justify-between">
                <span className="text-slate-400">Déplacement</span>
                <span className="font-mono text-slate-100">
                  {keyBindings.forward.label}/{keyBindings.backward.label}/{keyBindings.left.label}/{keyBindings.right.label}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Saut</span>
                <span className="font-mono text-slate-100">{keyBindings.jump.label}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Courir / Accr.</span>
                <span className="font-mono text-amber-300">
                  {keyBindings.sprint.label}/{keyBindings.crouch.label}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Prendre/Lâcher</span>
                <span className="font-mono text-amber-300">
                  {keyBindings.pickup.label} / {keyBindings.drop.label}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Tirer/Lancer</span>
                <span className="font-mono text-amber-300">Clic G/D</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Rech. / Taille</span>
                <span className="font-mono text-amber-300">
                  {keyBindings.reload.label} / {keyBindings.calibrate.label}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Équipements</span>
                <span className="font-mono text-amber-300">
                  {keyBindings.slot1.label} / {keyBindings.slot2.label}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Passe-murs</span>
                <span className="font-mono text-slate-100">{keyBindings.noclip.label}</span>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row gap-2.5">
              <button
                type="button"
                onClick={resumeGame}
                className="flex-1 py-2.5 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-sm cursor-pointer transition-colors"
              >
                Reprendre
              </button>
              <button
                type="button"
                onClick={resetPosition}
                className="flex-1 py-2.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-600 text-slate-100 font-medium text-sm cursor-pointer transition-colors"
              >
                Réinitialiser position
              </button>
              <button
                type="button"
                onClick={returnToHome}
                className="flex-1 py-2.5 rounded bg-rose-950/90 hover:bg-rose-900 border border-rose-600/70 text-rose-100 font-semibold text-sm cursor-pointer transition-colors"
              >
                Retour à l’accueil
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
