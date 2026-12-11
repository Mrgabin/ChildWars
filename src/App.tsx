import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { BookOpen, Lock, MessageSquare, Send, Shield, Sparkles, Star, Unlock, UserX, Zap } from 'lucide-react';
import { BasketballBackdrop3D } from './components/BasketballBackdrop3D';
import { HomeScreen } from './components/HomeScreen';
import { WikiModal } from './components/WikiModal';
import { DEFAULT_AUDIO_VOLUMES } from './game/audio';
import { DEFAULT_BOMB_HELD_POSE } from './game/bomb';
import {
  BOMB_VARIANT_IDS,
  BOMB_VARIANTS,
  getBombVariant,
  type BombVariantId,
} from './game/bombVariants';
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
  DEFAULT_SHEEP_RIDER_POSE,
  getSkinOption,
  normalizeSkinId,
} from './game/playerModel';
import { DEFAULT_SHEEP_MODEL_POSE } from './game/sheep';
import {
  createDefaultRoomConfig,
  DEFAULT_GAME_SETTINGS,
  DEFAULT_KEY_BINDINGS,
  isTeamModeConfig,
  resolveRoomTeamFormat,
  ROOM_ITEM_LABELS,
  type AudioVolumes,
  type GamePhase,
  type GameSettings,
  type HeldPose,
  type HudState,
  type KeyAction,
  type KeyBindings,
  type MatchMode,
  type MultiplayerRoomState,
  type QueueMode,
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
  { action: 'slot1', label: 'Équipement 1 (Couteau/Nerf/Sheriff)', group: 'actions' },
  { action: 'slot2', label: 'Équipement 2 (Objet/Bombes)', group: 'actions' },
  { action: 'dismount', label: 'Descendre du mouton', group: 'actions' },
  { action: 'droneDetonate', label: 'Détoner Drone', group: 'actions' },
  { action: 'calibrate', label: 'Ajuster position / taille', group: 'actions' },
  { action: 'noclip', label: 'Passe-murs', group: 'actions' },
];

const WEAPON_DISPLAY_NAMES: Record<string, string> = {
  watergun: 'Pistolet peinture',
  woodgun: 'Revolver Sheriff',
  nerfgun: 'Nerf',
  knife: 'Couteau',
  bomb: 'Grenade',
  fakegrenade: 'Grenade piégée',
  dart: 'Fléchette',
  minicar: 'Mini voiture',
  drone: 'Drone kamikaze',
};

const PAUSE_MODE_LABELS: Record<MatchMode, string> = {
  '1v1': '1v1 Duel',
  '2v2': '2v2 Équipes',
  '3v3': '3v3 Équipes',
  ffa: 'Chacun pour soi',
  '1v1_knife': '1v1 Couteau',
  only_sheriff: 'Only Sheriff',
  kamikaze: 'Kamikaze',
  custom: 'Mode Custom',
};

function formatWeaponDisplayName(kind: string): string {
  if (kind.startsWith('bomb:')) {
    const variantId = kind.slice(5) as BombVariantId;
    return getBombVariant(variantId).name;
  }
  return WEAPON_DISPLAY_NAMES[kind] ?? kind;
}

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

function clampVolumeUnit(val: unknown, fallback: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.max(0, Math.min(1, Math.round(val * 1000) / 1000));
}

function loadSavedAudioVolumes(): AudioVolumes {
  try {
    const raw = localStorage.getItem(AUDIO_VOLUMES_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_AUDIO_VOLUMES };
    const parsed = JSON.parse(raw) as Partial<AudioVolumes>;
    return {
      ambiance: clampVolumeUnit(parsed?.ambiance, DEFAULT_AUDIO_VOLUMES.ambiance),
      musique: clampVolumeUnit(parsed?.musique, DEFAULT_AUDIO_VOLUMES.musique),
      armes: clampVolumeUnit(parsed?.armes, DEFAULT_AUDIO_VOLUMES.armes),
      objets: clampVolumeUnit(parsed?.objets, DEFAULT_AUDIO_VOLUMES.objets),
      mouvements: clampVolumeUnit(parsed?.mouvements, DEFAULT_AUDIO_VOLUMES.mouvements),
    };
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
    isMatchmaking: false,
    config: createDefaultRoomConfig('ffa'),
    matchmaking: createDefaultMatchmakingState(),
    players: [],
    match: createDefaultMatchState(),
    chatMessages: [],
    pendingSuggestion: null,
    bannedNotice: null,
    error: null,
  };
}

