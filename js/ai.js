// Animal behaviour: perception, goal selection, path following and steering.
//
// Every few ticks each animal re-decides its goal by priority:
//   panic (hurt / herd alarm) > fear (shy animals, prey near bears) > anger (bears) >
//   mating > tempted by food > baby following a parent > leaving water > regrouping with the herd >
//   idle behaviours (wander, graze, peck, sniff, sit up, look around, rest at night).
// Goals that move use A* paths (pathfind.js) that are smoothed while followed, with stuck
// detection and repathing. A per-tick node budget keeps pathfinding from hitching the frame.
import { SOLID, B, IS_WATER } from './world.js';
import { Navigator } from './pathfind.js';
import { moveBody } from './physics.js';

const TAU = Math.PI * 2;
const rnd = (a, b) => a + Math.random() * (b - a);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const angleDiff = (a, b) => { let d = (b - a) % TAU; if (d > Math.PI) d -= TAU; if (d < -Math.PI) d += TAU; return d; };

export const LOVE_TICKS = 600;
export const BREED_COOLDOWN = 6000;
export const GROW_TICKS = 12000;
const PATH_BUDGET = 1400; // A* nodes per tick for all animals together
const JUMP = 0.52; // clears one block: gravity is applied before the first move
const CLIMBABLE = new Set([B.LOG, B.BIRCH_LOG, B.SPRUCE_LOG, B.LEAVES, B.BIRCH_LEAVES, B.SPRUCE_LEAVES]);
const LEAFY = new Set([B.LEAVES, B.BIRCH_LEAVES, B.SPRUCE_LEAVES]);
const PERCH_GROUND = new Set([B.GRASS, B.SNOWY_GRASS, B.DIRT, B.SAND, B.SNOW, B.GRAVEL]);

/** Goals that come from the idle picker; anything else is a reaction and can end at once. */
const IDLE = new Set(['idle', 'wander', 'graze', 'peck', 'sniff', 'sit', 'look', 'rest']);

export function initBrain(m) {
  m.goal = 'idle';
  m.goalT = rnd(20, 80);
  m.think = Math.floor(rnd(0, 8));
  m.headYaw = 0;
  m.lookAt = null;
  m.lookT = 0;
  m.glance = 0;
  m.threat = null;
  m.panic = 0;
  m.nav = null;
  m.love = 0;
  m.loveCd = 0;
  m.mate = null;
  m.calm = 0;
  m.anger = 0;
  m.lunge = 0;
  m.rear = 0;
  m.cling = 0;
  m.hop = 0;
  m.moveSpeed = 0;
  m.wantYaw = m.yaw;
  m.leader = null;
}

export class Brain {
  constructor(em) {
    this.em = em;
    this.nav = new Navigator(em.world);
    this.budget = PATH_BUDGET;
  }

  beginTick() { this.budget = PATH_BUDGET; }

  // ------------------------------------------------------------------ helpers
  hc(m) { return Math.max(1, Math.ceil(m.h - 0.15)); }

  /** Bodies wider than a block plan with a 2x2 footprint whose corner cell is (x, z). */
  wide(m) { return m.w > 1; }

  cell(m) {
    const o = this.wide(m) ? 0.5 : 0;
    return { x: Math.floor(m.pos.x - o), y: Math.floor(m.pos.y + 0.05), z: Math.floor(m.pos.z - o) };
  }

  playerInfo() {
    const p = this.em.player;
    if (!p) return null;
    return p;
  }

  setGoal(m, g, t = 200) {
    if (m.goal !== g) { m.goal = g; m.nav = null; }
    m.goalT = t;
  }

  /** Same-species animals near m. */
  kin(m, r, adultsOnly = false) {
    const out = [];
    for (const o of this.em.mobs) {
      if (o === m || o.dead || o.type !== m.type || (adultsOnly && o.baby)) continue;
      if (Math.abs(o.pos.x - m.pos.x) > r || Math.abs(o.pos.z - m.pos.z) > r) continue;
      out.push(o);
    }
    return out;
  }

  nearest(list, m) {
    let best = null, bd = Infinity;
    for (const o of list) {
      const d = Math.hypot(o.pos.x - m.pos.x, o.pos.z - m.pos.z);
      if (d < bd) { bd = d; best = o; }
    }
    return best ? { mob: best, dist: bd } : null;
  }

  /** Makes nearby animals of the same kind (and prey, if a predator is the threat) bolt from (x, z). */
  alarm(m, x, z, r = 10, ticks = 80) {
    for (const o of this.em.mobs) {
      if (o === m || o.dead || o.spec.flying) continue;
      if (o.type !== m.type) continue;
      if (o.spec.neutral && !o.baby) continue; // grown bears don't spook; they come to fight
      if (Math.hypot(o.pos.x - m.pos.x, o.pos.z - m.pos.z) > r) continue;
      o.panic = Math.max(o.panic, ticks * rnd(0.7, 1.2));
      o.threat = { x, z };
      o.think = 0;
    }
  }

  // ------------------------------------------------------------------ targets
  /** A dry spot to wander to, biased toward `bias` (an angle) when given. */
  wanderSpot(m, r0, r1, bias = null, spread = Math.PI) {
    const hc = this.hc(m), c = this.cell(m);
    for (let i = 0; i < 8; i++) {
      const a = bias === null ? Math.random() * TAU : bias + rnd(-spread, spread);
      const d = rnd(r0, r1);
      const x = Math.floor(m.pos.x + Math.sin(a) * d), z = Math.floor(m.pos.z + Math.cos(a) * d);
      const y = this.nav.surface(x, c.y, z, hc, 3, 4, true, this.wide(m));
      if (y !== null) return { x, y, z };
    }
    return null;
  }

  /** The best reachable-looking spot away from a threat. */
  fleeSpot(m, tx, tz, r0 = 8, r1 = 13) {
    const hc = this.hc(m), c = this.cell(m);
    const away = Math.atan2(m.pos.x - tx, m.pos.z - tz);
    let best = null, bestScore = -Infinity;
    for (let i = 0; i < 9; i++) {
      const a = away + (i - 4) * 0.32 + rnd(-0.1, 0.1), d = rnd(r0, r1);
      const x = Math.floor(m.pos.x + Math.sin(a) * d), z = Math.floor(m.pos.z + Math.cos(a) * d);
      const y = this.nav.surface(x, c.y, z, hc, 3, 4, false, this.wide(m));
      if (y === null) continue;
      const wet = (this.wide(m) ? this.nav.standWide(x, y, z, hc) : this.nav.stand(x, y, z, hc)) === 2;
      const score = Math.hypot(x - tx, z - tz) - Math.abs(y - c.y) * 0.8 - (wet ? 6 : 0) - Math.abs(i - 4) * 0.4;
      if (score > bestScore) { bestScore = score; best = { x, y, z }; }
    }
    return best;
  }

