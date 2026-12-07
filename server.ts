import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { WebSocket, WebSocketServer } from 'ws';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const MAX_ROOM_PLAYERS = 10;
const DEFAULT_MAX_PAIN = 200;
const RESPAWN_DELAY_MS = 2000;
const TARGET_SCORE = 5;
const DEFAULT_ROUND_DURATION_SEC = 300;
const REPLAY_DURATION_MS = 4000;
const SCOREBOARD_DURATION_MS = 4600;
const MATCH_END_DURATION_MS = 6500;

const ELIM_RESOLUTION_WINDOW_MS = 280;
const SIMULTANEOUS_ATTACK_GRACE_MS = 350;

type RoundPhase = 'playing' | 'replay' | 'scoreboard' | 'match_end';
type MatchMode = '1v1' | '2v2' | '3v3' | '1v1_knife' | 'ffa' | 'kamikaze';
type KamikazeTeamSize = 1 | 2 | 3 | 4 | 5;
type QueueMode =
  | '1v1'
  | '2v2'
  | '3v3'
  | '1v1_knife'
  | 'kamikaze_1v1'
  | 'kamikaze_2v2'
  | 'kamikaze_3v3'
  | 'kamikaze_4v4'
  | 'kamikaze_5v5';
type TeamId = 'blue' | 'red';
type MapId = 'diningroom' | 'basketball' | 'squidgamemap';
type LobbyStatus = 'waiting' | 'in_game';
type RoomItemId =
  | 'watergun'
  | 'woodgun'
  | 'nerfgun'
  | 'knife'
  | 'bomb'
  | 'dart'
  | 'minicar'
  | 'randomProps';

const ALL_ROOM_ITEMS: RoomItemId[] = [
  'watergun',
  'woodgun',
  'nerfgun',
  'knife',
  'bomb',
  'dart',
  'minicar',
  'randomProps',
];

const ALL_BOMB_VARIANT_IDS: string[] = [
  'classic',
  'smoke',
  'paint',
  'speed',
  'slime',
  'electric',
  'mega',
  'cluster',
  'cryo',
  'vortex',
  'bounce',
  'repulse',
  'fire',
  'flash',
  'toxic',
  'heal',
  'seismic',
  'confetti',
  'sticky',
  'chaos',
];

interface RoomConfig {
  mode: MatchMode;
  kamikazeTeamSize?: KamikazeTeamSize;
  maxPlayers: number;
  roundDurationSec: number;
  maxPain: number;
  mapId: MapId;
  randomItemsMode: boolean;
  allowedItems: RoomItemId[];
  activeItems: RoomItemId[];
  kamikazeBombs?: string[];
}

function getMaxPlayersForMode(
  mode: MatchMode,
  kamikazeTeamSize: KamikazeTeamSize = 5,
): number {
  switch (mode) {
    case '1v1':
    case '1v1_knife':
      return 2;
    case '2v2':
      return 4;
    case '3v3':
      return 6;
    case 'ffa':
      return 6;
    case 'kamikaze':
      return Math.max(2, Math.min(10, kamikazeTeamSize * 2));
  }
}

function getMaxPlayersForQueue(queueMode: QueueMode): number {
  if (queueMode.startsWith('kamikaze_')) {
    const n = Number(queueMode.split('_')[1]?.[0] ?? 5);
    return Math.max(2, Math.min(10, n * 2));
  }
  return getMaxPlayersForMode(queueMode as MatchMode);
}

function resolveModeAndSizeFromQueue(queueMode: QueueMode): {
  mode: MatchMode;
  kamikazeTeamSize?: KamikazeTeamSize;
} {
  if (queueMode.startsWith('kamikaze_')) {
    const n = Math.max(1, Math.min(5, Number(queueMode.split('_')[1]?.[0] ?? 5))) as KamikazeTeamSize;
    return { mode: 'kamikaze', kamikazeTeamSize: n };
  }
  return { mode: queueMode as MatchMode };
}

function isValidQueueMode(raw: unknown): raw is QueueMode {
  return (
    raw === '1v1' ||
    raw === '2v2' ||
    raw === '3v3' ||
    raw === '1v1_knife' ||
    raw === 'kamikaze_1v1' ||
    raw === 'kamikaze_2v2' ||
    raw === 'kamikaze_3v3' ||
    raw === 'kamikaze_4v4' ||
    raw === 'kamikaze_5v5'
  );
}

function createDefaultRoomConfig(
  mode: MatchMode = 'ffa',
  kamikazeTeamSize: KamikazeTeamSize = 5,
): RoomConfig {
  if (mode === '1v1_knife') {
    return {
      mode,
      maxPlayers: 2,
      roundDurationSec: DEFAULT_ROUND_DURATION_SEC,
      maxPain: DEFAULT_MAX_PAIN,
      mapId: 'basketball',
      randomItemsMode: false,
      allowedItems: ['knife'],
      activeItems: ['knife'],
    };
  }
  if (mode === 'kamikaze') {
    const clampedSize = Math.max(1, Math.min(5, kamikazeTeamSize)) as KamikazeTeamSize;
    return {
      mode,
      kamikazeTeamSize: clampedSize,
      maxPlayers: clampedSize * 2,
      roundDurationSec: DEFAULT_ROUND_DURATION_SEC,
      maxPain: DEFAULT_MAX_PAIN,
      mapId: 'squidgamemap',
      randomItemsMode: false,
      allowedItems: ['bomb'],
      activeItems: ['bomb'],
      kamikazeBombs: [...ALL_BOMB_VARIANT_IDS],
    };
  }
  return {
    mode,
    maxPlayers: getMaxPlayersForMode(mode),
    roundDurationSec: DEFAULT_ROUND_DURATION_SEC,
    maxPain: DEFAULT_MAX_PAIN,
    mapId: 'diningroom',
    randomItemsMode: false,
    allowedItems: [...ALL_ROOM_ITEMS],
    activeItems: [...ALL_ROOM_ITEMS],
  };
}

function sanitizeMatchMode(raw: unknown, fallback: MatchMode = 'ffa'): MatchMode {
  if (
    raw === '1v1' ||
    raw === '2v2' ||
    raw === '3v3' ||
    raw === '1v1_knife' ||
    raw === 'ffa' ||
    raw === 'kamikaze'
  ) {
    return raw;
  }
  return fallback;
}

function sanitizeKamikazeTeamSize(raw: unknown, fallback: KamikazeTeamSize = 5): KamikazeTeamSize {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const n = Math.round(raw);
    if (n >= 1 && n <= 5) return n as KamikazeTeamSize;
  }
  return fallback;
}

