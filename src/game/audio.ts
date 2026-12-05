import type { AudioVolumes } from './types';
import accroupieUrl from './song/DiningRoom/AccroupieDiningRoom.wav?url';
import courirUrl from './song/DiningRoom/CourirDiningRoom.wav?url';
import familyDinnerUrl from './song/DiningRoom/familydinner.wav?url';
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
import woodgunReloadUrl from './song/woodgun /recharge.mp4?url';
import woodgunShootUrl from './song/woodgun /tire.mp4?url';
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

/**
 * Manages ambient loop, movement loops, jump/landing clips, and item/weapon SFX.
 * Parents.DiningRoom.wav remains intentionally unused for now.
 */
export class SoundEngine {
  private ambientAudio: HTMLAudioElement | null = null;
  private musicTracks: HTMLAudioElement[] = [];
  private currentMusic: HTMLAudioElement | null = null;
  private walkAudio: HTMLAudioElement | null = null;
  private sprintAudio: HTMLAudioElement | null = null;
  private crouchAudio: HTMLAudioElement | null = null;
  private jumpTakeoffAudio: HTMLAudioElement | null = null;
  private jumpLandAudios: HTMLAudioElement[] = [];
  private watergunEquipAudio: HTMLAudioElement | null = null;
  private watergunReloadAudio: HTMLAudioElement | null = null;
  private watergunShootPool: HTMLAudioElement[] = [];
  private shootPoolIndex = 0;
  private woodgunReloadAudio: HTMLAudioElement | null = null;
  private woodgunShootPool: HTMLAudioElement[] = [];
  private woodgunShootIndex = 0;
  private dropAudio: HTMLAudioElement | null = null;
  private recupeAudio: HTMLAudioElement | null = null;

