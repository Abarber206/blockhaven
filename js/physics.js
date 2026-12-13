// Tick-based (20 TPS) player physics with axis-separated AABB collision,
// step-up, sneak edge guard, swimming, flying, plus the DDA voxel raycaster.
import { B, SOLID, SLIP, CHUNK_HEIGHT, IS_WATER } from './world.js';

const EPS = 1e-7;

export class AABB {
  constructor(minX, minY, minZ, maxX, maxY, maxZ) {
    this.minX = minX; this.minY = minY; this.minZ = minZ;
    this.maxX = maxX; this.maxY = maxY; this.maxZ = maxZ;
  }
  offset(dx, dy, dz) {
    return new AABB(this.minX + dx, this.minY + dy, this.minZ + dz, this.maxX + dx, this.maxY + dy, this.maxZ + dz);
  }
  /** Grows the box in the direction of a movement vector (sweep volume). */
  expand(dx, dy, dz) {
    return new AABB(
      dx < 0 ? this.minX + dx : this.minX, dy < 0 ? this.minY + dy : this.minY, dz < 0 ? this.minZ + dz : this.minZ,
      dx > 0 ? this.maxX + dx : this.maxX, dy > 0 ? this.maxY + dy : this.maxY, dz > 0 ? this.maxZ + dz : this.maxZ,
    );
  }
  intersects(o) {
    return this.maxX > o.minX + EPS && this.minX < o.maxX - EPS
      && this.maxY > o.minY + EPS && this.minY < o.maxY - EPS
      && this.maxZ > o.minZ + EPS && this.minZ < o.maxZ - EPS;
  }
  // The clip functions treat `this` as a static obstacle and limit `box`'s motion along one axis.
  clipX(box, dx) {
    if (box.maxY <= this.minY + EPS || box.minY >= this.maxY - EPS || box.maxZ <= this.minZ + EPS || box.minZ >= this.maxZ - EPS) return dx;
    if (dx > 0 && box.maxX <= this.minX + EPS) { const d = this.minX - box.maxX; if (d < dx) dx = d; }
    else if (dx < 0 && box.minX >= this.maxX - EPS) { const d = this.maxX - box.minX; if (d > dx) dx = d; }
    return dx;
  }
  clipY(box, dy) {
    if (box.maxX <= this.minX + EPS || box.minX >= this.maxX - EPS || box.maxZ <= this.minZ + EPS || box.minZ >= this.maxZ - EPS) return dy;
    if (dy > 0 && box.maxY <= this.minY + EPS) { const d = this.minY - box.maxY; if (d < dy) dy = d; }
    else if (dy < 0 && box.minY >= this.maxY - EPS) { const d = this.maxY - box.minY; if (d > dy) dy = d; }
    return dy;
  }
  clipZ(box, dz) {
    if (box.maxX <= this.minX + EPS || box.minX >= this.maxX - EPS || box.maxY <= this.minY + EPS || box.minY >= this.maxY - EPS) return dz;
    if (dz > 0 && box.maxZ <= this.minZ + EPS) { const d = this.minZ - box.maxZ; if (d < dz) dz = d; }
    else if (dz < 0 && box.minZ >= this.maxZ - EPS) { const d = this.maxZ - box.minZ; if (d > dz) dz = d; }
    return dz;
  }
}

export const PLAYER_WIDTH = 0.6;
export const STAND_HEIGHT = 1.8;
export const SNEAK_HEIGHT = 1.5;
export const STAND_EYE = 1.62;
export const SNEAK_EYE = 1.27;

/**
 * Player physics. Constants follow classic block-game tick physics so walking is
 * ~4.3 b/s, sprinting ~5.6 b/s, sneaking ~1.3 b/s, jump apex ~1.25 blocks.
 */
export class Player {
  constructor(world) {
    this.world = world;
    this.pos = { x: 0, y: 0, z: 0 };
    this.prev = { x: 0, y: 0, z: 0 };
    this.vel = { x: 0, y: 0, z: 0 };
    this.onGround = false;
    this.collidedH = false;
    this.inWater = false;
    this.flying = false;
    this.crouched = false;
    this.sprinting = false;
    this.height = STAND_HEIGHT;
    this.eyeHeight = STAND_EYE;
    this.prevEye = STAND_EYE;
    this.stepHeight = 0.6;
    this.jumpTicks = 0;
    this.fallDistance = 0;
    this.walkDist = 0; this.prevWalk = 0;
    this.bob = 0; this.prevBob = 0;
    this.stepDist = 0; this.nextStep = 1;
    this.swimDist = 0;
  }

