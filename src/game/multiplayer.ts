import Peer, { type DataConnection } from 'peerjs';
import { BOMB_VARIANT_IDS, normalizeBombPool } from './bombVariants';
import { DEFAULT_SKIN_ID, normalizeSkinId } from './playerModel';
import { CHAT_BAN_STRIKE_LIMIT, checkProfanity } from './profanityFilter';
import { createSeededRng } from './rng';
import type { SheepBatchEntry, SheepSlotState } from './sheep';
import {
  ALL_ROOM_ITEMS,
  createDefaultRoomConfig,
  DEFAULT_CLASSIC_ROOM_ITEMS,
  getMaxPlayersForMode,
  getMaxPlayersForQueue,
  isTeamModeConfig,
  resolveRoomTeamFormat,
  type KamikazeTeamSize,
  type LobbyChatMessage,
  type LobbyStatus,
  type MapId,
  type MatchMode,
  type MatchmakingState,
  type MultiplayerMatchState,
  type MultiplayerRoomState,
  type QueueMode,
  type RemotePlayerSnapshot,
  type RoomConfig,
  type RoomConfigSuggestion,
  type RoomItemId,
  type RoundEndSummary,
  type TeamFormat,
  type TeamId,
} from './types';

export interface MultiplayerActionEvent {
  playerId: string;
  action: string;
  origin: [number, number, number];
  dir: [number, number, number];
}

export interface MultiplayerHitEvent {
  attackerId: string;
  attackerName: string;
  victimId: string;
  victimName: string;
  damage: number;
  isHeadshot: boolean;
  weaponKind: string;
  pain: number;
  maxPain: number;
  eliminated: boolean;
  attackerKills: number;
  attackerHeadshots: number;
  victimDeaths: number;
}

export type CarSyncEventType =
  | 'spawn'
  | 'pickup'
  | 'drop'
  | 'drive_start'
  | 'drive_state'
  | 'explode'
  | 'hide';

export interface MultiplayerCarEvent {
  event: CarSyncEventType;
  playerId: string;
  ownerId: string | null;
  x: number;
  y: number;
  z: number;
  yaw: number;
  speed: number;
  fuseRemaining: number;
}

export type SheepSyncEventType = 'batch_spawn' | 'mount' | 'dismount' | 'hide_all';

export interface MultiplayerSheepEvent {
  event: SheepSyncEventType;
  playerId: string;
  slot?: 0 | 1;
  x?: number;
  y?: number;
  z?: number;
  yaw?: number;
  entries?: SheepBatchEntry[];
  states?: SheepSlotState[];
}

export type DroneSyncEventType = 'start' | 'state' | 'detonate' | 'expire';

export interface MultiplayerDroneEvent {
  event: DroneSyncEventType;
  playerId: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
}

export interface MultiplayerItemEvent {
  event: 'pickup' | 'consume' | string;
  itemKey: string;
  playerId: string;
  x: number;
  y: number;
  z: number;
}

export interface ChatModerationNotice {
  banned: boolean;
  strikes: number;
  limit: number;
  message: string;
}

export interface MultiplayerCallbacks {
  onStateChange: (state: MultiplayerRoomState) => void;
  onRemoteState: (player: RemotePlayerSnapshot) => void;
  onRosterSync: (players: RemotePlayerSnapshot[], selfId: string | null) => void;
  onRemoteRemoved: (playerId: string) => void;
  onRemoteAction: (ev: MultiplayerActionEvent) => void;
  onCarEvent: (ev: MultiplayerCarEvent) => void;
  onSheepEvent?: (ev: MultiplayerSheepEvent) => void;
  onDroneEvent?: (ev: MultiplayerDroneEvent) => void;
  onItemEvent?: (ev: MultiplayerItemEvent) => void;
  onPlayerHit: (ev: MultiplayerHitEvent) => void;
  onPlayerRespawned: (playerId: string, pain: number) => void;
  onPlayerHealed?: (playerId: string, pain: number) => void;
  onRoundStart: (
    players: RemotePlayerSnapshot[],
    selfId: string | null,
    match: MultiplayerMatchState,
    playWhistle: boolean,
  ) => void;
  onRoundEnded: (
    summary: RoundEndSummary,
    players: RemotePlayerSnapshot[],
    match: MultiplayerMatchState,
  ) => void;
  onRoundScoreboard: (
    match: MultiplayerMatchState,
    players: RemotePlayerSnapshot[],
  ) => void;
  onMatchTimer: (remainingSec: number) => void;
  onMatchmakingStatus?: (matchmaking: MatchmakingState) => void;
  onMatchmakingMatched?: (code: string, config: RoomConfig) => void;
  onRoomConfigUpdated?: (config: RoomConfig, players: RemotePlayerSnapshot[]) => void;
  onRoomStarted?: (
    config: RoomConfig,
    players: RemotePlayerSnapshot[],
    match: MultiplayerMatchState,
  ) => void;
  onRoomReturnedToLobby?: (
    config: RoomConfig,
    players: RemotePlayerSnapshot[],
    match: MultiplayerMatchState,
  ) => void;
  onChatMessage?: (message: LobbyChatMessage, allMessages: LobbyChatMessage[]) => void;
  onChatModeration?: (notice: ChatModerationNotice) => void;
  onRoomKicked?: (reason: string) => void;
}

type TransportMode = 'unknown' | 'ws' | 'webrtc';

const MAX_ROOM_PLAYERS = 12;
const MAX_PLAYER_PAIN = 200;
const RESPAWN_DELAY_MS = 2000;
const TARGET_SCORE = 5;
const ROUND_DURATION_SEC = 300;
const REPLAY_DURATION_MS = 4000;
const SCOREBOARD_DURATION_MS = 4600;
const MATCH_END_DURATION_MS = 6500;
const LOADING_BARRIER_TIMEOUT_MS = 25000;
const COUNTDOWN_DURATION_SEC = 5;
const ELIM_RESOLUTION_WINDOW_MS = 280;
const SIMULTANEOUS_ATTACK_GRACE_MS = 350;
const ROOM_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const PEER_PREFIX = 'childwars-room-';

export function createDefaultMatchmakingState(): MatchmakingState {
  return {
    searching: false,
    mode: null,
    foundCount: 0,
    requiredCount: 0,
    error: null,
  };
}

export function createDefaultMatchState(): MultiplayerMatchState {
  return {
    roundNumber: 1,
    roundPhase: 'playing',
    countdownSec: 0,
    targetScore: TARGET_SCORE,
    roundDurationSec: ROUND_DURATION_SEC,
    remainingSec: ROUND_DURATION_SEC,
    roundSeed: 1,
    readyCount: 0,
    totalCount: 0,
    readyPlayerIds: [],
    lastRoundSummary: null,
  };
}

const isTeamMode = isTeamModeConfig;

function normalizeRoomConfig(raw: unknown, fallback?: RoomConfig): RoomConfig {
  const base = fallback ?? createDefaultRoomConfig('ffa');
  if (!raw || typeof raw !== 'object') {
    return {
      ...base,
      allowedItems: [...base.allowedItems],
      activeItems: [...base.activeItems],
      ...(base.kamikazeBombs ? { kamikazeBombs: [...base.kamikazeBombs] } : {}),
    };
  }
  const r = raw as Partial<RoomConfig>;
  const mode: MatchMode =
    r.mode === '1v1' ||
    r.mode === '2v2' ||
    r.mode === '3v3' ||
    r.mode === '1v1_knife' ||
    r.mode === 'only_sheriff' ||
    r.mode === 'ffa' ||
    r.mode === 'kamikaze' ||
    r.mode === 'custom'
      ? r.mode
      : base.mode;
  const modeChanged = mode !== base.mode;
  const kamikazeTeamSize: KamikazeTeamSize | undefined =
    mode === 'kamikaze'
      ? ((typeof r.kamikazeTeamSize === 'number' && Number.isFinite(r.kamikazeTeamSize)
          ? Math.max(1, Math.min(5, Math.round(r.kamikazeTeamSize)))
          : base.kamikazeTeamSize ?? 5) as KamikazeTeamSize)
      : undefined;
  const modeDefaults = createDefaultRoomConfig(mode, kamikazeTeamSize ?? 5);
  const customRules =
    mode === 'custom'
      ? true
      : typeof r.customRules === 'boolean'
        ? r.customRules
        : modeChanged
          ? false
          : Boolean(base.customRules);
  const isFormatCustomizable = customRules || mode === 'custom' || mode === 'only_sheriff';
  const defaultFormat = modeDefaults.teamFormat ?? 'ffa';
  let teamFormat: TeamFormat;
  if (!isFormatCustomizable) {
    teamFormat = defaultFormat;
  } else if (
    r.teamFormat === 'ffa' ||
    r.teamFormat === 'symmetric' ||
    r.teamFormat === 'asymmetric'
  ) {
    teamFormat = r.teamFormat;
  } else if (typeof r.customTeamMode === 'boolean') {
    teamFormat = r.customTeamMode ? 'asymmetric' : 'ffa';
  } else if (modeChanged) {
    teamFormat = defaultFormat;
  } else {
    teamFormat = resolveRoomTeamFormat(base);
  }
  const customTeamMode = teamFormat !== 'ffa';
  const customKamikazeLoadout =
    mode === 'custom' || customRules
      ? typeof r.customKamikazeLoadout === 'boolean'
        ? r.customKamikazeLoadout
        : Boolean(base.customKamikazeLoadout)
      : undefined;
  const requestedCustomMax =
    typeof r.maxPlayers === 'number' && Number.isFinite(r.maxPlayers)
      ? r.maxPlayers
      : modeChanged
        ? modeDefaults.maxPlayers
        : base.maxPlayers;
  const maxPlayers = getMaxPlayersForMode(
    mode,
    kamikazeTeamSize ?? 5,
    requestedCustomMax,
    customRules,
    teamFormat,
  );
  const roundDurationSec = Math.round(clampFinite(r.roundDurationSec, 30, 900, base.roundDurationSec));
  const maxPain = Math.round(clampFinite(r.maxPain, 50, 500, base.maxPain));

  const mapId: MapId =
    r.mapId === 'diningroom' ||
    r.mapId === 'basketball' ||
    r.mapId === 'cuisine' ||
    r.mapId === 'squidgamemap'
      ? r.mapId
      : modeChanged
        ? modeDefaults.mapId
        : base.mapId;
  const randomItemsMode =
    typeof r.randomItemsMode === 'boolean'
      ? r.randomItemsMode
      : modeChanged
        ? modeDefaults.randomItemsMode
        : base.randomItemsMode;
  const validSet = new Set<RoomItemId>(ALL_ROOM_ITEMS);
  const defaultItemFallback = modeChanged ? modeDefaults.allowedItems : base.allowedItems;
  const allowedItems = Array.isArray(r.allowedItems)
    ? r.allowedItems.filter(
        (item, idx, arr): item is RoomItemId =>
          validSet.has(item) && arr.indexOf(item) === idx,
      )
    : [...defaultItemFallback];
  if (mode === 'only_sheriff' && !allowedItems.includes('nerfgun')) {
    allowedItems.unshift('nerfgun');
  }
  const activeItems = Array.isArray(r.activeItems)
    ? r.activeItems.filter(
        (item, idx, arr): item is RoomItemId =>
          validSet.has(item) && arr.indexOf(item) === idx,
      )
    : randomItemsMode
      ? [...base.activeItems]
      : [...allowedItems];
  if (mode === 'only_sheriff' && !activeItems.includes('nerfgun')) {
    activeItems.unshift('nerfgun');
  }

  const prevBombs =
    base.kamikazeBombs && base.kamikazeBombs.length > 0
      ? base.kamikazeBombs
      : BOMB_VARIANT_IDS;
  const needBombPool =
    mode === 'kamikaze' ||
    ((mode === 'custom' || customRules) &&
      (Boolean(customKamikazeLoadout) || allowedItems.includes('bomb')));
  const kamikazeBombs = needBombPool
    ? r.kamikazeBombs !== undefined
      ? normalizeBombPool(r.kamikazeBombs, prevBombs)
      : normalizeBombPool(prevBombs)
    : undefined;

  return {
    mode,
    ...(kamikazeTeamSize !== undefined ? { kamikazeTeamSize } : {}),
    teamFormat,
    customTeamMode,
    customRules,
    ...(customKamikazeLoadout !== undefined ? { customKamikazeLoadout } : {}),
    maxPlayers,
    roundDurationSec,
    maxPain,
    mapId,
    randomItemsMode,
    allowedItems,
    activeItems,
    ...(kamikazeBombs ? { kamikazeBombs } : {}),
  };
}

function resolveHostActiveItems(config: RoomConfig, seed: number): RoomItemId[] {
  if (!config.randomItemsMode) return [...config.allowedItems];
  const rng = createSeededRng(seed);
  const pool =
    config.allowedItems.length > 0
      ? [...config.allowedItems]
      : config.mode === 'kamikaze'
        ? [...ALL_ROOM_ITEMS]
        : [...DEFAULT_CLASSIC_ROOM_ITEMS];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = pool[i];
    pool[i] = pool[j];
    pool[j] = tmp;
  }
  const minCount = Math.min(2, pool.length);
  const count = minCount + Math.floor(rng() * Math.max(1, pool.length - minCount + 1));
  return pool.slice(0, count);
}

function normalizeMatchState(raw: unknown): MultiplayerMatchState {
  const def = createDefaultMatchState();
  if (!raw || typeof raw !== 'object') return def;
  const r = raw as Partial<MultiplayerMatchState>;
  const phase =
    r.roundPhase === 'loading' ||
    r.roundPhase === 'countdown' ||
    r.roundPhase === 'replay' ||
    r.roundPhase === 'scoreboard' ||
    r.roundPhase === 'match_end' ||
    r.roundPhase === 'playing'
      ? r.roundPhase
      : 'playing';
  const readyPlayerIds = Array.isArray(r.readyPlayerIds)
    ? r.readyPlayerIds.filter((id): id is string => typeof id === 'string')
    : [];
  return {
    roundNumber:
      typeof r.roundNumber === 'number' && Number.isFinite(r.roundNumber)
        ? Math.max(1, Math.round(r.roundNumber))
        : 1,
    roundPhase: phase,
    countdownSec:
      typeof r.countdownSec === 'number' && Number.isFinite(r.countdownSec)
        ? Math.max(0, Math.round(r.countdownSec))
        : 0,
    targetScore:
      typeof r.targetScore === 'number' && Number.isFinite(r.targetScore)
        ? r.targetScore
        : TARGET_SCORE,
    roundDurationSec:
      typeof r.roundDurationSec === 'number' && Number.isFinite(r.roundDurationSec)
        ? r.roundDurationSec
        : ROUND_DURATION_SEC,
    remainingSec:
      typeof r.remainingSec === 'number' && Number.isFinite(r.remainingSec)
        ? Math.max(0, Math.round(r.remainingSec))
        : ROUND_DURATION_SEC,
    roundSeed:
      typeof r.roundSeed === 'number' && Number.isFinite(r.roundSeed)
        ? Math.max(1, Math.floor(r.roundSeed))
        : 1,
    readyCount:
      typeof r.readyCount === 'number' && Number.isFinite(r.readyCount)
        ? Math.max(0, Math.round(r.readyCount))
        : readyPlayerIds.length,
    totalCount:
      typeof r.totalCount === 'number' && Number.isFinite(r.totalCount)
        ? Math.max(0, Math.round(r.totalCount))
        : 0,
    readyPlayerIds,
    lastRoundSummary: r.lastRoundSummary ?? null,
  };
}

const PEER_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
  ],
};

function generateRoomCode(): string {
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += ROOM_CODE_CHARS[Math.floor(Math.random() * ROOM_CODE_CHARS.length)];
  }
  return code;
}

