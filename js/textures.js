// Procedural 16x16 pixel-art textures painted at runtime on offscreen canvases.
import * as THREE from 'three';
import { mulberry32 } from './noise.js';

export const TILE_SIZE = 16;
export const ATLAS_COLS = 16;
export const ATLAS_ROWS = 16;

const WOOL_COLORS = {
  white: [234, 236, 236], red: [176, 46, 38], orange: [240, 118, 19], yellow: [248, 198, 39],
  lime: [112, 185, 25], blue: [53, 57, 157], purple: [121, 42, 172], black: [22, 22, 26],
};
const GLASS_COLORS = {
  red: [190, 60, 55], orange: [230, 140, 50], yellow: [240, 215, 70], lime: [130, 200, 60],
  light_blue: [110, 170, 230], blue: [60, 80, 200], purple: [140, 70, 190], pink: [235, 140, 180],
};
/** Tool tiers: [light, mid, dark, outline] colours of the head. */
export const TOOL_TIERS = {
  wood: [[198, 158, 100], [160, 122, 72], [116, 86, 48], [70, 48, 24]],
  stone: [[170, 170, 170], [130, 130, 132], [94, 94, 96], [50, 50, 54]],
  iron: [[246, 246, 246], [208, 208, 212], [150, 150, 158], [70, 70, 78]],
  gold: [[255, 250, 172], [250, 212, 62], [202, 150, 30], [112, 72, 10]],
  diamond: [[196, 255, 250], [86, 224, 214], [32, 152, 154], [14, 70, 74]],
};
export const TOOL_TYPES = ['pickaxe', 'axe', 'shovel', 'sword'];

export const EGG_COLORS = {
  cow: [[68, 54, 38], [161, 161, 161]], pig: [[240, 165, 162], [219, 99, 95]],
  chicken: [[200, 200, 200], [220, 30, 30]], deer: [[138, 90, 43], [232, 210, 176]],
  squirrel: [[181, 84, 31], [242, 226, 200]], bear: [[91, 58, 34], [42, 26, 16]],
  butterfly: [[242, 140, 30], [26, 26, 26]],
  fish: [[120, 140, 90], [226, 120, 130]], bird: [[70, 110, 200], [214, 104, 52]],
};

export const MONSTER_EGG_COLORS = {
  spider: [[44, 36, 36], [176, 34, 34]], zombie: [[74, 112, 76], [64, 74, 132]],
  dripfang: [[112, 112, 116], [214, 156, 60]], gillback: [[58, 112, 92], [216, 96, 64]],
};

export const TILE_NAMES = [
  'grass_top', 'grass_side', 'dirt', 'stone', 'cobblestone', 'log_side', 'log_top', 'planks',
  'leaves', 'sand', 'glass', 'water', 'bedrock', 'coal_ore', 'iron_ore', 'gravel', 'bricks',
  'birch_log', 'birch_log_top', 'birch_planks', 'birch_leaves',
  'spruce_log', 'spruce_log_top', 'spruce_planks', 'spruce_leaves',
  'snow', 'snowy_grass_side', 'ice', 'sandstone_top', 'sandstone_side', 'sandstone_bottom',
  'stone_bricks', 'mossy_cobblestone', 'gold_ore', 'diamond_ore', 'clay', 'bookshelf',
  'crafting_table_top', 'crafting_table_side', 'crafting_table_front',
  'pumpkin_top', 'pumpkin_side', 'melon_top', 'melon_side', 'hay_top', 'hay_side',
  ...Object.keys(WOOL_COLORS).map((c) => `wool_${c}`),
  ...Object.keys(GLASS_COLORS).map((c) => `glass_${c}`),
  'poppy', 'dandelion', 'cornflower', 'allium', 'tulip_orange', 'tulip_pink', 'oxeye_daisy',
  'tall_grass', 'fern', 'dead_bush', 'mushroom_red', 'mushroom_brown',
  'beef', 'porkchop', 'chicken_meat', 'venison', 'apple',
  ...Object.keys(EGG_COLORS).map((c) => `egg_${c}`),
  'smoke',
  'stick', 'coal', 'iron_ingot', 'gold_ingot', 'diamond',
  'cooked_beef', 'cooked_porkchop', 'cooked_chicken', 'cooked_venison',
  'furnace_top', 'furnace_side', 'furnace_front',
  ...Object.keys(TOOL_TIERS).flatMap((t) => TOOL_TYPES.map((k) => `${t}_${k}`)),
  'heart',
  'raw_fish', 'cooked_fish', 'torch', 'flame', 'bubble', 'firefly', 'snowflake',
  // Caves, ruins and shores
  'cobweb', 'glowcap', 'sunstone', 'cave_moss', 'cave_moss_side', 'pot_top', 'pot_side', 'sunstone_lamp',
  'cattail', 'scale_shingles', 'cracked_stone_bricks',
  'silk', 'spoiled_meat', 'sunstone_shard', 'fang', 'scale', 'fang_blade',
  ...Object.keys(MONSTER_EGG_COLORS).map((c) => `egg_${c}`),
  'bucket', 'water_bucket',
];

/** Tile name -> atlas index. */
export const TILE = Object.freeze(Object.fromEntries(TILE_NAMES.map((n, i) => [n, i])));
export const TILE_COUNT = TILE_NAMES.length;
if (TILE_COUNT > ATLAS_COLS * ATLAS_ROWS) throw new Error('Texture atlas is full');

/**
 * UV rectangle (u0, v0, u1, v1) for each tile, pulled in by a fraction of a
 * texel so nearest sampling at a face edge never reads the neighbouring tile.
 */
export const TILE_UV = new Float32Array(TILE_COUNT * 4);
{
  const inset = 0.04 / TILE_SIZE;
  const tw = 1 / ATLAS_COLS, th = 1 / ATLAS_ROWS;
  for (let i = 0; i < TILE_COUNT; i++) {
    const col = i % ATLAS_COLS, row = Math.floor(i / ATLAS_COLS);
    TILE_UV[i * 4] = (col + inset) * tw;
    TILE_UV[i * 4 + 1] = 1 - (row + 1 - inset) * th; // canvas is flipped on upload (flipY)
    TILE_UV[i * 4 + 2] = (col + 1 - inset) * tw;
    TILE_UV[i * 4 + 3] = 1 - (row + inset) * th;
  }
}

// ---------------------------------------------------------------------------
// Tiny pixel painter
// ---------------------------------------------------------------------------
export class Pix {
  constructor(seed, w = 16, h = 16) {
    this.w = w; this.h = h;
    this.d = new Uint8ClampedArray(w * h * 4);
    this.r = mulberry32(seed);
  }
  set(x, y, c, f = 1, a = 255) {
    x = Math.floor(x); y = Math.floor(y);
    x = ((x % this.w) + this.w) % this.w;
    y = ((y % this.h) + this.h) % this.h;
    const i = (y * this.w + x) * 4;
    this.d[i] = c[0] * f; this.d[i + 1] = c[1] * f; this.d[i + 2] = c[2] * f; this.d[i + 3] = a;
  }
  /** Sets a pixel only inside the canvas (no wrapping); for sprites on transparent backgrounds. */
  dot(x, y, c, f = 1, a = 255) {
    x = Math.floor(x); y = Math.floor(y);
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    this.set(x, y, c, f, a);
  }
  alpha(x, y) { return this.d[(y * this.w + x) * 4 + 3]; }
  toCanvas() {
    const c = document.createElement('canvas');
    c.width = this.w; c.height = this.h;
    c.getContext('2d').putImageData(new ImageData(this.d, this.w, this.h), 0, 0);
    return c;
  }
}

/** Tileable value noise over a 16px period. Returns a function (x, y) -> [0, 1]. */
export function valueNoise(rand, cell) {
  const n = Math.max(1, Math.round(16 / cell));
  const g = new Float32Array(n * n);
  for (let i = 0; i < g.length; i++) g[i] = rand();
  return (x, y) => {
    const fx = x / cell, fy = y / cell;
    const x0 = Math.floor(fx), y0 = Math.floor(fy);
    let tx = fx - x0, ty = fy - y0;
    tx = tx * tx * (3 - 2 * tx); ty = ty * ty * (3 - 2 * ty);
    const xa = ((x0 % n) + n) % n, xb = (xa + 1) % n;
    const ya = ((y0 % n) + n) % n, yb = (ya + 1) % n;
    const a = g[ya * n + xa], b = g[ya * n + xb], c = g[yb * n + xa], d = g[yb * n + xb];
    const top = a + (b - a) * tx, bot = c + (d - c) * tx;
    return top + (bot - top) * ty;
  };
}

const quant = (f, step = 0.04) => Math.round(f / step) * step;
const each = (fn) => { for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) fn(x, y); };

const DIRT = [134, 96, 67];
const SNOW = [240, 244, 250];

// Nature tiles are painted from short hand-picked colour ramps (darkest..lightest) rather than
// random brightness, with light falling from the top-left: pebbles, blades and leaf clumps get a
// lit edge and a shadow, so they read as shapes instead of speckle.
const DIRT_PAL = [[64, 45, 30], [86, 61, 41], [107, 78, 53], [126, 94, 65], [148, 114, 81]];
const STONE_PAL = [[80, 80, 86], [99, 99, 105], [117, 117, 122], [133, 133, 137], [152, 152, 156]];
const GRASS_PAL = [[48, 80, 35], [64, 102, 43], [81, 122, 51], [99, 140, 59], [122, 159, 71]];
/** Picks from a ramp by a 0..1 value (clamped). */
const pick = (pal, v) => pal[Math.max(0, Math.min(pal.length - 1, Math.floor(v * pal.length)))];
const jit = (p) => 0.97 + p.r() * 0.06;
const rx = (p) => Math.floor(p.r() * 16);

