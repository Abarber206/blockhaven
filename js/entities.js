// Animals (box-built models with procedural fur, variants and simple AI) and dropped items.
import * as THREE from 'three';
import { Pix, configureTexture, TILE_UV, TILE, itemGeometry, valueNoise } from './textures.js';
import { B, BLOCKS, BIOME, SOLID, FLOWERS, CHUNK_HEIGHT, World, IS_WATER } from './world.js';
import { AABB, moveBody } from './physics.js';
import { I, ITEMS } from './items.js';
import { hashString } from './noise.js';
import { Brain, initBrain, LOVE_TICKS, BREED_COOLDOWN, GROW_TICKS } from './ai.js';
import { MonsterBrain } from './monsters.js';

const TAU = Math.PI * 2;
const rnd = (a, b) => a + Math.random() * (b - a);
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const angleDiff = (a, b) => { let d = (b - a) % TAU; if (d > Math.PI) d -= TAU; if (d < -Math.PI) d += TAU; return d; };

// ---------------------------------------------------------------------------
// Procedural fur / face textures (cached per key)
// ---------------------------------------------------------------------------
const TEX_CACHE = new Map();
const TEX_META = new Map(); // key -> { species, variant, part } (for the resource pack editor)
const TEX_OVERRIDE = new Map(); // key -> 16x16 RGBA pixels from resource packs
let texOwner = null;
function cachedTex(key, paint) {
  let t = TEX_CACHE.get(key);
  if (!t) {
    const p = new Pix(hashString(key));
    paint(p);
    t = configureTexture(new THREE.CanvasTexture(p.toCanvas()));
    t.userData.defaultPixels = new Uint8ClampedArray(p.d);
    const o = TEX_OVERRIDE.get(key);
    if (o) t.image.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(o), 16, 16), 0, 0);
    TEX_CACHE.set(key, t);
  }
  if (texOwner && !TEX_META.has(key)) TEX_META.set(key, { ...texOwner, part: key.split(':')[0] });
  return t;
}

const PART_NAMES = {
  fur: 'Fur', face: 'Face', eyeside: 'Head side', snout: 'Snout', smalleye: 'Eye', wing: 'Wing',
  shell: 'Shell', seyes: 'Face', skin: 'Skin', zface: 'Face', shirt: 'Shirt', pants: 'Trousers',
  rock: 'Rock hide', rockface: 'Face', hide: 'Scales', lface: 'Snout',
};
/**
 * Every animal texture, for the resource pack editor: builds each species' variants once so all
 * their textures exist. Returns [{ key, species, variant, part, name, tex }].
 */
export function mobTextureCatalog() {
  for (const [type, spec] of Object.entries(SPECIES)) {
    for (const v of spec.variants) {
      texOwner = { species: type, variant: v.name };
      try { buildModel(type, v); } finally { texOwner = null; }
    }
  }
  const out = [];
  for (const [key, tex] of TEX_CACHE) {
    const m = TEX_META.get(key);
    if (!m) continue;
    const sp = m.species[0].toUpperCase() + m.species.slice(1);
    out.push({ key, species: sp, variant: m.variant, part: PART_NAMES[m.part] || m.part, tex });
  }
  return out;
}

/** Repaints an animal texture (null restores the original) and keeps it for ones made later. */
export function setMobTexture(key, px) {
  if (px) TEX_OVERRIDE.set(key, px); else TEX_OVERRIDE.delete(key);
  const t = TEX_CACHE.get(key);
  if (!t) return;
  t.image.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(px || t.userData.defaultPixels), 16, 16), 0, 0);
  t.needsUpdate = true;
}

function paintFur(p, base, pattern, spot) {
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
    let f = 0.9 + (p.r() - 0.5) * 0.16;
    if (pattern === 'shaggy') f *= (x % 3 === 0 ? 0.82 : 1) * (0.92 + ((y + x * 7) % 5) * 0.03);
    p.set(x, y, base, f);
  }
  if (pattern === 'spots') {
    for (let i = 0; i < 4; i++) {
      const cx = p.r() * 16, cy = p.r() * 16, r = 2 + p.r() * 2.5;
      for (let y = -5; y <= 5; y++) for (let x = -5; x <= 5; x++) {
        if (x * x + y * y * 1.3 < r * r) p.set(cx + x, cy + y, spot, 0.92 + p.r() * 0.1);
      }
    }
  } else if (pattern === 'bars') {
    // Vertical dark bands (perch), a little ragged.
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) if ((x + (y > 9 ? 1 : 0)) % 5 < 2 && y < 12) p.set(x, y, spot, 0.9 + p.r() * 0.1);
  } else if (pattern === 'stripe') {
    // A pink lateral stripe with dark specks above it (trout).
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
      if (y >= 7 && y <= 9) p.set(x, y, [214, 120, 130], 0.9 + p.r() * 0.12);
      else if (y < 7 && p.r() < 0.16) p.set(x, y, spot, 0.95);
      else if (y > 10) p.set(x, y, [226, 222, 200], 0.9 + p.r() * 0.1);
    }
  } else if (pattern === 'breast') {
    for (let y = 9; y < 16; y++) for (let x = 0; x < 16; x++) if (p.r() < 0.9) p.set(x, y, spot, 0.9 + p.r() * 0.12);
  } else if (pattern === 'specks' || pattern === 'fawn') {
    const rate = pattern === 'fawn' ? 0.05 : 0.14;
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) if (p.r() < rate) p.set(x, y, spot, 0.95 + p.r() * 0.08);
  }
}

function furTex(base, pattern = 'plain', spot = [0, 0, 0]) {
  return cachedTex(`fur:${base}:${pattern}:${spot}`, (p) => paintFur(p, base, pattern, spot));
}

/** Head front: fur plus eyes (and optionally a muzzle colour on the lower half). */
function faceTex(base, { eye = [20, 20, 20], muzzle = null, eyeRow = 6, wide = false, fringe = null } = {}) {
  return cachedTex(`face:${base}:${eye}:${muzzle}:${eyeRow}:${wide}:${fringe}`, (p) => {
    paintFur(p, base, 'plain');
    if (muzzle) for (let y = 10; y < 16; y++) for (let x = 3; x < 13; x++) p.set(x, y, muzzle, 0.95 + p.r() * 0.08);
    const ex = wide ? [2, 12] : [4, 10];
    for (const x of ex) {
      p.set(x, eyeRow, [250, 250, 250]); p.set(x + 1, eyeRow, eye);
      p.set(x, eyeRow + 1, eye); p.set(x + 1, eyeRow + 1, eye);
    }
    if (fringe) for (let y = 0; y < 8; y++) for (let x = 0; x < 16; x++) if (p.r() < 0.8 - y * 0.06) p.set(x, y, fringe, 0.85 + p.r() * 0.2);
  });
}

/** Head side with one eye in the middle (for animals whose eyes face sideways). */
function eyeSideTex(base) {
  return cachedTex(`eyeside:${base}`, (p) => {
    paintFur(p, base, 'plain');
    p.set(7, 6, [24, 20, 18]); p.set(8, 6, [24, 20, 18]); p.set(7, 7, [24, 20, 18]); p.set(8, 7, [250, 250, 250]);
    p.set(6, 6, [60, 44, 34]); p.set(9, 7, [60, 44, 34]);
  });
}

/** Pig snout: a flat disc with two nostrils. */
function snoutTex(base) {
  return cachedTex(`snout:${base}`, (p) => {
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) p.set(x, y, base, 0.94 + p.r() * 0.08);
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) if (x === 0 || x === 15 || y === 0 || y === 15) p.set(x, y, base, 0.82);
    for (const nx of [4, 10]) for (let y = 6; y < 11; y++) for (let x = nx; x < nx + 2; x++) p.set(x, y, [96, 46, 50]);
  });
}

/** A small head's side with the eye near the front: side -1 for the +x face, 1 for the -x face (their u runs opposite ways). */
function smallEyeTex(base, side, ring = null) {
  return cachedTex(`smalleye:${base}:${side}:${ring}`, (p) => {
    paintFur(p, base, 'plain');
    const x0 = side > 0 ? 9 : 5;
    if (ring) for (let y = 4; y < 10; y++) for (let x = x0 - 1; x < x0 + 3; x++) p.set(x, y, ring);
    for (let y = 5; y < 9; y++) for (let x = x0; x < x0 + 2; x++) p.set(x, y, [16, 14, 14]);
    p.set(side > 0 ? x0 + 1 : x0, 5, [240, 240, 240]);
  });
}

function wingTex(color, accent) {
  return cachedTex(`wing:${color}:${accent}`, (p) => {
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) p.set(x, y, [0, 0, 0], 1, 0);
    const lobe = (cx, cy, rx, ry) => {
      for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
        const dx = (x + 0.5 - cx) / rx, dy = (y + 0.5 - cy) / ry, d = dx * dx + dy * dy;
        if (d < 1) p.set(x, y, d > 0.62 ? accent : color, 0.9 + p.r() * 0.15);
      }
    };
    lobe(7, 5, 7, 5); lobe(5, 12, 5, 4);
    if (accent[0] < 60) for (let i = 0; i < 6; i++) p.set(2 + i * 2, 3 + (i & 1), [250, 250, 250]);
  });
}

// ---- monster textures
/** Spider shell: dark bristly plates with a chevron pattern down the back. */
function shellTex(base, marks) {
  return cachedTex(`shell:${base}:${marks}`, (p) => {
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
      let f = 0.8 + (p.r() - 0.5) * 0.22;
      if ((x * 7 + y * 13) % 11 === 0) f *= 1.3; // bristles catching the light
      p.set(x, y, base, f);
    }
    for (let y = 1; y < 15; y += 4) for (let k = 0; k < 4; k++) {
      p.set(7 - k, y + (k >> 1), marks, 0.9 + p.r() * 0.15);
      p.set(8 + k, y + (k >> 1), marks, 0.9 + p.r() * 0.15);
    }
  });
}
/** Spider face: eight eyes, two big ones in front. */
function spiderFaceTex(base, eye) {
  return cachedTex(`seyes:${base}:${eye}`, (p) => {
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) p.set(x, y, base, 0.78 + (p.r() - 0.5) * 0.2);
    for (const [x, y] of [[4, 6], [10, 6]]) {
      p.set(x, y, eye); p.set(x + 1, y, eye); p.set(x, y + 1, eye, 0.7); p.set(x + 1, y + 1, eye, 0.7);
      p.set(x, y, [255, 230, 220]);
    }
    for (const [x, y] of [[2, 5], [13, 5], [5, 3], [10, 3], [7, 9], [8, 9]]) p.set(x, y, eye, 0.85);
    for (let x = 5; x < 11; x++) p.set(x, 13, base, 0.5);
  });
}
/** Grey-green dead skin with darker blotches. */
function skinTex(skin) {
  return cachedTex(`skin:${skin}`, (p) => {
    const n = valueNoise(p.r, 4);
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
      const v = n(x, y);
      p.set(x, y, skin, (v > 0.66 ? 0.78 : 0.94) + (p.r() - 0.5) * 0.1);
    }
  });
}
function zombieFaceTex(skin, hair) {
  return cachedTex(`zface:${skin}:${hair}`, (p) => {
    const n = valueNoise(p.r, 4);
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) p.set(x, y, skin, (n(x, y) > 0.66 ? 0.78 : 0.94) + (p.r() - 0.5) * 0.1);
    if (hair) for (let x = 0; x < 16; x++) { const h = 2 + Math.floor(p.r() * 2); for (let y = 0; y < h; y++) p.set(x, y, hair, 0.85 + p.r() * 0.2); }
    for (const x of [3, 11]) { // sunken sockets with a dull glint
      for (let y = 6; y < 8; y++) { p.set(x, y, [24, 30, 24]); p.set(x + 1, y, [24, 30, 24]); }
      p.set(x + (x < 8 ? 1 : 0), 7, [200, 214, 120]);
    }
    p.set(7, 9, skin, 0.62); p.set(8, 9, skin, 0.62);
    for (let x = 5; x < 11; x++) p.set(x, 11 + (x === 5 || x === 10 ? 0 : 1), [40, 22, 22]);
    p.set(6, 12, [214, 206, 170]); p.set(9, 12, [214, 206, 170]);
  });
}
/** Worn clothes: a coarse weave, stains and the odd tear. kind is 'shirt' or 'pants'. */
function clothTex(kind, c) {
  return cachedTex(`${kind}:${c}`, (p) => {
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) p.set(x, y, c, ((x + y) % 2 ? 0.9 : 0.96) + (p.r() - 0.5) * 0.08);
    for (let i = 0; i < 3; i++) { const x = p.r() * 14, y = p.r() * 14; for (let k = 0; k < 4; k++) p.set(x + (k & 1), y + (k >> 1), c, 0.62); }
    for (let i = 0; i < 2; i++) { const x = 2 + p.r() * 11, y = 6 + p.r() * 9; p.set(x, y, [20, 18, 18]); p.set(x + 1, y + 1, [20, 18, 18]); }
  });
}
/** Dripfang hide: damp rock with pale drip streaks. */
function rockTex(c) {
  return cachedTex(`rock:${c}`, (p) => {
    const n = valueNoise(p.r, 4);
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) p.set(x, y, c, 0.78 + n(x, y) * 0.22 + (p.r() - 0.5) * 0.1);
    for (let k = 0; k < 4; k++) { const x = Math.floor(p.r() * 16); for (let y = Math.floor(p.r() * 6); y < 16; y += 1) if (p.r() < 0.75) p.set(x, y, c, 1.18); }
  });
}
function rockFaceTex(c, glow) {
  return cachedTex(`rockface:${c}:${glow}`, (p) => {
    const n = valueNoise(p.r, 4);
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) p.set(x, y, c, 0.74 + n(x, y) * 0.22 + (p.r() - 0.5) * 0.1);
    for (const [x, d] of [[3, 1], [12, -1]]) for (let k = 0; k < 3; k++) p.set(x + k * d, 5 + k, glow); // slanted slit eyes
    for (let x = 4; x < 12; x++) p.set(x, 12, [26, 22, 22]);
  });
}
/** Gillback hide: small overlapping scales with a few dark spots. */
function hideTex(c, belly) {
  return cachedTex(`hide:${c}:${belly}`, (p) => {
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
      const sx = (x + ((y >> 1) & 1) * 2) % 4, sy = y % 2;
      p.set(x, y, c, sx === 3 || sy === 1 ? 0.78 : sx === 0 ? 1.1 : 0.95);
    }
    for (let i = 0; i < 5; i++) { const x = p.r() * 15, y = p.r() * 15; p.set(x, y, c, 0.55); p.set(x + 1, y, c, 0.6); }
    for (let x = 0; x < 16; x++) p.set(x, 15, belly, 0.9);
  });
}
function lizardFaceTex(c) {
  return cachedTex(`lface:${c}`, (p) => {
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) p.set(x, y, c, 0.92 + (p.r() - 0.5) * 0.12);
    p.set(4, 4, [20, 20, 18]); p.set(11, 4, [20, 20, 18]);
    for (let x = 1; x < 15; x++) p.set(x, 13, [36, 24, 22]);
    for (let x = 2; x < 14; x += 2) p.set(x, 12, [236, 230, 210]);
  });
}

