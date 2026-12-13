// Block-break debris: gravity-affected, camera-facing quads that sample a
// random 3x3-texel patch of the broken block's texture. One draw call.
import * as THREE from 'three';
import { BLOCKS, B, RENDER, IS_WATER } from './world.js';
import { TILE_UV, TILE } from './textures.js';

const MAX = 1600;
const GRAVITY = 16;    // blocks / s^2  (0.04 blocks / tick^2)
const DRAG_TICK = 0.98;

export class ParticleSystem {
  constructor(scene, atlas, world) {
    this.world = world;
    this.parts = [];
    this.pos = new Float32Array(MAX * 12);
    this.uv = new Float32Array(MAX * 8);
    this.col = new Float32Array(MAX * 12);
    const idx = new Uint16Array(MAX * 6);
    for (let i = 0; i < MAX; i++) {
      const b = i * 4;
      idx.set([b, b + 1, b + 2, b, b + 2, b + 3], i * 6);
    }
    const g = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage);
    this.uvAttr = new THREE.BufferAttribute(this.uv, 2).setUsage(THREE.DynamicDrawUsage);
    this.colAttr = new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('position', this.posAttr);
    g.setAttribute('uv', this.uvAttr);
    g.setAttribute('color', this.colAttr);
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.setDrawRange(0, 0);
    this.geo = g;
    this.mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({
      map: atlas, vertexColors: true, alphaTest: 0.5, side: THREE.DoubleSide,
      // Pull debris toward the camera in depth so quads resting on a block are not half-buried.
      polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6,
    }));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 3;
    scene.add(this.mesh);
  }

  _add(x, y, z, vx, vy, vz, tile, size, life, light, gravity = 1, whole = false) {
    if (this.parts.length >= MAX) this.parts.shift();
    this.last = null;
    const u0 = TILE_UV[tile * 4], v0 = TILE_UV[tile * 4 + 1], u1 = TILE_UV[tile * 4 + 2], v1 = TILE_UV[tile * 4 + 3];
    const du = (u1 - u0) / 16, dv = (v1 - v0) / 16;
    const ox = whole ? 0 : Math.floor(Math.random() * 13), oy = whole ? 0 : Math.floor(Math.random() * 13);
    const span = whole ? 16 : 3;
    const part = {
      x, y, z, vx, vy, vz, size, life, age: 0, light, onGround: false, g: gravity,
      uA: u0 + ox * du, vA: v0 + oy * dv, uB: u0 + (ox + span) * du, vB: v0 + (oy + span) * dv,
      glow: 0, wander: 0, bubble: false, shrink: false, phase: Math.random() * 6.28, tileId: tile,
    };
    this.parts.push(part);
    this.last = part;
    return part;
  }

  /** Torch flame: a small glowing fleck that rises and shrinks. */
  spawnFlame(x, y, z) {
    const p = this._add(x + (Math.random() - 0.5) * 0.05, y, z + (Math.random() - 0.5) * 0.05, (Math.random() - 0.5) * 0.05, 0.25 + Math.random() * 0.25, (Math.random() - 0.5) * 0.05,
      TILE.flame, 0.035 + Math.random() * 0.025, 0.35 + Math.random() * 0.3, 1, -0.01, true);
    p.glow = 1; p.shrink = true;
  }

  /** A wisp of smoke above a torch or a landing. */
  spawnSmoke(x, y, z, light = 1, size = 0.05) {
    const p = this._add(x, y, z, (Math.random() - 0.5) * 0.15, 0.35 + Math.random() * 0.3, (Math.random() - 0.5) * 0.15, TILE.smoke, size, 0.8 + Math.random() * 0.6, light, -0.02, true);
    p.shrink = true;
  }

  /** Kicked-up chips of the ground block (sprinting, landing, animals bolting). */
  spawnDust(x, y, z, id, light, n = 1, spread = 1) {
    if (!BLOCKS[id] || BLOCKS[id].side < 0 || BLOCKS[id].render === RENDER.CROSS) return;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * 6.283, sp = (0.4 + Math.random() * 0.9) * spread;
      this._add(x + Math.cos(a) * 0.15, y + 0.05, z + Math.sin(a) * 0.15, Math.cos(a) * sp, 0.6 + Math.random() * 1.2 * spread, Math.sin(a) * sp,
        this._tileFor(id), 0.025 + Math.random() * 0.03, 0.25 + Math.random() * 0.35, light);
    }
  }

  /** Water thrown up when something lands in it, or a raindrop hitting the ground. */
  spawnSplash(x, y, z, light, n = 6, power = 1, tile = TILE.water) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * 6.283, sp = (0.5 + Math.random() * 1.5) * power;
      this._add(x + Math.cos(a) * 0.2, y, z + Math.sin(a) * 0.2, Math.cos(a) * sp, (1.5 + Math.random() * 2.5) * power, Math.sin(a) * sp,
        tile, 0.02 + Math.random() * 0.025 * power, 0.25 + Math.random() * 0.35, light);
    }
  }

  /** An air bubble that wobbles up and pops at the surface. */
  spawnBubble(x, y, z, light) {
    const p = this._add(x, y, z, (Math.random() - 0.5) * 0.2, 0.6 + Math.random() * 0.5, (Math.random() - 0.5) * 0.2, TILE.bubble, 0.03 + Math.random() * 0.03, 2.5, light, -0.04, true);
    p.bubble = true; p.wander = 0.5;
  }

  /** A firefly: drifts about and blinks. */
  spawnFirefly(x, y, z) {
    const p = this._add(x, y, z, 0, 0, 0, TILE.firefly, 0.03, 5 + Math.random() * 4, 1, 0, true);
    p.glow = 1; p.wander = 1.2; p.blink = true;
  }

  /** Snowflakes knocked off, crumbs, etc. use the generic path; this counts live glowing flecks. */
  count(tile) { let n = 0; for (const p of this.parts) if (p.tileId === tile) n++; return n; }

  /** Soft rising smoke puff (animal deaths). */
  spawnPuff(x, y, z, tile) {
    this._add(x, y, z, (Math.random() - 0.5) * 0.6, 0.4 + Math.random() * 0.6, (Math.random() - 0.5) * 0.6,
      tile, 0.1 + Math.random() * 0.12, 0.5 + Math.random() * 0.5, 1, -0.15, true);
  }

  /** A heart that floats up and fades (courting or a fed animal). */
  spawnHeart(x, y, z) {
    this._add(x, y, z, (Math.random() - 0.5) * 0.3, 0.6 + Math.random() * 0.3, (Math.random() - 0.5) * 0.3,
      TILE.heart, 0.13, 0.9 + Math.random() * 0.3, 1, -0.02, true);
  }

  /** Small burst of an item's texture (eating). */
  spawnItemCrumbs(x, y, z, tile, light = 1) {
    for (let i = 0; i < 5; i++) {
      this._add(x, y, z, (Math.random() - 0.5) * 1.6, 1 + Math.random() * 1.5, (Math.random() - 0.5) * 1.6,
        tile, 0.035 + Math.random() * 0.03, 0.4 + Math.random() * 0.4, light);
    }
  }

  _tileFor(id) {
    const b = BLOCKS[id];
    if (b.render === RENDER.CROSS) return b.side;
    if (id === B.GRASS) return Math.random() < 0.5 ? b.top : b.bottom;
    return b.side;
  }

  /** 4x4x4 burst of debris from a broken block. */
  spawnBreak(bx, by, bz, id, light) {
    if (!BLOCKS[id] || BLOCKS[id].side < 0) return;
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) for (let k = 0; k < 4; k++) {
      const x = bx + (i + 0.5) / 4, y = by + (j + 0.5) / 4, z = bz + (k + 0.5) / 4;
      const sp = 1.6 + Math.random() * 2.2;
      const vx = (x - bx - 0.5) * sp + (Math.random() - 0.5) * 0.8;
      const vy = (y - by - 0.5) * sp + 1.2 + Math.random() * 1.8;
      const vz = (z - bz - 0.5) * sp + (Math.random() - 0.5) * 0.8;
      this._add(x, y, z, vx, vy, vz, this._tileFor(id), 0.04 + Math.random() * 0.045, 0.3 + Math.random() * 1.2, light);
    }
  }

  /** A couple of chips flying off the face being mined. */
  spawnHit(t, id, light) {
    if (!BLOCKS[id] || BLOCKS[id].side < 0) return;
    for (let n = 0; n < 2; n++) {
      const x = t.x + 0.5 + (t.nx ? t.nx * 0.53 : (Math.random() - 0.5) * 0.9);
      const y = t.y + 0.5 + (t.ny ? t.ny * 0.53 : (Math.random() - 0.5) * 0.9);
      const z = t.z + 0.5 + (t.nz ? t.nz * 0.53 : (Math.random() - 0.5) * 0.9);
      this._add(x, y, z,
        t.nx * 1.2 + (Math.random() - 0.5) * 1.2, t.ny * 1.2 + Math.random() * 1.5, t.nz * 1.2 + (Math.random() - 0.5) * 1.2,
        this._tileFor(id), 0.03 + Math.random() * 0.02, 0.25 + Math.random() * 0.45, light);
    }
  }

  _solid(x, y, z) {
    return this.world.isSolidAt(Math.floor(x), Math.floor(y), Math.floor(z));
  }

  update(dt, camera, brightness) {
    const drag = Math.pow(DRAG_TICK, dt * 20);
    const ground = Math.pow(0.7, dt * 20);
    const parts = this.parts;
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i];
      p.age += dt;
      if (p.age >= p.life) { parts[i] = parts[parts.length - 1]; parts.pop(); continue; }
      p.vy -= GRAVITY * p.g * dt;
      p.vx *= drag; p.vy *= drag; p.vz *= drag;
      if (p.wander) {
        const k = p.wander * dt;
        p.vx += (Math.random() - 0.5) * 6 * k; p.vy += (Math.random() - 0.5) * 3 * k; p.vz += (Math.random() - 0.5) * 6 * k;
        const damp = Math.pow(0.3, dt); p.vx *= damp; p.vz *= damp; if (!p.bubble) p.vy *= damp;
      }
      if (p.bubble && !IS_WATER[this.world.getBlock(Math.floor(p.x), Math.floor(p.y + 0.1), Math.floor(p.z))]) { p.age = p.life; }
      const s = p.size;
      let nx = p.x + p.vx * dt;
      if (this._solid(nx, p.y - s, p.z)) { p.vx = 0; nx = p.x; }
      p.x = nx;
      let ny = p.y + p.vy * dt;
      if (this._solid(p.x, ny - s, p.z)) {
        if (p.vy < 0) { p.onGround = true; ny = Math.floor(ny - s) + 1 + s; }
        else ny = p.y;
        p.vy = 0;
      } else p.onGround = false;
      p.y = ny;
      let nz = p.z + p.vz * dt;
      if (this._solid(p.x, p.y - s, nz)) { p.vz = 0; nz = p.z; }
      p.z = nz;
      if (p.onGround) { p.vx *= ground; p.vz *= ground; }
    }

    const e = camera.matrixWorld.elements;
    const rx = e[0], ry = e[1], rz = e[2], ux = e[4], uy = e[5], uz = e[6];
    const pos = this.pos, uv = this.uv, col = this.col;
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i], s = p.shrink ? p.size * (1 - 0.7 * p.age / p.life) : p.size;
      const o = i * 12, q = i * 8;
      const ax = (rx + ux) * s, ay = (ry + uy) * s, az = (rz + uz) * s;
      const bx = (rx - ux) * s, by = (ry - uy) * s, bz = (rz - uz) * s;
      pos[o] = p.x - ax; pos[o + 1] = p.y - ay; pos[o + 2] = p.z - az;
      pos[o + 3] = p.x + bx; pos[o + 4] = p.y + by; pos[o + 5] = p.z + bz;
      pos[o + 6] = p.x + ax; pos[o + 7] = p.y + ay; pos[o + 8] = p.z + az;
      pos[o + 9] = p.x - bx; pos[o + 10] = p.y - by; pos[o + 11] = p.z - bz;
      uv[q] = p.uA; uv[q + 1] = p.vA; uv[q + 2] = p.uB; uv[q + 3] = p.vA;
      uv[q + 4] = p.uB; uv[q + 5] = p.vB; uv[q + 6] = p.uA; uv[q + 7] = p.vB;
      const c = p.glow ? (p.blink ? 0.35 + 0.65 * Math.max(0, Math.sin(p.age * 2.2 + p.phase)) ** 2 : 1) * Math.min(1, (p.life - p.age) * 3)
        : Math.pow(p.light, 2.2) * brightness;
      for (let k = 0; k < 12; k++) col[o + k] = c;
    }
    this.geo.setDrawRange(0, parts.length * 6);
    if (parts.length) {
      this.posAttr.needsUpdate = true;
      this.uvAttr.needsUpdate = true;
      this.colAttr.needsUpdate = true;
    }
  }
}
