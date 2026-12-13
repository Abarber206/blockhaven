// In-game HUD: vitals, hotbar, compass/coords, chat, notifications, player list and
// the inventory screens (survival backpack + crafting, creative picker).
import { ITEMS, itemIcon, itemName, CREATIVE_TABS, creativeItems, stationRecipes, canCraft, craft, ingredientIconId, ingredientName, matchGrid, fitsGrid, layoutRecipe, fits, TAGS } from './items.js';

/** Tooltip: name, plus uses left and attack damage for tools. */
const tipText = (s) => {
  const t = ITEMS[s.id]?.tool;
  return t ? `${itemName(s.id)} · ${t.uses - (s.dmg || 0)}/${t.uses} uses · ${t.dmg} attack` : itemName(s.id);
};

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

// ---------------------------------------------------------------------------
// Pixel icons (9x9) for hearts, food and air bubbles
// ---------------------------------------------------------------------------
const HEART = ['.##...##.', '#wo#.#oo#', '#ooo#ooo#', '#ooooooo#', '.#ooooo#.', '..#ooo#..', '...#o#...', '....#....', '.........'];
const FOOD = ['.....##..', '....#oo#.', '...#oooo#', '...#oooo#', '..#oooo#.', '.#w####..', '#w#......', '##.......', '.........'];
const BUBBLE = ['.........', '...###...', '..#ooo#..', '.#owoo#..', '.#oooo#..', '.#oooo#..', '..#oo#...', '...##....', '.........'];

function icon(rows, fill, opts = {}) {
  const c = document.createElement('canvas');
  c.width = c.height = 9;
  const g = c.getContext('2d');
  const shade = (rgb, f) => `rgb(${rgb.map((v) => Math.round(v * f)).join(',')})`;
  rows.forEach((r, y) => [...r].forEach((ch, x) => {
    let col = null;
    if (ch === '#') col = opts.outline || 'rgb(20,14,14)';
    else if (ch === 'o' || ch === 'w') {
      const half = opts.half && (opts.halfRight ? x < 4 : x > 4);
      const f = opts.empty || half ? opts.emptyFill : fill;
      if (!f) return;
      col = ch === 'w' && !(opts.empty || half) ? 'rgb(255,235,235)' : shade(f, 1 - y * 0.03);
    }
    if (col) { g.fillStyle = col; g.fillRect(x, y, 1, 1); }
  }));
  return c.toDataURL();
}
const ICONS = {
  heart: icon(HEART, [220, 30, 36]),
  heartHalf: icon(HEART, [220, 30, 36], { half: true, emptyFill: [60, 22, 22] }),
  heartEmpty: icon(HEART, null, { empty: true, emptyFill: [60, 22, 22] }),
  heartFlash: icon(HEART, [255, 255, 255], { outline: 'rgb(255,255,255)' }),
  food: icon(FOOD, [196, 112, 52]),
  foodHalf: icon(FOOD, [196, 112, 52], { half: true, halfRight: true, emptyFill: [60, 40, 26] }),
  foodEmpty: icon(FOOD, null, { empty: true, emptyFill: [60, 40, 26] }),
  bubble: icon(BUBBLE, [110, 170, 240], { outline: 'rgb(30,60,140)' }),
};

const CARDINALS = { 0: 'S', 45: 'SW', 90: 'W', 135: 'NW', 180: 'N', 225: 'NE', 270: 'E', 315: 'SE' };

export class Hud {
  constructor(atlasCanvas, audio) {
    this.atlas = atlasCanvas;
    this.audio = audio;
    this.icon = (id) => itemIcon(this.atlas, id);
    this.nameTimer = 0;
    this.chatHistory = [];
    this.chatHistIdx = -1;
    this.onChatSubmit = null;
    this.onChatClose = null;
    this.lastHearts = '';
    this.lastFood = '';
    this.lastAir = '';
    this.heartFlash = 0;
    this.prevHp = 20;
    this.buildCompass();
    this.bindChat();
    // inventory
    this.inv = null;
    this.cursor = null;
    this.invOpen = false;
    this.hover = null;
    this.creativeTab = 'building';
    this.creativeQuery = '';
    document.addEventListener('mousemove', (e) => this.moveCursor(e));
  }

