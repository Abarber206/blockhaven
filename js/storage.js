// Local persistence: settings, profile, saved worlds, server list and friends (localStorage).

const K = {
  settings: 'blockhaven.settings.v2',
  profile: 'blockhaven.profile.v1',
  worlds: 'blockhaven.worlds.v1',
  world: (id) => `blockhaven.world.${id}`,
  servers: 'blockhaven.servers.v1',
  friends: 'blockhaven.friends.v1',
  friendRequests: 'blockhaven.friendrequests.v1',
  skins: 'blockhaven.skins.v1',
};

function read(key, fallback) {
  try {
    const v = localStorage.getItem(key);
    return v ? JSON.parse(v) : fallback;
  } catch { return fallback; }
}
function write(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
}

export const DEFAULT_SETTINGS = {
  renderDistance: 6, fov: 70, sensitivity: 1, invertY: false,
  volume: 0.7, sfx: 1, creature: 1, ambient: 0.6, music: 0.5,
  autoJump: true, bobbing: true, shadows: true, clouds: true, guiScale: 1,
  showCoords: true, showFps: false,
};

export function loadSettings() {
  const s = { ...DEFAULT_SETTINGS, ...read(K.settings, {}) };
  // migrate from v1
  if (!localStorage.getItem(K.settings)) Object.assign(s, read('blockhaven.settings.v1', {}));
  delete s.creative;
  return s;
}
export const saveSettings = (s) => write(K.settings, s);

const COLORS = ['#e05a47', '#4a90d9', '#5cb85c', '#f0ad4e', '#9b59b6', '#1abc9c', '#e67e22', '#ec6fa8'];
// The profile's tag (4 digits) makes the player's friend tag, Name#1234, unique enough that two
// players called Alex never collide.
const newTag = () => String(1000 + Math.floor(Math.random() * 9000));
export function loadProfile() {
  const p = read(K.profile, null);
  if (p && p.name) {
    if (!/^\d{4}$/.test(p.tag || '')) { p.tag = newTag(); write(K.profile, p); }
    return p;
  }
  const fresh = { name: `Player${Math.floor(100 + Math.random() * 900)}`, color: COLORS[Math.floor(Math.random() * COLORS.length)], tag: newTag() };
  write(K.profile, fresh);
  return fresh;
}
export const saveProfile = (p) => write(K.profile, p);
export const PROFILE_COLORS = COLORS;

// ---------------------------------------------------------------- skins
// The wardrobe: [{ id, name, data }] where data is a 64x64 PNG data URL. The profile's skinId says
// which one the player wears (none: the default outfit in their colour) and profile.skin holds its
// picture, ready to send to a server.
export const loadSkins = () => read(K.skins, []);
export const saveSkins = (list) => write(K.skins, list);

// ---------------------------------------------------------------- worlds
export function listWorlds() {
  return read(K.worlds, []).sort((a, b) => (b.lastPlayed || 0) - (a.lastPlayed || 0));
}
export function getWorldMeta(id) { return read(K.worlds, []).find((w) => w.id === id) || null; }

function putMeta(meta) {
  const all = read(K.worlds, []).filter((w) => w.id !== meta.id);
  all.push(meta);
  write(K.worlds, all);
}

/** opts: { name, seed (text), mode, type, difficulty, animals } */
export function createWorld(opts) {
  const id = `w${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;
  const meta = {
    id,
    name: (opts.name || 'New World').slice(0, 32),
    seed: String(opts.seed || Math.floor(Math.random() * 1e9)),
    mode: opts.mode === 'creative' ? 'creative' : 'survival',
    type: opts.type === 'flat' ? 'flat' : 'default',
    difficulty: ['peaceful', 'normal'].includes(opts.difficulty) ? opts.difficulty : 'normal',
    animals: opts.animals !== false,
    created: Date.now(),
    lastPlayed: Date.now(),
  };
  putMeta(meta);
  return meta;
}

export function updateWorldMeta(id, patch) {
  const m = getWorldMeta(id);
  if (!m) return null;
  Object.assign(m, patch);
  putMeta(m);
  return m;
}

export function deleteWorld(id) {
  write(K.worlds, read(K.worlds, []).filter((w) => w.id !== id));
  try { localStorage.removeItem(K.world(id)); } catch { /* ignore */ }
}

/** Saved state: { edits, player, inventory, time, spawn } */
export const loadWorldData = (id) => read(K.world(id), null);
export function saveWorldData(id, data) {
  const ok = write(K.world(id), data);
  updateWorldMeta(id, { lastPlayed: Date.now() });
  return ok;
}

export function worldSizeKB(id) {
  try { return Math.round(((localStorage.getItem(K.world(id)) || '').length * 2) / 1024); } catch { return 0; }
}

/** File in the format server.py reads from worlds/<name>.json. */
export function exportWorldFile(id) {
  const meta = getWorldMeta(id);
  const data = loadWorldData(id) || {};
  return {
    name: meta.name.replace(/[^\w-]/g, '_') || 'world',
    seed: meta.seed, mode: meta.mode, type: meta.type,
    time: data.time ?? 0.07, created: Math.floor(meta.created / 1000), edits: data.edits || {},
  };
}

export function importWorldFile(obj) {
  if (!obj || typeof obj !== 'object' || !('seed' in obj)) throw new Error('Not a Blockhaven world file');
  const meta = createWorld({ name: obj.name || 'Imported World', seed: obj.seed, mode: obj.mode, type: obj.type });
  saveWorldData(meta.id, { edits: obj.edits || {}, time: obj.time ?? 0.07 });
  return meta;
}

// ---------------------------------------------------------------- servers & friends
export const listServers = () => read(K.servers, []);
export const saveServers = (list) => write(K.servers, list);
export const listFriends = () => read(K.friends, []);
export const saveFriends = (list) => write(K.friends, list);
/** People who added this player as a friend: [{ name, tag, color, at }]. */
export const listFriendRequests = () => read(K.friendRequests, []);
export const saveFriendRequests = (list) => write(K.friendRequests, list);