function paintDirt(p) {
  const n = valueNoise(p.r, 4), n2 = valueNoise(p.r, 8);
  each((x, y) => p.set(x, y, pick(DIRT_PAL, 0.1 + n(x, y) * 0.4 + n2(x, y) * 0.22 + p.r() * 0.22), jit(p)));
  // Pebbles and clods: a lit top-left, a shadow under the bottom-right.
  for (let i = 0; i < 7; i++) {
    const x = rx(p), y = rx(p);
    p.set(x, y, DIRT_PAL[4]);
    if (p.r() < 0.6) p.set(x + 1, y, DIRT_PAL[3]);
    p.set(x + 1, y + 1, DIRT_PAL[0]);
  }
  for (let i = 0; i < 8; i++) p.set(rx(p), rx(p), DIRT_PAL[0]);
}

function paintStone(p) {
  const n1 = valueNoise(p.r, 8), n2 = valueNoise(p.r, 4);
  each((x, y) => p.set(x, y, pick(STONE_PAL, 0.12 + n1(x, y) * 0.36 + n2(x, y) * 0.3 + p.r() * 0.16), jit(p)));
  // Hairline cracks with a lit lip above them.
  for (let i = 0; i < 3; i++) {
    let x = rx(p), y = rx(p);
    const len = 2 + Math.floor(p.r() * 4);
    for (let k = 0; k < len; k++) {
      p.set(x, y, STONE_PAL[1]);
      if (p.r() < 0.7) p.set(x, y - 1, STONE_PAL[4]);
      x++;
      if (p.r() < 0.35) y += p.r() < 0.5 ? 1 : -1;
    }
  }
}

function paintOre(p, colors) {
  paintStone(p);
  const blobs = 4 + Math.floor(p.r() * 2);
  for (let b = 0; b < blobs; b++) {
    let x = 2 + Math.floor(p.r() * 12), y = 2 + Math.floor(p.r() * 12);
    const n = 4 + Math.floor(p.r() * 4);
    for (let i = 0; i < n; i++) {
      p.set(x, y, colors[Math.floor(p.r() * colors.length)]);
      x = Math.min(14, Math.max(1, x + Math.floor(p.r() * 3) - 1));
      y = Math.min(14, Math.max(1, y + Math.floor(p.r() * 3) - 1));
    }
  }
}

function paintCobble(p) {
  const pts = [];
  for (let i = 0; i < 10; i++) pts.push([p.r() * 16, p.r() * 16, 0.72 + p.r() * 0.3]);
  each((x, y) => {
    let d1 = 1e9, d2 = 1e9, best = 0;
    for (let i = 0; i < pts.length; i++) {
      let dx = Math.abs(x + 0.5 - pts[i][0]); dx = Math.min(dx, 16 - dx);
      let dy = Math.abs(y + 0.5 - pts[i][1]); dy = Math.min(dy, 16 - dy);
      const d = Math.hypot(dx, dy);
      if (d < d1) { d2 = d1; d1 = d; best = i; } else if (d < d2) d2 = d;
    }
    const edge = d2 - d1;
    let f = pts[best][2] * (0.92 + p.r() * 0.1);
    if (edge < 1.0) f = 0.42 + p.r() * 0.06;
    else if (edge < 1.8) f *= 0.82;
    else if (d1 < 1.6) f *= 1.06;
    p.set(x, y, [128, 128, 128], quant(f, 0.05));
  });
}

const OAK_BARK = [[50, 36, 21], [70, 51, 31], [90, 67, 41], [110, 84, 53], [130, 102, 65]];
const SPRUCE_BARK = [[34, 23, 14], [50, 35, 21], [66, 47, 29], [84, 61, 39], [102, 77, 51]];
/** Bark: ridges with dark grooves that wander side to side, lit on their left edge. */
function paintBark(p, pal, grooveEvery = 4) {
  const ph = p.r() * 6.28, ph2 = p.r() * 6.28, n = valueNoise(p.r, 4);
  each((x, y) => {
    const wob = Math.round(Math.sin((y / 16) * Math.PI * 2 + ph) * 0.9 + Math.sin((y / 16) * Math.PI * 4 + ph2) * 0.5);
    const u = (((x + wob) % grooveEvery) + grooveEvery) % grooveEvery;
    const v = (u === 0 ? 0.04 : u === 1 ? 0.8 : 0.4 + n(x, y) * 0.26) + (p.r() - 0.5) * 0.16;
    p.set(x, y, pick(pal, v), jit(p));
  });
  // A few breaks in the ridges.
  for (let i = 0; i < 3; i++) { const x = rx(p), y = rx(p); p.set(x, y, pal[0]); p.set(x, y + 1, pal[1]); }
}
function paintRings(p, bark, light, dark) {
  each((x, y) => {
    if (x === 0 || y === 0 || x === 15 || y === 15) { p.set(x, y, bark, quant(0.8 + p.r() * 0.2)); return; }
    const dx = x - 7.5, dy = y - 7.5;
    const d = Math.max(Math.abs(dx), Math.abs(dy)) * 0.65 + Math.hypot(dx, dy) * 0.35;
    const ring = Math.floor(d / 1.5) % 2 === 0;
    p.set(x, y, ring ? light : dark, quant(0.93 + p.r() * 0.1));
  });
}

function paintPlanks(p, base) {
  const rowF = [];
  for (let y = 0; y < 16; y++) rowF[y] = 0.9 + p.r() * 0.12;
  each((x, y) => {
    const board = y >> 2, ry = y & 3;
    let f = rowF[y] * (0.95 + p.r() * 0.07);
    if (ry === 3) f = 0.64 + p.r() * 0.05;
    else if (x === ((board * 5 + 3) & 15)) f *= 0.7;
    else if (p.r() < 0.06) f *= 0.88;
    p.set(x, y, base, quant(f, 0.03));
  });
}

const OAK_LEAF = [[30, 62, 25], [46, 89, 33], [64, 113, 42], [85, 135, 51], [110, 158, 65]];
const BIRCH_LEAF = [[56, 88, 33], [75, 111, 43], [95, 133, 53], [117, 153, 64], [143, 175, 82]];
const SPRUCE_LEAF = [[20, 45, 36], [30, 61, 46], [42, 77, 56], [56, 95, 68], [74, 114, 82]];
/**
 * Leaves: overlapping round clumps, each lit on its upper-left and shadowed at its lower-right rim.
 * Between clumps there are small gaps you can see through, or deep shade inside the canopy.
 */
function paintLeaves(p, pal, { grid = 4, rMin = 2.3, rMax = 3.3, gap = 0.8, needles = false } = {}) {
  // One clump per grid cell, placed at random inside it, so the canopy is even and its gaps small.
  const cs = [], cell = 16 / grid;
  for (let gy = 0; gy < grid; gy++) for (let gx = 0; gx < grid; gx++) {
    cs.push([(gx + 0.15 + p.r() * 0.7) * cell, (gy + 0.15 + p.r() * 0.7) * cell, rMin + p.r() * (rMax - rMin)]);
  }
  each((x, y) => {
    let best = -1, bx = 0, by = 0, br = 1;
    for (const [cx, cy, r] of cs) {
      const dx = ((x + 0.5 - cx + 24) % 16) - 8, dy = ((y + 0.5 - cy + 24) % 16) - 8;
      const h = 1 - Math.hypot(dx, dy) / r;
      if (h > best) { best = h; bx = dx; by = dy; br = r; }
    }
    if (best <= 0) {
      if (p.r() < gap) p.set(x, y, [0, 0, 0], 1, 0);
      else p.set(x, y, pal[0], jit(p));
      return;
    }
    let v = 0.3 + best * 0.45 - ((bx + by) / br) * 0.22 + (p.r() - 0.5) * 0.22;
    if (best < 0.18) v -= 0.25;               // the clump's rim
    if (needles && (x + 2 * y) % 3 === 0) v += 0.14; // fine needle strokes
    p.set(x, y, pick(pal, v), jit(p));
  });
  for (let i = 0; i < 5; i++) { const x = rx(p), y = rx(p); if (p.alpha(x, y)) p.set(x, y, pal[4]); }
}

function paintSand(p, base = [219, 206, 160]) {
  const n = valueNoise(p.r, 4);
  each((x, y) => {
    let f = 0.9 + n(x, y) * 0.08 + (p.r() - 0.5) * 0.09;
    const s = p.r();
    if (s < 0.05) f *= 0.86; else if (s < 0.08) f *= 1.05;
    p.set(x, y, base, quant(f, 0.03));
  });
}

function paintGlass(p, tint, interiorAlpha) {
  const frame = tint ? tint.map((c) => Math.min(255, c * 1.1 + 20)) : [214, 236, 244];
  const inner = tint || [182, 216, 234];
  each((x, y) => {
    const border = x === 0 || y === 0 || x === 15 || y === 15;
    if (border) p.set(x, y, frame, (x + y) % 2 ? 1 : 0.92, 235);
    else p.set(x, y, inner, 1, interiorAlpha);
  });
  const streak = (pts) => { for (const [x, y] of pts) p.set(x, y, [255, 255, 255], 1, 200); };
  streak([[2, 5], [3, 4], [4, 3], [5, 2]]);
  streak([[4, 5], [5, 4], [6, 3]]);
  streak([[10, 13], [11, 12], [12, 11], [13, 10]]);
}

/** Filled ellipse on a transparent sprite. color(x, y) returns [rgb, f] or null. */
function ellipse(p, cx, cy, rx, ry, color) {
  for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++) {
    for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++) {
      const dx = (x + 0.5 - cx) / rx, dy = (y + 0.5 - cy) / ry;
      if (dx * dx + dy * dy <= 1) {
        const c = color(x, y, dx, dy);
        if (c) p.dot(x, y, c[0], c[1] ?? 1);
      }
    }
  }
}

