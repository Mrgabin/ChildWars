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

export class MultiplayerClient {
  private ws: WebSocket | null = null;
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
    maxPlayers: 5,
    players: [],
    error: null,
  };

  private playerName = 'Joueur';

  constructor(callbacks: MultiplayerCallbacks) {
    this.callbacks = callbacks;
  }

  public setPlayerName(name: string): void {
    const clean = name.trim().slice(0, 16) || 'Joueur';
    this.playerName = clean;
    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.state.roomCode) {
      this.send({ type: 'player:rename', name: clean });
    }
  }

  public createRoom(name: string): void {
    this.playerName = name.trim().slice(0, 16) || 'Joueur';
    this.pendingAction = { type: 'create', name: this.playerName };
    this.state = { ...this.state, error: null };
    this.connectAndDispatch();
  }

  public joinRoom(code: string, name: string): void {
    const cleanCode = code.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
    if (!cleanCode) {
      this.state = { ...this.state, error: 'Entrez un code de salon valide.' };
      this.callbacks.onStateChange({ ...this.state });
      return;
    }
    this.playerName = name.trim().slice(0, 16) || 'Joueur';
    this.pendingAction = { type: 'join', code: cleanCode, name: this.playerName };
    this.state = { ...this.state, error: null };
    this.connectAndDispatch();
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
    this.state = {
      ...this.state,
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

  private connectAndDispatch(): void {
    if (this.disposed) return;

    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.flushPendingAction();
      return;
    }
    if (this.ws && this.ws.readyState === WebSocket.CONNECTING) {
      this.callbacks.onStateChange({ ...this.state, connecting: true });
      return;
    }

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${window.location.host}/ws`;
    this.state = { ...this.state, connecting: true };
    this.callbacks.onStateChange({ ...this.state });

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
          this.connectAndDispatch();
        }, 1600);
      }
    };

    ws.onerror = () => {
      // Handled by onclose
    };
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
      const maxPlayers = Number(msg.maxPlayers ?? 5);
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

  private send(data: unknown): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(data));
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
  }
}
