// Peer-to-peer multiplayer, so the game needs no server of its own (it can live on GitHub Pages).
//
// * Hosting: the host's browser runs the game server (the same protocol server.py speaks) and other
//   players connect straight to it over WebRTC data channels, using a short join code.
// * Friends: while the game is open, each player is reachable under their friend tag (Name#1234).
//   Friends ask "are you online, and is there a game I can join?"; adding someone tells them too.
//
// Players find each other through PeerJS's free public broker, which only introduces them; the game
// itself then flows directly between browsers.

const PEERJS_URL = 'https://cdn.jsdelivr.net/npm/peerjs@1.5.4/+esm';
const NS = 'blockhaven2-';
const VERSION = '2.0';
const MAX_SKIN = 40000;
const COLORS = ['#e05a47', '#4a90d9', '#5cb85c', '#f0ad4e', '#9b59b6', '#1abc9c', '#e67e22', '#ec6fa8'];

let peerLib = null;
async function PeerClass() {
  peerLib ||= import(PEERJS_URL);
  const m = await peerLib;
  return m.Peer || m.default;
}

// ---------------------------------------------------------------- codes and tags
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I/L
export const makeCode = (n = 6) => Array.from({ length: n }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');
export const cleanCode = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
const gamePeerId = (code) => `${NS}g-${cleanCode(code).toLowerCase()}`;
const slug = (name) => String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 16) || 'player';
const userPeerId = (name, tag) => `${NS}u-${slug(name)}-${tag}`;
export const makeTag = () => String(1000 + Math.floor(Math.random() * 9000));
export const friendTag = (p) => `${p.name}#${p.tag}`;
/** "Name#1234" -> { name, tag } or null. */
export function parseFriendTag(s) {
  const m = /^\s*([^#]{1,16}?)\s*#\s*(\d{4})\s*$/.exec(String(s || ''));
  return m ? { name: m[1], tag: m[2] } : null;
}
/** Do two friend tags name the same player? (Names match the way the peer id does.) */
export const sameFriend = (a, b) => a && b && a.tag === b.tag && slug(a.name) === slug(b.name);
/** The page address that joins a game with this code. */
export const inviteLink = (code) => `${location.origin}${location.pathname}?join=${cleanCode(code)}`;

const describe = (e) => (e && e.type === 'peer-unavailable' ? 'No game is open with that code'
  : e && e.type === 'network' || e?.type === 'server-error' || e?.type === 'socket-error' ? 'Could not reach the matchmaking service (check your internet connection)'
    : e && e.type === 'browser-incompatible' ? 'This browser cannot make direct connections'
      : (e && e.message) || 'Connection failed');

/** Opens a peer under `id` (or a random one). Rejects with the PeerJS error (e.type 'unavailable-id' when taken). */
async function openPeer(id) {
  const Peer = await PeerClass();
  return new Promise((resolve, reject) => {
    const p = id ? new Peer(id, { debug: 0 }) : new Peer({ debug: 0 });
    const t = setTimeout(() => { reject(Object.assign(new Error('Could not reach the matchmaking service'), { type: 'network' })); p.destroy(); }, 12000);
    p.on('open', () => { clearTimeout(t); resolve(p); });
    p.on('error', (e) => { clearTimeout(t); reject(e); });
  });
}
/** Keeps a peer registered with the broker (it drops idle sockets now and then). */
function keepAlive(peer, isStopped) {
  peer.on('disconnected', () => {
    if (isStopped()) return;
    setTimeout(() => { if (!isStopped() && !peer.destroyed && peer.disconnected) try { peer.reconnect(); } catch { /* try again later */ } }, 1500);
  });
}
const parse = (d) => { if (typeof d !== 'string') return d && typeof d === 'object' ? d : null; try { return JSON.parse(d); } catch { return null; } };

// ---------------------------------------------------------------- joining (guest side)
/** A WebSocket look-alike over a data channel to the game with this code (used by NetClient). */
export class PeerSocket {
  constructor(code) {
    this.readyState = 0;
    this.onopen = this.onmessage = this.onclose = this.onerror = null;
    this.start(cleanCode(code));
  }
  async start(code) {
    try { this.peer = await openPeer(); } catch (e) { this.fail(describe(e)); return; }
    if (this.readyState === 3) { this.peer.destroy(); return; }
    this.peer.on('error', (e) => this.fail(describe(e)));
    const conn = this.conn = this.peer.connect(gamePeerId(code), { reliable: true, metadata: { kind: 'game' } });
    conn.on('open', () => { this.readyState = 1; this.onopen?.(); });
    conn.on('data', (d) => this.onmessage?.({ data: typeof d === 'string' ? d : JSON.stringify(d) }));
    conn.on('close', () => this.closed());
    conn.on('error', (e) => this.fail(describe(e)));
  }
  fail(why) {
    if (this.readyState === 3) return;
    this.reason = why;
    if (this.readyState < 1) this.onerror?.({ message: why });
    this.closed();
  }
  closed() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.();
    try { this.peer?.destroy(); } catch { /* ignore */ }
  }
  send(s) { if (this.readyState === 1) this.conn.send(s); }
  close() { this.closed(); }
}

// ---------------------------------------------------------------- hosting
/**
 * The game server, running in the host's page: the same rules as server.py. The world itself is the
 * host's own (getWorld gives { seed, type, mode, time, edits, name } when someone joins); the host
 * plays through `client`, a stand-in for NetClient, and receives everything guests do through it.
 */
export class HostServer {
  constructor({ getWorld, host, max = 8, onChange }) {
    this.getWorld = getWorld;
    this.max = max;
    this.onChange = onChange;
    this.players = new Map();
    this.nextId = 1;
    this.stopped = false;
    this.client = new HostClient(this);
    this.hostPlayer = {
      id: 0, name: host.name, color: host.color, skin: validSkin(host.skin), ready: true, host: true,
      state: { x: 0, y: 80, z: 0, yaw: 0, pitch: 0, sneak: false, held: 0, swim: false, hurt: 0 },
      send: (o) => this.client.emit(o.t, o),
    };
    this.players.set(0, this.hostPlayer);
  }

  /** Opens the game to others. Resolves with the join code. */
  async start() {
    for (let i = 0; i < 5 && !this.peer; i++) {
      const code = makeCode();
      try { this.peer = await openPeer(gamePeerId(code)); this.code = code; } catch (e) { if (e.type !== 'unavailable-id') throw new Error(describe(e)); }
    }
    if (!this.peer) throw new Error('Could not pick a join code, try again');
    if (this.stopped) { this.peer.destroy(); throw new Error('Stopped'); }
    keepAlive(this.peer, () => this.stopped);
    this.peer.on('error', () => { /* a guest that went away; nothing to do */ });
    this.peer.on('connection', (c) => this.accept(c));
    this.clock = setInterval(() => this.broadcast({ t: 'time', time: this.getWorld().time }, this.hostPlayer), 10000);
    return this.code;
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    clearInterval(this.clock);
    for (const p of this.players.values()) if (p.conn) { try { p.conn.close(); } catch { /* ignore */ } }
    try { this.peer?.destroy(); } catch { /* ignore */ }
    this.players.clear();
    this.players.set(0, this.hostPlayer);
    this.onChange?.();
  }

  get online() { return [...this.players.values()].filter((p) => p.ready); }

  accept(conn) {
    if (conn.metadata?.kind !== 'game') { conn.close(); return; }
    const p = {
      id: this.nextId++, name: 'Player', color: COLORS[this.nextId % COLORS.length], skin: null, ready: false, conn,
      state: { x: 0, y: 80, z: 0, yaw: 0, pitch: 0, sneak: false, held: 0, swim: false, hurt: 0 },
      send: (o) => { if (conn.open) try { conn.send(JSON.stringify(o)); } catch { /* closing */ } },
    };
    this.players.set(p.id, p);
    conn.on('data', (d) => { const m = parse(d); if (m) this.handle(p, m); });
    const drop = () => this.drop(p);
    conn.on('close', drop);
    conn.on('error', drop);
  }

  drop(p) {
    if (!this.players.has(p.id) || p.host) return;
    this.players.delete(p.id);
    if (p.ready) {
      this.broadcast({ t: 'leave', id: p.id });
      this.system(`${p.name} left the game`);
    }
    this.onChange?.();
  }

  kick(p, reason) {
    p.send({ t: 'kick', reason });
    setTimeout(() => { try { p.conn?.close(); } catch { /* ignore */ } }, 300);
  }

  broadcast(obj, exclude = null) { for (const p of this.players.values()) if (p.ready && p !== exclude) p.send(obj); }
  system(text) { this.broadcast({ t: 'chat', system: true, text }); }

  info(p) {
    const d = { id: p.id, name: p.name, color: p.color, ...p.state };
    if (p.skin) d.skin = p.skin;
    return d;
  }

  uniqueName(name) {
    name = String(name || '').replace(/[^\p{L}\p{N}_\- ]/gu, '').trim().slice(0, 16) || 'Player';
    const taken = new Set(this.online.map((q) => q.name.toLowerCase()));
    let out = name, n = 2;
    while (taken.has(out.toLowerCase())) out = `${name.slice(0, 13)}${n++}`;
    return out;
  }

  /** Messages from the host's own game (sent through `client`). */
  fromHost(msg) { if (msg.t !== 'hello') this.handle(this.hostPlayer, msg); }

  handle(p, msg) {
    const t = msg.t;
    if (t === 'hello' && !p.ready) {
      if (this.online.length >= this.max) { this.kick(p, 'This game is full'); return; }
      p.name = this.uniqueName(msg.name);
      if (/^#[0-9a-f]{6}$/i.test(String(msg.color || ''))) p.color = msg.color;
      p.skin = validSkin(msg.skin);
      p.ready = true;
      const w = this.getWorld();
      p.send({
        t: 'welcome', id: p.id, name: p.name, seed: w.seed, mode: w.mode, type: w.type, time: w.time, edits: w.edits,
        motd: `${this.hostPlayer.name}'s world`, world: w.name, version: VERSION,
        players: this.online.filter((q) => q !== p).map((q) => this.info(q)),
      });
      const j = { t: 'join', id: p.id, name: p.name, color: p.color };
      if (p.skin) j.skin = p.skin;
      this.broadcast(j, p);
      this.system(`${p.name} joined the game`);
      this.onChange?.();
    } else if (!p.ready) {
      // nothing before hello
    } else if (t === 'pos') {
      for (const k of ['x', 'y', 'z', 'yaw', 'pitch']) if (Number.isFinite(msg[k])) p.state[k] = msg[k];
      p.state.sneak = !!msg.sneak;
      p.state.swim = !!msg.swim;
      p.state.held = (msg.held | 0) || 0;
      p.state.hurt = (msg.hurt | 0) & 0xffff;
      this.broadcast({ t: 'pos', id: p.id, ...p.state }, p);
    } else if (t === 'skin') {
      p.skin = validSkin(msg.skin);
      this.broadcast({ t: 'skin', id: p.id, skin: p.skin }, p);
    } else if (t === 'block') {
      const x = msg.x | 0, y = msg.y | 0, z = msg.z | 0, id = msg.id | 0;
      if (y < 0 || y >= 128 || id < 0 || id >= 256) return;
      // The host's world records the edit (and saves it) when the host's game applies it.
      this.broadcast({ t: 'block', x, y, z, id, by: p.id }, p);
    } else if (t === 'chat') {
      const text = String(msg.text || '').slice(0, 256).trim();
      if (text) this.broadcast({ t: 'chat', from: p.name, color: p.color, text });
    } else if (t === 'swing') {
      this.broadcast({ t: 'swing', id: p.id }, p);
    } else if (t === 'settime') {
      const time = Number(msg.time);
      if (!Number.isFinite(time)) return;
      this.broadcast({ t: 'time', time: ((time % 1) + 1) % 1 });
      this.system(`${p.name} set the time`);
    } else if (t === 'ping') {
      p.send({ t: 'pong', ts: msg.ts });
    }
  }
}

function validSkin(s) {
  return typeof s === 'string' && s.startsWith('data:image/png;base64,') && s.length <= MAX_SKIN ? s : null;
}

/** What the host's game talks to in place of a NetClient. */
class HostClient {
  constructor(server) {
    this.server = server;
    this.handlers = {};
    this.id = 0;
    this.connected = true;
    this.lastPos = 0;
    this.hosting = true;
  }
  on(type, fn) { (this.handlers[type] ||= []).push(fn); return this; }
  emit(type, msg) { for (const fn of this.handlers[type] || []) fn(msg); }
  send(obj) { this.server.fromHost(obj); }
  sendPos(state) {
    const now = performance.now();
    if (now - this.lastPos < 100) return;
    this.lastPos = now;
    this.send({ t: 'pos', ...state });
  }
  close() { this.connected = false; this.server.stop(); }
}

// ---------------------------------------------------------------- friends
/**
 * Makes this player reachable under their friend tag while the game is open. Friends who check on
 * them get getStatus() ({ world, code, players } or nothing); someone who isn't a friend yet and
 * says hello is passed to onRequest (they just added this player).
 */
export class Presence {
  constructor({ getMe, getStatus, onRequest }) {
    this.getMe = getMe;
    this.getStatus = getStatus;
    this.onRequest = onRequest;
    this.peer = null;
    this.state = 'off'; // off | starting | on | taken | failed
  }

  async start() {
    this.stop();
    const me = this.getMe();
    if (!me?.tag) return;
    const token = this.token = {};
    this.state = 'starting';
    let peer;
    try { peer = await openPeer(userPeerId(me.name, me.tag)); } catch (e) {
      if (this.token !== token) return;
      // 'unavailable-id': this player is already online in another tab, which answers for them.
      this.state = e.type === 'unavailable-id' ? 'taken' : 'failed';
      return;
    }
    if (this.token !== token) { peer.destroy(); return; }
    this.peer = peer;
    this.state = 'on';
    keepAlive(peer, () => this.peer !== peer);
    peer.on('error', () => { /* a caller that went away */ });
    peer.on('connection', (c) => {
      if (c.metadata?.kind !== 'presence') { c.close(); return; }
      c.on('open', () => {
        const me2 = this.getMe();
        c.send(JSON.stringify({ t: 'status', name: me2.name, tag: me2.tag, color: me2.color, ...(this.getStatus() || {}) }));
        const from = c.metadata.from;
        if (from && typeof from.name === 'string' && /^\d{4}$/.test(from.tag)) this.onRequest?.({ name: from.name.slice(0, 16), tag: from.tag, color: /^#[0-9a-f]{6}$/i.test(from.color) ? from.color : '#4a90d9' });
        setTimeout(() => { try { c.close(); } catch { /* ignore */ } }, 2000);
      });
    });
  }

  stop() {
    this.token = null;
    if (this.peer) { try { this.peer.destroy(); } catch { /* ignore */ } }
    this.peer = null;
    this.state = 'off';
  }
}

let probe = null;
const pending = new Map(); // peer id -> settle(false) for checks waiting on an answer
async function probePeer() {
  if (probe && !probe.destroyed && !probe.disconnected) return probe;
  if (probe) { try { probe.destroy(); } catch { /* ignore */ } }
  probe = null;
  const p = await openPeer();
  p.on('error', (e) => {
    // "Could not connect to peer <id>": that friend is offline.
    if (e.type === 'peer-unavailable') for (const [id, settle] of pending) if (String(e.message).includes(id)) settle(null);
  });
  probe = p;
  return p;
}

/**
 * Asks a friend whether they're online. Resolves their status ({ name, tag, color, world, code,
 * players }) or null if they're offline. `me` is sent along so they learn who added them.
 */
export async function checkFriend(friend, me, timeoutMs = 7000) {
  let p;
  try { p = await probePeer(); } catch { return null; }
  const id = userPeerId(friend.name, friend.tag);
  return new Promise((resolve) => {
    let done = false;
    const conn = p.connect(id, { reliable: true, metadata: { kind: 'presence', from: me ? { name: me.name, tag: me.tag, color: me.color } : null } });
    const settle = (v) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      pending.delete(id);
      try { conn.close(); } catch { /* ignore */ }
      resolve(v);
    };
    const timer = setTimeout(() => settle(null), timeoutMs);
    pending.set(id, settle);
    conn.on('data', (d) => { const m = parse(d); if (m && m.t === 'status') settle(m); });
    conn.on('error', () => settle(null));
    conn.on('close', () => settle(null));
  });
}