const STEM = [62, 120, 40];
function stem(p, x, top, bottom = 15) {
  for (let y = top; y <= bottom; y++) p.dot(x, y, STEM, 0.85 + p.r() * 0.2);
}
function leaf(p, x, y, dir) {
  p.dot(x + dir, y, STEM, 1.1); p.dot(x + dir * 2, y - 1, STEM, 1.15);
}

const PAINTERS = {
  grass_top(p) {
    const n1 = valueNoise(p.r, 8), n2 = valueNoise(p.r, 4);
    each((x, y) => p.set(x, y, pick(GRASS_PAL, 0.12 + n1(x, y) * 0.35 + n2(x, y) * 0.25 + p.r() * 0.18), jit(p)));
    // Blades: a lit tip with its own little shadow beneath it.
    for (let i = 0; i < 22; i++) {
      const x = rx(p), y = rx(p);
      p.set(x, y, GRASS_PAL[4]);
      p.set(x, y + 1, GRASS_PAL[1]);
      if (p.r() < 0.4) p.set(x + 1, y + 1, GRASS_PAL[2]);
    }
    for (let i = 0; i < 6; i++) p.set(rx(p), rx(p), GRASS_PAL[0]);
  },
  grass_side(p) {
    paintDirt(p);
    // Grass hangs over the edge in an uneven fringe, with the odd longer tuft, and shades the dirt.
    for (let x = 0; x < 16; x++) {
      let d = 3 + (p.r() < 0.45 ? 1 : 0);
      if (p.r() < 0.18) d += 2 + Math.floor(p.r() * 2);
      for (let y = 0; y < d; y++) {
        let k = y === 0 ? 4 : y === 1 ? 3 : y >= d - 1 ? 1 : 2;
        if (y > 1 && y < d - 1 && p.r() < 0.25) k += p.r() < 0.5 ? -1 : 1;
        p.set(x, y, GRASS_PAL[k], jit(p));
      }
      p.set(x, d, DIRT_PAL[0]);
      if (p.r() < 0.5) p.set(x, d + 1, DIRT_PAL[1]);
    }
  },
  dirt: paintDirt,
  stone: paintStone,
  cobblestone: paintCobble,
  log_side(p) { paintBark(p, OAK_BARK); },
  log_top(p) { paintRings(p, OAK_BARK[3], [182, 146, 92], [150, 116, 70]); },
  planks(p) { paintPlanks(p, [162, 130, 78]); },
  leaves(p) { paintLeaves(p, OAK_LEAF); },
  sand(p) { paintSand(p); },
  glass(p) { paintGlass(p, null, 26); },
  water(p) {
    each((x, y) => {
      const f = 0.86 + 0.08 * Math.sin((x / 16 + (2 * y) / 16) * Math.PI * 2) + (p.r() - 0.5) * 0.06;
      p.set(x, y, [46, 92, 204], quant(f), 185);
    });
  },
  bedrock(p) {
    const n = valueNoise(p.r, 4);
    each((x, y) => {
      const v = n(x, y) * 0.5 + p.r() * 0.5;
      const s = v < 0.3 ? 36 : v < 0.5 ? 68 : v < 0.7 ? 96 : 134;
      p.set(x, y, [s, s, s + 3]);
    });
  },
  coal_ore(p) { paintOre(p, [[34, 34, 34], [52, 52, 54], [22, 22, 22]]); },
  iron_ore(p) { paintOre(p, [[216, 176, 146], [194, 150, 116], [232, 204, 176]]); },
  gold_ore(p) { paintOre(p, [[252, 222, 70], [214, 170, 30], [255, 244, 160]]); },
  diamond_ore(p) { paintOre(p, [[100, 232, 222], [40, 178, 180], [200, 255, 250]]); },
  gravel(p) {
    const pal = [[128, 122, 118], [104, 98, 96], [148, 140, 136], [86, 82, 82], [122, 112, 102], [162, 154, 148]];
    const n = valueNoise(p.r, 2);
    each((x, y) => {
      const k = Math.min(pal.length - 1, Math.floor((n(x, y) * 0.6 + p.r() * 0.4) * pal.length));
      p.set(x, y, pal[k], 0.92 + p.r() * 0.1);
    });
  },
  bricks(p) {
    const mortar = [176, 168, 158];
    const brickF = {};
    each((x, y) => {
      const row = y >> 2, ry = y & 3;
      const bx = (x + (row & 1) * 4) & 15;
      if (ry === 3 || (bx & 7) === 7) { p.set(x, y, mortar, 0.9 + p.r() * 0.1); return; }
      const id = row * 2 + (bx >> 3);
      if (!(id in brickF)) brickF[id] = 0.82 + p.r() * 0.2;
      let f = brickF[id] * (0.92 + p.r() * 0.1);
      if (ry === 0) f *= 1.08;
      p.set(x, y, [150, 74, 58], quant(f, 0.03));
    });
  },
  birch_log(p) {
    // Papery white bark with dark horizontal marks, each softly shadowed underneath, and a knot or two.
    const pal = [[150, 146, 136], [188, 184, 174], [212, 210, 200], [230, 228, 220]];
    const n = valueNoise(p.r, 8);
    each((x, y) => p.set(x, y, pick(pal, 0.3 + n(x, y) * 0.45 + p.r() * 0.25), jit(p)));
    for (let i = 0; i < 9; i++) {
      const y = rx(p), x = rx(p), len = 2 + Math.floor(p.r() * 3);
      for (let k = 0; k < len; k++) {
        p.set(x + k, y, [40, 38, 34], 0.9 + p.r() * 0.3);
        p.set(x + k, y + 1, pal[0]);
        p.set(x + k, y - 1, pal[3]);
      }
    }
    for (let i = 0; i < 2; i++) {
      const x = rx(p), y = rx(p);
      p.set(x, y, [34, 32, 28]); p.set(x + 1, y, [52, 48, 42]); p.set(x, y + 1, [60, 56, 50]);
      p.set(x - 1, y, pal[0]); p.set(x + 2, y, pal[0]);
    }
  },
  birch_log_top(p) { paintRings(p, [216, 214, 204], [206, 190, 140], [180, 164, 114]); },
  birch_planks(p) { paintPlanks(p, [198, 180, 124]); },
  birch_leaves(p) { paintLeaves(p, BIRCH_LEAF, { rMin: 2.1, rMax: 3.1, gap: 0.75 }); },
  spruce_log(p) { paintBark(p, SPRUCE_BARK, 3); },
  spruce_log_top(p) { paintRings(p, [62, 44, 26], [132, 100, 60], [108, 80, 46]); },
  spruce_planks(p) { paintPlanks(p, [116, 86, 52]); },
  spruce_leaves(p) { paintLeaves(p, SPRUCE_LEAF, { grid: 5, rMin: 1.9, rMax: 2.6, gap: 0.55, needles: true }); },
  snow(p) {
    each((x, y) => {
      const s = p.r();
      p.set(x, y, s < 0.12 ? [216, 228, 244] : SNOW, quant(0.96 + p.r() * 0.05, 0.02));
    });
  },
  snowy_grass_side(p) {
    paintDirt(p);
    for (let x = 0; x < 16; x++) {
      const depth = 3 + (p.r() < 0.5 ? 1 : 0) + (p.r() < 0.25 ? 1 : 0);
      for (let y = 0; y < depth; y++) p.set(x, y, y === depth - 1 ? [214, 224, 236] : SNOW, quant(0.95 + p.r() * 0.05));
    }
  },
  ice(p) {
    each((x, y) => p.set(x, y, [150, 190, 245], quant(0.95 + p.r() * 0.08), 185));
    for (let i = 0; i < 4; i++) {
      let x = Math.floor(p.r() * 16), y = Math.floor(p.r() * 16);
      for (let k = 0; k < 6; k++) { p.set(x, y, [230, 244, 255], 1, 220); x += p.r() < 0.5 ? 1 : 0; y += 1; }
    }
  },
  sandstone_top(p) { paintSand(p, [222, 210, 166]); },
  sandstone_side(p) {
    each((x, y) => {
      let f = 0.92 + (p.r() - 0.5) * 0.06;
      if (y < 3) f *= 1.06;
      if (y === 3 || y === 12) f *= 0.86;
      if (y > 12) f *= 0.96 + ((x + y) % 3 === 0 ? -0.05 : 0);
      p.set(x, y, [216, 202, 156], quant(f, 0.03));
    });
  },
  sandstone_bottom(p) { paintSand(p, [206, 192, 146]); },
  stone_bricks(p) {
    each((x, y) => {
      const row = y >> 3, ry = y & 7;
      const bx = (x + (row & 1) * 8) & 15;
      if (ry === 7 || bx === 15) { p.set(x, y, [74, 74, 76], 0.95 + p.r() * 0.1); return; }
      let f = 0.86 + (p.r() - 0.5) * 0.12;
      if (ry === 0 || bx === 0) f *= 1.12;
      if (ry === 6 || bx === 14) f *= 0.88;
      p.set(x, y, [124, 124, 126], quant(f, 0.04));
    });
  },
  mossy_cobblestone(p) {
    paintCobble(p);
    const n = valueNoise(p.r, 4);
    each((x, y) => { if (n(x, y) > 0.55 && p.r() < 0.85) p.set(x, y, [72, 112, 52], quant(0.8 + p.r() * 0.3)); });
  },
  clay(p) { each((x, y) => p.set(x, y, [160, 166, 180], quant(0.94 + (p.r() - 0.5) * 0.08, 0.02))); },
  bookshelf(p) {
    paintPlanks(p, [162, 130, 78]);
    const shelves = [[2, 6], [9, 13]];
    const colors = [[120, 30, 28], [40, 60, 130], [40, 100, 50], [110, 70, 40], [140, 120, 50], [80, 40, 90]];
    for (const [y0, y1] of shelves) {
      let x = 1;
      while (x < 15) {
        const w = 1 + (p.r() < 0.6 ? 1 : 0);
        const c = colors[Math.floor(p.r() * colors.length)];
        const top = y0 + Math.floor(p.r() * 2);
        for (let xx = x; xx < Math.min(15, x + w); xx++) {
          for (let y = top; y <= y1; y++) p.set(xx, y, c, y === top ? 1.25 : 0.9 + p.r() * 0.15);
        }
        x += w;
      }
      for (let xx = 0; xx < 16; xx++) p.set(xx, y1 + 1, [96, 74, 44]);
    }
  },
  crafting_table_top(p) {
    paintPlanks(p, [170, 136, 82]);
    each((x, y) => {
      if (x === 0 || y === 0 || x === 15 || y === 15) p.set(x, y, [96, 70, 40]);
      else if (x === 5 || x === 10 || y === 5 || y === 10) p.set(x, y, [120, 90, 54]);
    });
  },
  crafting_table_side(p) {
    paintPlanks(p, [162, 130, 78]);
    for (let x = 0; x < 16; x++) for (let y = 0; y < 3; y++) p.set(x, y, [120, 92, 54], 0.95 + p.r() * 0.1);
    // saw blade and hammer silhouettes
    for (let x = 3; x < 9; x++) p.set(x, 7, [160, 160, 168]);
    for (let x = 3; x < 9; x += 2) p.set(x, 8, [130, 130, 138]);
    p.set(9, 7, [90, 60, 30]); p.set(10, 7, [90, 60, 30]);
    for (let y = 6; y < 13; y++) p.set(12, y, [90, 60, 30]);
    p.set(11, 6, [120, 120, 128]); p.set(13, 6, [120, 120, 128]); p.set(12, 5, [120, 120, 128]);
  },
  crafting_table_front(p) {
    PAINTERS.crafting_table_side(p);
    for (let y = 9; y < 13; y++) for (let x = 3; x < 7; x++) p.set(x, y, [70, 50, 30]);
  },
  pumpkin_top(p) {
    each((x, y) => p.set(x, y, [222, 132, 30], quant(0.9 + p.r() * 0.12)));
    for (let y = 6; y < 10; y++) for (let x = 7; x < 9; x++) p.set(x, y, [90, 110, 40]);
  },
  pumpkin_side(p) {
    each((x, y) => p.set(x, y, [222, 132, 30], quant((x % 4 === 0 ? 0.78 : 0.95) + p.r() * 0.08)));
  },
  melon_top(p) {
    each((x, y) => {
      const ring = Math.floor(Math.hypot(x - 7.5, y - 7.5) / 2) % 2 === 0;
      p.set(x, y, ring ? [120, 168, 46] : [96, 140, 34], quant(0.92 + p.r() * 0.1));
    });
  },
  melon_side(p) {
    each((x, y) => p.set(x, y, (x % 4 < 2) ? [116, 164, 44] : [86, 128, 30], quant(0.9 + p.r() * 0.12)));
  },
  hay_top(p) {
    each((x, y) => {
      const d = Math.max(Math.abs(x - 7.5), Math.abs(y - 7.5));
      p.set(x, y, [204, 172, 62], quant((d > 6 ? 0.8 : 0.95) + (p.r() - 0.5) * 0.14));
    });
  },
  hay_side(p) {
    each((x, y) => {
      if (y === 3 || y === 12) { p.set(x, y, [120, 50, 30], 0.9 + p.r() * 0.15); return; }
      p.set(x, y, [204, 172, 62], quant((x % 2 ? 0.88 : 1) + (p.r() - 0.5) * 0.12));
    });
  },
  // ---- plants (transparent background)
  poppy(p) {
    stem(p, 7, 6); leaf(p, 7, 11, -1); leaf(p, 7, 9, 1);
    ellipse(p, 7.5, 4.5, 3, 2.4, () => [[200, 30, 30], 0.9 + p.r() * 0.2]);
    p.dot(7, 4, [30, 20, 20]); p.dot(8, 4, [30, 20, 20]);
  },
  dandelion(p) {
    stem(p, 7, 8); leaf(p, 7, 12, -1); leaf(p, 7, 13, 1);
    ellipse(p, 7.5, 6.5, 2.2, 2.2, () => [[250, 214, 40], 0.9 + p.r() * 0.2]);
  },
  cornflower(p) {
    stem(p, 7, 7); leaf(p, 7, 11, 1);
    ellipse(p, 7.5, 5, 2.8, 2.2, (x, y) => [((x + y) % 2) ? [70, 100, 220] : [40, 70, 190], 1]);
  },
  allium(p) {
    stem(p, 7, 7); leaf(p, 7, 12, -1);
    ellipse(p, 7.5, 4.5, 3.2, 3.2, () => [[170, 100, 220], 0.85 + p.r() * 0.3]);
  },
  tulip_orange(p) {
    stem(p, 7, 7); leaf(p, 7, 11, -1); leaf(p, 7, 12, 1);
    for (let y = 3; y < 8; y++) for (let x = 6; x < 10; x++) if (!(y === 3 && (x === 7 || x === 8))) p.dot(x, y, [240, 120, 30], 0.9 + p.r() * 0.2);
  },
  tulip_pink(p) {
    stem(p, 7, 7); leaf(p, 7, 11, -1); leaf(p, 7, 12, 1);
    for (let y = 3; y < 8; y++) for (let x = 6; x < 10; x++) if (!(y === 3 && (x === 7 || x === 8))) p.dot(x, y, [240, 150, 190], 0.9 + p.r() * 0.2);
  },
  oxeye_daisy(p) {
    stem(p, 7, 8); leaf(p, 7, 12, 1);
    ellipse(p, 7.5, 5.5, 3.4, 3.4, (x, y, dx, dy) => (dx * dx + dy * dy < 0.18 ? [[240, 200, 40], 1] : [[245, 245, 240], 0.92 + p.r() * 0.08]));
  },
  tall_grass(p) {
    for (let i = 0; i < 9; i++) {
      const x0 = 1 + Math.floor(p.r() * 14), h = 5 + Math.floor(p.r() * 10), lean = (p.r() - 0.5) * 0.4;
      for (let k = 0; k < h; k++) p.dot(x0 + lean * k, 15 - k, [88, 150, 50], 0.75 + p.r() * 0.4);
    }
  },
  fern(p) {
    for (let y = 4; y < 16; y++) p.dot(7, y, [60, 120, 50]);
    for (let y = 5; y < 15; y += 2) {
      const w = Math.min(5, Math.floor((y - 3) / 2) + 1);
      for (let k = 1; k <= w; k++) { p.dot(7 - k, y - (k >> 1), [70, 136, 56], 0.9 + p.r() * 0.2); p.dot(7 + k, y - (k >> 1), [70, 136, 56], 0.9 + p.r() * 0.2); }
    }
  },
  dead_bush(p) {
    const twig = [120, 84, 42];
    for (let y = 9; y < 16; y++) p.dot(7 + (y < 12 ? 0 : (y & 1)), y, twig);
    const branch = (x, y, dx) => { for (let k = 0; k < 5; k++) p.dot(x + dx * k, y - k, twig, 0.9 + p.r() * 0.2); };
    branch(7, 10, -1); branch(8, 11, 1); branch(6, 7, -1); branch(9, 8, 1); branch(7, 6, 0);
  },
  mushroom_red(p) {
    for (let y = 10; y < 16; y++) for (let x = 7; x < 9; x++) p.dot(x, y, [230, 222, 200]);
    ellipse(p, 7.5, 8.5, 4.5, 3, (x, y, dx, dy) => (dy > 0.5 ? null : [((x * 7 + y * 3) % 5 === 0) ? [250, 250, 250] : [200, 30, 30], 1]));
  },
  mushroom_brown(p) {
    for (let y = 11; y < 16; y++) for (let x = 7; x < 9; x++) p.dot(x, y, [220, 210, 190]);
    ellipse(p, 7.5, 10, 5, 2.2, (x, y, dx, dy) => (dy > 0.4 ? null : [[150, 108, 76], 0.9 + p.r() * 0.15]));
  },
  // ---- food items
  beef(p) {
    ellipse(p, 7.5, 8, 6, 4.5, (x, y, dx, dy) => [(Math.abs(dx - dy * 0.5) < 0.12 || dx * dx + dy * dy > 0.8) ? [236, 214, 200] : [200, 50, 50], 0.9 + p.r() * 0.15]);
  },
  porkchop(p) {
    ellipse(p, 8, 8, 5.5, 4.5, (x, y, dx, dy) => [dx * dx + dy * dy > 0.75 ? [250, 220, 210] : [240, 150, 150], 0.9 + p.r() * 0.12]);
    for (let k = 0; k < 4; k++) p.dot(2 + k, 11 + (k >> 1), [240, 236, 224]);
  },
  chicken_meat(p) {
    ellipse(p, 9, 6.5, 4.5, 4, () => [[236, 184, 150], 0.9 + p.r() * 0.12]);
    for (let k = 0; k < 6; k++) { p.dot(5 - k * 0.6, 9 + k, [244, 240, 230]); p.dot(6 - k * 0.6, 9 + k, [222, 216, 204]); }
    p.dot(1, 14, [244, 240, 230]); p.dot(2, 15, [244, 240, 230]);
  },
  venison(p) {
    ellipse(p, 7.5, 8, 6, 4, (x, y, dx, dy) => [dx * dx + dy * dy > 0.8 ? [220, 190, 170] : [150, 40, 46], 0.9 + p.r() * 0.15]);
  },
  apple(p) {
    ellipse(p, 7.5, 9, 5, 5, (x, y, dx, dy) => [(dx < -0.3 && dy < -0.3) ? [255, 140, 130] : [210, 30, 36], 0.9 + p.r() * 0.12]);
    p.dot(8, 3, [90, 60, 30]); p.dot(8, 2, [90, 60, 30]);
    p.dot(9, 2, [70, 150, 40]); p.dot(10, 2, [70, 150, 40]); p.dot(10, 1, [70, 150, 40]);
  },
  heart(p) {
    // Chunky pixel heart for courting animals, outlined so it reads against any sky.
    const rows = [
      '..XXX...XXX..',
      '.XhhhX.XhhhX.',
      'XhhrrrXrrrrrX',
      'XhrrrrrrrrrrX',
      'XrrrrrrrrrrrX',
      '.XrrrrrrrrrX.',
      '..XrrrrrrrX..',
      '...XrrrrrX...',
      '....XrrrX....',
      '.....XrX.....',
      '......X......',
    ];
    const col = { X: [92, 14, 30], r: [226, 46, 72], h: [255, 150, 160] };
    rows.forEach((row, y) => [...row].forEach((ch, x) => { if (col[ch]) p.dot(x + 1, y + 3, col[ch]); }));
  },
  raw_fish(p) {
    // Side-on fish: tail at the left, head and eye at the right.
    ellipse(p, 8.5, 8, 5.5, 3.2, (x, y, dx, dy) => [dy < -0.15 ? [110, 128, 96] : dy < 0.25 ? [200, 130, 130] : [226, 222, 204], 0.9 + p.r() * 0.12]);
    for (let y = 4; y < 12; y++) { const w = Math.abs(y - 7.5); if (w < 4) for (let x = 1; x < 4 - w * 0.6; x++) p.dot(x, y, [96, 110, 80]); }
    p.dot(11, 7, [20, 20, 20]); p.dot(12, 7, [240, 240, 240]);
    for (let x = 6; x < 10; x++) p.dot(x, 4, [86, 98, 70]);
  },
  torch(p) {
    for (let y = 7; y < 16; y++) for (let x = 7; x < 9; x++) p.dot(x, y, x === 7 ? [134, 96, 56] : [104, 74, 42], 0.94 + p.r() * 0.08);
    for (let x = 7; x < 9; x++) { p.dot(x, 6, [255, 236, 150]); p.dot(x, 7, [250, 190, 80]); }
    // Flame above the head (only the item sprite and the block's flame quad show it).
    const fl = { 1: [7, 8], 2: [6, 9], 3: [6, 9], 4: [6, 9], 5: [7, 8] };
    for (const [y, [a, b]] of Object.entries(fl)) for (let x = a; x <= b; x++) {
      const core = x > a && x < b && +y > 2;
      p.dot(x, +y, core ? [255, 248, 210] : +y < 3 ? [240, 120, 40] : [252, 190, 60]);
    }
  },
  flame(p) {
    ellipse(p, 7.5, 9, 4, 6, (x, y, dx, dy) => { const d = dx * dx + dy * dy; return [d < 0.25 ? [255, 250, 220] : d < 0.6 ? [255, 200, 80] : [240, 110, 30], 1]; });
  },
  bubble(p) {
    ellipse(p, 7.5, 7.5, 6, 6, (x, y, dx, dy) => { const d = dx * dx + dy * dy; return d > 0.6 ? [220, 240, 255] : (dx < -0.2 && dy < -0.2 && d > 0.15) ? [255, 255, 255] : null; });
  },
  firefly(p) {
    ellipse(p, 7.5, 7.5, 5, 5, (x, y, dx, dy) => { const d = dx * dx + dy * dy; return [d < 0.3 ? [255, 255, 200] : [190, 255, 90], 1]; });
  },
  snowflake(p) {
    ellipse(p, 7.5, 7.5, 5, 5, () => [[250, 252, 255], 1]);
  },
  smoke(p) {
    ellipse(p, 7.5, 7.5, 6.5, 6.5, (x, y, dx, dy) => [[235, 235, 235], 1 - (dx * dx + dy * dy) * 0.25]);
  },
};
for (const [name, c] of Object.entries(WOOL_COLORS)) {
  PAINTERS[`wool_${name}`] = (p) => each((x, y) => {
    const weave = ((x + (y >> 1)) % 3 === 0) ? 0.93 : 1;
    p.set(x, y, c, quant(weave * (0.9 + p.r() * 0.12), 0.03));
  });
}
for (const [name, c] of Object.entries(GLASS_COLORS)) {
  PAINTERS[`glass_${name}`] = (p) => paintGlass(p, c, 120);
}
for (const [name, [a, b]] of Object.entries(EGG_COLORS)) {
  PAINTERS[`egg_${name}`] = (p) => ellipse(p, 7.5, 8.5, 4.6, 6, (x, y) => [((x * 5 + y * 3) % 7 < 2) ? b : a, 0.9 + p.r() * 0.15]);
}

