import {
  fetchCachedAssetBytes,
  getCachedMediaUrl,
  warmWebCacheUrls,
} from './assetCache';
import type { BombVariantId } from './bombVariants';
import type { AudioVolumes, MapId } from './types';
import accroupieUrl from './song/DiningRoom/AccroupieDiningRoom.wav?url';
import courirUrl from './song/DiningRoom/CourirDiningRoom.wav?url';
import familyDinnerUrl from './song/DiningRoom/Parents.DiningRoom.wav?url';
import marcheUrl from './song/DiningRoom/MarcheDiningRoom.wav?url';
import sautDecollageUrl from './song/DiningRoom/sautDiningRoom/saut décollage.mp4?url';
import land1Url from './song/DiningRoom/sautDiningRoom/Untitled Project (1).mp4?url';
import land2Url from './song/DiningRoom/sautDiningRoom/Untitled Project (2).mp4?url';
import land3Url from './song/DiningRoom/sautDiningRoom/Untitled Project (3).mp4?url';
import land4Url from './song/DiningRoom/sautDiningRoom/Untitled Project (4).mp4?url';
import land5Url from './song/DiningRoom/sautDiningRoom/Untitled Project (5).mp4?url';
import dropUrl from './song/drop.mp4?url';
import watergunEquipUrl from './song/watergun/Équipement du watergun.mp4?url';
import watergunReloadUrl from './song/watergun/Un rechargement pistolet à haut.mp4?url';
import watergunShootUrl from './song/watergun/tire.mp4?url';
import woodgunReloadUrl from './song/woodgun/recharge.mp4?url';
import woodgunShootUrl from './song/woodgun/tire.mp4?url';
import nerfReloadUrl from './song/nerf/recharge.mp4?url';
import nerfShoot1Url from './song/nerf/Untitled Project (1).mp4?url';
import nerfShoot2Url from './song/nerf/Untitled Project (2).mp4?url';
import nerfShoot3Url from './song/nerf/Untitled Project (3).mp4?url';
import nerfShoot4Url from './song/nerf/Untitled Project (4).mp4?url';
import nerfShoot5Url from './song/nerf/Untitled Project (5).mp4?url';
import bombExplosionUrl from './song/bomb/Explosion.mp4?url';
import whistleblowUrl from './song/whistleblow.mp4?url';
import recupeUrl from './song/recupe.mp4?url';

const musicModules = import.meta.glob('./song/music/*.{mp4,mp3,wav,ogg,m4a,webm}', {
  eager: true,
  query: '?url',
  import: 'default',
}) as Record<string, string>;

export type MovementAudioMode = 'idle' | 'walk' | 'sprint' | 'crouch';

export const DEFAULT_AUDIO_VOLUMES: AudioVolumes = {
  ambiance: 0.75,
  musique: 0.7,
  armes: 1.0,
  objets: 1.0,
  mouvements: 1.0,
};

const CORE_SFX_URLS = [
  marcheUrl,
  courirUrl,
  accroupieUrl,
  sautDecollageUrl,
  land1Url,
  land2Url,
  land3Url,
  land4Url,
  land5Url,
  whistleblowUrl,
  dropUrl,
  recupeUrl,
];

const WATERGUN_SFX_URLS = [watergunEquipUrl, watergunReloadUrl, watergunShootUrl];
const WOODGUN_SFX_URLS = [woodgunReloadUrl, woodgunShootUrl];
const NERFGUN_SFX_URLS = [
  nerfReloadUrl,
  nerfShoot1Url,
  nerfShoot2Url,
  nerfShoot3Url,
  nerfShoot4Url,
  nerfShoot5Url,
];
const BOMB_SFX_URLS = [bombExplosionUrl];

/**
 * Manages ambient loop, movement loops, jump/landing clips, and item/weapon SFX.
 * Uses Web Audio API AudioBuffers for all SFX and movement loops so rapid shots
 * while running/jumping never drop or get throttled by HTMLMediaElement limits.
 */
export class SoundEngine {
  private ambientAudio: HTMLAudioElement | null = null;
  private musicTracks: HTMLAudioElement[] = [];
  private currentMusic: HTMLAudioElement | null = null;

  // Lightweight fallback HTMLAudioElements only used before WebAudio buffer decoding finishes
  private fallbackWalkAudio: HTMLAudioElement | null = null;
  private fallbackSprintAudio: HTMLAudioElement | null = null;
  private fallbackCrouchAudio: HTMLAudioElement | null = null;
  private fallbackOneShots = new Map<string, HTMLAudioElement[]>();
  private fallbackCursor = new Map<string, number>();

  private volumes: AudioVolumes = { ...DEFAULT_AUDIO_VOLUMES };
  private baseVolumes = new WeakMap<HTMLAudioElement, number>();
  private lastLandIndex = -1;
  private lastNerfShootIndex = -1;
  private unlocked = false;
  private ambientDesired = false;
  private currentMapId: MapId = 'diningroom';
  private pendingWhistle = false;
  private disposed = false;
  private currentMode: MovementAudioMode = 'idle';

  private sfxCtx: AudioContext | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private rawBuffers = new Map<string, ArrayBuffer>();
  private decodedBuffers = new Map<string, AudioBuffer>();
  private fetchingUrls = new Map<string, Promise<boolean>>();
  private decodingUrls = new Set<string>();
  private musicCached = false;

