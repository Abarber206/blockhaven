// Resource pack editor: a full-screen pixel editor for every texture in the game. Library on the
// left (search, shelves, edited markers), the canvas with painting tools in the middle, and on
// the right colours, whole-texture adjustments and live previews: the block or item in 3D, the
// texture tiled across a wall (to spot repeating patterns), and a little patch of world where it
// sits beside neighbouring blocks. Every change saves to the pack straight away and, if the pack
// is in use, shows in the game too.
import * as THREE from 'three';
import { CATEGORIES, toB64, fromB64 } from './packs.js';
import { BLOCKS, B, RENDER } from './world.js';
import { spriteGeometry } from './textures.js';

export const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const hex2 = (n) => n.toString(16).padStart(2, '0');
export const toHex = ([r, g, b]) => `#${hex2(r)}${hex2(g)}${hex2(b)}`;
export const fromHex = (h) => { const m = /^#?([0-9a-f]{6})$/i.exec(h.trim()); if (!m) return null; const n = parseInt(m[1], 16); return [n >> 16, (n >> 8) & 255, n & 255]; };

export function rgb2hsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2;
  if (mx === mn) return [0, 0, l];
  const d = mx - mn, s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
  const h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, s, l];
}
export function hsl2rgb(h, s, l) {
  if (s === 0) { const v = Math.round(l * 255); return [v, v, v]; }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  const f = (t) => { t = (t + 1) % 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; };
  return [Math.round(f(h + 1 / 3) * 255), Math.round(f(h) * 255), Math.round(f(h - 1 / 3) * 255)];
}

