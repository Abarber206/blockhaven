// Monsters: how they move, hunt and turn up.
//
//   Spiders   come out at night (and live in caves). They run straight at you, climb any wall in
//             the way, cross ceilings upside down and drop on you from above. Most are big.
//   Zombies   walk with the animal brain (ai.js) using A* paths; they burn up in open daylight.
//   Dripfangs hang from cave ceilings looking like stone spikes and drop when you pass beneath.
//             They hate light: carry a torch and they stay put, or back away from it.
//   Gillbacks hunt from lakes and the sea and can chase you onto land, but they dry out there:
//             after a few seconds they head back to the water, and stranded ones weaken.
import { B, OPAQUE, SOLID, BIOME, IS_WATER } from './world.js';
import { moveBody } from './physics.js';

const TAU = Math.PI * 2;
const rnd = (a, b) => a + Math.random() * (b - a);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const angleDiff = (a, b) => { let d = (b - a) % TAU; if (d > Math.PI) d -= TAU; if (d < -Math.PI) d += TAU; return d; };
const JUMP = 0.52;
const MAX_WET = 260;          // ticks a gillback can spend out of water (13 s)
const MAX_HOSTILE = 12;
const CAP = { spider: 5, zombie: 6, dripfang: 4, gillback: 4 };

export class MonsterBrain {
  constructor(em) {
    this.em = em;
    this.spawnT = 60;
  }

  // ------------------------------------------------------------------ senses
  /** Monsters only go after a living Survival player, and never on Peaceful. */
  hostileOk() {
    const em = this.em, p = em.player;
    return !!(p && p.alive && !em.creative && em.difficulty !== 'peaceful');
  }

  /** Is there a clear line from m's eyes to the player's head? (rechecked every few ticks) */
  canSee(m) {
    if (m.seeT > 0) { m.seeT--; return m.sees; }
    m.seeT = 5;
    const p = this.em.player, w = this.em.world;
    const ax = m.pos.x, ay = m.pos.y + m.h * 0.8, az = m.pos.z;
    const bx = p.pos.x, by = p.pos.y + (p.eye || 1.6), bz = p.pos.z;
    const n = Math.ceil(Math.hypot(bx - ax, by - ay, bz - az) / 0.4);
    m.sees = true;
    for (let i = 1; i < n; i++) {
      const t = i / n;
      if (OPAQUE[w.getBlock(Math.floor(ax + (bx - ax) * t), Math.floor(ay + (by - ay) * t), Math.floor(az + (bz - az) * t))]) { m.sees = false; break; }
    }
    return m.sees;
  }

  /** Night, or somewhere roofed over (a cave, under trees). */
  dark(m) { return this.em.dayLevel < 0.3 || this.em.world.lightAt(m.pos.x, m.pos.y + 0.5, m.pos.z) < 0.7; }

  /** Should m be hunting the player? Remembers a sighting for a few seconds. */
  aggro(m, dist) {
    if (!this.hostileOk()) { m.anger = 0; return false; }
    if (m.anger > 0 && dist < 32) return true;
    const sp = m.spec, sight = sp.sight || 16;
    if (dist > sight * 1.5) return false;
    if (sp.nocturnal && !this.dark(m)) return false; // spiders lose interest in bright daylight
    // Seen, or heard and smelled close by even around a corner.
    const p = this.em.player, dy = Math.abs(p.pos.y - m.pos.y);
    if ((dist <= sight && this.canSee(m)) || (dist < (sp.sense ?? 6) && dy < 5)) m.seenAt = m.age;
    return m.seenAt !== undefined && m.age - m.seenAt < 100;
  }

  /** Bites the player if close enough and ready. */
  bite(m, dist) {
    const em = this.em, p = em.player;
    if (!p || !this.hostileOk() || m.attackCd > 0) return false;
    const dy = p.pos.y - m.pos.y;
    if (dist > 1.05 + m.w / 2 || dy > m.h + 0.8 || dy < -1.9) return false;
    m.attackCd = 20;
    m.lunge = 8;
    m.mouthT = 8;
    em.onAttackPlayer?.(m, Math.max(1, Math.round(m.spec.damage * (m.dmgMul || 1))));
    em.sound(m, 1, 1.15);
    return true;
  }