function sanitizeName(raw: unknown): string {
  if (typeof raw !== 'string') return 'Joueur';
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .trim()
    .slice(0, 16);
  return cleaned.length > 0 ? cleaned : 'Joueur';
}

function sanitizeRoomCode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 8);
}

function clampFinite(val: unknown, min: number, max: number, fallback = 0): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, val));
}

function createInitialSnapshot(
  id: string,
  name: string,
  skin: string,
  maxPain = MAX_PLAYER_PAIN,
  team: TeamId | null = null,
): RemotePlayerSnapshot {
  return {
    id,
    name,
    skin: normalizeSkinId(skin),
    spawnSlot: 0,
    team,
    x: 0,
    y: 0,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    yaw: 0,
    pitch: -0.04,
    crouching: false,
    sprinting: false,
    grounded: true,
    activeSlot: 1,
    heldKind: 'knife',
    aiming: false,
    drivingCar: false,
    drivingDrone: false,
    ridingSheep: false,
    pain: 0,
    maxPain,
    eliminated: false,
    score: 0,
    kills: 0,
    deaths: 0,
    headshots: 0,
  };
}

interface HostCarState {
  mode: 'hidden' | 'ground' | 'held' | 'driving';
  ownerId: string | null;
  x: number;
  y: number;
  z: number;
  yaw: number;
  speed: number;
  fuseRemaining: number;
}

function createDefaultHostCarState(): HostCarState {
  return {
    mode: 'hidden',
    ownerId: null,
    x: 0,
    y: 0,
    z: 0,
    yaw: 0,
    speed: 0,
    fuseRemaining: 0,
  };
}

function createDefaultHostSheepState(): [SheepSlotState, SheepSlotState] {
  return [
    { slot: 0, mode: 'hidden', ownerId: null, x: 0, y: 0, z: 0, yaw: 0 },
    { slot: 1, mode: 'hidden', ownerId: null, x: 0, y: 0, z: 0, yaw: 0 },
  ];
}

export class MultiplayerClient {
  private ws: WebSocket | null = null;
  private peer: Peer | null = null;
  private peerMode: 'none' | 'host' | 'guest' = 'none';
  private guestConn: DataConnection | null = null;
  private hostRoomCode = '';
  private hostSelfId = '';
  private hostLeaderId = '';
  private hostLobbyStatus: LobbyStatus = 'waiting';
  private hostConfig: RoomConfig = createDefaultRoomConfig('ffa');
  private hostPlayers = new Map<string, RemotePlayerSnapshot>();
  private hostConnections = new Map<string, DataConnection>();
  private hostRespawnTimers = new Map<string, number>();
  private hostEliminatedAt = new Map<string, number>();
  private hostMatch: MultiplayerMatchState = createDefaultMatchState();
  private hostCarState: HostCarState = createDefaultHostCarState();
  private hostSheepState: [SheepSlotState, SheepSlotState] = createDefaultHostSheepState();
  private hostHadMultiplayerMatch = false;
  private hostReadyPlayerIds = new Set<string>();
  private hostLoadingTimeout: number | null = null;
  private hostCountdownInterval: number | null = null;
  private hostLoadingResetScores = true;
  private hostChatMessages: LobbyChatMessage[] = [];
  private hostChatStrikes = new Map<string, number>();
  private hostBannedPlayerIds = new Set<string>();
  private hostPendingSuggestion: RoomConfigSuggestion | null = null;
  private hostLastSuggestChatAt = new Map<string, number>();
  private hostTimerInterval: number | null = null;
  private hostPhaseTimeout: number | null = null;
  private hostPendingElimTimer: number | null = null;
  private hostPendingElimInfo: {
    killerId: string;
    victimId: string;
    weaponKind: string;
    isHeadshot: boolean;
  } | null = null;
  private peerConnectTimeout: number | null = null;
  private transportMode: TransportMode = 'unknown';
  private transportProbePromise: Promise<TransportMode> | null = null;

  private callbacks: MultiplayerCallbacks;
  private disposed = false;
  private reconnectTimer: number | null = null;
  private pendingAction:
    | { type: 'create'; name: string; skin: string; config?: RoomConfig }
    | { type: 'join'; code: string; name: string; skin: string }
    | {
        type: 'matchmaking';
        mode: QueueMode;
        name: string;
        skin: string;
      }
    | null = null;

  public state: MultiplayerRoomState = {
    connected: false,
    connecting: false,
    roomCode: null,
    selfId: null,
    hostId: null,
    maxPlayers: MAX_ROOM_PLAYERS,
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

  private playerName = 'Joueur';
  private playerSkin = DEFAULT_SKIN_ID;

  constructor(callbacks: MultiplayerCallbacks) {
    this.callbacks = callbacks;
  }

  public setCallbacks(next: Partial<MultiplayerCallbacks>): void {
    this.callbacks = { ...this.callbacks, ...next };
  }

  public setPlayerName(name: string): void {
    const clean = sanitizeName(name);
    this.playerName = clean;
    if (this.state.roomCode) {
      this.send({ type: 'player:rename', name: clean });
    }
  }

  public setPlayerSkin(skin: string): void {
    const clean = normalizeSkinId(skin);
    this.playerSkin = clean;
    if (this.state.roomCode) {
      this.send({ type: 'player:skin', skin: clean });
    }
  }

  public createRoom(name: string, skin?: string, initialConfig?: Partial<RoomConfig>): void {
    this.playerName = sanitizeName(name);
    if (skin !== undefined) this.playerSkin = normalizeSkinId(skin);
    const config = initialConfig
      ? normalizeRoomConfig(initialConfig, createDefaultRoomConfig('2v2'))
      : createDefaultRoomConfig('2v2');
    this.pendingAction = {
      type: 'create',
      name: this.playerName,
      skin: this.playerSkin,
      config,
    };
    this.state = {
      ...this.state,
      isMatchmaking: false,
      matchmaking: createDefaultMatchmakingState(),
      error: null,
    };
    void this.connectAndDispatch();
  }

  public joinRoom(code: string, name: string, skin?: string): void {
    const cleanCode = sanitizeRoomCode(code);
    if (!cleanCode) {
      this.state = { ...this.state, error: 'Entrez un code de salon valide.' };
      this.callbacks.onStateChange({ ...this.state });
      return;
    }
    this.playerName = sanitizeName(name);
    if (skin !== undefined) this.playerSkin = normalizeSkinId(skin);
    this.pendingAction = {
      type: 'join',
      code: cleanCode,
      name: this.playerName,
      skin: this.playerSkin,
    };
    this.state = {
      ...this.state,
      matchmaking: createDefaultMatchmakingState(),
      error: null,
    };
    void this.connectAndDispatch();
  }

  public joinMatchmaking(
    mode: QueueMode,
    name: string,
    skin?: string,
  ): void {
    this.playerName = sanitizeName(name);
    if (skin !== undefined) this.playerSkin = normalizeSkinId(skin);
    this.pendingAction = {
      type: 'matchmaking',
      mode,
      name: this.playerName,
      skin: this.playerSkin,
    };
    const mm: MatchmakingState = {
      searching: true,
      mode,
      foundCount: 1,
      requiredCount: getMaxPlayersForQueue(mode),
      error: null,
    };
    this.state = { ...this.state, matchmaking: mm, error: null };
    this.callbacks.onMatchmakingStatus?.(mm);
    this.callbacks.onStateChange({ ...this.state });
    void this.connectAndDispatch();
  }

  public leaveMatchmaking(): void {
    if (this.pendingAction?.type === 'matchmaking') {
      this.pendingAction = null;
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.send({ type: 'matchmaking:leave' });
    }
    const mm = createDefaultMatchmakingState();
    this.state = { ...this.state, connecting: false, matchmaking: mm };
    this.callbacks.onMatchmakingStatus?.(mm);
    this.callbacks.onStateChange({ ...this.state });
  }

  public updateRoomConfig(config: Partial<RoomConfig>): void {
    if (!this.state.roomCode) return;
    const merged = normalizeRoomConfig(config, this.state.config);
    this.send({ type: 'room:update_config', config: merged });
  }

  public transferHost(targetPlayerId: string): void {
    if (!this.state.roomCode || !targetPlayerId) return;
    this.send({ type: 'room:transfer_host', targetPlayerId });
  }

  public kickPlayer(targetPlayerId: string): void {
    if (!this.state.roomCode || !targetPlayerId) return;
    this.send({ type: 'room:kick', targetPlayerId });
  }

  public suggestRoomConfig(config: Partial<RoomConfig>): void {
    if (!this.state.roomCode) return;
    const merged = normalizeRoomConfig(config, this.state.config);
    this.send({ type: 'room:suggest_config', config: merged });
  }

  public resolveSuggestion(suggestionId: string, accept: boolean): void {
    if (!this.state.roomCode) return;
    this.send({ type: 'room:resolve_suggestion', suggestionId, accept });
  }

  public returnToLobby(): void {
    if (!this.state.roomCode) return;
    this.send({ type: 'room:return_to_lobby' });
  }

  public sendPlayerReady(): void {
    if (!this.state.roomCode) return;
    this.send({ type: 'player:ready' });
  }

  public sendChatMessage(text: string): void {
    if (!this.state.roomCode) return;
    const cleaned = text.trim().slice(0, 220);
    if (!cleaned) return;
    this.send({ type: 'chat:send', text: cleaned });
  }

  public clearBannedNotice(): void {
    if (!this.state.bannedNotice) return;
    this.state = { ...this.state, bannedNotice: null };
    this.callbacks.onStateChange({ ...this.state });
  }

  public switchTeam(team: TeamId): void {
    if (!this.state.roomCode) return;
    this.send({ type: 'player:team', team });
  }

  public startLobbyMatch(): void {
    if (!this.state.roomCode) return;
    this.send({ type: 'room:start_match' });
  }

  public startPartyMatchmaking(): void {
    if (!this.state.roomCode) return;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.state = { ...this.state, error: null };
      this.send({ type: 'room:start_matchmaking' });
      return;
    }
    this.state = {
      ...this.state,
      error:
        'Le matchmaking public requiert le serveur temps réel actif. Cliquez sur « Lancer entre amis » ou choisissez le Mode Custom.',
    };
    this.callbacks.onStateChange({ ...this.state });
  }

