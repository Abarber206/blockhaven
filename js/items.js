// Item registry (blocks + food + spawn eggs), inventories, block drops and crafting recipes.
import { B, BLOCKS, RENDER, FLOWERS } from './world.js';
import { TILE, TOOL_TIERS, TOOL_TYPES, makeBlockIcon, makeFlatIcon } from './textures.js';

export const MAX_STACK = 64;

export const I = Object.freeze({
  BEEF: 256, PORKCHOP: 257, CHICKEN: 258, VENISON: 259, APPLE: 260,
  EGG_COW: 261, EGG_PIG: 262, EGG_CHICKEN: 263, EGG_DEER: 264, EGG_SQUIRREL: 265, EGG_BEAR: 266, EGG_BUTTERFLY: 267,
  STICK: 268, COAL: 269, IRON_INGOT: 270, GOLD_INGOT: 271, DIAMOND: 272,
  COOKED_BEEF: 273, COOKED_PORKCHOP: 274, COOKED_CHICKEN: 275, COOKED_VENISON: 276,
  // Tools: 280 + tier * 4 + type (pickaxe, axe, shovel, sword), tiers wood, stone, iron, gold, diamond.
  TOOL_BASE: 280,
  RAW_FISH: 300, COOKED_FISH: 301, EGG_FISH: 302, EGG_BIRD: 303,
  SILK: 304, SPOILED_MEAT: 305, SUNSTONE_SHARD: 306, FANG: 307, SCALE: 308, FANG_BLADE: 309,
  EGG_SPIDER: 310, EGG_ZOMBIE: 311, EGG_DRIPFANG: 312, EGG_GILLBACK: 313,
  BUCKET: 314, WATER_BUCKET: 315,
});

/**
 * Tool tiers. speed multiplies mining speed with the right tool; harvest is the level of block it
 * can collect (stone needs 1, iron ore 2, gold and diamond ore 3); uses is its durability.
 */
export const TIERS = {
  wood: { name: 'Wooden', speed: 2, harvest: 1, uses: 60, dmg: 0 },
  stone: { name: 'Stone', speed: 4, harvest: 2, uses: 132, dmg: 1 },
  iron: { name: 'Iron', speed: 6, harvest: 3, uses: 251, dmg: 2 },
  gold: { name: 'Golden', speed: 12, harvest: 1, uses: 33, dmg: 0 },
  diamond: { name: 'Diamond', speed: 8, harvest: 4, uses: 1562, dmg: 3 },
};
const TYPE_DMG = { pickaxe: 3, axe: 5, shovel: 2.5, sword: 5 };
export const toolId = (tier, type) => I.TOOL_BASE + Object.keys(TIERS).indexOf(tier) * 4 + TOOL_TYPES.indexOf(type);