  /** Close enough to stop and bite (not when the player is up out of reach: keep climbing). */
  inReach(m, dist) {
    const dy = this.em.player.pos.y - m.pos.y;
    return dist <= 0.9 + m.w / 2 && dy < m.h + 0.5 && dy > -1.5;
  }

  lookAtPlayer(m) {
    const p = this.em.player;
    const dx = p.pos.x - m.pos.x, dz = p.pos.z - m.pos.z;
    const rel = clamp(angleDiff(m.yaw, Math.atan2(dx, dz)), -0.8, 0.8);
    const pitch = clamp(-Math.atan2(p.pos.y + 1.4 - (m.pos.y + m.h * 0.6), Math.hypot(dx, dz)), -0.5, 0.5);
    m.headYaw += (rel - m.headYaw) * 0.25;
    m.headPitch += (pitch - m.headPitch) * 0.2;
  }

  relaxHead(m) { m.headYaw *= 0.85; m.headPitch *= 0.85; }

  // ------------------------------------------------------------------ tick
  tick(m) {
    if (m.anger > 0) m.anger--;
    if (m.lunge > 0) m.lunge--;
    if (m.type === 'gillback') this.tickGillback(m);
    else if (m.type === 'dripfang') this.tickDripfang(m);
    else this.tickSpider(m);
    if (m.dead) return;
    const climbing = m.surf === 'wall';
    const hs = Math.hypot(m.pos.x - m.prev.x, m.pos.z - m.prev.z) + (climbing ? Math.abs(m.pos.y - m.prev.y) : 0);
    m.walk += (hs * (m.spec.stride || 4)) / Math.sqrt(m.size || 1);
    m.walkAmp += (Math.min(1, hs * 12) - m.walkAmp) * 0.3;
  }

  tickSpider(m) {
    const em = this.em, p = em.player, sp = m.spec;
    const dist = p ? Math.hypot(m.pos.x - p.pos.x, m.pos.z - p.pos.z) : Infinity;
    if (this.aggro(m, dist)) {
      m.wantYaw = Math.atan2(p.pos.x - m.pos.x, p.pos.z - m.pos.z);
      m.moveSpeed = !this.inReach(m, dist) ? sp.chase * (0.85 + 0.15 * (m.size || 1)) : 0.01;
      m.climbOk = true;
      m.climbDir = p.pos.y > m.pos.y - 0.5 ? 1 : -1;
      // Pounce from a few blocks away.
      if (m.surf === 'floor' && m.onGround && dist < 3.6 && dist > 1.5 && m.attackCd === 0 && Math.random() < 0.07) {
        m.vel.y = 0.36; m.vel.x += Math.sin(m.wantYaw) * 0.3; m.vel.z += Math.cos(m.wantYaw) * 0.3;
        em.sound(m, 0.9, 1.2);
      }
      // Right overhead: let go of the ceiling and land on them.
      if (m.surf === 'ceiling' && dist < 1.4 && p.pos.y < m.pos.y) { m.surf = 'floor'; m.vel.y = 0; }
      this.bite(m, dist);
      this.lookAtPlayer(m);
      if (Math.random() < 1 / 140) em.sound(m, 0.9, 1);
    } else {
      if (--m.goalT <= 0) {
        m.goalT = rnd(40, 140);
        m.wandering = Math.random() < 0.6;
        m.wantYaw = m.yaw + rnd(-2, 2);
        m.climbOk = Math.random() < 0.5;
        m.climbDir = Math.random() < 0.7 ? 1 : -1;
      }
      m.moveSpeed = m.wandering ? sp.speed : 0;
      this.relaxHead(m);
      if (Math.random() < 1 / 600) em.sound(m, 0.6, 1);
    }
    this.crawl(m);
  }

