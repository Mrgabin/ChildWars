import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { SoundEngine, type MovementAudioMode } from './audio';
import { BombProp } from './bomb';
import {
  getBombVariant,
  getKamikazeSupplyCount,
  isBombVariantId,
  normalizeBombPool,
  pickRandomBombVariant,
  type BombVariantId,
} from './bombVariants';
import { DartProp, prefetchDartAsset } from './dart';
import { DroneProp, prefetchDroneAsset, RemoteDroneManager } from './drone';
import { FakeGrenadeProp, prefetchFakeGrenadeAsset } from './fakeGrenade';
import { warmThirdPersonHeldVisuals } from './heldVisuals';
import { prefetchWeaponAssets, WaterGunProp, type GunKind } from './item';
import { KnifeProp } from './knife';
import {
  MiniCarExplosionSystem,
  MiniCarProp,
} from './minicar';
import {
  MultiplayerClient,
  type MultiplayerActionEvent,
  type MultiplayerCallbacks,
  type MultiplayerCarEvent,
  type MultiplayerDroneEvent,
  type MultiplayerHitEvent,
  type MultiplayerItemEvent,
  type MultiplayerSheepEvent,
} from './multiplayer';
import { NerfDartSystem } from './nerfDarts';
import { FirstPersonController, type StepEvent } from './physics';
import {
  AVAILABLE_SKINS,
  DEFAULT_CHARACTER_POSE,
  DEFAULT_SHEEP_RIDER_POSE,
  DEFAULT_SKIN_ID,
  normalizeSkinId,
  type PlayerRigInstance,
} from './playerModel';
import {
  getRandomPropDescriptors,
  prefetchRandomPropAssets,
  RandomProp,
  RandomPropManager,
} from './props';
import { RemotePlayerManager, type RemotePlayerHit } from './remotePlayers';
import {
  ReplayRecorder,
  sampleReplayClip,
  type ReplayActorPose,
  type ReplayClip,
} from './replay';
import {
  createSheepVisualRig,
  DEFAULT_SHEEP_MODEL_POSE,
  loadSheepPrototype,
  SheepManager,
  type SheepPrototype,
  type SheepVisualRig,
} from './sheep';
import {
  computeTableSpawnSpot,
  scanRoomSpawnPools,
  type DiningRoomTableBudget,
  type RoomSpawnPools,
} from './spawn';
import { createSeededRng, deriveSubSeed } from './rng';
import { WaterSplatSystem } from './splats';
import { ToothpickSystem } from './toothpicks';
import {
  createDefaultRoomConfig,
  DEFAULT_GAME_SETTINGS,
  DEFAULT_KEY_BINDINGS,
  isTeamModeConfig,
  type ActiveStatusEffects,
  type AudioVolumes,
  type GamePhase,
  type GameSettings,
  type HeldPose,
  type HitFeedback,
  type HudState,
  type KamikazeHudState,
  type KeyAction,
  type KeyBindings,
  type KillFeedEntry,
  type LoadingAssetItem,
  type LoadingProgress,
  type MultiplayerRoomState,
  type RemotePlayerSnapshot,
  type ReplayHudInfo,
  type RoomConfig,
  type RoomItemId,
  type WeaponKind,
} from './types';
import { loadGameMap, type LoadedMap } from './world';

export interface EngineCallbacks {
  onStateChange: (state: HudState) => void;
  onRequestPause: () => void;
  existingMultiplayer?: MultiplayerClient;
  roomConfig?: RoomConfig;
  playerSkin?: string;
}

