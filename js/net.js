// Multiplayer client (WebSocket JSON protocol spoken by server.py) and remote player avatars.
import * as THREE from 'three';
import { buildFigure, makeSkinTexture, defaultSkin, loadSkinCanvas, SKIN_W, SKIN_H } from './skin.js';
import { PeerSocket, cleanCode } from './p2p.js';

/** "host:port", "ws://host:port" or "http://host:port" -> ws URL of the game socket. */
export function toSocketUrl(address) {
  let a = String(address || '').trim();
  if (!a) a = location.host;
  if (/^https?:\/\//i.test(a)) a = a.replace(/^http/i, 'ws');
  if (!/^wss?:\/\//i.test(a)) a = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${a}`;
  const u = new URL(a);
  if (!u.port && !/^wss?:\/\/[^/]+:\d+/.test(a)) u.port = '8080';
  u.pathname = '/ws';
  return u.toString();
}

/** "host:port" -> http URL of the server's /api/info. */
export function toInfoUrl(address) {
  const ws = toSocketUrl(address);
  return ws.replace(/^ws/, 'http').replace(/\/ws$/, '/api/info');
}

/** Queries a server's status. Resolves { ok, info, ms } (never rejects). */
export async function pingServer(address, timeoutMs = 2500) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  const t0 = performance.now();
  try {
    const r = await fetch(toInfoUrl(address), { signal: ctrl.signal, cache: 'no-store' });
    const info = await r.json();
    return { ok: info && info.game === 'Blockhaven', info, ms: Math.round(performance.now() - t0) };
  } catch {
    return { ok: false, info: null, ms: 0 };
  } finally {
    clearTimeout(t);
  }
}

/** Is this page served by a Blockhaven server (server.py)? Resolves the info or null. */
export async function detectHost() {
  // Static hosts (GitHub Pages and the like) have no server.py behind them.
  if (location.protocol === 'file:' || /\.github\.io$/i.test(location.hostname)) return null;
  const r = await pingServer(location.host, 1500);
  return r.ok ? r.info : null;
}

export class NetClient {
  /** address: a server's "host:port", or "code:ABC123" for a game hosted in someone's browser. */
  constructor(address) {
    const m = /^code:(.+)$/i.exec(String(address || ''));
    this.code = m ? cleanCode(m[1]) : null;
    this.url = this.code ? null : toSocketUrl(address);
    this.ws = null;
    this.handlers = {};
    this.id = 0;
    this.connected = false;
    this.lastPos = 0;
  }

  on(type, fn) { (this.handlers[type] ||= []).push(fn); return this; }
  emit(type, msg) { for (const fn of this.handlers[type] || []) fn(msg); }

  /** Connects and says hello. Resolves with the welcome message. */
  connect(hello, timeoutMs = this.code ? 20000 : 6000) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const fail = (why) => { if (!settled) { settled = true; reject(new Error(why)); } };
      const timer = setTimeout(() => { fail('Connection timed out'); try { this.ws.close(); } catch { /* ignore */ } }, timeoutMs);
      try { this.ws = this.code ? new PeerSocket(this.code) : new WebSocket(this.url); } catch (e) { clearTimeout(timer); fail(e.message); return; }
      this.ws.onopen = () => { this.send({ t: 'hello', ...hello }); };
      this.ws.onerror = (ev) => { clearTimeout(timer); fail(ev?.message || 'Could not reach the server'); };
      this.ws.onclose = () => {
        clearTimeout(timer);
        const was = this.connected;
        this.connected = false;
        fail('Connection closed');
        if (was) this.emit('disconnect', {});
      };
      this.ws.onmessage = (ev) => {
        let msg;
        try { msg = JSON.parse(ev.data); } catch { return; }
        if (msg.t === 'welcome') {
          this.id = msg.id;
          this.connected = true;
          clearTimeout(timer);
          if (!settled) { settled = true; resolve(msg); }
        } else if (msg.t === 'kick') {
          clearTimeout(timer);
          fail(msg.reason || 'Kicked');
          this.emit('kick', msg);
        }
        this.emit(msg.t, msg);
      };
    });
  }

  send(obj) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(obj));
  }

  /** Position updates, throttled to 10 Hz. */
  sendPos(state) {
    const now = performance.now();
    if (now - this.lastPos < 100) return;
    this.lastPos = now;
    this.send({ t: 'pos', ...state });
  }

  close() {
    this.connected = false;
    if (this.ws) { this.ws.onclose = null; this.ws.close(); }
  }
}