/** ITEMS[id] = { id, name, block?, food?, sat?, egg?, tile?, cat, stack } */
export const ITEMS = [];
for (const b of BLOCKS) {
  if (!b || b.id === B.AIR || b.fluid) continue;
  ITEMS[b.id] = { id: b.id, name: b.name, block: b.id, cat: b.cat, stack: MAX_STACK, flat: b.render === RENDER.CROSS, tile: b.side, hidden: b.item !== undefined };
}
const item = (id, name, tile, extra) => { ITEMS[id] = Object.assign({ id, name, tile: TILE[tile], stack: MAX_STACK, flat: true }, extra); };
item(I.BEEF, 'Raw Beef', 'beef', { food: 6, sat: 3.6, cat: 'items' });
item(I.PORKCHOP, 'Porkchop', 'porkchop', { food: 6, sat: 3.6, cat: 'items' });
item(I.CHICKEN, 'Chicken', 'chicken_meat', { food: 4, sat: 2.4, cat: 'items' });
item(I.VENISON, 'Venison', 'venison', { food: 6, sat: 4, cat: 'items' });
item(I.APPLE, 'Apple', 'apple', { food: 4, sat: 2.4, cat: 'items' });
const EGG_NAMES = ['cow', 'pig', 'chicken', 'deer', 'squirrel', 'bear', 'butterfly'];
EGG_NAMES.forEach((m, i) => item(I.EGG_COW + i, `${m[0].toUpperCase()}${m.slice(1)} Spawn Egg`, `egg_${m}`, { egg: m, cat: 'eggs' }));
item(I.EGG_FISH, 'Fish Spawn Egg', 'egg_fish', { egg: 'fish', cat: 'eggs' });
item(I.EGG_BIRD, 'Bird Spawn Egg', 'egg_bird', { egg: 'bird', cat: 'eggs' });
['spider', 'zombie', 'dripfang', 'gillback'].forEach((m, i) => item(I.EGG_SPIDER + i, `${m[0].toUpperCase()}${m.slice(1)} Spawn Egg`, `egg_${m}`, { egg: m, cat: 'eggs' }));
item(I.SILK, 'Spider Silk', 'silk', { cat: 'items' });
item(I.SPOILED_MEAT, 'Spoiled Meat', 'spoiled_meat', { food: 3, sat: 0.6, cat: 'items' });
item(I.SUNSTONE_SHARD, 'Sunstone Shard', 'sunstone_shard', { cat: 'items' });
item(I.FANG, 'Dripfang Fang', 'fang', { cat: 'items' });
item(I.SCALE, 'Gillback Scale', 'scale', { cat: 'items' });
item(I.FANG_BLADE, 'Fang Blade', 'fang_blade', { cat: 'tools', stack: 1, tool: { type: 'sword', tier: 'fang', speed: 5, harvest: 0, uses: 420, dmg: 7 } });
item(I.RAW_FISH, 'Raw Fish', 'raw_fish', { food: 2, sat: 0.4, cat: 'items' });
item(I.COOKED_FISH, 'Cooked Fish', 'cooked_fish', { food: 5, sat: 6, cat: 'items' });
// Torches are blocks, but are held and dropped as flat sprites.
ITEMS[B.TORCH].flat = true;
item(I.COOKED_BEEF, 'Steak', 'cooked_beef', { food: 8, sat: 12.8, cat: 'items' });
item(I.COOKED_PORKCHOP, 'Cooked Porkchop', 'cooked_porkchop', { food: 8, sat: 12.8, cat: 'items' });
item(I.COOKED_CHICKEN, 'Cooked Chicken', 'cooked_chicken', { food: 6, sat: 7.2, cat: 'items' });
item(I.COOKED_VENISON, 'Cooked Venison', 'cooked_venison', { food: 8, sat: 12, cat: 'items' });
item(I.STICK, 'Stick', 'stick', { cat: 'tools' });
item(I.COAL, 'Coal', 'coal', { cat: 'tools' });
item(I.IRON_INGOT, 'Iron Ingot', 'iron_ingot', { cat: 'tools' });
item(I.BUCKET, 'Bucket', 'bucket', { cat: 'tools', stack: 16, bucket: 'empty' });
item(I.WATER_BUCKET, 'Water Bucket', 'water_bucket', { cat: 'tools', stack: 1, bucket: 'water' });
item(I.GOLD_INGOT, 'Gold Ingot', 'gold_ingot', { cat: 'tools' });
item(I.DIAMOND, 'Diamond', 'diamond', { cat: 'tools' });
for (const [tier, t] of Object.entries(TIERS)) {
  for (const type of TOOL_TYPES) {
    const name = `${t.name} ${type[0].toUpperCase()}${type.slice(1)}`;
    item(toolId(tier, type), name, `${tier}_${type}`, {
      cat: 'tools', stack: 1,
      tool: { type, tier, speed: t.speed, harvest: t.harvest, uses: t.uses, dmg: Math.floor(TYPE_DMG[type] + t.dmg) },
    });
  }
}

export const itemName = (id) => ITEMS[id]?.name ?? '?';
export const isBlockItem = (id) => id > 0 && id < 256 && !!ITEMS[id]?.block;

const ICON_CACHE = new Map();
/** Forget cached icons (after a resource pack repaints textures). */
export function clearIconCache() { ICON_CACHE.clear(); }
/** Data-URL icon for an item (generated once). */
export function itemIcon(atlasCanvas, id) {
  let url = ICON_CACHE.get(id);
  if (url) return url;
  const it = ITEMS[id];
  if (!it) return '';
  const canvas = it.flat ? makeFlatIcon(atlasCanvas, it.tile, 64) : makeBlockIcon(atlasCanvas, BLOCKS[id], 64);
  url = canvas.toDataURL();
  ICON_CACHE.set(id, url);
  return url;
}