// ---------------------------------------------------------------------------
// Species
// ---------------------------------------------------------------------------
const C = {
  white: [236, 236, 230], black: [32, 30, 32], pink: [240, 168, 165], horn: [222, 214, 190], hoof: [60, 50, 44],
  beak: [235, 160, 40], red: [200, 40, 40], antler: [190, 160, 120], snout: [228, 140, 140], tan: [196, 160, 112],
};

export const SPECIES = {
  cow: {
    w: 0.9, h: 1.4, hp: 10, speed: 0.045, flee: 0.12, sound: 'cow', graze: true, herd: true, roam: [4, 10],
    foods: [B.TALL_GRASS, B.FERN, B.HAY], idle: { wander: 3, graze: 5, idle: 2, look: 1 },
    drops: [[I.BEEF, 1, 3]],
    variants: [
      { name: 'Holstein', fur: [C.white, 'spots', C.black], face: C.white, muzzle: C.pink },
      { name: 'Brown', fur: [[112, 72, 44], 'spots', [232, 226, 214]], face: [112, 72, 44], muzzle: [200, 170, 150] },
      { name: 'Highland', fur: [[176, 96, 48], 'shaggy'], face: [176, 96, 48], muzzle: [120, 70, 50], fringe: [196, 112, 58], longHorns: true },
      { name: 'Angus', fur: [[34, 32, 32], 'plain'], face: [34, 32, 32], muzzle: [60, 56, 56] },
    ],
  },
  pig: {
    w: 0.8, h: 0.9, hp: 10, speed: 0.05, flee: 0.13, sound: 'pig', herd: true, roam: [3, 8],
    foods: [I.APPLE, B.MELON, B.PUMPKIN, B.MUSHROOM_BROWN], idle: { wander: 3, sniff: 4, idle: 2, look: 1 },
    drops: [[I.PORKCHOP, 1, 3]],
    variants: [
      { name: 'Pink', fur: [C.pink, 'plain'], face: C.pink, snout: C.snout },
      { name: 'Spotted', fur: [C.pink, 'spots', [80, 56, 56]], face: C.pink, snout: C.snout },
      { name: 'Berkshire', fur: [[44, 38, 40], 'plain'], face: [44, 38, 40], snout: [236, 200, 196] },
      { name: 'Ginger', fur: [[204, 116, 62], 'specks', [176, 96, 50]], face: [204, 116, 62], snout: [230, 160, 130] },
    ],
  },
  chicken: {
    w: 0.4, h: 0.7, hp: 4, speed: 0.045, flee: 0.13, sound: 'chicken', slowFall: true, herd: true, flutter: true, roam: [2, 6],
    foods: [B.TALL_GRASS, B.FERN, B.DANDELION], idle: { wander: 4, peck: 5, idle: 1, look: 1 },
    drops: [[I.CHICKEN, 1, 1]],
    variants: [
      { name: 'White', fur: [C.white, 'plain'] },
      { name: 'Brown', fur: [[164, 98, 52], 'specks', [130, 70, 36]] },
      { name: 'Black', fur: [[38, 36, 42], 'plain'] },
      { name: 'Speckled', fur: [C.white, 'specks', [40, 40, 44]] },
    ],
  },
  deer: {
    w: 0.7, h: 1.6, hp: 10, speed: 0.06, flee: 0.22, sound: 'deer', shy: true, graze: true, grazePitch: 1.55,
    alert: true, shyFar: 10, shyNear: 4, herd: true, prey: true, leaps: true, roam: [5, 12],
    foods: [I.APPLE, B.FERN], idle: { wander: 3, graze: 5, idle: 2, look: 1 },
    drops: [[I.VENISON, 1, 2]],
    variants: [
      { name: 'Doe', fur: [[164, 110, 62], 'plain'], face: [164, 110, 62] },
      { name: 'Buck', fur: [[134, 88, 52], 'plain'], face: [134, 88, 52], antlers: true, belly: [222, 208, 184] },
      { name: 'Fawn', fur: [[172, 112, 62], 'fawn', [244, 236, 220]], face: [172, 112, 62], scale: 0.62 },
    ],
  },
  squirrel: {
    w: 0.35, h: 0.45, hp: 4, speed: 0.06, walk: 0.075, flee: 0.18, sound: 'squirrel', shy: true, shyFar: 6, shyNear: 2.5,
    prey: true, climbs: true, hops: true, stride: 3, roam: [3, 8],
    foods: [I.APPLE, B.MUSHROOM_BROWN], idle: { wander: 5, sit: 4, idle: 1 },
    drops: [],
    variants: [
      { name: 'Red', fur: [[184, 82, 32], 'plain'], belly: [236, 220, 196] },
      { name: 'Gray', fur: [[128, 126, 122], 'specks', [100, 98, 96]], belly: [226, 222, 216] },
      { name: 'Black', fur: [[42, 40, 38], 'plain'], belly: [60, 56, 52] },
    ],
  },
  bear: {
    w: 1.2, h: 1.4, hp: 20, speed: 0.05, chase: 0.17, flee: 0.14, sound: 'bear', neutral: true, damage: 3, roam: [6, 14],
    foods: [I.RAW_FISH, I.BEEF, I.PORKCHOP, I.VENISON, I.CHICKEN, I.APPLE], idle: { wander: 3, sniff: 4, idle: 2, rest: 1 },
    drops: [[I.BEEF, 2, 3]],
    variants: [
      { name: 'Brown', fur: [[100, 66, 40], 'shaggy'], face: [100, 66, 40], muzzle: [150, 112, 74] },
      { name: 'Black', fur: [[34, 30, 30], 'shaggy'], face: [34, 30, 30], muzzle: C.tan },
      { name: 'Polar', fur: [[238, 238, 228], 'shaggy'], face: [238, 238, 228], muzzle: [224, 220, 210], damage: 4 },
    ],
  },
  fish: {
    w: 0.3, h: 0.3, hp: 3, speed: 0.05, flee: 0.14, sound: null, swims: true,
    drops: [[I.RAW_FISH, 1, 1]],
    variants: [
      { name: 'Trout', fur: [[112, 124, 84], 'stripe', [40, 44, 30]], fin: [96, 104, 72] },
      { name: 'Sunfish', fur: [[86, 132, 150], 'specks', [236, 150, 50]], fin: [230, 140, 60], belly: [240, 170, 70], eyeRing: [210, 60, 40] },
      { name: 'Perch', fur: [[150, 160, 70], 'bars', [52, 58, 30]], fin: [220, 110, 50], belly: [236, 230, 190] },
      { name: 'Carp', fur: [[196, 150, 70], 'specks', [150, 106, 40]], fin: [176, 120, 60], belly: [236, 214, 160], size: 1.25 },
    ],
  },
  bird: {
    w: 0.3, h: 0.32, hp: 2, speed: 0.17, sound: null, bird: true,
    drops: [],
    variants: [
      { name: 'Robin', fur: [[112, 92, 70], 'plain'], breast: [214, 104, 52], wing: [92, 76, 60], beak: [230, 180, 60], song: 1 },
      { name: 'Bluebird', fur: [[60, 104, 196], 'plain'], breast: [200, 120, 70], wing: [48, 84, 170], song: 1.15 },
      { name: 'Goldfinch', fur: [[240, 206, 40], 'plain'], breast: [244, 214, 60], wing: [30, 28, 28], head: [240, 206, 40], beak: [226, 160, 120], song: 1.35 },
      { name: 'Sparrow', fur: [[140, 108, 74], 'specks', [84, 64, 44]], breast: [214, 204, 186], wing: [112, 86, 60], song: 1.25 },
      { name: 'Crow', fur: [[32, 32, 38], 'plain'], breast: [38, 38, 44], wing: [26, 26, 32], beak: [30, 28, 28], size: 1.35, song: 0.55 },
    ],
  },
  butterfly: {
    w: 0.3, h: 0.3, hp: 1, speed: 0.06, sound: null, flying: true,
    drops: [],
    variants: [
      { name: 'Monarch', wing: [[240, 140, 30], [24, 20, 20]] },
      { name: 'Morpho', wing: [[40, 120, 236], [16, 30, 80]] },
      { name: 'Sulphur', wing: [[250, 222, 70], [200, 160, 40]] },
      { name: 'Cabbage White', wing: [[246, 246, 242], [200, 200, 196]] },
      { name: 'Pink Glasswing', wing: [[246, 156, 204], [190, 90, 140]] },
    ],
  },
  // ---- monsters (behaviour in monsters.js; zombies use the walking brain in ai.js)
  spider: {
    w: 0.95, h: 0.6, hp: 14, speed: 0.05, chase: 0.15, sound: 'spider', hostile: true, monster: true, crawler: true, nocturnal: true,
    damage: 2, sight: 16, stride: 4, sizes: [0.7, 2.0, 0.65], verb: 'was bitten by',
    drops: [[I.SILK, 0, 2]],
    variants: [
      { name: 'Cave', shell: [46, 40, 42], marks: [128, 34, 34], eye: [230, 40, 30] },
      { name: 'Wolf', shell: [94, 72, 52], marks: [176, 150, 112], eye: [240, 170, 60] },
      { name: 'Pale', shell: [200, 196, 184], marks: [120, 108, 96], eye: [210, 40, 60] },
    ],
  },
  zombie: {
    w: 0.6, h: 1.85, hp: 20, speed: 0.032, chase: 0.072, sound: 'zombie', hostile: true, burns: true,
    damage: 3, sight: 22, sense: 11, verb: 'was clawed by', roam: [3, 8], idle: { wander: 3, idle: 3, look: 1 },
    drops: [[I.SPOILED_MEAT, 0, 2]],
    variants: [
      { name: 'Farmer', skin: [112, 142, 100], shirt: [150, 62, 52], pants: [66, 70, 112], hair: [72, 54, 38] },
      { name: 'Miner', skin: [104, 130, 106], shirt: [92, 92, 98], pants: [64, 50, 40], helmet: [196, 164, 64] },
      { name: 'Traveller', skin: [120, 146, 112], shirt: [70, 110, 82], pants: [98, 76, 52], hair: [30, 28, 26] },
    ],
  },
  dripfang: {
    w: 0.75, h: 0.7, hp: 16, speed: 0.05, chase: 0.17, sound: 'dripfang', hostile: true, monster: true, crawler: true, lightShy: true,
    damage: 4, sight: 14, stride: 5, verb: 'was ambushed by',
    drops: [[I.FANG, 1, 2]],
    variants: [
      { name: 'Grey', rock: [120, 118, 120], glow: [255, 176, 64] },
      { name: 'Mossy', rock: [98, 112, 88], glow: [180, 255, 120] },
    ],
  },
  gillback: {
    w: 0.8, h: 0.6, hp: 18, speed: 0.05, chase: 0.13, swim: 0.15, sound: 'gillback', hostile: true, monster: true, amphibious: true,
    damage: 3, sight: 15, stride: 5, verb: 'was dragged down by',
    drops: [[I.SCALE, 1, 3], [I.RAW_FISH, 0, 1]],
    variants: [
      { name: 'River', hide: [84, 120, 62], belly: [204, 196, 148], gill: [214, 84, 62], fin: [64, 98, 52] },
      { name: 'Mire', hide: [74, 82, 52], belly: [168, 160, 112], gill: [200, 150, 60], fin: [56, 62, 40] },
      { name: 'Reef', hide: [52, 112, 134], belly: [214, 214, 196], gill: [244, 140, 70], fin: [40, 86, 120], eyeRing: [240, 200, 80] },
    ],
  },
};
export const SPECIES_NAMES = Object.keys(SPECIES);

