import Peer, { type DataConnection } from 'peerjs';
import type { MultiplayerRoomState, RemotePlayerSnapshot } from './types';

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

export interface MultiplayerCallbacks {
  onStateChange: (state: MultiplayerRoomState) => void;
  onRemoteState: (player: RemotePlayerSnapshot) => void;
  onRosterSync: (players: RemotePlayerSnapshot[], selfId: string | null) => void;
  onRemoteRemoved: (playerId: string) => void;
  onRemoteAction: (ev: MultiplayerActionEvent) => void;
  onPlayerHit: (ev: MultiplayerHitEvent) => void;
  onPlayerRespawned: (playerId: string, pain: number) => void;
}

type TransportMode = 'unknown' | 'ws' | 'webrtc';

const MAX_ROOM_PLAYERS = 5;
const MAX_PLAYER_PAIN = 200;
const RESPAWN_DELAY_MS = 2000;
const ROOM_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const PEER_PREFIX = 'childwars-room-';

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

function createInitialSnapshot(id: string, name: string): RemotePlayerSnapshot {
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
  };
}

export class MultiplayerClient {
  private ws: WebSocket | null = null;
  private peer: Peer | null = null;
  private peerMode: 'none' | 'host' | 'guest' = 'none';
  private guestConn: DataConnection | null = null;
  private hostRoomCode = '';
  private hostSelfId = '';
  private hostPlayers = new Map<string, RemotePlayerSnapshot>();
  private hostConnections = new Map<string, DataConnection>();
  private hostRespawnTimers = new Map<string, number>();
  private peerConnectTimeout: number | null = null;
  private transportMode: TransportMode = 'unknown';
  private transportProbePromise: Promise<TransportMode> | null = null;

  private callbacks: MultiplayerCallbacks;
  private disposed = false;
  private reconnectTimer: number | null = null;
  private pendingAction:
    | { type: 'create'; name: string }
    | { type: 'join'; code: string; name: string }
    | null = null;

  public state: MultiplayerRoomState = {
    connected: false,
    connecting: false,
    roomCode: null,
    selfId: null,
    hostId: null,
    maxPlayers: MAX_ROOM_PLAYERS,
    players: [],
    error: null,
  };

  private playerName = 'Joueur';

  constructor(callbacks: MultiplayerCallbacks) {
    this.callbacks = callbacks;
  }

  public setPlayerName(name: string): void {
    const clean = sanitizeName(name);
    this.playerName = clean;
    if (this.state.roomCode) {
      this.send({ type: 'player:rename', name: clean });
    }
  }

  public createRoom(name: string): void {
    this.playerName = sanitizeName(name);
    this.pendingAction = { type: 'create', name: this.playerName };
    this.state = { ...this.state, error: null };
    void this.connectAndDispatch();
  }