export const CREATIVE_TABS = [
  { id: 'building', name: 'Building' },
  { id: 'nature', name: 'Nature' },
  { id: 'decor', name: 'Decoration' },
  { id: 'color', name: 'Colours' },
  { id: 'tools', name: 'Tools' },
  { id: 'items', name: 'Food' },
  { id: 'eggs', name: 'Spawn Eggs' },
];
export function creativeItems(tab, query = '') {
  const q = query.trim().toLowerCase();
  return ITEMS.filter((it) => it && !it.hidden && (q ? it.name.toLowerCase().includes(q) : it.cat === tab)).map((it) => it.id);
}

// ---------------------------------------------------------------------------
// Inventory: 36 slots, 0-8 are the hotbar.
// ---------------------------------------------------------------------------
export class Inventory {
  constructor(size = 36) {
    this.slots = new Array(size).fill(null);
    this.onChange = null;
  }
  changed() { if (this.onChange) this.onChange(); }

  get(i) { return this.slots[i]; }
  set(i, stack) { this.slots[i] = stack && stack.count > 0 ? stack : null; this.changed(); }

  /** Adds items, filling existing stacks first (hotbar before backpack). Returns the leftover count. */
  add(id, count = 1, silent = false, extra = null) {
    const max = ITEMS[id]?.stack ?? MAX_STACK;
    for (let i = 0; i < this.slots.length && count > 0; i++) {
      const s = this.slots[i];
      if (s && s.id === id && s.count < max && !s.dmg && !extra?.dmg) {
        const n = Math.min(count, max - s.count);
        s.count += n; count -= n;
      }
    }
    for (let i = 0; i < this.slots.length && count > 0; i++) {
      if (!this.slots[i]) {
        const n = Math.min(count, max);
        this.slots[i] = extra?.dmg ? { id, count: n, dmg: extra.dmg } : { id, count: n }; count -= n;
      }
    }
    if (!silent) this.changed();
    return count;
  }

  count(id) {
    let n = 0;
    for (const s of this.slots) if (s && s.id === id) n += s.count;
    return n;
  }

  /** Removes `count` items of `id` from anywhere. Returns false (and removes nothing) if short. */
  take(id, count) {
    if (this.count(id) < count) return false;
    for (let i = this.slots.length - 1; i >= 0 && count > 0; i--) {
      const s = this.slots[i];
      if (s && s.id === id) {
        const n = Math.min(count, s.count);
        s.count -= n; count -= n;
        if (s.count <= 0) this.slots[i] = null;
      }
    }
    this.changed();
    return true;
  }

  /** Removes one item from a slot. */
  consume(i, n = 1) {
    const s = this.slots[i];
    if (!s) return;
    s.count -= n;
    if (s.count <= 0) this.slots[i] = null;
    this.changed();
  }

  clear() { this.slots.fill(null); this.changed(); }

  /** Empties every slot and returns the stacks (for death drops). */
  drain() {
    const out = this.slots.filter(Boolean);
    this.slots.fill(null);
    this.changed();
    return out;
  }

  /** Wears the tool in a slot by n uses; returns true if it broke. */
  wear(i, n = 1) {
    const s = this.slots[i], t = s && ITEMS[s.id]?.tool;
    if (!t) return false;
    s.dmg = (s.dmg || 0) + n;
    if (s.dmg >= t.uses) { this.slots[i] = null; this.changed(); return true; }
    this.changed();
    return false;
  }

  toJSON() { return this.slots.map((s) => (s ? (s.dmg ? [s.id, s.count, s.dmg] : [s.id, s.count]) : 0)); }
  load(arr) {
    this.slots.fill(null);
    if (Array.isArray(arr)) arr.forEach((s, i) => { if (s && ITEMS[s[0]] && i < this.slots.length) this.slots[i] = s[2] ? { id: s[0], count: s[1], dmg: s[2] } : { id: s[0], count: s[1] }; });
    this.changed();
  }
}