// ---------------------------------------------------------------------------
// Model construction
// ---------------------------------------------------------------------------
const GEO_CACHE = new Map();
function boxGeo(w, h, d) {
  const k = `${w},${h},${d}`;
  let g = GEO_CACHE.get(k);
  if (!g) { g = new THREE.BoxGeometry(w, h, d); GEO_CACHE.set(k, g); }
  return g;
}

class ModelBuilder {
  constructor() {
    this.root = new THREE.Group();
    this.materials = [];
    this.legs = [];
    this.wings = [];
    this.ears = [];   // { g, base, side } flick now and then
    this.tails = [];  // { g, axis, base, amp, speed } idle swish
    this.jaw = null;  // opens to growl (bears)
    this.crawl = [];  // spider-style legs: { hip, thigh, side, yaw, lift, phase }
    this.arms = [];   // zombie arms held out in front
    this.gills = [];  // gill frills that flare
    this.tailSegs = []; // a chain of tail segments that ripple (gillbacks)
  }
  /** Unlit material: eyes that glow in the dark. */
  glow(rgb) {
    const m = new THREE.MeshBasicMaterial({ color: new THREE.Color(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255).convertSRGBToLinear() });
    m.userData.glow = true;
    this.materials.push(m);
    return m;
  }
  /** A jointed leg sprawling out from (x, y, z) on `side`: thigh up and out, shin down to the ground. */
  crawlLeg(parent, side, x, y, z, yaw, thighLen, lift, shinLen, bend, mat, phase) {
    const hip = this.pivot(parent, x, y, z, 0, yaw, 0);
    const thigh = this.pivot(hip, 0, 0, 0, 0, 0, side * lift);
    this.box(thigh, thighLen, 0.07, 0.07, (thighLen / 2) * side, 0, 0, mat);
    const knee = this.pivot(thigh, thighLen * side, 0, 0, 0, 0, -side * bend);
    this.box(knee, shinLen, 0.06, 0.06, (shinLen / 2) * side, 0, 0, mat);
    this.crawl.push({ hip, thigh, side, yaw, lift: side * lift, phase });
  }
  /** A group hinged at (x, y, z) inside `parent`, optionally pre-rotated. */
  pivot(parent, x, y, z, rx = 0, ry = 0, rz = 0) {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    g.rotation.set(rx, ry, rz);
    parent.add(g);
    return g;
  }
  mat(map, extra = {}) {
    const m = new THREE.MeshLambertMaterial(Object.assign({ map }, extra));
    this.materials.push(m);
    return m;
  }
  solid(rgb) {
    const m = new THREE.MeshLambertMaterial({ color: new THREE.Color(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255).convertSRGBToLinear() });
    m.userData.base = m.color.clone();
    this.materials.push(m);
    return m;
  }
  box(parent, w, h, d, x, y, z, material) {
    const m = new THREE.Mesh(boxGeo(w, h, d), material);
    m.position.set(x, y, z);
    m.castShadow = true;
    parent.add(m);
    return m;
  }
  /** Leg hinged at its top so it can swing. */
  leg(w, h, d, x, yTop, z, material, phase) {
    const g = new THREE.Group();
    g.position.set(x, yTop, z);
    this.box(g, w, h, d, 0, -h / 2, 0, material);
    this.root.add(g);
    this.legs.push({ g, phase });
    return g;
  }
}

