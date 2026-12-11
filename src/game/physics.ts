import * as THREE from 'three';
import type { LoadedMap } from './world';

export interface PlayerInput {
  forward: number; // -1..+1
  right: number;   // -1..+1
  vertical: number; // -1..+1 (used in noclip)
  sprint: boolean;
  crouch: boolean;
  jumpHeld: boolean;
  jumpJustPressed: boolean;
  yaw: number;     // radians
  speedMultiplier?: number;
  jumpMultiplier?: number;
}

export interface StepEvent {
  type: 'jump' | 'land';
}

// Pre-allocated math helpers for zero GC in simulation loop
const _capsuleSeg = new THREE.Line3();
const _capsuleBox = new THREE.Box3();
const _triPoint = new THREE.Vector3();
const _segPoint = new THREE.Vector3();
const _delta = new THREE.Vector3();
const _normal = new THREE.Vector3();
const _triNormal = new THREE.Vector3();
const _ray = new THREE.Ray();
const _rayOrigin = new THREE.Vector3();
const _down = new THREE.Vector3(0, -1, 0);
const _up = new THREE.Vector3(0, 1, 0);

export class FirstPersonController {
  public x = 0;
  public y = 2;
  public z = 0;
  public vx = 0;
  public vy = 0;
  public vz = 0;

  public grounded = false;
  public noclip = false;
  public crouching = false;
  public sprinting = false;
  public ridingSheep = false;
  public landingImpulse = 0;
  public walkCycle = 0;

  public static readonly RADIUS = 0.36;
  public static readonly STAND_HEIGHT = 1.72;
  public static readonly STAND_EYE_HEIGHT = 1.56;
  public static readonly CROUCH_HEIGHT = 1.06;
  public static readonly CROUCH_EYE_HEIGHT = 0.94;

  private static readonly CROUCH_SPEED = 2.6;
  private static readonly WALK_SPEED = 5.2;
  private static readonly SPRINT_SPEED = 9.4;
  private static readonly GROUND_RESPONSE = 16.0;
  private static readonly AIR_RESPONSE = 5.5;
  private static readonly GRAVITY = -22.5;
  private static readonly JUMP_VELOCITY = 8.4;
  private static readonly COYOTE_TIME = 0.11;
  private static readonly JUMP_BUFFER_TIME = 0.13;

  private spawnPoint = new THREE.Vector3(0, 3, 0);
  private coyoteTimer = 0;
  private jumpBufferTimer = 0;
  private jumpCutApplied = false;
  private microStunTimer = 0;

  public setSpawnPoint(point: THREE.Vector3): void {
    this.spawnPoint.copy(point);
    this.reset();
  }

  public reset(): void {
    this.x = this.spawnPoint.x;
    this.y = this.spawnPoint.y;
    this.z = this.spawnPoint.z;
    this.vx = 0;
    this.vy = 0;
    this.vz = 0;
    this.grounded = true;
    this.noclip = false;
    this.crouching = false;
    this.sprinting = false;
    this.ridingSheep = false;
    this.coyoteTimer = 0;
    this.jumpBufferTimer = 0;
    this.jumpCutApplied = false;
    this.microStunTimer = 0;
    this.landingImpulse = 0;
    this.walkCycle = 0;
  }

  public triggerMicroStun(duration = 0.28): void {
    this.microStunTimer = Math.max(this.microStunTimer, duration);
    this.landingImpulse = Math.max(this.landingImpulse, 0.08);
  }

  public applyImpulse(ix: number, iy: number, iz: number): void {
    if (this.noclip) return;
    this.vx += ix;
    this.vy += iy;
    this.vz += iz;
    if (iy > 0.5) {
      this.grounded = false;
    }
  }

  public getTargetEyeHeight(): number {
    if (this.ridingSheep) {
      return FirstPersonController.STAND_EYE_HEIGHT + 0.42;
    }
    return this.crouching
      ? FirstPersonController.CROUCH_EYE_HEIGHT
      : FirstPersonController.STAND_EYE_HEIGHT;
  }

  private getCurrentCapsuleHeight(): number {
    return this.crouching
      ? FirstPersonController.CROUCH_HEIGHT
      : FirstPersonController.STAND_HEIGHT;
  }

  private canStandUp(map: LoadedMap): boolean {
    const needed =
      FirstPersonController.STAND_HEIGHT - FirstPersonController.CROUCH_HEIGHT + 0.12;
    const probeY = this.y + FirstPersonController.CROUCH_HEIGHT - 0.08;
    const offsets = [0, 0.24, -0.24];

    for (const ox of offsets) {
      for (const oz of offsets) {
        if (Math.abs(ox) + Math.abs(oz) > 0.3) continue;
        _rayOrigin.set(this.x + ox, probeY, this.z + oz);
        _ray.set(_rayOrigin, _up);
        const hit = map.bvh.raycastFirst(_ray, THREE.DoubleSide);
        if (hit && hit.distance < needed) {
          return false;
        }
      }
    }
    return true;
  }

