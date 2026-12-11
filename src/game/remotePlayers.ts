import * as THREE from 'three';
import {
  AVAILABLE_SKINS,
  createPlayerRigInstance,
  DEFAULT_CHARACTER_POSE,
  DEFAULT_SHEEP_RIDER_POSE,
  DEFAULT_SKIN_ID,
  loadCharacterPrototype,
  normalizeSkinId,
  type CharacterPrototype,
  type PlayerRigInstance,
} from './playerModel';
import type { ReplayActorPose } from './replay';
import {
  DEFAULT_SHEEP_MODEL_POSE,
  loadSheepPrototype,
  type SheepPrototype,
} from './sheep';
import type { HeldPose, RemotePlayerSnapshot } from './types';

export interface RemotePlayerHit {
  playerId: string;
  playerName: string;
  distance: number;
  point: THREE.Vector3;
  normal: THREE.Vector3;
  isHeadshot: boolean;
}

interface RemotePlayerEntry {
  snapshot: RemotePlayerSnapshot;
  skinId: string;
  rig: PlayerRigInstance;
  renderX: number;
  renderY: number;
  renderZ: number;
  renderYaw: number;
  renderPitch: number;
  slimeUntil: number;
  cryoUntil: number;
}

interface HitSpark {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  vel: THREE.Vector3;
  age: number;
  maxAge: number;
}

const _headCenter = new THREE.Vector3();
const _bodyStart = new THREE.Vector3();
const _bodyEnd = new THREE.Vector3();
const _segDir = new THREE.Vector3();
const _w0 = new THREE.Vector3();
const _closestRay = new THREE.Vector3();
const _closestSeg = new THREE.Vector3();
const _oc = new THREE.Vector3();

function rayIntersectSphere(
  origin: THREE.Vector3,
  dir: THREE.Vector3,
  center: THREE.Vector3,
  radius: number,
  maxDist: number,
): number | null {
  _oc.subVectors(origin, center);
  const b = _oc.dot(dir);
  const c = _oc.dot(_oc) - radius * radius;
  const disc = b * b - c;
  if (disc < 0) return null;
  const sqrtD = Math.sqrt(disc);
  let t = -b - sqrtD;
  if (t < 0) t = -b + sqrtD;
  if (t < 0 || t > maxDist) return null;
  return t;
}

function rayIntersectCapsule(
  origin: THREE.Vector3,
  dir: THREE.Vector3,
  segA: THREE.Vector3,
  segB: THREE.Vector3,
  radius: number,
  maxDist: number,
): { dist: number; normal: THREE.Vector3 } | null {
  // Closest distance between ray (origin + s*dir, s>=0) and segment (segA..segB, u in [0,1])
  _segDir.subVectors(segB, segA);
  _w0.subVectors(origin, segA);

  const a = dir.dot(dir); // 1
  const b = dir.dot(_segDir);
  const c = _segDir.dot(_segDir);
  const d = dir.dot(_w0);
  const e = _segDir.dot(_w0);
  const denom = a * c - b * b;

  let s = 0;
  let u = 0;

  if (denom > 1e-6) {
    s = (b * e - c * d) / denom;
    u = (a * e - b * d) / denom;
  } else {
    u = 0;
    s = -d / a;
  }

  if (s < 0) {
    s = 0;
    u = c > 1e-6 ? Math.max(0, Math.min(1, e / c)) : 0;
  } else if (u < 0) {
    u = 0;
    s = Math.max(0, -d / a);
  } else if (u > 1) {
    u = 1;
    s = Math.max(0, (b - d) / a);
  }

  s = Math.min(maxDist, s);
  _closestRay.copy(origin).addScaledVector(dir, s);
  _closestSeg.copy(segA).addScaledVector(_segDir, u);

  const distSq = _closestRay.distanceToSquared(_closestSeg);
  if (distSq > radius * radius) return null;

  const backOffset = Math.sqrt(Math.max(0, radius * radius - distSq));
  const hitDist = Math.max(0, s - backOffset);
  if (hitDist > maxDist) return null;

  const hitPt = origin.clone().addScaledVector(dir, hitDist);
  const normal = hitPt.sub(_closestSeg);
  if (normal.lengthSq() > 1e-6) normal.normalize();
  else normal.copy(dir).negate();

  return { dist: hitDist, normal };
}

