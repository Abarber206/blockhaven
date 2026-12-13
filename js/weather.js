// Weather: clear spells, rain and thunderstorms (snow in cold or high places).
//
// The forecast comes from the world seed and the wall clock in five-minute periods, so every player
// on a server sees the same weather without any syncing; /weather overrides it for a while.
// Rain streaks and snowflakes fill a box around the camera and stop on the first solid block of
// their column, so it never rains indoors. The sky, sun, fog and clouds dim with the rain, and
// storms add lightning bolts, flashes and thunder that arrives later the farther away the bolt was.
import * as THREE from 'three';
import { BIOME, CHUNK_HEIGHT } from './world.js';
import { hash2i } from './noise.js';
import { TILE } from './textures.js';

const PERIOD_MS = 5 * 60 * 1000;
const N_RAIN = 2600, N_SNOW = 1800;
const R = 20;            // half-width of the precipitation box (blocks)
const SPAN = 2 * R + 1;

export class Weather {
  /** @param {object} o { scene, world, tex (from createTextures), audio, particles } */
  constructor({ scene, world, tex, audio, particles }) {
    this.world = world;
    this.audio = audio;
    this.particles = particles;
    this.seed = world.seed;
    this.override = null;     // { kind, until } from /weather
    this.rain = 0;            // 0..1 how much it is raining (eased)
    this.storm = 0;           // 0..1 thunderstorm strength (eased)
    this.snowy = 0;           // 0..1 how much the precipitation is snow (eased, by biome / altitude)
    this.flash = 0;           // lightning flash brightness, decays fast
    this.nextBolt = 8;
    this.boltLife = 0;
    this.roofed = false;      // the camera's column is covered (rain sounds muffled)

    // Column tops around the camera (first solid block from the sky), rebuilt when it moves a block.
    this.tops = new Int16Array(SPAN * SPAN);
    this.topsAt = { x: NaN, z: NaN };

    // Rain: short line segments, slanted with the wind.
    this.drops = new Float32Array(N_RAIN * 3); // x, y, z (world)
    const rg = new THREE.BufferGeometry();
    this.rainPos = new Float32Array(N_RAIN * 6);
    this.rainAttr = new THREE.BufferAttribute(this.rainPos, 3).setUsage(THREE.DynamicDrawUsage);
    rg.setAttribute('position', this.rainAttr);
    this.rainMesh = new THREE.LineSegments(rg, new THREE.LineBasicMaterial({ color: 0xa8bad8, transparent: true, opacity: 0, depthWrite: false }));
    this.rainMesh.frustumCulled = false;
    this.rainMesh.renderOrder = 5;
    scene.add(this.rainMesh);

    // Snow: soft points drifting down.
    this.flakes = new Float32Array(N_SNOW * 4); // x, y, z, phase
    const sg = new THREE.BufferGeometry();
    this.snowPos = new Float32Array(N_SNOW * 3);
    this.snowAttr = new THREE.BufferAttribute(this.snowPos, 3).setUsage(THREE.DynamicDrawUsage);
    sg.setAttribute('position', this.snowAttr);
    this.snowMesh = new THREE.Points(sg, new THREE.PointsMaterial({ color: 0xffffff, size: 0.11, map: makeFlakeTexture(), transparent: true, opacity: 0, depthWrite: false, alphaTest: 0.05 }));
    this.snowMesh.frustumCulled = false;
    this.snowMesh.renderOrder = 5;
    scene.add(this.snowMesh);

    // Lightning bolt: a jagged polyline with a few forks.
    this.boltPos = new Float32Array(64 * 6);
    const bg = new THREE.BufferGeometry();
    this.boltAttr = new THREE.BufferAttribute(this.boltPos, 3).setUsage(THREE.DynamicDrawUsage);
    bg.setAttribute('position', this.boltAttr);
    this.boltMesh = new THREE.LineSegments(bg, new THREE.LineBasicMaterial({ color: 0xf2f4ff, transparent: true, opacity: 1, fog: false, depthWrite: false }));
    this.boltMesh.frustumCulled = false;
    this.boltMesh.visible = false;
    this.boltMesh.renderOrder = 6;
    scene.add(this.boltMesh);

    this.seeded = false;
  }

  /** The forecast for the current five-minute period: 'clear', 'rain' or 'thunder'. */
  forecast(now = Date.now()) {
    if (this.override && now < this.override.until) return this.override.kind;
    this.override = null;
    const k = Math.floor(now / PERIOD_MS);
    const h = hash2i(this.seed ^ 0x51ed27, k, 7) >>> 0;
    if ((h & 1023) / 1024 >= 0.27) return 'clear';
    return ((h >>> 10) & 1023) / 1024 < 0.35 ? 'thunder' : 'rain';
  }

