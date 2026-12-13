// Resource packs: player-made sets of replacement textures. A pack stores only the textures it
// changes (16x16 or 32x32 RGBA pixels). Selected packs stack in order, the first one winning,
// with the built-in look underneath. This module keeps the registry of every editable texture
// (blocks and items in the atlas, animal fur and faces, water, sun, moon, cracks, hands), saves
// packs, and paints the effective textures into the game live.
import { TILE_NAMES, TILE_SIZE, ATLAS_COLS, TOOL_TIERS, TOOL_TYPES, resetItemGeometry } from './textures.js';
import { BLOCKS, RENDER } from './world.js';
import { ITEMS, clearIconCache } from './items.js';
import { mobTextureCatalog, setMobTexture } from './entities.js';

const K_PACKS = 'blockhaven.packs.v1';
const K_ACTIVE = 'blockhaven.packs.active.v1';

const read = (k, f) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : f; } catch { return f; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } };

export function toB64(px) {
  let s = '';
  for (let i = 0; i < px.length; i += 0x8000) s += String.fromCharCode.apply(null, px.subarray(i, i + 0x8000));
  return btoa(s);
}
export function fromB64(b64) {
  const s = atob(b64), px = new Uint8ClampedArray(s.length);
  for (let i = 0; i < s.length; i++) px[i] = s.charCodeAt(i);
  return px;
}

const title = (s) => s.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

// Which shelf each atlas tile sits on in the editor.
const PLANTS = new Set(['poppy', 'dandelion', 'cornflower', 'allium', 'tulip_orange', 'tulip_pink', 'oxeye_daisy', 'tall_grass', 'fern', 'dead_bush', 'mushroom_red', 'mushroom_brown', 'leaves', 'birch_leaves', 'spruce_leaves', 'glowcap', 'cattail', 'cobweb']);
const FOOD = new Set(['beef', 'porkchop', 'chicken_meat', 'venison', 'apple', 'cooked_beef', 'cooked_porkchop', 'cooked_chicken', 'cooked_venison', 'raw_fish', 'cooked_fish', 'spoiled_meat']);
const EFFECTS = new Set(['smoke', 'flame', 'bubble', 'firefly', 'snowflake', 'heart']);
const TOOLS = new Set(['stick', 'fang_blade', ...Object.keys(TOOL_TIERS).flatMap((t) => TOOL_TYPES.map((k) => `${t}_${k}`))]);
function tileCategory(name) {
  if (TOOLS.has(name)) return 'Tools';
  if (FOOD.has(name)) return 'Food';
  if (EFFECTS.has(name)) return 'Effects';
  if (PLANTS.has(name)) return 'Plants';
  if (name.startsWith('egg_') || ['coal', 'iron_ingot', 'gold_ingot', 'diamond', 'silk', 'sunstone_shard', 'fang', 'scale'].includes(name)) return 'Items';
  return 'Blocks';
}

export const CATEGORIES = ['Blocks', 'Plants', 'Items', 'Tools', 'Food', 'Mobs', 'Effects', 'Sky & World'];

export class Packs {
  /** tex: the game's textures (createTextures()); onChanged(): refresh things that cache textures. */
  constructor(tex, onChanged) {
    this.tex = tex;
    this.onChanged = onChanged;
    this.entries = [];
    this.byId = new Map();
    this.current = new Map(); // id -> pixels currently shown in game (null = default)
    this.buildRegistry();
  }

  buildRegistry() {
    const tex = this.tex, actx = tex.atlasCanvas.getContext('2d');
    const add = (e) => { this.entries.push(e); this.byId.set(e.id, e); };
    // Atlas tiles: which block or item uses each one (for previews).
    const users = new Map();
    for (const b of BLOCKS) {
      if (!b || b.id === 0) continue;
      for (const t of [b.top, b.side, b.bottom, b.front]) if (t != null && !users.has(t)) users.set(t, { block: b.id });
    }
    for (const [id, it] of Object.entries(ITEMS)) if (it.flat && !users.has(it.tile)) users.set(it.tile, { item: Number(id) });
    TILE_NAMES.forEach((name, i) => {
      const col = i % ATLAS_COLS, row = Math.floor(i / ATLAS_COLS);
      const def = new Uint8ClampedArray(actx.getImageData(col * TILE_SIZE, row * TILE_SIZE, 16, 16).data);
      const u = users.get(i) || {};
      const blk = u.block != null ? BLOCKS[u.block] : null;
      add({
        id: `tile.${name}`, name: title(name), cat: tileCategory(name), group: '', w: 16, h: 16, def, kind: 'tile', tile: i,
        block: blk && blk.render !== RENDER.CROSS && name !== 'torch' ? u.block : null,
        sprite: !blk || blk.render === RENDER.CROSS || name === 'torch',
        paint: (px) => { actx.putImageData(new ImageData(px, 16, 16), col * TILE_SIZE, row * TILE_SIZE); this.atlasDirty = true; },
      });
    });
    // Animal textures.
    for (const m of mobTextureCatalog()) {
      add({
        id: `mob.${m.key}`, name: `${m.variant} ${m.part.toLowerCase()}`, cat: 'Mobs', group: m.species, w: 16, h: 16,
        def: new Uint8ClampedArray(m.tex.userData.defaultPixels), kind: 'mob', key: m.key,
        paint: (px, isDefault) => setMobTexture(m.key, isDefault ? null : px),
      });
    }
    // Loose textures: water and sky. (Hands and arms come from each player's own skin.)
    const loose = [
      ['water', 'Water (surface)', tex.water], ['sun', 'Sun', tex.sun], ['moon', 'Moon', tex.moon],
      ...tex.cracks.map((t, i) => [`cracks_${i}`, `Breaking crack ${i + 1}`, t]),
    ];
    for (const [key, name, t] of loose) {
      const c = t.image, g = c.getContext('2d');
      add({
        id: `tex.${key}`, name, cat: 'Sky & World', group: '', w: c.width, h: c.height, kind: 'tex',
        def: new Uint8ClampedArray(g.getImageData(0, 0, c.width, c.height).data),
        paint: (px) => { g.putImageData(new ImageData(px, c.width, c.height), 0, 0); t.needsUpdate = true; },
      });
    }
  }