  private activeSfxUrls: string[] = [...CORE_SFX_URLS, familyDinnerUrl];

  private activeAmbientSource: AudioBufferSourceNode | null = null;
  private activeAmbientGain: GainNode | null = null;

  private activeMoveSource: AudioBufferSourceNode | null = null;
  private activeMoveGain: GainNode | null = null;
  private activeMoveMode: MovementAudioMode = 'idle';
  private moveSyncToken = 0;

  private carMotorOsc: OscillatorNode | null = null;
  private carMotorSubOsc: OscillatorNode | null = null;
  private carMotorFilter: BiquadFilterNode | null = null;
  private carMotorGain: GainNode | null = null;

  private droneOsc: OscillatorNode | null = null;
  private droneSubOsc: OscillatorNode | null = null;
  private droneLfo: OscillatorNode | null = null;
  private droneLfoGain: GainNode | null = null;
  private droneFilter: BiquadFilterNode | null = null;
  private droneGain: GainNode | null = null;

  constructor() {
    if (typeof window !== 'undefined') {
      this.ambientAudio = this.createTrack(familyDinnerUrl, true, this.volumes.ambiance);
      const musicUrls = Object.values(musicModules);
      this.musicTracks = musicUrls.map((url) => {
        const track = this.createTrack(url, false, this.volumes.musique);
        track.addEventListener('ended', () => {
          if (this.disposed || !this.ambientDesired || this.currentMusic !== track) return;
          this.startRandomMusic();
        });
        return track;
      });

      this.fallbackWalkAudio = this.createTrack(marcheUrl, true, this.volumes.mouvements);
      this.fallbackSprintAudio = this.createTrack(courirUrl, true, this.volumes.mouvements);
      this.fallbackCrouchAudio = this.createTrack(accroupieUrl, true, this.volumes.mouvements);
    }
  }

  public async preloadRequiredSfx(opts?: {
    allowWatergun?: boolean;
    allowWoodgun?: boolean;
    allowNerfgun?: boolean;
    allowBomb?: boolean;
    mapId?: MapId;
  }): Promise<{ fromCacheCount: number; totalCount: number }> {
    if (opts?.mapId) {
      this.setMapId(opts.mapId);
    }
    const urls = [...CORE_SFX_URLS];
    if (this.currentMapId === 'diningroom') {
      urls.push(familyDinnerUrl);
    }
    if (opts?.allowWatergun) urls.push(...WATERGUN_SFX_URLS);
    if (opts?.allowWoodgun) urls.push(...WOODGUN_SFX_URLS);
    if (opts?.allowNerfgun) urls.push(...NERFGUN_SFX_URLS);
    if (opts?.allowBomb) urls.push(...BOMB_SFX_URLS);
    this.activeSfxUrls = urls;
    const results = await Promise.all(urls.map((url) => this.prefetchRawBytes(url)));
    let fromCacheCount = 0;
    for (const hit of results) {
      if (hit) fromCacheCount++;
    }
    return { fromCacheCount, totalCount: urls.length };
  }

  public setMapId(mapId: MapId): void {
    this.currentMapId = mapId;
    if (mapId === 'diningroom' && !this.activeSfxUrls.includes(familyDinnerUrl)) {
      this.activeSfxUrls.push(familyDinnerUrl);
      void this.prefetchRawBytes(familyDinnerUrl);
    }
    this.syncAmbientPlayback();
  }

  public warmMusicCacheInBackground(): void {
    if (this.disposed || this.musicCached) return;
    this.musicCached = true;
    const urls = [familyDinnerUrl, ...Object.values(musicModules)];
    void warmWebCacheUrls(urls, 2);
  }

  private prefetchRawBytes(url: string): Promise<boolean> {
    if (this.disposed || this.rawBuffers.has(url) || this.decodedBuffers.has(url)) {
      return Promise.resolve(true);
    }
    const existing = this.fetchingUrls.get(url);
    if (existing) return existing;

    const job = (async (): Promise<boolean> => {
      try {
        const { buffer, fromCache } = await fetchCachedAssetBytes(url);
        if (this.disposed) return fromCache;
        this.rawBuffers.set(url, buffer);
        if (this.sfxCtx) {
          void this.decodeCachedUrl(url);
        }
        return fromCache;
      } catch {
        // Fallback HTMLAudio remains available
        return false;
      } finally {
        this.fetchingUrls.delete(url);
      }
    })();

    this.fetchingUrls.set(url, job);
    return job;
  }

  private async decodeCachedUrl(url: string): Promise<void> {
    if (this.disposed || !this.sfxCtx || this.decodedBuffers.has(url) || this.decodingUrls.has(url)) {
      return;
    }
    const raw = this.rawBuffers.get(url);
    if (!raw) {
      void this.prefetchRawBytes(url);
      return;
    }
    this.decodingUrls.add(url);
    try {
      const decoded = await this.sfxCtx.decodeAudioData(raw.slice(0));
      if (!this.disposed) {
        this.decodedBuffers.set(url, decoded);
        this.rawBuffers.delete(url);
        if (url === familyDinnerUrl) {
          this.syncAmbientPlayback();
        } else if (
          this.currentMode !== 'idle' &&
          this.activeMoveMode === this.currentMode &&
          !this.activeMoveSource
        ) {
          this.syncMovementLoop();
        }
      }
    } catch {
      // Keep fallback HTMLAudio if browser fails to decode this asset via WebAudio
    } finally {
      this.decodingUrls.delete(url);
    }
  }

