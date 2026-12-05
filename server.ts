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

interface ServerPlayer {
  id: string;
  name: string;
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
  pain: number;
  maxPain: number;
  eliminated: boolean;
  kills: number;
  deaths: number;
  headshots: number;
  ws: WebSocket;
  isAlive: boolean;
  respawnTimer: ReturnType<typeof setTimeout> | null;
}

interface Room {
  code: string;
  hostId: string;
  players: Map<string, ServerPlayer>;
  createdAt: number;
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
    pain: p.pain,
    maxPain: p.maxPain,
    eliminated: p.eliminated,
    kills: p.kills,
    deaths: p.deaths,
    headshots: p.headshots,
  };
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
    rooms.delete(room.code);
    return;
  }

  if (room.hostId === meta.playerId) {
    const nextHost = room.players.values().next().value;
    if (nextHost) {
      room.hostId = nextHost.id;
    }
  }

  broadcastRoom(room, {
    type: 'player:left',
    playerId: meta.playerId,
    hostId: room.hostId,
  });
}

function createInitialPlayer(id: string, name: string, ws: WebSocket): ServerPlayer {
  return {
    id,
    name,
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
    pain: 0,
    maxPain: MAX_PLAYER_PAIN,
    eliminated: false,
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
        const player = createInitialPlayer(meta.playerId, name, ws);
        const room: Room = {
          code,
          hostId: player.id,
          players: new Map([[player.id, player]]),
          createdAt: Date.now(),
        };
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
        let player = room.players.get(meta.playerId);
        if (!player) {
          player = createInitialPlayer(meta.playerId, name, ws);
          room.players.set(player.id, player);
        } else {
          player.name = name;
          player.ws = ws;
        }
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

      if (msg.type === 'player:state') {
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
        const victimId = typeof msg.victimId === 'string' ? msg.victimId : '';
        const victim = room.players.get(victimId);
        if (!victim || victim.eliminated || sender.eliminated) return;

        const damage = Math.round(clampFinite(msg.damage, 1, MAX_PLAYER_PAIN, 15));
        const isHeadshot = Boolean(msg.isHeadshot);
        const weaponKind = typeof msg.weaponKind === 'string' ? msg.weaponKind.slice(0, 24) : 'weapon';

        victim.pain = Math.min(MAX_PLAYER_PAIN, victim.pain + damage);
        const eliminatedNow = victim.pain >= MAX_PLAYER_PAIN;

        if (eliminatedNow) {
          victim.eliminated = true;
          victim.deaths += 1;
          if (sender.id !== victim.id) {
            sender.kills += 1;
            if (isHeadshot) sender.headshots += 1;
          }

          if (victim.respawnTimer) clearTimeout(victim.respawnTimer);
          const roomRef = room;
          const victimRef = victim;
          victim.respawnTimer = setTimeout(() => {
            victimRef.respawnTimer = null;
            if (!rooms.has(roomRef.code) || !roomRef.players.has(victimRef.id)) return;
            victimRef.pain = 0;
            victimRef.eliminated = false;
            broadcastRoom(roomRef, {
              type: 'player:respawned',
              playerId: victimRef.id,
              pain: 0,
            });
          }, RESPAWN_DELAY_MS);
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
        return;
      }

      if (msg.type === 'player:self_damage') {
        if (sender.eliminated) return;
        const damage = Math.round(clampFinite(msg.damage, 1, MAX_PLAYER_PAIN, 10));
        sender.pain = Math.min(MAX_PLAYER_PAIN, sender.pain + damage);
        const eliminatedNow = sender.pain >= MAX_PLAYER_PAIN;
        if (eliminatedNow) {
          sender.eliminated = true;
          sender.deaths += 1;
          if (sender.respawnTimer) clearTimeout(sender.respawnTimer);
          const roomRef = room;
          const selfRef = sender;
          sender.respawnTimer = setTimeout(() => {
            selfRef.respawnTimer = null;
            if (!rooms.has(roomRef.code) || !roomRef.players.has(selfRef.id)) return;
            selfRef.pain = 0;
            selfRef.eliminated = false;
            broadcastRoom(roomRef, {
              type: 'player:respawned',
              playerId: selfRef.id,
              pain: 0,
            });
          }, RESPAWN_DELAY_MS);
        }
        broadcastRoom(room, {
          type: 'player:hit',
          attackerId: sender.id,
          attackerName: sender.name,
          victimId: sender.id,
          victimName: sender.name,
          damage,
          isHeadshot: false,
          weaponKind: 'bomb',
          pain: sender.pain,
          maxPain: MAX_PLAYER_PAIN,
          eliminated: eliminatedNow,
          attackerKills: sender.kills,
          attackerHeadshots: sender.headshots,
          victimDeaths: sender.deaths,
        });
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
