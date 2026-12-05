import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { SoundEngine, type MovementAudioMode } from './audio';
import { WaterGunProp } from './item';
import { FirstPersonController, type StepEvent } from './physics';
import { WaterSplatSystem } from './splats';
import {
  DEFAULT_GAME_SETTINGS,
  type AudioVolumes,
  type GamePhase,
  type GameSettings,
  type HeldPose,
  type HudState,
} from './types';
import { loadGameMap, type LoadedMap } from './world';

export interface EngineCallbacks {
  onStateChange: (state: HudState) => void;
  onRequestPause: () => void;
}

export class GameEngine {
  private container: HTMLElement;
  private callbacks: EngineCallbacks;

  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private envRenderTarget: THREE.WebGLRenderTarget;
  private map: LoadedMap | null = null;
  private waterGun: WaterGunProp | null = null;
  private splats: WaterSplatSystem;
  private controller = new FirstPersonController();
  private sound = new SoundEngine();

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
  private pointerDownOnCanvas = false;
  private pointerDownX = 0;
  private pointerDownY = 0;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private pointerLocked = false;
  private suppressNextUnlockPause = false;
  private calibratingGun = false;
  private settings: GameSettings = { ...DEFAULT_GAME_SETTINGS };
  private loaded = false;
  private loadError: string | null = null;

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