  private createTrack(url: string, loop: boolean, volume: number): HTMLAudioElement {
    const el = new Audio(url);
    el.loop = loop;
    el.preload = 'auto';
    el.volume = volume;
    this.baseVolumes.set(el, volume);
    void getCachedMediaUrl(url).then((cachedUrl) => {
      if (this.disposed || cachedUrl === url || !el.paused) return;
      el.src = cachedUrl;
    });
    return el;
  }

  public setVolumes(next: AudioVolumes): void {
    this.volumes = { ...next };
    this.applyTrackVolume(this.ambientAudio, this.volumes.ambiance);
    if (this.activeAmbientGain && this.sfxCtx) {
      this.activeAmbientGain.gain.setTargetAtTime(
        Math.max(0, Math.min(2.4, this.volumes.ambiance * 2.2)),
        this.sfxCtx.currentTime,
        0.03,
      );
    }
    for (const el of this.musicTracks) {
      this.applyTrackVolume(el, this.volumes.musique);
    }
    this.applyTrackVolume(this.fallbackWalkAudio, this.volumes.mouvements);
    this.applyTrackVolume(this.fallbackSprintAudio, this.volumes.mouvements);
    this.applyTrackVolume(this.fallbackCrouchAudio, this.volumes.mouvements);
    if (this.activeMoveGain && this.sfxCtx) {
      this.activeMoveGain.gain.setTargetAtTime(
        Math.max(0, Math.min(1, this.volumes.mouvements)),
        this.sfxCtx.currentTime,
        0.015,
      );
    }
  }

  private applyTrackVolume(el: HTMLAudioElement | null, volume: number): void {
    if (!el) return;
    const clamped = Math.max(0, Math.min(1, volume));
    this.baseVolumes.set(el, clamped);
    el.volume = clamped;
  }

  private startRandomMusic(): void {
    if (this.disposed || !this.ambientDesired || this.musicTracks.length === 0) return;
    const idx = Math.floor(Math.random() * this.musicTracks.length);
    const next = this.musicTracks[idx];
    if (this.currentMusic && this.currentMusic !== next) {
      this.currentMusic.pause();
      this.currentMusic.currentTime = 0;
    }
    this.currentMusic = next;
    next.currentTime = 0;
    next.volume = this.baseVolumes.get(next) ?? this.volumes.musique;
    const p = next.play();
    if (p && typeof p.catch === 'function') {
      p.catch(() => {
        // Will start on first user gesture via unlock()
      });
    }
  }

  private stopWebAudioAmbient(): void {
    if (this.activeAmbientSource) {
      try {
        this.activeAmbientSource.stop();
        this.activeAmbientSource.disconnect();
      } catch {
        // Ignore
      }
      this.activeAmbientSource = null;
    }
    if (this.activeAmbientGain) {
      try {
        this.activeAmbientGain.disconnect();
      } catch {
        // Ignore
      }
      this.activeAmbientGain = null;
    }
  }

  private syncAmbientPlayback(): void {
    const shouldPlayDiningAmbient =
      !this.disposed && this.ambientDesired && this.currentMapId === 'diningroom';

    if (!shouldPlayDiningAmbient) {
      this.stopWebAudioAmbient();
      this.pauseTrack(this.ambientAudio);
      return;
    }

    const ctx = this.sfxCtx;
    const buf = this.decodedBuffers.get(familyDinnerUrl);
    if (ctx && buf && ctx.state === 'running') {
      this.pauseTrack(this.ambientAudio);
      if (!this.activeAmbientSource) {
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.loop = true;
        const gain = ctx.createGain();
        // Parents.DiningRoom.wav sits at -30.6 dB mean vs -15.5 dB music; boost gently so DiningRoom ambiance stays audible
        gain.gain.setValueAtTime(
          Math.max(0, Math.min(2.4, this.volumes.ambiance * 2.2)),
          ctx.currentTime,
        );
        src.connect(gain);
        gain.connect(ctx.destination);
        src.start(0);
        this.activeAmbientSource = src;
        this.activeAmbientGain = gain;
      } else if (this.activeAmbientGain) {
        this.activeAmbientGain.gain.setTargetAtTime(
          Math.max(0, Math.min(2.4, this.volumes.ambiance * 2.2)),
          ctx.currentTime,
          0.03,
        );
      }
      return;
    }

    if (this.ambientAudio && this.ambientAudio.paused) {
      const p = this.ambientAudio.play();
      if (p && typeof p.catch === 'function') {
        p.catch(() => {});
      }
    }
  }

  public setAmbientPlaying(active: boolean): void {
    this.ambientDesired = active;
    this.syncAmbientPlayback();
    if (active) {
      if (!this.currentMusic) {
        this.startRandomMusic();
      } else if (this.currentMusic.paused) {
        this.playTrack(this.currentMusic);
      }
    } else {
      this.pauseTrack(this.currentMusic);
    }
  }