  /** Forces the weather for `seconds` (default five minutes). */
  set(kind, seconds = 300) {
    this.override = { kind, until: Date.now() + seconds * 1000 };
  }

  get kind() { return this.forecast(); }

  _top(x, z) {
    const i = (x - this.topsAt.x + R) + (z - this.topsAt.z + R) * SPAN;
    return i >= 0 && i < this.tops.length && Math.abs(x - this.topsAt.x) <= R && Math.abs(z - this.topsAt.z) <= R ? this.tops[i] : -1;
  }

  _refreshTops(cx, cz) {
    if (cx === this.topsAt.x && cz === this.topsAt.z) return;
    this.topsAt.x = cx; this.topsAt.z = cz;
    const w = this.world;
    for (let dz = -R; dz <= R; dz++) for (let dx = -R; dx <= R; dx++) {
      this.tops[(dx + R) + (dz + R) * SPAN] = w.topSolidY(cx + dx, cz + dz);
    }
  }

  _respawnDrop(i, cam, high) {
    const d = this.drops, o = i * 3;
    d[o] = cam.x + (Math.random() * 2 - 1) * R;
    d[o + 2] = cam.z + (Math.random() * 2 - 1) * R;
    d[o + 1] = cam.y + (high ? 4 + Math.random() * 14 : Math.random() * 18 - 4);
  }

  _respawnFlake(i, cam, high) {
    const f = this.flakes, o = i * 4;
    f[o] = cam.x + (Math.random() * 2 - 1) * R;
    f[o + 2] = cam.z + (Math.random() * 2 - 1) * R;
    f[o + 1] = cam.y + (high ? 6 + Math.random() * 10 : Math.random() * 16 - 4);
    f[o + 3] = Math.random() * 6.283;
  }

  /** Strength of the wind for swaying plants (1 is a calm day). */
  get wind() { return 1 + this.rain * 1.2 + this.storm * 1.2; }

  update(dt, cam, biome) {
    const kind = this.forecast();
    // Joining a world mid-storm starts in the storm; changes after that roll in over several seconds.
    const k = this.started ? 1 - Math.exp(-dt / 6) : 1;
    this.started = true;
    this.rain += ((kind === 'clear' ? 0 : 1) - this.rain) * k;
    this.storm += ((kind === 'thunder' ? 1 : 0) - this.storm) * k;
    const cold = biome === BIOME.SNOWY || cam.y > 96 ? 1 : 0;
    this.snowy += (cold - this.snowy) * (1 - Math.exp(-dt / 2));
    if (biome === BIOME.DESERT) this.rain *= 0.96; // the desert stays dry

    const cx = Math.floor(cam.x), cz = Math.floor(cam.z);
    this._refreshTops(cx, cz);
    this.roofed = this._top(cx, cz) > cam.y;
    if (!this.seeded) {
      for (let i = 0; i < N_RAIN; i++) this._respawnDrop(i, cam, false);
      for (let i = 0; i < N_SNOW; i++) this._respawnFlake(i, cam, false);
      this.seeded = true;
    }

    const rainAmt = this.rain * (1 - this.snowy), snowAmt = this.rain * this.snowy;
    this._updateRain(dt, cam, rainAmt);
    this._updateSnow(dt, cam, snowAmt);
    this._updateLightning(dt, cam);
  }

  _updateRain(dt, cam, amt) {
    const n = Math.floor(N_RAIN * amt);
    this.rainMesh.visible = n > 0;
    if (!n) return;
    this.rainMesh.material.opacity = 0.18 + 0.32 * amt;
    const d = this.drops, P = this.rainPos;
    const fall = 26 * dt, slant = 0.08 + this.storm * 0.12, len = 0.65;
    let splashes = 0;
    for (let i = 0; i < n; i++) {
      const o = i * 3;
      d[o + 1] -= fall;
      d[o] += fall * slant;
      // Wrap drops that left the box back in on the far side.
      if (d[o] - cam.x > R) d[o] -= 2 * R; else if (cam.x - d[o] > R) d[o] += 2 * R;
      if (d[o + 2] - cam.z > R) d[o + 2] -= 2 * R; else if (cam.z - d[o + 2] > R) d[o + 2] += 2 * R;
      const top = this._top(Math.floor(d[o]), Math.floor(d[o + 2]));
      if (d[o + 1] < top + 1 || d[o + 1] < cam.y - 14) {
        // A splash where it lands near the camera.
        if (d[o + 1] >= top && splashes < 3 && Math.random() < 0.12 && Math.abs(d[o] - cam.x) < 9 && Math.abs(d[o + 2] - cam.z) < 9 && this.particles) {
          const lt = this.world.lightAt(d[o], top + 1.2, d[o + 2]);
          this.particles.spawnSplash(d[o], top + 1.02, d[o + 2], lt * 0.85, 2, 0.45, TILE.snowflake); // pale droplets
          splashes++;
        }
        this._respawnDrop(i, cam, true);
      }
      const q = i * 6;
      P[q] = d[o]; P[q + 1] = d[o + 1]; P[q + 2] = d[o + 2];
      P[q + 3] = d[o] - slant * len; P[q + 4] = d[o + 1] + len; P[q + 5] = d[o + 2];
    }
    this.rainMesh.geometry.setDrawRange(0, n * 2);
    this.rainAttr.needsUpdate = true;
  }

