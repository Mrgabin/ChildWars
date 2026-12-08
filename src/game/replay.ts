export interface ReplayActorPose {
  id: string;
  name: string;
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
  heldKind: string | null;
  aiming: boolean;
  drivingCar?: boolean;
  drivingDrone?: boolean;
  ridingSheep?: boolean;
  pain: number;
  maxPain: number;
  eliminated: boolean;
}

export interface ReplayFrame {
  t: number;
  actors: Map<string, ReplayActorPose>;
}

export interface ReplayActionEvent {
  t: number;
  playerId: string;
  action: string;
  origin: [number, number, number];
  dir: [number, number, number];
}

export interface ReplayClip {
  killerId: string;
  killerName: string;
  victimName: string;
  weaponKind: string;
  isHeadshot: boolean;
  startT: number;
  endT: number;
  durationMs: number;
  startedAt: number;
  frames: ReplayFrame[];
  actions: ReplayActionEvent[];
  lastCursorT: number;
  triggeredActionIndices: Set<number>;
}

function lerpAngle(a: number, b: number, t: number): number {
  let diff = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}

/**
 * Maintains a rolling ~6.5s buffer of all players' poses and weapon actions
 * so every player can immediately view the killer's POV replay upon elimination.
 */
export class ReplayRecorder {
  private frames: ReplayFrame[] = [];
  private actions: ReplayActionEvent[] = [];
  private lastRecordTime = 0;

  private static readonly MAX_HISTORY_MS = 6500;
  private static readonly SAMPLE_INTERVAL_MS = 33;

  public recordFrame(nowMs: number, actors: ReplayActorPose[]): void {
    if (nowMs - this.lastRecordTime < ReplayRecorder.SAMPLE_INTERVAL_MS) return;
    this.lastRecordTime = nowMs;

    const map = new Map<string, ReplayActorPose>();
    for (const actor of actors) {
      map.set(actor.id, { ...actor });
    }
    this.frames.push({ t: nowMs, actors: map });
    this.prune(nowMs);
  }

  public recordAction(nowMs: number, ev: Omit<ReplayActionEvent, 't'>): void {
    this.actions.push({
      t: nowMs,
      playerId: ev.playerId,
      action: ev.action,
      origin: [ev.origin[0], ev.origin[1], ev.origin[2]],
      dir: [ev.dir[0], ev.dir[1], ev.dir[2]],
    });
    this.prune(nowMs);
  }

  private prune(nowMs: number): void {
    const cutoff = nowMs - ReplayRecorder.MAX_HISTORY_MS;
    while (this.frames.length > 0 && this.frames[0].t < cutoff) {
      this.frames.shift();
    }
    while (this.actions.length > 0 && this.actions[0].t < cutoff) {
      this.actions.shift();
    }
  }

  public clear(): void {
    this.frames = [];
    this.actions = [];
    this.lastRecordTime = 0;
  }

  public buildClip(params: {
    killerId: string;
    killerName: string;
    victimName: string;
    weaponKind: string;
    isHeadshot: boolean;
    durationMs: number;
    windowMs?: number;
  }): ReplayClip | null {
    if (this.frames.length === 0) return null;
    const nowMs = performance.now();
    const endT = this.frames[this.frames.length - 1].t;
    const windowMs = params.windowMs ?? 3600;
    const startT = Math.max(this.frames[0].t, endT - windowMs);

    const clipFrames = this.frames.filter((f) => f.t >= startT - 80 && f.t <= endT + 40);
    if (clipFrames.length === 0) return null;

    const clipActions = this.actions.filter((a) => a.t >= startT && a.t <= endT + 80);

    return {
      killerId: params.killerId,
      killerName: params.killerName,
      victimName: params.victimName,
      weaponKind: params.weaponKind,
      isHeadshot: params.isHeadshot,
      startT,
      endT,
      durationMs: Math.max(1200, params.durationMs),
      startedAt: nowMs,
      frames: clipFrames,
      actions: clipActions,
      lastCursorT: startT - 1,
      triggeredActionIndices: new Set<number>(),
    };
  }
}

export function sampleReplayClip(
  clip: ReplayClip,
  nowMs: number,
): {
  progress: number;
  actors: Map<string, ReplayActorPose>;
  killerPose: ReplayActorPose | null;
  dueActions: ReplayActionEvent[];
} {
  const rawProgress = Math.max(0, Math.min(1, (nowMs - clip.startedAt) / clip.durationMs));
  const cursorT = clip.startT + rawProgress * Math.max(1, clip.endT - clip.startT);

  const frames = clip.frames;
  let idxA = 0;
  for (let i = 0; i < frames.length; i++) {
    if (frames[i].t <= cursorT) idxA = i;
    else break;
  }
  const idxB = Math.min(frames.length - 1, idxA + 1);
  const fA = frames[idxA];
  const fB = frames[idxB];
  const span = Math.max(1, fB.t - fA.t);
  const alpha = fA === fB ? 0 : Math.max(0, Math.min(1, (cursorT - fA.t) / span));

  const actors = new Map<string, ReplayActorPose>();
  for (const [id, a] of fA.actors.entries()) {
    const b = fB.actors.get(id);
    if (!b) {
      actors.set(id, { ...a });
      continue;
    }
    actors.set(id, {
      ...b,
      x: a.x + (b.x - a.x) * alpha,
      y: a.y + (b.y - a.y) * alpha,
      z: a.z + (b.z - a.z) * alpha,
      vx: a.vx + (b.vx - a.vx) * alpha,
      vy: a.vy + (b.vy - a.vy) * alpha,
      vz: a.vz + (b.vz - a.vz) * alpha,
      yaw: lerpAngle(a.yaw, b.yaw, alpha),
      pitch: a.pitch + (b.pitch - a.pitch) * alpha,
    });
  }
  for (const [id, b] of fB.actors.entries()) {
    if (!actors.has(id)) {
      actors.set(id, { ...b });
    }
  }

  let killerPose: ReplayActorPose | null = actors.get(clip.killerId) ?? null;
  if (!killerPose) {
    for (let offset = 0; offset < frames.length; offset++) {
      const idxUp = Math.min(frames.length - 1, idxA + offset);
      const idxDown = Math.max(0, idxA - offset);
      const foundUp = frames[idxUp]?.actors.get(clip.killerId);
      if (foundUp) {
        killerPose = { ...foundUp };
        actors.set(clip.killerId, killerPose);
        break;
      }
      const foundDown = frames[idxDown]?.actors.get(clip.killerId);
      if (foundDown) {
        killerPose = { ...foundDown };
        actors.set(clip.killerId, killerPose);
        break;
      }
    }
  }

  const dueActions: ReplayActionEvent[] = [];
  for (let i = 0; i < clip.actions.length; i++) {
    if (clip.triggeredActionIndices.has(i)) continue;
    const act = clip.actions[i];
    if (act.t <= cursorT) {
      clip.triggeredActionIndices.add(i);
      dueActions.push(act);
    }
  }
  clip.lastCursorT = cursorT;

  return {
    progress: rawProgress,
    actors,
    killerPose,
    dueActions,
  };
}