  // ------------------------------------------------------------ storage
  decode(b64) { return fromB64(b64); }
  list() { return read(K_PACKS, []); }
  get(id) { return this.list().find((p) => p.id === id) || null; }
  activeIds() { const all = new Set(this.list().map((p) => p.id)); return read(K_ACTIVE, []).filter((id) => all.has(id)); }
  setActive(ids) { write(K_ACTIVE, ids); this.applyAll(); }
  isActive(id) { return this.activeIds().includes(id); }

  save(pack) {
    pack.updated = Date.now();
    const all = this.list().filter((p) => p.id !== pack.id);
    all.push(pack);
    return write(K_PACKS, all);
  }
  create(name, desc = '') {
    const pack = { id: `p${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`, name: name || 'My Pack', desc, created: Date.now(), updated: Date.now(), tex: {} };
    this.save(pack);
    return pack;
  }
  duplicate(id) {
    const src = this.get(id);
    if (!src) return null;
    const copy = this.create(`${src.name} (copy)`, src.desc);
    copy.tex = { ...src.tex };
    this.save(copy);
    return copy;
  }
  remove(id) {
    write(K_PACKS, this.list().filter((p) => p.id !== id));
    write(K_ACTIVE, read(K_ACTIVE, []).filter((x) => x !== id));
    this.applyAll();
  }
  importPack(obj) {
    if (!obj || obj.format !== 'blockhaven-pack' || typeof obj.tex !== 'object') throw new Error('Not a Blockhaven resource pack');
    const pack = this.create(String(obj.name || 'Imported Pack').slice(0, 40), String(obj.desc || '').slice(0, 120));
    for (const [id, b64] of Object.entries(obj.tex)) {
      const e = this.byId.get(id);
      if (e && typeof b64 === 'string' && fromB64(b64).length === e.w * e.h * 4) pack.tex[id] = b64;
    }
    this.save(pack);
    return pack;
  }
  exportPack(id) {
    const p = this.get(id);
    return p && { format: 'blockhaven-pack', version: 1, name: p.name, desc: p.desc, tex: p.tex };
  }

  // ------------------------------------------------------------ applying
  /** The pixels the game shows for an entry right now (the top selected pack's, or the default). */
  effective(id, packs = null, active = null) {
    packs ||= new Map(this.list().map((p) => [p.id, p]));
    for (const pid of active || this.activeIds()) {
      const b = packs.get(pid)?.tex?.[id];
      if (b) return fromB64(b);
    }
    return null;
  }

  /** Paints every texture from the selected packs (and restores the rest). */
  applyAll() {
    const packs = new Map(this.list().map((p) => [p.id, p])), active = this.activeIds();
    let changed = false;
    for (const e of this.entries) {
      const px = this.effective(e.id, packs, active);
      const prev = this.current.get(e.id) || null;
      if (!px && !prev) continue;
      if (px && prev && px.length === prev.length && px.every((v, i) => v === prev[i])) continue;
      e.paint(px || e.def, !px);
      this.current.set(e.id, px);
      changed = true;
    }
    this.finish(changed);
  }

  /** Shows pixels for one entry straight away (the editor's live preview in the world). */
  applyOne(id, px) {
    const e = this.byId.get(id);
    if (!e) return;
    e.paint(px || e.def, !px);
    this.current.set(id, px);
    this.finish(true);
  }

  finish(changed) {
    if (!changed) return;
    if (this.atlasDirty) { this.tex.atlas.needsUpdate = true; this.atlasDirty = false; }
    resetItemGeometry();
    clearIconCache();
    this.onChanged?.();
  }
}
