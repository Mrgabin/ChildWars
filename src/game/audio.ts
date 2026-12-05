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

export type MovementAudioMode = 'idle' | 'walk' | 'sprint' | 'crouch';

/**
 * Manages ambient loop, movement loops, and jump/landing clips inside src/game/song/DiningRoom.
 * Parents.DiningRoom.wav remains intentionally unused for now.
 */
export class SoundEngine {
  private ambientAudio: HTMLAudioElement | null = null;
  private walkAudio: HTMLAudioElement | null = null;
  private sprintAudio: HTMLAudioElement | null = null;
  private crouchAudio: HTMLAudioElement | null = null;
  private jumpTakeoffAudio: HTMLAudioElement | null = null;
  private jumpLandAudios: HTMLAudioElement[] = [];
  private lastLandIndex = -1;
  private unlocked = false;
  private ambientDesired = false;
  private currentMode: MovementAudioMode = 'idle';

  constructor() {
    if (typeof window !== 'undefined') {
      this.ambientAudio = this.createTrack(familyDinnerUrl, true, 0.45);
      this.walkAudio = this.createTrack(marcheUrl, true, 0.8);
      this.sprintAudio = this.createTrack(courirUrl, true, 0.8);
      this.crouchAudio = this.createTrack(accroupieUrl, true, 0.8);
      this.jumpTakeoffAudio = this.createTrack(sautDecollageUrl, false, 0.85);
      this.jumpLandAudios = [land1Url, land2Url, land3Url, land4Url, land5Url].map((url) =>
        this.createTrack(url, false, 0.85),
      );
    }
  }

  private createTrack(url: string, loop: boolean, volume: number): HTMLAudioElement {
    const el = new Audio(url);
    el.loop = loop;
    el.preload = 'auto';
    el.volume = volume;
    return el;
  }

  public setAmbientPlaying(active: boolean): void {
    this.ambientDesired = active;
    if (!this.ambientAudio) return;

    if (active) {
      if (this.ambientAudio.paused) {
        const p = this.ambientAudio.play();
        if (p && typeof p.catch === 'function') {
          p.catch(() => {
            // Will auto-start on first user interaction via unlock()
          });
        }
      }
    } else {
      this.pauseTrack(this.ambientAudio);
    }
  }

  public unlock(): void {
    if (this.ambientDesired && this.ambientAudio && this.ambientAudio.paused) {
      this.playTrack(this.ambientAudio);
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
  }

  private primeElement(el: HTMLAudioElement | null, activeForMode: MovementAudioMode): void {
    if (!el) return;
    const prevVol = el.volume;
    el.volume = 0;
    const p = el.play();
    if (p && typeof p.then === 'function') {
      p.then(() => {
        el.volume = prevVol;
        if (this.currentMode !== activeForMode) {
          el.pause();
          el.currentTime = 0;
        }
      }).catch(() => {
        el.volume = prevVol;
        this.unlocked = false;
      });
    } else {
      el.volume = prevVol;
      if (this.currentMode !== activeForMode) {
        el.pause();
      }
    }
  }

  private primeOneShot(el: HTMLAudioElement | null): void {
    if (!el) return;
    const prevVol = el.volume;
    el.volume = 0;
    const p = el.play();
    if (p && typeof p.then === 'function') {
      p.then(() => {
        el.pause();
        el.currentTime = 0;
        el.volume = prevVol;
      }).catch(() => {
        el.volume = prevVol;
        this.unlocked = false;
      });
    } else {
      el.pause();
      el.currentTime = 0;
      el.volume = prevVol;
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
    if (!this.unlocked || !this.jumpTakeoffAudio) return;
    this.jumpTakeoffAudio.currentTime = 0;
    const p = this.jumpTakeoffAudio.play();
    if (p && typeof p.catch === 'function') {
      p.catch(() => {});
    }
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

    const el = this.jumpLandAudios[idx];
    el.currentTime = 0;
    const p = el.play();
    if (p && typeof p.catch === 'function') {
      p.catch(() => {});
    }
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
    this.stopAll();
    const all = [
      this.ambientAudio,
      this.walkAudio,
      this.sprintAudio,
      this.crouchAudio,
      this.jumpTakeoffAudio,
      ...this.jumpLandAudios,
    ];
    for (const el of all) {
      if (el) {
        el.pause();
        el.src = '';
      }
    }
    this.ambientAudio = null;
    this.walkAudio = null;
    this.sprintAudio = null;
    this.crouchAudio = null;
    this.jumpTakeoffAudio = null;
    this.jumpLandAudios = [];
  }
}
