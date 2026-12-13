// Block registry, chunk storage, deterministic terrain generation with biomes
// and the face-culled, ambient-occlusion-baked chunk mesher.
import * as THREE from 'three';
import { SimplexNoise, mulberry32, hash2i, hash3i } from './noise.js';
import { TILE, TILE_UV } from './textures.js';

export const CHUNK_SIZE = 16;
export const CHUNK_HEIGHT = 128;
export const SEA_LEVEL = 32;
export const FLAT_HEIGHT = 4;

export const B = Object.freeze({
  AIR: 0, GRASS: 1, DIRT: 2, STONE: 3, COBBLESTONE: 4, LOG: 5, PLANKS: 6, LEAVES: 7,
  SAND: 8, GLASS: 9, WATER: 10, BEDROCK: 11, COAL_ORE: 12, IRON_ORE: 13, GRAVEL: 14, BRICKS: 15,
  BIRCH_LOG: 16, BIRCH_PLANKS: 17, BIRCH_LEAVES: 18, SPRUCE_LOG: 19, SPRUCE_PLANKS: 20, SPRUCE_LEAVES: 21,
  SNOW: 22, SNOWY_GRASS: 23, ICE: 24, SANDSTONE: 25, STONE_BRICKS: 26, MOSSY_COBBLESTONE: 27,
  GOLD_ORE: 28, DIAMOND_ORE: 29, CLAY: 30, BOOKSHELF: 31, CRAFTING_TABLE: 32, PUMPKIN: 33, MELON: 34, HAY: 35,
  WOOL_WHITE: 36, WOOL_RED: 37, WOOL_ORANGE: 38, WOOL_YELLOW: 39, WOOL_LIME: 40, WOOL_BLUE: 41, WOOL_PURPLE: 42, WOOL_BLACK: 43,
  GLASS_RED: 44, GLASS_ORANGE: 45, GLASS_YELLOW: 46, GLASS_LIME: 47, GLASS_LIGHT_BLUE: 48, GLASS_BLUE: 49, GLASS_PURPLE: 50, GLASS_PINK: 51,
  POPPY: 52, DANDELION: 53, CORNFLOWER: 54, ALLIUM: 55, TULIP_ORANGE: 56, TULIP_PINK: 57, OXEYE_DAISY: 58,
  TALL_GRASS: 59, FERN: 60, DEAD_BUSH: 61, MUSHROOM_RED: 62, MUSHROOM_BROWN: 63,
  FURNACE: 64, TORCH: 65,
  COBWEB: 66, GLOWCAP: 67, SUNSTONE: 68, CAVE_MOSS: 69, OLD_POT: 70, SUNSTONE_LAMP: 71, CATTAIL: 72,
  SCALE_SHINGLES: 73, CRACKED_STONE_BRICKS: 74,
  // Torches on walls, one id per wall they hang from (north = -Z, east = +X, south = +Z, west = -X).
  WALL_TORCH_N: 75, WALL_TORCH_E: 76, WALL_TORCH_S: 77, WALL_TORCH_W: 78,
  // Moving water: WATER is a source block; flowing water has a strength of 7 (next to its
  // source) down to 1 (the thin edge), and falling water pours straight down.
  WATER_FLOW_1: 79, WATER_FLOW_2: 80, WATER_FLOW_3: 81, WATER_FLOW_4: 82, WATER_FLOW_5: 83, WATER_FLOW_6: 84, WATER_FLOW_7: 85,
  WATER_FALL: 86,
});

/** How a block is drawn. */
export const RENDER = Object.freeze({ NONE: 0, OPAQUE: 1, CUTOUT: 2, GLASS: 3, WATER: 4, CROSS: 5, TORCH: 6 });

export const BIOME = Object.freeze({ PLAINS: 0, FOREST: 1, TAIGA: 2, SNOWY: 3, DESERT: 4, MOUNTAINS: 5 });
export const BIOME_NAMES = ['Plains', 'Forest', 'Taiga', 'Snowy Tundra', 'Desert', 'Mountains'];

// ---------------------------------------------------------------------------
// Block registry. `hardness` is the bare-hand break time in seconds (Survival).
// `cat` is the Creative inventory tab.
// ---------------------------------------------------------------------------
export const BLOCKS = [];
function def(id, name, tiles, opts = {}) {
  const [top, side, bottom, front] = tiles;
  BLOCKS[id] = Object.assign({
    id, name,
    top: top ? TILE[top] : -1, side: side ? TILE[side] : -1, bottom: bottom ? TILE[bottom] : -1,
    front: front ? TILE[front] : undefined,
    solid: true, render: RENDER.OPAQUE, hardness: 1, sound: 'stone', cat: 'building', slip: 0.6,
  }, opts);
}
const same = (t) => [t, t, t];
const plant = (id, name, tile, extra = {}) => def(id, name, same(tile), Object.assign({
  solid: false, render: RENDER.CROSS, hardness: 0, sound: 'foliage', cat: 'nature', plant: true,
}, extra));

def(B.AIR, 'Air', [null, null, null], { solid: false, render: RENDER.NONE, hardness: 0, sound: null, cat: null });
def(B.GRASS, 'Grass Block', ['grass_top', 'grass_side', 'dirt'], { hardness: 0.45, sound: 'grass', cat: 'nature' });
def(B.DIRT, 'Dirt', same('dirt'), { hardness: 0.4, sound: 'dirt', cat: 'nature' });
def(B.STONE, 'Stone', same('stone'), { hardness: 1.15, cat: 'nature' });
def(B.COBBLESTONE, 'Cobblestone', same('cobblestone'), { hardness: 1.5 });
def(B.LOG, 'Oak Log', ['log_top', 'log_side', 'log_top'], { hardness: 1.5, sound: 'wood', cat: 'nature' });
def(B.PLANKS, 'Oak Planks', same('planks'), { hardness: 1.5, sound: 'wood' });
def(B.LEAVES, 'Oak Leaves', same('leaves'), { hardness: 0.15, render: RENDER.CUTOUT, sound: 'foliage', cat: 'nature' });
def(B.SAND, 'Sand', same('sand'), { hardness: 0.4, sound: 'sand', cat: 'nature' });
def(B.GLASS, 'Glass', same('glass'), { hardness: 0.3, render: RENDER.GLASS, sound: 'glass' });
def(B.WATER, 'Water', same('water'), { solid: false, render: RENDER.WATER, hardness: Infinity, sound: null, cat: null, fluid: 8 });
for (let k = 1; k <= 7; k++) def(B.WATER_FLOW_1 + k - 1, 'Water', same('water'), { solid: false, render: RENDER.WATER, hardness: Infinity, sound: null, cat: null, fluid: k });
def(B.WATER_FALL, 'Water', same('water'), { solid: false, render: RENDER.WATER, hardness: Infinity, sound: null, cat: null, fluid: 8 });
def(B.BEDROCK, 'Bedrock', same('bedrock'), { hardness: Infinity, cat: 'nature' });
def(B.COAL_ORE, 'Coal Ore', same('coal_ore'), { hardness: 1.6, cat: 'nature' });
def(B.IRON_ORE, 'Iron Ore', same('iron_ore'), { hardness: 1.8, cat: 'nature' });
def(B.GRAVEL, 'Gravel', same('gravel'), { hardness: 0.45, sound: 'gravel', cat: 'nature' });
def(B.BRICKS, 'Bricks', same('bricks'), { hardness: 1.6 });
def(B.BIRCH_LOG, 'Birch Log', ['birch_log_top', 'birch_log', 'birch_log_top'], { hardness: 1.5, sound: 'wood', cat: 'nature' });
def(B.BIRCH_PLANKS, 'Birch Planks', same('birch_planks'), { hardness: 1.5, sound: 'wood' });
def(B.BIRCH_LEAVES, 'Birch Leaves', same('birch_leaves'), { hardness: 0.15, render: RENDER.CUTOUT, sound: 'foliage', cat: 'nature' });
def(B.SPRUCE_LOG, 'Spruce Log', ['spruce_log_top', 'spruce_log', 'spruce_log_top'], { hardness: 1.5, sound: 'wood', cat: 'nature' });
def(B.SPRUCE_PLANKS, 'Spruce Planks', same('spruce_planks'), { hardness: 1.5, sound: 'wood' });
def(B.SPRUCE_LEAVES, 'Spruce Leaves', same('spruce_leaves'), { hardness: 0.15, render: RENDER.CUTOUT, sound: 'foliage', cat: 'nature' });
def(B.SNOW, 'Snow Block', same('snow'), { hardness: 0.3, sound: 'snow', cat: 'nature' });
def(B.SNOWY_GRASS, 'Snowy Grass Block', ['snow', 'snowy_grass_side', 'dirt'], { hardness: 0.45, sound: 'snow', cat: 'nature' });
def(B.ICE, 'Ice', same('ice'), { hardness: 0.35, render: RENDER.GLASS, sound: 'glass', cat: 'nature', slip: 0.98 });
def(B.SANDSTONE, 'Sandstone', ['sandstone_top', 'sandstone_side', 'sandstone_bottom'], { hardness: 1.0 });
def(B.STONE_BRICKS, 'Stone Bricks', same('stone_bricks'), { hardness: 1.5 });
def(B.MOSSY_COBBLESTONE, 'Mossy Cobblestone', same('mossy_cobblestone'), { hardness: 1.5 });
def(B.GOLD_ORE, 'Gold Ore', same('gold_ore'), { hardness: 2.0, cat: 'nature' });
def(B.DIAMOND_ORE, 'Diamond Ore', same('diamond_ore'), { hardness: 2.4, cat: 'nature' });
def(B.CLAY, 'Clay', same('clay'), { hardness: 0.5, sound: 'gravel', cat: 'nature' });
def(B.BOOKSHELF, 'Bookshelf', ['planks', 'bookshelf', 'planks'], { hardness: 1.2, sound: 'wood', cat: 'decor' });
def(B.CRAFTING_TABLE, 'Crafting Table', ['crafting_table_top', 'crafting_table_side', 'planks', 'crafting_table_front'], { hardness: 1.6, sound: 'wood', cat: 'decor' });
def(B.PUMPKIN, 'Pumpkin', ['pumpkin_top', 'pumpkin_side', 'pumpkin_top'], { hardness: 0.8, sound: 'wood', cat: 'nature' });
def(B.MELON, 'Melon', ['melon_top', 'melon_side', 'melon_top'], { hardness: 0.8, sound: 'wood', cat: 'nature' });
def(B.HAY, 'Hay Bale', ['hay_top', 'hay_side', 'hay_top'], { hardness: 0.5, sound: 'grass', cat: 'decor' });
def(B.TORCH, 'Torch', same('torch'), { solid: false, render: RENDER.TORCH, hardness: 0, sound: 'wood', cat: 'decor', floor: true, light: 14, torch: true });
// Wall torches: `wall` is the direction of the block they hang from. They give a plain torch back.
for (const [id, wall] of [[B.WALL_TORCH_N, [0, -1]], [B.WALL_TORCH_E, [1, 0]], [B.WALL_TORCH_S, [0, 1]], [B.WALL_TORCH_W, [-1, 0]]]) {
  def(id, 'Torch', same('torch'), { solid: false, render: RENDER.TORCH, hardness: 0, sound: 'wood', cat: null, light: 14, torch: true, wall, item: B.TORCH });
}
def(B.FURNACE, 'Furnace', ['furnace_top', 'furnace_side', 'furnace_top', 'furnace_front'], { hardness: 1.75, cat: 'decor' });
const COLOR_NAMES = ['white', 'red', 'orange', 'yellow', 'lime', 'blue', 'purple', 'black'];
COLOR_NAMES.forEach((c, i) => def(B.WOOL_WHITE + i, `${c[0].toUpperCase()}${c.slice(1)} Wool`, same(`wool_${c}`), { hardness: 0.6, sound: 'cloth', cat: 'color' }));
const GLASS_NAMES = ['red', 'orange', 'yellow', 'lime', 'light_blue', 'blue', 'purple', 'pink'];
GLASS_NAMES.forEach((c, i) => def(B.GLASS_RED + i,
  `${c.split('_').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ')} Stained Glass`,
  same(`glass_${c}`), { hardness: 0.3, render: RENDER.GLASS, sound: 'glass', cat: 'color' }));
