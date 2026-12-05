import * as THREE from 'three';
import {
  createPlayerRigInstance,
  DEFAULT_CHARACTER_POSE,
  loadCharacterPrototype,
  type CharacterPrototype,
  type PlayerRigInstance,
} from './playerModel';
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
  rig: PlayerRigInstance;
  renderX: number;
  renderY: number;
  renderZ: number;
  renderYaw: number;
  renderPitch: number;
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
  private isSoftwareGl: boolean;
  private proto: CharacterPrototype | null = null;
  private entries = new Map<string, RemotePlayerEntry>();
  private hitSparks: HitSpark[] = [];
  private sparkGeo = new THREE.SphereGeometry(0.032, 6, 6);
  private characterPose: HeldPose = { ...DEFAULT_CHARACTER_POSE };

  private constructor(scene: THREE.Scene, isSoftwareGl: boolean, proto: CharacterPrototype) {
    this.scene = scene;
    this.isSoftwareGl = isSoftwareGl;
    this.proto = proto;
  }

  public static async create(
    scene: THREE.Scene,
    maxAnisotropy: number,
    isSoftwareGl: boolean,
  ): Promise<RemotePlayerManager> {
    const proto = await loadCharacterPrototype(maxAnisotropy);
    return new RemotePlayerManager(scene, isSoftwareGl, proto);
  }

  public createLocalRig(): PlayerRigInstance | null {
    if (!this.proto) return null;
    const rig = createPlayerRigInstance(this.proto, this.isSoftwareGl);
    rig.setPose(this.characterPose);
    rig.root.visible = false;
    this.scene.add(rig.root);
    return rig;
  }

  public setCharacterPose(pose: HeldPose): void {
    this.characterPose = { ...pose };
    for (const entry of this.entries.values()) {
      entry.rig.setPose(this.characterPose);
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
    if (!this.proto) return;
    const existing = this.entries.get(snapshot.id);
    if (existing) {
      existing.snapshot = { ...snapshot };
      existing.rig.updateNameTag(snapshot.name, snapshot.pain, snapshot.maxPain);
      return;
    }

    const rig = createPlayerRigInstance(this.proto, this.isSoftwareGl);
    rig.setPose(this.characterPose);
    rig.root.position.set(snapshot.x, snapshot.y, snapshot.z);
    rig.root.rotation.y = snapshot.yaw;
    rig.updateNameTag(snapshot.name, snapshot.pain, snapshot.maxPain);
    this.scene.add(rig.root);

    this.entries.set(snapshot.id, {
      snapshot: { ...snapshot },
      rig,
      renderX: snapshot.x,
      renderY: snapshot.y,
      renderZ: snapshot.z,
      renderYaw: snapshot.yaw,
      renderPitch: snapshot.pitch,
    });
  }

  public removePlayer(playerId: string): void {
    const entry = this.entries.get(playerId);
    if (!entry) return;
    entry.rig.dispose();
    this.entries.delete(playerId);
  }

  public clearAll(): void {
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

  public update(dt: number): void {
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

      entry.rig.root.position.set(entry.renderX, entry.renderY, entry.renderZ);
      entry.rig.root.rotation.y = entry.renderYaw;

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
      );
    }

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
      if (entry.snapshot.eliminated) continue;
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

  public dispose(): void {
    this.clearAll();
    for (const sp of this.hitSparks) {
      sp.mesh.removeFromParent();
      sp.mat.dispose();
    }
    this.hitSparks = [];
    this.sparkGeo.dispose();
  }
}
