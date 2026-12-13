// Title screen and menus: singleplayer worlds, world creation, multiplayer servers,
// hosting, friends, settings, pause and death screens.
import * as store from './storage.js';
import { pingServer, detectHost } from './net.js';
import { parseFriendTag, sameFriend, cleanCode, inviteLink } from './p2p.js';

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const btn = (text, cls, onclick) => { const b = el('button', cls, text); b.onclick = onclick; return b; };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ago = (t) => {
  const s = (Date.now() - t) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(t).toLocaleDateString();
};
/** A button that copies text and says so. */
function copyBtn(text, label = 'Copy') {
  const b = btn(label, '', async () => {
    try { await navigator.clipboard.writeText(text); b.textContent = 'Copied!'; } catch { b.textContent = 'Select and copy it'; }
    setTimeout(() => { b.textContent = label; }, 1600);
  });
  return b;
}
const SPLASHES = ['Now with animals!', 'Moo!', 'Hand-painted pixels!', 'Bring a friend!', 'Watch out for bears!', 'Flowers everywhere!', '100% procedural!', 'Stained glass!', 'Host it yourself!', 'Mind the ledge!', 'Gone fishing!', 'Listen for thunder!', 'Light a torch!', 'Birds in the trees!'];

function field(label, input) {
  const f = el('label', 'field');
  f.appendChild(el('span', '', label));
  f.appendChild(input);
  return f;
}
function textInput(value = '', placeholder = '', max = 64) {
  const i = el('input'); i.type = 'text'; i.value = value; i.placeholder = placeholder; i.maxLength = max; i.spellcheck = false;
  i.addEventListener('keydown', (e) => e.stopPropagation());
  return i;
}
function seg(options, value, onChange) {
  const s = el('div', 'seg');
  const render = () => {
    s.replaceChildren();
    for (const [v, label] of options) {
      const b = el('button', v === value ? 'on' : '', label);
      b.type = 'button';
      b.onclick = () => { value = v; render(); onChange(v); };
      s.appendChild(b);
    }
  };
  render();
  return s;
}

export class Menu {
  /**
   * cfg: { audio, settings, profile, inGame, multiplayer, worldName,
   *        onSettings(settings), onProfile(profile), onResume(), onQuit(), onRespawn(), worldIcon }
   */
  constructor(cfg) {
    this.cfg = cfg;
    this.root = document.getElementById('screens');
    this.current = null;
    this.hostInfo = undefined;
    this.selected = null;
    this.mpTab = 'code';
    this.setTab = 'video';
    this.pings = new Map();
  }

  get visible() { return !!this.current; }

  hide() { this.current = null; this.root.replaceChildren(); }

  click() { this.cfg.audio?.init?.(); this.cfg.audio?.click?.(); }

  frame(cls, width = 560) {
    this.root.replaceChildren();
    const s = el('div', `screen ${cls}`);
    const p = el('div', 'panel');
    p.style.width = `min(${width}px, 94vw)`;
    s.appendChild(p);
    this.root.appendChild(s);
    return { screen: s, panel: p };
  }

  show(name, data) {
    this.current = name;
    this.root.querySelectorAll('button').forEach((b) => (b.onclick = null));
    this[`screen_${name}`](data);
    this.root.querySelectorAll('button').forEach((b) => {
      const f = b.onclick;
      if (f) b.onclick = (e) => { this.click(); f(e); };
    });
  }

  // ------------------------------------------------------------------ title
  screen_title() {
    this.root.replaceChildren();
    const s = el('div', 'screen title-bg');
    const wrap = el('div', 'title-wrap');
    const logo = el('div', 'logo');
    logo.appendChild(el('div', 'name', 'BLOCKHAVEN'));
    logo.appendChild(el('div', 'tag', SPLASHES[Math.floor(Math.random() * SPLASHES.length)]));
    wrap.appendChild(logo);
    const m = el('div', 'title-menu');
    m.appendChild(btn('Singleplayer', 'primary', () => this.show('singleplayer')));
    m.appendChild(btn('Multiplayer', '', () => this.show('multiplayer')));
    m.appendChild(btn('Friends', '', () => this.show('friends')));
    const rp = el('div', 'row');
    if (this.cfg.packs) rp.appendChild(btn('Resource Packs', '', () => this.show('packs', { back: 'title' })));
    rp.appendChild(btn('Skins', '', () => this.openSkins('title')));
    m.appendChild(rp);
    const r = el('div', 'row');
    r.appendChild(btn('Settings', '', () => this.show('settings', { back: 'title' })));
    r.appendChild(btn('Fullscreen', '', () => this.fullscreen()));
    m.appendChild(r);
    wrap.appendChild(m);
    s.appendChild(wrap);
    const chip = el('div', 'profile-chip');
    const sw = el('span', 'sw'); sw.style.background = this.cfg.profile.color;
    chip.append(sw, el('span', '', this.cfg.profile.name), el('span', 'tagno', `#${this.cfg.profile.tag}`));
    chip.onclick = () => { this.click(); this.setTab = 'account'; this.show('settings', { back: 'title' }); };
    s.appendChild(chip);
    s.appendChild(el('div', 'corner l', 'Blockhaven 2.0 · original voxel sandbox'));
    const host = el('div', 'corner r', '');
    s.appendChild(host);
    this.root.appendChild(s);
    this.getHost().then((info) => { if (info && this.current === 'title') host.textContent = `Hosting "${info.world}" · ${info.players}/${info.max} online`; });
  }

  async fullscreen() {
    try {
      await document.documentElement.requestFullscreen();
      if (navigator.keyboard?.lock) await navigator.keyboard.lock();
    } catch { /* refused */ }
  }

  getHost() {
    if (this.hostInfo !== undefined) return Promise.resolve(this.hostInfo);
    return detectHost().then((i) => (this.hostInfo = i));
  }