  setPosition(x, y, z) {
    this.pos.x = this.prev.x = x;
    this.pos.y = this.prev.y = y;
    this.pos.z = this.prev.z = z;
    this.vel.x = this.vel.y = this.vel.z = 0;
    this.fallDistance = 0;
  }

  box(x = this.pos.x, y = this.pos.y, z = this.pos.z, h = this.height) {
    const r = PLAYER_WIDTH / 2;
    return new AABB(x - r, y, z - r, x + r, y + h, z + r);
  }

  collisions(box) {
    const out = [];
    const x0 = Math.floor(box.minX), x1 = Math.floor(box.maxX);
    const y0 = Math.floor(box.minY), y1 = Math.floor(box.maxY);
    const z0 = Math.floor(box.minZ), z1 = Math.floor(box.maxZ);
    for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
      if (this.world.isSolidAt(x, y, z)) out.push(new AABB(x, y, z, x + 1, y + 1, z + 1));
    }
    return out;
  }

  collides(box) {
    for (const b of this.collisions(box)) if (b.intersects(box)) return true;
    return false;
  }

  /** Moves by (dx,dy,dz) with collision, step-up and the sneak edge guard. */
  move(dx, dy, dz) {
    if (this.onGround && this.crouched && !this.flying) {
      const step = 0.05, b0 = this.box();
      const shrink = (v) => (v < step && v >= -step ? 0 : v > 0 ? v - step : v + step);
      while (dx !== 0 && !this.collides(b0.offset(dx, -1, 0))) dx = shrink(dx);
      while (dz !== 0 && !this.collides(b0.offset(0, -1, dz))) dz = shrink(dz);
      while (dx !== 0 && dz !== 0 && !this.collides(b0.offset(dx, -1, dz))) { dx = shrink(dx); dz = shrink(dz); }
    }
    const odx = dx, ody = dy, odz = dz;
    const start = this.box();
    let box = start;
    const list = this.collisions(start.expand(dx, dy, dz));
    for (const b of list) dy = b.clipY(box, dy);
    box = box.offset(0, dy, 0);
    for (const b of list) dx = b.clipX(box, dx);
    box = box.offset(dx, 0, 0);
    for (const b of list) dz = b.clipZ(box, dz);
    box = box.offset(0, 0, dz);

    const grounded = this.onGround || (ody !== dy && ody < 0);
    if (this.stepHeight > 0 && grounded && (odx !== dx || odz !== dz)) {
      let sdx = odx, sdy = this.stepHeight, sdz = odz;
      let sbox = start;
      const list2 = this.collisions(start.expand(odx, sdy, odz));
      for (const b of list2) sdy = b.clipY(sbox, sdy);
      sbox = sbox.offset(0, sdy, 0);
      for (const b of list2) sdx = b.clipX(sbox, sdx);
      sbox = sbox.offset(sdx, 0, 0);
      for (const b of list2) sdz = b.clipZ(sbox, sdz);
      sbox = sbox.offset(0, 0, sdz);
      let down = -sdy;
      for (const b of list2) down = b.clipY(sbox, down);
      sbox = sbox.offset(0, down, 0);
      if (sdx * sdx + sdz * sdz > dx * dx + dz * dz + EPS) {
        dx = sdx; dz = sdz; dy = sdy + down; box = sbox;
      }
    }

    this.pos.x = (box.minX + box.maxX) / 2;
    this.pos.y = box.minY;
    this.pos.z = (box.minZ + box.maxZ) / 2;
    this.collidedH = odx !== dx || odz !== dz;
    const collidedV = ody !== dy;
    this.onGround = collidedV && ody < 0;
    if (odx !== dx) this.vel.x = 0;
    if (odz !== dz) this.vel.z = 0;
    if (collidedV) this.vel.y = 0;
  }

  /** Adds input acceleration relative to the view yaw (three.js: forward is -Z). */
  moveRelative(strafe, forward, accel, yaw) {
    let f = strafe * strafe + forward * forward;
    if (f < 1e-4) return;
    f = Math.sqrt(f);
    if (f < 1) f = 1;
    f = accel / f;
    strafe *= f; forward *= f;
    const s = Math.sin(yaw), c = Math.cos(yaw);
    this.vel.x += -forward * s + strafe * c;
    this.vel.z += -forward * c - strafe * s;
  }

  updateWater() {
    const b = this.box();
    const minY = b.minY + 0.4, maxY = b.maxY - 0.4;
    let inWater = false;
    const x0 = Math.floor(b.minX + 0.001), x1 = Math.floor(b.maxX - 0.001);
    const z0 = Math.floor(b.minZ + 0.001), z1 = Math.floor(b.maxZ - 0.001);
    for (let y = Math.floor(minY); y <= Math.floor(maxY) && !inWater; y++) {
      for (let z = z0; z <= z1 && !inWater; z++) for (let x = x0; x <= x1; x++) {
        const s = this.world.waterSurface(x, y, z);
        if (s >= 0 && minY < s) { inWater = true; break; }
      }
    }
    this.inWater = inWater;
  }

  /** Does the player's body overlap a block of this kind? */
  inBlock(id) {
    const b = this.box();
    for (let y = Math.floor(b.minY); y <= Math.floor(b.maxY - 0.001); y++)
      for (let z = Math.floor(b.minZ + 0.001); z <= Math.floor(b.maxZ - 0.001); z++)
        for (let x = Math.floor(b.minX + 0.001); x <= Math.floor(b.maxX - 0.001); x++) if (this.world.getBlock(x, y, z) === id) return true;
    return false;
  }

  /** Is a point (e.g. the camera) under the water surface? */
  pointInWater(x, y, z) {
    const s = this.world.waterSurface(Math.floor(x), Math.floor(y), Math.floor(z));
    return s >= 0 && y < s;
  }

  /**
   * One 50 ms physics tick.
   * input: { forward, strafe, jump, sneak, sprint, yaw, creative, autoJump, toggleFly }
   * Returns sound/feedback events.
   */
  tick(input) {
    const ev = { steps: [], land: null, splash: 0, swim: false, jump: false };
    this.prev.x = this.pos.x; this.prev.y = this.pos.y; this.prev.z = this.pos.z;
    this.prevWalk = this.walkDist; this.prevBob = this.bob; this.prevEye = this.eyeHeight;
    const wasInWater = this.inWater;
    const v = this.vel;
    if (Math.abs(v.x) < 0.003) v.x = 0;
    if (Math.abs(v.y) < 0.003) v.y = 0;
    if (Math.abs(v.z) < 0.003) v.z = 0;

    if (!input.creative) this.flying = false;
    else if (input.toggleFly) { this.flying = !this.flying; if (this.flying) v.y = 0; }

    // Crouch (stay crouched under low ceilings).
    if (input.sneak && !this.flying) this.crouched = true;
    else if (this.crouched && !this.collides(this.box(this.pos.x, this.pos.y, this.pos.z, STAND_HEIGHT))) this.crouched = false;
    this.height = this.crouched ? SNEAK_HEIGHT : STAND_HEIGHT;
    const eyeTarget = this.crouched ? SNEAK_EYE : STAND_EYE;
    this.eyeHeight += (eyeTarget - this.eyeHeight) * 0.5;

    // Sprint state persists until forward input stops or you hit a wall.
    let fwd = input.forward, str = input.strafe;
    if (input.sprint && fwd > 0 && !this.crouched && !this.collidedH && !input.noSprint) this.sprinting = true;
    if (fwd <= 0 || this.crouched || this.collidedH || input.noSprint) this.sprinting = false;
    fwd *= 0.98; str *= 0.98;
    if (this.crouched) { fwd *= 0.3; str *= 0.3; }

    if (!input.jump) this.jumpTicks = 0;
    if (this.jumpTicks > 0) this.jumpTicks--;

    // Cobwebs hold you: you crawl through slowly, and they break a fall.
    const web = !this.flying && this.inBlock(B.COBWEB);
    const webDrag = () => {
      if (!web) return;
      v.x *= 0.25; v.z *= 0.25;
      v.y = Math.max(-0.05, Math.min(v.y, 0.05));
      this.fallDistance = 0;
      this.sprinting = false;
    };

    if (this.flying) {
      if (input.jump) v.y += 0.15;
      if (input.sneak) v.y -= 0.15;
      this.moveRelative(str, fwd, this.sprinting ? 0.1 : 0.05, input.yaw);
      this.move(v.x, v.y, v.z);
      v.x *= 0.91; v.z *= 0.91; v.y *= 0.6;
      if (this.onGround) this.flying = false;
    } else if (this.inWater) {
      const oldY = this.pos.y;
      if (input.jump) v.y += 0.04;
      this.moveRelative(str, fwd, this.sprinting ? 0.03 : 0.02, input.yaw);
      webDrag();
      this.move(v.x, v.y, v.z);
      v.x *= 0.8; v.y *= 0.8; v.z *= 0.8;
      v.y -= 0.02;
      if (this.collidedH && !this.collides(this.box().offset(v.x, v.y + 0.6 - this.pos.y + oldY, v.z))) v.y = 0.3;
    } else {
      if (input.jump && this.onGround && this.jumpTicks === 0) {
        v.y = 0.42;
        if (this.sprinting) { v.x -= Math.sin(input.yaw) * 0.2; v.z -= Math.cos(input.yaw) * 0.2; }
        this.jumpTicks = 10;
        ev.jump = true;
      }
      // Ground friction depends on the block underfoot (ice is slippery); acceleration
      // scales with friction^3 so the top speed stays the same on every surface.
      const slip = this.onGround ? SLIP[this.blockBelow()] || 0.6 : 1;
      const friction = slip * 0.91;
      const accelScale = 0.162771 / (friction * friction * friction);
      const accel = this.onGround ? (this.sprinting ? 0.13 : 0.1) * accelScale : (this.sprinting ? 0.026 : 0.02);
      this.moveRelative(str, fwd, accel, input.yaw);
      const intentX = v.x, intentZ = v.z;
      webDrag();
      this.move(v.x, v.y, v.z);
      v.y = (v.y - 0.08) * 0.98;
      v.x *= friction; v.z *= friction;
      // Auto-jump: walking into a 1-block ledge with headroom above it.
      if (input.autoJump && this.onGround && this.collidedH && fwd > 0 && !this.crouched) {
        const len = Math.hypot(intentX, intentZ);
        if (len > 1e-4) {
          const ox = (intentX / len) * 0.6, oz = (intentZ / len) * 0.6;
          const b = this.box();
          if (this.collides(b.offset(ox, 0, oz)) && !this.collides(b.offset(ox, 1.01, oz)) && !this.collides(b.offset(0, 1.01, 0))) {
            v.y = 0.42;
          }
        }
      }
    }

    this.updateWater();
    if (web) this.fallDistance = 0;

    // Movement bookkeeping for bobbing, footsteps and swimming sounds.
    const hdx = this.pos.x - this.prev.x, hdz = this.pos.z - this.prev.z;
    const hd = Math.sqrt(hdx * hdx + hdz * hdz);
    const grounded = this.onGround && !this.flying;
    if (grounded) this.walkDist += hd * 0.6;
    this.bob += ((grounded ? Math.min(0.1, hd) : 0) - this.bob) * 0.4;

    if (grounded && !this.crouched) {
      this.stepDist += hd * 0.6;
      if (this.stepDist > this.nextStep) {
        this.nextStep = Math.floor(this.stepDist) + 1;
        const id = this.blockBelow();
        if (id !== B.AIR) ev.steps.push(id);
      }
    }
    if (this.inWater) {
      this.swimDist += Math.hypot(hd, this.pos.y - this.prev.y);
      if (this.swimDist > 1.6) { this.swimDist = 0; ev.swim = true; }
    }
    if (!wasInWater && this.inWater && v.y < -0.05) ev.splash = Math.min(1.4, -v.y * 2.2 + 0.3);

    // Fall tracking for landing sounds.
    const dyMoved = this.pos.y - this.prev.y;
    if (this.onGround || this.inWater || this.flying) {
      if (this.onGround && this.fallDistance > 0.6) {
        const id = this.blockBelow();
        if (id !== B.AIR) ev.land = { id, dist: this.fallDistance };
      }
      this.fallDistance = 0;
    } else if (dyMoved < 0) this.fallDistance -= dyMoved;

    return ev;
  }

  /** Pushes the player away horizontally (when hit). */
  knockback(dx, dz, strength = 0.4) {
    const l = Math.hypot(dx, dz) || 1;
    this.vel.x = this.vel.x / 2 + (dx / l) * strength;
    this.vel.z = this.vel.z / 2 + (dz / l) * strength;
    if (this.onGround) this.vel.y = Math.min(0.4, this.vel.y / 2 + strength);
  }

  blockBelow() {
    return this.world.getBlock(Math.floor(this.pos.x), Math.floor(this.pos.y - 0.2), Math.floor(this.pos.z));
  }
}