plant(B.POPPY, 'Poppy', 'poppy', { flower: true });
plant(B.DANDELION, 'Dandelion', 'dandelion', { flower: true });
plant(B.CORNFLOWER, 'Cornflower', 'cornflower', { flower: true });
plant(B.ALLIUM, 'Allium', 'allium', { flower: true });
plant(B.TULIP_ORANGE, 'Orange Tulip', 'tulip_orange', { flower: true });
plant(B.TULIP_PINK, 'Pink Tulip', 'tulip_pink', { flower: true });
plant(B.OXEYE_DAISY, 'Oxeye Daisy', 'oxeye_daisy', { flower: true });
plant(B.TALL_GRASS, 'Tall Grass', 'tall_grass', { replaceable: true });
plant(B.FERN, 'Fern', 'fern', { replaceable: true });
plant(B.DEAD_BUSH, 'Dead Bush', 'dead_bush', { replaceable: true });
plant(B.MUSHROOM_RED, 'Red Mushroom', 'mushroom_red');
plant(B.MUSHROOM_BROWN, 'Brown Mushroom', 'mushroom_brown');
// Things to find underground and by the water.
def(B.COBWEB, 'Cobweb', same('cobweb'), { solid: false, render: RENDER.CROSS, hardness: 1.2, sound: 'cloth', cat: 'decor', web: true });
plant(B.GLOWCAP, 'Glowcap', 'glowcap', { light: 7 });
def(B.SUNSTONE, 'Sunstone', same('sunstone'), { hardness: 0.9, sound: 'glass', cat: 'nature', light: 10 });
def(B.CAVE_MOSS, 'Cave Moss', ['cave_moss', 'cave_moss_side', 'stone'], { hardness: 0.9, sound: 'grass', cat: 'nature' });
def(B.OLD_POT, 'Old Pot', ['pot_top', 'pot_side', 'pot_top'], { hardness: 0.25, sound: 'glass', cat: 'decor' });
def(B.SUNSTONE_LAMP, 'Sunstone Lamp', same('sunstone_lamp'), { hardness: 0.5, sound: 'glass', cat: 'decor', light: 15 });
plant(B.CATTAIL, 'Cattail', 'cattail');
def(B.SCALE_SHINGLES, 'Scale Shingles', same('scale_shingles'), { hardness: 1.2 });
def(B.CRACKED_STONE_BRICKS, 'Cracked Stone Bricks', same('cracked_stone_bricks'), { hardness: 1.5 });

export const FLOWERS = [B.POPPY, B.DANDELION, B.CORNFLOWER, B.ALLIUM, B.TULIP_ORANGE, B.TULIP_PINK, B.OXEYE_DAISY];

// Flat lookup tables for hot loops.
export const SOLID = new Uint8Array(256);
export const OPAQUE = new Uint8Array(256);       // fully hides the neighbouring face
export const RENDER_TYPE = new Uint8Array(256);
export const AO_OCCLUDER = new Uint8Array(256);  // casts ambient occlusion
export const LIGHT_BLOCKER = new Uint8Array(256); // blocks skylight (heightmap)
export const SLIP = new Float32Array(256).fill(0.6);
export const LIGHT_LEVEL = new Uint8Array(256);   // block light a block gives off (torches 14)
export const IS_WATER = new Uint8Array(256);      // any water: source, flowing or falling
export const FLUID = new Uint8Array(256);         // water strength: 8 source/falling, 7..1 flowing
const FACE_TILE = new Int16Array(256 * 6).fill(-1);
for (const b of BLOCKS) {
  if (!b) continue;
  SOLID[b.id] = b.solid ? 1 : 0;
  OPAQUE[b.id] = b.render === RENDER.OPAQUE ? 1 : 0;
  RENDER_TYPE[b.id] = b.render;
  AO_OCCLUDER[b.id] = b.render === RENDER.OPAQUE || b.render === RENDER.CUTOUT ? 1 : 0;
  LIGHT_BLOCKER[b.id] = OPAQUE[b.id];
  SLIP[b.id] = b.slip;
  LIGHT_LEVEL[b.id] = b.light || 0;
  IS_WATER[b.id] = b.fluid ? 1 : 0;
  FLUID[b.id] = b.fluid || 0;
  for (let f = 0; f < 6; f++) {
    let t = f === 2 ? b.top : f === 3 ? b.bottom : b.side;
    if ((f === 4 || f === 1) && b.front !== undefined) t = b.front;
    FACE_TILE[b.id * 6 + f] = t;
  }
}

/** Flowing water of a strength (1..7). */
export const waterFlow = (k) => B.WATER_FLOW_1 + k - 1;
/** How high water of this id stands in its cell (falling water and water under water fill it). */
export const waterHeight = (id) => (id === B.WATER || id === B.WATER_FALL ? 0.875 : FLUID[id] / 8 * 0.875);
/** Can water wash into this cell? Air, and small non-solid things like plants and torches. */
export const waterCanEnter = (id) => id === B.AIR || (!IS_WATER[id] && !SOLID[id] && !!BLOCKS[id] && (!!BLOCKS[id].plant || !!BLOCKS[id].torch || !!BLOCKS[id].replaceable) && !BLOCKS[id].web);

/** The wall torch that hangs from a block's side face with outward normal (nx, nz), or 0. */
export function wallTorchFor(nx, nz) {
  if (nz === 1) return B.WALL_TORCH_N; // face points +Z, so the wall is to the north of the torch
  if (nz === -1) return B.WALL_TORCH_S;
  if (nx === 1) return B.WALL_TORCH_W;
  if (nx === -1) return B.WALL_TORCH_E;
  return 0;
}

// A wall torch is the floor torch tilted away from its wall, pushed against it and raised up.
const WALL_LEAN = 0.38, WALL_IN = 0.4, WALL_UP = 0.22;
/**
 * Where a point of a torch model ends up: (lx, ly, lz) is relative to the bottom centre of an
 * upright torch; the result is relative to the block's corner. With rotate false, only the
 * point's anchor moves (used to keep flames upright on a leaning torch).
 */
export function torchPoint(id, lx, ly, lz, out = [0, 0, 0]) {
  const wall = BLOCKS[id] && BLOCKS[id].wall;
  if (!wall) { out[0] = lx + 0.5; out[1] = ly; out[2] = lz + 0.5; return out; }
  const [wx, wz] = wall, c = Math.cos(WALL_LEAN), sn = Math.sin(WALL_LEAN);
  const s = lx * wx + lz * wz, px = lx - s * wx, pz = lz - s * wz; // along the wall normal / across it
  const s2 = s * c - ly * sn + WALL_IN, y2 = s * sn + ly * c + WALL_UP;
  out[0] = 0.5 + px + wx * s2; out[1] = y2; out[2] = 0.5 + pz + wz * s2;
  return out;
}
/** Where a torch's flame burns, relative to its block's corner. */
export const torchFlame = (id) => torchPoint(id, 0, 0.75, 0);

/** True when a plant may stand on the given block. */
export function canSupportPlant(plantId, belowId) {
  if (plantId === B.TORCH) return OPAQUE[belowId] === 1;
  if (plantId === B.DEAD_BUSH) return belowId === B.SAND || belowId === B.DIRT || belowId === B.GRASS;
  if (plantId === B.MUSHROOM_RED || plantId === B.MUSHROOM_BROWN || plantId === B.GLOWCAP) return OPAQUE[belowId] === 1;
  if (plantId === B.CATTAIL) return belowId === B.SAND || belowId === B.DIRT || belowId === B.GRASS || belowId === B.CLAY || belowId === B.GRAVEL;
  return belowId === B.GRASS || belowId === B.DIRT || belowId === B.SNOWY_GRASS;
}

const smoothstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/**
 * Perceptual sky-light level (0..1) of a cell at height y, given the column's
 * heightmap and the minimum heightmap over the 3x3, 5x5 and 7x7 neighbourhoods.
 */
function skyLight(y, m0, m1, m2, m3) {
  if (y > m0) return 1;
  if (y > m1) return 0.84;
  if (y > m2) return 0.71;
  if (y > m3) return 0.6;
  return Math.max(0.36, 0.6 - (m3 - y) * 0.04);
}

// ---------------------------------------------------------------------------
// Chunk
// ---------------------------------------------------------------------------
export class Chunk {
  constructor(cx, cz) {
    this.cx = cx;
    this.cz = cz;
    this.blocks = new Uint8Array(CHUNK_SIZE * CHUNK_HEIGHT * CHUNK_SIZE); // index x | z<<4 | y<<8
    this.heightMap = new Int16Array(256).fill(-1); // highest light-blocking block per column
    this.maxY = 0;
    this.generated = false;
    this.dirty = true;
    this.meshes = null;
    this.biome = BIOME.PLAINS;
  }

  get(x, y, z) { return this.blocks[x | (z << 4) | (y << 8)]; }

  recomputeColumn(x, z) {
    let y = Math.min(CHUNK_HEIGHT - 1, this.maxY);
    for (; y >= 0; y--) if (LIGHT_BLOCKER[this.blocks[x | (z << 4) | (y << 8)]]) break;
    this.heightMap[x + z * 16] = y;
  }

  recomputeAll() {
    let top = CHUNK_HEIGHT - 1;
    outer: for (; top > 0; top--) {
      const base = top << 8;
      for (let i = 0; i < 256; i++) if (this.blocks[base + i]) break outer;
    }
    this.maxY = top;
    for (let z = 0; z < 16; z++) for (let x = 0; x < 16; x++) this.recomputeColumn(x, z);
  }
}

// ---------------------------------------------------------------------------
// Terrain generator (deterministic: depends only on seed and coordinates)
// ---------------------------------------------------------------------------
const TREE_DENSITY = [0.05, 0.95, 0.8, 0.14, 0, 0.12];

class TerrainGenerator {
  constructor(seed, type = 'default') {
    this.seed = seed >>> 0;
    this.type = type;
    const s = this.seed;
    this.nCont = new SimplexNoise(s ^ 0x5bd1e995);
    this.nHills = new SimplexNoise((s + 101) >>> 0);
    this.nMount = new SimplexNoise((s + 202) >>> 0);
    this.nDetail = new SimplexNoise((s + 303) >>> 0);
    this.nCave1 = new SimplexNoise((s + 404) >>> 0);
    this.nCave2 = new SimplexNoise((s + 505) >>> 0);
    this.nCave3 = new SimplexNoise((s + 606) >>> 0);
    this.nTree = new SimplexNoise((s + 707) >>> 0);
    this.nSurface = new SimplexNoise((s + 808) >>> 0);
    this.nTemp = new SimplexNoise((s + 909) >>> 0);
    this.nHum = new SimplexNoise((s + 1010) >>> 0);
    this.nFlower = new SimplexNoise((s + 1111) >>> 0);
    this.heights = new Int16Array(22 * 22);
    this.temps = new Float32Array(22 * 22);
    this.hums = new Float32Array(22 * 22);
    this._t = 0; this._h = 0;
  }

  climate(x, z) {
    const j = this.nDetail.noise2D(x / 24 + 100, z / 24) * 0.035;
    this._t = this.nTemp.fbm2D(x / 640, z / 640, 3) + j;
    this._h = this.nHum.fbm2D(x / 520, z / 520, 3) - j;
  }

  heightAt(x, z, t = null, hu = null) {
    if (this.type === 'flat') return FLAT_HEIGHT;
    if (t === null) { this.climate(x, z); t = this._t; hu = this._h; }
    const desert = smoothstep(0.2, 0.38, t) * smoothstep(0.02, -0.14, hu);
    const cont = this.nCont.fbm2D(x / 420, z / 420, 4);
    const hills = this.nHills.fbm2D(x / 96, z / 96, 4);
    const ridge = 1 - Math.abs(this.nMount.fbm2D(x / 260, z / 260, 3));
    const mountMask = smoothstep(0.05, 0.42, cont);
    const detail = this.nDetail.noise2D(x / 20, z / 20);
    const h = SEA_LEVEL + 5 + cont * 22
      + hills * (5 + 7 * Math.max(0, cont + 0.3)) * (1 - 0.6 * desert)
      + ridge * ridge * ridge * mountMask * 44 * (1 - 0.5 * desert)
      + detail * 1.4;
    return Math.max(3, Math.min(CHUNK_HEIGHT - 14, Math.floor(h)));
  }