function buildModel(type, v) {
  const mb = new ModelBuilder();
  const R = mb.root;
  const fur = v.fur ? mb.mat(furTex(...v.fur)) : null;
  const faceMat = (opts) => [fur, fur, fur, fur, mb.mat(faceTex(v.face || v.fur[0], opts)), fur];
  let head = null;
  switch (type) {
    case 'cow': {
      mb.box(R, 0.9, 0.75, 1.3, 0, 1.0, 0, fur);
      for (const [x, z, ph] of [[-0.28, 0.45, 0], [0.28, 0.45, Math.PI], [-0.28, -0.45, Math.PI], [0.28, -0.45, 0]]) mb.leg(0.26, 0.64, 0.26, x, 0.64, z, fur, ph);
      head = new THREE.Group(); head.position.set(0, 1.2, 0.7); R.add(head);
      mb.box(head, 0.56, 0.54, 0.42, 0, 0.05, 0.18, faceMat({ muzzle: v.muzzle, fringe: v.fringe, eyeRow: 5 }));
      const horn = mb.solid(C.horn);
      const hl = v.longHorns ? 0.34 : 0.1;
      mb.box(head, hl, 0.1, 0.1, -0.28 - hl / 2, 0.28, 0.12, horn);
      mb.box(head, hl, 0.1, 0.1, 0.28 + hl / 2, 0.28, 0.12, horn);
      if (v.longHorns) { mb.box(head, 0.08, 0.16, 0.08, -0.6, 0.38, 0.12, horn); mb.box(head, 0.08, 0.16, 0.08, 0.6, 0.38, 0.12, horn); }
      if (v.name !== 'Angus') mb.box(R, 0.3, 0.12, 0.3, 0, 0.58, -0.25, mb.solid(C.pink));
      // Ears stick out sideways under the horns.
      const inner = mb.solid(v.muzzle || C.pink);
      for (const s of [-1, 1]) {
        const ear = mb.pivot(head, 0.28 * s, 0.14, 0.16, 0, 0, -0.25 * s);
        mb.box(ear, 0.16, 0.08, 0.05, 0.08 * s, 0, 0, fur);
        mb.box(ear, 0.11, 0.05, 0.01, 0.08 * s, 0, 0.03, inner);
        mb.ears.push({ g: ear, base: 0, side: s });
      }
      // Rope tail with a dark tuft, swishing at flies.
      const tail = mb.pivot(R, 0, 1.32, -0.66, 0.12);
      mb.box(tail, 0.06, 0.56, 0.06, 0, -0.28, 0, fur);
      mb.box(tail, 0.1, 0.14, 0.1, 0, -0.6, 0, mb.solid(v.tuft || [40, 34, 30]));
      mb.tails.push({ g: tail, axis: 'z', base: 0, amp: 0.22, speed: 1.4 });
      break;
    }
    case 'pig': {
      // Round barrel body: a main box with a narrower back and belly so the outline isn't a brick.
      const hoof = mb.solid(v.hoof || [96, 66, 60]);
      mb.box(R, 0.7, 0.56, 0.96, 0, 0.64, 0, fur);
      mb.box(R, 0.58, 0.08, 0.84, 0, 0.95, 0, fur);
      mb.box(R, 0.58, 0.07, 0.8, 0, 0.335, 0, fur);
      mb.box(R, 0.6, 0.48, 0.06, 0, 0.64, -0.5, fur); // rounded rump
      for (const [x, z, ph] of [[-0.19, 0.3, 0], [0.19, 0.3, Math.PI], [-0.19, -0.3, Math.PI], [0.19, -0.3, 0]]) {
        const lg = mb.leg(0.19, 0.38, 0.19, x, 0.38, z, fur, ph);
        mb.box(lg, 0.2, 0.07, 0.2, 0, -0.345, 0, hoof);
      }
      head = new THREE.Group(); head.position.set(0, 0.7, 0.46); R.add(head);
      mb.box(head, 0.52, 0.48, 0.36, 0, 0.02, 0.16, faceMat({ eyeRow: 5, wide: true }));
      const sn = mb.mat(snoutTex(v.snout)), sf = mb.solid(v.snout);
      mb.box(head, 0.3, 0.22, 0.1, 0, -0.08, 0.39, [sf, sf, sf, sf, sn, sf]);
      // Floppy ears that hang forward over the eyes.
      for (const s of [-1, 1]) {
        const ear = mb.pivot(head, 0.15 * s, 0.27, 0.3, 0.75, 0.35 * s, 0);
        mb.box(ear, 0.16, 0.03, 0.18, 0, 0.015, 0.085, fur);
        mb.ears.push({ g: ear, base: 0.75, side: s });
      }
      // Curly tail.
      const tail = mb.pivot(R, 0, 0.8, -0.52, -0.2);
      mb.box(tail, 0.07, 0.07, 0.12, 0, 0, -0.06, fur);
      mb.box(tail, 0.07, 0.14, 0.07, 0, 0.07, -0.13, fur);
      mb.box(tail, 0.07, 0.07, 0.1, 0, 0.14, -0.08, fur);
      mb.box(tail, 0.07, 0.07, 0.07, 0, 0.1, -0.04, fur);
      mb.tails.push({ g: tail, axis: 'y', base: 0, amp: 0.5, speed: 6 });
      break;
    }
    case 'chicken': {
      mb.box(R, 0.38, 0.36, 0.5, 0, 0.5, 0, fur);
      const legM = mb.solid(C.beak);
      mb.leg(0.06, 0.32, 0.06, -0.1, 0.32, 0, legM, 0);
      mb.leg(0.06, 0.32, 0.06, 0.1, 0.32, 0, legM, Math.PI);
      for (const s of [-1, 1]) {
        const w = new THREE.Group(); w.position.set(0.2 * s, 0.62, 0); R.add(w);
        mb.box(w, 0.05, 0.26, 0.38, 0.02 * s, -0.12, 0, fur);
        mb.wings.push({ g: w, side: s, axis: 'z' });
      }
      head = new THREE.Group(); head.position.set(0, 0.78, 0.22); R.add(head);
      mb.box(head, 0.26, 0.32, 0.2, 0, 0.06, 0.04, faceMat({ eyeRow: 5 }));
      mb.box(head, 0.18, 0.08, 0.14, 0, 0.04, 0.2, mb.solid(C.beak));
      mb.box(head, 0.08, 0.12, 0.06, 0, -0.06, 0.17, mb.solid(C.red));
      mb.box(head, 0.06, 0.08, 0.14, 0, 0.26, 0.04, mb.solid(C.red));
      // Tail feathers, cocked up.
      const tail = mb.pivot(R, 0, 0.62, -0.24, -0.6);
      mb.box(tail, 0.22, 0.2, 0.06, 0, 0.08, -0.03, fur);
      mb.tails.push({ g: tail, axis: 'x', base: -0.6, amp: 0.06, speed: 2.5 });
      break;
    }
    case 'deer': {
      // Slim body, cream belly, white rump and tail, long legs with dark hooves.
      const cream = mb.solid(v.belly || [232, 220, 196]), dark = mb.solid(C.hoof);
      mb.box(R, 0.48, 0.48, 1.0, 0, 1.08, 0, fur);
      mb.box(R, 0.4, 0.06, 0.78, 0, 0.83, 0.02, cream);
      mb.box(R, 0.34, 0.28, 0.02, 0, 1.08, -0.51, cream);
      const tail = new THREE.Group(); tail.position.set(0, 1.28, -0.5); tail.rotation.x = -0.5; R.add(tail);
      mb.box(tail, 0.12, 0.2, 0.06, 0, -0.08, -0.03, fur);
      mb.box(tail, 0.1, 0.18, 0.01, 0, -0.08, -0.065, cream);
      for (const [x, z, ph] of [[-0.15, 0.38, 0], [0.15, 0.38, Math.PI], [-0.15, -0.38, Math.PI], [0.15, -0.38, 0]]) {
        const lg = mb.leg(0.1, 0.84, 0.1, x, 0.86, z, fur, ph);
        mb.box(lg, 0.11, 0.07, 0.11, 0, -0.81, 0, dark);
      }
      // Neck and head share one group pivoting at the shoulders, so grazing lowers them together.
      head = new THREE.Group(); head.position.set(0, 1.2, 0.4); R.add(head);
      const neck = new THREE.Group(); neck.rotation.x = 0.5; head.add(neck);
      mb.box(neck, 0.2, 0.62, 0.22, 0, 0.28, 0, fur);
      mb.box(neck, 0.14, 0.42, 0.01, 0, 0.24, 0.115, cream);
      const eyes = mb.mat(eyeSideTex(v.face || v.fur[0]));
      mb.box(head, 0.26, 0.24, 0.28, 0, 0.6, 0.34, [eyes, eyes, fur, fur, fur, fur]);
      mb.box(head, 0.17, 0.15, 0.24, 0, 0.55, 0.58, fur);
      mb.box(head, 0.15, 0.04, 0.22, 0, 0.47, 0.58, cream);
      mb.box(head, 0.1, 0.07, 0.02, 0, 0.58, 0.705, mb.solid(C.black));
      const inner = mb.solid(v.ear || [214, 170, 140]);
      for (const s of [-1, 1]) {
        const ear = new THREE.Group(); ear.position.set(0.12 * s, 0.7, 0.28); ear.rotation.z = 0.45 * s; ear.rotation.y = -0.35 * s; head.add(ear);
        mb.box(ear, 0.18, 0.1, 0.04, 0.09 * s, 0, 0, fur);
        mb.box(ear, 0.13, 0.06, 0.01, 0.09 * s, 0, 0.025, inner);
        mb.ears.push({ g: ear, base: 0, side: s });
      }
      if (v.antlers) {
        const a = mb.solid(C.antler);
        for (const s of [-1, 1]) {
          const ant = new THREE.Group(); ant.position.set(0.07 * s, 0.72, 0.32); ant.rotation.z = -0.3 * s; ant.rotation.x = -0.35; head.add(ant);
          mb.box(ant, 0.05, 0.42, 0.05, 0, 0.21, 0, a);
          mb.box(ant, 0.05, 0.18, 0.05, 0, 0.22, 0.1, a);
          mb.box(ant, 0.05, 0.05, 0.16, 0, 0.38, 0.06, a);
          mb.box(ant, 0.05, 0.16, 0.05, 0, 0.46, 0.13, a);
          mb.box(ant, 0.05, 0.14, 0.05, 0.05 * s, 0.48, -0.04, a);
        }
      }
      break;
    }
    case 'squirrel': {
      const belly = mb.solid(v.belly);
      mb.box(R, 0.22, 0.22, 0.36, 0, 0.2, 0, fur);
      mb.box(R, 0.16, 0.06, 0.28, 0, 0.09, 0.02, belly);
      for (const [x, z, ph] of [[-0.08, 0.12, 0], [0.08, 0.12, Math.PI], [-0.08, -0.12, Math.PI], [0.08, -0.12, 0]]) mb.leg(0.06, 0.1, 0.06, x, 0.1, z, fur, ph);
      const tail = new THREE.Group(); tail.position.set(0, 0.24, -0.18); tail.rotation.x = -0.35; R.add(tail);
      mb.box(tail, 0.16, 0.42, 0.14, 0, 0.18, -0.06, fur);
      mb.box(tail, 0.16, 0.12, 0.18, 0, 0.42, 0.04, fur);
      mb.wings.push({ g: tail, side: 1, axis: 'x', base: -0.35, amp: 0.12 });
      head = new THREE.Group(); head.position.set(0, 0.32, 0.2); R.add(head);
      mb.box(head, 0.18, 0.18, 0.18, 0, 0, 0.04, faceMat({ eyeRow: 5, wide: true }));
      mb.box(head, 0.04, 0.08, 0.04, -0.06, 0.12, 0, fur);
      mb.box(head, 0.04, 0.08, 0.04, 0.06, 0.12, 0, fur);
      break;
    }
    case 'bear': {
      // Heavy body: deep chest under a shoulder hump, a lower rump, belly fur hanging below.
      const muzzle = mb.solid(v.muzzle), paw = mb.solid(v.paw || [44, 34, 28]), claw = mb.solid([222, 212, 190]);
      const belly = v.belly ? mb.solid(v.belly) : fur;
      mb.box(R, 0.96, 0.8, 1.36, 0, 1.0, -0.04, fur);
      mb.box(R, 0.84, 0.26, 0.56, 0, 1.46, 0.28, fur);
      mb.box(R, 0.8, 0.1, 1.04, 0, 0.57, 0.0, belly);
      mb.box(R, 0.16, 0.16, 0.12, 0, 1.2, -0.77, fur); // stub tail
      for (const [x, z, ph, wd] of [[-0.3, 0.42, 0, 0.3], [0.3, 0.42, Math.PI, 0.3], [-0.3, -0.48, Math.PI, 0.34], [0.3, -0.48, 0, 0.34]]) {
        const lg = mb.leg(wd, 0.66, wd + 0.02, x, 0.66, z, fur, ph);
        mb.box(lg, wd + 0.03, 0.1, wd + 0.1, 0, -0.61, 0.04, paw);
        for (const cx of [-0.09, 0, 0.09]) mb.box(lg, 0.05, 0.04, 0.05, cx, -0.64, wd / 2 + 0.11, claw);
      }
      // Head on a thick neck; the lower jaw is hinged so it can open in a growl.
      head = new THREE.Group(); head.position.set(0, 1.2, 0.62); R.add(head);
      mb.box(head, 0.56, 0.5, 0.3, 0, 0.02, 0.08, fur);
      mb.box(head, 0.58, 0.5, 0.42, 0, 0.1, 0.36, faceMat({ eyeRow: 5 }));
      mb.box(head, 0.32, 0.18, 0.24, 0, 0.02, 0.68, muzzle);
      mb.box(head, 0.12, 0.07, 0.04, 0, 0.065, 0.81, mb.solid(C.black));
      mb.box(head, 0.24, 0.02, 0.2, 0, -0.07, 0.68, mb.solid([96, 30, 36])); // inside of the mouth
      const jaw = mb.pivot(head, 0, -0.07, 0.56);
      mb.box(jaw, 0.28, 0.09, 0.26, 0, -0.045, 0.13, muzzle);
      for (const s of [-1, 1]) mb.box(jaw, 0.04, 0.04, 0.03, 0.08 * s, 0.015, 0.19, claw); // fangs, hidden until it opens up
      mb.jaw = jaw;
      const inner = mb.solid(v.ear || [60, 42, 34]);
      for (const s of [-1, 1]) {
        const ear = mb.pivot(head, 0.22 * s, 0.36, 0.3);
        mb.box(ear, 0.16, 0.16, 0.08, 0, 0.06, 0, fur);
        mb.box(ear, 0.1, 0.1, 0.01, 0, 0.06, 0.045, inner);
        mb.ears.push({ g: ear, base: 0, side: s });
      }
      break;
    }
    case 'fish': {
      // Slim body, a head with an eye on each side, a vertical tail fin that sweeps to swim.
      const fin = mb.solid(v.fin), lightBelly = mb.solid(v.belly || [228, 226, 210]);
      mb.box(R, 0.14, 0.2, 0.32, 0, 0.15, 0, fur);
      mb.box(R, 0.1, 0.03, 0.26, 0, 0.045, 0.01, lightBelly);
      const eL = mb.mat(smallEyeTex(v.fur[0], -1, v.eyeRing)), eR = mb.mat(smallEyeTex(v.fur[0], 1, v.eyeRing));
      mb.box(R, 0.12, 0.17, 0.1, 0, 0.145, 0.2, [eL, eR, fur, lightBelly, fin, fur]); // +x face runs front-to-back left-to-right
      mb.box(R, 0.02, 0.08, 0.16, 0, 0.28, -0.01, fin); // dorsal fin
      for (const s of [-1, 1]) mb.box(R, 0.06, 0.01, 0.05, 0.09 * s, 0.09, 0.12, fin);
      const tail = mb.pivot(R, 0, 0.15, -0.16);
      mb.box(tail, 0.03, 0.08, 0.06, 0, 0, -0.03, fur);
      mb.box(tail, 0.02, 0.22, 0.1, 0, 0, -0.1, fin);
      mb.wings.push({ g: tail, side: 1, fin: true });
      break;
    }
    case 'bird': {
      // Round little body, a tail, wings folded at the sides that open out to fly.
      const breast = mb.solid(v.breast || v.fur[0]), beak = mb.solid(v.beak || [64, 56, 48]);
      const legM = mb.solid([96, 74, 62]), wingM = mb.mat(furTex(v.wing || v.fur[0], 'plain'));
      mb.box(R, 0.15, 0.15, 0.24, 0, 0.18, 0, fur);
      mb.box(R, 0.13, 0.12, 0.02, 0, 0.16, 0.12, breast);
      mb.box(R, 0.12, 0.02, 0.18, 0, 0.1, 0.02, breast);
      for (const s of [-1, 1]) {
        const lg = mb.leg(0.02, 0.1, 0.02, 0.04 * s, 0.1, 0.01, legM, s > 0 ? 0 : Math.PI);
        mb.box(lg, 0.03, 0.01, 0.05, 0, -0.095, 0.015, legM);
      }
      const tail = mb.pivot(R, 0, 0.2, -0.11, 0.3);
      mb.box(tail, 0.1, 0.02, 0.15, 0, 0, -0.075, wingM);
      mb.tails.push({ g: tail, axis: 'x', base: 0.3, amp: 0.08, speed: 3 });
      head = new THREE.Group(); head.position.set(0, 0.27, 0.1); R.add(head);
      const eL = mb.mat(smallEyeTex(v.head || v.fur[0], -1)), eR = mb.mat(smallEyeTex(v.head || v.fur[0], 1));
      const hm = v.head ? mb.solid(v.head) : fur;
      mb.box(head, 0.12, 0.12, 0.12, 0, 0.03, 0.02, [eL, eR, hm, hm, hm, hm]);
      mb.box(head, 0.04, 0.035, 0.07, 0, 0.02, 0.11, beak);
      for (const s of [-1, 1]) {
        const w = mb.pivot(R, 0.075 * s, 0.24, 0.01);
        mb.box(w, 0.015, 0.12, 0.2, 0.008 * s, -0.06, -0.01, wingM);
        mb.box(w, 0.015, 0.05, 0.12, 0.008 * s, -0.135, -0.05, wingM);
        mb.wings.push({ g: w, side: s, bird: true });
      }
      break;
    }
    case 'spider': {
      const shell = mb.mat(shellTex(v.shell, v.marks)), dark = mb.solid(v.shell.map((c) => c * 0.75));
      const ab = mb.pivot(R, 0, 0.42, -0.12, -0.14); // abdomen, tipped up at the back
      mb.box(ab, 0.7, 0.5, 0.74, 0, 0.04, -0.36, shell);
      mb.box(R, 0.46, 0.28, 0.42, 0, 0.36, 0.12, shell);
      head = new THREE.Group(); head.position.set(0, 0.38, 0.32); R.add(head);
      mb.box(head, 0.34, 0.26, 0.24, 0, 0, 0.12, [shell, shell, shell, shell, mb.mat(spiderFaceTex(v.shell, v.eye)), shell]);
      const eye = mb.glow(v.eye);
      for (const s of [-1, 1]) mb.box(head, 0.05, 0.05, 0.01, 0.062 * s, 0.025, 0.245, eye);
      const jaw = mb.pivot(head, 0, -0.1, 0.2);
      for (const s of [-1, 1]) mb.box(jaw, 0.06, 0.13, 0.06, 0.05 * s, -0.05, 0.02, dark);
      mb.jaw = jaw;
      const zs = [0.26, 0.15, 0.04, -0.07], spread = [0.62, 0.2, -0.2, -0.6];
      for (let k = 0; k < 4; k++) for (const s of [-1, 1]) mb.crawlLeg(R, s, 0.2 * s, 0.36, zs[k], -s * spread[k], 0.52, 0.75, 0.74, 1.95, dark, (k + (s > 0 ? 1 : 0)) % 2 ? Math.PI : 0);
      break;
    }
    case 'zombie': {
      const skin = mb.mat(skinTex(v.skin)), shirt = mb.mat(clothTex('shirt', v.shirt)), pants = mb.mat(clothTex('pants', v.pants));
      for (const [x, ph] of [[-0.13, 0], [0.13, Math.PI]]) mb.leg(0.24, 0.76, 0.24, x, 0.76, 0, pants, ph);
      mb.box(R, 0.5, 0.72, 0.28, 0, 1.12, 0, shirt);
      head = new THREE.Group(); head.position.set(0, 1.48, 0); R.add(head);
      const top = v.hair ? mb.solid(v.hair) : skin;
      mb.box(head, 0.46, 0.46, 0.46, 0, 0.23, 0, [skin, skin, top, skin, mb.mat(zombieFaceTex(v.skin, v.hair)), skin]);
      if (v.helmet) {
        mb.box(head, 0.52, 0.13, 0.52, 0, 0.45, 0, mb.solid(v.helmet));
        mb.box(head, 0.12, 0.09, 0.03, 0, 0.42, 0.27, mb.glow([255, 226, 150])); // a lamp that still works
      }
      const eye = mb.glow([170, 190, 96]);
      for (const s of [-1, 1]) mb.box(head, 0.05, 0.04, 0.01, 0.115 * s, 0.25, 0.232, eye);
      for (const s of [-1, 1]) {
        const arm = mb.pivot(R, 0.37 * s, 1.4, 0, -1.4, 0, 0);
        mb.box(arm, 0.24, 0.3, 0.24, 0, -0.12, 0, shirt);
        mb.box(arm, 0.2, 0.46, 0.2, 0, -0.48, 0, skin);
        mb.arms.push({ g: arm, side: s });
      }
      break;
    }
    case 'dripfang': {
      // A tapering body of rock: hanging from a ceiling by its thick end it passes for a stone spike.
      const rock = mb.mat(rockTex(v.rock)), dark = mb.solid(v.rock.map((c) => c * 0.7));
      mb.box(R, 0.62, 0.46, 0.46, 0, 0.42, -0.3, rock);
      mb.box(R, 0.46, 0.38, 0.36, 0, 0.4, 0.08, rock);
      for (const [x, z, h] of [[0, -0.32, 0.22], [0.18, -0.2, 0.14], [-0.17, -0.38, 0.16], [0.02, 0.04, 0.12], [-0.12, -0.1, 0.1]]) mb.box(R, 0.11, h, 0.11, x, 0.65 + h / 2, z, rock);
      mb.box(R, 0.3, 0.3, 0.16, 0, 0.42, -0.6, rock); // the root it hangs by
      head = new THREE.Group(); head.position.set(0, 0.38, 0.28); R.add(head);
      mb.box(head, 0.32, 0.28, 0.3, 0, 0.02, 0.12, [rock, rock, rock, rock, mb.mat(rockFaceTex(v.rock, v.glow)), rock]);
      const eye = mb.glow(v.glow);
      for (const s of [-1, 1]) mb.box(head, 0.06, 0.03, 0.01, 0.1 * s, 0.07, 0.272, eye);
      const jaw = mb.pivot(head, 0, -0.12, 0.02);
      mb.box(jaw, 0.28, 0.07, 0.28, 0, -0.035, 0.14, dark);
      const fang = mb.solid([236, 228, 206]);
      for (const s of [-1, 1]) mb.box(jaw, 0.05, 0.16, 0.05, 0.09 * s, -0.1, 0.25, fang);
      mb.jaw = jaw;
      const zs = [0.12, -0.08, -0.28], spread = [0.5, 0, -0.5];
      for (let k = 0; k < 3; k++) for (const s of [-1, 1]) mb.crawlLeg(R, s, 0.2 * s, 0.3, zs[k], -s * spread[k], 0.36, 0.7, 0.54, 1.9, dark, (k + (s > 0 ? 1 : 0)) % 2 ? Math.PI : 0);
      break;
    }
    case 'gillback': {
      const hide = mb.mat(hideTex(v.hide, v.belly)), belly = mb.solid(v.belly), finM = mb.solid(v.fin), gill = mb.solid(v.gill);
      mb.box(R, 0.54, 0.32, 0.92, 0, 0.36, 0, hide);
      mb.box(R, 0.44, 0.04, 0.8, 0, 0.19, 0.02, belly);
      mb.box(R, 0.04, 0.16, 0.8, 0, 0.58, -0.02, finM); // dorsal frill
      for (const [x, z, ph] of [[-0.32, 0.3, 0], [0.32, 0.3, Math.PI], [-0.32, -0.3, Math.PI], [0.32, -0.3, 0]]) {
        const lg = mb.leg(0.14, 0.26, 0.14, x, 0.3, z, hide, ph);
        mb.box(lg, 0.2, 0.04, 0.22, 0, -0.25, 0.04, belly); // webbed feet
      }
      head = new THREE.Group(); head.position.set(0, 0.4, 0.44); R.add(head);
      const eL = mb.mat(smallEyeTex(v.hide, -1, v.eyeRing)), eR = mb.mat(smallEyeTex(v.hide, 1, v.eyeRing));
      mb.box(head, 0.42, 0.22, 0.4, 0, 0.04, 0.2, [eL, eR, hide, belly, mb.mat(lizardFaceTex(v.hide)), hide]);
      const jaw = mb.pivot(head, 0, -0.07, 0.02);
      mb.box(jaw, 0.38, 0.07, 0.4, 0, -0.035, 0.2, belly);
      const tooth = mb.solid([240, 236, 220]);
      for (const s of [-1, 1]) for (const z of [0.34, 0.22]) mb.box(jaw, 0.03, 0.05, 0.03, 0.15 * s, 0.02, z, tooth);
      mb.jaw = jaw;
      for (const s of [-1, 1]) { // gill frills behind the jaw
        const g = mb.pivot(head, 0.21 * s, 0.04, 0, 0, 0, 0);
        mb.box(g, 0.02, 0.28, 0.16, 0.01 * s, 0, -0.06, gill);
        mb.gills.push({ g, side: s });
      }
      let parent = R, at = [0, 0.36, -0.44];
      for (const [w, h, l] of [[0.3, 0.22, 0.46], [0.2, 0.16, 0.44], [0.12, 0.1, 0.42]]) {
        const g = mb.pivot(parent, ...at);
        mb.box(g, w, h, l, 0, 0, -l / 2, hide);
        mb.tailSegs.push(g);
        parent = g; at = [0, 0, -l];
      }
      mb.box(parent, 0.03, 0.22, 0.36, 0, 0.08, -0.24, finM);
      break;
    }
    case 'butterfly': {
      const body = mb.solid([30, 26, 24]);
      mb.box(R, 0.04, 0.04, 0.2, 0, 0.12, 0, body);
      const wm = mb.mat(wingTex(...v.wing), { side: THREE.DoubleSide, alphaTest: 0.5 });
      for (const s of [-1, 1]) {
        const w = new THREE.Group(); w.position.set(0.02 * s, 0.12, 0); R.add(w);
        const plane = new THREE.Mesh(new THREE.PlaneGeometry(0.24, 0.24), wm);
        plane.rotation.x = -Math.PI / 2;
        plane.position.set(0.12 * s, 0, 0);
        if (s < 0) plane.scale.x = -1;
        w.add(plane);
        mb.wings.push({ g: w, side: s, axis: 'z', butterfly: true });
      }
      break;
    }
  }
  // `scale` marks a young model (fawns); `size` is just a bigger or smaller breed (crows).
  const scale = (v.scale || 1) * (v.size || 1);
  R.scale.setScalar(scale);
  for (const m of mb.materials) if (!m.userData.base) m.userData.base = m.color.clone();
  return { root: R, head, legs: mb.legs, wings: mb.wings, ears: mb.ears, tails: mb.tails, jaw: mb.jaw, materials: mb.materials, scale,
    crawl: mb.crawl, arms: mb.arms, gills: mb.gills, tailSegs: mb.tailSegs };
}