  /**
   * Voluntary phase-through nudge (in meters), bypassing all collisions and gravity.
   */
  public nudge(dx: number, dy: number, dz: number): void {
    this.noclip = true;
    this.grounded = false;
    this.vx = 0;
    this.vy = 0;
    this.vz = 0;
    this.x += dx;
    this.y += dy;
    this.z += dz;
  }

  public toggleNoclip(): boolean {
    this.noclip = !this.noclip;
    this.vx = 0;
    this.vy = 0;
    this.vz = 0;
    this.grounded = false;
    return this.noclip;
  }

  public step(dt: number, input: PlayerInput, map: LoadedMap, events: StepEvent[]): void {
    // Handle crouch state with headroom check when standing back up (cannot crouch while riding a sheep)
    if (this.ridingSheep) {
      this.crouching = false;
    } else if (input.crouch) {
      this.crouching = true;
    } else if (this.crouching) {
      if (this.noclip || this.canStandUp(map)) {
        this.crouching = false;
      }
    }

    this.sprinting = input.sprint && !this.crouching;

    if (this.noclip) {
      this.stepNoclip(dt, input);
      return;
    }

    if (input.jumpJustPressed) {
      this.jumpBufferTimer = FirstPersonController.JUMP_BUFFER_TIME;
    } else if (this.jumpBufferTimer > 0) {
      this.jumpBufferTimer = Math.max(0, this.jumpBufferTimer - dt);
    }

    if (!input.jumpHeld && this.vy > 3.2 && !this.jumpCutApplied) {
      this.vy *= 0.62;
      this.jumpCutApplied = true;
    }

    const subSteps = Math.min(6, Math.max(2, Math.ceil(dt / (1 / 120))));
    const subDt = dt / subSteps;

    for (let s = 0; s < subSteps; s++) {
      this.subStep(subDt, input, map, events);
    }

    if (this.microStunTimer > 0) {
      this.microStunTimer = Math.max(0, this.microStunTimer - dt);
    }

    const horizSpeed = Math.hypot(this.vx, this.vz);
    if (this.grounded && horizSpeed > 0.5) {
      const rate = this.ridingSheep ? 3.1 : this.sprinting ? 2.55 : this.crouching ? 1.65 : 2.15;
      this.walkCycle += dt * horizSpeed * rate;
    }

    this.landingImpulse = Math.max(0, this.landingImpulse - dt * 3.8);
  }

  private stepNoclip(dt: number, input: PlayerInput): void {
    const sinY = Math.sin(input.yaw);
    const cosY = Math.cos(input.yaw);
    let wishX = -sinY * input.forward + cosY * input.right;
    let wishZ = -cosY * input.forward - sinY * input.right;
    const wishLen = Math.hypot(wishX, wishZ);
    if (wishLen > 1e-5) {
      wishX /= wishLen;
      wishZ /= wishLen;
    }

    const speed = this.sprinting ? 10.5 : this.crouching ? 3.2 : 5.5;
    this.vx = wishX * speed;
    this.vz = wishZ * speed;
    this.vy = input.vertical * speed;

    this.x += this.vx * dt;
    this.y += this.vy * dt;
    this.z += this.vz * dt;
    this.grounded = false;
    this.landingImpulse = 0;
  }