// ---------------------------------------------------------------------------
// Player avatars (other players, your own third-person view and the skin editor's model)
// ---------------------------------------------------------------------------
function nameTag(name, color) {
  const c = document.createElement('canvas');
  const g = c.getContext('2d');
  g.font = 'bold 28px system-ui, sans-serif';
  const w = Math.ceil(g.measureText(name).width) + 24;
  c.width = w; c.height = 40;
  g.font = 'bold 28px system-ui, sans-serif';
  g.fillStyle = 'rgba(0,0,0,0.45)';
  g.fillRect(0, 0, w, 40);
  g.fillStyle = color;
  g.fillRect(0, 36, w, 4);
  g.fillStyle = '#fff';
  g.textBaseline = 'middle';
  g.fillText(name, 12, 19);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  s.scale.set(w / 100, 0.4, 1);
  s.renderOrder = 10;
  return s;
}

const wrapA = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const ease = (k, dt) => 1 - Math.exp(-dt * k);
const smooth01 = (t) => t * t * (3 - 2 * t);

/**
 * A swing in three beats: the arm draws back and up (wind-up), strikes down past the target, then
 * settles. p runs 0..1 over the swing; returns the arm's pitch offset and how hard it's striking.
 */
function swingCurve(p) {
  if (p <= 0 || p >= 1) return [0, 0];
  if (p < 0.28) { const t = smooth01(p / 0.28); return [-0.5 - 1.6 * t, 0]; }
  if (p < 0.55) { const t = (p - 0.28) / 0.27; const e = t * t; return [-2.1 + 2.4 * e, Math.sin(t * Math.PI)]; }
  const t = smooth01((p - 0.55) / 0.45);
  return [0.3 * (1 - t), 0];
}

export class Avatar {
  /** info: { id, name, color, skin? }; opts.canvas: share a skin canvas (the editor paints into it). */
  constructor(info, opts = {}) {
    this.id = info.id;
    this.name = info.name;
    this.color = info.color || '#4a90d9';
    this.canvas = opts.canvas || defaultSkin(this.color);
    this.texture = makeSkinTexture(this.canvas);
    const fig = buildFigure(this.texture, { shadows: opts.shadows !== false });
    Object.assign(this, { root: fig.root, torso: fig.torso, bodyMesh: fig.body, head: fig.head, armL: fig.armL, armR: fig.armR, legL: fig.legL, legR: fig.legR, handR: fig.handR });
    this.meshes = fig.meshes;
    this.materials = fig.materials;
    this.custom = false;
    if (info.skin) this.setSkin(info.skin);
    this.held = 0;
    this.heldMesh = null;
    this.tag = nameTag(this.name, this.color);
    this.tag.position.y = 2.25;
    this.root.add(this.tag);
    this.pos = new THREE.Vector3(info.x || 0, info.y || 0, info.z || 0);
    this.target = this.pos.clone();
    this.yaw = info.yaw || 0; this.targetYaw = this.yaw;
    this.pitch = 0; this.targetPitch = 0;
    this.sneak = false; this.swim = false;
    this.walk = 0; this.amp = 0;
    this.swing = 0;
    this.bodyYaw = this.yaw;          // the body turns toward where it walks; the head toward where it looks
    this.prevPos = this.pos.clone();  // movement is measured from the last drawn position
    this.vx = 0; this.vz = 0; this.vy = 0;
    this.anim = { sneak: 0, swim: 0, air: 0, land: 0, hurt: 0, lean: 0, turn: 0, sprint: 0, clock: Math.random() * 10 };
    this.hurtCount = info.hurt || 0;
    this.root.position.copy(this.pos);
  }