  // ------------------------------------------------------------------ hotbar
  slotEl(stack, { num, selected, use, showCount = true } = {}) {
    const s = el('div', 'slot');
    if (num) s.appendChild(el('span', 'num', num));
    if (stack) {
      const img = el('img'); img.draggable = false; img.src = this.icon(stack.id); s.appendChild(img);
      if (showCount && stack.count > 1) s.appendChild(el('span', 'cnt', String(stack.count)));
      const tool = ITEMS[stack.id]?.tool;
      if (tool && stack.dmg > 0) {
        const left = 1 - stack.dmg / tool.uses;
        const d = el('div', 'dur'); const i = el('i');
        i.style.width = `${Math.max(1, Math.round(left * 100))}%`;
        i.style.background = `hsl(${Math.round(left * 120)}, 85%, 48%)`;
        d.appendChild(i); s.appendChild(d);
      }
    }
    if (selected) s.classList.add('selected');
    if (use > 0) { const u = el('div', 'use'); const i = el('i'); i.style.width = `${Math.round(use * 100)}%`; u.appendChild(i); s.appendChild(u); }
    return s;
  }

  renderHotbar(inv, selected, creative, use = 0) {
    const bar = $('hotbar');
    bar.replaceChildren();
    for (let i = 0; i < 9; i++) bar.appendChild(this.slotEl(inv.slots[i], { num: String(i + 1), selected: i === selected, use: i === selected ? use : 0, showCount: !creative }));
  }

  showItemName(text) {
    const n = $('itemname');
    n.textContent = text;
    n.style.opacity = text ? '1' : '0';
    clearTimeout(this.nameTimer);
    this.nameTimer = setTimeout(() => { n.style.opacity = '0'; }, 1800);
  }

  // ------------------------------------------------------------------ vitals
  renderVitals(v, creative, showAir) {
    $('bars').style.visibility = creative ? 'hidden' : 'visible';
    if (creative) { $('vignette').style.opacity = '0'; return; }
    const hp = Math.max(0, Math.ceil(v.hp));
    if (hp < this.prevHp) this.heartFlash = 6;
    this.prevHp = hp;
    const flash = this.heartFlash > 0 && (this.heartFlash-- % 2 === 0);
    const hk = `${hp}:${flash}`;
    if (hk !== this.lastHearts) {
      this.lastHearts = hk;
      const h = $('hearts');
      h.replaceChildren();
      for (let i = 0; i < 10; i++) {
        const img = el('img');
        img.src = flash ? ICONS.heartFlash : hp >= (i + 1) * 2 ? ICONS.heart : hp === i * 2 + 1 ? ICONS.heartHalf : ICONS.heartEmpty;
        h.appendChild(img);
      }
      h.classList.toggle('low', hp <= 4);
    }
    const food = Math.max(0, Math.ceil(v.food));
    if (String(food) !== this.lastFood) {
      this.lastFood = String(food);
      const f = $('food');
      f.replaceChildren();
      for (let i = 0; i < 10; i++) {
        const img = el('img');
        img.src = food >= (i + 1) * 2 ? ICONS.food : food === i * 2 + 1 ? ICONS.foodHalf : ICONS.foodEmpty;
        f.appendChild(img);
      }
    }
    const bubbles = showAir ? Math.max(0, Math.ceil((v.air / v.maxAir) * 10)) : -1;
    if (String(bubbles) !== this.lastAir) {
      this.lastAir = String(bubbles);
      const a = $('air');
      a.replaceChildren();
      for (let i = 0; i < bubbles; i++) { const img = el('img'); img.src = ICONS.bubble; a.appendChild(img); }
      $('air-spacer').style.height = bubbles >= 0 ? '18px' : '0';
    }
    $('vignette').style.opacity = hp <= 6 ? String(0.25 + (6 - hp) * 0.12) : '0';
  }

  hurtFlash() {
    const h = $('hurt');
    h.style.transition = 'none';
    h.style.opacity = '1';
    requestAnimationFrame(() => { h.style.transition = 'opacity 0.5s'; h.style.opacity = '0'; });
  }