  public unlock(): void {
    if (this.ambientDesired) {
      if (!this.currentMusic) {
        this.startRandomMusic();
      } else if (this.currentMusic.paused) {
        this.playTrack(this.currentMusic);
      }
    }

    const ctx = this.ensureSfxContext();
    if (ctx) {
      for (const url of this.activeSfxUrls) {
        if (!this.decodedBuffers.has(url)) {
          void this.decodeCachedUrl(url);
        }
      }
      if (ctx.state === 'running') {
        this.syncAmbientPlayback();
      } else {
        ctx
          .resume()
          .then(() => {
            if (!this.disposed) this.syncAmbientPlayback();
          })
          .catch(() => {});
      }
      if (this.pendingWhistle) {
        if (ctx.state === 'running') {
          this.pendingWhistle = false;
          this.playWhistle();
        } else {
          ctx
            .resume()
            .then(() => {
              if (!this.disposed && this.pendingWhistle && ctx.state === 'running') {
                this.pendingWhistle = false;
                this.playWhistle();
              }
            })
            .catch(() => {});
        }
      }
    } else {
      this.syncAmbientPlayback();
      if (this.pendingWhistle) {
        this.pendingWhistle = false;
        this.playWhistle();
      }
    }

    if (this.unlocked) return;
    this.unlocked = true;
    this.syncMovementLoop();
  }

  private ensureSfxContext(): AudioContext | null {
    if (typeof window === 'undefined' || this.disposed) return null;
    if (!this.sfxCtx) {
      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return null;
      this.sfxCtx = new Ctx({ latencyHint: 'interactive' });
      const length = Math.floor(this.sfxCtx.sampleRate * 1.6);
      const buffer = this.sfxCtx.createBuffer(1, length, this.sfxCtx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < length; i++) {
        data[i] = Math.random() * 2 - 1;
      }
      this.noiseBuffer = buffer;
      for (const url of this.activeSfxUrls) {
        void this.decodeCachedUrl(url);
      }
    }
    if (this.sfxCtx.state === 'suspended') {
      this.sfxCtx.resume().catch(() => {});
    }
    return this.sfxCtx;
  }

  private playDecodedOrFallback(url: string, volume: number): void {
    const clampedVol = Math.max(0, Math.min(1, volume));
    if (clampedVol <= 0.001 || this.disposed) return;

    const ctx = this.ensureSfxContext();
    const buffer = this.decodedBuffers.get(url);
    if (ctx && buffer) {
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(clampedVol, ctx.currentTime);
      src.connect(gain);
      gain.connect(ctx.destination);
      src.start(0);
      return;
    }

    // Fallback while buffer finishes decoding
    if (ctx && !this.decodedBuffers.has(url)) {
      void this.decodeCachedUrl(url);
    }
    let pool = this.fallbackOneShots.get(url);
    if (!pool) {
      pool = Array.from({ length: 4 }, () => this.createTrack(url, false, clampedVol));
      this.fallbackOneShots.set(url, pool);
    }
    let chosen = pool.find((el) => el.paused || el.ended);
    if (!chosen) {
      const idx = this.fallbackCursor.get(url) ?? 0;
      chosen = pool[idx % pool.length];
      this.fallbackCursor.set(url, idx + 1);
    }
    chosen.volume = clampedVol;
    chosen.currentTime = 0;
    const p = chosen.play();
    if (p && typeof p.catch === 'function') {
      p.catch(() => {});
    }
  }

  private stopWebAudioMovement(): void {
    if (this.activeMoveSource) {
      try {
        this.activeMoveSource.stop();
        this.activeMoveSource.disconnect();
      } catch {
        // Ignore if already stopped
      }
      this.activeMoveSource = null;
    }
    if (this.activeMoveGain) {
      try {
        this.activeMoveGain.disconnect();
      } catch {
        // Ignore
      }
      this.activeMoveGain = null;
    }
  }

  private syncMovementLoop(): void {
    const token = ++this.moveSyncToken;
    this.stopWebAudioMovement();
    this.pauseTrack(this.fallbackWalkAudio);
    this.pauseTrack(this.fallbackSprintAudio);
    this.pauseTrack(this.fallbackCrouchAudio);

    if (!this.unlocked || this.disposed) {
      this.activeMoveMode = 'idle';
      return;
    }
    const mode = this.currentMode;
    this.activeMoveMode = mode;
    if (mode === 'idle') return;

    const url =
      mode === 'walk' ? marcheUrl : mode === 'sprint' ? courirUrl : accroupieUrl;
    const ctx = this.ensureSfxContext();
    const buf = this.decodedBuffers.get(url);

    if (ctx && buf) {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(Math.max(0, Math.min(1, this.volumes.mouvements)), ctx.currentTime);
      src.connect(gain);
      gain.connect(ctx.destination);
      src.start(0);
      this.activeMoveSource = src;
      this.activeMoveGain = gain;
      return;
    }

    const fallbackEl =
      mode === 'walk'
        ? this.fallbackWalkAudio
        : mode === 'sprint'
          ? this.fallbackSprintAudio
          : this.fallbackCrouchAudio;
    if (!fallbackEl) return;
    const p = fallbackEl.play();
    if (p && typeof p.then === 'function') {
      p.then(() => {
        if (this.disposed || token !== this.moveSyncToken || this.currentMode !== mode) {
          fallbackEl.pause();
          fallbackEl.currentTime = 0;
        }
      }).catch(() => {});
    }
  }

  public updateMovementAudio(mode: MovementAudioMode): void {
    if (mode === this.currentMode) return;
    this.currentMode = mode;
    if (!this.unlocked) {
      if (mode === 'idle') this.stopMovement();
      return;
    }
    this.syncMovementLoop();
  }