  /** Wears a skin given as a PNG data URL (falls back to the default outfit if it won't load). */
  async setSkin(data) {
    this.skinData = data;
    const c = data ? await loadSkinCanvas(data) : null;
    if (this.skinData !== data) return; // a newer skin arrived while this one loaded
    const g = this.canvas.getContext('2d');
    g.clearRect(0, 0, SKIN_W, SKIN_H);
    g.drawImage(c || defaultSkin(this.color), 0, 0);
    this.custom = !!c;
    this.texture.needsUpdate = true;
  }

  set(state) {
    this.target.set(state.x, state.y, state.z);
    this.targetYaw = state.yaw; this.targetPitch = state.pitch;
    this.sneak = !!state.sneak;
    this.swim = !!state.swim;
    if (state.hurt !== undefined && state.hurt !== this.hurtCount) { this.hurtCount = state.hurt; this.hurt(); }
    if (state.held !== undefined) this.setHeld(state.held || 0);
  }

  /** A flinch, as when hit. */
  hurt() { this.anim.hurt = 1; }

  /** Shows the item in the right hand (built by Avatar.makeHeld, which the game provides). */
  setHeld(id) {
    if (id === this.held) return;
    this.held = id;
    if (this.heldMesh) {
      this.handR.remove(this.heldMesh);
      this.heldMesh.traverse((o) => { if (o.material) o.material.dispose(); });
      this.heldMesh = null;
    }
    if (id && Avatar.makeHeld) {
      this.heldMesh = Avatar.makeHeld(id);
      if (this.heldMesh) this.handR.add(this.heldMesh);
    }
    this.equip = 0;
  }

  update(dt, light) {
    if (Avatar.lightAt) light = Avatar.lightAt(this.pos, light);
    dt = Math.max(dt, 1e-3);
    const k = ease(12, dt);
    if (this.pos.distanceToSquared(this.target) > 64) { this.pos.copy(this.target); this.prevPos.copy(this.target); }
    else this.pos.lerp(this.target, k);
    this.yaw += wrapA(this.targetYaw - this.yaw) * k;
    this.pitch += (this.targetPitch - this.pitch) * k;

    // Velocity from how far the model actually moved since the last frame (smoothed against jitter).
    if (this.pos.distanceToSquared(this.prevPos) > 4) this.prevPos.copy(this.pos); // teleported / view switched
    const sk = ease(10, dt);
    this.vx += ((this.pos.x - this.prevPos.x) / dt - this.vx) * sk;
    this.vz += ((this.pos.z - this.prevPos.z) / dt - this.vz) * sk;
    this.vy += ((this.pos.y - this.prevPos.y) / dt - this.vy) * sk;
    this.prevPos.copy(this.pos);
    this.root.position.copy(this.pos);
    this.animate(dt, { vx: this.vx, vz: this.vz, vy: this.vy, sneak: this.sneak, swim: this.swim }, light);
  }