export const ICONS = {
  pencil: '<path d="M4 20l1-4L16 5l3 3L8 19z"/><path d="M14 7l3 3"/>',
  eraser: '<path d="M8 20h12"/><path d="M5 15l9-9 5 5-8 8H8z"/><path d="M10 10l5 5"/>',
  fill: '<path d="M5 11l7-7 7 7-7 7z"/><path d="M19 15c1 1.6 1.6 2.6 1.6 3.4a1.6 1.6 0 01-3.2 0c0-.8.6-1.8 1.6-3.4z"/>',
  picker: '<path d="M14 4l6 6"/><path d="M17 7L7 17l-3 3 0-3L14 7"/>',
  line: '<path d="M5 19L19 5"/>',
  rect: '<rect x="5" y="6" width="14" height="12" rx="1"/>',
  shade: '<circle cx="12" cy="12" r="7"/><path d="M12 5v14a7 7 0 000-14z" fill="currentColor"/>',
  vary: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5L18 18M6 18l2.5-2.5M15.5 8.5L18 6"/>',
  mirror: '<path d="M12 3v18" stroke-dasharray="2 2"/><path d="M9 7l-5 5 5 5zM15 7l5 5-5 5z"/>',
  grid: '<path d="M4 4h16v16H4zM4 9.3h16M4 14.6h16M9.3 4v16M14.6 4v16"/>',
  undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 010 12h-3"/>',
  redo: '<path d="M15 14l5-5-5-5"/><path d="M20 9H10a6 6 0 000 12h3"/>',
};
export const svg = (name) => `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;

export const TOOLS = [
  ['pencil', 'Pencil', 'B', 'Left click paints, right click erases'],
  ['eraser', 'Eraser', 'E', 'Makes pixels transparent'],
  ['fill', 'Fill', 'G', 'Fills an area of one colour · Shift: every pixel of that colour'],
  ['picker', 'Colour picker', 'I', 'Takes a colour from the texture (or hold Alt with any tool)'],
  ['line', 'Line', 'L', 'Drag to draw a straight line'],
  ['rect', 'Rectangle', 'R', 'Drag for an outline · Shift: filled'],
  ['shade', 'Shade', 'D', 'Left click darkens, right click lightens, keeping the colour'],
  ['vary', 'Vary', 'V', 'Nudges pixels lighter or darker at random, for a natural, less repetitive look'],
];

export const PALETTE = [
  [24, 24, 28], [72, 72, 78], [128, 128, 134], [190, 190, 196], [244, 244, 244],
  [92, 58, 34], [140, 96, 58], [196, 152, 98], [222, 204, 150], [112, 76, 50],
  [58, 110, 40], [96, 160, 72], [150, 200, 90], [44, 90, 120], [70, 130, 210],
  [150, 200, 240], [170, 40, 40], [226, 90, 60], [240, 170, 50], [250, 224, 90],
  [120, 60, 160], [230, 130, 180], [40, 150, 140], [110, 220, 210], [255, 255, 255],
];

export class PackEditor {
  constructor(packs, { audio } = {}) {
    this.packs = packs;
    this.audio = audio;
    this.root = null;
  }

  get isOpen() { return !!this.root; }

  // ================================================================ open / close
  open(packId, onClose) {
    const pack = this.packs.get(packId);
    if (!pack) return;
    this.pack = pack;
    this.onClose = onClose;
    this.cat = 'Blocks'; this.query = ''; this.onlyEdited = false;
    this.tool = 'pencil'; this.color = [96, 160, 72, 255]; this.size = 1; this.mirror = false; this.grid = true;
    this.history = new Map(); this.recent = []; this.clip = null;
    this.mode = '3d'; this.tileCount = 4; this.neighbor = null; this.tileMix = true;
    this.thumbs = new Map(); this.faceTex = new Map();
    this.hover = null; this.drag = null;
    this.build();
    this.select(this.packs.byId.has('tile.grass_top') ? 'tile.grass_top' : this.packs.entries[0].id);
    this.keyHandler = (e) => this.onKey(e);
    window.addEventListener('keydown', this.keyHandler, true);
    this.resizeHandler = () => this.layoutCanvas();
    window.addEventListener('resize', this.resizeHandler);
    const tick = () => { if (!this.root) return; this.tickPreview(); this.raf = requestAnimationFrame(tick); };
    this.raf = requestAnimationFrame(tick);
  }

  close() {
    if (!this.root) return;
    this.commitAdjust();
    this.flushSave();
    cancelAnimationFrame(this.raf);
    window.removeEventListener('keydown', this.keyHandler, true);
    window.removeEventListener('resize', this.resizeHandler);
    this.renderer?.dispose();
    this.renderer = null;
    for (const t of this.faceTex.values()) t.dispose();
    this.root.remove();
    this.root = null;
    this.onClose?.();
  }

  // ================================================================ layout
  build() {
    const r = this.root = el('div', 'pe');
    // --- top bar
    const top = el('div', 'pe-top');
    const done = el('button', 'primary', 'Done');
    done.onclick = () => { this.audio?.click?.(); this.close(); };
    const name = el('input', 'pe-name'); name.value = this.pack.name; name.maxLength = 40; name.placeholder = 'Pack name';
    name.oninput = () => { this.pack.name = name.value.trim() || 'My Pack'; this.scheduleSave(); };
    const desc = el('input', 'pe-desc'); desc.value = this.pack.desc || ''; desc.maxLength = 120; desc.placeholder = 'Description (optional)';
    desc.oninput = () => { this.pack.desc = desc.value; this.scheduleSave(); };
    this.statusEl = el('span', 'pe-status', 'All changes saved');
    const use = el('label', 'pe-use');
    const useBox = el('input'); useBox.type = 'checkbox'; useBox.checked = this.packs.isActive(this.pack.id);
    useBox.onchange = () => {
      const ids = this.packs.activeIds().filter((x) => x !== this.pack.id);
      if (useBox.checked) ids.unshift(this.pack.id);
      this.flushSave();
      this.packs.setActive(ids);
    };
    use.append(useBox, el('span', '', 'Use in game'));
    const brand = el('div', 'pe-brand'); brand.append(el('b', '', 'Pack editor'));
    top.append(done, brand, name, desc, el('div', 'pe-spacer'), this.statusEl, use);
    r.appendChild(top);

    const body = el('div', 'pe-body');
    // --- library
    const lib = el('div', 'pe-lib');
    const search = el('input', 'pe-search'); search.placeholder = 'Search textures…';
    search.oninput = () => { this.query = search.value.trim().toLowerCase(); this.renderLibrary(); };
    this.chipsEl = el('div', 'pe-chips');
    this.listEl = el('div', 'pe-list');
    lib.append(search, this.chipsEl, this.listEl);

    // --- centre: tools, canvas, actions
    const mid = el('div', 'pe-mid');
    const tools = el('div', 'pe-tools');
    this.toolBtns = {};
    for (const [id, label, key, tip] of TOOLS) {
      const b = el('button', 'pe-tool'); b.innerHTML = svg(id); b.title = `${label} (${key}) · ${tip}`;
      b.onclick = () => this.setTool(id);
      this.toolBtns[id] = b; tools.appendChild(b);
    }
    tools.appendChild(el('div', 'pe-sep'));
    this.mirrorBtn = el('button', 'pe-tool'); this.mirrorBtn.innerHTML = svg('mirror'); this.mirrorBtn.title = 'Mirror painting left-right (M)';
    this.mirrorBtn.onclick = () => { this.mirror = !this.mirror; this.refreshTools(); };
    this.gridBtn = el('button', 'pe-tool'); this.gridBtn.innerHTML = svg('grid'); this.gridBtn.title = 'Pixel grid (H)';
    this.gridBtn.onclick = () => { this.grid = !this.grid; this.refreshTools(); this.drawCanvas(); };
    tools.append(this.mirrorBtn, this.gridBtn);
    tools.appendChild(el('div', 'pe-sep'));
    this.sizeBtns = [1, 2, 3].map((n) => {
      const b = el('button', 'pe-tool pe-size', `${n}px`); b.title = `Brush size ${n} ([ and ] change it)`;
      b.onclick = () => { this.size = n; this.refreshTools(); };
      tools.appendChild(b); return b;
    });

    const stage = el('div', 'pe-stage');
    const head = el('div', 'pe-head');
    this.titleEl = el('div', 'pe-title');
    this.subEl = el('div', 'pe-sub');
    const tt = el('div'); tt.append(this.titleEl, this.subEl);
    this.editedEl = el('span', 'pe-badge', 'Edited');
    head.append(tt, this.editedEl);
    this.canvasWrap = el('div', 'pe-canvas');
    this.cv = el('canvas');
    this.canvasWrap.appendChild(this.cv);
    this.infoEl = el('div', 'pe-info', '');
    const acts = el('div', 'pe-actions');
    const act = (label, title, fn, cls = '') => { const b = el('button', `pe-act ${cls}`); b.innerHTML = label; b.title = title; b.onclick = () => { this.audio?.click?.(); fn(); }; acts.appendChild(b); return b; };
    act(svg('undo'), 'Undo (Ctrl+Z)', () => this.undo());
    act(svg('redo'), 'Redo (Ctrl+Y)', () => this.redo());
    acts.appendChild(el('div', 'pe-sep v'));
    act('⇋', 'Flip left-right', () => this.transform('flipH'));
    act('⇵', 'Flip upside down', () => this.transform('flipV'));
    act('⟳', 'Rotate 90°', () => this.transform('rot'));
    act('←', 'Shift one pixel left, wrapping around (check the seams)', () => this.transform('left'));
    act('→', 'Shift one pixel right, wrapping around', () => this.transform('right'));
    act('↑', 'Shift one pixel up, wrapping around', () => this.transform('up'));
    act('↓', 'Shift one pixel down, wrapping around', () => this.transform('down'));
    acts.appendChild(el('div', 'pe-sep v'));
    act('Copy', 'Copy this texture (Ctrl+C)', () => this.copy(), 'txt');
    act('Paste', 'Paste a copied texture (Ctrl+V)', () => this.paste(), 'txt');
    act('Import', 'Load a PNG image into this texture', () => this.importPng(), 'txt');
    act('Export', 'Save this texture as a PNG image', () => this.exportPng(), 'txt');
    act('Clear', 'Make every pixel transparent', () => this.transform('clear'), 'txt');
    act('Reset', 'Back to the original texture', () => this.transform('reset'), 'txt warn');
    stage.append(head, this.canvasWrap, this.infoEl, acts);
    mid.append(tools, stage);

    // --- right side: colour, adjust, preview
    const side = el('div', 'pe-side');
    side.appendChild(this.buildColorPanel());
    side.appendChild(this.buildAdjustPanel());
    side.appendChild(this.buildPreviewPanel());

    body.append(lib, mid, side);
    r.appendChild(body);
    document.body.appendChild(r);

    // canvas input
    this.cv.addEventListener('pointerdown', (e) => this.onDown(e));
    this.cv.addEventListener('pointermove', (e) => this.onMove(e));
    this.cv.addEventListener('pointerup', (e) => this.onUp(e));
    this.cv.addEventListener('pointercancel', (e) => this.onUp(e));
    this.cv.addEventListener('pointerleave', () => { this.hover = null; this.infoEl.textContent = ''; this.drawCanvas(); });
    this.cv.addEventListener('contextmenu', (e) => e.preventDefault());

    this.renderChips();
    this.refreshTools();
    requestAnimationFrame(() => this.layoutCanvas());
  }

  buildColorPanel() {
    const box = el('div', 'pe-card');
    box.appendChild(el('h4', '', 'Colour'));
    const row = el('div', 'pe-colorrow');
    this.swatch = el('label', 'pe-swatch');
    this.colorInput = el('input'); this.colorInput.type = 'color';
    this.colorInput.oninput = () => { const c = fromHex(this.colorInput.value); if (c) this.setColor([...c, this.color[3] || 255]); };
    this.swatch.appendChild(this.colorInput);
    const right = el('div', 'pe-colorfields');
    this.hexInput = el('input', 'pe-hex'); this.hexInput.maxLength = 7; this.hexInput.spellcheck = false;
    this.hexInput.onchange = () => { const c = fromHex(this.hexInput.value); if (c) this.setColor([...c, this.color[3] || 255]); else this.setColor(this.color); };
    const al = el('label', 'pe-slider');
    al.appendChild(el('span', '', 'Opacity'));
    this.alphaInput = el('input'); this.alphaInput.type = 'range'; this.alphaInput.min = 0; this.alphaInput.max = 255;
    this.alphaInput.oninput = () => this.setColor([this.color[0], this.color[1], this.color[2], Number(this.alphaInput.value)]);
    al.appendChild(this.alphaInput);
    right.append(this.hexInput, al);
    row.append(this.swatch, right);
    box.appendChild(row);
    box.appendChild(el('div', 'pe-label', 'In this texture'));
    this.texPalEl = el('div', 'pe-pal');
    box.appendChild(this.texPalEl);
    box.appendChild(el('div', 'pe-label', 'Recent'));
    this.recentEl = el('div', 'pe-pal');
    box.appendChild(this.recentEl);
    box.appendChild(el('div', 'pe-label', 'Palette'));
    const pal = el('div', 'pe-pal');
    for (const c of PALETTE) pal.appendChild(this.chip([...c, 255]));
    box.appendChild(pal);
    this.setColor(this.color);
    return box;
  }

  chip(c) {
    const b = el('button', 'pe-chip');
    b.style.background = c[3] === 0 ? '' : `rgba(${c[0]},${c[1]},${c[2]},${c[3] / 255})`;
    if (c[3] === 0) b.classList.add('clear');
    b.title = c[3] === 0 ? 'Transparent' : toHex(c);
    b.onclick = () => this.setColor([...c]);
    return b;
  }

  buildAdjustPanel() {
    const box = el('div', 'pe-card');
    const h = el('h4', '', 'Adjust whole texture');
    box.appendChild(h);
    this.adj = { hue: 0, sat: 0, bri: 0, con: 0 };
    this.adjInputs = {};
    for (const [k, label, min, max] of [['hue', 'Hue', -180, 180], ['sat', 'Saturation', -100, 100], ['bri', 'Brightness', -100, 100], ['con', 'Contrast', -100, 100]]) {
      const l = el('label', 'pe-slider');
      l.appendChild(el('span', '', label));
      const i = el('input'); i.type = 'range'; i.min = min; i.max = max; i.value = 0;
      i.oninput = () => { this.adj[k] = Number(i.value); this.previewAdjust(); };
      l.appendChild(i);
      this.adjInputs[k] = i;
      box.appendChild(l);
    }
    const row = el('div', 'pe-btnrow');
    const apply = el('button', 'primary', 'Apply'); apply.onclick = () => { this.audio?.click?.(); this.commitAdjust(); };
    const cancel = el('button', '', 'Cancel'); cancel.onclick = () => { this.audio?.click?.(); this.cancelAdjust(); };
    row.append(apply, cancel);
    box.appendChild(row);
    const vrow = el('div', 'pe-btnrow');
    const vary = el('button', '', 'Add natural variation');
    vary.title = 'Nudges every pixel a little lighter or darker at random so big areas look less flat and repetitive';
    vary.onclick = () => { this.audio?.click?.(); this.transform('vary'); };
    vrow.appendChild(vary);
    box.appendChild(vrow);
    return box;
  }

  buildPreviewPanel() {
    const box = el('div', 'pe-card pe-preview');
    box.appendChild(el('h4', '', 'Preview'));
    const tabs = el('div', 'pe-tabs');
    this.modeBtns = {};
    for (const [id, label] of [['3d', '3D'], ['tiled', 'Tiled'], ['world', 'In the world']]) {
      const b = el('button', '', label);
      b.onclick = () => { this.mode = id; this.audio?.click?.(); this.refreshPreview(true); };
      this.modeBtns[id] = b; tabs.appendChild(b);
    }
    box.appendChild(tabs);
    this.prevWrap = el('div', 'pe-prevwrap');
    this.glCanvas = el('canvas', 'pe-gl');
    this.tileCanvas = el('canvas', 'pe-tilecv');
    this.prevNote = el('div', 'pe-prevnote');
    this.prevWrap.append(this.glCanvas, this.tileCanvas, this.prevNote);
    box.appendChild(this.prevWrap);
    // options under the preview
    this.prevOpts = el('div', 'pe-prevopts');
    const nl = el('label', 'pe-field');
    nl.appendChild(el('span', '', 'Next to'));
    this.neighborSel = el('select');
    const blocks = BLOCKS.filter((b) => b && b.id !== B.AIR && [RENDER.OPAQUE, RENDER.CUTOUT, RENDER.GLASS].includes(b.render)).sort((a, b) => a.name.localeCompare(b.name));
    this.neighborSel.appendChild(new Option('Nothing (just this)', '-1'));
    for (const b of blocks) this.neighborSel.appendChild(new Option(b.name, String(b.id)));
    this.neighborSel.onchange = () => { this.neighbor = Number(this.neighborSel.value); this.refreshPreview(true); };
    nl.appendChild(this.neighborSel);
    const cl = el('label', 'pe-field');
    cl.appendChild(el('span', '', 'Repeat'));
    this.countSel = el('select');
    for (const n of [2, 3, 4, 6, 8]) this.countSel.appendChild(new Option(`${n} × ${n}`, String(n)));
    this.countSel.value = String(this.tileCount);
    this.countSel.onchange = () => { this.tileCount = Number(this.countSel.value); this.drawTiled(); };
    cl.appendChild(this.countSel);
    this.prevOpts.append(nl, cl);
    this.countField = cl;
    box.appendChild(this.prevOpts);
    // orbit the 3D views by dragging
    let dragging = null;
    this.glCanvas.addEventListener('pointerdown', (e) => { dragging = { x: e.clientX, y: e.clientY }; this.glCanvas.setPointerCapture(e.pointerId); this.autoSpin = false; });
    this.glCanvas.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      this.orbit.yaw -= (e.clientX - dragging.x) * 0.012;
      this.orbit.pitch = clamp(this.orbit.pitch + (e.clientY - dragging.y) * 0.008, -0.2, 1.3);
      dragging = { x: e.clientX, y: e.clientY };
    });
    this.glCanvas.addEventListener('pointerup', () => { dragging = null; });
    this.glCanvas.addEventListener('wheel', (e) => { e.preventDefault(); this.orbit.dist = clamp(this.orbit.dist * (e.deltaY > 0 ? 1.1 : 0.9), 1.6, 22); }, { passive: false });
    this.glCanvas.addEventListener('dblclick', () => { this.autoSpin = true; });
    return box;
  }

  // ================================================================ library
  renderChips() {
    this.chipsEl.replaceChildren();
    for (const c of CATEGORIES) {
      const b = el('button', this.cat === c && !this.onlyEdited ? 'on' : '', c);
      b.onclick = () => { this.cat = c; this.onlyEdited = false; this.renderChips(); this.renderLibrary(); };
      this.chipsEl.appendChild(b);
    }
    const ed = el('button', `edited${this.onlyEdited ? ' on' : ''}`, `Edited (${Object.keys(this.pack.tex).length})`);
    ed.onclick = () => { this.onlyEdited = !this.onlyEdited; this.renderChips(); this.renderLibrary(); };
    this.chipsEl.appendChild(ed);
    this.editedChip = ed;
  }

  renderLibrary() {
    const q = this.query;
    const list = this.packs.entries.filter((e) => {
      if (q) return e.name.toLowerCase().includes(q) || e.group.toLowerCase().includes(q) || e.cat.toLowerCase().includes(q);
      if (this.onlyEdited) return !!this.pack.tex[e.id];
      return e.cat === this.cat;
    });
    this.listEl.replaceChildren();
    let group = null, grid = null;
    for (const e of list) {
      const g = q || this.onlyEdited ? e.cat : e.group;
      if (!grid || g !== group) {
        group = g;
        if (g) this.listEl.appendChild(el('div', 'pe-group', g));
        grid = el('div', 'pe-grid');
        this.listEl.appendChild(grid);
      }
      const b = el('button', `pe-thumb${e.id === this.entry?.id ? ' on' : ''}`);
      b.title = e.group ? `${e.group}: ${e.name}` : e.name;
      b.appendChild(this.thumb(e));
      if (this.pack.tex[e.id]) b.appendChild(el('i', 'dot'));
      b.appendChild(el('span', '', e.name));
      b.onclick = () => { this.audio?.click?.(); this.select(e.id); };
      grid.appendChild(b);
    }
    if (!list.length) this.listEl.appendChild(el('div', 'pe-empty', this.onlyEdited ? 'Nothing edited yet. Pick a texture and start painting!' : 'No textures match.'));
  }

  thumb(e) {
    let c = this.thumbs.get(e.id);
    if (!c) {
      c = el('canvas'); c.width = e.w; c.height = e.h;
      this.thumbs.set(e.id, c);
      this.paintThumb(e);
    }
    return c;
  }
  paintThumb(e, px = null) {
    const c = this.thumbs.get(e.id);
    if (!c) return;
    c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(px || this.packPixels(e)), e.w, e.h), 0, 0);
  }

  /** The pack's version of an entry (its edit, or the original). */
  packPixels(e) {
    const b = this.pack.tex[e.id];
    return b ? fromB64(b) : new Uint8ClampedArray(e.def);
  }

  // ================================================================ selection
  select(id) {
    this.commitAdjust();
    const e = this.packs.byId.get(id);
    if (!e) return;
    this.entry = e;
    this.w = e.w; this.h = e.h;
    this.px = this.packPixels(e);
    this.work = el('canvas'); this.work.width = e.w; this.work.height = e.h;
    this.workCtx = this.work.getContext('2d');
    this.workTex?.dispose();
    this.workTex = new THREE.CanvasTexture(this.work);
    this.workTex.magFilter = this.workTex.minFilter = THREE.NearestFilter;
    this.workTex.generateMipmaps = false;
    this.workTex.colorSpace = THREE.SRGBColorSpace;
    for (const t of this.faceTex.values()) t.dispose();
    this.faceTex.clear();
    this.titleEl.textContent = e.name;
    this.subEl.textContent = `${e.group ? `${e.group} · ` : ''}${e.cat} · ${e.w}×${e.h}`;
    if (e.cat !== this.cat && !this.query && !this.onlyEdited) { this.cat = e.cat; this.renderChips(); }
    // a sensible neighbour for the "in the world" view
    const blk = e.block != null ? e.block : null;
    this.neighbor = e.sprite && e.kind === 'tile' && e.cat === 'Plants' ? B.GRASS : blk === B.STONE ? B.DIRT : blk === B.DIRT ? B.GRASS : B.STONE;
    this.neighborSel.value = String(this.neighbor);
    if (this.mode === 'world' && !this.worldOk()) this.mode = '3d';
    this.renderLibrary();
    this.updateWork();
    this.refreshPreview(true);
    this.layoutCanvas();
    this.refreshTexPalette();
  }

  hist() {
    let h = this.history.get(this.entry.id);
    if (!h) { h = { undo: [], redo: [] }; this.history.set(this.entry.id, h); }
    return h;
  }
  snapshot() {
    const h = this.hist();
    h.undo.push(new Uint8ClampedArray(this.px));
    if (h.undo.length > 120) h.undo.shift();
    h.redo.length = 0;
  }
  undo() {
    this.commitAdjust();
    const h = this.hist();
    if (!h.undo.length) return;
    h.redo.push(this.px);
    this.px = h.undo.pop();
    this.changed();
  }
  redo() {
    const h = this.hist();
    if (!h.redo.length) return;
    h.undo.push(this.px);
    this.px = h.redo.pop();
    this.changed();
  }

  /** After any edit: redraw, store in the pack and save. */
  changed(light = false) {
    this.updateWork();
    if (light) return;
    const e = this.entry;
    const same = this.px.length === e.def.length && this.px.every((v, i) => v === e.def[i]);
    const was = !!this.pack.tex[e.id];
    if (same) delete this.pack.tex[e.id]; else this.pack.tex[e.id] = toB64(this.px);
    this.paintThumb(e, this.px);
    if (was !== !same) { this.renderLibrary(); this.renderChips(); }
    this.editedEl.style.visibility = same ? 'hidden' : 'visible';
    this.refreshTexPalette();
    this.scheduleSave();
  }

  updateWork() {
    this.workCtx.putImageData(new ImageData(this.px, this.w, this.h), 0, 0);
    this.workTex.needsUpdate = true;
    this.spriteDirty = true;
    this.editedEl.style.visibility = this.pack.tex[this.entry.id] ? 'visible' : 'hidden';
    this.drawCanvas();
    this.drawTiled();
  }

  scheduleSave() {
    this.statusEl.textContent = 'Saving…';
    this.statusEl.className = 'pe-status';
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.flushSave(), 300);
  }
  flushSave() {
    if (!this.saveTimer) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    const ok = this.packs.save(this.pack);
    this.statusEl.textContent = ok ? 'All changes saved' : 'Could not save: browser storage is full';
    this.statusEl.className = `pe-status${ok ? '' : ' bad'}`;
    if (ok && this.packs.isActive(this.pack.id)) this.packs.applyAll();
  }

  // ================================================================ canvas
  layoutCanvas() {
    if (!this.root) return;
    const box = this.canvasWrap.getBoundingClientRect();
    const size = Math.max(64, Math.floor(Math.min(box.width - 8, box.height - 8)));
    const cell = Math.max(1, Math.floor(size / Math.max(this.w, this.h)));
    const W = cell * this.w, H = cell * this.h, dpr = window.devicePixelRatio || 1;
    this.cell = cell;
    this.cv.style.width = `${W}px`; this.cv.style.height = `${H}px`;
    this.cv.width = Math.round(W * dpr); this.cv.height = Math.round(H * dpr);
    this.dpr = dpr;
    this.drawCanvas();
  }

  drawCanvas() {
    if (!this.cv || !this.work) return;
    const g = this.cv.getContext('2d'), W = this.cv.width, H = this.cv.height;
    g.clearRect(0, 0, W, H);
    g.imageSmoothingEnabled = false;
    g.drawImage(this.work, 0, 0, W, H);
    const cw = W / this.w, ch = H / this.h;
    if (this.grid && cw >= 6) {
      g.strokeStyle = 'rgba(255,255,255,0.08)'; g.lineWidth = 1;
      g.beginPath();
      for (let x = 1; x < this.w; x++) { const X = Math.round(x * cw) + 0.5; g.moveTo(X, 0); g.lineTo(X, H); }
      for (let y = 1; y < this.h; y++) { const Y = Math.round(y * ch) + 0.5; g.moveTo(0, Y); g.lineTo(W, Y); }
      g.stroke();
      g.strokeStyle = 'rgba(255,255,255,0.18)';
      g.beginPath();
      const q = this.w / 2;
      g.moveTo(Math.round(q * cw) + 0.5, 0); g.lineTo(Math.round(q * cw) + 0.5, H);
      g.moveTo(0, Math.round((this.h / 2) * ch) + 0.5); g.lineTo(W, Math.round((this.h / 2) * ch) + 0.5);
      g.stroke();
    }
    if (this.hover && !this.drag) {
      const s = ['pencil', 'eraser', 'shade', 'vary'].includes(this.tool) ? this.size : 1;
      const o = Math.floor((s - 1) / 2);
      const pts = [[this.hover.x, this.hover.y]];
      if (this.mirror) pts.push([this.w - 1 - this.hover.x, this.hover.y]);
      g.lineWidth = Math.max(1, this.dpr);
      for (const [hx, hy] of pts) {
        g.strokeStyle = 'rgba(0,0,0,0.6)';
        g.strokeRect((hx - o) * cw + 1, (hy - o) * ch + 1, s * cw - 2, s * ch - 2);
        g.strokeStyle = 'rgba(255,255,255,0.9)';
        g.strokeRect((hx - o) * cw, (hy - o) * ch, s * cw, s * ch);
      }
    }
  }

  pixelAt(e) {
    const r = this.cv.getBoundingClientRect();
    const x = Math.floor(((e.clientX - r.left) / r.width) * this.w), y = Math.floor(((e.clientY - r.top) / r.height) * this.h);
    return { x: clamp(x, 0, this.w - 1), y: clamp(y, 0, this.h - 1), inside: x >= 0 && y >= 0 && x < this.w && y < this.h };
  }
  get(x, y) { const i = (y * this.w + x) * 4; return [this.px[i], this.px[i + 1], this.px[i + 2], this.px[i + 3]]; }
  put(x, y, c, target = this.px) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const i = (y * this.w + x) * 4;
    target[i] = c[0]; target[i + 1] = c[1]; target[i + 2] = c[2]; target[i + 3] = c[3];
  }

  /** Applies the brush at (x, y), with size and mirroring. */
  brush(x, y, fn) {
    const s = this.size, o = Math.floor((s - 1) / 2);
    const spots = [[x, y]];
    if (this.mirror) spots.push([this.w - 1 - x, y]);
    for (const [cx, cy] of spots) for (let dy = 0; dy < s; dy++) for (let dx = 0; dx < s; dx++) {
      const px = cx - o + dx, py = cy - o + dy;
      if (px >= 0 && py >= 0 && px < this.w && py < this.h) fn(px, py);
    }
  }

  onDown(e) {
    e.preventDefault();
    this.commitAdjust();
    this.cv.setPointerCapture(e.pointerId);
    const p = this.pixelAt(e), alt = e.button === 2;
    let tool = e.altKey ? 'picker' : this.tool;
    if (tool === 'picker') { this.pick(p.x, p.y); return; }
    this.snapshot();
    if (tool === 'fill') {
      this.fill(p.x, p.y, alt ? [0, 0, 0, 0] : this.color, e.shiftKey);
      this.useColor();
      this.changed();
      return;
    }
    this.drag = { tool, alt, start: p, last: p, base: new Uint8ClampedArray(this.px), touched: new Set(), shift: e.shiftKey };
    if (tool === 'line' || tool === 'rect') this.shapePreview(p);
    else this.strokeTo(p);
    if (!alt && (tool === 'pencil' || tool === 'line' || tool === 'rect')) this.useColor();
  }

  onMove(e) {
    const p = this.pixelAt(e);
    this.hover = p.inside ? p : null;
    if (p.inside) {
      const c = this.get(p.x, p.y);
      this.infoEl.textContent = `x ${p.x}  y ${p.y}   ${c[3] === 0 ? 'transparent' : `${toHex(c)}${c[3] < 255 ? ` · ${Math.round((c[3] / 255) * 100)}%` : ''}`}`;
    }
    if (this.drag) {
      if (this.drag.tool === 'line' || this.drag.tool === 'rect') { this.drag.shift = e.shiftKey; this.shapePreview(p); }
      else this.strokeTo(p);
    } else this.drawCanvas();
  }

  onUp(e) {
    if (!this.drag) return;
    if (e && e.type === 'pointerup') {
      const p = this.pixelAt(e);
      if (this.drag.tool === 'line' || this.drag.tool === 'rect') this.shapePreview(p); else this.strokeTo(p);
    }
    this.drag = null;
    this.changed();
  }

  strokeTo(p) {
    const d = this.drag, from = d.last;
    // walk the line from the last point so fast strokes have no gaps
    for (const [x, y] of line(from.x, from.y, p.x, p.y)) this.brush(x, y, (px, py) => this.paintPixel(px, py));
    d.last = p;
    this.changed(true);
  }

  paintPixel(x, y) {
    const d = this.drag;
    switch (d.tool) {
      case 'pencil': this.put(x, y, d.alt ? [0, 0, 0, 0] : this.color); break;
      case 'eraser': this.put(x, y, [0, 0, 0, 0]); break;
      case 'shade': case 'vary': {
        const k = y * this.w + x;
        if (d.touched.has(k)) return;
        d.touched.add(k);
        const i = k * 4, b = d.base;
        if (b[i + 3] === 0) return;
        const [h, s, l] = rgb2hsl(b[i], b[i + 1], b[i + 2]);
        const nl = d.tool === 'shade' ? clamp(l + (d.alt ? 0.07 : -0.07), 0, 1) : clamp(l + (Math.random() - 0.5) * 0.1, 0, 1);
        const c = hsl2rgb(h, s, nl);
        this.put(x, y, [c[0], c[1], c[2], b[i + 3]]);
        break;
      }
    }
  }

  shapePreview(p) {
    const d = this.drag;
    this.px.set(d.base);
    const c = d.alt ? [0, 0, 0, 0] : this.color;
    const pts = d.tool === 'line' ? line(d.start.x, d.start.y, p.x, p.y) : rectPts(d.start, p, d.shift);
    for (const [x, y] of pts) this.brush(x, y, (px, py) => this.put(px, py, c));
    this.changed(true);
  }

  fill(x, y, c, all) {
    const t = this.get(x, y), W = this.w, H = this.h;
    const same = (i) => this.px[i] === t[0] && this.px[i + 1] === t[1] && this.px[i + 2] === t[2] && this.px[i + 3] === t[3];
    if (t.every((v, i) => v === c[i])) return;
    if (all) {
      for (let i = 0; i < this.px.length; i += 4) if (same(i)) { this.px[i] = c[0]; this.px[i + 1] = c[1]; this.px[i + 2] = c[2]; this.px[i + 3] = c[3]; }
      return;
    }
    const stack = [[x, y]], seen = new Uint8Array(W * H);
    while (stack.length) {
      const [cx, cy] = stack.pop();
      if (cx < 0 || cy < 0 || cx >= W || cy >= H) continue;
      const k = cy * W + cx;
      if (seen[k] || !same(k * 4)) continue;
      seen[k] = 1;
      this.put(cx, cy, c);
      if (this.mirror) this.put(W - 1 - cx, cy, c);
      stack.push([cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1]);
    }
  }

  pick(x, y) {
    const c = this.get(x, y);
    this.setColor(c[3] === 0 ? [this.color[0], this.color[1], this.color[2], 0] : c);
    if (this.tool === 'picker') this.setTool(this.prevTool || 'pencil');
  }

  // ================================================================ colour
  setColor(c) {
    this.color = [c[0] | 0, c[1] | 0, c[2] | 0, c[3] ?? 255];
    const hex = toHex(this.color);
    this.colorInput.value = hex;
    if (document.activeElement !== this.hexInput) this.hexInput.value = hex;
    this.alphaInput.value = this.color[3];
    this.swatch.style.setProperty('--c', `rgba(${this.color[0]},${this.color[1]},${this.color[2]},${this.color[3] / 255})`);
  }
  useColor() {
    const c = this.color, key = c.join(',');
    this.recent = [c.slice(), ...this.recent.filter((r) => r.join(',') !== key)].slice(0, 12);
    this.recentEl.replaceChildren(...this.recent.map((r) => this.chip(r)));
  }
  refreshTexPalette() {
    const counts = new Map();
    for (let i = 0; i < this.px.length; i += 4) {
      if (this.px[i + 3] === 0) continue;
      const k = `${this.px[i]},${this.px[i + 1]},${this.px[i + 2]},${this.px[i + 3]}`;
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    const cols = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 24).map(([k]) => k.split(',').map(Number))
      .sort((a, b) => (a[0] * 0.3 + a[1] * 0.59 + a[2] * 0.11) - (b[0] * 0.3 + b[1] * 0.59 + b[2] * 0.11));
    this.texPalEl.replaceChildren(...cols.map((c) => this.chip(c)), this.chip([0, 0, 0, 0]));
  }

  setTool(id) {
    if (id === 'picker' && this.tool !== 'picker') this.prevTool = this.tool;
    this.tool = id;
    this.refreshTools();
  }
  refreshTools() {
    for (const [id, b] of Object.entries(this.toolBtns)) b.classList.toggle('on', id === this.tool);
    this.mirrorBtn.classList.toggle('on', this.mirror);
    this.gridBtn.classList.toggle('on', this.grid);
    this.sizeBtns.forEach((b, i) => b.classList.toggle('on', this.size === i + 1));
    this.cv.style.cursor = this.tool === 'picker' ? 'copy' : 'crosshair';
  }

  // ================================================================ whole-texture operations
  transform(kind) {
    this.commitAdjust();
    const W = this.w, H = this.h, src = this.px, out = new Uint8ClampedArray(src.length);
    const copyPx = (sx, sy, dx, dy) => { const a = (sy * W + sx) * 4, b = (dy * W + dx) * 4; out[b] = src[a]; out[b + 1] = src[a + 1]; out[b + 2] = src[a + 2]; out[b + 3] = src[a + 3]; };
    switch (kind) {
      case 'flipH': for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) copyPx(x, y, W - 1 - x, y); break;
      case 'flipV': for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) copyPx(x, y, x, H - 1 - y); break;
      case 'rot': if (W !== H) return; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) copyPx(x, y, W - 1 - y, x); break;
      case 'left': for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) copyPx(x, y, (x - 1 + W) % W, y); break;
      case 'right': for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) copyPx(x, y, (x + 1) % W, y); break;
      case 'up': for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) copyPx(x, y, x, (y - 1 + H) % H); break;
      case 'down': for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) copyPx(x, y, x, (y + 1) % H); break;
      case 'clear': break;
      case 'reset': out.set(this.entry.def); break;
      case 'vary': {
        out.set(src);
        for (let i = 0; i < out.length; i += 4) {
          if (out[i + 3] === 0) continue;
          const [h, s, l] = rgb2hsl(out[i], out[i + 1], out[i + 2]);
          const c = hsl2rgb((h + (Math.random() - 0.5) * 0.012 + 1) % 1, clamp(s + (Math.random() - 0.5) * 0.04, 0, 1), clamp(l + (Math.random() - 0.5) * 0.07, 0, 1));
          out[i] = c[0]; out[i + 1] = c[1]; out[i + 2] = c[2];
        }
        break;
      }
    }
    this.snapshot();
    this.px = out;
    this.changed();
  }

  previewAdjust() {
    if (!this.adjBase) { this.adjBase = new Uint8ClampedArray(this.px); }
    const { hue, sat, bri, con } = this.adj, b = this.adjBase, out = new Uint8ClampedArray(b);
    for (let i = 0; i < out.length; i += 4) {
      if (out[i + 3] === 0) continue;
      let [h, s, l] = rgb2hsl(out[i], out[i + 1], out[i + 2]);
      h = (h + hue / 360 + 1) % 1;
      s = clamp(s * (1 + sat / 100), 0, 1);
      l = clamp((l - 0.5) * (1 + con / 100) + 0.5 + bri / 200, 0, 1);
      const c = hsl2rgb(h, s, l);
      out[i] = c[0]; out[i + 1] = c[1]; out[i + 2] = c[2];
    }
    this.px = out;
    this.changed(true);
  }
  resetAdjSliders() {
    for (const k of Object.keys(this.adj)) { this.adj[k] = 0; this.adjInputs[k].value = 0; }
  }
  commitAdjust() {
    if (!this.adjBase) return;
    const h = this.hist();
    h.undo.push(this.adjBase);
    h.redo.length = 0;
    this.adjBase = null;
    this.resetAdjSliders();
    this.changed();
  }
  cancelAdjust() {
    if (!this.adjBase) { this.resetAdjSliders(); return; }
    this.px = this.adjBase;
    this.adjBase = null;
    this.resetAdjSliders();
    this.changed(true);
  }

  copy() { this.clip = { w: this.w, h: this.h, px: new Uint8ClampedArray(this.px) }; this.flash('Copied'); }
  paste() {
    if (!this.clip) return this.flash('Nothing copied yet');
    if (this.clip.w !== this.w || this.clip.h !== this.h) return this.flash('That texture is a different size');
    this.snapshot();
    this.px = new Uint8ClampedArray(this.clip.px);
    this.changed();
  }
  flash(msg) {
    this.infoEl.textContent = msg;
    clearTimeout(this.flashT);
    this.flashT = setTimeout(() => { if (this.infoEl.textContent === msg) this.infoEl.textContent = ''; }, 1600);
  }

  importPng() {
    const inp = el('input'); inp.type = 'file'; inp.accept = 'image/png,image/*';
    inp.onchange = () => {
      const f = inp.files[0];
      if (!f) return;
      const img = new Image();
      img.onload = () => {
        const c = el('canvas'); c.width = this.w; c.height = this.h;
        const g = c.getContext('2d'); g.imageSmoothingEnabled = false;
        g.drawImage(img, 0, 0, this.w, this.h);
        this.snapshot();
        this.px = new Uint8ClampedArray(g.getImageData(0, 0, this.w, this.h).data);
        this.changed();
        URL.revokeObjectURL(img.src);
      };
      img.onerror = () => this.flash('Could not read that image');
      img.src = URL.createObjectURL(f);
    };
    inp.click();
  }
  exportPng() {
    this.work.toBlob((blob) => {
      const a = el('a'); a.href = URL.createObjectURL(blob);
      a.download = `${this.entry.id.replace(/^\w+\./, '').replace(/[^\w-]+/g, '_')}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });
  }

  // ================================================================ keys
  onKey(e) {
    const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName) && document.activeElement.type !== 'range' && document.activeElement.type !== 'checkbox';
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); if (typing) document.activeElement.blur(); else this.close(); return; }
    if (typing) return;
    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && e.code === 'KeyZ') { e.preventDefault(); if (e.shiftKey) this.redo(); else this.undo(); return; }
    if (ctrl && e.code === 'KeyY') { e.preventDefault(); this.redo(); return; }
    if (ctrl && e.code === 'KeyC') { e.preventDefault(); this.copy(); return; }
    if (ctrl && e.code === 'KeyV') { e.preventDefault(); this.paste(); return; }
    if (ctrl) return;
    const map = { KeyB: 'pencil', KeyE: 'eraser', KeyG: 'fill', KeyI: 'picker', KeyL: 'line', KeyR: 'rect', KeyD: 'shade', KeyV: 'vary' };
    if (map[e.code]) { e.preventDefault(); this.setTool(map[e.code]); }
    else if (e.code === 'KeyM') { this.mirror = !this.mirror; this.refreshTools(); }
    else if (e.code === 'KeyH') { this.grid = !this.grid; this.refreshTools(); this.drawCanvas(); }
    else if (e.code === 'BracketLeft') { this.size = Math.max(1, this.size - 1); this.refreshTools(); }
    else if (e.code === 'BracketRight') { this.size = Math.min(3, this.size + 1); this.refreshTools(); }
  }

  // ================================================================ previews
  worldOk() { const e = this.entry; return e.kind === 'tile' && (e.block != null || e.cat === 'Plants'); }

  refreshPreview(rebuild = false) {
    const ok = this.worldOk();
    if (this.mode === 'world' && !ok) this.mode = '3d';
    for (const [id, b] of Object.entries(this.modeBtns)) { b.classList.toggle('on', id === this.mode); b.disabled = id === 'world' && !ok; }
    const gl = this.mode !== 'tiled';
    this.glCanvas.style.display = gl ? 'block' : 'none';
    this.tileCanvas.style.display = gl ? 'none' : 'block';
    this.countField.style.display = this.mode === 'tiled' ? '' : 'none';
    this.prevOpts.style.display = this.mode === '3d' ? 'none' : '';
    this.prevNote.textContent = this.mode === '3d' ? 'Drag to turn · scroll to zoom' : this.mode === 'world' ? 'Drag to look around · scroll to zoom' : '';
    if (gl && rebuild) this.buildScene();
    if (!gl) this.drawTiled();
  }

  /** A texture for one atlas tile as this pack paints it (the one being edited is live). */
  tileTexture(tile) {
    if (this.entry.kind === 'tile' && tile === this.entry.tile) return this.workTex;
    let t = this.faceTex.get(tile);
    if (!t) {
      const e = this.packs.entries.find((x) => x.kind === 'tile' && x.tile === tile);
      const c = el('canvas'); c.width = c.height = 16;
      if (e) c.getContext('2d').putImageData(new ImageData(this.packPixels(e), 16, 16), 0, 0);
      t = new THREE.CanvasTexture(c);
      t.magFilter = t.minFilter = THREE.NearestFilter; t.generateMipmaps = false; t.colorSpace = THREE.SRGBColorSpace;
      this.faceTex.set(tile, t);
    }
    return t;
  }

  blockMaterials(id) {
    const b = BLOCKS[id];
    const opts = b.render === RENDER.CUTOUT ? { alphaTest: 0.5 } : b.render === RENDER.GLASS ? { transparent: true } : {};
    const t = (tile) => new THREE.MeshLambertMaterial({ map: this.tileTexture(tile >= 0 ? tile : b.side), ...opts });
    return [t(b.side), t(b.side), t(b.top), t(b.bottom >= 0 ? b.bottom : b.side), t(b.front ?? b.side), t(b.side)];
  }

  ensureRenderer() {
    if (this.renderer) return;
    this.renderer = new THREE.WebGLRenderer({ canvas: this.glCanvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(window.devicePixelRatio || 1);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.cam = new THREE.PerspectiveCamera(35, 1, 0.05, 100);
    this.orbit = { yaw: 0.7, pitch: 0.45, dist: 3.2 };
    this.autoSpin = true;
  }

  buildScene() {
    this.ensureRenderer();
    const sc = this.scene = new THREE.Scene();
    sc.add(new THREE.HemisphereLight(0xdfeaff, 0x5a4a3a, 1.35));
    const sun = new THREE.DirectionalLight(0xfff4e0, 1.6); sun.position.set(3, 6, 2); sc.add(sun);
    const e = this.entry;
    this.sprite = null;
    if (this.mode === 'world') this.buildWorld(sc);
    else if (e.kind === 'tile' && e.block != null) {
      sc.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), this.blockMaterials(e.block)));
      Object.assign(this.orbit, { dist: 3.1, pitch: 0.5 });
    } else if (e.kind === 'tile' || e.id === 'tex.sun' || e.id === 'tex.moon') {
      const mat = new THREE.MeshLambertMaterial({ map: this.workTex, alphaTest: 0.5, vertexColors: true, side: THREE.DoubleSide });
      if (e.w === 16) { this.sprite = new THREE.Mesh(spriteGeometry(this.px), mat); this.spriteDirty = false; }
      else { mat.vertexColors = false; mat.alphaTest = 0.02; mat.transparent = true; this.sprite = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat); }
      sc.add(this.sprite);
      Object.assign(this.orbit, { dist: 2.4, pitch: 0.12 });
    } else if (e.id.startsWith('tex.cracks')) {
      sc.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), this.blockMaterials(B.STONE)));
      sc.add(new THREE.Mesh(new THREE.BoxGeometry(1.002, 1.002, 1.002), new THREE.MeshBasicMaterial({ map: this.workTex, transparent: true, depthWrite: false })));
      Object.assign(this.orbit, { dist: 3.1, pitch: 0.5 });
    } else {
      const t = e.id === 'tex.water' ? { transparent: true, opacity: 0.85 } : {};
      sc.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshLambertMaterial({ map: this.workTex, ...t })));
      Object.assign(this.orbit, { dist: 3.1, pitch: 0.5 });
    }
  }

  /** A little hillside: the block in a blob, the neighbour around it (or plants dotted on grass). */
  buildWorld(sc) {
    const e = this.entry, N = 9, half = (N - 1) / 2;
    const hash = (x, z) => { const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453; return s - Math.floor(s); };
    const height = (x, z) => (x + z > 9 ? 1 : 0) + (hash(x, z) > 0.86 ? 1 : 0);
    const plant = e.block == null;
    const main = plant ? (this.neighbor > 0 ? this.neighbor : B.GRASS) : e.block;
    const other = this.neighbor > 0 ? this.neighbor : null;
    const cube = new THREE.BoxGeometry(1, 1, 1);
    const mats = new Map();
    const matsFor = (id) => { if (!mats.has(id)) mats.set(id, this.blockMaterials(id)); return mats.get(id); };
    const crossMat = plant ? new THREE.MeshLambertMaterial({ map: this.workTex, alphaTest: 0.5, side: THREE.DoubleSide }) : null;
    const cross = plant ? new THREE.PlaneGeometry(1, 1) : null;
    for (let z = 0; z < N; z++) for (let x = 0; x < N; x++) {
      const d = Math.hypot(x - half, z - half) + (hash(x + 7, z + 3) - 0.5) * 1.6;
      const id = plant || !other || d < 2.6 ? main : other;
      const h = height(x, z);
      for (let y = 0; y <= h; y++) {
        const m = new THREE.Mesh(cube, matsFor(y < h && id === B.GRASS ? B.DIRT : id));
        m.position.set(x - half, y - 1, z - half);
        sc.add(m);
      }
      if (plant && hash(x * 3, z * 5) < 0.42) {
        for (const r of [Math.PI / 4, -Math.PI / 4]) {
          const p = new THREE.Mesh(cross, crossMat);
          p.position.set(x - half, h, z - half);
          p.rotation.y = r;
          sc.add(p);
        }
      }
    }
    Object.assign(this.orbit, { dist: 16.5, pitch: 0.6 });
  }

  tickPreview() {
    if (this.mode === 'tiled' || !this.scene) return;
    const c = this.glCanvas, w = c.clientWidth, h = c.clientHeight;
    if (!w || !h) return;
    if (c.width !== Math.round(w * this.renderer.getPixelRatio())) { this.renderer.setSize(w, h, false); this.cam.aspect = w / h; this.cam.updateProjectionMatrix(); }
    if (this.sprite && this.spriteDirty && this.entry.w === 16) {
      this.sprite.geometry.dispose();
      this.sprite.geometry = spriteGeometry(this.px);
      this.spriteDirty = false;
    }
    if (this.autoSpin) this.orbit.yaw += 0.006;
    const o = this.orbit, target = this.mode === 'world' ? new THREE.Vector3(0, 0, 0) : new THREE.Vector3(0, 0, 0);
    this.cam.position.set(Math.sin(o.yaw) * Math.cos(o.pitch) * o.dist, Math.sin(o.pitch) * o.dist, Math.cos(o.yaw) * Math.cos(o.pitch) * o.dist);
    this.cam.lookAt(target);
    this.renderer.render(this.scene, this.cam);
  }

  /** The texture repeated across a wall, optionally mixed with a neighbour in natural clumps. */
  drawTiled() {
    if (this.mode !== 'tiled' || !this.tileCanvas) return;
    const c = this.tileCanvas, dpr = window.devicePixelRatio || 1;
    const W = c.clientWidth || 260, H = c.clientHeight || 220;
    if (c.width !== Math.round(W * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
    const g = c.getContext('2d');
    g.imageSmoothingEnabled = false;
    g.fillStyle = '#101216'; g.fillRect(0, 0, c.width, c.height);
    const n = this.tileCount, cell = Math.floor(Math.min(c.width, c.height) / n);
    const ox = Math.floor((c.width - cell * n) / 2), oy = Math.floor((c.height - cell * n) / 2);
    const other = this.neighbor > 0 && BLOCKS[this.neighbor] ? this.tileTexture(BLOCKS[this.neighbor].side).image : null;
    const hash = (x, z) => { const s = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453; return s - Math.floor(s); };
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const d = Math.hypot(x - (n - 1) / 2, y - (n - 1) / 2) / (n / 2) + (hash(x, y) - 0.5) * 0.5;
      const img = other && d > 0.75 ? other : this.work;
      g.drawImage(img, 0, 0, img.width, img.height, ox + x * cell, oy + y * cell, cell, cell);
    }
  }
}

// ---------------------------------------------------------------- geometry helpers
export function line(x0, y0, x1, y1) {
  const pts = [], dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  for (;;) {
    pts.push([x0, y0]);
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x0 += sx; }
    if (e2 <= dx) { err += dx; y0 += sy; }
  }
  return pts;
}
export function rectPts(a, b, filled) {
  const x0 = Math.min(a.x, b.x), x1 = Math.max(a.x, b.x), y0 = Math.min(a.y, b.y), y1 = Math.max(a.y, b.y), pts = [];
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (filled || x === x0 || x === x1 || y === y0 || y === y1) pts.push([x, y]);
  return pts;
}