function createInitialHudState(roomConfig?: RoomConfig): HudState {
  const cfg = roomConfig ?? createDefaultRoomConfig('ffa');
  const hasStartSheriff = cfg.mode === 'only_sheriff';
  const hasStartNerf =
    cfg.mode === 'kamikaze' ||
    ((cfg.mode === 'custom' || Boolean(cfg.customRules)) && Boolean(cfg.customKamikazeLoadout));
  const hasKnife = !hasStartSheriff && !hasStartNerf && cfg.activeItems.includes('knife');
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
    slot1Label: hasStartSheriff
      ? 'Pistolet Nerf (Sheriff)'
      : hasKnife
        ? 'Couteau'
        : hasStartNerf
          ? 'Pistolet Nerf'
          : null,
    slot2Label: null,
    heldWeaponKind: hasStartSheriff
      ? 'nerfgun'
      : hasKnife
        ? 'knife'
        : hasStartNerf
          ? 'nerfgun'
          : null,
    heldItemLabel: hasStartSheriff
      ? 'Pistolet Nerf (Sheriff)'
      : hasKnife
        ? 'Couteau'
        : hasStartNerf
          ? 'Pistolet Nerf'
          : null,
    pickupPromptLabel: null,
    calibratingGun: false,
    calibratingProp: false,
    calibratingCharacter: false,
    calibratingSheep: false,
    adminUnlocked: false,
    heldPropId: null,
    heldPropScale: 1,
    heldPropSizeMeters: 0,
    aimingGun: false,
    aimMode: DEFAULT_GAME_SETTINGS.aimMode,
    waterGunAmmo: hasStartSheriff || hasStartNerf ? 1 : 40,
    waterGunMaxAmmo: hasStartSheriff || hasStartNerf ? 1 : 40,
    reloadingWaterGun: false,
    bombArmed: false,
    bombFuseRemaining: 0,
    drivingCar: false,
    ridingSheep: false,
    sheepMountPrompt: false,
    carFuseRemaining: 0,
    carSpeed: 0,
    droneHud: {
      piloting: false,
      remainingSec: 0,
      maxDurationSec: 30,
      altitude: 0,
    },
    playerPain: 0,
    playerMaxPain: cfg.maxPain,
    damageFlash: 0,
    eliminated: false,
    spectating: false,
    x: 0,
    y: 0,
    z: 0,
    multiplayer: {
      ...createInitialMultiplayerState(),
      maxPlayers: cfg.maxPlayers,
      config: cfg,
    },
    kamikazeHud: {
      enabled:
        cfg.mode === 'kamikaze' ||
        ((cfg.mode === 'custom' || Boolean(cfg.customRules)) &&
          Boolean(cfg.customKamikazeLoadout)),
      inventory: [],
      activeIndex: 0,
      supplyTimerSec: 7,
      supplyNextBatch: 1,
    },
    activeStatusEffects: {
      speedAlpha: 0,
      slimeAlpha: 0,
      cryoAlpha: 0,
      electricAlpha: 0,
      fireAlpha: 0,
      toxicAlpha: 0,
      flashAlpha: 0,
      healAlpha: 0,
      chaosAlpha: 0,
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

  const [weaponPoses, setWeaponPoses] = useState<
    Record<WeaponKind, { held: HeldPose; aim: HeldPose }>
  >(() => ({
    watergun: { held: { ...DEFAULT_HELD_POSE }, aim: { ...DEFAULT_AIM_POSE } },
    woodgun: { held: { ...DEFAULT_WOODGUN_HELD_POSE }, aim: { ...DEFAULT_WOODGUN_AIM_POSE } },
    nerfgun: { held: { ...DEFAULT_NERFGUN_HELD_POSE }, aim: { ...DEFAULT_NERFGUN_AIM_POSE } },
    knife: { held: { ...DEFAULT_KNIFE_HELD_POSE }, aim: { ...DEFAULT_KNIFE_HELD_POSE } },
    bomb: { held: { ...DEFAULT_BOMB_HELD_POSE }, aim: { ...DEFAULT_BOMB_HELD_POSE } },
    fakegrenade: { held: { ...DEFAULT_BOMB_HELD_POSE }, aim: { ...DEFAULT_BOMB_HELD_POSE } },
    dart: { held: { ...DEFAULT_DART_HELD_POSE }, aim: { ...DEFAULT_DART_HELD_POSE } },
    minicar: { held: { ...DEFAULT_MINICAR_HELD_POSE }, aim: { ...DEFAULT_MINICAR_HELD_POSE } },
    drone: { held: { ...DEFAULT_BOMB_HELD_POSE }, aim: { ...DEFAULT_BOMB_HELD_POSE } },
  }));
  const [mpClientInstance, setMpClientInstance] = useState<MultiplayerClient | null>(null);
  const [wikiOpen, setWikiOpen] = useState(false);
  const [adminUnlocked, setAdminUnlocked] = useState(false);
  const [adminPromptOpen, setAdminPromptOpen] = useState(false);
  const [adminCodeInput, setAdminCodeInput] = useState('');
  const [adminCodeError, setAdminCodeError] = useState(false);
  const [adminMenuOpen, setAdminMenuOpen] = useState(false);
  const [adminBombVariant, setAdminBombVariant] = useState<BombVariantId>('classic');
  const adminInputRef = useRef<HTMLInputElement | null>(null);
  const adminUnlockedRef = useRef(adminUnlocked);
  adminUnlockedRef.current = adminUnlocked;
  const [inGameChatOpen, setInGameChatOpen] = useState(false);
  const [inGameChatInput, setInGameChatInput] = useState('');
  const inGameChatInputRef = useRef<HTMLInputElement | null>(null);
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
  const [sheepRiderPose, setSheepRiderPose] = useState<HeldPose>(() => ({
    ...DEFAULT_SHEEP_RIDER_POSE,
  }));
  const [sheepModelPose, setSheepModelPose] = useState<HeldPose>(() => ({
    ...DEFAULT_SHEEP_MODEL_POSE,
  }));
  const [sheepEditTab, setSheepEditTab] = useState<'rider' | 'sheep'>('rider');
  const [copied, setCopied] = useState(false);
  const [copiedProp, setCopiedProp] = useState(false);
  const [copiedCharacter, setCopiedCharacter] = useState(false);
  const [copiedSheep, setCopiedSheep] = useState(false);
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
  const sheepRiderPoseRef = useRef(sheepRiderPose);
  sheepRiderPoseRef.current = sheepRiderPose;
  const sheepModelPoseRef = useRef(sheepModelPose);
  sheepModelPoseRef.current = sheepModelPose;
  const appScreenRef = useRef(appScreen);
  appScreenRef.current = appScreen;
  const activeRoomConfigRef = useRef(activeRoomConfig);
  activeRoomConfigRef.current = activeRoomConfig;
  const inMpRoomInGameRef = useRef(false);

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

  const activeSheepEditPose = sheepEditTab === 'rider' ? sheepRiderPose : sheepModelPose;

  const updateActiveSheepPoseField = useCallback(
    <K extends keyof HeldPose>(key: K, value: HeldPose[K]) => {
      if (sheepEditTab === 'rider') {
        setSheepRiderPose((prev) => {
          const nextPose = { ...prev, [key]: value };
          engineRef.current?.setSheepRiderPose(nextPose);
          return nextPose;
        });
      } else {
        setSheepModelPose((prev) => {
          const nextPose = { ...prev, [key]: value };
          engineRef.current?.setSheepModelPose(nextPose);
          return nextPose;
        });
      }
    },
    [sheepEditTab],
  );

  const rotateActiveSheepAxisBy90 = useCallback(
    (axis: 'rotX' | 'rotY' | 'rotZ') => {
      if (sheepEditTab === 'rider') {
        setSheepRiderPose((prev) => {
          const nextPose = { ...prev, [axis]: wrapDeg(prev[axis] + 90) };
          engineRef.current?.setSheepRiderPose(nextPose);
          return nextPose;
        });
      } else {
        setSheepModelPose((prev) => {
          const nextPose = { ...prev, [axis]: wrapDeg(prev[axis] + 90) };
          engineRef.current?.setSheepModelPose(nextPose);
          return nextPose;
        });
      }
    },
    [sheepEditTab],
  );

  const resetActiveSheepPose = useCallback(() => {
    if (sheepEditTab === 'rider') {
      const nextPose = { ...DEFAULT_SHEEP_RIDER_POSE };
      engineRef.current?.setSheepRiderPose(nextPose);
      setSheepRiderPose(nextPose);
    } else {
      const nextPose = { ...DEFAULT_SHEEP_MODEL_POSE };
      engineRef.current?.setSheepModelPose(nextPose);
      setSheepModelPose(nextPose);
    }
  }, [sheepEditTab]);

  const sheepCalibrationCode = useMemo(
    () =>
      JSON.stringify({
        skin: playerSkin,
        riderPose: {
          pos: [
            Number(sheepRiderPose.posX.toFixed(2)),
            Number(sheepRiderPose.posY.toFixed(2)),
            Number(sheepRiderPose.posZ.toFixed(2)),
          ],
          rotDeg: [sheepRiderPose.rotX, sheepRiderPose.rotY, sheepRiderPose.rotZ],
          scale: Number(sheepRiderPose.scale.toFixed(2)),
        },
        sheepModelPose: {
          pos: [
            Number(sheepModelPose.posX.toFixed(2)),
            Number(sheepModelPose.posY.toFixed(2)),
            Number(sheepModelPose.posZ.toFixed(2)),
          ],
          rotDeg: [sheepModelPose.rotX, sheepModelPose.rotY, sheepModelPose.rotZ],
          scale: Number(sheepModelPose.scale.toFixed(2)),
        },
      }),
    [playerSkin, sheepModelPose, sheepRiderPose],
  );

  const copySheepPoseCode = useCallback(async () => {
    await copyTextWithFallback(sheepCalibrationCode);
    setCopiedSheep(true);
    window.setTimeout(() => setCopiedSheep(false), 2000);
  }, [copyTextWithFallback, sheepCalibrationCode]);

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
      onRoomReturnedToLobby: (config, players, match) => {
        activeRoomConfigRef.current = config;
        setActiveRoomConfig(config);
        setMpRoomState((prev) => ({
          ...prev,
          lobbyStatus: 'waiting',
          config,
          maxPlayers: config.maxPlayers,
          players,
          match,
          pendingSuggestion: null,
        }));
        setInGameChatOpen(false);
        setPhase('playing');
        setAppScreen('home');
      },
      onRoomKicked: () => {
        setInGameChatOpen(false);
        setPhase('playing');
        setAppScreen('home');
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
    setMpClientInstance(client);
    bindHomeMpCallbacks(client);
    return () => {
      client.dispose();
      mpClientRef.current = null;
      setMpClientInstance(null);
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

  const handleStartSoloKamikaze = useCallback(() => {
    setRebindingAction(null);
    setPauseTab('general');
    mpClientRef.current?.leaveMatchmaking();
    mpClientRef.current?.leaveRoom();
    const cfg = createDefaultRoomConfig('kamikaze', 5);
    activeRoomConfigRef.current = cfg;
    setActiveRoomConfig(cfg);
    setHudState(createInitialHudState(cfg));
    setPhase('playing');
    setAppScreen('game');
  }, []);

  const handleStartMatchmaking = useCallback((mode: QueueMode) => {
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

  const handleStartPartyMatchmaking = useCallback(() => {
    setRebindingAction(null);
    mpClientRef.current?.startPartyMatchmaking();
  }, []);

  const handleCancelPartyMatchmaking = useCallback(() => {
    mpClientRef.current?.cancelPartyMatchmaking();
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

  const handleTransferHost = useCallback((targetPlayerId: string) => {
    mpClientRef.current?.transferHost(targetPlayerId);
  }, []);

  const handleKickPlayer = useCallback((targetPlayerId: string) => {
    mpClientRef.current?.kickPlayer(targetPlayerId);
  }, []);

  const handleSuggestRoomConfig = useCallback((config: Partial<RoomConfig>) => {
    mpClientRef.current?.suggestRoomConfig(config);
  }, []);

  const handleResolveSuggestion = useCallback((suggestionId: string, accept: boolean) => {
    mpClientRef.current?.resolveSuggestion(suggestionId, accept);
  }, []);

  const handleSendChatMessage = useCallback((text: string) => {
    mpClientRef.current?.sendChatMessage(text);
  }, []);

  const handleClearBannedNotice = useCallback(() => {
    mpClientRef.current?.clearBannedNotice();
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

  const returnToWaitingLobby = useCallback(() => {
    setRebindingAction(null);
    setPauseTab('general');
    setInGameChatOpen(false);
    engineRef.current?.setChatOpen(false);
    if (mpClientRef.current && mpClientRef.current.state.roomCode) {
      mpClientRef.current.returnToLobby();
      return;
    }
    setPhase('playing');
    setAppScreen('home');
  }, []);

  const returnToHome = useCallback(() => {
    setRebindingAction(null);
    setPauseTab('general');
    setInGameChatOpen(false);
    engineRef.current?.setChatOpen(false);
    inMpRoomInGameRef.current = false;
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

  const handlePauseQuitMatch = useCallback(() => {
    if (hudState.multiplayer.roomCode && !hudState.multiplayer.isMatchmaking) {
      returnToWaitingLobby();
    } else {
      returnToHome();
    }
  }, [
    hudState.multiplayer.roomCode,
    hudState.multiplayer.isMatchmaking,
    returnToWaitingLobby,
    returnToHome,
  ]);

  useEffect(() => {
    if (appScreen !== 'game') return;
    const container = mountRef.current;
    if (!container) return;

    const mpClient = mpClientRef.current;
    inMpRoomInGameRef.current = Boolean(mpClient?.state.roomCode);
    const engine = new GameEngine(container, {
      onStateChange: (next) => {
        setHudState(next);
        setMpRoomState(next.multiplayer);
        if (next.multiplayer.roomCode) {
          inMpRoomInGameRef.current = true;
        }
        if (
          appScreenRef.current === 'game' &&
          next.multiplayer.roomCode &&
          next.multiplayer.lobbyStatus === 'waiting'
        ) {
          activeRoomConfigRef.current = next.multiplayer.config;
          setActiveRoomConfig(next.multiplayer.config);
          setPhase('playing');
          setAppScreen('home');
        } else if (
          appScreenRef.current === 'game' &&
          inMpRoomInGameRef.current &&
          !next.multiplayer.roomCode
        ) {
          inMpRoomInGameRef.current = false;
          const defCfg = createDefaultRoomConfig('ffa');
          activeRoomConfigRef.current = defCfg;
          setActiveRoomConfig(defCfg);
          setPhase('playing');
          setAppScreen('home');
        }
      },
      onRequestPause: () => {
        if (phaseRef.current === 'playing') {
          setInGameChatOpen(false);
          engine.setChatOpen(false);
          setPhase('paused');
          engine.setPhase('paused');
        }
      },
      existingMultiplayer: mpClient ?? undefined,
      roomConfig: activeRoomConfigRef.current,
      playerSkin: playerSkinRef.current,
    });

    engine.setAudioVolumes(audioVolumesRef.current);
    engine.setGameSettings(gameSettingsRef.current);
    engine.setKeyBindings(keyBindingsRef.current);
    engine.setPlayerName(playerNameRef.current || 'Joueur');
    engine.setPlayerSkin(playerSkinRef.current);
    engine.setSheepRiderPose(sheepRiderPoseRef.current);
    engine.setSheepModelPose(sheepModelPoseRef.current);
    engine.setAdminUnlocked(adminUnlockedRef.current);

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

  const setChatOpenSynced = useCallback((open: boolean) => {
    engineRef.current?.setChatOpen(open);
    setInGameChatOpen(open);
  }, []);

  useEffect(() => {
    engineRef.current?.setChatOpen(inGameChatOpen);
  }, [inGameChatOpen]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (rebindingAction) return;
      const target = e.target as HTMLElement | null;
      const isTyping =
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT');
      const isCaretKey =
        e.key === '^' ||
        e.code === 'BracketLeft' ||
        (e.key === 'Dead' && e.code === 'BracketLeft');

      if (!isTyping && isCaretKey && !e.repeat) {
        e.preventDefault();
        engineRef.current?.exitPointerLock();
        if (adminUnlockedRef.current) {
          setAdminMenuOpen((prev) => !prev);
        } else {
          setAdminCodeInput('');
          setAdminCodeError(false);
          setAdminPromptOpen(true);
          window.setTimeout(() => adminInputRef.current?.focus(), 30);
        }
        return;
      }

      if (e.code === 'Escape') {
        if (adminPromptOpen) {
          e.preventDefault();
          setAdminPromptOpen(false);
          return;
        }
        if (adminMenuOpen) {
          e.preventDefault();
          setAdminMenuOpen(false);
          return;
        }
        if (inGameChatOpen) {
          e.preventDefault();
          setChatOpenSynced(false);
          return;
        }
      }

      if (phaseRef.current === 'paused' && e.code === 'Escape') {
        e.preventDefault();
        if (wikiOpen) {
          setWikiOpen(false);
        } else {
          resumeGame();
        }
        return;
      }
      if (
        appScreenRef.current === 'game' &&
        phaseRef.current === 'playing' &&
        !isTyping &&
        (e.code === 'Enter' || e.code === 'NumpadEnter') &&
        mpRoomState.roomCode
      ) {
        e.preventDefault();
        if (!inGameChatOpen) {
          setChatOpenSynced(true);
          window.setTimeout(() => inGameChatInputRef.current?.focus(), 20);
        } else {
          const clean = inGameChatInput.trim();
          if (clean) {
            handleSendChatMessage(clean);
          }
          setInGameChatInput('');
          setChatOpenSynced(false);
          engineRef.current?.requestPointerLock();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    rebindingAction,
    resumeGame,
    wikiOpen,
    mpRoomState.roomCode,
    adminPromptOpen,
    adminMenuOpen,
    inGameChatOpen,
    inGameChatInput,
    handleSendChatMessage,
    setChatOpenSynced,
  ]);

  const visibleKeyActionItems = useMemo(
    () =>
      adminUnlocked
        ? KEY_ACTION_ITEMS
        : KEY_ACTION_ITEMS.filter((it) => it.action !== 'noclip' && it.action !== 'calibrate'),
    [adminUnlocked],
  );

  const handleSubmitAdminCode = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      if (adminCodeInput.trim() === 'binbin') {
        setAdminUnlocked(true);
        engineRef.current?.setAdminUnlocked(true);
        setAdminPromptOpen(false);
        setAdminCodeError(false);
        setAdminCodeInput('');
        setAdminMenuOpen(true);
      } else {
        setAdminCodeError(true);
      }
    },
    [adminCodeInput],
  );

  const handleLockAdmin = useCallback(() => {
    setAdminUnlocked(false);
    setAdminMenuOpen(false);
    setAdminPromptOpen(false);
    engineRef.current?.setAdminUnlocked(false);
  }, []);

  const postureLabel = hudState.ridingSheep
    ? `Sur un mouton [${keyBindings.dismount.label}]`
    : hudState.crouching
      ? `Accroupi [${keyBindings.crouch.label}]`
      : hudState.sprinting
        ? `Course [${keyBindings.sprint.label}]`
        : 'Debout';

  const mpMatch = hudState.multiplayer.match;
  const isLoadingBarrierPhase =
    Boolean(hudState.multiplayer.roomCode) && mpMatch.roundPhase === 'loading';
  const isCountdownPhase =
    Boolean(hudState.multiplayer.roomCode) && mpMatch.roundPhase === 'countdown';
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

  const wikiNode = <WikiModal open={wikiOpen} onClose={() => setWikiOpen(false)} />;

  const adminCodeModalNode = adminPromptOpen && !adminUnlocked && (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/75 backdrop-blur-xs pointer-events-auto">
      <form
        onSubmit={handleSubmitAdminCode}
        className="w-full max-w-xs rounded-2xl bg-slate-900 border-2 border-amber-400/80 p-4 shadow-2xl space-y-3"
      >
        <div className="flex items-center justify-between border-b border-slate-800 pb-2">
          <div className="flex items-center gap-2 text-amber-300 font-bold text-sm">
            <Lock className="w-4 h-4" />
            <span>Accès Administrateur</span>
          </div>
          <button
            type="button"
            onClick={() => setAdminPromptOpen(false)}
            className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 cursor-pointer"
          >
            ×
          </button>
        </div>
        <div className="space-y-1.5">
          <label className="text-[11px] text-slate-300 block">
            Entrez le code administrateur :
          </label>
          <input
            ref={adminInputRef}
            type="password"
            value={adminCodeInput}
            onChange={(e) => {
              setAdminCodeInput(e.target.value);
              if (adminCodeError) setAdminCodeError(false);
            }}
            placeholder="Code..."
            className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-sm text-white focus:outline-none focus:border-amber-400 font-mono"
          />
          {adminCodeError && (
            <p className="text-[11px] text-rose-400 font-semibold">
              Code incorrect. Accès refusé.
            </p>
          )}
        </div>
        <div className="flex gap-2">
          <button
            type="submit"
            className="flex-1 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs cursor-pointer"
          >
            Valider
          </button>
          <button
            type="button"
            onClick={() => setAdminPromptOpen(false)}
            className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer"
          >
            Annuler
          </button>
        </div>
      </form>
    </div>
  );

  const adminMenuNode = adminUnlocked && adminMenuOpen && (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/75 backdrop-blur-xs pointer-events-auto">
      <div className="w-full max-w-xl max-h-[88vh] overflow-y-auto rounded-2xl bg-slate-900 border-2 border-amber-400/80 p-4 shadow-2xl space-y-3.5 text-xs">
        <div className="flex items-center justify-between border-b border-slate-800 pb-2.5">
          <div className="flex items-center gap-2">
            <Shield className="w-4 h-4 text-amber-300" />
            <span className="font-bold text-sm text-amber-300">
              Menu Administrateur [^]
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleLockAdmin}
              className="px-2.5 py-1 rounded-lg bg-rose-950/80 hover:bg-rose-900 border border-rose-500/60 text-[11px] text-rose-200 font-semibold cursor-pointer flex items-center gap-1"
            >
              <Unlock className="w-3 h-3" />
              <span>Verrouiller</span>
            </button>
            <button
              type="button"
              onClick={() => setAdminMenuOpen(false)}
              className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 text-[11px] text-slate-200 cursor-pointer"
            >
              Fermer
            </button>
          </div>
        </div>

        {appScreen === 'home' ? (
          <div className="rounded-xl bg-slate-950/90 border border-slate-800 p-3 text-slate-300 leading-relaxed">
            Mode Administrateur <strong className="text-emerald-300">déverrouillé</strong> pour cette session. Lancez une partie et appuyez sur <strong className="text-amber-300">^</strong> pour utiliser le passe-murs, la calibration, le spawn d’objets et les événements.
          </div>
        ) : (
          <>
            {/* Movement & Size/Calibration Tools */}
            <div className="space-y-2 rounded-xl bg-slate-950/85 border border-slate-800 p-3">
              <div className="text-[11px] uppercase tracking-wider font-bold text-sky-300">
                Déplacement, Vol &amp; Taille
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => engineRef.current?.toggleNoclipAdmin()}
                  className={`py-2 px-3 rounded-lg border font-bold cursor-pointer transition-colors ${
                    hudState.noclip
                      ? 'bg-amber-500 text-slate-950 border-amber-300'
                      : 'bg-slate-800 text-slate-200 border-slate-700 hover:bg-slate-700'
                  }`}
                >
                  Passe-murs / Vol [{keyBindings.noclip.label}] : {hudState.noclip ? 'ON' : 'OFF'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const eng = engineRef.current;
                    if (!eng) return;
                    if (hudState.heldWeaponKind || (!hudState.heldWeaponKind && hudState.heldItemLabel)) {
                      eng.setCalibratingGun(!hudState.calibratingGun && !hudState.calibratingProp);
                    } else if (hudState.ridingSheep && !hudState.heldItemLabel) {
                      eng.setCalibratingSheep(!hudState.calibratingSheep);
                    } else {
                      eng.setCalibratingCharacter(!hudState.calibratingCharacter);
                    }
                    setAdminMenuOpen(false);
                  }}
                  className="py-2 px-3 rounded-lg border bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-100 font-bold cursor-pointer"
                >
                  Ajuster position / taille [{keyBindings.calibrate.label}]
                </button>
              </div>
              {!hudState.heldWeaponKind && hudState.heldItemLabel && (
                <label className="block pt-1 space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-slate-300">
                      Taille objet en main ({hudState.heldItemLabel})
                    </span>
                    <span className="font-mono text-sky-300">
                      {hudState.heldPropScale.toFixed(2)}×
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.25}
                    max={4.0}
                    step={0.05}
                    value={hudState.heldPropScale}
                    onChange={(e) => engineRef.current?.setHeldPropScale(Number(e.target.value))}
                    className="w-full accent-sky-400 cursor-pointer"
                  />
                </label>
              )}
            </div>

            {/* Spawn Objects in Front of Player */}
            <div className="space-y-2 rounded-xl bg-slate-950/85 border border-slate-800 p-3">
              <div className="flex items-center gap-1.5 text-[11px] uppercase tracking-wider font-bold text-emerald-300">
                <Sparkles className="w-3.5 h-3.5" />
                <span>Faire apparaître un objet devant vous</span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                {(
                  [
                    ['nerfgun', 'Pistolet Nerf'],
                    ['woodgun', 'Pistolet cure-dents'],
                    ['watergun', 'Pistolet à eau'],
                    ['knife', 'Couteau'],
                    ['fakegrenade', 'Grenade piégée'],
                    ['dart', 'Fléchette'],
                    ['drone', 'Drone kamikaze'],
                    ['minicar', 'Mini voiture RC'],
                    ['sheep', 'Mouton'],
                    ['prop', 'Objet aléatoire'],
                  ] as const
                ).map(([kind, label]) => (
                  <button
                    key={kind}
                    type="button"
                    onClick={() => void engineRef.current?.adminSpawnItem(kind)}
                    className="py-1.5 px-2 rounded-lg bg-slate-800 hover:bg-emerald-900/60 border border-slate-700 hover:border-emerald-400/70 text-slate-100 font-semibold cursor-pointer text-left truncate"
                  >
                    + {label}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <select
                  value={adminBombVariant}
                  onChange={(e) => setAdminBombVariant(e.target.value as BombVariantId)}
                  className="flex-1 min-w-44 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100 focus:outline-none focus:border-amber-400"
                >
                  {BOMB_VARIANT_IDS.map((vid) => (
                    <option key={vid} value={vid}>
                      {BOMB_VARIANTS[vid].name} — {BOMB_VARIANTS[vid].shortEffect}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => void engineRef.current?.adminSpawnItem('bomb', adminBombVariant)}
                  className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-bold cursor-pointer"
                >
                  + Bombe choisie
                </button>
              </div>
            </div>

            {/* Trigger Admin Events */}
            <div className="space-y-2 rounded-xl bg-slate-950/85 border border-slate-800 p-3">
              <div className="flex items-center gap-1.5 text-[11px] uppercase tracking-wider font-bold text-amber-300">
                <Zap className="w-3.5 h-3.5" />
                <span>Déclencher un événement</span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                {(
                  [
                    ['explosion', 'Explosion Méga'],
                    ['confetti', 'Pluie Confetti'],
                    ['cryo', 'Vague Cryo'],
                    ['chaos', 'Onde Chaos'],
                    ['heal', 'Soin 100%'],
                    ['teleport_spawn', 'TP au Spawn'],
                    ['clear_splats', 'Nettoyer taches'],
                  ] as const
                ).map(([evId, label]) => (
                  <button
                    key={evId}
                    type="button"
                    onClick={() => engineRef.current?.adminTriggerEvent(evId)}
                    className="py-1.5 px-2 rounded-lg bg-slate-800 hover:bg-amber-900/55 border border-slate-700 hover:border-amber-400/70 text-slate-100 font-semibold cursor-pointer truncate"
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );

  if (appScreen === 'home') {
    return (
      <div
        className="relative w-screen h-screen overflow-hidden bg-[#0e1318] text-slate-100"
        onContextMenu={(e) => e.preventDefault()}
      >
        <BasketballBackdrop3D />
        <HomeScreen
          playerName={playerName}
          playerSkin={playerSkin}
          audioVolumes={audioVolumes}
          gameSettings={gameSettings}
          keyBindings={keyBindings}
          keyActionItems={visibleKeyActionItems}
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
          onStartSolo={handleStartSoloOrGuest}
          onStartSoloKamikaze={handleStartSoloKamikaze}
          onStartMatchmaking={handleStartMatchmaking}
          onCancelMatchmaking={handleCancelMatchmaking}
          onStartPartyMatchmaking={handleStartPartyMatchmaking}
          onCancelPartyMatchmaking={handleCancelPartyMatchmaking}
          onCreateWaitingRoom={handleCreateWaitingRoom}
          onJoinRoom={handleJoinRoom}
          onUpdateRoomConfig={handleUpdateRoomConfig}
          onTransferHost={handleTransferHost}
          onKickPlayer={handleKickPlayer}
          onSuggestRoomConfig={handleSuggestRoomConfig}
          onResolveSuggestion={handleResolveSuggestion}
          onSendChatMessage={handleSendChatMessage}
          onClearBannedNotice={handleClearBannedNotice}
          onSwitchTeam={handleSwitchTeam}
          onStartLobbyMatch={handleStartLobbyMatch}
          onLeaveLobby={handleLeaveLobby}
          onOpenWiki={() => setWikiOpen(true)}
        />
        {wikiNode}
        {adminCodeModalNode}
        {adminMenuNode}
      </div>
    );
  }

  const activeMapTitle =
    activeRoomConfig.mapId === 'basketball'
      ? 'Terrain Basketball'
      : activeRoomConfig.mapId === 'cuisine'
        ? 'Cuisine'
        : activeRoomConfig.mapId === 'squidgamemap'
          ? 'Squid Game'
          : 'DiningRoom';
  const isTeamHudMode = isTeamModeConfig(hudState.multiplayer.config);
  const blueTeamScore = sortedMatchPlayers
    .filter((p) => p.team === 'blue')
    .reduce((max, p) => Math.max(max, p.score), 0);
  const redTeamScore = sortedMatchPlayers
    .filter((p) => p.team === 'red')
    .reduce((max, p) => Math.max(max, p.score), 0);

  const remainingHp = Math.max(0, hudState.playerMaxPain - hudState.playerPain);
  const criticalHpThreshold = Math.max(6, Math.round(hudState.playerMaxPain * 0.14));
  const isCriticalHp =
    hudState.loaded && !hudState.eliminated && remainingHp > 0 && remainingHp <= criticalHpThreshold;

  return (
    <div
      className="relative w-screen h-screen overflow-hidden bg-[#0e1318] text-slate-100"
      onContextMenu={(e) => e.preventDefault()}
    >
      {wikiNode}
      {adminCodeModalNode}
      {adminMenuNode}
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
            <span
              className={
                hudState.ridingSheep
                  ? 'text-sky-300 font-semibold'
                  : hudState.crouching || hudState.sprinting
                    ? 'text-amber-300 font-semibold'
                    : 'text-slate-300'
              }
            >
              {postureLabel}
            </span>
            {hudState.adminUnlocked && (
              <span className={hudState.noclip ? 'text-amber-300 font-semibold' : 'text-slate-400'}>
                [{keyBindings.noclip.label}] {hudState.noclip ? 'Passe-murs ACTIF' : 'Collisions'}
              </span>
            )}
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
                    [{formatWeaponDisplayName(entry.weaponKind)}]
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

          {/* Left-side live weapon calibration drawer (Admin only) */}
          {hudState.adminUnlocked && hudState.heldWeaponKind && hudState.calibratingGun && (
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

          {/* Left-side live size editor drawer for any held random prop [G] (Admin only) */}
          {hudState.adminUnlocked && !hudState.heldWeaponKind && hudState.heldItemLabel && hudState.calibratingProp && (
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

          {/* Left-side live 3D Character calibration drawer [G with empty hands] (Admin only) */}
          {hudState.adminUnlocked && hudState.calibratingCharacter && (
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

          {/* Left-side live 3D Sheep & Rider calibration drawer [G on sheep in Slot 2 empty-handed] (Admin only) */}
          {hudState.adminUnlocked && hudState.calibratingSheep && (
            <div
              className="absolute top-12 left-3 w-76 max-h-[calc(100vh-5rem)] overflow-y-auto rounded-lg border border-cyan-500/80 p-3 space-y-2.5 text-xs pointer-events-auto"
              style={{ background: 'rgba(10, 14, 22, 0.94)' }}
            >
              <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                <span className="font-semibold text-cyan-300 truncate pr-2">
                  Réglage — Mouton &amp; Cavalier 3D
                </span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.currentTarget.blur();
                    engineRef.current?.setCalibratingSheep(false);
                  }}
                  className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-600 text-[11px] text-slate-200 cursor-pointer shrink-0"
                >
                  Fermer [{keyBindings.calibrate.label}]
                </button>
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={(e) => {
                    e.currentTarget.blur();
                    setSheepEditTab('rider');
                  }}
                  className={`py-1.5 rounded border text-[11px] font-semibold cursor-pointer transition-colors ${
                    sheepEditTab === 'rider'
                      ? 'bg-cyan-400 text-slate-950 border-cyan-300'
                      : 'bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-700'
                  }`}
                >
                  Cavalier sur mouton
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.currentTarget.blur();
                    setSheepEditTab('sheep');
                  }}
                  className={`py-1.5 rounded border text-[11px] font-semibold cursor-pointer transition-colors ${
                    sheepEditTab === 'sheep'
                      ? 'bg-emerald-400 text-slate-950 border-emerald-300'
                      : 'bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-700'
                  }`}
                >
                  Modèle du mouton
                </button>
              </div>

              <div className="text-[11px] text-slate-400 leading-snug">
                Glissez sur l’écran pour tourner autour du duo · Molette pour zoomer.
              </div>

              <div className="space-y-1.5">
                <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                  {sheepEditTab === 'rider' ? 'Position du cavalier (m)' : 'Position du mouton (m)'}
                </div>
                {(
                  [
                    ['posX', 'Gauche / Droite (X)', -2.0, 2.0, 0.01],
                    ['posY', 'Bas / Haut (Y)', -2.0, 2.0, 0.01],
                    ['posZ', 'Avant / Arrière (Z)', -2.0, 2.0, 0.01],
                  ] as const
                ).map(([key, label, min, max, step]) => (
                  <label key={key} className="block space-y-0.5">
                    <div className="flex justify-between text-[11px]">
                      <span className="text-slate-300">{label}</span>
                      <span className="font-mono tabular-nums text-cyan-200">
                        {activeSheepEditPose[key].toFixed(2)}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={min}
                      max={max}
                      step={step}
                      value={activeSheepEditPose[key]}
                      onChange={(e) => updateActiveSheepPoseField(key, Number(e.target.value))}
                      className="w-full accent-cyan-400 cursor-pointer"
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
                        <span className="font-mono tabular-nums text-cyan-200">
                          {activeSheepEditPose[key]}°
                        </span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.currentTarget.blur();
                            rotateActiveSheepAxisBy90(key);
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
                      value={activeSheepEditPose[key]}
                      onChange={(e) => updateActiveSheepPoseField(key, Number(e.target.value))}
                      className="w-full accent-cyan-400 cursor-pointer"
                    />
                  </div>
                ))}
              </div>

              <div className="pt-1 border-t border-slate-800">
                <label className="block space-y-0.5">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-slate-300">Taille (Échelle)</span>
                    <span className="font-mono tabular-nums text-cyan-200">
                      {activeSheepEditPose.scale.toFixed(2)}×
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.15}
                    max={3.0}
                    step={0.02}
                    value={activeSheepEditPose.scale}
                    onChange={(e) => updateActiveSheepPoseField('scale', Number(e.target.value))}
                    className="w-full accent-cyan-400 cursor-pointer"
                  />
                </label>
              </div>

              <div className="pt-1.5 border-t border-slate-800 space-y-1.5">
                <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                  Code Mouton &amp; Cavalier à me renvoyer
                </div>
                <pre className="select-all font-mono text-[10px] leading-snug bg-slate-950 border border-slate-800 rounded p-2 text-cyan-200 break-all whitespace-pre-wrap">
                  {sheepCalibrationCode}
                </pre>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.currentTarget.blur();
                      copySheepPoseCode();
                    }}
                    className="flex-1 py-1.5 rounded bg-cyan-400 hover:bg-cyan-300 text-slate-950 font-bold text-[11px] cursor-pointer transition-colors"
                  >
                    {copiedSheep ? 'Code copié !' : 'Copier le code'}
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.currentTarget.blur();
                      resetActiveSheepPose();
                    }}
                    className="px-2.5 py-1.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-600 text-slate-200 font-medium text-[11px] cursor-pointer transition-colors"
                  >
                    Réinitialiser
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Bomb Status Effect Screen Overlays */}
          {hudState.activeStatusEffects.flashAlpha > 0.01 && (
            <div
              className="absolute inset-0 pointer-events-none"
              style={{
                backgroundColor: `rgba(255, 255, 255, ${(hudState.activeStatusEffects.flashAlpha * 0.92).toFixed(2)})`,
              }}
            />
          )}
          {hudState.activeStatusEffects.slimeAlpha > 0.01 && (
            <div
              className="absolute inset-0 pointer-events-none"
              style={{
                background: `radial-gradient(circle, rgba(132,204,22,0) 46%, rgba(101,163,13,${(hudState.activeStatusEffects.slimeAlpha * 0.55).toFixed(2)}) 100%)`,
              }}
            />
          )}
          {hudState.activeStatusEffects.cryoAlpha > 0.01 && (
            <div
              className="absolute inset-0 pointer-events-none"
              style={{
                background: `radial-gradient(circle, rgba(186,230,253,0) 48%, rgba(56,189,248,${(hudState.activeStatusEffects.cryoAlpha * 0.52).toFixed(2)}) 100%)`,
              }}
            />
          )}
          {hudState.activeStatusEffects.electricAlpha > 0.01 && (
            <div
              className="absolute inset-0 pointer-events-none"
              style={{
                background: `radial-gradient(circle, rgba(34,211,238,0) 52%, rgba(34,211,238,${(hudState.activeStatusEffects.electricAlpha * 0.6).toFixed(2)}) 100%)`,
              }}
            />
          )}
          {hudState.activeStatusEffects.fireAlpha > 0.01 && (
            <div
              className="absolute inset-0 pointer-events-none"
              style={{
                background: `radial-gradient(circle, rgba(249,115,22,0) 48%, rgba(234,88,12,${(hudState.activeStatusEffects.fireAlpha * 0.52).toFixed(2)}) 100%)`,
              }}
            />
          )}
          {hudState.activeStatusEffects.toxicAlpha > 0.01 && (
            <div
              className="absolute inset-0 pointer-events-none"
              style={{
                background: `radial-gradient(circle, rgba(168,85,247,0) 48%, rgba(147,51,234,${(hudState.activeStatusEffects.toxicAlpha * 0.48).toFixed(2)}) 100%)`,
              }}
            />
          )}
          {hudState.activeStatusEffects.speedAlpha > 0.01 && (
            <div
              className="absolute inset-0 pointer-events-none"
              style={{
                background: `radial-gradient(circle, rgba(56,189,248,0) 64%, rgba(14,165,233,${(hudState.activeStatusEffects.speedAlpha * 0.34).toFixed(2)}) 100%)`,
              }}
            />
          )}
          {hudState.activeStatusEffects.healAlpha > 0.01 && (
            <div
              className="absolute inset-0 pointer-events-none"
              style={{
                background: `radial-gradient(circle, rgba(52,211,153,0) 58%, rgba(16,185,129,${(hudState.activeStatusEffects.healAlpha * 0.42).toFixed(2)}) 100%)`,
              }}
            />
          )}
          {hudState.activeStatusEffects.chaosAlpha > 0.01 && (
            <div
              className="absolute inset-0 pointer-events-none"
              style={{
                background: `radial-gradient(circle, rgba(217,70,239,0) 50%, rgba(192,38,211,${(hudState.activeStatusEffects.chaosAlpha * 0.5).toFixed(2)}) 100%)`,
              }}
            />
          )}

          {/* Active Bomb Effect Status Indicators */}
          {(hudState.activeStatusEffects.speedAlpha > 0.05 ||
            hudState.activeStatusEffects.slimeAlpha > 0.05 ||
            hudState.activeStatusEffects.cryoAlpha > 0.05 ||
            hudState.activeStatusEffects.electricAlpha > 0.05 ||
            hudState.activeStatusEffects.fireAlpha > 0.05 ||
            hudState.activeStatusEffects.toxicAlpha > 0.05 ||
            hudState.activeStatusEffects.healAlpha > 0.05 ||
            hudState.activeStatusEffects.chaosAlpha > 0.05) && (
            <div className="absolute top-20 left-1/2 -translate-x-1/2 flex flex-wrap items-center justify-center gap-1.5">
              {hudState.activeStatusEffects.speedAlpha > 0.05 && (
                <span className="px-2.5 py-0.5 rounded bg-sky-950/90 border border-sky-400 text-[11px] font-bold text-sky-200">
                  TURBO ×1.55
                </span>
              )}
              {hudState.activeStatusEffects.slimeAlpha > 0.05 && (
                <span className="px-2.5 py-0.5 rounded bg-lime-950/90 border border-lime-400 text-[11px] font-bold text-lime-200">
                  ENGLUÉ (SLIME)
                </span>
              )}
              {hudState.activeStatusEffects.cryoAlpha > 0.05 && (
                <span className="px-2.5 py-0.5 rounded bg-cyan-950/90 border border-cyan-300 text-[11px] font-bold text-cyan-100">
                  GIVRÉ (RALENTI)
                </span>
              )}
              {hudState.activeStatusEffects.electricAlpha > 0.05 && (
                <span className="px-2.5 py-0.5 rounded bg-cyan-950/90 border border-cyan-400 text-[11px] font-bold text-cyan-200">
                  ÉLECTROCUTÉ
                </span>
              )}
              {hudState.activeStatusEffects.fireAlpha > 0.05 && (
                <span className="px-2.5 py-0.5 rounded bg-orange-950/90 border border-orange-400 text-[11px] font-bold text-orange-200">
                  BRÛLURE
                </span>
              )}
              {hudState.activeStatusEffects.toxicAlpha > 0.05 && (
                <span className="px-2.5 py-0.5 rounded bg-purple-950/90 border border-purple-400 text-[11px] font-bold text-purple-200">
                  EMPOISONNÉ
                </span>
              )}
              {hudState.activeStatusEffects.healAlpha > 0.05 && (
                <span className="px-2.5 py-0.5 rounded bg-emerald-950/90 border border-emerald-400 text-[11px] font-bold text-emerald-200">
                  SOIN (+PV)
                </span>
              )}
              {hudState.activeStatusEffects.chaosAlpha > 0.05 && (
                <span className="px-2.5 py-0.5 rounded bg-fuchsia-950/90 border border-fuchsia-400 text-[11px] font-bold text-fuchsia-200">
                  CHAOS · CONTRÔLES INVERSÉS
                </span>
              )}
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

          {/* Critical low-HP red peripheral vignette / contour (1-6+ PV restants) */}
          {isCriticalHp && (
            <div
              className="absolute inset-0 pointer-events-none animate-pulse"
              style={{
                background:
                  'radial-gradient(circle, rgba(220,38,38,0) 56%, rgba(220,38,38,0.44) 86%, rgba(185,28,28,0.78) 100%)',
                boxShadow:
                  'inset 0 0 70px rgba(239, 68, 68, 0.72), inset 0 0 18px rgba(248, 113, 113, 0.9)',
              }}
            />
          )}

          {/* Pre-match Loading Sync Barrier Overlay (BUG-02) */}
          {isLoadingBarrierPhase && (
            <div className="absolute inset-0 flex items-center justify-center p-4 pointer-events-auto bg-[#070e1d]/80 backdrop-blur-sm">
              <div className="w-full max-w-md rounded-2xl bg-slate-950/95 border-2 border-amber-400/70 p-5 shadow-2xl space-y-3 text-center">
                <div className="text-xs font-mono uppercase tracking-widest text-amber-300 font-bold">
                  Barrière de synchronisation
                </div>
                <h2 className="text-lg font-bold text-white">
                  En attente que tous les joueurs soient prêts...
                </h2>
                <div className="text-sm font-mono font-bold text-emerald-300">
                  {mpMatch.readyCount} / {Math.max(mpMatch.totalCount, hudState.multiplayer.players.length)} joueurs prêts
                </div>
                <div className="space-y-1.5 text-left">
                  {hudState.multiplayer.players.map((p) => {
                    const ready = mpMatch.readyPlayerIds.includes(p.id);
                    return (
                      <div
                        key={p.id}
                        className={`px-3 py-1.5 rounded-lg border text-xs flex items-center justify-between ${
                          ready
                            ? 'bg-emerald-950/50 border-emerald-500/60 text-emerald-100'
                            : 'bg-slate-900 border-slate-700 text-slate-300'
                        }`}
                      >
                        <span className="font-semibold truncate">{p.name}</span>
                        <span className="font-mono text-[11px] font-bold">
                          {ready ? 'PRÊT' : 'CHARGEMENT...'}
                        </span>
                      </div>
                    );
                  })}
                </div>
                <div className="text-[11px] text-slate-400">
                  Le coup de sifflet et le chrono démarrent automatiquement ensemble.
                </div>
              </div>
            </div>
          )}

          {/* Pre-match 5-second synchronized countdown */}
          {isCountdownPhase && (
            <div className="absolute inset-0 flex items-center justify-center p-4 pointer-events-none">
              <div className="rounded-2xl bg-slate-950/90 border-2 border-amber-400/80 px-8 py-6 shadow-2xl text-center space-y-2 backdrop-blur-sm">
                <div className="text-[11px] font-mono uppercase tracking-[0.22em] text-amber-300 font-bold">
                  Préparez-vous · Manche {mpMatch.roundNumber}
                </div>
                <div className="text-6xl font-black font-mono tabular-nums text-white drop-shadow-[0_4px_12px_rgba(251,191,36,0.45)]">
                  {Math.max(1, mpMatch.countdownSec || 5)}
                </div>
                <div className="text-xs text-slate-300 font-semibold">
                  Coup de sifflet et lancement dans {Math.max(1, mpMatch.countdownSec || 5)} s...
                </div>
              </div>
            </div>
          )}

          {/* In-Game Public Text Chat Widget */}
          {hudState.multiplayer.roomCode &&
            !hudState.calibratingGun &&
            !hudState.calibratingProp &&
            !hudState.calibratingCharacter &&
            !hudState.calibratingSheep && (
              <div className="absolute top-12 left-3 w-72 max-w-[78vw] flex flex-col gap-1.5 pointer-events-auto">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      const next = !inGameChatOpen;
                      setChatOpenSynced(next);
                      if (next) {
                        window.setTimeout(() => inGameChatInputRef.current?.focus(), 30);
                      } else {
                        engineRef.current?.requestPointerLock();
                      }
                    }}
                    className="px-2.5 py-1 rounded bg-slate-950/80 hover:bg-slate-900 border border-slate-700 text-[11px] font-semibold text-sky-200 cursor-pointer flex items-center gap-1"
                  >
                    <MessageSquare className="w-3 h-3" />
                    <span>[Entrée] Chat</span>
                  </button>
                </div>

                {hudState.multiplayer.bannedNotice && (
                  <div className="px-2.5 py-1 rounded bg-rose-950/90 border border-amber-400 text-[10px] text-amber-100 flex items-center justify-between gap-2">
                    <span>{hudState.multiplayer.bannedNotice}</span>
                    <button
                      type="button"
                      onClick={handleClearBannedNotice}
                      className="text-amber-300 font-bold cursor-pointer"
                    >
                      ×
                    </button>
                  </div>
                )}

                {(inGameChatOpen || hudState.multiplayer.chatMessages.length > 0) && (
                  <div className="rounded bg-slate-950/75 border border-slate-700/70 p-2 space-y-1.5 backdrop-blur-xs">
                    {hudState.multiplayer.chatMessages.length > 0 && (
                      <div className="max-h-24 overflow-y-auto space-y-0.5 text-[11px] leading-snug">
                        {hudState.multiplayer.chatMessages.slice(-5).map((m) => (
                          <div key={m.id} className="break-words">
                            {m.system ? (
                              <span className="text-amber-300 font-semibold">{m.text}</span>
                            ) : (
                              <>
                                <span className="font-bold text-sky-300">{m.senderName}: </span>
                                <span className="text-slate-100">{m.text}</span>
                              </>
                            )}
                          </div>
                        ))}
                      </div>
                    )}

                    {inGameChatOpen && (
                      <form
                        className="flex gap-1"
                        onSubmit={(e) => {
                          e.preventDefault();
                          const clean = inGameChatInput.trim();
                          if (clean) {
                            handleSendChatMessage(clean);
                          }
                          setInGameChatInput('');
                          setChatOpenSynced(false);
                          engineRef.current?.requestPointerLock();
                        }}
                      >
                        <input
                          ref={inGameChatInputRef}
                          type="text"
                          maxLength={180}
                          value={inGameChatInput}
                          onChange={(e) => setInGameChatInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.code === 'Escape') {
                              e.stopPropagation();
                              setChatOpenSynced(false);
                            }
                          }}
                          placeholder="Message public (Entrée)..."
                          className="flex-1 px-2 py-1 rounded bg-slate-900 border border-slate-600 text-[11px] text-white focus:outline-none focus:border-sky-400"
                        />
                        <button
                          type="submit"
                          className="px-2 py-1 rounded bg-sky-500 text-slate-950 font-bold text-[11px] cursor-pointer"
                        >
                          <Send className="w-3 h-3" />
                        </button>
                      </form>
                    )}
                  </div>
                )}
              </div>
            )}

          {/* Elimination notice (only when not spectating, replaying, or showing scoreboard) */}
          {hudState.eliminated && isRoundPlaying && !hudState.spectating && (
            <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
              <div className="px-5 py-3 rounded-lg bg-red-950/90 border border-red-500/80 text-center space-y-1">
                <div className="text-base font-bold text-red-200">
                  Vous avez crié — Perdu !!
                </div>
                <div className="text-xs text-red-300">Réapparition imminente...</div>
              </div>
            </div>
          )}

          {/* Silent Free-Fly Spectator Mode Banner */}
          {hudState.spectating && isRoundPlaying && (
            <div className="absolute top-20 left-1/2 -translate-x-1/2 pointer-events-none flex flex-col items-center gap-1">
              <div className="px-4 py-1.5 rounded-lg bg-slate-950/90 border border-cyan-400/75 shadow-xl text-center space-y-0.5">
                <div className="text-[11px] font-mono font-black uppercase tracking-widest text-cyan-300">
                  Mode Spectateur · Caméra Libre Silencieuse
                </div>
                <div className="text-[10px] text-slate-300">
                  Vol [{keyBindings.forward.label}/{keyBindings.backward.label}/{keyBindings.left.label}/{keyBindings.right.label} · {keyBindings.jump.label} Monter · {keyBindings.crouch.label} Descendre] · Collisions actives · Aucune interaction
                </div>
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
                          {formatWeaponDisplayName(hudState.replayInfo.weaponKind)}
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
                              {formatWeaponDisplayName(mpMatch.lastRoundSummary.weaponKind)}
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
                    className="px-6 py-3 bg-slate-900/90 border-t border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-300 pointer-events-auto"
                  >
                    <span>
                      {mpMatch.roundPhase === 'match_end'
                        ? 'Remise à zéro des scores — Nouvelle partie imminente...'
                        : `Replacement autour de la table pour la manche ${mpMatch.roundNumber + 1}...`}
                    </span>
                    <div className="flex items-center gap-2.5">
                      {hudState.multiplayer.roomCode &&
                        !hudState.multiplayer.isMatchmaking &&
                        hudState.multiplayer.selfId === hudState.multiplayer.hostId && (
                          <button
                            type="button"
                            onClick={returnToWaitingLobby}
                            className="px-2.5 py-1 rounded bg-sky-500 hover:bg-sky-400 text-slate-950 font-bold text-[11px] cursor-pointer"
                          >
                            Retour au salon
                          </button>
                        )}
                      <span className="font-mono text-amber-300 font-semibold animate-pulse">
                        Coup de sifflet imminent
                      </span>
                    </div>
                  </motion.div>
                </motion.div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Crosshair + headshot/body hitmarker */}
          {isRoundPlaying && !hudState.drivingCar && !hudState.spectating && (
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

          {/* Contextual pickup or sheep-mount prompt */}
          {!hudState.spectating && hudState.pickupPromptLabel && (
            <div className="absolute left-1/2 top-[56%] -translate-x-1/2 px-3.5 py-1.5 rounded bg-slate-950/90 border border-sky-400/80 text-xs font-semibold text-sky-200 whitespace-nowrap">
              [{keyBindings.pickup.label}] Ramasser {hudState.pickupPromptLabel}
            </div>
          )}
          {!hudState.spectating && !hudState.pickupPromptLabel && hudState.sheepMountPrompt && (
            <div className="absolute left-1/2 top-[56%] -translate-x-1/2 px-3.5 py-1.5 rounded bg-slate-950/90 border border-emerald-400/80 text-xs font-semibold text-emerald-200 whitespace-nowrap">
              [{keyBindings.pickup.label}] Monter sur le mouton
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

          {/* Pilotable Kamikaze Drone POV Cockpit HUD */}
          {hudState.droneHud.piloting && (
            <div className="absolute inset-0 pointer-events-none flex flex-col items-center justify-between py-16">
              <div className="mt-8 flex flex-col items-center gap-2">
                <div className="flex items-center gap-2">
                  <span className="px-2.5 py-0.5 rounded bg-cyan-600/90 border border-cyan-300/80 text-[11px] font-black uppercase tracking-widest text-white shadow-lg">
                    DRONE KAMIKAZE · POV
                  </span>
                  <span className="px-2.5 py-0.5 rounded bg-emerald-950/90 border border-emerald-400/70 text-[10px] font-bold uppercase tracking-wider text-emerald-200">
                    INVULNÉRABLE · ROTORS ACTIFS
                  </span>
                </div>
                <div className="w-80 rounded-lg bg-slate-950/90 border border-cyan-500/75 px-3.5 py-2 shadow-2xl space-y-1.5">
                  <div className="flex items-center justify-between text-xs font-mono">
                    <span className="text-cyan-200 font-semibold">TEMPS DE VOL</span>
                    <span
                      className={`text-base font-black tabular-nums ${
                        hudState.droneHud.remainingSec <= 10
                          ? 'text-red-400 animate-pulse'
                          : 'text-cyan-300'
                      }`}
                    >
                      {hudState.droneHud.remainingSec.toFixed(1)}s / {hudState.droneHud.maxDurationSec}s
                    </span>
                  </div>
                  <div className="w-full h-2 rounded-full bg-slate-800 overflow-hidden">
                    <div
                      className={`h-full transition-all duration-75 ${
                        hudState.droneHud.remainingSec <= 10 ? 'bg-red-500' : 'bg-cyan-400'
                      }`}
                      style={{
                        width: `${Math.max(
                          0,
                          Math.min(
                            100,
                            (hudState.droneHud.remainingSec /
                              Math.max(1, hudState.droneHud.maxDurationSec)) *
                              100,
                          ),
                        )}%`,
                      }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[10px] font-mono text-slate-300">
                    <span>Alt : {hudState.droneHud.altitude.toFixed(1)} m</span>
                    <span className="text-amber-200">
                      [{keyBindings.droneDetonate.label} / Clic G] Détoner
                    </span>
                  </div>
                </div>
              </div>
              <div className="px-3 py-1 rounded bg-slate-950/75 border border-cyan-500/40 text-[10px] font-mono text-cyan-200/90">
                LIAISON VIDÉO STABLE · VOL 360°
              </div>
            </div>
          )}

          {/* Bottom-left Player Pain ("Douleur"), Sheep Mount Status & Equipment Slots [1] / [2] */}
          <div className="absolute bottom-3 left-3 flex flex-col gap-1.5">
            {hudState.ridingSheep && !hudState.drivingCar && (
              <div className="px-3 py-1 rounded bg-emerald-950/85 border border-emerald-400/70 text-[11px] font-semibold text-emerald-200 flex items-center gap-2">
                <span>Mouton monté · Galop rapide &amp; saut haut</span>
                <span className="font-mono text-amber-200">[{keyBindings.dismount.label}] Descendre</span>
              </div>
            )}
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
              <button
                type="button"
                onClick={() => engineRef.current?.selectSlot(1)}
                className={`px-2.5 py-1 rounded border pointer-events-auto cursor-pointer ${
                  hudState.activeSlot === 1
                    ? 'bg-amber-500/20 border-amber-400 text-amber-200 font-semibold'
                    : hudState.slot1Label
                      ? 'bg-slate-950/75 border-slate-700/70 text-slate-400 hover:text-slate-200'
                      : 'bg-slate-950/55 border-slate-800/70 text-slate-500'
                }`}
              >
                [{keyBindings.slot1.label}] {hudState.slot1Label ?? 'Vide'}
              </button>
              <button
                type="button"
                onClick={() => engineRef.current?.selectSlot(2)}
                className={`px-2.5 py-1 rounded border pointer-events-auto cursor-pointer ${
                  hudState.activeSlot === 2
                    ? 'bg-sky-500/20 border-sky-400 text-sky-200 font-semibold'
                    : hudState.slot2Label
                      ? 'bg-slate-950/75 border-slate-700/70 text-slate-300 hover:text-white'
                      : 'bg-slate-950/55 border-slate-800/70 text-slate-500'
                }`}
              >
                [{keyBindings.slot2.label}] {hudState.slot2Label ?? 'Vide'}
              </button>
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

          {/* Kamikaze Mode 20-Bomb Inventory & 7s Supply HUD */}
          {hudState.kamikazeHud.enabled && isRoundPlaying && !hudState.drivingCar && (
            <div className="absolute bottom-12 left-1/2 -translate-x-1/2 flex flex-col items-center gap-1.5">
              {hudState.kamikazeHud.inventory.length > 0 ? (
                (() => {
                  const inv = hudState.kamikazeHud.inventory;
                  const activeIdx = Math.min(hudState.kamikazeHud.activeIndex, inv.length - 1);
                  const activeDef = getBombVariant(inv[activeIdx]);
                  return (
                    <div className="rounded-lg bg-slate-950/90 border border-slate-700/85 px-3 py-2 shadow-xl flex flex-col items-center gap-1.5 min-w-72 max-w-[90vw] pointer-events-auto">
                      <div className="w-full flex items-center justify-between gap-3 text-xs">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className="w-3 h-3 rounded-sm shrink-0 border border-white/40"
                            style={{ backgroundColor: activeDef.colorHex }}
                          />
                          <span className="font-bold text-white truncate">{activeDef.name}</span>
                        </div>
                        <span className="text-[11px] font-semibold text-amber-300 shrink-0">
                          {activeDef.shortEffect}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center justify-center gap-1">
                        {inv.map((variantId, idx) => {
                          const def = getBombVariant(variantId);
                          const isSelected = idx === activeIdx;
                          return (
                            <button
                              key={`${variantId}-${idx}`}
                              type="button"
                              onClick={() => engineRef.current?.selectKamikazeBomb(idx)}
                              className={`px-2 py-0.5 rounded border text-[10px] font-mono flex items-center gap-1 cursor-pointer ${
                                isSelected
                                  ? 'bg-slate-800 border-white text-white font-bold'
                                  : 'bg-slate-900/80 border-slate-700 text-slate-400 hover:text-slate-200'
                              }`}
                            >
                              <span
                                className="w-2 h-2 rounded-xs shrink-0"
                                style={{ backgroundColor: def.colorHex }}
                              />
                              <span className="max-w-20 truncate">{def.name.replace('Bombe ', '')}</span>
                            </button>
                          );
                        })}
                      </div>

                      <div className="w-full flex items-center gap-2 text-[10px] font-mono text-slate-300">
                        <span className="shrink-0">
                          Largage +{hudState.kamikazeHud.supplyNextBatch} dans{' '}
                          <strong className="text-amber-300">
                            {hudState.kamikazeHud.supplyTimerSec.toFixed(1)}s
                          </strong>
                        </span>
                        <div className="flex-1 h-1.5 rounded-full bg-slate-800 overflow-hidden">
                          <div
                            className="h-full bg-gradient-to-r from-amber-400 to-rose-400 transition-all duration-100"
                            style={{
                              width: `${Math.max(0, Math.min(100, ((7 - hudState.kamikazeHud.supplyTimerSec) / 7) * 100))}%`,
                            }}
                          />
                        </div>
                        <span className="text-slate-400 shrink-0">
                          {inv.length}/12
                        </span>
                      </div>
                    </div>
                  );
                })()
              ) : (
                <div className="rounded-lg bg-slate-950/90 border border-rose-500/60 px-3.5 py-1.5 text-[11px] font-mono text-rose-200 flex items-center gap-3">
                  <span>0 bombe · [{keyBindings.pickup.label}] Ramasser au sol</span>
                  <span>
                    Prochain largage +{hudState.kamikazeHud.supplyNextBatch} dans{' '}
                    <strong className="text-amber-300">
                      {hudState.kamikazeHud.supplyTimerSec.toFixed(1)}s
                    </strong>
                  </span>
                </div>
              )}
            </div>
          )}

          <div className="absolute bottom-3 left-1/2 -translate-x-1/2 px-3.5 py-1.5 rounded bg-slate-950/75 border border-slate-700/60 text-[11px] text-slate-200 whitespace-nowrap">
            {hudState.droneHud.piloting
              ? `Drone POV · Vol 6 axes [${keyBindings.forward.label}/${keyBindings.backward.label}/${keyBindings.left.label}/${keyBindings.right.label} · ${keyBindings.jump.label} Monter · ${keyBindings.crouch.label} Descendre] · [${keyBindings.droneDetonate.label} / Clic G] Détonation · À 0s : disparaît sans dégât`
              : hudState.drivingCar
                ? `Conduire [${keyBindings.forward.label}/${keyBindings.backward.label}/${keyBindings.left.label}/${keyBindings.right.label} + Souris] · Turbo [${keyBindings.sprint.label}] · Saut [${keyBindings.jump.label}] · Explosion auto à 0.0s (1 dégât subi)`
                : hudState.adminUnlocked && hudState.calibratingSheep
                  ? `Réglage Mouton & Cavalier 3D · Glisser pour tourner · Molette zoom · [${keyBindings.calibrate.label}] Fermer et reprendre`
                  : hudState.adminUnlocked && hudState.calibratingCharacter
                    ? `Réglage Personnage 3D · Glisser pour tourner · Molette zoom · [${keyBindings.calibrate.label}] Fermer et reprendre`
                    : hudState.adminUnlocked && hudState.calibratingGun
                      ? `Réglage actif${isGunKind ? ' · Clic droit Visée/Normal' : ''} · [${keyBindings.calibrate.label}] Fermer et reprendre la vue`
                      : hudState.adminUnlocked && hudState.calibratingProp
                        ? `Réglage de la taille actif · [${keyBindings.calibrate.label}] Fermer et reprendre la vue`
                        : hudState.spectating
                          ? `Spectateur libre · [${keyBindings.forward.label}/${keyBindings.backward.label}/${keyBindings.left.label}/${keyBindings.right.label} · ${keyBindings.jump.label} Monter · ${keyBindings.crouch.label} Descendre] · En attente de la manche suivante`
                          : hudState.heldWeaponKind === 'drone'
                            ? `Drone kamikaze · [Clic G] Activer le vol POV (30s)${hudState.slot1Label ? ` · [${keyBindings.slot1.label}] ${hudState.slot1Label}` : ''} · [${keyBindings.drop.label}] Lâcher`
                          : hudState.heldWeaponKind === 'knife'
                            ? `Couteau · [Clic G] Couper · ${hudState.slot2Label ? `[${keyBindings.slot2.label}] ${hudState.slot2Label}` : `[${keyBindings.slot2.label}] Mains vides · [${keyBindings.pickup.label}] Ramasser`}${hudState.adminUnlocked ? ` · [${keyBindings.calibrate.label}] Ajuster` : ''} · Échap Pause`
                            : hudState.heldWeaponKind === 'bomb'
                              ? `${hudState.heldItemLabel ?? 'Grenade'} · ${hudState.bombArmed ? '[Clic G / Clic D] Lancer' : '[Clic G] Dégoupiller · [Clic D] Lancer direct'}${hudState.kamikazeHud.enabled ? ` · [Molette / ${keyBindings.reload.label}] Changer bombe` : ''}${hudState.slot1Label ? ` · [${keyBindings.slot1.label}] ${hudState.slot1Label}` : ''}${hudState.kamikazeHud.enabled ? '' : ` · [${keyBindings.drop.label}] Lâcher`}${hudState.adminUnlocked ? ` · [${keyBindings.calibrate.label}] Ajuster` : ''}`
                              : hudState.heldWeaponKind === 'dart'
                                ? `Fléchette (1 lancer) · [Clic G] Lancer${hudState.slot1Label ? ` · [${keyBindings.slot1.label}] ${hudState.slot1Label}` : ''} · [${keyBindings.drop.label}] Lâcher${hudState.adminUnlocked ? ` · [${keyBindings.calibrate.label}] Ajuster` : ''}`
                                : hudState.heldWeaponKind === 'minicar'
                                  ? `Mini voiture RC · [Clic G] Conduire (explosion 5s kamikaze)${hudState.slot1Label ? ` · [${keyBindings.slot1.label}] ${hudState.slot1Label}` : ''} · [${keyBindings.drop.label}] Lâcher${hudState.adminUnlocked ? ` · [${keyBindings.calibrate.label}] Ajuster` : ''}`
                                  : hudState.heldWeaponKind === 'watergun' ||
                                      hudState.heldWeaponKind === 'woodgun' ||
                                      hudState.heldWeaponKind === 'nerfgun'
                                    ? `${hudState.aimingGun ? 'Visée active' : hudState.heldItemLabel} · [Clic G] Tirer · [Clic D] Viser (${hudState.aimMode === 'hold' ? 'Maintenir' : 'Basculer'}) · [${keyBindings.reload.label}] Recharger${hudState.activeSlot === 1 ? (hudState.slot2Label ? ` · [${keyBindings.slot2.label}${hudState.kamikazeHud.enabled ? ' / Molette' : ''}] ${hudState.slot2Label}` : '') : ` · [${keyBindings.drop.label}] Lâcher${hudState.slot1Label ? ` · [${keyBindings.slot1.label}] ${hudState.slot1Label}` : ''}`}`
                                    : hudState.heldItemLabel
                                      ? `${hudState.heldItemLabel} en main · [Clic G] Lancer · [${keyBindings.drop.label}] Lâcher${hudState.slot1Label ? ` · [${keyBindings.slot1.label}] ${hudState.slot1Label}` : ''}${hudState.adminUnlocked ? ` · [${keyBindings.calibrate.label}] Taille` : ''}`
                                      : hudState.ridingSheep
                                        ? `Sur un mouton (Mains vides)${hudState.adminUnlocked ? ` · [${keyBindings.calibrate.label}] Régler mouton & cavalier` : ''} · [${keyBindings.dismount.label}] Descendre`
                                        : hudState.pointerLocked
                                          ? `Mains vides${hudState.adminUnlocked ? ` · [${keyBindings.calibrate.label}] Régler perso 3D` : ''} · [${keyBindings.pickup.label}] Ramasser${hudState.slot1Label ? ` · [${keyBindings.slot1.label}] ${hudState.slot1Label}` : ''} · Échap Pause`
                                          : `Mains vides · Cliquez pour orienter${hudState.adminUnlocked ? ` · [${keyBindings.calibrate.label}] Régler perso 3D` : ''} · [${keyBindings.pickup.label}] Ramasser`}
            {!hudState.drivingCar && !hudState.droneHud.piloting && hudState.ridingSheep && hudState.heldItemLabel
              ? ` · [${keyBindings.dismount.label}] Descendre du mouton`
              : ''}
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
              <div className="flex flex-wrap items-center gap-1.5">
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
                  Paramètres &amp; Sons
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
                <button
                  type="button"
                  onClick={() => setWikiOpen(true)}
                  className="px-3 py-1.5 rounded text-xs font-semibold border bg-teal-500/20 hover:bg-teal-500/35 border-teal-400/70 text-teal-200 cursor-pointer transition-colors flex items-center gap-1"
                >
                  <BookOpen className="w-3.5 h-3.5" />
                  <span>Wiki</span>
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
                      {visibleKeyActionItems.filter((it) => it.group === group).map((item) => {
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

                    {/* Active Room Parameters Summary */}
                    {(() => {
                      const roomCfg = hudState.multiplayer.config;
                      const roomFmt = resolveRoomTeamFormat(roomCfg);
                      const fmtText =
                        roomFmt === 'symmetric'
                          ? `Équipes symétriques (${Math.floor(roomCfg.maxPlayers / 2)}v${Math.floor(roomCfg.maxPlayers / 2)})`
                          : roomFmt === 'asymmetric'
                            ? 'Équipes asymétriques'
                            : 'Chacun pour soi';
                      const itemsSummary = roomCfg.randomItemsMode
                        ? 'Aléatoire commun'
                        : roomCfg.allowedItems.length === 0
                          ? 'Aucun objet'
                          : roomCfg.allowedItems.map((id) => ROOM_ITEM_LABELS[id] ?? id).join(', ');
                      return (
                        <div className="rounded bg-slate-900/90 border border-slate-800 p-2.5 space-y-1.5 text-[11px]">
                          <div className="text-[10px] uppercase tracking-wider font-bold text-amber-300">
                            Paramètres du salon
                          </div>
                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                            <div>
                              <span className="text-slate-400 block text-[10px]">Mode</span>
                              <span className="font-semibold text-slate-100">
                                {PAUSE_MODE_LABELS[roomCfg.mode]}
                                {roomCfg.customRules ? ' (Perso)' : ''}
                              </span>
                            </div>
                            <div>
                              <span className="text-slate-400 block text-[10px]">Format</span>
                              <span className="font-semibold text-sky-300">{fmtText}</span>
                            </div>
                            <div>
                              <span className="text-slate-400 block text-[10px]">Carte</span>
                              <span className="font-semibold text-emerald-300">{activeMapTitle}</span>
                            </div>
                            <div>
                              <span className="text-slate-400 block text-[10px]">PV &amp; Durée</span>
                              <span className="font-semibold text-amber-200">
                                {roomCfg.maxPain} PV · {Math.round(roomCfg.roundDurationSec / 60)} min
                              </span>
                            </div>
                          </div>
                          <div className="text-[10px] text-slate-300 truncate" title={itemsSummary}>
                            <span className="text-slate-400">Objets : </span>
                            {itemsSummary}
                          </div>
                        </div>
                      );
                    })()}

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
                              className={`flex items-center justify-between gap-2 px-3 py-1.5 rounded border text-xs ${
                                isSelf
                                  ? 'bg-emerald-950/40 border-emerald-600/60 text-slate-100'
                                  : 'bg-slate-900/90 border-slate-800 text-slate-200'
                              }`}
                            >
                              <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                                <span
                                  className="w-2.5 h-2.5 rounded-full shrink-0 border border-white/30"
                                  style={{ backgroundColor: skinOpt.accentHex }}
                                  title={skinOpt.label}
                                />
                                <span className="font-semibold truncate">{p.name}</span>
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
                                {!isHost &&
                                  !isSelf &&
                                  hudState.multiplayer.selfId === hudState.multiplayer.hostId && (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => handleTransferHost(p.id)}
                                        title={`Transférer le rôle d'hôte à ${p.name}`}
                                        className="px-1.5 py-0.5 rounded bg-amber-500/15 hover:bg-amber-400/30 border border-amber-400/60 text-amber-300 text-[10px] font-bold flex items-center gap-1 cursor-pointer transition-colors"
                                      >
                                        <Star className="w-3 h-3 fill-amber-300" />
                                        <span>Donner hôte</span>
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handleKickPlayer(p.id)}
                                        title={`Expulser ${p.name} du salon`}
                                        className="px-1.5 py-0.5 rounded bg-rose-950/80 hover:bg-rose-600/80 border border-rose-500/60 text-rose-200 hover:text-white text-[10px] font-bold flex items-center gap-1 cursor-pointer transition-colors"
                                      >
                                        <UserX className="w-3 h-3" />
                                        <span>Expulser</span>
                                      </button>
                                    </>
                                  )}
                              </div>
                              <div className="flex items-center gap-3 font-mono text-[11px] shrink-0">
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
                <span className="text-slate-400">
                  {adminUnlocked ? 'Rech. / Taille' : 'Recharger'}
                </span>
                <span className="font-mono text-amber-300">
                  {adminUnlocked
                    ? `${keyBindings.reload.label} / ${keyBindings.calibrate.label}`
                    : keyBindings.reload.label}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Équipements</span>
                <span className="font-mono text-amber-300">
                  {keyBindings.slot1.label} / {keyBindings.slot2.label}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">
                  {adminUnlocked ? 'Mouton / Passe-murs' : 'Mouton'}
                </span>
                <span className="font-mono text-slate-100">
                  {adminUnlocked
                    ? `${keyBindings.dismount.label} / ${keyBindings.noclip.label}`
                    : keyBindings.dismount.label}
                </span>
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
                onClick={handlePauseQuitMatch}
                className="flex-1 py-2.5 rounded bg-rose-950/90 hover:bg-rose-900 border border-rose-600/70 text-rose-100 font-semibold text-sm cursor-pointer transition-colors"
              >
                Quitter la partie
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