  /**
   * Poses the model from how it's moving: { vx, vz, vy } in blocks/s, sneak, swim. Everything eases
   * toward its target so the motion never snaps: walking strides grow with speed, sprinting leans
   * in, turning leans into the turn, a hard landing dips the knees, a hit makes it flinch.
   */
  animate(dt, m, light = 1) {
    const A = this.anim;
    A.clock += dt;
    const speed = Math.hypot(m.vx, m.vz);

    // Body facing: turn toward the direction of travel; walking backwards keeps facing forwards
    // (the legs run in reverse); the head may twist up to 50 degrees off the body, then drags it round.
    let back = false;
    const before = this.bodyYaw;
    if (speed > 0.6 && !m.swim) {
      let moveYaw = Math.atan2(-m.vx, -m.vz);
      if (Math.abs(wrapA(moveYaw - this.yaw)) > Math.PI * 0.6) { moveYaw += Math.PI; back = true; }
      this.bodyYaw += wrapA(moveYaw - this.bodyYaw) * ease(9, dt);
    } else {
      this.bodyYaw += wrapA(this.yaw - this.bodyYaw) * ease(m.swim ? 6 : 1.5, dt);
    }
    const NECK = 0.87;
    const twist = wrapA(this.yaw - this.bodyYaw);
    if (twist > NECK) this.bodyYaw = this.yaw - NECK;
    else if (twist < -NECK) this.bodyYaw = this.yaw + NECK;
    this.bodyYaw = wrapA(this.bodyYaw);
    const turnRate = wrapA(this.bodyYaw - before) / dt;

    // Smoothed states.
    A.sneak += ((m.sneak ? 1 : 0) - A.sneak) * ease(14, dt);
    A.swim += ((m.swim && speed > 0.4 ? 1 : 0) - A.swim) * ease(6, dt);
    const airT = Math.min(1, Math.abs(m.vy) / 6) * (1 - A.swim);
    // A hard landing: falling fast, then suddenly not.
    if (A.lastVy < -5 && m.vy > -1.5) A.land = Math.min(1, Math.max(A.land, -A.lastVy / 12));
    A.lastVy = m.vy;
    A.land = Math.max(0, A.land - dt * 3.2);
    A.air += (airT - A.air) * ease(10, dt);
    A.sprint += ((speed > 5 && !m.sneak ? 1 : 0) - A.sprint) * ease(5, dt);
    A.turn += (Math.max(-1, Math.min(1, turnRate / 6)) - A.turn) * ease(8, dt);
    A.hurt = Math.max(0, A.hurt - dt * 2.5);

    // Walk cycle: stride length sets the pace; the swing grows with speed (a sprint swings widest).
    this.walk += speed * dt * 0.62 * (back ? -1 : 1);
    const ampT = Math.min(1, speed / 5.6) * (0.9 + A.sprint * 0.2) * (1 - A.swim);
    this.amp += (ampT - this.amp) * ease(10, dt);
    const amp = this.amp, ph = this.walk * Math.PI;
    const sw = Math.sin(ph), swArm = Math.sin(ph - 0.35); // arms trail the legs a touch
    const bob = (1 - Math.cos(ph * 2)) * 0.5;               // twice per stride: once per footfall
    const land = A.land > 0 ? Math.sin(Math.min(1, (1 - A.land) * 1.4) * Math.PI) * A.land : 0;

    // Root: bounce, crouch, landing dip; turned to face the body yaw.
    this.root.rotation.y = this.bodyYaw + Math.PI; // camera yaw looks down -Z, the model faces +Z
    this.root.position.set(this.pos.x, this.pos.y + bob * 0.055 * amp - A.sneak * 0.14 - land * 0.16 - A.swim * 0.5, this.pos.z);

    // Torso: leans forward when sprinting, sneaking or landing; swims flat; rolls into turns and sways
    // with the stride; a hit rocks it back.
    const T = this.torso;
    T.rotation.order = 'YXZ';
    T.rotation.x = A.sprint * 0.18 * amp + A.sneak * 0.45 + land * 0.35 + A.swim * 1.35 - A.hurt * 0.3 + A.air * 0.05;
    T.rotation.z = -A.turn * 0.12 * (0.3 + amp) + sw * 0.035 * amp;
    T.position.z = A.sneak * -0.04;
    const [swingA, strike] = swingCurve(1 - this.swing);
    T.rotation.y = -strike * 0.22 + (swingA < -0.5 ? (swingA + 0.5) * 0.06 : 0) + sw * amp * 0.1; // shoulders counter-rotate with the stride
    // Breathing.
    const breath = Math.sin(A.clock * 1.6 + (Number(this.id) || 0)) * (1 - amp);
    this.bodyMesh.scale.set(1, 1, 1 + breath * 0.012);

    // Head: looks where the player looks, cancelling the torso's own tilt so the gaze stays level.
    this.head.rotation.order = 'YXZ';
    this.head.rotation.y = wrapA(this.yaw - this.bodyYaw) - T.rotation.y;
    this.head.rotation.x = -this.pitch - T.rotation.x + bob * 0.04 * amp - A.swim * 0.35;
    this.head.rotation.z = -T.rotation.z * 0.6 + A.hurt * 0.15;

    // Legs: stride, tuck in the air, flutter when swimming, brace when sneaking or landing.
    const kick = Math.sin(A.clock * 9) * 0.35 * A.swim;
    // (Swimming, the legs trail straight out behind the body.)
    this.legL.rotation.x = sw * amp - A.air * 0.3 - land * 0.25 + kick + A.swim * 1.35;
    this.legR.rotation.x = -sw * amp + A.air * 0.35 - land * 0.25 - kick + A.swim * 1.35;
    this.legL.rotation.z = 0.02 + land * 0.06 + A.sneak * 0.04; this.legR.rotation.z = -0.02 - land * 0.06 - A.sneak * 0.04;
    this.legL.position.z = this.legR.position.z = -A.sneak * 0.07;

    // Arms: swing against the legs, hang down while the torso leans, stroke when swimming, lift in
    // the air; the right arm holds whatever is in hand and swings with the wind-up curve above.
    this.swing = Math.max(0, this.swing - dt * 3.5);
    this.equip = Math.min(1, (this.equip ?? 1) + dt * 5);
    const hold = this.held ? 0.32 * smooth01(this.equip) : 0;
    const lean = T.rotation.x * (1 - A.swim);           // keep arms hanging toward the ground
    const stroke = A.swim ? Math.sin(A.clock * 3.2) : 0;
    const idle = breath * 0.03;
    this.armL.rotation.x = -swArm * amp * 0.85 - A.air * 0.25 - lean * 0.85 + land * 0.4 + A.swim * (-2.6 + stroke * 0.7);
    this.armL.rotation.z = 0.05 + A.air * 0.3 + land * 0.35 + idle + A.swim * (0.4 + stroke * 0.3) + A.hurt * 0.3;
    this.armR.rotation.x = swArm * amp * (this.held ? 0.45 : 0.85) - hold + swingA - A.air * 0.25 - lean * 0.85 + land * 0.4 + A.swim * (-2.6 - stroke * 0.7);
    this.armR.rotation.z = -0.05 - A.air * 0.3 - land * 0.35 - idle + strike * 0.2 - A.swim * (0.4 + stroke * 0.3) - A.hurt * 0.3;
    this.armR.rotation.y = -strike * 0.35;

    // Lighting (and a red flash when hit).
    const l = Math.pow(light, 2.2) * 0.9 + 0.1;
    const red = A.hurt * 0.55;
    for (const mat of this.materials) mat.color.setRGB(l, l * (1 - red), l * (1 - red));
    if (this.heldMesh) this.heldMesh.traverse((o) => { if (o.material) o.material.color.setScalar(Math.min(1.2, l * 1.15)); });
  }