  tickDripfang(m) {
    const em = this.em, p = em.player, w = em.world, sp = m.spec;
    const dist = p ? Math.hypot(m.pos.x - p.pos.x, m.pos.z - p.pos.z) : Infinity;
    m.state ||= 'roost';
    // Light drives it off: a torch in the player's hand nearby, or a lit spot.
    const held = em.heldLight && p && Math.hypot(m.pos.x - p.pos.x, m.pos.y - p.pos.y, m.pos.z - p.pos.z) < 7;
    const lit = held || w.blockLightAt(m.pos.x, m.pos.y + 0.3, m.pos.z) > 0.45;
    switch (m.state) {
      case 'hang': {
        m.moveSpeed = 0;
        m.fold += (1 - m.fold) * 0.15;
        this.relaxHead(m);
        const below = p && p.pos.y < m.pos.y && m.pos.y - p.pos.y < 12;
        if (m.anger > 0 || (this.hostileOk() && below && dist < 2.8 && !lit && this.canSee(m))) {
          m.state = 'hunt'; m.surf = 'floor'; m.vel.y = -0.15; m.anger = Math.max(m.anger, 200);
          em.sound(m, 1.3, 1);
        }
        break;
      }
      case 'hunt': {
        m.fold += (0 - m.fold) * 0.3;
        if (lit && this.hostileOk()) { m.state = 'cower'; m.goalT = 60; em.sound(m, 0.8, 1.45); break; }
        if (!this.aggro(m, dist)) {
          m.moveSpeed = 0;
          if (++m.lost > 80) { m.state = 'roost'; m.lost = 0; }
          this.relaxHead(m);
          break;
        }
        m.lost = 0;
        m.wantYaw = Math.atan2(p.pos.x - m.pos.x, p.pos.z - m.pos.z);
        m.moveSpeed = !this.inReach(m, dist) ? sp.chase : 0.01;
        m.climbOk = true;
        m.climbDir = p.pos.y > m.pos.y - 0.5 ? 1 : -1;
        if (m.surf === 'ceiling' && dist < 1.4 && p.pos.y < m.pos.y) { m.surf = 'floor'; m.vel.y = 0; }
        this.bite(m, dist);
        this.lookAtPlayer(m);
        if (Math.random() < 1 / 120) em.sound(m, 0.8, 1);
        break;
      }
      case 'cower': {
        // Back away from the light, up the walls if it can.
        m.fold += (0.2 - m.fold) * 0.2;
        if (p) m.wantYaw = Math.atan2(m.pos.x - p.pos.x, m.pos.z - p.pos.z);
        m.moveSpeed = sp.chase;
        m.climbOk = true; m.climbDir = 1;
        if (--m.goalT <= 0) { if (lit) m.goalT = 30; else m.state = 'hunt'; }
        break;
      }
      default: { // roost: wander to a wall, climb to the ceiling, settle somewhere dark
        m.fold += (0.3 - m.fold) * 0.1;
        if (!lit && this.aggro(m, dist)) { m.state = 'hunt'; break; }
        m.climbOk = true; m.climbDir = 1;
        if (m.surf === 'ceiling' && !lit) {
          m.moveSpeed = 0.02;
          if (++m.settle > 12) { m.state = 'hang'; m.settle = 0; }
        } else {
          m.settle = 0;
          if (--m.goalT <= 0) { m.goalT = rnd(30, 90); m.wantYaw = m.yaw + rnd(-1.8, 1.8); }
          m.moveSpeed = sp.speed;
        }
        this.relaxHead(m);
      }
    }
    this.crawl(m);
    if (m.state === 'hang' && m.surf !== 'ceiling') m.state = 'roost'; // lost its grip
  }

  /** Points a crawler square at the wall it just ran into. */
  faceWall(m) {
    const w = this.em.world, fx = Math.sin(m.yaw), fz = Math.cos(m.yaw);
    const y = Math.floor(m.pos.y + 0.3), r = m.w / 2 + 0.1;
    const xWall = Math.abs(fx) > 0.05 && w.isSolidAt(Math.floor(m.pos.x + Math.sign(fx) * r), y, Math.floor(m.pos.z));
    const zWall = Math.abs(fz) > 0.05 && w.isSolidAt(Math.floor(m.pos.x), y, Math.floor(m.pos.z + Math.sign(fz) * r));
    if (xWall && (!zWall || Math.abs(fx) >= Math.abs(fz))) m.yaw = fx > 0 ? Math.PI / 2 : -Math.PI / 2;
    else if (zWall) m.yaw = fz > 0 ? 0 : Math.PI;
  }