/**
 * Amanatides & Woo voxel traversal. Returns the first targetable block hit
 * within maxDist: { x, y, z, nx, ny, nz, dist, id } or null. Air and water are skipped.
 */
export function raycast(world, ox, oy, oz, dx, dy, dz, maxDist) {
  let x = Math.floor(ox), y = Math.floor(oy), z = Math.floor(oz);
  const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
  const stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0;
  const stepZ = dz > 0 ? 1 : dz < 0 ? -1 : 0;
  const tDeltaX = stepX ? Math.abs(1 / dx) : Infinity;
  const tDeltaY = stepY ? Math.abs(1 / dy) : Infinity;
  const tDeltaZ = stepZ ? Math.abs(1 / dz) : Infinity;
  let tMaxX = stepX > 0 ? (x + 1 - ox) * tDeltaX : stepX < 0 ? (ox - x) * tDeltaX : Infinity;
  let tMaxY = stepY > 0 ? (y + 1 - oy) * tDeltaY : stepY < 0 ? (oy - y) * tDeltaY : Infinity;
  let tMaxZ = stepZ > 0 ? (z + 1 - oz) * tDeltaZ : stepZ < 0 ? (oz - z) * tDeltaZ : Infinity;
  let nx = 0, ny = 0, nz = 0, t = 0;
  while (t <= maxDist) {
    if (y >= 0 && y < CHUNK_HEIGHT) {
      const id = world.getBlock(x, y, z);
      if (id !== B.AIR && !IS_WATER[id]) return { x, y, z, nx, ny, nz, dist: t, id };
    }
    if (tMaxX < tMaxY && tMaxX < tMaxZ) {
      x += stepX; t = tMaxX; tMaxX += tDeltaX; nx = -stepX; ny = 0; nz = 0;
    } else if (tMaxY < tMaxZ) {
      y += stepY; t = tMaxY; tMaxY += tDeltaY; nx = 0; ny = -stepY; nz = 0;
    } else {
      z += stepZ; t = tMaxZ; tMaxZ += tDeltaZ; nx = 0; ny = 0; nz = -stepZ;
    }
  }
  return null;
}