  public joinRoom(code: string, name: string): void {
    const cleanCode = sanitizeRoomCode(code);
    if (!cleanCode) {
      this.state = { ...this.state, error: 'Entrez un code de salon valide.' };
      this.callbacks.onStateChange({ ...this.state });
      return;
    }
    this.playerName = sanitizeName(name);
    this.pendingAction = { type: 'join', code: cleanCode, name: this.playerName };
    this.state = { ...this.state, error: null };
    void this.connectAndDispatch();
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
    this.state = {
      ...this.state,
      connected: this.ws?.readyState === WebSocket.OPEN,
      connecting: false,
      roomCode: null,
      selfId: null,
      hostId: null,
      players: [],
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
        this.pendingAction = { type: 'join', code: activeRoom, name: this.playerName };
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

  private cleanupPeer(): void {
    if (this.peerConnectTimeout !== null) {
      clearTimeout(this.peerConnectTimeout);
      this.peerConnectTimeout = null;
    }
    for (const timer of this.hostRespawnTimers.values()) {
      clearTimeout(timer);
    }
    this.hostRespawnTimers.clear();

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

    if (act.type === 'create') {
      this.startPeerHost(act.name, 0);
    } else {
      this.startPeerGuest(act.code, act.name);
    }
  }

  private startPeerHost(name: string, attempt: number): void {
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
      const selfPlayer = createInitialSnapshot(id, name);
      this.hostPlayers.set(id, selfPlayer);

      this.state = { ...this.state, connected: true, connecting: false, error: null };
      this.handleMessage({
        type: 'room:state',
        code,
        selfId: id,
        hostId: id,
        maxPlayers: MAX_ROOM_PLAYERS,
        players: [{ ...selfPlayer }],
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
        this.startPeerHost(name, attempt + 1);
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

  private removeHostGuest(guestId: string): void {
    const timer = this.hostRespawnTimers.get(guestId);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.hostRespawnTimers.delete(guestId);
    }
    this.hostConnections.delete(guestId);
    if (!this.hostPlayers.has(guestId)) return;
    this.hostPlayers.delete(guestId);

    this.broadcastHost({
      type: 'player:left',
      playerId: guestId,
      hostId: this.hostSelfId,
    });
  }

  private handleHostIncomingMessage(
    senderId: string,
    senderConn: DataConnection | null,
    msg: Record<string, unknown>,
  ): void {
    if (msg.type === 'room:join') {
      if (!senderConn) return;
      if (this.hostPlayers.size >= MAX_ROOM_PLAYERS && !this.hostPlayers.has(senderId)) {
        this.sendToPeerConn(senderConn, {
          type: 'room:error',
          message: `Ce salon est complet (${MAX_ROOM_PLAYERS}/${MAX_ROOM_PLAYERS} joueurs).`,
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
      let player = this.hostPlayers.get(senderId);
      if (!player) {
        player = createInitialSnapshot(senderId, name);
        this.hostPlayers.set(senderId, player);
      } else {
        player.name = name;
      }
      this.hostConnections.set(senderId, senderConn);

      this.sendToPeerConn(senderConn, {
        type: 'room:state',
        code: this.hostRoomCode,
        selfId: senderId,
        hostId: this.hostSelfId,
        maxPlayers: MAX_ROOM_PLAYERS,
        players: Array.from(this.hostPlayers.values()).map((p) => ({ ...p })),
      });

      this.broadcastHost(
        {
          type: 'player:joined',
          hostId: this.hostSelfId,
          player: { ...player },
        },
        senderId,
      );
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

    if (msg.type === 'player:rename') {
      sender.name = sanitizeName(msg.name);
      this.broadcastHost({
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
      sender.heldKind = typeof msg.heldKind === 'string' ? msg.heldKind.slice(0, 24) : null;
      sender.aiming = Boolean(msg.aiming);

      this.broadcastHost(
        {
          type: 'player:state',
          player: { ...sender },
        },
        sender.id,
      );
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
      const victimId = typeof msg.victimId === 'string' ? msg.victimId : '';
      const victim = this.hostPlayers.get(victimId);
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
        this.scheduleHostRespawn(victim);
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
        this.scheduleHostRespawn(sender);
      }

      this.broadcastHost({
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
      this.broadcastHost({
        type: 'player:respawned',
        playerId: current.id,
        pain: 0,
      });
    }, RESPAWN_DELAY_MS);
    this.hostRespawnTimers.set(victim.id, timer);
  }

  private startPeerGuest(code: string, name: string): void {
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
        this.sendToPeerConn(conn, { type: 'room:join', code, name });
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
      this.send({ type: 'room:create', name: act.name });
    } else {
      this.send({ type: 'room:join', code: act.code, name: act.name });
    }
  }

  private handleMessage(msg: Record<string, unknown>): void {
    if (msg.type === 'room:error') {
      this.state = {
        ...this.state,
        error: typeof msg.message === 'string' ? msg.message : 'Erreur de salon.',
      };
      this.callbacks.onStateChange({ ...this.state });
      return;
    }

    if (msg.type === 'room:left') {
      this.state = {
        ...this.state,
        roomCode: null,
        selfId: null,
        hostId: null,
        players: [],
      };
      this.syncUrlRoomParam(null);
      this.callbacks.onRosterSync([], null);
      this.callbacks.onStateChange({ ...this.state });
      return;
    }

    if (msg.type === 'room:state') {
      const code = String(msg.code ?? '');
      const selfId = String(msg.selfId ?? '');
      const hostId = String(msg.hostId ?? '');
      const maxPlayers = Number(msg.maxPlayers ?? MAX_ROOM_PLAYERS);
      const players = Array.isArray(msg.players)
        ? (msg.players as RemotePlayerSnapshot[])
        : [];
      this.state = {
        ...this.state,
        roomCode: code,
        selfId,
        hostId,
        maxPlayers,
        players,
        error: null,
      };
      this.syncUrlRoomParam(code);
      this.callbacks.onRosterSync(players, selfId);
      this.callbacks.onStateChange({ ...this.state });
      return;
    }

    if (msg.type === 'player:joined') {
      const player = msg.player as RemotePlayerSnapshot | undefined;
      if (!player) return;
      const exists = this.state.players.some((p) => p.id === player.id);
      const nextPlayers = exists
        ? this.state.players.map((p) => (p.id === player.id ? player : p))
        : [...this.state.players, player];
      this.state = {
        ...this.state,
        hostId: typeof msg.hostId === 'string' ? msg.hostId : this.state.hostId,
        players: nextPlayers,
      };
      this.callbacks.onRemoteState(player);
      this.callbacks.onStateChange({ ...this.state });
      return;
    }

    if (msg.type === 'player:left') {
      const playerId = String(msg.playerId ?? '');
      const nextPlayers = this.state.players.filter((p) => p.id !== playerId);
      this.state = {
        ...this.state,
        hostId: typeof msg.hostId === 'string' ? msg.hostId : this.state.hostId,
        players: nextPlayers,
      };
      this.callbacks.onRemoteRemoved(playerId);
      this.callbacks.onStateChange({ ...this.state });
      return;
    }

    if (msg.type === 'player:renamed') {
      const playerId = String(msg.playerId ?? '');
      const name = String(msg.name ?? '');
      this.state = {
        ...this.state,
        players: this.state.players.map((p) => (p.id === playerId ? { ...p, name } : p)),
      };
      const found = this.state.players.find((p) => p.id === playerId);
      if (found && playerId !== this.state.selfId) {
        this.callbacks.onRemoteState(found);
      }
      this.callbacks.onStateChange({ ...this.state });
      return;
    }

    if (msg.type === 'player:state') {
      const player = msg.player as RemotePlayerSnapshot | undefined;
      if (!player) return;
      this.state = {
        ...this.state,
        players: this.state.players.map((p) => (p.id === player.id ? player : p)),
      };
      if (player.id !== this.state.selfId) {
        this.callbacks.onRemoteState(player);
      }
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
    }
  }

  public sendLocalState(payload: {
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
  }): void {
    if (!this.state.roomCode) return;
    this.send({ type: 'player:state', ...payload });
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

  public sendSelfDamage(damage: number): void {
    if (!this.state.roomCode) return;
    this.send({ type: 'player:self_damage', damage });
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