  /** Nearest dry land cell from water. */
  shoreSpot(m) {
    const hc = this.hc(m), c = this.cell(m);
    for (let r = 1; r <= 8; r++) {
      let best = null, bd = Infinity;
      for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
        const y = this.nav.surface(c.x + dx, c.y, c.z + dz, hc, 2, 2, true, this.wide(m));
        if (y === null) continue;
        const d = dx * dx + dz * dz;
        if (d < bd) { bd = d; best = { x: c.x + dx, y, z: c.z + dz }; }
      }
      if (best) return best;
    }
    return null;
  }

  /** Nearest tree trunk cell next to a standable spot, for squirrels. */
  treeSpot(m, r = 9) {
    const c = this.cell(m), w = this.em.world;
    let best = null, bd = Infinity;
    for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) {
      const x = c.x + dx, z = c.z + dz;
      for (let dy = -2; dy <= 2; dy++) {
        const id = w.getBlock(x, c.y + dy, z);
        if (id !== B.LOG && id !== B.BIRCH_LOG && id !== B.SPRUCE_LOG) continue;
        const d = dx * dx + dz * dz;
        if (d < bd) { bd = d; best = { x, y: c.y + dy, z }; }
        break;
      }
    }
    return best;
  }

  // ------------------------------------------------------------------ navigation
  /** Starts (or keeps) a path toward (x, y, z). Returns false if it can't be planned this tick. */
  navTo(m, x, y, z, speed, near = 0, maxNodes = 320) {
    const nv = m.nav;
    if (nv && nv.goal.x === x && nv.goal.z === z && Math.abs(nv.goal.y - y) <= 1 && !nv.stale) { nv.speed = speed; return true; }
    if (this.budget <= 0) { m.nav = { pending: true, goal: { x, y, z }, speed, path: [], i: 0 }; return false; }
    const c = this.cell(m);
    const r = this.nav.find(c.x, c.y, c.z, x, y, z, { hc: this.hc(m), maxNodes, near, waterCost: m.inWater ? 0.5 : 4, wide: this.wide(m) });
    this.budget -= r ? r.nodes + 10 : 10;
    m.nav = { goal: { x, y, z }, speed, path: r ? r.path : [], i: 0, complete: r ? r.complete : false, best: Infinity, still: 0, retries: (nv && nv.retries) || 0 };
    return true;
  }

  /**
   * Steers along the current path. Returns 'moving', 'arrived' or 'failed'.
   * Sets m.wantYaw and m.moveSpeed for the locomotion step.
   */
  follow(m, finalNear = 0.45) {
    const nv = m.nav;
    if (!nv) return 'failed';
    if (nv.pending) {
      // Waiting for path budget: head straight at the goal meanwhile.
      this.navTo(m, nv.goal.x, nv.goal.y, nv.goal.z, nv.speed);
      m.wantYaw = Math.atan2(nv.goal.x + 0.5 - m.pos.x, nv.goal.z + 0.5 - m.pos.z);
      m.moveSpeed = nv.speed * 0.6;
      return 'moving';
    }
    const path = nv.path;
    if (nv.i >= path.length) return nv.complete || path.length ? 'arrived' : 'failed';
    const o = this.wide(m) ? 1 : 0.5; // footprint centre within its corner cell
    let n = path[nv.i];
    let tx = n.x + o, tz = n.z + o;
    let hd = Math.hypot(tx - m.pos.x, tz - m.pos.z);
    const last = nv.i === path.length - 1;
    // Wide bodies must get close to a cell's centre before turning, or they clip corners.
    const reach = this.wide(m) ? clamp(1.05 - m.w / 2, 0.1, 0.4) : clamp(0.55 - m.w / 2, 0.1, 0.4);
    if ((last ? hd < Math.max(finalNear, reach) : hd < reach) && Math.abs(n.y - m.pos.y) < 1.2) {
      nv.i++; nv.best = Infinity; nv.still = 0;
      if (nv.i >= path.length) return 'arrived';
      n = path[nv.i]; tx = n.x + o; tz = n.z + o; hd = Math.hypot(tx - m.pos.x, tz - m.pos.z);
    }
    // Smooth the path: skip a waypoint when the next one is straight-line walkable on this level.
    const fy = Math.floor(m.pos.y + 0.05);
    if (m.onGround && nv.i + 1 < path.length) {
      const nx = path[nv.i + 1];
      if (n.y === fy && nx.y === fy && this.nav.straight(m.pos.x, m.pos.z, nx.x + o, nx.z + o, fy, this.hc(m), m.w / 2 + 0.02)) {
        nv.i++; n = nx; tx = n.x + o; tz = n.z + o; hd = Math.hypot(tx - m.pos.x, tz - m.pos.z);
      }
    }
    // Stuck detection: no progress toward the waypoint for a while means repath, then give up.
    if (hd < nv.best - 0.03) { nv.best = hd; nv.still = 0; } else if (++nv.still > 30) {
      if (nv.retries >= 2) return 'failed';
      nv.stale = true; nv.retries++;
      this.navTo(m, nv.goal.x, nv.goal.y, nv.goal.z, nv.speed);
      return 'moving';
    }
    // Jump up a step.
    if (n.y > fy && m.onGround && hd < 1.4) m.vel.y = JUMP;
    m.wantYaw = Math.atan2(tx - m.pos.x, tz - m.pos.z);
    let s = nv.speed;
    if (nv.i === path.length - 1) s *= clamp(hd / 1.4, 0.35, 1); // ease into the last cell
    m.moveSpeed = s;
    return 'moving';
  }

  /** Straight-line steering (no path), with a ledge guard. */
  steerDirect(m, x, z, speed) {
    m.wantYaw = Math.atan2(x - m.pos.x, z - m.pos.z);
    m.moveSpeed = speed;
  }

  // ------------------------------------------------------------------ deciding
  decide(m) {
    const em = this.em, spec = m.spec, p = em.player;
    const pAlive = p && p.alive;
    const threatOk = pAlive && !em.creative;
    const dist = p ? Math.hypot(m.pos.x - p.pos.x, m.pos.z - p.pos.z) : Infinity;
    const holding = pAlive && spec.foods && spec.foods.includes(p.held);
    const peaceful = em.difficulty === 'peaceful';

    // 1. Panic: hurt, or a herd-mate was.
    if (m.panic > 0 && m.threat) return this.setGoal(m, 'panic', m.panic);

    // Monsters that walk (zombies) hunt any player they can see, and shamble about otherwise.
    if (spec.hostile) {
      if (em.monsters.aggro(m, dist)) return this.setGoal(m, 'chase', 30);
      if (m.goal === 'chase') this.setGoal(m, 'idle', rnd(20, 50));
      if (!IDLE.has(m.goal) || m.goalT <= 0) this.pickIdle(m, dist);
      return;
    }

    // 2. Fear of the player (shy animals) and of bears (prey).
    if (spec.shy && threatOk && !(holding && p.crouched) && m.calm <= 0) {
      const far = p.crouched ? spec.shyNear : p.sprinting ? spec.shyFar * 1.4 : spec.shyFar;
      if (dist < far) {
        if (m.goal !== 'flee') {
          if (spec.herd) this.alarm(m, p.pos.x, p.pos.z, 12, 90);
          if (Math.random() < 0.6) em.sound(m, 0.8, 1.3);
        }
        m.threat = { x: p.pos.x, z: p.pos.z };
        return this.setGoal(m, 'flee', 80);
      }
      // Keep running a little past the comfort distance before stopping to look back.
      if (m.goal === 'flee' && m.goalT > 0 && dist < far * 1.6) { m.threat = { x: p.pos.x, z: p.pos.z }; return; }
      if (spec.alert && dist < far * 1.8 && m.goal !== 'flee') {
        if (m.goal !== 'alert') { this.setGoal(m, 'alert', rnd(40, 90)); if (Math.random() < 0.5) em.sound(m, 0.7, 1.4); }
        return;
      }
    }
    if (spec.prey) {
      const bear = this.nearestOf(m, 'bear', 11);
      if (bear) { m.threat = { x: bear.pos.x, z: bear.pos.z }; return this.setGoal(m, 'flee', 60); }
    }
    if (m.goal === 'flee' || m.goal === 'alert') {
      if (m.goal === 'alert' && m.goalT > 0 && threatOk && dist < spec.shyFar * 2.2) return;
      this.setGoal(m, 'idle', rnd(10, 30));
    }

    // 3. Bears: anger, and a warning before charging at night.
    if (spec.neutral) {
      if (m.anger > 0 && threatOk && !peaceful && dist < 28) return this.setGoal(m, 'chase', m.anger);
      if (m.goal === 'chase') { m.anger = 0; this.setGoal(m, 'idle', 40); }
      const touchy = em.isNight && threatOk && !peaceful && m.calm <= 0 && !m.baby;
      if (touchy && dist < 8) {
        if (m.goal === 'warn') {
          if (m.goalT <= 0) {
            if (dist < 7) { m.anger = 300; em.sound(m, 1.3, 0.85); return this.setGoal(m, 'chase', 300); }
            return this.setGoal(m, 'idle', 60);
          }
          return;
        }
        em.sound(m, 1.2, 0.8);
        return this.setGoal(m, 'warn', 50);
      }
      if (m.goal === 'warn') return this.setGoal(m, 'idle', 40);
    }

    // 4. Mating.
    if (m.love > 0 && !m.baby) {
      const mate = this.nearest(this.kin(m, 10, true).filter((o) => o.love > 0), m);
      if (mate) { m.mate = mate.mob; return this.setGoal(m, 'mate', 200); }
    }
    if (m.goal === 'mate') this.setGoal(m, 'idle', 20);

    // 5. Tempted by food in the player's hand.
    if (holding && dist < 10 && (!spec.shy || p.crouched || m.calm > 0)) return this.setGoal(m, 'tempt', 40);
    if (m.goal === 'tempt') this.setGoal(m, 'look', rnd(30, 60));

    // 6. Babies keep close to an adult.
    if (m.baby) {
      const parent = m.leader && !m.leader.dead && m.leader.type === m.type ? { mob: m.leader, dist: Math.hypot(m.leader.pos.x - m.pos.x, m.leader.pos.z - m.pos.z) } : this.nearest(this.kin(m, 16, true), m);
      if (parent) {
        m.leader = parent.mob;
        if (parent.dist > 4) return this.setGoal(m, 'follow', 100);
      }
    }
    if (m.goal === 'follow') this.setGoal(m, 'idle', 20);

    // 7. Out of the water.
    if (m.inWater) return this.setGoal(m, 'shore', 160);
    if (m.goal === 'shore') this.setGoal(m, 'idle', 20);

    // 8. Herd animals drift back toward the group.
    if (spec.herd && IDLE.has(m.goal) && m.goal !== 'wander' && Math.random() < 0.3) {
      const herd = this.kin(m, 22, true);
      if (herd.length) {
        let cx = 0, cz = 0;
        for (const o of herd) { cx += o.pos.x; cz += o.pos.z; }
        cx /= herd.length; cz /= herd.length;
        if (Math.hypot(cx - m.pos.x, cz - m.pos.z) > 8) {
          const spot = this.wanderSpot(m, 3, 6, Math.atan2(cx - m.pos.x, cz - m.pos.z), 0.5);
          if (spot) { m.target = spot; return this.setGoal(m, 'wander', 220); }
        }
      }
    }

    // 9. Idle behaviours.
    if (!IDLE.has(m.goal) || m.goalT <= 0) this.pickIdle(m, dist);
  }

  nearestOf(m, type, r) {
    let best = null, bd = r;
    for (const o of this.em.mobs) {
      if (o.dead || o.type !== type) continue;
      const d = Math.hypot(o.pos.x - m.pos.x, o.pos.z - m.pos.z);
      if (d < bd) { bd = d; best = o; }
    }
    return best;
  }

  pickIdle(m, dist) {
    const spec = m.spec, night = this.em.isNight;
    const w = { ...spec.idle };
    if (night) { w.wander = (w.wander || 0) * 0.25; w.rest = (w.rest || 0) + 4; }
    if (dist < 7 && this.em.player && this.em.player.alive) w.look = (w.look || 0) + 2;
    if (m.baby) w.wander = (w.wander || 0) * 0.6;
    let total = 0;
    for (const k in w) total += w[k];
    let r = Math.random() * total, g = 'idle';
    for (const k in w) { if ((r -= w[k]) < 0) { g = k; break; } }
    switch (g) {
      case 'wander': {
        const [a, b] = spec.roam || [3, 9];
        const spot = this.wanderSpot(m, a, b);
        if (!spot) { this.setGoal(m, 'idle', rnd(20, 50)); return; }
        m.target = spot;
        this.setGoal(m, 'wander', 260);
        return;
      }
      case 'graze': this.setGoal(m, 'graze', rnd(60, 180)); return;
      case 'peck': this.setGoal(m, 'peck', rnd(30, 90)); return;
      case 'sniff': this.setGoal(m, 'sniff', rnd(40, 110)); return;
      case 'sit': this.setGoal(m, 'sit', rnd(30, 100)); return;
      case 'look': this.setGoal(m, 'look', rnd(40, 100)); return;
      case 'rest': this.setGoal(m, 'rest', rnd(160, 400)); return;
      default: this.setGoal(m, 'idle', rnd(30, 110));
    }
  }

  // ------------------------------------------------------------------ acting
  act(m) {
    const em = this.em, spec = m.spec, p = em.player;
    m.moveSpeed = 0;
    m.lookAt = null;
    let headPitch = 0;
    const eye = p ? { x: p.pos.x, y: p.pos.y + (p.eye || 1.6), z: p.pos.z } : null;
    const dist = p ? Math.hypot(m.pos.x - p.pos.x, m.pos.z - p.pos.z) : Infinity;

    switch (m.goal) {
      case 'idle':
        // Occasional glances around.
        if (--m.glance <= 0) { m.glance = rnd(30, 90); m.glanceYaw = Math.random() < 0.4 ? 0 : rnd(-0.9, 0.9); }
        m.headYawGoal = m.glanceYaw || 0;
        break;
      case 'rest':
        headPitch = spec.graze ? 0.35 : 0.2;
        m.headYawGoal = 0;
        break;
      case 'look':
        if (eye && dist < 12) m.lookAt = eye;
        break;
      case 'graze': {
        const t = m.goalT;
        // Head down, a short chew-lift every few seconds.
        headPitch = (t % 70) < 12 ? (spec.grazePitch || 0.8) * 0.55 : (spec.grazePitch || 0.8);
        headPitch += Math.sin(m.age * 0.9) * 0.04;
        m.headYawGoal = Math.sin(m.age * 0.05) * 0.2;
        break;
      }
      case 'peck': {
        const t = m.goalT % 24;
        headPitch = t < 4 ? 0.9 : t < 8 ? 0.5 : 0;
        if (t === 0 && Math.random() < 0.3) m.yaw += rnd(-0.6, 0.6);
        break;
      }
      case 'sniff':
        headPitch = 0.45 + Math.sin(m.age * 0.4) * 0.06;
        m.headYawGoal = Math.sin(m.age * 0.07) * 0.5;
        break;
      case 'sit':
        headPitch = -0.35;
        if (m.goalT % 18 === 0) m.glanceYaw = rnd(-1, 1);
        m.headYawGoal = m.glanceYaw || 0;
        break;
      case 'wander': {
        if (!m.target) { this.setGoal(m, 'idle', 20); break; }
        this.navTo(m, m.target.x, m.target.y, m.target.z, spec.walk || spec.speed);
        const r = this.follow(m);
        if (r !== 'moving') { m.target = null; this.setGoal(m, 'idle', rnd(20, 60)); m.think = Math.min(m.think, 3); }
        break;
      }
      case 'panic':
      case 'flee': {
        const t = m.threat;
        if (!t) { this.setGoal(m, 'idle', 20); break; }
        const tooClose = Math.hypot(m.pos.x - t.x, m.pos.z - t.z) < 3;
        if (!m.target || !m.nav || tooClose && m.nav.i > 2) {
          m.target = (spec.climbs && this.treeSpot(m)) || this.fleeSpot(m, t.x, t.z);
          m.nav = null;
        }
        if (!m.target) { this.steerDirect(m, m.pos.x * 2 - t.x, m.pos.z * 2 - t.z, spec.flee); break; }
        this.navTo(m, m.target.x, m.target.y, m.target.z, spec.flee, spec.climbs ? 1 : 0);
        const r = this.follow(m, spec.climbs ? 1.1 : 0.45);
        if (r !== 'moving') {
          if (spec.climbs && m.target && this.em.world.getBlock(m.target.x, m.target.y, m.target.z) !== B.AIR) {
            // At the trunk: run up it.
            m.wantYaw = Math.atan2(m.target.x + 0.5 - m.pos.x, m.target.z + 0.5 - m.pos.z);
            m.moveSpeed = spec.flee;
            m.cling = 60;
          } else m.target = null;
        }
        if (spec.flutter) m.flutter = 6;
        break;
      }
      case 'alert':
        if (eye) { m.lookAt = eye; this.faceToward(m, eye.x, eye.z, 0.08); }
        headPitch = -0.2;
        break;
      case 'warn':
        if (eye) { m.lookAt = eye; this.faceToward(m, eye.x, eye.z, 0.15); }
        m.rearGoal = 1;
        break;
      case 'chase': {
        if (!p) break;
        const gx = Math.floor(p.pos.x), gy = Math.floor(p.pos.y + 0.05), gz = Math.floor(p.pos.z);
        const nv = m.nav;
        if (!nv || Math.hypot(nv.goal.x - gx, nv.goal.z - gz) > 1.5 || (m.age % 20 === 0)) { if (nv) nv.stale = true; this.navTo(m, gx, gy, gz, spec.chase, 1, 400); }
        const r = this.follow(m, 1.2);
        if (r !== 'moving' || dist < 2.5) this.steerDirect(m, p.pos.x, p.pos.z, dist > 1.3 + m.w / 2 ? spec.chase : 0);
        m.lookAt = eye;
        if (dist < 1.25 + m.w / 2 && Math.abs(p.pos.y - m.pos.y) < 1.6 && m.attackCd === 0) {
          m.attackCd = 26;
          m.lunge = 8;
          const f = 0.22;
          m.vel.x += Math.sin(m.yaw) * f; m.vel.z += Math.cos(m.yaw) * f;
          const dmg = m.variant.damage || spec.damage || 3;
          if (em.onAttackPlayer) em.onAttackPlayer(m, dmg);
          em.sound(m, 1.2, 0.9);
        }
        break;
      }
      case 'tempt': {
        if (!p) break;
        m.lookAt = eye;
        const stop = 1.6 + m.w / 2;
        if (dist > stop) {
          const gx = Math.floor(p.pos.x), gy = Math.floor(p.pos.y + 0.05), gz = Math.floor(p.pos.z);
          const nv = m.nav;
          if (!nv || Math.hypot(nv.goal.x - gx, nv.goal.z - gz) > 1.5) { if (nv) nv.stale = true; this.navTo(m, gx, gy, gz, (spec.walk || spec.speed) * 1.3, 1); }
          if (this.follow(m, stop) !== 'moving') this.steerDirect(m, p.pos.x, p.pos.z, (spec.walk || spec.speed) * 1.1);
        } else this.faceToward(m, p.pos.x, p.pos.z, 0.1);
        break;
      }
      case 'follow': {
        const L = m.leader;
        if (!L || L.dead) { this.setGoal(m, 'idle', 20); break; }
        const gx = Math.floor(L.pos.x), gy = Math.floor(L.pos.y + 0.05), gz = Math.floor(L.pos.z);
        const nv = m.nav;
        if (!nv || Math.hypot(nv.goal.x - gx, nv.goal.z - gz) > 2) { if (nv) nv.stale = true; this.navTo(m, gx, gy, gz, (spec.walk || spec.speed) * 1.5, 2); }
        if (this.follow(m, 2.2) !== 'moving' || Math.hypot(L.pos.x - m.pos.x, L.pos.z - m.pos.z) < 2.5) this.setGoal(m, 'idle', rnd(10, 30));
        break;
      }
      case 'mate': {
        const o = m.mate;
        if (!o || o.dead || o.love <= 0) { m.mate = null; this.setGoal(m, 'idle', 20); break; }
        const d = Math.hypot(o.pos.x - m.pos.x, o.pos.z - m.pos.z);
        m.lookAt = { x: o.pos.x, y: o.pos.y + o.h * 0.8, z: o.pos.z };
        if (d < (m.w + o.w) / 2 + 0.5) { em.breed(m, o); break; }
        const gx = Math.floor(o.pos.x), gy = Math.floor(o.pos.y + 0.05), gz = Math.floor(o.pos.z);
        const nv = m.nav;
        if (!nv || Math.hypot(nv.goal.x - gx, nv.goal.z - gz) > 1.5) { if (nv) nv.stale = true; this.navTo(m, gx, gy, gz, spec.walk || spec.speed, 1); }
        if (this.follow(m, 0.8) !== 'moving') this.steerDirect(m, o.pos.x, o.pos.z, spec.walk || spec.speed);
        break;
      }
      case 'shore': {
        if (!m.inWater && m.onGround) { this.setGoal(m, 'idle', 20); break; }
        if (!m.target || m.age % 60 === 0) { m.target = this.shoreSpot(m); m.nav = null; }
        if (m.target) {
          this.navTo(m, m.target.x, m.target.y, m.target.z, spec.walk || spec.speed, 0, 200);
          if (this.follow(m) !== 'moving') this.steerDirect(m, m.target.x + 0.5, m.target.z + 0.5, spec.walk || spec.speed);
        }
        break;
      }
    }

    // Moving animals look where they're going, with a little lead into turns.
    if (m.moveSpeed > 0 && !m.lookAt) {
      m.headYawGoal = clamp(angleDiff(m.yaw, m.wantYaw) * 0.6, -0.7, 0.7);
      headPitch = m.goal === 'flee' || m.goal === 'panic' ? -0.15 : 0.05;
    }
    // Head tracking.
    let yawGoal = m.headYawGoal || 0, pitchGoal = headPitch;
    if (m.lookAt) {
      const hy = m.pos.y + m.h * 0.85;
      const dx = m.lookAt.x - m.pos.x, dz = m.lookAt.z - m.pos.z;
      const rel = angleDiff(m.yaw, Math.atan2(dx, dz));
      // Turn the body when the head can't turn far enough.
      if (Math.abs(rel) > 1.0 && m.moveSpeed === 0) m.yaw += clamp(rel, -1, 1) * 0.06;
      yawGoal = clamp(rel, -1.1, 1.1);
      pitchGoal = clamp(-Math.atan2(m.lookAt.y - hy, Math.hypot(dx, dz)), -0.6, 0.7);
    }
    m.headYaw += (yawGoal - m.headYaw) * 0.2;
    m.headPitch += (pitchGoal - m.headPitch) * (m.goal === 'peck' ? 0.5 : 0.15);
    m.rear += ((m.rearGoal || 0) - m.rear) * 0.12;
    m.rearGoal = 0;
  }

  faceToward(m, x, z, rate) {
    m.yaw += clamp(angleDiff(m.yaw, Math.atan2(x - m.pos.x, z - m.pos.z)), -rate, rate);
  }

  // ------------------------------------------------------------------ body
  locomote(m) {
    const spec = m.spec, w = this.em.world;
    let speed = m.moveSpeed;
    if (speed > 0) {
      const diff = angleDiff(m.yaw, m.wantYaw);
      const turn = 0.1 + speed * 1.8;
      m.yaw += clamp(diff, -turn, turn);
      // Slow down for sharp turns instead of skating sideways.
      speed *= clamp(Math.cos(diff), 0.15, 1);
      const fx = Math.sin(m.yaw), fz = Math.cos(m.yaw);
      // Ledge guard (paths already avoid big drops; this catches direct steering and shoves).
      if (m.onGround && !m.nav) {
        const ax = Math.floor(m.pos.x + fx * (m.w / 2 + 0.4)), az = Math.floor(m.pos.z + fz * (m.w / 2 + 0.4));
        const fy = Math.floor(m.pos.y);
        let drop = true;
        for (let k = 0; k <= 3; k++) { const id = w.getBlock(ax, fy - k, az); if (SOLID[id] || IS_WATER[id]) { drop = false; break; } }
        if (drop) speed = 0;
      }
      const k = m.onGround ? 0.3 : m.inWater ? 0.15 : 0.08;
      m.vel.x += (fx * speed - m.vel.x) * k;
      m.vel.z += (fz * speed - m.vel.z) * k;
      if (m.collidedH && (m.onGround || m.inWater) && speed > 0.01) m.vel.y = m.inWater ? 0.3 : JUMP;
      // Gaits: squirrels bound, fleeing deer leap now and then.
      if (spec.hops && m.onGround && speed > 0.02) m.vel.y = Math.max(m.vel.y, 0.24);
      if (spec.leaps && m.onGround && speed > 0.12 && Math.random() < 0.12) m.vel.y = Math.max(m.vel.y, 0.34);
    } else {
      const k = m.onGround ? 0.5 : 0.02;
      m.vel.x -= m.vel.x * k; m.vel.z -= m.vel.z * k;
    }

    // Climbing (squirrels): run up trunks and cling.
    let climbing = false;
    if (spec.climbs && m.cling > 0) {
      m.cling--;
      const fx = Math.sin(m.yaw), fz = Math.cos(m.yaw);
      const id = w.getBlock(Math.floor(m.pos.x + fx * (m.w / 2 + 0.2)), Math.floor(m.pos.y + 0.2), Math.floor(m.pos.z + fz * (m.w / 2 + 0.2)));
      if (CLIMBABLE.has(id)) {
        climbing = true;
        const scared = m.goal === 'panic' || m.goal === 'flee';
        // Up while scared, then hold on; once calm, back down head first.
        m.vel.y = scared ? (m.moveSpeed > 0 ? 0.13 : 0) : -0.07;
        m.cling = scared ? Math.max(m.cling, 40) : m.onGround ? 0 : Math.max(m.cling, 2);
        if (!scared) m.moveSpeed = 0;
      }
    }

    // Physics.
    const cell = w.getBlock(Math.floor(m.pos.x), Math.floor(m.pos.y + m.h * 0.4), Math.floor(m.pos.z));
    m.inWater = IS_WATER[cell];
    if (climbing) { /* held on the trunk */ } else if (m.inWater) {
      m.vel.y = Math.min(0.12, m.vel.y + 0.04);
      m.vel.x *= 0.9; m.vel.z *= 0.9;
    } else {
      m.vel.y = (m.vel.y - 0.08) * 0.98;
      if (spec.slowFall && m.vel.y < -0.06) m.vel.y = -0.06;
      if (spec.climbs && m.vel.y < -0.3) m.vel.y = -0.3;
    }
    moveBody(w, m, m.vel.x, m.vel.y, m.vel.z);
    m.climbing = climbing;
    const hs = Math.hypot(m.pos.x - m.prev.x, m.pos.z - m.prev.z) + (climbing ? Math.abs(m.pos.y - m.prev.y) : 0);
    m.walk += hs * (spec.stride || 5);
    m.walkAmp += (Math.min(1, hs * 14) - m.walkAmp) * 0.3;
    if (spec.slowFall) m.flap += m.onGround && !(m.flutter > 0) ? 0 : 1.6;
    if (m.flutter > 0) m.flutter--;
  }

  /** One tick of a walking animal. */
  tickWalker(m) {
    if (m.panic > 0) m.panic--;
    if (m.love > 0) m.love--;
    if (m.loveCd > 0) m.loveCd--;
    if (m.calm > 0) m.calm--;
    if (m.anger > 0) m.anger--;
    if (m.lunge > 0) m.lunge--;
    if (m.goalT > 0) m.goalT--;
    if (--m.think <= 0) { m.think = 4 + Math.floor(Math.random() * 5); this.decide(m); }
    this.act(m);
    this.locomote(m);
  }

  // ------------------------------------------------------------------ butterflies
  tickFlyer(m) {
    const em = this.em, w = em.world, p = em.player;
    m.timer--;
    const near = p && p.alive && Math.hypot(m.pos.x - p.pos.x, m.pos.y - (p.pos.y + 1), m.pos.z - p.pos.z) < 2.2;
    if (m.perched > 0) {
      m.perched--;
      m.flap += em.isNight ? 0.02 : 0.12; // slow wing fanning while resting
      m.vel.x = m.vel.y = m.vel.z = 0;
      if (near || m.perched <= 0) { m.perched = 0; m.target = null; m.vel.y = 0.08; }
      return;
    }
    m.flap += 1.4;
    if (near && !m.startled) { m.startled = 30; m.target = null; }
    if (m.startled > 0) m.startled--;
    if (!m.target || m.timer <= 0) {
      let t = null;
      // Mostly hop between flowers near home; sometimes just flit about.
      if (!m.startled && Math.random() < 0.7) t = this.flowerNear(m.home.x, m.home.z, 7);
      if (t) { t.perch = true; } else {
        const a = Math.random() * TAU, d = m.startled ? rnd(3, 6) : rnd(1, 6);
        const tx = (m.startled ? m.pos.x : m.home.x) + Math.cos(a) * d, tz = (m.startled ? m.pos.z : m.home.z) + Math.sin(a) * d;
        const ground = w.topSolidY(Math.floor(tx), Math.floor(tz));
        t = { x: tx, y: (ground > 0 ? ground : m.pos.y) + rnd(1.2, m.startled ? 4.5 : 3.2), z: tz };
      }
      m.target = t;
      m.timer = 80 + Math.random() * 100;
    }
    const t = m.target;
    const dx = t.x - m.pos.x, dy = t.y - m.pos.y, dz = t.z - m.pos.z;
    const l = Math.hypot(dx, dy, dz) || 1;
    if (t.perch && l < 0.15) { m.perched = em.isNight ? rnd(800, 2000) : rnd(80, 260); m.yaw += rnd(-1, 1); return; }
    if (!t.perch && l < 0.5) { m.target = null; }
    // Erratic flutter: weave around the straight line.
    const s = m.spec.speed * (m.startled ? 1.8 : 1) * (t.perch ? clamp(l / 1.5, 0.35, 1) : 1);
    const wob = Math.sin(m.flap * 0.23 + m.id) * 0.03;
    m.vel.x += ((dx / l) * s + Math.cos(m.flap * 0.17) * wob - m.vel.x) * 0.12;
    m.vel.y += ((dy / l) * s + Math.sin(m.flap * 0.5) * 0.025 - m.vel.y) * 0.15;
    m.vel.z += ((dz / l) * s + Math.sin(m.flap * 0.19) * wob - m.vel.z) * 0.12;
    m.yaw += angleDiff(m.yaw, Math.atan2(m.vel.x, m.vel.z)) * 0.2;
    moveBody(w, m, m.vel.x, m.vel.y, m.vel.z);
    if (m.collidedH) m.timer = 0;
  }

  // ------------------------------------------------------------------ fish
  isWater(x, y, z) { return IS_WATER[this.em.world.getBlock(Math.floor(x), Math.floor(y), Math.floor(z))]; }

  /** A point well under the water near (x, y, z); with `away`, the candidate farthest from it. */
  waterSpot(x, y, z, r, away = null) {
    let best = null, bs = -Infinity;
    for (let i = 0; i < 10; i++) {
      const tx = x + rnd(-r, r), ty = y + rnd(-1.5, 1.5), tz = z + rnd(-r, r);
      if (!this.isWater(tx, ty, tz) || !this.isWater(tx, ty + 0.55, tz)) continue;
      const score = away ? Math.hypot(tx - away.x, tz - away.z) : Math.random();
      if (score > bs) { bs = score; best = { x: tx, y: ty, z: tz }; }
      if (!away) break;
    }
    return best;
  }

  /** One tick of a fish: schooling, darting away from swimmers, flopping when stranded. */
  tickSwimmer(m) {
    const em = this.em, w = em.world, p = em.player;
    if (m.panic > 0) m.panic--;
    if (m.goalT > 0) m.goalT--;
    m.inWater = this.isWater(m.pos.x, m.pos.y + m.h * 0.5, m.pos.z);
    if (!m.inWater) {
      // Stranded: flop about on its side and slowly suffocate.
      m.dry = (m.dry || 0) + 1;
      m.vel.y = (m.vel.y - 0.08) * 0.98;
      if (m.onGround) {
        m.vel.x *= 0.5; m.vel.z *= 0.5;
        if (Math.random() < 0.1) {
          m.vel.y = rnd(0.2, 0.32); m.vel.x += rnd(-0.07, 0.07); m.vel.z += rnd(-0.07, 0.07); m.yaw += rnd(-1.4, 1.4);
          if (Math.random() < 0.5) em.audio?.play('flop', { pos: m.pos, vol: 0.35, vary: 0.12, ref: 3 });
        }
      }
      m.bodyRoll += (Math.PI / 2 - m.bodyRoll) * 0.25;
      m.bodyPitch *= 0.8;
      m.finAmp = 0.7; m.flap += 0.7;
      moveBody(w, m, m.vel.x, m.vel.y, m.vel.z);
      if (m.dry > 80 && m.dry % 25 === 0) { m.hp -= 1; m.hurtTime = 8; if (m.hp <= 0) em.kill(m, false); }
      return;
    }
    m.dry = 0;
    m.bodyRoll *= 0.85;
    // A swimmer close by scatters the school.
    if (p && p.alive) {
      const d = Math.hypot(m.pos.x - p.pos.x, m.pos.y - (p.pos.y + 0.8), m.pos.z - p.pos.z);
      if (d < (p.crouched ? 2.5 : 4.5)) {
        if (m.panic <= 0) {
          this.alarm(m, p.pos.x, p.pos.z, 5, 35);
          // A startled fish near the top darts off with a little splash.
          if (!this.isWater(m.pos.x, m.pos.y + 0.9, m.pos.z)) {
            em.audio?.play('plop', { pos: m.pos, vol: 0.4, vary: 0.1, ref: 4 });
          }
        }
        m.panic = Math.max(m.panic, 30);
        m.threat = { x: p.pos.x, z: p.pos.z };
      }
    }
    const school = this.kin(m, 6);
    const scared = m.panic > 0 && m.threat;
    if (scared) {
      if (!m.target || m.goalT <= 0 || Math.hypot(m.target.x - m.threat.x, m.target.z - m.threat.z) < 3) {
        m.target = this.waterSpot(m.pos.x, m.pos.y, m.pos.z, 5, m.threat); m.goalT = 25;
      }
    } else if (!m.target || m.goalT <= 0) {
      // Drift about the school's centre.
      let ax = m.home.x, ay = m.pos.y, az = m.home.z;
      if (school.length) {
        ax = ay = az = 0;
        for (const o of school) { ax += o.pos.x; ay += o.pos.y; az += o.pos.z; }
        ax /= school.length; ay /= school.length; az /= school.length;
      }
      m.target = this.waterSpot(ax, ay, az, 4);
      m.goalT = rnd(50, 150);
    }
    // Cruise in slow pulses; dart when scared.
    const speed = scared ? m.spec.flee : m.spec.speed * (0.35 + 0.65 * Math.sin(m.age * 0.05 + m.id) ** 2);
    let gx = 0, gy = 0, gz = 0;
    if (m.target) {
      const dx = m.target.x - m.pos.x, dy = m.target.y - m.pos.y, dz = m.target.z - m.pos.z, l = Math.hypot(dx, dy, dz) || 1;
      gx = (dx / l) * speed; gy = (dy / l) * speed * 0.6; gz = (dz / l) * speed;
      if (l < 0.4 && !scared) m.target = null;
    }
    // Keep a little space from neighbours and swim along with them.
    let ax = 0, ay = 0, az = 0;
    for (const o of school) {
      const ox = m.pos.x - o.pos.x, oy = m.pos.y - o.pos.y, oz = m.pos.z - o.pos.z, d2 = ox * ox + oy * oy + oz * oz;
      if (d2 < 0.4) { const k = 0.006 / (d2 + 0.05); gx += ox * k; gy += oy * k; gz += oz * k; }
      ax += o.vel.x; ay += o.vel.y; az += o.vel.z;
    }
    if (school.length && !scared) { gx += (ax / school.length) * 0.35; gy += (ay / school.length) * 0.2; gz += (az / school.length) * 0.35; }
    m.vel.x += (gx - m.vel.x) * 0.08; m.vel.y += (gy - m.vel.y) * 0.08; m.vel.z += (gz - m.vel.z) * 0.08;
    // Don't break the surface.
    if (m.vel.y > 0 && !this.isWater(m.pos.x, m.pos.y + m.h + 0.15, m.pos.z)) m.vel.y *= 0.2;
    moveBody(w, m, m.vel.x, m.vel.y, m.vel.z);
    if (m.collidedH || m.collidedV) m.goalT = 0;
    const hs = Math.hypot(m.vel.x, m.vel.z);
    if (hs > 0.004) m.yaw += angleDiff(m.yaw, Math.atan2(m.vel.x, m.vel.z)) * 0.18;
    m.bodyPitch += (clamp(-Math.atan2(m.vel.y, hs + 0.01), -0.7, 0.7) - m.bodyPitch) * 0.15;
    m.finAmp = Math.hypot(hs, m.vel.y) * 8;
    m.flap += 0.25 + m.finAmp * 0.9;
  }

  // ------------------------------------------------------------------ birds
  /** A leafy treetop to perch on (or open ground to hop about on) near m; away from `away` when given. */
  birdSpot(m, r, perch, away = null) {
    const w = this.em.world;
    let best = null, bs = -Infinity;
    for (let i = 0; i < 24; i++) {
      const a = away ? Math.atan2(m.pos.x - away.x, m.pos.z - away.z) + rnd(-1.1, 1.1) : Math.random() * TAU;
      const d = rnd(away ? r * 0.5 : 3, r);
      const fx = Math.floor(m.pos.x + Math.sin(a) * d), fz = Math.floor(m.pos.z + Math.cos(a) * d);
      const gy = w.topSolidY(fx, fz);
      if (gy < 0 || gy >= 126) continue;
      const id = w.getBlock(fx, gy, fz);
      const leafy = LEAFY.has(id);
      if (perch ? !leafy : !PERCH_GROUND.has(id)) continue;
      if (IS_WATER[w.getBlock(fx, gy + 1, fz)]) continue;
      const score = (away ? Math.hypot(fx - away.x, fz - away.z) : 0) + Math.random() * 2;
      if (score > bs) { bs = score; best = { x: fx + 0.5 + rnd(-0.25, 0.25), y: gy + 1, z: fz + 0.5 + rnd(-0.25, 0.25), perch: leafy }; }
      if (!away) break;
    }
    return best;
  }

  /** Flies off: to a tree away from (fx, fz) when scared, otherwise to a tree or a patch of ground. */
  takeOff(m, fx, fz, ground = false) {
    const away = fx === undefined ? null : { x: fx, z: fz };
    const t = (!ground && this.birdSpot(m, 16, true, away)) || this.birdSpot(m, 14, false, away);
    if (m.goal !== 'fly') this.em.audio?.play('flap', { pos: m.pos, vol: 0.5, vary: 0.12, ref: 4, bus: 'creature' });
    m.goal = 'fly';
    m.goalT = 260;
    m.target = t || { x: m.pos.x + rnd(-8, 8), y: m.pos.y + 6, z: m.pos.z + rnd(-8, 8), air: true };
    if (m.onGround) m.vel.y = Math.max(m.vel.y, 0.24);
    m.wingPose = 1;
    m.bumps = 0;
  }

  /** One tick of a bird: perches in treetops, hops and pecks on the ground, flies between them. */
  tickBird(m) {
    const em = this.em, w = em.world, p = em.player, night = em.isNight;
    if (m.goalT > 0) m.goalT--;
    if (m.goal !== 'fly' && p && p.alive) {
      const d = Math.hypot(m.pos.x - p.pos.x, m.pos.y - (p.pos.y + 1), m.pos.z - p.pos.z);
      if (d < (p.crouched ? 2.2 : p.sprinting ? 8 : 5)) {
        this.takeOff(m, p.pos.x, p.pos.z);
        // The rest of the flock goes up a moment later.
        for (const o of this.kin(m, 7)) if (o.goal !== 'fly' && !(o.startle > 0)) { o.startle = Math.floor(rnd(2, 14)); o.scareFrom = { x: p.pos.x, z: p.pos.z }; }
      }
    }
    if (m.startle > 0 && --m.startle === 0 && m.goal !== 'fly') this.takeOff(m, m.scareFrom.x, m.scareFrom.z);
    if (m.goal === 'fly') { this.birdFly(m); return; }
    if (m.goal !== 'perch' && m.goal !== 'hop') { m.goal = 'hop'; m.goalT = rnd(100, 300); }
    m.wingPose = 0;
    m.bodyPitch *= 0.8;
    if (this.isWater(m.pos.x, m.pos.y + 0.1, m.pos.z)) { this.takeOff(m); return; }
    let headPitch = 0;
    if (--m.glance <= 0) { m.glance = rnd(6, 40); m.glanceYaw = rnd(-1.2, 1.2); }
    if (m.goal === 'hop') {
      if (m.onGround) {
        m.vel.x *= 0.6; m.vel.z *= 0.6;
        if (Math.random() < 0.04) { m.yaw += rnd(-1.2, 1.2); m.vel.y = 0.2; m.vel.x = Math.sin(m.yaw) * 0.07; m.vel.z = Math.cos(m.yaw) * 0.07; }
      }
      const t = m.goalT % 30;
      headPitch = t < 5 ? 0.9 : t < 8 ? 0.4 : 0; // pecking
      if (m.goalT <= 0 || night) this.takeOff(m);
    } else {
      if (m.onGround) { m.vel.x = 0; m.vel.z = 0; }
      if (night) { headPitch = 0.55; m.glanceYaw = 0; m.goalT = Math.max(m.goalT, 20); } // asleep, head tucked
      else {
        if (Math.random() < 1 / 240 && em.audio && p && Math.hypot(m.pos.x - p.pos.x, m.pos.z - p.pos.z) < 32) {
          em.audio.play('bird', { pos: { x: m.pos.x, y: m.pos.y + 0.3, z: m.pos.z }, vol: 0.55, rate: (m.variant.song || 1) * rnd(0.95, 1.05), bus: 'creature', vary: 0.03, ref: 8 });
          m.mouthT = 30;
        }
        if (m.goalT <= 0) this.takeOff(m, undefined, undefined, Math.random() < 0.4);
      }
    }
    m.vel.y = (m.vel.y - 0.08) * 0.98;
    moveBody(w, m, m.vel.x, m.vel.y, m.vel.z);
    if (!m.onGround && m.vel.y < -0.25) this.takeOff(m); // knocked off its branch
    // Quick, jerky head turns, the way small birds look about.
    m.headYaw += ((m.glanceYaw || 0) - m.headYaw) * 0.6;
    m.headPitch += (headPitch - m.headPitch) * 0.5;
  }

  birdFly(m) {
    const w = this.em.world, t = m.target;
    if (!t || m.goalT <= 0) { this.takeOff(m); return; }
    const dx = t.x - m.pos.x, dz = t.z - m.pos.z, hd = Math.hypot(dx, dz);
    // Climb above the destination while far off, then come down onto it.
    const goalY = hd > 2.5 ? Math.max(t.y, m.pos.y - 1) + Math.min(4, hd * 0.25) : t.y + 0.05;
    const sp = m.spec.speed * (hd < 3 ? clamp(hd / 3, 0.25, 1) : 1);
    const vx = hd > 0.01 ? (dx / hd) * sp : 0, vz = hd > 0.01 ? (dz / hd) * sp : 0;
    const vy = clamp((goalY - m.pos.y) * 0.12, -0.12, 0.14);
    m.vel.x += (vx - m.vel.x) * 0.1; m.vel.z += (vz - m.vel.z) * 0.1; m.vel.y += (vy - m.vel.y) * 0.15;
    moveBody(w, m, m.vel.x, m.vel.y, m.vel.z);
    if (m.collidedH) { m.vel.y = 0.15; if (++m.bumps > 30) { m.target = null; m.goalT = 0; return; } }
    m.wingPose = m.vel.y < -0.03 && hd > 1 ? 2 : 1;
    m.flap += m.wingPose === 1 ? 1.25 : 0.2;
    const hs = Math.hypot(m.vel.x, m.vel.z);
    if (hs > 0.01) m.yaw += angleDiff(m.yaw, Math.atan2(m.vel.x, m.vel.z)) * 0.2;
    m.bodyPitch += (clamp(-Math.atan2(m.vel.y, hs + 0.02) * 0.6, -0.5, 0.5) - m.bodyPitch) * 0.2;
    m.headPitch *= 0.8; m.headYaw *= 0.8;
    if (hd < 0.35 && Math.abs(m.pos.y - t.y) < 0.4) {
      if (t.air) { this.takeOff(m); return; }
      m.goal = t.perch ? 'perch' : 'hop';
      m.goalT = t.perch ? rnd(300, 900) : rnd(120, 400);
      m.vel.x *= 0.2; m.vel.z *= 0.2;
      m.wingPose = 0;
    }
  }

  /** Top of a random flower near (x, z), or null. */
  flowerNear(x, z, r) {
    const w = this.em.world;
    for (let i = 0; i < 16; i++) {
      const fx = Math.floor(x + rnd(-r, r)), fz = Math.floor(z + rnd(-r, r));
      const gy = w.topSolidY(fx, fz);
      if (gy < 0) continue;
      if (this.em.isFlower(w.getBlock(fx, gy + 1, fz))) return { x: fx + 0.5, y: gy + 1.55, z: fz + 0.5 };
    }
    return null;
  }
}