// ---- tools: original pixel silhouettes on a diagonal handle (H head, G guard, S stick), shaded
// and outlined automatically from the tier's colours. The handle runs from the bottom-left corner
// up the x + y = 15 diagonal; heads sit across its top end.
const PICK_HALF = [
  '................',
  '......HHHH......',
  '...HHHHHHHHH....',
  '..HHH....HHHH...',
  '..H.......HHH...',
  '..........SHH...',
  '.........S......',
  '........S.......',
  '.......S........',
  '......S.........',
  '.....S..........',
  '....S...........',
  '...S............',
  '..S.............',
  '.S..............',
  '................',
];
const TOOL_SHAPES = {
  pickaxe: (() => {
    // A symmetric crescent: draw one wing and reflect it across the handle line.
    const g = PICK_HALF.map((r) => [...r]);
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) if (PICK_HALF[y][x] === 'H') g[15 - x][15 - y] = 'H';
    return g.map((r) => r.join(''));
  })(),
  axe: [
    '................',
    '.....HHH........',
    '....HHHHH.......',
    '...HHHHHHH......',
    '...HHHHHHHH.....',
    '....HHHHHHSHH...',
    '.....HHHHS......',
    '......HHS.......',
    '.......S........',
    '......S.........',
    '.....S..........',
    '....S...........',
    '...S............',
    '..S.............',
    '.S..............',
    '................',
  ],
  shovel: [
    '................',
    '...........HH...',
    '..........HHHH..',
    '.........HHHHHH.',
    '........HHHHHHH.',
    '........HHHHHH..',
    '.........HHHH...',
    '........SHHH....',
    '.......S........',
    '......S.........',
    '.....S..........',
    '....S...........',
    '...S............',
    '..S.............',
    '.S..............',
    '................',
  ],
  sword: [
    '................',
    '.............HH.',
    '............HHH.',
    '...........HHH..',
    '..........HHH...',
    '.........HHH....',
    '........HHH.....',
    '.......HHH......',
    '..GG..HHH.......',
    '...GGHHH........',
    '....GGH.........',
    '....SGGG........',
    '...S...GG.......',
    '..S.............',
    '.G..............',
    '................',
  ],
};
TOOL_SHAPES.stick = Array.from({ length: 16 }, (_, y) => Array.from({ length: 16 }, (_, x) => (x + y === 15 && x >= 3 && x <= 12 ? 'S' : '.')).join(''));
const HANDLE = [176, 124, 72], HANDLE_DARK = [112, 76, 40], HANDLE_LINE = [58, 38, 18];