  dispose() {
    this.texture.dispose();
    for (const m of this.materials) m.dispose();
    for (const m of this.meshes) m.geometry.dispose();
    this.tag.material.map.dispose();
    this.tag.material.dispose();
  }
}

export class RemotePlayers {
  constructor(scene, world) {
    this.scene = scene;
    this.world = world;
    this.group = new THREE.Group();
    scene.add(this.group);
    this.map = new Map();
  }

  add(info) {
    if (this.map.has(info.id)) return this.map.get(info.id);
    const a = new Avatar(info);
    this.map.set(info.id, a);
    this.group.add(a.root);
    return a;
  }

  remove(id) {
    const a = this.map.get(id);
    if (!a) return;
    this.group.remove(a.root);
    a.dispose();
    this.map.delete(id);
  }

  setPos(msg) { const a = this.map.get(msg.id); if (a) a.set(msg); }
  swing(id) { const a = this.map.get(id); if (a) a.swing = 1; }
  setSkin(id, skin) { const a = this.map.get(id); if (a) a.setSkin(skin); }
  list() { return [...this.map.values()].map((a) => ({ id: a.id, name: a.name, color: a.color })); }

  update(dt) {
    for (const a of this.map.values()) a.update(dt, this.world.lightAt(a.pos.x, a.pos.y + 1.6, a.pos.z));
  }

  clear() { for (const id of [...this.map.keys()]) this.remove(id); }
}