  _updateSnow(dt, cam, amt) {
    const n = Math.floor(N_SNOW * amt);
    this.snowMesh.visible = n > 0;
    if (!n) return;
    this.snowMesh.material.opacity = 0.5 + 0.5 * amt;
    const f = this.flakes, P = this.snowPos;
    const t = performance.now() / 1000;
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      f[o + 1] -= (1.6 + (i % 7) * 0.12) * dt;
      f[o] += Math.sin(t * 0.9 + f[o + 3]) * 0.5 * dt + this.storm * 1.5 * dt;
      f[o + 2] += Math.cos(t * 0.7 + f[o + 3] * 1.3) * 0.5 * dt;
      if (f[o] - cam.x > R) f[o] -= 2 * R; else if (cam.x - f[o] > R) f[o] += 2 * R;
      if (f[o + 2] - cam.z > R) f[o + 2] -= 2 * R; else if (cam.z - f[o + 2] > R) f[o + 2] += 2 * R;
      const top = this._top(Math.floor(f[o]), Math.floor(f[o + 2]));
      if (f[o + 1] < top + 1 || f[o + 1] < cam.y - 12) this._respawnFlake(i, cam, true);
      P[i * 3] = f[o]; P[i * 3 + 1] = f[o + 1]; P[i * 3 + 2] = f[o + 2];
    }
    this.snowMesh.geometry.setDrawRange(0, n);
    this.snowAttr.needsUpdate = true;
  }

  _updateLightning(dt, cam) {
    this.flash = Math.max(0, this.flash - dt * 4.5);
    if (this.boltLife > 0) {
      this.boltLife -= dt;
      // The bolt flickers: on, off, on again, then fades.
      const t = this.boltLife;
      this.boltMesh.visible = t > 0 && !(t > 0.16 && t < 0.22);
      this.boltMesh.material.opacity = Math.min(1, t * 5);
    } else this.boltMesh.visible = false;
    if (this.storm < 0.6 || this.snowy > 0.5) return;
    if ((this.nextBolt -= dt) > 0) return;
    this.nextBolt = 6 + Math.random() * 18;
    this.strike(cam);
  }

  /** A lightning bolt somewhere around the camera, with its flash and (later) its thunder. */
  strike(cam) {
    const a = Math.random() * Math.PI * 2, dist = 25 + Math.random() * 70;
    const x = cam.x + Math.cos(a) * dist, z = cam.z + Math.sin(a) * dist;
    const ground = Math.max(this.world.topSolidY(Math.floor(x), Math.floor(z)), 30) + 1;
    const top = Math.min(CHUNK_HEIGHT - 8, 112);
    const P = this.boltPos;
    let n = 0;
    const seg = (x0, y0, z0, x1, y1, z1) => { if (n >= 64) return; P.set([x0, y0, z0, x1, y1, z1], n * 6); n++; };
    const zig = (sx, sy, sz, ey, steps, jitter, forks) => {
      let px = sx, py = sy, pz = sz;
      for (let i = 1; i <= steps; i++) {
        const ny = sy + ((ey - sy) * i) / steps;
        const nx = px + (Math.random() - 0.5) * jitter, nz = pz + (Math.random() - 0.5) * jitter;
        seg(px, py, pz, nx, ny, nz);
        if (forks > 0 && Math.random() < 0.25) zig(nx, ny, nz, ny - (py - ey) * 0.25, 4, jitter * 0.8, forks - 1);
        px = nx; py = ny; pz = nz;
      }
    };
    zig(x + (Math.random() - 0.5) * 6, top, z + (Math.random() - 0.5) * 6, ground, 18, 3.2, 2);
    this.boltMesh.geometry.setDrawRange(0, n * 2);
    this.boltAttr.needsUpdate = true;
    this.boltLife = 0.32;
    this.flash = 1;
    if (this.audio) {
      const d = Math.hypot(x - cam.x, z - cam.z);
      this.audio.play('thunder', { pos: { x, y: cam.y + 20, z }, vol: 1.1 - Math.min(0.6, d / 160), delay: d / 340 * 1.5, bus: 'ambient', vary: 0.08, ref: 60 });
    }
  }
}

function makeFlakeTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 16;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(8, 8, 0, 8, 8, 8);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.5, 'rgba(255,255,255,0.8)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 16, 16);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