// ---------------------------------------------------------------------------
// Spawn tables
// ---------------------------------------------------------------------------
const SPAWNS = {
  [BIOME.PLAINS]: [['cow', 30], ['pig', 24], ['chicken', 24], ['butterfly', 22], ['bird', 14]],
  [BIOME.FOREST]: [['pig', 16], ['chicken', 12], ['deer', 24], ['squirrel', 26], ['bear', 7], ['butterfly', 15], ['bird', 24]],
  [BIOME.TAIGA]: [['deer', 26], ['squirrel', 26], ['bear', 8], ['cow', 10], ['bird', 16]],
  [BIOME.SNOWY]: [['bear', 10], ['deer', 12], ['bird', 5]],
  [BIOME.DESERT]: [],
  [BIOME.MOUNTAINS]: [['deer', 20], ['cow', 6]],
};
function variantFor(type, biome) {
  const vs = SPECIES[type].variants;
  if (type === 'bear') {
    if (biome === BIOME.SNOWY) return 2;
    return Math.random() < 0.5 ? 0 : 1;
  }
  if (type === 'deer') { const r = Math.random(); return r < 0.45 ? 0 : r < 0.75 ? 1 : 2; }
  if (type === 'bird') return biome === BIOME.SNOWY || biome === BIOME.TAIGA ? (Math.random() < 0.5 ? 4 : 3) : Math.floor(Math.random() * 4);
  if (type === 'fish') return biome === BIOME.TAIGA || biome === BIOME.SNOWY || biome === BIOME.MOUNTAINS ? 0 : Math.floor(Math.random() * vs.length);
  return Math.floor(Math.random() * vs.length);
}

/** Upper limit per species so no single animal floods the world. */
const TYPE_CAP = { bear: 3, deer: 12, squirrel: 10, butterfly: 12, cow: 12, pig: 12, chicken: 12, fish: 16, bird: 12 };

const GROUND = new Set([B.GRASS, B.SNOWY_GRASS, B.DIRT, B.SAND, B.SNOW]);

// ---------------------------------------------------------------------------
// Entities
// ---------------------------------------------------------------------------
let NEXT_ID = 1;
/** Measures a leg once: how far its foot reaches below the hip, and how far the foot sticks out front and back. */
function legExtent(L) {
  let len = 0, zMin = 0, zMax = 0;
  for (const c of L.g.children) {
    if (!c.geometry) continue;
    if (!c.geometry.boundingBox) c.geometry.computeBoundingBox();
    const b = c.geometry.boundingBox;
    len = Math.max(len, -(c.position.y + b.min.y));
    zMin = Math.min(zMin, c.position.z + b.min.z);
    zMax = Math.max(zMax, c.position.z + b.max.z);
  }
  L.len = len; L.zMin = zMin; L.zMax = zMax;
}
const HURT_RED = new THREE.Color(1, 0.15, 0.15);
const DEAD_BOX = new THREE.Box3();
const TORCH_TINT = new THREE.Color(1, 0.8, 0.52);
const DRY_TINT = new THREE.Color(0.62, 0.58, 0.48);
/** Lets a material glow in its own texture's colours (for torch light). */
function glowable(mat) {
  if (mat.emissive && mat.map && mat.emissiveMap !== mat.map) { mat.emissiveMap = mat.map; mat.needsUpdate = true; }
}

class Mob {
  constructor(type, variant, x, y, z) {
    this.id = NEXT_ID++;
    this.kind = 'mob';
    this.type = type;
    this.spec = SPECIES[type];
    this.variantIndex = variant;
    this.variant = this.spec.variants[variant];
    const model = buildModel(type, this.variant);
    Object.assign(this, model);
    this.w = this.spec.w * this.scale;
    this.h = this.spec.h * this.scale;
    this.pos = { x, y, z };
    this.prev = { x, y, z };
    this.vel = { x: 0, y: 0, z: 0 };
    this.yaw = Math.random() * TAU;
    this.prevYaw = this.yaw;
    this.hp = this.spec.hp;
    this.onGround = false;
    this.collidedH = false;
    this.inWater = false;
    this.state = 'idle';
    this.timer = 20 + Math.random() * 60;
    this.target = null;
    this.walk = 0; this.prevWalk = 0; this.walkAmp = 0;
    this.hurtTime = 0;
    this.invuln = 0;
    this.attackCd = 0;
    this.dead = false;
    this.deathTime = 0;
    this.headPitch = 0;
    this.flap = Math.random() * TAU;
    this.home = { x, y, z };
    this.age = 0;
    this.light = 1;
    this.baby = false;
    this.growth = 1; // body scale factor while young (fawns use their own small model instead)
    this.grow = 0;   // ticks until grown up
    this.earT = 0;   // ear flick countdown
    this.bodyPitch = 0; this.bodyRoll = 0; // fish and birds tilt with their motion
    this.wingPose = 0; // birds: 0 folded, 1 flapping, 2 gliding
    this.jawOpen = 0; this.mouthT = 0;
    if (this.head) this.head.rotation.order = 'YXZ';
    initBrain(this);
  }

  get name() { return `${this.size > 1.6 ? 'Giant ' : ''}${this.variant.name} ${this.type[0].toUpperCase()}${this.type.slice(1)}`; }

  box() {
    const r = this.w / 2;
    return new AABB(this.pos.x - r, this.pos.y, this.pos.z - r, this.pos.x + r, this.pos.y + this.h, this.pos.z + r);
  }
}

class ItemEntity {
  constructor(id, count, x, y, z, vx = 0, vy = 0, vz = 0) {
    this.id = NEXT_ID++;
    this.kind = 'item';
    this.item = id;
    this.count = count;
    this.pos = { x, y, z };
    this.prev = { x, y, z };
    this.vel = { x: vx, y: vy, z: vz };
    this.w = 0.25; this.h = 0.25;
    this.age = 0;
    this.pickupDelay = 10;
    this.spin = Math.random() * TAU;
    this.onGround = false;
  }
}

// ---------------------------------------------------------------------------
// Manager
// ---------------------------------------------------------------------------
export class EntityManager {
  /**
   * @param {THREE.Scene} scene
   * @param {World} world
   * @param {object} opts { atlas, particles, audio, animals: bool, cap }
   */
  constructor(scene, world, opts) {
    this.scene = scene;
    this.world = world;
    this.atlas = opts.atlas;
    this.atlasCanvas = opts.atlasCanvas;
    this.particles = opts.particles;
    this.audio = opts.audio;
    this.animals = opts.animals !== false;
    this.cap = opts.cap ?? 60;
    this.mobs = [];
    this.items = [];
    this.group = new THREE.Group();
    scene.add(this.group);
    this.spawnedChunks = new Set();
    this.refillTimer = 200;
    this.difficulty = 'normal';
    this.isNight = false;
    this.creative = false;
    this.player = null; // { pos, crouched, alive }
    /** (mob, damage) when an animal hits the player. */
    this.onAttackPlayer = null;
    /** (itemId, count) -> leftover count when the player walks over an item. */
    this.onPickup = null;
    /** The player's position while they hold a torch (it lights animals and items around them). */
    this.heldLight = null;

    this.itemCubeGeo = new THREE.BoxGeometry(1, 1, 1);
    this.itemBaseUV = this.itemCubeGeo.attributes.uv.array.slice();
    this.itemMat = new THREE.MeshLambertMaterial({ map: this.atlas, alphaTest: 0.5, side: THREE.DoubleSide });
    this.itemGeoCache = new Map();
    this.brain = new Brain(this);
    this.monsters = new MonsterBrain(this);
    /** 0 (night) .. 1 (day) and rain 0..1, kept up to date by the game (zombies burn, spiders hunt at night). */
    this.dayLevel = 1;
    this.rain = 0;
  }

  isFlower(id) { return FLOWERS.includes(id); }

  /** Light from a torch the player is holding (heldLight is the player's position, or null). */
  heldLightAt(x, y, z) {
    const h = this.heldLight;
    if (!h) return 0;
    const d = Math.hypot(x - h.x, y - (h.y + 1.2), z - h.z);
    return d >= 9 ? 0 : Math.pow(1 - d / 9, 1.1);
  }