// ---------------------------------------------------------------------------
// Drops
// ---------------------------------------------------------------------------
/** What an old pot might hold. */
const POT_LOOT = [[I.COAL, 3, 8, 30], [I.IRON_INGOT, 1, 3, 22], [I.GOLD_INGOT, 1, 3, 12], [I.DIAMOND, 1, 1, 4], [I.SUNSTONE_SHARD, 1, 4, 16],
  [I.APPLE, 1, 3, 14], [I.COOKED_FISH, 1, 2, 8], [I.SILK, 1, 4, 12], [B.TORCH, 2, 6, 14], [I.STICK, 2, 6, 10], [I.FANG, 1, 1, 3]];
export function potLoot(rand = Math.random) {
  const out = [], rolls = 1 + Math.floor(rand() * 3), total = POT_LOOT.reduce((n, l) => n + l[3], 0);
  for (let k = 0; k < rolls; k++) {
    let r = rand() * total;
    for (const [id, a, b, w] of POT_LOOT) if ((r -= w) < 0) { out.push([id, a + Math.floor(rand() * (b - a + 1))]); break; }
  }
  return out;
}

const GLASSY = new Set([B.GLASS, B.ICE, ...Array.from({ length: 8 }, (_, i) => B.GLASS_RED + i)]);
/**
 * Which tool a block wants, and the harvest level needed for it to drop anything.
 * Blocks without `need` drop with any tool or a bare hand; the right tool just mines them faster.
 */
const TOOL_RULES = new Map();
const rule = (tool, need, ids) => { for (const id of ids) TOOL_RULES.set(id, { tool, need }); };
rule('pickaxe', 1, [B.STONE, B.COBBLESTONE, B.COAL_ORE, B.SANDSTONE, B.STONE_BRICKS, B.MOSSY_COBBLESTONE, B.BRICKS, B.FURNACE, B.CRACKED_STONE_BRICKS, B.SCALE_SHINGLES]);
rule('pickaxe', 0, [B.SUNSTONE, B.CAVE_MOSS, B.SUNSTONE_LAMP]);
rule('sword', 0, [B.COBWEB]);
rule('pickaxe', 2, [B.IRON_ORE]);
rule('pickaxe', 3, [B.GOLD_ORE, B.DIAMOND_ORE]);
rule('pickaxe', 0, [B.ICE]);
rule('axe', 0, [B.LOG, B.PLANKS, B.BIRCH_LOG, B.BIRCH_PLANKS, B.SPRUCE_LOG, B.SPRUCE_PLANKS, B.BOOKSHELF, B.CRAFTING_TABLE, B.PUMPKIN, B.MELON]);
rule('shovel', 0, [B.GRASS, B.DIRT, B.SAND, B.GRAVEL, B.CLAY, B.SNOW, B.SNOWY_GRASS]);
const SWORD_FAST = new Set([B.COBWEB, B.LEAVES, B.BIRCH_LEAVES, B.SPRUCE_LEAVES, B.PUMPKIN, B.MELON, B.HAY]);
export const toolRule = (id) => TOOL_RULES.get(id) || null;

/**
 * Mining a block with the held item: { time } in seconds (Infinity if unbreakable) and
 * { drops } true if it will yield items. Without the tool a block that needs one takes 3x longer.
 */
export function mining(blockId, heldId) {
  const h = BLOCKS[blockId]?.hardness ?? Infinity;
  if (!Number.isFinite(h)) return { time: Infinity, drops: false, right: false };
  const r = TOOL_RULES.get(blockId), t = ITEMS[heldId]?.tool;
  const right = !!(t && r && t.type === r.tool);
  const drops = !r || !r.need || (right && t.harvest >= r.need);
  let speed = right ? t.speed : 1;
  if (t?.type === 'sword' && SWORD_FAST.has(blockId)) speed = blockId === B.COBWEB ? 8 : 1.5;
  let time = h / speed;
  if (!drops) time *= 3;
  return { time, drops, right };
}