  public playJumpTakeoff(): void {
    if (!this.unlocked) return;
    this.playDecodedOrFallback(sautDecollageUrl, this.volumes.mouvements);
  }

  public playJumpLand(): void {
    const landUrls = [land1Url, land2Url, land3Url, land4Url, land5Url];
    if (!this.unlocked || landUrls.length === 0) return;
    let idx = Math.floor(Math.random() * landUrls.length);
    if (landUrls.length > 1 && idx === this.lastLandIndex) {
      idx =
        (idx + 1 + Math.floor(Math.random() * (landUrls.length - 1))) %
        landUrls.length;
    }
    this.lastLandIndex = idx;
    this.playDecodedOrFallback(landUrls[idx], this.volumes.mouvements);
  }

  public playWatergunEquip(): void {
    this.playDecodedOrFallback(watergunEquipUrl, this.volumes.armes);
  }

  public playWatergunReload(): void {
    this.playDecodedOrFallback(watergunReloadUrl, this.volumes.armes);
  }

  public playWatergunShoot(): void {
    this.playDecodedOrFallback(watergunShootUrl, this.volumes.armes);
  }

  public playWoodgunReload(): void {
    this.playDecodedOrFallback(woodgunReloadUrl, this.volumes.armes);
  }

  public playWoodgunShoot(): void {
    this.playDecodedOrFallback(woodgunShootUrl, this.volumes.armes);
  }

  public playDrop(): void {
    this.playDecodedOrFallback(dropUrl, this.volumes.objets);
  }

  public playRecupe(): void {
    this.playDecodedOrFallback(recupeUrl, this.volumes.objets);
  }

  public playKnifeSlash(hit = false): void {
    const ctx = this.ensureSfxContext();
    if (!ctx || !this.noiseBuffer) return;
    const vol = Math.max(0, Math.min(1, this.volumes.armes));
    if (vol <= 0.001) return;

    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.setValueAtTime(1.8, now);
    filter.frequency.setValueAtTime(1600, now);
    filter.frequency.exponentialRampToValueAtTime(380, now + 0.14);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.28 * vol, now + 0.025);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    src.start(now);
    src.stop(now + 0.17);