  biomeFor(t, hu, h) {
    if (this.type === 'flat') return BIOME.PLAINS;
    if (h > 84) return BIOME.MOUNTAINS;
    if (t < -0.3) return BIOME.SNOWY;
    if (t < -0.12) return BIOME.TAIGA;
    if (t > 0.26 && hu < -0.04) return BIOME.DESERT;
    if (hu > 0.1) return BIOME.FOREST;
    return BIOME.PLAINS;
  }

  biomeAt(x, z) {
    this.climate(x, z);
    const t = this._t, hu = this._h;
    return this.biomeFor(t, hu, this.heightAt(x, z, t, hu));
  }

  isCave(x, y, z) {
    const s = 1 / 44;
    const a = this.nCave1.noise3D(x * s, y * s * 1.7, z * s);
    const b = this.nCave2.noise3D(x * s, y * s * 1.7, z * s);
    if (a * a + b * b < 0.011) return true; // spaghetti tunnels
    if (y < 42) {
      const c = this.nCave3.noise3D(x / 70, y / 34, z / 70);
      if (c > 0.6 + (y < 12 ? (12 - y) * 0.02 : 0)) return true; // larger caverns
    }
    return false;
  }

  generate(chunk) {
    if (this.type === 'flat') return this.generateFlat(chunk);
    const bl = chunk.blocks;
    const ox = chunk.cx * 16, oz = chunk.cz * 16;
    const seed = this.seed;
    const H = this.heights, T = this.temps, U = this.hums; // 22x22, padded by 3
    for (let z = -3; z < 19; z++) for (let x = -3; x < 19; x++) {
      const k = (x + 3) + (z + 3) * 22;
      this.climate(ox + x, oz + z);
      T[k] = this._t; U[k] = this._h;
      H[k] = this.heightAt(ox + x, oz + z, this._t, this._h);
    }
    const idx = (x, z) => (x + 3) + (z + 3) * 22;
    const hAt = (x, z) => H[idx(x, z)];
    const biomeAtL = (x, z) => { const k = idx(x, z); return this.biomeFor(T[k], U[k], H[k]); };
    chunk.biome = biomeAtL(8, 8);

    // --- Base terrain and water
    for (let z = 0; z < 16; z++) for (let x = 0; x < 16; x++) {
      const wx = ox + x, wz = oz + z;
      const h = hAt(x, z);
      const biome = biomeAtL(x, z);
      const sn = this.nSurface.noise2D(wx / 32, wz / 32);
      let top, filler = B.DIRT, deep = B.STONE, depth = 3 + (hash2i(seed, wx, wz) & 1);
      if (h < SEA_LEVEL - 5) {
        top = sn > 0.15 ? B.GRAVEL : (sn < -0.45 ? (sn < -0.6 ? B.CLAY : B.DIRT) : B.SAND);
        filler = top === B.CLAY ? B.DIRT : top;
      } else if (h <= SEA_LEVEL + 1 + (sn > 0.4 ? 1 : 0)) {
        top = biome === BIOME.TAIGA && sn > 0.2 ? B.GRAVEL : B.SAND;
        filler = top;
        if (h < SEA_LEVEL && sn < -0.5) top = B.CLAY;
      } else if (h > 97 + sn * 5) { top = B.SNOW; filler = B.STONE; }
      else if (h > 87 + sn * 6) { top = B.STONE; filler = B.STONE; }
      else if (biome === BIOME.DESERT) { top = B.SAND; filler = B.SAND; deep = B.SANDSTONE; depth = 4; }
      else if (biome === BIOME.SNOWY) top = B.SNOWY_GRASS;
      else top = B.GRASS;
      const freeze = biome === BIOME.SNOWY || (biome === BIOME.TAIGA && T[idx(x, z)] < -0.24);
      const yTop = Math.max(h, SEA_LEVEL);
      for (let y = 0; y <= yTop; y++) {
        let id;
        if (y === 0) id = B.BEDROCK;
        else if (y < 5 && (hash3i(seed, wx, y, wz) % 5) >= y) id = B.BEDROCK;
        else if (y <= h - depth - 3) id = B.STONE;
        else if (y <= h - depth) id = deep;
        else if (y < h) id = filler;
        else if (y === h) id = top;
        else id = freeze && y === SEA_LEVEL ? B.ICE : B.WATER;
        bl[x | (z << 4) | (y << 8)] = id;
      }
    }

    // --- Caves (kept away from the sea floor so oceans never drain into them)
    for (let z = 0; z < 16; z++) for (let x = 0; x < 16; x++) {
      const h = hAt(x, z);
      const near = Math.min(h, hAt(x + 3, z), hAt(x - 3, z), hAt(x, z + 3), hAt(x, z - 3));
      const caveTop = near <= SEA_LEVEL + 1 ? near - 7 : h;
      const wx = ox + x, wz = oz + z;
      for (let y = 2; y <= caveTop; y++) {
        const i = x | (z << 4) | (y << 8);
        const id = bl[i];
        if (id === B.AIR || id === B.WATER || id === B.BEDROCK) continue;
        if (this.isCave(wx, y, wz)) bl[i] = B.AIR;
      }
    }

    // --- Ore veins, gravel and dirt pockets
    const rng = mulberry32(hash2i(seed ^ 0x9e3779b9, chunk.cx, chunk.cz));
    const vein = (count, minSize, maxSize, minY, maxY, id) => {
      for (let v = 0; v < count; v++) {
        let x = Math.floor(rng() * 16), z = Math.floor(rng() * 16);
        let y = minY + Math.floor(rng() * (maxY - minY));
        const n = minSize + Math.floor(rng() * (maxSize - minSize + 1));
        for (let j = 0; j < n; j++) {
          if (x >= 0 && x < 16 && z >= 0 && z < 16 && y > 0 && y < CHUNK_HEIGHT) {
            const i = x | (z << 4) | (y << 8);
            if (bl[i] === B.STONE) bl[i] = id;
          }
          const r = Math.floor(rng() * 6);
          if (r === 0) x++; else if (r === 1) x--; else if (r === 2) z++; else if (r === 3) z--; else if (r === 4) y++; else y--;
        }
      }
    };
    vein(13, 5, 12, 5, 80, B.COAL_ORE);
    vein(7, 4, 8, 5, 56, B.IRON_ORE);
    vein(2, 4, 7, 5, 30, B.GOLD_ORE);
    vein(1, 2, 6, 4, 16, B.DIAMOND_ORE);
    vein(3, 10, 22, 5, 60, B.GRAVEL);
    vein(3, 10, 20, 5, 70, B.DIRT);

    this.decorateCaves(chunk, hAt, rng);
    if (rng() < 0.09) this.sunstonePocket(bl, rng, hAt);
    if (rng() < 0.06) this.ruins(bl, rng, hAt);

    // --- Trees (kept 2 blocks inside the chunk so canopies never cross a border)
    const forestN = smoothstep(-0.25, 0.55, this.nTree.noise2D(ox / 140, oz / 140));
    for (let a = 0; a < 10; a++) {
      const x = 2 + Math.floor(rng() * 12), z = 2 + Math.floor(rng() * 12);
      const roll = rng(), kind = rng();
      const biome = biomeAtL(x, z);
      let p = TREE_DENSITY[biome];
      if (biome === BIOME.PLAINS) p += forestN * 0.18;
      if (biome === BIOME.FOREST) p *= 0.6 + forestN * 0.5;
      if (roll > p) continue;
      const y = hAt(x, z);
      const ground = bl[x | (z << 4) | (y << 8)];
      if (ground !== B.GRASS && ground !== B.SNOWY_GRASS) continue;
      if (y <= SEA_LEVEL) continue;
      let type;
      if (biome === BIOME.TAIGA || biome === BIOME.SNOWY || biome === BIOME.MOUNTAINS) type = 'spruce';
      else if (biome === BIOME.FOREST) type = kind < 0.32 ? 'birch' : 'oak';
      else type = kind < 0.12 ? 'birch' : 'oak';
      this.placeTree(bl, rng, x, y, z, type);
    }

    // --- Ground cover: grass, ferns, flowers, mushrooms, pumpkins
    for (let z = 0; z < 16; z++) for (let x = 0; x < 16; x++) {
      const y = hAt(x, z);
      if (y >= CHUNK_HEIGHT - 2) continue;
      const below = bl[x | (z << 4) | (y << 8)];
      const ai = x | (z << 4) | ((y + 1) << 8);
      if (bl[ai] !== B.AIR) continue;
      const wx = ox + x, wz = oz + z;
      const r = hash2i(seed ^ 0x51ed27, wx, wz) / 4294967296;
      const r2 = hash2i(seed ^ 0x7f4a7c15, wx, wz) / 4294967296;
      const biome = biomeAtL(x, z);
      let id = B.AIR;
      if (below === B.GRASS) {
        const fl = this.nFlower.noise2D(wx / 48, wz / 48);
        const patchFlower = FLOWERS[hash2i(seed ^ 0x3c6ef372, Math.floor(wx / 12), Math.floor(wz / 12)) % FLOWERS.length];
        if (biome === BIOME.PLAINS) {
          if (fl > 0.38 && r < 0.3) id = r2 < 0.75 ? patchFlower : FLOWERS[Math.floor(r2 * 97) % FLOWERS.length];
          else if (r < 0.26) id = B.TALL_GRASS;
          else if (r < 0.29) id = r2 < 0.5 ? B.DANDELION : B.POPPY;
          else if (r > 0.9985) id = B.PUMPKIN;
        } else if (biome === BIOME.FOREST) {
          if (r < 0.1) id = B.TALL_GRASS;
          else if (r < 0.13) id = B.FERN;
          else if (r < 0.15) id = [B.POPPY, B.DANDELION, B.ALLIUM, B.OXEYE_DAISY][Math.floor(r2 * 4)];
          else if (r < 0.16) id = r2 < 0.5 ? B.MUSHROOM_RED : B.MUSHROOM_BROWN;
          else if (r > 0.999) id = r2 < 0.5 ? B.PUMPKIN : B.MELON;
        } else if (biome === BIOME.TAIGA) {
          if (r < 0.14) id = B.FERN;
          else if (r < 0.2) id = B.TALL_GRASS;
          else if (r < 0.21) id = B.MUSHROOM_BROWN;
          else if (r < 0.215) id = B.CORNFLOWER;
        } else if (biome === BIOME.MOUNTAINS) {
          if (r < 0.06) id = B.TALL_GRASS;
          else if (r < 0.07) id = B.CORNFLOWER;
        }
      } else if (below === B.SNOWY_GRASS) {
        if (r < 0.015) id = B.FERN;
      } else if (below === B.SAND && biome === BIOME.DESERT && y > SEA_LEVEL + 1) {
        if (r < 0.012) id = B.DEAD_BUSH;
      }
      // Cattails crowd the edges of lakes and slow rivers.
      if (id === B.AIR && (y === SEA_LEVEL || y === SEA_LEVEL + 1) && biome !== BIOME.DESERT && biome !== BIOME.SNOWY
        && (below === B.SAND || below === B.GRASS || below === B.DIRT || below === B.CLAY)
        && (hAt(x + 1, z) < SEA_LEVEL || hAt(x - 1, z) < SEA_LEVEL || hAt(x, z + 1) < SEA_LEVEL || hAt(x, z - 1) < SEA_LEVEL)
        && r2 < 0.45) id = B.CATTAIL;
      if (id !== B.AIR) bl[ai] = id;
    }

    chunk.recomputeAll();
    chunk.generated = true;
  }