function paintTool(p, type, tier) {
  const rows = TOOL_SHAPES[type];
  const [light, mid, dark, outline] = TOOL_TIERS[tier];
  const at = (x, y) => (x >= 0 && y >= 0 && x < 16 && y < 16 ? rows[y][x] : '.');
  const metal = (c) => c === 'H' || c === 'G';
  // The handle: a light diagonal with its shadow side just below it.
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
    if (at(x, y) !== 'S') continue;
    p.dot(x, y, HANDLE, 0.95 + p.r() * 0.1);
    if (at(x, y + 1) === '.') p.dot(x, y + 1, HANDLE_DARK, 0.95 + p.r() * 0.08);
  }
  // The head: lit on its upper-left edges, shaded on its lower-right edges, a bright glint
  // where both upper and left are open; the guard sits a shade darker.
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
    const c = at(x, y);
    if (!metal(c)) continue;
    const up = !metal(at(x, y - 1)), left = !metal(at(x - 1, y));
    const down = !metal(at(x, y + 1)), right = !metal(at(x + 1, y));
    let col = up && left ? light : up || left ? (down || right ? mid : light) : down || right ? dark : mid;
    if (c === 'G') col = col === light ? mid : dark;
    p.dot(x, y, col, 0.96 + p.r() * 0.08);
  }
  // Outlines: the metal gets its tier's dark line all round, the handle a thin brown one.
  const painted = (x, y) => x >= 0 && y >= 0 && x < 16 && y < 16 && p.alpha(x, y) > 0;
  const lines = [];
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
    if (painted(x, y)) continue;
    let near = null;
    for (let dy = -1; dy <= 1 && !near; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      if (metal(at(x + dx, y + dy))) { near = outline; break; }
      if (!near && (dx === 0 || dy === 0) && painted(x + dx, y + dy)) near = HANDLE_LINE;
    }
    if (near) lines.push([x, y, near]);
  }
  for (const [x, y, c] of lines) p.dot(x, y, c);
}
for (const tier of Object.keys(TOOL_TIERS)) for (const type of TOOL_TYPES) PAINTERS[`${tier}_${type}`] = (p) => paintTool(p, type, tier);