    if (hit) {
      const thud = ctx.createOscillator();
      const thudGain = ctx.createGain();
      thud.type = 'triangle';
      thud.frequency.setValueAtTime(190, now);
      thud.frequency.exponentialRampToValueAtTime(65, now + 0.09);
      thudGain.gain.setValueAtTime(0.32 * vol, now);
      thudGain.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
      thud.connect(thudGain);
      thudGain.connect(ctx.destination);
      thud.start(now);
      thud.stop(now + 0.11);
    }
  }

  public playBombArm(): void {
    const ctx = this.ensureSfxContext();
    if (!ctx) return;
    const vol = Math.max(0, Math.min(1, this.volumes.armes));
    if (vol <= 0.001) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(920, now);
    osc.frequency.exponentialRampToValueAtTime(1480, now + 0.045);
    gain.gain.setValueAtTime(0.14 * vol, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.09);
  }

  public playBombTick(urgent = false): void {
    const ctx = this.ensureSfxContext();
    if (!ctx) return;
    const vol = Math.max(0, Math.min(1, this.volumes.armes));
    if (vol <= 0.001) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(urgent ? 1320 : 880, now);
    gain.gain.setValueAtTime((urgent ? 0.12 : 0.07) * vol, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.045);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.05);
  }

  public playBombExplosion(): void {
    this.playDecodedOrFallback(bombExplosionUrl, this.volumes.armes);
  }

  public playCarActivate(): void {
    const ctx = this.ensureSfxContext();
    if (!ctx) return;
    const vol = Math.max(0, Math.min(1, this.volumes.objets));
    if (vol <= 0.001) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(520, now);
    osc.frequency.exponentialRampToValueAtTime(980, now + 0.08);
    osc.frequency.setValueAtTime(1180, now + 0.09);
    osc.frequency.exponentialRampToValueAtTime(1560, now + 0.16);
    gain.gain.setValueAtTime(0.18 * vol, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.21);
  }

  public updateCarMotorAudio(active: boolean, speedRatio: number): void {
    if (!active || !this.unlocked || this.disposed) {
      this.stopCarMotorAudio();
      return;
    }
    const vol = Math.max(0, Math.min(1, this.volumes.objets));
    if (vol <= 0.001) {
      this.stopCarMotorAudio();
      return;
    }
    const ctx = this.ensureSfxContext();
    if (!ctx) return;

    const ratio = Math.max(0, Math.min(1.2, speedRatio));
    const now = ctx.currentTime;
    if (!this.carMotorOsc || !this.carMotorSubOsc || !this.carMotorGain || !this.carMotorFilter) {
      const osc = ctx.createOscillator();
      const subOsc = ctx.createOscillator();
      const filter = ctx.createBiquadFilter();
      const gain = ctx.createGain();

      osc.type = 'triangle';
      subOsc.type = 'sawtooth';
      filter.type = 'lowpass';
      filter.Q.setValueAtTime(2.4, now);
      filter.frequency.setValueAtTime(720, now);

      gain.gain.setValueAtTime(0.001, now);
      osc.connect(filter);
      subOsc.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      subOsc.start(now);

      this.carMotorOsc = osc;
      this.carMotorSubOsc = subOsc;
      this.carMotorFilter = filter;
      this.carMotorGain = gain;
    }

    this.carMotorOsc.frequency.setTargetAtTime(135 + ratio * 285, now, 0.04);
    this.carMotorSubOsc.frequency.setTargetAtTime(68 + ratio * 142, now, 0.04);
    this.carMotorFilter.frequency.setTargetAtTime(520 + ratio * 1350, now, 0.04);
    this.carMotorGain.gain.setTargetAtTime((0.028 + ratio * 0.085) * vol, now, 0.045);
  }

  private stopCarMotorAudio(): void {
    if (this.carMotorOsc) {
      try {
        this.carMotorOsc.stop();
        this.carMotorOsc.disconnect();
      } catch {
        // Ignore
      }
      this.carMotorOsc = null;
    }
    if (this.carMotorSubOsc) {
      try {
        this.carMotorSubOsc.stop();
        this.carMotorSubOsc.disconnect();
      } catch {
        // Ignore
      }
      this.carMotorSubOsc = null;
    }
    if (this.carMotorFilter) {
      try {
        this.carMotorFilter.disconnect();
      } catch {
        // Ignore
      }
      this.carMotorFilter = null;
    }
    if (this.carMotorGain) {
      try {
        this.carMotorGain.disconnect();
      } catch {
        // Ignore
      }
      this.carMotorGain = null;
    }
  }

  public playDroneActivate(): void {
    const ctx = this.ensureSfxContext();
    if (!ctx) return;
    const vol = Math.max(0, Math.min(1, this.volumes.objets));
    if (vol <= 0.001) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(340, now);
    osc.frequency.exponentialRampToValueAtTime(860, now + 0.14);
    osc.frequency.exponentialRampToValueAtTime(1240, now + 0.24);
    gain.gain.setValueAtTime(0.16 * vol, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.3);
  }

  public updateDroneFlightAudio(active: boolean, speedRatio: number): void {
    if (!active || !this.unlocked || this.disposed) {
      this.stopDroneFlightAudio();
      return;
    }
    const vol = Math.max(0, Math.min(1, this.volumes.objets));
    if (vol <= 0.001) {
      this.stopDroneFlightAudio();
      return;
    }
    const ctx = this.ensureSfxContext();
    if (!ctx) return;

    const ratio = Math.max(0, Math.min(1.2, speedRatio));
    const now = ctx.currentTime;
    if (
      !this.droneOsc ||
      !this.droneSubOsc ||
      !this.droneLfo ||
      !this.droneLfoGain ||
      !this.droneFilter ||
      !this.droneGain
    ) {
      const osc = ctx.createOscillator();
      const subOsc = ctx.createOscillator();
      const lfo = ctx.createOscillator();
      const lfoGain = ctx.createGain();
      const filter = ctx.createBiquadFilter();
      const gain = ctx.createGain();

      osc.type = 'sawtooth';
      subOsc.type = 'triangle';
      lfo.type = 'sine';
      lfo.frequency.setValueAtTime(28, now);
      lfoGain.gain.setValueAtTime(0.015, now);

      filter.type = 'bandpass';
      filter.Q.setValueAtTime(1.8, now);
      filter.frequency.setValueAtTime(880, now);

      gain.gain.setValueAtTime(0.001, now);

      osc.connect(filter);
      subOsc.connect(filter);
      filter.connect(gain);
      lfo.connect(lfoGain);
      lfoGain.connect(gain.gain);
      gain.connect(ctx.destination);

      osc.start(now);
      subOsc.start(now);
      lfo.start(now);

      this.droneOsc = osc;
      this.droneSubOsc = subOsc;
      this.droneLfo = lfo;
      this.droneLfoGain = lfoGain;
      this.droneFilter = filter;
      this.droneGain = gain;
    }

    this.droneOsc.frequency.setTargetAtTime(215 + ratio * 155, now, 0.04);
    this.droneSubOsc.frequency.setTargetAtTime(108 + ratio * 78, now, 0.04);
    this.droneLfo.frequency.setTargetAtTime(26 + ratio * 18, now, 0.05);
    this.droneLfoGain.gain.setTargetAtTime((0.012 + ratio * 0.018) * vol, now, 0.05);
    this.droneFilter.frequency.setTargetAtTime(720 + ratio * 980, now, 0.04);
    this.droneGain.gain.setTargetAtTime((0.032 + ratio * 0.068) * vol, now, 0.05);
  }

  private stopDroneFlightAudio(): void {
    if (this.droneOsc) {
      try {
        this.droneOsc.stop();
        this.droneOsc.disconnect();
      } catch {
        // Ignore
      }
      this.droneOsc = null;
    }
    if (this.droneSubOsc) {
      try {
        this.droneSubOsc.stop();
        this.droneSubOsc.disconnect();
      } catch {
        // Ignore
      }
      this.droneSubOsc = null;
    }
    if (this.droneLfo) {
      try {
        this.droneLfo.stop();
        this.droneLfo.disconnect();
      } catch {
        // Ignore
      }
      this.droneLfo = null;
    }
    if (this.droneLfoGain) {
      try {
        this.droneLfoGain.disconnect();
      } catch {
        // Ignore
      }
      this.droneLfoGain = null;
    }
    if (this.droneFilter) {
      try {
        this.droneFilter.disconnect();
      } catch {
        // Ignore
      }
      this.droneFilter = null;
    }
    if (this.droneGain) {
      try {
        this.droneGain.disconnect();
      } catch {
        // Ignore
      }
      this.droneGain = null;
    }
  }

  public playCarMechanicalExplosion(): void {
    const ctx = this.ensureSfxContext();
    if (!ctx || !this.noiseBuffer) return;
    const vol = Math.max(0, Math.min(1, this.volumes.armes));
    if (vol <= 0.001) return;

    const now = ctx.currentTime;
    const clangs = [640, 980, 1460, 2120];
    clangs.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const start = now + idx * 0.032;
      osc.type = idx % 2 === 0 ? 'square' : 'triangle';
      osc.frequency.setValueAtTime(freq, start);
      osc.frequency.exponentialRampToValueAtTime(freq * 0.42, start + 0.16);
      gain.gain.setValueAtTime(0.09 * vol, start);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.18);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.19);
    });

    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1400, now);
    filter.Q.setValueAtTime(1.1, now);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.28 * vol, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.34);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    src.start(now);
    src.stop(now + 0.36);
  }

  public playWhistle(): void {
    const vol = Math.max(0, Math.min(1, Math.max(this.volumes.armes, this.volumes.objets)));
    if (vol <= 0.001 || this.disposed) {
      this.pendingWhistle = false;
      return;
    }

    const ctx = this.ensureSfxContext();
    const buffer = this.decodedBuffers.get(whistleblowUrl);
    if (ctx && buffer) {
      if (ctx.state === 'running') {
        this.pendingWhistle = false;
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(vol, ctx.currentTime);
        src.connect(gain);
        gain.connect(ctx.destination);
        src.start(0);
        return;
      }
      this.pendingWhistle = true;
      ctx
        .resume()
        .then(() => {
          if (!this.disposed && this.pendingWhistle && ctx.state === 'running') {
            this.pendingWhistle = false;
            this.playWhistle();
          }
        })
        .catch(() => {});
      return;
    }

    if (ctx && !this.decodedBuffers.has(whistleblowUrl)) {
      void this.decodeCachedUrl(whistleblowUrl);
    }

    let pool = this.fallbackOneShots.get(whistleblowUrl);
    if (!pool) {
      pool = Array.from({ length: 4 }, () => this.createTrack(whistleblowUrl, false, vol));
      this.fallbackOneShots.set(whistleblowUrl, pool);
    }
    let chosen = pool.find((el) => el.paused || el.ended);
    if (!chosen) {
      const idx = this.fallbackCursor.get(whistleblowUrl) ?? 0;
      chosen = pool[idx % pool.length];
      this.fallbackCursor.set(whistleblowUrl, idx + 1);
    }
    chosen.volume = vol;
    chosen.currentTime = 0;
    const p = chosen.play();
    if (p && typeof p.then === 'function') {
      this.pendingWhistle = false;
      p.catch(() => {
        if (!this.disposed) {
          this.pendingWhistle = true;
        }
      });
    } else {
      this.pendingWhistle = false;
    }
  }

  public playNerfShoot(): void {
    const nerfUrls = [
      nerfShoot1Url,
      nerfShoot2Url,
      nerfShoot3Url,
      nerfShoot4Url,
      nerfShoot5Url,
    ];
    let idx = Math.floor(Math.random() * nerfUrls.length);
    if (nerfUrls.length > 1 && idx === this.lastNerfShootIndex) {
      idx = (idx + 1 + Math.floor(Math.random() * (nerfUrls.length - 1))) % nerfUrls.length;
    }
    this.lastNerfShootIndex = idx;
    this.playDecodedOrFallback(nerfUrls[idx], this.volumes.armes);
  }

  public playNerfReload(): void {
    this.playDecodedOrFallback(nerfReloadUrl, this.volumes.armes);
  }

  public playDartThrow(): void {
    const ctx = this.ensureSfxContext();
    if (!ctx || !this.noiseBuffer) return;
    const vol = Math.max(0, Math.min(1, this.volumes.armes));
    if (vol <= 0.001) return;

    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.setValueAtTime(2.6, now);
    filter.frequency.setValueAtTime(2200, now);
    filter.frequency.exponentialRampToValueAtTime(650, now + 0.14);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.26 * vol, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    src.start(now);
    src.stop(now + 0.17);
  }

  public playDartImpact(): void {
    const ctx = this.ensureSfxContext();
    if (!ctx) return;
    const vol = Math.max(0, Math.min(1, this.volumes.armes));
    if (vol <= 0.001) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(280, now);
    osc.frequency.exponentialRampToValueAtTime(70, now + 0.08);
    gain.gain.setValueAtTime(0.38 * vol, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.11);
  }

  public playHitMarker(isHeadshot: boolean): void {
    const ctx = this.ensureSfxContext();
    if (!ctx) return;
    const vol = Math.max(0, Math.min(1, this.volumes.armes));
    if (vol <= 0.001) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = isHeadshot ? 'sine' : 'triangle';
    if (isHeadshot) {
      osc.frequency.setValueAtTime(1680, now);
      osc.frequency.exponentialRampToValueAtTime(2350, now + 0.09);
      gain.gain.setValueAtTime(0.34 * vol, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    } else {
      osc.frequency.setValueAtTime(920, now);
      osc.frequency.exponentialRampToValueAtTime(620, now + 0.045);
      gain.gain.setValueAtTime(0.2 * vol, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.06);
    }
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + (isHeadshot ? 0.17 : 0.07));
  }

  public playSupplyDropChime(): void {
    const ctx = this.ensureSfxContext();
    if (!ctx) return;
    const vol = Math.max(0, Math.min(1, this.volumes.objets));
    if (vol <= 0.001) return;

    const now = ctx.currentTime;
    const notes = [587.33, 880];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const start = now + idx * 0.07;
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.18 * vol, start);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.22);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.24);
    });
  }

  public playBombVariantExplosion(variantId: BombVariantId, forceBombSound = false): void {
    if (
      forceBombSound ||
      variantId === 'classic' ||
      variantId === 'mega' ||
      variantId === 'cluster' ||
      variantId === 'seismic' ||
      variantId === 'sticky' ||
      variantId === 'fire'
    ) {
      this.playBombExplosion();
    }

    const ctx = this.ensureSfxContext();
    if (!ctx) return;
    const vol = Math.max(0, Math.min(1, this.volumes.armes));
    if (vol <= 0.001) return;
    const now = ctx.currentTime;

    const tone = (
      type: OscillatorType,
      f1: number,
      f2: number,
      dur: number,
      amp: number,
      delay = 0,
    ) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(f1, now + delay);
      osc.frequency.exponentialRampToValueAtTime(Math.max(25, f2), now + delay + dur);
      gain.gain.setValueAtTime(amp * vol, now + delay);
      gain.gain.exponentialRampToValueAtTime(0.001, now + delay + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + delay);
      osc.stop(now + delay + dur + 0.02);
    };

    switch (variantId) {
      case 'smoke':
        tone('sine', 240, 80, 0.45, 0.22);
        break;
      case 'paint':
        tone('sine', 420, 140, 0.22, 0.28);
        tone('triangle', 680, 260, 0.18, 0.18, 0.04);
        break;
      case 'speed':
        tone('triangle', 440, 1320, 0.32, 0.24);
        break;
      case 'slime':
        tone('sine', 310, 95, 0.28, 0.3);
        tone('sine', 190, 420, 0.2, 0.2, 0.06);
        break;
      case 'electric':
        tone('sawtooth', 1400, 320, 0.25, 0.24);
        tone('square', 920, 220, 0.22, 0.16, 0.05);
        break;
      case 'cryo':
        tone('sine', 1650, 920, 0.35, 0.22);
        tone('triangle', 2200, 1400, 0.28, 0.14, 0.05);
        break;
      case 'vortex':
        tone('sawtooth', 140, 42, 0.6, 0.32);
        break;
      case 'bounce':
        tone('sine', 210, 980, 0.32, 0.3);
        break;
      case 'repulse':
        tone('triangle', 280, 55, 0.38, 0.34);
        break;
      case 'flash':
        tone('sine', 2600, 2450, 0.55, 0.18);
        break;
      case 'toxic':
        tone('sawtooth', 360, 130, 0.4, 0.22);
        break;
      case 'heal':
        tone('sine', 523.25, 783.99, 0.35, 0.24);
        tone('sine', 783.99, 1046.5, 0.32, 0.2, 0.08);
        break;
      case 'confetti':
        tone('triangle', 523, 1046, 0.22, 0.25);
        tone('triangle', 659, 1318, 0.22, 0.22, 0.06);
        break;
      case 'chaos':
        tone('sawtooth', 620, 180, 0.3, 0.22);
        tone('square', 240, 880, 0.3, 0.18, 0.08);
        break;
      default:
        break;
    }
  }

  public stopMovement(): void {
    this.moveSyncToken++;
    this.currentMode = 'idle';
    this.activeMoveMode = 'idle';
    this.stopWebAudioMovement();
    this.pauseTrack(this.fallbackWalkAudio);
    this.pauseTrack(this.fallbackSprintAudio);
    this.pauseTrack(this.fallbackCrouchAudio);
  }

  public stopAll(): void {
    this.stopMovement();
    this.stopCarMotorAudio();
    this.stopDroneFlightAudio();
    this.setAmbientPlaying(false);
  }

  private playTrack(el: HTMLAudioElement | null): void {
    if (!el || !el.paused) return;
    const p = el.play();
    if (p && typeof p.catch === 'function') {
      p.catch(() => {});
    }
  }

  private pauseTrack(el: HTMLAudioElement | null): void {
    if (!el) return;
    try {
      el.pause();
    } catch {
      // Ignore
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.stopAll();
    this.stopWebAudioAmbient();
    const all: (HTMLAudioElement | null)[] = [
      this.ambientAudio,
      ...this.musicTracks,
      this.fallbackWalkAudio,
      this.fallbackSprintAudio,
      this.fallbackCrouchAudio,
    ];
    for (const pool of this.fallbackOneShots.values()) {
      all.push(...pool);
    }
    for (const el of all) {
      if (el) {
        el.pause();
        el.src = '';
      }
    }
    this.ambientAudio = null;
    this.musicTracks = [];
    this.currentMusic = null;
    this.fallbackWalkAudio = null;
    this.fallbackSprintAudio = null;
    this.fallbackCrouchAudio = null;
    this.fallbackOneShots.clear();
    this.rawBuffers.clear();
    this.decodedBuffers.clear();
    if (this.sfxCtx) {
      this.sfxCtx.close().catch(() => {});
      this.sfxCtx = null;
    }
    this.noiseBuffer = null;
  }
}