  /**
   * Cave life: damp patches of moss with glowcaps, cobwebs tucked into corners, the odd old pot.
   * Only touches air pockets well below the surface.
   */
  decorateCaves(chunk, hAt, rng) {
    const bl = chunk.blocks, seed = this.seed, ox = chunk.cx * 16, oz = chunk.cz * 16;
    let lights = 0;
    for (let z = 0; z < 16; z++) for (let x = 0; x < 16; x++) {
      const top = hAt(x, z) - 5, wx = ox + x, wz = oz + z;
      for (let y = 3; y < top; y++) {
        const i = x | (z << 4) | (y << 8);
        if (bl[i] !== B.AIR) continue;
        const below = bl[i - 256], above = bl[i + 256];
        const r = hash3i(seed ^ 0x2545f491, wx, y, wz) / 4294967296;
        if (below === B.STONE || below === B.GRAVEL || below === B.DIRT) {
          // Damp regions: moss floors, glowcaps growing in clusters.
          const damp = this.nCave3.noise3D(wx / 18, y / 12, wz / 18);
          if (damp > 0.42 && below === B.STONE) {
            bl[i - 256] = B.CAVE_MOSS;
            if (r < 0.11 && lights < 6) { bl[i] = B.GLOWCAP; lights++; }
            continue;
          }
          if (r < 0.0025 && lights < 6) { bl[i] = B.GLOWCAP; lights++; continue; }
          if (r > 0.9985 && y < 56) { bl[i] = B.OLD_POT; continue; }
        }
        // Webs strung where the ceiling meets the walls.
        if (OPAQUE[above] && y < 60 && r > 0.955) {
          let walls = 0;
          if (x > 0 && OPAQUE[bl[i - 1]]) walls++;
          if (x < 15 && OPAQUE[bl[i + 1]]) walls++;
          if (z > 0 && OPAQUE[bl[i - 16]]) walls++;
          if (z < 15 && OPAQUE[bl[i + 16]]) walls++;
          if (walls >= 2) bl[i] = B.COBWEB;
        }
      }
    }
  }

  /** A hollow pocket deep in the rock, lined with glowing sunstone. */
  sunstonePocket(bl, rng, hAt) {
    const cx = 5 + Math.floor(rng() * 6), cz = 5 + Math.floor(rng() * 6);
    const cy = 8 + Math.floor(rng() * 22);
    if (hAt(cx, cz) < cy + 10) return;
    const R = 3 + rng() * 1.2;
    const lo = Math.ceil(R + 1);
    for (let dy = -lo; dy <= lo; dy++) for (let dz = -lo; dz <= lo; dz++) for (let dx = -lo; dx <= lo; dx++) {
      const x = cx + dx, y = cy + dy, z = cz + dz;
      if (x < 0 || x > 15 || z < 0 || z > 15 || y < 2) continue;
      const d = Math.hypot(dx, dy * 1.15, dz), i = x | (z << 4) | (y << 8);
      if (bl[i] === B.BEDROCK || bl[i] === B.WATER) continue;
      if (d < R - 1) bl[i] = B.AIR;
      else if (d < R) bl[i] = rng() < 0.16 ? B.SUNSTONE : bl[i] === B.AIR ? B.AIR : B.STONE;
      else if (d < R + 0.9 && bl[i] === B.AIR) bl[i] = B.STONE; // seal it so caves only sometimes break in
    }
    // A few glowcaps on the floor of the pocket.
    for (let k = 0; k < 3; k++) {
      const x = cx + Math.floor(rng() * 3) - 1, z = cz + Math.floor(rng() * 3) - 1;
      for (let y = cy; y > cy - R; y--) {
        const i = x | (z << 4) | (y << 8);
        if (bl[i] === B.AIR && OPAQUE[bl[i - 256]]) { bl[i] = B.GLOWCAP; break; }
      }
    }
  }

  /** An old stone room underground: cracked and mossy brick, cobwebs, pots of forgotten things. */
  ruins(bl, rng, hAt) {
    const x0 = 2 + Math.floor(rng() * 6), z0 = 2 + Math.floor(rng() * 6);
    const W = 7, D = 7, H = 5;
    let lowest = 999;
    for (let z = z0; z < z0 + D; z++) for (let x = x0; x < x0 + W; x++) lowest = Math.min(lowest, hAt(x, z));
    // Prefer a spot that breaks into a cave, so there is a way in.
    let best = -1, bestAir = 0;
    for (let tries = 0; tries < 6; tries++) {
      const y0 = 8 + Math.floor(rng() * Math.max(1, lowest - 22));
      if (y0 + H + 6 > lowest) continue;
      let air = 0;
      for (let y = y0 - 1; y <= y0 + H; y++) for (let z = z0 - 1; z <= z0 + D; z++) for (let x = x0 - 1; x <= x0 + W; x++) {
        if (x < 0 || x > 15 || z < 0 || z > 15) continue;
        if (bl[x | (z << 4) | (y << 8)] === B.AIR) air++;
      }
      if (air > bestAir) { bestAir = air; best = y0; }
    }
    if (best < 0 || bestAir < 6) return;
    const y0 = best;
    const brick = () => { const r = rng(); return r < 0.5 ? B.STONE_BRICKS : r < 0.75 ? B.CRACKED_STONE_BRICKS : B.MOSSY_COBBLESTONE; };
    for (let y = y0; y < y0 + H; y++) for (let z = z0; z < z0 + D; z++) for (let x = x0; x < x0 + W; x++) {
      const i = x | (z << 4) | (y << 8);
      const edge = x === x0 || x === x0 + W - 1 || z === z0 || z === z0 + D - 1 || y === y0 || y === y0 + H - 1;
      if (bl[i] === B.BEDROCK) continue;
      if (edge) bl[i] = rng() < 0.08 && y !== y0 ? B.AIR : brick(); // a few fallen-in gaps
      else bl[i] = B.AIR;
    }
    // Doorways on two sides.
    const mid = (a, n) => a + Math.floor(n / 2);
    for (let y = y0 + 1; y <= y0 + 2; y++) {
      bl[x0 | (mid(z0, D) << 4) | (y << 8)] = B.AIR;
      bl[(x0 + W - 1) | (mid(z0, D) << 4) | (y << 8)] = B.AIR;
    }
    // Pots along the walls, webs in the upper corners, sometimes a lamp still glowing.
    const pots = 2 + Math.floor(rng() * 3);
    for (let k = 0; k < pots; k++) {
      const side = Math.floor(rng() * 4);
      const x = side === 0 ? x0 + 1 : side === 1 ? x0 + W - 2 : x0 + 1 + Math.floor(rng() * (W - 2));
      const z = side === 2 ? z0 + 1 : side === 3 ? z0 + D - 2 : z0 + 1 + Math.floor(rng() * (D - 2));
      bl[x | (z << 4) | ((y0 + 1) << 8)] = B.OLD_POT;
    }
    for (const [x, z] of [[x0 + 1, z0 + 1], [x0 + W - 2, z0 + 1], [x0 + 1, z0 + D - 2], [x0 + W - 2, z0 + D - 2]]) {
      if (rng() < 0.7) bl[x | (z << 4) | ((y0 + H - 2) << 8)] = B.COBWEB;
    }
    if (rng() < 0.5) bl[mid(x0, W) | (mid(z0, D) << 4) | ((y0 + H - 1) << 8)] = B.SUNSTONE_LAMP;
  }

  placeTree(bl, rng, x, y, z, type) {
    const H2 = type === 'spruce' ? 6 + Math.floor(rng() * 3) : type === 'birch' ? 5 + Math.floor(rng() * 2) : 4 + Math.floor(rng() * 3);
    if (y + H2 + 2 >= CHUNK_HEIGHT) return;
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      for (let dy = 1; dy <= H2; dy++) {
        const id = bl[(x + dx) | ((z + dz) << 4) | ((y + dy) << 8)];
        if (id === B.LOG || id === B.BIRCH_LOG || id === B.SPRUCE_LOG) return;
        if (dx === 0 && dz === 0 && id !== B.AIR && !BLOCKS[id].plant) return;
      }
    }
    const log = type === 'spruce' ? B.SPRUCE_LOG : type === 'birch' ? B.BIRCH_LOG : B.LOG;
    const leaf = type === 'spruce' ? B.SPRUCE_LEAVES : type === 'birch' ? B.BIRCH_LEAVES : B.LEAVES;
    const put = (i) => { const id = bl[i]; if (id === B.AIR || BLOCKS[id].plant) bl[i] = leaf; };
    if (type === 'spruce') {
      put(x | (z << 4) | ((y + H2 + 1) << 8));
      for (let ly = y + H2; ly >= y + 2; ly--) {
        const d = y + H2 - ly;
        const r = d <= 1 ? 1 : (d % 2 === 0 ? 2 : 1);
        for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
          if (r === 2 && Math.abs(dx) === 2 && Math.abs(dz) === 2) continue;
          put((x + dx) | ((z + dz) << 4) | (ly << 8));
        }
      }
    } else {
      for (let ly = y + H2 - 2; ly <= y + H2 + 1; ly++) {
        const r = ly >= y + H2 ? 1 : 2;
        for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
          const corner = Math.abs(dx) === r && Math.abs(dz) === r;
          if (corner && (ly === y + H2 + 1 || rng() < 0.5)) continue;
          put((x + dx) | ((z + dz) << 4) | (ly << 8));
        }
      }
    }
    for (let ly = y + 1; ly <= y + H2; ly++) bl[x | (z << 4) | (ly << 8)] = log;
    bl[x | (z << 4) | (y << 8)] = B.DIRT;
  }

  generateFlat(chunk) {
    const bl = chunk.blocks;
    for (let z = 0; z < 16; z++) for (let x = 0; x < 16; x++) {
      const c = x | (z << 4);
      bl[c] = B.BEDROCK;
      for (let y = 1; y < FLAT_HEIGHT; y++) bl[c | (y << 8)] = B.DIRT;
      bl[c | (FLAT_HEIGHT << 8)] = B.GRASS;
    }
    chunk.biome = BIOME.PLAINS;
    chunk.recomputeAll();
    chunk.generated = true;
  }
}

// ---------------------------------------------------------------------------
// Mesher
// ---------------------------------------------------------------------------
// Face order: 0 +X, 1 -X, 2 +Y, 3 -Y, 4 +Z, 5 -Z. Corners are listed
// counter-clockwise as seen from outside: bottom-left, bottom-right, top-right, top-left.
const FACE_DIRS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
const FACE_CORNERS = [
  [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]],
  [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]],
  [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]],
  [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]],
  [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]],
  [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]],
];
const CORNER_UV = [[0, 0], [1, 0], [1, 1], [0, 1]];
const FACE_SHADE = [0.9, 0.9, 1.0, 0.76, 0.95, 0.95]; // perceptual, on top of real lighting
const AO_CURVE = [0.5, 0.68, 0.84, 1.0];             // perceptual brightness per AO level

const PW = 18;           // padded width (chunk + 1 block border)
const PA = PW * PW;      // padded layer area
const PH = CHUNK_HEIGHT + 2; // y from -1..128
const HW = 24;           // heightmap padding for light (radius 3 around the padded area)
const pdelta = (x, y, z) => x + z * PW + y * PA;
const FACE_NDELTA = FACE_DIRS.map((d) => pdelta(d[0], d[1], d[2]));

const AO_DELTA = new Int32Array(6 * 4 * 3);
for (let f = 0; f < 6; f++) {
  const n = FACE_DIRS[f];
  const axis = n[0] ? 0 : n[1] ? 1 : 2;
  const t = [0, 1, 2].filter((a) => a !== axis);
  for (let c = 0; c < 4; c++) {
    const cr = FACE_CORNERS[f][c];
    const s1 = [0, 0, 0], s2 = [0, 0, 0];
    s1[t[0]] = cr[t[0]] ? 1 : -1;
    s2[t[1]] = cr[t[1]] ? 1 : -1;
    const d1 = pdelta(s1[0], s1[1], s1[2]), d2 = pdelta(s2[0], s2[1], s2[2]);
    AO_DELTA[(f * 4 + c) * 3] = d1;
    AO_DELTA[(f * 4 + c) * 3 + 1] = d2;
    AO_DELTA[(f * 4 + c) * 3 + 2] = d1 + d2;
  }
}

const LIN = new Uint8Array(256);
for (let i = 0; i < 256; i++) LIN[i] = Math.round(Math.pow(i / 255, 1.5) * 255);
const toLin = (v) => LIN[Math.max(0, Math.min(255, Math.round(v * 255)))];