/** Paints a 16-row mask of l/m/d/o characters ('.' is empty). */
function paintMask(p, rows, pal) {
  if (rows.length !== 16 || rows.some((r) => r.length !== 16)) throw new Error('bad item mask');
  rows.forEach((row, y) => [...row].forEach((c, x) => { if (pal[c]) p.dot(x, y, pal[c], 0.96 + p.r() * 0.08); }));
}
const E16 = '................';
const INGOT = [E16, E16, E16, E16,
  '......ooooooooo.', '.....ollllllldo.', '....ollllllldmo.', '...ollllllldmmo.', '..ooooooooodmmo.',
  '..ommmmmmmodmo..', '..ommmmmmmodo...', '..ommmmmmmoo....', '..ooooooooo.....', E16, E16, E16];
// Buckets: a tapered iron pail with a rolled rim and a wire handle; i is what's inside.
const BUCKET = [E16,
  '.....dddddd.....', '....d......d....', '...d........d...', '..oooooooooooo..',
  '.ollllllllllllo.', '.oliiiiiiiiiido.', '.ollllllllllldo.', '..olllmmmmmddo..',
  '..olllmmmmmddo..', '..ollmmmmmmddo..', '...olmmmmmmdo...', '...olmmmmmmdo...',
  '...oooooooooo...', E16, E16];
const IRON = { l: [236, 236, 236], m: [200, 200, 204], d: [150, 150, 156], o: [84, 84, 90] };
PAINTERS.bucket = (p) => paintMask(p, BUCKET, { ...IRON, i: [46, 46, 52] });
PAINTERS.water_bucket = (p) => {
  paintMask(p, BUCKET, { ...IRON, i: [60, 112, 222] });
  p.dot(4, 6, [150, 196, 255]); p.dot(5, 6, [120, 172, 250]); // a glint on the water
};
PAINTERS.iron_ingot = (p) => paintMask(p, INGOT, { l: [236, 236, 236], m: [200, 200, 204], d: [150, 150, 156], o: [84, 84, 90] });
PAINTERS.gold_ingot = (p) => paintMask(p, INGOT, { l: [255, 246, 150], m: [244, 204, 52], d: [200, 146, 28], o: [118, 76, 12] });
PAINTERS.diamond = (p) => paintMask(p, [E16, E16, E16,
  '......oooo......', '.....ollllo.....', '....ollmmmlo....', '...olllmmmmdo...', '..ollmmmmmmddo..',
  '...olmmmmmddo...', '....olmmmddo....', '.....olmddo.....', '......omdo......', '.......oo.......', E16, E16, E16],
  { l: [214, 255, 252], m: [96, 228, 218], d: [36, 160, 162], o: [16, 78, 82] });
PAINTERS.stick = (p) => paintTool(p, 'stick', 'wood');
PAINTERS.coal = (p) => {
  ellipse(p, 7.5, 8.5, 5.5, 4.6, (x, y, dx, dy) => [(dx < -0.2 && dy < -0.2 && p.r() < 0.6) ? [92, 92, 98] : p.r() < 0.12 ? [70, 70, 76] : [36, 36, 40], 0.9 + p.r() * 0.2]);
  for (let i = 0; i < 4; i++) p.dot(4 + p.r() * 8, 5 + p.r() * 7, [120, 120, 128]);
};
const cooked = (raw, edge, inner) => (p) => {
  PAINTERS[raw](p);
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
    if (!p.alpha(x, y)) continue;
    const i = (y * 16 + x) * 4, d = p.d;
    const bright = (d[i] + d[i + 1] + d[i + 2]) / 3 > 180;
    p.dot(x, y, bright ? edge : inner, 0.88 + p.r() * 0.2);
  }
  for (let i = 0; i < 3; i++) { const x = 5 + i * 2.5, y = 6 + i; p.dot(x, y, [60, 34, 20]); p.dot(x + 1, y - 1, [60, 34, 20]); }
};
PAINTERS.cooked_beef = cooked('beef', [196, 150, 100], [128, 72, 40]);
PAINTERS.cooked_porkchop = cooked('porkchop', [214, 170, 120], [176, 110, 66]);
PAINTERS.cooked_chicken = cooked('chicken_meat', [226, 196, 150], [196, 128, 64]);
PAINTERS.cooked_venison = cooked('venison', [190, 140, 100], [110, 56, 36]);
PAINTERS.cooked_fish = cooked('raw_fish', [214, 170, 110], [168, 110, 60]);

function frame(p, f) {
  for (let i = 0; i < 16; i++) for (const [x, y] of [[i, 0], [i, 15], [0, i], [15, i]]) {
    const k = (y * 16 + x) * 4;
    p.set(x, y, [p.d[k], p.d[k + 1], p.d[k + 2]], f);
  }
}
PAINTERS.furnace_side = (p) => { paintStone(p); frame(p, 0.72); };
PAINTERS.furnace_top = (p) => { paintStone(p); for (let i = 0; i < p.d.length; i += 4) { p.d[i] *= 1.08; p.d[i + 1] *= 1.08; p.d[i + 2] *= 1.08; } frame(p, 0.72); };
PAINTERS.furnace_front = (p) => {
  paintStone(p);
  frame(p, 0.72);
  for (let x = 3; x < 13; x++) p.set(x, 4, [96, 96, 98]);
  for (let y = 7; y < 14; y++) for (let x = 3; x < 13; x++) {
    const rim = y === 7 || x === 3 || x === 12;
    p.set(x, y, rim ? [70, 70, 72] : [26, 24, 24], rim ? 1 : 0.9 + p.r() * 0.2);
  }
  for (let x = 4; x < 12; x += 2) for (let y = 8; y < 13; y++) p.set(x, y, [48, 46, 46]);
  for (let x = 4; x < 12; x++) if (p.r() < 0.5) p.set(x, 13, [150, 70, 30], 0.8 + p.r() * 0.3);
};