  get count() { return this.mobs.length; }

  // -------------------------------------------------------------- spawning
  /** Called by the world the first time a chunk generates. */
  chunkGenerated(chunk) {
    if (!this.animals) return;
    const key = World.key(chunk.cx, chunk.cz);
    if (this.spawnedChunks.has(key)) return;
    this.spawnedChunks.add(key);
    if (this.mobs.length >= this.cap) return;
    if (Math.random() < 0.3) this.trySpawnFish(chunk);
    if (Math.random() > 0.2) return;
    this.trySpawnGroup(chunk);
  }

  /** A school of fish in a chunk's deeper water (lakes and the sea). */
  trySpawnFish(chunk) {
    if (this.mobs.reduce((n, m) => n + (m.type === 'fish' ? 1 : 0), 0) >= TYPE_CAP.fish) return 0;
    const bl = chunk.blocks, at = (x, y, z) => bl[x | (z << 4) | (y << 8)];
    for (let tries = 0; tries < 8; tries++) {
      const lx = 2 + Math.floor(Math.random() * 12), lz = 2 + Math.floor(Math.random() * 12);
      let top = -1;
      for (let y = Math.min(chunk.maxY, CHUNK_HEIGHT - 2); y > 2; y--) { const id = at(lx, y, lz); if (IS_WATER[id]) { top = y; break; } if (id !== B.AIR) break; }
      if (top < 0 || !IS_WATER[at(lx, top - 2, lz)]) continue;
      const n = 3 + Math.floor(Math.random() * 4), v = variantFor('fish', chunk.biome);
      let spawned = 0;
      let have = this.mobs.reduce((k, m) => k + (m.type === 'fish' ? 1 : 0), 0);
      for (let i = 0; i < n && this.mobs.length < this.cap && have < TYPE_CAP.fish; i++, have++) {
        let x = chunk.cx * 16 + lx + 0.5 + rnd(-1, 1), z = chunk.cz * 16 + lz + 0.5 + rnd(-1, 1);
        const y = top - 1.2 - Math.random() * 0.6;
        // A school straddling the shore would strand some fish: keep every one over water.
        if (!IS_WATER[this.world.getBlock(Math.floor(x), Math.floor(y), Math.floor(z))] || !IS_WATER[this.world.getBlock(Math.floor(x), Math.floor(y + 0.4), Math.floor(z))]) {
          x = chunk.cx * 16 + lx + 0.5; z = chunk.cz * 16 + lz + 0.5;
        }
        const m = this.spawn('fish', x, y, z, Math.random() < 0.8 ? v : null);
        if (m) spawned++;
      }
      return spawned;
    }
    return 0;
  }

  trySpawnGroup(chunk) {
    const table = SPAWNS[chunk.biome];
    if (!table || !table.length) return 0;
    const total = table.reduce((s, [, w]) => s + w, 0);
    let r = Math.random() * total, type = table[0][0];
    for (const [t, w] of table) { if ((r -= w) < 0) { type = t; break; } }
    const have = this.mobs.reduce((n, m) => n + (m.type === type ? 1 : 0), 0);
    if (have >= (TYPE_CAP[type] ?? 12)) return 0;
    const n = type === 'bear' ? (Math.random() < 0.35 ? 2 : 1) : type === 'bird' ? 1 + Math.floor(Math.random() * 3) : 2 + Math.floor(Math.random() * 3);
    const cx = 2 + Math.floor(Math.random() * 12), cz = 2 + Math.floor(Math.random() * 12);
    let spawned = 0;
    for (let i = 0; i < n && this.mobs.length < this.cap; i++) {
      const lx = Math.min(15, Math.max(0, cx + Math.floor(rnd(-3, 4)))), lz = Math.min(15, Math.max(0, cz + Math.floor(rnd(-3, 4))));
      const y = this.surfaceIn(chunk, lx, lz, type === 'butterfly');
      if (y < 0) continue;
      const wx = chunk.cx * 16 + lx + 0.5, wz = chunk.cz * 16 + lz + 0.5;
      const young = i > 0 && type !== 'butterfly' && type !== 'bird' && Math.random() < (type === 'bear' ? 1 : 0.2);
      const m = this.spawn(type, wx, y + (type === 'butterfly' ? 1.2 : 0), wz, variantFor(type, chunk.biome), young);
      if (young && m && type === 'bear') m.leader = this.mobs[this.mobs.length - 2] || null;
      spawned++;
    }
    return spawned;
  }

  /** y of the first free cell above valid ground in a chunk column, or -1. */
  surfaceIn(chunk, lx, lz, needFlower = false) {
    const bl = chunk.blocks;
    for (let y = Math.min(chunk.maxY, CHUNK_HEIGHT - 3); y > 1; y--) {
      const id = bl[lx | (lz << 4) | (y << 8)];
      if (id === B.AIR || BLOCKS[id].plant) continue;
      if (!GROUND.has(id)) return -1;
      const a1 = bl[lx | (lz << 4) | ((y + 1) << 8)], a2 = bl[lx | (lz << 4) | ((y + 2) << 8)];
      if (SOLID[a1] || SOLID[a2] || IS_WATER[a1]) return -1;
      if (needFlower && !BLOCKS[a1].plant) {
        // butterflies prefer flowery spots, but accept any grass in daylight
        if (Math.random() < 0.5) return -1;
      }
      return y + 1;
    }
    return -1;
  }

  spawn(type, x, y, z, variant = null, baby = false, opts = null) {
    if (!SPECIES[type]) return null;
    let v = variant ?? Math.floor(Math.random() * SPECIES[type].variants.length);
    if (baby && type === 'deer') v = 2;
    const m = new Mob(type, v, x, y, z);
    this.group.add(m.root);
    this.mobs.push(m);
    const sp = m.spec;
    if (sp.sizes) {
      // Spiders come in all sizes, mostly big.
      const [a, b, big] = sp.sizes;
      let sz = opts?.size ?? (Math.random() < big ? rnd(1.35, b) : rnd(a, 1.25));
      sz = Math.min(sz, opts?.maxSize ?? b);
      m.size = sz; m.scale *= sz;
      m.hp = Math.round(sp.hp * (0.55 + 0.45 * sz));
      m.dmgMul = 0.6 + 0.4 * sz;
      this.resize(m);
    }
    if (sp.crawler) { m.surf = 'floor'; m.fold = 0; m.climbCd = 0; }
    if (sp.amphibious) m.wet = 260;
    // Fawns are their own small spotted model and grow into a doe or buck.
    if (baby || m.variant.scale) {
      m.baby = true;
      m.grow = baby ? GROW_TICKS : Math.floor(GROW_TICKS * rnd(0.3, 1));
      if (!m.variant.scale) m.growth = 0.5 + 0.5 * (1 - m.grow / GROW_TICKS);
      this.resize(m);
    }
    return m;
  }

  resize(m) {
    const s = m.scale * m.growth;
    m.w = m.spec.w * s; m.h = m.spec.h * s;
  }

  /** Swaps an animal's model for another variant's (a fawn growing up). */
  replaceModel(m, v) {
    this.group.remove(m.root);
    for (const mat of m.materials) mat.dispose();
    m.variantIndex = v; m.variant = m.spec.variants[v];
    Object.assign(m, buildModel(m.type, m.variant));
    if (m.head) m.head.rotation.order = 'YXZ';
    this.group.add(m.root);
    this.resize(m);
  }

  growUp(m) {
    m.baby = false; m.grow = 0; m.growth = 1;
    if (m.type === 'deer' && m.variant.scale) this.replaceModel(m, Math.random() < 0.5 ? 0 : 1);
    else this.resize(m);
  }

  /** A few hearts rising from an animal. */
  hearts(m, n = 1) {
    if (!this.particles) return;
    for (let k = 0; k < n; k++) this.particles.spawnHeart(m.pos.x + rnd(-m.w / 2, m.w / 2), m.pos.y + m.h + rnd(-0.1, 0.3), m.pos.z + rnd(-m.w / 2, m.w / 2));
  }

  /**
   * The player offers held food to an animal. Returns true if it was eaten:
   * calms an angry or wild bear, speeds up a youngster's growth, starts courtship, or heals.
   */
  feed(m, id) {
    if (m.dead || !m.spec.foods || !m.spec.foods.includes(id)) return false;
    const it = ITEMS[id];
    const crumbs = () => {
      if (this.particles && it) this.particles.spawnItemCrumbs(m.pos.x, m.pos.y + m.h * 0.8, m.pos.z, it.tile ?? BLOCKS[id].side);
      if (this.audio) this.audio.play('eat', { pos: { x: m.pos.x, y: m.pos.y + m.h * 0.8, z: m.pos.z }, vol: 0.5, vary: 0.1 });
    };
    if (m.spec.neutral && (m.anger > 0 || m.calm <= 0)) {
      m.anger = 0; m.calm = 6000; m.panic = 0; m.think = 0;
      if (m.goal === 'chase' || m.goal === 'warn') { m.goal = 'idle'; m.goalT = 40; m.nav = null; }
      crumbs(); this.hearts(m, 3); this.sound(m, 0.6, 1.25);
      return true;
    }
    if (m.baby) { m.grow = Math.max(1, m.grow - GROW_TICKS * 0.1); crumbs(); return true; }
    if (m.love <= 0 && m.loveCd <= 0) { m.love = LOVE_TICKS; m.think = 0; crumbs(); this.hearts(m, 4); this.sound(m, 0.7, 1.1); return true; }
    if (m.hp < m.spec.hp) { m.hp = Math.min(m.spec.hp, m.hp + 2); crumbs(); return true; }
    return false;
  }

  /** Two animals in love meet: a youngster is born between them. */
  breed(a, b) {
    for (const o of [a, b]) { o.love = 0; o.loveCd = BREED_COOLDOWN; o.mate = null; o.goal = 'idle'; o.goalT = 60; o.nav = null; }
    const x = (a.pos.x + b.pos.x) / 2, y = Math.max(a.pos.y, b.pos.y) + 0.1, z = (a.pos.z + b.pos.z) / 2;
    const v = (Math.random() < 0.5 ? a : b).variantIndex;
    const baby = this.spawn(a.type, x, y, z, v, true);
    if (!baby) return;
    baby.leader = a;
    baby.yaw = baby.prevYaw = a.yaw;
    this.hearts(baby, 6);
    this.sound(baby, 1, 1.2);
  }

  /** Periodically tops up animals in loaded chunks some distance from the player. */
  refill() {
    if (!this.animals || !this.player || this.mobs.length >= this.cap * 0.6) return;
    const p = this.player.pos;
    const a = Math.random() * TAU, d = rnd(28, 60);
    const x = Math.floor(p.x + Math.cos(a) * d), z = Math.floor(p.z + Math.sin(a) * d);
    const c = this.world.getChunk(x >> 4, z >> 4);
    if (c && c.generated && c.meshes) { if (Math.random() < 0.35) this.trySpawnFish(c); else this.trySpawnGroup(c); }
  }

  // -------------------------------------------------------------- items
  dropItem(id, count, x, y, z, vx = rnd(-0.08, 0.08), vy = 0.2, vz = rnd(-0.08, 0.08)) {
    if (!ITEMS[id] || count <= 0) return null;
    const e = new ItemEntity(id, count, x, y, z, vx, vy, vz);
    e.mesh = this.makeItemMesh(id);
    this.group.add(e.mesh);
    this.items.push(e);
    return e;
  }

  makeItemMesh(id) {
    const it = ITEMS[id];
    let geo = this.itemGeoCache.get(id);
    if (!geo) {
      if (it.flat && this.atlasCanvas) {
        geo = itemGeometry(this.atlasCanvas, it.tile); // 3D pixel sprite, shared with the held item
      } else if (it.flat) {
        geo = new THREE.PlaneGeometry(1, 1);
        const t = it.tile, uv = geo.attributes.uv;
        const u0 = TILE_UV[t * 4], v0 = TILE_UV[t * 4 + 1], u1 = TILE_UV[t * 4 + 2], v1 = TILE_UV[t * 4 + 3];
        for (let i = 0; i < 4; i++) uv.setXY(i, uv.getX(i) ? u1 : u0, uv.getY(i) ? v1 : v0);
      } else {
        geo = this.itemCubeGeo.clone();
        const b = BLOCKS[id], uv = geo.attributes.uv;
        const tiles = [b.side, b.side, b.top, b.bottom, b.front ?? b.side, b.side];
        for (let f = 0; f < 6; f++) {
          const t = tiles[f];
          const u0 = TILE_UV[t * 4], v0 = TILE_UV[t * 4 + 1], u1 = TILE_UV[t * 4 + 2], v1 = TILE_UV[t * 4 + 3];
          for (let i = 0; i < 4; i++) {
            const k = f * 4 + i;
            uv.setXY(k, this.itemBaseUV[k * 2] ? u1 : u0, this.itemBaseUV[k * 2 + 1] ? v1 : v0);
          }
        }
      }
      this.itemGeoCache.set(id, geo);
    }
    const mat = this.itemMat.clone();
    if (geo.attributes.color) mat.vertexColors = true; // baked edge shading on 3D sprites
    const mesh = new THREE.Mesh(geo, mat);
    mesh.scale.setScalar(it.flat ? 0.42 : 0.25);
    mesh.castShadow = true;
    return mesh;
  }