// Block light (torches): a flood fill from each source, losing one level per block and stopped by
// opaque blocks. Levels map to brightness on a curve; the mesher stores it in the vertex colour's
// green channel (skylight is red, wind sway weight is blue) and the world shader adds it as warm
// light that doesn't fade at night.
export const LIGHT_R = 15; // the brightest source's reach (level 15); each source reaches its own level
const LS = LIGHT_R * 2 + 1;
export const BLOCK_LIGHT = new Float32Array(16);
for (let i = 1; i < 16; i++) BLOCK_LIGHT[i] = Math.pow(0.8, Math.max(0, 14 - i)); // a torch (14) is full brightness
const LQ = new Int32Array(LS * LS * LS);

class GeoBuilder {
  constructor(cap = 2048) {
    this.cap = 0;
    this.n = 0;
    this._alloc(cap);
    // Per-corner block light and sway weight for the next face (reset after each face).
    this.bl = new Uint8Array(4);
    this.sw = new Uint8Array(4);
  }
  _alloc(cap) {
    const pos = new Float32Array(cap * 12), nor = new Int8Array(cap * 12);
    const uv = new Float32Array(cap * 8), col = new Uint8Array(cap * 12), flip = new Uint8Array(cap);
    if (this.cap) {
      pos.set(this.pos); nor.set(this.nor); uv.set(this.uv); col.set(this.col); flip.set(this.flip);
    }
    Object.assign(this, { pos, nor, uv, col, flip, cap });
  }
  reset() { this.n = 0; }
  _colors(p, c0, c1, c2, c3) {
    const col = this.col, bl = this.bl, sw = this.sw;
    col[p] = c0; col[p + 3] = c1; col[p + 6] = c2; col[p + 9] = c3;
    for (let c = 0; c < 4; c++) { col[p + c * 3 + 1] = bl[c]; col[p + c * 3 + 2] = sw[c]; bl[c] = 0; sw[c] = 0; }
  }
  face(x, y, z, f, uv, c0, c1, c2, c3, flip, topH) {
    if (this.n >= this.cap) this._alloc(this.cap * 2);
    const n = this.n, p = n * 12;
    const cs = FACE_CORNERS[f], d = FACE_DIRS[f];
    for (let c = 0; c < 4; c++) {
      const cr = cs[c], o = p + c * 3;
      this.pos[o] = x + cr[0];
      this.pos[o + 1] = y + (cr[1] ? (typeof topH === 'number' ? topH : topH[c]) : 0);
      this.pos[o + 2] = z + cr[2];
      this.nor[o] = d[0] * 127; this.nor[o + 1] = d[1] * 127; this.nor[o + 2] = d[2] * 127;
    }
    this.uv.set(uv, n * 8);
    this._colors(p, c0, c1, c2, c3);
    this.flip[n] = flip ? 1 : 0;
    this.n++;
  }
  /** Free-form quad: 4 corners (12 floats, CCW), one normal for all corners. */
  quad(pts, nx, ny, nz, uv, c0, c1, c2, c3) {
    if (this.n >= this.cap) this._alloc(this.cap * 2);
    const n = this.n, p = n * 12;
    for (let k = 0; k < 12; k++) this.pos[p + k] = pts[k];
    for (let c = 0; c < 4; c++) {
      const o = p + c * 3;
      this.nor[o] = nx; this.nor[o + 1] = ny; this.nor[o + 2] = nz;
    }
    this.uv.set(uv, n * 8);
    this._colors(p, c0, c1, c2, c3);
    this.flip[n] = 0;
    this.n++;
  }
  toGeometry() {
    const n = this.n;
    if (!n) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos.slice(0, n * 12), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(this.nor.slice(0, n * 12), 3, true));
    g.setAttribute('uv', new THREE.BufferAttribute(this.uv.slice(0, n * 8), 2));
    g.setAttribute('color', new THREE.BufferAttribute(this.col.slice(0, n * 12), 3, true));
    const idx = n * 4 > 65535 ? new Uint32Array(n * 6) : new Uint16Array(n * 6);
    for (let f = 0; f < n; f++) {
      const b = f * 4, o = f * 6;
      if (this.flip[f]) {
        idx[o] = b + 1; idx[o + 1] = b + 2; idx[o + 2] = b + 3;
        idx[o + 3] = b + 1; idx[o + 4] = b + 3; idx[o + 5] = b;
      } else {
        idx[o] = b; idx[o + 1] = b + 1; idx[o + 2] = b + 2;
        idx[o + 3] = b; idx[o + 4] = b + 2; idx[o + 5] = b + 3;
      }
    }
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.computeBoundingSphere();
    return g;
  }
}

class Mesher {
  constructor(world) {
    this.world = world;
    this.pad = new Uint8Array(PA * PH);
    this.light = new Float32Array(PA * PH);
    this.blk = new Uint8Array(PA * PH);
    this.hm = new Int16Array(HW * HW);
    this.m = [new Int16Array(PA), new Int16Array(PA), new Int16Array(PA), new Int16Array(PA)];
    this.opaque = new GeoBuilder(8192);
    this.glass = new GeoBuilder(512);
    this.water = new GeoBuilder(2048);
    this.uv = new Float32Array(8);
    this.shade = new Float32Array(4);
    this.bshade = new Float32Array(4);
    this.pts = new Float32Array(12);
    this.waterCorners = [0, 0, 0, 0];
  }