// ---- caves, ruins and shores
const SUN = [[255, 226, 140], [240, 170, 50], [196, 112, 24], [120, 58, 14]];
PAINTERS.cobweb = (p) => {
  const silk = [236, 236, 240];
  for (let a = 0; a < 8; a++) { // spokes from the corner
    const ang = (a / 8) * Math.PI * 0.5 + 0.1;
    for (let r = 0; r < 22; r++) p.dot(Math.cos(ang) * r, Math.sin(ang) * r, silk, 0.85 + p.r() * 0.15, 210);
  }
  for (const R of [4, 7, 10, 13, 16]) for (let k = 0; k < 40; k++) { // sagging rings
    const ang = (k / 40) * Math.PI * 0.5;
    p.dot(Math.cos(ang) * (R + Math.sin(ang * 6) * 0.6), Math.sin(ang) * (R + Math.sin(ang * 6) * 0.6), silk, 0.8 + p.r() * 0.2, 190);
  }
  for (let a = 0; a < 5; a++) { const x = 15 - a * 3, y = 15 - (a & 1); p.dot(x, y, silk, 0.8, 160); p.dot(x - 1, y - 1, silk, 0.8, 160); }
};
PAINTERS.glowcap = (p) => {
  const stem = [222, 214, 186];
  for (const [x, h, w] of [[5, 7, 2.6], [10, 10, 3.2], [8, 4, 1.8]]) {
    for (let y = 15; y > 15 - h; y--) p.dot(x, y, stem, 0.9 + p.r() * 0.15);
    ellipse(p, x + 0.5, 15.5 - h, w, w * 0.7, (X, Y, dx, dy) => (dy > 0.45 ? null : [dx * dx + dy * dy < 0.25 ? SUN[0] : (X + Y) % 3 === 0 ? SUN[2] : SUN[1], 0.95 + p.r() * 0.1]));
  }
};
PAINTERS.sunstone = (p) => {
  each((x, y) => p.set(x, y, SUN[2], 0.9 + p.r() * 0.1));
  // Facets: light upper-left planes, darker lower-right ones, bright seams.
  for (const [cx, cy, r] of [[4, 4, 4], [11, 5, 3.5], [6, 11, 3.8], [12, 12, 3]]) {
    each((x, y) => {
      const dx = x - cx, dy = y - cy;
      if (Math.abs(dx) + Math.abs(dy) > r) return;
      p.set(x, y, dx + dy < 0 ? SUN[0] : dx + dy < 2 ? SUN[1] : SUN[2], 0.95 + p.r() * 0.08);
    });
  }
  for (let i = 0; i < 5; i++) p.set(p.r() * 16, p.r() * 16, [255, 250, 220]);
  each((x, y) => { if (p.r() < 0.04) p.set(x, y, SUN[3]); });
};
PAINTERS.cave_moss = (p) => {
  const n = valueNoise(p.r, 4);
  each((x, y) => {
    const v = n(x, y);
    if (v < 0.22) p.set(x, y, [118, 118, 122], quant(0.85 + p.r() * 0.15));
    else p.set(x, y, [70, 104, 50], quant(0.72 + v * 0.35 + (p.r() - 0.5) * 0.15));
  });
};
PAINTERS.cave_moss_side = (p) => {
  paintStone(p);
  for (let x = 0; x < 16; x++) {
    const hang = 2 + Math.floor(p.r() * 3) + (p.r() < 0.2 ? 3 : 0);
    for (let y = 0; y < hang; y++) p.set(x, y, [70, 104, 50], quant(0.75 + p.r() * 0.3));
  }
};
const CLAY_POT = [176, 98, 60];
PAINTERS.pot_side = (p) => {
  each((x, y) => p.set(x, y, CLAY_POT, quant(0.88 + (p.r() - 0.5) * 0.1, 0.03)));
  for (let x = 0; x < 16; x++) {
    p.set(x, 0, CLAY_POT, 0.7); p.set(x, 1, CLAY_POT, 1.08); p.set(x, 15, CLAY_POT, 0.68);
    p.set(x, 6, [60, 36, 26]); p.set(x, 10, [60, 36, 26]);
    if ((x & 3) === 1) { p.set(x, 8, [232, 196, 140]); p.set(x + 1, 7, [232, 196, 140]); p.set(x + 1, 9, [232, 196, 140]); }
  }
  for (let y = 2; y < 15; y++) { p.set(0, y, CLAY_POT, 0.78); p.set(15, y, CLAY_POT, 0.78); }
};
PAINTERS.pot_top = (p) => {
  each((x, y) => {
    const d = Math.hypot(x - 7.5, y - 7.5);
    p.set(x, y, d < 4 ? [34, 22, 18] : d < 5.5 ? [140, 76, 44] : CLAY_POT, d < 4 ? 1 : quant(0.88 + p.r() * 0.12, 0.03));
  });
};
PAINTERS.sunstone_lamp = (p) => {
  each((x, y) => {
    const rim = x === 0 || y === 0 || x === 15 || y === 15, bar = x === 7 || x === 8 || y === 7 || y === 8;
    if (rim) p.set(x, y, [58, 52, 50], 0.9 + p.r() * 0.15);
    else if (bar) p.set(x, y, [86, 76, 70], 0.9 + p.r() * 0.15);
    else {
      const d = Math.min(x, y, 15 - x, 15 - y, Math.abs(x - 7.5), Math.abs(y - 7.5));
      p.set(x, y, d > 2.4 ? SUN[0] : d > 1.4 ? [255, 206, 110] : SUN[1], 0.94 + p.r() * 0.08);
    }
  });
};
PAINTERS.cattail = (p) => {
  const green = [84, 132, 52];
  for (const [x, h, lean] of [[4, 13, -0.08], [8, 15, 0.02], [11, 11, 0.1], [6, 8, -0.2], [13, 7, 0.25]]) {
    for (let k = 0; k < h; k++) p.dot(x + lean * k, 15 - k, green, 0.8 + p.r() * 0.3);
  }
  for (const [x, top] of [[4, 2], [8, 0]]) { // brown seed heads
    for (let y = top + 1; y < top + 5; y++) { p.dot(x + (top ? -0.16 : 0), y, [112, 70, 36], 0.9 + p.r() * 0.15); p.dot(x + 1 + (top ? -0.16 : 0), y, [92, 56, 30], 0.9 + p.r() * 0.15); }
    p.dot(x, top, [150, 150, 110]);
  }
};
PAINTERS.scale_shingles = (p) => {
  each((x, y) => {
    const row = Math.floor(y / 4), off = (row & 1) * 2;
    const cx = Math.floor((x + off) / 4) * 4 + 2 - off, cy = row * 4;
    const d = Math.hypot(x - cx + 0.5, (y - cy) * 1.1);
    const base = [54, 122, 104];
    p.set(x, y, base, d > 2.6 ? 0.62 : d > 2 ? 0.8 : quant(1.02 - d * 0.08 + p.r() * 0.06));
  });
};
PAINTERS.cracked_stone_bricks = (p) => {
  PAINTERS.stone_bricks(p);
  for (const [x0, y0, dir] of [[3, 1, 1], [11, 9, -1], [6, 12, 1]]) {
    let x = x0, y = y0;
    for (let k = 0; k < 6; k++) { p.set(x, y, [58, 58, 60]); y++; if (p.r() < 0.5) x += dir; }
  }
};
PAINTERS.silk = (p) => {
  for (let k = 0; k < 70; k++) {
    const a = k * 0.42, r = 1.5 + k * 0.07;
    p.dot(7.5 + Math.cos(a) * r, 8 + Math.sin(a) * r * 0.8, [240, 240, 244], 0.85 + p.r() * 0.15);
  }
  for (let k = 0; k < 5; k++) p.dot(12 + k * 0.6, 12 + k * 0.7, [228, 228, 234]);
};
PAINTERS.spoiled_meat = (p) => {
  ellipse(p, 7.5, 8, 6, 4.5, (x, y, dx, dy) => [dx * dx + dy * dy > 0.8 ? [160, 170, 120] : p.r() < 0.18 ? [96, 120, 62] : [150, 82, 70], 0.85 + p.r() * 0.2]);
};
PAINTERS.sunstone_shard = (p) => paintMask(p, [E16, E16,
  '.......oo.......', '......olo.......', '.....ollmo......', '.....olmmo......', '....ollmmdo.....', '....olmmmdo.....',
  '...ollmmmddo....', '...olmmmmddo....', '....olmmddo.....', '....olmmdo......', '.....olmdo......', '......odo.......', '.......o........', E16],
  { l: SUN[0], m: SUN[1], d: SUN[2], o: SUN[3] });
PAINTERS.fang = (p) => paintMask(p, [E16, E16, E16,
  '...oooooo.......', '..olllllmo......', '..olllllmmo.....', '...ollllmmo.....', '....olllmmo.....', '.....ollmmo.....',
  '......olmmo.....', '.......olmo.....', '........olo.....', '........oo......', E16, E16, E16],
  { l: [244, 240, 226], m: [214, 206, 182], o: [110, 100, 84] });
PAINTERS.scale = (p) => {
  ellipse(p, 7.5, 8.5, 5, 5.5, (x, y, dx, dy) => [dy < -0.4 && dx < 0 ? [126, 206, 178] : dx * dx + dy * dy > 0.7 ? [30, 78, 66] : [56, 140, 116], 0.92 + p.r() * 0.1]);
  for (let y = 5; y < 13; y++) p.dot(7.5 + (y - 9) * 0.2, y, [34, 92, 78]);
};
PAINTERS.fang_blade = (p) => {
  // A long curved fang lashed to a handle.
  const blade = [[13, 1], [12, 2], [13, 2], [11, 3], [12, 3], [10, 4], [11, 4], [9, 5], [10, 5], [8, 6], [9, 6], [7, 7], [8, 7], [6, 8], [7, 8]];
  const set = new Set(blade.map(([x, y]) => y * 16 + x));
  for (const [x, y] of blade) p.dot(x, y, (x + y) % 3 ? [236, 230, 210] : [206, 198, 174]);
  for (const [x, y] of blade) for (const [dx, dy] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) if (!set.has((y + dy) * 16 + x + dx) && !p.alpha(x + dx, y + dy)) p.dot(x + dx, y + dy, [96, 86, 70]);
  for (let k = 0; k < 6; k++) p.dot(2 + k, 13 - k, [112, 78, 46], 0.9 + p.r() * 0.15);
  p.dot(5, 9, [200, 200, 204]); p.dot(6, 10, [200, 200, 204]); p.dot(4, 10, [200, 200, 204]);
};
for (const [name, [a, b]] of Object.entries(MONSTER_EGG_COLORS)) {
  PAINTERS[`egg_${name}`] = (p) => ellipse(p, 7.5, 8.5, 4.6, 6, (x, y) => [((x * 5 + y * 3) % 7 < 2) ? b : a, 0.9 + p.r() * 0.15]);
}

const ITEM_GEO = new Map();
let atlasPixels = null;

/** Forget cached item geometry (after a resource pack repaints the atlas). */
export function resetItemGeometry() { ITEM_GEO.clear(); atlasPixels = null; }

/**
 * Extrudes a 16x16 sprite into a 3D pixel model: front and back faces plus a side wall for every
 * opaque pixel edge. solid(x, y) says which pixels are filled, pixelUV(x, y) gives a UV inside that
 * pixel (side walls take its colour) and [u0, v0, u1, v1] spans the whole sprite for the faces.
 * Size 1x1, centred.
 */
function extrudeSprite(solid, pixelUV, [u0, v0, u1, v1]) {
  const pos = [], nor = [], uv = [], col = [], index = [];
  const T = 1.5 / 32; // a pixel and a half thick, so the sides read clearly as solid
  // Baked face shading (on top of scene lighting) so the edges read as solid: the front is
  // brightest, top edges catch light, side and bottom edges fall into shade.
  const SHADE = (n) => (n[2] !== 0 ? 1 : n[1] > 0 ? 0.88 : n[1] < 0 ? 0.52 : 0.66);
  const quad = (verts, n, uvs) => {
    const b = pos.length / 3, sh = SHADE(n);
    for (let i = 0; i < 4; i++) { pos.push(...verts[i]); nor.push(...n); uv.push(...uvs[i]); col.push(sh, sh, sh); }
    index.push(b, b + 1, b + 2, b, b + 2, b + 3);
  };
  quad([[-0.5, -0.5, T], [0.5, -0.5, T], [0.5, 0.5, T], [-0.5, 0.5, T]], [0, 0, 1], [[u0, v0], [u1, v0], [u1, v1], [u0, v1]]);
  quad([[0.5, -0.5, -T], [-0.5, -0.5, -T], [-0.5, 0.5, -T], [0.5, 0.5, -T]], [0, 0, -1], [[u1, v0], [u0, v0], [u0, v1], [u1, v1]]);
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
    if (!solid(x, y)) continue;
    const X0 = x / 16 - 0.5, X1 = X0 + 1 / 16, Y1 = 0.5 - y / 16, Y0 = Y1 - 1 / 16;
    const c = pixelUV(x, y), cs = [c, c, c, c];
    if (!solid(x - 1, y)) quad([[X0, Y0, -T], [X0, Y0, T], [X0, Y1, T], [X0, Y1, -T]], [-1, 0, 0], cs);
    if (!solid(x + 1, y)) quad([[X1, Y0, T], [X1, Y0, -T], [X1, Y1, -T], [X1, Y1, T]], [1, 0, 0], cs);
    if (!solid(x, y - 1)) quad([[X0, Y1, T], [X1, Y1, T], [X1, Y1, -T], [X0, Y1, -T]], [0, 1, 0], cs);
    if (!solid(x, y + 1)) quad([[X0, Y0, -T], [X1, Y0, -T], [X1, Y0, T], [X0, Y0, T]], [0, -1, 0], cs);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setIndex(index);
  return geo;
}