/**
 * Generic collision move for entities (no step-up, no sneak guard).
 * `b` is { pos:{x,y,z}, vel:{x,y,z}, w, h }. Updates pos and sets onGround / collidedH / collidedV.
 */
export function moveBody(world, b, dx, dy, dz) {
  const r = b.w / 2;
  let box = new AABB(b.pos.x - r, b.pos.y, b.pos.z - r, b.pos.x + r, b.pos.y + b.h, b.pos.z + r);
  const sweep = box.expand(dx, dy, dz);
  const list = [];
  const x0 = Math.floor(sweep.minX), x1 = Math.floor(sweep.maxX);
  const y0 = Math.floor(sweep.minY), y1 = Math.floor(sweep.maxY);
  const z0 = Math.floor(sweep.minZ), z1 = Math.floor(sweep.maxZ);
  for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
    if (world.isSolidAt(x, y, z)) list.push(new AABB(x, y, z, x + 1, y + 1, z + 1));
  }
  const ox = dx, oy = dy, oz = dz;
  for (const c of list) dy = c.clipY(box, dy);
  box = box.offset(0, dy, 0);
  for (const c of list) dx = c.clipX(box, dx);
  box = box.offset(dx, 0, 0);
  for (const c of list) dz = c.clipZ(box, dz);
  box = box.offset(0, 0, dz);
  b.pos.x = (box.minX + box.maxX) / 2;
  b.pos.y = box.minY;
  b.pos.z = (box.minZ + box.maxZ) / 2;
  b.collidedH = ox !== dx || oz !== dz;
  b.collidedV = oy !== dy;
  b.onGround = b.collidedV && oy < 0;
  if (ox !== dx) b.vel.x = 0;
  if (oz !== dz) b.vel.z = 0;
  if (oy !== dy) b.vel.y = 0;
}

export { SOLID };