  // ------------------------------------------------------------------ singleplayer
  screen_singleplayer() {
    const { panel } = this.frame('dim', 620);
    panel.appendChild(el('h2', '', 'Select World'));
    const list = el('div', 'list');
    const worlds = store.listWorlds();
    if (!worlds.length) list.appendChild(el('div', 'empty', 'No worlds yet. Create one to start playing!'));
    if (!worlds.find((w) => w.id === this.selected)) this.selected = worlds[0]?.id || null;
    const actions = el('div', 'stack');
    const refresh = () => {
      list.querySelectorAll('.item').forEach((n) => n.classList.toggle('sel', n.dataset.id === this.selected));
      actions.querySelectorAll('[data-need]').forEach((b) => (b.disabled = !this.selected));
    };
    for (const w of worlds) {
      const it = el('div', 'item');
      it.dataset.id = w.id;
      if (this.cfg.worldIcon) { const ic = el('img', 'ic'); ic.src = this.cfg.worldIcon(w); it.appendChild(ic); }
      const txt = el('div');
      txt.appendChild(el('div', 't', w.name));
      txt.appendChild(el('div', 'd', `${w.mode === 'creative' ? 'Creative' : 'Survival'} · ${w.type === 'flat' ? 'Superflat' : 'Default'} · ${w.difficulty === 'peaceful' ? 'Peaceful' : 'Normal'}${w.animals === false ? ' · no animals' : ''}`));
      txt.appendChild(el('div', 'd', `Seed ${w.seed} · ${ago(w.lastPlayed)} · ${store.worldSizeKB(w.id)} KB`));
      it.appendChild(txt);
      it.onclick = () => { this.selected = w.id; refresh(); };
      it.ondblclick = () => this.play(w.id);
      list.appendChild(it);
    }
    panel.appendChild(list);
    const r1 = el('div', 'row');
    const play = btn('Play Selected World', 'primary', () => this.play(this.selected)); play.dataset.need = '1';
    r1.append(play, btn('Create New World', '', () => this.show('create')));
    const r2 = el('div', 'row');
    const exp = btn('Export', '', () => this.exportWorld(this.selected)); exp.dataset.need = '1';
    exp.title = 'Download this world as a file server.py can host (put it in the worlds folder)';
    const del = btn('Delete', 'danger', () => {
      const w = store.getWorldMeta(this.selected);
      if (w && confirm(`Delete "${w.name}"? This cannot be undone.`)) { store.deleteWorld(w.id); this.selected = null; this.show('singleplayer'); }
    });
    del.dataset.need = '1';
    r2.append(exp, btn('Import', '', () => this.importWorld()), del, btn('Back', '', () => this.show('title')));
    actions.append(r1, r2);
    actions.style.marginTop = '10px';
    panel.appendChild(actions);
    refresh();
  }

  play(id) { if (id) location.search = `?world=${encodeURIComponent(id)}`; }