/** A 3D version of a flat item from the atlas (cached per tile). */
export function itemGeometry(atlasCanvas, tile) {
  let geo = ITEM_GEO.get(tile);
  if (geo) return geo;
  if (!atlasPixels) atlasPixels = atlasCanvas.getContext('2d').getImageData(0, 0, atlasCanvas.width, atlasCanvas.height);
  const W = atlasCanvas.width, H = atlasCanvas.height;
  const ox = (tile % ATLAS_COLS) * TILE_SIZE, oy = Math.floor(tile / ATLAS_COLS) * TILE_SIZE;
  const solid = (x, y) => x >= 0 && y >= 0 && x < 16 && y < 16 && atlasPixels.data[((oy + y) * W + ox + x) * 4 + 3] > 127;
  geo = extrudeSprite(solid, (x, y) => [(ox + x + 0.5) / W, 1 - (oy + y + 0.5) / H],
    [TILE_UV[tile * 4], TILE_UV[tile * 4 + 1], TILE_UV[tile * 4 + 2], TILE_UV[tile * 4 + 3]]);
  ITEM_GEO.set(tile, geo);
  return geo;
}

/** The same 3D pixel model from loose 16x16 RGBA pixels (for previews), UVs over a 16x16 texture. */
export function spriteGeometry(px) {
  const solid = (x, y) => x >= 0 && y >= 0 && x < 16 && y < 16 && px[(y * 16 + x) * 4 + 3] > 127;
  return extrudeSprite(solid, (x, y) => [(x + 0.5) / 16, 1 - (y + 0.5) / 16], [0, 0, 1, 1]);
}

export function configureTexture(tex, wrap = false) {
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  if (wrap) { tex.wrapS = THREE.RepeatWrapping; tex.wrapT = THREE.RepeatWrapping; }
  tex.needsUpdate = true;
  return tex;
}

function makeWaterTexture() {
  const p = new Pix(9001);
  each((x, y) => {
    const w = 0.1 * Math.sin(2 * Math.PI * (x / 16 + (2 * y) / 16)) + 0.06 * Math.sin(2 * Math.PI * ((3 * x) / 16 - y / 16));
    const f = 0.86 + w + (p.r() - 0.5) * 0.05;
    if (f > 0.99) p.set(x, y, [112, 160, 238], 1, 175);
    else p.set(x, y, [44, 92, 206], quant(f), 175);
  });
  return configureTexture(new THREE.CanvasTexture(p.toCanvas()), true);
}

function makeCrackStages() {
  const r = mulberry32(4242);
  const order = [];
  const seen = new Set();
  const add = (x, y) => {
    x = Math.floor(x); y = Math.floor(y);
    if (x < 0 || y < 0 || x > 15 || y > 15) return;
    const k = x + y * 16;
    if (!seen.has(k)) { seen.add(k); order.push(k); }
  };
  let branches = [];
  for (let i = 0; i < 6; i++) branches.push({ x: 7.5, y: 7.5, a: (i / 6) * Math.PI * 2 + r() * 0.6 });
  add(7, 7); add(8, 8);
  for (let step = 0; step < 15; step++) {
    const next = [];
    for (const b of branches) {
      b.a += (r() - 0.5) * 0.9;
      b.x += Math.cos(b.a) * 0.9;
      b.y += Math.sin(b.a) * 0.9;
      add(b.x, b.y);
      next.push(b);
      if (r() < 0.18 && branches.length + next.length < 18) next.push({ x: b.x, y: b.y, a: b.a + (r() < 0.5 ? 1 : -1) * 0.9 });
    }
    branches = next;
  }
  const stages = [];
  for (let s = 0; s < 10; s++) {
    const p = new Pix(100 + s);
    const count = Math.ceil((order.length * (s + 1)) / 10);
    for (let i = 0; i < count; i++) {
      const k = order[i];
      const dark = i % 3 !== 0;
      p.set(k % 16, Math.floor(k / 16), dark ? [16, 16, 16] : [52, 52, 52], 1, dark ? 210 : 160);
    }
    stages.push(configureTexture(new THREE.CanvasTexture(p.toCanvas())));
  }
  return stages;
}

function makeSunTexture() {
  const p = new Pix(7, 32, 32);
  for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
    const d = Math.hypot(x - 15.5, y - 15.5);
    if (d < 6) p.set(x, y, [255, 252, 224], 1, 255);
    else if (d < 7.5) p.set(x, y, [255, 230, 150], 1, 255);
    else if (d < 15.5) {
      const g = Math.round(Math.pow(1 - (d - 7.5) / 8, 2) * 4) / 4;
      p.set(x, y, [255, 205, 120], 1, g * 120);
    } else p.set(x, y, [0, 0, 0], 1, 0);
  }
  return configureTexture(new THREE.CanvasTexture(p.toCanvas()));
}

function makeMoonTexture() {
  const p = new Pix(8, 32, 32);
  for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
    const d = Math.hypot(x - 15.5, y - 15.5);
    if (d < 6.5) {
      const crater = (Math.hypot(x - 13, y - 14) < 1.8) || (Math.hypot(x - 18, y - 18) < 1.4) || (Math.hypot(x - 17, y - 12) < 1);
      p.set(x, y, [222, 228, 240], crater ? 0.78 : 0.95 + p.r() * 0.05, 255);
    } else if (d < 12) {
      const g = Math.round(Math.pow(1 - (d - 6.5) / 5.5, 2) * 3) / 3;
      p.set(x, y, [150, 170, 220], 1, g * 70);
    } else p.set(x, y, [0, 0, 0], 1, 0);
  }
  return configureTexture(new THREE.CanvasTexture(p.toCanvas()));
}

function makeCloudTexture() {
  const size = 64;
  const p = new Pix(31337, size, size);
  const r = p.r;
  const cells = new Uint8Array(size * size);
  for (let i = 0; i < size * size; i++) cells[i] = r() < 0.42 ? 1 : 0;
  // two smoothing passes give blobby cloud shapes (tileable)
  for (let pass = 0; pass < 3; pass++) {
    const next = new Uint8Array(size * size);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      let n = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) n += cells[((y + dy + size) % size) * size + ((x + dx + size) % size)];
      next[y * size + x] = n >= 5 ? 1 : 0;
    }
    cells.set(next);
  }
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) p.set(x, y, [255, 255, 255], 1, cells[y * size + x] ? 230 : 0);
  return configureTexture(new THREE.CanvasTexture(p.toCanvas()), true);
}

function makeSolidTexture(seed, base, variance) {
  const p = new Pix(seed);
  each((x, y) => p.set(x, y, base, 1 - variance / 2 + p.r() * variance));
  return configureTexture(new THREE.CanvasTexture(p.toCanvas()));
}

/**
 * Builds every texture used by the game.
 * Returns { atlas, atlasCanvas, water, cracks[10], sun, moon, clouds, skin, sleeve }.
 */
export function createTextures() {
  const canvas = document.createElement('canvas');
  canvas.width = ATLAS_COLS * TILE_SIZE;
  canvas.height = ATLAS_ROWS * TILE_SIZE;
  const ctx = canvas.getContext('2d');
  TILE_NAMES.forEach((name, i) => {
    const p = new Pix(1000 + i * 7919);
    PAINTERS[name](p);
    const col = i % ATLAS_COLS, row = Math.floor(i / ATLAS_COLS);
    ctx.putImageData(new ImageData(p.d, 16, 16), col * TILE_SIZE, row * TILE_SIZE);
  });
  return {
    atlas: configureTexture(new THREE.CanvasTexture(canvas)),
    atlasCanvas: canvas,
    water: makeWaterTexture(),
    cracks: makeCrackStages(),
    sun: makeSunTexture(),
    moon: makeMoonTexture(),
    clouds: makeCloudTexture(),
    skin: makeSolidTexture(55, [214, 160, 122], 0.12),
    sleeve: makeSolidTexture(56, [58, 110, 140], 0.18),
  };
}

/** Isometric 3-face block icon. `block` needs { top, side, front? } tile indices. */
export function makeBlockIcon(atlasCanvas, block, size = 64) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  g.imageSmoothingEnabled = false;
  const k = size / 64;
  const s = 24 * k, h = 27 * k, cx = 32 * k, y0 = 6 * k;
  const face = (tile, a, b, cc, d, e, f, shade) => {
    const sx = (tile % ATLAS_COLS) * TILE_SIZE, sy = Math.floor(tile / ATLAS_COLS) * TILE_SIZE;
    g.setTransform(a, b, cc, d, e, f);
    g.drawImage(atlasCanvas, sx, sy, TILE_SIZE, TILE_SIZE, 0, 0, TILE_SIZE, TILE_SIZE);
    if (shade > 0) {
      g.globalCompositeOperation = 'source-atop';
      g.fillStyle = `rgba(0,0,0,${shade})`;
      g.fillRect(0, 0, TILE_SIZE, TILE_SIZE);
      g.globalCompositeOperation = 'source-over';
    }
  };
  face(block.top, s / 16, -s / 32, s / 16, s / 32, cx - s, y0 + s / 2, 0);
  face(block.front ?? block.side, s / 16, s / 32, 0, h / 16, cx - s, y0 + s / 2, 0.22);
  face(block.side, s / 16, -s / 32, 0, h / 16, cx, y0 + s, 0.4);
  g.setTransform(1, 0, 0, 1, 0, 0);
  return c;
}

/** Flat sprite icon of a single tile (plants, food, eggs). */
export function makeFlatIcon(atlasCanvas, tile, size = 64) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  g.imageSmoothingEnabled = false;
  const sx = (tile % ATLAS_COLS) * TILE_SIZE, sy = Math.floor(tile / ATLAS_COLS) * TILE_SIZE;
  const pad = size * 0.1;
  g.drawImage(atlasCanvas, sx, sy, TILE_SIZE, TILE_SIZE, pad, pad, size - pad * 2, size - pad * 2);
  return c;
}
