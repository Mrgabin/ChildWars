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
const MAX_ROOM_PLAYERS = 5;
const MAX_PLAYER_PAIN = 200;
const RESPAWN_DELAY_MS = 2000;
const TARGET_SCORE = 5;
const ROUND_DURATION_SEC = 300;
const REPLAY_DURATION_MS = 4000;
const SCOREBOARD_DURATION_MS = 4600;
const MATCH_END_DURATION_MS = 6500;

const ELIM_RESOLUTION_WINDOW_MS = 280;
const SIMULTANEOUS_ATTACK_GRACE_MS = 350;

type RoundPhase = 'playing' | 'replay' | 'scoreboard' | 'match_end';

interface RoundEndSummary {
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

interface ServerPlayer {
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

interface PendingElimInfo {
  killerId: string;
  victimId: string;
  weaponKind: string;
  isHeadshot: boolean;
}

interface Room {
  code: string;
  hostId: string;
  players: Map<string, ServerPlayer>;
  createdAt: number;
  roundNumber: number;
  roundPhase: RoundPhase;
  remainingSec: number;
  lastRoundSummary: RoundEndSummary | null;
  hadMultiplayerMatch: boolean;
  carState: RoomCarState;
  timerInterval: ReturnType<typeof setInterval> | null;
  phaseTimeout: ReturnType<typeof setTimeout> | null;
  pendingElimTimer: ReturnType<typeof setTimeout> | null;
  pendingElimInfo: PendingElimInfo | null;
}

const rooms = new Map<string, Room>();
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
    roundDurationSec: ROUND_DURATION_SEC,
    remainingSec: room.remainingSec,
    lastRoundSummary: room.lastRoundSummary,
  };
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

function startRoundTimer(room: Room): void {
  if (room.timerInterval) {
    clearInterval(room.timerInterval);
    room.timerInterval = null;
  }
  if (room.players.size < 2) return;
  room.timerInterval = setInterval(() => {
    if (!rooms.has(room.code) || room.roundPhase !== 'playing' || room.players.size < 2) {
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
  assignSpawnSlots(room);
  for (const p of room.players.values()) {
    if (p.respawnTimer) {
      clearTimeout(p.respawnTimer);
      p.respawnTimer = null;
    }
    p.pain = 0;
    p.eliminated = false;
    p.eliminatedAt = 0;
    p.drivingCar = false;
    if (resetScores) {
      p.score = 0;
      p.kills = 0;
      p.deaths = 0;
      p.headshots = 0;
    }
  }
  room.roundPhase = 'playing';
  room.remainingSec = ROUND_DURATION_SEC;
  room.lastRoundSummary = null;
  room.carState = createDefaultCarState();

  broadcastRoom(room, {
    type: 'round:start',
    playWhistle,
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
    if (!rooms.has(room.code) || room.roundPhase !== 'playing' || !info) return;

    const allPlayers = Array.from(room.players.values());
    const eliminatedPlayers = allPlayers.filter((p) => p.eliminated);
    const alivePlayers = allPlayers.filter((p) => !p.eliminated);

    if (eliminatedPlayers.length >= 2 || alivePlayers.length === 0) {
      endRoundByDraw(room, info.weaponKind);
      return;
    }

    const resolvedVictim = room.players.get(info.victimId) ?? eliminatedPlayers[0];
    const resolvedKiller = room.players.get(info.killerId) ?? resolvedVictim;
    if (!resolvedVictim) return;
    endRoundByElimination(room, resolvedKiller, resolvedVictim, info.weaponKind, info.isHeadshot);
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
    matchWinnerId: null,
    matchWinnerName: null,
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
): void {
  clearRoomTimers(room);
  for (const p of room.players.values()) {
    if (p.respawnTimer) {
      clearTimeout(p.respawnTimer);
      p.respawnTimer = null;
    }
  }

  const scoredKiller = killer.id !== victim.id && !killer.eliminated;
  if (scoredKiller) {
    killer.score += 1;
  }

  const isMatchWin = scoredKiller && killer.score >= TARGET_SCORE;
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
    matchWinnerId: isMatchWin ? killer.id : null,
    matchWinnerName: isMatchWin ? killer.name : null,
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
    matchWinnerId: null,
    matchWinnerName: null,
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

  if (room.players.size < 2) {
    clearRoomTimers(room);
    room.roundPhase = 'playing';
    room.remainingSec = ROUND_DURATION_SEC;
    room.lastRoundSummary = null;
    room.hadMultiplayerMatch = false;
    for (const p of room.players.values()) {
      p.pain = 0;
      p.eliminated = false;
      p.eliminatedAt = 0;
      p.drivingCar = false;
    }
  }

  broadcastRoom(room, {
    type: 'player:left',
    playerId: meta.playerId,
    hostId: room.hostId,
    match: serializeMatchState(room),
    players: Array.from(room.players.values()).map(serializePlayer),
  });
}

function createInitialPlayer(
  id: string,
  name: string,
  skin: string,
  ws: WebSocket,
): ServerPlayer {
  return {
    id,
    name,
    skin,
    spawnSlot: 0,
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
    pain: 0,
    maxPain: MAX_PLAYER_PAIN,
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
    maxPlayers: MAX_ROOM_PLAYERS,
    match: serializeMatchState(room),
    carState: { ...room.carState },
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
      maxPlayers: MAX_ROOM_PLAYERS,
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

      if (msg.type === 'room:create') {
        leaveCurrentRoom(ws);
        const code = generateRoomCode();
        const name = sanitizeName(msg.name);
        const skin = sanitizeSkin(msg.skin);
        const player = createInitialPlayer(meta.playerId, name, skin, ws);
        const room: Room = {
          code,
          hostId: player.id,
          players: new Map([[player.id, player]]),
          createdAt: Date.now(),
          roundNumber: 1,
          roundPhase: 'playing',
          remainingSec: ROUND_DURATION_SEC,
          lastRoundSummary: null,
          hadMultiplayerMatch: false,
          carState: createDefaultCarState(),
          timerInterval: null,
          phaseTimeout: null,
          pendingElimTimer: null,
          pendingElimInfo: null,
        };
        assignSpawnSlots(room);
        rooms.set(code, room);
        meta.roomCode = code;
        sendRoomJoinedState(room, player);
        return;
      }

      if (msg.type === 'room:join') {
        const code = sanitizeRoomCode(msg.code);
        const room = rooms.get(code);
        if (!room) {
          sendJson(ws, { type: 'room:error', message: `Salon "${code || '?'}" introuvable.` });
          return;
        }
        if (room.players.size >= MAX_ROOM_PLAYERS && !room.players.has(meta.playerId)) {
          sendJson(ws, {
            type: 'room:error',
            message: `Ce salon est complet (${MAX_ROOM_PLAYERS}/${MAX_ROOM_PLAYERS} joueurs).`,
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
          player = createInitialPlayer(meta.playerId, name, skin, ws);
          room.players.set(player.id, player);
        } else {
          player.name = name;
          player.skin = skin;
          player.ws = ws;
        }
        assignSpawnSlots(room);
        meta.roomCode = code;
        sendRoomJoinedState(room, player);
        broadcastRoom(
          room,
          {
            type: 'player:joined',
            hostId: room.hostId,
            player: serializePlayer(player),
          },
          player.id,
        );

        if (room.players.size >= 2 && !room.hadMultiplayerMatch && room.roundPhase === 'playing') {
          room.hadMultiplayerMatch = true;
          room.roundNumber = 1;
          startRound(room, true, true);
        } else if (room.players.size >= 2 && room.roundPhase === 'playing' && !room.timerInterval) {
          startRoundTimer(room);
        }
        return;
      }

      if (msg.type === 'room:leave') {
        leaveCurrentRoom(ws);
        sendJson(ws, { type: 'room:left' });
        return;
      }

      if (!meta.roomCode) return;
      const room = rooms.get(meta.roomCode);
      if (!room) return;
      const sender = room.players.get(meta.playerId);
      if (!sender) return;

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
        if (room.roundPhase !== 'playing') return;
        const victimId = typeof msg.victimId === 'string' ? msg.victimId : '';
        const victim = room.players.get(victimId);
        const senderCanStillTrade =
          !sender.eliminated ||
          (room.pendingElimTimer !== null &&
            Date.now() - sender.eliminatedAt <= SIMULTANEOUS_ATTACK_GRACE_MS);
        if (!victim || victim.eliminated || victim.drivingCar || !senderCanStillTrade) return;

        const damage = Math.round(clampFinite(msg.damage, 1, MAX_PLAYER_PAIN, 15));
        const isHeadshot = Boolean(msg.isHeadshot);
        const weaponKind = typeof msg.weaponKind === 'string' ? msg.weaponKind.slice(0, 24) : 'weapon';

        victim.pain = Math.min(MAX_PLAYER_PAIN, victim.pain + damage);
        const eliminatedNow = victim.pain >= MAX_PLAYER_PAIN;

        if (eliminatedNow) {
          victim.eliminated = true;
          victim.eliminatedAt = Date.now();
          victim.drivingCar = false;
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
          maxPain: MAX_PLAYER_PAIN,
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
        if (room.roundPhase !== 'playing') return;
        if (sender.eliminated) return;
        const damage = Math.round(clampFinite(msg.damage, 1, MAX_PLAYER_PAIN, 10));
        const weaponKind =
          typeof msg.weaponKind === 'string' && msg.weaponKind.slice(0, 24) === 'minicar'
            ? 'minicar'
            : 'bomb';
        sender.pain = Math.min(MAX_PLAYER_PAIN, sender.pain + damage);
        const eliminatedNow = sender.pain >= MAX_PLAYER_PAIN;
        if (eliminatedNow) {
          sender.eliminated = true;
          sender.eliminatedAt = Date.now();
          sender.drivingCar = false;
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
          maxPain: MAX_PLAYER_PAIN,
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
      }
    });

    ws.on('close', () => {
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