  // ------------------------------------------------------------------ info
  buildCompass() {
    const strip = $('compass-strip');
    // three full turns of 15° ticks so the strip can scroll seamlessly
    for (let k = 0; k < 3; k++) {
      for (let d = 0; d < 360; d += 15) {
        const label = CARDINALS[d];
        strip.appendChild(el('span', label ? 'card' : '', label || (d % 45 === 0 ? '|' : '·')));
      }
    }
  }

  /** heading: degrees clockwise from south (0 = +Z) */
  updateCompass(heading) {
    const px = (heading / 15) * 30;
    $('compass-strip').style.left = `${110 - 15 - (24 * 30 + px)}px`;
  }

  updateInfo({ pos, time, biome, showCoords, fps, showFps, players }) {
    const c = $('coords');
    if (!showCoords) { c.style.display = 'none'; return; }
    c.style.display = '';
    const h = Math.floor((time * 24 + 6) % 24), m = Math.floor((time * 24 * 60) % 60);
    const clock = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    const icon = time < 0.5 ? '☀' : '☾';
    const lines = [`XYZ ${Math.floor(pos.x)} ${Math.floor(pos.y)} ${Math.floor(pos.z)}`, `${icon} ${clock}  ${biome}`];
    if (players != null) lines.push(`Online: ${players}`);
    if (showFps) lines.push(`${fps} fps`);
    const t = lines.join('\n');
    if (c.textContent !== t) c.textContent = t;
  }

  setMode(text) { $('mode').textContent = text; }

  notify(html, ms = 4000) {
    const n = el('div', 'notif');
    n.innerHTML = html;
    $('notifs').appendChild(n);
    setTimeout(() => { n.classList.add('out'); setTimeout(() => n.remove(), 450); }, ms);
    while ($('notifs').children.length > 4) $('notifs').firstChild.remove();
  }

  showPlayerList(show, title, players) {
    const p = $('playerlist');
    p.style.display = show ? 'block' : 'none';
    if (!show) return;
    p.replaceChildren(el('h3', '', title));
    for (const pl of players) {
      const r = el('div', 'p');
      const d = el('span', 'dot'); d.style.background = pl.color;
      r.append(d, el('span', '', pl.name + (pl.you ? ' (you)' : '')));
      if (pl.ping != null) r.appendChild(el('span', 'muted', ` ${pl.ping} ms`));
      p.appendChild(r);
    }
  }