  exportWorld(id) {
    if (!id) return;
    const data = store.exportWorldFile(id);
    const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
    const a = el('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${data.name}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  importWorld() {
    const f = el('input'); f.type = 'file'; f.accept = '.json,application/json';
    f.onchange = async () => {
      try {
        const meta = store.importWorldFile(JSON.parse(await f.files[0].text()));
        this.selected = meta.id;
        this.show('singleplayer');
      } catch (e) { alert(`Could not import: ${e.message}`); }
    };
    f.click();
  }

  // ------------------------------------------------------------------ create world
  screen_create() {
    const { panel } = this.frame('dim', 520);
    panel.appendChild(el('h2', '', 'Create New World'));
    const o = { name: 'New World', seed: '', mode: 'survival', type: 'default', difficulty: 'normal', animals: true };
    const name = textInput(o.name, 'World name', 32);
    const seed = textInput('', 'Leave blank for a random seed', 40);
    const form = el('div', 'stack');
    form.appendChild(field('World name', name));
    form.appendChild(field('Seed', seed));
    const modeDesc = el('div', 'muted');
    const descs = {
      survival: 'Gather blocks, craft, keep fed and stay alive. Health, hunger, fall damage and drowning apply.',
      creative: 'Unlimited blocks, flying, instant breaking and spawn eggs. No damage.',
    };
    modeDesc.textContent = descs.survival;
    form.appendChild(field('Game mode', seg([['survival', 'Survival'], ['creative', 'Creative']], o.mode, (v) => { o.mode = v; modeDesc.textContent = descs[v]; })));
    form.appendChild(modeDesc);
    const r = el('div', 'row');
    r.appendChild(field('World type', seg([['default', 'Default'], ['flat', 'Superflat']], o.type, (v) => { o.type = v; })));
    r.appendChild(field('Difficulty', seg([['peaceful', 'Peaceful'], ['normal', 'Normal']], o.difficulty, (v) => { o.difficulty = v; })));
    form.appendChild(r);
    form.appendChild(field('Animals', seg([['on', 'Spawn animals'], ['off', 'None']], 'on', (v) => { o.animals = v === 'on'; })));
    panel.appendChild(form);
    const act = el('div', 'row');
    act.style.marginTop = '16px';
    act.append(btn('Create World', 'primary', () => {
      o.name = name.value.trim() || 'New World';
      o.seed = seed.value.trim();
      const meta = store.createWorld(o);
      this.play(meta.id);
    }), btn('Cancel', '', () => this.show('singleplayer')));
    panel.appendChild(act);
    setTimeout(() => name.select(), 0);
  }

  // ------------------------------------------------------------------ multiplayer
  screen_multiplayer() {
    const { panel } = this.frame('dim', 640);
    panel.appendChild(el('h2', '', 'Multiplayer'));
    const tabs = el('div', 'tabs');
    for (const [id, label] of [['code', 'Join a Friend'], ['host', 'Host a Game'], ['servers', 'Servers']]) {
      tabs.appendChild(btn(label, this.mpTab === id ? 'on' : '', () => { this.mpTab = id; this.show('multiplayer'); }));
    }
    panel.appendChild(tabs);
    if (this.mpTab === 'servers') this.serversTab(panel);
    else if (this.mpTab === 'code') this.codeTab(panel);
    else this.hostTab(panel);
  }

  codeTab(panel) {
    const box = el('div', 'stack');
    box.appendChild(el('div', '', 'Join a friend\'s world with the code they see when they open it to friends.'));
    const code = textInput(localStorage.getItem('blockhaven.lastCode') || '', 'e.g. K7Q2MX', 12);
    code.classList.add('codein');
    code.oninput = () => { const c = cleanCode(code.value); if (c !== code.value) code.value = c; };
    const go = () => { const c = cleanCode(code.value); if (c.length < 4) { code.focus(); return; } localStorage.setItem('blockhaven.lastCode', c); this.joinCode(c); };
    code.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    box.appendChild(field('Join code', code));
    box.appendChild(el('div', 'muted', 'An invite link works too: just open it. Friends you have added show a Join button in Friends when they are playing.'));
    const r = el('div', 'row');
    r.append(btn('Join', 'primary', go), btn('Friends', '', () => this.show('friends')), btn('Back', '', () => this.show('title')));
    box.appendChild(r);
    panel.appendChild(box);
    setTimeout(() => code.focus(), 0);
  }

  joinCode(code) { if (code) location.search = `?join=${encodeURIComponent(cleanCode(code))}`; }

  serversTab(panel) {
    const servers = store.listServers();
    const list = el('div', 'list');
    if (!servers.length) list.appendChild(el('div', 'empty', 'No saved servers. Add one, or use Direct Connect with an address like 192.168.1.20:8080.'));
    let sel = Math.min(this.serverSel ?? 0, servers.length - 1);
    const rows = [];
    const refreshSel = () => rows.forEach((r, i) => r.classList.toggle('sel', i === sel));
    servers.forEach((s, i) => {
      const it = el('div', 'item');
      const txt = el('div');
      txt.appendChild(el('div', 't', s.name));
      const motd = el('div', 'd', s.address);
      txt.appendChild(motd);
      it.appendChild(txt);
      const st = el('div', 'status', 'Pinging…');
      it.appendChild(st);
      it.onclick = () => { sel = i; this.serverSel = i; refreshSel(); };
      it.ondblclick = () => this.join(s.address);
      list.appendChild(it);
      rows.push(it);
      pingServer(s.address).then((r) => {
        if (r.ok) {
          st.innerHTML = `<span class="on-dot"></span>${r.info.players}/${r.info.max} · ${r.ms} ms`;
          motd.textContent = `${r.info.motd} · ${r.info.mode} · ${s.address}`;
        } else st.innerHTML = '<span class="off-dot"></span>Offline';
      });
    });
    panel.appendChild(list);
    refreshSel();
    const form = el('div', 'stack');
    form.style.marginTop = '10px';
    const r1 = el('div', 'row');
    r1.append(
      btn('Join Server', 'primary', () => { if (servers[sel]) this.join(servers[sel].address); }),
      btn('Direct Connect', '', () => this.show('direct')),
      btn('Add Server', '', () => this.show('addserver')),
    );
    const r2 = el('div', 'row');
    r2.append(
      btn('Delete', 'danger', () => { if (servers[sel] && confirm(`Remove "${servers[sel].name}"?`)) { servers.splice(sel, 1); store.saveServers(servers); this.show('multiplayer'); } }),
      btn('Refresh', '', () => this.show('multiplayer')),
      btn('Back', '', () => this.show('title')),
    );
    form.append(r1, r2);
    panel.appendChild(form);
  }

  hostTab(panel) {
    const box = el('div', 'stack');
    panel.appendChild(box);
    box.appendChild(el('div', 'muted', 'Checking whether this page is served by a Blockhaven server…'));
    this.getHost().then((info) => {
      if (this.current !== 'multiplayer' || this.mpTab !== 'host') return;
      box.replaceChildren();
      if (info) {
        box.appendChild(el('div', '', '✔ You are on a Blockhaven server running on this machine.'));
        const kv = el('div', 'kv');
        const add = (k, v) => { kv.appendChild(el('b', '', k)); kv.appendChild(el('span', '', v)); };
        add('World', info.world); add('Mode', info.mode); add('Players', `${info.players}/${info.max}`); add('Message', info.motd);
        box.appendChild(kv);
        box.appendChild(el('h3', '', 'Friends on your network join with'));
        const addrs = info.lan.length ? info.lan.map((a) => `${a}:${info.port}`) : [`${location.hostname}:${info.port}`];
        for (const a of addrs) box.appendChild(el('div', 'code', a));
        box.appendChild(el('div', 'muted', 'They open http://<address> in a browser, or paste the address into Multiplayer → Direct Connect. Allow Python through your firewall if Windows asks.'));
        const r = el('div', 'row');
        r.append(btn('Play on This Server', 'primary', () => this.join(location.host)), btn('Back', '', () => this.show('title')));
        box.appendChild(r);
      } else {
        box.appendChild(el('h3', '', 'Open a world to friends'));
        box.appendChild(el('div', '', 'Play any of your singleplayer worlds, press Esc and choose Open to Friends. You get a join code and an invite link to share: friends join straight from their browser, anywhere. The world stays open while you play it.'));
        const r0 = el('div', 'row');
        r0.append(btn('Pick a World', 'primary', () => this.show('singleplayer')));
        box.appendChild(r0);
        box.appendChild(el('h3', '', 'Or run an always-on server'));
        box.appendChild(el('div', 'muted', 'If you downloaded the game, the included server keeps a world running for your home network even when you are not playing (Python 3, no installs needed):'));
        box.appendChild(el('div', 'code', 'python server.py --world myworld --port 8080'));
        box.appendChild(el('div', 'muted', 'Options: --mode creative · --type flat · --seed <text> · --motd "<message>" · --max 8. On Windows you can double-click start-server.bat. The server prints the LAN address your friends use and saves the world to worlds/<name>.json every 30 seconds.'));
        box.appendChild(el('h3', '', 'Host one of your singleplayer worlds'));
        box.appendChild(el('div', 'muted', 'Export it, save the file as worlds/<name>.json next to server.py, then start the server with --world <name>.'));
        const worlds = store.listWorlds();
        const pickW = el('select');
        for (const w of worlds) { const o = el('option', '', w.name); o.value = w.id; pickW.appendChild(o); }
        const r = el('div', 'row');
        if (worlds.length) r.append(pickW, btn('Export World File', '', () => this.exportWorld(pickW.value)));
        else r.appendChild(el('div', 'muted', 'You have no singleplayer worlds yet.'));
        box.appendChild(r);
        box.appendChild(btn('Back', '', () => this.show('title')));
      }
      box.querySelectorAll('button').forEach((b) => { const f = b.onclick; if (f) b.onclick = (e) => { this.click(); f(e); }; });
    });
  }

  screen_direct() {
    const { panel } = this.frame('dim', 460);
    panel.appendChild(el('h2', '', 'Direct Connect'));
    const addr = textInput(localStorage.getItem('blockhaven.lastDirect') || '', 'host:port, e.g. 192.168.1.20:8080', 120);
    panel.appendChild(field('Server address', addr));
    const r = el('div', 'row'); r.style.marginTop = '14px';
    const go = () => { const a = addr.value.trim(); if (!a) return; localStorage.setItem('blockhaven.lastDirect', a); this.join(a); };
    addr.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    r.append(btn('Join', 'primary', go), btn('Cancel', '', () => this.show('multiplayer')));
    panel.appendChild(r);
    setTimeout(() => addr.focus(), 0);
  }

  screen_addserver() {
    const { panel } = this.frame('dim', 460);
    panel.appendChild(el('h2', '', 'Add Server'));
    const name = textInput('Blockhaven Server', 'Name', 32);
    const addr = textInput('', 'host:port', 120);
    panel.append(field('Server name', name), field('Address', addr));
    const r = el('div', 'row'); r.style.marginTop = '14px';
    r.append(btn('Save', 'primary', () => {
      if (!addr.value.trim()) return;
      const list = store.listServers();
      list.push({ name: name.value.trim() || 'Server', address: addr.value.trim() });
      store.saveServers(list);
      this.mpTab = 'servers';
      this.show('multiplayer');
    }), btn('Cancel', '', () => this.show('multiplayer')));
    panel.appendChild(r);
  }

  join(address) { if (address) location.search = `?server=${encodeURIComponent(address)}`; }

  // ------------------------------------------------------------------ friends
  /**
   * Friends are added by friend tag (Name#1234). While Blockhaven is open, each player can be found
   * under theirs: the list shows who is online, what they're playing, and a Join button when there
   * is a game to join. Adding someone tells them, so they can add you back with one click.
   * (Older entries with a server address are checked the old way.)
   */
  screen_friends() {
    const F = this.cfg.friends;
    const me = F.me();
    const { panel } = this.frame('dim', 620);
    panel.appendChild(el('h2', '', 'Friends'));
    const tagRow = el('div', 'row codebox');
    const myTag = `${me.name}#${me.tag}`;
    tagRow.append(el('div', 'muted', 'Your friend tag'), el('div', 'code', myTag), copyBtn(myTag));
    panel.appendChild(tagRow);
    const state = F.online;
    panel.appendChild(el('div', 'muted', state === 'failed' ? 'Could not reach the matchmaking service, so friends can\'t see you right now. Check your internet connection.'
      : state === 'taken' ? 'You are already online in another tab; friends see you there.'
        : 'Friends add you with this tag. You show as online to them while Blockhaven is open.'));

    // Friend requests: people who added you.
    for (const q of store.listFriendRequests()) {
      const it = el('div', 'item req');
      it.appendChild(this.avatar(q));
      const txt = el('div');
      txt.append(el('div', 't', `${q.name}#${q.tag}`), el('div', 'd', 'added you as a friend'));
      it.appendChild(txt);
      const acts = el('div', 'row');
      acts.append(btn('Add back', 'primary', () => {
        const list = store.listFriends();
        if (!list.some((f) => sameFriend(f, q))) list.push({ name: q.name, tag: q.tag, color: q.color });
        store.saveFriends(list);
        store.saveFriendRequests(store.listFriendRequests().filter((r) => !sameFriend(r, q)));
        this.show('friends');
      }), btn('Ignore', '', () => { store.saveFriendRequests(store.listFriendRequests().filter((r) => !sameFriend(r, q))); this.show('friends'); }));
      it.appendChild(acts);
      panel.appendChild(it);
    }

    const friends = store.listFriends();
    const list = el('div', 'list');
    list.style.marginTop = '10px';
    if (!friends.length) list.appendChild(el('div', 'empty', 'No friends yet. Ask a friend for their friend tag (it\'s at the top of their Friends screen) and add them.'));
    let sel = Math.min(this.friendSel ?? 0, friends.length - 1);
    const rows = [], joinable = [];
    const joinBtn = btn('Join', 'primary', () => { const c = joinable[sel]; if (c) this.joinGame(c); });
    const refreshSel = () => { rows.forEach((r, i) => r.classList.toggle('sel', i === sel)); joinBtn.disabled = !joinable[sel]; };
    friends.forEach((f, i) => {
      const it = el('div', 'item');
      it.appendChild(this.avatar(f));
      const txt = el('div');
      txt.appendChild(el('div', 't', f.tag ? `${f.name}#${f.tag}` : f.name));
      const d = el('div', 'd', f.tag ? '' : f.address);
      txt.appendChild(d);
      it.appendChild(txt);
      const st = el('div', 'status', 'Checking…');
      it.appendChild(st);
      it.onclick = () => { sel = i; this.friendSel = i; refreshSel(); };
      it.ondblclick = () => { if (joinable[i]) this.joinGame(joinable[i]); };
      rows.push(it);
      list.appendChild(it);
      if (f.tag) {
        F.check(f).then((r) => {
          if (this.current !== 'friends') return;
          if (!r) { st.innerHTML = '<span class="off-dot"></span>Offline'; return; }
          if (/^#[0-9a-f]{6}$/i.test(r.color || '') && r.color !== f.color) {
            f.color = r.color;
            store.saveFriends(friends);
            it.replaceChild(this.avatar(f), it.firstChild);
          }
          if (!r.world) { st.innerHTML = '<span class="on-dot"></span>Online'; d.textContent = 'On the title screen'; return; }
          st.innerHTML = `<span class="on-dot"></span>Playing${r.code ? ` · ${Number(r.players) || 1} in game` : ''}`;
          d.textContent = `${String(r.world).slice(0, 48)}${r.code ? '' : ' (singleplayer, not open to friends)'}`;
          if (r.code) { joinable[i] = { code: cleanCode(r.code) }; refreshSel(); }
        });
      } else {
        pingServer(f.address).then((r) => {
          if (this.current !== 'friends') return;
          if (!r.ok) { st.innerHTML = '<span class="off-dot"></span>Offline'; return; }
          const inGame = (r.info.names || []).some((n) => n.toLowerCase() === f.name.toLowerCase());
          st.innerHTML = `<span class="on-dot"></span>${inGame ? 'Playing now' : 'Server online'}<br><span class="muted">${r.info.players}/${r.info.max} · ${esc(r.info.world)}</span>`;
          joinable[i] = { address: f.address };
          refreshSel();
        });
      }
    });
    panel.appendChild(list);
    const r1 = el('div', 'row'); r1.style.marginTop = '10px';
    r1.append(
      joinBtn,
      btn('Add Friend', '', () => this.show('addfriend')),
      btn('Remove', 'danger', () => { if (friends[sel] && confirm(`Remove ${friends[sel].name}?`)) { friends.splice(sel, 1); store.saveFriends(friends); this.show('friends'); } }),
    );
    const r2 = el('div', 'row'); r2.style.marginTop = '8px';
    r2.append(btn('Refresh', '', () => this.show('friends')), btn('Back', '', () => this.show('title')));
    panel.append(r1, r2);
    refreshSel();
  }
  refreshFriends() { if (this.current === 'friends') this.show('friends'); }

  avatar(f) {
    const av = el('div', 'ic');
    av.style.cssText = `background:${/^#[0-9a-f]{6}$/i.test(f.color || '') ? f.color : '#4a90d9'};border:2px solid #000;display:flex;align-items:center;justify-content:center;font-weight:900;font-size:18px`;
    av.textContent = (f.name[0] || '?').toUpperCase();
    return av;
  }

  joinGame(j) { if (j.code) this.joinCode(j.code); else if (j.address) this.join(j.address); }

  screen_addfriend(data = {}) {
    const { panel } = this.frame('dim', 460);
    panel.appendChild(el('h2', '', 'Add Friend'));
    const tag = textInput(data.value || '', 'Name#1234', 24);
    panel.appendChild(field('Their friend tag', tag));
    panel.appendChild(el('div', 'muted', 'Their tag is at the top of their Friends screen. They\'ll see that you added them the next time you are both online.'));
    const msg = el('div', 'err', '');
    panel.appendChild(msg);
    const add = () => {
      const t = parseFriendTag(tag.value);
      if (!t) { msg.textContent = 'That should look like Name#1234.'; return; }
      const me = this.cfg.friends.me();
      if (sameFriend(t, me)) { msg.textContent = 'That\'s you!'; return; }
      const list = store.listFriends();
      if (list.some((f) => f.tag && sameFriend(f, t))) { msg.textContent = 'Already on your list.'; return; }
      list.push({ name: t.name, tag: t.tag, color: '#4a90d9' });
      store.saveFriends(list);
      store.saveFriendRequests(store.listFriendRequests().filter((r) => !sameFriend(r, t)));
      this.friendSel = list.length - 1;
      this.show('friends');
    };
    tag.addEventListener('keydown', (e) => { if (e.key === 'Enter') add(); });
    const r = el('div', 'row'); r.style.marginTop = '14px';
    r.append(btn('Add', 'primary', add), btn('Cancel', '', () => this.show('friends')));
    panel.appendChild(r);
    setTimeout(() => tag.focus(), 0);
  }

  // ------------------------------------------------------------------ settings
  screen_settings(data = {}) {
    this.settingsBack = data.back || this.settingsBack || 'title';
    const { panel } = this.frame('dim', 640);
    panel.appendChild(el('h2', '', 'Settings'));
    const tabs = el('div', 'tabs');
    for (const [id, label] of [['video', 'Video'], ['controls', 'Controls'], ['audio', 'Audio'], ['account', 'Account']]) {
      tabs.appendChild(btn(label, this.setTab === id ? 'on' : '', () => { this.setTab = id; this.show('settings'); }));
    }
    panel.appendChild(tabs);
    const s = this.cfg.settings;
    const apply = () => { store.saveSettings(s); this.cfg.onSettings?.(s); };
    const grid = el('div', 'settings-grid');
    const range = (label, key, min, max, step, fmt) => {
      const l = el('label'); l.appendChild(el('span', '', label));
      const i = el('input'); i.type = 'range'; i.min = min; i.max = max; i.step = step; i.value = s[key];
      const v = el('span', 'val', fmt(s[key]));
      i.oninput = () => { s[key] = Number(i.value); v.textContent = fmt(s[key]); apply(); };
      l.append(i, v); grid.appendChild(l);
    };
    const check = (label, key) => {
      const l = el('label');
      const i = el('input'); i.type = 'checkbox'; i.checked = !!s[key];
      i.onchange = () => { s[key] = i.checked; apply(); };
      l.append(i, el('span', '', label)); grid.appendChild(l);
    };
    const pct = (v) => `${Math.round(v * 100)}%`;
    if (this.setTab === 'video') {
      range('Render distance', 'renderDistance', 2, 24, 1, (v) => `${v} ch`);
      range('Field of view', 'fov', 50, 110, 1, (v) => `${v}°`);
      range('GUI scale', 'guiScale', 0.75, 1.5, 0.05, (v) => `${v.toFixed(2)}×`);
      check('Shadows', 'shadows');
      check('Clouds', 'clouds');
      check('View bobbing', 'bobbing');
      check('Show coordinates & clock', 'showCoords');
      check('Show FPS', 'showFps');
      panel.appendChild(grid);
    } else if (this.setTab === 'controls') {
      range('Mouse sensitivity', 'sensitivity', 0.2, 3, 0.05, (v) => v.toFixed(2));
      check('Invert mouse Y', 'invertY');
      check('Auto-jump', 'autoJump');
      panel.appendChild(grid);
      panel.appendChild(el('h3', '', 'Controls'));
      const c = el('div', 'controls');
      const keys = [
        ['WASD', 'Move'], ['Mouse', 'Look'], ['Space', 'Jump / swim / fly up'], ['Shift', 'Sneak / fly down'],
        ['Ctrl · W W', 'Sprint'], ['Space Space', 'Toggle flying (Creative)'], ['Left click', 'Break / attack'], ['Right click', 'Place / eat / use'],
        ['Middle click', 'Pick block'], ['1–9 · Wheel', 'Hotbar'], ['E', 'Inventory & crafting'], ['Q', 'Drop item'],
        ['T · Enter', 'Chat'], ['/', 'Command'], ['Tab', 'Player list'], ['F1', 'Hide HUD'],
        ['F3', 'Debug info'], ['F5', 'Third person'], ['Esc', 'Pause'], ['', ''],
      ];
      for (const [k, d] of keys) c.append(el('b', '', k), el('span', '', d));
      panel.appendChild(c);
    } else if (this.setTab === 'audio') {
      range('Master volume', 'volume', 0, 1, 0.05, pct);
      range('Blocks & player', 'sfx', 0, 1, 0.05, pct);
      range('Animals', 'creature', 0, 1, 0.05, pct);
      range('Ambience', 'ambient', 0, 1, 0.05, pct);
      range('Music', 'music', 0, 1, 0.05, pct);
      panel.appendChild(grid);
    } else {
      const p = this.cfg.profile;
      const name = textInput(p.name, 'Player name', 16);
      name.oninput = () => { p.name = name.value.replace(/[^\w\- ]/g, '').slice(0, 16) || 'Player'; store.saveProfile(p); this.cfg.onProfile?.(p); };
      panel.appendChild(field('Player name (shown to others in multiplayer)', name));
      const sw = el('div', 'row');
      const drawSw = () => {
        sw.replaceChildren();
        for (const c of store.PROFILE_COLORS) {
          const b = el('button', ''); b.type = 'button';
          b.style.cssText = `background:${c};height:32px;${c === p.color ? 'outline:3px solid #fff;outline-offset:-3px' : ''}`;
          b.onclick = () => { p.color = c; store.saveProfile(p); this.cfg.onProfile?.(p); drawSw(); };
          sw.appendChild(b);
        }
      };
      drawSw();
      const f = field('Colour (name tag, and the shirt of the default outfit)', sw); f.style.marginTop = '10px';
      panel.appendChild(f);
      const sk = btn('Edit your skin…', 'wide', () => this.openSkins('settings'));
      sk.style.marginTop = '10px';
      panel.appendChild(sk);
    }
    const done = btn('Done', 'primary wide', () => this.show(this.settingsBack));
    done.style.marginTop = '16px';
    panel.appendChild(done);
  }

  // ------------------------------------------------------------------ in-game
  screen_pause(data = {}) {
    const { panel } = this.frame('dim', 420);
    panel.appendChild(el('h2', '', 'Game Menu'));
    if (this.cfg.worldName) panel.appendChild(el('div', 'muted', this.cfg.worldName));
    const st = el('div', 'stack'); st.style.marginTop = '12px';
    st.appendChild(btn('Back to Game', 'primary', () => this.cfg.onResume?.()));
    st.appendChild(btn('Settings', '', () => this.show('settings', { back: 'pause' })));
    const rp = el('div', 'row');
    if (this.cfg.packs) rp.appendChild(btn('Resource Packs', '', () => this.show('packs', { back: 'pause' })));
    rp.appendChild(btn('Skins', '', () => this.openSkins('pause')));
    st.appendChild(rp);
    const H = this.cfg.hosting;
    if (!this.cfg.multiplayer && H) st.appendChild(btn(H.active ? `Open to Friends · ${H.code}` : 'Open to Friends', H.active ? 'live' : '', () => this.show('invite')));
    else if (this.cfg.joinCode) st.appendChild(btn('Invite Friends', '', () => this.show('invite')));
    const r = el('div', 'row');
    r.append(btn('Fullscreen', '', () => this.fullscreen()), btn(this.cfg.multiplayer ? 'Disconnect' : 'Save & Quit to Title', 'danger', () => this.cfg.onQuit?.()));
    st.appendChild(r);
    if (data.saved) st.appendChild(el('div', 'muted', data.saved));
    panel.appendChild(st);
  }

  // ------------------------------------------------------------------ resource packs
  screen_packs(data = {}) {
    if (data.back) this.packsBack = data.back;
    const P = this.cfg.packs;
    const { panel } = this.frame('dim', 860);
    panel.appendChild(el('h2', '', 'Resource Packs'));
    panel.appendChild(el('div', 'muted', 'Packs repaint the game\'s textures. Selected packs stack: the top one wins where two change the same texture.'));
    const packs = P.list(), active = P.activeIds();
    const byId = new Map(packs.map((p) => [p.id, p]));
    if (!byId.has(this.packSel)) this.packSel = active[0] || packs[0]?.id || null;
    const cols = el('div', 'packs-cols');
    const col = (title, hint) => {
      const c = el('div', 'packs-col');
      const h = el('div', 'packs-h'); h.append(el('b', '', title), el('span', '', hint));
      c.appendChild(h);
      const l = el('div', 'list packs-list');
      c.appendChild(l);
      cols.appendChild(c);
      return l;
    };
    const avail = col('Available', 'click → to use');
    const sel = col('Selected', 'top wins');
    const go = (ids) => { P.setActive(ids); this.show('packs'); };
    const row = (p, inSel, i) => {
      const it = el('div', `item pack-item${p.id === this.packSel ? ' sel' : ''}`);
      it.appendChild(this.packIcon(p));
      const txt = el('div', 'pack-txt');
      txt.appendChild(el('div', 't', p.name));
      if (p.desc) txt.appendChild(el('div', 'd', p.desc));
      const n = Object.keys(p.tex).length;
      txt.appendChild(el('div', 'd', `${n} texture${n === 1 ? '' : 's'} changed · edited ${ago(p.updated)}`));
      it.appendChild(txt);
      const ctl = el('div', 'pack-ctl');
      const small = (label, title, fn, dis = false) => { const b = btn(label, 'mini', (e) => { e.stopPropagation(); this.click(); fn(); }); b.title = title; b.disabled = dis; ctl.appendChild(b); };
      if (inSel) {
        small('▲', 'Higher priority', () => { const a = [...active]; [a[i - 1], a[i]] = [a[i], a[i - 1]]; go(a); }, i === 0);
        small('▼', 'Lower priority', () => { const a = [...active]; [a[i + 1], a[i]] = [a[i], a[i + 1]]; go(a); }, i === active.length - 1);
        small('✕', 'Stop using this pack', () => go(active.filter((x) => x !== p.id)));
      } else small('→', 'Use this pack', () => go([p.id, ...active]));
      it.appendChild(ctl);
      it.onclick = () => { this.packSel = p.id; this.show('packs'); };
      it.ondblclick = () => this.editPack(p.id);
      return it;
    };
    const unused = packs.filter((p) => !active.includes(p.id)).sort((a, b) => b.updated - a.updated);
    for (const p of unused) avail.appendChild(row(p, false));
    if (!unused.length) avail.appendChild(el('div', 'empty', packs.length ? 'Every pack is in use.' : 'No packs yet. Create one to start painting!'));
    active.forEach((id, i) => sel.appendChild(row(byId.get(id), true, i)));
    const def = el('div', 'item pack-item base');
    def.appendChild(this.packIcon(null));
    const dt = el('div', 'pack-txt'); dt.append(el('div', 't', 'Blockhaven'), el('div', 'd', 'The built-in textures, always underneath'));
    def.appendChild(dt);
    sel.appendChild(def);
    panel.appendChild(cols);

    const has = !!this.packSel;
    const r1 = el('div', 'row');
    r1.append(btn('Create New Pack', 'primary', () => this.show('newpack')));
    const ed = btn('Edit Pack', '', () => this.editPack(this.packSel)); ed.disabled = !has;
    const du = btn('Duplicate', '', () => { const c = P.duplicate(this.packSel); if (c) this.packSel = c.id; this.show('packs'); }); du.disabled = !has;
    r1.append(ed, du);
    const r2 = el('div', 'row');
    const ex = btn('Export', '', () => this.exportPack(this.packSel)); ex.disabled = !has;
    ex.title = 'Download the pack as a file to share';
    const dl = btn('Delete', 'danger', () => {
      const p = byId.get(this.packSel);
      if (p && confirm(`Delete the pack "${p.name}"? This cannot be undone.`)) { P.remove(p.id); this.packSel = null; this.show('packs'); }
    });
    dl.disabled = !has;
    r2.append(ex, btn('Import', '', () => this.importPack()), dl, btn('Done', '', () => this.show(this.packsBack || 'title')));
    const st = el('div', 'stack'); st.style.marginTop = '10px'; st.append(r1, r2);
    panel.appendChild(st);
  }

  /** A pack's icon: four of the textures it changes (or grass for the built-in look). */
  packIcon(p) {
    const P = this.cfg.packs, c = el('canvas', 'ic');
    c.width = c.height = 32;
    const g = c.getContext('2d');
    const ids = p ? Object.keys(p.tex).filter((id) => P.byId.get(id)?.w === 16).slice(0, 4) : [];
    const list = ids.length ? ids : ['tile.grass_side'];
    list.forEach((id, i) => {
      const e = P.byId.get(id);
      const px = p && p.tex[id] ? P.decode(p.tex[id]) : e.def;
      const t = document.createElement('canvas'); t.width = t.height = 16;
      t.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(px), 16, 16), 0, 0);
      if (list.length === 1) g.drawImage(t, 0, 0, 32, 32);
      else g.drawImage(t, (i % 2) * 16, Math.floor(i / 2) * 16);
    });
    return c;
  }

  /** Opens the skin editor over the menu; comes back to the screen it was opened from. */
  openSkins(from) {
    if (!this.cfg.editSkin) return;
    this.root.replaceChildren();
    this.cfg.editSkin(() => {
      this.cfg.onProfile?.(this.cfg.profile);
      if (from === 'settings') { this.setTab = 'account'; this.show('settings', { back: this.settingsBack }); } else this.show(from);
    });
  }

  editPack(id) {
    if (!id || !this.cfg.editPack) return;
    this.root.replaceChildren();
    this.cfg.editPack(id, () => { this.packSel = id; this.show('packs'); });
  }

  screen_newpack() {
    const { panel } = this.frame('dim', 520);
    panel.appendChild(el('h2', '', 'Create Resource Pack'));
    const name = textInput('My Pack', 'Pack name', 40);
    const desc = textInput('', 'What does it change? (optional)', 120);
    panel.append(field('Name', name), field('Description', desc));
    const use = el('label', 'check');
    const box = el('input'); box.type = 'checkbox'; box.checked = true;
    use.append(box, el('span', '', 'Use it in game straight away'));
    panel.appendChild(use);
    const r = el('div', 'row'); r.style.marginTop = '14px';
    r.append(btn('Create and Start Editing', 'primary', () => {
      const P = this.cfg.packs;
      const p = P.create(name.value.trim() || 'My Pack', desc.value.trim());
      if (box.checked) P.setActive([p.id, ...P.activeIds()]);
      this.packSel = p.id;
      this.editPack(p.id);
    }), btn('Cancel', '', () => this.show('packs')));
    panel.appendChild(r);
    setTimeout(() => { name.focus(); name.select(); }, 0);
  }

  exportPack(id) {
    const data = this.cfg.packs.exportPack(id);
    if (!data) return;
    const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
    const a = el('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${data.name.replace(/[^\w-]+/g, '_') || 'pack'}.bhpack.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  importPack() {
    const f = el('input'); f.type = 'file'; f.accept = '.json,application/json';
    f.onchange = async () => {
      try {
        const p = this.cfg.packs.importPack(JSON.parse(await f.files[0].text()));
        this.packSel = p.id;
        this.show('packs');
      } catch (e) { alert(`Could not import: ${e.message}`); }
    };
    f.click();
  }

  /** Pause menu: open this world to friends (host), or share the code of the game you're in (guest). */
  screen_invite(data = {}) {
    const { panel } = this.frame('dim', 520);
    const H = this.cfg.hosting;
    const shareBox = (code) => {
      panel.appendChild(el('div', 'muted', 'Join code'));
      const r = el('div', 'row codebox');
      r.append(el('div', 'code big', code), copyBtn(code, 'Copy code'));
      panel.appendChild(r);
      panel.appendChild(el('div', 'muted', 'Invite link (opening it joins the game)'));
      const r2 = el('div', 'row codebox');
      r2.append(el('div', 'code', inviteLink(code)), copyBtn(inviteLink(code), 'Copy link'));
      panel.appendChild(r2);
    };
    if (this.cfg.multiplayer) {
      panel.appendChild(el('h2', '', 'Invite Friends'));
      panel.appendChild(el('div', '', 'Friends can join this game with:'));
      shareBox(this.cfg.joinCode);
      panel.appendChild(btn('Back', 'wide', () => this.show('pause')));
      return;
    }
    panel.appendChild(el('h2', '', 'Open to Friends'));
    if (!H.active) {
      panel.appendChild(el('div', '', 'Let friends join this world from their own browser, wherever they are. You get a code and a link to send them, and friends who have added you see a Join button in their Friends list.'));
      panel.appendChild(el('div', 'muted', 'Your computer runs the game for everyone: the world is open while you play it and closes when you quit. Blocks your friends change are saved to your world.'));
      if (data.error) panel.appendChild(el('div', 'err', data.error));
      const r = el('div', 'row'); r.style.marginTop = '14px';
      const go = btn(data.busy ? 'Opening…' : 'Open to Friends', 'primary', async () => {
        if (this.opening) return;
        this.opening = true;
        this.show('invite', { busy: true });
        try { await H.start(); this.opening = false; if (this.current === 'invite') this.show('invite'); } catch (e) { this.opening = false; if (this.current === 'invite') this.show('invite', { error: e.message || String(e) }); }
      });
      go.disabled = !!data.busy;
      r.append(go, btn('Back', '', () => this.show('pause')));
      panel.appendChild(r);
      return;
    }
    panel.appendChild(el('div', '', 'Your world is open. Send a friend the code or the link:'));
    shareBox(H.code);
    const names = H.players;
    panel.appendChild(el('div', 'muted', `Playing now (${names.length}): ${names.join(', ')}`));
    const r = el('div', 'row'); r.style.marginTop = '14px';
    r.append(btn('Back to Game', 'primary', () => this.cfg.onResume?.()), btn('Close to Friends', 'danger', () => { H.stop(); this.show('invite'); }), btn('Back', '', () => this.show('pause')));
    panel.appendChild(r);
  }
  refreshHosting() { if (this.current === 'invite' && !this.opening) this.show('invite'); }

  screen_death(data = {}) {
    this.root.replaceChildren();
    const s = el('div', 'screen deathbg');
    const box = el('div', 'death');
    box.appendChild(el('h1', '', 'You died!'));
    box.appendChild(el('div', 'sh', data.cause || ''));
    const st = el('div', 'stack'); st.style.cssText = 'margin-top:22px;width:320px;margin-left:auto;margin-right:auto';
    st.appendChild(btn('Respawn', 'primary', () => this.cfg.onRespawn?.()));
    st.appendChild(btn(this.cfg.multiplayer ? 'Disconnect' : 'Title Screen', '', () => this.cfg.onQuit?.()));
    box.appendChild(st);
    s.appendChild(box);
    this.root.appendChild(s);
  }

  screen_message(data) {
    const { panel } = this.frame('dim', 460);
    panel.appendChild(el('h2', '', data.title));
    panel.appendChild(el('div', '', data.text));
    if (data.button !== false) {
      const b = btn(data.button || 'Back to Title', 'wide', data.action || (() => { location.search = ''; }));
      b.style.marginTop = '16px';
      panel.appendChild(b);
    }
  }
}