  /** Copies the chunk plus a 1-block border from its 8 neighbours, and bakes skylight. */
  fill(chunk) {
    const w = this.world;
    const N = [];
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) N.push(w.getChunk(chunk.cx + dx, chunk.cz + dz));
    const top = Math.min(CHUNK_HEIGHT, chunk.maxY + 2);
    const pad = this.pad;
    for (let y = -1; y <= top; y++) {
      const base = (y + 1) * PA;
      for (let z = -1; z <= 16; z++) {
        const ncz = z < 0 ? 0 : z > 15 ? 2 : 1;
        const lz = (z + 16) & 15;
        for (let x = -1; x <= 16; x++) {
          let v;
          if (y < 0) v = B.BEDROCK;
          else if (y >= CHUNK_HEIGHT) v = B.AIR;
          else {
            const c = N[ncz * 3 + (x < 0 ? 0 : x > 15 ? 2 : 1)];
            v = c ? c.blocks[((x + 16) & 15) | (lz << 4) | (y << 8)] : B.AIR;
          }
          pad[base + (x + 1) + (z + 1) * PW] = v;
        }
      }
    }
    const hm = this.hm;
    for (let z = -4; z < 20; z++) {
      const ncz = z < 0 ? 0 : z > 15 ? 2 : 1;
      for (let x = -4; x < 20; x++) {
        const c = N[ncz * 3 + (x < 0 ? 0 : x > 15 ? 2 : 1)];
        hm[(x + 4) + (z + 4) * HW] = c ? c.heightMap[((x + 16) & 15) + ((z + 16) & 15) * 16] : 0;
      }
    }
    const [m0, m1, m2, m3] = this.m;
    for (let z = -1; z <= 16; z++) for (let x = -1; x <= 16; x++) {
      const ci = (x + 1) + (z + 1) * PW;
      let a = 999, b = 999, c = 999;
      for (let dz = -3; dz <= 3; dz++) for (let dx = -3; dx <= 3; dx++) {
        const v = hm[(x + dx + 4) + (z + dz + 4) * HW];
        const r = Math.max(Math.abs(dx), Math.abs(dz));
        if (r <= 1 && v < a) a = v;
        if (r <= 2 && v < b) b = v;
        if (v < c) c = v;
      }
      m0[ci] = hm[(x + 4) + (z + 4) * HW];
      m1[ci] = Math.min(a, m0[ci]); m2[ci] = Math.min(b, m1[ci]); m3[ci] = Math.min(c, m2[ci]);
    }
    const L = this.light;
    for (let y = -1; y <= top; y++) {
      const base = (y + 1) * PA;
      for (let ci = 0; ci < PA; ci++) L[base + ci] = skyLight(y, m0[ci], m1[ci], m2[ci], m3[ci]);
    }
    // Torch light from sources in reach of the padded area.
    const K = this.blk;
    K.fill(0);
    this.hasBlockLight = false;
    const ox = chunk.cx * 16, oz = chunk.cz * 16;
    for (const t of w.lightsNear(chunk.cx, chunk.cz)) {
      const r = t.r, ls = 2 * r + 1, ls2 = ls * ls;
      if (t.x < ox - 1 - r || t.x > ox + 16 + r || t.z < oz - 1 - r || t.z > oz + 16 + r) continue;
      const map = w.torchLight(t);
      this.hasBlockLight = true;
      const x0 = Math.max(t.x - r, ox - 1), x1 = Math.min(t.x + r, ox + 16);
      const z0 = Math.max(t.z - r, oz - 1), z1 = Math.min(t.z + r, oz + 16);
      const y0 = Math.max(t.y - r, -1), y1 = Math.min(t.y + r, top);
      for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) {
        const mrow = (z - t.z + r) * ls + (y - t.y + r) * ls2 - t.x + r;
        const prow = (y + 1) * PA + (z - oz + 1) * PW - ox + 1;
        for (let x = x0; x <= x1; x++) { const v = map[mrow + x]; if (v > K[prow + x]) K[prow + x] = v; }
      }
    }
  }

  /** A floor torch: a thin stick with a crossed flame quad on top, always fully lit. */
  torch(x, y, z, b, light) {
    const wall = BLOCKS[b].wall;
    // Wall torches reuse the upright model: every corner goes through torchPoint (the stick
    // leans out from the wall) and normals are turned the same way.
    const T = [0, 0, 0];
    const lean = (P, n, upright) => {
      if (!wall) return n;
      if (upright) {
        // Flames stay upright: shift them to where the leaning stick's top now is.
        torchPoint(b, 0, 9 / 16, 0, T);
        const dx = x + T[0] - (x + 0.5), dy = y + T[1] - (y + 9 / 16), dz = z + T[2] - (z + 0.5);
        for (let i = 0; i < 12; i += 3) { P[i] += dx; P[i + 1] += dy; P[i + 2] += dz; }
        return n;
      }
      for (let i = 0; i < 12; i += 3) {
        torchPoint(b, P[i] - x - 0.5, P[i + 1] - y, P[i + 2] - z - 0.5, T);
        P[i] = x + T[0]; P[i + 1] = y + T[1]; P[i + 2] = z + T[2];
      }
      const [wx, wz] = wall, c = Math.cos(WALL_LEAN), sn = Math.sin(WALL_LEAN);
      const s = n[0] * wx + n[2] * wz, s2 = s * c - n[1] * sn, y2 = s * sn + n[1] * c;
      return [Math.round(n[0] - s * wx + wx * s2), Math.round(y2), Math.round(n[2] - s * wz + wz * s2)];
    };
    const tile = FACE_TILE[b * 6];
    const u0 = TILE_UV[tile * 4], v0 = TILE_UV[tile * 4 + 1], u1 = TILE_UV[tile * 4 + 2], v1 = TILE_UV[tile * 4 + 3];
    const du = (u1 - u0) / 16, dv = (v1 - v0) / 16;
    const P = this.pts, uv = this.uv, ob = this.opaque;
    const sky = toLin(light), full = 255;
    const a = 7 / 16, c = 9 / 16, h = 10 / 16;
    const corners = [ // [x0, z0, x1, z1, nx, nz] for each side, CCW from outside
      [c, c, c, a, 127, 0], [a, a, a, c, -127, 0], [a, c, c, c, 0, 127], [c, a, a, a, 0, -127],
    ];
    const su0 = u0 + 7 * du, su1 = u0 + 9 * du, sv0 = v0, sv1 = v1 - 6 * dv;
    for (const [x0, z0, x1, z1, nx, nz] of corners) {
      P[0] = x + x0; P[1] = y; P[2] = z + z0;
      P[3] = x + x1; P[4] = y; P[5] = z + z1;
      P[6] = x + x1; P[7] = y + h; P[8] = z + z1;
      P[9] = x + x0; P[10] = y + h; P[11] = z + z0;
      uv[0] = su0; uv[1] = sv0; uv[2] = su1; uv[3] = sv0; uv[4] = su1; uv[5] = sv1; uv[6] = su0; uv[7] = sv1;
      ob.bl.fill(full);
      const n = lean(P, [nx, 0, nz], false);
      ob.quad(P, n[0], n[1], n[2], uv, sky, sky, sky, sky);
    }
    // Top of the stick: the glowing head.
    P[0] = x + a; P[1] = y + h; P[2] = z + c; P[3] = x + c; P[4] = y + h; P[5] = z + c;
    P[6] = x + c; P[7] = y + h; P[8] = z + a; P[9] = x + a; P[10] = y + h; P[11] = z + a;
    uv[0] = su0; uv[1] = v1 - 8 * dv; uv[2] = su1; uv[3] = v1 - 8 * dv; uv[4] = su1; uv[5] = v1 - 6 * dv; uv[6] = su0; uv[7] = v1 - 6 * dv;
    ob.bl.fill(full);
    const tn = lean(P, [0, 127, 0], false);
    ob.quad(P, tn[0], tn[1], tn[2], uv, sky, sky, sky, sky);
    // Flame: two crossed, double-sided quads using the sprite's top rows.
    const fu0 = u0 + 4 * du, fu1 = u0 + 12 * du, fv0 = v1 - 6 * dv, fv1 = v1;
    const cx = x + 0.5, cz = z + 0.5, r = 4 / 16, y0 = y + h - 1 / 16, y1 = y0 + 6 / 16;
    for (const [sx, sz, ex, ez] of [[cx - r, cz, cx + r, cz], [cx + r, cz, cx - r, cz], [cx, cz - r, cx, cz + r], [cx, cz + r, cx, cz - r]]) {
      P[0] = sx; P[1] = y0; P[2] = sz; P[3] = ex; P[4] = y0; P[5] = ez;
      P[6] = ex; P[7] = y1; P[8] = ez; P[9] = sx; P[10] = y1; P[11] = sz;
      const flip = sx > ex || sz > ez;
      uv[0] = flip ? fu1 : fu0; uv[1] = fv0; uv[2] = flip ? fu0 : fu1; uv[3] = fv0;
      uv[4] = flip ? fu0 : fu1; uv[5] = fv1; uv[6] = flip ? fu1 : fu0; uv[7] = fv1;
      ob.bl.fill(full);
      ob.sw[2] = ob.sw[3] = 40; // flames lick about a little
      lean(P, null, true);
      ob.quad(P, 0, 127, 0, uv, sky, sky, sky, sky);
    }
  }

  /** Two crossed, double-sided quads for plants, jittered per position. */
  cross(x, y, z, b, light, wx, wz, blk = 0) {
    const tile = FACE_TILE[b * 6];
    const u0 = TILE_UV[tile * 4], v0 = TILE_UV[tile * 4 + 1], u1 = TILE_UV[tile * 4 + 2], v1 = TILE_UV[tile * 4 + 3];
    const h = hash2i(0x2545f491, wx, wz);
    const jx = ((h & 255) / 255 - 0.5) * 0.3, jz = (((h >>> 8) & 255) / 255 - 0.5) * 0.3;
    const cx = x + 0.5 + jx, cz = z + 0.5 + jz, r = 0.45;
    const top = toLin(light * 0.98), bot = toLin(light * 0.78);
    const btop = toLin(BLOCK_LIGHT[blk] * 0.98), bbot = toLin(BLOCK_LIGHT[blk] * 0.78);
    const P = this.pts, uv = this.uv, ob = this.opaque;
    const quads = [
      [cx - r, cz - r, cx + r, cz + r],
      [cx - r, cz + r, cx + r, cz - r],
    ];
    for (const [ax, az, bx, bz] of quads) {
      for (let side = 0; side < 2; side++) {
        const [sx, sz, ex, ez] = side ? [bx, bz, ax, az] : [ax, az, bx, bz];
        P[0] = sx; P[1] = y; P[2] = sz;
        P[3] = ex; P[4] = y; P[5] = ez;
        P[6] = ex; P[7] = y + 1; P[8] = ez;
        P[9] = sx; P[10] = y + 1; P[11] = sz;
        const us = side ? u1 : u0, ue = side ? u0 : u1;
        uv[0] = us; uv[1] = v0; uv[2] = ue; uv[3] = v0; uv[4] = ue; uv[5] = v1; uv[6] = us; uv[7] = v1;
        ob.bl[0] = ob.bl[1] = bbot; ob.bl[2] = ob.bl[3] = btop;
        ob.sw[2] = ob.sw[3] = 255; // tops sway in the wind, roots stay put
        ob.quad(P, 0, 127, 0, uv, bot, bot, top, top);
      }
    }
  }

  /** Builds { opaque, glass, water } BufferGeometries (null when empty). */
  build(chunk) {
    this.fill(chunk);
    const P = this.pad, L = this.light, K = this.blk, uv = this.uv, sh = this.shade, bs = this.bshade;
    const ob = this.opaque, gb = this.glass, wb = this.water;
    ob.reset(); gb.reset(); wb.reset();
    const maxY = Math.min(chunk.maxY, CHUNK_HEIGHT - 1);
    const ox = chunk.cx * 16, oz = chunk.cz * 16;
    for (let y = 0; y <= maxY; y++) {
      for (let z = 0; z < 16; z++) {
        for (let x = 0; x < 16; x++) {
          const pi = (x + 1) + (z + 1) * PW + (y + 1) * PA;
          const b = P[pi];
          if (b === B.AIR) continue;
          const rt = RENDER_TYPE[b];
          if (rt === RENDER.CROSS) { this.cross(x, y, z, b, L[pi], ox + x, oz + z, K[pi]); continue; }
          if (rt === RENDER.TORCH) { this.torch(x, y, z, b, L[pi]); continue; }
          for (let f = 0; f < 6; f++) {
            const ni = pi + FACE_NDELTA[f];
            const nb = P[ni];
            if (OPAQUE[nb]) continue;
            if (rt === RENDER.WATER) {
              if (IS_WATER[nb]) continue;
              const above = P[pi + PA];
              if (f === 2 && above === B.ICE) continue;
              const full = IS_WATER[above] || above === B.ICE;
              // Each top corner stands at the average height of the water cells around it, so
              // flowing water slopes smoothly down from its source.
              const cs = FACE_CORNERS[f];
              const topH = this.waterCorners;
              for (let c = 0; c < 4; c++) {
                const cr = cs[c];
                if (!cr[1]) { topH[c] = 0; continue; }
                if (full) { topH[c] = 1; continue; }
                let sum = 0, cnt = 0, top = false;
                for (let dz = cr[2] - 1; dz <= cr[2] && !top; dz++) for (let dx = cr[0] - 1; dx <= cr[0]; dx++) {
                  const q = pi + dx + dz * PW, w = P[q];
                  if (!IS_WATER[w]) continue;
                  if (IS_WATER[P[q + PA]]) { top = true; break; }
                  sum += waterHeight(w); cnt++;
                }
                topH[c] = top ? 1 : cnt ? sum / cnt : waterHeight(b);
              }
              for (let c = 0; c < 4; c++) {
                const cr = cs[c];
                const px = x + cr[0], py = y + (cr[1] ? topH[c] : 0), pz = z + cr[2];
                if (f === 2 || f === 3) { uv[c * 2] = px; uv[c * 2 + 1] = pz; }
                else if (f < 2) { uv[c * 2] = pz; uv[c * 2 + 1] = py; }
                else { uv[c * 2] = px; uv[c * 2 + 1] = py; }
              }
              const v = toLin(L[ni] * FACE_SHADE[f]), bv = toLin(BLOCK_LIGHT[K[ni]] * FACE_SHADE[f]);
              wb.bl.fill(bv);
              // Surface corners bob in the wave shader.
              if (!full) for (let c = 0; c < 4; c++) wb.sw[c] = cs[c][1] && topH[c] < 1 ? 255 : 0;
              wb.face(x, y, z, f, uv, v, v, v, v, false, topH);
              continue;
            }
            if (rt === RENDER.GLASS && nb === b) continue;
            if (rt === RENDER.CUTOUT && nb === b && (f & 1)) continue; // halve inner leaf faces
            const tile = FACE_TILE[b * 6 + f];
            const u0 = TILE_UV[tile * 4], v0 = TILE_UV[tile * 4 + 1], u1 = TILE_UV[tile * 4 + 2], v1 = TILE_UV[tile * 4 + 3];
            for (let c = 0; c < 4; c++) {
              uv[c * 2] = CORNER_UV[c][0] ? u1 : u0;
              uv[c * 2 + 1] = CORNER_UV[c][1] ? v1 : v0;
            }
            if (rt === RENDER.GLASS) {
              const v = toLin(L[ni] * FACE_SHADE[f]);
              gb.bl.fill(toLin(BLOCK_LIGHT[K[ni]] * FACE_SHADE[f]));
              gb.face(x, y, z, f, uv, v, v, v, v, false, 1);
              continue;
            }
            for (let c = 0; c < 4; c++) {
              const o = (f * 4 + c) * 3;
              const i1 = ni + AO_DELTA[o], i2 = ni + AO_DELTA[o + 1], i3 = ni + AO_DELTA[o + 2];
              const s1 = AO_OCCLUDER[P[i1]], s2 = AO_OCCLUDER[P[i2]], sc = AO_OCCLUDER[P[i3]];
              const ao = s1 && s2 ? 0 : 3 - s1 - s2 - sc;
              let ls = L[ni], ln = 1, ks = BLOCK_LIGHT[K[ni]];
              if (!s1) { ls += L[i1]; ks += BLOCK_LIGHT[K[i1]]; ln++; }
              if (!s2) { ls += L[i2]; ks += BLOCK_LIGHT[K[i2]]; ln++; }
              if (!sc && !(s1 && s2)) { ls += L[i3]; ks += BLOCK_LIGHT[K[i3]]; ln++; }
              sh[c] = AO_CURVE[ao] * (ls / ln) * FACE_SHADE[f];
              bs[c] = AO_CURVE[ao] * (ks / ln) * FACE_SHADE[f];
            }
            const flip = Math.abs(sh[0] + bs[0] - sh[2] - bs[2]) > Math.abs(sh[1] + bs[1] - sh[3] - bs[3]);
            for (let c = 0; c < 4; c++) ob.bl[c] = toLin(bs[c]);
            if (rt === RENDER.CUTOUT) ob.sw.fill(70); // leaves rustle
            ob.face(x, y, z, f, uv, toLin(sh[0]), toLin(sh[1]), toLin(sh[2]), toLin(sh[3]), flip, 1);
          }
        }
      }
    }
    return { opaque: ob.toGeometry(), glass: gb.toGeometry(), water: wb.toGeometry() };
  }
}

// ---------------------------------------------------------------------------
// World / chunk manager
// ---------------------------------------------------------------------------
const OFFSETS = [];
for (let z = -28; z <= 28; z++) for (let x = -28; x <= 28; x++) OFFSETS.push({ x, z, d2: x * x + z * z });
OFFSETS.sort((a, b) => a.d2 - b.d2);

export class World {
  /**
   * @param {number} seed
   * @param {object} materials { opaque, glass, water }
   * @param {object} opts { type: 'default' | 'flat' }
   */
  constructor(seed, materials, opts = {}) {
    this.seed = seed >>> 0;
    this.type = opts.type === 'flat' ? 'flat' : 'default';
    this.gen = new TerrainGenerator(this.seed, this.type);
    this.mesher = new Mesher(this);
    this.materials = materials;
    this.chunks = new Map();
    /** Player/remote changes per chunk: key -> Map(localIndex -> id). Survives unloading. */
    this.edits = new Map();
    this.fluidQueue = new Map(); // "x,y,z" -> tick the water there next moves
    this.fluidTick = 0;
    this._pendingFluid = [];     // edited cells of new chunks, woken a moment after they load
    this._parked = new Map();    // chunk key -> water cells waiting for that chunk to load
    this.group = new THREE.Group();
    this.renderDistance = 6;
    this.frame = 0;
    this.stats = { chunks: 0, meshed: 0, pending: 0 };
    /** (x, y, z, oldId, newId, cause) after every block change. cause: 'player' | 'remote' | 'pop' | 'fluid' */
    this.onBlockChange = null;
    /** (chunk) the first time a chunk is generated in this session. */
    this.onChunkGenerated = null;
    /** Light sources in loaded chunks: "x,y,z" -> { x, y, z, r, id, map } (map: cached flood fill). */
    this.torches = new Map();
    /** The same sources by chunk key, for quick lookups near a point. */
    this.lightBuckets = new Map();
  }