  /**
   * Crawler movement on three kinds of surface: 'floor' (normal walking, gravity), 'wall' (facing
   * the wall, climbing up or down it) and 'ceiling' (upside down, held up against it).
   */
  crawl(m) {
    const w = this.em.world;
    const speed = m.moveSpeed || 0;
    const diff = angleDiff(m.yaw, m.wantYaw ?? m.yaw);
    if (m.surf !== 'wall') m.yaw += clamp(diff, -0.25, 0.25);
    const fx = Math.sin(m.yaw), fz = Math.cos(m.yaw);
    m.inWater = IS_WATER[w.getBlock(Math.floor(m.pos.x), Math.floor(m.pos.y + m.h * 0.4), Math.floor(m.pos.z))];
    if (m.inWater && m.surf !== 'floor') m.surf = 'floor';
    switch (m.surf) {
      case 'wall': {
        m.vel.x = fx * 0.08; m.vel.z = fz * 0.08; // pressed against the wall
        m.vel.y = speed > 0 ? (m.climbDir > 0 ? 0.12 : -0.1) : 0;
        moveBody(w, m, m.vel.x, m.vel.y, m.vel.z);
        if (!m.collidedH) {
          m.surf = 'floor';
          if (m.climbDir > 0) { m.vel.y = 0.22; m.vel.x = fx * 0.16; m.vel.z = fz * 0.16; } // over the lip
        } else if (m.climbDir > 0 && m.collidedV) m.surf = 'ceiling';
        else if (m.climbDir < 0 && m.onGround) m.surf = 'floor';
        if (Math.abs(diff) > 2.4) { m.surf = 'floor'; m.climbCd = 30; } // wants to go the other way: let go
        break;
      }
      case 'ceiling': {
        m.vel.x += (fx * speed * 0.85 - m.vel.x) * 0.25;
        m.vel.z += (fz * speed * 0.85 - m.vel.z) * 0.25;
        m.vel.y = 0.06;
        moveBody(w, m, m.vel.x, m.vel.y, m.vel.z);
        if (!m.collidedV) { m.surf = 'floor'; m.vel.y = 0; break; } // the ceiling ended: drop
        if (m.collidedH && speed > 0.02) { this.faceWall(m); m.surf = 'wall'; m.climbDir = -1; }
        break;
      }
      default: {
        m.surf = 'floor';
        if (m.inWater) { m.vel.y = Math.min(0.1, m.vel.y + 0.04); m.vel.x *= 0.9; m.vel.z *= 0.9; }
        else m.vel.y = (m.vel.y - 0.08) * 0.98;
        const k = m.onGround ? 0.3 : 0.04;
        m.vel.x += (fx * speed - m.vel.x) * k;
        m.vel.z += (fz * speed - m.vel.z) * k;
        moveBody(w, m, m.vel.x, m.vel.y, m.vel.z);
        if (m.climbCd > 0) m.climbCd--;
        if (m.collidedH && speed > 0.02) {
          if (m.climbOk && !m.climbCd && !m.inWater) { this.faceWall(m); m.surf = 'wall'; m.climbDir = 1; }
          else if (m.onGround) m.vel.y = JUMP;
          else if (m.inWater) m.vel.y = 0.3;
        }
      }
    }
    // Body pose follows the surface: pitched up a wall, rolled over on a ceiling.
    const s = m.scale * m.growth;
    let gPitch = m.surf === 'wall' ? -Math.PI / 2 : 0;
    let gRoll = m.surf === 'ceiling' ? Math.PI : 0;
    let gY = m.surf === 'wall' ? 0.45 * s : m.surf === 'ceiling' ? m.h : 0;
    let gF = m.surf === 'wall' ? m.w / 2 - 0.06 : 0;
    // A hanging dripfang points straight down from its root, like a stone spike.
    if (m.state === 'hang') { gPitch = Math.PI / 2; gRoll = 0; gY = 0.04; gF = -0.4; }
    m.bodyPitch += (gPitch - m.bodyPitch) * 0.35;
    m.bodyRoll += (gRoll - m.bodyRoll) * 0.35;
    m.poseY = (m.poseY || 0) + (gY - (m.poseY || 0)) * 0.35;
    m.poseFwd = (m.poseFwd || 0) + (gF - (m.poseFwd || 0)) * 0.35;
  }