  // -------------------------------------------------------------- combat
  /** Nearest mob hit by a ray: { mob, dist } or null. */
  raycast(ox, oy, oz, dx, dy, dz, maxDist) {
    let best = null;
    for (const m of this.mobs) {
      if (m.dead) continue;
      const b = m.box();
      let t0 = 0, t1 = maxDist;
      const slab = (o, d, mn, mx) => {
        if (Math.abs(d) < 1e-9) return o >= mn && o <= mx;
        let a = (mn - o) / d, c = (mx - o) / d;
        if (a > c) [a, c] = [c, a];
        t0 = Math.max(t0, a); t1 = Math.min(t1, c);
        return t0 <= t1;
      };
      if (slab(ox, dx, b.minX, b.maxX) && slab(oy, dy, b.minY, b.maxY) && slab(oz, dz, b.minZ, b.maxZ)) {
        if (!best || t0 < best.dist) best = { mob: m, dist: t0 };
      }
    }
    return best;
  }

  hurt(m, dmg, fromX, fromZ, byPlayer = true) {
    if (m.dead || m.invuln > 0) return false;
    m.hp -= dmg;
    m.invuln = 10;
    m.hurtTime = 8;
    const dx = m.pos.x - fromX, dz = m.pos.z - fromZ, l = Math.hypot(dx, dz) || 1;
    m.vel.x += (dx / l) * 0.4; m.vel.z += (dz / l) * 0.4;
    if (m.onGround) m.vel.y = 0.36;
    if (m.spec.sound) this.sound(m, 1, 1.35);
    if (m.hp <= 0) { this.kill(m, byPlayer); return true; }
    if (m.spec.hostile) {
      // Monsters fight back; a hit knocks crawlers off walls and wakes a hanging dripfang.
      if (byPlayer) { m.anger = 600; m.seenAt = m.age; }
      if (m.state === 'hang') m.state = 'hunt';
      if (m.surf && m.surf !== 'floor') m.surf = 'floor';
      m.think = 0;
      return true;
    }
    if (m.spec.flying) return true;
    if (m.spec.bird) { this.brain.takeOff(m, fromX, fromZ); return true; }
    if (m.spec.neutral && byPlayer && this.difficulty !== 'peaceful' && !m.baby) {
      m.anger = 400; m.calm = 0; m.think = 0;
      return true;
    }
    m.panic = 90 + Math.random() * 40; m.threat = { x: fromX, z: fromZ }; m.think = 0; m.target = null; m.nav = null;
    this.brain.alarm(m, fromX, fromZ, 12, 90);
    // A hurt cub brings the adults.
    if (m.spec.neutral && byPlayer && this.difficulty !== 'peaceful') {
      for (const o of this.mobs) if (o.type === m.type && !o.baby && !o.dead && Math.hypot(o.pos.x - m.pos.x, o.pos.z - m.pos.z) < 20) { o.anger = 400; o.calm = 0; o.think = 0; }
    }
    return true;
  }

  kill(m, dropLoot = true) {
    m.dead = true;
    m.deathTime = 0;
    m.hp = 0;
    if (dropLoot && !this.creative && !m.baby) {
      for (const [id, a, b] of m.spec.drops) {
        const n = a + Math.floor(Math.random() * (b - a + 1));
        if (n > 0) this.dropItem(id, n, m.pos.x, m.pos.y + m.h * 0.5, m.pos.z);
      }
    }
  }

  sound(m, vol = 1, pitch = 1) {
    if (!this.audio || !this.player || !m.spec.sound) return;
    const d = Math.hypot(m.pos.x - this.player.pos.x, m.pos.y - this.player.pos.y, m.pos.z - this.player.pos.z);
    if (d > 40) return;
    const vp = (m.baby ? 1.35 : 1) / Math.sqrt(m.size || 1); // big spiders sound deeper
    m.mouthT = 10;
    // The audio engine places the call in 3D at the animal's head, with distance falloff and panning.
    this.audio.creature(m.spec.sound, vol, pitch * vp * rnd(0.92, 1.08), { x: m.pos.x, y: m.pos.y + m.h * 0.8, z: m.pos.z });
  }

  // -------------------------------------------------------------- AI tick
  tick() {
    const p = this.player;
    if (--this.refillTimer <= 0) { this.refillTimer = 300; this.refill(); }
    this.monsters.spawnTick();
    this.brain.beginTick();
    for (let i = this.mobs.length - 1; i >= 0; i--) {
      const m = this.mobs[i];
      const dx = p ? m.pos.x - p.pos.x : 0, dz = p ? m.pos.z - p.pos.z : 0;
      const dist = Math.hypot(dx, dz);
      const loaded = this.world.isLoaded(Math.floor(m.pos.x), Math.floor(m.pos.z));
      // Monsters wander off when you're far away, and all leave on Peaceful.
      const gone = m.spec.hostile && !m.dead && (this.difficulty === 'peaceful' || (dist > 72 && Math.random() < 0.02));
      if (!loaded || dist > 128 || m.pos.y < -10 || (m.dead && m.deathTime > 20) || gone) {
        if ((m.dead && m.deathTime > 20) || (gone && dist < 64)) this.puff(m);
        this.remove(m, i);
        continue;
      }
      m.prev.x = m.pos.x; m.prev.y = m.pos.y; m.prev.z = m.pos.z;
      m.prevYaw = m.yaw; m.prevWalk = m.walk;
      if (m.dead) { m.deathTime++; continue; }
      if (dist > 64) continue; // frozen far away
      m.age++;
      if (m.invuln > 0) m.invuln--;
      if (m.hurtTime > 0) m.hurtTime--;
      if (m.attackCd > 0) m.attackCd--;
      const sp = m.spec;
      if (sp.monster) this.monsters.tick(m);
      else if (sp.flying) this.brain.tickFlyer(m); else if (sp.swims) this.brain.tickSwimmer(m); else if (sp.bird) this.brain.tickBird(m); else this.brain.tickWalker(m);
      if (sp.burns) this.monsters.burn(m);
      if (m.dead) continue;
      if (m.earT > 0) m.earT--; else if (m.ears.length && Math.random() < 1 / 110) m.earT = 7;
      if (m.mouthT > 0) m.mouthT--;
      if (m.baby) {
        m.grow--;
        if (!m.variant.scale) {
          const g = 0.5 + 0.5 * (1 - m.grow / GROW_TICKS);
          if (g - m.growth > 0.01) { m.growth = g; this.resize(m); }
        }
        if (m.grow <= 0) this.growUp(m);
      }
      if (m.love > 0 && m.age % 14 === 0) this.hearts(m, 1);
      if (m.spec.sound && Math.random() < 1 / 400) this.sound(m, 0.8);
    }
    this.separate();
    this.tickItems();
  }

  remove(m, i) {
    this.group.remove(m.root);
    for (const mat of m.materials) mat.dispose();
    this.mobs.splice(i, 1);
  }

  puff(m) {
    if (!this.particles) return;
    for (let k = 0; k < 10; k++) {
      this.particles.spawnPuff(m.pos.x + rnd(-m.w / 2, m.w / 2), m.pos.y + rnd(0, m.h), m.pos.z + rnd(-m.w / 2, m.w / 2), TILE.smoke);
    }
  }

  /** Keeps animals from overlapping each other and the player. */
  separate() {
    const ms = this.mobs, p = this.player;
    for (let i = 0; i < ms.length; i++) {
      const a = ms[i];
      if (a.dead || a.spec.flying || a.spec.swims || a.spec.bird || (a.surf && a.surf !== 'floor')) continue;
      for (let j = i + 1; j < ms.length; j++) {
        const b = ms[j];
        if (b.dead || b.spec.flying || b.spec.swims || b.spec.bird || (b.surf && b.surf !== 'floor')) continue;
        const dx = b.pos.x - a.pos.x, dz = b.pos.z - a.pos.z;
        const min = (a.w + b.w) / 2;
        const d2 = dx * dx + dz * dz;
        if (d2 < min * min && Math.abs(a.pos.y - b.pos.y) < 1) {
          const d = Math.sqrt(d2) || 0.01, push = (min - d) * 0.05;
          a.vel.x -= (dx / d) * push; a.vel.z -= (dz / d) * push;
          b.vel.x += (dx / d) * push; b.vel.z += (dz / d) * push;
        }
      }
      if (p) {
        const dx = a.pos.x - p.pos.x, dz = a.pos.z - p.pos.z;
        const min = (a.w + 0.6) / 2, d2 = dx * dx + dz * dz;
        if (d2 < min * min && Math.abs(a.pos.y - p.pos.y) < 1.5) {
          const d = Math.sqrt(d2) || 0.01, push = (min - d) * 0.08;
          a.vel.x += (dx / d) * push; a.vel.z += (dz / d) * push;
        }
      }
    }
  }

  tickItems() {
    const p = this.player;
    for (let i = this.items.length - 1; i >= 0; i--) {
      const e = this.items[i];
      e.prev.x = e.pos.x; e.prev.y = e.pos.y; e.prev.z = e.pos.z;
      e.age++;
      if (e.collect) {
        // Flying into the player after being picked up.
        if (--e.collect <= 0 || !p) { this.removeItem(e, i); continue; }
        const tx = p.pos.x, ty = p.pos.y + 0.7, tz = p.pos.z;
        e.pos.x += (tx - e.pos.x) * 0.55; e.pos.y += (ty - e.pos.y) * 0.55; e.pos.z += (tz - e.pos.z) * 0.55;
        continue;
      }
      if (e.pickupDelay > 0) e.pickupDelay--;
      if (e.age > 6000 || e.pos.y < -10 || !this.world.isLoaded(Math.floor(e.pos.x), Math.floor(e.pos.z))) { this.removeItem(e, i); continue; }
      const cell = this.world.getBlock(Math.floor(e.pos.x), Math.floor(e.pos.y), Math.floor(e.pos.z));
      if (IS_WATER[cell]) { e.vel.y = Math.min(0.06, e.vel.y + 0.02); e.vel.x *= 0.9; e.vel.z *= 0.9; }
      else e.vel.y = (e.vel.y - 0.04) * 0.98;
      // Pushed out of blocks it is stuck in (e.g. a block placed on it).
      if (SOLID[cell]) { e.pos.y += 0.1; e.vel.y = 0.1; }
      else moveBody(this.world, e, e.vel.x, e.vel.y, e.vel.z);
      const f = e.onGround ? 0.6 : 0.98;
      e.vel.x *= f; e.vel.z *= f;
      if (p && p.alive && e.pickupDelay === 0 && this.onPickup) {
        const dx = p.pos.x - e.pos.x, dy = p.pos.y + 0.9 - e.pos.y, dz = p.pos.z - e.pos.z;
        const d = Math.hypot(dx, dy, dz);
        if (d < 1.6) {
          const left = this.onPickup(e.item, e.count, e.dmg || 0);
          if (left <= 0) { e.collect = 3; e.baseScale = e.mesh.scale.x; continue; }
          e.count = left;
        } else if (d < 3) { // gentle magnet
          e.vel.x += dx * 0.012; e.vel.z += dz * 0.012;
        }
      }
    }
    // merge identical stacks lying together
    if (this.items.length > 1 && (this.items[0].age & 15) === 0) {
      for (let i = 0; i < this.items.length; i++) for (let j = this.items.length - 1; j > i; j--) {
        const a = this.items[i], b = this.items[j];
        if (a.item === b.item && !a.dmg && !b.dmg && !a.collect && !b.collect && Math.abs(a.pos.x - b.pos.x) < 0.6 && Math.abs(a.pos.y - b.pos.y) < 0.6 && Math.abs(a.pos.z - b.pos.z) < 0.6 && a.count + b.count <= (ITEMS[a.item].stack ?? 64)) {
          a.count += b.count; this.removeItem(b, j);
        }
      }
    }
  }

  removeItem(e, i) {
    this.group.remove(e.mesh);
    e.mesh.material.dispose();
    this.items.splice(i, 1);
  }

  clearAll() {
    for (let i = this.mobs.length - 1; i >= 0; i--) this.remove(this.mobs[i], i);
    for (let i = this.items.length - 1; i >= 0; i--) this.removeItem(this.items[i], i);
  }