type Slot2Item =
  | { kind: 'weapon'; weapon: WaterGunProp }
  | { kind: 'bomb'; bomb: BombProp }
  | { kind: 'dart'; dart: DartProp }
  | { kind: 'minicar'; car: MiniCarProp }
  | { kind: 'drone'; drone: DroneProp }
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
  private kamikazeNerf: WaterGunProp | null = null;
  private sheriffGun: WaterGunProp | null = null;
  private bombs: BombProp[] = [];
  private fakeGrenades: FakeGrenadeProp[] = [];
  private dart: DartProp | null = null;
  private drone: DroneProp | null = null;
  private remoteDrones: RemoteDroneManager | null = null;
  private miniCar: MiniCarProp | null = null;
  private weapons: WaterGunProp[] = [];
  private randomProps: RandomPropManager | null = null;
  private sheepMgr: SheepManager | null = null;
  private sheepProto: SheepPrototype | null = null;
  private localMountedSheepRig: SheepVisualRig | null = null;
  private ridingSheepSlot: 0 | 1 | null = null;
  private targetedSheepSlot: 0 | 1 | null = null;
  private cachedRoomPools: RoomSpawnPools | null = null;
  private splats: WaterSplatSystem;
  private carExplosions: MiniCarExplosionSystem;
  private toothpicks: ToothpickSystem | null = null;
  private nerfDarts: NerfDartSystem | null = null;
  private remotePlayers: RemotePlayerManager | null = null;
  private multiplayer: MultiplayerClient;
  private mpState: MultiplayerRoomState;
  private hitFeedback: HitFeedback | null = null;
  private killFeed: KillFeedEntry[] = [];
  private killFeedSeq = 0;
  private lastNetSyncTime = 0;
  private lastCarSyncTime = 0;
  private lastDroneSyncTime = 0;
  private replayRecorder = new ReplayRecorder();
  private activeReplay: ReplayClip | null = null;
  private replayInfo: ReplayHudInfo | null = null;
  private wasInMultiplayerRoom = false;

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
  private chatOpen = false;
  private calibratingGun = false;
  private calibratingCharacter = false;
  private calibratingSheep = false;
  private characterPose: HeldPose = { ...DEFAULT_CHARACTER_POSE };
  private sheepRiderPose: HeldPose = { ...DEFAULT_SHEEP_RIDER_POSE };
  private sheepModelPose: HeldPose = { ...DEFAULT_SHEEP_MODEL_POSE };
  private heldBombPose: HeldPose | null = null;
  private localPreviewRig: PlayerRigInstance | null = null;
  private previewOrbitYaw = 0;
  private previewOrbitPitch = 0.18;
  private previewOrbitDist = 2.85;
  private isOrbitingCharacter = false;
  private playerName = 'Joueur';
  private playerSkin = DEFAULT_SKIN_ID;
  private settings: GameSettings = { ...DEFAULT_GAME_SETTINGS };
  private keyBindings: KeyBindings = { ...DEFAULT_KEY_BINDINGS };
  private loaded = false;
  private startWhistlePlayed = false;
  private adminUnlocked = false;
  private loadingProgress: LoadingProgress;
  private loadError: string | null = null;

  private ownsMultiplayer: boolean;
  private roomConfig: RoomConfig;

  private bombInventory: BombVariantId[] = [];
  private activeBombIndex = 0;
  private thrownKamikazeBombs: BombProp[] = [];
  private kamikazeSupplyTimer = 7.0;
  private kamikazeSoloRemainingSec = 300;
  private speedEffectTimer = 0;
  private slimeEffectTimer = 0;
  private cryoEffectTimer = 0;
  private electricEffectTimer = 0;
  private fireEffectTimer = 0;
  private toxicEffectTimer = 0;
  private flashEffectTimer = 0;
  private healEffectTimer = 0;
  private chaosEffectTimer = 0;
  private hazardTickAccum = 0;
  private healTickAccum = 0;
  private slimeShellMesh: THREE.Mesh;
  private slimeShellGeo: THREE.BufferGeometry;
  private slimeShellMat: THREE.MeshBasicMaterial;
  private slimeShellTex: THREE.CanvasTexture;

  private playerPain = 0;
  private damageFlash = 0;
  private cameraShake = 0;
  private eliminatedTimer = 0;
  private localEliminated = false;
  private spectatorPos = new THREE.Vector3(0, 2.2, 0);

  private lastFrameTime = performance.now();
  private frameId = 0;
  private disposed = false;
  private lastStateEmit = 0;
  private stepEvents: StepEvent[] = [];

  constructor(container: HTMLElement, callbacks: EngineCallbacks) {
    this.container = container;
    this.callbacks = callbacks;
    this.ownsMultiplayer = !callbacks.existingMultiplayer;
    const rawCfg =
      callbacks.roomConfig ??
      callbacks.existingMultiplayer?.state.config ??
      createDefaultRoomConfig('ffa');
    this.roomConfig = {
      ...rawCfg,
      allowedItems: [...rawCfg.allowedItems],
      activeItems: [...rawCfg.activeItems],
      ...(rawCfg.kamikazeBombs ? { kamikazeBombs: [...rawCfg.kamikazeBombs] } : {}),
    };
    this.playerSkin = normalizeSkinId(callbacks.playerSkin);
    this.loadingProgress = this.createInitialLoadingProgress();

    this.isSoftwareGl = this.detectSoftwareWebGL();

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.setPixelRatio(this.getTargetPixelRatio());
    this.renderer.shadowMap.enabled =
      !this.isSoftwareGl && this.settings.graphicsQuality !== 'low';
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

    const slimeCanvas = document.createElement('canvas');
    slimeCanvas.width = 256;
    slimeCanvas.height = 256;
    const sCtx = slimeCanvas.getContext('2d');
    if (sCtx) {
      sCtx.fillStyle = 'rgba(101, 163, 13, 0.45)';
      sCtx.fillRect(0, 0, 256, 256);
      for (let i = 0; i < 28; i++) {
        const bx = (Math.sin(i * 12.9898) * 0.5 + 0.5) * 256;
        const by = (Math.cos(i * 78.233) * 0.5 + 0.5) * 256;
        const br = 8 + (i % 6) * 5;
        const g = sCtx.createRadialGradient(bx, by, 1, bx, by, br);
        g.addColorStop(0, 'rgba(217, 249, 157, 0.85)');
        g.addColorStop(0.7, 'rgba(132, 204, 22, 0.55)');
        g.addColorStop(1, 'rgba(77, 124, 15, 0)');
        sCtx.fillStyle = g;
        sCtx.beginPath();
        sCtx.arc(bx, by, br, 0, Math.PI * 2);
        sCtx.fill();
      }
    }
    this.slimeShellTex = new THREE.CanvasTexture(slimeCanvas);
    this.slimeShellTex.wrapS = THREE.RepeatWrapping;
    this.slimeShellTex.wrapT = THREE.RepeatWrapping;
    this.slimeShellGeo = new THREE.SphereGeometry(0.55, 16, 12);
    this.slimeShellMat = new THREE.MeshBasicMaterial({
      color: 0xa3e635,
      map: this.slimeShellTex,
      transparent: true,
      opacity: 0.36,
      side: THREE.BackSide,
      depthTest: false,
      depthWrite: false,
    });
    this.slimeShellMesh = new THREE.Mesh(this.slimeShellGeo, this.slimeShellMat);
    this.slimeShellMesh.renderOrder = 10;
    this.slimeShellMesh.visible = false;
    this.slimeShellMesh.raycast = () => {};
    this.camera.add(this.slimeShellMesh);

    this.splats = new WaterSplatSystem(this.scene);
    this.splats.setExplosionSettings(
      this.settings.graphicsQuality,
      this.settings.grenadeQuality,
      this.settings.grenadeFlashLight,
      this.settings.grenadeDecals,
    );
    this.carExplosions = new MiniCarExplosionSystem(this.scene, this.isSoftwareGl);
    this.carExplosions.setExplosionSettings(
      this.settings.graphicsQuality,
      this.settings.grenadeQuality,
      this.settings.grenadeFlashLight,
    );

    const mpCallbacks: MultiplayerCallbacks = {
      onStateChange: (state) => {
        this.mpState = state;
        this.emitState(true);
      },
      onRemoteState: (player) => {
        this.remotePlayers?.upsertPlayer(player);
      },
      onRosterSync: (players, selfId) => {
        this.remotePlayers?.syncRoster(players, selfId);
        const inRoom = Boolean(this.multiplayer.state.roomCode && selfId);
        if (!this.wasInMultiplayerRoom && inRoom) {
          this.wasInMultiplayerRoom = true;
          if (players.length >= 2 && this.multiplayer.state.match.roundPhase === 'playing') {
            this.positionLocalPlayerAtTable(players, selfId);
          }
        } else if (!inRoom) {
          this.wasInMultiplayerRoom = false;
          this.activeReplay = null;
          this.replayInfo = null;
          this.replayRecorder.clear();
          this.remotePlayers?.clearReplay();
          this.remoteDrones?.clearAll();
          if (this.drone && this.drone.state === 'piloting') {
            this.drone.expireHarmlessly();
          }
          this.syncFirstPersonHands();
          this.sound.updateCarMotorAudio(false, 0);
          if (this.miniCar && this.miniCar.state === 'driving') {
            this.miniCar.hideToCooldown(8, 16);
          }
          this.dismountLocalSheep(false);
          this.sheepMgr?.resetAll();
        }
      },
      onRemoteRemoved: (playerId) => {
        this.remotePlayers?.removePlayer(playerId);
        this.remoteDrones?.remove(playerId);
      },
      onRemoteAction: (ev) => {
        if (!this.activeReplay && this.mpState.match.roundPhase === 'playing') {
          this.replayRecorder.recordAction(performance.now(), ev);
        }
        this.handleRemoteAction(ev);
      },
      onCarEvent: (ev) => {
        this.handleCarEvent(ev);
      },
      onSheepEvent: (ev) => {
        this.handleSheepEvent(ev);
      },
      onDroneEvent: (ev) => {
        this.handleDroneEvent(ev);
      },
      onItemEvent: (ev) => {
        this.handleItemEvent(ev);
      },
      onPlayerHit: (ev) => {
        this.handleMultiplayerHit(ev);
      },
      onPlayerRespawned: (playerId, pain) => {
        this.handleMultiplayerRespawned(playerId, pain);
      },
      onPlayerHealed: (playerId, pain) => {
        if (playerId === this.mpState.selfId) {
          this.playerPain = pain;
          this.emitState(true);
        }
      },
      onRoomConfigUpdated: (config, players) => {
        this.roomConfig = {
          ...config,
          allowedItems: [...config.allowedItems],
          activeItems: [...config.activeItems],
          ...(config.kamikazeBombs ? { kamikazeBombs: [...config.kamikazeBombs] } : {}),
        };
        this.sound.setMapId(this.roomConfig.mapId);
        this.mpState = { ...this.multiplayer.state, config: this.roomConfig, players };
        this.emitState(true);
      },
      onRoomStarted: (config, players, match) => {
        this.roomConfig = {
          ...config,
          allowedItems: [...config.allowedItems],
          activeItems: [...config.activeItems],
          ...(config.kamikazeBombs ? { kamikazeBombs: [...config.kamikazeBombs] } : {}),
        };
        this.sound.setMapId(this.roomConfig.mapId);
        this.mpState = { ...this.multiplayer.state, config: this.roomConfig, players, match };
        this.activeReplay = null;
        this.replayInfo = null;
        this.replayRecorder.clear();
        this.remotePlayers?.clearReplay();
        this.remoteDrones?.clearAll();
        if (this.loaded) {
          this.positionLocalPlayerAtTable(players, this.mpState.selfId);
          this.multiplayer.sendPlayerReady();
        }
        this.emitState(true);
      },
      onRoundStart: (players, selfId, match, playWhistle) => {
        const latestCfg = this.multiplayer.state.config;
        this.roomConfig = {
          ...latestCfg,
          allowedItems: [...latestCfg.allowedItems],
          activeItems: [...latestCfg.activeItems],
          ...(latestCfg.kamikazeBombs ? { kamikazeBombs: [...latestCfg.kamikazeBombs] } : {}),
        };
        this.sound.setMapId(this.roomConfig.mapId);
        this.mpState = { ...this.multiplayer.state, config: this.roomConfig, players, match };
        this.activeReplay = null;
        this.replayInfo = null;
        this.replayRecorder.clear();
        this.remotePlayers?.clearReplay();
        this.remoteDrones?.clearAll();
        this.resetRoundArena();
        this.positionLocalPlayerAtTable(players, selfId);
        if (match.roundPhase === 'loading' || match.roundPhase === 'countdown') {
          this.startWhistlePlayed = false;
        }
        if (this.loaded && match.roundPhase === 'loading') {
          this.multiplayer.sendPlayerReady();
        }
        if (playWhistle && this.loaded && match.roundPhase === 'playing') {
          this.startWhistlePlayed = true;
          this.sound.unlock();
          this.sound.playWhistle();
        }
        this.emitState(true);
      },
      onRoundEnded: (summary, players, match) => {
        this.mpState = { ...this.mpState, players, match };
        this.sound.unlock();
        this.sound.playWhistle();
        this.clearInputs();
        this.sound.stopMovement();
        this.sound.updateCarMotorAudio(false, 0);
        this.calibratingGun = false;
        this.calibratingCharacter = false;
        this.calibratingSheep = false;
        if (this.localPreviewRig) this.localPreviewRig.root.visible = false;
        if (this.drone && this.drone.state === 'piloting') {
          this.drone.expireHarmlessly();
        }
        this.remoteDrones?.clearAll();

        if (summary.reason === 'elimination' && summary.killerId && this.map) {
          this.phase = 'playing';
          const finalActors = this.collectReplayActors();
          this.replayRecorder.recordFrame(performance.now() + 45, finalActors);
          const clip = this.replayRecorder.buildClip({
            killerId: summary.killerId,
            killerName: summary.killerName ?? 'Joueur',
            victimName: summary.victimName ?? 'Joueur',
            weaponKind: summary.weaponKind ?? 'weapon',
            isHeadshot: summary.isHeadshot,
            durationMs: summary.replayDurationMs,
          });
          this.activeReplay = clip;
          this.syncFirstPersonHands(true);
          this.replayInfo = {
            killerId: summary.killerId,
            killerName: summary.killerName ?? 'Joueur',
            victimName: summary.victimName ?? 'Joueur',
            weaponKind: summary.weaponKind ?? 'weapon',
            isHeadshot: summary.isHeadshot,
            progress: 0,
          };
        }
        this.emitState(true);
      },
      onRoundScoreboard: (match, players) => {
        this.mpState = { ...this.mpState, players, match };
        this.activeReplay = null;
        this.replayInfo = null;
        this.remotePlayers?.clearReplay();
        this.remoteDrones?.clearAll();
        this.syncFirstPersonHands();
        this.emitState(true);
      },
      onMatchTimer: (remainingSec) => {
        this.mpState = {
          ...this.mpState,
          match: {
            ...this.mpState.match,
            remainingSec,
          },
        };
        this.emitState(true);
      },
    };
    if (callbacks.existingMultiplayer) {
      this.multiplayer = callbacks.existingMultiplayer;
      this.multiplayer.setCallbacks(mpCallbacks);
    } else {
      this.multiplayer = new MultiplayerClient(mpCallbacks);
    }
    this.mpState = { ...this.multiplayer.state };
    this.wasInMultiplayerRoom = Boolean(this.mpState.roomCode && this.mpState.selfId);

    const pmremGenerator = new THREE.PMREMGenerator(this.renderer);
    this.envRenderTarget = pmremGenerator.fromScene(new RoomEnvironment(), 0.04);
    this.scene.environment = this.envRenderTarget.texture;
    pmremGenerator.dispose();

    this.bindEvents();
    this.initMap();
    this.tick();
  }

  private getPlayerMaxPain(): number {
    return Math.max(50, Math.round(this.roomConfig.maxPain || 200));
  }

  private isFriendlyTarget(playerId: string): boolean {
    if (!isTeamModeConfig(this.roomConfig)) {
      return false;
    }
    const selfId = this.mpState.selfId;
    if (!selfId) return false;
    const self = this.mpState.players.find((p) => p.id === selfId);
    const target = this.mpState.players.find((p) => p.id === playerId);
    return Boolean(self?.team && target?.team && self.team === target.team);
  }

  private isSheepEnabled(): boolean {
    return this.roomConfig.activeItems.includes('sheep');
  }

  private getInitialSkinIds(): string[] {
    const players =
      this.mpState?.players ?? this.callbacks.existingMultiplayer?.state.players ?? [];
    const ids = new Set<string>([normalizeSkinId(this.playerSkin)]);
    for (const p of players) {
      if (p.skin) {
        ids.add(normalizeSkinId(p.skin));
      }
    }
    return Array.from(ids);
  }

  private createInitialLoadingProgress(): LoadingProgress {
    const mapLabel =
      this.roomConfig.mapId === 'basketball'
        ? 'Carte Terrain Basketball'
        : this.roomConfig.mapId === 'squidgamemap'
          ? 'Carte Squid Game'
          : this.roomConfig.mapId === 'cuisine'
            ? 'Carte Cuisine'
            : 'Carte Salle à manger';
    const allowed = new Set<RoomItemId>(this.roomConfig.activeItems);
    const needSheriffGun = this.isOnlySheriffMode();
    const allowWatergun = allowed.has('watergun');
    const allowWoodgun = allowed.has('woodgun');
    const allowNerfgun = allowed.has('nerfgun') || this.isKamikazeMode() || needSheriffGun;
    const allowBomb = allowed.has('bomb');
    const needBombProto = allowBomb || this.isKamikazeMode();
    const allowFakeGrenade = allowed.has('fakegrenade');
    const allowDart = allowed.has('dart');
    const allowMinicar = allowed.has('minicar');
    const allowDrone = allowed.has('drone');
    const allowKnife = allowed.has('knife');
    const allowRandomProps = allowed.has('randomProps');
    const allowSheep = this.isSheepEnabled();

    const items: LoadingAssetItem[] = [
      { id: 'map', label: mapLabel, category: 'Carte', status: 'pending' },
    ];
    if (allowWatergun) {
      items.push({ id: 'watergun', label: 'Pistolet à eau', category: 'Arme', status: 'pending' });
    }
    if (allowWoodgun) {
      items.push({
        id: 'woodgun',
        label: 'Pistolet cure-dents',
        category: 'Arme',
        status: 'pending',
      });
      items.push({
        id: 'toothpicks',
        label: 'Projectiles cure-dents',
        category: 'Système',
        status: 'pending',
      });
    }
    if (allowNerfgun) {
      items.push({
        id: 'nerfgun',
        label: needSheriffGun ? 'Pistolet Nerf (Sheriff)' : 'Pistolet Nerf',
        category: 'Arme',
        status: 'pending',
      });
      items.push({
        id: 'nerf_darts',
        label: 'Projectiles fléchettes Nerf',
        category: 'Système',
        status: 'pending',
      });
    }
    if (needBombProto) {
      const bombPoolCount = this.getKamikazeBombPool().length;
      items.push({
        id: 'bomb',
        label: this.isKamikazeMode()
          ? bombPoolCount >= 20
            ? 'Grenades (×20 effets)'
            : `Grenades (×${bombPoolCount} ${bombPoolCount > 1 ? 'types' : 'type'})`
          : 'Grenade',
        category: 'Arme',
        status: 'pending',
      });
    }
    if (allowFakeGrenade) {
      items.push({ id: 'fakegrenade', label: 'Grenade piégée', category: 'Objet', status: 'pending' });
    }
    if (allowDart) {
      items.push({ id: 'dart', label: 'Fléchette', category: 'Arme', status: 'pending' });
    }
    if (allowMinicar) {
      items.push({ id: 'minicar', label: 'Mini voiture RC', category: 'Objet', status: 'pending' });
    }
    if (allowDrone) {
      items.push({ id: 'drone', label: 'Drone kamikaze', category: 'Objet', status: 'pending' });
    }
    if (allowSheep) {
      items.push({ id: 'sheep', label: 'Moutons montables', category: 'Objet', status: 'pending' });
    }
    if (allowKnife) {
      items.push({ id: 'knife', label: 'Couteau', category: 'Arme', status: 'pending' });
    }
    if (allowRandomProps) {
      for (const d of getRandomPropDescriptors(this.roomConfig.mapId)) {
        items.push({
          id: d.id,
          label: d.label,
          category: 'Objet',
          status: 'pending',
        });
      }
    }

    const initialSkinIds = this.getInitialSkinIds();
    for (const skinId of initialSkinIds) {
      const label = AVAILABLE_SKINS.find((s) => s.id === skinId)?.label ?? skinId;
      items.push({
        id: `skin_${skinId}`,
        label: `Personnage · ${label}`,
        category: 'Personnage',
        status: 'pending',
      });
    }

    items.push(
      { id: 'audio', label: 'Effets sonores (cache web)', category: 'Audio', status: 'pending' },
      { id: 'shaders', label: 'Compilation des shaders & ombres', category: 'Système', status: 'pending' },
    );

    return {
      currentLabel: 'Initialisation du moteur 3D...',
      completedCount: 0,
      totalCount: items.length,
      percent: 0,
      items,
    };
  }

  private updateLoadingAsset(
    id: string,
    status: 'loading' | 'done',
    detail?: string,
    emitNow = true,
  ): void {
    const items = this.loadingProgress.items.map((item) =>
      item.id === id ? { ...item, status, detail: detail ?? item.detail } : item,
    );
    const active = items.find((i) => i.status === 'loading') ?? items.find((i) => i.id === id);
    const completedCount = items.filter((i) => i.status === 'done').length;
    const totalCount = Math.max(1, items.length);
    const percent = Math.round((completedCount / totalCount) * 100);
    this.loadingProgress = {
      currentLabel: active
        ? active.detail
          ? `${active.label} (${active.detail})`
          : active.label
        : this.loadingProgress.currentLabel,
      completedCount,
      totalCount,
      percent,
      items,
    };
    if (emitNow) {
      this.emitState(true);
    }
  }

  private async initMap(): Promise<void> {
    try {
      this.sound.setMapId(this.roomConfig.mapId);
      const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
      const allowed = new Set<RoomItemId>(this.roomConfig.activeItems);
      const allowWatergun = allowed.has('watergun');
      const allowWoodgun = allowed.has('woodgun');
      const needSheriffGun = this.isOnlySheriffMode();
      const needWoodgunAsset = allowWoodgun;
      const allowNerfgun = allowed.has('nerfgun');
      const needKamikazeNerf = this.isKamikazeMode();
      const needNerfgunAsset = allowNerfgun || needKamikazeNerf || needSheriffGun;
      const allowBomb = allowed.has('bomb');
      const needBombProto = allowBomb || this.isKamikazeMode();
      const allowFakeGrenade = allowed.has('fakegrenade');
      const allowDart = allowed.has('dart');
      const allowMinicar = allowed.has('minicar');
      const allowDrone = allowed.has('drone');
      const allowKnife = allowed.has('knife');
      const allowRandomProps = allowed.has('randomProps');
      const allowSheep = this.isSheepEnabled();
      const needToothpicks = needWoodgunAsset;
      const needNerfDarts = needNerfgunAsset;
      const initialSkinIds = this.getInitialSkinIds();

      const seed =
        this.mpState.roomCode && this.mpState.match.roundSeed
          ? this.mpState.match.roundSeed
          : Math.floor(Math.random() * 0x7fffffff);
      const rng = createSeededRng(deriveSubSeed(seed, 101));

      // Start independent downloads + browser Web Cache lookups IN PARALLEL alongside the map
      this.updateLoadingAsset('map', 'loading', 'Vérification du cache...');
      this.updateLoadingAsset('audio', 'loading');
      if (needBombProto) this.updateLoadingAsset('bomb', 'loading');
      if (allowFakeGrenade) this.updateLoadingAsset('fakegrenade', 'loading');
      if (allowMinicar) this.updateLoadingAsset('minicar', 'loading');
      if (allowDrone) this.updateLoadingAsset('drone', 'loading');
      if (allowSheep) this.updateLoadingAsset('sheep', 'loading');
      if (allowKnife) this.updateLoadingAsset('knife', 'loading');
      if (needToothpicks) this.updateLoadingAsset('toothpicks', 'loading');
      if (needNerfDarts) this.updateLoadingAsset('nerf_darts', 'loading');
      if (allowWatergun) this.updateLoadingAsset('watergun', 'loading');
      if (needWoodgunAsset) this.updateLoadingAsset('woodgun', 'loading');
      if (needNerfgunAsset) this.updateLoadingAsset('nerfgun', 'loading');
      if (allowDart) this.updateLoadingAsset('dart', 'loading');

      let lastMapEmit = 0;
      const mapPromise = loadGameMap(
        this.scene,
        maxAniso,
        this.isSoftwareGl,
        (loadedBytes, totalBytes, fromCache) => {
          if (this.disposed) return;
          if (fromCache) {
            this.updateLoadingAsset('map', 'loading', 'Cache web', true);
            return;
          }
          const now = performance.now();
          if (now - lastMapEmit < 85) return;
          lastMapEmit = now;
          const loadedMb = (loadedBytes / (1024 * 1024)).toFixed(1);
          const detail =
            totalBytes > 0
              ? `${loadedMb} / ${(totalBytes / (1024 * 1024)).toFixed(1)} Mo (${Math.min(100, Math.round((loadedBytes / totalBytes) * 100))}%)`
              : `${loadedMb} Mo`;
          this.updateLoadingAsset('map', 'loading', detail, true);
        },
        this.roomConfig.mapId,
      );

      // Prefetch ONLY the enabled gun, dart, drone, fakegrenade and prop bytes concurrently into Web Cache
      const enabledGuns: GunKind[] = [];
      if (allowWatergun) enabledGuns.push('watergun');
      if (needWoodgunAsset) enabledGuns.push('woodgun');
      if (needNerfgunAsset) enabledGuns.push('nerfgun');

      const weaponBytesPromise =
        enabledGuns.length > 0 ? Promise.all(prefetchWeaponAssets(enabledGuns)) : Promise.resolve([]);
      const dartBytesPromise = allowDart ? prefetchDartAsset() : Promise.resolve(null);
      const fakeGrenadeBytesPromise = allowFakeGrenade
        ? prefetchFakeGrenadeAsset()
        : Promise.resolve(null);
      const droneBytesPromise = allowDrone ? prefetchDroneAsset() : Promise.resolve(null);
      const propBytesPromise = allowRandomProps
        ? Promise.all(prefetchRandomPropAssets(this.roomConfig.mapId))
        : Promise.resolve([]);
      warmThirdPersonHeldVisuals();

      // Load grenade model strictly ONCE (cloned across all grenades later in <1ms)
      const bombProtoPromise = needBombProto
        ? BombProp.preload(maxAniso, this.isSoftwareGl).then((res) => {
            if (!this.disposed) {
              this.updateLoadingAsset('bomb', 'done', res.fromCache ? 'Cache web' : 'Prêt');
            }
            return res;
          })
        : Promise.resolve(null);

      const miniCarPromise = allowMinicar
        ? MiniCarProp.load(maxAniso, this.isSoftwareGl).then((car) => {
            if (this.disposed) {
              car.dispose();
              return car;
            }
            car.scheduleOccasionalSpawn(1, 0, 0);
            this.miniCar = car;
            this.updateLoadingAsset('minicar', 'done', car.loadedFromCache ? 'Cache web' : 'Prêt');
            return car;
          })
        : Promise.resolve(null);

      const sheepMgrPromise = SheepManager.create(
        this.scene,
        maxAniso,
        this.isSoftwareGl,
        allowSheep,
      ).then(async (mgr) => {
        if (!mgr) {
          this.sheepMgr = null;
          return null;
        }
        if (this.disposed) {
          mgr.dispose();
          return mgr;
        }
        this.sheepMgr = mgr;
        this.sheepProto = await loadSheepPrototype(maxAniso, this.isSoftwareGl);
        const rig = createSheepVisualRig(this.sheepProto, this.isSoftwareGl);
        rig.setModelPose(this.sheepModelPose);
        rig.root.visible = false;
        const rigStack: THREE.Object3D[] = [rig.root];
        while (rigStack.length > 0) {
          const node = rigStack.pop()!;
          node.raycast = () => {};
          for (let i = 0; i < node.children.length; i++) {
            rigStack.push(node.children[i]);
          }
        }
        this.scene.add(rig.root);
        this.localMountedSheepRig = rig;
        mgr.setSheepModelPose(this.sheepModelPose);
        this.updateLoadingAsset('sheep', 'done', mgr.loadedFromCache ? 'Cache web' : 'Prêt');
        return mgr;
      });

      const knifePromise = allowKnife
        ? KnifeProp.load(maxAniso, this.isSoftwareGl).then((knife) => {
            if (this.disposed) {
              knife.dispose();
              return knife;
            }
            this.knife = knife;
            if (!needKamikazeNerf && !needSheriffGun) {
              this.activeSlot = 1;
              this.knife.equip(this.camera);
            } else {
              this.knife.holster();
            }
            this.updateLoadingAsset('knife', 'done', knife.loadedFromCache ? 'Cache web' : 'Prêt');
            return knife;
          })
        : Promise.resolve(null);

      const toothpicksPromise = needToothpicks
        ? ToothpickSystem.load(this.scene, maxAniso, this.isSoftwareGl).then((sys) => {
            if (this.disposed) {
              sys.dispose();
              return sys;
            }
            this.toothpicks = sys;
            this.updateLoadingAsset('toothpicks', 'done', sys.loadedFromCache ? 'Cache web' : 'Prêt');
            return sys;
          })
        : Promise.resolve(null);

      const nerfDartsPromise = needNerfDarts
        ? NerfDartSystem.load(this.scene, maxAniso, this.isSoftwareGl).then((sys) => {
            if (this.disposed) {
              sys.dispose();
              return sys;
            }
            this.nerfDarts = sys;
            this.updateLoadingAsset('nerf_darts', 'done', sys.loadedFromCache ? 'Cache web' : 'Prêt');
            return sys;
          })
        : Promise.resolve(null);

      const remoteMgrPromise = RemotePlayerManager.create(
        this.scene,
        maxAniso,
        this.isSoftwareGl,
        { loadSheep: allowSheep, initialSkinIds },
        (skinId, _label, phase, fromCache) => {
          if (this.disposed) return;
          this.updateLoadingAsset(
            `skin_${skinId}`,
            phase === 'start' ? 'loading' : 'done',
            phase === 'done' ? (fromCache ? 'Cache web' : 'Prêt') : undefined,
          );
        },
      );

      const sfxPromise = this.sound
        .preloadRequiredSfx({
          allowWatergun,
          allowWoodgun: needWoodgunAsset,
          allowNerfgun: needNerfgunAsset,
          allowBomb: needBombProto || allowFakeGrenade || allowDrone,
          mapId: this.roomConfig.mapId,
        })
        .then(({ fromCacheCount, totalCount }) => {
          if (!this.disposed) {
            this.updateLoadingAsset(
              'audio',
              'done',
              fromCacheCount === totalCount && totalCount > 0 ? 'Cache web' : 'En cache',
            );
          }
        });

      const loadedMap = await mapPromise;
      if (this.disposed) {
        loadedMap.dispose();
        return;
      }
      this.updateLoadingAsset('map', 'done', loadedMap.fromCache ? 'Cache web' : 'Prêt');
      this.map = loadedMap;
      this.sound.setMapId(loadedMap.mapId);
      this.remoteDrones = new RemoteDroneManager(this.scene);
      this.controller.setSpawnPoint(loadedMap.spawnPoint);
      this.currentEyeHeight = this.controller.getTargetEyeHeight();
      this.updateCameraTransform(0.016, false);

      const pools = scanRoomSpawnPools(loadedMap, rng);
      this.cachedRoomPools = pools;
      const tableBudget: DiningRoomTableBudget | undefined =
        loadedMap.mapId === 'diningroom' ? { remaining: 3 } : undefined;
      const avoidSpots: THREE.Vector3[] = [loadedMap.spawnPoint.clone()];

      // Ensure prefetched bytes are ready in RAM + Web Cache before placing weapons, bombs, dart, traps, drone & props
      await Promise.all([
        weaponBytesPromise,
        bombProtoPromise,
        dartBytesPromise,
        fakeGrenadeBytesPromise,
        droneBytesPromise,
        propBytesPromise,
      ]);
      if (this.disposed) return;

      const [waterGun, woodGun, nerfGun, dart, drone, randomProps] = await Promise.all([
        allowWatergun
          ? WaterGunProp.load('watergun', this.scene, loadedMap, maxAniso, this.isSoftwareGl, [], pools).then((g) => {
              if (!this.disposed) this.updateLoadingAsset('watergun', 'done', g.loadedFromCache ? 'Cache web' : 'Prêt');
              return g;
            })
          : Promise.resolve(null),
        needWoodgunAsset
          ? WaterGunProp.load('woodgun', this.scene, loadedMap, maxAniso, this.isSoftwareGl, [], pools).then((g) => {
              if (!this.disposed) this.updateLoadingAsset('woodgun', 'done', g.loadedFromCache ? 'Cache web' : 'Prêt');
              return g;
            })
          : Promise.resolve(null),
        needNerfgunAsset
          ? WaterGunProp.load('nerfgun', this.scene, loadedMap, maxAniso, this.isSoftwareGl, [], pools).then((g) => {
              if (!this.disposed) this.updateLoadingAsset('nerfgun', 'done', g.loadedFromCache ? 'Cache web' : 'Prêt');
              return g;
            })
          : Promise.resolve(null),
        allowDart
          ? DartProp.load(this.scene, loadedMap, maxAniso, this.isSoftwareGl, [], pools).then((d) => {
              if (!this.disposed) this.updateLoadingAsset('dart', 'done', d.loadedFromCache ? 'Cache web' : 'Prêt');
              return d;
            })
          : Promise.resolve(null),
        allowDrone
          ? DroneProp.load(this.scene, loadedMap, maxAniso, this.isSoftwareGl, avoidSpots, pools, tableBudget, rng).then((dr) => {
              if (!this.disposed) this.updateLoadingAsset('drone', 'done', dr.loadedFromCache ? 'Cache web' : 'Prêt');
              return dr;
            })
          : Promise.resolve(null),
        allowRandomProps
          ? RandomPropManager.loadAll(
              this.scene,
              loadedMap,
              avoidSpots,
              maxAniso,
              this.isSoftwareGl,
              pools,
              (id, _label, phase, fromCache) => {
                if (this.disposed) return;
                this.updateLoadingAsset(
                  id,
                  phase === 'start' ? 'loading' : 'done',
                  phase === 'done' ? (fromCache ? 'Cache web' : 'Prêt') : undefined,
                );
              },
              tableBudget,
              rng,
            )
          : Promise.resolve(null),
      ]);

      if (this.disposed) {
        waterGun?.dispose();
        woodGun?.dispose();
        nerfGun?.dispose();
        dart?.dispose();
        drone?.dispose();
        randomProps?.dispose();
        return;
      }

      // Separate gun + dart + drone spawn spots deterministically
      for (const w of [waterGun, woodGun, nerfGun]) {
        if (!w) continue;
        if (w.kind === 'nerfgun' && needKamikazeNerf) {
          this.kamikazeNerf = w;
          w.pickup(this.camera);
          w.stash();
          continue;
        }
        if (w.kind === 'nerfgun' && needSheriffGun) {
          this.sheriffGun = w;
          w.pickup(this.camera);
          w.stash();
          continue;
        }
        w.randomizeSpawn(pools, loadedMap, avoidSpots, tableBudget, rng);
        w.resetToGround(this.scene, rng);
        this.weapons.push(w);
        avoidSpots.push(new THREE.Vector3(w.x, w.y, w.z));
      }

      // Clone grenades near-instantaneously from the single cached grenade prototype
      if (allowBomb) {
        const BOMB_COUNT = this.isKamikazeMode() ? 6 : 4;
        for (let i = 0; i < BOMB_COUNT; i++) {
          const bomb = await BombProp.load(
            this.scene,
            loadedMap,
            maxAniso,
            this.isSoftwareGl,
            avoidSpots,
            pools,
            i < 2,
            tableBudget,
            rng,
          );
          if (this.disposed) {
            bomb.dispose();
            return;
          }
          if (this.isKamikazeMode()) {
            bomb.setVariant(pickRandomBombVariant(this.getKamikazeBombPool(), undefined, rng), true);
          }
          this.bombs.push(bomb);
          avoidSpots.push(new THREE.Vector3(bomb.x, bomb.y, bomb.z));
        }
      }

      // Spawn Fake / Trapped Grenades (balanced density to keep arenas navigable)
      if (allowFakeGrenade) {
        const FAKE_COUNT = this.isKamikazeMode() ? 2 : 1;
        let fakeCached = true;
        for (let i = 0; i < FAKE_COUNT; i++) {
          const fake = await FakeGrenadeProp.load(
            this.scene,
            loadedMap,
            maxAniso,
            this.isSoftwareGl,
            avoidSpots,
            pools,
            tableBudget,
            rng,
          );
          if (this.disposed) {
            fake.dispose();
            return;
          }
          fakeCached = fakeCached && fake.loadedFromCache;
          this.fakeGrenades.push(fake);
          avoidSpots.push(new THREE.Vector3(fake.x, fake.y, fake.z));
        }
        this.updateLoadingAsset('fakegrenade', 'done', fakeCached ? 'Cache web' : 'Prêt');
      }

      if (dart) {
        dart.randomizeSpawn(pools, loadedMap, avoidSpots, tableBudget, rng);
        dart.resetToGround(this.scene, rng);
        this.dart = dart;
        avoidSpots.push(new THREE.Vector3(dart.x, dart.y, dart.z));
      }
      if (drone) {
        this.drone = drone;
        avoidSpots.push(new THREE.Vector3(drone.x, drone.y, drone.z));
      }
      this.randomProps = randomProps;

      const [, , , , , remoteMgr] = await Promise.all([
        miniCarPromise,
        sheepMgrPromise,
        knifePromise,
        toothpicksPromise,
        nerfDartsPromise,
        remoteMgrPromise,
        sfxPromise,
      ]);

      if (this.disposed) {
        remoteMgr.dispose();
        return;
      }
      this.remotePlayers = remoteMgr;
      this.remotePlayers.setCharacterPose(this.characterPose);
      this.remotePlayers.setSheepRiderPose(this.sheepRiderPose);
      this.remotePlayers.setSheepModelPose(this.sheepModelPose);
      this.remotePlayers.syncRoster(this.mpState.players, this.mpState.selfId);
      this.localPreviewRig = remoteMgr.createLocalRig(this.playerSkin);

      this.updateLoadingAsset('shaders', 'loading');
      this.applyGraphicsQuality();
      if (!this.isSoftwareGl && this.settings.graphicsQuality !== 'low') {
        this.renderer.shadowMap.needsUpdate = true;
        this.renderer.compile(this.scene, this.camera);
      } else {
        this.renderer.compile(this.scene, this.camera);
      }
      this.updateLoadingAsset('shaders', 'done', 'Prêt', false);

      if (this.mpState.roomCode && this.mpState.selfId && this.mpState.players.length >= 2) {
        this.positionLocalPlayerAtTable(this.mpState.players, this.mpState.selfId);
      }

      if (this.isKamikazeMode()) {
        this.initKamikazeLoadout(rng);
      } else if (this.isOnlySheriffMode()) {
        this.resetSheriffGunForSlot1(true);
        this.activeSlot = 1;
      }

      this.loaded = true;
      this.syncFirstPersonHands();

      // Signal loading readiness for multiplayer loading barrier (BUG-02)
      if (this.mpState.roomCode) {
        this.multiplayer.sendPlayerReady();
      }

      // Silently cache large background music & ambient audio into the persistent Web Cache
      this.sound.warmMusicCacheInBackground();
      const waitingForBarrier = Boolean(
        this.mpState.roomCode &&
          (this.mpState.match.roundPhase === 'loading' ||
            this.mpState.match.roundPhase === 'countdown'),
      );
      if (this.phase === 'playing') {
        this.sound.setAmbientPlaying(true);
        if (!waitingForBarrier && !this.startWhistlePlayed) {
          this.startWhistlePlayed = true;
          this.sound.unlock();
          this.sound.playWhistle();
        }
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
    if (this.activeSlot === 1) {
      if (this.kamikazeNerf?.state === 'held') return this.kamikazeNerf;
      if (this.sheriffGun?.state === 'held') return this.sheriffGun;
    }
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

  private getLocalCarActorId(): string {
    return this.mpState.roomCode && this.mpState.selfId ? this.mpState.selfId : 'local';
  }

  private isDrivingMiniCar(): boolean {
    return Boolean(
      this.miniCar &&
        this.miniCar.state === 'driving' &&
        this.miniCar.ownerId === this.getLocalCarActorId(),
    );
  }

  private isDrivingDrone(): boolean {
    return Boolean(this.drone && this.drone.state === 'piloting');
  }

  private isSpectating(): boolean {
    if (!this.mpState.roomCode) return false;
    if (this.mpState.match.roundPhase !== 'playing') return false;
    if (this.eliminatedTimer > 0) return false;
    const selfSnap = this.mpState.selfId
      ? this.mpState.players.find((p) => p.id === this.mpState.selfId)
      : null;
    return this.localEliminated || Boolean(selfSnap?.eliminated);
  }

  private isCarSpawnAuthority(): boolean {
    if (!this.mpState.roomCode) return true;
    return Boolean(this.mpState.selfId && this.mpState.hostId === this.mpState.selfId);
  }

  private getAvoidSpots(): THREE.Vector3[] {
    const spots: THREE.Vector3[] = [];
    if (this.map) spots.push(this.map.spawnPoint.clone());
    spots.push(new THREE.Vector3(this.controller.x, this.controller.y, this.controller.z));
    if (this.remotePlayers) {
      for (const rp of this.remotePlayers.getRemoteSnapshots()) {
        spots.push(new THREE.Vector3(rp.x, rp.y, rp.z));
      }
    }
    return spots;
  }

  private getHeldCalibratableKind(): WeaponKind | null {
    if (this.isDrivingMiniCar() || this.isDrivingDrone()) return null;
    if (this.activeSlot === 1) {
      if (this.kamikazeNerf?.state === 'held') return this.kamikazeNerf.kind;
      if (this.sheriffGun?.state === 'held') return this.sheriffGun.kind;
      if (this.knife?.isEquipped()) return 'knife';
    }
    if (this.activeSlot === 2) {
      if (this.slot2Item?.kind === 'weapon') return this.slot2Item.weapon.kind;
      if (this.slot2Item?.kind === 'bomb') return 'bomb';
      if (this.slot2Item?.kind === 'dart') return 'dart';
      if (this.slot2Item?.kind === 'minicar') return 'minicar';
      if (this.slot2Item?.kind === 'drone') return 'drone';
    }
    return null;
  }

  private getSlot2Label(): string | null {
    if (!this.slot2Item) return null;
    if (this.slot2Item.kind === 'weapon') return this.slot2Item.weapon.label;
    if (this.slot2Item.kind === 'bomb') return this.slot2Item.bomb.label;
    if (this.slot2Item.kind === 'dart') return this.slot2Item.dart.label;
    if (this.slot2Item.kind === 'minicar') return this.slot2Item.car.label;
    if (this.slot2Item.kind === 'drone') return this.slot2Item.drone.label;
    return this.slot2Item.prop.label;
  }

  private getTargetedWeapon(): WaterGunProp | null {
    return this.weapons.find((w) => w.canPickup()) ?? null;
  }

  private getTargetedBomb(): BombProp | null {
    return this.bombs.find((b) => b.canPickup()) ?? null;
  }

  private getTargetedFakeGrenade(): FakeGrenadeProp | null {
    return this.fakeGrenades.find((f) => f.canPickup()) ?? null;
  }

  private emitState(force: boolean): void {
    const now = performance.now();
    if (!force && now - this.lastStateEmit < 100) return;
    this.lastStateEmit = now;

    const drivingCar = this.isDrivingMiniCar();
    const drivingDrone = this.isDrivingDrone();
    const vehicleLocked = drivingCar || drivingDrone;
    const heldWeapon = vehicleLocked ? null : this.getHeldWeapon();
    const heldBomb = vehicleLocked ? null : this.getHeldBomb();
    const heldDart = vehicleLocked ? null : this.getHeldDart();
    const heldMiniCar =
      !vehicleLocked && this.activeSlot === 2 && this.slot2Item?.kind === 'minicar'
        ? this.slot2Item.car
        : null;
    const heldDrone =
      !vehicleLocked && this.activeSlot === 2 && this.slot2Item?.kind === 'drone'
        ? this.slot2Item.drone
        : null;
    const heldProp =
      !vehicleLocked && this.activeSlot === 2 && this.slot2Item?.kind === 'prop'
        ? this.slot2Item.prop
        : null;
    const heldKind = this.getHeldCalibratableKind();

    const targetedWeapon = vehicleLocked ? null : this.getTargetedWeapon();
    const targetedBomb = vehicleLocked ? null : this.getTargetedBomb();
    const targetedFakeGrenade = vehicleLocked ? null : this.getTargetedFakeGrenade();
    const targetedDart = !vehicleLocked && this.dart && this.dart.canPickup() ? this.dart : null;
    const targetedMiniCar =
      !vehicleLocked && this.miniCar && this.miniCar.canPickup() ? this.miniCar : null;
    const targetedDrone = !vehicleLocked && this.drone && this.drone.canPickup() ? this.drone : null;
    const targetedKnife = !vehicleLocked && this.knife && this.knife.canPickup() ? this.knife : null;
    const pickupPromptLabel = targetedWeapon
      ? targetedWeapon.promptLabel
      : targetedBomb
        ? targetedBomb.promptLabel
        : targetedFakeGrenade
          ? targetedFakeGrenade.promptLabel
          : targetedDart
            ? targetedDart.promptLabel
            : targetedMiniCar
              ? targetedMiniCar.promptLabel
              : targetedDrone
                ? targetedDrone.promptLabel
                : targetedKnife
                  ? targetedKnife.promptLabel
                  : vehicleLocked
                    ? null
                    : (this.randomProps?.targetedProp?.label ?? null);

    let heldItemLabel: string | null = null;
    if (vehicleLocked) {
      heldItemLabel = null;
    } else if (heldWeapon) {
      heldItemLabel = heldWeapon.label;
    } else if (this.activeSlot === 1 && this.knife?.isEquipped()) {
      heldItemLabel = this.knife.label;
    } else if (heldBomb) {
      heldItemLabel = heldBomb.label;
    } else if (heldDart) {
      heldItemLabel = heldDart.label;
    } else if (heldMiniCar) {
      heldItemLabel = heldMiniCar.label;
    } else if (heldDrone) {
      heldItemLabel = heldDrone.label;
    } else if (heldProp) {
      heldItemLabel = heldProp.label;
    }

    const allBombs = [...this.bombs, ...this.thrownKamikazeBombs];
    const armedBomb =
      allBombs
        .filter((b) => b.armed)
        .sort((a, b) => a.fuseTimer - b.fuseTimer)[0] ?? null;

    const nowMs = performance.now();
    if (this.hitFeedback && nowMs - this.hitFeedback.timestamp > 1200) {
      this.hitFeedback = null;
    }
    if (this.killFeed.length > 0) {
      this.killFeed = this.killFeed.filter((k) => nowMs - k.timestamp <= 7500);
    }

    const kamikazeRemSec =
      this.mpState.roomCode && this.mpState.players.length >= 2
        ? this.mpState.match.remainingSec
        : this.kamikazeSoloRemainingSec;

    const kamikazeHud: KamikazeHudState = {
      enabled: this.isKamikazeMode(),
      inventory: [...this.bombInventory],
      activeIndex: Math.min(
        Math.max(0, this.activeBombIndex),
        Math.max(0, this.bombInventory.length - 1),
      ),
      supplyTimerSec: Math.max(0, this.kamikazeSupplyTimer),
      supplyNextBatch: getKamikazeSupplyCount(kamikazeRemSec),
    };

    const activeStatusEffects: ActiveStatusEffects = {
      flashAlpha: Math.min(1, this.flashEffectTimer / 1.4),
      slimeAlpha: Math.min(1, this.slimeEffectTimer / 0.8),
      cryoAlpha: Math.min(1, this.cryoEffectTimer / 0.8),
      electricAlpha: Math.min(1, this.electricEffectTimer / 0.8),
      speedAlpha: Math.min(1, this.speedEffectTimer / 1.2),
      fireAlpha: Math.min(1, this.fireEffectTimer / 0.8),
      toxicAlpha: Math.min(1, this.toxicEffectTimer / 0.8),
      healAlpha: Math.min(1, this.healEffectTimer / 1.0),
      chaosAlpha: Math.min(1, this.chaosEffectTimer / 0.9),
    };

    const slot1Label = this.kamikazeNerf
      ? this.kamikazeNerf.label
      : this.sheriffGun
        ? 'Pistolet Nerf (Sheriff)'
        : this.knife?.isOwned()
          ? this.knife.label
          : null;

    this.callbacks.onStateChange({
      pointerLocked: this.pointerLocked,
      loaded: this.loaded,
      loadingProgress: this.loadingProgress,
      loadError: this.loadError,
      noclip: this.adminUnlocked ? this.controller.noclip : false,
      crouching: this.controller.crouching,
      sprinting: this.controller.sprinting,
      activeSlot: this.activeSlot,
      slot1Label,
      slot2Label: this.getSlot2Label(),
      heldWeaponKind: heldKind,
      heldItemLabel,
      pickupPromptLabel,
      calibratingGun: this.adminUnlocked && this.calibratingGun && Boolean(heldKind),
      calibratingProp: this.adminUnlocked && this.calibratingGun && Boolean(heldProp),
      calibratingCharacter: this.adminUnlocked && this.calibratingCharacter,
      calibratingSheep: this.adminUnlocked && this.calibratingSheep,
      adminUnlocked: this.adminUnlocked,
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
      drivingCar,
      ridingSheep: this.controller.ridingSheep,
      sheepMountPrompt: Boolean(
        !vehicleLocked && !this.controller.ridingSheep && this.targetedSheepSlot !== null,
      ),
      carFuseRemaining: drivingCar && this.miniCar ? this.miniCar.fuseTimer : 0,
      carSpeed: drivingCar && this.miniCar ? Math.abs(this.miniCar.speed) : 0,
      droneHud: {
        piloting: drivingDrone,
        remainingSec: drivingDrone && this.drone ? this.drone.flightRemainingSec : 0,
        maxDurationSec: DroneProp.MAX_FLIGHT_SEC,
        altitude: drivingDrone && this.drone ? Math.max(0, this.drone.y - this.controller.y) : 0,
      },
      playerPain: this.playerPain,
      playerMaxPain: this.getPlayerMaxPain(),
      damageFlash: this.damageFlash,
      eliminated: this.eliminatedTimer > 0 || this.isSpectating(),
      spectating: this.isSpectating(),
      x: this.controller.x,
      y: this.controller.y,
      z: this.controller.z,
      multiplayer: this.mpState,
      replayInfo: this.replayInfo ? { ...this.replayInfo } : null,
      hitFeedback: this.hitFeedback,
      killFeed: [...this.killFeed],
      kamikazeHud,
      activeStatusEffects,
    });
  }

  private getTargetPixelRatio(): number {
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    if (this.isSoftwareGl) {
      if (this.settings.graphicsQuality === 'low') return 0.75;
      if (this.settings.graphicsQuality === 'medium') return 0.9;
      return 1;
    }
    if (this.settings.graphicsQuality === 'low') return Math.min(dpr, 0.75);
    if (this.settings.graphicsQuality === 'medium') return Math.min(dpr, 1.1);
    return Math.min(dpr, 1.5);
  }

  private applyGraphicsQuality(): void {
    this.renderer.setPixelRatio(this.getTargetPixelRatio());
    const allowShadows = !this.isSoftwareGl && this.settings.graphicsQuality !== 'low';
    if (this.renderer.shadowMap.enabled !== allowShadows) {
      this.renderer.shadowMap.enabled = allowShadows;
      this.renderer.shadowMap.needsUpdate = allowShadows;
    }
    if (this.map) {
      const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
      const targetAniso =
        this.settings.graphicsQuality === 'low'
          ? 1
          : this.settings.graphicsQuality === 'medium'
            ? Math.min(4, maxAniso)
            : maxAniso;
      const stack: THREE.Object3D[] = [this.map.model];
      const visited = new Set<THREE.Object3D>();
      while (stack.length > 0) {
        const obj = stack.pop()!;
        if (visited.has(obj)) continue;
        visited.add(obj);
        if (obj instanceof THREE.Mesh) {
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const m of mats) {
            if (m && 'map' in m && m.map instanceof THREE.Texture) {
              if (m.map.anisotropy !== targetAniso) {
                m.map.anisotropy = targetAniso;
                m.map.needsUpdate = true;
              }
            }
          }
        }
        for (let i = 0; i < obj.children.length; i++) {
          stack.push(obj.children[i]);
        }
      }
    }
    this.splats.setExplosionSettings(
      this.settings.graphicsQuality,
      this.settings.grenadeQuality,
      this.settings.grenadeFlashLight,
      this.settings.grenadeDecals,
    );
    this.carExplosions.setExplosionSettings(
      this.settings.graphicsQuality,
      this.settings.grenadeQuality,
      this.settings.grenadeFlashLight,
    );
  }

  public setAudioVolumes(volumes: AudioVolumes): void {
    this.sound.setVolumes(volumes);
  }

  public setGameSettings(next: GameSettings): void {
    this.settings = { ...next };
    this.splats.setMaxDecals(next.maxDecals);
    this.splats.setSplatScale(next.splatScale);
    this.applyGraphicsQuality();
    if (next.aimMode === 'hold' && !this.rightMouseDown && !this.calibratingGun) {
      this.getHeldWeapon()?.setAiming(false);
    }
    this.enforceImpactLimit();
    this.emitState(true);
  }

  public setKeyBindings(next: KeyBindings): void {
    this.keyBindings = { ...next };
    this.clearInputs();
  }

  public setPlayerName(name: string): void {
    this.playerName = name.trim().slice(0, 16) || 'Joueur';
    this.multiplayer.setPlayerName(name);
  }

  public setPlayerSkin(skinId: string): void {
    const normalized = normalizeSkinId(skinId);
    if (normalized === this.playerSkin) return;
    this.playerSkin = normalized;
    this.multiplayer.setPlayerSkin(normalized);
    if (this.remotePlayers) {
      const rp = this.remotePlayers;
      const rebuildPreviewRig = () => {
        if (this.disposed || this.playerSkin !== normalized || this.remotePlayers !== rp) {
          return;
        }
        this.localPreviewRig?.dispose();
        this.localPreviewRig = rp.createLocalRig(normalized);
        this.localPreviewRig?.setPose(this.characterPose);
        this.localPreviewRig?.setSheepRiderPose(this.sheepRiderPose);
        this.localPreviewRig?.setSheepModelPose(this.sheepModelPose);
      };
      if (rp.hasSkin(normalized)) {
        rebuildPreviewRig();
      } else {
        void rp.ensureSkinLoaded(normalized).then(rebuildPreviewRig);
      }
    }
  }

  public createMultiplayerRoom(name: string, skin?: string): void {
    if (skin !== undefined) {
      this.playerSkin = normalizeSkinId(skin);
    }
    this.multiplayer.createRoom(name, this.playerSkin);
  }

  public joinMultiplayerRoom(code: string, name: string, skin?: string): void {
    if (skin !== undefined) {
      this.playerSkin = normalizeSkinId(skin);
    }
    this.multiplayer.joinRoom(code, name, this.playerSkin);
  }

  public leaveMultiplayerRoom(): void {
    this.multiplayer.leaveRoom();
  }

  private setFirstPersonHandVisible(visible: boolean): void {
    this.syncFirstPersonHands(!visible);
  }

  private syncFirstPersonHands(forceHidden = false): void {
    const inIntermission = Boolean(
      this.mpState.roomCode && this.mpState.match.roundPhase !== 'playing',
    );
    const showHands =
      !forceHidden &&
      !inIntermission &&
      !this.localEliminated &&
      !this.isSpectating() &&
      this.eliminatedTimer === 0 &&
      !this.isDrivingMiniCar() &&
      !this.isDrivingDrone() &&
      !this.calibratingCharacter &&
      !this.calibratingSheep;

    let expectedRoot: THREE.Object3D | null = null;
    if (showHands) {
      if (this.activeSlot === 1) {
        this.stashSlot2Item();
        if (this.kamikazeNerf) {
          this.knife?.holster();
          this.sheriffGun?.stash();
          if (this.kamikazeNerf.state === 'stashed') {
            this.kamikazeNerf.unstash(this.camera);
          } else if (this.kamikazeNerf.state !== 'held') {
            this.kamikazeNerf.pickup(this.camera);
          }
          expectedRoot = this.kamikazeNerf.root;
        } else if (this.sheriffGun) {
          this.knife?.holster();
          if (this.sheriffGun.state === 'stashed') {
            this.sheriffGun.unstash(this.camera);
          } else if (this.sheriffGun.state !== 'held') {
            this.sheriffGun.pickup(this.camera);
          }
          expectedRoot = this.sheriffGun.root;
        } else if (this.knife?.isOwned()) {
          if (!this.knife.isEquipped()) {
            this.knife.equip(this.camera);
          }
          expectedRoot = this.knife.root;
        }
      } else {
        this.knife?.holster();
        this.kamikazeNerf?.stash();
        this.sheriffGun?.stash();
        if (!this.slot2Item && this.isKamikazeMode() && this.bombInventory.length > 0) {
          this.equipActiveKamikazeBomb(false, false);
        }
        if (this.slot2Item) {
          if (this.slot2Item.kind === 'weapon') {
            if (this.slot2Item.weapon.state === 'stashed') {
              this.slot2Item.weapon.unstash(this.camera);
            }
            expectedRoot = this.slot2Item.weapon.root;
          } else if (this.slot2Item.kind === 'bomb') {
            if (this.slot2Item.bomb.state === 'stashed') {
              this.slot2Item.bomb.unstash(this.camera);
            } else if (
              this.slot2Item.bomb.state === 'held' &&
              this.slot2Item.bomb.root.parent !== this.camera
            ) {
              this.camera.add(this.slot2Item.bomb.root);
              this.slot2Item.bomb.root.visible = true;
            }
            expectedRoot = this.slot2Item.bomb.root;
          } else if (this.slot2Item.kind === 'dart') {
            if (this.slot2Item.dart.state === 'stashed') {
              this.slot2Item.dart.unstash(this.camera);
            }
            expectedRoot = this.slot2Item.dart.root;
          } else if (this.slot2Item.kind === 'minicar') {
            if (this.slot2Item.car.state === 'stashed') {
              this.slot2Item.car.unstash(this.camera);
            }
            expectedRoot = this.slot2Item.car.root;
          } else if (this.slot2Item.kind === 'drone') {
            if (this.slot2Item.drone.state === 'stashed') {
              this.slot2Item.drone.unstash(this.camera);
            }
            expectedRoot = this.slot2Item.drone.root;
          } else {
            if (this.randomProps?.heldProp?.state === 'stashed') {
              this.randomProps.unstashHeld(this.camera);
            }
            expectedRoot = this.slot2Item.prop.root;
          }
        }
      }
    }

    for (let i = this.camera.children.length - 1; i >= 0; i--) {
      const child = this.camera.children[i];
      if (child === this.slimeShellMesh) continue;
      if (!showHands || child !== expectedRoot) {
        child.visible = false;
        if (showHands && child !== expectedRoot) {
          child.removeFromParent();
        }
      } else {
        child.visible = true;
      }
    }
  }

  private getHeldKindForNet(): string | null {
    return (
      this.getHeldCalibratableKind() ??
      (this.activeSlot === 2 && this.slot2Item?.kind === 'prop' ? 'prop' : null)
    );
  }

  private collectReplayActors(): ReplayActorPose[] {
    const actors: ReplayActorPose[] = [];
    const drivingSelf = this.isDrivingMiniCar();
    if (this.mpState.selfId) {
      actors.push({
        id: this.mpState.selfId,
        name: this.playerName,
        skin: this.playerSkin,
        x: this.controller.x,
        y: this.controller.y,
        z: this.controller.z,
        vx: this.controller.vx,
        vy: this.controller.vy,
        vz: this.controller.vz,
        yaw: this.yaw,
        pitch: this.pitch,
        crouching: this.controller.crouching,
        sprinting: this.controller.sprinting,
        grounded: this.controller.grounded,
        heldKind: this.getHeldKindForNet(),
        aiming: Boolean(this.getHeldWeapon()?.aiming),
        drivingCar: drivingSelf,
        drivingDrone: this.isDrivingDrone(),
        ridingSheep: this.controller.ridingSheep,
        pain: this.playerPain,
        maxPain: this.getPlayerMaxPain(),
        eliminated: this.eliminatedTimer > 0,
      });
    }
    if (this.remotePlayers) {
      for (const rp of this.remotePlayers.getRemoteSnapshots()) {
        actors.push({
          id: rp.id,
          name: rp.name,
          skin: rp.skin,
          x: rp.x,
          y: rp.y,
          z: rp.z,
          vx: rp.vx,
          vy: rp.vy,
          vz: rp.vz,
          yaw: rp.yaw,
          pitch: rp.pitch,
          crouching: rp.crouching,
          sprinting: rp.sprinting,
          grounded: rp.grounded,
          heldKind: rp.heldKind,
          aiming: rp.aiming,
          drivingCar: rp.drivingCar,
          drivingDrone: Boolean(rp.drivingDrone),
          ridingSheep: rp.ridingSheep,
          pain: rp.pain,
          maxPain: rp.maxPain,
          eliminated: rp.eliminated,
        });
      }
    }
    return actors;
  }

  private recordLocalReplayAction(
    action: string,
    origin: THREE.Vector3,
    dir: THREE.Vector3,
  ): void {
    if (
      !this.mpState.roomCode ||
      !this.mpState.selfId ||
      this.mpState.match.roundPhase !== 'playing' ||
      this.activeReplay
    ) {
      return;
    }
    this.replayRecorder.recordAction(performance.now(), {
      playerId: this.mpState.selfId,
      action,
      origin: [origin.x, origin.y, origin.z],
      dir: [dir.x, dir.y, dir.z],
    });
  }

  private positionLocalPlayerAtTable(
    players: RemotePlayerSnapshot[],
    selfId: string | null,
  ): void {
    if (!this.map) return;
    const count = Math.max(1, players.length);
    const self = selfId ? players.find((p) => p.id === selfId) : null;
    const slot = self?.spawnSlot ?? 0;
    const spot = computeTableSpawnSpot(this.map, slot, count, self?.team);
    this.controller.reset();
    this.controller.x = spot.x;
    this.controller.y = spot.y;
    this.controller.z = spot.z;
    this.yaw = spot.yaw;
    this.pitch = -0.04;
    this.currentEyeHeight = this.controller.getTargetEyeHeight();
    this.updateCameraTransform(0.016, false);
  }

  private resetRoundArena(): void {
    this.calibratingGun = false;
    this.calibratingCharacter = false;
    this.calibratingSheep = false;
    this.isOrbitingCharacter = false;
    if (this.localPreviewRig) {
      this.localPreviewRig.root.visible = false;
    }
    this.clearStatusEffects();
    this.playerPain = 0;
    this.damageFlash = 0;
    this.cameraShake = 0;
    this.eliminatedTimer = 0;
    this.localEliminated = false;
    this.spectatorPos.set(this.controller.x, this.controller.y + 1.5, this.controller.z);
    this.hitFeedback = null;
    this.splats.clear(this.randomProps);
    this.carExplosions.clear();
    this.toothpicks?.clear();
    this.nerfDarts?.clear();
    this.remoteDrones?.clearAll();
    this.sound.updateCarMotorAudio(false, 0);
    this.sound.updateDroneFlightAudio(false, 0);
    this.dismountLocalSheep(false);
    this.sheepMgr?.resetAll();
    if (this.miniCar) {
      this.miniCar.hideToCooldown(0, 0);
      this.miniCar.scheduleOccasionalSpawn(1, 0, 0);
    }

    const seed =
      this.mpState.roomCode && this.mpState.match.roundSeed
        ? this.mpState.match.roundSeed
        : Math.floor(Math.random() * 0x7fffffff);
    const rng = createSeededRng(deriveSubSeed(seed, 101));

    if (this.map) {
      const pools = scanRoomSpawnPools(this.map, rng);
      this.cachedRoomPools = pools;
      const tableBudget: DiningRoomTableBudget | undefined =
        this.map.mapId === 'diningroom' ? { remaining: 3 } : undefined;
      const avoidSpots: THREE.Vector3[] = [this.map.spawnPoint.clone()];
      for (const w of this.weapons) {
        w.randomizeSpawn(pools, this.map, avoidSpots, tableBudget, rng);
        w.resetToGround(this.scene, rng);
        avoidSpots.push(new THREE.Vector3(w.x, w.y, w.z));
      }
      for (let i = 0; i < this.bombs.length; i++) {
        this.bombs[i].randomizeSpawn(pools, this.map, avoidSpots, i < 2, tableBudget, rng);
        this.bombs[i].resetToGround(this.scene);
        if (this.isKamikazeMode()) {
          this.bombs[i].setVariant(pickRandomBombVariant(this.getKamikazeBombPool(), undefined, rng), true);
        }
        avoidSpots.push(new THREE.Vector3(this.bombs[i].x, this.bombs[i].y, this.bombs[i].z));
      }
      for (const fake of this.fakeGrenades) {
        fake.randomizeSpawn(pools, this.map, avoidSpots, tableBudget, rng);
        fake.resetToGround(this.scene, rng);
        avoidSpots.push(new THREE.Vector3(fake.x, fake.y, fake.z));
      }
      if (this.dart) {
        this.dart.randomizeSpawn(pools, this.map, avoidSpots, tableBudget, rng);
        this.dart.resetToGround(this.scene, rng);
        avoidSpots.push(new THREE.Vector3(this.dart.x, this.dart.y, this.dart.z));
      }
      if (this.drone) {
        this.drone.randomizeSpawn(pools, this.map, avoidSpots, tableBudget, rng);
        this.drone.resetToGround(this.scene, rng);
        avoidSpots.push(new THREE.Vector3(this.drone.x, this.drone.y, this.drone.z));
      }
      this.randomProps?.resetAll(this.scene, this.map, pools, avoidSpots, tableBudget, rng);
    } else {
      for (const w of this.weapons) {
        w.resetToGround(this.scene, rng);
      }
      for (const b of this.bombs) {
        b.resetToGround(this.scene);
      }
      for (const fake of this.fakeGrenades) {
        fake.resetToGround(this.scene, rng);
      }
      this.dart?.resetToGround(this.scene, rng);
      this.drone?.resetToGround(this.scene, rng);
      this.randomProps?.resetAll(this.scene);
    }
    this.rightMouseDown = false;
    for (const w of this.weapons) {
      w.setAiming(false);
      w.root.visible = true;
    }
    if (this.slot2Item?.kind === 'bomb' && this.slot2Item.bomb.isOneShot) {
      this.slot2Item.bomb.dispose();
    }
    this.slot2Item = null;
    if (this.isKamikazeMode()) {
      this.initKamikazeLoadout(rng);
    } else if (this.isOnlySheriffMode()) {
      this.resetSheriffGunForSlot1(true);
      this.activeSlot = 1;
    } else {
      this.activeSlot = 1;
      this.knife?.equip(this.camera);
    }
    this.syncFirstPersonHands();
    this.sound.stopMovement();
  }

  private dismountLocalSheep(notifyNet = true): void {
    const slot = this.ridingSheepSlot;
    const wasRiding = this.controller.ridingSheep || slot !== null;
    this.controller.ridingSheep = false;
    this.ridingSheepSlot = null;
    this.calibratingSheep = false;
    if (this.localMountedSheepRig) {
      this.localMountedSheepRig.root.visible = false;
    }
    if (!wasRiding) return;

    if (slot !== null && this.sheepMgr && this.sheepMgr.enabled) {
      const dropped = this.sheepMgr.dismountSlot(
        slot,
        this.controller.x,
        this.controller.y,
        this.controller.z,
        this.yaw,
        this.map ?? undefined,
      );
      if (notifyNet && this.mpState.roomCode) {
        this.multiplayer.sendSheepEvent({
          event: 'dismount',
          slot,
          x: dropped.x,
          y: dropped.y,
          z: dropped.z,
          yaw: dropped.yaw,
        });
      }
    }
    this.emitState(true);
  }

  private handleSheepEvent(ev: MultiplayerSheepEvent): void {
    if (!this.sheepMgr) return;
    if (ev.event === 'batch_spawn') {
      if (ev.states) {
        this.sheepMgr.syncFromServerStates(ev.states);
        const selfId = this.mpState.selfId;
        if (this.ridingSheepSlot !== null) {
          const ownSlot = ev.states.find(
            (s) => s.slot === this.ridingSheepSlot && s.mode === 'ridden' && s.ownerId === selfId,
          );
          if (!ownSlot) {
            this.controller.ridingSheep = false;
            this.ridingSheepSlot = null;
            if (this.localMountedSheepRig) this.localMountedSheepRig.root.visible = false;
          }
        }
      } else if (ev.entries) {
        this.sheepMgr.applyBatchSpawn(ev.entries);
      }
      this.emitState(true);
    } else if (ev.event === 'mount') {
      if (ev.playerId === this.mpState.selfId) return;
      if (ev.slot === 0 || ev.slot === 1) {
        if (this.ridingSheepSlot === ev.slot) {
          this.controller.ridingSheep = false;
          this.ridingSheepSlot = null;
          if (this.localMountedSheepRig) this.localMountedSheepRig.root.visible = false;
        }
        this.sheepMgr.mountSlot(ev.slot, ev.playerId);
        this.emitState(true);
      }
    } else if (ev.event === 'dismount') {
      if (ev.slot === 0 || ev.slot === 1) {
        if (this.ridingSheepSlot === ev.slot && ev.playerId !== this.mpState.selfId) {
          this.controller.ridingSheep = false;
          this.ridingSheepSlot = null;
          if (this.localMountedSheepRig) this.localMountedSheepRig.root.visible = false;
        }
        if (ev.playerId !== this.mpState.selfId) {
          this.sheepMgr.dismountSlot(
            ev.slot,
            ev.x ?? 0,
            ev.y ?? 0,
            ev.z ?? 0,
            ev.yaw ?? 0,
            this.map ?? undefined,
          );
        }
        this.emitState(true);
      }
    } else if (ev.event === 'hide_all') {
      this.dismountLocalSheep(false);
      this.sheepMgr.hideAllSlots();
      this.emitState(true);
    }
  }

  private handleCarEvent(ev: MultiplayerCarEvent): void {
    if (!this.miniCar) return;
    const isDrivingLocally = this.isDrivingMiniCar();
    if (ev.event === 'spawn') {
      if (isDrivingLocally || this.slot2Item?.kind === 'minicar') return;
      this.miniCar.spawnAtSpot(this.scene, ev.x, ev.y, ev.z, ev.yaw);
    } else if (ev.event === 'pickup') {
      if (ev.ownerId && ev.ownerId === this.getLocalCarActorId()) return;
      if (this.slot2Item?.kind === 'minicar') {
        this.slot2Item = null;
      }
      this.miniCar.setRemotePickedUp(ev.ownerId);
      this.emitState(true);
    } else if (ev.event === 'drop') {
      if (this.slot2Item?.kind === 'minicar') {
        this.slot2Item = null;
      }
      this.miniCar.spawnAtSpot(this.scene, ev.x, ev.y, ev.z, ev.yaw);
      this.emitState(true);
    } else if (ev.event === 'drive_start') {
      const driverId = ev.ownerId ?? ev.playerId;
      if (driverId === this.getLocalCarActorId()) return;
      if (this.slot2Item?.kind === 'minicar') {
        this.slot2Item = null;
      }
      this.miniCar.startDriving(
        this.scene,
        ev.x,
        ev.y,
        ev.z,
        ev.yaw,
        this.map,
        driverId,
        false,
      );
      this.sound.playCarActivate();
      this.emitState(true);
    } else if (ev.event === 'drive_state') {
      if (this.isDrivingMiniCar()) return;
      this.miniCar.applyRemoteDriveState(
        ev.x,
        ev.y,
        ev.z,
        ev.yaw,
        ev.speed,
        ev.fuseRemaining,
      );
    } else if (ev.event === 'explode') {
      if (this.isDrivingMiniCar() && ev.playerId === this.getLocalCarActorId()) return;
      this.handleCarExplosion(new THREE.Vector3(ev.x, ev.y, ev.z), ev.playerId, true);
    } else if (ev.event === 'hide') {
      if (!isDrivingLocally) {
        if (this.slot2Item?.kind === 'minicar') {
          this.slot2Item = null;
        }
        this.miniCar.hideToCooldown(20, 35);
        this.emitState(true);
      }
    }
  }

  private handleDroneEvent(ev: MultiplayerDroneEvent): void {
    if (ev.playerId === this.mpState.selfId) return;
    if (ev.event === 'start' || ev.event === 'state') {
      this.drone?.consumeRemote();
      if (this.slot2Item?.kind === 'drone') {
        this.slot2Item = null;
      }
      this.remoteDrones?.upsertState(ev.playerId, ev.x, ev.y, ev.z, ev.yaw);
    } else if (ev.event === 'detonate') {
      this.remoteDrones?.remove(ev.playerId);
      this.handleDroneExplosion(new THREE.Vector3(ev.x, ev.y, ev.z), true);
    } else if (ev.event === 'expire') {
      this.remoteDrones?.remove(ev.playerId);
    }
  }

  private handleItemEvent(ev: MultiplayerItemEvent): void {
    if (ev.playerId === this.mpState.selfId) return;
    if (ev.event === 'consume' || ev.event === 'pickup') {
      if (ev.itemKey.startsWith('fake_')) {
        const idx = Number(ev.itemKey.slice(5));
        if (Number.isInteger(idx) && this.fakeGrenades[idx]) {
          this.fakeGrenades[idx].consumeRemote();
        }
      } else if (ev.itemKey === 'drone') {
        if (this.slot2Item?.kind === 'drone') {
          this.slot2Item = null;
        }
        this.drone?.consumeRemote();
      } else if (ev.itemKey === 'dart') {
        if (this.slot2Item?.kind !== 'dart' && this.dart && this.dart.state === 'ground') {
          this.dart.setCursorTargeted(false);
          this.dart.state = 'stuck';
          this.dart.root.visible = false;
          this.dart.root.removeFromParent();
        }
      } else if (ev.itemKey.startsWith('bomb_')) {
        const idx = Number(ev.itemKey.slice(5));
        if (Number.isInteger(idx) && this.bombs[idx] && this.bombs[idx].state === 'ground') {
          this.bombs[idx].consumeToRespawn(6.0);
        }
      }
    } else if (ev.event === 'drop' && ev.itemKey === 'drone' && this.drone && this.map) {
      this.drone.x = ev.x;
      this.drone.y = ev.y;
      this.drone.z = ev.z;
      this.drone.state = 'ground';
      this.drone.root.removeFromParent();
      this.scene.add(this.drone.root);
      this.drone.root.visible = true;
      this.drone.root.position.set(ev.x, ev.y, ev.z);
    }
  }

  private handleRemoteAction(ev: MultiplayerActionEvent): void {
    const origin = new THREE.Vector3(ev.origin[0], ev.origin[1], ev.origin[2]);
    const dir = new THREE.Vector3(ev.dir[0], ev.dir[1], ev.dir[2]);
    if (dir.lengthSq() > 1e-6) dir.normalize();
    else dir.set(0, 0, -1);

    if (ev.action === 'watergun') {
      this.splats.spawnShot(origin, dir, true);
      this.sound.playWatergunShoot();
    } else if (ev.action === 'woodgun') {
      this.toothpicks?.spawnShot(origin, dir, true);
      this.sound.playWoodgunShoot();
    } else if (ev.action === 'nerfgun') {
      this.nerfDarts?.spawnShot(origin, dir, true);
      this.sound.playNerfShoot();
    } else if (ev.action === 'bomb_explode' || ev.action.startsWith('bomb_explode:')) {
      const rawVar = ev.action.includes(':') ? ev.action.split(':')[1] : 'classic';
      const variantId: BombVariantId = isBombVariantId(rawVar) ? rawVar : 'classic';
      this.handleBombExplosion(origin, undefined, true, variantId);
    } else if (ev.action === 'car_explode') {
      this.carExplosions.spawnExplosion(origin);
      if (this.map) {
        this.splats.spawnAshExplosion(origin, this.map, this.randomProps);
      }
      this.sound.playBombExplosion();
      this.sound.playCarMechanicalExplosion();
    } else if (ev.action === 'drone_explode') {
      this.handleDroneExplosion(origin, true);
    } else if (ev.action === 'knife') {
      this.sound.playKnifeSlash(false);
    }
  }

  private handleMultiplayerHit(ev: MultiplayerHitEvent): void {
    if (ev.attackerId === this.mpState.selfId && ev.victimId !== this.mpState.selfId) {
      this.sound.playHitMarker(ev.isHeadshot);
      this.hitFeedback = {
        isHeadshot: ev.isHeadshot,
        damage: ev.damage,
        victimName: ev.victimName,
        timestamp: performance.now(),
      };
    }

    if (ev.victimId === this.mpState.selfId) {
      this.playerPain = ev.pain;
      this.damageFlash = 1.0;
      this.cameraShake = Math.max(this.cameraShake, ev.isHeadshot ? 0.13 : 0.055);
      if (ev.eliminated) {
        this.localEliminated = true;
        this.eliminatedTimer = 1.2;
        this.spectatorPos.set(
          this.controller.x,
          Math.max(1.2, this.controller.y + 1.55),
          this.controller.z,
        );
        if (this.drone && this.drone.state === 'piloting') {
          this.drone.expireHarmlessly();
        }
        this.sound.updateDroneFlightAudio(false, 0);
        this.dismountLocalSheep(false);
        this.clearInputs();
        this.syncFirstPersonHands(true);
        this.sound.stopMovement();
      }
    }

    if (ev.eliminated) {
      this.killFeed.push({
        id: `kf-${++this.killFeedSeq}`,
        attackerName: ev.attackerName,
        victimName: ev.victimName,
        weaponKind: ev.weaponKind,
        isHeadshot: ev.isHeadshot,
        timestamp: performance.now(),
      });
      if (this.killFeed.length > 4) {
        this.killFeed.shift();
      }
    }

    this.emitState(true);
  }

  private handleMultiplayerRespawned(playerId: string, pain: number): void {
    if (playerId !== this.mpState.selfId) return;
    if (this.drone && this.drone.state === 'piloting') {
      this.drone.expireHarmlessly();
    }
    this.sound.updateDroneFlightAudio(false, 0);
    this.dismountLocalSheep(false);
    this.clearStatusEffects();
    this.controller.reset();
    this.currentEyeHeight = this.controller.getTargetEyeHeight();
    this.yaw = 0;
    this.pitch = -0.04;
    this.playerPain = pain;
    this.damageFlash = 0;
    this.cameraShake = 0;
    this.eliminatedTimer = 0;
    this.localEliminated = false;
    if (this.slot2Item?.kind === 'bomb' && this.slot2Item.bomb.isOneShot) {
      this.slot2Item.bomb.dispose();
    }
    this.slot2Item = null;
    if (this.isKamikazeMode()) {
      const pool = this.getKamikazeBombPool();
      this.bombInventory = [
        pickRandomBombVariant(pool),
        pickRandomBombVariant(pool),
        pickRandomBombVariant(pool),
      ];
      this.activeBombIndex = 0;
      this.equipActiveKamikazeBomb(false, true);
      this.resetKamikazeNerfForSlot1(true);
      this.activeSlot = 1;
    } else if (this.isOnlySheriffMode()) {
      this.resetSheriffGunForSlot1(true);
      this.activeSlot = 1;
    } else {
      this.activeSlot = 1;
      this.knife?.equip(this.camera);
    }
    this.syncFirstPersonHands();
    this.sound.updateCarMotorAudio(false, 0);
    this.emitState(true);
  }

  private onRemoteProjectileHit = (
    weaponKind: 'watergun' | 'woodgun' | 'nerfgun',
    hit: RemotePlayerHit,
  ): void => {
    if (this.isFriendlyTarget(hit.playerId)) return;
    const maxPain = this.getPlayerMaxPain();
    const damage =
      weaponKind === 'watergun'
        ? hit.isHeadshot
          ? 45
          : 18
        : weaponKind === 'woodgun'
          ? hit.isHeadshot
            ? 55
            : 22
          : this.isOnlySheriffMode()
            ? hit.isHeadshot
              ? Math.max(200, maxPain)
              : Math.max(95, Math.round(maxPain * 0.5))
            : hit.isHeadshot
              ? 85
              : 35;
    this.multiplayer.sendHit(hit.playerId, damage, hit.isHeadshot, weaponKind);
  };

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
      this.heldBombPose = { ...pose };
      for (const b of this.bombs) {
        b.setHeldPose(pose);
      }
      if (this.slot2Item?.kind === 'bomb') {
        this.slot2Item.bomb.setHeldPose(pose);
      }
      return;
    }
    if (kind === 'dart') {
      this.dart?.setHeldPose(pose);
      return;
    }
    if (kind === 'minicar') {
      this.miniCar?.setHeldPose(pose);
      return;
    }
    if (kind === 'drone') {
      this.drone?.setHeldPose(pose);
      return;
    }
    this.weapons.find((w) => w.kind === kind)?.setHeldPose(pose);
    if (kind === 'nerfgun') {
      this.kamikazeNerf?.setHeldPose(pose);
      this.sheriffGun?.setHeldPose(pose);
    }
    if (kind === 'woodgun') {
      this.sheriffGun?.setHeldPose(pose);
    }
  }

  public setAimPose(kind: WeaponKind, pose: HeldPose): void {
    if (kind === 'watergun' || kind === 'woodgun' || kind === 'nerfgun') {
      this.weapons.find((w) => w.kind === kind)?.setAimPose(pose);
      if (kind === 'nerfgun') {
        this.kamikazeNerf?.setAimPose(pose);
        this.sheriffGun?.setAimPose(pose);
      }
      if (kind === 'woodgun') {
        this.sheriffGun?.setAimPose(pose);
      }
    }
  }

  public setAimingGun(active: boolean): void {
    const held = this.getHeldWeapon();
    if (!held) return;
    held.setAiming(active);
    this.emitState(true);
  }

  public setHeldPropScale(scale: number): void {
    if (!this.adminUnlocked) return;
    if (this.activeSlot === 2 && this.slot2Item?.kind === 'prop') {
      if (this.randomProps?.setHeldScale(scale)) {
        this.emitState(true);
      }
    }
  }

  public setAdminUnlocked(unlocked: boolean): void {
    this.adminUnlocked = unlocked;
    if (!unlocked) {
      this.controller.noclip = false;
      this.calibratingGun = false;
      this.calibratingCharacter = false;
      this.calibratingSheep = false;
      this.isOrbitingCharacter = false;
      if (this.localPreviewRig) {
        this.localPreviewRig.root.visible = false;
      }
    }
    this.emitState(true);
  }

  public toggleNoclipAdmin(): void {
    if (!this.adminUnlocked) return;
    this.controller.toggleNoclip();
    this.emitState(true);
  }

  public async adminSpawnItem(
    kind:
      | 'watergun'
      | 'woodgun'
      | 'nerfgun'
      | 'knife'
      | 'bomb'
      | 'fakegrenade'
      | 'dart'
      | 'minicar'
      | 'drone'
      | 'sheep'
      | 'prop',
    bombVariant: BombVariantId = 'classic',
  ): Promise<void> {
    if (!this.adminUnlocked || !this.map) return;
    const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
    const fx = this.controller.x - Math.sin(this.yaw) * 1.65;
    const fz = this.controller.z - Math.cos(this.yaw) * 1.65;
    let fy = this.controller.y;
    const floorHit = this.map.bvh.raycastFirst(
      new THREE.Ray(new THREE.Vector3(fx, this.controller.y + 1.4, fz), new THREE.Vector3(0, -1, 0)),
      THREE.DoubleSide,
    );
    if (floorHit && floorHit.distance < 8) {
      fy = floorHit.point.y;
    }

    const placeGroundObject = (
      obj: {
        state: string;
        x: number;
        y: number;
        z: number;
        root: THREE.Group;
      },
      yOffset: number,
    ) => {
      obj.state = 'ground';
      obj.x = fx;
      obj.y = fy + yOffset;
      obj.z = fz;
      obj.root.removeFromParent();
      this.scene.add(obj.root);
      obj.root.position.set(obj.x, obj.y, obj.z);
      obj.root.visible = true;
    };

    try {
      if (kind === 'bomb') {
        await BombProp.preload(maxAniso, this.isSoftwareGl);
        const bomb = BombProp.createDynamicSync(this.isSoftwareGl, bombVariant, true);
        if (bomb) {
          placeGroundObject(bomb, 0.14);
          this.bombs.push(bomb);
        }
      } else if (kind === 'fakegrenade') {
        await prefetchFakeGrenadeAsset();
        const fake = await FakeGrenadeProp.load(
          this.scene,
          this.map,
          maxAniso,
          this.isSoftwareGl,
          [],
          this.cachedRoomPools ?? undefined,
        );
        placeGroundObject(fake, 0.12);
        this.fakeGrenades.push(fake);
      } else if (kind === 'watergun' || kind === 'woodgun' || kind === 'nerfgun') {
        if (kind === 'woodgun' && !this.toothpicks) {
          this.toothpicks = await ToothpickSystem.load(this.scene, maxAniso, this.isSoftwareGl);
        } else if (kind === 'nerfgun' && !this.nerfDarts) {
          this.nerfDarts = await NerfDartSystem.load(this.scene, maxAniso, this.isSoftwareGl);
        }
        await Promise.all(prefetchWeaponAssets([kind]));
        const gun = await WaterGunProp.load(
          kind,
          this.scene,
          this.map,
          maxAniso,
          this.isSoftwareGl,
          [],
          this.cachedRoomPools ?? undefined,
        );
        placeGroundObject(gun, 0.15);
        this.weapons.push(gun);
      } else if (kind === 'knife') {
        if (!this.knife) {
          this.knife = await KnifeProp.load(maxAniso, this.isSoftwareGl);
        }
        if (this.knife.state !== 'held') {
          placeGroundObject(this.knife, 0.12);
        }
      } else if (kind === 'dart') {
        await prefetchDartAsset();
        const dart = await DartProp.load(
          this.scene,
          this.map,
          maxAniso,
          this.isSoftwareGl,
          [],
          this.cachedRoomPools ?? undefined,
        );
        if (this.dart && this.slot2Item?.kind !== 'dart' && this.dart.state !== 'held') {
          this.dart.dispose();
        }
        this.dart = dart;
        placeGroundObject(dart, 0.15);
      } else if (kind === 'drone') {
        await prefetchDroneAsset();
        if (!this.drone) {
          this.drone = await DroneProp.load(
            this.scene,
            this.map,
            maxAniso,
            this.isSoftwareGl,
            [],
            this.cachedRoomPools ?? undefined,
          );
        }
        if (this.drone.state !== 'piloting' && this.drone.state !== 'held') {
          placeGroundObject(this.drone, 0.14);
        }
      } else if (kind === 'minicar') {
        if (!this.miniCar) {
          this.miniCar = await MiniCarProp.load(maxAniso, this.isSoftwareGl);
        }
        if (this.miniCar.state !== 'driving' && this.miniCar.state !== 'held') {
          this.miniCar.spawnAtSpot(this.scene, fx, fy + 0.16, fz, this.yaw);
        }
      } else if (kind === 'sheep') {
        if (!this.sheepMgr || !this.sheepMgr.enabled) {
          const mgr = await SheepManager.create(this.scene, maxAniso, this.isSoftwareGl, true);
          if (mgr) {
            this.sheepMgr = mgr;
            mgr.setSheepModelPose(this.sheepModelPose);
          }
        }
        this.sheepMgr?.applyBatchSpawn([{ slot: 0, x: fx, y: fy + 0.01, z: fz, yaw: this.yaw }]);
      } else if (kind === 'prop') {
        if (!this.randomProps) {
          await Promise.all(prefetchRandomPropAssets(this.roomConfig.mapId));
          this.randomProps = await RandomPropManager.loadAll(
            this.scene,
            this.map,
            [],
            maxAniso,
            this.isSoftwareGl,
            this.cachedRoomPools ?? undefined,
          );
        }
        const groundProps = this.randomProps.props.filter((p) => p.state === 'ground');
        if (groundProps.length > 0) {
          const picked = groundProps[Math.floor(Math.random() * groundProps.length)];
          placeGroundObject(picked, 0.25);
        }
      }
      this.sound.playRecupe();
      this.emitState(true);
    } catch {
      // Ignore transient spawn error
    }
  }

  public adminTriggerEvent(
    event: 'explosion' | 'confetti' | 'cryo' | 'chaos' | 'heal' | 'teleport_spawn' | 'clear_splats',
  ): void {
    if (!this.adminUnlocked || !this.map) return;
    const target = new THREE.Vector3(
      this.controller.x - Math.sin(this.yaw) * 3.5,
      this.controller.y + 0.35,
      this.controller.z - Math.cos(this.yaw) * 3.5,
    );
    if (event === 'explosion') {
      this.handleBombExplosion(target, undefined, false, 'mega');
    } else if (event === 'confetti') {
      this.handleBombExplosion(target, undefined, false, 'confetti');
    } else if (event === 'cryo') {
      this.handleBombExplosion(target, undefined, false, 'cryo');
    } else if (event === 'chaos') {
      this.handleBombExplosion(target, undefined, false, 'chaos');
    } else if (event === 'heal') {
      this.healEffectTimer = 3.0;
      const maxPain = this.getPlayerMaxPain();
      if (this.mpState.roomCode) {
        this.multiplayer.sendSelfHeal(maxPain);
      } else {
        this.playerPain = 0;
      }
      this.sound.playRecupe();
      this.emitState(true);
    } else if (event === 'teleport_spawn') {
      this.dismountLocalSheep(true);
      this.controller.reset();
      this.currentEyeHeight = this.controller.getTargetEyeHeight();
      this.emitState(true);
    } else if (event === 'clear_splats') {
      this.clearSplats();
    }
  }

  public setCharacterPose(pose: HeldPose): void {
    this.characterPose = { ...pose };
    this.remotePlayers?.setCharacterPose(this.characterPose);
    this.localPreviewRig?.setPose(this.characterPose);
  }

  public setSheepRiderPose(pose: HeldPose): void {
    this.sheepRiderPose = { ...pose };
    this.remotePlayers?.setSheepRiderPose(this.sheepRiderPose);
    this.localPreviewRig?.setSheepRiderPose(this.sheepRiderPose);
  }

  public setSheepModelPose(pose: HeldPose): void {
    this.sheepModelPose = { ...pose };
    this.remotePlayers?.setSheepModelPose(this.sheepModelPose);
    this.localPreviewRig?.setSheepModelPose(this.sheepModelPose);
    this.localMountedSheepRig?.setModelPose(this.sheepModelPose);
    this.sheepMgr?.setSheepModelPose(this.sheepModelPose);
  }

  private isKamikazeMode(): boolean {
    return (
      this.roomConfig.mode === 'kamikaze' ||
      (this.roomConfig.mode === 'custom' && Boolean(this.roomConfig.customKamikazeLoadout))
    );
  }

  private isOnlySheriffMode(): boolean {
    return this.roomConfig.mode === 'only_sheriff';
  }

  private getKamikazeBombPool(): BombVariantId[] {
    return normalizeBombPool(this.roomConfig.kamikazeBombs);
  }

  private clearStatusEffects(): void {
    this.speedEffectTimer = 0;
    this.slimeEffectTimer = 0;
    this.cryoEffectTimer = 0;
    this.electricEffectTimer = 0;
    this.fireEffectTimer = 0;
    this.toxicEffectTimer = 0;
    this.flashEffectTimer = 0;
    this.healEffectTimer = 0;
    this.chaosEffectTimer = 0;
    this.hazardTickAccum = 0;
    this.healTickAccum = 0;
  }

  private resetKamikazeNerfForSlot1(equipNow: boolean): void {
    if (!this.kamikazeNerf) return;
    this.kamikazeNerf.ammo = this.kamikazeNerf.maxAmmo;
    this.kamikazeNerf.reloadTimer = 0;
    this.kamikazeNerf.setAiming(false);
    if (equipNow) {
      if (this.kamikazeNerf.state === 'stashed') {
        this.kamikazeNerf.unstash(this.camera);
      } else if (this.kamikazeNerf.state !== 'held') {
        this.kamikazeNerf.pickup(this.camera);
      }
    } else {
      if (this.kamikazeNerf.state === 'ground') {
        this.kamikazeNerf.pickup(this.camera);
      }
      this.kamikazeNerf.stash();
    }
  }

  private resetSheriffGunForSlot1(equipNow: boolean): void {
    if (!this.sheriffGun) return;
    this.sheriffGun.ammo = this.sheriffGun.maxAmmo;
    this.sheriffGun.reloadTimer = 0;
    this.sheriffGun.setAiming(false);
    if (equipNow) {
      if (this.sheriffGun.state === 'stashed') {
        this.sheriffGun.unstash(this.camera);
      } else if (this.sheriffGun.state !== 'held') {
        this.sheriffGun.pickup(this.camera);
      }
    } else {
      if (this.sheriffGun.state === 'ground') {
        this.sheriffGun.pickup(this.camera);
      }
      this.sheriffGun.stash();
    }
  }

  private equipActiveKamikazeBomb(playSound = false, stashInSlot2 = false): void {
    if (!this.isKamikazeMode()) return;
    if (this.slot2Item?.kind === 'bomb' && this.slot2Item.bomb.armed) {
      return;
    }
    if (this.slot2Item?.kind === 'bomb' && this.slot2Item.bomb.isOneShot) {
      this.slot2Item.bomb.dispose();
      this.slot2Item = null;
    }
    if (this.bombInventory.length === 0) {
      this.slot2Item = null;
      if (!stashInSlot2) {
        if (this.kamikazeNerf) {
          this.activeSlot = 1;
        } else {
          this.activeSlot = 2;
        }
        this.calibratingGun = false;
        this.syncFirstPersonHands();
      }
      return;
    }
    this.activeBombIndex =
      ((this.activeBombIndex % this.bombInventory.length) + this.bombInventory.length) %
      this.bombInventory.length;
    const variantId = this.bombInventory[this.activeBombIndex];
    const bomb = BombProp.createDynamicSync(this.isSoftwareGl, variantId, true);
    if (!bomb) {
      // Safety net: ensure BombProp prototype is loaded if somehow skipped, then retry equip
      const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
      void BombProp.preload(maxAniso, this.isSoftwareGl).then(() => {
        if (this.disposed || !this.isKamikazeMode()) return;
        if (!this.slot2Item && this.bombInventory.length > 0) {
          this.equipActiveKamikazeBomb(playSound, this.activeSlot === 1);
          this.emitState(true);
        }
      });
      return;
    }
    bomb.attachHeld(this.camera, this.heldBombPose ?? undefined);
    this.slot2Item = { kind: 'bomb', bomb };
    if (stashInSlot2) {
      bomb.stash();
      this.syncFirstPersonHands();
      return;
    }
    this.knife?.holster();
    this.kamikazeNerf?.stash();
    this.sheriffGun?.stash();
    this.activeSlot = 2;
    this.calibratingGun = false;
    this.calibratingCharacter = false;
    this.calibratingSheep = false;
    if (this.localPreviewRig) this.localPreviewRig.root.visible = false;
    this.syncFirstPersonHands();
    if (playSound) {
      this.sound.playRecupe();
    }
  }

  private initKamikazeLoadout(rng: () => number = Math.random): void {
    for (const tb of this.thrownKamikazeBombs) {
      tb.dispose();
    }
    this.thrownKamikazeBombs = [];
    if (this.slot2Item?.kind === 'bomb' && this.slot2Item.bomb.isOneShot) {
      this.slot2Item.bomb.dispose();
    }
    this.slot2Item = null;
    const pool = this.getKamikazeBombPool();
    this.bombInventory = [
      pickRandomBombVariant(pool, undefined, rng),
      pickRandomBombVariant(pool, undefined, rng),
      pickRandomBombVariant(pool, undefined, rng),
    ];
    this.activeBombIndex = 0;
    this.kamikazeSupplyTimer = 7.0;
    this.kamikazeSoloRemainingSec = Math.max(60, this.roomConfig.roundDurationSec || 300);
    this.clearStatusEffects();
    this.equipActiveKamikazeBomb(false, true);
    this.resetKamikazeNerfForSlot1(true);
    this.activeSlot = 1;
    this.syncFirstPersonHands();
  }

  public cycleKamikazeBomb(delta: number): void {
    if (!this.isKamikazeMode() || this.bombInventory.length === 0) return;
    if (this.slot2Item?.kind === 'bomb' && this.slot2Item.bomb.armed) return;
    if (this.bombInventory.length === 1) {
      if (this.activeSlot !== 2 || !this.slot2Item) {
        this.equipActiveKamikazeBomb(true);
        this.emitState(true);
      }
      return;
    }
    this.activeBombIndex =
      (this.activeBombIndex + delta + this.bombInventory.length) % this.bombInventory.length;
    this.equipActiveKamikazeBomb(true);
    this.emitState(true);
  }

  public selectKamikazeBomb(index: number): void {
    if (!this.isKamikazeMode() || this.bombInventory.length === 0) return;
    if (this.slot2Item?.kind === 'bomb' && this.slot2Item.bomb.armed) return;
    this.activeBombIndex = Math.max(0, Math.min(this.bombInventory.length - 1, index));
    this.equipActiveKamikazeBomb(true);
    this.emitState(true);
  }

  public selectSlot(slot: 1 | 2): void {
    this.switchToSlot(slot);
  }

  public setCalibratingGun(active: boolean): void {
    if (active && !this.adminUnlocked) return;
    const hasHeld = Boolean(this.getHeldCalibratableKind()) ||
      (this.activeSlot === 2 && this.slot2Item?.kind === 'prop');
    const next = active && hasHeld;
    this.calibratingGun = next;
    if (next) {
      this.calibratingCharacter = false;
      this.calibratingSheep = false;
      if (this.localPreviewRig) this.localPreviewRig.root.visible = false;
      this.pendingPointerLock = false;
      this.clearInputs();
      this.exitPointerLock();
    } else if (this.phase === 'playing') {
      this.pendingPointerLock = true;
      this.requestPointerLock();
    }
    this.emitState(true);
  }

  public setCalibratingCharacter(active: boolean): void {
    if (active && !this.adminUnlocked) return;
    const hasHeld =
      Boolean(this.getHeldCalibratableKind()) ||
      (this.activeSlot === 2 && this.slot2Item?.kind === 'prop');
    const next = active && !hasHeld && !this.controller.ridingSheep;
    if (next === this.calibratingCharacter) return;
    this.calibratingCharacter = next;
    if (next) {
      this.calibratingGun = false;
      this.calibratingSheep = false;
      this.previewOrbitYaw = this.yaw + Math.PI + 0.35;
      this.previewOrbitPitch = 0.18;
      this.previewOrbitDist = 2.85;
      this.pendingPointerLock = false;
      this.clearInputs();
      this.exitPointerLock();
    } else {
      this.isOrbitingCharacter = false;
      if (this.localPreviewRig) {
        this.localPreviewRig.root.visible = false;
      }
      if (this.phase === 'playing') {
        this.pendingPointerLock = true;
        this.requestPointerLock();
      }
    }
    this.emitState(true);
  }

  public setCalibratingSheep(active: boolean): void {
    if (active && !this.adminUnlocked) return;
    const canEditSheep =
      this.controller.ridingSheep && this.activeSlot === 2 && !this.slot2Item;
    const next = active && canEditSheep;
    if (next === this.calibratingSheep) return;
    this.calibratingSheep = next;
    if (next) {
      this.calibratingGun = false;
      this.calibratingCharacter = false;
      this.previewOrbitYaw = this.yaw + Math.PI + 0.48;
      this.previewOrbitPitch = 0.22;
      this.previewOrbitDist = 3.15;
      this.pendingPointerLock = false;
      this.clearInputs();
      this.exitPointerLock();
    } else {
      this.isOrbitingCharacter = false;
      if (this.localPreviewRig) {
        this.localPreviewRig.root.visible = false;
      }
      if (this.phase === 'playing') {
        this.pendingPointerLock = true;
        this.requestPointerLock();
      }
    }
    this.emitState(true);
  }

  public setChatOpen(open: boolean): void {
    this.chatOpen = open;
    if (open) {
      this.pendingPointerLock = false;
      this.clearInputs();
      this.sound.stopMovement();
      this.exitPointerLock();
    }
  }

  public setPhase(phase: GamePhase): void {
    this.phase = phase;
    if (this.phase === 'playing') {
      this.sound.setMapId(this.roomConfig.mapId);
      this.sound.setAmbientPlaying(true);
      this.sound.unlock();
      const waitingForBarrier = Boolean(
        this.mpState.roomCode &&
          (this.mpState.match.roundPhase === 'loading' ||
            this.mpState.match.roundPhase === 'countdown'),
      );
      if (this.loaded && !waitingForBarrier && !this.startWhistlePlayed) {
        this.startWhistlePlayed = true;
        this.sound.playWhistle();
      }
      this.lastFrameTime = performance.now();
      if (!this.chatOpen && !this.calibratingGun && !this.calibratingCharacter && !this.calibratingSheep) {
        this.pendingPointerLock = true;
        this.requestPointerLock();
      }
    } else {
      this.chatOpen = false;
      this.pendingPointerLock = false;
      this.clearInputs();
      this.sound.stopMovement();
      this.sound.updateCarMotorAudio(false, 0);
      this.sound.updateDroneFlightAudio(false, 0);
      this.exitPointerLock();
    }
  }

  public resetPlayer(): void {
    this.startWhistlePlayed = false;
    this.controller.reset();
    this.currentEyeHeight = this.controller.getTargetEyeHeight();
    this.yaw = 0;
    this.pitch = -0.04;
    this.calibratingGun = false;
    this.calibratingCharacter = false;
    this.calibratingSheep = false;
    this.isOrbitingCharacter = false;
    if (this.localPreviewRig) {
      this.localPreviewRig.root.visible = false;
    }
    if (this.drone && this.drone.state === 'piloting') {
      this.drone.expireHarmlessly();
    }
    this.clearStatusEffects();
    this.playerPain = 0;
    this.damageFlash = 0;
    this.cameraShake = 0;
    this.eliminatedTimer = 0;
    this.localEliminated = false;
    this.splats.clear(this.randomProps);
    this.carExplosions.clear();
    this.toothpicks?.clear();
    this.nerfDarts?.clear();
    this.remoteDrones?.clearAll();
    this.sound.updateCarMotorAudio(false, 0);
    this.sound.updateDroneFlightAudio(false, 0);
    this.dismountLocalSheep(false);
    this.sheepMgr?.resetAll();
    if (this.miniCar) {
      this.miniCar.hideToCooldown(0, 0);
      this.miniCar.scheduleOccasionalSpawn(1, 0, 0);
    }
    if (this.map) {
      const pools = scanRoomSpawnPools(this.map);
      this.cachedRoomPools = pools;
      const tableBudget: DiningRoomTableBudget | undefined =
        this.map.mapId === 'diningroom' ? { remaining: 3 } : undefined;
      const avoidSpots: THREE.Vector3[] = [this.map.spawnPoint.clone()];
      for (const w of this.weapons) {
        w.randomizeSpawn(pools, this.map, avoidSpots, tableBudget);
        w.resetToGround(this.scene);
        avoidSpots.push(new THREE.Vector3(w.x, w.y, w.z));
      }
      for (let i = 0; i < this.bombs.length; i++) {
        this.bombs[i].randomizeSpawn(pools, this.map, avoidSpots, i < 2, tableBudget);
        this.bombs[i].resetToGround(this.scene);
        if (this.isKamikazeMode()) {
          this.bombs[i].setVariant(pickRandomBombVariant(this.getKamikazeBombPool()), true);
        }
        avoidSpots.push(new THREE.Vector3(this.bombs[i].x, this.bombs[i].y, this.bombs[i].z));
      }
      for (const fake of this.fakeGrenades) {
        fake.randomizeSpawn(pools, this.map, avoidSpots, tableBudget);
        fake.resetToGround(this.scene);
        avoidSpots.push(new THREE.Vector3(fake.x, fake.y, fake.z));
      }
      if (this.dart) {
        this.dart.randomizeSpawn(pools, this.map, avoidSpots, tableBudget);
        this.dart.resetToGround(this.scene);
        avoidSpots.push(new THREE.Vector3(this.dart.x, this.dart.y, this.dart.z));
      }
      if (this.drone) {
        this.drone.randomizeSpawn(pools, this.map, avoidSpots, tableBudget);
        this.drone.resetToGround(this.scene);
        avoidSpots.push(new THREE.Vector3(this.drone.x, this.drone.y, this.drone.z));
      }
      this.randomProps?.resetAll(this.scene, this.map, pools, avoidSpots, tableBudget);
    } else {
      for (const w of this.weapons) {
        w.resetToGround(this.scene);
      }
      for (const b of this.bombs) {
        b.resetToGround(this.scene);
      }
      for (const fake of this.fakeGrenades) {
        fake.resetToGround(this.scene);
      }
      this.dart?.resetToGround(this.scene);
      this.drone?.resetToGround(this.scene);
      this.randomProps?.resetAll(this.scene);
    }
    this.rightMouseDown = false;
    for (const w of this.weapons) {
      w.setAiming(false);
      w.root.visible = true;
    }
    if (this.slot2Item?.kind === 'bomb' && this.slot2Item.bomb.isOneShot) {
      this.slot2Item.bomb.dispose();
    }
    this.slot2Item = null;
    if (this.isKamikazeMode()) {
      this.initKamikazeLoadout();
    } else if (this.isOnlySheriffMode()) {
      this.resetSheriffGunForSlot1(true);
      this.activeSlot = 1;
    } else {
      this.activeSlot = 1;
      this.knife?.equip(this.camera);
    }
    this.syncFirstPersonHands();
    this.sound.stopMovement();
    const waitingForBarrier = Boolean(
      this.mpState.roomCode &&
        (this.mpState.match.roundPhase === 'loading' ||
          this.mpState.match.roundPhase === 'countdown'),
    );
    if (this.phase === 'playing' && this.loaded && !waitingForBarrier) {
      this.startWhistlePlayed = true;
      this.sound.unlock();
      this.sound.playWhistle();
    }
    this.emitState(true);
  }

  private switchToSlot(slot: 1 | 2): void {
    if (this.isDrivingMiniCar() || this.isDrivingDrone()) return;
    if (slot === this.activeSlot) {
      if (slot === 2 && this.isKamikazeMode()) {
        this.cycleKamikazeBomb(1);
      }
      return;
    }

    this.rightMouseDown = false;
    this.calibratingGun = false;
    this.calibratingCharacter = false;
    this.calibratingSheep = false;
    this.isOrbitingCharacter = false;
    if (this.localPreviewRig) {
      this.localPreviewRig.root.visible = false;
    }

    if (slot === 1) {
      this.stashSlot2Item();
      if (this.kamikazeNerf) {
        this.knife?.holster();
        if (this.kamikazeNerf.state === 'stashed') {
          this.kamikazeNerf.unstash(this.camera);
        } else if (this.kamikazeNerf.state !== 'held') {
          this.kamikazeNerf.pickup(this.camera);
        }
        this.sound.playRecupe();
      } else if (this.sheriffGun) {
        this.knife?.holster();
        if (this.sheriffGun.state === 'stashed') {
          this.sheriffGun.unstash(this.camera);
        } else if (this.sheriffGun.state !== 'held') {
          this.sheriffGun.pickup(this.camera);
        }
        this.sound.playRecupe();
      } else if (this.knife?.isOwned()) {
        this.knife.equip(this.camera);
        this.sound.playRecupe();
      }
      this.activeSlot = 1;
    } else {
      this.knife?.holster();
      this.kamikazeNerf?.stash();
      this.sheriffGun?.stash();
      if (this.isKamikazeMode() && this.bombInventory.length > 0) {
        if (
          this.slot2Item?.kind === 'bomb' &&
          (this.slot2Item.bomb.state === 'stashed' || this.slot2Item.bomb.state === 'held')
        ) {
          this.unstashSlot2Item();
        } else {
          this.equipActiveKamikazeBomb(true);
        }
      } else if (this.slot2Item) {
        this.unstashSlot2Item();
      }
      this.activeSlot = 2;
    }
    this.syncFirstPersonHands();
    this.emitState(true);
  }

  private stashSlot2Item(): void {
    if (!this.slot2Item) return;
    if (this.slot2Item.kind === 'weapon') {
      this.slot2Item.weapon.stash();
    } else if (this.slot2Item.kind === 'bomb') {
      this.slot2Item.bomb.stash();
    } else if (this.slot2Item.kind === 'dart') {
      this.slot2Item.dart.stash();
    } else if (this.slot2Item.kind === 'minicar') {
      this.slot2Item.car.stash();
    } else if (this.slot2Item.kind === 'drone') {
      this.slot2Item.drone.stash();
    } else {
      this.randomProps?.stashHeld();
    }
  }

  private unstashSlot2Item(): void {
    if (!this.slot2Item) return;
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
    } else if (this.slot2Item.kind === 'minicar') {
      this.slot2Item.car.unstash(this.camera);
      this.sound.playRecupe();
    } else if (this.slot2Item.kind === 'drone') {
      this.slot2Item.drone.unstash(this.camera);
      this.sound.playRecupe();
    } else {
      this.randomProps?.unstashHeld(this.camera);
      this.sound.playRecupe();
    }
  }

  private dropSlot2Item(): void {
    if (!this.slot2Item) return;
    const mapRef = this.map ?? undefined;
    if (this.slot2Item.kind === 'weapon') {
      this.slot2Item.weapon.drop(this.scene, this.camera, this.controller, this.yaw, this.pitch, mapRef);
    } else if (this.slot2Item.kind === 'bomb') {
      this.slot2Item.bomb.drop(this.scene, this.camera, this.controller, this.yaw, this.pitch, mapRef);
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
    } else if (this.slot2Item.kind === 'minicar') {
      const car = this.slot2Item.car;
      car.drop(this.scene, this.camera, this.controller, this.yaw, this.pitch, mapRef);
      this.multiplayer.sendCarEvent({
        event: 'drop',
        x: car.x,
        y: car.y,
        z: car.z,
        yaw: car.yaw,
      });
    } else if (this.slot2Item.kind === 'drone') {
      const dr = this.slot2Item.drone;
      dr.drop(this.scene, this.camera, this.controller, this.yaw, this.pitch, mapRef);
      this.multiplayer.sendItemEvent({
        event: 'drop',
        itemKey: 'drone',
        x: dr.x,
        y: dr.y,
        z: dr.z,
      });
    } else {
      this.randomProps?.dropHeld(this.scene, this.camera, this.controller, this.yaw, this.pitch, mapRef);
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
    this.isOrbitingCharacter = false;
    this.rightMouseDown = false;
    this.pointerDownOnCanvas = false;
    if (this.settings.aimMode === 'hold' && !this.calibratingGun) {
      this.getHeldWeapon()?.setAiming(false);
    }
  }

  private matchesAction(e: KeyboardEvent, action: KeyAction): boolean {
    const code = this.keyBindings[action].code;
    if (e.code === code) return true;
    if (code === 'ShiftLeft' && e.code === 'ShiftRight') return true;
    if (code === 'ControlLeft' && e.code === 'ControlRight') return true;
    if (code === 'Digit1' && e.code === 'Numpad1') return true;
    if (code === 'Digit2' && e.code === 'Numpad2') return true;
    return false;
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    if (this.phase !== 'playing' || this.chatOpen) return;
    const targetEl = e.target as HTMLElement | null;
    if (
      targetEl &&
      (targetEl.tagName === 'INPUT' ||
        targetEl.tagName === 'TEXTAREA' ||
        targetEl.tagName === 'SELECT' ||
        targetEl.isContentEditable)
    ) {
      return;
    }

    this.sound.unlock();
    this.shiftDown = e.shiftKey;
    this.ctrlDown = e.ctrlKey;

    if (e.code === 'Escape') {
      e.preventDefault();
      this.callbacks.onRequestPause();
      return;
    }

    if (
      this.pendingPointerLock &&
      !this.pointerLocked &&
      !this.calibratingGun &&
      !this.calibratingCharacter &&
      !this.calibratingSheep &&
      !e.repeat
    ) {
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

    if (this.eliminatedTimer > 0 || (this.mpState.roomCode && this.mpState.match.roundPhase !== 'playing')) {
      return;
    }

    // Spectator free-fly mode: only movement axes allowed (no pickup, drop, slots, combat, or admin tools)
    if (this.isSpectating()) {
      this.heldCodes.add(e.code);
      if (e.key.length === 1) {
        this.heldKeys.add(e.key.toLowerCase());
      }
      return;
    }

    if (this.isDrivingDrone()) {
      if (this.matchesAction(e, 'droneDetonate') && !e.repeat) {
        this.detonateLocalDrone();
        return;
      }
      this.heldCodes.add(e.code);
      if (e.key.length === 1) {
        this.heldKeys.add(e.key.toLowerCase());
      }
      return;
    }

    if (this.isDrivingMiniCar()) {
      if (this.matchesAction(e, 'jump') && !e.repeat) {
        this.jumpQueued = true;
      }
      this.heldCodes.add(e.code);
      if (e.key.length === 1) {
        this.heldKeys.add(e.key.toLowerCase());
      }
      return;
    }

    // Equipment slot switching: [1] Knife / personal gun, [2] Picked-up weapon/item (or bomb cycling in Kamikaze)
    if (this.matchesAction(e, 'slot1') && !e.repeat) {
      this.switchToSlot(1);
      return;
    }
    if (this.matchesAction(e, 'slot2') && !e.repeat) {
      this.switchToSlot(2);
      return;
    }

    // Admin-only commands: Toggle noclip (passe-murs) & held item / character calibration
    if (this.adminUnlocked && this.matchesAction(e, 'noclip') && !e.repeat) {
      this.controller.toggleNoclip();
      this.emitState(true);
      return;
    }

    if (this.adminUnlocked && this.matchesAction(e, 'calibrate') && !e.repeat) {
      const hasCalibratable =
        Boolean(this.getHeldCalibratableKind()) ||
        (this.activeSlot === 2 && this.slot2Item?.kind === 'prop');
      if (hasCalibratable) {
        this.setCalibratingGun(!this.calibratingGun);
      } else if (this.controller.ridingSheep && this.activeSlot === 2 && !this.slot2Item) {
        this.setCalibratingSheep(!this.calibratingSheep);
      } else if (!this.controller.ridingSheep) {
        this.setCalibratingCharacter(!this.calibratingCharacter);
      }
      return;
    }

    // Dismount sheep
    if (this.matchesAction(e, 'dismount') && !e.repeat) {
      if (this.ridingSheepSlot !== null || this.controller.ridingSheep) {
        this.dismountLocalSheep(true);
        this.sound.playDrop();
      }
      return;
    }

    // Pickup utility item, trap grenade, drone, knife (Slot 1), prop (Slot 2), or mount sheep
    if (this.matchesAction(e, 'pickup') && !e.repeat) {
      const targetedFakeGrenade = this.getTargetedFakeGrenade();
      const targetedWeapon = this.getTargetedWeapon();
      const targetedBomb = this.getTargetedBomb();
      const targetedDart = this.dart && this.dart.canPickup() ? this.dart : null;
      const targetedMiniCar = this.miniCar && this.miniCar.canPickup() ? this.miniCar : null;
      const targetedDrone = this.drone && this.drone.canPickup() ? this.drone : null;
      const targetedKnife = this.knife && this.knife.canPickup() ? this.knife : null;
      const targetedProp = this.randomProps?.targetedProp ?? null;
      const targetedSheep =
        !this.controller.ridingSheep && this.targetedSheepSlot !== null ? this.targetedSheepSlot : null;

      if (targetedFakeGrenade) {
        this.triggerFakeGrenadeTrap(targetedFakeGrenade);
      } else if (targetedWeapon) {
        if (this.slot2Item) this.dropSlot2Item();
        this.knife?.holster();
        this.kamikazeNerf?.stash();
        this.sheriffGun?.stash();
        targetedWeapon.pickup(this.camera);
        this.slot2Item = { kind: 'weapon', weapon: targetedWeapon };
        this.activeSlot = 2;
        this.calibratingGun = false;
        this.calibratingCharacter = false;
        this.calibratingSheep = false;
        if (this.localPreviewRig) this.localPreviewRig.root.visible = false;
        this.syncFirstPersonHands();
        if (targetedWeapon.kind === 'watergun') {
          this.sound.playWatergunEquip();
        } else {
          this.sound.playRecupe();
        }
        this.emitState(true);
      } else if (targetedBomb) {
        const bombIdx = this.bombs.indexOf(targetedBomb);
        if (this.isKamikazeMode()) {
          if (this.bombInventory.length < 12) {
            this.bombInventory.push(targetedBomb.variantId);
            if (!(this.slot2Item?.kind === 'bomb' && this.slot2Item.bomb.armed)) {
              this.activeBombIndex = this.bombInventory.length - 1;
              // BUG-01 fix: if player currently holds Slot 1 Nerf, stash picked-up bomb into Slot 2 without overlapping
              this.equipActiveKamikazeBomb(false, this.activeSlot === 1);
            }
            targetedBomb.consumeToRespawn(6.0);
            if (bombIdx >= 0 && this.mpState.roomCode) {
              this.multiplayer.sendItemEvent({
                event: 'consume',
                itemKey: `bomb_${bombIdx}`,
              });
            }
            this.sound.playRecupe();
            this.emitState(true);
          }
        } else {
          if (this.slot2Item) this.dropSlot2Item();
          this.knife?.holster();
          this.kamikazeNerf?.stash();
          this.sheriffGun?.stash();
          targetedBomb.pickup(this.camera);
          this.slot2Item = { kind: 'bomb', bomb: targetedBomb };
          this.activeSlot = 2;
          this.calibratingGun = false;
          this.calibratingCharacter = false;
          this.calibratingSheep = false;
          if (this.localPreviewRig) this.localPreviewRig.root.visible = false;
          this.syncFirstPersonHands();
          this.sound.playRecupe();
          this.emitState(true);
        }
      } else if (targetedDart) {
        if (this.slot2Item) this.dropSlot2Item();
        this.knife?.holster();
        this.kamikazeNerf?.stash();
        this.sheriffGun?.stash();
        targetedDart.pickup(this.camera);
        this.slot2Item = { kind: 'dart', dart: targetedDart };
        this.activeSlot = 2;
        this.calibratingGun = false;
        this.calibratingCharacter = false;
        this.calibratingSheep = false;
        if (this.localPreviewRig) this.localPreviewRig.root.visible = false;
        this.syncFirstPersonHands();
        if (this.mpState.roomCode) {
          this.multiplayer.sendItemEvent({ event: 'consume', itemKey: 'dart' });
        }
        this.sound.playRecupe();
        this.emitState(true);
      } else if (targetedMiniCar) {
        if (this.slot2Item) this.dropSlot2Item();
        this.knife?.holster();
        this.kamikazeNerf?.stash();
        this.sheriffGun?.stash();
        targetedMiniCar.pickup(this.camera, this.getLocalCarActorId());
        this.multiplayer.sendCarEvent({
          event: 'pickup',
          x: targetedMiniCar.x,
          y: targetedMiniCar.y,
          z: targetedMiniCar.z,
          yaw: targetedMiniCar.yaw,
        });
        this.slot2Item = { kind: 'minicar', car: targetedMiniCar };
        this.activeSlot = 2;
        this.calibratingGun = false;
        this.calibratingCharacter = false;
        this.calibratingSheep = false;
        if (this.localPreviewRig) this.localPreviewRig.root.visible = false;
        this.syncFirstPersonHands();
        this.sound.playRecupe();
        this.emitState(true);
      } else if (targetedDrone) {
        if (this.slot2Item) this.dropSlot2Item();
        this.knife?.holster();
        this.kamikazeNerf?.stash();
        this.sheriffGun?.stash();
        targetedDrone.pickup(this.camera);
        this.slot2Item = { kind: 'drone', drone: targetedDrone };
        this.activeSlot = 2;
        this.calibratingGun = false;
        this.calibratingCharacter = false;
        this.calibratingSheep = false;
        if (this.localPreviewRig) this.localPreviewRig.root.visible = false;
        this.syncFirstPersonHands();
        if (this.mpState.roomCode) {
          this.multiplayer.sendItemEvent({
            event: 'pickup',
            itemKey: 'drone',
            x: targetedDrone.x,
            y: targetedDrone.y,
            z: targetedDrone.z,
          });
        }
        this.sound.playRecupe();
        this.emitState(true);
      } else if (targetedKnife) {
        if (this.activeSlot === 2 && this.slot2Item) {
          this.stashSlot2Item();
        }
        targetedKnife.pickup(this.camera);
        this.activeSlot = 1;
        this.calibratingGun = false;
        this.calibratingCharacter = false;
        this.calibratingSheep = false;
        if (this.localPreviewRig) this.localPreviewRig.root.visible = false;
        this.syncFirstPersonHands();
        this.sound.playRecupe();
        this.emitState(true);
      } else if (targetedProp) {
        if (this.slot2Item) this.dropSlot2Item();
        this.knife?.holster();
        this.kamikazeNerf?.stash();
        this.sheriffGun?.stash();
        const picked = this.randomProps?.pickupTargeted(this.camera);
        if (picked) {
          this.slot2Item = { kind: 'prop', prop: picked };
          this.activeSlot = 2;
          this.calibratingGun = false;
          this.calibratingCharacter = false;
          this.calibratingSheep = false;
          if (this.localPreviewRig) this.localPreviewRig.root.visible = false;
          this.syncFirstPersonHands();
          this.sound.playRecupe();
          this.emitState(true);
        }
      } else if (targetedSheep !== null && this.sheepMgr) {
        const actorId = this.getLocalCarActorId();
        if (this.sheepMgr.mountSlot(targetedSheep, actorId)) {
          this.ridingSheepSlot = targetedSheep;
          this.controller.ridingSheep = true;
          this.controller.crouching = false;
          this.targetedSheepSlot = null;
          this.sound.playRecupe();
          if (this.mpState.roomCode) {
            this.multiplayer.sendSheepEvent({
              event: 'mount',
              slot: targetedSheep,
            });
          }
          this.emitState(true);
        }
      }
      return;
    }

    // Drop held Slot 1 Knife (locked in 1v1_knife) / personal Slot 1 gun (locked in Kamikaze / Only Sheriff) or Slot 2 item
    if (this.matchesAction(e, 'drop') && !e.repeat) {
      if (
        this.activeSlot === 1 &&
        (this.kamikazeNerf?.state === 'held' || this.sheriffGun?.state === 'held')
      ) {
        return;
      }
      if (this.activeSlot === 1 && this.knife?.isEquipped()) {
        if (this.roomConfig.mode === '1v1_knife') {
          return;
        }
        this.calibratingGun = false;
        this.knife.drop(this.scene, this.camera, this.controller, this.yaw, this.pitch, this.map ?? undefined);
        this.sound.playDrop();
        if (this.slot2Item) {
          this.unstashSlot2Item();
          this.activeSlot = 2;
        }
        this.syncFirstPersonHands();
        this.emitState(true);
      } else if (this.activeSlot === 2 && this.slot2Item) {
        if (this.isKamikazeMode()) {
          return;
        }
        this.calibratingGun = false;
        this.dropSlot2Item();
        this.activeSlot = 1;
        this.syncFirstPersonHands();
        this.sound.playDrop();
        this.emitState(true);
      }
      return;
    }

    if (this.matchesAction(e, 'reload') && !e.repeat) {
      const heldWeapon = this.getHeldWeapon();
      if (heldWeapon) {
        if (heldWeapon.startReload()) {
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
      if (this.isKamikazeMode()) {
        this.cycleKamikazeBomb(1);
        return;
      }
      return;
    }

    // Admin-only ±0.5m phase-through step keys
    if (this.adminUnlocked) {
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
    }

    if (this.matchesAction(e, 'jump') && !e.repeat) {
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
      const inMatchIntermission = Boolean(
        this.mpState.roomCode &&
          this.mpState.match.roundPhase !== 'playing' &&
          this.mpState.match.roundPhase !== 'countdown',
      );
      if (this.suppressNextUnlockPause) {
        this.suppressNextUnlockPause = false;
      } else if (
        this.phase === 'playing' &&
        !this.chatOpen &&
        !this.calibratingGun &&
        !this.calibratingCharacter &&
        !this.calibratingSheep &&
        !inMatchIntermission &&
        this.loaded
      ) {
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
        bestDist = propHit.distance;
        targetPoint = propHit.point.clone();
      }
      const remoteHit = this.remotePlayers?.raycastProjectile(aimOrigin, aimDir, bestDist);
      if (remoteHit && remoteHit.distance > 0.35 && remoteHit.distance < bestDist) {
        targetPoint = remoteHit.point.clone();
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
      this.recordLocalReplayAction(weapon.kind, muzzlePos, shotDir);
      this.multiplayer.sendAction(
        weapon.kind,
        [muzzlePos.x, muzzlePos.y, muzzlePos.z],
        [shotDir.x, shotDir.y, shotDir.z],
      );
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

  private throwHeldBomb(b: BombProp): void {
    b.throwArmed(
      this.scene,
      this.camera,
      this.controller,
      this.yaw,
      this.pitch,
      this.map ?? undefined,
    );
    this.slot2Item = null;
    this.calibratingGun = false;
    if (this.isKamikazeMode()) {
      if (b.isOneShot) {
        this.thrownKamikazeBombs.push(b);
      }
      if (this.bombInventory.length > 0) {
        this.bombInventory.splice(this.activeBombIndex, 1);
        if (this.activeBombIndex >= this.bombInventory.length) {
          this.activeBombIndex = Math.max(0, this.bombInventory.length - 1);
        }
      }
      if (this.bombInventory.length > 0) {
        this.equipActiveKamikazeBomb(false);
      } else if (this.kamikazeNerf) {
        this.switchToSlot(1);
      } else {
        this.activeSlot = 2;
      }
    } else {
      this.activeSlot = 1;
      this.syncFirstPersonHands();
    }
    this.emitState(true);
  }

  private performPrimaryHandAction(): void {
    if (this.eliminatedTimer > 0 || this.isSpectating() || this.isDrivingMiniCar()) return;
    if (this.mpState.roomCode && this.mpState.match.roundPhase !== 'playing') return;

    if (this.isDrivingDrone()) {
      this.detonateLocalDrone();
      return;
    }

    if (this.activeSlot === 1) {
      if (this.kamikazeNerf?.state === 'held' || this.sheriffGun?.state === 'held') {
        this.fireHeldWeapon();
        return;
      }
      if (this.knife?.trySlash()) {
        const origin = new THREE.Vector3();
        this.camera.getWorldPosition(origin);
        const dir = new THREE.Vector3(0, 0, -1).applyEuler(
          new THREE.Euler(this.pitch, this.yaw, 0, 'YXZ'),
        );
        let hitSomething = false;
        const mapHit = this.map
          ? this.map.bvh.raycastFirst(new THREE.Ray(origin, dir), THREE.DoubleSide)
          : null;
        const mapDist = mapHit ? mapHit.distance : Infinity;

        // Balance: knife damage tuned down slightly in duels (22 body / 52 headshot)
        const remoteHit = this.remotePlayers?.raycastMelee(origin, dir, 2.55, 0.16);
        if (remoteHit && remoteHit.distance < mapDist && !this.isFriendlyTarget(remoteHit.playerId)) {
          this.remotePlayers?.spawnImpactBurst(remoteHit.point, remoteHit.isHeadshot);
          const dmg = remoteHit.isHeadshot ? 52 : 22;
          this.multiplayer.sendHit(remoteHit.playerId, dmg, remoteHit.isHeadshot, 'knife');
          hitSomething = true;
        }

        const propHit = this.randomProps?.raycastProjectile(origin, dir, 2.2);
        if (propHit) {
          propHit.prop.applyProjectileImpact(dir, 6.2);
          hitSomething = true;
        }
        for (const b of this.bombs) {
          const bHit = b.raycastProjectile(origin, dir, 2.2);
          if (bHit) {
            b.applyProjectileImpact(dir, 6.4);
            hitSomething = true;
          }
        }
        this.recordLocalReplayAction('knife', origin, dir);
        this.multiplayer.sendAction(
          'knife',
          [origin.x, origin.y, origin.z],
          [dir.x, dir.y, dir.z],
        );
        this.sound.playKnifeSlash(hitSomething);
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
        const fuseSec = this.isKamikazeMode() ? getBombVariant(b.variantId).fuseSec : undefined;
        if (b.arm(fuseSec)) {
          this.sound.playBombArm();
          this.emitState(true);
        }
      } else {
        this.throwHeldBomb(b);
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
        bestDist = propHit.distance;
        targetPoint = propHit.point.clone();
      }
      const remoteDartTarget = this.remotePlayers?.raycastProjectile(aimOrigin, aimDir, bestDist);
      if (remoteDartTarget && remoteDartTarget.distance > 0.35 && remoteDartTarget.distance < bestDist) {
        targetPoint = remoteDartTarget.point.clone();
      }
      d.throwOnce(this.scene, this.camera, aimOrigin, targetPoint);
      this.sound.playDartThrow();
      this.slot2Item = null;
      this.activeSlot = 1;
      if (this.knife?.isOwned()) this.knife.equip(this.camera);
      this.calibratingGun = false;
      this.emitState(true);
      return;
    }

    if (this.slot2Item.kind === 'minicar') {
      this.dismountLocalSheep(true);
      const car = this.slot2Item.car;
      const actorId = this.getLocalCarActorId();
      this.controller.noclip = false;
      this.controller.crouching = false;
      this.sound.stopMovement();
      this.sound.playCarActivate();
      this.calibratingGun = false;
      this.calibratingCharacter = false;
      this.slot2Item = null;
      this.activeSlot = 1;
      this.setFirstPersonHandVisible(false);

      car.startDriving(
        this.scene,
        this.controller.x,
        this.controller.y,
        this.controller.z,
        this.yaw,
        this.map,
        actorId,
        true,
      );
      this.pitch = THREE.MathUtils.clamp(this.pitch, -0.25, 0.45);
      this.controller.x = car.x;
      this.controller.y = Math.max(0, car.y - MiniCarProp.COLLIDER_RADIUS);
      this.controller.z = car.z;
      this.lastCarSyncTime = performance.now();

      this.multiplayer.sendCarEvent({
        event: 'drive_start',
        x: car.x,
        y: car.y,
        z: car.z,
        yaw: car.yaw,
        speed: 0,
        fuseRemaining: MiniCarProp.DRIVE_DURATION,
      });
      if (this.mpState.roomCode) {
        this.multiplayer.sendLocalState({
          skin: this.playerSkin,
          x: this.controller.x,
          y: this.controller.y,
          z: this.controller.z,
          vx: 0,
          vy: 0,
          vz: 0,
          yaw: this.yaw,
          pitch: this.pitch,
          crouching: false,
          sprinting: false,
          grounded: true,
          activeSlot: 1,
          heldKind: null,
          aiming: false,
          drivingCar: true,
          ridingSheep: false,
        });
      }
      this.emitState(true);
      return;
    }

    if (this.slot2Item.kind === 'drone') {
      this.activateLocalDrone();
      return;
    }

    if (
      this.slot2Item.kind === 'prop' &&
      this.randomProps?.throwHeld(this.scene, this.camera, this.controller, this.yaw, this.pitch, this.map ?? undefined)
    ) {
      this.slot2Item = null;
      this.activeSlot = 1;
      this.syncFirstPersonHands();
      this.calibratingGun = false;
      this.emitState(true);
    }
  }

  private triggerFakeGrenadeTrap(fake: FakeGrenadeProp): void {
    if (!this.map) return;
    const idx = this.fakeGrenades.indexOf(fake);
    const origin = fake.triggerTrap();
    this.splats.spawnVariantExplosion('classic', origin, this.map, this.randomProps, false);
    this.sound.playBombExplosion();
    this.cameraShake = Math.max(this.cameraShake, 0.22);
    this.damageFlash = 1.0;
    this.recordLocalReplayAction('bomb_explode', origin, new THREE.Vector3(0, 1, 0));
    if (this.mpState.roomCode) {
      if (idx >= 0) {
        this.multiplayer.sendItemEvent({
          event: 'consume',
          itemKey: `fake_${idx}`,
        });
      }
      this.multiplayer.sendAction('bomb_explode', [origin.x, origin.y, origin.z], [0, 1, 0]);
    }
    const maxPain = this.getPlayerMaxPain();
    const trapDamage = Math.max(1, Math.round(maxPain * 0.5));
    if (this.mpState.roomCode) {
      this.multiplayer.sendSelfDamage(trapDamage, 'fakegrenade');
    } else {
      this.playerPain = Math.min(maxPain, this.playerPain + trapDamage);
      if (this.playerPain >= maxPain) {
        this.eliminatedTimer = 1.8;
        this.dismountLocalSheep(false);
        this.clearInputs();
        this.sound.stopMovement();
      }
    }
    this.emitState(true);
  }

  private activateLocalDrone(): void {
    if (!this.drone || this.isDrivingDrone() || this.isDrivingMiniCar()) return;
    this.dismountLocalSheep(true);
    this.controller.noclip = false;
    this.controller.crouching = false;
    this.controller.vx = 0;
    this.controller.vy = 0;
    this.controller.vz = 0;
    this.sound.stopMovement();
    this.calibratingGun = false;
    this.calibratingCharacter = false;
    this.calibratingSheep = false;
    this.slot2Item = null;
    this.activeSlot = 1;
    this.drone.activatePilot(
      this.scene,
      this.controller.x,
      this.controller.y,
      this.controller.z,
      this.yaw,
      this.pitch,
    );
    this.syncFirstPersonHands(true);
    this.lastDroneSyncTime = performance.now();
    this.sound.playDroneActivate();
    if (this.mpState.roomCode) {
      this.multiplayer.sendDroneEvent({
        event: 'start',
        x: this.drone.x,
        y: this.drone.y,
        z: this.drone.z,
        yaw: this.drone.yaw,
      });
      this.multiplayer.sendLocalState({
        skin: this.playerSkin,
        x: this.controller.x,
        y: this.controller.y,
        z: this.controller.z,
        vx: 0,
        vy: 0,
        vz: 0,
        yaw: this.yaw,
        pitch: this.pitch,
        crouching: false,
        sprinting: false,
        grounded: true,
        activeSlot: 1,
        heldKind: null,
        aiming: false,
        drivingCar: false,
        drivingDrone: true,
        ridingSheep: false,
      });
    }
    this.emitState(true);
  }

  private detonateLocalDrone(): void {
    if (!this.isDrivingDrone() || !this.drone) return;
    this.sound.updateDroneFlightAudio(false, 0);
    const pos = this.drone.detonate();
    this.handleDroneExplosion(pos, false);
    this.activeSlot = 1;
    this.syncFirstPersonHands();
    if (this.mpState.roomCode) {
      this.multiplayer.sendLocalState({
        skin: this.playerSkin,
        x: this.controller.x,
        y: this.controller.y,
        z: this.controller.z,
        vx: 0,
        vy: 0,
        vz: 0,
        yaw: this.yaw,
        pitch: this.pitch,
        crouching: this.controller.crouching,
        sprinting: false,
        grounded: this.controller.grounded,
        activeSlot: this.activeSlot,
        heldKind: this.getHeldKindForNet(),
        aiming: false,
        drivingCar: false,
        drivingDrone: false,
        ridingSheep: this.controller.ridingSheep,
      });
    }
    this.emitState(true);
  }

  private handleDroneExplosion(origin: THREE.Vector3, fromRemote: boolean): void {
    if (!this.map) return;

    this.carExplosions.spawnExplosion(origin);
    this.splats.spawnAshExplosion(origin, this.map, this.randomProps);
    this.sound.playBombExplosion();

    if (!fromRemote) {
      this.recordLocalReplayAction('drone_explode', origin, new THREE.Vector3(0, 1, 0));
      if (this.mpState.roomCode) {
        this.multiplayer.sendDroneEvent({
          event: 'detonate',
          x: origin.x,
          y: origin.y,
          z: origin.z,
          yaw: this.yaw,
        });
        this.multiplayer.sendAction('drone_explode', [origin.x, origin.y, origin.z], [0, 1, 0]);
      }
    }

    if (this.activeReplay || (this.mpState.roomCode && this.mpState.match.roundPhase !== 'playing')) {
      this.emitState(true);
      return;
    }

    const blastRadius = 6.8;
    const tmpDir = new THREE.Vector3();

    if (!fromRemote) {
      if (this.randomProps) {
        for (const p of this.randomProps.props) {
          if (p.state !== 'ground') continue;
          tmpDir.set(p.x - origin.x, p.y - origin.y + 0.25, p.z - origin.z);
          const dist = tmpDir.length();
          if (dist < blastRadius && dist > 1e-4) {
            tmpDir.divideScalar(dist);
            p.applyProjectileImpact(tmpDir, (1 - dist / blastRadius) * 14.0);
          }
        }
      }
      for (const w of this.weapons) {
        if (w.state !== 'ground') continue;
        tmpDir.set(w.x - origin.x, w.y - origin.y + 0.25, w.z - origin.z);
        const dist = tmpDir.length();
        if (dist < blastRadius && dist > 1e-4) {
          tmpDir.divideScalar(dist);
          w.applyBlastImpulse(tmpDir, (1 - dist / blastRadius) * 11.0);
        }
      }
      for (const b of this.bombs) {
        if (b.state !== 'ground') continue;
        tmpDir.set(b.x - origin.x, b.y - origin.y + 0.25, b.z - origin.z);
        const dist = tmpDir.length();
        if (dist < blastRadius && dist > 1e-4) {
          tmpDir.divideScalar(dist);
          b.applyProjectileImpact(tmpDir, (1 - dist / blastRadius) * 12.0);
        }
      }
      if (this.knife && this.knife.state === 'ground') {
        tmpDir.set(this.knife.x - origin.x, this.knife.y - origin.y + 0.25, this.knife.z - origin.z);
        const dist = tmpDir.length();
        if (dist < blastRadius && dist > 1e-4) {
          tmpDir.divideScalar(dist);
          this.knife.applyBlastImpulse(tmpDir, (1 - dist / blastRadius) * 11.0);
        }
      }

      if (this.remotePlayers && this.mpState.roomCode) {
        const losOrigin = origin.clone();
        const maxPain = this.getPlayerMaxPain();
        for (const rp of this.remotePlayers.getRemoteSnapshots()) {
          if (rp.eliminated || rp.drivingCar || rp.drivingDrone || this.isFriendlyTarget(rp.id)) continue;
          const rpCenter = new THREE.Vector3(rp.x, rp.y + 0.9, rp.z);
          const distToRemote = rpCenter.distanceTo(origin);
          if (distToRemote >= blastRadius) continue;

          const losDir = rpCenter.clone().sub(losOrigin);
          const losLen = losDir.length();
          let occ = 1.0;
          if (losLen > 0.2) {
            losDir.divideScalar(losLen);
            const wallHit = this.map.bvh.raycastFirst(
              new THREE.Ray(losOrigin, losDir),
              THREE.DoubleSide,
            );
            if (wallHit && wallHit.distance < losLen - 0.25 && distToRemote > 1.4) {
              occ = 0.45;
            }
          }
          const falloff = Math.max(0, 1 - distToRemote / blastRadius);
          const maxDroneDmg = Math.max(95, Math.round(maxPain * 0.5));
          const dmg = Math.max(16, Math.round(maxDroneDmg * Math.pow(falloff, 1.15) * occ));
          this.remotePlayers.spawnImpactBurst(rpCenter, false);
          this.multiplayer.sendHit(rp.id, dmg, false, 'drone');
        }
      }

      this.cameraShake = Math.max(this.cameraShake, 0.12);
    } else {
      const dist = Math.hypot(
        this.controller.x - origin.x,
        this.controller.y - origin.y,
        this.controller.z - origin.z,
      );
      if (dist < blastRadius * 1.4) {
        this.cameraShake = Math.max(this.cameraShake, Math.max(0, 1 - dist / (blastRadius * 1.4)) * 0.15);
      }
    }

    this.emitState(true);
  }

  private isPlayerSpaceClear(px: number, py: number, pz: number, capsuleHeight: number): boolean {
    if (!this.map) return true;
    const margin = FirstPersonController.RADIUS + 0.08;
    if (
      px < this.map.bounds.min.x + margin ||
      px > this.map.bounds.max.x - margin ||
      pz < this.map.bounds.min.z + margin ||
      pz > this.map.bounds.max.z - margin
    ) {
      return false;
    }
    const checkR = 0.25;
    const seg = new THREE.Line3(
      new THREE.Vector3(px, py + 0.34, pz),
      new THREE.Vector3(px, py + capsuleHeight - 0.14, pz),
    );
    const box = new THREE.Box3();
    box.expandByPoint(seg.start);
    box.expandByPoint(seg.end);
    box.expandByScalar(checkR + 0.08);
    const triPt = new THREE.Vector3();
    const segPt = new THREE.Vector3();
    let blocked = false;
    this.map.bvh.shapecast({
      intersectsBounds: (b) => box.intersectsBox(b),
      intersectsTriangle: (tri) => {
        if (tri.closestPointToSegment(seg, triPt, segPt) < checkR) {
          blocked = true;
          return true;
        }
        return false;
      },
    });
    return !blocked;
  }

  private placeDriverSafelyAtCarOrigin(origin: THREE.Vector3): void {
    const floorBase = origin.y - MiniCarProp.COLLIDER_RADIUS;
    this.controller.vx = 0;
    this.controller.vy = 0;
    this.controller.vz = 0;
    this.controller.noclip = false;
    this.controller.grounded = true;

    if (this.isPlayerSpaceClear(origin.x, floorBase, origin.z, FirstPersonController.STAND_HEIGHT)) {
      this.controller.x = origin.x;
      this.controller.y = floorBase;
      this.controller.z = origin.z;
      this.controller.crouching = false;
      this.currentEyeHeight = this.controller.getTargetEyeHeight();
      return;
    }

    if (this.isPlayerSpaceClear(origin.x, floorBase, origin.z, FirstPersonController.CROUCH_HEIGHT)) {
      this.controller.x = origin.x;
      this.controller.y = floorBase;
      this.controller.z = origin.z;
      this.controller.crouching = true;
      this.currentEyeHeight = this.controller.getTargetEyeHeight();
      return;
    }

    if (this.map) {
      const radii = [0.45, 0.85, 1.35];
      const downRay = new THREE.Ray(new THREE.Vector3(), new THREE.Vector3(0, -1, 0));
      for (const r of radii) {
        for (let i = 0; i < 8; i++) {
          const ang = (i / 8) * Math.PI * 2;
          const cx = origin.x + Math.cos(ang) * r;
          const cz = origin.z + Math.sin(ang) * r;
          downRay.origin.set(cx, floorBase + 0.9, cz);
          const hit = this.map.bvh.raycastFirst(downRay, THREE.DoubleSide);
          const fy = hit && Math.abs(hit.point.y - floorBase) < 1.2 ? hit.point.y : floorBase;
          if (this.isPlayerSpaceClear(cx, fy, cz, FirstPersonController.STAND_HEIGHT)) {
            this.controller.x = cx;
            this.controller.y = fy;
            this.controller.z = cz;
            this.controller.crouching = false;
            this.currentEyeHeight = this.controller.getTargetEyeHeight();
            return;
          }
          if (this.isPlayerSpaceClear(cx, fy, cz, FirstPersonController.CROUCH_HEIGHT)) {
            this.controller.x = cx;
            this.controller.y = fy;
            this.controller.z = cz;
            this.controller.crouching = true;
            this.currentEyeHeight = this.controller.getTargetEyeHeight();
            return;
          }
        }
      }
    }

    this.controller.x = origin.x;
    this.controller.y = floorBase;
    this.controller.z = origin.z;
    this.controller.crouching = true;
    this.currentEyeHeight = this.controller.getTargetEyeHeight();
  }

  private handleCarExplosion(
    origin: THREE.Vector3,
    _driverId: string | null,
    fromRemote: boolean,
  ): void {
    if (!this.map) return;

    this.sound.updateCarMotorAudio(false, 0);
    if (this.miniCar && this.miniCar.state !== 'hidden') {
      this.miniCar.hideToCooldown(22, 38);
    }

    this.carExplosions.spawnExplosion(origin);
    this.splats.spawnAshExplosion(origin, this.map, this.randomProps);
    this.sound.playBombExplosion();
    this.sound.playCarMechanicalExplosion();

    if (!fromRemote) {
      this.placeDriverSafelyAtCarOrigin(origin);
      this.activeSlot = 1;
      if (this.knife?.isOwned()) {
        this.knife.equip(this.camera);
      }
      this.setFirstPersonHandVisible(true);
      this.recordLocalReplayAction('car_explode', origin, new THREE.Vector3(0, 1, 0));
      this.multiplayer.sendCarEvent({
        event: 'explode',
        x: origin.x,
        y: origin.y,
        z: origin.z,
        yaw: this.yaw,
        speed: 0,
        fuseRemaining: 0,
      });
    }

    if (this.activeReplay || (this.mpState.roomCode && this.mpState.match.roundPhase !== 'playing')) {
      this.emitState(true);
      return;
    }

    const blastRadius = 7.2;
    const tmpDir = new THREE.Vector3();

    if (!fromRemote) {
      if (this.randomProps) {
        for (const p of this.randomProps.props) {
          if (p.state !== 'ground') continue;
          tmpDir.set(p.x - origin.x, p.y - origin.y + 0.25, p.z - origin.z);
          const dist = tmpDir.length();
          if (dist < blastRadius && dist > 1e-4) {
            tmpDir.divideScalar(dist);
            p.applyProjectileImpact(tmpDir, (1 - dist / blastRadius) * 14.5);
          }
        }
      }
      for (const w of this.weapons) {
        if (w.state !== 'ground') continue;
        tmpDir.set(w.x - origin.x, w.y - origin.y + 0.25, w.z - origin.z);
        const dist = tmpDir.length();
        if (dist < blastRadius && dist > 1e-4) {
          tmpDir.divideScalar(dist);
          w.applyBlastImpulse(tmpDir, (1 - dist / blastRadius) * 11.0);
        }
      }
      for (const b of this.bombs) {
        if (b.state !== 'ground') continue;
        tmpDir.set(b.x - origin.x, b.y - origin.y + 0.25, b.z - origin.z);
        const dist = tmpDir.length();
        if (dist < blastRadius && dist > 1e-4) {
          tmpDir.divideScalar(dist);
          b.applyProjectileImpact(tmpDir, (1 - dist / blastRadius) * 12.5);
        }
      }
      if (this.knife && this.knife.state === 'ground') {
        tmpDir.set(this.knife.x - origin.x, this.knife.y - origin.y + 0.25, this.knife.z - origin.z);
        const dist = tmpDir.length();
        if (dist < blastRadius && dist > 1e-4) {
          tmpDir.divideScalar(dist);
          this.knife.applyBlastImpulse(tmpDir, (1 - dist / blastRadius) * 11.0);
        }
      }

      // Splash damage on all nearby players (except anyone hidden inside a mini car or drone)
      if (this.remotePlayers && this.mpState.roomCode) {
        const losOrigin = origin.clone();
        losOrigin.y += 0.14;
        for (const rp of this.remotePlayers.getRemoteSnapshots()) {
          if (rp.eliminated || rp.drivingCar || rp.drivingDrone || this.isFriendlyTarget(rp.id)) continue;
          const rpCenter = new THREE.Vector3(rp.x, rp.y + 0.9, rp.z);
          const distToRemote = rpCenter.distanceTo(origin);
          if (distToRemote >= blastRadius) continue;

          const losDir = rpCenter.clone().sub(losOrigin);
          const losLen = losDir.length();
          let occ = 1.0;
          if (losLen > 0.2) {
            losDir.divideScalar(losLen);
            const wallHit = this.map.bvh.raycastFirst(
              new THREE.Ray(losOrigin, losDir),
              THREE.DoubleSide,
            );
            if (wallHit && wallHit.distance < losLen - 0.25 && distToRemote > 1.4) {
              occ = 0.48;
            }
          }
          const falloff = Math.max(0, 1 - distToRemote / blastRadius);
          const dmg = Math.max(18, Math.round(185 * Math.pow(falloff, 1.15) * occ));
          this.remotePlayers.spawnImpactBurst(rpCenter, false);
          this.multiplayer.sendHit(rp.id, dmg, false, 'minicar');
        }
      }

      // Driver inside the kamikaze car takes ONLY 1 damage
      this.cameraShake = Math.max(this.cameraShake, 0.14);
      this.damageFlash = Math.max(this.damageFlash, 0.38);
      if (this.mpState.roomCode) {
        this.multiplayer.sendSelfDamage(1, 'minicar');
      } else {
        const maxPain = this.getPlayerMaxPain();
        this.playerPain = Math.min(maxPain, this.playerPain + 1);
        if (this.playerPain >= maxPain) {
          this.eliminatedTimer = 1.8;
          this.dismountLocalSheep(false);
          this.clearInputs();
          this.sound.stopMovement();
        }
      }
    } else {
      const dist = Math.hypot(
        this.controller.x - origin.x,
        this.controller.y - origin.y,
        this.controller.z - origin.z,
      );
      if (dist < blastRadius * 1.45) {
        const shakePower = Math.max(0, 1 - dist / (blastRadius * 1.45)) * 0.15;
        this.cameraShake = Math.max(this.cameraShake, shakePower);
      }
    }

    this.emitState(true);
  }

  private handleBombExplosion(
    origin: THREE.Vector3,
    explodedBomb?: BombProp,
    fromRemote = false,
    remoteVariantId?: BombVariantId,
  ): void {
    if (!this.map) return;

    const variantId: BombVariantId = remoteVariantId ?? explodedBomb?.variantId ?? 'classic';
    const def = getBombVariant(variantId);

    if (
      !fromRemote &&
      this.slot2Item?.kind === 'bomb' &&
      (!explodedBomb || this.slot2Item.bomb === explodedBomb)
    ) {
      this.slot2Item = null;
      this.calibratingGun = false;
      if (this.isKamikazeMode()) {
        if (this.bombInventory.length > 0) {
          this.bombInventory.splice(this.activeBombIndex, 1);
          if (this.activeBombIndex >= this.bombInventory.length) {
            this.activeBombIndex = Math.max(0, this.bombInventory.length - 1);
          }
        }
        if (this.bombInventory.length > 0) {
          this.equipActiveKamikazeBomb(false);
        } else if (this.kamikazeNerf) {
          this.switchToSlot(1);
        } else {
          this.activeSlot = 2;
        }
      } else if (this.activeSlot === 2) {
        this.activeSlot = 1;
        if (this.knife?.isOwned()) this.knife.equip(this.camera);
      }
    }

    if (!fromRemote) {
      const actionName = variantId === 'classic' ? 'bomb_explode' : `bomb_explode:${variantId}`;
      this.recordLocalReplayAction(actionName, origin, new THREE.Vector3(0, 1, 0));
      this.multiplayer.sendAction(actionName, [origin.x, origin.y, origin.z], [0, 1, 0]);
    }

    this.splats.spawnVariantExplosion(variantId, origin, this.map, this.randomProps, fromRemote);
    if (variantId === 'classic' || variantId === 'mega' || variantId === 'sticky') {
      const effectiveGrenadeTier =
        this.settings.graphicsQuality === 'low' ? 'low' : this.settings.grenadeQuality;
      const burstCount =
        effectiveGrenadeTier === 'low' ? 8 : effectiveGrenadeTier === 'medium' ? 14 : 20;
      this.toothpicks?.spawnExplosionBurst(origin, burstCount, fromRemote);
    }
    this.enforceImpactLimit();
    this.sound.playBombVariantExplosion(variantId, this.isKamikazeMode());

    // During replay or intermission, only show visuals/audio without real damage or knockback
    if (this.activeReplay || (this.mpState.roomCode && this.mpState.match.roundPhase !== 'playing')) {
      this.emitState(true);
      return;
    }

    // Cluster bomb scatters 4 secondary mini-bombs outward
    if (variantId === 'cluster' && !fromRemote) {
      for (let i = 0; i < 4; i++) {
        const sub = BombProp.createDynamicSync(this.isSoftwareGl, 'classic', true);
        if (!sub) continue;
        const ang = (i / 4) * Math.PI * 2 + Math.random() * 0.45;
        const launchOrigin = origin.clone().add(new THREE.Vector3(0, 0.25, 0));
        sub.launchFromWorld(
          this.scene,
          launchOrigin,
          Math.cos(ang) * (5.2 + Math.random() * 2.5),
          4.8 + Math.random() * 2.2,
          Math.sin(ang) * (5.2 + Math.random() * 2.5),
          0.75 + i * 0.12,
        );
        this.thrownKamikazeBombs.push(sub);
      }
    }

    // Blast impulse on nearby loose props, ground weapons & other grenades
    const blastRadius = this.isKamikazeMode() || variantId !== 'classic' ? def.radius : 6.8;
    const impulseMult = variantId === 'vortex' ? -1 : 1;
    const impulseScale = def.impulse / 11.5;
    const tmpDir = new THREE.Vector3();
    if (this.randomProps) {
      for (const p of this.randomProps.props) {
        if (p.state !== 'ground') continue;
        tmpDir.set(p.x - origin.x, p.y - origin.y + 0.25, p.z - origin.z);
        const dist = tmpDir.length();
        if (dist < blastRadius && dist > 1e-4) {
          tmpDir.divideScalar(dist).multiplyScalar(impulseMult);
          const strength = (1 - dist / blastRadius) * 13.5 * impulseScale;
          p.applyProjectileImpact(tmpDir, strength);
        }
      }
    }
    for (const w of this.weapons) {
      if (w.state !== 'ground') continue;
      tmpDir.set(w.x - origin.x, w.y - origin.y + 0.25, w.z - origin.z);
      const dist = tmpDir.length();
      if (dist < blastRadius && dist > 1e-4) {
        tmpDir.divideScalar(dist).multiplyScalar(impulseMult);
        w.applyBlastImpulse(tmpDir, (1 - dist / blastRadius) * 10.5 * impulseScale);
      }
    }
    for (const b of this.bombs) {
      if (b === explodedBomb || b.state !== 'ground') continue;
      tmpDir.set(b.x - origin.x, b.y - origin.y + 0.25, b.z - origin.z);
      const dist = tmpDir.length();
      if (dist < blastRadius && dist > 1e-4) {
        tmpDir.divideScalar(dist).multiplyScalar(impulseMult);
        b.applyProjectileImpact(tmpDir, (1 - dist / blastRadius) * 12.0 * impulseScale);
      }
    }
    if (this.knife && this.knife.state === 'ground') {
      tmpDir.set(this.knife.x - origin.x, this.knife.y - origin.y + 0.25, this.knife.z - origin.z);
      const dist = tmpDir.length();
      if (dist < blastRadius && dist > 1e-4) {
        tmpDir.divideScalar(dist).multiplyScalar(impulseMult);
        this.knife.applyBlastImpulse(tmpDir, (1 - dist / blastRadius) * 10.5 * impulseScale);
      }
    }

    if (variantId === 'slime' || variantId === 'cryo') {
      this.remotePlayers?.markBombStatusEffect(variantId, origin, blastRadius);
    }

    // Report splash damage against remote players (authoritative thrower check)
    const maxPain = this.getPlayerMaxPain();
    const weaponKindTag = variantId === 'classic' ? 'bomb' : `bomb:${variantId}`;
    if (!fromRemote && def.damage > 0 && this.remotePlayers && this.mpState.roomCode) {
      const losOrigin = origin.clone();
      losOrigin.y += 0.12;
      for (const rp of this.remotePlayers.getRemoteSnapshots()) {
        if (rp.eliminated || rp.drivingCar || rp.drivingDrone || this.isFriendlyTarget(rp.id)) continue;
        const rpCenter = new THREE.Vector3(rp.x, rp.y + 0.9, rp.z);
        const toRemote = rpCenter.clone().sub(origin);
        const distToRemote = toRemote.length();
        if (distToRemote >= blastRadius) continue;

        const losDir = rpCenter.clone().sub(losOrigin);
        const losLen = losDir.length();
        let occ = 1.0;
        if (losLen > 0.2) {
          losDir.divideScalar(losLen);
          const wallHit = this.map.bvh.raycastFirst(
            new THREE.Ray(losOrigin, losDir),
            THREE.DoubleSide,
          );
          if (wallHit && wallHit.distance < losLen - 0.25 && distToRemote > 1.4) {
            occ = 0.42;
          }
        }
        const falloff = Math.max(0, 1 - distToRemote / blastRadius);
        const lethalClose = Math.max(200, maxPain);
        const dmg =
          !this.isKamikazeMode() && variantId === 'classic'
            ? distToRemote <= 1.35 && occ > 0.8
              ? lethalClose
              : Math.max(12, Math.round(195 * Math.pow(falloff, 1.3) * occ))
            : Math.max(
                4,
                Math.round(def.damage * (0.45 + 1.15 * falloff) * occ * (maxPain / 100)),
              );
        this.remotePlayers.spawnImpactBurst(rpCenter, false);
        this.multiplayer.sendHit(rp.id, dmg, false, weaponKindTag);
      }
    }

    // Status effects, camera shake & knockback on local player (immune while inside mini car or drone or spectating!)
    if (!this.isDrivingMiniCar() && !this.isDrivingDrone() && this.eliminatedTimer === 0 && !this.isSpectating()) {
      const playerCenter = new THREE.Vector3(
        this.controller.x,
        this.controller.y + 0.9,
        this.controller.z,
      );
      const toPlayer = playerCenter.clone().sub(origin);
      const distToPlayer = toPlayer.length();
      if (distToPlayer < blastRadius * 1.45) {
        const shakeBase = variantId === 'seismic' ? 0.34 : variantId === 'mega' ? 0.24 : 0.14;
        const shakePower = Math.max(0, 1 - distToPlayer / (blastRadius * 1.45)) * shakeBase;
        this.cameraShake = Math.max(this.cameraShake, shakePower);
      }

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

        // Apply variant status effects
        switch (variantId) {
          case 'speed':
            this.speedEffectTimer = Math.max(this.speedEffectTimer, 6.0);
            break;
          case 'slime':
            this.slimeEffectTimer = Math.max(this.slimeEffectTimer, 2.4);
            break;
          case 'cryo':
            this.cryoEffectTimer = Math.max(this.cryoEffectTimer, 2.8);
            break;
          case 'electric':
            this.electricEffectTimer = Math.max(this.electricEffectTimer, 2.6);
            break;
          case 'fire':
            this.fireEffectTimer = Math.max(this.fireEffectTimer, 2.2);
            break;
          case 'toxic':
            this.toxicEffectTimer = Math.max(this.toxicEffectTimer, 2.6);
            break;
          case 'flash':
            this.flashEffectTimer = Math.max(
              this.flashEffectTimer,
              2.5 * (0.45 + 0.55 * falloff) * occlusionFactor,
            );
            break;
          case 'chaos':
            this.chaosEffectTimer = Math.max(this.chaosEffectTimer, 3.5);
            break;
          case 'heal': {
            this.healEffectTimer = Math.max(this.healEffectTimer, 3.0);
            const healAmount = Math.max(20, Math.round(maxPain * 0.26));
            if (this.mpState.roomCode) {
              if (!fromRemote) {
                this.multiplayer.sendSelfHeal(healAmount);
              }
            } else {
              this.playerPain = Math.max(0, this.playerPain - healAmount);
            }
            break;
          }
          default:
            break;
        }

        if (distToPlayer > 1e-4) {
          toPlayer.divideScalar(distToPlayer);
        } else {
          toPlayer.set(0, 1, 0);
        }

        if (variantId === 'bounce') {
          this.controller.vx += toPlayer.x * 4.5 * falloff;
          this.controller.vz += toPlayer.z * 4.5 * falloff;
          this.controller.vy = Math.max(this.controller.vy, 11.5 + 9.5 * falloff);
          this.controller.grounded = false;
        } else if (variantId === 'repulse') {
          const push = (11.0 + 18.0 * falloff) * occlusionFactor;
          this.controller.applyImpulse(
            toPlayer.x * push,
            Math.max(4.5, 6.2 * falloff),
            toPlayer.z * push,
          );
          this.controller.triggerMicroStun(0.25);
        } else if (variantId === 'seismic') {
          const knock = (6.5 + 10.5 * falloff) * occlusionFactor;
          this.controller.applyImpulse(
            toPlayer.x * knock,
            Math.max(5.5, 8.2 * falloff),
            toPlayer.z * knock,
          );
          this.controller.triggerMicroStun(0.45);
        } else if (variantId === 'vortex') {
          const yank = (5.0 + 7.5 * falloff) * occlusionFactor;
          this.controller.applyImpulse(-toPlayer.x * yank, 2.5, -toPlayer.z * yank);
        } else if (def.impulse > 2.5) {
          const knock = (3.6 + def.impulse * 0.8 * falloff) * occlusionFactor;
          this.controller.vx += toPlayer.x * knock;
          this.controller.vz += toPlayer.z * knock;
          this.controller.vy = Math.max(
            this.controller.vy,
            (2.0 + Math.min(5.5, def.impulse * 0.36) * falloff) * occlusionFactor,
          );
          this.controller.grounded = false;
          if (def.damage >= 18) {
            this.controller.triggerMicroStun(0.32);
          }
        }

        if (def.damage > 0 && def.selfDamageFactor > 0) {
          const lethalClose = Math.max(200, maxPain);
          const rawDmg =
            !this.isKamikazeMode() && variantId === 'classic'
              ? distToPlayer <= 1.35 && occlusionFactor > 0.8
                ? lethalClose
                : Math.max(12, Math.round(195 * Math.pow(falloff, 1.3) * occlusionFactor))
              : Math.max(
                  4,
                  Math.round(
                    def.damage *
                      def.selfDamageFactor *
                      (0.45 + 1.15 * falloff) *
                      occlusionFactor *
                      (maxPain / 100),
                  ),
                );
          this.damageFlash = Math.max(this.damageFlash, 0.85);

          if (this.mpState.roomCode) {
            if (!fromRemote) {
              this.multiplayer.sendSelfDamage(rawDmg, weaponKindTag);
            }
          } else {
            this.playerPain = Math.min(maxPain, this.playerPain + rawDmg);
            if (this.playerPain >= maxPain) {
              this.eliminatedTimer = 1.8;
              this.dismountLocalSheep(false);
              this.clearInputs();
              this.sound.stopMovement();
            }
          }
        }
      }
    }

    this.emitState(true);
  }

  private onCanvasMouseDown = (e: MouseEvent): void => {
    if (this.phase !== 'playing') return;
    if (this.mpState.roomCode && this.mpState.match.roundPhase !== 'playing') {
      if (this.mpState.match.roundPhase === 'countdown' && e.button === 0 && !this.pointerLocked) {
        this.requestPointerLock();
      }
      return;
    }
    this.sound.unlock();

    if (this.isSpectating()) {
      if (e.button === 0 && !this.pointerLocked) {
        this.isDraggingLook = true;
        this.pointerDownOnCanvas = true;
        this.pointerDownX = e.clientX;
        this.pointerDownY = e.clientY;
        this.lastPointerX = e.clientX;
        this.lastPointerY = e.clientY;
        this.requestPointerLock();
      }
      return;
    }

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
      } else if (
        !this.calibratingGun &&
        this.eliminatedTimer === 0 &&
        !this.isDrivingMiniCar() &&
        !this.isDrivingDrone() &&
        this.activeSlot === 2 &&
        this.slot2Item?.kind === 'bomb'
      ) {
        const b = this.slot2Item.bomb;
        if (!b.armed) {
          const fuseSec = this.isKamikazeMode() ? getBombVariant(b.variantId).fuseSec : undefined;
          if (b.arm(fuseSec)) {
            this.sound.playBombArm();
          }
        }
        if (b.armed) {
          this.throwHeldBomb(b);
        }
      }
      return;
    }

    if (this.calibratingCharacter || this.calibratingSheep) {
      if (e.button === 0) {
        this.isOrbitingCharacter = true;
        this.lastPointerX = e.clientX;
        this.lastPointerY = e.clientY;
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
    if (
      this.mpState.roomCode &&
      this.mpState.match.roundPhase !== 'playing' &&
      this.mpState.match.roundPhase !== 'countdown'
    ) {
      return;
    }

    if (this.calibratingCharacter || this.calibratingSheep) {
      if (this.isOrbitingCharacter) {
        const dx = e.clientX - this.lastPointerX;
        const dy = e.clientY - this.lastPointerY;
        this.lastPointerX = e.clientX;
        this.lastPointerY = e.clientY;
        this.previewOrbitYaw -= dx * 0.008;
        this.previewOrbitPitch = THREE.MathUtils.clamp(
          this.previewOrbitPitch + dy * 0.008,
          -1.05,
          1.05,
        );
      }
      return;
    }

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
      !this.calibratingCharacter &&
      !this.calibratingSheep &&
      this.phase === 'playing' &&
      e.button === 0
    ) {
      const moved = Math.hypot(e.clientX - this.pointerDownX, e.clientY - this.pointerDownY);
      if (moved < 6) {
        this.performPrimaryHandAction();
      }
    }
    this.isDraggingLook = false;
    this.isOrbitingCharacter = false;
    this.pointerDownOnCanvas = false;
  };

  private onCanvasWheel = (e: WheelEvent): void => {
    if (this.phase !== 'playing') return;
    if (this.calibratingCharacter || this.calibratingSheep) {
      e.preventDefault();
      this.previewOrbitDist = THREE.MathUtils.clamp(
        this.previewOrbitDist + e.deltaY * 0.0022,
        1.35,
        5.5,
      );
      return;
    }
    if (this.isKamikazeMode() && !this.calibratingGun && this.eliminatedTimer === 0 && !this.isSpectating()) {
      e.preventDefault();
      this.cycleKamikazeBomb(e.deltaY > 0 ? 1 : -1);
    }
  };

  private onResize = (): void => {
    if (this.disposed) return;
    const width = this.container.clientWidth || window.innerWidth;
    const height = Math.max(1, this.container.clientHeight || window.innerHeight);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
    this.renderer.setPixelRatio(this.getTargetPixelRatio());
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
    this.renderer.domElement.addEventListener('wheel', this.onCanvasWheel, { passive: false });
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
    this.renderer.domElement.removeEventListener('wheel', this.onCanvasWheel);
    this.container.removeEventListener('contextmenu', this.onContextMenu);
  }

  private isMoveActionHeld(
    action: 'forward' | 'backward' | 'left' | 'right' | 'jump' | 'sprint' | 'crouch',
    defaultCode: string,
    azertyFallback?: string,
    arrowFallback?: string,
  ): boolean {
    const bound = this.keyBindings[action].code;
    if (this.heldCodes.has(bound)) return true;
    if (bound === 'ShiftLeft' && (this.shiftDown || this.heldCodes.has('ShiftRight'))) return true;
    if (bound === 'ControlLeft' && (this.ctrlDown || this.heldCodes.has('ControlRight'))) return true;
    if (bound === defaultCode) {
      if (azertyFallback && this.heldKeys.has(azertyFallback)) return true;
      if (arrowFallback && this.heldCodes.has(arrowFallback)) return true;
    }
    return false;
  }

  private readMovementAxes(): {
    forward: number;
    right: number;
    vertical: number;
    sprint: boolean;
    crouch: boolean;
    jumpHeld: boolean;
  } {
    if (this.phase !== 'playing' || this.chatOpen || this.eliminatedTimer > 0) {
      return {
        forward: 0,
        right: 0,
        vertical: 0,
        sprint: false,
        crouch: false,
        jumpHeld: false,
      };
    }
    const fwd = this.isMoveActionHeld('forward', 'KeyW', 'z', 'ArrowUp');
    const back = this.isMoveActionHeld('backward', 'KeyS', 's', 'ArrowDown');
    const left = this.isMoveActionHeld('left', 'KeyA', 'q', 'ArrowLeft');
    const right = this.isMoveActionHeld('right', 'KeyD', 'd', 'ArrowRight');

    const up = this.isMoveActionHeld('jump', 'Space');
    const crouch = this.isMoveActionHeld('crouch', 'ControlLeft');
    const sprint = this.isMoveActionHeld('sprint', 'ShiftLeft');

    return {
      forward: (fwd ? 1 : 0) - (back ? 1 : 0),
      right: (right ? 1 : 0) - (left ? 1 : 0),
      vertical: (up ? 1 : 0) - (crouch ? 1 : 0),
      sprint,
      crouch,
      jumpHeld: up,
    };
  }

  private stepSpectatorFlight(
    dt: number,
    axes: { forward: number; right: number; vertical: number; sprint: boolean },
  ): void {
    const moveSpeed = axes.sprint ? 12.5 : 8.5;
    const sinY = Math.sin(this.yaw);
    const cosY = Math.cos(this.yaw);
    const dirX = -sinY * axes.forward + cosY * axes.right;
    const dirZ = -cosY * axes.forward - sinY * axes.right;
    const dirY = axes.vertical;
    const len = Math.hypot(dirX, dirY, dirZ);
    const velX = len > 1e-4 ? (dirX / len) * moveSpeed : 0;
    const velY = len > 1e-4 ? (dirY / len) * moveSpeed : 0;
    const velZ = len > 1e-4 ? (dirZ / len) * moveSpeed : 0;

    if (len > 1e-4 && this.map) {
      const subSteps = 3;
      const subDt = dt / subSteps;
      const r = 0.24;
      const checkBox = new THREE.Box3();
      const center = new THREE.Vector3();
      const triPt = new THREE.Vector3();
      for (let s = 0; s < subSteps; s++) {
        this.spectatorPos.x += velX * subDt;
        this.spectatorPos.y += velY * subDt;
        this.spectatorPos.z += velZ * subDt;
        for (let iter = 0; iter < 3; iter++) {
          center.copy(this.spectatorPos);
          checkBox.min.set(center.x - r - 0.05, center.y - r - 0.05, center.z - r - 0.05);
          checkBox.max.set(center.x + r + 0.05, center.y + r + 0.05, center.z + r + 0.05);
          this.map.bvh.shapecast({
            intersectsBounds: (b) => checkBox.intersectsBox(b),
            intersectsTriangle: (tri) => {
              tri.closestPointToPoint(center, triPt);
              const dx = center.x - triPt.x;
              const dy = center.y - triPt.y;
              const dz = center.z - triPt.z;
              const dSq = dx * dx + dy * dy + dz * dz;
              if (dSq > 1e-9 && dSq < r * r) {
                const d = Math.sqrt(dSq);
                const push = r - d;
                center.x += (dx / d) * push;
                center.y += (dy / d) * push;
                center.z += (dz / d) * push;
              }
              return false;
            },
          });
          this.spectatorPos.copy(center);
        }
        const bMin = this.map.bounds.min;
        const bMax = this.map.bounds.max;
        this.spectatorPos.x = THREE.MathUtils.clamp(this.spectatorPos.x, bMin.x + r, bMax.x - r);
        this.spectatorPos.y = THREE.MathUtils.clamp(this.spectatorPos.y, bMin.y + r, bMax.y + 4.5);
        this.spectatorPos.z = THREE.MathUtils.clamp(this.spectatorPos.z, bMin.z + r, bMax.z - r);
      }
    } else {
      this.spectatorPos.x += velX * dt;
      this.spectatorPos.y += velY * dt;
      this.spectatorPos.z += velZ * dt;
    }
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

    if (this.mpState.roomCode && this.mpState.match.roundPhase !== 'playing') {
      this.sound.stopMovement();
      this.sound.updateCarMotorAudio(false, 0);
      this.setFirstPersonHandVisible(false);
      this.slimeShellMesh.visible = false;
      if (this.localPreviewRig) {
        this.localPreviewRig.root.visible = false;
      }

      if (this.mpState.match.roundPhase === 'replay') {
        let droveReplay = false;
        if (this.activeReplay) {
          const sample = sampleReplayClip(this.activeReplay, performance.now());
          if (sample.killerPose) {
            const kp = sample.killerPose;
            const eyeH = kp.drivingCar
              ? 0.34
              : kp.crouching
                ? FirstPersonController.CROUCH_EYE_HEIGHT
                : FirstPersonController.STAND_EYE_HEIGHT;
            this.camera.position.set(kp.x, kp.y + eyeH, kp.z);
            this.camera.rotation.set(kp.pitch, kp.yaw, 0, 'YXZ');
            this.remotePlayers?.driveReplayFrame(sample.actors, this.activeReplay.killerId, dt);
            for (const act of sample.dueActions) {
              this.handleRemoteAction(act);
            }
            if (this.replayInfo) {
              this.replayInfo = {
                ...this.replayInfo,
                progress: sample.progress,
              };
            }
            droveReplay = true;
          }
        }
        // BUG-06 fallback: if replay clip or killerPose frame is unavailable (e.g. instant DiningRoom kill), follow live winner POV
        if (!droveReplay) {
          const killerId =
            this.replayInfo?.killerId ?? this.mpState.match.lastRoundSummary?.killerId ?? null;
          if (killerId && killerId === this.mpState.selfId) {
            const eyeH = this.controller.crouching
              ? FirstPersonController.CROUCH_EYE_HEIGHT
              : FirstPersonController.STAND_EYE_HEIGHT;
            this.camera.position.set(this.controller.x, this.controller.y + eyeH, this.controller.z);
            this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
          } else {
            const snaps = this.remotePlayers?.getRemoteSnapshots() ?? [];
            const targetSnap =
              (killerId ? snaps.find((s) => s.id === killerId) : null) ??
              snaps.find((s) => !s.eliminated) ??
              snaps[0] ??
              null;
            if (targetSnap) {
              const eyeH = targetSnap.drivingCar
                ? 0.34
                : targetSnap.crouching
                  ? FirstPersonController.CROUCH_EYE_HEIGHT
                  : FirstPersonController.STAND_EYE_HEIGHT;
              this.camera.position.set(targetSnap.x, targetSnap.y + eyeH, targetSnap.z);
              this.camera.rotation.set(targetSnap.pitch, targetSnap.yaw, 0, 'YXZ');
            }
          }
          this.remotePlayers?.update(dt);
        }
      } else {
        this.updateCameraTransform(dt, false);
        this.remotePlayers?.update(dt);
      }

      this.remoteDrones?.update(dt);
      this.carExplosions.update(dt, this.map);
      this.splats.update(dt, this.map, this.randomProps, this.bombs, null, () => {});
      this.toothpicks?.update(dt, this.map, this.randomProps, this.bombs, null, () => {});
      this.nerfDarts?.update(dt, this.map, this.randomProps, this.bombs, null, () => {});
      this.emitState(false);
      return;
    }

    if (this.phase === 'paused') {
      this.sound.stopMovement();
      this.sound.updateCarMotorAudio(false, 0);
      this.stepEvents.length = 0;
      if (!this.isDrivingMiniCar() && !this.isDrivingDrone()) {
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
      }
      this.updateCameraTransform(dt, false);
      this.slimeShellMesh.visible = false;
      if (this.localPreviewRig) {
        this.localPreviewRig.root.visible = false;
      }
      this.remotePlayers?.update(dt, (x, y, z) => {
        const h = this.splats.sampleHazardZones(x, y, z);
        return { inSlime: h.inSlime, inCryo: h.inCryo };
      });
      this.remoteDrones?.update(dt);
      for (const w of this.weapons) {
        w.update(dt, this.controller, this.map, this.controller.walkCycle, false);
        w.setCursorTargeted(false);
      }
      this.kamikazeNerf?.update(dt, this.controller, this.map, this.controller.walkCycle, false);
      this.kamikazeNerf?.setCursorTargeted(false);
      this.sheriffGun?.update(dt, this.controller, this.map, this.controller.walkCycle, false);
      this.sheriffGun?.setCursorTargeted(false);
      for (const fake of this.fakeGrenades) {
        fake.update(dt, this.scene);
        fake.setCursorTargeted(false);
      }
      if (this.drone) {
        const drEv = this.drone.update(dt, this.map, this.controller.walkCycle, false);
        this.drone.setCursorTargeted(false);
        if (drEv.expiredNow) {
          this.activeSlot = 1;
          this.syncFirstPersonHands();
        }
      }
      for (const b of this.bombs) {
        const prevState = b.state;
        const ev = b.update(
          dt,
          this.scene,
          this.camera,
          this.controller,
          this.map,
          this.controller.walkCycle,
          false,
        );
        b.setCursorTargeted(false);
        if (prevState === 'respawning' && b.state === 'ground' && this.isKamikazeMode()) {
          b.setVariant(pickRandomBombVariant(this.getKamikazeBombPool()), true);
        }
        if (ev.explodedAt) this.handleBombExplosion(ev.explodedAt, b);
      }
      for (let i = this.thrownKamikazeBombs.length - 1; i >= 0; i--) {
        const kb = this.thrownKamikazeBombs[i];
        const ev = kb.update(
          dt,
          this.scene,
          this.camera,
          this.controller,
          this.map,
          this.controller.walkCycle,
          false,
        );
        if (ev.explodedAt) this.handleBombExplosion(ev.explodedAt, kb);
        if (kb.state === 'spent') {
          kb.dispose();
          this.thrownKamikazeBombs.splice(i, 1);
        }
      }
      if (this.dart) {
        const dartEv = this.dart.update(
          dt,
          this.map,
          this.controller.walkCycle,
          false,
          this.randomProps,
          this.bombs,
          this.remotePlayers,
        );
        this.dart.setCursorTargeted(false);
        if (dartEv.hitRemotePlayer && !this.isFriendlyTarget(dartEv.hitRemotePlayer.playerId)) {
          const dmg = dartEv.hitRemotePlayer.isHeadshot
            ? Math.max(200, this.getPlayerMaxPain())
            : 100;
          this.multiplayer.sendHit(
            dartEv.hitRemotePlayer.playerId,
            dmg,
            dartEv.hitRemotePlayer.isHeadshot,
            'dart',
          );
        }
        if (dartEv.stuckNow) this.sound.playDartImpact();
      }
      if (this.miniCar) {
        const carEv = this.miniCar.update({
          dt,
          scene: this.scene,
          map: this.map,
          player: this.controller,
          walkCycle: this.controller.walkCycle,
          isMoving: false,
          canSpawnNow: false,
          isSpawnAuthority: this.isCarSpawnAuthority(),
          avoidSpots: this.getAvoidSpots(),
          isLocalDriver: false,
          randomProps: this.randomProps,
          bombs: this.bombs,
        });
        this.miniCar.setCursorTargeted(false);
        if (carEv.explodedAt) {
          this.handleCarExplosion(carEv.explodedAt, this.miniCar.ownerId, false);
        }
      }
      this.knife?.update(dt, this.controller, this.map, this.controller.walkCycle, false);
      this.knife?.setCursorTargeted(false);
      this.randomProps?.update(dt, this.controller, this.map, this.controller.walkCycle, false);
      this.sheepMgr?.update(
        dt,
        this.map,
        this.cachedRoomPools,
        false,
        false,
        this.getAvoidSpots(),
      );
      this.sheepMgr?.setTargetedSlot(null);
      if (this.localMountedSheepRig) {
        this.localMountedSheepRig.root.visible = false;
      }
      this.carExplosions.update(dt, this.map);
      this.splats.update(dt, this.map, this.randomProps, this.bombs, this.remotePlayers, (h) =>
        this.onRemoteProjectileHit('watergun', h),
      );
      this.toothpicks?.update(dt, this.map, this.randomProps, this.bombs, this.remotePlayers, (h) =>
        this.onRemoteProjectileHit('woodgun', h),
      );
      this.nerfDarts?.update(dt, this.map, this.randomProps, this.bombs, this.remotePlayers, (h) =>
        this.onRemoteProjectileHit('nerfgun', h),
      );
      this.randomProps?.updateCursorTarget(this.camera, this.map, false);

      if (this.mpState.roomCode) {
        const nowNet = performance.now();
        if (nowNet - this.lastNetSyncTime >= 80) {
          this.lastNetSyncTime = nowNet;
          const heldKind = this.getHeldKindForNet();
          this.multiplayer.sendLocalState({
            skin: this.playerSkin,
            x: this.controller.x,
            y: this.controller.y,
            z: this.controller.z,
            vx: 0,
            vy: 0,
            vz: 0,
            yaw: this.yaw,
            pitch: this.pitch,
            crouching: this.controller.crouching,
            sprinting: false,
            grounded: this.controller.grounded,
            activeSlot: this.activeSlot,
            heldKind,
            aiming: Boolean(this.getHeldWeapon()?.aiming),
            drivingCar: this.isDrivingMiniCar(),
            ridingSheep: this.controller.ridingSheep,
          });
        }
      }
      return;
    }

    const isDead = this.eliminatedTimer > 0;
    const spectatingNow = this.isSpectating();
    const isOut = isDead || spectatingNow;
    const drivingCarNow = this.isDrivingMiniCar();
    const drivingDroneNow = this.isDrivingDrone();
    const vehicleLockedNow = drivingCarNow || drivingDroneNow;

    // Decay status effect timers and sample active hazard zones
    this.speedEffectTimer = Math.max(0, this.speedEffectTimer - dt);
    this.slimeEffectTimer = Math.max(0, this.slimeEffectTimer - dt);
    this.cryoEffectTimer = Math.max(0, this.cryoEffectTimer - dt);
    this.electricEffectTimer = Math.max(0, this.electricEffectTimer - dt);
    this.fireEffectTimer = Math.max(0, this.fireEffectTimer - dt);
    this.toxicEffectTimer = Math.max(0, this.toxicEffectTimer - dt);
    this.flashEffectTimer = Math.max(0, this.flashEffectTimer - dt);
    this.healEffectTimer = Math.max(0, this.healEffectTimer - dt);
    this.chaosEffectTimer = Math.max(0, this.chaosEffectTimer - dt);

    const hazards = this.splats.sampleHazardZones(
      this.controller.x,
      this.controller.y,
      this.controller.z,
    );
    if (!isOut && !vehicleLockedNow) {
      if (hazards.inSlime) this.slimeEffectTimer = Math.max(this.slimeEffectTimer, 0.25);
      if (hazards.inCryo) this.cryoEffectTimer = Math.max(this.cryoEffectTimer, 0.25);
      if (hazards.inElectric) this.electricEffectTimer = Math.max(this.electricEffectTimer, 0.35);
      if (hazards.inFire) this.fireEffectTimer = Math.max(this.fireEffectTimer, 0.35);
      if (hazards.inToxic) this.toxicEffectTimer = Math.max(this.toxicEffectTimer, 0.35);
      if (hazards.inHeal) this.healEffectTimer = Math.max(this.healEffectTimer, 0.35);
    }

    if (hazards.vortexPull && !isOut && !vehicleLockedNow) {
      this.controller.applyImpulse(
        hazards.vortexPull.x * dt,
        hazards.vortexPull.y * dt,
        hazards.vortexPull.z * dt,
      );
    }

    const activeVortices = this.splats.getActiveVortexCenters();
    if (activeVortices.length > 0) {
      for (const vortex of activeVortices) {
        const vc = vortex.center;
        const vr = vortex.radius;
        if (this.randomProps) {
          for (const p of this.randomProps.props) {
            if (p.state !== 'ground') continue;
            const dx = vc.x - p.x;
            const dy = vc.y - p.y;
            const dz = vc.z - p.z;
            const dist = Math.hypot(dx, dy, dz);
            if (dist < vr && dist > 0.28) {
              const pull = (1 - dist / vr) * 32 + 10;
              p.applyVortexPull((dx / dist) * pull, (dy / dist) * pull * 0.85, (dz / dist) * pull, dt);
            }
          }
        }
        for (const w of this.weapons) {
          if (w.state !== 'ground') continue;
          const dx = vc.x - w.x;
          const dy = vc.y - w.y;
          const dz = vc.z - w.z;
          const dist = Math.hypot(dx, dy, dz);
          if (dist < vr && dist > 0.28) {
            const pull = (1 - dist / vr) * 26 + 8;
            w.applyVortexPull((dx / dist) * pull, (dy / dist) * pull * 0.85, (dz / dist) * pull, dt);
          }
        }
        for (const b of this.bombs) {
          if (b.state !== 'ground') continue;
          const dx = vc.x - b.x;
          const dy = vc.y - b.y;
          const dz = vc.z - b.z;
          const dist = Math.hypot(dx, dy, dz);
          if (dist < vr && dist > 0.28) {
            const pull = (1 - dist / vr) * 30 + 9;
            b.applyVortexPull((dx / dist) * pull, (dy / dist) * pull * 0.85, (dz / dist) * pull, dt);
          }
        }
        for (const kb of this.thrownKamikazeBombs) {
          if (kb.state !== 'ground') continue;
          const dx = vc.x - kb.x;
          const dy = vc.y - kb.y;
          const dz = vc.z - kb.z;
          const dist = Math.hypot(dx, dy, dz);
          if (dist < vr && dist > 0.28) {
            const pull = (1 - dist / vr) * 30 + 9;
            kb.applyVortexPull((dx / dist) * pull, (dy / dist) * pull * 0.85, (dz / dist) * pull, dt);
          }
        }
        if (this.knife && this.knife.state === 'ground') {
          const dx = vc.x - this.knife.x;
          const dy = vc.y - this.knife.y;
          const dz = vc.z - this.knife.z;
          const dist = Math.hypot(dx, dy, dz);
          if (dist < vr && dist > 0.28) {
            const pull = (1 - dist / vr) * 26 + 8;
            this.knife.applyVortexPull(
              (dx / dist) * pull,
              (dy / dist) * pull * 0.85,
              (dz / dist) * pull,
              dt,
            );
          }
        }
        if (this.miniCar && this.miniCar.state === 'ground') {
          const dx = vc.x - this.miniCar.x;
          const dy = vc.y - this.miniCar.y;
          const dz = vc.z - this.miniCar.z;
          const dist = Math.hypot(dx, dy, dz);
          if (dist < vr && dist > 0.35) {
            const pull = (1 - dist / vr) * 24 + 7;
            this.miniCar.applyVortexPull(
              (dx / dist) * pull,
              (dy / dist) * pull * 0.85,
              (dz / dist) * pull,
              dt,
            );
          }
        }
      }
    }

    if (this.electricEffectTimer > 0 && !isOut && !vehicleLockedNow) {
      this.cameraShake = Math.max(this.cameraShake, 0.045);
    }

    if (!isOut && !vehicleLockedNow) {
      const hasDotHazard =
        hazards.inFire || hazards.inToxic || hazards.inElectric || this.fireEffectTimer > 0 || this.toxicEffectTimer > 0;
      if (hasDotHazard) {
        this.hazardTickAccum += dt;
        if (this.hazardTickAccum >= 0.5) {
          this.hazardTickAccum -= 0.5;
          const dotDmg =
            (hazards.inFire || this.fireEffectTimer > 0 ? 7 : 0) +
            (hazards.inToxic || this.toxicEffectTimer > 0 ? 6 : 0) +
            (hazards.inElectric ? 5 : 0);
          if (dotDmg > 0) {
            const dotTag = hazards.inFire
              ? 'bomb:fire'
              : hazards.inToxic
                ? 'bomb:toxic'
                : 'bomb:electric';
            this.damageFlash = Math.max(this.damageFlash, 0.45);
            if (this.mpState.roomCode) {
              this.multiplayer.sendSelfDamage(dotDmg, dotTag);
            } else {
              const maxPain = this.getPlayerMaxPain();
              this.playerPain = Math.min(maxPain, this.playerPain + dotDmg);
              if (this.playerPain >= maxPain) {
                this.eliminatedTimer = 1.8;
                this.dismountLocalSheep(false);
                this.clearInputs();
                this.sound.stopMovement();
              }
            }
          }
        }
      } else {
        this.hazardTickAccum = 0;
      }

      if (hazards.inHeal && this.playerPain > 0) {
        this.healTickAccum += dt;
        if (this.healTickAccum >= 0.45) {
          this.healTickAccum -= 0.45;
          const healStep = 12;
          if (this.mpState.roomCode) {
            this.multiplayer.sendSelfHeal(healStep);
          } else {
            this.playerPain = Math.max(0, this.playerPain - healStep);
          }
        }
      } else {
        this.healTickAccum = 0;
      }
    }

    // Kamikaze 7s escalating bomb supply
    if (this.isKamikazeMode() && !isOut) {
      if (!(this.mpState.roomCode && this.mpState.players.length >= 2)) {
        this.kamikazeSoloRemainingSec -= dt;
        if (this.kamikazeSoloRemainingSec <= 0) {
          this.kamikazeSoloRemainingSec = Math.max(60, this.roomConfig.roundDurationSec || 300);
        }
      }
      this.kamikazeSupplyTimer -= dt;
      if (this.kamikazeSupplyTimer <= 0) {
        this.kamikazeSupplyTimer += 7.0;
        const remSec =
          this.mpState.roomCode && this.mpState.players.length >= 2
            ? this.mpState.match.remainingSec
            : this.kamikazeSoloRemainingSec;
        const batch = getKamikazeSupplyCount(remSec);
        const pool = this.getKamikazeBombPool();
        let added = 0;
        for (let i = 0; i < batch; i++) {
          if (this.bombInventory.length < 12) {
            this.bombInventory.push(pickRandomBombVariant(pool));
            added++;
          }
        }
        if (added > 0) {
          this.sound.playSupplyDropChime();
          if (!this.slot2Item && this.bombInventory.length > 0) {
            this.activeBombIndex = this.bombInventory.length - added;
            this.equipActiveKamikazeBomb(false, this.activeSlot === 1);
          }
          this.emitState(true);
        }
      }
    }

    if (this.eliminatedTimer > 0) {
      this.eliminatedTimer = Math.max(0, this.eliminatedTimer - dt);
      if (this.eliminatedTimer === 0 && !this.mpState.roomCode) {
        this.controller.reset();
        this.currentEyeHeight = this.controller.getTargetEyeHeight();
        this.yaw = 0;
        this.pitch = -0.04;
        this.playerPain = 0;
        this.damageFlash = 0;
        this.cameraShake = 0;
        this.clearStatusEffects();
        if (this.slot2Item?.kind === 'bomb' && this.slot2Item.bomb.isOneShot) {
          this.slot2Item.bomb.dispose();
        }
        this.slot2Item = null;
        if (this.isKamikazeMode()) {
          this.initKamikazeLoadout();
        } else if (this.isOnlySheriffMode()) {
          this.resetSheriffGunForSlot1(true);
          this.activeSlot = 1;
        } else {
          this.activeSlot = 1;
          this.knife?.equip(this.camera);
        }
        this.emitState(true);
      }
    }

    const isDeadNow = this.eliminatedTimer > 0;
    const spectatingNow2 = this.isSpectating();
    const isOutNow = isDeadNow || spectatingNow2;
    const drivingCarNow2 = this.isDrivingMiniCar();
    const drivingDroneNow2 = this.isDrivingDrone();
    const rawAxes = isDeadNow
      ? { forward: 0, right: 0, vertical: 0, sprint: false, crouch: false, jumpHeld: false }
      : this.readMovementAxes();
    const axes =
      this.chaosEffectTimer > 0 && !isOutNow && !drivingDroneNow2
        ? { ...rawAxes, forward: -rawAxes.forward, right: -rawAxes.right }
        : rawAxes;
    const jumpJustPressed = !isOutNow && this.jumpQueued;
    this.jumpQueued = false;

    const speedMultiplier = THREE.MathUtils.clamp(
      (this.speedEffectTimer > 0 ? 1.55 : 1.0) *
        (this.slimeEffectTimer > 0 ? 0.36 : 1.0) *
        (this.cryoEffectTimer > 0 ? 0.58 : 1.0) *
        (this.electricEffectTimer > 0 ? 0.55 : 1.0),
      0.32,
      1.85,
    );
    const jumpMultiplier = this.slimeEffectTimer > 0 ? 0.56 : 1.0;

    this.stepEvents.length = 0;
    let isMovingHoriz = false;

    if (spectatingNow2) {
      this.controller.vx = 0;
      this.controller.vy = 0;
      this.controller.vz = 0;
      this.sound.updateMovementAudio('idle');
      this.sound.updateCarMotorAudio(false, 0);
      this.sound.updateDroneFlightAudio(false, 0);
      this.syncFirstPersonHands(true);
      this.stepSpectatorFlight(dt, axes);
    } else if (drivingDroneNow2) {
      this.controller.vx = 0;
      this.controller.vy = 0;
      this.controller.vz = 0;
      this.sound.updateMovementAudio('idle');
      this.sound.updateCarMotorAudio(false, 0);
      const droneMoveRatio =
        axes.forward !== 0 || axes.right !== 0 || axes.vertical !== 0
          ? axes.sprint
            ? 1.1
            : 0.65
          : 0.16;
      this.sound.updateDroneFlightAudio(true, droneMoveRatio);
    } else if (drivingCarNow2 && this.miniCar) {
      if (axes.right !== 0) {
        this.yaw -= axes.right * 2.55 * dt;
      }
      this.sound.updateMovementAudio('idle');
      this.sound.updateDroneFlightAudio(false, 0);
      this.sound.updateCarMotorAudio(
        true,
        Math.abs(this.miniCar.speed) / MiniCarProp.TOP_SPEED,
      );
    } else {
      this.sound.updateCarMotorAudio(false, 0);
      this.sound.updateDroneFlightAudio(false, 0);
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
          speedMultiplier,
          jumpMultiplier,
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

      isMovingHoriz =
        !isDeadNow &&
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
    }

    const prevWeaponTarget = this.getTargetedWeapon();
    const prevBombTarget = this.getTargetedBomb();
    const prevFakeTarget = this.getTargetedFakeGrenade();
    const prevDartTargeted = Boolean(this.dart?.cursorTargeted);
    const prevMiniCarTargeted = Boolean(this.miniCar?.cursorTargeted);
    const prevDroneTargeted = Boolean(this.drone?.cursorTargeted);
    const prevKnifeTargeted = Boolean(this.knife?.cursorTargeted);
    const prevPropTarget = this.randomProps?.targetedProp ?? null;
    const prevSheepTarget = this.targetedSheepSlot;

    for (const w of this.weapons) {
      w.update(dt, this.controller, this.map, this.controller.walkCycle, isMovingHoriz);
    }
    this.kamikazeNerf?.update(dt, this.controller, this.map, this.controller.walkCycle, isMovingHoriz);
    this.sheriffGun?.update(dt, this.controller, this.map, this.controller.walkCycle, isMovingHoriz);
    for (const fake of this.fakeGrenades) {
      fake.update(dt, this.scene);
    }
    if (this.drone) {
      const drEv = this.drone.update(
        dt,
        this.map,
        this.controller.walkCycle,
        isMovingHoriz,
        drivingDroneNow2
          ? {
              forward: axes.forward,
              right: axes.right,
              vertical: axes.vertical,
              sprint: axes.sprint,
              yaw: this.yaw,
              pitch: this.pitch,
            }
          : undefined,
      );
      if (drEv.expiredNow) {
        // 60s elapsed without detonation: drone disappears harmlessly with 0 explosion/damage
        this.sound.updateDroneFlightAudio(false, 0);
        this.activeSlot = 1;
        this.syncFirstPersonHands();
        if (this.mpState.roomCode) {
          this.multiplayer.sendDroneEvent({
            event: 'expire',
            x: this.drone.x,
            y: this.drone.y,
            z: this.drone.z,
            yaw: this.yaw,
          });
        }
        this.emitState(true);
      } else if (this.isDrivingDrone() && this.mpState.roomCode) {
        const nowDroneSync = performance.now();
        if (nowDroneSync - this.lastDroneSyncTime >= 40) {
          this.lastDroneSyncTime = nowDroneSync;
          this.multiplayer.sendDroneEvent({
            event: 'state',
            x: this.drone.x,
            y: this.drone.y,
            z: this.drone.z,
            yaw: this.drone.yaw,
          });
        }
      }
    }

    for (const b of this.bombs) {
      const prevState = b.state;
      const ev = b.update(
        dt,
        this.scene,
        this.camera,
        this.controller,
        this.map,
        this.controller.walkCycle,
        isMovingHoriz,
      );
      if (prevState === 'respawning' && b.state === 'ground' && this.isKamikazeMode()) {
        b.setVariant(pickRandomBombVariant(this.getKamikazeBombPool()), true);
      }
      if (ev.urgentTick) this.sound.playBombTick(true);
      else if (ev.tick) this.sound.playBombTick(false);
      if (ev.explodedAt) this.handleBombExplosion(ev.explodedAt, b);
    }

    for (let i = this.thrownKamikazeBombs.length - 1; i >= 0; i--) {
      const kb = this.thrownKamikazeBombs[i];
      const ev = kb.update(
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
      if (ev.explodedAt) this.handleBombExplosion(ev.explodedAt, kb);
      if (kb.state === 'spent') {
        kb.dispose();
        this.thrownKamikazeBombs.splice(i, 1);
      }
    }

    if (this.slot2Item?.kind === 'bomb' && this.slot2Item.bomb.isOneShot) {
      const hb = this.slot2Item.bomb;
      const ev = hb.update(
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
      if (ev.explodedAt) this.handleBombExplosion(ev.explodedAt, hb);
    }

    if (this.dart) {
      const dartEv = this.dart.update(
        dt,
        this.map,
        this.controller.walkCycle,
        isMovingHoriz,
        this.randomProps,
        this.bombs,
        this.remotePlayers,
      );
      if (dartEv.hitRemotePlayer && !this.isFriendlyTarget(dartEv.hitRemotePlayer.playerId)) {
        const dmg = dartEv.hitRemotePlayer.isHeadshot
          ? Math.max(200, this.getPlayerMaxPain())
          : 100;
        this.multiplayer.sendHit(
          dartEv.hitRemotePlayer.playerId,
          dmg,
          dartEv.hitRemotePlayer.isHeadshot,
          'dart',
        );
      }
      if (dartEv.stuckNow) this.sound.playDartImpact();
    }

    if (this.miniCar) {
      const canSpawnCarNow =
        !isDead &&
        (!this.mpState.roomCode || this.mpState.match.roundPhase === 'playing');
      const carEv = this.miniCar.update({
        dt,
        scene: this.scene,
        map: this.map,
        player: this.controller,
        walkCycle: this.controller.walkCycle,
        isMoving: isMovingHoriz,
        canSpawnNow: canSpawnCarNow,
        isSpawnAuthority: this.isCarSpawnAuthority(),
        avoidSpots: this.getAvoidSpots(),
        isLocalDriver: drivingCarNow,
        driveInput: drivingCarNow
          ? {
              forward: axes.forward,
              right: axes.right,
              sprint: axes.sprint,
              jumpJustPressed,
              yaw: this.yaw,
            }
          : undefined,
        randomProps: this.randomProps,
        bombs: this.bombs,
      });

      if (carEv.spawnedAt) {
        this.multiplayer.sendCarEvent({
          event: 'spawn',
          x: carEv.spawnedAt.x,
          y: carEv.spawnedAt.y,
          z: carEv.spawnedAt.z,
          yaw: carEv.spawnedAt.yaw,
        });
      }
      if (carEv.urgentTick) this.sound.playBombTick(true);
      else if (carEv.tick) this.sound.playBombTick(false);

      if (this.isDrivingMiniCar() && !carEv.explodedAt) {
        this.controller.x = this.miniCar.x;
        this.controller.y = Math.max(0, this.miniCar.y - MiniCarProp.COLLIDER_RADIUS);
        this.controller.z = this.miniCar.z;
        this.controller.vx = this.miniCar.vx;
        this.controller.vy = this.miniCar.vy;
        this.controller.vz = this.miniCar.vz;
        this.controller.grounded = this.miniCar.grounded;

        const nowCarSync = performance.now();
        if (this.mpState.roomCode && nowCarSync - this.lastCarSyncTime >= 40) {
          this.lastCarSyncTime = nowCarSync;
          this.multiplayer.sendCarEvent({
            event: 'drive_state',
            x: this.miniCar.x,
            y: this.miniCar.y,
            z: this.miniCar.z,
            yaw: this.miniCar.yaw,
            speed: this.miniCar.speed,
            fuseRemaining: this.miniCar.fuseTimer,
          });
        }
      }

      if (carEv.explodedAt) {
        this.handleCarExplosion(carEv.explodedAt, this.getLocalCarActorId(), false);
      }
    }

    this.updateCameraTransform(dt, this.isDrivingMiniCar() ? false : this.controller.sprinting);

    this.knife?.update(dt, this.controller, this.map, this.controller.walkCycle, isMovingHoriz);
    this.randomProps?.update(
      dt,
      this.controller,
      this.map,
      this.controller.walkCycle,
      isMovingHoriz,
    );
    if (this.sheepMgr) {
      const canSpawnSheepNow =
        !isDead &&
        (!this.mpState.roomCode || this.mpState.match.roundPhase === 'playing');
      this.sheepMgr.update(
        dt,
        this.map,
        this.cachedRoomPools,
        this.isCarSpawnAuthority(),
        canSpawnSheepNow,
        this.getAvoidSpots(),
        (entries) => {
          if (this.mpState.roomCode) {
            this.multiplayer.sendSheepEvent({
              event: 'batch_spawn',
              entries,
            });
          }
        },
      );
    }
    if (this.localMountedSheepRig) {
      const showLocalSheep =
        this.controller.ridingSheep &&
        !this.calibratingCharacter &&
        !this.calibratingSheep &&
        this.eliminatedTimer === 0 &&
        !this.isDrivingMiniCar() &&
        !this.isDrivingDrone();
      this.localMountedSheepRig.root.visible = showLocalSheep;
      if (showLocalSheep) {
        this.localMountedSheepRig.root.position.set(
          this.controller.x,
          this.controller.y,
          this.controller.z,
        );
        this.localMountedSheepRig.root.rotation.y = this.yaw;
        this.localMountedSheepRig.updateAnimation(
          dt,
          Math.hypot(this.controller.vx, this.controller.vz),
          this.controller.grounded,
          true,
        );
      }
    }
    this.remotePlayers?.update(dt, (x, y, z) => {
      const h = this.splats.sampleHazardZones(x, y, z);
      return { inSlime: h.inSlime, inCryo: h.inCryo };
    });
    this.remoteDrones?.update(dt);

    const showLocalSlimeShell =
      this.slimeEffectTimer > 0 &&
      !isOutNow &&
      !drivingCarNow2 &&
      !this.isDrivingDrone() &&
      !this.calibratingCharacter &&
      !this.calibratingSheep;
    this.slimeShellMesh.visible = showLocalSlimeShell;
    if (showLocalSlimeShell) {
      const tNow = performance.now() * 0.005;
      this.slimeShellMesh.rotation.y += dt * 0.45;
      this.slimeShellMesh.rotation.x = Math.sin(tNow * 0.7) * 0.14;
      this.slimeShellTex.offset.y = (this.slimeShellTex.offset.y + dt * 0.12) % 1;
      const wobble = 1 + Math.sin(tNow * 1.4) * 0.04;
      this.slimeShellMesh.scale.set(wobble, 1 / wobble, wobble);
      this.slimeShellMat.opacity = Math.min(0.4, (this.slimeEffectTimer / 0.5) * 0.36);
    }

    if (this.localPreviewRig) {
      const showPreview =
        (this.calibratingCharacter || this.calibratingSheep) &&
        this.phase === 'playing' &&
        this.eliminatedTimer === 0 &&
        !this.isDrivingMiniCar() &&
        !this.isDrivingDrone();
      if (showPreview) {
        this.localPreviewRig.root.position.set(
          this.controller.x,
          this.controller.y,
          this.controller.z,
        );
        this.localPreviewRig.root.rotation.y = this.yaw;
        this.localPreviewRig.updateNameTag(
          this.playerName,
          this.playerPain,
          this.getPlayerMaxPain(),
        );
        this.localPreviewRig.updateAnimation(
          dt,
          Math.hypot(this.controller.vx, this.controller.vz),
          this.controller.crouching,
          this.controller.sprinting,
          this.controller.grounded,
          this.pitch,
          null,
          false,
          false,
          this.controller.ridingSheep,
        );
      } else {
        this.localPreviewRig.root.visible = false;
      }
    }

    // Loose props colliding with ground grenades push them off tables/surfaces
    if (this.randomProps) {
      for (const p of this.randomProps.props) {
        if (p.state !== 'ground') continue;
        for (const b of this.bombs) {
          if (b.state !== 'ground') continue;
          const dx = b.x - p.x;
          const dy = b.y - p.y;
          const dz = b.z - p.z;
          const minDist = p.radius + BombProp.COLLIDER_RADIUS;
          const distSq = dx * dx + dy * dy + dz * dz;
          if (distSq > 1e-6 && distSq < minDist * minDist) {
            const dist = Math.sqrt(distSq);
            const nx = dx / dist;
            const ny = dy / dist;
            const nz = dz / dist;
            const overlap = minDist - dist;
            b.x += nx * overlap * 0.7;
            b.y += ny * overlap * 0.7;
            b.z += nz * overlap * 0.7;
            const relV = (p.vx - b.vx) * nx + (p.vy - b.vy) * ny + (p.vz - b.vz) * nz;
            if (relV > 0.25) {
              b.applyProjectileImpact(new THREE.Vector3(nx, Math.max(0.15, ny), nz), relV * 0.9);
            }
          }
        }
      }
    }

    // Raycast ground pickups with proximity cone across all weapons, bombs, fake grenades, dart, miniCar, drone, knife, props, and sheep
    const canScanPickups =
      !this.calibratingGun &&
      !this.calibratingCharacter &&
      !this.calibratingSheep &&
      !isOutNow &&
      !this.isDrivingMiniCar() &&
      !this.isDrivingDrone();
    let bestKind:
      | 'weapon'
      | 'bomb'
      | 'fakegrenade'
      | 'dart'
      | 'minicar'
      | 'drone'
      | 'knife'
      | 'prop'
      | 'sheep'
      | null = null;
    let bestWeapon: WaterGunProp | null = null;
    let bestBomb: BombProp | null = null;
    let bestFakeGrenade: FakeGrenadeProp | null = null;
    let bestProp: RandomProp | null = null;
    let bestSheepSlot: 0 | 1 | null = null;
    let bestScore = Infinity;

    if (canScanPickups) {
      for (const w of this.weapons) {
        const score = w.raycastCursor(this.camera, this.map);
        if (score !== null && score < bestScore) {
          bestScore = score;
          bestWeapon = w;
          bestBomb = null;
          bestFakeGrenade = null;
          bestProp = null;
          bestSheepSlot = null;
          bestKind = 'weapon';
        }
      }
      for (const b of this.bombs) {
        const score = b.raycastCursor(this.camera, this.map);
        if (score !== null && score < bestScore) {
          bestScore = score;
          bestWeapon = null;
          bestBomb = b;
          bestFakeGrenade = null;
          bestProp = null;
          bestSheepSlot = null;
          bestKind = 'bomb';
        }
      }
      for (const f of this.fakeGrenades) {
        const score = f.raycastCursor(this.camera, this.map);
        if (score !== null && score < bestScore) {
          bestScore = score;
          bestWeapon = null;
          bestBomb = null;
          bestFakeGrenade = f;
          bestProp = null;
          bestSheepSlot = null;
          bestKind = 'fakegrenade';
        }
      }
      if (this.dart) {
        const score = this.dart.raycastCursor(this.camera, this.map);
        if (score !== null && score < bestScore) {
          bestScore = score;
          bestWeapon = null;
          bestBomb = null;
          bestFakeGrenade = null;
          bestProp = null;
          bestSheepSlot = null;
          bestKind = 'dart';
        }
      }
      if (this.miniCar) {
        const score = this.miniCar.raycastCursor(this.camera, this.map);
        if (score !== null && score < bestScore) {
          bestScore = score;
          bestWeapon = null;
          bestBomb = null;
          bestFakeGrenade = null;
          bestProp = null;
          bestSheepSlot = null;
          bestKind = 'minicar';
        }
      }
      if (this.drone) {
        const score = this.drone.raycastCursor(this.camera, this.map);
        if (score !== null && score < bestScore) {
          bestScore = score;
          bestWeapon = null;
          bestBomb = null;
          bestFakeGrenade = null;
          bestProp = null;
          bestSheepSlot = null;
          bestKind = 'drone';
        }
      }
      if (this.knife) {
        const score = this.knife.raycastCursor(this.camera, this.map);
        if (score !== null && score < bestScore) {
          bestScore = score;
          bestWeapon = null;
          bestBomb = null;
          bestFakeGrenade = null;
          bestProp = null;
          bestSheepSlot = null;
          bestKind = 'knife';
        }
      }
      if (this.randomProps) {
        const propCandidate = this.randomProps.findBestCursorTarget(this.camera, this.map);
        if (propCandidate && propCandidate.score < bestScore) {
          bestScore = propCandidate.score;
          bestWeapon = null;
          bestBomb = null;
          bestFakeGrenade = null;
          bestProp = propCandidate.prop;
          bestSheepSlot = null;
          bestKind = 'prop';
        }
      }
      if (this.sheepMgr && !this.controller.ridingSheep) {
        const sheepCandidate = this.sheepMgr.findBestCursorTarget(this.camera, this.map);
        if (sheepCandidate && sheepCandidate.score < bestScore) {
          bestScore = sheepCandidate.score;
          bestWeapon = null;
          bestBomb = null;
          bestFakeGrenade = null;
          bestProp = null;
          bestSheepSlot = sheepCandidate.slot;
          bestKind = 'sheep';
        }
      }
    }

    for (const w of this.weapons) {
      w.setCursorTargeted(bestKind === 'weapon' && w === bestWeapon);
    }
    for (const b of this.bombs) {
      b.setCursorTargeted(bestKind === 'bomb' && b === bestBomb);
    }
    for (const f of this.fakeGrenades) {
      f.setCursorTargeted(bestKind === 'fakegrenade' && f === bestFakeGrenade);
    }
    this.dart?.setCursorTargeted(bestKind === 'dart');
    this.miniCar?.setCursorTargeted(bestKind === 'minicar');
    this.drone?.setCursorTargeted(bestKind === 'drone');
    this.knife?.setCursorTargeted(bestKind === 'knife');

    const nowPropTarget =
      this.randomProps?.setTargetedProp(bestKind === 'prop' ? bestProp : null) ?? null;
    this.targetedSheepSlot = bestKind === 'sheep' ? bestSheepSlot : null;
    this.sheepMgr?.setTargetedSlot(this.targetedSheepSlot);

    this.carExplosions.update(dt, this.map);
    this.splats.update(dt, this.map, this.randomProps, this.bombs, this.remotePlayers, (h) =>
      this.onRemoteProjectileHit('watergun', h),
    );
    this.toothpicks?.update(dt, this.map, this.randomProps, this.bombs, this.remotePlayers, (h) =>
      this.onRemoteProjectileHit('woodgun', h),
    );
    this.nerfDarts?.update(dt, this.map, this.randomProps, this.bombs, this.remotePlayers, (h) =>
      this.onRemoteProjectileHit('nerfgun', h),
    );
    this.enforceImpactLimit();

    if (this.mpState.roomCode) {
      if (this.mpState.match.roundPhase === 'playing' && this.mpState.selfId) {
        this.replayRecorder.recordFrame(performance.now(), this.collectReplayActors());
      }
      const nowNet = performance.now();
      if (nowNet - this.lastNetSyncTime >= 40) {
        this.lastNetSyncTime = nowNet;
        const heldKind = this.getHeldKindForNet();
        this.multiplayer.sendLocalState({
          skin: this.playerSkin,
          x: this.controller.x,
          y: this.controller.y,
          z: this.controller.z,
          vx: this.controller.vx,
          vy: this.controller.vy,
          vz: this.controller.vz,
          yaw: this.yaw,
          pitch: this.pitch,
          crouching: this.controller.crouching,
          sprinting: this.controller.sprinting,
          grounded: this.controller.grounded,
          activeSlot: this.activeSlot,
          heldKind,
          aiming: Boolean(this.getHeldWeapon()?.aiming),
          drivingCar: this.isDrivingMiniCar(),
          drivingDrone: this.isDrivingDrone(),
          ridingSheep: this.controller.ridingSheep,
        });
      }
    }

    const targetChanged =
      prevWeaponTarget !== bestWeapon ||
      prevBombTarget !== bestBomb ||
      prevFakeTarget !== bestFakeGrenade ||
      prevDartTargeted !== Boolean(this.dart?.cursorTargeted) ||
      prevMiniCarTargeted !== Boolean(this.miniCar?.cursorTargeted) ||
      prevDroneTargeted !== Boolean(this.drone?.cursorTargeted) ||
      prevKnifeTargeted !== Boolean(this.knife?.cursorTargeted) ||
      prevPropTarget !== nowPropTarget ||
      prevSheepTarget !== this.targetedSheepSlot;
    this.emitState(targetChanged);
  }

  private updateCameraTransform(dt: number, isSprinting: boolean): void {
    if (this.isSpectating()) {
      const targetFov = this.settings.fov + 4;
      if (Math.abs(this.currentFov - targetFov) > 0.02) {
        this.currentFov = THREE.MathUtils.damp(this.currentFov, targetFov, 10, dt);
        this.camera.fov = this.currentFov;
        this.camera.updateProjectionMatrix();
      }
      this.camera.position.copy(this.spectatorPos);
      this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
      return;
    }

    if (this.isDrivingDrone() && this.drone) {
      const targetFov = this.settings.fov + 4;
      if (Math.abs(this.currentFov - targetFov) > 0.02) {
        this.currentFov = THREE.MathUtils.damp(this.currentFov, targetFov, 10, dt);
        this.camera.fov = this.currentFov;
        this.camera.updateProjectionMatrix();
      }
      const droneCamPos = new THREE.Vector3();
      this.drone.getCameraPosition(droneCamPos);
      let shakeX = 0;
      let shakeY = 0;
      if (this.cameraShake > 0.001) {
        shakeX = (Math.random() - 0.5) * this.cameraShake;
        shakeY = (Math.random() - 0.5) * this.cameraShake;
        this.cameraShake = Math.max(0, this.cameraShake - dt * 0.34);
      }
      this.camera.position.set(droneCamPos.x + shakeX, droneCamPos.y + shakeY, droneCamPos.z);
      this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
      return;
    }

    const drivingCarNow = this.isDrivingMiniCar();
    if (drivingCarNow && this.miniCar) {
      const speedRatio = Math.min(1.2, Math.abs(this.miniCar.speed) / MiniCarProp.TOP_SPEED);
      const targetFov = this.settings.fov + speedRatio * 7.5;
      if (Math.abs(this.currentFov - targetFov) > 0.02) {
        this.currentFov = THREE.MathUtils.damp(this.currentFov, targetFov, 10, dt);
        this.camera.fov = this.currentFov;
        this.camera.updateProjectionMatrix();
      }
      const carCamPos = new THREE.Vector3();
      this.miniCar.getDriverCameraPosition(carCamPos);
      const rumble = speedRatio > 0.15 ? (Math.random() - 0.5) * 0.004 * speedRatio : 0;
      let shakeX = 0;
      let shakeY = 0;
      let shakeRoll = 0;
      if (this.cameraShake > 0.001) {
        shakeX = (Math.random() - 0.5) * this.cameraShake;
        shakeY = (Math.random() - 0.5) * this.cameraShake;
        shakeRoll = (Math.random() - 0.5) * this.cameraShake * 0.45;
        this.cameraShake = Math.max(0, this.cameraShake - dt * 0.34);
      }
      this.camera.position.set(
        carCamPos.x + shakeX,
        carCamPos.y + rumble + shakeY,
        carCamPos.z,
      );
      this.camera.rotation.set(
        this.pitch,
        this.yaw,
        this.miniCar.tiltRoll * 0.35 + shakeRoll,
        'YXZ',
      );
      return;
    }

    const targetEye = this.controller.getTargetEyeHeight();
    this.currentEyeHeight = THREE.MathUtils.damp(this.currentEyeHeight, targetEye, 14, dt);

    const horizSpeed = Math.hypot(this.controller.vx, this.controller.vz);
    const bobAmp = this.controller.ridingSheep
      ? 0.068
      : this.controller.crouching
        ? 0.02
        : isSprinting
          ? 0.048
          : 0.03;
    const bobTarget =
      !this.controller.noclip && this.controller.grounded && horizSpeed > 0.6
        ? Math.sin(this.controller.walkCycle) * bobAmp
        : 0;

    this.bobOffset = THREE.MathUtils.damp(this.bobOffset, bobTarget, 14, dt);

    const heldWeapon = this.getHeldWeapon();
    const isAiming = Boolean(heldWeapon && heldWeapon.aiming);
    const baseFov = isAiming ? Math.max(45, this.settings.fov - 11) : this.settings.fov;
    const targetFov =
      baseFov +
      ((isSprinting || this.controller.ridingSheep) && horizSpeed > 5.0 && !isAiming ? 6.0 : 0);
    if (Math.abs(this.currentFov - targetFov) > 0.02) {
      this.currentFov = THREE.MathUtils.damp(this.currentFov, targetFov, 10, dt);
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
    }

    if (this.calibratingCharacter || this.calibratingSheep) {
      const targetY = this.calibratingSheep
        ? this.controller.y + 0.76
        : this.controller.y +
          (this.controller.ridingSheep
            ? 1.24
            : this.controller.crouching
              ? 0.62
              : 0.96) *
            this.characterPose.scale +
          this.characterPose.posY;
      const target = new THREE.Vector3(this.controller.x, targetY, this.controller.z);
      const cosP = Math.cos(this.previewOrbitPitch);
      const offsetDir = new THREE.Vector3(
        Math.sin(this.previewOrbitYaw) * cosP,
        Math.sin(this.previewOrbitPitch),
        Math.cos(this.previewOrbitYaw) * cosP,
      ).normalize();

      let dist = this.previewOrbitDist;
      if (this.map) {
        const camHit = this.map.bvh.raycastFirst(
          new THREE.Ray(target, offsetDir),
          THREE.DoubleSide,
        );
        if (camHit && camHit.distance < dist + 0.18) {
          dist = Math.max(0.85, camHit.distance - 0.18);
        }
      }

      this.camera.position.copy(target).addScaledVector(offsetDir, dist);
      this.camera.lookAt(target);
      return;
    }

    let shakeX = 0;
    let shakeY = 0;
    let shakeRoll = 0;
    if (this.cameraShake > 0.001) {
      shakeX = (Math.random() - 0.5) * this.cameraShake;
      shakeY = (Math.random() - 0.5) * this.cameraShake;
      shakeRoll = (Math.random() - 0.5) * this.cameraShake * 0.45;
      this.cameraShake = Math.max(0, this.cameraShake - dt * 0.34);
    }
    const gallopRoll =
      this.controller.ridingSheep && this.controller.grounded && horizSpeed > 0.6
        ? Math.cos(this.controller.walkCycle * 0.5) * 0.014 * Math.min(1, horizSpeed / 6)
        : 0;

    this.camera.position.set(
      this.controller.x + shakeX,
      this.controller.y +
        this.currentEyeHeight +
        this.bobOffset -
        this.controller.landingImpulse +
        shakeY,
      this.controller.z,
    );
    this.camera.rotation.set(this.pitch, this.yaw, shakeRoll + gallopRoll, 'YXZ');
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

    const now = performance.now();
    const rawDt = (now - this.lastFrameTime) / 1000;
    this.lastFrameTime = now;
    const dt = Math.min(Math.max(rawDt, 0.0001), 0.05);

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
    if (this.ownsMultiplayer) {
      this.multiplayer.dispose();
    }
    this.localPreviewRig?.dispose();
    this.localPreviewRig = null;
    this.remotePlayers?.dispose();
    this.remotePlayers = null;
    this.carExplosions.dispose();
    this.splats.dispose();
    this.toothpicks?.dispose();
    this.nerfDarts?.dispose();
    this.nerfDarts = null;
    this.knife?.dispose();
    this.knife = null;
    for (const b of this.bombs) {
      b.dispose();
    }
    this.bombs = [];
    for (const kb of this.thrownKamikazeBombs) {
      kb.dispose();
    }
    this.thrownKamikazeBombs = [];
    if (this.slot2Item?.kind === 'bomb' && this.slot2Item.bomb.isOneShot) {
      this.slot2Item.bomb.dispose();
      this.slot2Item = null;
    }
    this.dart?.dispose();
    this.dart = null;
    this.remoteDrones?.dispose();
    this.remoteDrones = null;
    this.drone?.dispose();
    this.drone = null;
    for (const fake of this.fakeGrenades) {
      fake.dispose();
    }
    this.fakeGrenades = [];
    this.sheriffGun?.dispose();
    this.sheriffGun = null;
    this.miniCar?.dispose();
    this.miniCar = null;
    this.kamikazeNerf?.dispose();
    this.kamikazeNerf = null;
    for (const w of this.weapons) {
      w.dispose();
    }
    this.weapons = [];
    this.localMountedSheepRig?.dispose();
    this.localMountedSheepRig = null;
    this.sheepMgr?.dispose();
    this.sheepMgr = null;
    this.randomProps?.dispose();
    this.map?.dispose();
    this.slimeShellMesh.removeFromParent();
    this.slimeShellGeo.dispose();
    this.slimeShellMat.dispose();
    this.slimeShellTex.dispose();
    this.envRenderTarget.dispose();
    this.sound.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