/** Items dropped when a block is broken in Survival: [[id, count], ...]. */
export function blockDrops(id, rand = Math.random) {
  if (GLASSY.has(id) || id === B.BEDROCK || BLOCKS[id]?.fluid || id === B.AIR) return [];
  switch (id) {
    case B.STONE: return [[B.COBBLESTONE, 1]];
    case B.COAL_ORE: return [[I.COAL, 1]];
    case B.DIAMOND_ORE: return [[I.DIAMOND, 1]];
    case B.GRASS: case B.SNOWY_GRASS: return [[B.DIRT, 1]];
    case B.LEAVES: return rand() < 0.06 ? [[I.APPLE, 1]] : rand() < 0.1 ? [[B.LEAVES, 1]] : [];
    case B.BIRCH_LEAVES: case B.SPRUCE_LEAVES: return rand() < 0.1 ? [[id, 1]] : [];
    case B.TALL_GRASS: case B.FERN: return rand() < 0.5 ? [[id, 1]] : [];
    case B.DEAD_BUSH: return [];
    case B.MELON: return [[B.MELON, 1]];
    case B.COBWEB: return [[I.SILK, 1 + (rand() < 0.3 ? 1 : 0)]];
    case B.SUNSTONE: return [[I.SUNSTONE_SHARD, 2 + Math.floor(rand() * 3)]];
    case B.OLD_POT: return potLoot(rand);
    case B.CAVE_MOSS: return [[B.COBBLESTONE, 1]];
    case B.WALL_TORCH_N: case B.WALL_TORCH_E: case B.WALL_TORCH_S: case B.WALL_TORCH_W: return [[B.TORCH, 1]];
    default: return [[id, 1]];
  }
}

// ---------------------------------------------------------------------------
// Crafting. Recipes are laid out on a grid: 2x2 by hand, 3x3 at a crafting table. Shaped
// recipes give a pattern (rows of characters, keyed to items or tags; mirror images count too);
// the rest are shapeless (any arrangement). Tags match any of several items.
// ---------------------------------------------------------------------------
export const TAGS = {
  planks: [B.PLANKS, B.BIRCH_PLANKS, B.SPRUCE_PLANKS],
  leaves: [B.LEAVES, B.BIRCH_LEAVES, B.SPRUCE_LEAVES],
  flower: FLOWERS,
  fuel: [I.COAL, B.LOG, B.BIRCH_LOG, B.SPRUCE_LOG, B.PLANKS, B.BIRCH_PLANKS, B.SPRUCE_PLANKS],
};
/** station: undefined (by hand), 'table' (crafting table) or 'furnace' (smelting, uses 1 fuel). */
const R = (out, n, ins, station, shape = null, key = null) => ({ out, n, in: ins, station: station === true ? 'table' : station || null, shape, key });
/** A shaped recipe: `in` (what it costs, for the recipe book) is counted from the pattern. */
const S = (out, n, shape, key, station) => {
  const counts = new Map();
  for (const row of shape) for (const ch of row) if (ch !== ' ') counts.set(key[ch], (counts.get(key[ch]) || 0) + 1);
  return R(out, n, [...counts], station, shape, key);
};
const SMELT = (out, n, ins) => R(out, n, [...ins, ['fuel', 1]], 'furnace');
const TOOL_MATS = { wood: 'planks', stone: B.COBBLESTONE, iron: I.IRON_INGOT, gold: I.GOLD_INGOT, diamond: I.DIAMOND };
/** Tool patterns: M is the head material, | the stick handle. */
const TOOL_SHAPES = { pickaxe: ['MMM', ' | ', ' | '], axe: ['MM', 'M|', ' |'], shovel: ['M', '|', '|'], sword: ['M', 'M', '|'] };
const GLASS_DYE = [[B.POPPY, B.GLASS_RED], [B.TULIP_ORANGE, B.GLASS_ORANGE], [B.DANDELION, B.GLASS_YELLOW], [B.FERN, B.GLASS_LIME],
  [B.OXEYE_DAISY, B.GLASS_LIGHT_BLUE], [B.CORNFLOWER, B.GLASS_BLUE], [B.ALLIUM, B.GLASS_PURPLE], [B.TULIP_PINK, B.GLASS_PINK]];
const WOOL_DYE = [[B.POPPY, B.WOOL_RED], [B.TULIP_ORANGE, B.WOOL_ORANGE], [B.DANDELION, B.WOOL_YELLOW], [B.FERN, B.WOOL_LIME],
  [B.CORNFLOWER, B.WOOL_BLUE], [B.ALLIUM, B.WOOL_PURPLE], [I.COAL, B.WOOL_BLACK]];