  private volumes: AudioVolumes = { ...DEFAULT_AUDIO_VOLUMES };
  private primingSet = new WeakSet<HTMLAudioElement>();
  private baseVolumes = new WeakMap<HTMLAudioElement, number>();
  private lastLandIndex = -1;
  private unlocked = false;
  private ambientDesired = false;
  private disposed = false;
  private currentMode: MovementAudioMode = 'idle';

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
      this.walkAudio = this.createTrack(marcheUrl, true, this.volumes.mouvements);
      this.sprintAudio = this.createTrack(courirUrl, true, this.volumes.mouvements);
      this.crouchAudio = this.createTrack(accroupieUrl, true, this.volumes.mouvements);
      this.jumpTakeoffAudio = this.createTrack(sautDecollageUrl, false, this.volumes.mouvements);
      this.jumpLandAudios = [land1Url, land2Url, land3Url, land4Url, land5Url].map((url) =>
        this.createTrack(url, false, this.volumes.mouvements),
      );
      this.watergunEquipAudio = this.createTrack(watergunEquipUrl, false, this.volumes.armes);
      this.watergunReloadAudio = this.createTrack(watergunReloadUrl, false, this.volumes.armes);
      this.watergunShootPool = Array.from({ length: 16 }, () =>
        this.createTrack(watergunShootUrl, false, this.volumes.armes),
      );
      this.woodgunReloadAudio = this.createTrack(woodgunReloadUrl, false, this.volumes.armes);
      this.woodgunShootPool = Array.from({ length: 16 }, () =>
        this.createTrack(woodgunShootUrl, false, this.volumes.armes),
      );
      this.dropAudio = this.createTrack(dropUrl, false, this.volumes.objets);
      this.recupeAudio = this.createTrack(recupeUrl, false, this.volumes.objets);
    }
  }

  private createTrack(url: string, loop: boolean, volume: number): HTMLAudioElement {
    const el = new Audio(url);
    el.loop = loop;
    el.preload = 'auto';
    el.volume = volume;
    this.baseVolumes.set(el, volume);
    return el;
  }

  public setVolumes(next: AudioVolumes): void {
    this.volumes = { ...next };
    this.applyTrackVolume(this.ambientAudio, this.volumes.ambiance);
    for (const el of this.musicTracks) {
      this.applyTrackVolume(el, this.volumes.musique);
    }
    this.applyTrackVolume(this.walkAudio, this.volumes.mouvements);
    this.applyTrackVolume(this.sprintAudio, this.volumes.mouvements);
    this.applyTrackVolume(this.crouchAudio, this.volumes.mouvements);
    this.applyTrackVolume(this.jumpTakeoffAudio, this.volumes.mouvements);
    for (const el of this.jumpLandAudios) {
      this.applyTrackVolume(el, this.volumes.mouvements);
    }
    this.applyTrackVolume(this.watergunEquipAudio, this.volumes.armes);
    this.applyTrackVolume(this.watergunReloadAudio, this.volumes.armes);
    for (const el of this.watergunShootPool) {
      this.applyTrackVolume(el, this.volumes.armes);
    }
    this.applyTrackVolume(this.woodgunReloadAudio, this.volumes.armes);
    for (const el of this.woodgunShootPool) {
      this.applyTrackVolume(el, this.volumes.armes);
    }
    this.applyTrackVolume(this.dropAudio, this.volumes.objets);
    this.applyTrackVolume(this.recupeAudio, this.volumes.objets);
  }

  private applyTrackVolume(el: HTMLAudioElement | null, volume: number): void {
    if (!el) return;
    const clamped = Math.max(0, Math.min(1, volume));
    this.baseVolumes.set(el, clamped);
    if (!this.primingSet.has(el)) {
      el.volume = clamped;
    }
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

  public setAmbientPlaying(active: boolean): void {
    this.ambientDesired = active;
    if (active) {
      if (this.ambientAudio && this.ambientAudio.paused) {
        const p = this.ambientAudio.play();
        if (p && typeof p.catch === 'function') {
          p.catch(() => {
            // Will auto-start on first user interaction via unlock()
          });
        }
      }
      if (!this.currentMusic) {
        this.startRandomMusic();
      } else if (this.currentMusic.paused) {
        this.playTrack(this.currentMusic);
      }
    } else {
      this.pauseTrack(this.ambientAudio);
      this.pauseTrack(this.currentMusic);
    }
  }

  public unlock(): void {
    if (this.ambientDesired) {
      if (this.ambientAudio && this.ambientAudio.paused) {
        this.playTrack(this.ambientAudio);
      }
      if (!this.currentMusic) {
        this.startRandomMusic();
      } else if (this.currentMusic.paused) {
        this.playTrack(this.currentMusic);
      }
    }

    if (this.unlocked) return;
    this.unlocked = true;

    this.primeElement(this.walkAudio, 'walk');
    this.primeElement(this.sprintAudio, 'sprint');
    this.primeElement(this.crouchAudio, 'crouch');
    this.primeOneShot(this.jumpTakeoffAudio);
    for (const el of this.jumpLandAudios) {
      this.primeOneShot(el);
    }
    this.primeOneShot(this.watergunEquipAudio);
    this.primeOneShot(this.watergunReloadAudio);
    for (const el of this.watergunShootPool) {
      this.primeOneShot(el);
    }
    this.primeOneShot(this.woodgunReloadAudio);
    for (const el of this.woodgunShootPool) {
      this.primeOneShot(el);
    }
    this.primeOneShot(this.dropAudio);
    this.primeOneShot(this.recupeAudio);
  }

  private primeElement(el: HTMLAudioElement | null, activeForMode: MovementAudioMode): void {
    if (!el) return;
    const prevVol = this.baseVolumes.get(el) ?? el.volume;
    el.volume = 0;
    const p = el.play();
    if (p && typeof p.then === 'function') {
      p.then(() => {
        el.volume = this.baseVolumes.get(el) ?? prevVol;
        if (this.currentMode !== activeForMode) {
          el.pause();
          el.currentTime = 0;
        }
      }).catch(() => {
        el.volume = this.baseVolumes.get(el) ?? prevVol;
        this.unlocked = false;
      });
    } else {
      el.volume = this.baseVolumes.get(el) ?? prevVol;
      if (this.currentMode !== activeForMode) {
        el.pause();
      }
    }
  }

  private primeOneShot(el: HTMLAudioElement | null): void {
    if (!el) return;
    const prevVol = this.baseVolumes.get(el) ?? el.volume;
    this.primingSet.add(el);
    el.volume = 0;
    const p = el.play();
    if (p && typeof p.then === 'function') {
      p.then(() => {
        if (this.primingSet.has(el)) {
          this.primingSet.delete(el);
          el.pause();
          el.currentTime = 0;
          el.volume = this.baseVolumes.get(el) ?? prevVol;
        }
      }).catch(() => {
        this.primingSet.delete(el);
        el.volume = this.baseVolumes.get(el) ?? prevVol;
        this.unlocked = false;
      });
    } else {
      this.primingSet.delete(el);
      el.pause();
      el.currentTime = 0;
      el.volume = this.baseVolumes.get(el) ?? prevVol;
    }
  }

  private playOneShot(el: HTMLAudioElement | null): void {
    if (!el) return;
    this.primingSet.delete(el);
    el.volume = this.baseVolumes.get(el) ?? 0.9;
    el.currentTime = 0;
    const p = el.play();
    if (p && typeof p.catch === 'function') {
      p.catch(() => {});
    }
  }

  public updateMovementAudio(mode: MovementAudioMode): void {
    if (mode === this.currentMode) return;
    this.currentMode = mode;

    if (!this.unlocked) return;

    if (mode === 'walk') {
      this.pauseTrack(this.sprintAudio);
      this.pauseTrack(this.crouchAudio);
      this.playTrack(this.walkAudio);
    } else if (mode === 'sprint') {
      this.pauseTrack(this.walkAudio);
      this.pauseTrack(this.crouchAudio);
      this.playTrack(this.sprintAudio);
    } else if (mode === 'crouch') {
      this.pauseTrack(this.walkAudio);
      this.pauseTrack(this.sprintAudio);
      this.playTrack(this.crouchAudio);
    } else {
      this.pauseTrack(this.walkAudio);
      this.pauseTrack(this.sprintAudio);
      this.pauseTrack(this.crouchAudio);
    }
  }

  public playJumpTakeoff(): void {
    if (!this.unlocked) return;
    this.playOneShot(this.jumpTakeoffAudio);
  }

  public playJumpLand(): void {
    if (!this.unlocked || this.jumpLandAudios.length === 0) return;
    let idx = Math.floor(Math.random() * this.jumpLandAudios.length);
    if (this.jumpLandAudios.length > 1 && idx === this.lastLandIndex) {
      idx =
        (idx + 1 + Math.floor(Math.random() * (this.jumpLandAudios.length - 1))) %
        this.jumpLandAudios.length;
    }
    this.lastLandIndex = idx;
    this.playOneShot(this.jumpLandAudios[idx]);
  }

  public playWatergunEquip(): void {
    this.playOneShot(this.watergunEquipAudio);
  }

  public playWatergunReload(): void {
    this.playOneShot(this.watergunReloadAudio);
  }

  public playWatergunShoot(): void {
    if (this.watergunShootPool.length === 0) return;
    let chosen = this.watergunShootPool.find((el) => el.paused || el.ended);
    if (!chosen) {
      chosen = this.watergunShootPool[this.shootPoolIndex % this.watergunShootPool.length];
      this.shootPoolIndex += 1;
    }
    this.playOneShot(chosen);
  }

  public playWoodgunReload(): void {
    this.playOneShot(this.woodgunReloadAudio);
  }

  public playWoodgunShoot(): void {
    if (this.woodgunShootPool.length === 0) return;
    let chosen = this.woodgunShootPool.find((el) => el.paused || el.ended);
    if (!chosen) {
      chosen = this.woodgunShootPool[this.woodgunShootIndex % this.woodgunShootPool.length];
      this.woodgunShootIndex += 1;
    }
    this.playOneShot(chosen);
  }

  public playDrop(): void {
    this.playOneShot(this.dropAudio);
  }

  public playRecupe(): void {
    this.playOneShot(this.recupeAudio);
  }

  public stopMovement(): void {
    this.currentMode = 'idle';
    this.pauseTrack(this.walkAudio);
    this.pauseTrack(this.sprintAudio);
    this.pauseTrack(this.crouchAudio);
  }

  public stopAll(): void {
    this.stopMovement();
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
    if (!el || el.paused) return;
    el.pause();
  }

  public dispose(): void {
    this.disposed = true;
    this.stopAll();
    const all = [
      this.ambientAudio,
      ...this.musicTracks,
      this.walkAudio,
      this.sprintAudio,
      this.crouchAudio,
      this.jumpTakeoffAudio,
      ...this.jumpLandAudios,
      this.watergunEquipAudio,
      this.watergunReloadAudio,
      ...this.watergunShootPool,
      this.woodgunReloadAudio,
      ...this.woodgunShootPool,
      this.dropAudio,
      this.recupeAudio,
    ];
    for (const el of all) {
      if (el) {
        el.pause();
        el.src = '';
      }
    }
    this.ambientAudio = null;
    this.musicTracks = [];
    this.currentMusic = null;
    this.walkAudio = null;
    this.sprintAudio = null;
    this.crouchAudio = null;
    this.jumpTakeoffAudio = null;
    this.jumpLandAudios = [];
    this.watergunEquipAudio = null;
    this.watergunReloadAudio = null;
    this.watergunShootPool = [];
    this.woodgunReloadAudio = null;
    this.woodgunShootPool = [];
    this.dropAudio = null;
    this.recupeAudio = null;
  }
}
