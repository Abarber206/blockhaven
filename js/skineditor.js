// Skin editor: paint your player's skin straight onto a 3D model of yourself, or on the flat sheet
// beside it. Same tools as the resource pack editor (pencil, eraser, fill, picker, line, rectangle,
// shade, vary, mirror, brush sizes, undo), plus things only a skin needs: a body layer and an outer
// layer for hats and cloaks, left/right mirroring across the body, hiding parts to reach under the
// arms, and the model walking, running, sneaking, swinging or swimming while you paint. Skins live
// in a wardrobe; the one you wear shows on your arm and model at once and is sent to servers.
import * as THREE from 'three';
import { el, clamp, toHex, fromHex, rgb2hsl, hsl2rgb, svg, TOOLS, PALETTE, line, rectPts } from './packeditor.js';
import { Avatar } from './net.js';
import {
  SKIN_W, SKIN_H, PARTS, PART_KEYS, FACE_ORDER, FACE_LABEL, faceRect, pixelInfo, mirrorPixel,
  STARTERS, starterSkin, loadSkinCanvas, skinToDataURL, frontView, MAX_SKIN_DATA,
} from './skin.js';
import * as store from './storage.js';

const POSES = [['still', 'Still'], ['walk', 'Walk'], ['run', 'Run'], ['sneak', 'Sneak'], ['swing', 'Swing'], ['swim', 'Swim']];
const VIEWS = [['front', 'Front', 0], ['right', 'Right', Math.PI / 2], ['back', 'Back', Math.PI], ['left', 'Left', -Math.PI / 2]];
const PART_GROUPS = [['head', 'Head', ['head']], ['body', 'Body', ['body']], ['arms', 'Arms', ['armR', 'armL']], ['legs', 'Legs', ['legR', 'legL']]];
const SHEET_ONLY = new Set(['line', 'rect']);
const newId = () => `sk${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;

export class SkinEditor {
  constructor({ audio, profile, onPaint, onWear } = {}) {
    this.audio = audio;
    this.profile = profile;
    this.onPaint = onPaint;
    this.onWear = onWear;
    this.root = null;
  }

  get isOpen() { return !!this.root; }

  // ================================================================ open / close
  async open(onClose) {
    if (this.root) return;
    this.onClose = onClose;
    this.list = store.loadSkins();
    this.canvases = new Map();
    for (const e of this.list) this.canvases.set(e.id, (await loadSkinCanvas(e.data)) || starterSkin('wanderer', this.profile.color));
    if (!this.list.length) {
      // First visit: start the wardrobe with what the player wears now.
      const worn = this.profile.skin ? await loadSkinCanvas(this.profile.skin) : null;
      this.addEntry('My skin', worn || starterSkin('wanderer', this.profile.color));
    }
    this.tool = 'pencil'; this.color = [96, 160, 72, 255]; this.size = 1; this.mirror = false; this.grid = true;
    this.layer = 0; this.showOuter = true; this.hidden = new Set(); this.pose = 'still'; this.turntable = false;
    this.history = new Map(); this.recent = []; this.hover = null; this.drag = null; this.orbit = null; this.wornDirty = false;
    this.cam = { a: 0.45, p: 0.12, d: 5.2, ta: 0.45 };
    this.sheet = el('canvas'); this.sheet.width = SKIN_W; this.sheet.height = SKIN_H;
    this.view = el('canvas'); this.view.width = SKIN_W; this.view.height = SKIN_H;
    this.build();
    this.ensureRenderer();
    this.refreshParts();
    const want = this.list.find((e) => e.id === this.profile.skinId) || this.list[0];
    this.select(want.id);
    this.keyHandler = (e) => this.onKey(e);
    window.addEventListener('keydown', this.keyHandler, true);
    this.last = performance.now();
    const tick = (now) => { if (!this.root) return; this.tick(Math.min(0.05, (now - this.last) / 1000)); this.last = now; this.raf = requestAnimationFrame(tick); };
    this.raf = requestAnimationFrame(tick);
  }

  close() {
    if (!this.root) return;
    this.commitAdjust();
    this.flushSave();
    cancelAnimationFrame(this.raf);
    window.removeEventListener('keydown', this.keyHandler, true);
    this.avatar?.dispose();
    this.renderer?.dispose();
    this.renderer = null;
    this.root.remove();
    this.root = null;
    if (this.wornDirty) this.onWear?.();
    this.onClose?.();
  }

  // ================================================================ wardrobe
  addEntry(name, canvas) {
    const e = { id: newId(), name, data: skinToDataURL(canvas) };
    const c = el('canvas'); c.width = SKIN_W; c.height = SKIN_H; c.getContext('2d').drawImage(canvas, 0, 0);
    this.list.push(e);
    this.canvases.set(e.id, c);
    store.saveSkins(this.list);
    return e;
  }

  select(id) {
    this.commitAdjust();
    this.flushSave();
    this.entry = this.list.find((e) => e.id === id) || this.list[0];
    const c = this.canvases.get(this.entry.id);
    this.px = new Uint8ClampedArray(c.getContext('2d').getImageData(0, 0, SKIN_W, SKIN_H).data);
    this.nameInput.value = this.entry.name;
    this.renderWardrobe();
    this.refreshWear();
    this.changed(true);
    this.refreshTexPalette();
  }

  wear() {
    this.flushSave();
    this.profile.skinId = this.entry.id;
    this.profile.skin = this.entry.data;
    this.wornDirty = false;
    this.onWear?.();
    this.onPaint?.(this.entry.id, this.sheet);
    this.refreshWear();
    this.renderWardrobe();
    this.flash(`You're wearing ${this.entry.name}`);
  }

  refreshWear() {
    const on = this.profile.skinId === this.entry.id;
    this.wearBtn.textContent = on ? 'Wearing this skin ✓' : 'Wear this skin';
    this.wearBtn.classList.toggle('primary', !on);
    this.wearBtn.disabled = on;
  }

  duplicate() {
    this.flushSave();
    const e = this.addEntry(`${this.entry.name} copy`.slice(0, 32), this.sheet);
    this.select(e.id);
  }

  remove() {
    if (this.list.length <= 1) return this.flash('Keep at least one skin');
    if (!this.confirmDel) { this.confirmDel = true; this.delBtn.textContent = 'Sure?'; this.delBtn.classList.add('warn'); setTimeout(() => this.resetDel(), 2500); return; }
    this.resetDel();
    const id = this.entry.id;
    this.saveTimer && clearTimeout(this.saveTimer); this.saveTimer = null;
    this.list = this.list.filter((e) => e.id !== id);
    this.canvases.delete(id);
    this.history.delete(id);
    store.saveSkins(this.list);
    if (this.profile.skinId === id) { this.profile.skinId = null; this.profile.skin = null; this.wornDirty = false; this.onWear?.(); }
    this.select(this.list[0].id);
  }
  resetDel() { this.confirmDel = false; if (this.delBtn) { this.delBtn.textContent = 'Delete'; this.delBtn.classList.remove('warn'); } }

  renderWardrobe() {
    this.wardEl.replaceChildren(...this.list.map((e) => {
      const b = el('button', `pe-thumb sk-thumb${e.id === this.entry?.id ? ' on' : ''}`);
      const c = frontView(this.canvases.get(e.id), 3);
      b.append(c, el('span', '', e.name));
      if (e.id === this.profile.skinId) { const d = el('i', 'dot'); d.title = 'Wearing'; b.appendChild(d); }
      b.title = e.id === this.profile.skinId ? `${e.name} (wearing)` : e.name;
      b.onclick = () => { this.audio?.click?.(); this.select(e.id); };
      e.thumb = c;
      return b;
    }));
  }

  // ================================================================ layout
  build() {
    const r = this.root = el('div', 'pe sk');
    const top = el('div', 'pe-top');
    const done = el('button', 'primary', 'Done');
    done.onclick = () => { this.audio?.click?.(); this.close(); };
    const brand = el('div', 'pe-brand'); brand.append(el('b', '', 'Skin editor'));
    this.nameInput = el('input', 'pe-name'); this.nameInput.maxLength = 32; this.nameInput.placeholder = 'Skin name';
    this.nameInput.oninput = () => { this.entry.name = this.nameInput.value.trim() || 'My skin'; this.scheduleSave(); this.renderWardrobe(); };
    this.statusEl = el('span', 'pe-status', 'All changes saved');
    this.wearBtn = el('button', 'primary', 'Wear this skin');
    this.wearBtn.onclick = () => { this.audio?.click?.(); this.wear(); };
    top.append(done, brand, this.nameInput, el('div', 'pe-spacer'), this.statusEl, this.wearBtn);
    r.appendChild(top);

    const body = el('div', 'pe-body sk-body');

    // --- wardrobe
    const lib = el('div', 'pe-lib');
    lib.appendChild(el('div', 'pe-group', 'Your skins'));
    this.wardEl = el('div', 'pe-grid sk-grid');
    const row = el('div', 'pe-btnrow');
    const dup = el('button', '', 'Copy'); dup.title = 'Make a copy of this skin to try ideas on'; dup.onclick = () => { this.audio?.click?.(); this.duplicate(); };
    this.delBtn = el('button', '', 'Delete'); this.delBtn.title = 'Delete this skin'; this.delBtn.onclick = () => { this.audio?.click?.(); this.remove(); };
    const imp = el('button', '', 'Import'); imp.title = 'Load a 64x64 PNG skin as a new skin'; imp.onclick = () => { this.audio?.click?.(); this.importPng(); };
    row.append(dup, this.delBtn, imp);
    lib.append(this.wardEl, row);
    lib.appendChild(el('div', 'pe-group', 'Start a new skin from'));
    const starters = el('div', 'pe-grid sk-grid');
    for (const s of STARTERS) {
      const b = el('button', 'pe-thumb sk-thumb');
      b.append(frontView(starterSkin(s.id, this.profile.color), 3), el('span', '', s.name));
      b.title = `New skin: ${s.name}`;
      b.onclick = () => { this.audio?.click?.(); const e = this.addEntry(s.name, starterSkin(s.id, this.profile.color)); this.select(e.id); this.flash(`Added ${s.name} to your skins`); };
      starters.appendChild(b);
    }
    lib.appendChild(starters);
    lib.classList.add('sk-lib'); // the wardrobe column scrolls as a whole

    // --- centre: tools and the model
    const mid = el('div', 'pe-mid');
    const tools = el('div', 'pe-tools');
    this.toolBtns = {};
    for (const [id, label, key, tip] of TOOLS) {
      const b = el('button', 'pe-tool'); b.innerHTML = svg(id);
      b.title = `${label} (${key}) · ${tip}${SHEET_ONLY.has(id) ? ' · on the flat sheet' : ''}`;
      b.onclick = () => this.setTool(id);
      this.toolBtns[id] = b; tools.appendChild(b);
    }
    tools.appendChild(el('div', 'pe-sep'));
    this.mirrorBtn = el('button', 'pe-tool'); this.mirrorBtn.innerHTML = svg('mirror'); this.mirrorBtn.title = 'Mirror: paint both sides of the body at once, left arm and right arm, left leg and right leg (M)';
    this.mirrorBtn.onclick = () => { this.mirror = !this.mirror; this.refreshTools(); };
    this.gridBtn = el('button', 'pe-tool'); this.gridBtn.innerHTML = svg('grid'); this.gridBtn.title = 'Pixel grid on the sheet (H)';
    this.gridBtn.onclick = () => { this.grid = !this.grid; this.refreshTools(); this.drawSheet(); };
    tools.append(this.mirrorBtn, this.gridBtn);
    tools.appendChild(el('div', 'pe-sep'));
    this.sizeBtns = [1, 2, 3].map((n) => {
      const b = el('button', 'pe-tool pe-size', `${n}px`); b.title = `Brush size ${n} ([ and ] change it)`;
      b.onclick = () => { this.size = n; this.refreshTools(); };
      tools.appendChild(b); return b;
    });

    const stage = el('div', 'pe-stage');
    const head = el('div', 'pe-head');
    const tt = el('div');
    this.titleEl = el('div', 'pe-title', 'Paint on the model');
    this.subEl = el('div', 'pe-sub', 'Left click paints · right click erases · drag the background to turn · scroll to zoom');
    tt.append(this.titleEl, this.subEl);
    this.layerTabs = el('div', 'pe-tabs sk-layer');
    this.layerBtns = [['Body', 'Paint the body itself (X switches)'], ['Outer layer', 'Paint the outer layer: hats, hoods, cloaks, sleeves. Clear pixels show the body underneath (X switches)']].map(([label, tip], i) => {
      const b = el('button', '', label); b.title = tip;
      b.onclick = () => { this.audio?.click?.(); this.setLayer(i); };
      this.layerTabs.appendChild(b); return b;
    });
    head.append(tt, this.layerTabs);
    this.glWrap = el('div', 'pe-canvas sk-stage');
    this.glCanvas = el('canvas', 'sk-gl');
    this.glWrap.appendChild(this.glCanvas);
    const views = el('div', 'sk-views');
    for (const [, label, a] of VIEWS) {
      const b = el('button', '', label); b.title = `Look at the ${label.toLowerCase()}`;
      b.onclick = () => { this.audio?.click?.(); this.turntable = false; this.refreshPose(); this.cam.ta = a; };
      views.appendChild(b);
    }
    this.glWrap.appendChild(views);
    this.infoEl = el('div', 'pe-info', '');
    const acts = el('div', 'pe-actions');
    const act = (label, title, fn, cls = '') => { const b = el('button', `pe-act ${cls}`); b.innerHTML = label; b.title = title; b.onclick = () => { this.audio?.click?.(); fn(); }; acts.appendChild(b); return b; };
    act(svg('undo'), 'Undo (Ctrl+Z)', () => this.undo());
    act(svg('redo'), 'Redo (Ctrl+Y)', () => this.redo());
    acts.appendChild(el('div', 'pe-sep v'));
    act('Mirror body', 'Copy the right side of the body onto the left (arms, legs, head and body sides)', () => this.mirrorWhole(), 'txt');
    act('Clear outer layer', 'Make the whole outer layer clear', () => this.clearOuter(), 'txt');
    act('Export', 'Save this skin as a PNG image', () => this.exportPng(), 'txt');
    act('Reset', 'Back to how this skin was when you opened the editor', () => this.resetSkin(), 'txt warn');
    stage.append(head, this.glWrap, this.infoEl, acts);
    mid.append(tools, stage);

    // --- right: sheet, view, colour, adjust
    const side = el('div', 'pe-side');
    const sheetCard = el('div', 'pe-card');
    sheetCard.appendChild(el('h4', '', 'Skin sheet'));
    this.sheetWrap = el('div', 'sk-sheet');
    this.sheetCv = el('canvas');
    this.sheetWrap.appendChild(this.sheetCv);
    sheetCard.appendChild(this.sheetWrap);
    sheetCard.appendChild(el('div', 'pe-label', 'Top half: the body · bottom half: the outer layer. Every part unfolds as top and bottom over right side, front, left side and back.'));
    side.appendChild(sheetCard);

    const viewCard = el('div', 'pe-card');
    viewCard.appendChild(el('h4', '', 'Model'));
    this.poseTabs = el('div', 'pe-tabs sk-wrap');
    this.poseBtns = POSES.map(([id, label]) => {
      const b = el('button', '', label); b.title = `Show the model: ${label.toLowerCase()}`;
      b.onclick = () => { this.audio?.click?.(); this.pose = id; this.refreshPose(); };
      this.poseTabs.appendChild(b); return b;
    });
    viewCard.appendChild(this.poseTabs);
    const opts = el('div', 'pe-tabs sk-wrap');
    this.turnBtn = el('button', '', 'Turntable'); this.turnBtn.title = 'Slowly turn the model';
    this.turnBtn.onclick = () => { this.audio?.click?.(); this.turntable = !this.turntable; this.refreshPose(); };
    this.outerBtn = el('button', '', 'Outer layer'); this.outerBtn.title = 'Show or hide the outer layer (O)';
    this.outerBtn.onclick = () => { this.audio?.click?.(); this.showOuter = !this.showOuter; if (!this.showOuter && this.layer === 1) this.setLayer(0); this.refreshParts(); };
    opts.append(this.turnBtn, this.outerBtn);
    viewCard.appendChild(opts);
    viewCard.appendChild(el('div', 'pe-label', 'Show parts (hide some to paint under the arms or between the legs)'));
    const parts = el('div', 'pe-tabs sk-wrap');
    this.partBtns = PART_GROUPS.map(([id, label, keys]) => {
      const b = el('button', '', label);
      b.onclick = () => { this.audio?.click?.(); const on = !keys.every((k) => this.hidden.has(k)); for (const k of keys) { if (on) this.hidden.add(k); else this.hidden.delete(k); } this.refreshParts(); };
      parts.appendChild(b); return [b, keys];
    });
    viewCard.appendChild(parts);
    side.appendChild(viewCard);
    side.appendChild(this.buildColorPanel());
    side.appendChild(this.buildAdjustPanel());

    body.append(lib, mid, side);
    r.appendChild(body);
    document.body.appendChild(r);

    // input: model
    this.glCanvas.addEventListener('pointerdown', (e) => this.glDown(e));
    this.glCanvas.addEventListener('pointermove', (e) => this.glMove(e));
    this.glCanvas.addEventListener('pointerup', (e) => this.glUp(e));
    this.glCanvas.addEventListener('pointercancel', (e) => this.glUp(e));
    this.glCanvas.addEventListener('pointerleave', () => { if (!this.drag && !this.orbit) this.setHover(null); });
    this.glCanvas.addEventListener('wheel', (e) => { e.preventDefault(); this.cam.d = clamp(this.cam.d * (e.deltaY > 0 ? 1.1 : 0.9), 1.6, 9); }, { passive: false });
    this.glCanvas.addEventListener('contextmenu', (e) => e.preventDefault());
    // input: sheet
    this.sheetCv.addEventListener('pointerdown', (e) => this.sheetDown(e));
    this.sheetCv.addEventListener('pointermove', (e) => this.sheetMove(e));
    this.sheetCv.addEventListener('pointerup', (e) => this.sheetUp(e));
    this.sheetCv.addEventListener('pointercancel', (e) => this.sheetUp(e));
    this.sheetCv.addEventListener('pointerleave', () => { if (!this.drag) this.setHover(null); });
    this.sheetCv.addEventListener('contextmenu', (e) => e.preventDefault());

    this.refreshTools();
    this.refreshPose();
    this.refreshParts();
    this.setLayer(0);
    requestAnimationFrame(() => this.layoutSheet());
  }

  buildColorPanel() {
    const box = el('div', 'pe-card');
    box.appendChild(el('h4', '', 'Colour'));
    const row = el('div', 'pe-colorrow');
    this.swatch = el('label', 'pe-swatch');
    this.colorInput = el('input'); this.colorInput.type = 'color';
    this.colorInput.oninput = () => { const c = fromHex(this.colorInput.value); if (c) this.setColor([...c, 255]); };
    this.swatch.appendChild(this.colorInput);
    const right = el('div', 'pe-colorfields');
    this.hexInput = el('input', 'pe-hex'); this.hexInput.maxLength = 7; this.hexInput.spellcheck = false;
    this.hexInput.onchange = () => { const c = fromHex(this.hexInput.value); if (c) this.setColor([...c, 255]); else this.setColor(this.color); };
    right.append(this.hexInput, el('div', 'pe-label', 'Right click with the pencil erases. Alt picks a colour.'));
    row.append(this.swatch, right);
    box.appendChild(row);
    box.appendChild(el('div', 'pe-label', 'In this skin'));
    this.texPalEl = el('div', 'pe-pal');
    box.appendChild(this.texPalEl);
    box.appendChild(el('div', 'pe-label', 'Recent'));
    this.recentEl = el('div', 'pe-pal');
    box.appendChild(this.recentEl);
    box.appendChild(el('div', 'pe-label', 'Palette'));
    const pal = el('div', 'pe-pal');
    for (const c of PALETTE) pal.appendChild(this.chip([...c, 255]));
    // skin tones and hair colours
    for (const c of [[255, 220, 190], [236, 190, 160], [214, 160, 122], [190, 138, 104], [150, 100, 70], [104, 68, 46], [214, 180, 96], [168, 84, 40], [84, 56, 36], [40, 30, 24]]) pal.appendChild(this.chip([...c, 255]));
    box.appendChild(pal);
    this.setColor(this.color);
    return box;
  }

  chip(c) {
    const b = el('button', 'pe-chip');
    b.style.background = c[3] === 0 ? '' : `rgb(${c[0]},${c[1]},${c[2]})`;
    if (c[3] === 0) b.classList.add('clear');
    b.title = c[3] === 0 ? 'Clear (outer layer only)' : toHex(c);
    b.onclick = () => this.setColor([...c]);
    return b;
  }

  buildAdjustPanel() {
    const box = el('div', 'pe-card');
    box.appendChild(el('h4', '', 'Adjust colours'));
    this.adjScope = 'all';
    const scope = el('div', 'pe-tabs sk-wrap');
    this.scopeBtns = [['all', 'Whole skin'], ['layer', 'This layer'], ['part', 'Last part painted']].map(([id, label]) => {
      const b = el('button', '', label);
      b.onclick = () => { this.audio?.click?.(); this.cancelAdjust(); this.adjScope = id; this.scopeBtns.forEach(([bb, ii]) => bb.classList.toggle('on', ii === id)); };
      scope.appendChild(b); return [b, id];
    });
    this.scopeBtns[0][0].classList.add('on');
    box.appendChild(scope);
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
    return box;
  }

  setLayer(i) {
    this.layer = i;
    if (i === 1 && !this.showOuter) { this.showOuter = true; this.refreshParts(); }
    this.layerBtns.forEach((b, k) => b.classList.toggle('on', k === i));
    this.titleEl.textContent = i ? 'Painting the outer layer' : 'Painting the body';
    this.drawSheet();
  }

  refreshPose() {
    this.poseBtns.forEach((b, i) => b.classList.toggle('on', POSES[i][0] === this.pose));
    this.turnBtn.classList.toggle('on', this.turntable);
  }

  refreshParts() {
    for (const [b, keys] of this.partBtns) b.classList.toggle('on', !keys.every((k) => this.hidden.has(k)));
    this.outerBtn.classList.toggle('on', this.showOuter);
    if (this.avatar) for (const m of this.avatar.meshes) m.visible = !this.hidden.has(m.userData.part) && (m.userData.layer === 0 || this.showOuter);
  }

  // ================================================================ 3D model
  ensureRenderer() {
    this.renderer = new THREE.WebGLRenderer({ canvas: this.glCanvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(30, 1, 0.05, 50);
    this.scene.add(new THREE.HemisphereLight(0xeaf2ff, 0x5a5048, 1.6));
    const sun = new THREE.DirectionalLight(0xfff4e6, 1.5); sun.position.set(-2, 4, -3); this.scene.add(sun);
    const fill = new THREE.DirectionalLight(0xcfe0ff, 0.5); fill.position.set(3, 2, 3); this.scene.add(fill);
    // A soft shadow under the feet.
    const sc = el('canvas'); sc.width = sc.height = 64;
    const g = sc.getContext('2d'), grad = g.createRadialGradient(32, 32, 2, 32, 32, 32);
    grad.addColorStop(0, 'rgba(0,0,0,0.45)'); grad.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grad; g.fillRect(0, 0, 64, 64);
    const shadow = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 1.4), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(sc), transparent: true, depthWrite: false }));
    shadow.rotation.x = -Math.PI / 2; shadow.position.y = 0.002;
    this.scene.add(shadow);
    this.avatar = new Avatar({ id: 0, name: 'skin', color: this.profile.color }, { canvas: this.view, shadows: false });
    this.avatar.tag.visible = false;
    this.scene.add(this.avatar.root);
    this.raycaster = new THREE.Raycaster();
    this.poseClock = 0;
  }

  tick(dt) {
    // camera
    if (this.turntable) this.cam.ta += dt * 0.6;
    this.cam.a += Math.atan2(Math.sin(this.cam.ta - this.cam.a), Math.cos(this.cam.ta - this.cam.a)) * (1 - Math.exp(-dt * 10));
    const { a, p, d } = this.cam, ty = 0.98;
    this.camera.position.set(Math.sin(a) * Math.cos(p) * d, ty + Math.sin(p) * d, -Math.cos(a) * Math.cos(p) * d);
    this.camera.lookAt(0, ty, 0);
    // pose
    this.poseClock += dt;
    const P = this.pose, m = { vx: 0, vz: 0, vy: 0, sneak: P === 'sneak', swim: P === 'swim' };
    if (P === 'walk') m.vz = -4.3; else if (P === 'run') m.vz = -5.9; else if (P === 'sneak') m.vz = -1.3; else if (P === 'swim') m.vz = -2.5;
    if (P === 'swing' && this.poseClock > 0.75) { this.poseClock = 0; this.avatar.swing = 1; }
    this.avatar.pos.y = this.avatar.anim.swim * 0.45; // keep the swimmer above the floor
    this.avatar.animate(dt, m, 1);
    // size
    const w = Math.max(50, this.glWrap.clientWidth), h = Math.max(50, this.glWrap.clientHeight);
    if (w !== this.gw || h !== this.gh) {
      this.gw = w; this.gh = h;
      this.renderer.setSize(w, h, false);
      this.glCanvas.style.width = `${w}px`; this.glCanvas.style.height = `${h}px`;
      this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
      this.layoutSheet();
    }
    this.renderer.render(this.scene, this.camera);
  }

  /** The skin pixel under the pointer on the model: { x, y } or null. layer: which layer to hit (picker: the top one showing). */
  hitModel(e, layer = this.layer, topmost = false) {
    const r = this.glCanvas.getBoundingClientRect();
    this.raycaster.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), this.camera);
    const meshes = this.avatar.meshes.filter((m) => m.visible && (topmost || m.userData.layer === layer));
    for (const hit of this.raycaster.intersectObjects(meshes, false)) {
      const { part, layer: L } = hit.object.userData;
      const face = FACE_ORDER[Math.floor(hit.faceIndex / 2)];
      const [rx, ry, rw, rh] = faceRect(part, face, L);
      const x = clamp(Math.floor(hit.uv.x * SKIN_W), rx, rx + rw - 1), y = clamp(Math.floor((1 - hit.uv.y) * SKIN_H), ry, ry + rh - 1);
      if (topmost && L === 1 && this.px[(y * SKIN_W + x) * 4 + 3] === 0) continue; // see through clear outer pixels
      return { x, y };
    }
    return null;
  }

  glDown(e) {
    e.preventDefault();
    this.commitAdjust();
    this.glCanvas.setPointerCapture(e.pointerId);
    const tool = e.altKey ? 'picker' : this.tool;
    const hit = e.button !== 1 ? this.hitModel(e, this.layer, tool === 'picker') : null;
    if (!hit || SHEET_ONLY.has(tool)) {
      if (hit && SHEET_ONLY.has(tool)) this.flash('Lines and rectangles are drawn on the flat sheet');
      this.orbit = { x: e.clientX, y: e.clientY, a: this.cam.ta, p: this.cam.p };
      this.turntable = false; this.refreshPose();
      return;
    }
    this.begin(tool, e.button === 2, hit, e.shiftKey);
  }
  glMove(e) {
    if (this.orbit) {
      this.cam.ta = this.orbit.a - (e.clientX - this.orbit.x) * 0.01;
      this.cam.p = clamp(this.orbit.p + (e.clientY - this.orbit.y) * 0.008, -0.9, 1.2);
      return;
    }
    const hit = this.hitModel(e, this.layer, this.tool === 'picker');
    this.setHover(hit);
    if (this.drag && hit) this.strokeTo(hit, false);
  }
  glUp() {
    this.orbit = null;
    this.end();
  }

  // ================================================================ sheet
  layoutSheet() {
    if (!this.root) return;
    const w = Math.floor(this.sheetWrap.getBoundingClientRect().width) || 256;
    const cell = Math.max(2, Math.floor(w / SKIN_W)), dpr = window.devicePixelRatio || 1;
    this.cell = cell;
    this.sheetCv.style.width = `${cell * SKIN_W}px`; this.sheetCv.style.height = `${cell * SKIN_H}px`;
    this.sheetCv.width = Math.round(cell * SKIN_W * dpr); this.sheetCv.height = Math.round(cell * SKIN_H * dpr);
    this.drawSheet();
  }
  sheetPixel(e) {
    const r = this.sheetCv.getBoundingClientRect();
    const x = Math.floor(((e.clientX - r.left) / r.width) * SKIN_W), y = Math.floor(((e.clientY - r.top) / r.height) * SKIN_H);
    return x >= 0 && y >= 0 && x < SKIN_W && y < SKIN_H ? { x, y } : null;
  }
  sheetDown(e) {
    e.preventDefault();
    this.commitAdjust();
    const p = this.sheetPixel(e);
    if (!p || !pixelInfo(p.x, p.y)) return;
    this.sheetCv.setPointerCapture(e.pointerId);
    this.begin(e.altKey ? 'picker' : this.tool, e.button === 2, p, e.shiftKey, true);
  }
  sheetMove(e) {
    const p = this.sheetPixel(e);
    this.setHover(p && pixelInfo(p.x, p.y) ? p : null);
    if (this.drag && p) {
      if (SHEET_ONLY.has(this.drag.tool)) { this.drag.shift = e.shiftKey; this.shapePreview(p); } else this.strokeTo(p, true);
    }
  }
  sheetUp() { this.end(); }

  drawSheet() {
    if (!this.sheetCv?.width) return;
    const g = this.sheetCv.getContext('2d'), W = this.sheetCv.width, H = this.sheetCv.height, c = W / SKIN_W;
    g.clearRect(0, 0, W, H);
    g.imageSmoothingEnabled = false;
    // the layer not being painted is dimmed
    g.drawImage(this.sheet, 0, 0, W, H);
    g.fillStyle = 'rgba(10,12,16,0.55)';
    g.fillRect(0, (this.layer ? 0 : 32) * c, W, 32 * c);
    if (this.grid && c >= 4) {
      g.strokeStyle = 'rgba(255,255,255,0.06)'; g.lineWidth = 1; g.beginPath();
      for (let x = 1; x < SKIN_W; x++) { const X = Math.round(x * c) + 0.5; g.moveTo(X, 0); g.lineTo(X, H); }
      for (let y = 1; y < SKIN_H; y++) { const Y = Math.round(y * c) + 0.5; g.moveTo(0, Y); g.lineTo(W, Y); }
      g.stroke();
    }
    // part outlines
    const hi = this.hover && pixelInfo(this.hover.x, this.hover.y);
    for (const L of [0, 1]) for (const key of PART_KEYS) for (const face of FACE_ORDER) {
      const [x, y, w, h] = faceRect(key, face, L);
      const on = hi && hi.part === key && hi.face === face && hi.layer === L;
      g.strokeStyle = on ? 'rgba(255,214,90,0.95)' : 'rgba(255,255,255,0.22)';
      g.lineWidth = on ? 2 : 1;
      g.strokeRect(x * c + 0.5, y * c + 0.5, w * c - 1, h * c - 1);
    }
    // brush
    if (this.hover && !this.drag) {
      g.lineWidth = Math.max(1, window.devicePixelRatio || 1);
      for (const [hx, hy] of this.footprint(this.hover.x, this.hover.y)) {
        g.strokeStyle = 'rgba(0,0,0,0.7)'; g.strokeRect(hx * c + 1, hy * c + 1, c - 2, c - 2);
        g.strokeStyle = 'rgba(255,255,255,0.95)'; g.strokeRect(hx * c, hy * c, c, c);
      }
    }
  }

  // ================================================================ painting
  get(x, y) { const i = (y * SKIN_W + x) * 4; return [this.px[i], this.px[i + 1], this.px[i + 2], this.px[i + 3]]; }
  put(x, y, c) {
    if (x < 0 || y < 0 || x >= SKIN_W || y >= SKIN_H) return;
    // The body is always solid: clearing (eraser, right click) only works on the outer layer.
    if (y < 32 && c[3] === 0) return;
    const i = (y * SKIN_W + x) * 4;
    this.px[i] = c[0]; this.px[i + 1] = c[1]; this.px[i + 2] = c[2]; this.px[i + 3] = y < 32 ? 255 : c[3];
  }

  /** The pixels a brush stroke at (x, y) touches: a square kept inside the face, plus the mirror image. */
  footprint(x, y, tool = this.tool) {
    const info = pixelInfo(x, y);
    if (!info) return [];
    const s = ['pencil', 'eraser', 'shade', 'vary', 'line', 'rect'].includes(tool) ? this.size : 1, o = Math.floor((s - 1) / 2);
    const [rx, ry, rw, rh] = info.rect, out = [];
    for (let dy = 0; dy < s; dy++) for (let dx = 0; dx < s; dx++) {
      const px = x - o + dx, py = y - o + dy;
      if (px < rx || py < ry || px >= rx + rw || py >= ry + rh) continue;
      out.push([px, py]);
      if (this.mirror) { const m = mirrorPixel(px, py); if (m && (m[0] !== px || m[1] !== py)) out.push(m); }
    }
    return out;
  }

  begin(tool, alt, p, shift, onSheet = false) {
    if (tool === 'picker') { this.pick(p.x, p.y); return; }
    const info = pixelInfo(p.x, p.y);
    if (!info) return;
    this.lastPart = { part: info.part, layer: info.layer };
    this.snapshot();
    if (tool === 'fill') {
      this.fill(p.x, p.y, alt ? [0, 0, 0, 0] : this.color, shift);
      this.useColor();
      this.changed();
      return;
    }
    this.drag = { tool, alt, start: p, last: p, base: new Uint8ClampedArray(this.px), touched: new Set(), shift, onSheet };
    if ((tool === 'eraser' || alt) && info.layer === 0 && (tool === 'pencil' || tool === 'eraser')) this.flash('The body is always solid: erasing works on the outer layer');
    if (SHEET_ONLY.has(tool)) this.shapePreview(p);
    else this.strokeTo(p, onSheet);
    if (!alt && tool !== 'eraser' && tool !== 'shade' && tool !== 'vary') this.useColor();
  }

  strokeTo(p, onSheet) {
    const d = this.drag;
    if (!d) return;
    // On the sheet, and on the model within one face, walk the line so quick strokes have no gaps.
    const a = pixelInfo(d.last.x, d.last.y), b = pixelInfo(p.x, p.y);
    const same = a && b && a.part === b.part && a.face === b.face && a.layer === b.layer;
    const pts = onSheet || same ? line(d.last.x, d.last.y, p.x, p.y) : [[p.x, p.y]];
    for (const [x, y] of pts) for (const [px, py] of this.footprint(x, y, d.tool)) this.paintPixel(px, py);
    d.last = p;
    this.changed(true);
  }

  paintPixel(x, y) {
    const d = this.drag;
    if (!pixelInfo(x, y)) return;
    switch (d.tool) {
      case 'pencil': this.put(x, y, d.alt ? [0, 0, 0, 0] : this.color); break;
      case 'eraser': this.put(x, y, [0, 0, 0, 0]); break;
      case 'shade': case 'vary': {
        const k = y * SKIN_W + x;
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
    for (const [x, y] of pts) for (const [px, py] of this.footprint(x, y, d.tool)) this.put(px, py, c);
    this.changed(true);
  }

  end() {
    if (!this.drag) return;
    this.drag = null;
    this.changed();
  }

  /** Fill: the area of one colour within a face · Shift: every pixel of that colour on the part. */
  fill(x, y, c, all) {
    const info = pixelInfo(x, y), t = this.get(x, y);
    if (!info || t.every((v, i) => v === c[i])) return;
    const same = (px, py) => { const i = (py * SKIN_W + px) * 4; return this.px[i] === t[0] && this.px[i + 1] === t[1] && this.px[i + 2] === t[2] && this.px[i + 3] === t[3]; };
    const hits = [];
    if (all) {
      for (const face of FACE_ORDER) {
        const [rx, ry, rw, rh] = faceRect(info.part, face, info.layer);
        for (let py = ry; py < ry + rh; py++) for (let px = rx; px < rx + rw; px++) if (same(px, py)) hits.push([px, py]);
      }
    } else {
      const [rx, ry, rw, rh] = info.rect, seen = new Set(), stack = [[x, y]];
      while (stack.length) {
        const [cx, cy] = stack.pop(), k = cy * SKIN_W + cx;
        if (cx < rx || cy < ry || cx >= rx + rw || cy >= ry + rh || seen.has(k) || !same(cx, cy)) continue;
        seen.add(k); hits.push([cx, cy]);
        stack.push([cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1]);
      }
    }
    for (const [px, py] of hits) {
      this.put(px, py, c);
      if (this.mirror) { const m = mirrorPixel(px, py); if (m) this.put(m[0], m[1], c); }
    }
  }

  pick(x, y) {
    const c = this.get(x, y);
    this.setColor(c[3] === 0 ? [this.color[0], this.color[1], this.color[2], 0] : c);
    if (this.tool === 'picker') this.setTool(this.prevTool || 'pencil');
  }

  setHover(p) {
    const same = (p && this.hover && p.x === this.hover.x && p.y === this.hover.y) || (!p && !this.hover);
    if (same) return;
    this.hover = p;
    const info = p && pixelInfo(p.x, p.y);
    if (info) {
      const c = this.get(p.x, p.y);
      this.infoEl.textContent = `${PARTS[info.part].label} · ${FACE_LABEL[info.face]} · ${info.layer ? 'outer layer' : 'body'}    ${c[3] === 0 ? 'clear' : toHex(c)}`;
    } else if (!this.flashT) this.infoEl.textContent = '';
    this.drawView();
    this.drawSheet();
  }

  // ================================================================ history, saving
  hist() {
    let h = this.history.get(this.entry.id);
    if (!h) { h = { undo: [], redo: [], start: new Uint8ClampedArray(this.px) }; this.history.set(this.entry.id, h); }
    return h;
  }
  snapshot() {
    const h = this.hist();
    h.undo.push(new Uint8ClampedArray(this.px));
    if (h.undo.length > 150) h.undo.shift();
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

  /** After any edit: redraw everything; unless mid-stroke, save and refresh the thumbnail. */
  changed(light = false) {
    this.hist();
    const g = this.sheet.getContext('2d');
    g.putImageData(new ImageData(this.px, SKIN_W, SKIN_H), 0, 0);
    this.canvases.get(this.entry.id).getContext('2d').putImageData(new ImageData(this.px, SKIN_W, SKIN_H), 0, 0);
    this.drawView();
    this.drawSheet();
    this.onPaint?.(this.entry.id, this.sheet);
    if (light) return;
    if (this.entry.thumb) {
      const t = this.entry.thumb.getContext('2d'), f = frontView(this.sheet, 3);
      t.clearRect(0, 0, f.width, f.height); t.drawImage(f, 0, 0);
    }
    this.refreshTexPalette();
    this.scheduleSave();
  }

  /** The model's texture: the skin, with the brush outline lit up where it would paint. */
  drawView() {
    const g = this.view.getContext('2d');
    g.clearRect(0, 0, SKIN_W, SKIN_H);
    g.drawImage(this.sheet, 0, 0);
    if (this.hover && !this.drag && this.tool !== 'picker') {
      for (const [x, y] of this.footprint(this.hover.x, this.hover.y)) {
        const c = this.get(x, y), lum = c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11;
        g.fillStyle = lum > 150 ? 'rgba(20,24,30,0.55)' : 'rgba(255,255,255,0.6)';
        if (c[3] === 0) g.fillStyle = 'rgba(255,255,255,0.75)';
        g.fillRect(x, y, 1, 1);
      }
    }
    if (this.avatar) this.avatar.texture.needsUpdate = true;
  }

  scheduleSave() {
    this.statusEl.textContent = 'Saving…';
    this.statusEl.className = 'pe-status';
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.flushSave(), 400);
  }
  flushSave() {
    if (!this.saveTimer) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    const data = skinToDataURL(this.sheet);
    let ok = data.length <= MAX_SKIN_DATA;
    if (ok) {
      this.entry.data = data;
      ok = store.saveSkins(this.list);
      if (ok && this.entry.id === this.profile.skinId) { this.profile.skin = data; store.saveProfile(this.profile); this.wornDirty = true; }
    }
    this.statusEl.textContent = ok ? 'All changes saved' : data.length > MAX_SKIN_DATA ? 'Too detailed to save: simplify some areas' : 'Could not save: browser storage is full';
    this.statusEl.className = `pe-status${ok ? '' : ' bad'}`;
  }

  // ================================================================ colour
  setColor(c) {
    this.color = [c[0] | 0, c[1] | 0, c[2] | 0, c[3] ?? 255];
    const hex = toHex(this.color);
    this.colorInput.value = hex;
    if (document.activeElement !== this.hexInput) this.hexInput.value = this.color[3] === 0 ? 'clear' : hex;
    this.swatch.style.setProperty('--c', this.color[3] === 0 ? 'transparent' : `rgb(${this.color[0]},${this.color[1]},${this.color[2]})`);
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
      const k = `${this.px[i]},${this.px[i + 1]},${this.px[i + 2]}`;
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    const cols = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([k]) => [...k.split(',').map(Number), 255])
      .sort((a, b) => (a[0] * 0.3 + a[1] * 0.59 + a[2] * 0.11) - (b[0] * 0.3 + b[1] * 0.59 + b[2] * 0.11));
    this.texPalEl.replaceChildren(...cols.map((c) => this.chip(c)), this.chip([0, 0, 0, 0]));
  }

  setTool(id) {
    if (id === 'picker' && this.tool !== 'picker') this.prevTool = this.tool;
    this.tool = id;
    this.refreshTools();
    this.drawView();
  }
  refreshTools() {
    for (const [id, b] of Object.entries(this.toolBtns)) b.classList.toggle('on', id === this.tool);
    this.mirrorBtn.classList.toggle('on', this.mirror);
    this.gridBtn.classList.toggle('on', this.grid);
    this.sizeBtns.forEach((b, i) => b.classList.toggle('on', this.size === i + 1));
    const cur = this.tool === 'picker' ? 'copy' : 'crosshair';
    this.glCanvas.style.cursor = cur; this.sheetCv.style.cursor = cur;
  }

  // ================================================================ whole-skin operations
  /** Copies the character's right side onto the left: right arm/leg to left, head and body sides. */
  mirrorWhole() {
    this.snapshot();
    const src = new Uint8ClampedArray(this.px);
    for (const L of [0, 1]) for (const key of ['armR', 'legR', 'head', 'body']) for (const face of FACE_ORDER) {
      const [rx, ry, rw, rh] = faceRect(key, face, L);
      for (let y = ry; y < ry + rh; y++) for (let x = rx; x < rx + rw; x++) {
        // For the head and body only the right half of each face (and the right side) is the source.
        if ((key === 'head' || key === 'body') && (face === 'left' || ((face === 'front' || face === 'top' || face === 'bottom') && x - rx >= rw / 2) || (face === 'back' && x - rx < rw / 2))) continue;
        const m = mirrorPixel(x, y);
        if (!m) continue;
        const i = (y * SKIN_W + x) * 4, j = (m[1] * SKIN_W + m[0]) * 4;
        for (let k = 0; k < 4; k++) this.px[j + k] = src[i + k];
      }
    }
    this.changed();
    this.flash('Copied the right side onto the left');
  }
  clearOuter() {
    this.snapshot();
    for (let i = 32 * SKIN_W * 4; i < this.px.length; i++) this.px[i] = 0;
    this.changed();
  }
  resetSkin() {
    const h = this.hist();
    this.snapshot();
    this.px = new Uint8ClampedArray(h.start);
    this.changed();
  }

  adjustMask() {
    const scope = this.adjScope, lp = this.lastPart;
    return (x, y) => {
      if (scope === 'all') return true;
      if (scope === 'layer') return (y >= 32 ? 1 : 0) === this.layer;
      const i = pixelInfo(x, y);
      return !!(i && lp && i.part === lp.part && i.layer === lp.layer);
    };
  }
  previewAdjust() {
    if (!this.adjBase) this.adjBase = new Uint8ClampedArray(this.px);
    const { hue, sat, bri, con } = this.adj, b = this.adjBase, out = new Uint8ClampedArray(b), inside = this.adjustMask();
    for (let i = 0; i < out.length; i += 4) {
      if (out[i + 3] === 0) continue;
      const p = i / 4;
      if (!inside(p % SKIN_W, Math.floor(p / SKIN_W))) continue;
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
  resetAdjSliders() { for (const k of Object.keys(this.adj)) { this.adj[k] = 0; this.adjInputs[k].value = 0; } }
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

  flash(msg) {
    this.infoEl.textContent = msg;
    clearTimeout(this.flashT);
    this.flashT = setTimeout(() => { this.flashT = null; if (this.infoEl.textContent === msg) this.infoEl.textContent = ''; }, 1800);
  }

  importPng() {
    const inp = el('input'); inp.type = 'file'; inp.accept = 'image/png';
    inp.onchange = () => {
      const f = inp.files[0];
      if (!f) return;
      const rd = new FileReader();
      rd.onload = async () => {
        const c = await loadSkinCanvas(String(rd.result));
        if (!c) { this.flash('That isn\'t a 64x64 PNG skin'); return; }
        const e = this.addEntry(f.name.replace(/\.png$/i, '').slice(0, 32) || 'Imported', c);
        this.select(e.id);
        this.flash('Imported as a new skin');
      };
      rd.readAsDataURL(f);
    };
    inp.click();
  }
  exportPng() {
    this.sheet.toBlob((blob) => {
      const a = el('a'); a.href = URL.createObjectURL(blob);
      a.download = `${this.entry.name.replace(/[^\w-]+/g, '_') || 'skin'}.png`;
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
    if (ctrl) return;
    const map = { KeyB: 'pencil', KeyE: 'eraser', KeyG: 'fill', KeyI: 'picker', KeyL: 'line', KeyR: 'rect', KeyD: 'shade', KeyV: 'vary' };
    if (map[e.code]) { e.preventDefault(); this.setTool(map[e.code]); }
    else if (e.code === 'KeyM') { this.mirror = !this.mirror; this.refreshTools(); }
    else if (e.code === 'KeyH') { this.grid = !this.grid; this.refreshTools(); this.drawSheet(); }
    else if (e.code === 'KeyX') this.setLayer(this.layer ? 0 : 1);
    else if (e.code === 'KeyO') { this.showOuter = !this.showOuter; if (!this.showOuter && this.layer === 1) this.setLayer(0); this.refreshParts(); }
    else if (e.code === 'BracketLeft') { this.size = Math.max(1, this.size - 1); this.refreshTools(); }
    else if (e.code === 'BracketRight') { this.size = Math.min(3, this.size + 1); this.refreshTools(); }
  }
}