export const RECIPES = [
  R(B.PLANKS, 4, [[B.LOG, 1]]),
  R(B.BIRCH_PLANKS, 4, [[B.BIRCH_LOG, 1]]),
  R(B.SPRUCE_PLANKS, 4, [[B.SPRUCE_LOG, 1]]),
  S(I.STICK, 4, ['P', 'P'], { P: 'planks' }),
  S(B.CRAFTING_TABLE, 1, ['PP', 'PP'], { P: 'planks' }),
  ...Object.entries(TOOL_MATS).flatMap(([tier, mat]) => TOOL_TYPES.map((type) =>
    S(toolId(tier, type), 1, TOOL_SHAPES[type], { M: mat, '|': I.STICK }, 'table'))),
  S(B.FURNACE, 1, ['CCC', 'C C', 'CCC'], { C: B.COBBLESTONE }, 'table'),
  SMELT(I.IRON_INGOT, 1, [[B.IRON_ORE, 1]]),
  SMELT(I.GOLD_INGOT, 1, [[B.GOLD_ORE, 1]]),
  SMELT(B.STONE, 4, [[B.COBBLESTONE, 4]]),
  SMELT(B.GLASS, 4, [[B.SAND, 4]]),
  SMELT(B.BRICKS, 1, [[B.CLAY, 4]]),
  SMELT(I.COOKED_BEEF, 1, [[I.BEEF, 1]]),
  SMELT(I.COOKED_PORKCHOP, 1, [[I.PORKCHOP, 1]]),
  SMELT(I.COOKED_CHICKEN, 1, [[I.CHICKEN, 1]]),
  SMELT(I.COOKED_VENISON, 1, [[I.VENISON, 1]]),
  SMELT(I.COOKED_FISH, 1, [[I.RAW_FISH, 1]]),
  S(B.TORCH, 4, ['C', '|'], { C: I.COAL, '|': I.STICK }),
  S(I.BUCKET, 1, ['I I', ' I '], { I: I.IRON_INGOT }, true),
  S(B.TORCH, 6, ['S', '|'], { S: I.SUNSTONE_SHARD, '|': I.STICK }),
  S(B.SUNSTONE_LAMP, 1, ['SS', 'SS'], { S: I.SUNSTONE_SHARD }),
  S(B.SUNSTONE, 1, ['SSS', 'SSS', 'SSS'], { S: I.SUNSTONE_SHARD }, true),
  S(B.WOOL_WHITE, 1, ['SS', 'SS'], { S: I.SILK }),
  S(B.COBWEB, 1, ['S S', ' S ', 'S S'], { S: I.SILK }, true),
  S(B.SCALE_SHINGLES, 4, ['SS', 'SS'], { S: I.SCALE }),
  S(I.FANG_BLADE, 1, ['F', 'F', '|'], { F: I.FANG, '|': I.STICK }, true),
  SMELT(B.CRACKED_STONE_BRICKS, 1, [[B.STONE_BRICKS, 1]]),
  S(B.SANDSTONE, 1, ['SS', 'SS'], { S: B.SAND }, true),
  S(B.STONE_BRICKS, 4, ['SS', 'SS'], { S: B.STONE }, true),
  R(B.MOSSY_COBBLESTONE, 1, [[B.COBBLESTONE, 1], ['leaves', 1]], true),
  S(B.BOOKSHELF, 1, ['PPP', '   ', 'PPP'], { P: 'planks' }, true),
  S(B.HAY, 1, ['GGG', 'GGG', 'GGG'], { G: B.TALL_GRASS }, true),
  R(B.WOOL_WHITE, 1, [[B.HAY, 2]], true),
  R(B.SNOW, 1, [[B.ICE, 1]], true),
  ...WOOL_DYE.map(([f, w]) => R(w, 1, [[B.WOOL_WHITE, 1], [f, 1]], true)),
  ...GLASS_DYE.map(([f, g]) => S(g, 8, ['GGG', 'GFG', 'GGG'], { G: B.GLASS, F: f }, true)),
];
for (const r of RECIPES) {
  // Shapeless recipes take one item per grid square, so a 4-item shapeless recipe needs 4 squares.
  r.cells = r.shape ? r.shape.reduce((n, row) => n + [...row].filter((c) => c !== ' ').length, 0) : r.in.reduce((n, [, k]) => n + k, 0);
  r.w = r.shape ? Math.max(...r.shape.map((row) => row.length)) : 0;
  r.h = r.shape ? r.shape.length : 0;
}