  private subStep(dt: number, input: PlayerInput, map: LoadedMap, events: StepEvent[]): void {
    const wasGrounded = this.grounded;
    if (wasGrounded) {
      this.coyoteTimer = FirstPersonController.COYOTE_TIME;
    } else if (this.coyoteTimer > 0) {
      this.coyoteTimer = Math.max(0, this.coyoteTimer - dt);
    }

    if (this.jumpBufferTimer > 0 && this.coyoteTimer > 0) {
      this.vy =
        FirstPersonController.JUMP_VELOCITY *
        (this.ridingSheep ? 1.42 : 1.0) *
        (input.jumpMultiplier ?? 1);
      this.grounded = false;
      this.coyoteTimer = 0;
      this.jumpBufferTimer = 0;
      this.jumpCutApplied = false;
      events.push({ type: 'jump' });
    }

    const sinY = Math.sin(input.yaw);
    const cosY = Math.cos(input.yaw);
    let wishX = -sinY * input.forward + cosY * input.right;
    let wishZ = -cosY * input.forward - sinY * input.right;
    const wishLen = Math.hypot(wishX, wishZ);
    if (wishLen > 1e-5) {
      wishX /= wishLen;
      wishZ /= wishLen;
    }

    const baseMoveSpeed = this.crouching
      ? FirstPersonController.CROUCH_SPEED
      : this.sprinting
        ? FirstPersonController.SPRINT_SPEED
        : FirstPersonController.WALK_SPEED;
    const mountedSpeed = (this.ridingSheep ? baseMoveSpeed * 1.58 : baseMoveSpeed) * (input.speedMultiplier ?? 1);
    const moveSpeed = this.microStunTimer > 0 ? mountedSpeed * 0.35 : mountedSpeed;
    const targetVx = wishLen > 0 ? wishX * moveSpeed : 0;
    const targetVz = wishLen > 0 ? wishZ * moveSpeed : 0;

    const response = this.grounded
      ? FirstPersonController.GROUND_RESPONSE
      : wishLen > 0
        ? FirstPersonController.AIR_RESPONSE
        : 1.8;
    const alpha = 1 - Math.exp(-response * dt);
    this.vx += (targetVx - this.vx) * alpha;
    this.vz += (targetVz - this.vz) * alpha;
    if (wishLen === 0 && this.grounded && Math.hypot(this.vx, this.vz) < 0.08) {
      this.vx = 0;
      this.vz = 0;
    }

    const prevX = this.x;
    const prevY = this.y;
    const prevZ = this.z;

    const preImpactVy = this.vy;
    this.vy += FirstPersonController.GRAVITY * dt;
    this.x += this.vx * dt;
    this.y += this.vy * dt;
    this.z += this.vz * dt;

    const r = FirstPersonController.RADIUS;
    const minX = map.bounds.min.x + r + 0.35;
    const maxX = map.bounds.max.x - r - 0.35;
    const minZ = map.bounds.min.z + r + 0.35;
    const maxZ = map.bounds.max.z - r - 0.35;

    if (this.x < minX) {
      this.x = minX;
      if (this.vx < 0) this.vx = 0;
    } else if (this.x > maxX) {
      this.x = maxX;
      if (this.vx > 0) this.vx = 0;
    }
    if (this.z < minZ) {
      this.z = minZ;
      if (this.vz < 0) this.vz = 0;
    } else if (this.z > maxZ) {
      this.z = maxZ;
      if (this.vz > 0) this.vz = 0;
    }

    let hitGround = false;
    if (wasGrounded && this.vy <= 0.2) {
      _rayOrigin.set(this.x, this.y + 0.18, this.z);
      _ray.set(_rayOrigin, _down);
      const hit = map.bvh.raycastFirst(_ray, THREE.DoubleSide);
      if (hit && hit.distance <= 0.34) {
        const groundY = hit.point.y;
        if (groundY <= this.y + 0.08 && groundY >= this.y - 0.16) {
          this.y = groundY;
          this.vy = 0;
          hitGround = true;
        }
      }
    }

    const h = this.getCurrentCapsuleHeight();
    _capsuleSeg.start.set(this.x, this.y + r, this.z);
    _capsuleSeg.end.set(this.x, this.y + h - r, this.z);

    for (let pass = 0; pass < 3; pass++) {
      _capsuleBox.makeEmpty();
      _capsuleBox.expandByPoint(_capsuleSeg.start);
      _capsuleBox.expandByPoint(_capsuleSeg.end);
      _capsuleBox.expandByScalar(r + 0.25);

      map.bvh.shapecast({
        intersectsBounds: (box) => _capsuleBox.intersectsBox(box),
        intersectsTriangle: (tri) => {
          const dist = tri.closestPointToSegment(_capsuleSeg, _triPoint, _segPoint);
          if (dist >= r) return false;

          _delta.subVectors(_segPoint, _triPoint);
          const d = _delta.length();
          if (d > 1e-6) {
            _normal.copy(_delta).divideScalar(d);
          } else {
            tri.getNormal(_triNormal);
            // Orient DoubleSide triangle normal toward the player's pre-step position
            const toPrevX = prevX - _triPoint.x;
            const toPrevY = prevY + r - _triPoint.y;
            const toPrevZ = prevZ - _triPoint.z;
            if (toPrevX * _triNormal.x + toPrevY * _triNormal.y + toPrevZ * _triNormal.z < 0) {
              _triNormal.negate();
            }
            _normal.copy(_triNormal);
          }

          const pen = Math.min(r, r - d);
          _capsuleSeg.start.addScaledVector(_normal, pen);
          _capsuleSeg.end.addScaledVector(_normal, pen);

          if (_normal.y > 0.52) {
            hitGround = true;
            if (this.vy < 0) {
              this.vy = 0;
            }
          } else {
            const vn = this.vx * _normal.x + this.vy * _normal.y + this.vz * _normal.z;
            if (vn < 0) {
              this.vx -= vn * _normal.x;
              this.vy -= vn * _normal.y;
              this.vz -= vn * _normal.z;
            }
          }
          return false;
        },
      });
    }

    this.x = _capsuleSeg.start.x;
    this.y = _capsuleSeg.start.y - r;
    this.z = _capsuleSeg.start.z;

    if (hitGround) {
      const impact = -preImpactVy;
      if (!wasGrounded && impact > 1.5) {
        this.landingImpulse = Math.min(0.14, impact * 0.01);
        events.push({ type: 'land' });
      }
      this.grounded = true;
      this.jumpCutApplied = false;
    } else {
      this.grounded = false;
    }

    if (this.y < map.bounds.min.y - 6) {
      this.reset();
    }
  }
}