  // -------------------------------------------------------------- render
  update(alpha, time, brightness) {
    // Everything below eases toward what the 20-per-second simulation decided, measured in real
    // time, so motion looks the same at any frame rate and nothing snaps from one tick to the next.
    const dt = Math.min(0.1, Math.max(0.001, time - (this.lastFrame ?? time - 0.016)));
    this.lastFrame = time;
    const ease = (k) => 1 - Math.exp(-dt * k);
    for (const m of this.mobs) {
      const x = m.prev.x + (m.pos.x - m.prev.x) * alpha;
      const y = m.prev.y + (m.pos.y - m.prev.y) * alpha;
      const z = m.prev.z + (m.pos.z - m.prev.z) * alpha;
      const tickYaw = m.prevYaw + angleDiff(m.prevYaw, m.yaw) * alpha;
      const sc = m.scale * m.growth;
      // Render state: the body turns smoothly toward where the simulation faces it, and the head
      // turns first (it takes up the difference), so a creature looks before it turns.
      const R = m.r || (m.r = { yaw: tickYaw, hy: m.headYaw || 0, hp: m.headPitch || 0, wa: m.walkAmp, lean: 0, bp: m.bodyPitch, br: m.bodyRoll, hurt: 0, lastHurt: 0 });
      const before = R.yaw;
      R.yaw += angleDiff(R.yaw, tickYaw) * ease(m.crawl.length ? 9 : 11);
      const turnRate = angleDiff(before, R.yaw) / dt;
      const yaw = R.yaw;
      R.wa += (m.walkAmp - R.wa) * ease(8);
      const wa = R.wa;
      R.lean += (clamp(-turnRate * 0.06, -0.22, 0.22) * Math.min(1, wa * 1.5) - R.lean) * ease(6);
      R.bp += (m.bodyPitch - R.bp) * ease(10);
      R.br += (m.bodyRoll - R.br) * ease(10);
      const lead = clamp(angleDiff(yaw, tickYaw), -0.7, 0.7);
      R.hy += ((m.headYaw || 0) + lead - R.hy) * ease(16);
      R.hp += (m.headPitch - R.hp) * ease(m.goal === 'peck' ? 30 : 14);
      // A hit: a quick flinch (rear back, squash, head jerks up) on top of the red flash.
      if (m.hurtTime > R.lastHurt) R.hurt = 1;
      R.lastHurt = m.hurtTime;
      R.hurt = Math.max(0, R.hurt - dt * 4);
      const flinch = R.hurt > 0 ? Math.sin((1 - R.hurt) * Math.PI) : 0;
      const w = m.prevWalk + (m.walk - m.prevWalk) * alpha;
      // Gait: the body rises once per footfall, rocks fore and aft and sways side to side; it leans
      // into turns; standing still, it breathes.
      const legged = m.legs.length > 0 || m.crawl.length > 0 || m.arms.length > 0;
      const gait = legged && !m.inWater && !m.dead ? wa : 0;
      // Legs are stiff boxes swinging from the hip, so a swung leg's foot rises. The body sinks by just
      // enough to keep the lowest foot on the ground: lowest when the legs are spread mid-stride,
      // highest as they pass under it. (Crawlers and swimmers get a gentler bob instead.)
      let bob;
      if (m.legs.length && m.rear < 0.01) {
        let reach = 0, len = 0;
        for (const L of m.legs) {
          if (L.len === undefined) legExtent(L);
          // How far below the hip this leg's lowest corner (paws and hooves included) reaches,
          // swung by angle a.
          const a = Math.sin(w + L.phase) * 0.7 * wa, sa = Math.sin(a);
          const foot = L.len * Math.cos(a) + Math.max(L.zMin * sa, L.zMax * sa);
          if (foot > reach) reach = foot;
          if (L.len > len) len = L.len;
        }
        bob = -(len - reach) * sc;
      } else bob = (1 - Math.cos(w * 2)) * 0.5 * gait * 0.04 * sc;
      // (Rocking tips the ends of a big body into the ground, so big bodies rock less.)
      const rock = Math.sin(w * 2) * gait * Math.min(0.03, 0.016 / Math.max(0.5, m.w)), sway = Math.sin(w) * 0.04 * gait;
      const breath = Math.sin(time * 1.9 + m.id * 1.3) * (1 - wa) * (m.dead ? 0 : 1);
      m.root.scale.set(sc * (1 + flinch * 0.04), sc * (1 + breath * 0.012 - flinch * 0.07), sc * (1 + flinch * 0.04));
      // Rearing (bear warning): pitch up on the hind legs, lifted so the rump stays above ground.
      // Crawlers shift onto walls and ceilings (poseFwd toward the wall, poseY up to the ceiling).
      const pf = m.poseFwd || 0;
      let lift = m.rear * 0.3 * sc + (m.poseY || 0) + bob;
      let roll = R.br + R.lean + sway;
      const dying = m.dead ? Math.min(1, (m.deathTime + alpha) / 9) : 0;
      if (m.dead && !m.crawl.length) {
        // Topples onto its side, settling with a small bounce. The legs kick, then go still. (Sprawling
        // crawlers don't topple: they drop onto their belly and curl their legs up.) Either way the
        // body is kept resting on the ground below; see the end of this loop.
        const t = dying;
        roll = (1 - Math.pow(1 - t, 2.4) - (t > 0.7 ? Math.sin(((t - 0.7) / 0.3) * Math.PI) * 0.06 : 0)) * Math.PI / 2;
      }
      m.root.position.set(x + Math.sin(yaw) * pf, y + lift, z + Math.cos(yaw) * pf);
      m.root.rotation.set(-m.rear * 0.55 + R.bp + rock - flinch * 0.16, yaw, roll, 'YXZ');
      for (const T of m.tails) {
        // Idle swish; faster and wider while the animal is happy (in love or tempted).
        const happy = m.love > 0 || m.goal === 'tempt' ? 2 : 1;
        T.g.rotation[T.axis] = T.base + Math.sin(time * T.speed * happy + m.id * 1.7) * T.amp * (happy > 1 ? 1.4 : 1) + Math.sin(w + 1) * 0.12 * wa * (T.axis === 'z' ? 1 : 0);
      }
      for (const E of m.ears) E.g.rotation.x = E.base - Math.sin(((m.earT - alpha) / 7) * Math.PI) * (m.earT > 0 ? 0.5 : 0);
      if (m.jaw) {
        const open = Math.max(m.rear, m.lunge > 0 ? 1 : 0, m.mouthT > 0 ? 0.8 : 0);
        m.jawOpen += (open - m.jawOpen) * ease(18);
        m.jaw.rotation.x = m.jawOpen * 0.55;
      }
      // Hind legs stay planted under a rearing body; front legs paw the air.
      if (m.crawl.length) {
        // Spider gait: legs sweep forward and back, lifting as they swing; folded flat while hanging.
        const fold = m.fold || 0;
        for (const L of m.crawl) {
          const sw = Math.sin(w * 1.1 + L.phase);
          L.hip.rotation.y = (L.yaw + sw * 0.32 * wa) * (1 - fold) + L.side * 1.35 * fold;
          L.thigh.rotation.z = (L.lift + Math.max(0, sw) * 0.3 * wa * L.side) * (1 - fold) + L.side * 0.12 * fold + L.side * 0.9 * dying;
        }
      }
      for (const A of m.arms) {
        A.g.rotation.x = -1.4 + Math.sin(time * 1.7 + m.id) * 0.07 + Math.sin(w + (A.side > 0 ? 0 : Math.PI)) * 0.12 * wa
          - (m.lunge > 0 ? Math.sin((m.lunge / 8) * Math.PI) * 0.5 : 0);
        A.g.rotation.z = A.side * 0.06;
      }
      for (const G of m.gills) G.g.rotation.y = G.side * (0.3 + Math.sin(time * (m.inWater ? 5 : 2.5) + m.id) * (m.inWater ? 0.25 : 0.12));
      if (m.tailSegs.length) {
        const sp2 = m.inWater ? 6 : 3 + wa * 5, amp = (m.inWater ? 0.3 : 0.1) + wa * 0.2;
        m.tailSegs.forEach((g, k) => { g.rotation.y = Math.sin(time * sp2 - k * 0.9 + m.id) * amp; });
      }
      const kick = m.dead ? Math.sin(time * 16) * 0.35 * Math.max(0, 1 - (m.deathTime + alpha) / 14) : 0;
      for (const L of m.legs) L.g.rotation.x = Math.sin(w + L.phase) * 0.7 * wa + (m.rear > 0.01 ? (L.g.position.z < 0 ? m.rear * 0.55 : Math.sin(time * 9 + L.phase) * 0.25 * m.rear) : 0) + kick * Math.cos(L.phase);
      for (const W of m.wings) {
        if (W.bird) {
          // Folded against the body, beating, or held out in a glide.
          const f = m.flap + alpha * 1.3;
          const goal = m.wingPose === 1 ? 1.35 + Math.sin(f) * 0.95 : m.wingPose === 2 ? 1.45 + Math.sin(f * 0.15) * 0.06 : 0;
          W.cur = (W.cur ?? 0) + (goal - (W.cur ?? 0)) * (m.wingPose === 1 ? 1 : ease(22));
          W.g.rotation.z = W.side * W.cur;
          continue;
        }
        if (W.fin) { W.g.rotation.y = Math.sin(m.flap + alpha * 0.4) * (0.3 + Math.min(0.5, m.finAmp || 0)); continue; }
        if (W.butterfly) W.g.rotation.z = W.side * (0.25 + Math.sin(m.flap + alpha * 1.4) * 0.95);
        else if (W.axis === 'x') W.g.rotation.x = W.base + Math.sin(time * 3 + m.id) * W.amp;
        else W.g.rotation.z = W.side * (m.onGround && !(m.flutter > 0) ? 0 : 0.4 + Math.sin(m.flap) * 0.5);
      }
      if (m.head) {
        // Lunge: a quick dip of the head into the bite.
        // Walking, the head nods with the stride; a hit jerks it up.
        m.head.rotation.x = R.hp + (m.lunge > 0 ? Math.sin((m.lunge / 8) * Math.PI) * 0.45 : 0) + Math.sin(w * 2 + 0.7) * 0.06 * gait - rock - flinch * 0.35;
        m.head.rotation.y = R.hy;
        // Young animals have big heads for their bodies.
        m.head.scale.setScalar(m.baby && m.growth < 1 ? 1 + (1 - m.growth) * 0.7 : 1);
      }
      if (m.dead) {
        // Rest the fallen body on the ground: its lowest point, whatever shape it is, sits at its feet' level.
        m.root.updateMatrixWorld(true);
        m.root.position.y += y - DEAD_BOX.setFromObject(m.root).min.y;
      }
      // Lighting: local skylight (dimmed at night and in rain), torch light, red flash when hurt.
      const light = this.world.lightAt(x, y + m.h * 0.6, z);
      m.light += (light - m.light) * ease(12);
      const torch = Math.max(this.world.blockLightAt(x, y + m.h * 0.6, z), this.heldLightAt(x, y + m.h * 0.6, z));
      m.torch = (m.torch || 0) + (torch - (m.torch || 0)) * ease(12);
      if (m.torch < 0.002) m.torch = 0;
      const l = Math.pow(m.light, 2.2) * (0.35 + 0.65 * brightness) + 0.08;
      // Torch light is added as a warm glow, so it shows even when the scene's own lights are dim.
      const tl = m.torch * m.torch * 0.8;
      const hurt = m.hurtTime > 0 || (m.dead && m.deathTime < 10);
      const dry = m.dryness || 0, char = m.burn > 0 ? 0.35 : 0;
      for (const mat of m.materials) {
        if (mat.userData.glow) { mat.color.copy(mat.userData.base); if (hurt) mat.color.lerp(HURT_RED, 0.55); continue; }
        mat.color.copy(mat.userData.base).multiplyScalar(Math.min(1.25, l * 1.25));
        if (dry > 0) mat.color.lerp(DRY_TINT, dry * 0.45 * Math.min(1, l * 1.25)); // a gillback's skin pales as it dries
        if (char) mat.color.multiplyScalar(1 - char);
        if (hurt) mat.color.lerp(HURT_RED, 0.55);
        if (mat.emissive) { glowable(mat); mat.emissive.copy(mat.userData.base).multiply(TORCH_TINT).multiplyScalar(tl); }
      }
    }
    for (const e of this.items) {
      const x = e.prev.x + (e.pos.x - e.prev.x) * alpha;
      const y = e.prev.y + (e.pos.y - e.prev.y) * alpha;
      const z = e.prev.z + (e.pos.z - e.prev.z) * alpha;
      const t = (e.age + alpha) / 20;
      e.mesh.position.set(x, y + 0.18 + Math.sin(t * 2 + e.spin) * 0.06, z);
      e.mesh.rotation.y = t * 1.6 + e.spin;
      const l = Math.pow(this.world.lightAt(x, y + 0.3, z), 2.2) * (0.35 + 0.65 * brightness) + 0.1;
      const tl = Math.max(this.world.blockLightAt(x, y + 0.3, z) ** 2, this.heldLightAt(x, y, z) ** 2) * 0.8;
      if (e.mesh.material.emissive) { glowable(e.mesh.material); e.mesh.material.emissive.copy(TORCH_TINT).multiplyScalar(tl); }
      e.mesh.material.color.setScalar(Math.min(1.2, l * 1.2));
      // Collected items shrink into the player as they fly in.
      if (e.collect) e.mesh.scale.setScalar(e.baseScale * Math.max(0.2, (e.collect - alpha) / 3));
    }
  }

  /** Spawn-egg helper: places an animal on top of a targeted block face. */
  spawnFromEgg(type, x, y, z) {
    const m = this.spawn(type, x + 0.5, y + (type === 'butterfly' ? 1 : 0), z + 0.5);
    if (m) { m.home = { x: m.pos.x, y: m.pos.y, z: m.pos.z }; this.sound(m, 1); }
    return m;
  }

  stats() {
    const by = {};
    for (const m of this.mobs) by[m.type] = (by[m.type] || 0) + 1;
    return by;
  }
}

export { FLOWERS };
