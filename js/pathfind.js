// A* over standable voxel cells, for walking animals.
//
// A node is a cell an animal's feet can occupy: its body (hc cells tall) fits, and it stands on a
// solid block or floats in a surface water cell. Moves are the 8 neighbours on the same level, a
// one-block step up, or a drop of up to `maxDrop` blocks. Diagonals never cut corners.
import { SOLID, B, IS_WATER } from './world.js';

const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
const SQRT2 = Math.SQRT2;

class Heap {
  constructor() { this.a = []; }
  get size() { return this.a.length; }
  push(n) {
    const a = this.a;
    let i = a.length;
    a.push(n);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p].f <= n.f) break;
      a[i] = a[p]; i = p;
    }
    a[i] = n;
  }
  pop() {
    const a = this.a, top = a[0], last = a.pop();
    if (a.length) {
      let i = 0;
      const n = a.length;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = -1, mf = last.f;
        if (l < n && a[l].f < mf) { m = l; mf = a[l].f; }
        if (r < n && a[r].f < mf) m = r;
        if (m < 0) break;
        a[i] = a[m]; i = m;
      }
      a[i] = last;
    }
    return top;
  }
}

export class Navigator {
  constructor(world) { this.world = world; }

  solid(x, y, z) { return SOLID[this.world.getBlock(x, y, z)] === 1; }

  /** Body of hc cells fits with its feet in (x, y, z). */
  clear(x, y, z, hc) {
    for (let k = 0; k < hc; k++) if (this.solid(x, y + k, z)) return false;
    return true;
  }

  /** 0: can't stand here, 1: on ground, 2: swimming at the surface. */
  stand(x, y, z, hc) {
    const w = this.world, id = w.getBlock(x, y, z);
    if (SOLID[id]) return 0;
    for (let k = 1; k < hc; k++) if (SOLID[w.getBlock(x, y + k, z)]) return 0;
    if (IS_WATER[id]) return IS_WATER[w.getBlock(x, y + 1, z)] ? 0 : 2;
    return SOLID[w.getBlock(x, y - 1, z)] ? 1 : 0;
  }

  /**
   * Like stand(), for a 2x2 footprint (cells x..x+1, z..z+1) used by bodies wider than a block:
   * every column must have room, and at least one must have floor (or surface water) under it.
   */
  standWide(x, y, z, hc) {
    let floor = 0, wet = 0;
    for (let i = 0; i < 4; i++) {
      const cx = x + (i & 1), cz = z + (i >> 1);
      if (!this.clear(cx, y, cz, hc)) return 0;
      const id = this.world.getBlock(cx, y, cz);
      if (IS_WATER[id]) wet++;
      else if (this.solid(cx, y - 1, cz)) floor++;
    }
    return floor ? 1 : wet ? 2 : 0;
  }

  /** Nearest standable y in a column around `y` (searching `up` above and `down` below), or null. */
  surface(x, y, z, hc, up = 3, down = 4, dry = true, wide = false) {
    for (let k = up; k >= -down; k--) {
      const s = wide ? this.standWide(x, y + k, z, hc) : this.stand(x, y + k, z, hc);
      if (s === 1 || (s === 2 && !dry)) return y + k;
    }
    return null;
  }

  /**
   * True when a square body (half-width r) can slide in a straight line between two points on
   * level y: every cell its footprint touches along the way must be standable ground.
   */
  straight(x0, z0, x1, z1, y, hc, r) {
    const dx = x1 - x0, dz = z1 - z0, len = Math.hypot(dx, dz);
    if (len < 0.01) return true;
    const steps = Math.ceil(len / 0.25);
    for (let i = 1; i <= steps; i++) {
      const t = i / steps, x = x0 + dx * t, z = z0 + dz * t;
      const ax = Math.floor(x - r), bx = Math.floor(x + r), az = Math.floor(z - r), bz = Math.floor(z + r);
      for (let cx = ax; cx <= bx; cx++) for (let cz = az; cz <= bz; cz++) {
        if (this.stand(cx, y, cz, hc) !== 1) return false;
      }
    }
    return true;
  }