      this.waterGun = await WaterGunProp.load(
        this.scene,
        loadedMap,
        maxAniso,
        this.isSoftwareGl,
      );
      if (this.disposed) {
        this.waterGun.dispose();
        this.waterGun = null;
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

  private emitState(force: boolean): void {
    const now = performance.now();
    if (!force && now - this.lastStateEmit < 100) return;
    this.lastStateEmit = now;

    this.callbacks.onStateChange({
      pointerLocked: this.pointerLocked,
      loaded: this.loaded,
      loadError: this.loadError,
      noclip: this.controller.noclip,
      crouching: this.controller.crouching,
      sprinting: this.controller.sprinting,
      hasWaterGun: this.waterGun?.state === 'held',
      canPickupWaterGun: Boolean(this.waterGun?.canPickup()),
      calibratingGun: this.calibratingGun && this.waterGun?.state === 'held',
      aimingGun: Boolean(this.waterGun?.state === 'held' && this.waterGun.aiming),
      waterGunAmmo: this.waterGun?.ammo ?? WaterGunProp.MAX_AMMO,
      waterGunMaxAmmo: WaterGunProp.MAX_AMMO,
      reloadingWaterGun: Boolean(this.waterGun?.state === 'held' && this.waterGun.isReloading),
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
  }

  public clearSplats(): void {
    this.splats.clear();
  }

  public setHeldPose(pose: HeldPose): void {
    this.waterGun?.setHeldPose(pose);
  }

  public setAimPose(pose: HeldPose): void {
    this.waterGun?.setAimPose(pose);
  }

  public setAimingGun(active: boolean): void {
    if (!this.waterGun || this.waterGun.state !== 'held') return;
    this.waterGun.setAiming(active);
    this.emitState(true);
  }

  public setCalibratingGun(active: boolean): void {
    const next = active && this.waterGun?.state === 'held';
    this.calibratingGun = next;
    if (next) {
      this.clearInputs();
      this.exitPointerLock();
    } else if (this.phase === 'playing') {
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
        this.requestPointerLock();
      }
    } else {
      this.clearInputs();
      this.sound.stopAll();
      this.exitPointerLock();
    }
  }

  public resetPlayer(): void {
    this.controller.reset();
    this.currentEyeHeight = this.controller.getTargetEyeHeight();
    this.yaw = 0;
    this.pitch = -0.04;
    this.calibratingGun = false;
    this.splats.clear();
    this.waterGun?.resetToGround(this.scene);
    this.sound.stopMovement();
    this.emitState(true);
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
    this.pointerDownOnCanvas = false;
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    if (this.phase !== 'playing') return;

    this.sound.unlock();
    this.shiftDown = e.shiftKey;
    this.ctrlDown = e.ctrlKey;

    if (e.code === 'Escape') {
      this.callbacks.onRequestPause();
      return;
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

    // Toggle noclip (passe-murs) with N
    if (e.code === 'KeyN' && !e.repeat) {
      this.controller.toggleNoclip();
      this.emitState(true);
      return;
    }

    // Toggle held weapon calibration (G)
    if (e.code === 'KeyG' && !e.repeat) {
      if (this.waterGun && this.waterGun.state === 'held') {
        this.setCalibratingGun(!this.calibratingGun);
      }
      return;
    }

    // Pickup watergun (E) / Drop watergun (F) / Reload watergun (R)
    if (e.code === 'KeyE' && !e.repeat) {
      if (this.waterGun && this.waterGun.canPickup()) {
        this.waterGun.pickup(this.camera);
        this.sound.playWatergunEquip();
        this.emitState(true);
      }
      return;
    }
    if (e.code === 'KeyF' && !e.repeat) {
      if (this.waterGun && this.waterGun.state === 'held') {
        this.calibratingGun = false;
        this.waterGun.drop(this.scene, this.camera, this.controller, this.yaw, this.pitch);
        this.sound.playDrop();
        this.emitState(true);
      }
      return;
    }
    if (e.code === 'KeyR' && !e.repeat) {
      if (this.waterGun && this.waterGun.startReload()) {
        this.sound.playWatergunReload();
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

  private fireHeldWaterGun(): void {
    if (!this.waterGun || this.waterGun.state !== 'held') return;
    const res = this.waterGun.tryFire();
    if (res === 'fired') {
      const aimOrigin = new THREE.Vector3();
      this.camera.getWorldPosition(aimOrigin);
      const aimDir = new THREE.Vector3(0, 0, -1).applyEuler(
        new THREE.Euler(this.pitch, this.yaw, 0, 'YXZ'),
      );
      let targetPoint = aimOrigin.clone().addScaledVector(aimDir, 40);
      if (this.map) {
        const aimRay = new THREE.Ray(aimOrigin, aimDir);
        const hit = this.map.bvh.raycastFirst(aimRay, THREE.DoubleSide);
        if (hit && hit.distance > 0.35 && hit.distance < 40) {
          targetPoint = hit.point.clone();
        }
      }
      const muzzlePos = new THREE.Vector3();
      this.waterGun.getMuzzleWorldPosition(muzzlePos);
      const shotDir = targetPoint.sub(muzzlePos).normalize();
      this.splats.spawnShot(muzzlePos, shotDir);
      this.sound.playWatergunShoot();
    } else if (res === 'empty') {
      if (this.waterGun.startReload()) {
        this.sound.playWatergunReload();
      }
    }
    this.emitState(true);
  }

  private onCanvasPointerDown = (e: PointerEvent): void => {
    if (this.phase !== 'playing') return;
    this.sound.unlock();

    if (e.button === 2) {
      e.preventDefault();
      if (this.waterGun && this.waterGun.state === 'held') {
        this.waterGun.setAiming(!this.waterGun.aiming);
        this.emitState(true);
      }
      return;
    }

    if (this.calibratingGun || e.button !== 0) return;

    if (this.pointerLocked) {
      this.fireHeldWaterGun();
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

  private onPointerUp = (e: PointerEvent): void => {
    if (
      this.pointerDownOnCanvas &&
      !this.pointerLocked &&
      !this.calibratingGun &&
      this.phase === 'playing' &&
      e.button === 0
    ) {
      const moved = Math.hypot(e.clientX - this.pointerDownX, e.clientY - this.pointerDownY);
      if (moved < 6) {
        this.fireHeldWaterGun();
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
    window.addEventListener('pointerup', this.onPointerUp);
    document.addEventListener('pointerlockchange', this.onPointerLockChange);
    this.renderer.domElement.addEventListener('pointerdown', this.onCanvasPointerDown);
    this.container.addEventListener('contextmenu', this.onContextMenu);
  }

  private unbindEvents(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onWindowBlur);
    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    document.removeEventListener('pointerlockchange', this.onPointerLockChange);
    this.renderer.domElement.removeEventListener('pointerdown', this.onCanvasPointerDown);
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

    if (this.phase === 'paused') {
      this.sound.stopAll();
      return;
    }

    const axes = this.readMovementAxes();
    const jumpJustPressed = this.jumpQueued;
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

    // Trigger only the two requested movement soundtracks (Courir & Accroupi)
    const isMovingHoriz =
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
    const prevTargeted = this.waterGun?.cursorTargeted ?? false;
    this.waterGun?.update(
      dt,
      this.controller,
      this.map,
      this.controller.walkCycle,
      isMovingHoriz,
    );
    const nowTargeted = Boolean(this.waterGun?.updateCursorTarget(this.camera, this.map));
    this.splats.update(dt, this.map);
    this.emitState(prevTargeted !== nowTargeted);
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

    const isAiming = this.waterGun?.state === 'held' && this.waterGun.aiming;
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
    this.waterGun?.dispose();
    this.map?.dispose();
    this.envRenderTarget.dispose();
    this.sound.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