  // ------------------------------------------------------------------ gillbacks
  isWater(x, y, z) { return IS_WATER[this.em.world.getBlock(Math.floor(x), Math.floor(y), Math.floor(z))]; }

  /** Nearest water within reach of m (for one that has lost track of where it came from). */
  findWater(m) {
    const c = { x: Math.floor(m.pos.x), y: Math.floor(m.pos.y), z: Math.floor(m.pos.z) };
    for (let r = 1; r <= 10; r++) {
      for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
        for (let dy = -3; dy <= 1; dy++) if (this.isWater(c.x + dx, c.y + dy, c.z + dz)) return { x: c.x + dx + 0.5, y: c.y + dy, z: c.z + dz + 0.5 };
      }
    }
    return null;
  }

  tickGillback(m) {
    const em = this.em, p = em.player, w = em.world, sp = m.spec;
    const dist = p ? Math.hypot(m.pos.x - p.pos.x, m.pos.z - p.pos.z) : Infinity;
    m.inWater = this.isWater(m.pos.x, m.pos.y + m.h * 0.5, m.pos.z);
    if (m.inWater) {
      m.wet = Math.min(MAX_WET, m.wet + 8);
      m.lastWater = { x: m.pos.x, y: m.pos.y, z: m.pos.z };
    } else {
      m.wet = Math.max(0, m.wet - (em.rain > 0.3 ? 0.2 : 1)); // rain keeps it damp
      if (m.wet <= 0 && m.age % 20 === 0) {
        m.hp -= 1; m.hurtTime = 8;
        if (m.hp <= 0) { em.kill(m, true); return; }
      }
    }
    m.dryness = m.inWater ? 0 : clamp(1 - m.wet / 130, 0, 1);
    const hunting = this.aggro(m, dist) && m.wet > 70;
    if (hunting) this.lookAtPlayer(m); else this.relaxHead(m);

    if (m.inWater) {
      let tx, ty, tz, speed;
      if (hunting) { tx = p.pos.x; ty = p.pos.y + 0.2; tz = p.pos.z; speed = sp.swim; }
      else {
        if (!m.target || --m.goalT <= 0) {
          m.target = null;
          for (let i = 0; i < 10 && !m.target; i++) {
            const t = { x: m.home.x + rnd(-6, 6), y: m.pos.y + rnd(-1.5, 1.5), z: m.home.z + rnd(-6, 6) };
            if (this.isWater(t.x, t.y, t.z) && this.isWater(t.x, t.y + 0.6, t.z)) m.target = t;
          }
          m.goalT = rnd(60, 160);
        }
        const t = m.target || m.pos;
        tx = t.x; ty = t.y; tz = t.z; speed = sp.speed;
      }
      const dx = tx - m.pos.x, dy = ty - m.pos.y, dz = tz - m.pos.z, l = Math.hypot(dx, dy, dz) || 1;
      m.vel.x += ((dx / l) * speed - m.vel.x) * 0.1;
      m.vel.z += ((dz / l) * speed - m.vel.z) * 0.1;
      m.vel.y += ((dy / l) * speed * 0.7 - m.vel.y) * 0.1;
      if (!hunting && m.vel.y > 0 && !this.isWater(m.pos.x, m.pos.y + m.h + 0.15, m.pos.z)) m.vel.y *= 0.2;
      moveBody(w, m, m.vel.x, m.vel.y, m.vel.z);
      if (hunting && m.collidedH) { m.vel.y = 0.42; m.vel.x += Math.sin(m.yaw) * 0.1; m.vel.z += Math.cos(m.yaw) * 0.1; } // scramble onto the bank
      const hs = Math.hypot(m.vel.x, m.vel.z);
      if (hs > 0.005) m.yaw += angleDiff(m.yaw, Math.atan2(m.vel.x, m.vel.z)) * 0.2;
      m.bodyPitch += (clamp(-Math.atan2(m.vel.y, hs + 0.02), -0.6, 0.6) - m.bodyPitch) * 0.15;
      if (hunting) this.bite(m, dist);
      if (hunting && Math.random() < 1 / 200) em.sound(m, 0.8, 1);
      return;
    }

    // On land: after the player while still wet enough, otherwise back to the water.
    let tx, tz, speed;
    if (hunting) { tx = p.pos.x; tz = p.pos.z; speed = sp.chase; }
    else {
      if (!m.lastWater || (Math.hypot(m.lastWater.x - m.pos.x, m.lastWater.z - m.pos.z) < 0.7 && m.onGround)) m.lastWater = this.findWater(m);
      if (m.lastWater) { tx = m.lastWater.x; tz = m.lastWater.z; speed = sp.chase * 0.9; }
      else { tx = m.pos.x + Math.sin(m.yaw); tz = m.pos.z + Math.cos(m.yaw); speed = sp.speed; }
    }
    m.wantYaw = Math.atan2(tx - m.pos.x, tz - m.pos.z);
    m.yaw += clamp(angleDiff(m.yaw, m.wantYaw), -0.22, 0.22);
    const fx = Math.sin(m.yaw), fz = Math.cos(m.yaw), k = m.onGround ? 0.3 : 0.05;
    m.vel.x += (fx * speed - m.vel.x) * k;
    m.vel.z += (fz * speed - m.vel.z) * k;
    m.vel.y = (m.vel.y - 0.08) * 0.98;
    moveBody(w, m, m.vel.x, m.vel.y, m.vel.z);
    if (m.collidedH && m.onGround) m.vel.y = JUMP;
    m.bodyPitch *= 0.8;
    if (hunting) this.bite(m, dist);
    if (m.wet < 90 && m.wet > 88 && !hunting) em.sound(m, 0.7, 1.3); // a dry rasp as it turns back
  }

  // ------------------------------------------------------------------ sunlight
  /** Zombies burn in open daylight (rain and water put them out). */
  burn(m) {
    const em = this.em;
    if (m.dead) return;
    const sunny = em.dayLevel > 0.5 && em.rain < 0.3 && !m.inWater && em.world.lightAt(m.pos.x, m.pos.y + m.h + 0.2, m.pos.z) >= 0.999;
    if (sunny) m.burn = Math.max(m.burn || 0, 30); else if (m.burn > 0) m.burn--;
    if (!(m.burn > 0)) return;
    const pt = em.particles;
    if (pt && m.age % 2 === 0) pt.spawnFlame(m.pos.x + rnd(-0.25, 0.25), m.pos.y + rnd(0.2, m.h), m.pos.z + rnd(-0.25, 0.25));
    if (pt && m.age % 6 === 0) pt.spawnSmoke(m.pos.x, m.pos.y + m.h, m.pos.z, 1, 0.06);
    if (m.age % 20 === 0) {
      m.hp -= 2; m.hurtTime = 6;
      if (m.hp <= 0) em.kill(m, true);
      else if (Math.random() < 0.4) em.sound(m, 0.8, 1.2);
    }
  }

  // ------------------------------------------------------------------ spawning
  /** Every couple of seconds: maybe bring in a monster somewhere dark, out of sight. */
  spawnTick() {
    if (--this.spawnT > 0) return;
    this.spawnT = 30;
    const em = this.em, p = em.player;
    if (!p || em.difficulty === 'peaceful') return;
    const by = {};
    let total = 0;
    for (const m of em.mobs) if (m.spec.hostile && !m.dead) { total++; by[m.type] = (by[m.type] || 0) + 1; }
    if (total >= MAX_HOSTILE) return;
    const night = em.dayLevel < 0.28, r = Math.random();
    if (r < 0.45) { if (night) this.spawnSurface(by); }
    else if (r < 0.85) this.spawnCave(by);
    else this.spawnWater(by, night);
  }

  ring(r0, r1) {
    const p = this.em.player.pos, a = Math.random() * TAU, d = rnd(r0, r1);
    return { x: Math.floor(p.x + Math.cos(a) * d), z: Math.floor(p.z + Math.sin(a) * d) };
  }

  spawnSurface(by) {
    const em = this.em, w = em.world;
    for (let k = 0; k < 4; k++) {
      const { x, z } = this.ring(22, 46);
      if (!w.isLoaded(x, z)) continue;
      const gy = w.topSolidY(x, z);
      if (gy < 1 || !OPAQUE[w.getBlock(x, gy, z)]) continue;
      const a1 = w.getBlock(x, gy + 1, z), a2 = w.getBlock(x, gy + 2, z);
      if (SOLID[a1] || SOLID[a2] || IS_WATER[a1]) continue;
      if (w.blockLightAt(x + 0.5, gy + 1.5, z + 0.5) > 0.2) continue;
      const type = Math.random() < 0.45 ? 'spider' : 'zombie';
      if ((by[type] || 0) >= CAP[type]) continue;
      const biome = w.biomeAt(x, z);
      const n = type === 'zombie' && Math.random() < 0.3 ? 2 : 1;
      for (let i = 0; i < n; i++) em.spawn(type, x + 0.5 + i * 0.7, gy + 1, z + 0.5, this.variant(type, biome, false));
      return;
    }
  }

  spawnCave(by) {
    const em = this.em, w = em.world, p = em.player.pos;
    for (let k = 0; k < 4; k++) {
      const { x, z } = this.ring(14, 40);
      if (!w.isLoaded(x, z)) continue;
      const top = w.topSolidY(x, z);
      if (top < 14) continue;
      let y = 4 + Math.floor(Math.random() * (top - 10)), found = -1;
      for (let i = 0; i < 14 && y > 2; i++, y--) {
        const c = w.getBlock(x, y, z);
        if (!SOLID[c] && !IS_WATER[c] && !SOLID[w.getBlock(x, y + 1, z)] && OPAQUE[w.getBlock(x, y - 1, z)]) { found = y; break; }
      }
      if (found < 0) continue;
      if (w.lightAt(x + 0.5, found + 0.5, z + 0.5) > 0.61) continue; // open to the sky
      if (w.blockLightAt(x + 0.5, found + 0.5, z + 0.5) > 0.2) continue;
      if (Math.abs(found - p.y) < 6 && Math.hypot(x - p.x, z - p.z) < 18) continue;
      let ceil = -1;
      for (let yy = found + 2; yy < found + 10; yy++) if (OPAQUE[w.getBlock(x, yy, z)]) { ceil = yy; break; }
      const r = Math.random();
      const type = ceil > 0 && r < 0.32 ? 'dripfang' : r < 0.68 ? 'spider' : 'zombie';
      if ((by[type] || 0) >= CAP[type]) continue;
      if (type === 'dripfang') {
        const m = em.spawn('dripfang', x + 0.5, ceil - 0.72, z + 0.5); // just under the ceiling
        if (m) { m.state = 'hang'; m.surf = 'ceiling'; m.fold = 1; m.bodyPitch = Math.PI / 2; m.poseY = 0.04; m.poseFwd = -0.4; }
      } else {
        // Caves are tight: only smaller spiders squeeze in here.
        em.spawn(type, x + 0.5, found, z + 0.5, this.variant(type, w.biomeAt(x, z), true), false, { maxSize: 1.15 });
      }
      return;
    }
  }

  spawnWater(by, night) {
    const em = this.em, w = em.world;
    if ((by.gillback || 0) >= CAP.gillback) return;
    if (!night && Math.random() < 0.65) return;
    for (let k = 0; k < 4; k++) {
      const { x, z } = this.ring(16, 40);
      if (!w.isLoaded(x, z)) continue;
      const gy = w.topSolidY(x, z);
      if (gy < 1) continue;
      let n = 0;
      while (IS_WATER[w.getBlock(x, gy + 1 + n, z)]) n++;
      if (n < 2) continue;
      const biome = w.biomeAt(x, z);
      const v = n >= 6 ? 2 : biome === BIOME.FOREST || biome === BIOME.TAIGA ? 1 : 0;
      em.spawn('gillback', x + 0.5, gy + 1.1, z + 0.5, v);
      return;
    }
  }

  variant(type, biome, cave) {
    if (type === 'spider') return cave ? 0 : biome === BIOME.SNOWY ? 2 : Math.random() < 0.6 ? 1 : 0;
    if (type === 'zombie') return cave && Math.random() < 0.6 ? 1 : Math.floor(Math.random() * 3);
    return null;
  }
}
