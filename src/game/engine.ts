import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { SoundEngine, type MovementAudioMode } from './audio';
import { BombProp } from './bomb';
import { DartProp } from './dart';
import { WaterGunProp } from './item';
import { KnifeProp } from './knife';
import { NerfDartSystem } from './nerfDarts';
import { FirstPersonController, type StepEvent } from './physics';
import { RandomProp, RandomPropManager } from './props';
import { WaterSplatSystem } from './splats';
import { ToothpickSystem } from './toothpicks';
import {
  DEFAULT_GAME_SETTINGS,
  type AudioVolumes,
  type GamePhase,
  type GameSettings,
  type HeldPose,
  type HudState,
  type WeaponKind,
} from './types';
import { loadGameMap, type LoadedMap } from './world';

export interface EngineCallbacks {
  onStateChange: (state: HudState) => void;
  onRequestPause: () => void;
}

type Slot2Item =
  | { kind: 'weapon'; weapon: WaterGunProp }
  | { kind: 'bomb'; bomb: BombProp }
  | { kind: 'dart'; dart: DartProp }
  | { kind: 'prop'; prop: RandomProp };

export class GameEngine {
  private container: HTMLElement;
  private callbacks: EngineCallbacks;

  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private envRenderTarget: THREE.WebGLRenderTarget;
  private map: LoadedMap | null = null;
  private knife: KnifeProp | null = null;
  private bomb: BombProp | null = null;
  private dart: DartProp | null = null;
  private weapons: WaterGunProp[] = [];
  private randomProps: RandomPropManager | null = null;
  private splats: WaterSplatSystem;
  private toothpicks: ToothpickSystem | null = null;
  private nerfDarts: NerfDartSystem | null = null;
  private controller = new FirstPersonController();
  private sound = new SoundEngine();

  private activeSlot: 1 | 2 = 1;
  private slot2Item: Slot2Item | null = null;

  private isSoftwareGl: boolean;
  private phase: GamePhase = 'playing';

  private yaw = 0;
  private pitch = -0.04;
  private currentFov = 75;
  private currentEyeHeight = FirstPersonController.STAND_EYE_HEIGHT;
  private bobOffset = 0;

  private heldCodes = new Set<string>();
  private heldKeys = new Set<string>();
  private shiftDown = false;
  private ctrlDown = false;
  private jumpQueued = false;
  private isDraggingLook = false;
  private rightMouseDown = false;
  private pointerDownOnCanvas = false;
  private pointerDownX = 0;
  private pointerDownY = 0;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private pointerLocked = false;
  private pendingPointerLock = false;
  private suppressNextUnlockPause = false;
  private calibratingGun = false;
  private settings: GameSettings = { ...DEFAULT_GAME_SETTINGS };
  private loaded = false;
  private loadError: string | null = null;

  private playerPain = 0;
  private static readonly PLAYER_MAX_PAIN = 100;
  private damageFlash = 0;
  private eliminatedTimer = 0;

  private clock = new THREE.Clock();
  private frameId = 0;
  private disposed = false;
  private lastStateEmit = 0;
  private stepEvents: StepEvent[] = [];

  constructor(container: HTMLElement, callbacks: EngineCallbacks) {
    this.container = container;
    this.callbacks = callbacks;

    this.isSoftwareGl = this.detectSoftwareWebGL();

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.setPixelRatio(
      this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 1.5),
    );
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.setSize(
      container.clientWidth || window.innerWidth,
      Math.max(1, container.clientHeight || window.innerHeight),
    );

    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(
      75,
      (container.clientWidth || window.innerWidth) /
        Math.max(1, container.clientHeight || window.innerHeight),
      0.05,
      350,
    );
    this.camera.rotation.order = 'YXZ';
    this.scene.add(this.camera);
    this.splats = new WaterSplatSystem(this.scene);

    const pmremGenerator = new THREE.PMREMGenerator(this.renderer);
    this.envRenderTarget = pmremGenerator.fromScene(new RoomEnvironment(), 0.04);
    this.scene.environment = this.envRenderTarget.texture;
    pmremGenerator.dispose();

