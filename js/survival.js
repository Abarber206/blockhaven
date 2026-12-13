// Survival rules: health, hunger/saturation/exhaustion, regeneration, starvation,
// drowning, fall damage and damage cooldowns. Ticked at 20 TPS.

export const MAX_HP = 20;
export const MAX_FOOD = 20;
export const MAX_AIR = 300;

export class Vitals {
  constructor() { this.reset(); }

  reset() {
    this.hp = MAX_HP;
    this.food = MAX_FOOD;
    this.sat = 5;
    this.exhaustion = 0;
    this.air = MAX_AIR;
    this.maxAir = MAX_AIR;
    this.regenTimer = 0;
    this.starveTimer = 0;
    this.invuln = 0;
    this.dead = false;
    this.lastCause = '';
  }

  toJSON() { return { hp: this.hp, food: this.food, sat: this.sat, exhaustion: this.exhaustion, air: this.air }; }
  load(o) {
    if (!o) return;
    for (const k of ['hp', 'food', 'sat', 'exhaustion', 'air']) if (typeof o[k] === 'number') this[k] = o[k];
    this.dead = this.hp <= 0;
  }

  exhaust(n) { this.exhaustion = Math.min(40, this.exhaustion + n); }

  /** Applies damage. Returns true if it landed (not blocked by the cooldown). */
  damage(n, cause = 'died', bypassCooldown = false) {
    if (this.dead || n <= 0) return false;
    if (this.invuln > 0 && !bypassCooldown) return false;
    this.hp = Math.max(0, this.hp - n);
    this.invuln = 10;
    this.lastCause = cause;
    this.exhaust(0.1);
    if (this.hp <= 0) this.dead = true;
    return true;
  }

  heal(n) { if (!this.dead) this.hp = Math.min(MAX_HP, this.hp + n); }

  eat(food, sat) {
    this.food = Math.min(MAX_FOOD, this.food + food);
    this.sat = Math.min(this.food, this.sat + sat);
  }

  /**
   * ctx: { headInWater, peaceful }
   * Returns { damaged: cause | null }
   */
  tick(ctx) {
    const out = { damaged: null };
    if (this.dead) return out;
    if (this.invuln > 0) this.invuln--;

    // Exhaustion -> saturation -> food.
    if (this.exhaustion >= 4) {
      this.exhaustion -= 4;
      if (this.sat > 0) this.sat = Math.max(0, this.sat - 1);
      else if (!ctx.peaceful) this.food = Math.max(0, this.food - 1);
    }

    if (ctx.peaceful) {
      if (++this.regenTimer >= 20) {
        this.regenTimer = 0;
        if (this.hp < MAX_HP) this.heal(1);
        if (this.food < MAX_FOOD) this.food++;
      }
    } else if (this.food >= MAX_FOOD && this.sat > 0 && this.hp < MAX_HP) {
      // Fast regeneration while saturated.
      if (++this.regenTimer >= 10) {
        this.regenTimer = 0;
        const use = Math.min(this.sat, 6);
        this.heal(use / 6);
        this.exhaust(use);
      }
    } else if (this.food >= 18 && this.hp < MAX_HP) {
      if (++this.regenTimer >= 80) { this.regenTimer = 0; this.heal(1); this.exhaust(6); }
    } else if (this.food <= 0) {
      if (++this.starveTimer >= 80) {
        this.starveTimer = 0;
        if (this.hp > 1 && this.damage(1, 'starved to death', true)) out.damaged = 'starve';
      }
    } else { this.regenTimer = 0; this.starveTimer = 0; }

    // Breath.
    if (ctx.headInWater) {
      this.air--;
      if (this.air <= -20) {
        this.air = 0;
        if (this.damage(2, 'drowned', true)) out.damaged = 'drown';
      }
    } else if (this.air < MAX_AIR) this.air = Math.min(MAX_AIR, this.air + 5);
    return out;
  }
}

/** Fall damage for a landing after falling `dist` blocks onto `blockId`. */
export function fallDamage(dist, softLanding) {
  const d = Math.ceil(dist - 3);
  if (d <= 0) return 0;
  return softLanding ? Math.ceil(d * 0.2) : d;
}