  // -------------------------------------------------------------- block light
  /** Registers a light-giving block (torch, glowcap, sunstone...) at (x, y, z). */
  _addLight(x, y, z, id) {
    const k = `${x},${y},${z}`;
    if (this.torches.has(k)) this._removeLight(k);
    const t = { x, y, z, id, r: LIGHT_LEVEL[id], map: null };
    this.torches.set(k, t);
    const ck = World.key(x >> 4, z >> 4);
    let b = this.lightBuckets.get(ck);
    if (!b) { b = new Set(); this.lightBuckets.set(ck, b); }
    b.add(t);
    return t;
  }

  _removeLight(k) {
    const t = this.torches.get(k);
    if (!t) return null;
    this.torches.delete(k);
    const ck = World.key(t.x >> 4, t.z >> 4), b = this.lightBuckets.get(ck);
    if (b) { b.delete(t); if (!b.size) this.lightBuckets.delete(ck); }
    return t;
  }

  /** Light sources in the 3x3 chunks around chunk (cx, cz): every source that can reach into it. */
  *lightsNear(cx, cz) {
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      const b = this.lightBuckets.get(World.key(cx + dx, cz + dz));
      if (b) yield* b;
    }
  }

  /** Flood-fill light levels around a source (cached until a block changes within reach). */
  torchLight(t) {
    if (t.map) return t.map;
    const r = t.r, ls = 2 * r + 1, ls2 = ls * ls;
    const map = new Uint8Array(ls * ls2), q = LQ;
    let h = 0, n = 0;
    const c0 = r + r * ls + r * ls2;
    map[c0] = r; q[n++] = c0;
    while (h < n) {
      const i = q[h++], lv = map[i];
      if (lv <= 1) continue;
      const dx = (i % ls), dz = Math.floor(i / ls) % ls, dy = Math.floor(i / ls2);
      for (let f = 0; f < 6; f++) {
        const d = FACE_DIRS[f];
        const nx = dx + d[0], ny = dy + d[1], nz = dz + d[2];
        if (nx < 0 || ny < 0 || nz < 0 || nx >= ls || ny >= ls || nz >= ls) continue;
        const ni = nx + nz * ls + ny * ls2;
        if (map[ni] >= lv - 1) continue;
        if (OPAQUE[this.getBlock(t.x + nx - r, t.y + ny - r, t.z + nz - r)]) continue;
        map[ni] = lv - 1; q[n++] = ni;
      }
    }
    t.map = map;
    return map;
  }

  /** Block light (0..1, perceptual) at a world position, for entities and the hand. */
  blockLightAt(fx, fy, fz) {
    if (!this.torches.size) return 0;
    const x = Math.floor(fx), y = Math.floor(fy), z = Math.floor(fz);
    let best = 0;
    for (const t of this.lightsNear(x >> 4, z >> 4)) {
      const dx = x - t.x, dy = y - t.y, dz = z - t.z, r = t.r, ls = 2 * r + 1;
      if (Math.abs(dx) + Math.abs(dy) + Math.abs(dz) >= r) continue;
      const v = this.torchLight(t)[(dx + r) + (dz + r) * ls + (dy + r) * ls * ls];
      if (v > best) best = v;
    }
    return BLOCK_LIGHT[best];
  }

  /** A block changed at (x, y, z): sources whose light may differ recompute, and their chunks remesh. */
  _relight(x, y, z, extra = null) {
    const hit = extra ? [extra] : [];
    for (const t of this.lightsNear(x >> 4, z >> 4)) {
      if (t !== extra && Math.abs(t.x - x) <= t.r && Math.abs(t.y - y) <= t.r && Math.abs(t.z - z) <= t.r) hit.push(t);
    }
    for (const t of hit) {
      t.map = null;
      for (let cz = (t.z - t.r) >> 4; cz <= (t.z + t.r) >> 4; cz++) for (let cx = (t.x - t.r) >> 4; cx <= (t.x + t.r) >> 4; cx++) {
        const c = this.getChunk(cx, cz);
        if (c) c.dirty = true;
      }
    }
  }

  static key(cx, cz) { return (cx + 32768) * 65536 + (cz + 32768); }
  static unkey(k) { return [Math.floor(k / 65536) - 32768, (k % 65536) - 32768]; }

  getChunk(cx, cz) { return this.chunks.get(World.key(cx, cz)); }

  createChunk(cx, cz) {
    const c = new Chunk(cx, cz);
    this.gen.generate(c);
    const k = World.key(cx, cz);
    const e = this.edits.get(k);
    if (e) {
      for (const [i, id] of e) c.blocks[i] = id;
      c.recomputeAll();
      // Water next to an edit (a dug hole, poured water) carries on flowing once it's loaded.
      this._pendingFluid.push([cx, cz, [...e.keys()]]);
    }
    const parked = this._parked.get(k);
    if (parked) { this._parked.delete(k); this._wakeParked = (this._wakeParked || []).concat([...parked]); }
    // Every light-giving block, generated or placed.
    const bl = c.blocks, n = Math.min(CHUNK_HEIGHT, c.maxY + 1) << 8;
    for (let i = 0; i < n; i++) if (LIGHT_LEVEL[bl[i]]) this._addLight(cx * 16 + (i & 15), i >> 8, cz * 16 + ((i >> 4) & 15), bl[i]);
    this.chunks.set(k, c);
    if (this.onChunkGenerated) {
      try { this.onChunkGenerated(c); } catch (e) { console.error(e); }
    }
    return c;
  }

  ensureChunk(cx, cz) { return this.getChunk(cx, cz) || this.createChunk(cx, cz); }

  getBlock(x, y, z) {
    if (y < 0 || y >= CHUNK_HEIGHT) return B.AIR;
    const c = this.chunks.get(World.key(x >> 4, z >> 4));
    if (!c) return B.AIR;
    return c.blocks[(x & 15) | ((z & 15) << 4) | (y << 8)];
  }

  isLoaded(x, z) { return this.chunks.has(World.key(x >> 4, z >> 4)); }

  /** Collision query: unloaded chunks are treated as solid so you never fall through the world. */
  isSolidAt(x, y, z) {
    if (y < 0 || y >= CHUNK_HEIGHT) return false;
    const c = this.chunks.get(World.key(x >> 4, z >> 4));
    if (!c) return true;
    return SOLID[c.blocks[(x & 15) | ((z & 15) << 4) | (y << 8)]] === 1;
  }

  /** Height of the water surface in the cell, or -1 when the cell holds no water. */
  waterSurface(x, y, z) {
    const id = this.getBlock(x, y, z);
    if (!IS_WATER[id]) return -1;
    const above = this.getBlock(x, y + 1, z);
    return y + (IS_WATER[above] || above === B.ICE ? 1 : waterHeight(id));
  }

  // -------------------------------------------------------------- flowing water
  // Water moves in steps every few ticks, only around cells that changed (a lake left alone
  // stays still). A source block feeds flowing water of strength 7 beside it, each step weaker,
  // down to 1; water that can fall does, as a falling column, and spreads again where it lands,
  // carrying on from the strength it had at the top (so a leak into a cave floods a little way
  // around the hole, not the whole cave system).
  // Flowing water with nothing feeding it dries up. Two sources side by side over solid ground or
  // water make a new source between them. Flowing water heads for the nearest drop within reach.

  /** Queue a water update for the cell (if it holds water), `delay` ticks from now. */
  scheduleFluid(x, y, z, delay = 5) {
    if (y < 0 || y >= CHUNK_HEIGHT || !IS_WATER[this.getBlock(x, y, z)]) return;
    const k = `${x},${y},${z}`, due = this.fluidTick + delay;
    const cur = this.fluidQueue.get(k);
    if (cur === undefined || cur > due) this.fluidQueue.set(k, due);
  }

  /** Wake the water in and around a cell that just changed. */
  _fluidAround(x, y, z) {
    this.scheduleFluid(x, y, z);
    this.scheduleFluid(x + 1, y, z); this.scheduleFluid(x - 1, y, z);
    this.scheduleFluid(x, y, z + 1); this.scheduleFluid(x, y, z - 1);
    this.scheduleFluid(x, y + 1, z); this.scheduleFluid(x, y - 1, z);
  }

  /** Runs due water updates (call once per game tick); returns how many ran. */
  tickFluids(budget = 400) {
    this.fluidTick++;
    for (const [cx, cz, cells] of this._pendingFluid.splice(0)) {
      for (const i of cells) this._fluidAround(cx * 16 + (i & 15), i >> 8, cz * 16 + ((i >> 4) & 15));
    }
    if (this._wakeParked) {
      for (const key of this._wakeParked) { const [x, y, z] = key.split(',').map(Number); this.scheduleFluid(x, y, z, 1); }
      this._wakeParked = null;
    }
    if (!this.fluidQueue.size) return 0;
    const due = [];
    for (const [k, t] of this.fluidQueue) { if (t <= this.fluidTick) due.push(k); if (due.length >= budget) break; }
    for (const k of due) {
      this.fluidQueue.delete(k);
      const [x, y, z] = k.split(',').map(Number);
      this._updateFluid(x, y, z);
    }
    return due.length;
  }

  /** Water at the edge of the loaded world waits, without ticking, until the chunk beside it loads. */
  _park(x, y, z) {
    for (const [dx, dz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const c = this.getChunk((x + dx) >> 4, (z + dz) >> 4);
      if (c && c.generated) continue;
      const k = World.key((x + dx) >> 4, (z + dz) >> 4);
      let set = this._parked.get(k);
      if (!set) { set = new Set(); this._parked.set(k, set); }
      set.add(`${x},${y},${z}`);
      return;
    }
  }

  _loadedAround(x, z) {
    for (const [dx, dz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const c = this.getChunk((x + dx) >> 4, (z + dz) >> 4);
      if (!c || !c.generated) return false;
    }
    return true;
  }

  /** Strength a horizontal neighbour feeds into a cell: only water that can't fall spreads sideways. */
  _feed(x, y, z) {
    const id = this.getBlock(x, y, z);
    if (!IS_WATER[id]) return 0;
    // Same rule as spreading: water only reaches sideways once it rests on something.
    const below = this.getBlock(x, y - 1, z);
    if (!(SOLID[below] || below === B.WATER || y === 0)) return 0;
    return id === B.WATER_FALL ? this._fallStrength(x, y, z) : FLUID[id];
  }

  /** A falling column is as strong as the water that pours into its top (source 8, flowing 7..1). */
  _fallStrength(x, y, z) {
    let yy = y + 1;
    while (yy < CHUNK_HEIGHT && this.getBlock(x, yy, z) === B.WATER_FALL) yy++;
    const top = this.getBlock(x, yy, z);
    return IS_WATER[top] ? FLUID[top] : 0;
  }

  _updateFluid(x, y, z) {
    let id = this.getBlock(x, y, z);
    if (!IS_WATER[id]) return;
    if (!this._loadedAround(x, z)) { this._park(x, y, z); return; }
    const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    // 1. Flowing water settles to what its neighbours give it (or dries up).
    if (id !== B.WATER) {
      const above = this.getBlock(x, y + 1, z), below = this.getBlock(x, y - 1, z);
      let want;
      if (IS_WATER[above]) want = B.WATER_FALL;
      else {
        let best = 0, sources = 0;
        for (const [dx, dz] of DIRS) {
          const f = this._feed(x + dx, y, z + dz);
          if (f > best) best = f;
          if (this.getBlock(x + dx, y, z + dz) === B.WATER) sources++;
        }
        if (sources >= 2 && (SOLID[below] || below === B.WATER)) want = B.WATER;
        else want = best - 1 >= 1 ? waterFlow(best - 1) : B.AIR;
      }
      if (want !== id) {
        this.setBlock(x, y, z, want, 'fluid');
        if (want === B.AIR) return;
        id = want;
      }
    }
    // 2. Spread: down if it can, otherwise out to the sides.
    const below = this.getBlock(x, y - 1, z);
    if (y > 0 && waterCanEnter(below)) { this.setBlock(x, y - 1, z, B.WATER_FALL, 'fluid'); return; }
    if (!(SOLID[below] || below === B.WATER || y === 0)) return;
    const next = (id === B.WATER_FALL ? this._fallStrength(x, y, z) : FLUID[id]) - 1;
    if (next < 1) return;
    const open = [];
    for (const [dx, dz] of DIRS) {
      const n = this.getBlock(x + dx, y, z + dz);
      if (waterCanEnter(n) || (IS_WATER[n] && n !== B.WATER && n !== B.WATER_FALL && FLUID[n] < next)) open.push([dx, dz]);
    }
    if (!open.length) return;
    // Head for the closest edge to pour over (within 4 blocks), if there is one.
    let bestD = Infinity, pick = open;
    const dist = open.map(([dx, dz]) => this._dropDistance(x + dx, y, z + dz, dx, dz, 4));
    for (const d of dist) bestD = Math.min(bestD, d);
    if (bestD < Infinity) pick = open.filter((_, i) => dist[i] === bestD);
    for (const [dx, dz] of pick) this.setBlock(x + dx, y, z + dz, waterFlow(next), 'fluid');
  }

  /** Steps (1..max) from a cell to the nearest spot water could pour down, or Infinity. */
  _dropDistance(x, y, z, fromX, fromZ, max) {
    const seen = new Set([`${x},${z}`]);
    let frontier = [[x, z]];
    for (let d = 1; d <= max && frontier.length; d++) {
      const nextF = [];
      for (const [cx, cz] of frontier) {
        if (waterCanEnter(this.getBlock(cx, y - 1, cz)) || (IS_WATER[this.getBlock(cx, y - 1, cz)] && this.getBlock(cx, y - 1, cz) !== B.WATER)) return d;
        if (d === max) continue;
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = cx + dx, nz = cz + dz, key = `${nx},${nz}`;
          if (seen.has(key) || (nx === x - fromX && nz === z - fromZ)) continue;
          seen.add(key);
          const id = this.getBlock(nx, y, nz);
          if (waterCanEnter(id) || (IS_WATER[id] && id !== B.WATER)) nextF.push([nx, nz]);
        }
      }
      frontier = nextF;
    }
    return Infinity;
  }

  heightAtColumn(x, z) {
    const c = this.chunks.get(World.key(x >> 4, z >> 4));
    return c ? c.heightMap[(x & 15) + (z & 15) * 16] : 0;
  }

  /** Topmost solid block y in a loaded column (-1 if none). */
  topSolidY(x, z) {
    const c = this.chunks.get(World.key(x >> 4, z >> 4));
    if (!c) return -1;
    const lx = x & 15, lz = z & 15;
    for (let y = Math.min(c.maxY, CHUNK_HEIGHT - 1); y >= 0; y--) {
      if (SOLID[c.blocks[lx | (lz << 4) | (y << 8)]]) return y;
    }
    return -1;
  }

  biomeAt(x, z) { return this.gen.biomeAt(x, z); }
  terrainHeight(x, z) { return this.gen.heightAt(x, z); }

  /** Perceptual skylight (0..1) at a world position; same model as the mesher. */
  lightAt(fx, fy, fz) {
    const x = Math.floor(fx), y = Math.floor(fy), z = Math.floor(fz);
    const m0 = this.heightAtColumn(x, z);
    if (y > m0) return 1;
    let a = m0, b = m0, c = m0;
    for (let dz = -3; dz <= 3; dz++) for (let dx = -3; dx <= 3; dx++) {
      const v = this.heightAtColumn(x + dx, z + dz);
      const r = Math.max(Math.abs(dx), Math.abs(dz));
      if (r <= 1 && v < a) a = v;
      if (r <= 2 && v < b) b = v;
      if (v < c) c = v;
    }
    return skyLight(y, m0, a, Math.min(a, b), Math.min(a, b, c));
  }

  _recordEdit(cx, cz, i, id) {
    const k = World.key(cx, cz);
    let e = this.edits.get(k);
    if (!e) { e = new Map(); this.edits.set(k, e); }
    e.set(i, id);
  }

  /**
   * Changes a block, records the edit, remeshes affected chunks and pops
   * plants that lose their support. Returns true when something changed.
   */
  setBlock(x, y, z, id, cause = 'player') {
    if (y < 0 || y >= CHUNK_HEIGHT) return false;
    const cx = x >> 4, cz = z >> 4;
    const lx = x & 15, lz = z & 15;
    const i = lx | (lz << 4) | (y << 8);
    const c = this.getChunk(cx, cz);
    if (!c || !c.generated) {
      this._recordEdit(cx, cz, i, id); // applied when the chunk loads
      return false;
    }
    const old = c.blocks[i];
    if (old === id) return false;
    c.blocks[i] = id;
    this._recordEdit(cx, cz, i, id);
    // Light: a torch placed or removed, or a block that shades one, redoes the light around it.
    let removed = null;
    if (LIGHT_LEVEL[old]) removed = this._removeLight(`${x},${y},${z}`);
    if (LIGHT_LEVEL[id]) this._addLight(x, y, z, id);
    const lightSame = cause === 'fluid' && LIGHT_BLOCKER[old] === LIGHT_BLOCKER[id] && !LIGHT_LEVEL[id];
    if ((this.torches.size && !lightSame) || removed) this._relight(x, y, z, removed);
    if (id !== B.AIR && y > c.maxY) c.maxY = y;
    const hi = lx + lz * 16;
    const oldH = c.heightMap[hi];
    if (LIGHT_BLOCKER[id]) { if (y > oldH) c.heightMap[hi] = y; }
    else if (y === oldH) c.recomputeColumn(lx, lz);
    const reach = c.heightMap[hi] !== oldH ? 4 : 1;
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      if (dx === -1 && lx >= reach) continue;
      if (dx === 1 && lx <= 15 - reach) continue;
      if (dz === -1 && lz >= reach) continue;
      if (dz === 1 && lz <= 15 - reach) continue;
      const n = this.getChunk(c.cx + dx, c.cz + dz);
      if (!n) continue;
      n.dirty = true;
      // Player edits show at once; moving water is remeshed by update() within its time budget.
      if (cause !== 'fluid' && n.meshes && this.neighborsReady(n)) this.buildChunk(n);
    }
    if (this.onBlockChange) this.onBlockChange(x, y, z, old, id, cause);
    // Wake any water nearby: it may flow into the gap, or lose what fed it.
    this._fluidAround(x, y, z);
    // Plants pop off when the block under them goes away.
    if (y + 1 < CHUNK_HEIGHT) {
      const above = c.blocks[i + 256];
      if (BLOCKS[above] && (BLOCKS[above].plant || BLOCKS[above].floor) && !canSupportPlant(above, id)) this.setBlock(x, y + 1, z, B.AIR, 'pop');
    }
    // So do wall torches hanging from this block, once it no longer makes a solid wall.
    if (!OPAQUE[id]) {
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const n = this.getBlock(x + dx, y, z + dz), w = BLOCKS[n] && BLOCKS[n].wall;
        if (w && w[0] === -dx && w[1] === -dz) this.setBlock(x + dx, y, z + dz, B.AIR, 'pop');
      }
    }
    return true;
  }

  /** Compact edit list for saving / networking: { "cx,cz": [i, id, i, id, ...] }. */
  exportEdits() {
    const out = {};
    for (const [k, e] of this.edits) {
      if (!e.size) continue;
      const [cx, cz] = World.unkey(k);
      const arr = [];
      for (const [i, id] of e) arr.push(i, id);
      out[`${cx},${cz}`] = arr;
    }
    return out;
  }

  /** Loads edits before chunks are generated (or re-applies them to loaded chunks). */
  importEdits(obj) {
    if (!obj) return;
    for (const key of Object.keys(obj)) {
      const [cx, cz] = key.split(',').map(Number);
      const arr = obj[key];
      for (let j = 0; j + 1 < arr.length; j += 2) {
        const i = arr[j], id = arr[j + 1];
        const c = this.getChunk(cx, cz);
        if (c) this.setBlock(cx * 16 + (i & 15), i >> 8, cz * 16 + ((i >> 4) & 15), id, 'remote');
        else this._recordEdit(cx, cz, i, id);
      }
    }
  }

  neighborsReady(c) {
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      const n = this.getChunk(c.cx + dx, c.cz + dz);
      if (!n || !n.generated) return false;
    }
    return true;
  }

  disposeMeshes(c) {
    if (!c.meshes) return;
    for (const m of c.meshes) { this.group.remove(m); m.geometry.dispose(); }
    c.meshes = null;
  }

  buildChunk(c) {
    const data = this.mesher.build(c);
    this.disposeMeshes(c);
    const meshes = [];
    const add = (geo, mat, cast, order) => {
      if (!geo) return;
      const m = new THREE.Mesh(geo, mat);
      m.position.set(c.cx * 16, 0, c.cz * 16);
      m.castShadow = cast;
      m.receiveShadow = true;
      m.renderOrder = order;
      m.matrixAutoUpdate = false;
      m.updateMatrix();
      this.group.add(m);
      meshes.push(m);
    };
    add(data.opaque, this.materials.opaque, true, 0);
    add(data.glass, this.materials.glass, false, 1);
    add(data.water, this.materials.water, false, 2);
    c.meshes = meshes;
    c.dirty = false;
  }

  /** Streams chunk generation and meshing around the player within a time budget. */
  update(px, pz, genBudgetMs = 5, meshBudgetMs = 6) {
    const pcx = Math.floor(px / 16), pcz = Math.floor(pz / 16);
    const rd = this.renderDistance;
    const genR2 = (rd + 1.5) * (rd + 1.5);
    const meshR2 = (rd + 0.5) * (rd + 0.5);
    let t0 = performance.now();
    for (const o of OFFSETS) {
      if (o.d2 > genR2) break;
      if (!this.getChunk(pcx + o.x, pcz + o.z)) {
        this.createChunk(pcx + o.x, pcz + o.z);
        if (performance.now() - t0 > genBudgetMs) break;
      }
    }
    t0 = performance.now();
    let pending = 0, meshed = 0;
    for (const o of OFFSETS) {
      if (o.d2 > meshR2) break;
      const c = this.getChunk(pcx + o.x, pcz + o.z);
      if (!c || (c.dirty && !this.neighborsReady(c))) { pending++; continue; }
      if (!c.dirty) { meshed++; continue; }
      if (performance.now() - t0 > meshBudgetMs) { pending++; continue; }
      this.buildChunk(c);
      meshed++;
    }
    if (++this.frame % 30 === 0) this.unloadFar(pcx, pcz);
    this.stats.pending = pending;
    this.stats.meshed = meshed;
    this.stats.chunks = this.chunks.size;
  }

  readyCount(px, pz, radius) {
    const pcx = Math.floor(px / 16), pcz = Math.floor(pz / 16);
    const r2 = (radius + 0.5) * (radius + 0.5);
    let total = 0, ready = 0;
    for (const o of OFFSETS) {
      if (o.d2 > r2) break;
      total++;
      const c = this.getChunk(pcx + o.x, pcz + o.z);
      if (c && !c.dirty) ready++;
    }
    return { total, ready };
  }

  unloadFar(pcx, pcz) {
    const rd = this.renderDistance;
    const meshKeep = (rd + 2) * (rd + 2);
    const dataKeep = (rd + 5) * (rd + 5);
    for (const [k, c] of this.chunks) {
      const dx = c.cx - pcx, dz = c.cz - pcz, d2 = dx * dx + dz * dz;
      if (d2 > meshKeep && c.meshes) { this.disposeMeshes(c); c.dirty = true; }
      if (d2 > dataKeep) {
        this.chunks.delete(k); // edits live in this.edits
        const b = this.lightBuckets.get(k);
        if (b) { for (const t of b) this.torches.delete(`${t.x},${t.y},${t.z}`); this.lightBuckets.delete(k); }
      }
    }
  }

  dispose() {
    for (const c of this.chunks.values()) this.disposeMeshes(c);
    this.chunks.clear();
  }
}