/** Does item id fit ingredient key k (an item id or a tag name)? */
export const fits = (k, id) => (typeof k === 'number' ? k === id : TAGS[k].includes(id));

/** Can this recipe be laid out on a size x size grid at this station? */
export function fitsGrid(r, size, station) {
  if (r.station === 'furnace' || (r.station && r.station !== station)) return false;
  return r.shape ? r.w <= size && r.h <= size : r.cells <= size * size;
}

/**
 * The recipe a crafting grid currently makes, or null. grid is a row-major array of item ids
 * (0 for empty) of size x size.
 */
export function matchGrid(grid, size, station) {
  let x0 = size, y0 = size, x1 = -1, y1 = -1, filled = [];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const id = grid[y * size + x];
    if (!id) continue;
    filled.push(id);
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  if (!filled.length) return null;
  const w = x1 - x0 + 1, h = y1 - y0 + 1;
  for (const r of RECIPES) {
    if (!fitsGrid(r, size, station)) continue;
    if (r.shape) {
      if (r.w !== w || r.h !== h) continue;
      for (const mirror of [false, true]) {
        let ok = true;
        for (let y = 0; y < h && ok; y++) for (let x = 0; x < w && ok; x++) {
          const ch = (r.shape[y][mirror ? w - 1 - x : x]) || ' ';
          const id = grid[(y0 + y) * size + x0 + x];
          ok = ch === ' ' ? !id : !!id && fits(r.key[ch], id);
        }
        if (ok) return r;
      }
    } else {
      if (filled.length !== r.cells) continue;
      const left = r.in.map(([k, n]) => [k, n]);
      let ok = true;
      for (const id of filled) {
        const slot = left.find(([k, n]) => n > 0 && fits(k, id));
        if (!slot) { ok = false; break; }
        slot[1]--;
      }
      if (ok) return r;
    }
  }
  return null;
}

/**
 * Where to put a recipe's ingredients on an empty size x size grid: [cellIndex, ingredientKey] pairs
 * (shaped recipes keep their pattern, shapeless ones fill squares in order).
 */
export function layoutRecipe(r, size) {
  const out = [];
  if (r.shape) {
    for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) {
      const ch = r.shape[y][x] || ' ';
      if (ch !== ' ') out.push([y * size + x, r.key[ch]]);
    }
  } else {
    let c = 0;
    for (const [k, n] of r.in) for (let i = 0; i < n; i++) out.push([c++, k]);
  }
  return out;
}

function tagCount(inv, key) {
  if (typeof key === 'number') return inv.count(key);
  return TAGS[key].reduce((n, id) => n + inv.count(id), 0);
}

/** Recipes shown at a station: hand recipes everywhere except the furnace, which only smelts. */
export function stationRecipes(station) {
  return RECIPES.filter((r) => (station === 'furnace' ? r.station === 'furnace' : !r.station || r.station === station));
}

export function canCraft(inv, r, station) {
  if (r.station && r.station !== station) return false;
  return r.in.every(([k, n]) => tagCount(inv, k) >= n);
}

/** Crafts one batch. Returns true on success. */
export function craft(inv, r, station) {
  if (!canCraft(inv, r, station)) return false;
  for (const [k, n] of r.in) {
    if (typeof k === 'number') inv.take(k, n);
    else {
      let left = n;
      for (const id of TAGS[k]) {
        const take = Math.min(left, inv.count(id));
        if (take > 0) { inv.take(id, take); left -= take; }
        if (!left) break;
      }
    }
  }
  const left = inv.add(r.out, r.n);
  return { leftover: left };
}

export const ingredientName = (k) => (typeof k === 'number' ? itemName(k) : `Any ${k[0].toUpperCase()}${k.slice(1)}`);
export const ingredientIconId = (k) => (typeof k === 'number' ? k : TAGS[k][0]);