  // ------------------------------------------------------------------ chat
  bindChat() {
    const input = $('chat-input');
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        const text = input.value.trim();
        if (text) { this.chatHistory.push(text); if (this.chatHistory.length > 50) this.chatHistory.shift(); }
        this.closeChat();
        if (text && this.onChatSubmit) this.onChatSubmit(text);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.closeChat();
      } else if (e.key === 'ArrowUp' && this.chatHistory.length) {
        this.chatHistIdx = this.chatHistIdx < 0 ? this.chatHistory.length - 1 : Math.max(0, this.chatHistIdx - 1);
        input.value = this.chatHistory[this.chatHistIdx];
        e.preventDefault();
      } else if (e.key === 'ArrowDown' && this.chatHistIdx >= 0) {
        this.chatHistIdx++;
        input.value = this.chatHistIdx < this.chatHistory.length ? this.chatHistory[this.chatHistIdx] : '';
        if (this.chatHistIdx >= this.chatHistory.length) this.chatHistIdx = -1;
        e.preventDefault();
      }
    });
    input.addEventListener('keyup', (e) => e.stopPropagation());
  }

  get chatOpen() { return $('chat').classList.contains('open'); }

  openChat(prefix = '') {
    $('chat').classList.add('open');
    const input = $('chat-input');
    input.value = prefix;
    this.chatHistIdx = -1;
    setTimeout(() => { input.focus(); input.setSelectionRange(prefix.length, prefix.length); }, 0);
  }

  closeChat() {
    if (!this.chatOpen) return;
    $('chat').classList.remove('open');
    $('chat-input').blur();
    if (this.onChatClose) this.onChatClose();
  }

  /** Adds a chat line. parts: string or [{text, color}] */
  chat(parts, cls = '') {
    const log = $('chat-log');
    const line = el('div', cls);
    if (typeof parts === 'string') line.textContent = parts;
    else for (const p of parts) { const s = el('span', '', p.text); if (p.color) s.style.color = p.color; line.appendChild(s); }
    log.appendChild(line);
    while (log.children.length > 80) log.firstChild.remove();
    log.scrollTop = log.scrollHeight;
    setTimeout(() => line.classList.add('fade'), 10000);
  }

  // ------------------------------------------------------------------ inventory screen
  /**
   * opts: { inv, creative, table, selected, onClose(leftoverStacks), onCraft(recipe), onChange() }
   */
  openInventory(opts) {
    this.invOpts = opts;
    this.inv = opts.inv;
    this.cursor = null;
    this.invOpen = true;
    // The crafting grid: 2x2 in the backpack, 3x3 at a crafting table (the furnace keeps its list).
    this.gridSize = opts.creative || opts.station === 'furnace' ? 0 : opts.station === 'table' ? 3 : 2;
    this.grid = new Array(this.gridSize * this.gridSize).fill(null);
    this.overflow = [];
    $('inventory').classList.remove('hidden');
    if (!$('inv-cursor')) {
      const c = el('div'); c.id = 'inv-cursor'; document.body.appendChild(c);
      const t = el('div'); t.id = 'inv-tip'; t.className = 'hidden'; document.body.appendChild(t);
    }
    this.renderInventory();
  }

  closeInventory() {
    if (!this.invOpen) return [];
    this.invOpen = false;
    $('inventory').classList.add('hidden');
    $('inv-tip').classList.add('hidden');
    $('inv-cursor').replaceChildren();
    const left = [...(this.overflow || [])];
    // Whatever is held or still on the crafting grid goes back into the pack (or drops if it's full).
    const back = [this.cursor, ...(this.grid || [])].filter(Boolean);
    if (!this.invOpts.creative) {
      for (const st of back) {
        const rest = this.inv.add(st.id, st.count, false, st.dmg ? { dmg: st.dmg } : null);
        if (rest > 0) left.push({ ...st, count: rest });
      }
    }
    this.cursor = null;
    this.grid = [];
    this.overflow = [];
    return left;
  }

  moveCursor(e) {
    this.mx = e.clientX; this.my = e.clientY;
    const c = $('inv-cursor');
    if (c) { c.style.left = `${e.clientX}px`; c.style.top = `${e.clientY}px`; }
    const t = $('inv-tip');
    if (t && !t.classList.contains('hidden')) { t.style.left = `${e.clientX + 14}px`; t.style.top = `${e.clientY - 26}px`; }
  }

  setTip(text) {
    const t = $('inv-tip');
    if (!t) return;
    if (!text || this.cursor) { t.classList.add('hidden'); return; }
    t.textContent = text;
    t.classList.remove('hidden');
    t.style.left = `${(this.mx || 0) + 14}px`; t.style.top = `${(this.my || 0) - 26}px`;
  }

  renderCursor() {
    const c = $('inv-cursor');
    c.replaceChildren();
    if (!this.cursor) return;
    const img = el('img'); img.src = this.icon(this.cursor.id); c.appendChild(img);
    if (this.cursor.count > 1 && !this.invOpts.creative) c.appendChild(el('span', 'cnt', String(this.cursor.count)));
    $('inv-tip').classList.add('hidden');
  }

  slotClick(i, e, arr = null) {
    const inv = this.inv, cur = this.cursor;
    const slots = arr || inv.slots, s = slots[i];
    const max = (id) => ITEMS[id]?.stack ?? 64;
    const creative = this.invOpts.creative;
    if (e.shiftKey && !cur && arr) {
      // Shift-click on the crafting grid: straight back into the pack.
      if (!s) return;
      const rest = inv.add(s.id, s.count, true, s.dmg ? { dmg: s.dmg } : null);
      slots[i] = rest > 0 ? { ...s, count: rest } : null;
    } else if (e.shiftKey && !cur) {
      if (!s) return;
      if (creative) { inv.slots[i] = null; }
      else {
        // hotbar <-> backpack
        const range = i < 9 ? [9, 36] : [0, 9];
        let left = s.count;
        for (let pass = 0; pass < 2 && left > 0; pass++) {
          for (let j = range[0]; j < range[1] && left > 0; j++) {
            const t = inv.slots[j];
            if (pass === 0 && t && t.id === s.id && !t.dmg && !s.dmg && t.count < max(s.id)) { const n = Math.min(left, max(s.id) - t.count); t.count += n; left -= n; }
            if (pass === 1 && !t) { inv.slots[j] = { ...s, count: left }; left = 0; }
          }
        }
        inv.slots[i] = left > 0 ? { ...s, count: left } : null;
      }
    } else if (e.button === 2) {
      if (!cur && s) {
        const take = Math.ceil(s.count / 2);
        this.cursor = { ...s, count: take };
        s.count -= take;
        if (s.count <= 0) slots[i] = null;
      } else if (cur && (!s || (s.id === cur.id && !s.dmg && !cur.dmg && s.count < max(s.id)))) {
        if (!s) slots[i] = { ...cur, count: 1 }; else s.count++;
        cur.count--;
        if (cur.count <= 0) this.cursor = null;
      }
    } else if (!cur && s) {
      this.cursor = s; slots[i] = null;
    } else if (cur && !s) {
      slots[i] = cur; this.cursor = null;
    } else if (cur && s) {
      if (s.id === cur.id && !s.dmg && !cur.dmg && max(s.id) > 1) {
        const n = Math.min(cur.count, max(s.id) - s.count);
        s.count += n; cur.count -= n;
        if (cur.count <= 0) this.cursor = null;
      } else { slots[i] = cur; this.cursor = s; }
    }
    if (this.audio) this.audio.click();
    inv.changed();
    this.renderInventory();
  }

  paletteClick(id, e) {
    const max = ITEMS[id]?.stack ?? 64;
    if (this.cursor) { this.cursor = null; this.renderInventory(); return; } // discard
    if (e.shiftKey) {
      const inv = this.inv;
      let j = inv.slots.slice(0, 9).findIndex((x) => !x);
      if (j < 0) j = this.invOpts.selected();
      inv.slots[j] = { id, count: max };
      inv.changed();
    } else this.cursor = { id, count: e.button === 2 ? 1 : max };
    if (this.audio) this.audio.click();
    this.renderInventory();
  }

  /** Number key while hovering: swap the hovered slot / palette item with hotbar slot n. */
  hotkey(n) {
    if (!this.invOpen || !this.hover) return false;
    const inv = this.inv;
    if (this.hover.grid !== undefined) {
      const g = this.hover.grid;
      const a = this.grid[g]; this.grid[g] = inv.slots[n]; inv.slots[n] = a;
    } else if (this.hover.palette) {
      inv.slots[n] = { id: this.hover.palette, count: ITEMS[this.hover.palette]?.stack ?? 64 };
    } else {
      const i = this.hover.slot;
      if (i === n) return true;
      const a = inv.slots[i]; inv.slots[i] = inv.slots[n]; inv.slots[n] = a;
    }
    inv.changed();
    this.renderInventory();
    return true;
  }

  bindSlot(node, i) {
    node.addEventListener('mousedown', (e) => { e.preventDefault(); this.slotClick(i, e); });
    node.addEventListener('contextmenu', (e) => e.preventDefault());
    node.addEventListener('mouseenter', () => { this.hover = { slot: i }; const s = this.inv.slots[i]; this.setTip(s ? tipText(s) : ''); });
    node.addEventListener('mouseleave', () => { this.hover = null; this.setTip(''); });
  }

  renderInventory() {
    if (!this.invOpen) return;
    const o = this.invOpts, inv = this.inv;
    const root = $('inventory');
    root.replaceChildren();
    const panel = el('div', 'panel');
    root.appendChild(panel);
    const left = el('div');
    panel.appendChild(left);

    if (o.creative) {
      left.appendChild(el('h2', '', 'Creative Inventory'));
      const tabs = el('div', 'ctabs');
      for (const t of CREATIVE_TABS) {
        const b = el('button', this.creativeTab === t.id && !this.creativeQuery ? 'on' : '', t.name);
        b.onclick = () => { this.creativeTab = t.id; this.creativeQuery = ''; this.renderInventory(); };
        tabs.appendChild(b);
      }
      left.appendChild(tabs);
      const search = el('input');
      search.type = 'text'; search.placeholder = 'Search items…'; search.value = this.creativeQuery;
      search.style.width = '100%'; search.style.marginBottom = '8px';
      search.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape' || (e.key === 'e' && !search.value)) { search.blur(); } });
      search.addEventListener('input', () => {
        this.creativeQuery = search.value;
        const pos = search.selectionStart;
        this.renderInventory();
        const s2 = root.querySelector('input');
        s2.focus(); s2.setSelectionRange(pos, pos);
      });
      left.appendChild(search);
      const pal = el('div', 'palette');
      for (const id of creativeItems(this.creativeTab, this.creativeQuery)) {
        const s = this.slotEl({ id, count: 1 });
        s.addEventListener('mousedown', (e) => { e.preventDefault(); this.paletteClick(id, e); });
        s.addEventListener('contextmenu', (e) => e.preventDefault());
        s.addEventListener('mouseenter', () => { this.hover = { palette: id }; this.setTip(itemName(id)); });
        s.addEventListener('mouseleave', () => { this.hover = null; this.setTip(''); });
        pal.appendChild(s);
      }
      if (!pal.children.length) pal.appendChild(el('div', 'empty', 'No items match.'));
      left.appendChild(pal);
      left.appendChild(el('div', 'inv-sep'));
    } else {
      left.appendChild(el('h2', '', 'Inventory'));
      const grid = el('div', 'inv-grid');
      for (let i = 9; i < 36; i++) { const s = this.slotEl(inv.slots[i]); this.bindSlot(s, i); grid.appendChild(s); }
      left.appendChild(grid);
      left.appendChild(el('div', 'inv-sep'));
    }
    const hb = el('div', 'inv-grid');
    const sel = o.selected();
    for (let i = 0; i < 9; i++) { const s = this.slotEl(inv.slots[i], { num: String(i + 1), selected: i === sel, showCount: !o.creative }); this.bindSlot(s, i); hb.appendChild(s); }
    left.appendChild(hb);
    left.appendChild(el('div', 'muted', o.creative
      ? 'Click to pick up · Shift-click to send to hotbar · hover + 1–9 to assign · click the palette to discard'
      : 'Click to move stacks · right-click splits · Shift-click moves to/from hotbar'));
    left.lastChild.style.marginTop = '8px';

    if (!o.creative) panel.appendChild(this.renderCrafting());
    this.renderCursor();
  }

  renderCrafting() {
    const o = this.invOpts, inv = this.inv;
    const box = el('div', 'craft');
    const st = o.station;
    box.appendChild(el('h2', '', st === 'furnace' ? 'Furnace' : st === 'table' ? 'Crafting Table' : 'Crafting'));
    if (st === 'furnace') return this.renderSmelting(box);

    // --- the grid, an arrow, and the result
    const size = this.gridSize, grid = this.grid;
    const ids = grid.map((g) => (g ? g.id : 0));
    const match = matchGrid(ids, size, st);
    const row = el('div', 'craft-row');
    const g = el('div', `craft-grid g${size}`);
    grid.forEach((stack, i) => {
      const sl = this.slotEl(stack);
      sl.addEventListener('mousedown', (e) => { e.preventDefault(); this.slotClick(i, e, this.grid); });
      sl.addEventListener('contextmenu', (e) => e.preventDefault());
      sl.addEventListener('mouseenter', () => { this.hover = { grid: i }; this.setTip(stack ? tipText(stack) : ''); });
      sl.addEventListener('mouseleave', () => { this.hover = null; this.setTip(''); });
      g.appendChild(sl);
    });
    row.appendChild(g);
    row.appendChild(el('div', `craft-arrow${match ? ' on' : ''}`, '➜'));
    const out = this.slotEl(match ? { id: match.out, count: match.n } : null);
    out.classList.add('craft-out');
    if (match) out.classList.add('ready');
    out.addEventListener('mousedown', (e) => { e.preventDefault(); this.takeResult(e.shiftKey); });
    out.addEventListener('contextmenu', (e) => e.preventDefault());
    out.addEventListener('mouseenter', () => { this.hover = null; this.setTip(match ? `${itemName(match.out)}${match.n > 1 ? ` ×${match.n}` : ''}` : ''); });
    out.addEventListener('mouseleave', () => this.setTip(''));
    row.appendChild(out);
    box.appendChild(row);
    box.appendChild(el('div', 'muted', size === 2
      ? 'Arrange items in the grid to craft. A crafting table gives you a 3×3 grid for tools and more.'
      : 'Arrange items in the grid to craft. Shift-click the result to craft as many as you can.'));

    // --- the recipe book: what you can make here, and a click lays it out on the grid
    box.appendChild(el('div', 'craft-book-title', 'Recipe book'));
    const list = el('div', 'list');
    const sorted = stationRecipes(st).filter((r) => fitsGrid(r, size, st)).map((r, i) => ({ r, i, ok: canCraft(inv, r, st) }))
      .sort((a, b) => (b.ok - a.ok) || (a.i - b.i));
    for (const { r, ok } of sorted) {
      const rowEl = el('div', `recipe${ok ? '' : ' no'}${match === r ? ' on' : ''}`);
      rowEl.appendChild(this.recipeShape(r));
      rowEl.appendChild(el('span', 'arrow', '→'));
      const oe = el('span', 'ing');
      const oi = el('img'); oi.src = this.icon(r.out); oe.appendChild(oi);
      if (r.n > 1) oe.appendChild(el('small', '', String(r.n)));
      rowEl.appendChild(oe);
      rowEl.appendChild(el('span', 'nm', itemName(r.out)));
      rowEl.title = r.in.map(([k, n]) => `${n}× ${ingredientName(k)}`).join(' + ');
      rowEl.addEventListener('mousedown', (e) => {
        e.preventDefault();
        if (e.shiftKey) {
          // Craft as many as possible straight from the pack.
          let times = 64, made = 0;
          while (times-- > 0 && craft(inv, r, st)) made++;
          if (made) { this.audio?.play?.('craft', { vol: 0.45 }); o.onCraft?.(r, made); }
        } else this.layOut(r);
        this.renderInventory();
      });
      list.appendChild(rowEl);
    }
    box.appendChild(list);
    box.appendChild(el('div', 'muted', 'Click a recipe to lay it out on the grid · Shift-click to craft all you can'));
    box.lastChild.style.marginTop = '6px';
    return box;
  }

  /** A tiny picture of a recipe's pattern for the recipe book. */
  recipeShape(r) {
    const wrap = el('span', 'shape');
    if (!r.shape) {
      for (const [k, n] of r.in) {
        const ing = el('span', 'ing');
        const img = el('img'); img.src = this.icon(ingredientIconId(k)); img.title = ingredientName(k);
        ing.appendChild(img);
        if (n > 1) ing.appendChild(el('small', '', String(n)));
        wrap.appendChild(ing);
      }
      return wrap;
    }
    const mini = el('span', 'mini');
    mini.style.gridTemplateColumns = `repeat(${r.w}, 14px)`;
    for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) {
      const ch = r.shape[y][x] || ' ';
      const c = el('span', 'mc');
      if (ch !== ' ') { const img = el('img'); img.src = this.icon(ingredientIconId(r.key[ch])); img.title = ingredientName(r.key[ch]); c.appendChild(img); }
      mini.appendChild(c);
    }
    wrap.appendChild(mini);
    return wrap;
  }

  /** Moves one set of a recipe's ingredients from the pack onto the grid, in its pattern. */
  layOut(r) {
    const inv = this.inv, size = this.gridSize;
    const plan = layoutRecipe(r, size);
    // If the grid holds something else, clear it back into the pack first.
    const same = plan.every(([c, k]) => !this.grid[c] || fits(k, this.grid[c].id)) &&
      this.grid.every((g, i) => !g || plan.some(([c]) => c === i));
    if (!same) {
      for (let i = 0; i < this.grid.length; i++) {
        const g = this.grid[i];
        if (!g) continue;
        const rest = inv.add(g.id, g.count, true, g.dmg ? { dmg: g.dmg } : null);
        this.grid[i] = rest > 0 ? { ...g, count: rest } : null;
      }
    }
    // Pick, for each tag, the variant the pack has most of (oak planks for oak, and so on).
    const choose = (k, cell) => {
      if (this.grid[cell]) return this.grid[cell].id;
      if (typeof k === 'number') return k;
      return [...TAGS[k]].sort((a, b) => inv.count(b) - inv.count(a))[0];
    };
    const need = new Map();
    const picks = plan.map(([cell, k]) => { const id = choose(k, cell); need.set(id, (need.get(id) || 0) + 1); return [cell, id]; });
    for (const [id, n] of need) if (inv.count(id) < n) { this.audio?.click(); return; } // not enough for another set
    for (const [cell, id] of picks) {
      const g = this.grid[cell];
      if (g && g.count >= (ITEMS[id]?.stack ?? 64)) continue;
      inv.take(id, 1);
      if (g) g.count++; else this.grid[cell] = { id, count: 1 };
    }
    this.audio?.click();
    inv.changed();
  }

  /** Clicking the result: craft once onto the cursor, or (shift) as many as fit into the pack. */
  takeResult(all) {
    const o = this.invOpts, inv = this.inv, size = this.gridSize;
    let made = 0, crafted = null;
    for (let guard = 0; guard < 64; guard++) {
      const r = matchGrid(this.grid.map((g) => (g ? g.id : 0)), size, o.station);
      if (!r || (crafted && r !== crafted)) break; // stop when the grid runs out (or now makes something else)
      crafted = r;
      const max = ITEMS[r.out]?.stack ?? 64;
      if (!all) {
        const cur = this.cursor;
        if (cur && (cur.id !== r.out || cur.dmg || cur.count + r.n > max)) break;
        if (cur) cur.count += r.n; else this.cursor = { id: r.out, count: r.n };
      } else {
        const rest = inv.add(r.out, r.n, true);
        if (rest > 0) { this.overflow.push({ id: r.out, count: rest }); }
      }
      for (let i = 0; i < this.grid.length; i++) {
        const g = this.grid[i];
        if (!g) continue;
        g.count--;
        if (g.count <= 0) this.grid[i] = null;
      }
      made++;
      if (!all || this.overflow.length) break;
    }
    if (made) {
      this.audio?.play?.('craft', { vol: 0.45 });
      o.onCraft?.(crafted, made);
      inv.changed();
    }
    this.renderInventory();
  }

  /** The furnace: a list of what can be smelted (each smelt burns one fuel). */
  renderSmelting(box) {
    const o = this.invOpts, inv = this.inv, st = 'furnace';
    box.appendChild(el('div', 'muted', 'Each smelt burns one fuel: coal, logs or planks.'));
    const list = el('div', 'list');
    const sorted = stationRecipes(st).map((r, i) => ({ r, i, ok: canCraft(inv, r, st) })).sort((a, b) => (b.ok - a.ok) || (a.i - b.i));
    for (const { r, ok } of sorted) {
      const row = el('div', `recipe${ok ? '' : ' no'}`);
      row.appendChild(this.recipeShape(r));
      row.appendChild(el('span', 'arrow', '→'));
      const out = el('span', 'ing');
      const oi = el('img'); oi.src = this.icon(r.out); out.appendChild(oi);
      if (r.n > 1) out.appendChild(el('small', '', String(r.n)));
      row.appendChild(out);
      row.appendChild(el('span', 'nm', itemName(r.out)));
      row.title = r.in.map(([k, n]) => `${n}× ${ingredientName(k)}`).join(' + ');
      row.addEventListener('mousedown', (e) => {
        e.preventDefault();
        let times = e.shiftKey ? 64 : 1, made = 0;
        while (times-- > 0 && craft(inv, r, st)) made++;
        if (made) { this.audio?.play?.('craft', { vol: 0.45 }); o.onCraft?.(r, made); }
        this.renderInventory();
      });
      list.appendChild(row);
    }
    box.appendChild(list);
    box.appendChild(el('div', 'muted', 'Click to smelt · Shift-click to smelt as many as possible'));
    box.lastChild.style.marginTop = '6px';
    return box;
  }
}