function sanitizeMapId(raw: unknown, fallback: MapId = 'diningroom'): MapId {
  if (raw === 'diningroom' || raw === 'basketball' || raw === 'squidgamemap') return raw;
  return fallback;
}

function sanitizeItemList(raw: unknown, fallback: RoomItemId[]): RoomItemId[] {
  if (!Array.isArray(raw)) return [...fallback];
  const validSet = new Set<RoomItemId>(ALL_ROOM_ITEMS);
  const out: RoomItemId[] = [];
  for (const item of raw) {
    if (typeof item === 'string' && validSet.has(item as RoomItemId) && !out.includes(item as RoomItemId)) {
      out.push(item as RoomItemId);
    }
  }
  return out;
}

function sanitizeKamikazeBombs(
  raw: unknown,
  fallback: string[] = ALL_BOMB_VARIANT_IDS,
): string[] {
  const validSet = new Set<string>(ALL_BOMB_VARIANT_IDS);
  const safeFallback = fallback.filter((id, idx, arr) => validSet.has(id) && arr.indexOf(id) === idx);
  const finalFallback = safeFallback.length > 0 ? safeFallback : [...ALL_BOMB_VARIANT_IDS];
  if (!Array.isArray(raw)) return [...finalFallback];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === 'string' && validSet.has(item) && !out.includes(item)) {
      out.push(item);
    }
  }
  return out.length > 0 ? out : [...finalFallback];
}

function resolveActiveItems(config: RoomConfig): RoomItemId[] {
  if (config.mode === '1v1_knife') {
    return ['knife'];
  }
  if (config.mode === 'kamikaze') {
    return ['bomb'];
  }
  if (!config.randomItemsMode) {
    return [...config.allowedItems];
  }
  const pool = [...ALL_ROOM_ITEMS];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = pool[i];
    pool[i] = pool[j];
    pool[j] = tmp;
  }
  const count = crypto.randomInt(1, pool.length + 1);
  return pool.slice(0, count);
}

function sanitizeRoomConfig(raw: unknown, prev?: RoomConfig): RoomConfig {
  const base = prev ?? createDefaultRoomConfig('ffa');
  if (!raw || typeof raw !== 'object') {
    return {
      ...base,
      allowedItems: [...base.allowedItems],
      activeItems: [...base.activeItems],
      ...(base.kamikazeBombs ? { kamikazeBombs: [...base.kamikazeBombs] } : {}),
    };
  }
  const r = raw as Partial<RoomConfig>;
  const mode = sanitizeMatchMode(r.mode, base.mode);
  const kamikazeTeamSize =
    mode === 'kamikaze'
      ? sanitizeKamikazeTeamSize(r.kamikazeTeamSize, base.kamikazeTeamSize ?? 5)
      : undefined;
  const maxPlayers = getMaxPlayersForMode(mode, kamikazeTeamSize ?? 5);
  const roundDurationSec = Math.round(
    clampFinite(r.roundDurationSec, 30, 900, base.roundDurationSec),
  );
  const maxPain = Math.round(clampFinite(r.maxPain, 50, 500, base.maxPain));
  if (mode === '1v1_knife') {
    return {
      mode,
      maxPlayers: 2,
      roundDurationSec,
      maxPain,
      mapId: 'basketball',
      randomItemsMode: false,
      allowedItems: ['knife'],
      activeItems: ['knife'],
    };
  }
  if (mode === 'kamikaze') {
    const mapId = sanitizeMapId(
      r.mapId,
      base.mode === 'kamikaze' ? base.mapId : 'squidgamemap',
    );
    const prevBombs =
      base.mode === 'kamikaze' && base.kamikazeBombs?.length
        ? base.kamikazeBombs
        : ALL_BOMB_VARIANT_IDS;
    const kamikazeBombs =
      r.kamikazeBombs !== undefined
        ? sanitizeKamikazeBombs(r.kamikazeBombs, prevBombs)
        : sanitizeKamikazeBombs(prevBombs);
    return {
      mode,
      kamikazeTeamSize,
      maxPlayers,
      roundDurationSec,
      maxPain,
      mapId,
      randomItemsMode: false,
      allowedItems: ['bomb'],
      activeItems: ['bomb'],
      kamikazeBombs,
    };
  }
  const mapId = sanitizeMapId(r.mapId, base.mapId === 'squidgamemap' ? 'diningroom' : base.mapId);
  const randomItemsMode =
    typeof r.randomItemsMode === 'boolean' ? r.randomItemsMode : base.randomItemsMode;
  const allowedItems =
    r.allowedItems !== undefined ? sanitizeItemList(r.allowedItems, base.allowedItems) : [...base.allowedItems];
  const next: RoomConfig = {
    mode,
    maxPlayers,
    roundDurationSec,
    maxPain,
    mapId,
    randomItemsMode,
    allowedItems,
    activeItems: randomItemsMode ? [...base.activeItems] : [...allowedItems],
  };
  return next;
}