  public cancelPartyMatchmaking(): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.state.roomCode) {
      this.send({ type: 'room:cancel_matchmaking' });
    }
    const mm = createDefaultMatchmakingState();
    this.state = { ...this.state, matchmaking: mm };
    this.callbacks.onMatchmakingStatus?.(mm);
    this.callbacks.onStateChange({ ...this.state });
  }

  public leaveRoom(): void {
    this.pendingAction = null;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.send({ type: 'room:leave' });
    }
    this.cleanupPeer();
    const mm = createDefaultMatchmakingState();
    this.state = {
      ...this.state,
      connected: this.ws?.readyState === WebSocket.OPEN,
      connecting: false,
      roomCode: null,
      selfId: null,
      hostId: null,
      maxPlayers: MAX_ROOM_PLAYERS,
      lobbyStatus: 'waiting',
      isMatchmaking: false,
      config: createDefaultRoomConfig('ffa'),
      matchmaking: mm,
      players: [],
      match: createDefaultMatchState(),
      chatMessages: [],
      pendingSuggestion: null,
      error: null,
    };
    this.syncUrlRoomParam(null);
    this.callbacks.onRosterSync([], null);
    this.callbacks.onStateChange({ ...this.state });
  }

  private syncUrlRoomParam(code: string | null): void {
    if (typeof window === 'undefined') return;
    try {
      const url = new URL(window.location.href);
      if (code) {
        url.searchParams.set('room', code);
      } else {
        url.searchParams.delete('room');
      }
      window.history.replaceState(null, '', url.toString());
    } catch {
      // Ignore in restricted environments
    }
  }

  private getConfiguredWsUrl(): string | null {
    const raw = import.meta.env.VITE_MULTIPLAYER_WS_URL;
    if (typeof raw === 'string' && raw.trim().length > 0) {
      return raw.trim();
    }
    return null;
  }

  private async detectTransportMode(): Promise<TransportMode> {
    if (this.transportMode !== 'unknown') return this.transportMode;
    if (this.transportProbePromise) return this.transportProbePromise;

    this.transportProbePromise = (async () => {
      if (this.getConfiguredWsUrl()) {
        this.transportMode = 'ws';
        return 'ws';
      }

      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), 1800);
      try {
        const res = await fetch('/api/health', {
          cache: 'no-store',
          signal: controller.signal,
        });
        const contentType = res.headers.get('content-type') ?? '';
        if (res.ok && contentType.includes('application/json')) {
          const data = (await res.json()) as { ok?: boolean };
          if (data?.ok === true) {
            this.transportMode = 'ws';
            return 'ws';
          }
        }
      } catch {
        // Static hosting (e.g. Vercel / GitHub Pages) has no Express/WS server
      } finally {
        clearTimeout(timeoutId);
        this.transportProbePromise = null;
      }

      this.transportMode = 'webrtc';
      return 'webrtc';
    })();

    return this.transportProbePromise;
  }

  private async connectAndDispatch(): Promise<void> {
    if (this.disposed) return;

    this.state = { ...this.state, connecting: true, error: null };
    this.callbacks.onStateChange({ ...this.state });

    const mode = await this.detectTransportMode();
    if (this.disposed) return;

    if (mode === 'ws') {
      this.connectWebSocket();
    } else {
      this.connectWebRtc();
    }
  }

  private connectWebSocket(): void {
    if (this.disposed) return;

    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.flushPendingAction();
      return;
    }
    if (this.ws && this.ws.readyState === WebSocket.CONNECTING) {
      this.callbacks.onStateChange({ ...this.state, connecting: true });
      return;
    }

    const customWs = this.getConfiguredWsUrl();
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = customWs ?? `${proto}//${window.location.host}/ws`;

    const ws = new WebSocket(wsUrl);
    this.ws = ws;

    ws.onopen = () => {
      if (this.disposed || this.ws !== ws) {
        ws.close();
        return;
      }
      this.state = { ...this.state, connected: true, connecting: false, error: null };
      this.callbacks.onStateChange({ ...this.state });
      this.flushPendingAction();
    };

    ws.onmessage = (event) => {
      if (this.disposed) return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(event.data)) as Record<string, unknown>;
      } catch {
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;
      this.handleMessage(msg);
    };

    ws.onclose = () => {
      if (this.ws === ws) {
        this.ws = null;
      }
      if (this.disposed) return;
      const activeRoom = this.state.roomCode;
      this.state = { ...this.state, connected: false, connecting: false };
      this.callbacks.onStateChange({ ...this.state });

      if (activeRoom && !this.pendingAction) {
        this.pendingAction = {
          type: 'join',
          code: activeRoom,
          name: this.playerName,
          skin: this.playerSkin,
        };
      }
      if (this.pendingAction && this.reconnectTimer === null) {
        this.reconnectTimer = window.setTimeout(() => {
          this.reconnectTimer = null;
          void this.connectAndDispatch();
        }, 1600);
      }
    };

    ws.onerror = () => {
      // Handled by onclose
    };
  }

  private clearHostMatchTimers(): void {
    if (this.hostTimerInterval !== null) {
      clearInterval(this.hostTimerInterval);
      this.hostTimerInterval = null;
    }
    if (this.hostPhaseTimeout !== null) {
      clearTimeout(this.hostPhaseTimeout);
      this.hostPhaseTimeout = null;
    }
    if (this.hostLoadingTimeout !== null) {
      clearTimeout(this.hostLoadingTimeout);
      this.hostLoadingTimeout = null;
    }
    if (this.hostCountdownInterval !== null) {
      clearInterval(this.hostCountdownInterval);
      this.hostCountdownInterval = null;
    }
    if (this.hostPendingElimTimer !== null) {
      clearTimeout(this.hostPendingElimTimer);
      this.hostPendingElimTimer = null;
    }
    this.hostPendingElimInfo = null;
  }

  private cleanupPeer(): void {
    if (this.peerConnectTimeout !== null) {
      clearTimeout(this.peerConnectTimeout);
      this.peerConnectTimeout = null;
    }
    this.clearHostMatchTimers();
    for (const timer of this.hostRespawnTimers.values()) {
      clearTimeout(timer);
    }
    this.hostRespawnTimers.clear();
    this.hostEliminatedAt.clear();
    this.hostReadyPlayerIds.clear();
    this.hostChatMessages = [];
    this.hostChatStrikes.clear();
    this.hostBannedPlayerIds.clear();
    this.hostPendingSuggestion = null;
    this.hostLastSuggestChatAt.clear();

    if (this.guestConn) {
      try {
        this.guestConn.close();
      } catch {
        // Ignore
      }
      this.guestConn = null;
    }
    for (const conn of this.hostConnections.values()) {
      try {
        conn.close();
      } catch {
        // Ignore
      }
    }
    this.hostConnections.clear();
    this.hostPlayers.clear();
    this.hostRoomCode = '';
    this.hostSelfId = '';
    this.hostLeaderId = '';
    this.hostMatch = createDefaultMatchState();
    this.hostCarState = createDefaultHostCarState();
    this.hostSheepState = createDefaultHostSheepState();
    this.hostHadMultiplayerMatch = false;
    this.peerMode = 'none';

    if (this.peer) {
      try {
        this.peer.destroy();
      } catch {
        // Ignore
      }
      this.peer = null;
    }
  }

  private connectWebRtc(): void {
    const act = this.pendingAction;
    if (!act) {
      this.state = { ...this.state, connecting: false };
      this.callbacks.onStateChange({ ...this.state });
      return;
    }
    this.pendingAction = null;
    this.cleanupPeer();

    if (act.type === 'matchmaking') {
      const mm: MatchmakingState = {
        searching: false,
        mode: null,
        foundCount: 0,
        requiredCount: 0,
        error:
          'Le matchmaking en ligne requiert le serveur temps réel actif. Créez ou rejoignez un salon en mode Multijoueur.',
      };
      this.state = { ...this.state, connecting: false, matchmaking: mm };
      this.callbacks.onMatchmakingStatus?.(mm);
      this.callbacks.onStateChange({ ...this.state });
      return;
    }

    if (act.type === 'create') {
      this.startPeerHost(act.name, act.skin, 0, act.config);
    } else {
      this.startPeerGuest(act.code, act.name, act.skin);
    }
  }

  private startPeerHost(
    name: string,
    skin: string,
    attempt: number,
    initialConfig?: RoomConfig,
  ): void {
    if (this.disposed) return;
    if (attempt >= 5) {
      this.state = {
        ...this.state,
        connected: false,
        connecting: false,
        error: 'Impossible de créer le salon WebRTC. Réessayez.',
      };
      this.callbacks.onStateChange({ ...this.state });
      return;
    }

    const code = generateRoomCode();
    const hostPeerId = `${PEER_PREFIX}${code}`;
    const peer = new Peer(hostPeerId, {
      debug: 0,
      config: PEER_CONFIG,
    });
    this.peer = peer;
    this.peerMode = 'host';

    this.peerConnectTimeout = window.setTimeout(() => {
      if (this.peer !== peer || peer.open) return;
      this.cleanupPeer();
      this.state = {
        ...this.state,
        connected: false,
        connecting: false,
        error: 'Délai dépassé pour le serveur de signalisation P2P.',
      };
      this.callbacks.onStateChange({ ...this.state });
    }, 10000);

    peer.on('open', (id) => {
      if (this.disposed || this.peer !== peer) return;
      if (this.peerConnectTimeout !== null) {
        clearTimeout(this.peerConnectTimeout);
        this.peerConnectTimeout = null;
      }

      this.hostRoomCode = code;
      this.hostSelfId = id;
      this.hostLeaderId = id;
      this.hostLobbyStatus = 'waiting';
      this.hostConfig = initialConfig
        ? normalizeRoomConfig(initialConfig, createDefaultRoomConfig('2v2'))
        : createDefaultRoomConfig('2v2');
      this.hostMatch = {
        ...createDefaultMatchState(),
        roundDurationSec: this.hostConfig.roundDurationSec,
        remainingSec: this.hostConfig.roundDurationSec,
        roundSeed: Math.max(1, Math.floor(Math.random() * 2147483646)),
      };
      this.hostCarState = createDefaultHostCarState();
      this.hostSheepState = createDefaultHostSheepState();
      this.hostHadMultiplayerMatch = false;
      this.hostChatMessages = [];
      this.hostChatStrikes.clear();
      this.hostBannedPlayerIds.clear();
      this.hostPendingSuggestion = null;
      const selfPlayer = createInitialSnapshot(id, name, skin, this.hostConfig.maxPain, null);
      this.hostPlayers.set(id, selfPlayer);
      this.syncHostTeams();
      this.assignHostSpawnSlots();

      this.state = { ...this.state, connected: true, connecting: false, error: null };
      this.handleMessage({
        type: 'room:state',
        code,
        selfId: id,
        hostId: id,
        maxPlayers: this.hostConfig.maxPlayers,
        lobbyStatus: this.hostLobbyStatus,
        config: this.hostConfig,
        match: { ...this.hostMatch },
        carState: { ...this.hostCarState },
        sheepState: this.hostSheepState.map((s) => ({ ...s })),
        chatMessages: this.hostChatMessages,
        pendingSuggestion: this.hostPendingSuggestion,
        players: Array.from(this.hostPlayers.values()).map((p) => ({ ...p })),
      });
    });

    peer.on('connection', (conn) => {
      if (this.disposed || this.peer !== peer) {
        conn.close();
        return;
      }
      this.attachHostGuestConnection(conn);
    });

    peer.on('error', (err) => {
      if (this.disposed || this.peer !== peer) return;
      if (err.type === 'unavailable-id' && !this.hostRoomCode) {
        this.cleanupPeer();
        this.startPeerHost(name, skin, attempt + 1);
        return;
      }
      if (!this.hostRoomCode) {
        this.cleanupPeer();
        this.state = {
          ...this.state,
          connected: false,
          connecting: false,
          error: 'Connexion WebRTC indisponible sur ce réseau.',
        };
        this.callbacks.onStateChange({ ...this.state });
      }
    });
  }

  private attachHostGuestConnection(conn: DataConnection): void {
    const guestId = conn.peer;

    conn.on('data', (raw) => {
      if (this.disposed || this.peerMode !== 'host') return;
      let msg: Record<string, unknown>;
      try {
        msg =
          typeof raw === 'string'
            ? (JSON.parse(raw) as Record<string, unknown>)
            : (raw as Record<string, unknown>);
      } catch {
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;
      this.handleHostIncomingMessage(guestId, conn, msg);
    });

    const handleDisconnect = () => {
      this.removeHostGuest(guestId);
    };
    conn.on('close', handleDisconnect);
    conn.on('error', handleDisconnect);
  }

  private sendToPeerConn(conn: DataConnection, payload: unknown): void {
    if (!conn.open) return;
    try {
      conn.send(JSON.stringify(payload));
    } catch {
      // Ignore transient send errors
    }
  }

  private broadcastHost(payload: Record<string, unknown>, exceptId?: string): void {
    if (exceptId !== this.hostSelfId) {
      this.handleMessage(payload);
    }
    const encoded = JSON.stringify(payload);
    for (const [id, conn] of this.hostConnections.entries()) {
      if (exceptId && id === exceptId) continue;
      if (conn.open) {
        try {
          conn.send(encoded);
        } catch {
          // Ignore
        }
      }
    }
  }

  private syncHostTeams(): void {
    if (!isTeamMode(this.hostConfig)) {
      for (const p of this.hostPlayers.values()) {
        p.team = null;
      }
      return;
    }
    const format = resolveRoomTeamFormat(this.hostConfig);
    const teamCap =
      format === 'symmetric'
        ? Math.max(1, Math.floor(this.hostConfig.maxPlayers / 2))
        : Math.max(1, this.hostConfig.maxPlayers);
    let blueCount = 0;
    let redCount = 0;
    const unassigned: RemotePlayerSnapshot[] = [];
    for (const p of this.hostPlayers.values()) {
      if (p.team === 'blue' && blueCount < teamCap) {
        blueCount++;
      } else if (p.team === 'red' && redCount < teamCap) {
        redCount++;
      } else {
        p.team = null;
        unassigned.push(p);
      }
    }
    for (const p of unassigned) {
      if (blueCount <= redCount && blueCount < teamCap) {
        p.team = 'blue';
        blueCount++;
      } else {
        p.team = 'red';
        redCount++;
      }
    }
  }

  private assignHostSpawnSlots(): void {
    const list = Array.from(this.hostPlayers.values());
    const count = list.length;
    if (count === 0) return;
    const offset = (this.hostMatch.roundNumber - 1) % count;
    for (let i = 0; i < count; i++) {
      list[i].spawnSlot = (i + offset) % count;
    }
  }

  private startHostTimer(): void {
    if (this.hostTimerInterval !== null) {
      clearInterval(this.hostTimerInterval);
      this.hostTimerInterval = null;
    }
    if (this.hostLobbyStatus !== 'in_game' || this.hostPlayers.size < 2) return;
    this.hostTimerInterval = window.setInterval(() => {
      if (
        this.disposed ||
        this.peerMode !== 'host' ||
        this.hostLobbyStatus !== 'in_game' ||
        this.hostMatch.roundPhase !== 'playing' ||
        this.hostPlayers.size < 2
      ) {
        this.clearHostMatchTimers();
        return;
      }
      if (this.hostPendingElimTimer !== null) return;
      this.hostMatch.remainingSec = Math.max(0, this.hostMatch.remainingSec - 1);
      this.broadcastHost({
        type: 'match:timer',
        remainingSec: this.hostMatch.remainingSec,
      });
      if (this.hostMatch.remainingSec <= 0) {
        this.endHostRoundByTimeout();
      }
    }, 1000);
  }

  private serializeHostMatchState(): MultiplayerMatchState {
    return {
      ...this.hostMatch,
      readyCount: this.hostReadyPlayerIds.size,
      totalCount: this.hostPlayers.size,
      readyPlayerIds: Array.from(this.hostReadyPlayerIds),
    };
  }

  private appendHostSystemChat(text: string): void {
    const msg: LobbyChatMessage = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      senderId: 'system',
      senderName: 'Système',
      text,
      timestamp: Date.now(),
      system: true,
    };
    this.hostChatMessages = [...this.hostChatMessages.slice(-79), msg];
    this.broadcastHost({
      type: 'chat:message',
      message: msg,
      chatMessages: this.hostChatMessages,
    });
  }

  private beginHostLoadingBarrier(resetScores: boolean): void {
    this.clearHostMatchTimers();
    this.syncHostTeams();
    this.assignHostSpawnSlots();
    for (const timer of this.hostRespawnTimers.values()) {
      clearTimeout(timer);
    }
    this.hostRespawnTimers.clear();
    this.hostEliminatedAt.clear();

    const roundSeed = Math.max(1, Math.floor(Math.random() * 2147483646));
    this.hostConfig = {
      ...this.hostConfig,
      activeItems: resolveHostActiveItems(this.hostConfig, roundSeed),
    };
    this.hostLoadingResetScores = resetScores;
    this.hostReadyPlayerIds.clear();

    for (const p of this.hostPlayers.values()) {
      p.pain = 0;
      p.maxPain = this.hostConfig.maxPain;
      p.eliminated = false;
      p.drivingCar = false;
      p.drivingDrone = false;
      p.ridingSheep = false;
      if (resetScores) {
        p.score = 0;
        p.kills = 0;
        p.deaths = 0;
        p.headshots = 0;
      }
    }

    this.hostCarState = createDefaultHostCarState();
    this.hostSheepState = createDefaultHostSheepState();
    this.hostMatch = {
      ...this.hostMatch,
      roundPhase: 'loading',
      countdownSec: 0,
      roundDurationSec: this.hostConfig.roundDurationSec,
      remainingSec: this.hostConfig.roundDurationSec,
      roundSeed,
      lastRoundSummary: null,
    };

    this.broadcastHost({
      type: 'round:loading',
      lobbyStatus: this.hostLobbyStatus,
      config: this.hostConfig,
      maxPlayers: this.hostConfig.maxPlayers,
      match: this.serializeHostMatchState(),
      players: Array.from(this.hostPlayers.values()).map((p) => ({ ...p })),
    });

    this.hostLoadingTimeout = window.setTimeout(() => {
      this.hostLoadingTimeout = null;
      if (
        this.disposed ||
        this.peerMode !== 'host' ||
        this.hostLobbyStatus !== 'in_game' ||
        this.hostMatch.roundPhase !== 'loading'
      ) {
        return;
      }
      this.startHostCountdownPhase(this.hostLoadingResetScores, false);
    }, LOADING_BARRIER_TIMEOUT_MS);
  }

  private tryAdvanceHostLoadingBarrier(): void {
    if (this.hostLobbyStatus !== 'in_game' || this.hostMatch.roundPhase !== 'loading') return;
    const allReady =
      this.hostPlayers.size > 0 &&
      Array.from(this.hostPlayers.keys()).every((id) => this.hostReadyPlayerIds.has(id));
    if (allReady) {
      if (this.hostLoadingTimeout !== null) {
        clearTimeout(this.hostLoadingTimeout);
        this.hostLoadingTimeout = null;
      }
      this.startHostCountdownPhase(this.hostLoadingResetScores, false);
      return;
    }
    this.broadcastHost({
      type: 'round:loading_progress',
      match: this.serializeHostMatchState(),
    });
  }

  private startHostCountdownPhase(
    resetScores: boolean,
    rerollSeed = true,
  ): void {
    this.clearHostMatchTimers();
    this.syncHostTeams();
    this.assignHostSpawnSlots();
    for (const timer of this.hostRespawnTimers.values()) {
      clearTimeout(timer);
    }
    this.hostRespawnTimers.clear();
    this.hostEliminatedAt.clear();

    const roundSeed =
      rerollSeed || !this.hostMatch.roundSeed
        ? Math.max(1, Math.floor(Math.random() * 2147483646))
        : this.hostMatch.roundSeed;
    if (rerollSeed) {
      this.hostConfig = {
        ...this.hostConfig,
        activeItems: resolveHostActiveItems(this.hostConfig, roundSeed),
      };
    }

    for (const p of this.hostPlayers.values()) {
      p.pain = 0;
      p.maxPain = this.hostConfig.maxPain;
      p.eliminated = false;
      p.drivingCar = false;
      p.drivingDrone = false;
      p.ridingSheep = false;
      if (resetScores) {
        p.score = 0;
        p.kills = 0;
        p.deaths = 0;
        p.headshots = 0;
      }
    }

    this.hostCarState = createDefaultHostCarState();
    this.hostSheepState = createDefaultHostSheepState();
    this.hostMatch = {
      ...this.hostMatch,
      roundPhase: 'countdown',
      countdownSec: COUNTDOWN_DURATION_SEC,
      roundDurationSec: this.hostConfig.roundDurationSec,
      remainingSec: this.hostConfig.roundDurationSec,
      roundSeed,
      lastRoundSummary: null,
    };

    this.broadcastHost({
      type: 'round:countdown',
      countdownSec: this.hostMatch.countdownSec,
      config: this.hostConfig,
      maxPlayers: this.hostConfig.maxPlayers,
      match: this.serializeHostMatchState(),
      players: Array.from(this.hostPlayers.values()).map((p) => ({ ...p })),
    });

    this.hostCountdownInterval = window.setInterval(() => {
      if (
        this.disposed ||
        this.peerMode !== 'host' ||
        this.hostLobbyStatus !== 'in_game' ||
        this.hostMatch.roundPhase !== 'countdown'
      ) {
        if (this.hostCountdownInterval !== null) {
          clearInterval(this.hostCountdownInterval);
          this.hostCountdownInterval = null;
        }
        return;
      }
      this.hostMatch.countdownSec = Math.max(0, this.hostMatch.countdownSec - 1);
      if (this.hostMatch.countdownSec <= 0) {
        if (this.hostCountdownInterval !== null) {
          clearInterval(this.hostCountdownInterval);
          this.hostCountdownInterval = null;
        }
        this.startHostRound(resetScores, true, false);
        return;
      }
      this.broadcastHost({
        type: 'round:countdown',
        countdownSec: this.hostMatch.countdownSec,
        config: this.hostConfig,
        maxPlayers: this.hostConfig.maxPlayers,
        match: this.serializeHostMatchState(),
      });
    }, 1000);
  }

  private returnHostToWaitingLobby(reasonText?: string): void {
    this.clearHostMatchTimers();
    for (const timer of this.hostRespawnTimers.values()) {
      clearTimeout(timer);
    }
    this.hostRespawnTimers.clear();
    this.hostEliminatedAt.clear();
    this.hostReadyPlayerIds.clear();
    this.hostLobbyStatus = 'waiting';
    this.hostHadMultiplayerMatch = false;
    this.hostCarState = createDefaultHostCarState();
    this.hostSheepState = createDefaultHostSheepState();
    for (const p of this.hostPlayers.values()) {
      p.pain = 0;
      p.maxPain = this.hostConfig.maxPain;
      p.eliminated = false;
      p.drivingCar = false;
      p.drivingDrone = false;
      p.ridingSheep = false;
      p.score = 0;
      p.kills = 0;
      p.deaths = 0;
      p.headshots = 0;
    }
    this.syncHostTeams();
    this.assignHostSpawnSlots();
    this.hostMatch = {
      ...this.hostMatch,
      roundNumber: 1,
      roundPhase: 'playing',
      countdownSec: 0,
      roundDurationSec: this.hostConfig.roundDurationSec,
      remainingSec: this.hostConfig.roundDurationSec,
      lastRoundSummary: null,
    };
    this.broadcastHost({
      type: 'room:returned_to_lobby',
      hostId: this.hostLeaderId,
      lobbyStatus: this.hostLobbyStatus,
      config: this.hostConfig,
      maxPlayers: this.hostConfig.maxPlayers,
      match: this.serializeHostMatchState(),
      players: Array.from(this.hostPlayers.values()).map((p) => ({ ...p })),
    });
    if (reasonText) {
      this.appendHostSystemChat(reasonText);
    }
  }

  private startHostRound(
    resetScores: boolean,
    playWhistle: boolean,
    rerollSeed = true,
  ): void {
    this.clearHostMatchTimers();
    this.syncHostTeams();
    this.assignHostSpawnSlots();
    for (const timer of this.hostRespawnTimers.values()) {
      clearTimeout(timer);
    }
    this.hostRespawnTimers.clear();
    this.hostEliminatedAt.clear();

    const roundSeed =
      rerollSeed || !this.hostMatch.roundSeed
        ? Math.max(1, Math.floor(Math.random() * 2147483646))
        : this.hostMatch.roundSeed;
    if (rerollSeed) {
      this.hostConfig = {
        ...this.hostConfig,
        activeItems: resolveHostActiveItems(this.hostConfig, roundSeed),
      };
    }

    for (const p of this.hostPlayers.values()) {
      p.pain = 0;
      p.maxPain = this.hostConfig.maxPain;
      p.eliminated = false;
      p.drivingCar = false;
      p.drivingDrone = false;
      p.ridingSheep = false;
      if (resetScores) {
        p.score = 0;
        p.kills = 0;
        p.deaths = 0;
        p.headshots = 0;
      }
    }

    this.hostCarState = createDefaultHostCarState();
    this.hostSheepState = createDefaultHostSheepState();
    this.hostMatch = {
      ...this.hostMatch,
      roundPhase: 'playing',
      countdownSec: 0,
      roundDurationSec: this.hostConfig.roundDurationSec,
      remainingSec: this.hostConfig.roundDurationSec,
      roundSeed,
      lastRoundSummary: null,
    };

    this.broadcastHost({
      type: 'round:start',
      playWhistle,
      config: this.hostConfig,
      maxPlayers: this.hostConfig.maxPlayers,
      match: this.serializeHostMatchState(),
      players: Array.from(this.hostPlayers.values()).map((p) => ({ ...p })),
    });

    this.startHostTimer();
  }

  private scheduleHostRoundElimination(
    killer: RemotePlayerSnapshot,
    victim: RemotePlayerSnapshot,
    weaponKind: string,
    isHeadshot: boolean,
  ): void {
    if (this.hostPendingElimTimer !== null) return;
    this.hostPendingElimInfo = {
      killerId: killer.id,
      victimId: victim.id,
      weaponKind,
      isHeadshot,
    };
    this.hostPendingElimTimer = window.setTimeout(() => {
      const info = this.hostPendingElimInfo;
      this.hostPendingElimTimer = null;
      this.hostPendingElimInfo = null;
      if (
        this.disposed ||
        this.peerMode !== 'host' ||
        this.hostLobbyStatus !== 'in_game' ||
        this.hostMatch.roundPhase !== 'playing' ||
        !info
      ) {
        return;
      }

      const allPlayers = Array.from(this.hostPlayers.values());
      const eliminatedPlayers = allPlayers.filter((p) => p.eliminated);
      const alivePlayers = allPlayers.filter((p) => !p.eliminated);

      if (isTeamMode(this.hostConfig)) {
        const blueAlive = alivePlayers.some((p) => p.team === 'blue');
        const redAlive = alivePlayers.some((p) => p.team === 'red');
        if (!blueAlive && !redAlive) {
          this.endHostRoundByDraw(info.weaponKind);
          return;
        }
        if (blueAlive && redAlive) {
          return;
        }
        const winnerTeam: TeamId = blueAlive ? 'blue' : 'red';
        const resolvedVictim = this.hostPlayers.get(info.victimId) ?? eliminatedPlayers[0];
        const resolvedKiller = this.hostPlayers.get(info.killerId) ?? alivePlayers[0] ?? resolvedVictim;
        if (!resolvedVictim || !resolvedKiller) return;
        this.endHostRoundByElimination(
          resolvedKiller,
          resolvedVictim,
          info.weaponKind,
          info.isHeadshot,
          winnerTeam,
        );
        return;
      }

      if (alivePlayers.length === 0) {
        this.endHostRoundByDraw(info.weaponKind);
        return;
      }
      if (alivePlayers.length > 1) {
        return;
      }

      const resolvedVictim = this.hostPlayers.get(info.victimId) ?? eliminatedPlayers[0];
      const resolvedKiller = this.hostPlayers.get(info.killerId) ?? alivePlayers[0] ?? resolvedVictim;
      if (!resolvedVictim || !resolvedKiller) return;
      this.endHostRoundByElimination(
        resolvedKiller,
        resolvedVictim,
        info.weaponKind,
        info.isHeadshot,
        null,
      );
    }, ELIM_RESOLUTION_WINDOW_MS);
  }

  private endHostRoundByDraw(weaponKind: string | null): void {
    this.clearHostMatchTimers();
    for (const timer of this.hostRespawnTimers.values()) {
      clearTimeout(timer);
    }
    this.hostRespawnTimers.clear();

    const summary: RoundEndSummary = {
      roundNumber: this.hostMatch.roundNumber,
      reason: 'draw',
      killerId: null,
      killerName: null,
      victimId: null,
      victimName: null,
      weaponKind,
      isHeadshot: false,
      winnerTeam: null,
      matchWinnerId: null,
      matchWinnerName: null,
      matchWinnerTeam: null,
      replayDurationMs: 0,
      scoreboardDurationMs: SCOREBOARD_DURATION_MS,
    };

    this.hostMatch = {
      ...this.hostMatch,
      roundPhase: 'scoreboard',
      lastRoundSummary: summary,
    };

    this.broadcastHost({
      type: 'round:ended',
      summary,
      match: { ...this.hostMatch },
      players: Array.from(this.hostPlayers.values()).map((p) => ({ ...p })),
    });

    this.hostPhaseTimeout = window.setTimeout(() => {
      this.hostPhaseTimeout = null;
      if (this.disposed || this.peerMode !== 'host' || this.hostPlayers.size === 0) return;
      this.hostMatch.roundNumber += 1;
      this.startHostCountdownPhase(false, true);
    }, SCOREBOARD_DURATION_MS);
  }

  private endHostRoundByElimination(
    killer: RemotePlayerSnapshot,
    victim: RemotePlayerSnapshot,
    weaponKind: string,
    isHeadshot: boolean,
    winnerTeam: TeamId | null,
  ): void {
    this.clearHostMatchTimers();
    for (const timer of this.hostRespawnTimers.values()) {
      clearTimeout(timer);
    }
    this.hostRespawnTimers.clear();

    let isMatchWin = false;
    let matchWinnerId: string | null = null;
    let matchWinnerName: string | null = null;
    let matchWinnerTeam: TeamId | null = null;

    if (winnerTeam) {
      let teamBestScore = 0;
      let teamLeader: RemotePlayerSnapshot | null = null;
      for (const p of this.hostPlayers.values()) {
        if (p.team === winnerTeam) {
          p.score += 1;
          if (p.score > teamBestScore) {
            teamBestScore = p.score;
            teamLeader = p;
          }
        }
      }
      if (teamBestScore >= TARGET_SCORE) {
        isMatchWin = true;
        matchWinnerId = teamLeader?.id ?? null;
        matchWinnerName = winnerTeam === 'blue' ? 'Équipe Bleue' : 'Équipe Rouge';
        matchWinnerTeam = winnerTeam;
      }
    } else {
      const scoredKiller = killer.id !== victim.id && !killer.eliminated;
      if (scoredKiller) {
        killer.score += 1;
      } else {
        const survivor = Array.from(this.hostPlayers.values()).find((p) => !p.eliminated);
        if (survivor) survivor.score += 1;
      }
      const topScorer = Array.from(this.hostPlayers.values()).find((p) => p.score >= TARGET_SCORE) ?? null;
      if (topScorer) {
        isMatchWin = true;
        matchWinnerId = topScorer.id;
        matchWinnerName = topScorer.name;
      }
    }

    const scoreboardDurationMs = isMatchWin ? MATCH_END_DURATION_MS : SCOREBOARD_DURATION_MS;
    const summary: RoundEndSummary = {
      roundNumber: this.hostMatch.roundNumber,
      reason: 'elimination',
      killerId: killer.id,
      killerName: killer.name,
      victimId: victim.id,
      victimName: victim.name,
      weaponKind,
      isHeadshot,
      winnerTeam,
      matchWinnerId,
      matchWinnerName,
      matchWinnerTeam,
      replayDurationMs: REPLAY_DURATION_MS,
      scoreboardDurationMs,
    };

    this.hostMatch = {
      ...this.hostMatch,
      roundPhase: 'replay',
      lastRoundSummary: summary,
    };

    this.broadcastHost({
      type: 'round:ended',
      summary,
      match: { ...this.hostMatch },
      players: Array.from(this.hostPlayers.values()).map((p) => ({ ...p })),
    });

    this.hostPhaseTimeout = window.setTimeout(() => {
      this.hostPhaseTimeout = null;
      if (this.disposed || this.peerMode !== 'host' || this.hostPlayers.size === 0) return;

      this.hostMatch = {
        ...this.hostMatch,
        roundPhase: isMatchWin ? 'match_end' : 'scoreboard',
      };
      this.broadcastHost({
        type: 'round:scoreboard',
        match: this.serializeHostMatchState(),
        players: Array.from(this.hostPlayers.values()).map((p) => ({ ...p })),
      });

      this.hostPhaseTimeout = window.setTimeout(() => {
        this.hostPhaseTimeout = null;
        if (this.disposed || this.peerMode !== 'host' || this.hostPlayers.size === 0) return;
        if (isMatchWin) {
          this.returnHostToWaitingLobby(
            matchWinnerName
              ? `Partie terminée ! Victoire de ${matchWinnerName}. Retour au salon.`
              : 'Partie terminée ! Retour au salon.',
          );
        } else {
          this.hostMatch.roundNumber += 1;
          this.startHostCountdownPhase(false, true);
        }
      }, scoreboardDurationMs);
    }, REPLAY_DURATION_MS);
  }

  private endHostRoundByTimeout(): void {
    this.clearHostMatchTimers();
    for (const timer of this.hostRespawnTimers.values()) {
      clearTimeout(timer);
    }
    this.hostRespawnTimers.clear();

    const summary: RoundEndSummary = {
      roundNumber: this.hostMatch.roundNumber,
      reason: 'timeout',
      killerId: null,
      killerName: null,
      victimId: null,
      victimName: null,
      weaponKind: null,
      isHeadshot: false,
      winnerTeam: null,
      matchWinnerId: null,
      matchWinnerName: null,
      matchWinnerTeam: null,
      replayDurationMs: 0,
      scoreboardDurationMs: SCOREBOARD_DURATION_MS,
    };

    this.hostMatch = {
      ...this.hostMatch,
      roundPhase: 'scoreboard',
      lastRoundSummary: summary,
    };

    this.broadcastHost({
      type: 'round:ended',
      summary,
      match: { ...this.hostMatch },
      players: Array.from(this.hostPlayers.values()).map((p) => ({ ...p })),
    });

    this.hostPhaseTimeout = window.setTimeout(() => {
      this.hostPhaseTimeout = null;
      if (this.disposed || this.peerMode !== 'host' || this.hostPlayers.size === 0) return;
      this.hostMatch.roundNumber += 1;
      this.startHostCountdownPhase(false, true);
    }, SCOREBOARD_DURATION_MS);
  }

  private removeHostGuest(guestId: string): void {
    const timer = this.hostRespawnTimers.get(guestId);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.hostRespawnTimers.delete(guestId);
    }
    this.hostConnections.delete(guestId);
    const leavingPlayer = this.hostPlayers.get(guestId);
    this.hostPlayers.delete(guestId);
    this.hostReadyPlayerIds.delete(guestId);

    this.assignHostSpawnSlots();
    if (this.hostCarState.ownerId === guestId) {
      this.hostCarState = createDefaultHostCarState();
      this.broadcastHost({
        type: 'car:event',
        event: 'hide',
        playerId: guestId,
        ownerId: null,
        x: 0,
        y: 0,
        z: 0,
        yaw: 0,
        speed: 0,
        fuseRemaining: 0,
      });
    }
    for (const s of this.hostSheepState) {
      if (s.ownerId === guestId) {
        s.mode = 'ground';
        s.ownerId = null;
        s.x = leavingPlayer?.x ?? s.x;
        s.y = leavingPlayer?.y ?? s.y;
        s.z = leavingPlayer?.z ?? s.z;
        s.yaw = leavingPlayer?.yaw ?? s.yaw;
        this.broadcastHost({
          type: 'sheep:event',
          event: 'dismount',
          playerId: guestId,
          slot: s.slot,
          x: s.x,
          y: s.y,
          z: s.z,
          yaw: s.yaw,
        });
      }
    }
    if (this.hostLeaderId === guestId) {
      this.hostLeaderId = this.hostSelfId;
    }
    if (this.hostPlayers.size < 2 && this.hostLobbyStatus === 'in_game') {
      this.clearHostMatchTimers();
      this.hostEliminatedAt.clear();
      this.hostHadMultiplayerMatch = false;
      this.hostMatch = {
        ...this.hostMatch,
        roundPhase: 'playing',
        countdownSec: 0,
        roundDurationSec: this.hostConfig.roundDurationSec,
        remainingSec: this.hostConfig.roundDurationSec,
        lastRoundSummary: null,
      };
      for (const p of this.hostPlayers.values()) {
        p.pain = 0;
        p.eliminated = false;
        p.drivingCar = false;
        p.drivingDrone = false;
        p.ridingSheep = false;
      }
    }

    this.broadcastHost({
      type: 'player:left',
      playerId: guestId,
      hostId: this.hostLeaderId,
      maxPlayers: this.hostConfig.maxPlayers,
      lobbyStatus: this.hostLobbyStatus,
      config: this.hostConfig,
      match: this.serializeHostMatchState(),
      players: Array.from(this.hostPlayers.values()).map((p) => ({ ...p })),
    });

    if (this.hostLobbyStatus === 'in_game' && this.hostMatch.roundPhase === 'loading') {
      this.tryAdvanceHostLoadingBarrier();
    }
  }

  private handleHostIncomingMessage(
    senderId: string,
    senderConn: DataConnection | null,
    msg: Record<string, unknown>,
  ): void {
    if (msg.type === 'room:join') {
      if (!senderConn) return;
      if (this.hostBannedPlayerIds.has(senderId)) {
        this.sendToPeerConn(senderConn, {
          type: 'room:error',
          message: 'Vous êtes banni de ce salon.',
        });
        return;
      }
      if (this.hostPlayers.size >= this.hostConfig.maxPlayers && !this.hostPlayers.has(senderId)) {
        this.sendToPeerConn(senderConn, {
          type: 'room:error',
          message: `Ce salon est complet (${this.hostConfig.maxPlayers}/${this.hostConfig.maxPlayers} joueurs).`,
        });
        window.setTimeout(() => {
          try {
            senderConn.close();
          } catch {
            // Ignore
          }
        }, 120);
        return;
      }

      const name = sanitizeName(msg.name);
      const skin = normalizeSkinId(typeof msg.skin === 'string' ? msg.skin : undefined);
      let player = this.hostPlayers.get(senderId);
      if (!player) {
        player = createInitialSnapshot(senderId, name, skin, this.hostConfig.maxPain, null);
        this.hostPlayers.set(senderId, player);
      } else {
        player.name = name;
        player.skin = skin;
        player.maxPain = this.hostConfig.maxPain;
      }
      this.hostConnections.set(senderId, senderConn);
      this.syncHostTeams();
      this.assignHostSpawnSlots();

      this.sendToPeerConn(senderConn, {
        type: 'room:state',
        code: this.hostRoomCode,
        selfId: senderId,
        hostId: this.hostLeaderId,
        maxPlayers: this.hostConfig.maxPlayers,
        lobbyStatus: this.hostLobbyStatus,
        config: this.hostConfig,
        match: this.serializeHostMatchState(),
        carState: { ...this.hostCarState },
        sheepState: this.hostSheepState.map((s) => ({ ...s })),
        chatMessages: this.hostChatMessages,
        pendingSuggestion: this.hostPendingSuggestion,
        players: Array.from(this.hostPlayers.values()).map((p) => ({ ...p })),
      });

      this.broadcastHost(
        {
          type: 'player:joined',
          hostId: this.hostLeaderId,
          maxPlayers: this.hostConfig.maxPlayers,
          lobbyStatus: this.hostLobbyStatus,
          config: this.hostConfig,
          match: this.serializeHostMatchState(),
          player: { ...player },
          players: Array.from(this.hostPlayers.values()).map((p) => ({ ...p })),
        },
        senderId,
      );

      if (this.hostLobbyStatus === 'in_game') {
        if (
          this.hostPlayers.size >= 2 &&
          !this.hostHadMultiplayerMatch &&
          this.hostMatch.roundPhase === 'playing'
        ) {
          this.hostHadMultiplayerMatch = true;
          this.hostMatch.roundNumber = 1;
          this.beginHostLoadingBarrier(true);
        } else if (
          this.hostPlayers.size >= 2 &&
          this.hostMatch.roundPhase === 'playing' &&
          this.hostTimerInterval === null
        ) {
          this.startHostTimer();
        }
      }
      return;
    }

    if (msg.type === 'room:leave') {
      if (senderId !== this.hostSelfId) {
        this.removeHostGuest(senderId);
        if (senderConn) {
          this.sendToPeerConn(senderConn, { type: 'room:left' });
          try {
            senderConn.close();
          } catch {
            // Ignore
          }
        }
      }
      return;
    }

    const sender = this.hostPlayers.get(senderId);
    if (!sender) return;

    if (msg.type === 'room:update_config') {
      if (senderId !== this.hostLeaderId || this.hostLobbyStatus !== 'waiting') return;
      this.hostConfig = normalizeRoomConfig(msg.config, this.hostConfig);
      this.hostMatch = {
        ...this.hostMatch,
        roundDurationSec: this.hostConfig.roundDurationSec,
        remainingSec: this.hostConfig.roundDurationSec,
      };
      for (const p of this.hostPlayers.values()) {
        p.maxPain = this.hostConfig.maxPain;
        p.pain = 0;
      }
      this.syncHostTeams();
      this.assignHostSpawnSlots();
      this.broadcastHost({
        type: 'room:config_updated',
        config: this.hostConfig,
        maxPlayers: this.hostConfig.maxPlayers,
        lobbyStatus: this.hostLobbyStatus,
        match: this.serializeHostMatchState(),
        players: Array.from(this.hostPlayers.values()).map((p) => ({ ...p })),
      });
      return;
    }

    if (msg.type === 'room:transfer_host') {
      if (senderId !== this.hostLeaderId) return;
      const targetId = typeof msg.targetPlayerId === 'string' ? msg.targetPlayerId : '';
      const target = this.hostPlayers.get(targetId);
      if (!target || target.id === senderId) return;
      this.hostLeaderId = target.id;
      this.broadcastHost({
        type: 'room:host_transferred',
        hostId: this.hostLeaderId,
        players: Array.from(this.hostPlayers.values()).map((p) => ({ ...p })),
      });
      this.appendHostSystemChat(`${target.name} est maintenant l'hôte du salon.`);
      return;
    }

    if (msg.type === 'room:kick') {
      if (senderId !== this.hostLeaderId) return;
      const targetId = typeof msg.targetPlayerId === 'string' ? msg.targetPlayerId : '';
      const target = this.hostPlayers.get(targetId);
      if (!target || target.id === senderId || target.id === this.hostSelfId) return;
      const targetConn = this.hostConnections.get(targetId);
      const targetName = target.name;
      if (this.hostPendingSuggestion?.proposerId === targetId) {
        this.hostPendingSuggestion = null;
        this.broadcastHost({
          type: 'room:suggestion_updated',
          pendingSuggestion: null,
        });
      }
      if (targetConn) {
        this.sendToPeerConn(targetConn, {
          type: 'room:kicked',
          reason: "Vous avez été expulsé du salon par l'hôte.",
        });
      }
      this.removeHostGuest(targetId);
      this.appendHostSystemChat(`${targetName} a été expulsé du salon par l'hôte.`);
      return;
    }

    if (msg.type === 'room:suggest_config') {
      if (senderId === this.hostLeaderId || this.hostLobbyStatus !== 'waiting') return;
      const suggestedConfig = normalizeRoomConfig(msg.config, this.hostConfig);
      const now = Date.now();
      const lastChatAt = this.hostLastSuggestChatAt.get(sender.id) ?? 0;
      const suggestion: RoomConfigSuggestion = {
        id: `${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        proposerId: sender.id,
        proposerName: sender.name,
        config: suggestedConfig,
        createdAt: now,
      };
      this.hostPendingSuggestion = suggestion;
      this.broadcastHost({
        type: 'room:suggestion_updated',
        pendingSuggestion: suggestion,
      });
      if (now - lastChatAt > 12000) {
        this.hostLastSuggestChatAt.set(sender.id, now);
        this.appendHostSystemChat(`${sender.name} propose une modification des règles du salon.`);
      }
      return;
    }

    if (msg.type === 'room:resolve_suggestion') {
      if (senderId !== this.hostLeaderId || this.hostLobbyStatus !== 'waiting' || !this.hostPendingSuggestion) {
        return;
      }
      const accept = Boolean(msg.accept);
      const suggestionId = typeof msg.suggestionId === 'string' ? msg.suggestionId : '';
      if (suggestionId && suggestionId !== this.hostPendingSuggestion.id) return;
      const resolved = this.hostPendingSuggestion;
      this.hostPendingSuggestion = null;
      if (accept) {
        this.hostConfig = normalizeRoomConfig(resolved.config, this.hostConfig);
        this.hostMatch = {
          ...this.hostMatch,
          roundDurationSec: this.hostConfig.roundDurationSec,
          remainingSec: this.hostConfig.roundDurationSec,
        };
        for (const p of this.hostPlayers.values()) {
          p.maxPain = this.hostConfig.maxPain;
          p.pain = 0;
        }
        this.syncHostTeams();
        this.assignHostSpawnSlots();
        this.broadcastHost({
          type: 'room:config_updated',
          config: this.hostConfig,
          maxPlayers: this.hostConfig.maxPlayers,
          lobbyStatus: this.hostLobbyStatus,
          match: this.serializeHostMatchState(),
          players: Array.from(this.hostPlayers.values()).map((p) => ({ ...p })),
        });
        this.appendHostSystemChat(`Règles proposées par ${resolved.proposerName} acceptées.`);
      } else {
        this.appendHostSystemChat(`Proposition de ${resolved.proposerName} refusée.`);
      }
      this.broadcastHost({
        type: 'room:suggestion_updated',
        pendingSuggestion: null,
      });
      return;
    }

    if (msg.type === 'room:return_to_lobby') {
      this.returnHostToWaitingLobby(`${sender.name} a ramené le groupe dans le salon.`);
      return;
    }

    if (msg.type === 'player:team') {
      if (this.hostLobbyStatus !== 'waiting' || !isTeamMode(this.hostConfig)) return;
      const requested = msg.team === 'blue' || msg.team === 'red' ? msg.team : null;
      if (!requested) return;
      const format = resolveRoomTeamFormat(this.hostConfig);
      const teamCap =
        format === 'symmetric'
          ? Math.max(1, Math.floor(this.hostConfig.maxPlayers / 2))
          : Math.max(1, this.hostConfig.maxPlayers);
      const inTarget = Array.from(this.hostPlayers.values()).filter(
        (p) => p.team === requested && p.id !== sender.id,
      ).length;
      if (inTarget >= teamCap) return;
      sender.team = requested;
      this.broadcastHost({
        type: 'room:config_updated',
        config: this.hostConfig,
        maxPlayers: this.hostConfig.maxPlayers,
        lobbyStatus: this.hostLobbyStatus,
        match: this.serializeHostMatchState(),
        players: Array.from(this.hostPlayers.values()).map((p) => ({ ...p })),
      });
      return;
    }

    if (msg.type === 'room:start_match') {
      if (senderId !== this.hostLeaderId) return;
      this.hostPendingSuggestion = null;
      this.hostLobbyStatus = 'in_game';
      this.hostHadMultiplayerMatch = this.hostPlayers.size >= 2;
      this.hostMatch.roundNumber = 1;
      const seed = Math.max(1, Math.floor(Math.random() * 2147483646));
      this.hostMatch.roundSeed = seed;
      this.hostConfig = {
        ...this.hostConfig,
        activeItems: resolveHostActiveItems(this.hostConfig, seed),
      };
      this.syncHostTeams();
      this.broadcastHost({
        type: 'room:started',
        lobbyStatus: this.hostLobbyStatus,
        config: this.hostConfig,
        maxPlayers: this.hostConfig.maxPlayers,
        match: this.serializeHostMatchState(),
        players: Array.from(this.hostPlayers.values()).map((p) => ({ ...p })),
      });
      this.beginHostLoadingBarrier(true);
      return;
    }

    if (msg.type === 'player:ready') {
      if (this.hostLobbyStatus !== 'in_game' || this.hostMatch.roundPhase !== 'loading') return;
      this.hostReadyPlayerIds.add(sender.id);
      this.tryAdvanceHostLoadingBarrier();
      return;
    }

    if (msg.type === 'chat:send') {
      const rawText =
        typeof msg.text === 'string'
          ? msg.text.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 220)
          : '';
      if (!rawText) return;
      const check = checkProfanity(rawText);
      if (check.flagged) {
        const nextStrikes = (this.hostChatStrikes.get(sender.id) ?? 0) + 1;
        this.hostChatStrikes.set(sender.id, nextStrikes);
        if (nextStrikes >= CHAT_BAN_STRIKE_LIMIT && sender.id !== this.hostSelfId) {
          this.hostBannedPlayerIds.add(sender.id);
          if (senderConn) {
            this.sendToPeerConn(senderConn, {
              type: 'chat:moderation',
              banned: true,
              strikes: nextStrikes,
              limit: CHAT_BAN_STRIKE_LIMIT,
              message: 'Banni du salon pour propos insultants répétés.',
            });
            this.sendToPeerConn(senderConn, {
              type: 'room:kicked',
              reason: 'Vous avez été banni du salon par le filtre anti-insultes.',
            });
          }
          this.appendHostSystemChat(`${sender.name} a été banni du salon (propos insultants).`);
          this.removeHostGuest(sender.id);
          return;
        }
        const noticePayload = {
          type: 'chat:moderation',
          banned: false,
          strikes: nextStrikes,
          limit: CHAT_BAN_STRIKE_LIMIT,
          message: `Message bloqué (insulte détectée) — avertissement ${nextStrikes}/${CHAT_BAN_STRIKE_LIMIT}.`,
        };
        if (senderConn) {
          this.sendToPeerConn(senderConn, noticePayload);
        } else {
          this.handleMessage(noticePayload);
        }
        return;
      }

      const chatMsg: LobbyChatMessage = {
        id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        senderId: sender.id,
        senderName: sender.name,
        text: rawText,
        timestamp: Date.now(),
      };
      this.hostChatMessages = [...this.hostChatMessages.slice(-79), chatMsg];
      this.broadcastHost({
        type: 'chat:message',
        message: chatMsg,
        chatMessages: this.hostChatMessages,
      });
      return;
    }

    if (msg.type === 'player:rename') {
      sender.name = sanitizeName(msg.name);
      this.broadcastHost({
        type: 'player:renamed',
        playerId: sender.id,
        name: sender.name,
        players: Array.from(this.hostPlayers.values()).map((p) => ({ ...p })),
      });
      return;
    }

    if (msg.type === 'player:skin') {
      sender.skin = normalizeSkinId(typeof msg.skin === 'string' ? msg.skin : undefined);
      this.broadcastHost({
        type: 'player:skinned',
        playerId: sender.id,
        skin: sender.skin,
        players: Array.from(this.hostPlayers.values()).map((p) => ({ ...p })),
      });
      return;
    }

    if (msg.type === 'player:state') {
      if (typeof msg.skin === 'string') {
        sender.skin = normalizeSkinId(msg.skin);
      }
      sender.x = clampFinite(msg.x, -80, 80, sender.x);
      sender.y = clampFinite(msg.y, -25, 40, sender.y);
      sender.z = clampFinite(msg.z, -80, 80, sender.z);
      sender.vx = clampFinite(msg.vx, -30, 30, 0);
      sender.vy = clampFinite(msg.vy, -30, 30, 0);
      sender.vz = clampFinite(msg.vz, -30, 30, 0);
      sender.yaw = clampFinite(msg.yaw, -100, 100, sender.yaw);
      sender.pitch = clampFinite(msg.pitch, -1.6, 1.6, sender.pitch);
      sender.crouching = Boolean(msg.crouching);
      sender.sprinting = Boolean(msg.sprinting);
      sender.grounded = msg.grounded !== false;
      sender.activeSlot = msg.activeSlot === 2 ? 2 : 1;
      sender.heldKind = typeof msg.heldKind === 'string' ? msg.heldKind.slice(0, 24) : null;
      sender.aiming = Boolean(msg.aiming);
      sender.drivingCar = Boolean(msg.drivingCar);
      sender.drivingDrone = Boolean(msg.drivingDrone);
      sender.ridingSheep = Boolean(msg.ridingSheep);

      this.broadcastHost(
        {
          type: 'player:state',
          player: { ...sender },
        },
        sender.id,
      );
      return;
    }

    if (msg.type === 'drone:event') {
      const event = typeof msg.event === 'string' ? msg.event.slice(0, 24) : '';
      const x = clampFinite(msg.x, -80, 80, sender.x);
      const y = clampFinite(msg.y, -25, 40, sender.y + 1);
      const z = clampFinite(msg.z, -80, 80, sender.z);
      const yaw = clampFinite(msg.yaw, -100, 100, sender.yaw);
      if (event === 'start' || event === 'state') {
        sender.drivingDrone = true;
      } else if (event === 'detonate' || event === 'expire') {
        sender.drivingDrone = false;
      } else {
        return;
      }
      this.broadcastHost(
        {
          type: 'drone:event',
          event,
          playerId: sender.id,
          x,
          y,
          z,
          yaw,
        },
        sender.id,
      );
      return;
    }

    if (msg.type === 'item:event') {
      const event = typeof msg.event === 'string' ? msg.event.slice(0, 24) : '';
      const itemKey = typeof msg.itemKey === 'string' ? msg.itemKey.slice(0, 48) : '';
      if (!event || !itemKey) return;
      this.broadcastHost(
        {
          type: 'item:event',
          event,
          itemKey,
          playerId: sender.id,
          x: clampFinite(msg.x, -80, 80, 0),
          y: clampFinite(msg.y, -25, 40, 0),
          z: clampFinite(msg.z, -80, 80, 0),
        },
        sender.id,
      );
      return;
    }

    if (msg.type === 'car:event') {
      const event = typeof msg.event === 'string' ? msg.event.slice(0, 24) : '';
      const x = clampFinite(msg.x, -80, 80, 0);
      const y = clampFinite(msg.y, -25, 40, 0);
      const z = clampFinite(msg.z, -80, 80, 0);
      const yaw = clampFinite(msg.yaw, -100, 100, 0);
      const speed = clampFinite(msg.speed, -30, 30, 0);
      const fuseRemaining = clampFinite(msg.fuseRemaining, 0, 10, 0);

      if (event === 'spawn') {
        this.hostCarState = { mode: 'ground', ownerId: null, x, y, z, yaw, speed: 0, fuseRemaining: 0 };
      } else if (event === 'pickup') {
        if (
          (this.hostCarState.mode === 'held' || this.hostCarState.mode === 'driving') &&
          this.hostCarState.ownerId &&
          this.hostCarState.ownerId !== sender.id
        ) {
          return;
        }
        this.hostCarState = { mode: 'held', ownerId: sender.id, x, y, z, yaw, speed: 0, fuseRemaining: 0 };
      } else if (event === 'drop') {
        sender.drivingCar = false;
        this.hostCarState = { mode: 'ground', ownerId: null, x, y, z, yaw, speed: 0, fuseRemaining: 0 };
      } else if (event === 'drive_start') {
        sender.drivingCar = true;
        this.hostCarState = { mode: 'driving', ownerId: sender.id, x, y, z, yaw, speed: 0, fuseRemaining: 5 };
      } else if (event === 'drive_state') {
        if (this.hostCarState.mode !== 'driving' || this.hostCarState.ownerId !== sender.id) return;
        this.hostCarState = { mode: 'driving', ownerId: sender.id, x, y, z, yaw, speed, fuseRemaining };
      } else if (event === 'explode' || event === 'hide') {
        sender.drivingCar = false;
        this.hostCarState = createDefaultHostCarState();
      } else {
        return;
      }

      this.broadcastHost(
        {
          type: 'car:event',
          event,
          playerId: sender.id,
          ownerId: this.hostCarState.ownerId,
          x,
          y,
          z,
          yaw,
          speed,
          fuseRemaining,
        },
        sender.id,
      );
      return;
    }

    if (msg.type === 'sheep:event') {
      const event = typeof msg.event === 'string' ? msg.event.slice(0, 24) : '';
      if (event === 'batch_spawn') {
        if (sender.id !== this.hostLeaderId) return;
        const rawEntries = Array.isArray(msg.entries) ? msg.entries : [];
        const cleanEntries: SheepBatchEntry[] = [];
        this.hostSheepState = createDefaultHostSheepState();
        for (const item of rawEntries.slice(0, 2)) {
          if (!item || typeof item !== 'object') continue;
          const rec = item as Record<string, unknown>;
          const slotIdx: 0 | 1 = Number(rec.slot) === 1 ? 1 : 0;
          const entry: SheepBatchEntry = {
            slot: slotIdx,
            x: clampFinite(rec.x, -80, 80, 0),
            y: clampFinite(rec.y, -25, 40, 0),
            z: clampFinite(rec.z, -80, 80, 0),
            yaw: clampFinite(rec.yaw, -100, 100, 0),
          };
          this.hostSheepState[slotIdx] = {
            mode: 'ground',
            ownerId: null,
            ...entry,
          };
          cleanEntries.push(entry);
        }
        this.broadcastHost(
          {
            type: 'sheep:event',
            event: 'batch_spawn',
            playerId: sender.id,
            entries: cleanEntries,
          },
          sender.id,
        );
        return;
      }
      if (event === 'mount') {
        const slotIdx: 0 | 1 = Number(msg.slot) === 1 ? 1 : 0;
        const slot = this.hostSheepState[slotIdx];
        if (slot.mode === 'ridden' && slot.ownerId && slot.ownerId !== sender.id) return;
        slot.mode = 'ridden';
        slot.ownerId = sender.id;
        sender.ridingSheep = true;
        this.broadcastHost(
          {
            type: 'sheep:event',
            event: 'mount',
            playerId: sender.id,
            slot: slotIdx,
          },
          sender.id,
        );
        return;
      }
      if (event === 'dismount') {
        const slotIdx: 0 | 1 = Number(msg.slot) === 1 ? 1 : 0;
        const slot = this.hostSheepState[slotIdx];
        if (slot.ownerId && slot.ownerId !== sender.id) return;
        const x = clampFinite(msg.x, -80, 80, sender.x);
        const y = clampFinite(msg.y, -25, 40, sender.y);
        const z = clampFinite(msg.z, -80, 80, sender.z);
        const yaw = clampFinite(msg.yaw, -100, 100, sender.yaw);
        slot.mode = 'ground';
        slot.ownerId = null;
        slot.x = x;
        slot.y = y;
        slot.z = z;
        slot.yaw = yaw;
        sender.ridingSheep = false;
        this.broadcastHost(
          {
            type: 'sheep:event',
            event: 'dismount',
            playerId: sender.id,
            slot: slotIdx,
            x,
            y,
            z,
            yaw,
          },
          sender.id,
        );
        return;
      }
      if (event === 'hide_all') {
        if (sender.id !== this.hostLeaderId) return;
        this.hostSheepState = createDefaultHostSheepState();
        for (const p of this.hostPlayers.values()) p.ridingSheep = false;
        this.broadcastHost(
          {
            type: 'sheep:event',
            event: 'hide_all',
            playerId: sender.id,
          },
          sender.id,
        );
        return;
      }
      return;
    }

    if (msg.type === 'player:action') {
      const action = typeof msg.action === 'string' ? msg.action.slice(0, 32) : '';
      if (!action) return;
      const origin =
        Array.isArray(msg.origin) && msg.origin.length === 3
          ? [
              clampFinite(msg.origin[0], -80, 80),
              clampFinite(msg.origin[1], -25, 40),
              clampFinite(msg.origin[2], -80, 80),
            ]
          : [sender.x, sender.y + 1.4, sender.z];
      const dir =
        Array.isArray(msg.dir) && msg.dir.length === 3
          ? [
              clampFinite(msg.dir[0], -1, 1),
              clampFinite(msg.dir[1], -1, 1),
              clampFinite(msg.dir[2], -1, 1),
            ]
          : [0, 0, -1];
      this.broadcastHost(
        {
          type: 'player:action',
          playerId: sender.id,
          action,
          origin,
          dir,
        },
        sender.id,
      );
      return;
    }

    if (msg.type === 'player:hit') {
      if (this.hostLobbyStatus !== 'in_game' || this.hostMatch.roundPhase !== 'playing') return;
      const victimId = typeof msg.victimId === 'string' ? msg.victimId : '';
      const victim = this.hostPlayers.get(victimId);
      const senderElimAt = this.hostEliminatedAt.get(sender.id) ?? 0;
      const senderCanStillTrade =
        !sender.eliminated ||
        (this.hostPendingElimTimer !== null &&
          Date.now() - senderElimAt <= SIMULTANEOUS_ATTACK_GRACE_MS);
      if (!victim || victim.eliminated || victim.drivingCar || victim.drivingDrone || !senderCanStillTrade) return;

      if (
        isTeamMode(this.hostConfig) &&
        sender.id !== victim.id &&
        sender.team &&
        victim.team &&
        sender.team === victim.team
      ) {
        return;
      }

      const hostMaxPain = this.hostConfig.maxPain;
      const damage = Math.round(clampFinite(msg.damage, 1, hostMaxPain, 15));
      const isHeadshot = Boolean(msg.isHeadshot);
      const weaponKind = typeof msg.weaponKind === 'string' ? msg.weaponKind.slice(0, 24) : 'weapon';

      victim.pain = Math.min(hostMaxPain, victim.pain + damage);
      victim.maxPain = hostMaxPain;
      const eliminatedNow = victim.pain >= hostMaxPain;

      if (eliminatedNow) {
        victim.eliminated = true;
        this.hostEliminatedAt.set(victim.id, Date.now());
        victim.drivingCar = false;
        victim.drivingDrone = false;
        victim.ridingSheep = false;
        for (const s of this.hostSheepState) {
          if (s.ownerId === victim.id) {
            s.mode = 'ground';
            s.ownerId = null;
            s.x = victim.x;
            s.y = victim.y;
            s.z = victim.z;
            s.yaw = victim.yaw;
            this.broadcastHost({
              type: 'sheep:event',
              event: 'dismount',
              playerId: victim.id,
              slot: s.slot,
              x: s.x,
              y: s.y,
              z: s.z,
              yaw: s.yaw,
            });
          }
        }
        victim.deaths += 1;
        if (sender.id !== victim.id) {
          sender.kills += 1;
          if (isHeadshot) sender.headshots += 1;
        }
      }

      this.broadcastHost({
        type: 'player:hit',
        attackerId: sender.id,
        attackerName: sender.name,
        victimId: victim.id,
        victimName: victim.name,
        damage,
        isHeadshot,
        weaponKind,
        pain: victim.pain,
        maxPain: hostMaxPain,
        eliminated: eliminatedNow,
        attackerKills: sender.kills,
        attackerHeadshots: sender.headshots,
        victimDeaths: victim.deaths,
      });

      if (eliminatedNow) {
        if (this.hostPlayers.size >= 2) {
          this.scheduleHostRoundElimination(sender, victim, weaponKind, isHeadshot);
        } else {
          this.scheduleHostRespawn(victim);
        }
      }
      return;
    }

    if (msg.type === 'player:self_damage') {
      if (this.hostLobbyStatus !== 'in_game' || this.hostMatch.roundPhase !== 'playing') return;
      if (sender.eliminated) return;
      const hostMaxPain = this.hostConfig.maxPain;
      const damage = Math.round(clampFinite(msg.damage, 1, hostMaxPain, 10));
      const rawKind = typeof msg.weaponKind === 'string' ? msg.weaponKind.slice(0, 24) : 'bomb';
      const weaponKind =
        rawKind === 'minicar' || rawKind === 'fakegrenade' || rawKind === 'drone' ? rawKind : 'bomb';
      sender.pain = Math.min(hostMaxPain, sender.pain + damage);
      sender.maxPain = hostMaxPain;
      const eliminatedNow = sender.pain >= hostMaxPain;

      if (eliminatedNow) {
        sender.eliminated = true;
        this.hostEliminatedAt.set(sender.id, Date.now());
        sender.drivingCar = false;
        sender.ridingSheep = false;
        for (const s of this.hostSheepState) {
          if (s.ownerId === sender.id) {
            s.mode = 'ground';
            s.ownerId = null;
            s.x = sender.x;
            s.y = sender.y;
            s.z = sender.z;
            s.yaw = sender.yaw;
            this.broadcastHost({
              type: 'sheep:event',
              event: 'dismount',
              playerId: sender.id,
              slot: s.slot,
              x: s.x,
              y: s.y,
              z: s.z,
              yaw: s.yaw,
            });
          }
        }
        sender.deaths += 1;
      }

      this.broadcastHost({
        type: 'player:hit',
        attackerId: sender.id,
        attackerName: sender.name,
        victimId: sender.id,
        victimName: sender.name,
        damage,
        isHeadshot: false,
        weaponKind,
        pain: sender.pain,
        maxPain: hostMaxPain,
        eliminated: eliminatedNow,
        attackerKills: sender.kills,
        attackerHeadshots: sender.headshots,
        victimDeaths: sender.deaths,
      });

      if (eliminatedNow) {
        if (this.hostPlayers.size >= 2) {
          this.scheduleHostRoundElimination(sender, sender, weaponKind, false);
        } else {
          this.scheduleHostRespawn(sender);
        }
      }
      return;
    }

    if (msg.type === 'player:heal') {
      if (this.hostLobbyStatus !== 'in_game' || this.hostMatch.roundPhase !== 'playing') return;
      if (sender.eliminated) return;
      const amount = Math.round(clampFinite(msg.amount, 1, this.hostConfig.maxPain, 25));
      sender.pain = Math.max(0, sender.pain - amount);
      this.broadcastHost({
        type: 'player:healed',
        playerId: sender.id,
        pain: sender.pain,
      });
    }
  }

  private scheduleHostRespawn(victim: RemotePlayerSnapshot): void {
    const prev = this.hostRespawnTimers.get(victim.id);
    if (prev !== undefined) clearTimeout(prev);

    const timer = window.setTimeout(() => {
      this.hostRespawnTimers.delete(victim.id);
      if (this.disposed || this.peerMode !== 'host') return;
      const current = this.hostPlayers.get(victim.id);
      if (!current) return;
      current.pain = 0;
      current.eliminated = false;
      this.hostEliminatedAt.delete(current.id);
      current.drivingCar = false;
      this.broadcastHost({
        type: 'player:respawned',
        playerId: current.id,
        pain: 0,
      });
    }, RESPAWN_DELAY_MS);
    this.hostRespawnTimers.set(victim.id, timer);
  }

  private startPeerGuest(code: string, name: string, skin: string): void {
    if (this.disposed) return;

    const peer = new Peer({
      debug: 0,
      config: PEER_CONFIG,
    });
    this.peer = peer;
    this.peerMode = 'guest';

    this.peerConnectTimeout = window.setTimeout(() => {
      if (this.peer !== peer || (this.guestConn && this.guestConn.open && this.state.roomCode)) {
        return;
      }
      this.cleanupPeer();
      this.state = {
        ...this.state,
        connected: false,
        connecting: false,
        error: `Salon "${code}" introuvable ou hôte injoignable.`,
      };
      this.callbacks.onStateChange({ ...this.state });
    }, 10000);

    peer.on('open', () => {
      if (this.disposed || this.peer !== peer) return;
      const conn = peer.connect(`${PEER_PREFIX}${code}`, { reliable: true });
      this.guestConn = conn;

      conn.on('open', () => {
        if (this.disposed || this.guestConn !== conn) return;
        if (this.peerConnectTimeout !== null) {
          clearTimeout(this.peerConnectTimeout);
          this.peerConnectTimeout = null;
        }
        this.state = { ...this.state, connected: true, connecting: false, error: null };
        this.callbacks.onStateChange({ ...this.state });
        this.sendToPeerConn(conn, { type: 'room:join', code, name, skin });
      });

      conn.on('data', (raw) => {
        if (this.disposed || this.guestConn !== conn) return;
        let msg: Record<string, unknown>;
        try {
          msg =
            typeof raw === 'string'
              ? (JSON.parse(raw) as Record<string, unknown>)
              : (raw as Record<string, unknown>);
        } catch {
          return;
        }
        if (!msg || typeof msg.type !== 'string') return;
        this.handleMessage(msg);
      });

      conn.on('close', () => {
        if (this.guestConn !== conn || this.disposed) return;
        const wasInRoom = Boolean(this.state.roomCode);
        this.cleanupPeer();
        this.state = {
          ...this.state,
          connected: false,
          connecting: false,
          roomCode: null,
          selfId: null,
          hostId: null,
          players: [],
          match: createDefaultMatchState(),
          error: wasInRoom
            ? "L'hôte a fermé le salon ou la connexion a été perdue."
            : this.state.error ?? `Salon "${code}" introuvable.`,
        };
        this.syncUrlRoomParam(null);
        this.callbacks.onRosterSync([], null);
        this.callbacks.onStateChange({ ...this.state });
      });

      conn.on('error', () => {
        if (this.guestConn !== conn || this.disposed) return;
        this.cleanupPeer();
        this.state = {
          ...this.state,
          connected: false,
          connecting: false,
          error: `Impossible de rejoindre le salon "${code}".`,
        };
        this.callbacks.onStateChange({ ...this.state });
      });
    });

    peer.on('error', (err) => {
      if (this.disposed || this.peer !== peer) return;
      const errMsg =
        err.type === 'peer-unavailable'
          ? `Salon "${code}" introuvable.`
          : 'Connexion WebRTC indisponible sur ce réseau.';
      this.cleanupPeer();
      this.state = {
        ...this.state,
        connected: false,
        connecting: false,
        error: errMsg,
      };
      this.callbacks.onStateChange({ ...this.state });
    });
  }

  private flushPendingAction(): void {
    if (!this.pendingAction) return;
    const act = this.pendingAction;
    this.pendingAction = null;
    if (act.type === 'create') {
      this.send({ type: 'room:create', name: act.name, skin: act.skin, config: act.config });
    } else if (act.type === 'join') {
      this.send({ type: 'room:join', code: act.code, name: act.name, skin: act.skin });
    } else if (act.type === 'matchmaking') {
      this.send({
        type: 'matchmaking:join',
        mode: act.mode,
        name: act.name,
        skin: act.skin,
      });
    }
  }

  private handleMessage(msg: Record<string, unknown>): void {
    if (msg.type === 'matchmaking:status') {
      const m = msg.mode;
      const parsedMode: QueueMode | null =
        m === '1v1' ||
        m === '2v2' ||
        m === '3v3' ||
        m === 'ffa' ||
        m === '1v1_knife' ||
        m === 'only_sheriff' ||
        m === 'kamikaze_1v1' ||
        m === 'kamikaze_2v2' ||
        m === 'kamikaze_3v3' ||
        m === 'kamikaze_4v4' ||
        m === 'kamikaze_5v5'
          ? m
          : null;
      const mm: MatchmakingState = {
        searching: Boolean(msg.searching),
        mode: parsedMode,
        foundCount: Math.max(0, Math.round(Number(msg.foundCount ?? 0))),
        requiredCount: Math.max(0, Math.round(Number(msg.requiredCount ?? 0))),
        error: typeof msg.error === 'string' ? msg.error : null,
      };
      this.state = {
        ...this.state,
        connecting: false,
        matchmaking: mm,
      };
      this.callbacks.onMatchmakingStatus?.(mm);
      this.callbacks.onStateChange({ ...this.state });
      return;
    }

    if (msg.type === 'matchmaking:matched') {
      const code = String(msg.code ?? '');
      const config = normalizeRoomConfig(msg.config, this.state.config);
      const mm = createDefaultMatchmakingState();
      this.state = {
        ...this.state,
        connecting: false,
        roomCode: code || this.state.roomCode,
        lobbyStatus: 'in_game',
        isMatchmaking: msg.isMatchmaking !== false,
        config,
        maxPlayers: config.maxPlayers,
        matchmaking: mm,
        error: null,
      };
      this.callbacks.onMatchmakingStatus?.(mm);
      this.callbacks.onMatchmakingMatched?.(code, config);
      this.callbacks.onStateChange({ ...this.state });
      return;
    }

    if (msg.type === 'room:error') {
      this.state = {
        ...this.state,
        connecting: false,
        error: typeof msg.message === 'string' ? msg.message : 'Erreur de salon.',
      };
      this.callbacks.onStateChange({ ...this.state });
      return;
    }

    if (msg.type === 'room:left' || msg.type === 'room:kicked') {
      const kickReason =
        msg.type === 'room:kicked'
          ? typeof msg.reason === 'string'
            ? msg.reason
            : 'Vous avez été exclu du salon.'
          : null;
      this.cleanupPeer();
      this.state = {
        ...this.state,
        roomCode: null,
        selfId: null,
        hostId: null,
        maxPlayers: MAX_ROOM_PLAYERS,
        lobbyStatus: 'waiting',
        isMatchmaking: false,
        config: createDefaultRoomConfig('ffa'),
        players: [],
        match: createDefaultMatchState(),
        chatMessages: [],
        pendingSuggestion: null,
        bannedNotice: kickReason ?? this.state.bannedNotice,
        error: kickReason,
      };
      this.syncUrlRoomParam(null);
      this.callbacks.onRosterSync([], null);
      if (kickReason) {
        this.callbacks.onRoomKicked?.(kickReason);
      }
      this.callbacks.onStateChange({ ...this.state });
      return;
    }

    if (msg.type === 'room:state') {
      const code = String(msg.code ?? '');
      const selfId = String(msg.selfId ?? '');
      const hostId = String(msg.hostId ?? '');
      const config = normalizeRoomConfig(msg.config, this.state.config);
      const maxPlayers = Number(msg.maxPlayers ?? config.maxPlayers ?? MAX_ROOM_PLAYERS);
      const lobbyStatus: LobbyStatus = msg.lobbyStatus === 'in_game' ? 'in_game' : 'waiting';
      const isMatchmaking = Boolean(msg.isMatchmaking);
      const players = Array.isArray(msg.players)
        ? (msg.players as RemotePlayerSnapshot[])
        : [];
      const match = normalizeMatchState(msg.match);
      const chatMessages = Array.isArray(msg.chatMessages)
        ? (msg.chatMessages as LobbyChatMessage[])
        : this.state.chatMessages;
      const pendingSuggestion =
        msg.pendingSuggestion && typeof msg.pendingSuggestion === 'object'
          ? (msg.pendingSuggestion as RoomConfigSuggestion)
          : null;
      this.state = {
        ...this.state,
        connecting: false,
        roomCode: code,
        selfId,
        hostId,
        maxPlayers,
        lobbyStatus,
        isMatchmaking,
        config,
        matchmaking: createDefaultMatchmakingState(),
        players,
        match,
        chatMessages,
        pendingSuggestion,
        bannedNotice: null,
        error: null,
      };
      this.syncUrlRoomParam(code);
      this.callbacks.onRosterSync(players, selfId);
      if (msg.carState && typeof msg.carState === 'object') {
        const cs = msg.carState as Partial<HostCarState>;
        if (cs.mode === 'ground') {
          this.callbacks.onCarEvent({
            event: 'spawn',
            playerId: cs.ownerId ?? '',
            ownerId: null,
            x: Number(cs.x ?? 0),
            y: Number(cs.y ?? 0),
            z: Number(cs.z ?? 0),
            yaw: Number(cs.yaw ?? 0),
            speed: 0,
            fuseRemaining: 0,
          });
        } else if (cs.mode === 'held') {
          this.callbacks.onCarEvent({
            event: 'pickup',
            playerId: cs.ownerId ?? '',
            ownerId: cs.ownerId ?? null,
            x: Number(cs.x ?? 0),
            y: Number(cs.y ?? 0),
            z: Number(cs.z ?? 0),
            yaw: Number(cs.yaw ?? 0),
            speed: 0,
            fuseRemaining: 0,
          });
        } else if (cs.mode === 'driving') {
          this.callbacks.onCarEvent({
            event: 'drive_start',
            playerId: cs.ownerId ?? '',
            ownerId: cs.ownerId ?? null,
            x: Number(cs.x ?? 0),
            y: Number(cs.y ?? 0),
            z: Number(cs.z ?? 0),
            yaw: Number(cs.yaw ?? 0),
            speed: Number(cs.speed ?? 0),
            fuseRemaining: Number(cs.fuseRemaining ?? 5),
          });
        }
      }
      if (Array.isArray(msg.sheepState)) {
        this.callbacks.onSheepEvent?.({
          event: 'batch_spawn',
          playerId: '',
          states: msg.sheepState as SheepSlotState[],
        });
      }
      this.callbacks.onStateChange({ ...this.state });
      return;
    }

    if (msg.type === 'room:config_updated') {
      const config = normalizeRoomConfig(msg.config, this.state.config);
      const maxPlayers = Number(msg.maxPlayers ?? config.maxPlayers);
      const lobbyStatus: LobbyStatus =
        msg.lobbyStatus === 'in_game' || msg.lobbyStatus === 'waiting'
          ? msg.lobbyStatus
          : this.state.lobbyStatus;
      const players = Array.isArray(msg.players)
        ? (msg.players as RemotePlayerSnapshot[])
        : this.state.players;
      const match = msg.match ? normalizeMatchState(msg.match) : this.state.match;
      this.state = {
        ...this.state,
        config,
        maxPlayers,
        lobbyStatus,
        players,
        match,
      };
      this.callbacks.onRosterSync(players, this.state.selfId);
      this.callbacks.onRoomConfigUpdated?.(config, players);
      this.callbacks.onStateChange({ ...this.state });
      return;
    }

    if (msg.type === 'room:host_transferred') {
      const hostId = typeof msg.hostId === 'string' ? msg.hostId : this.state.hostId;
      const players = Array.isArray(msg.players)
        ? (msg.players as RemotePlayerSnapshot[])
        : this.state.players;
      this.state = {
        ...this.state,
        hostId,
        players,
      };
      this.callbacks.onStateChange({ ...this.state });
      return;
    }

    if (msg.type === 'room:suggestion_updated') {
      const pendingSuggestion =
        msg.pendingSuggestion && typeof msg.pendingSuggestion === 'object'
          ? (msg.pendingSuggestion as RoomConfigSuggestion)
          : null;
      this.state = {
        ...this.state,
        pendingSuggestion,
      };
      this.callbacks.onStateChange({ ...this.state });
      return;
    }

    if (msg.type === 'room:started') {
      const config = normalizeRoomConfig(msg.config, this.state.config);
      const maxPlayers = Number(msg.maxPlayers ?? config.maxPlayers);
      const players = Array.isArray(msg.players)
        ? (msg.players as RemotePlayerSnapshot[])
        : this.state.players;
      const match = msg.match ? normalizeMatchState(msg.match) : this.state.match;
      this.state = {
        ...this.state,
        lobbyStatus: 'in_game',
        isMatchmaking: Boolean(msg.isMatchmaking),
        config,
        maxPlayers,
        matchmaking: createDefaultMatchmakingState(),
        players,
        match,
        pendingSuggestion: null,
      };
      this.callbacks.onRosterSync(players, this.state.selfId);
      this.callbacks.onRoomStarted?.(config, players, match);
      this.callbacks.onStateChange({ ...this.state });
      return;
    }

    if (msg.type === 'round:loading' || msg.type === 'round:loading_progress') {
      const config = msg.config
        ? normalizeRoomConfig(msg.config, this.state.config)
        : this.state.config;
      const maxPlayers = Number(msg.maxPlayers ?? config.maxPlayers ?? this.state.maxPlayers);
      const players = Array.isArray(msg.players)
        ? (msg.players as RemotePlayerSnapshot[])
        : this.state.players;
      const match = msg.match ? normalizeMatchState(msg.match) : this.state.match;
      this.state = {
        ...this.state,
        lobbyStatus: 'in_game',
        config,
        maxPlayers,
        players,
        match,
      };
      if (msg.type === 'round:loading') {
        this.callbacks.onRosterSync(players, this.state.selfId);
        this.callbacks.onRoomStarted?.(config, players, match);
      }
      this.callbacks.onStateChange({ ...this.state });
      return;
    }

    if (msg.type === 'round:countdown') {
      const config = msg.config
        ? normalizeRoomConfig(msg.config, this.state.config)
        : this.state.config;
      const maxPlayers = Number(msg.maxPlayers ?? config.maxPlayers ?? this.state.maxPlayers);
      const players = Array.isArray(msg.players)
        ? (msg.players as RemotePlayerSnapshot[])
        : this.state.players;
      const match = msg.match
        ? normalizeMatchState(msg.match)
        : {
            ...this.state.match,
            roundPhase: 'countdown' as const,
            countdownSec: Math.max(0, Math.round(Number(msg.countdownSec ?? 5))),
          };
      this.state = {
        ...this.state,
        lobbyStatus: 'in_game',
        config,
        maxPlayers,
        players,
        match,
      };
      if (Array.isArray(msg.players)) {
        this.callbacks.onRosterSync(players, this.state.selfId);
      }
      this.callbacks.onStateChange({ ...this.state });
      return;
    }

    if (msg.type === 'room:returned_to_lobby') {
      const config = msg.config
        ? normalizeRoomConfig(msg.config, this.state.config)
        : this.state.config;
      const maxPlayers = Number(msg.maxPlayers ?? config.maxPlayers ?? this.state.maxPlayers);
      const players = Array.isArray(msg.players)
        ? (msg.players as RemotePlayerSnapshot[])
        : this.state.players;
      const match = msg.match ? normalizeMatchState(msg.match) : createDefaultMatchState();
      this.state = {
        ...this.state,
        hostId: typeof msg.hostId === 'string' ? msg.hostId : this.state.hostId,
        lobbyStatus: 'waiting',
        isMatchmaking: Boolean(msg.isMatchmaking),
        config,
        maxPlayers,
        players,
        match,
        pendingSuggestion: null,
      };
      this.callbacks.onRosterSync(players, this.state.selfId);
      this.callbacks.onRoomReturnedToLobby?.(config, players, match);
      this.callbacks.onStateChange({ ...this.state });
      return;
    }

    if (msg.type === 'chat:message') {
      const message = msg.message as LobbyChatMessage | undefined;
      const chatMessages = Array.isArray(msg.chatMessages)
        ? (msg.chatMessages as LobbyChatMessage[])
        : message
          ? [...this.state.chatMessages.slice(-79), message]
          : this.state.chatMessages;
      this.state = {
        ...this.state,
        chatMessages,
      };
      if (message) {
        this.callbacks.onChatMessage?.(message, chatMessages);
      }
      this.callbacks.onStateChange({ ...this.state });
      return;
    }

    if (msg.type === 'chat:moderation') {
      const notice: ChatModerationNotice = {
        banned: Boolean(msg.banned),
        strikes: Number(msg.strikes ?? 1),
        limit: Number(msg.limit ?? CHAT_BAN_STRIKE_LIMIT),
        message: typeof msg.message === 'string' ? msg.message : 'Message bloqué.',
      };
      this.state = {
        ...this.state,
        bannedNotice: notice.message,
      };
      this.callbacks.onChatModeration?.(notice);
      this.callbacks.onStateChange({ ...this.state });
      return;
    }

    if (msg.type === 'player:joined') {
      const player = msg.player as RemotePlayerSnapshot | undefined;
      if (!player) return;
      const exists = this.state.players.some((p) => p.id === player.id);
      const nextPlayers = Array.isArray(msg.players)
        ? (msg.players as RemotePlayerSnapshot[])
        : exists
          ? this.state.players.map((p) => (p.id === player.id ? player : p))
          : [...this.state.players, player];
      const nextConfig = msg.config
        ? normalizeRoomConfig(msg.config, this.state.config)
        : this.state.config;
      const nextMatch = msg.match ? normalizeMatchState(msg.match) : this.state.match;
      const nextLobbyStatus: LobbyStatus =
        msg.lobbyStatus === 'in_game' || msg.lobbyStatus === 'waiting'
          ? msg.lobbyStatus
          : this.state.lobbyStatus;
      this.state = {
        ...this.state,
        hostId: typeof msg.hostId === 'string' ? msg.hostId : this.state.hostId,
        maxPlayers: Number(msg.maxPlayers ?? nextConfig.maxPlayers ?? this.state.maxPlayers),
        lobbyStatus: nextLobbyStatus,
        config: nextConfig,
        players: nextPlayers,
        match: nextMatch,
      };
      this.callbacks.onRosterSync(nextPlayers, this.state.selfId);
      this.callbacks.onRemoteState(player);
      this.callbacks.onStateChange({ ...this.state });
      return;
    }

    if (msg.type === 'player:left') {
      const playerId = String(msg.playerId ?? '');
      const nextPlayers = Array.isArray(msg.players)
        ? (msg.players as RemotePlayerSnapshot[])
        : this.state.players.filter((p) => p.id !== playerId);
      const nextMatch = msg.match ? normalizeMatchState(msg.match) : this.state.match;
      const nextConfig = msg.config
        ? normalizeRoomConfig(msg.config, this.state.config)
        : this.state.config;
      const nextLobbyStatus: LobbyStatus =
        msg.lobbyStatus === 'in_game' || msg.lobbyStatus === 'waiting'
          ? msg.lobbyStatus
          : this.state.lobbyStatus;
      this.state = {
        ...this.state,
        hostId: typeof msg.hostId === 'string' ? msg.hostId : this.state.hostId,
        maxPlayers: Number(msg.maxPlayers ?? nextConfig.maxPlayers ?? this.state.maxPlayers),
        lobbyStatus: nextLobbyStatus,
        config: nextConfig,
        players: nextPlayers,
        match: nextMatch,
      };
      this.callbacks.onRemoteRemoved(playerId);
      this.callbacks.onStateChange({ ...this.state });
      return;
    }

    if (msg.type === 'player:renamed') {
      const playerId = String(msg.playerId ?? '');
      const name = String(msg.name ?? '');
      const nextPlayers = Array.isArray(msg.players)
        ? (msg.players as RemotePlayerSnapshot[])
        : this.state.players.map((p) => (p.id === playerId ? { ...p, name } : p));
      this.state = {
        ...this.state,
        players: nextPlayers,
      };
      this.callbacks.onRosterSync(nextPlayers, this.state.selfId);
      const found = nextPlayers.find((p) => p.id === playerId);
      if (found && playerId !== this.state.selfId) {
        this.callbacks.onRemoteState(found);
      }
      this.callbacks.onStateChange({ ...this.state });
      return;
    }

    if (msg.type === 'player:skinned') {
      const playerId = String(msg.playerId ?? '');
      const skin = normalizeSkinId(typeof msg.skin === 'string' ? msg.skin : undefined);
      const nextPlayers = Array.isArray(msg.players)
        ? (msg.players as RemotePlayerSnapshot[])
        : this.state.players.map((p) => (p.id === playerId ? { ...p, skin } : p));
      this.state = {
        ...this.state,
        players: nextPlayers,
      };
      this.callbacks.onRosterSync(nextPlayers, this.state.selfId);
      const found = nextPlayers.find((p) => p.id === playerId);
      if (found && playerId !== this.state.selfId) {
        this.callbacks.onRemoteState(found);
      }
      this.callbacks.onStateChange({ ...this.state });
      return;
    }

    if (msg.type === 'player:state') {
      const player = msg.player as RemotePlayerSnapshot | undefined;
      if (!player) return;
      // Preserve authoritative score/kills/deaths/headshots on incremental movement updates (BUG-03)
      this.state = {
        ...this.state,
        players: this.state.players.map((p) =>
          p.id === player.id
            ? {
                ...player,
                score: Math.max(p.score, player.score),
                kills: Math.max(p.kills, player.kills),
                deaths: Math.max(p.deaths, player.deaths),
                headshots: Math.max(p.headshots, player.headshots),
              }
            : p,
        ),
      };
      if (player.id !== this.state.selfId) {
        this.callbacks.onRemoteState(player);
      }
      return;
    }

    if (msg.type === 'drone:event') {
      const event = String(msg.event ?? 'state') as DroneSyncEventType;
      const playerId = String(msg.playerId ?? '');
      const isDriving = event === 'start' || event === 'state';
      this.state = {
        ...this.state,
        players: this.state.players.map((p) =>
          p.id === playerId ? { ...p, drivingDrone: isDriving } : p,
        ),
      };
      const found = this.state.players.find((p) => p.id === playerId);
      if (found && playerId !== this.state.selfId) {
        this.callbacks.onRemoteState(found);
      }
      this.callbacks.onDroneEvent?.({
        event,
        playerId,
        x: Number(msg.x ?? 0),
        y: Number(msg.y ?? 0),
        z: Number(msg.z ?? 0),
        yaw: Number(msg.yaw ?? 0),
      });
      return;
    }

    if (msg.type === 'item:event') {
      this.callbacks.onItemEvent?.({
        event: String(msg.event ?? ''),
        itemKey: String(msg.itemKey ?? ''),
        playerId: String(msg.playerId ?? ''),
        x: Number(msg.x ?? 0),
        y: Number(msg.y ?? 0),
        z: Number(msg.z ?? 0),
      });
      return;
    }

    if (msg.type === 'player:action') {
      this.callbacks.onRemoteAction({
        playerId: String(msg.playerId ?? ''),
        action: String(msg.action ?? ''),
        origin: (msg.origin as [number, number, number]) ?? [0, 1, 0],
        dir: (msg.dir as [number, number, number]) ?? [0, 0, -1],
      });
      return;
    }

    if (msg.type === 'car:event') {
      const event = String(msg.event ?? 'hide') as CarSyncEventType;
      this.callbacks.onCarEvent({
        event,
        playerId: String(msg.playerId ?? ''),
        ownerId: typeof msg.ownerId === 'string' ? msg.ownerId : null,
        x: Number(msg.x ?? 0),
        y: Number(msg.y ?? 0),
        z: Number(msg.z ?? 0),
        yaw: Number(msg.yaw ?? 0),
        speed: Number(msg.speed ?? 0),
        fuseRemaining: Number(msg.fuseRemaining ?? 0),
      });
      return;
    }

    if (msg.type === 'sheep:event') {
      const event = String(msg.event ?? 'hide_all') as SheepSyncEventType;
      this.callbacks.onSheepEvent?.({
        event,
        playerId: String(msg.playerId ?? ''),
        slot: Number(msg.slot) === 1 ? 1 : 0,
        x: typeof msg.x === 'number' ? msg.x : undefined,
        y: typeof msg.y === 'number' ? msg.y : undefined,
        z: typeof msg.z === 'number' ? msg.z : undefined,
        yaw: typeof msg.yaw === 'number' ? msg.yaw : undefined,
        entries: Array.isArray(msg.entries) ? (msg.entries as SheepBatchEntry[]) : undefined,
      });
      return;
    }

    if (msg.type === 'player:hit') {
      const ev = msg as unknown as MultiplayerHitEvent;
      this.state = {
        ...this.state,
        players: this.state.players.map((p) => {
          if (p.id === ev.victimId) {
            return {
              ...p,
              pain: ev.pain,
              eliminated: ev.eliminated,
              deaths: ev.victimDeaths,
            };
          }
          if (p.id === ev.attackerId) {
            return {
              ...p,
              kills: ev.attackerKills,
              headshots: ev.attackerHeadshots,
            };
          }
          return p;
        }),
      };
      const victim = this.state.players.find((p) => p.id === ev.victimId);
      if (victim && victim.id !== this.state.selfId) {
        this.callbacks.onRemoteState(victim);
      }
      this.callbacks.onPlayerHit(ev);
      this.callbacks.onStateChange({ ...this.state });
      return;
    }

    if (msg.type === 'player:respawned') {
      const playerId = String(msg.playerId ?? '');
      const pain = Number(msg.pain ?? 0);
      this.state = {
        ...this.state,
        players: this.state.players.map((p) =>
          p.id === playerId ? { ...p, pain, eliminated: false } : p,
        ),
      };
      const found = this.state.players.find((p) => p.id === playerId);
      if (found && found.id !== this.state.selfId) {
        this.callbacks.onRemoteState(found);
      }
      this.callbacks.onPlayerRespawned(playerId, pain);
      this.callbacks.onStateChange({ ...this.state });
      return;
    }

    if (msg.type === 'player:healed') {
      const playerId = String(msg.playerId ?? '');
      const pain = Math.max(0, Number(msg.pain ?? 0));
      this.state = {
        ...this.state,
        players: this.state.players.map((p) => (p.id === playerId ? { ...p, pain } : p)),
      };
      const found = this.state.players.find((p) => p.id === playerId);
      if (found && found.id !== this.state.selfId) {
        this.callbacks.onRemoteState(found);
      }
      this.callbacks.onPlayerHealed?.(playerId, pain);
      this.callbacks.onStateChange({ ...this.state });
      return;
    }

    if (msg.type === 'match:timer') {
      const remainingSec = Math.max(0, Math.round(Number(msg.remainingSec ?? 0)));
      this.state = {
        ...this.state,
        match: {
          ...this.state.match,
          remainingSec,
        },
      };
      this.callbacks.onMatchTimer(remainingSec);
      this.callbacks.onStateChange({ ...this.state });
      return;
    }

    if (msg.type === 'round:start') {
      const players = Array.isArray(msg.players)
        ? (msg.players as RemotePlayerSnapshot[])
        : this.state.players;
      const match = normalizeMatchState(msg.match);
      const playWhistle = Boolean(msg.playWhistle);
      const nextConfig = msg.config
        ? normalizeRoomConfig(msg.config, this.state.config)
        : this.state.config;
      this.state = {
        ...this.state,
        lobbyStatus: 'in_game',
        config: nextConfig,
        maxPlayers: Number(msg.maxPlayers ?? nextConfig.maxPlayers ?? this.state.maxPlayers),
        players,
        match,
      };
      this.callbacks.onRosterSync(players, this.state.selfId);
      this.callbacks.onRoundStart(players, this.state.selfId, match, playWhistle);
      this.callbacks.onStateChange({ ...this.state });
      return;
    }

    if (msg.type === 'round:ended') {
      const players = Array.isArray(msg.players)
        ? (msg.players as RemotePlayerSnapshot[])
        : this.state.players;
      const match = normalizeMatchState(msg.match);
      const summary = (msg.summary as RoundEndSummary | undefined) ?? match.lastRoundSummary;
      this.state = {
        ...this.state,
        players,
        match,
      };
      if (summary) {
        this.callbacks.onRoundEnded(summary, players, match);
      }
      this.callbacks.onStateChange({ ...this.state });
      return;
    }

    if (msg.type === 'round:scoreboard') {
      const players = Array.isArray(msg.players)
        ? (msg.players as RemotePlayerSnapshot[])
        : this.state.players;
      const match = normalizeMatchState(msg.match);
      this.state = {
        ...this.state,
        players,
        match,
      };
      this.callbacks.onRoundScoreboard(match, players);
      this.callbacks.onStateChange({ ...this.state });
    }
  }

  public sendLocalState(payload: {
    skin: string;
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
    drivingDrone?: boolean;
    ridingSheep: boolean;
  }): void {
    if (!this.state.roomCode) return;
    this.send({ type: 'player:state', ...payload });
  }

  public sendDroneEvent(payload: {
    event: DroneSyncEventType;
    x: number;
    y: number;
    z: number;
    yaw: number;
  }): void {
    if (!this.state.roomCode) return;
    this.send({
      type: 'drone:event',
      event: payload.event,
      x: payload.x,
      y: payload.y,
      z: payload.z,
      yaw: payload.yaw,
    });
  }

  public sendItemEvent(payload: {
    event: 'pickup' | 'consume' | string;
    itemKey: string;
    x?: number;
    y?: number;
    z?: number;
  }): void {
    if (!this.state.roomCode) return;
    this.send({
      type: 'item:event',
      event: payload.event,
      itemKey: payload.itemKey,
      x: payload.x ?? 0,
      y: payload.y ?? 0,
      z: payload.z ?? 0,
    });
  }

  public sendCarEvent(payload: {
    event: CarSyncEventType;
    x?: number;
    y?: number;
    z?: number;
    yaw?: number;
    speed?: number;
    fuseRemaining?: number;
  }): void {
    if (!this.state.roomCode) return;
    this.send({
      type: 'car:event',
      event: payload.event,
      x: payload.x ?? 0,
      y: payload.y ?? 0,
      z: payload.z ?? 0,
      yaw: payload.yaw ?? 0,
      speed: payload.speed ?? 0,
      fuseRemaining: payload.fuseRemaining ?? 0,
    });
  }

  public sendSheepEvent(payload: {
    event: SheepSyncEventType;
    slot?: 0 | 1;
    x?: number;
    y?: number;
    z?: number;
    yaw?: number;
    entries?: SheepBatchEntry[];
  }): void {
    if (!this.state.roomCode) return;
    this.send({
      type: 'sheep:event',
      event: payload.event,
      slot: payload.slot ?? 0,
      x: payload.x ?? 0,
      y: payload.y ?? 0,
      z: payload.z ?? 0,
      yaw: payload.yaw ?? 0,
      entries: payload.entries ?? [],
    });
  }

  public sendAction(
    action: string,
    origin: [number, number, number],
    dir: [number, number, number],
  ): void {
    if (!this.state.roomCode) return;
    this.send({ type: 'player:action', action, origin, dir });
  }

  public sendHit(
    victimId: string,
    damage: number,
    isHeadshot: boolean,
    weaponKind: string,
  ): void {
    if (!this.state.roomCode) return;
    this.send({ type: 'player:hit', victimId, damage, isHeadshot, weaponKind });
  }

  public sendSelfDamage(damage: number, weaponKind = 'bomb'): void {
    if (!this.state.roomCode) return;
    this.send({ type: 'player:self_damage', damage, weaponKind });
  }

  public sendSelfHeal(amount: number): void {
    if (!this.state.roomCode) return;
    this.send({ type: 'player:heal', amount });
  }

  private send(data: Record<string, unknown>): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(data));
      return;
    }
    if (this.peerMode === 'host') {
      this.handleHostIncomingMessage(this.hostSelfId, null, data);
      return;
    }
    if (this.peerMode === 'guest' && this.guestConn) {
      this.sendToPeerConn(this.guestConn, data);
    }
  }

  public dispose(): void {
    this.disposed = true;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.cleanupPeer();
  }
}