    this.bindEvents();
    this.initMap();
    this.tick();
  }

  private async initMap(): Promise<void> {
    try {
      const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
      const loadedMap = await loadGameMap(this.scene, maxAniso, this.isSoftwareGl);
      if (this.disposed) {
        loadedMap.dispose();
        return;
      }
      this.map = loadedMap;
      this.controller.setSpawnPoint(loadedMap.spawnPoint);
      this.currentEyeHeight = this.controller.getTargetEyeHeight();
      this.updateCameraTransform(0.016, false);

      const avoidSpots: THREE.Vector3[] = [loadedMap.spawnPoint.clone()];
      const waterGun = await WaterGunProp.load(
        'watergun',
        this.scene,
        loadedMap,
        maxAniso,
        this.isSoftwareGl,
        avoidSpots,
      );
      if (this.disposed) {
        waterGun.dispose();
        return;
      }
      this.weapons.push(waterGun);
      avoidSpots.push(new THREE.Vector3(waterGun.x, waterGun.y, waterGun.z));

      const woodGun = await WaterGunProp.load(
        'woodgun',
        this.scene,
        loadedMap,
        maxAniso,
        this.isSoftwareGl,
        avoidSpots,
      );
      if (this.disposed) {
        woodGun.dispose();
        return;
      }
      this.weapons.push(woodGun);
      avoidSpots.push(new THREE.Vector3(woodGun.x, woodGun.y, woodGun.z));

      const nerfGun = await WaterGunProp.load(
        'nerfgun',
        this.scene,
        loadedMap,
        maxAniso,
        this.isSoftwareGl,
        avoidSpots,
      );
      if (this.disposed) {
        nerfGun.dispose();
        return;
      }
      this.weapons.push(nerfGun);
      avoidSpots.push(new THREE.Vector3(nerfGun.x, nerfGun.y, nerfGun.z));

      const bomb = await BombProp.load(
        this.scene,
        loadedMap,
        maxAniso,
        this.isSoftwareGl,
        avoidSpots,
      );
      if (this.disposed) {
        bomb.dispose();
        return;
      }
      this.bomb = bomb;
      avoidSpots.push(new THREE.Vector3(bomb.x, bomb.y, bomb.z));

      const dart = await DartProp.load(
        this.scene,
        loadedMap,
        maxAniso,
        this.isSoftwareGl,
        avoidSpots,
      );
      if (this.disposed) {
        dart.dispose();
        return;
      }
      this.dart = dart;
      avoidSpots.push(new THREE.Vector3(dart.x, dart.y, dart.z));

      const knife = await KnifeProp.load(maxAniso, this.isSoftwareGl);
      if (this.disposed) {
        knife.dispose();
        return;
      }
      this.knife = knife;
      this.activeSlot = 1;
      this.knife.equip(this.camera);

      this.toothpicks = await ToothpickSystem.load(this.scene, maxAniso, this.isSoftwareGl);
      if (this.disposed) {
        this.toothpicks.dispose();
        this.toothpicks = null;
        return;
      }

      this.nerfDarts = await NerfDartSystem.load(this.scene, maxAniso, this.isSoftwareGl);
      if (this.disposed) {
        this.nerfDarts.dispose();
        this.nerfDarts = null;
        return;
      }

      this.randomProps = await RandomPropManager.loadAll(
        this.scene,
        loadedMap,
        avoidSpots,
        maxAniso,
        this.isSoftwareGl,
      );
      if (this.disposed) {
        this.randomProps.dispose();
        this.randomProps = null;
        return;
      }

      if (!this.isSoftwareGl) {
        this.renderer.shadowMap.needsUpdate = true;
        this.renderer.compile(this.scene, this.camera);
      }
      this.loaded = true;
      if (this.phase === 'playing') {
        this.sound.setAmbientPlaying(true);
      }
      this.emitState(true);
    } catch (err) {
      if (this.disposed) return;
      this.loadError = err instanceof Error ? err.message : 'Erreur de chargement GLB';
      this.emitState(true);
    }
  }

  private detectSoftwareWebGL(): boolean {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  }

  private getHeldWeapon(): WaterGunProp | null {
    if (this.activeSlot === 2 && this.slot2Item?.kind === 'weapon') {
      return this.slot2Item.weapon;
    }
    return null;
  }

  private getHeldBomb(): BombProp | null {
    if (this.activeSlot === 2 && this.slot2Item?.kind === 'bomb') {
      return this.slot2Item.bomb;
    }
    return null;
  }

  private getHeldDart(): DartProp | null {
    if (this.activeSlot === 2 && this.slot2Item?.kind === 'dart') {
      return this.slot2Item.dart;
    }
    return null;
  }

  private getHeldCalibratableKind(): WeaponKind | null {
    if (this.activeSlot === 1 && this.knife) return 'knife';
    if (this.activeSlot === 2) {
      if (this.slot2Item?.kind === 'weapon') return this.slot2Item.weapon.kind;
      if (this.slot2Item?.kind === 'bomb') return 'bomb';
      if (this.slot2Item?.kind === 'dart') return 'dart';
    }
    return null;
  }

  private getSlot2Label(): string | null {
    if (!this.slot2Item) return null;
    if (this.slot2Item.kind === 'weapon') return this.slot2Item.weapon.label;
    if (this.slot2Item.kind === 'bomb') return this.slot2Item.bomb.label;
    if (this.slot2Item.kind === 'dart') return this.slot2Item.dart.label;
    return this.slot2Item.prop.label;
  }

  private getTargetedWeapon(): WaterGunProp | null {
    return this.weapons.find((w) => w.canPickup()) ?? null;
  }

  private emitState(force: boolean): void {
    const now = performance.now();
    if (!force && now - this.lastStateEmit < 100) return;
    this.lastStateEmit = now;

    const heldWeapon = this.getHeldWeapon();
    const heldBomb = this.getHeldBomb();
    const heldDart = this.getHeldDart();
    const heldProp =
      this.activeSlot === 2 && this.slot2Item?.kind === 'prop' ? this.slot2Item.prop : null;
    const heldKind = this.getHeldCalibratableKind();

    const targetedWeapon = this.getTargetedWeapon();
    const targetedBomb = this.bomb && this.bomb.canPickup() ? this.bomb : null;
    const targetedDart = this.dart && this.dart.canPickup() ? this.dart : null;
    const pickupPromptLabel = targetedWeapon
      ? targetedWeapon.promptLabel
      : targetedBomb
        ? targetedBomb.promptLabel
        : targetedDart
          ? targetedDart.promptLabel
          : (this.randomProps?.targetedProp?.label ?? null);

    let heldItemLabel: string | null = null;
    if (this.activeSlot === 1 && this.knife) {
      heldItemLabel = this.knife.label;
    } else if (heldWeapon) {
      heldItemLabel = heldWeapon.label;
    } else if (heldBomb) {
      heldItemLabel = heldBomb.label;
    } else if (heldDart) {
      heldItemLabel = heldDart.label;
    } else if (heldProp) {
      heldItemLabel = heldProp.label;
    }

    const armedBomb = this.bomb && this.bomb.armed ? this.bomb : null;

    this.callbacks.onStateChange({
      pointerLocked: this.pointerLocked,
      loaded: this.loaded,
      loadError: this.loadError,
      noclip: this.controller.noclip,
      crouching: this.controller.crouching,
      sprinting: this.controller.sprinting,
      activeSlot: this.activeSlot,
      slot2Label: this.getSlot2Label(),
      heldWeaponKind: heldKind,
      heldItemLabel,
      pickupPromptLabel,
      calibratingGun: this.calibratingGun && Boolean(heldKind),
      calibratingProp: this.calibratingGun && Boolean(heldProp),
      heldPropId: heldProp?.id ?? null,
      heldPropScale: heldProp?.scaleMultiplier ?? 1,
      heldPropSizeMeters: heldProp ? heldProp.baseTargetSize * heldProp.scaleMultiplier : 0,
      aimingGun: Boolean(heldWeapon && heldWeapon.aiming),
      aimMode: this.settings.aimMode,
      waterGunAmmo: heldWeapon?.ammo ?? WaterGunProp.MAX_AMMO,
      waterGunMaxAmmo: heldWeapon?.maxAmmo ?? WaterGunProp.MAX_AMMO,
      reloadingWaterGun: Boolean(heldWeapon && heldWeapon.isReloading),
      bombArmed: Boolean(armedBomb),
      bombFuseRemaining: armedBomb ? armedBomb.fuseTimer : 0,
      playerPain: this.playerPain,
      playerMaxPain: GameEngine.PLAYER_MAX_PAIN,
      damageFlash: this.damageFlash,
      eliminated: this.eliminatedTimer > 0,
      x: this.controller.x,
      y: this.controller.y,
      z: this.controller.z,
    });
  }

  public setAudioVolumes(volumes: AudioVolumes): void {
    this.sound.setVolumes(volumes);
  }

  public setGameSettings(next: GameSettings): void {
    this.settings = { ...next };
    this.splats.setMaxDecals(next.maxDecals);
    this.splats.setSplatScale(next.splatScale);
    if (next.aimMode === 'hold' && !this.rightMouseDown && !this.calibratingGun) {
      this.getHeldWeapon()?.setAiming(false);
    }
    this.enforceImpactLimit();
    this.emitState(true);
  }

  private enforceImpactLimit(): void {
    if (!this.splats) return;
    const maxLimit = this.settings.maxDecals;
    while (true) {
      const decalCount = this.splats.getDecalsCount();
      const toothpickCount = this.toothpicks?.getStuckCount() ?? 0;
      const nerfDartCount = this.nerfDarts?.getStuckCount() ?? 0;
      if (decalCount + toothpickCount + nerfDartCount <= maxLimit) break;

      const candidates = [
        this.splats.getOldestDecal(),
        this.toothpicks?.getOldestStuck() ?? null,
        this.nerfDarts?.getOldestStuck() ?? null,
      ].filter((c): c is { createdAt: number; remove: () => void } => c !== null);

      if (candidates.length === 0) break;
      candidates.sort((a, b) => a.createdAt - b.createdAt);
      candidates[0].remove();
    }
  }

  public clearSplats(): void {
    this.splats.clear(this.randomProps);
    this.toothpicks?.clear();
    this.nerfDarts?.clear();
  }

  public setHeldPose(kind: WeaponKind, pose: HeldPose): void {
    if (kind === 'knife') {
      this.knife?.setHeldPose(pose);
      return;
    }
    if (kind === 'bomb') {
      this.bomb?.setHeldPose(pose);
      return;
    }
    if (kind === 'dart') {
      this.dart?.setHeldPose(pose);
      return;
    }
    this.weapons.find((w) => w.kind === kind)?.setHeldPose(pose);
  }

  public setAimPose(kind: WeaponKind, pose: HeldPose): void {
    if (kind === 'watergun' || kind === 'woodgun' || kind === 'nerfgun') {
      this.weapons.find((w) => w.kind === kind)?.setAimPose(pose);
    }
  }

  public setAimingGun(active: boolean): void {
    const held = this.getHeldWeapon();
    if (!held) return;
    held.setAiming(active);
    this.emitState(true);
  }

  public setHeldPropScale(scale: number): void {
    if (this.activeSlot === 2 && this.slot2Item?.kind === 'prop') {
      if (this.randomProps?.setHeldScale(scale)) {
        this.emitState(true);
      }
    }
  }

  public setCalibratingGun(active: boolean): void {
    const hasHeld = Boolean(this.getHeldCalibratableKind()) ||
      (this.activeSlot === 2 && this.slot2Item?.kind === 'prop');
    const next = active && hasHeld;
    this.calibratingGun = next;
    if (next) {
      this.pendingPointerLock = false;
      this.clearInputs();
      this.exitPointerLock();
    } else if (this.phase === 'playing') {
      this.pendingPointerLock = true;
      this.requestPointerLock();
    }
    this.emitState(true);
  }

  public setPhase(phase: GamePhase): void {
    this.phase = phase;
    if (phase === 'playing') {
      this.sound.setAmbientPlaying(true);
      this.sound.unlock();
      this.clock.getDelta();
      if (!this.calibratingGun) {
        this.pendingPointerLock = true;
        this.requestPointerLock();
      }
    } else {
      this.pendingPointerLock = false;
      this.clearInputs();
      this.sound.stopMovement();
      this.exitPointerLock();
    }
  }

  public resetPlayer(): void {
    this.controller.reset();
    this.currentEyeHeight = this.controller.getTargetEyeHeight();
    this.yaw = 0;
    this.pitch = -0.04;
    this.calibratingGun = false;
    this.playerPain = 0;
    this.damageFlash = 0;
    this.eliminatedTimer = 0;
    this.splats.clear(this.randomProps);
    this.toothpicks?.clear();
    this.nerfDarts?.clear();
    for (const w of this.weapons) {
      w.resetToGround(this.scene);
    }
    this.bomb?.resetToGround(this.scene);
    this.dart?.resetToGround(this.scene);
    this.randomProps?.resetAll(this.scene);
    this.slot2Item = null;
    this.activeSlot = 1;
    this.knife?.equip(this.camera);
    this.sound.stopMovement();
    this.emitState(true);
  }

  private switchToSlot(slot: 1 | 2): void {
    if (slot === this.activeSlot) return;
    if (slot === 2 && !this.slot2Item) return;

    this.rightMouseDown = false;
    this.calibratingGun = false;

    if (slot === 1) {
      if (this.slot2Item) {
        if (this.slot2Item.kind === 'weapon') {
          this.slot2Item.weapon.stash();
        } else if (this.slot2Item.kind === 'bomb') {
          this.slot2Item.bomb.stash();
        } else if (this.slot2Item.kind === 'dart') {
          this.slot2Item.dart.stash();
        } else {
          this.randomProps?.stashHeld();
        }
      }
      this.knife?.equip(this.camera);
      this.activeSlot = 1;
      this.sound.playRecupe();
    } else if (this.slot2Item) {
      this.knife?.holster();
      if (this.slot2Item.kind === 'weapon') {
        this.slot2Item.weapon.unstash(this.camera);
        if (this.slot2Item.weapon.kind === 'watergun') {
          this.sound.playWatergunEquip();
        } else {
          this.sound.playRecupe();
        }
      } else if (this.slot2Item.kind === 'bomb') {
        this.slot2Item.bomb.unstash(this.camera);
        this.sound.playRecupe();
      } else if (this.slot2Item.kind === 'dart') {
        this.slot2Item.dart.unstash(this.camera);
        this.sound.playRecupe();
      } else {
        this.randomProps?.unstashHeld(this.camera);
        this.sound.playRecupe();
      }
      this.activeSlot = 2;
    }
    this.emitState(true);
  }

  private dropSlot2Item(): void {
    if (!this.slot2Item) return;
    if (this.slot2Item.kind === 'weapon') {
      this.slot2Item.weapon.drop(this.scene, this.camera, this.controller, this.yaw, this.pitch);
    } else if (this.slot2Item.kind === 'bomb') {
      this.slot2Item.bomb.drop(this.scene, this.camera, this.controller, this.yaw, this.pitch);
    } else if (this.slot2Item.kind === 'dart') {
      if (this.map) {
        this.slot2Item.dart.drop(
          this.scene,
          this.camera,
          this.controller,
          this.yaw,
          this.pitch,
          this.map,
        );
      }
    } else {
      this.randomProps?.dropHeld(this.scene, this.camera, this.controller, this.yaw, this.pitch);
    }
    this.slot2Item = null;
  }

  public requestPointerLock(): void {
    const canvas = this.renderer.domElement;
    if (!canvas.requestPointerLock) return;
    try {
      const maybePromise = canvas.requestPointerLock() as unknown as Promise<void> | undefined;
      if (maybePromise && typeof maybePromise.catch === 'function') {
        maybePromise.catch(() => {
          // Drag-look fallback stays active when iframe restricts pointer lock
        });
      }
    } catch {
      // Ignore
    }
  }

  public exitPointerLock(): void {
    if (document.pointerLockElement === this.renderer.domElement && document.exitPointerLock) {
      this.suppressNextUnlockPause = true;
      try {
        document.exitPointerLock();
      } catch {
        this.suppressNextUnlockPause = false;
      }
    }
  }

  private clearInputs(): void {
    this.heldCodes.clear();
    this.heldKeys.clear();
    this.shiftDown = false;
    this.ctrlDown = false;
    this.jumpQueued = false;
    this.isDraggingLook = false;
    this.rightMouseDown = false;
    this.pointerDownOnCanvas = false;
    if (this.settings.aimMode === 'hold' && !this.calibratingGun) {
      this.getHeldWeapon()?.setAiming(false);
    }
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    if (this.phase !== 'playing') return;

    this.sound.unlock();
    this.shiftDown = e.shiftKey;
    this.ctrlDown = e.ctrlKey;

    if (e.code === 'Escape') {
      e.preventDefault();
      this.callbacks.onRequestPause();
      return;
    }

    if (this.pendingPointerLock && !this.pointerLocked && !this.calibratingGun && !e.repeat) {
      this.requestPointerLock();
    }

    // Prevent browser shortcuts (e.g. Ctrl+S, Ctrl+D, Ctrl+Z while crouching with Ctrl+ZQSD)
    if (
      e.ctrlKey ||
      e.code === 'ControlLeft' ||
      e.code === 'ControlRight' ||
      e.code === 'Space' ||
      e.code === 'ArrowUp' ||
      e.code === 'ArrowDown' ||
      e.code === 'ArrowLeft' ||
      e.code === 'ArrowRight' ||
      e.code === 'PageUp' ||
      e.code === 'PageDown'
    ) {
      e.preventDefault();
    }

    if (this.eliminatedTimer > 0) return;

    // Equipment slot switching: [1] Knife, [2] Picked-up weapon/item
    if ((e.code === 'Digit1' || e.code === 'Numpad1') && !e.repeat) {
      this.switchToSlot(1);
      return;
    }
    if ((e.code === 'Digit2' || e.code === 'Numpad2') && !e.repeat) {
      this.switchToSlot(2);
      return;
    }

    // Toggle noclip (passe-murs) with N
    if (e.code === 'KeyN' && !e.repeat) {
      this.controller.toggleNoclip();
      this.emitState(true);
      return;
    }

    // Toggle held item calibration / size editor (G)
    if (e.code === 'KeyG' && !e.repeat) {
      const hasCalibratable =
        Boolean(this.getHeldCalibratableKind()) ||
        (this.activeSlot === 2 && this.slot2Item?.kind === 'prop');
      if (hasCalibratable) {
        this.setCalibratingGun(!this.calibratingGun);
      }
      return;
    }

    // Pickup utility item or prop (E) into Slot 2 (swapping previous Slot 2 item if needed)
    if (e.code === 'KeyE' && !e.repeat) {
      const targetedWeapon = this.getTargetedWeapon();
      const targetedBomb = this.bomb && this.bomb.canPickup() ? this.bomb : null;
      const targetedDart = this.dart && this.dart.canPickup() ? this.dart : null;
      const targetedProp = this.randomProps?.targetedProp ?? null;

      if (targetedWeapon) {
        if (this.slot2Item) this.dropSlot2Item();
        this.knife?.holster();
        targetedWeapon.pickup(this.camera);
        this.slot2Item = { kind: 'weapon', weapon: targetedWeapon };
        this.activeSlot = 2;
        this.calibratingGun = false;
        if (targetedWeapon.kind === 'watergun') {
          this.sound.playWatergunEquip();
        } else {
          this.sound.playRecupe();
        }
        this.emitState(true);
      } else if (targetedBomb) {
        if (this.slot2Item) this.dropSlot2Item();
        this.knife?.holster();
        targetedBomb.pickup(this.camera);
        this.slot2Item = { kind: 'bomb', bomb: targetedBomb };
        this.activeSlot = 2;
        this.calibratingGun = false;
        this.sound.playRecupe();
        this.emitState(true);
      } else if (targetedDart) {
        if (this.slot2Item) this.dropSlot2Item();
        this.knife?.holster();
        targetedDart.pickup(this.camera);
        this.slot2Item = { kind: 'dart', dart: targetedDart };
        this.activeSlot = 2;
        this.calibratingGun = false;
        this.sound.playRecupe();
        this.emitState(true);
      } else if (targetedProp) {
        if (this.slot2Item) this.dropSlot2Item();
        this.knife?.holster();
        const picked = this.randomProps?.pickupTargeted(this.camera);
        if (picked) {
          this.slot2Item = { kind: 'prop', prop: picked };
          this.activeSlot = 2;
          this.calibratingGun = false;
          this.sound.playRecupe();
          this.emitState(true);
        }
      }
      return;
    }

    // Drop held Slot 2 item (F). Slot 1 Knife cannot be dropped!
    if (e.code === 'KeyF' && !e.repeat) {
      if (this.activeSlot === 2 && this.slot2Item) {
        this.calibratingGun = false;
        this.dropSlot2Item();
        this.activeSlot = 1;
        this.knife?.equip(this.camera);
        this.sound.playDrop();
        this.emitState(true);
      }
      return;
    }

    if (e.code === 'KeyR' && !e.repeat) {
      const heldWeapon = this.getHeldWeapon();
      if (heldWeapon && heldWeapon.startReload()) {
        if (heldWeapon.kind === 'watergun') {
          this.sound.playWatergunReload();
        } else if (heldWeapon.kind === 'nerfgun') {
          this.sound.playNerfReload();
        } else {
          this.sound.playWoodgunReload();
        }
        this.emitState(true);
      }
      return;
    }

    // Voluntary ±0.5m phase-through step keys
    const step = 0.5;
    const sinY = Math.sin(this.yaw);
    const cosY = Math.cos(this.yaw);

    if (e.code === 'KeyO' || e.code === 'PageUp') {
      this.controller.nudge(0, step, 0);
      this.emitState(true);
      return;
    }
    if (e.code === 'KeyU' || e.code === 'PageDown') {
      this.controller.nudge(0, -step, 0);
      this.emitState(true);
      return;
    }
    if (e.code === 'KeyI') {
      this.controller.nudge(-sinY * step, 0, -cosY * step);
      this.emitState(true);
      return;
    }
    if (e.code === 'KeyK') {
      this.controller.nudge(sinY * step, 0, cosY * step);
      this.emitState(true);
      return;
    }
    if (e.code === 'KeyL') {
      this.controller.nudge(cosY * step, 0, -sinY * step);
      this.emitState(true);
      return;
    }
    if (e.code === 'KeyJ') {
      this.controller.nudge(-cosY * step, 0, sinY * step);
      this.emitState(true);
      return;
    }

    if (e.code === 'Space' && !e.repeat) {
      this.jumpQueued = true;
    }

    this.heldCodes.add(e.code);
    if (e.key.length === 1) {
      this.heldKeys.add(e.key.toLowerCase());
    }
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    this.shiftDown = e.shiftKey;
    this.ctrlDown = e.ctrlKey;
    this.heldCodes.delete(e.code);
    if (e.key.length === 1) {
      this.heldKeys.delete(e.key.toLowerCase());
    }
  };

  private onWindowBlur = (): void => {
    this.clearInputs();
    this.sound.stopMovement();
  };

  private onPointerLockChange = (): void => {
    const nowLocked = document.pointerLockElement === this.renderer.domElement;
    const unlockedFromGame = this.pointerLocked && !nowLocked;
    this.pointerLocked = nowLocked;

    if (nowLocked) {
      this.suppressNextUnlockPause = false;
      this.pendingPointerLock = false;
    } else if (unlockedFromGame) {
      if (this.suppressNextUnlockPause) {
        this.suppressNextUnlockPause = false;
      } else if (this.phase === 'playing' && !this.calibratingGun && this.loaded) {
        this.callbacks.onRequestPause();
      }
    }
    this.emitState(true);
  };

  private onContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
  };

  private fireHeldWeapon(): void {
    const weapon = this.getHeldWeapon();
    if (!weapon) return;
    const res = weapon.tryFire();
    if (res === 'fired') {
      const aimOrigin = new THREE.Vector3();
      this.camera.getWorldPosition(aimOrigin);
      const aimDir = new THREE.Vector3(0, 0, -1).applyEuler(
        new THREE.Euler(this.pitch, this.yaw, 0, 'YXZ'),
      );
      let bestDist = 40;
      let targetPoint = aimOrigin.clone().addScaledVector(aimDir, 40);
      if (this.map) {
        const aimRay = new THREE.Ray(aimOrigin, aimDir);
        const hit = this.map.bvh.raycastFirst(aimRay, THREE.DoubleSide);
        if (hit && hit.distance > 0.35 && hit.distance < bestDist) {
          bestDist = hit.distance;
          targetPoint = hit.point.clone();
        }
      }
      const propHit = this.randomProps?.raycastProjectile(aimOrigin, aimDir, bestDist);
      if (propHit && propHit.distance > 0.35 && propHit.distance < bestDist) {
        targetPoint = propHit.point.clone();
      }
      const muzzlePos = new THREE.Vector3();
      weapon.getMuzzleWorldPosition(muzzlePos);
      const shotDir = targetPoint.sub(muzzlePos).normalize();
      if (weapon.kind === 'watergun') {
        this.splats.spawnShot(muzzlePos, shotDir);
        this.sound.playWatergunShoot();
      } else if (weapon.kind === 'nerfgun') {
        this.nerfDarts?.spawnShot(muzzlePos, shotDir);
        this.sound.playNerfShoot();
      } else {
        this.toothpicks?.spawnShot(muzzlePos, shotDir);
        this.sound.playWoodgunShoot();
      }
      this.enforceImpactLimit();
    } else if (res === 'empty') {
      if (weapon.startReload()) {
        if (weapon.kind === 'watergun') {
          this.sound.playWatergunReload();
        } else if (weapon.kind === 'nerfgun') {
          this.sound.playNerfReload();
        } else {
          this.sound.playWoodgunReload();
        }
      }
    }
    this.emitState(true);
  }

  private performPrimaryHandAction(): void {
    if (this.eliminatedTimer > 0) return;

    if (this.activeSlot === 1) {
      if (this.knife?.trySlash()) {
        const origin = new THREE.Vector3();
        this.camera.getWorldPosition(origin);
        const dir = new THREE.Vector3(0, 0, -1).applyEuler(
          new THREE.Euler(this.pitch, this.yaw, 0, 'YXZ'),
        );
        const propHit = this.randomProps?.raycastProjectile(origin, dir, 2.2);
        if (propHit) {
          propHit.prop.applyProjectileImpact(dir, 6.2);
          this.sound.playKnifeSlash(true);
        } else {
          this.sound.playKnifeSlash(false);
        }
      }
      return;
    }

    if (!this.slot2Item) return;

    if (this.slot2Item.kind === 'weapon') {
      this.fireHeldWeapon();
      return;
    }

    if (this.slot2Item.kind === 'bomb') {
      const b = this.slot2Item.bomb;
      if (!b.armed) {
        if (b.arm()) {
          this.sound.playBombArm();
          this.emitState(true);
        }
      } else {
        b.throwArmed(this.scene, this.camera, this.controller, this.yaw, this.pitch);
        this.slot2Item = null;
        this.activeSlot = 1;
        this.knife?.equip(this.camera);
        this.calibratingGun = false;
        this.emitState(true);
      }
      return;
    }

    if (this.slot2Item.kind === 'dart') {
      const d = this.slot2Item.dart;
      const aimOrigin = new THREE.Vector3();
      this.camera.getWorldPosition(aimOrigin);
      const aimDir = new THREE.Vector3(0, 0, -1).applyEuler(
        new THREE.Euler(this.pitch, this.yaw, 0, 'YXZ'),
      );
      let bestDist = 45;
      let targetPoint = aimOrigin.clone().addScaledVector(aimDir, 45);
      if (this.map) {
        const aimRay = new THREE.Ray(aimOrigin, aimDir);
        const hit = this.map.bvh.raycastFirst(aimRay, THREE.DoubleSide);
        if (hit && hit.distance > 0.35 && hit.distance < bestDist) {
          bestDist = hit.distance;
          targetPoint = hit.point.clone();
        }
      }
      const propHit = this.randomProps?.raycastProjectile(aimOrigin, aimDir, bestDist);
      if (propHit && propHit.distance > 0.35 && propHit.distance < bestDist) {
        targetPoint = propHit.point.clone();
      }
      d.throwOnce(this.scene, this.camera, aimOrigin, targetPoint);
      this.sound.playDartThrow();
      this.slot2Item = null;
      this.activeSlot = 1;
      this.knife?.equip(this.camera);
      this.calibratingGun = false;
      this.emitState(true);
      return;
    }

    if (
      this.slot2Item.kind === 'prop' &&
      this.randomProps?.throwHeld(this.scene, this.camera, this.controller, this.yaw, this.pitch)
    ) {
      this.slot2Item = null;
      this.activeSlot = 1;
      this.knife?.equip(this.camera);
      this.calibratingGun = false;
      this.emitState(true);
    }
  }

  private handleBombExplosion(origin: THREE.Vector3): void {
    if (!this.map) return;

    if (this.slot2Item?.kind === 'bomb') {
      this.slot2Item = null;
      if (this.activeSlot === 2) {
        this.activeSlot = 1;
        this.knife?.equip(this.camera);
      }
      this.calibratingGun = false;
    }

    this.splats.spawnExplosion(origin, this.map, this.randomProps);
    this.toothpicks?.spawnExplosionBurst(origin, 24);
    this.enforceImpactLimit();
    this.sound.playBombExplosion();

    // Blast impulse on nearby loose props & ground weapons
    const blastRadius = 6.0;
    const tmpDir = new THREE.Vector3();
    if (this.randomProps) {
      for (const p of this.randomProps.props) {
        if (p.state !== 'ground') continue;
        tmpDir.set(p.x - origin.x, p.y - origin.y + 0.25, p.z - origin.z);
        const dist = tmpDir.length();
        if (dist < blastRadius && dist > 1e-4) {
          tmpDir.divideScalar(dist);
          const strength = (1 - dist / blastRadius) * 12.5;
          p.applyProjectileImpact(tmpDir, strength);
        }
      }
    }
    for (const w of this.weapons) {
      if (w.state !== 'ground') continue;
      tmpDir.set(w.x - origin.x, w.y - origin.y + 0.25, w.z - origin.z);
      const dist = tmpDir.length();
      if (dist < blastRadius && dist > 1e-4) {
        tmpDir.divideScalar(dist);
        w.applyBlastImpulse(tmpDir, (1 - dist / blastRadius) * 9.5);
      }
    }

    // Damage & knockback on player (even the thrower!)
    const playerCenter = new THREE.Vector3(
      this.controller.x,
      this.controller.y + 0.9,
      this.controller.z,
    );
    const toPlayer = playerCenter.clone().sub(origin);
    const distToPlayer = toPlayer.length();
    if (distToPlayer < blastRadius) {
      const losOrigin = origin.clone();
      losOrigin.y += 0.12;
      const losDir = playerCenter.clone().sub(losOrigin);
      const losLen = losDir.length();
      let occlusionFactor = 1.0;
      if (losLen > 0.2) {
        losDir.divideScalar(losLen);
        const losRay = new THREE.Ray(losOrigin, losDir);
        const wallHit = this.map.bvh.raycastFirst(losRay, THREE.DoubleSide);
        if (wallHit && wallHit.distance < losLen - 0.25 && distToPlayer > 1.4) {
          occlusionFactor = 0.42;
        }
      }

      const falloff = Math.max(0, 1 - distToPlayer / blastRadius);
      const damage = Math.max(
        6,
        Math.round(85 * Math.pow(falloff, 1.3) * occlusionFactor),
      );
      this.playerPain = Math.min(GameEngine.PLAYER_MAX_PAIN, this.playerPain + damage);
      this.damageFlash = 1.0;

      if (distToPlayer > 1e-4) {
        toPlayer.divideScalar(distToPlayer);
      } else {
        toPlayer.set(0, 1, 0);
      }
      const knock = (4.5 + 8.5 * falloff) * occlusionFactor;
      this.controller.vx += toPlayer.x * knock;
      this.controller.vz += toPlayer.z * knock;
      this.controller.vy = Math.max(this.controller.vy, (2.4 + 4.2 * falloff) * occlusionFactor);
      this.controller.grounded = false;
      this.controller.triggerMicroStun(0.35);

      if (this.playerPain >= GameEngine.PLAYER_MAX_PAIN) {
        this.eliminatedTimer = 1.8;
        this.clearInputs();
        this.sound.stopMovement();
      }
    }

    this.emitState(true);
  }

  private onCanvasMouseDown = (e: MouseEvent): void => {
    if (this.phase !== 'playing') return;
    this.sound.unlock();

    if (e.button === 2) {
      e.preventDefault();
      this.rightMouseDown = true;
      const weapon = this.getHeldWeapon();
      if (weapon && !weapon.isReloading) {
        if (this.calibratingGun || this.settings.aimMode === 'toggle') {
          weapon.setAiming(!weapon.aiming);
        } else {
          weapon.setAiming(true);
        }
        this.emitState(true);
      }
      return;
    }

    if (this.calibratingGun || e.button !== 0) return;

    if (this.pointerLocked) {
      this.performPrimaryHandAction();
      return;
    }

    this.isDraggingLook = true;
    this.pointerDownOnCanvas = true;
    this.pointerDownX = e.clientX;
    this.pointerDownY = e.clientY;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
    this.requestPointerLock();
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (this.phase !== 'playing') return;

    if (this.rightMouseDown && e.pointerType === 'mouse' && (e.buttons & 2) === 0) {
      this.rightMouseDown = false;
      const weapon = this.getHeldWeapon();
      if (weapon && !this.calibratingGun && this.settings.aimMode === 'hold' && weapon.aiming) {
        weapon.setAiming(false);
        this.emitState(true);
      }
    }

    const sens = 0.0022 * this.settings.mouseSensitivity;
    if (this.pointerLocked) {
      this.yaw -= e.movementX * sens;
      this.pitch -= e.movementY * sens;
    } else if (this.isDraggingLook) {
      const dx = e.clientX - this.lastPointerX;
      const dy = e.clientY - this.lastPointerY;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
      this.yaw -= dx * sens * 1.35;
      this.pitch -= dy * sens * 1.35;
    } else {
      return;
    }

    const maxPitch = Math.PI * 0.47;
    this.pitch = Math.max(-maxPitch, Math.min(maxPitch, this.pitch));
  };

  private onMouseUp = (e: MouseEvent): void => {
    if (e.button === 2) {
      this.rightMouseDown = false;
      const weapon = this.getHeldWeapon();
      if (weapon && !this.calibratingGun && this.settings.aimMode === 'hold') {
        weapon.setAiming(false);
        this.emitState(true);
      }
      return;
    }

    if (
      this.pointerDownOnCanvas &&
      !this.pointerLocked &&
      !this.calibratingGun &&
      this.phase === 'playing' &&
      e.button === 0
    ) {
      const moved = Math.hypot(e.clientX - this.pointerDownX, e.clientY - this.pointerDownY);
      if (moved < 6) {
        this.performPrimaryHandAction();
      }
    }
    this.isDraggingLook = false;
    this.pointerDownOnCanvas = false;
  };

  private onResize = (): void => {
    if (this.disposed) return;
    const width = this.container.clientWidth || window.innerWidth;
    const height = Math.max(1, this.container.clientHeight || window.innerHeight);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
    this.renderer.setPixelRatio(
      this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 1.5),
    );
  };

  private bindEvents(): void {
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onWindowBlur);
    window.addEventListener('resize', this.onResize);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('mouseup', this.onMouseUp);
    document.addEventListener('pointerlockchange', this.onPointerLockChange);
    this.renderer.domElement.addEventListener('mousedown', this.onCanvasMouseDown);
    this.container.addEventListener('contextmenu', this.onContextMenu);
  }

  private unbindEvents(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onWindowBlur);
    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('mouseup', this.onMouseUp);
    document.removeEventListener('pointerlockchange', this.onPointerLockChange);
    this.renderer.domElement.removeEventListener('mousedown', this.onCanvasMouseDown);
    this.container.removeEventListener('contextmenu', this.onContextMenu);
  }

  private readMovementAxes(): {
    forward: number;
    right: number;
    vertical: number;
    sprint: boolean;
    crouch: boolean;
    jumpHeld: boolean;
  } {
    const fwd =
      this.heldCodes.has('KeyW') ||
      this.heldCodes.has('ArrowUp') ||
      this.heldKeys.has('z');
    const back =
      this.heldCodes.has('KeyS') ||
      this.heldCodes.has('ArrowDown') ||
      this.heldKeys.has('s');
    const left =
      this.heldCodes.has('KeyA') ||
      this.heldCodes.has('ArrowLeft') ||
      this.heldKeys.has('q');
    const right =
      this.heldCodes.has('KeyD') ||
      this.heldCodes.has('ArrowRight') ||
      this.heldKeys.has('d');

    const up = this.heldCodes.has('Space');
    const crouch =
      this.ctrlDown ||
      this.heldCodes.has('ControlLeft') ||
      this.heldCodes.has('ControlRight');
    const sprint =
      this.shiftDown ||
      this.heldCodes.has('ShiftLeft') ||
      this.heldCodes.has('ShiftRight');

    return {
      forward: (fwd ? 1 : 0) - (back ? 1 : 0),
      right: (right ? 1 : 0) - (left ? 1 : 0),
      vertical: (up ? 1 : 0) - (crouch ? 1 : 0),
      sprint,
      crouch,
      jumpHeld: up,
    };
  }

  private updateSimulation(dt: number): void {
    if (!this.map) {
      this.camera.position.set(0, 2, 4);
      this.camera.lookAt(0, 1, 0);
      return;
    }

    if (this.damageFlash > 0) {
      this.damageFlash = Math.max(0, this.damageFlash - dt * 2.2);
    }

    if (this.phase === 'paused') {
      this.sound.stopMovement();
      this.stepEvents.length = 0;
      this.controller.step(
        dt,
        {
          forward: 0,
          right: 0,
          vertical: 0,
          sprint: false,
          crouch: false,
          jumpHeld: false,
          jumpJustPressed: false,
          yaw: this.yaw,
        },
        this.map,
        this.stepEvents,
      );
      this.updateCameraTransform(dt, false);
      for (const w of this.weapons) {
        w.update(dt, this.controller, this.map, this.controller.walkCycle, false);
        w.setCursorTargeted(false);
      }
      if (this.bomb) {
        const ev = this.bomb.update(
          dt,
          this.scene,
          this.camera,
          this.controller,
          this.map,
          this.controller.walkCycle,
          false,
        );
        this.bomb.setCursorTargeted(false);
        if (ev.explodedAt) this.handleBombExplosion(ev.explodedAt);
      }
      if (this.dart) {
        const dartEv = this.dart.update(
          dt,
          this.map,
          this.controller.walkCycle,
          false,
          this.randomProps,
        );
        this.dart.setCursorTargeted(false);
        if (dartEv.stuckNow) this.sound.playDartImpact();
      }
      this.knife?.update(dt, this.controller.walkCycle, false);
      this.randomProps?.update(dt, this.controller, this.map, this.controller.walkCycle, false);
      this.splats.update(dt, this.map, this.randomProps);
      this.toothpicks?.update(dt, this.map, this.randomProps);
      this.nerfDarts?.update(dt, this.map, this.randomProps);
      this.randomProps?.updateCursorTarget(this.camera, this.map, false);
      return;
    }

    if (this.eliminatedTimer > 0) {
      this.eliminatedTimer = Math.max(0, this.eliminatedTimer - dt);
      if (this.eliminatedTimer === 0) {
        this.controller.reset();
        this.currentEyeHeight = this.controller.getTargetEyeHeight();
        this.yaw = 0;
        this.pitch = -0.04;
        this.playerPain = 0;
        this.damageFlash = 0;
        this.slot2Item = null;
        this.activeSlot = 1;
        this.knife?.equip(this.camera);
        this.emitState(true);
      }
    }

    const isDead = this.eliminatedTimer > 0;
    const axes = isDead
      ? { forward: 0, right: 0, vertical: 0, sprint: false, crouch: false, jumpHeld: false }
      : this.readMovementAxes();
    const jumpJustPressed = !isDead && this.jumpQueued;
    this.jumpQueued = false;

    this.stepEvents.length = 0;
    this.controller.step(
      dt,
      {
        forward: axes.forward,
        right: axes.right,
        vertical: axes.vertical,
        sprint: axes.sprint,
        crouch: axes.crouch,
        jumpHeld: axes.jumpHeld,
        jumpJustPressed,
        yaw: this.yaw,
      },
      this.map,
      this.stepEvents,
    );

    for (let i = 0; i < this.stepEvents.length; i++) {
      const ev = this.stepEvents[i];
      if (ev.type === 'jump') {
        this.sound.playJumpTakeoff();
      } else if (ev.type === 'land') {
        this.sound.playJumpLand();
      }
    }

    const isMovingHoriz =
      !isDead &&
      (axes.forward !== 0 || axes.right !== 0) &&
      Math.hypot(this.controller.vx, this.controller.vz) > 0.4;
    const onGroundOrNoclip = this.controller.grounded || this.controller.noclip;

    let audioMode: MovementAudioMode = 'idle';
    if (isMovingHoriz && onGroundOrNoclip) {
      if (this.controller.crouching) {
        audioMode = 'crouch';
      } else if (this.controller.sprinting) {
        audioMode = 'sprint';
      } else {
        audioMode = 'walk';
      }
    }
    this.sound.updateMovementAudio(audioMode);

    this.updateCameraTransform(dt, this.controller.sprinting);

    const prevWeaponTarget = this.getTargetedWeapon();
    const prevBombTargeted = Boolean(this.bomb?.cursorTargeted);
    const prevDartTargeted = Boolean(this.dart?.cursorTargeted);
    const prevPropTarget = this.randomProps?.targetedProp ?? null;

    for (const w of this.weapons) {
      w.update(dt, this.controller, this.map, this.controller.walkCycle, isMovingHoriz);
    }

    if (this.bomb) {
      const ev = this.bomb.update(
        dt,
        this.scene,
        this.camera,
        this.controller,
        this.map,
        this.controller.walkCycle,
        isMovingHoriz,
      );
      if (ev.urgentTick) this.sound.playBombTick(true);
      else if (ev.tick) this.sound.playBombTick(false);
      if (ev.explodedAt) this.handleBombExplosion(ev.explodedAt);
    }

    if (this.dart) {
      const dartEv = this.dart.update(
        dt,
        this.map,
        this.controller.walkCycle,
        isMovingHoriz,
        this.randomProps,
      );
      if (dartEv.stuckNow) this.sound.playDartImpact();
    }

    this.knife?.update(dt, this.controller.walkCycle, isMovingHoriz);
    this.randomProps?.update(
      dt,
      this.controller,
      this.map,
      this.controller.walkCycle,
      isMovingHoriz,
    );

    // Raycast ground pickups (available whether holding Slot 1 Knife or Slot 2 item)
    const canScanPickups = !this.calibratingGun && !isDead;
    let bestKind: 'weapon' | 'bomb' | 'dart' | null = null;
    let bestWeapon: WaterGunProp | null = null;
    let bestDist = Infinity;

    if (canScanPickups) {
      for (const w of this.weapons) {
        const dist = w.raycastCursor(this.camera, this.map);
        if (dist !== null && dist < bestDist) {
          bestDist = dist;
          bestWeapon = w;
          bestKind = 'weapon';
        }
      }
      if (this.bomb) {
        const bombDist = this.bomb.raycastCursor(this.camera, this.map);
        if (bombDist !== null && bombDist < bestDist) {
          bestDist = bombDist;
          bestWeapon = null;
          bestKind = 'bomb';
        }
      }
      if (this.dart) {
        const dartDist = this.dart.raycastCursor(this.camera, this.map);
        if (dartDist !== null && dartDist < bestDist) {
          bestDist = dartDist;
          bestWeapon = null;
          bestKind = 'dart';
        }
      }
    }

    for (const w of this.weapons) {
      w.setCursorTargeted(bestKind === 'weapon' && w === bestWeapon);
    }
    this.bomb?.setCursorTargeted(bestKind === 'bomb');
    this.dart?.setCursorTargeted(bestKind === 'dart');

    const nowPropTarget =
      this.randomProps?.updateCursorTarget(
        this.camera,
        this.map,
        canScanPickups && bestKind === null,
      ) ?? null;

    this.splats.update(dt, this.map, this.randomProps);
    this.toothpicks?.update(dt, this.map, this.randomProps);
    this.nerfDarts?.update(dt, this.map, this.randomProps);
    this.enforceImpactLimit();

    const targetChanged =
      prevWeaponTarget !== bestWeapon ||
      prevBombTargeted !== Boolean(this.bomb?.cursorTargeted) ||
      prevDartTargeted !== Boolean(this.dart?.cursorTargeted) ||
      prevPropTarget !== nowPropTarget;
    this.emitState(targetChanged);
  }

  private updateCameraTransform(dt: number, isSprinting: boolean): void {
    const targetEye = this.controller.getTargetEyeHeight();
    this.currentEyeHeight = THREE.MathUtils.damp(this.currentEyeHeight, targetEye, 14, dt);

    const horizSpeed = Math.hypot(this.controller.vx, this.controller.vz);
    const bobAmp = this.controller.crouching ? 0.02 : isSprinting ? 0.048 : 0.03;
    const bobTarget =
      !this.controller.noclip && this.controller.grounded && horizSpeed > 0.6
        ? Math.sin(this.controller.walkCycle) * bobAmp
        : 0;

    this.bobOffset = THREE.MathUtils.damp(this.bobOffset, bobTarget, 14, dt);

    const heldWeapon = this.getHeldWeapon();
    const isAiming = Boolean(heldWeapon && heldWeapon.aiming);
    const baseFov = isAiming ? Math.max(45, this.settings.fov - 11) : this.settings.fov;
    const targetFov = baseFov + (isSprinting && horizSpeed > 5.0 && !isAiming ? 6.0 : 0);
    if (Math.abs(this.currentFov - targetFov) > 0.02) {
      this.currentFov = THREE.MathUtils.damp(this.currentFov, targetFov, 10, dt);
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
    }

    this.camera.position.set(
      this.controller.x,
      this.controller.y +
        this.currentEyeHeight +
        this.bobOffset -
        this.controller.landingImpulse,
      this.controller.z,
    );
    this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
  }

  private afterDraw(cb: () => void): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (this.disposed) {
        if (sync) gl.deleteSync(sync);
        return;
      }
      const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (state === gl.UNSIGNALED) {
        this.frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        this.frameId = window.setTimeout(cb, 80);
      }
    };
    this.frameId = window.setTimeout(poll, 5);
  }

  private tick = (): void => {
    if (this.disposed) return;

    const rawDt = this.clock.getDelta();
    const dt = Math.min(rawDt || 0.016, 0.05);

    this.updateSimulation(dt);
    this.renderer.render(this.scene, this.camera);

    if (this.isSoftwareGl) {
      this.afterDraw(this.tick);
    } else {
      this.frameId = requestAnimationFrame(this.tick);
    }
  };

  public dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.frameId);
    clearTimeout(this.frameId);
    this.unbindEvents();
    this.exitPointerLock();
    this.splats.dispose();
    this.toothpicks?.dispose();
    this.nerfDarts?.dispose();
    this.nerfDarts = null;
    this.knife?.dispose();
    this.knife = null;
    this.bomb?.dispose();
    this.bomb = null;
    this.dart?.dispose();
    this.dart = null;
    for (const w of this.weapons) {
      w.dispose();
    }
    this.weapons = [];
    this.randomProps?.dispose();
    this.map?.dispose();
    this.envRenderTarget.dispose();
    this.sound.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