  /**
   * Path from the start cell to within `near` cells of the target.
   * Returns { path: [{x,y,z}...] (excluding the start), complete, nodes } or null when the start is
   * boxed in. An incomplete path ends at the explored node closest to the target.
   */
  find(sx, sy, sz, tx, ty, tz, { hc = 1, maxNodes = 300, maxDrop = 3, waterCost = 4, near = 0, range = 40, wide = false } = {}) {
    // Footprint-aware cell tests: 1x1 for most animals, 2x2 for wide ones.
    const st = wide ? (x, y, z) => this.standWide(x, y, z, hc) : (x, y, z) => this.stand(x, y, z, hc);
    const cl = wide ? (x, y, z) => this.clear(x, y, z, hc) && this.clear(x + 1, y, z, hc) && this.clear(x, y, z + 1, hc) && this.clear(x + 1, y, z + 1, hc)
      : (x, y, z) => this.clear(x, y, z, hc);
    const bl = wide ? (x, y, z) => this.solid(x, y, z) || this.solid(x + 1, y, z) || this.solid(x, y, z + 1) || this.solid(x + 1, y, z + 1)
      : (x, y, z) => this.solid(x, y, z);
    const key = (x, y, z) => (x - sx + 256) | ((z - sz + 256) << 9) | ((y & 511) << 18);
    const h = (x, y, z) => {
      const ax = Math.abs(x - tx), az = Math.abs(z - tz);
      return Math.max(ax, az) + (SQRT2 - 1) * Math.min(ax, az) + Math.abs(y - ty) * 0.5;
    };
    const open = new Heap(), seen = new Map();
    const start = { x: sx, y: sy, z: sz, g: 0, f: h(sx, sy, sz), p: null, closed: false };
    open.push(start); seen.set(key(sx, sy, sz), start);
    let best = start, bestH = start.f, nodes = 0;
    const done = (n) => Math.max(Math.abs(n.x - tx), Math.abs(n.z - tz)) <= near && Math.abs(n.y - ty) <= 1;

    const add = (from, x, y, z, cost) => {
      if (Math.abs(x - sx) > range || Math.abs(z - sz) > range) return;
      const k = key(x, y, z), g = from.g + cost;
      let n = seen.get(k);
      if (n) {
        if (n.closed || g >= n.g) return;
        n.g = g; n.f = g + h(x, y, z); n.p = from;
      } else {
        n = { x, y, z, g, f: g + h(x, y, z), p: from, closed: false };
        seen.set(k, n);
      }
      open.push(n);
    };

    let goal = null;
    while (open.size && nodes < maxNodes) {
      const n = open.pop();
      if (n.closed) continue;
      n.closed = true;
      nodes++;
      if (done(n)) { goal = n; break; }
      const hn = n.f - n.g;
      if (hn < bestH) { bestH = hn; best = n; }
      const { x, y, z } = n;
      for (let i = 0; i < 8; i++) {
        const dx = DIRS[i][0], dz = DIRS[i][1], nx = x + dx, nz = z + dz;
        if (i >= 4) {
          // Diagonal: only on the level, and only when both side cells are open (no corner cutting).
          if (!cl(x + dx, y, z) || !cl(x, y, z + dz)) continue;
          const s = st(nx, y, nz);
          if (s) add(n, nx, y, nz, SQRT2 + (s === 2 ? waterCost : 0));
          continue;
        }
        let s = st(nx, y, nz);
        if (s) { add(n, nx, y, nz, 1 + (s === 2 ? waterCost : 0)); continue; }
        if (bl(nx, y, nz)) {
          // Step up one block when there is headroom above us.
          if (!bl(x, y + hc, z)) {
            s = st(nx, y + 1, nz);
            if (s) add(n, nx, y + 1, nz, 1.6 + (s === 2 ? waterCost : 0));
          }
          continue;
        }
        // Open air: walk off the edge and fall to the first floor below.
        if (!cl(nx, y, nz)) continue;
        for (let d = 1; d <= maxDrop; d++) {
          if (bl(nx, y - d, nz)) break;
          s = st(nx, y - d, nz);
          if (s) { add(n, nx, y - d, nz, 1 + d * 0.6 + (s === 2 ? waterCost : 0)); break; }
        }
      }
    }
    const end = goal || best;
    if (end === start) return { path: [], complete: !!goal, nodes };
    const path = [];
    for (let n = end; n && n !== start; n = n.p) path.push({ x: n.x, y: n.y, z: n.z });
    path.reverse();
    return { path, complete: !!goal, nodes };
  }
}