interface RoundEndSummary {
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

interface ServerPlayer {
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
  ridingSheep: boolean;
  pain: number;
  maxPain: number;
  eliminated: boolean;
  eliminatedAt: number;
  score: number;
  kills: number;
  deaths: number;
  headshots: number;
  ws: WebSocket;
  isAlive: boolean;
  respawnTimer: ReturnType<typeof setTimeout> | null;
}

type CarSyncMode = 'hidden' | 'ground' | 'held' | 'driving';

interface RoomCarState {
  mode: CarSyncMode;
  ownerId: string | null;
  x: number;
  y: number;
  z: number;
  yaw: number;
  speed: number;
  fuseRemaining: number;
}

function createDefaultCarState(): RoomCarState {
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

type SheepSyncMode = 'hidden' | 'ground' | 'ridden';

interface RoomSheepSlot {
  slot: 0 | 1;
  mode: SheepSyncMode;
  ownerId: string | null;
  x: number;
  y: number;
  z: number;
  yaw: number;
}

function createDefaultSheepState(): [RoomSheepSlot, RoomSheepSlot] {
  return [
    { slot: 0, mode: 'hidden', ownerId: null, x: 0, y: 0, z: 0, yaw: 0 },
    { slot: 1, mode: 'hidden', ownerId: null, x: 0, y: 0, z: 0, yaw: 0 },
  ];
}

interface PendingElimInfo {
  killerId: string;
  victimId: string;
  weaponKind: string;
  isHeadshot: boolean;
}

interface Room {
  code: string;
  hostId: string;
  lobbyStatus: LobbyStatus;
  config: RoomConfig;
  players: Map<string, ServerPlayer>;
  createdAt: number;
  roundNumber: number;
  roundPhase: RoundPhase;
  remainingSec: number;
  lastRoundSummary: RoundEndSummary | null;
  hadMultiplayerMatch: boolean;
  carState: RoomCarState;
  sheepState: [RoomSheepSlot, RoomSheepSlot];
  timerInterval: ReturnType<typeof setInterval> | null;
  phaseTimeout: ReturnType<typeof setTimeout> | null;
  pendingElimTimer: ReturnType<typeof setTimeout> | null;
  pendingElimInfo: PendingElimInfo | null;
}

interface MatchmakingEntry {
  ws: WebSocket;
  playerId: string;
  name: string;
  skin: string;
}

const rooms = new Map<string, Room>();
const matchmakingQueues = new Map<QueueMode, MatchmakingEntry[]>([
  ['1v1', []],
  ['2v2', []],
  ['3v3', []],
  ['1v1_knife', []],
  ['kamikaze_1v1', []],
  ['kamikaze_2v2', []],
  ['kamikaze_3v3', []],
  ['kamikaze_4v4', []],
  ['kamikaze_5v5', []],
]);
const socketToMeta = new WeakMap<WebSocket, { playerId: string; roomCode: string | null }>();

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateRoomCode(): string {
  for (let attempt = 0; attempt < 20; attempt++) {
    let code = '';
    for (let i = 0; i < 6; i++) {
      code += CODE_CHARS[crypto.randomInt(0, CODE_CHARS.length)];
    }
    if (!rooms.has(code)) return code;
  }
  return crypto.randomBytes(3).toString('hex').toUpperCase();
}

function sanitizeName(raw: unknown): string {
  if (typeof raw !== 'string') return 'Joueur';
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .trim()
    .slice(0, 16);
  return cleaned.length > 0 ? cleaned : 'Joueur';
}

function sanitizeSkin(raw: unknown): string {
  if (typeof raw !== 'string') return 'skinemc';
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48);
  return cleaned.length > 0 ? cleaned : 'skinemc';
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

function serializePlayer(p: ServerPlayer) {
  return {
    id: p.id,
    name: p.name,
    skin: p.skin,
    spawnSlot: p.spawnSlot,
    team: p.team,
    x: p.x,
    y: p.y,
    z: p.z,
    vx: p.vx,
    vy: p.vy,
    vz: p.vz,
    yaw: p.yaw,
    pitch: p.pitch,
    crouching: p.crouching,
    sprinting: p.sprinting,
    grounded: p.grounded,
    activeSlot: p.activeSlot,
    heldKind: p.heldKind,
    aiming: p.aiming,
    drivingCar: p.drivingCar,
    ridingSheep: p.ridingSheep,
    pain: p.pain,
    maxPain: p.maxPain,
    eliminated: p.eliminated,
    score: p.score,
    kills: p.kills,
    deaths: p.deaths,
    headshots: p.headshots,
  };
}

function serializeMatchState(room: Room) {
  return {
    roundNumber: room.roundNumber,
    roundPhase: room.roundPhase,
    targetScore: TARGET_SCORE,
    roundDurationSec: room.config.roundDurationSec,
    remainingSec: room.remainingSec,
    lastRoundSummary: room.lastRoundSummary,
  };
}

function isTeamMode(mode: MatchMode): boolean {
  return mode === '2v2' || mode === '3v3' || mode === 'kamikaze';
}

function syncRoomTeams(room: Room): void {
  if (!isTeamMode(room.config.mode)) {
    for (const p of room.players.values()) {
      p.team = null;
    }
    return;
  }
  const teamCap = Math.max(1, Math.floor(room.config.maxPlayers / 2));
  let blueCount = 0;
  let redCount = 0;
  const unassigned: ServerPlayer[] = [];

  for (const p of room.players.values()) {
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
    } else if (redCount < teamCap) {
      p.team = 'red';
      redCount++;
    } else {
      p.team = 'blue';
      blueCount++;
    }
  }
}

function clearRoomTimers(room: Room): void {
  if (room.timerInterval) {
    clearInterval(room.timerInterval);
    room.timerInterval = null;
  }
  if (room.phaseTimeout) {
    clearTimeout(room.phaseTimeout);
    room.phaseTimeout = null;
  }
  if (room.pendingElimTimer) {
    clearTimeout(room.pendingElimTimer);
    room.pendingElimTimer = null;
  }
  room.pendingElimInfo = null;
}

function assignSpawnSlots(room: Room): void {
  const list = Array.from(room.players.values());
  const count = list.length;
  if (count === 0) return;
  const offset = (room.roundNumber - 1) % count;
  for (let i = 0; i < count; i++) {
    list[i].spawnSlot = (i + offset) % count;
  }
}

function sendJson(ws: WebSocket, payload: unknown): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function broadcastRoom(room: Room, payload: unknown, exceptId?: string): void {
  const encoded = JSON.stringify(payload);
  for (const player of room.players.values()) {
    if (exceptId && player.id === exceptId) continue;
    if (player.ws.readyState === WebSocket.OPEN) {
      player.ws.send(encoded);
    }
  }
}

function broadcastQueueStatus(mode: QueueMode): void {
  const queue = matchmakingQueues.get(mode);
  if (!queue) return;
  const requiredCount = getMaxPlayersForQueue(mode);
  const payload = {
    type: 'matchmaking:status',
    searching: true,
    mode,
    foundCount: queue.length,
    requiredCount,
  };
  for (const entry of queue) {
    sendJson(entry.ws, payload);
  }
}

function leaveMatchmakingQueue(ws: WebSocket, notifySelf = false): void {
  const changedModes: QueueMode[] = [];
  for (const [mode, queue] of matchmakingQueues.entries()) {
    const idx = queue.findIndex((e) => e.ws === ws);
    if (idx !== -1) {
      queue.splice(idx, 1);
      changedModes.push(mode);
    }
  }
  for (const mode of changedModes) {
    broadcastQueueStatus(mode);
  }
  if (notifySelf) {
    sendJson(ws, {
      type: 'matchmaking:status',
      searching: false,
      mode: null,
      foundCount: 0,
      requiredCount: 0,
    });
  }
}

function startRoundTimer(room: Room): void {
  if (room.timerInterval) {
    clearInterval(room.timerInterval);
    room.timerInterval = null;
  }
  if (room.lobbyStatus !== 'in_game' || room.players.size < 2) return;
  room.timerInterval = setInterval(() => {
    if (
      !rooms.has(room.code) ||
      room.lobbyStatus !== 'in_game' ||
      room.roundPhase !== 'playing' ||
      room.players.size < 2
    ) {
      clearRoomTimers(room);
      return;
    }
    if (room.pendingElimTimer) return;
    room.remainingSec = Math.max(0, room.remainingSec - 1);
    broadcastRoom(room, {
      type: 'match:timer',
      remainingSec: room.remainingSec,
    });
    if (room.remainingSec <= 0) {
      endRoundByTimeout(room);
    }
  }, 1000);
}

function startRound(room: Room, resetScores: boolean, playWhistle: boolean): void {
  clearRoomTimers(room);
  syncRoomTeams(room);
  assignSpawnSlots(room);
  for (const p of room.players.values()) {
    if (p.respawnTimer) {
      clearTimeout(p.respawnTimer);
      p.respawnTimer = null;
    }
    p.pain = 0;
    p.maxPain = room.config.maxPain;
    p.eliminated = false;
    p.eliminatedAt = 0;
    p.drivingCar = false;
    p.ridingSheep = false;
    if (resetScores) {
      p.score = 0;
      p.kills = 0;
      p.deaths = 0;
      p.headshots = 0;
    }
  }
  room.roundPhase = 'playing';
  room.remainingSec = room.config.roundDurationSec;
  room.lastRoundSummary = null;
  room.carState = createDefaultCarState();
  room.sheepState = createDefaultSheepState();

  broadcastRoom(room, {
    type: 'round:start',
    playWhistle,
    config: room.config,
    maxPlayers: room.config.maxPlayers,
    match: serializeMatchState(room),
    players: Array.from(room.players.values()).map(serializePlayer),
  });

  startRoundTimer(room);
}

function scheduleRoundElimination(
  room: Room,
  killer: ServerPlayer,
  victim: ServerPlayer,
  weaponKind: string,
  isHeadshot: boolean,
): void {
  if (room.pendingElimTimer) return;
  room.pendingElimInfo = {
    killerId: killer.id,
    victimId: victim.id,
    weaponKind,
    isHeadshot,
  };
  room.pendingElimTimer = setTimeout(() => {
    const info = room.pendingElimInfo;
    room.pendingElimTimer = null;
    room.pendingElimInfo = null;
    if (!rooms.has(room.code) || room.lobbyStatus !== 'in_game' || room.roundPhase !== 'playing' || !info) return;

    const allPlayers = Array.from(room.players.values());
    const eliminatedPlayers = allPlayers.filter((p) => p.eliminated);
    const alivePlayers = allPlayers.filter((p) => !p.eliminated);

    if (isTeamMode(room.config.mode)) {
      const blueAlive = alivePlayers.some((p) => p.team === 'blue');
      const redAlive = alivePlayers.some((p) => p.team === 'red');
      if (!blueAlive && !redAlive) {
        endRoundByDraw(room, info.weaponKind);
        return;
      }
      if (blueAlive && redAlive) {
        return;
      }
      const winnerTeam: TeamId = blueAlive ? 'blue' : 'red';
      const resolvedVictim = room.players.get(info.victimId) ?? eliminatedPlayers[0];
      const resolvedKiller = room.players.get(info.killerId) ?? alivePlayers[0] ?? resolvedVictim;
      if (!resolvedVictim || !resolvedKiller) return;
      endRoundByElimination(
        room,
        resolvedKiller,
        resolvedVictim,
        info.weaponKind,
        info.isHeadshot,
        winnerTeam,
      );
      return;
    }

    if (alivePlayers.length === 0) {
      endRoundByDraw(room, info.weaponKind);
      return;
    }
    if (alivePlayers.length > 1) {
      return;
    }

    const resolvedVictim = room.players.get(info.victimId) ?? eliminatedPlayers[0];
    const resolvedKiller = room.players.get(info.killerId) ?? alivePlayers[0] ?? resolvedVictim;
    if (!resolvedVictim || !resolvedKiller) return;
    endRoundByElimination(room, resolvedKiller, resolvedVictim, info.weaponKind, info.isHeadshot, null);
  }, ELIM_RESOLUTION_WINDOW_MS);
}

function endRoundByDraw(room: Room, weaponKind: string | null): void {
  clearRoomTimers(room);
  for (const p of room.players.values()) {
    if (p.respawnTimer) {
      clearTimeout(p.respawnTimer);
      p.respawnTimer = null;
    }
  }

  const summary: RoundEndSummary = {
    roundNumber: room.roundNumber,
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

  room.roundPhase = 'scoreboard';
  room.lastRoundSummary = summary;

  broadcastRoom(room, {
    type: 'round:ended',
    summary,
    match: serializeMatchState(room),
    players: Array.from(room.players.values()).map(serializePlayer),
  });

  room.phaseTimeout = setTimeout(() => {
    room.phaseTimeout = null;
    if (!rooms.has(room.code) || room.players.size === 0) return;
    room.roundNumber += 1;
    startRound(room, false, true);
  }, SCOREBOARD_DURATION_MS);
}

function endRoundByElimination(
  room: Room,
  killer: ServerPlayer,
  victim: ServerPlayer,
  weaponKind: string,
  isHeadshot: boolean,
  winnerTeam: TeamId | null,
): void {
  clearRoomTimers(room);
  for (const p of room.players.values()) {
    if (p.respawnTimer) {
      clearTimeout(p.respawnTimer);
      p.respawnTimer = null;
    }
  }

  let isMatchWin = false;
  let matchWinnerId: string | null = null;
  let matchWinnerName: string | null = null;
  let matchWinnerTeam: TeamId | null = null;

  if (winnerTeam) {
    let teamBestScore = 0;
    let teamLeader: ServerPlayer | null = null;
    for (const p of room.players.values()) {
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
      const survivor = Array.from(room.players.values()).find((p) => !p.eliminated);
      if (survivor) {
        survivor.score += 1;
      }
    }
    const topScorer = Array.from(room.players.values()).find((p) => p.score >= TARGET_SCORE) ?? null;
    if (topScorer) {
      isMatchWin = true;
      matchWinnerId = topScorer.id;
      matchWinnerName = topScorer.name;
    }
  }

  const scoreboardDurationMs = isMatchWin ? MATCH_END_DURATION_MS : SCOREBOARD_DURATION_MS;
  const summary: RoundEndSummary = {
    roundNumber: room.roundNumber,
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

  room.roundPhase = 'replay';
  room.lastRoundSummary = summary;

  broadcastRoom(room, {
    type: 'round:ended',
    summary,
    match: serializeMatchState(room),
    players: Array.from(room.players.values()).map(serializePlayer),
  });

  room.phaseTimeout = setTimeout(() => {
    room.phaseTimeout = null;
    if (!rooms.has(room.code) || room.players.size === 0) return;

    room.roundPhase = isMatchWin ? 'match_end' : 'scoreboard';
    broadcastRoom(room, {
      type: 'round:scoreboard',
      match: serializeMatchState(room),
      players: Array.from(room.players.values()).map(serializePlayer),
    });

    room.phaseTimeout = setTimeout(() => {
      room.phaseTimeout = null;
      if (!rooms.has(room.code) || room.players.size === 0) return;
      room.roundNumber = isMatchWin ? 1 : room.roundNumber + 1;
      startRound(room, isMatchWin, true);
    }, scoreboardDurationMs);
  }, REPLAY_DURATION_MS);
}

function endRoundByTimeout(room: Room): void {
  clearRoomTimers(room);
  for (const p of room.players.values()) {
    if (p.respawnTimer) {
      clearTimeout(p.respawnTimer);
      p.respawnTimer = null;
    }
  }

  const summary: RoundEndSummary = {
    roundNumber: room.roundNumber,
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

  room.roundPhase = 'scoreboard';
  room.lastRoundSummary = summary;

  broadcastRoom(room, {
    type: 'round:ended',
    summary,
    match: serializeMatchState(room),
    players: Array.from(room.players.values()).map(serializePlayer),
  });

  room.phaseTimeout = setTimeout(() => {
    room.phaseTimeout = null;
    if (!rooms.has(room.code) || room.players.size === 0) return;
    room.roundNumber += 1;
    startRound(room, false, true);
  }, SCOREBOARD_DURATION_MS);
}

function leaveCurrentRoom(ws: WebSocket): void {
  const meta = socketToMeta.get(ws);
  if (!meta || !meta.roomCode) return;
  const room = rooms.get(meta.roomCode);
  meta.roomCode = null;
  if (!room) return;

  const existing = room.players.get(meta.playerId);
  if (existing?.respawnTimer) {
    clearTimeout(existing.respawnTimer);
    existing.respawnTimer = null;
  }
  room.players.delete(meta.playerId);

  if (room.players.size === 0) {
    clearRoomTimers(room);
    rooms.delete(room.code);
    return;
  }

  if (room.hostId === meta.playerId) {
    const nextHost = room.players.values().next().value;
    if (nextHost) {
      room.hostId = nextHost.id;
    }
  }

  assignSpawnSlots(room);

  if (room.carState.ownerId === meta.playerId) {
    room.carState = createDefaultCarState();
    broadcastRoom(room, {
      type: 'car:event',
      event: 'hide',
      playerId: meta.playerId,
      ownerId: null,
      x: 0,
      y: 0,
      z: 0,
      yaw: 0,
      speed: 0,
      fuseRemaining: 0,
    });
  }

  for (const s of room.sheepState) {
    if (s.ownerId === meta.playerId) {
      s.mode = 'ground';
      s.ownerId = null;
      s.x = existing?.x ?? s.x;
      s.y = existing?.y ?? s.y;
      s.z = existing?.z ?? s.z;
      s.yaw = existing?.yaw ?? s.yaw;
      broadcastRoom(room, {
        type: 'sheep:event',
        event: 'dismount',
        playerId: meta.playerId,
        slot: s.slot,
        x: s.x,
        y: s.y,
        z: s.z,
        yaw: s.yaw,
      });
    }
  }

  if (room.players.size < 2) {
    clearRoomTimers(room);
    room.roundPhase = 'playing';
    room.remainingSec = room.config.roundDurationSec;
    room.lastRoundSummary = null;
    room.hadMultiplayerMatch = false;
    for (const p of room.players.values()) {
      p.pain = 0;
      p.eliminated = false;
      p.eliminatedAt = 0;
      p.drivingCar = false;
      p.ridingSheep = false;
    }
  }

  broadcastRoom(room, {
    type: 'player:left',
    playerId: meta.playerId,
    hostId: room.hostId,
    maxPlayers: room.config.maxPlayers,
    lobbyStatus: room.lobbyStatus,
    config: room.config,
    match: serializeMatchState(room),
    players: Array.from(room.players.values()).map(serializePlayer),
  });
}

function createInitialPlayer(
  id: string,
  name: string,
  skin: string,
  ws: WebSocket,
  maxPain: number,
  team: TeamId | null = null,
): ServerPlayer {
  return {
    id,
    name,
    skin,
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
    ridingSheep: false,
    pain: 0,
    maxPain,
    eliminated: false,
    eliminatedAt: 0,
    score: 0,
    kills: 0,
    deaths: 0,
    headshots: 0,
    ws,
    isAlive: true,
    respawnTimer: null,
  };
}

function sendRoomJoinedState(room: Room, self: ServerPlayer): void {
  sendJson(self.ws, {
    type: 'room:state',
    code: room.code,
    selfId: self.id,
    hostId: room.hostId,
    maxPlayers: room.config.maxPlayers,
    lobbyStatus: room.lobbyStatus,
    config: room.config,
    match: serializeMatchState(room),
    carState: { ...room.carState },
    sheepState: room.sheepState.map((s) => ({ ...s })),
    players: Array.from(room.players.values()).map(serializePlayer),
  });
}

async function startServer(): Promise<void> {
  const app = express();
  app.use(express.json({ limit: '16kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, rooms: rooms.size });
  });

  app.get('/api/rooms/:code', (req, res) => {
    const code = sanitizeRoomCode(req.params.code);
    const room = rooms.get(code);
    if (!room) {
      res.status(404).json({ exists: false, message: 'Salon introuvable' });
      return;
    }
    res.json({
      exists: true,
      code: room.code,
      playerCount: room.players.size,
      maxPlayers: room.config.maxPlayers,
      lobbyStatus: room.lobbyStatus,
      mode: room.config.mode,
    });
  });

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        watch: process.env.DISABLE_HMR === 'true' ? null : {},
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    const indexHtmlPath = path.resolve(distDir, 'index.html');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.use((_req, res) => {
        if (fs.existsSync(indexHtmlPath)) {
          res.sendFile(indexHtmlPath);
        } else {
          res.status(404).send('Build not found');
        }
      });
    }
  }

  const server = http.createServer(app);
  const wss = new WebSocketServer({
    server,
    path: '/ws',
    maxPayload: 16 * 1024,
  });

  const heartbeatInterval = setInterval(() => {
    for (const ws of wss.clients) {
      const meta = socketToMeta.get(ws);
      if (!meta || !meta.roomCode) {
        if (ws.readyState === WebSocket.OPEN) {
          ws.ping();
        }
        continue;
      }
      const room = rooms.get(meta.roomCode);
      const player = room?.players.get(meta.playerId);
      if (player) {
        if (!player.isAlive) {
          ws.terminate();
          continue;
        }
        player.isAlive = false;
        ws.ping();
      }
    }
  }, 20000);

  wss.on('close', () => {
    clearInterval(heartbeatInterval);
  });

  wss.on('connection', (ws) => {
    const playerId = crypto.randomUUID().slice(0, 12);
    socketToMeta.set(ws, { playerId, roomCode: null });

    ws.on('pong', () => {
      const meta = socketToMeta.get(ws);
      if (!meta?.roomCode) return;
      const room = rooms.get(meta.roomCode);
      const player = room?.players.get(meta.playerId);
      if (player) player.isAlive = true;
    });

    ws.on('message', (rawData) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(rawData)) as Record<string, unknown>;
      } catch {
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;

      const meta = socketToMeta.get(ws);
      if (!meta) return;

      if (msg.type === 'matchmaking:join') {
        const modeRaw = msg.mode;
        if (!isValidQueueMode(modeRaw)) {
          sendJson(ws, { type: 'room:error', message: 'Mode de matchmaking invalide.' });
          return;
        }
        const qMode: QueueMode = modeRaw;
        leaveCurrentRoom(ws);
        leaveMatchmakingQueue(ws);

        const queue = matchmakingQueues.get(qMode)!;
        const name = sanitizeName(msg.name);
        const skin = sanitizeSkin(msg.skin);
        queue.push({ ws, playerId: meta.playerId, name, skin });

        const requiredCount = getMaxPlayersForQueue(qMode);
        broadcastQueueStatus(qMode);

        if (queue.length >= requiredCount) {
          const matchedEntries = queue.splice(0, requiredCount);
          broadcastQueueStatus(qMode);

          const code = generateRoomCode();
          const resolved = resolveModeAndSizeFromQueue(qMode);
          const config = createDefaultRoomConfig(resolved.mode, resolved.kamikazeTeamSize);
          const room: Room = {
            code,
            hostId: matchedEntries[0].playerId,
            lobbyStatus: 'in_game',
            config,
            players: new Map(),
            createdAt: Date.now(),
            roundNumber: 1,
            roundPhase: 'playing',
            remainingSec: config.roundDurationSec,
            lastRoundSummary: null,
            hadMultiplayerMatch: matchedEntries.length >= 2,
            carState: createDefaultCarState(),
            sheepState: createDefaultSheepState(),
            timerInterval: null,
            phaseTimeout: null,
            pendingElimTimer: null,
            pendingElimInfo: null,
          };

          matchedEntries.forEach((entry, idx) => {
            const team: TeamId | null = isTeamMode(resolved.mode)
              ? idx % 2 === 0
                ? 'blue'
                : 'red'
              : null;
            const p = createInitialPlayer(
              entry.playerId,
              entry.name,
              entry.skin,
              entry.ws,
              config.maxPain,
              team,
            );
            room.players.set(p.id, p);
            const entryMeta = socketToMeta.get(entry.ws);
            if (entryMeta) {
              entryMeta.roomCode = code;
            }
          });

          syncRoomTeams(room);
          assignSpawnSlots(room);
          rooms.set(code, room);

          for (const p of room.players.values()) {
            sendJson(p.ws, {
              type: 'matchmaking:matched',
              mode: qMode,
              code,
              config: room.config,
            });
            sendRoomJoinedState(room, p);
          }

          startRound(room, true, true);
        }
        return;
      }

      if (msg.type === 'matchmaking:leave') {
        leaveMatchmakingQueue(ws, true);
        return;
      }

      if (msg.type === 'room:create') {
        leaveMatchmakingQueue(ws);
        leaveCurrentRoom(ws);
        const code = generateRoomCode();
        const name = sanitizeName(msg.name);
        const skin = sanitizeSkin(msg.skin);
        const config = sanitizeRoomConfig(msg.config, createDefaultRoomConfig('ffa'));
        const player = createInitialPlayer(meta.playerId, name, skin, ws, config.maxPain, null);
        const room: Room = {
          code,
          hostId: player.id,
          lobbyStatus: 'waiting',
          config,
          players: new Map([[player.id, player]]),
          createdAt: Date.now(),
          roundNumber: 1,
          roundPhase: 'playing',
          remainingSec: config.roundDurationSec,
          lastRoundSummary: null,
          hadMultiplayerMatch: false,
          carState: createDefaultCarState(),
          sheepState: createDefaultSheepState(),
          timerInterval: null,
          phaseTimeout: null,
          pendingElimTimer: null,
          pendingElimInfo: null,
        };
        syncRoomTeams(room);
        assignSpawnSlots(room);
        rooms.set(code, room);
        meta.roomCode = code;
        sendRoomJoinedState(room, player);
        return;
      }

      if (msg.type === 'room:join') {
        leaveMatchmakingQueue(ws);
        const code = sanitizeRoomCode(msg.code);
        const room = rooms.get(code);
        if (!room) {
          sendJson(ws, { type: 'room:error', message: `Salon "${code || '?'}" introuvable.` });
          return;
        }
        if (room.players.size >= room.config.maxPlayers && !room.players.has(meta.playerId)) {
          sendJson(ws, {
            type: 'room:error',
            message: `Ce salon est complet (${room.config.maxPlayers}/${room.config.maxPlayers} joueurs).`,
          });
          return;
        }
        if (meta.roomCode !== code) {
          leaveCurrentRoom(ws);
        }
        const name = sanitizeName(msg.name);
        const skin = sanitizeSkin(msg.skin);
        let player = room.players.get(meta.playerId);
        if (!player) {
          player = createInitialPlayer(meta.playerId, name, skin, ws, room.config.maxPain, null);
          room.players.set(player.id, player);
        } else {
          player.name = name;
          player.skin = skin;
          player.ws = ws;
          player.maxPain = room.config.maxPain;
        }
        syncRoomTeams(room);
        assignSpawnSlots(room);
        meta.roomCode = code;
        sendRoomJoinedState(room, player);
        broadcastRoom(
          room,
          {
            type: 'player:joined',
            hostId: room.hostId,
            maxPlayers: room.config.maxPlayers,
            lobbyStatus: room.lobbyStatus,
            config: room.config,
            player: serializePlayer(player),
            players: Array.from(room.players.values()).map(serializePlayer),
          },
          player.id,
        );

        if (room.lobbyStatus === 'in_game') {
          if (room.players.size >= 2 && !room.hadMultiplayerMatch && room.roundPhase === 'playing') {
            room.hadMultiplayerMatch = true;
            room.roundNumber = 1;
            startRound(room, true, true);
          } else if (room.players.size >= 2 && room.roundPhase === 'playing' && !room.timerInterval) {
            startRoundTimer(room);
          }
        }
        return;
      }

      if (msg.type === 'room:leave') {
        leaveMatchmakingQueue(ws);
        leaveCurrentRoom(ws);
        sendJson(ws, { type: 'room:left' });
        return;
      }

      if (!meta.roomCode) return;
      const room = rooms.get(meta.roomCode);
      if (!room) return;
      const sender = room.players.get(meta.playerId);
      if (!sender) return;

      if (msg.type === 'room:update_config') {
        if (sender.id !== room.hostId || room.lobbyStatus !== 'waiting') return;
        const nextConfig = sanitizeRoomConfig(msg.config, room.config);
        room.config = nextConfig;
        room.remainingSec = nextConfig.roundDurationSec;
        for (const p of room.players.values()) {
          p.maxPain = nextConfig.maxPain;
          p.pain = 0;
        }
        syncRoomTeams(room);
        assignSpawnSlots(room);
        broadcastRoom(room, {
          type: 'room:config_updated',
          config: room.config,
          maxPlayers: room.config.maxPlayers,
          lobbyStatus: room.lobbyStatus,
          match: serializeMatchState(room),
          players: Array.from(room.players.values()).map(serializePlayer),
        });
        return;
      }

      if (msg.type === 'player:team') {
        if (room.lobbyStatus !== 'waiting' || !isTeamMode(room.config.mode)) return;
        const requested = msg.team === 'blue' || msg.team === 'red' ? msg.team : null;
        if (!requested) return;
        const teamCap = Math.max(1, Math.floor(room.config.maxPlayers / 2));
        const currentInTarget = Array.from(room.players.values()).filter(
          (p) => p.team === requested && p.id !== sender.id,
        ).length;
        if (currentInTarget >= teamCap) {
          sendJson(ws, {
            type: 'room:error',
            message: `L'équipe ${requested === 'blue' ? 'Bleue' : 'Rouge'} est déjà complète.`,
          });
          return;
        }
        sender.team = requested;
        broadcastRoom(room, {
          type: 'room:config_updated',
          config: room.config,
          maxPlayers: room.config.maxPlayers,
          lobbyStatus: room.lobbyStatus,
          match: serializeMatchState(room),
          players: Array.from(room.players.values()).map(serializePlayer),
        });
        return;
      }

      if (msg.type === 'room:start_match') {
        if (sender.id !== room.hostId) return;
        room.config = {
          ...room.config,
          activeItems: resolveActiveItems(room.config),
        };
        room.lobbyStatus = 'in_game';
        room.hadMultiplayerMatch = room.players.size >= 2;
        room.roundNumber = 1;
        syncRoomTeams(room);
        broadcastRoom(room, {
          type: 'room:started',
          lobbyStatus: room.lobbyStatus,
          config: room.config,
          maxPlayers: room.config.maxPlayers,
          match: serializeMatchState(room),
          players: Array.from(room.players.values()).map(serializePlayer),
        });
        startRound(room, true, true);
        return;
      }

      if (msg.type === 'player:rename') {
        sender.name = sanitizeName(msg.name);
        broadcastRoom(room, {
          type: 'player:renamed',
          playerId: sender.id,
          name: sender.name,
        });
        return;
      }

      if (msg.type === 'player:skin') {
        sender.skin = sanitizeSkin(msg.skin);
        broadcastRoom(room, {
          type: 'player:skinned',
          playerId: sender.id,
          skin: sender.skin,
        });
        return;
      }

      if (msg.type === 'player:state') {
        if (typeof msg.skin === 'string') {
          sender.skin = sanitizeSkin(msg.skin);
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
        sender.heldKind =
          typeof msg.heldKind === 'string' ? msg.heldKind.slice(0, 24) : null;
        sender.aiming = Boolean(msg.aiming);
        sender.drivingCar = Boolean(msg.drivingCar);
        sender.ridingSheep = Boolean(msg.ridingSheep);

        broadcastRoom(
          room,
          {
            type: 'player:state',
            player: serializePlayer(sender),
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
          room.carState = { mode: 'ground', ownerId: null, x, y, z, yaw, speed: 0, fuseRemaining: 0 };
        } else if (event === 'pickup') {
          if (
            (room.carState.mode === 'held' || room.carState.mode === 'driving') &&
            room.carState.ownerId &&
            room.carState.ownerId !== sender.id
          ) {
            return;
          }
          room.carState = { mode: 'held', ownerId: sender.id, x, y, z, yaw, speed: 0, fuseRemaining: 0 };
        } else if (event === 'drop') {
          sender.drivingCar = false;
          room.carState = { mode: 'ground', ownerId: null, x, y, z, yaw, speed: 0, fuseRemaining: 0 };
        } else if (event === 'drive_start') {
          sender.drivingCar = true;
          room.carState = { mode: 'driving', ownerId: sender.id, x, y, z, yaw, speed: 0, fuseRemaining: 5 };
        } else if (event === 'drive_state') {
          if (room.carState.mode !== 'driving' || room.carState.ownerId !== sender.id) return;
          room.carState = { mode: 'driving', ownerId: sender.id, x, y, z, yaw, speed, fuseRemaining };
        } else if (event === 'explode' || event === 'hide') {
          sender.drivingCar = false;
          room.carState = createDefaultCarState();
        } else {
          return;
        }

        broadcastRoom(
          room,
          {
            type: 'car:event',
            event,
            playerId: sender.id,
            ownerId: room.carState.ownerId,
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
          if (sender.id !== room.hostId) return;
          const rawEntries = Array.isArray(msg.entries) ? msg.entries : [];
          const cleanEntries: { slot: 0 | 1; x: number; y: number; z: number; yaw: number }[] = [];
          room.sheepState = createDefaultSheepState();
          for (const item of rawEntries.slice(0, 2)) {
            if (!item || typeof item !== 'object') continue;
            const rec = item as Record<string, unknown>;
            const slotIdx: 0 | 1 = Number(rec.slot) === 1 ? 1 : 0;
            const entry = {
              slot: slotIdx,
              x: clampFinite(rec.x, -80, 80, 0),
              y: clampFinite(rec.y, -25, 40, 0),
              z: clampFinite(rec.z, -80, 80, 0),
              yaw: clampFinite(rec.yaw, -100, 100, 0),
            };
            room.sheepState[slotIdx] = {
              mode: 'ground',
              ownerId: null,
              ...entry,
            };
            cleanEntries.push(entry);
          }
          broadcastRoom(
            room,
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
          const slot = room.sheepState[slotIdx];
          if (slot.mode === 'ridden' && slot.ownerId && slot.ownerId !== sender.id) {
            return;
          }
          slot.mode = 'ridden';
          slot.ownerId = sender.id;
          sender.ridingSheep = true;
          broadcastRoom(
            room,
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
          const slot = room.sheepState[slotIdx];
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
          broadcastRoom(
            room,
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
          if (sender.id !== room.hostId) return;
          room.sheepState = createDefaultSheepState();
          for (const p of room.players.values()) p.ridingSheep = false;
          broadcastRoom(
            room,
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
        const origin = Array.isArray(msg.origin) && msg.origin.length === 3
          ? [
              clampFinite(msg.origin[0], -80, 80),
              clampFinite(msg.origin[1], -25, 40),
              clampFinite(msg.origin[2], -80, 80),
            ]
          : [sender.x, sender.y + 1.4, sender.z];
        const dir = Array.isArray(msg.dir) && msg.dir.length === 3
          ? [
              clampFinite(msg.dir[0], -1, 1),
              clampFinite(msg.dir[1], -1, 1),
              clampFinite(msg.dir[2], -1, 1),
            ]
          : [0, 0, -1];
        broadcastRoom(
          room,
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
        if (room.lobbyStatus !== 'in_game' || room.roundPhase !== 'playing') return;
        const victimId = typeof msg.victimId === 'string' ? msg.victimId : '';
        const victim = room.players.get(victimId);
        const senderCanStillTrade =
          !sender.eliminated ||
          (room.pendingElimTimer !== null &&
            Date.now() - sender.eliminatedAt <= SIMULTANEOUS_ATTACK_GRACE_MS);
        if (!victim || victim.eliminated || victim.drivingCar || !senderCanStillTrade) return;

        if (
          isTeamMode(room.config.mode) &&
          sender.id !== victim.id &&
          sender.team &&
          victim.team &&
          sender.team === victim.team
        ) {
          return;
        }

        const roomMaxPain = room.config.maxPain;
        const damage = Math.round(clampFinite(msg.damage, 1, roomMaxPain, 15));
        const isHeadshot = Boolean(msg.isHeadshot);
        const weaponKind = typeof msg.weaponKind === 'string' ? msg.weaponKind.slice(0, 24) : 'weapon';

        victim.pain = Math.min(roomMaxPain, victim.pain + damage);
        victim.maxPain = roomMaxPain;
        const eliminatedNow = victim.pain >= roomMaxPain;

        if (eliminatedNow) {
          victim.eliminated = true;
          victim.eliminatedAt = Date.now();
          victim.drivingCar = false;
          victim.ridingSheep = false;
          for (const s of room.sheepState) {
            if (s.ownerId === victim.id) {
              s.mode = 'ground';
              s.ownerId = null;
              s.x = victim.x;
              s.y = victim.y;
              s.z = victim.z;
              s.yaw = victim.yaw;
              broadcastRoom(room, {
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

        broadcastRoom(room, {
          type: 'player:hit',
          attackerId: sender.id,
          attackerName: sender.name,
          victimId: victim.id,
          victimName: victim.name,
          damage,
          isHeadshot,
          weaponKind,
          pain: victim.pain,
          maxPain: roomMaxPain,
          eliminated: eliminatedNow,
          attackerKills: sender.kills,
          attackerHeadshots: sender.headshots,
          victimDeaths: victim.deaths,
        });

        if (eliminatedNow) {
          if (room.players.size >= 2) {
            scheduleRoundElimination(room, sender, victim, weaponKind, isHeadshot);
          } else {
            if (victim.respawnTimer) clearTimeout(victim.respawnTimer);
            const roomRef = room;
            const victimRef = victim;
            victim.respawnTimer = setTimeout(() => {
              victimRef.respawnTimer = null;
              if (!rooms.has(roomRef.code) || !roomRef.players.has(victimRef.id)) return;
              victimRef.pain = 0;
              victimRef.eliminated = false;
              victimRef.eliminatedAt = 0;
              victimRef.drivingCar = false;
              broadcastRoom(roomRef, {
                type: 'player:respawned',
                playerId: victimRef.id,
                pain: 0,
              });
            }, RESPAWN_DELAY_MS);
          }
        }
        return;
      }

      if (msg.type === 'player:self_damage') {
        if (room.lobbyStatus !== 'in_game' || room.roundPhase !== 'playing') return;
        if (sender.eliminated) return;
        const roomMaxPain = room.config.maxPain;
        const damage = Math.round(clampFinite(msg.damage, 1, roomMaxPain, 10));
        const weaponKind =
          typeof msg.weaponKind === 'string' && msg.weaponKind.slice(0, 24) === 'minicar'
            ? 'minicar'
            : 'bomb';
        sender.pain = Math.min(roomMaxPain, sender.pain + damage);
        sender.maxPain = roomMaxPain;
        const eliminatedNow = sender.pain >= roomMaxPain;
        if (eliminatedNow) {
          sender.eliminated = true;
          sender.eliminatedAt = Date.now();
          sender.drivingCar = false;
          sender.ridingSheep = false;
          for (const s of room.sheepState) {
            if (s.ownerId === sender.id) {
              s.mode = 'ground';
              s.ownerId = null;
              s.x = sender.x;
              s.y = sender.y;
              s.z = sender.z;
              s.yaw = sender.yaw;
              broadcastRoom(room, {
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
        broadcastRoom(room, {
          type: 'player:hit',
          attackerId: sender.id,
          attackerName: sender.name,
          victimId: sender.id,
          victimName: sender.name,
          damage,
          isHeadshot: false,
          weaponKind,
          pain: sender.pain,
          maxPain: roomMaxPain,
          eliminated: eliminatedNow,
          attackerKills: sender.kills,
          attackerHeadshots: sender.headshots,
          victimDeaths: sender.deaths,
        });
        if (eliminatedNow) {
          if (room.players.size >= 2) {
            scheduleRoundElimination(room, sender, sender, weaponKind, false);
          } else {
            if (sender.respawnTimer) clearTimeout(sender.respawnTimer);
            const roomRef = room;
            const selfRef = sender;
            sender.respawnTimer = setTimeout(() => {
              selfRef.respawnTimer = null;
              if (!rooms.has(roomRef.code) || !roomRef.players.has(selfRef.id)) return;
              selfRef.pain = 0;
              selfRef.eliminated = false;
              selfRef.eliminatedAt = 0;
              selfRef.drivingCar = false;
              broadcastRoom(roomRef, {
                type: 'player:respawned',
                playerId: selfRef.id,
                pain: 0,
              });
            }, RESPAWN_DELAY_MS);
          }
        }
        return;
      }

      if (msg.type === 'player:heal') {
        if (room.lobbyStatus !== 'in_game' || room.roundPhase !== 'playing') return;
        if (sender.eliminated) return;
        const amount = Math.round(clampFinite(msg.amount, 1, room.config.maxPain, 25));
        sender.pain = Math.max(0, sender.pain - amount);
        broadcastRoom(room, {
          type: 'player:healed',
          playerId: sender.id,
          pain: sender.pain,
        });
      }
    });

    ws.on('close', () => {
      leaveMatchmakingQueue(ws);
      leaveCurrentRoom(ws);
    });
  });

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