function lerpAngle(current: number, target: number, alpha: number): number {
  let diff = ((target - current + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return current + diff * alpha;
}

export class RemotePlayerManager {
  private scene: THREE.Scene;
  private maxAnisotropy: number;
  private isSoftwareGl: boolean;
  private protos = new Map<string, CharacterPrototype>();
  private pendingSkinLoads = new Map<string, Promise<CharacterPrototype | null>>();
  private disposed = false;
  private sheepProto: SheepPrototype | null = null;
  private entries = new Map<string, RemotePlayerEntry>();
  private replayRigs = new Map<string, { rig: PlayerRigInstance; skinId: string }>();
  private hitSparks: HitSpark[] = [];
  private sparkGeo = new THREE.SphereGeometry(0.032, 6, 6);
  private characterPose: HeldPose = { ...DEFAULT_CHARACTER_POSE };
  private sheepRiderPose: HeldPose = { ...DEFAULT_SHEEP_RIDER_POSE };
  private sheepModelPose: HeldPose = { ...DEFAULT_SHEEP_MODEL_POSE };

  private constructor(
    scene: THREE.Scene,
    maxAnisotropy: number,
    isSoftwareGl: boolean,
    protos: Map<string, CharacterPrototype>,
    sheepProto: SheepPrototype | null,
  ) {
    this.scene = scene;
    this.maxAnisotropy = maxAnisotropy;
    this.isSoftwareGl = isSoftwareGl;
    this.protos = protos;
    this.sheepProto = sheepProto;
  }

  public static async create(
    scene: THREE.Scene,
    maxAnisotropy: number,
    isSoftwareGl: boolean,
    options: {
      loadSheep: boolean;
      initialSkinIds: string[];
    },
    onSkinProgress?: (
      skinId: string,
      label: string,
      phase: 'start' | 'done',
      fromCache?: boolean,
    ) => void,
  ): Promise<RemotePlayerManager> {
    const requestedSkins =
      options.initialSkinIds.length > 0 ? options.initialSkinIds : [DEFAULT_SKIN_ID];
    const uniqueSkins = Array.from(new Set(requestedSkins.map((id) => normalizeSkinId(id))));
    const protos = new Map<string, CharacterPrototype>();
    const [loaded, sheepProto] = await Promise.all([
      Promise.all(
        uniqueSkins.map(async (skinId) => {
          const label = AVAILABLE_SKINS.find((s) => s.id === skinId)?.label ?? skinId;
          onSkinProgress?.(skinId, label, 'start');
          const proto = await loadCharacterPrototype(maxAnisotropy, skinId);
          onSkinProgress?.(skinId, label, 'done', proto.fromCache);
          return proto;
        }),
      ),
      options.loadSheep
        ? loadSheepPrototype(maxAnisotropy, isSoftwareGl).catch(() => null)
        : Promise.resolve(null),
    ]);
    for (const proto of loaded) {
      protos.set(proto.skinId, proto);
    }
    return new RemotePlayerManager(scene, maxAnisotropy, isSoftwareGl, protos, sheepProto);
  }

  public hasSkin(skinId?: string | null): boolean {
    return this.protos.has(normalizeSkinId(skinId));
  }

  public ensureSkinLoaded(skinId?: string | null): Promise<CharacterPrototype | null> {
    const normalized = normalizeSkinId(skinId);
    const existingProto = this.protos.get(normalized);
    if (existingProto) {
      return Promise.resolve(existingProto);
    }
    if (this.disposed) {
      return Promise.resolve(null);
    }
    const inflight = this.pendingSkinLoads.get(normalized);
    if (inflight) {
      return inflight;
    }

    const job = loadCharacterPrototype(this.maxAnisotropy, normalized)
      .then((proto) => {
        if (this.disposed) return null;
        this.protos.set(proto.skinId, proto);
        for (const entry of this.entries.values()) {
          if (
            normalizeSkinId(entry.snapshot.skin) === proto.skinId &&
            entry.skinId !== proto.skinId
          ) {
            entry.rig.dispose();
            const nextRig = createPlayerRigInstance(proto, this.isSoftwareGl, this.sheepProto);
            nextRig.setPose(this.characterPose);
            nextRig.setSheepRiderPose(this.sheepRiderPose);
            nextRig.setSheepModelPose(this.sheepModelPose);
            nextRig.root.position.set(entry.renderX, entry.renderY, entry.renderZ);
            nextRig.root.rotation.y = entry.renderYaw;
            nextRig.updateNameTag(
              entry.snapshot.name,
              entry.snapshot.pain,
              entry.snapshot.maxPain,
              entry.snapshot.team,
            );
            this.scene.add(nextRig.root);
            entry.rig = nextRig;
            entry.skinId = proto.skinId;
          }
        }
        return proto;
      })
      .catch(() => null)
      .finally(() => {
        this.pendingSkinLoads.delete(normalized);
      });

    this.pendingSkinLoads.set(normalized, job);
    return job;
  }

  private getProto(skinId?: string | null): CharacterPrototype | null {
    const normalized = normalizeSkinId(skinId);
    return (
      this.protos.get(normalized) ??
      this.protos.get(DEFAULT_SKIN_ID) ??
      this.protos.values().next().value ??
      null
    );
  }

  public createLocalRig(skinId?: string | null): PlayerRigInstance | null {
    const proto = this.getProto(skinId);
    if (!proto) return null;
    const rig = createPlayerRigInstance(proto, this.isSoftwareGl, this.sheepProto);
    rig.setPose(this.characterPose);
    rig.setSheepRiderPose(this.sheepRiderPose);
    rig.setSheepModelPose(this.sheepModelPose);
    rig.root.visible = false;
    this.scene.add(rig.root);
    return rig;
  }

  public setCharacterPose(pose: HeldPose): void {
    this.characterPose = { ...pose };
    for (const entry of this.entries.values()) {
      entry.rig.setPose(this.characterPose);
    }
    for (const entry of this.replayRigs.values()) {
      entry.rig.setPose(this.characterPose);
    }
  }

  public setSheepRiderPose(pose: HeldPose): void {
    this.sheepRiderPose = { ...pose };
    for (const entry of this.entries.values()) {
      entry.rig.setSheepRiderPose(this.sheepRiderPose);
    }
    for (const entry of this.replayRigs.values()) {
      entry.rig.setSheepRiderPose(this.sheepRiderPose);
    }
  }

  public setSheepModelPose(pose: HeldPose): void {
    this.sheepModelPose = { ...pose };
    for (const entry of this.entries.values()) {
      entry.rig.setSheepModelPose(this.sheepModelPose);
    }
    for (const entry of this.replayRigs.values()) {
      entry.rig.setSheepModelPose(this.sheepModelPose);
    }
  }

  public syncRoster(players: RemotePlayerSnapshot[], selfId: string | null): void {
    const keepIds = new Set<string>();
    for (const p of players) {
      if (selfId && p.id === selfId) continue;
      keepIds.add(p.id);
      this.upsertPlayer(p);
    }
    for (const [id, entry] of this.entries.entries()) {
      if (!keepIds.has(id)) {
        entry.rig.dispose();
        this.entries.delete(id);
      }
    }
  }

  public upsertPlayer(snapshot: RemotePlayerSnapshot): void {
    const desiredSkin = normalizeSkinId(snapshot.skin);
    if (!this.hasSkin(desiredSkin)) {
      void this.ensureSkinLoaded(desiredSkin);
    }
    const proto = this.getProto(desiredSkin);
    if (!proto) return;
    const effectiveSkin = proto.skinId;

    const existing = this.entries.get(snapshot.id);
    if (existing) {
      existing.snapshot = { ...snapshot, skin: desiredSkin };
      if (existing.skinId !== effectiveSkin) {
        existing.rig.dispose();
        const nextRig = createPlayerRigInstance(proto, this.isSoftwareGl, this.sheepProto);
        nextRig.setPose(this.characterPose);
        nextRig.setSheepRiderPose(this.sheepRiderPose);
        nextRig.setSheepModelPose(this.sheepModelPose);
        nextRig.root.position.set(existing.renderX, existing.renderY, existing.renderZ);
        nextRig.root.rotation.y = existing.renderYaw;
        nextRig.updateNameTag(snapshot.name, snapshot.pain, snapshot.maxPain, snapshot.team);
        this.scene.add(nextRig.root);
        existing.rig = nextRig;
        existing.skinId = effectiveSkin;
      } else {
        existing.rig.updateNameTag(snapshot.name, snapshot.pain, snapshot.maxPain, snapshot.team);
      }
      return;
    }

    const rig = createPlayerRigInstance(proto, this.isSoftwareGl, this.sheepProto);
    rig.setPose(this.characterPose);
    rig.setSheepRiderPose(this.sheepRiderPose);
    rig.setSheepModelPose(this.sheepModelPose);
    rig.root.position.set(snapshot.x, snapshot.y, snapshot.z);
    rig.root.rotation.y = snapshot.yaw;
    rig.updateNameTag(snapshot.name, snapshot.pain, snapshot.maxPain, snapshot.team);
    this.scene.add(rig.root);

    this.entries.set(snapshot.id, {
      snapshot: { ...snapshot, skin: desiredSkin },
      skinId: effectiveSkin,
      rig,
      renderX: snapshot.x,
      renderY: snapshot.y,
      renderZ: snapshot.z,
      renderYaw: snapshot.yaw,
      renderPitch: snapshot.pitch,
      slimeUntil: 0,
      cryoUntil: 0,
    });
  }

  public removePlayer(playerId: string): void {
    const entry = this.entries.get(playerId);
    if (!entry) return;
    entry.rig.dispose();
    this.entries.delete(playerId);
  }

  public clearReplay(): void {
    for (const r of this.replayRigs.values()) {
      r.rig.dispose();
    }
    this.replayRigs.clear();
    for (const entry of this.entries.values()) {
      entry.rig.root.visible = true;
    }
  }

  public driveReplayFrame(
    actors: Map<string, ReplayActorPose>,
    hiddenActorId: string,
    dt: number,
  ): void {
    for (const entry of this.entries.values()) {
      entry.rig.root.visible = false;
    }

    const activeIds = new Set<string>();
    for (const [id, actor] of actors.entries()) {
      if (id === hiddenActorId) continue;
      activeIds.add(id);
      const skinId = normalizeSkinId(actor.skin);
      if (!this.hasSkin(skinId)) {
        void this.ensureSkinLoaded(skinId);
      }
      const proto = this.getProto(skinId);
      if (!proto) continue;
      const effectiveSkin = proto.skinId;
      let existing = this.replayRigs.get(id);
      if (!existing || existing.skinId !== effectiveSkin) {
        existing?.rig.dispose();
        const rig = createPlayerRigInstance(proto, this.isSoftwareGl, this.sheepProto);
        rig.setPose(this.characterPose);
        rig.setSheepRiderPose(this.sheepRiderPose);
        rig.setSheepModelPose(this.sheepModelPose);
        this.scene.add(rig.root);
        existing = { rig, skinId: effectiveSkin };
        this.replayRigs.set(id, existing);
      }

      const { rig } = existing;
      rig.root.visible = !actor.drivingCar && !actor.drivingDrone;
      rig.root.position.set(actor.x, actor.y, actor.z);
      rig.root.rotation.y = actor.yaw;
      rig.updateNameTag(actor.name, actor.pain, actor.maxPain);
      rig.updateAnimation(
        dt,
        Math.hypot(actor.vx, actor.vz),
        actor.crouching,
        actor.sprinting,
        actor.grounded,
        actor.pitch,
        actor.heldKind,
        actor.aiming,
        actor.eliminated,
        Boolean(actor.ridingSheep),
      );
    }

    for (const [id, entry] of this.replayRigs.entries()) {
      if (!activeIds.has(id)) {
        entry.rig.dispose();
        this.replayRigs.delete(id);
      }
    }

    this.updateSparks(dt);
  }

  public clearAll(): void {
    this.clearReplay();
    for (const entry of this.entries.values()) {
      entry.rig.dispose();
    }
    this.entries.clear();
  }

  public spawnImpactBurst(point: THREE.Vector3, isHeadshot: boolean): void {
    const count = isHeadshot ? 14 : 7;
    const color = isHeadshot ? 0xfbbf24 : 0xef4444;
    for (let i = 0; i < count; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: i % 2 === 0 ? color : 0xffffff,
        transparent: true,
        opacity: 0.95,
      });
      const mesh = new THREE.Mesh(this.sparkGeo, mat);
      mesh.position.copy(point);
      mesh.raycast = () => {};
      this.scene.add(mesh);
      const ang = Math.random() * Math.PI * 2;
      const spd = (isHeadshot ? 3.5 : 2.2) + Math.random() * 3.8;
      this.hitSparks.push({
        mesh,
        mat,
        vel: new THREE.Vector3(Math.cos(ang) * spd, 1.5 + Math.random() * 3.0, Math.sin(ang) * spd),
        age: 0,
        maxAge: isHeadshot ? 0.55 : 0.38,
      });
    }
  }

  public markBombStatusEffect(
    variantId: 'slime' | 'cryo',
    origin: THREE.Vector3,
    radius: number,
  ): void {
    const now = performance.now();
    const durationMs = variantId === 'slime' ? 2800 : 2800;
    const rSq = radius * radius;
    for (const entry of this.entries.values()) {
      if (entry.snapshot.eliminated || entry.snapshot.drivingCar || entry.snapshot.drivingDrone) continue;
      const dx = entry.renderX - origin.x;
      const dy = entry.renderY + 0.9 - origin.y;
      const dz = entry.renderZ - origin.z;
      if (dx * dx + dy * dy + dz * dz <= rSq) {
        if (variantId === 'slime') {
          entry.slimeUntil = Math.max(entry.slimeUntil, now + durationMs);
        } else {
          entry.cryoUntil = Math.max(entry.cryoUntil, now + durationMs);
        }
      }
    }
  }

  public update(
    dt: number,
    sampleZones?: (x: number, y: number, z: number) => { inSlime: boolean; inCryo: boolean },
  ): void {
    const now = performance.now();
    const posAlpha = 1 - Math.exp(-18 * dt);
    for (const entry of this.entries.values()) {
      const s = entry.snapshot;
      const jumpDist = Math.hypot(s.x - entry.renderX, s.z - entry.renderZ);
      if (jumpDist > 4.0) {
        entry.renderX = s.x;
        entry.renderY = s.y;
        entry.renderZ = s.z;
      } else {
        entry.renderX += (s.x - entry.renderX) * posAlpha;
        entry.renderY += (s.y - entry.renderY) * posAlpha;
        entry.renderZ += (s.z - entry.renderZ) * posAlpha;
      }
      entry.renderYaw = lerpAngle(entry.renderYaw, s.yaw, posAlpha);
      entry.renderPitch += (s.pitch - entry.renderPitch) * posAlpha;

      const vehicleHidden = Boolean(s.drivingCar || s.drivingDrone);
      entry.rig.root.visible = !vehicleHidden && !s.eliminated;
      entry.rig.root.position.set(entry.renderX, entry.renderY, entry.renderZ);
      entry.rig.root.rotation.y = entry.renderYaw;

      const zoneFlags = sampleZones ? sampleZones(entry.renderX, entry.renderY, entry.renderZ) : null;
      entry.rig.setSlimeEncased(
        !s.eliminated && !vehicleHidden && (Boolean(zoneFlags?.inSlime) || now < entry.slimeUntil),
      );
      entry.rig.setCryoEncased(
        !s.eliminated && !vehicleHidden && (Boolean(zoneFlags?.inCryo) || now < entry.cryoUntil),
      );

      const horizSpeed = Math.hypot(s.vx, s.vz);
      entry.rig.updateAnimation(
        dt,
        horizSpeed,
        s.crouching,
        s.sprinting,
        s.grounded,
        entry.renderPitch,
        s.heldKind,
        s.aiming,
        s.eliminated,
        s.ridingSheep,
        vehicleHidden,
      );
    }

    this.updateSparks(dt);
  }

  private updateSparks(dt: number): void {
    for (let i = this.hitSparks.length - 1; i >= 0; i--) {
      const sp = this.hitSparks[i];
      sp.age += dt;
      if (sp.age >= sp.maxAge) {
        sp.mesh.removeFromParent();
        sp.mat.dispose();
        this.hitSparks.splice(i, 1);
        continue;
      }
      sp.vel.y -= 12 * dt;
      sp.mesh.position.addScaledVector(sp.vel, dt);
      const t = sp.age / sp.maxAge;
      sp.mat.opacity = 1 - t;
      sp.mesh.scale.setScalar(1 - t * 0.5);
    }
  }

  public getRemoteSnapshots(): RemotePlayerSnapshot[] {
    return Array.from(this.entries.values()).map((e) => e.snapshot);
  }

  public raycastProjectile(
    origin: THREE.Vector3,
    direction: THREE.Vector3,
    maxDistance: number,
  ): RemotePlayerHit | null {
    let best: RemotePlayerHit | null = null;
    let bestDist = maxDistance;

    for (const entry of this.entries.values()) {
      if (entry.snapshot.eliminated || entry.snapshot.drivingCar || entry.snapshot.drivingDrone) continue;
      const { headRadius, bodyRadius } = entry.rig.getHitVolumes(
        _headCenter,
        _bodyStart,
        _bodyEnd,
      );

      // 1. Check Head Sphere first (prioritizes crisp headshots!)
      const headDist = rayIntersectSphere(origin, direction, _headCenter, headRadius, bestDist);
      if (headDist !== null && headDist <= bestDist) {
        const point = origin.clone().addScaledVector(direction, headDist);
        const normal = point.clone().sub(_headCenter);
        if (normal.lengthSq() > 1e-6) normal.normalize();
        else normal.copy(direction).negate();
        bestDist = headDist;
        best = {
          playerId: entry.snapshot.id,
          playerName: entry.snapshot.name,
          distance: headDist,
          point,
          normal,
          isHeadshot: true,
        };
      }

      // 2. Check Body Capsule
      const bodyHit = rayIntersectCapsule(
        origin,
        direction,
        _bodyStart,
        _bodyEnd,
        bodyRadius,
        bestDist,
      );
      if (bodyHit && bodyHit.dist < bestDist) {
        bestDist = bodyHit.dist;
        best = {
          playerId: entry.snapshot.id,
          playerName: entry.snapshot.name,
          distance: bodyHit.dist,
          point: origin.clone().addScaledVector(direction, bodyHit.dist),
          normal: bodyHit.normal,
          isHeadshot: false,
        };
      }
    }

    return best;
  }

  /**
   * Forgiving close-quarters melee hit detection (knife slash): checks precise ray first,
   * then slightly wider melee capsule/head volume so point-blank slashes connect reliably.
   */
  public raycastMelee(
    origin: THREE.Vector3,
    direction: THREE.Vector3,
    maxDistance: number,
    slashPad = 0.16,
  ): RemotePlayerHit | null {
    const exact = this.raycastProjectile(origin, direction, maxDistance);
    if (exact) return exact;

    let best: RemotePlayerHit | null = null;
    let bestDist = maxDistance;
    for (const entry of this.entries.values()) {
      if (entry.snapshot.eliminated || entry.snapshot.drivingCar || entry.snapshot.drivingDrone) continue;
      const { headRadius, bodyRadius } = entry.rig.getHitVolumes(
        _headCenter,
        _bodyStart,
        _bodyEnd,
      );

      const headDist = rayIntersectSphere(origin, direction, _headCenter, headRadius + slashPad * 0.75, bestDist);
      if (headDist !== null && headDist <= bestDist) {
        const point = origin.clone().addScaledVector(direction, headDist);
        bestDist = headDist;
        best = {
          playerId: entry.snapshot.id,
          playerName: entry.snapshot.name,
          distance: headDist,
          point,
          normal: direction.clone().negate(),
          isHeadshot: true,
        };
      }

      const bodyHit = rayIntersectCapsule(
        origin,
        direction,
        _bodyStart,
        _bodyEnd,
        bodyRadius + slashPad,
        bestDist,
      );
      if (bodyHit && bodyHit.dist < bestDist) {
        bestDist = bodyHit.dist;
        best = {
          playerId: entry.snapshot.id,
          playerName: entry.snapshot.name,
          distance: bodyHit.dist,
          point: origin.clone().addScaledVector(direction, bodyHit.dist),
          normal: bodyHit.normal,
          isHeadshot: false,
        };
      }
    }
    return best;
  }

  public dispose(): void {
    this.disposed = true;
    this.pendingSkinLoads.clear();
    this.clearAll();
    for (const sp of this.hitSparks) {
      sp.mesh.removeFromParent();
      sp.mat.dispose();
    }
    this.hitSparks = [];
    this.sparkGeo.dispose();
  }
}
