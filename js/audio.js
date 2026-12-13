// Blockhaven sound engine.
//
// Every sound is synthesised once into a small bank of varied "takes", the way a sample library
// holds several recordings of each sound. Takes play through 3D panners (distance falloff and
// left/right placement) and a generated convolution reverb that grows in caves.
//
// Recorded samples listed in sounds/manifest.json replace any bank they name. Anything not listed
// falls back to synthesis. See sounds/README.md for the bank names.

const TAU = Math.PI * 2;
const rand = (a, b) => a + Math.random() * (b - a);
const clamp01 = (v) => Math.max(0, Math.min(1, v));

// ---------------------------------------------------------------------------
// DSP building blocks (offline, sample by sample)
// ---------------------------------------------------------------------------
class Biquad {
  constructor(sr, type, freq, q = 0.707) {
    this.sr = sr; this.type = type; this.q = q;
    this.x1 = this.x2 = this.y1 = this.y2 = 0;
    this.set(freq, q);
  }
  set(freq, q = this.q) {
    const w = TAU * Math.min(Math.max(freq, 10), this.sr * 0.45) / this.sr;
    const cs = Math.cos(w), al = Math.sin(w) / (2 * q);
    let b0, b1, b2;
    if (this.type === 'lowpass') { b0 = (1 - cs) / 2; b1 = 1 - cs; b2 = b0; }
    else if (this.type === 'highpass') { b0 = (1 + cs) / 2; b1 = -(1 + cs); b2 = b0; }
    else { b0 = al; b1 = 0; b2 = -al; } // band-pass, 0 dB peak
    const a0 = 1 + al;
    this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0;
    this.a1 = (-2 * cs) / a0; this.a2 = (1 - al) / a0;
  }
  p(x) {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = y;
    return y;
  }
}

/** A buffer being written. With wrap, writes past the end fold back to the start (seamless loops). */
class Track {
  constructor(sr, dur, wrap = false) { this.sr = sr; this.d = new Float32Array(Math.ceil(sr * dur)); this.wrap = wrap; }
  add(i, v) {
    const n = this.d.length;
    if (i < n) this.d[i] += v;
    else if (this.wrap) this.d[i % n] += v;
  }
}

/** Filtered noise grain: short attack, exponential decay. f1 sweeps the filter. */
function burst(tr, t, dur, { type = 'bandpass', f = 1000, f1 = 0, q = 1, amp = 1, attack = 0.001, curve = 5 } = {}) {
  const sr = tr.sr, n = Math.floor(dur * sr), s0 = Math.floor(t * sr);
  const na = Math.max(1, Math.floor(attack * sr)), nd = Math.max(1, n - na);
  const flt = new Biquad(sr, type, f, q);
  for (let i = 0; i < n; i++) {
    if (f1 && (i & 31) === 0) flt.set(f * Math.pow(f1 / f, i / n));
    const env = i < na ? i / na : Math.exp((-curve * (i - na)) / nd);
    tr.add(s0 + i, flt.p(Math.random() * 2 - 1) * env * amp);
  }
}

/** Damped sinusoid: a struck resonance (wood body, stone ping, glass). */
function ring(tr, t, f, decay, amp, f1 = 0) {
  const sr = tr.sr, n = Math.floor(Math.min(decay * 7, 2.5) * sr), s0 = Math.floor(t * sr);
  const na = Math.max(1, Math.floor(0.0007 * sr));
  let ph = Math.random() * TAU;
  for (let i = 0; i < n; i++) {
    const fr = f1 ? f * Math.pow(f1 / f, i / n) : f;
    ph += (TAU * fr) / sr;
    const env = Math.exp(-i / sr / decay) * (i < na ? i / na : 1);
    tr.add(s0 + i, Math.sin(ph) * env * amp);
  }
}

/** Low body impact: a falling sine plus low noise. */
function thump(tr, t, f, dur, amp) {
  ring(tr, t, f * 1.5, dur * 0.3, amp, f * 0.6);
  burst(tr, t, dur, { type: 'lowpass', f: f * 2.2, q: 0.7, amp: amp * 0.5, attack: 0.002, curve: 5 });
}

/** Smooth tonal glide (birds, bubbles, UI). shape: 'swell' (sin²) or 'pluck' (fast attack, decay). */
function chirp(tr, t, dur, f0, f1, amp, { vib = 0, vibRate = 0, harm = 0, shape = 'swell' } = {}) {
  const sr = tr.sr, n = Math.floor(dur * sr), s0 = Math.floor(t * sr), na = Math.max(1, Math.floor(0.002 * sr));
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const x = i / n;
    const fr = f0 * Math.pow(f1 / f0, x) * (1 + vib * Math.sin((TAU * vibRate * i) / sr));
    ph += (TAU * fr) / sr;
    const env = shape === 'swell' ? Math.sin(Math.PI * x) ** 2 : (i < na ? i / na : 1) * Math.exp(-5 * x);
    tr.add(s0 + i, (Math.sin(ph) + harm * Math.sin(2 * ph)) * env * amp);
  }
}

function lerpKeys(keys, x, out) {
  let k = 0;
  while (k < keys.length - 2 && x > keys[k + 1][0]) k++;
  const a = keys[k], b = keys[k + 1] || a, span = b[0] - a[0];
  const u = span > 0 ? clamp01((x - a[0]) / span) : 0;
  for (let j = 1; j < a.length; j++) out[j - 1] = a[j] + (b[j] - a[j]) * u;
  return out;
}

/**
 * Formant voice: a glottal pulse train with pitch jitter, mixed with breath noise, through three
 * band-pass formant resonators whose frequencies follow keyframes (so the "vowel" changes).
 * v = { dur, f0: [[x, Hz]], fm: [[x, F1, F2, F3]], amp: [[x, a]], noise, jitter, vib: [rate, depth],
 *       rough: [rate, depth], bw: [B1, B2, B3], gains: [g1, g2, g3] }
 */
function voice(tr, t, v) {
  const sr = tr.sr, n = Math.floor(v.dur * sr), s0 = Math.floor(t * sr);
  const bw = v.bw || [100, 140, 200], g = v.gains || [1, 0.6, 0.3], noise = v.noise || 0;
  const F = [new Biquad(sr, 'bandpass', 500, 5), new Biquad(sr, 'bandpass', 1500, 8), new Biquad(sr, 'bandpass', 2500, 10)];
  const fv = [0], fm = [0, 0, 0], av = [0];
  let ph = 0, prev = 0, jit = 0;
  for (let i = 0; i < n; i++) {
    const x = i / n;
    if ((i & 31) === 0) {
      lerpKeys(v.f0, x, fv); lerpKeys(v.fm, x, fm); lerpKeys(v.amp, x, av);
      for (let j = 0; j < 3; j++) F[j].set(fm[j], fm[j] / bw[j]);
      jit += ((Math.random() * 2 - 1) * (v.jitter || 0) - jit) * 0.3;
    }
    let f = fv[0] * (1 + jit);
    if (v.vib) f *= 1 + v.vib[1] * Math.sin((TAU * v.vib[0] * i) / sr);
    ph += f / sr;
    if (ph >= 1) ph -= 1;
    // Rosenberg glottal pulse; its derivative (lip radiation) gives a bright, natural source.
    const gl = ph < 0.4 ? 0.5 * (1 - Math.cos((Math.PI * ph) / 0.4)) : ph < 0.56 ? Math.cos((Math.PI * (ph - 0.4)) / 0.32) : 0;
    const d = ((gl - prev) * sr) / (f * 4);
    prev = gl;
    const e = d * (1 - noise) + (Math.random() * 2 - 1) * noise * 0.8;
    let y = 0;
    for (let j = 0; j < 3; j++) y += F[j].p(e) * g[j];
    let a = av[0];
    if (v.rough) a *= 1 - v.rough[1] * 0.5 * (1 + Math.sin((TAU * v.rough[0] * i) / sr));
    tr.add(s0 + i, y * a);
  }
}

/** Peak-normalise, trim trailing silence and fade the tail. */
function finish(d, peak = 0.9) {
  let max = 0, last = 0;
  for (let i = 0; i < d.length; i++) { const a = Math.abs(d[i]); if (a > max) max = a; }
  if (max < 1e-9) return d.slice(0, 1);
  const k = peak / max;
  for (let i = 0; i < d.length; i++) { d[i] *= k; if (Math.abs(d[i]) > 2e-4) last = i; }
  const end = Math.min(d.length, last + 64), fade = Math.min(256, end);
  for (let i = 0; i < fade; i++) d[end - 1 - i] *= i / fade;
  return d.slice(0, end);
}

/** Make a long noise track loop seamlessly by cross-fading its extra tail into its head. */
function loopify(d, sr, len) {
  const n = Math.floor(len * sr), f = d.length - n, out = d.slice(0, n);
  for (let i = 0; i < f; i++) {
    const u = i / f;
    out[i] = d[i] * Math.sin((u * Math.PI) / 2) + d[n + i] * Math.cos((u * Math.PI) / 2);
  }
  return out;
}

function normalizeLoop(chs, peak) {
  let max = 0;
  for (const d of chs) for (let i = 0; i < d.length; i++) max = Math.max(max, Math.abs(d[i]));
  if (max > 0) for (const d of chs) for (let i = 0; i < d.length; i++) d[i] *= peak / max;
  return chs;
}

// ---------------------------------------------------------------------------
// Block materials: one "contact" recipe each, used for steps, digging, placing and breaking
// ---------------------------------------------------------------------------
const grains = (tr, t, n, spread, fLo, fHi, dLo, dHi, aLo, aHi, a, bias = 1.5, q = [1, 2]) => {
  for (let i = 0; i < n; i++) {
    burst(tr, t + spread * Math.random() ** bias, rand(dLo, dHi), { f: rand(fLo, fHi), q: rand(q[0], q[1]), amp: rand(aLo, aHi) * a, curve: 4 });
  }
};

const RECIPES = {
  grass(tr, t, a) { // soft rustle over a muffled footfall
    thump(tr, t, 85, 0.08, 0.35 * a);
    burst(tr, t, 0.12, { f: 1600, q: 0.6, amp: 0.25 * a, attack: 0.006, curve: 4 });
    grains(tr, t, 12 + ((Math.random() * 8) | 0), 0.11, 2500, 7500, 0.006, 0.025, 0.15, 0.5, a, 1.5, [0.8, 1.8]);
  },
  foliage(tr, t, a) { // crisp leaf rustle
    burst(tr, t, 0.2, { f: 3000, q: 0.5, amp: 0.15 * a, attack: 0.02, curve: 3 });
    grains(tr, t, 22, 0.22, 2000, 8000, 0.01, 0.04, 0.1, 0.4, a, 1.2);
  },
  dirt(tr, t, a) { // dull crumbly thud
    thump(tr, t, 105, 0.09, 0.7 * a);
    burst(tr, t, 0.08, { type: 'lowpass', f: 900, amp: 0.35 * a, curve: 5 });
    grains(tr, t, 10, 0.08, 400, 1800, 0.005, 0.02, 0.2, 0.5, a);
  },
  gravel(tr, t, a) { // dense crackle of small stones
    thump(tr, t, 95, 0.08, 0.5 * a);
    grains(tr, t, 28, 0.13, 1500, 6000, 0.002, 0.007, 0.3, 0.9, a, 2, [1.5, 3]);
    grains(tr, t, 8, 0.1, 500, 1200, 0.006, 0.015, 0.3, 0.6, a);
  },
  stone(tr, t, a) { // sharp click with a short ping
    burst(tr, t, 0.004, { type: 'highpass', f: 3500, amp: 0.8 * a, curve: 3 });
    ring(tr, t, rand(850, 1300), 0.01, 0.35 * a);
    ring(tr, t, rand(2000, 2600), 0.006, 0.25 * a);
    thump(tr, t, 140, 0.05, 0.6 * a);
    grains(tr, t, 5, 0.025, 2500, 6000, 0.002, 0.006, 0.2, 0.5, a);
  },
  wood(tr, t, a) { // hollow knock: inharmonic plank modes
    const f0 = rand(160, 230);
    ring(tr, t, f0, 0.045, 0.7 * a);
    ring(tr, t, f0 * 2.4, 0.03, 0.4 * a);
    ring(tr, t, f0 * 4.3, 0.015, 0.2 * a);
    burst(tr, t, 0.04, { f: 700, q: 2.5, amp: 0.4 * a, curve: 6 });
    burst(tr, t, 0.003, { type: 'highpass', f: 2500, amp: 0.4 * a });
    thump(tr, t, 110, 0.06, 0.4 * a);
  },
  sand(tr, t, a) { // soft shifting hiss
    burst(tr, t, 0.17, { f: rand(1400, 2200), q: 0.7, amp: 0.5 * a, attack: 0.025, curve: 3.5 });
    burst(tr, t, 0.1, { type: 'lowpass', f: 500, amp: 0.25 * a, attack: 0.01 });
    grains(tr, t, 8, 0.14, 1500, 3500, 0.01, 0.03, 0.08, 0.2, a, 1);
    thump(tr, t, 75, 0.06, 0.2 * a);
  },
  snow(tr, t, a) { // two-stage compacting crunch
    thump(tr, t, 85, 0.07, 0.35 * a);
    burst(tr, t, 0.12, { type: 'lowpass', f: 1800, amp: 0.2 * a, attack: 0.01 });
    grains(tr, t, 12, 0.05, 700, 2800, 0.003, 0.012, 0.25, 0.7, a, 1, [1.2, 2.5]);
    grains(tr, t + rand(0.05, 0.08), 12, 0.05, 700, 2800, 0.003, 0.012, 0.18, 0.5, a, 1, [1.2, 2.5]);
  },
  cloth(tr, t, a) { // muffled soft pad
    burst(tr, t, 0.14, { type: 'lowpass', f: rand(600, 900), q: 0.6, amp: 0.6 * a, attack: 0.012, curve: 3.5 });
    burst(tr, t, 0.09, { f: 1200, q: 0.8, amp: 0.15 * a, attack: 0.01 });
    thump(tr, t, 70, 0.07, 0.25 * a);
  },
  glass(tr, t, a) { // bright clink
    burst(tr, t, 0.003, { type: 'highpass', f: 5000, amp: 0.5 * a });
    const f = rand(2400, 3200);
    ring(tr, t, f, 0.03, 0.4 * a);
    ring(tr, t, f * 1.52, 0.02, 0.25 * a);
    ring(tr, t, f * 2.71, 0.012, 0.15 * a);
    thump(tr, t, 150, 0.04, 0.35 * a);
  },
};

const HARD = new Set(['stone', 'wood', 'glass']);
/** Relative loudness of each material once its takes are normalised. */
const MAT_GAIN = { grass: 0.8, foliage: 0.6, dirt: 0.9, gravel: 0.85, stone: 0.8, wood: 0.95, sand: 0.6, glass: 0.7, snow: 0.75, cloth: 0.6 };

function shatter(tr) {
  burst(tr, 0, 0.35, { type: 'highpass', f: 2500, amp: 0.5, curve: 6 });
  thump(tr, 0, 140, 0.05, 0.4);
  for (let i = 0; i < 45; i++) {
    const t = 0.3 * Math.random() ** 2;
    ring(tr, t, rand(2000, 8000), rand(0.005, 0.03), rand(0.1, 0.4) * Math.exp(-t * 5));
  }
  for (let i = 0; i < 6; i++) ring(tr, rand(0.2, 0.45), rand(3000, 7000), rand(0.01, 0.03), rand(0.04, 0.1));
}

function bubble(tr, t, amp) {
  const f = rand(300, 1200);
  chirp(tr, t, rand(0.02, 0.05), f, f * rand(1.6, 2.2), amp, { shape: 'pluck' });
}

// ---------------------------------------------------------------------------
// Creatures and other effects
// ---------------------------------------------------------------------------
const CREATURES = {
  cow: { len: 1.6, make(tr) { // "mmm-ooo": closed lips opening to an open vowel
    const p = rand(0.88, 1.12), d = rand(1.0, 1.4);
    voice(tr, 0.01, { dur: d, f0: [[0, 92 * p], [0.18, 118 * p], [0.6, 126 * p], [1, 96 * p]],
      fm: [[0, 280, 700, 2200], [0.2, 520, 900, 2400], [0.7, 620, 1000, 2500], [1, 360, 780, 2300]],
      amp: [[0, 0], [0.1, 0.6], [0.3, 1], [0.8, 0.85], [1, 0]], noise: 0.12, jitter: 0.012, vib: [5, 0.015], bw: [110, 140, 200] });
  } },
  pig: { len: 0.8, make(tr) { // breathy snorting grunts
    let t = 0.005;
    const n = 2 + (Math.random() < 0.5 ? 1 : 0);
    for (let k = 0; k < n; k++) {
      const d = rand(0.12, 0.2), p = rand(0.9, 1.15);
      voice(tr, t, { dur: d, f0: [[0, 150 * p], [1, 105 * p]], fm: [[0, 480, 1150, 2500], [1, 360, 900, 2300]],
        amp: [[0, 0], [0.15, 1], [0.6, 0.7], [1, 0]], noise: 0.5, jitter: 0.05, rough: [38, 0.7], bw: [150, 200, 260] });
      t += d + rand(0.04, 0.1);
    }
  } },
  chicken: { len: 0.95, make(tr) { // clucks, often ending in a rising "b-gawk"
    let t = 0.005;
    const n = 2 + ((Math.random() * 3) | 0);
    for (let k = 0; k < n; k++) {
      const d = rand(0.05, 0.08), p = rand(0.9, 1.1);
      voice(tr, t, { dur: d, f0: [[0, 380 * p], [0.4, 520 * p], [1, 430 * p]], fm: [[0, 720, 1700, 2900], [1, 650, 1500, 2800]],
        amp: [[0, 0], [0.2, 1], [1, 0]], noise: 0.2, jitter: 0.03, bw: [160, 220, 300] });
      t += d + rand(0.05, 0.1);
    }
    if (Math.random() < 0.7) {
      voice(tr, t + 0.04, { dur: rand(0.2, 0.28), f0: [[0, 450], [0.3, 720], [1, 580]],
        fm: [[0, 800, 1800, 3000], [0.4, 850, 1600, 2900], [1, 620, 1300, 2700]],
        amp: [[0, 0], [0.1, 1], [0.7, 0.8], [1, 0]], noise: 0.18, jitter: 0.03, bw: [160, 220, 300] });
    }
  } },
  deer: { len: 0.7, make(tr) { // nasal bleat with a fast tremolo
    const p = rand(0.9, 1.12), d = rand(0.32, 0.5);
    voice(tr, 0.005, { dur: d, f0: [[0, 380 * p], [0.3, 470 * p], [1, 350 * p]], fm: [[0, 560, 1650, 2700], [1, 480, 1400, 2600]],
      amp: [[0, 0], [0.12, 1], [0.75, 0.8], [1, 0]], noise: 0.25, jitter: 0.02, vib: [9, 0.05], bw: [120, 180, 260] });
  } },
  squirrel: { len: 0.9, make(tr) { // rapid squeaky chatter
    let t = 0.005;
    const n = 6 + ((Math.random() * 6) | 0), base = rand(1500, 2100);
    for (let k = 0; k < n; k++) {
      const d = rand(0.022, 0.04);
      voice(tr, t, { dur: d, f0: [[0, base * rand(0.95, 1.1)], [1, base * 0.78]], fm: [[0, 2600, 4200, 6200], [1, 2300, 3800, 5800]],
        amp: [[0, 0], [0.2, 1], [1, 0]], noise: 0.3, jitter: 0.02, bw: [400, 600, 900] });
      t += d + rand(0.025, 0.05);
    }
  } },
  bear: { len: 1.6, make(tr) { // rough, breathy growl
    const p = rand(0.9, 1.1), d = rand(0.9, 1.3);
    voice(tr, 0.01, { dur: d, f0: [[0, 68 * p], [0.3, 96 * p], [0.7, 84 * p], [1, 58 * p]],
      fm: [[0, 420, 880, 2100], [0.35, 580, 1020, 2300], [1, 380, 820, 2000]],
      amp: [[0, 0], [0.2, 0.8], [0.45, 1], [0.85, 0.7], [1, 0]], noise: 0.45, jitter: 0.09, rough: [27, 0.8], bw: [160, 200, 280] });
    burst(tr, 0.01, d, { type: 'lowpass', f: 260, q: 0.7, amp: 0.25, attack: 0.15, curve: 2 });
  } },
  spider: { len: 0.9, make(tr) { // a dry hiss over fast chittering clicks
    burst(tr, 0.01, rand(0.35, 0.55), { type: 'bandpass', f: rand(3200, 4200), q: 0.9, amp: 0.55, attack: 0.06, curve: 2.5 });
    let t = 0.02;
    const n = 6 + ((Math.random() * 6) | 0);
    for (let k = 0; k < n; k++) {
      burst(tr, t, 0.012, { type: 'bandpass', f: rand(1800, 2600), q: 4, amp: rand(0.5, 0.9), curve: 6 });
      t += rand(0.025, 0.05);
    }
  } },
  zombie: { len: 1.6, make(tr) { // a slow, hollow moan
    const p = rand(0.88, 1.1), d = rand(0.9, 1.3);
    voice(tr, 0.01, { dur: d, f0: [[0, 92 * p], [0.35, 108 * p], [1, 74 * p]],
      fm: [[0, 330, 640, 2200], [0.4, 420, 760, 2300], [1, 300, 600, 2100]],
      amp: [[0, 0], [0.25, 0.9], [0.6, 1], [1, 0]], noise: 0.38, jitter: 0.07, rough: [19, 0.6], vib: [3.5, 0.03], bw: [130, 170, 240] });
  } },
  dripfang: { len: 1.0, make(tr) { // stony rattle, then a thin shriek
    let t = 0.005;
    for (let k = 0; k < 7; k++) { burst(tr, t, 0.02, { type: 'bandpass', f: rand(900, 1500), q: 3, amp: rand(0.4, 0.8), curve: 5 }); t += rand(0.03, 0.06); }
    voice(tr, t, { dur: rand(0.3, 0.45), f0: [[0, 620], [0.4, 980], [1, 760]], fm: [[0, 1300, 2600, 3600], [1, 1100, 2400, 3400]],
      amp: [[0, 0], [0.15, 1], [0.7, 0.6], [1, 0]], noise: 0.55, jitter: 0.06, bw: [300, 400, 500] });
  } },
  gillback: { len: 1.1, make(tr) { // a wet, gurgling croak
    const p = rand(0.9, 1.1), d = rand(0.45, 0.7);
    voice(tr, 0.01, { dur: d, f0: [[0, 78 * p], [0.5, 66 * p], [1, 52 * p]], fm: [[0, 360, 900, 2100], [1, 300, 760, 2000]],
      amp: [[0, 0], [0.12, 1], [0.8, 0.7], [1, 0]], noise: 0.4, jitter: 0.1, rough: [31, 0.9], bw: [140, 200, 280] });
    for (let k = 0; k < 4; k++) chirp(tr, 0.05 + Math.random() * d, rand(0.03, 0.06), rand(250, 400), rand(500, 800), 0.25, { shape: 'pluck' });
  } },
};

const FX = {
  hurt: { len: 0.4, make(tr) {
    const p = rand(0.92, 1.08);
    voice(tr, 0.003, { dur: 0.22, f0: [[0, 210 * p], [0.3, 190 * p], [1, 125 * p]], fm: [[0, 680, 1180, 2500], [1, 560, 1000, 2400]],
      amp: [[0, 0], [0.08, 1], [0.5, 0.7], [1, 0]], noise: 0.3, jitter: 0.03, bw: [110, 150, 220] });
    thump(tr, 0.002, 100, 0.08, 0.3);
  } },
  burp: { len: 0.6, takes: 3, make(tr) {
    voice(tr, 0.005, { dur: rand(0.3, 0.45), f0: [[0, 98], [0.5, 88], [1, 72]], fm: [[0, 500, 1000, 2300], [1, 430, 880, 2200]],
      amp: [[0, 0], [0.1, 1], [0.7, 0.8], [1, 0]], noise: 0.2, jitter: 0.06, rough: [24, 0.7] });
  } },
  eat: { len: 0.15, make(tr) {
    grains(tr, 0.002, 12, 0.06, 900, 3500, 0.003, 0.01, 0.3, 0.8, 1, 1);
    thump(tr, 0.002, 120, 0.05, 0.3);
    burst(tr, 0.002, 0.06, { type: 'lowpass', f: 800, amp: 0.2 });
  } },
  pickup: { len: 0.2, takes: 4, make(tr) { // a soft "tuck" into the pack: cloth rustle over a muffled thump
    thump(tr, 0.002, rand(150, 190), 0.05, 0.5);
    burst(tr, 0.004, rand(0.07, 0.1), { type: 'bandpass', f: rand(1400, 2200), q: 0.7, amp: 0.35, attack: 0.012, curve: 4 });
    burst(tr, 0.002, 0.04, { type: 'lowpass', f: 900, amp: 0.25, attack: 0.004, curve: 4 });
  } },
  whoosh: { len: 0.25, make(tr) {
    burst(tr, 0, 0.22, { f: 2600, f1: 500, q: 1.1, amp: 1, attack: 0.07, curve: 2.5 });
  } },
  click: { len: 0.06, takes: 3, make(tr) { // a soft wooden tick, like a well-made button
    burst(tr, 0, 0.012, { type: 'lowpass', f: 2200, amp: 0.5, attack: 0.0008, curve: 5 });
    ring(tr, 0, rand(520, 600), 0.012, 0.45);
    ring(tr, 0, rand(1250, 1400), 0.005, 0.12);
  } },
  blip: { len: 1.2, takes: 1, make(tr) { // one warm felt-mallet tone (a wooden bar, not a beep)
    const f = 392;
    ring(tr, 0.006, f, 0.32, 0.55); ring(tr, 0.006, f * 3.98, 0.03, 0.08); ring(tr, 0.006, f * 2, 0.09, 0.08);
    burst(tr, 0.002, 0.01, { type: 'lowpass', f: 1200, amp: 0.12 });
  } },
  splash: { len: 1.0, takes: 3, make(tr) {
    burst(tr, 0, 0.55, { type: 'lowpass', f: 4000, f1: 300, amp: 0.8, attack: 0.005, curve: 3 });
    burst(tr, 0, 0.4, { type: 'lowpass', f: 700, amp: 0.5 });
    thump(tr, 0, 70, 0.12, 0.6);
    for (let i = 0; i < 18; i++) { const t = 0.04 + 0.6 * Math.random() ** 1.3; bubble(tr, t, rand(0.1, 0.3) * (1 - t)); }
  } },
  thunder: { len: 5.5, takes: 3, make(tr) { // a crack, then a long rolling rumble with swells
    const sr = tr.sr, n = tr.d.length;
    const lp = new Biquad(sr, 'lowpass', 160, 0.7), lp2 = new Biquad(sr, 'lowpass', 700, 0.6);
    const swells = [];
    for (let k = 0; k < 6; k++) swells.push([rand(0.05, 3.6), rand(0.25, 1.1), rand(0.4, 1)]);
    let brown = 0;
    for (let i = 0; i < n; i++) {
      const t = i / sr, w = Math.random() * 2 - 1;
      brown = (brown + 0.02 * w) / 1.02;
      let sw = 0;
      for (const [c, wd, a] of swells) { const x = (t - c) / wd; sw += a * Math.exp(-x * x); }
      const env = Math.exp(-t * 0.55) * Math.min(1, t / 0.02);
      tr.d[i] = lp.p(brown * 9) * env * (0.3 + sw) + lp2.p(w) * 0.14 * Math.exp(-t * 2.5);
    }
    burst(tr, 0, 0.3, { type: 'bandpass', f: 1600, q: 0.5, amp: 0.45, attack: 0.002, curve: 4 });
  } },
  craft: { len: 0.45, takes: 3, make(tr) { // pieces fitted together: two soft wooden knocks and a rustle
    const f = rand(260, 330);
    ring(tr, 0.004, f, 0.025, 0.5); burst(tr, 0.002, 0.012, { type: 'lowpass', f: 1800, amp: 0.4, attack: 0.0008 });
    ring(tr, 0.13, f * 1.12, 0.02, 0.35); burst(tr, 0.128, 0.01, { type: 'lowpass', f: 1600, amp: 0.3, attack: 0.0008 });
    burst(tr, 0.02, 0.28, { type: 'bandpass', f: 1800, q: 0.6, amp: 0.12, attack: 0.05, curve: 3 });
  } },
  owl: { len: 1.6, takes: 3, make(tr) { // two soft, breathy hoots, the second longer and lower
    const f = rand(330, 390);
    for (const [t, d, m] of [[0.02, 0.26, 1], [0.42, 0.55, 0.94]]) {
      voice(tr, t, { dur: d, f0: [[0, f * m * 0.97], [0.3, f * m], [1, f * m * 0.9]], fm: [[0, 360, 700, 2500], [1, 330, 650, 2400]],
        amp: [[0, 0], [0.25, 1], [0.7, 0.8], [1, 0]], noise: 0.45, jitter: 0.01, bw: [60, 120, 300], gains: [1, 0.25, 0.05] });
    }
  } },
  frog: { len: 0.7, takes: 4, make(tr) { // a low, rattly croak
    const f = rand(95, 130), n = 2 + ((Math.random() * 2) | 0);
    for (let k = 0; k < n; k++) {
      voice(tr, 0.02 + k * 0.17, { dur: 0.13, f0: [[0, f], [1, f * 0.92]], fm: [[0, 420, 1100, 2400], [1, 380, 900, 2300]],
        amp: [[0, 0], [0.15, 1], [0.8, 0.8], [1, 0]], noise: 0.1, jitter: 0.04, rough: [38, 0.9] });
    }
  } },
  crackle: { len: 0.5, takes: 5, make(tr) { // a burning stick: a few dry pops and a soft hiss
    for (let i = 0, n = 2 + ((Math.random() * 4) | 0); i < n; i++) {
      burst(tr, rand(0, 0.4), rand(0.002, 0.006), { type: 'bandpass', f: rand(1500, 4500), q: rand(0.8, 2), amp: rand(0.3, 1), attack: 0.0004, curve: 6 });
    }
    burst(tr, 0, 0.45, { type: 'bandpass', f: 3000, q: 0.5, amp: 0.05, attack: 0.1, curve: 2 });
  } },
  flap: { len: 0.6, takes: 3, make(tr) { // a bird taking off: quick soft wingbeats
    const n = 4 + ((Math.random() * 3) | 0), rate = rand(11, 15);
    for (let k = 0; k < n; k++) burst(tr, k / rate, 0.06, { type: 'bandpass', f: rand(700, 1300), q: 0.6, amp: 0.8 * (1 - k / (n + 2)), attack: 0.015, curve: 4 });
  } },
  plop: { len: 0.4, takes: 4, make(tr) { // a fish breaking the surface
    burst(tr, 0, 0.12, { type: 'lowpass', f: 1600, f1: 500, amp: 0.6, attack: 0.003, curve: 4 });
    bubble(tr, 0.01, 0.35);
    for (let i = 0; i < 3; i++) bubble(tr, rand(0.03, 0.2), rand(0.05, 0.15));
  } },
  flop: { len: 0.2, takes: 4, make(tr) { // a wet fish slapping the ground
    burst(tr, 0, 0.05, { type: 'bandpass', f: rand(900, 1500), q: 0.8, amp: 0.8, attack: 0.001, curve: 5 });
    thump(tr, 0, rand(160, 220), 0.04, 0.4);
    burst(tr, 0.01, 0.08, { type: 'lowpass', f: 2500, amp: 0.2, attack: 0.002, curve: 4 });
  } },
  rumble: { len: 4.5, takes: 3, make(tr) { // something heavy shifting far off in the rock
    const sr = tr.sr, n = tr.d.length, lp = new Biquad(sr, 'lowpass', 90, 0.8);
    const c = rand(1.2, 2.2), w = rand(0.6, 1.1);
    let brown = 0;
    for (let i = 0; i < n; i++) {
      const t = i / sr, x = (t - c) / w;
      brown = (brown + 0.02 * (Math.random() * 2 - 1)) / 1.02;
      tr.d[i] = lp.p(brown * 10) * Math.exp(-x * x) * Math.min(1, t / 0.5);
    }
  } },
  swim: { len: 0.5, make(tr) {
    burst(tr, 0, 0.3, { type: 'lowpass', f: 1800, f1: 400, amp: 0.5, attack: 0.04, curve: 3 });
    for (let i = 0; i < 5; i++) bubble(tr, rand(0.05, 0.3), rand(0.05, 0.15));
  } },
  drip: { len: 0.25, make(tr) { // a water drop landing in a pool
    const f = rand(700, 1100), f1 = f * rand(1.25, 1.5);
    chirp(tr, 0.002, 0.035, f, f1, 0.55, { shape: 'pluck' });
    ring(tr, 0.035, f1, 0.03, 0.12);
    burst(tr, 0.002, 0.002, { type: 'highpass', f: 3000, amp: 0.2 });
  } },
};

/** Four kinds of birdsong: whistled phrase, trill, two-note call, low coo. */
function birdSong(tr, type) {
  if (type === 0) {
    let t = 0.01;
    const base = rand(2200, 3600), notes = 3 + ((Math.random() * 4) | 0);
    for (let k = 0; k < notes; k++) {
      const d = rand(0.07, 0.18), f0 = base * rand(0.85, 1.2);
      chirp(tr, t, d, f0, f0 * rand(0.8, 1.3), rand(0.5, 1), { vib: rand(0, 0.03), vibRate: rand(20, 40), harm: 0.08 });
      t += d + rand(0.02, 0.08);
    }
  } else if (type === 1) {
    const f = rand(3800, 5500), n = 14 + ((Math.random() * 16) | 0), rate = rand(14, 22);
    for (let k = 0; k < n; k++) chirp(tr, 0.01 + k / rate, 0.04, f * 1.1, f * 0.85, 0.6 * (1 - (0.4 * k) / n));
  } else if (type === 2) {
    const f = rand(3600, 4100);
    chirp(tr, 0.01, 0.32, f, f * 0.98, 0.8);
    chirp(tr, 0.43, 0.3, f * 0.85, f * 0.84, 0.7, { vib: 0.01, vibRate: 30 });
  } else {
    const f = rand(420, 520);
    for (const [s, d, m] of [[0, 0.25, 1], [0.32, 0.5, 1.12], [0.9, 0.3, 1], [1.28, 0.3, 0.97]]) {
      chirp(tr, 0.01 + s, d, f * m * 0.95, f * m * 0.9, 0.7, { harm: 0.35 });
    }
  }
}
const BIRD_ORDER = [0, 1, 2, 0, 1, 3, 0, 2, 1, 0, 3, 1];

// ---------------------------------------------------------------------------
// Ambient loops (stereo, seamless)
// ---------------------------------------------------------------------------
const LOOPS = {
  wind(sr) {
    const L = 10;
    return normalizeLoop([0, 1].map(() => {
      const tr = new Track(sr, L + 1), n = Math.floor(L * sr);
      const bp = new Biquad(sr, 'bandpass', 400, 0.8), hi = new Biquad(sr, 'bandpass', 1400, 6);
      const ph = [rand(0, TAU), rand(0, TAU), rand(0, TAU), rand(0, TAU)];
      let brown = 0;
      for (let i = 0; i < tr.d.length; i++) {
        const x = i / n; // whole-number cycles over L keep the gusts periodic
        const gust = 0.55 + 0.25 * Math.sin(TAU * x + ph[0]) + 0.15 * Math.sin(TAU * 3 * x + ph[1]) + 0.08 * Math.sin(TAU * 7 * x + ph[2]);
        if ((i & 63) === 0) { bp.set(300 + 250 * gust + 60 * Math.sin(TAU * 5 * x + ph[3]), 0.7); hi.set(900 + 700 * gust, 8); }
        const w = Math.random() * 2 - 1;
        brown = (brown + 0.02 * w) / 1.02;
        tr.d[i] = bp.p(w * 0.6 + brown * 4) * gust + hi.p(w) * gust * gust * 0.35;
      }
      return loopify(tr.d, sr, L);
    }), 0.8);
  },
  water(sr) { // gentle wash plus irregular laps and bubbles
    const L = 8;
    return normalizeLoop([0, 1].map(() => {
      const wash = new Track(sr, L + 0.5), lp = new Biquad(sr, 'lowpass', 420, 0.7);
      for (let i = 0; i < wash.d.length; i++) wash.d[i] = lp.p(Math.random() * 2 - 1) * (0.6 + 0.4 * Math.sin((TAU * i) / sr / 2));
      const tr = new Track(sr, L, true);
      tr.d.set(loopify(wash.d, sr, L));
      for (let t = rand(0, 0.4); t < L; t += rand(0.45, 1.2)) {
        burst(tr, t, rand(0.3, 0.6), { type: 'lowpass', f: rand(600, 1200), amp: rand(1.2, 2.2), attack: rand(0.06, 0.12), curve: 3 });
        for (let b = 0; b < 3; b++) if (Math.random() < 0.6) bubble(tr, t + rand(0.05, 0.35), rand(0.04, 0.12));
      }
      return tr.d;
    }), 0.8);
  },
  crickets(sr) {
    const L = 6;
    const chs = [new Track(sr, L, true), new Track(sr, L, true)];
    for (let c = 0; c < 4; c++) {
      const period = L / Math.round(L / rand(0.5, 0.9)), f = rand(4000, 4800), pan = Math.random();
      for (let t = rand(0, period); t < L; t += period) {
        const jt = t + rand(-0.01, 0.01);
        for (let k = 0; k < 3; k++) {
          chirp(chs[0], Math.max(0, jt) + k * 0.028, 0.018, f, f * 0.98, 1 - pan * 0.8);
          chirp(chs[1], Math.max(0, jt) + k * 0.028, 0.018, f, f * 0.98, 0.2 + pan * 0.8);
        }
      }
    }
    return normalizeLoop(chs.map((t) => t.d), 0.6);
  },
  rain(sr) { // steady hiss of rainfall with the patter of nearby drops
    const L = 6;
    return normalizeLoop([0, 1].map(() => {
      const wash = new Track(sr, L + 0.5);
      const bp = new Biquad(sr, 'bandpass', 2400, 0.45), hp = new Biquad(sr, 'highpass', 5000, 0.5), lp = new Biquad(sr, 'lowpass', 420, 0.7);
      const ph = rand(0, TAU);
      for (let i = 0; i < wash.d.length; i++) {
        const w = Math.random() * 2 - 1, x = i / (L * sr);
        wash.d[i] = (bp.p(w) * 0.9 + hp.p(w) * 0.2 + lp.p(w) * 0.5) * (0.86 + 0.14 * Math.sin(TAU * 2 * x + ph));
      }
      const tr = new Track(sr, L, true);
      tr.d.set(loopify(wash.d, sr, L));
      for (let k = 0; k < 1100; k++) burst(tr, Math.random() * L, 0.005, { type: 'highpass', f: rand(2200, 6500), amp: rand(0.15, 0.55), attack: 0.0004, curve: 6 });
      return tr.d;
    }), 0.8);
  },
  leaves(sr) { // a canopy of leaves stirring: a soft hiss that swells in gusts, with fine rustles
    const L = 9;
    return normalizeLoop([0, 1].map(() => {
      const base = new Track(sr, L + 1), bp = new Biquad(sr, 'bandpass', 3200, 0.6), hp = new Biquad(sr, 'highpass', 1800, 0.7);
      const ph = [rand(0, TAU), rand(0, TAU)];
      for (let i = 0; i < base.d.length; i++) {
        const x = i / (L * sr);
        const gust = 0.45 + 0.35 * Math.sin(TAU * 2 * x + ph[0]) ** 2 + 0.2 * Math.sin(TAU * 5 * x + ph[1]);
        const w = Math.random() * 2 - 1;
        base.d[i] = (bp.p(w) * 0.7 + hp.p(w) * 0.25) * gust;
      }
      const tr = new Track(sr, L, true);
      tr.d.set(loopify(base.d, sr, L));
      for (let k = 0; k < 260; k++) burst(tr, Math.random() * L, rand(0.01, 0.04), { type: 'bandpass', f: rand(2500, 6000), q: rand(0.8, 2), amp: rand(0.1, 0.4), attack: 0.002, curve: 5 });
      return tr.d;
    }), 0.7);
  },
  underwater(sr) { // the muffled weight of water: low drone, slow movement, distant bubbles
    const L = 8;
    return normalizeLoop([0, 1].map(() => {
      const base = new Track(sr, L + 1), lp = new Biquad(sr, 'lowpass', 220, 0.9);
      let brown = 0;
      for (let i = 0; i < base.d.length; i++) {
        brown = (brown + 0.02 * (Math.random() * 2 - 1)) / 1.02;
        base.d[i] = lp.p(brown * 7) * (0.75 + 0.25 * Math.sin((TAU * i) / sr / 4));
      }
      const tr = new Track(sr, L, true);
      tr.d.set(loopify(base.d, sr, L));
      for (let t = rand(0, 1); t < L; t += rand(0.6, 1.8)) bubble(tr, t, rand(0.03, 0.09));
      return tr.d;
    }), 0.75);
  },
  cave(sr) { // deep room tone
    const L = 8;
    return normalizeLoop([0, 1].map(() => {
      const tr = new Track(sr, L + 1), lp = new Biquad(sr, 'lowpass', 110, 0.8), bp = new Biquad(sr, 'bandpass', 300, 2);
      let brown = 0;
      for (let i = 0; i < tr.d.length; i++) {
        const w = Math.random() * 2 - 1;
        brown = (brown + 0.02 * w) / 1.02;
        tr.d[i] = lp.p(brown * 6) + bp.p(w) * 0.05 * (1 + Math.sin((TAU * i) / sr / 4));
      }
      return loopify(tr.d, sr, L);
    }), 0.7);
  },
};

// ---------------------------------------------------------------------------
// Instruments for the music: rendered once per register and pitched by playback rate
// ---------------------------------------------------------------------------
/** Sum of decaying partials, computed with rotating phasors (no per-sample sin calls). */
function partialSum(sr, len, list, attack = 0.004) {
  const n = Math.floor(len * sr), d = new Float32Array(n);
  for (const [fr, amp, decay] of list) {
    if (fr > sr * 0.42 || amp <= 0) continue;
    const w = (TAU * fr) / sr, c = Math.cos(w), sn = Math.sin(w), k = Math.exp(-decay / sr);
    let x = Math.cos(rand(0, TAU)), y = Math.sin(Math.acos(x)), e = amp;
    for (let i = 0; i < n; i++) { const nx = x * c - y * sn; y = x * sn + y * c; x = nx; d[i] += y * e; e *= k; }
  }
  const na = Math.max(1, Math.floor(attack * sr));
  for (let i = 0; i < na && i < n; i++) d[i] *= i / na;
  return d;
}

const midiHz = (m) => 440 * 2 ** ((m - 69) / 12);

const INSTRUMENTS = {
  /** A warm felt piano: slightly stretched partials, two strings a hair apart, a fast then slow decay. */
  piano(sr, m) {
    const f = midiHz(m), B = 0.00025, low = Math.max(0, (60 - m) / 24), list = [];
    for (let h = 1; h <= 14; h++) {
      const fr = f * h * Math.sqrt(1 + B * h * h);
      const a = (1 / h ** 1.25) * Math.exp(-h * (0.2 - low * 0.06)) * (h === 2 ? 1.25 : 1);
      const slow = 0.28 + 0.1 * h + (m - 60) * 0.012, fast = 2.2 + h * 0.8;
      list.push([fr, a * 0.55, fast], [fr, a * 0.3, slow], [fr * 1.0007, a * 0.22, slow * 1.1]);
    }
    const d = partialSum(sr, 5, list, 0.003);
    const lp = new Biquad(sr, 'lowpass', 1400, 0.7);
    for (let i = 0; i < Math.floor(0.03 * sr); i++) d[i] += lp.p(Math.random() * 2 - 1) * 0.04 * (1 - i / (0.03 * sr)); // felt hammer
    return d;
  },
  /** Celesta: a gentle struck metal bar, almost pure, with a quiet upper shimmer. */
  bell(sr, m) {
    const f = midiHz(m);
    return partialSum(sr, 3.5, [[f, 1, 1.1], [f * 2.0, 0.22, 2.2], [f * 3.0, 0.06, 4], [f * 4.07, 0.05, 6], [f * 1.0015, 0.3, 1.3]], 0.002);
  },
  /** Harp: a plucked nylon string (Karplus-Strong), soft and round. */
  harp(sr, m) {
    const f = midiHz(m), n = Math.floor(4 * sr), d = new Float32Array(n);
    const len = Math.max(2, Math.round(sr / f)), buf = new Float32Array(len);
    let lp = 0;
    for (let i = 0; i < len; i++) { lp += 0.35 * (Math.random() * 2 - 1 - lp); buf[i] = lp; }
    const damp = 0.4985 - (m - 55) * 0.00006;
    let idx = 0, prev = 0;
    for (let i = 0; i < n; i++) {
      const cur = buf[idx];
      const out = damp * (cur + prev);
      prev = cur; buf[idx] = out; d[i] = cur;
      idx = (idx + 1) % len;
    }
    const tone = new Biquad(sr, 'lowpass', Math.min(5000, f * 6), 0.6);
    for (let i = 0; i < n; i++) d[i] = tone.p(d[i]);
    return d;
  },
  /** A soft upright-bass-like low note: round fundamental, a touch of second harmonic. */
  bass(sr, m) {
    const f = midiHz(m);
    return partialSum(sr, 4, [[f, 1, 0.9], [f * 2, 0.35, 1.6], [f * 3, 0.08, 2.6], [f * 1.001, 0.2, 1]], 0.012);
  },
};
/** Registers each instrument is rendered at (MIDI notes); the music pitches the nearest one. */
export const INSTRUMENT_ROOTS = { piano: [43, 50, 57, 64, 71, 78], bell: [72, 81, 90], harp: [48, 57, 66, 75], bass: [31, 40, 48] };

// ---------------------------------------------------------------------------
// Bank generation
// ---------------------------------------------------------------------------
/** Returns takes, each an array of channel Float32Arrays. Also run inside audio-worker.js. */
export function generate(name, sr) {
  const [kind, sub] = name.split('.');
  const takes = [];
  const mono = (dur, fn, n) => {
    for (let k = 0; k < n; k++) { const tr = new Track(sr, dur); fn(tr, k); takes.push([finish(tr.d)]); }
  };
  const recipe = RECIPES[sub];
  switch (kind) {
    case 'step':
      if (recipe) mono(0.3, (tr) => { recipe(tr, 0.002, 1); recipe(tr, rand(0.035, 0.065), HARD.has(sub) ? 0.3 : 0.5); }, 6);
      break;
    case 'dig':
      if (recipe) mono(0.28, (tr) => { recipe(tr, 0.002, 1.2); if (!HARD.has(sub)) thump(tr, 0.002, 95, 0.08, 0.5); }, 4);
      break;
    case 'place':
      if (recipe) mono(0.28, (tr) => { thump(tr, 0.002, 90, 0.1, 0.9); recipe(tr, 0.004, 0.8); }, 4);
      break;
    case 'break':
      if (sub === 'glass') mono(0.7, shatter, 3);
      else if (recipe) mono(0.65, (tr) => {
        recipe(tr, 0.002, 1.3);
        thump(tr, 0.002, 80, 0.15, 1);
        const n = 8 + ((Math.random() * 5) | 0);
        for (let k = 0; k < n; k++) { const t = 0.02 + 0.4 * Math.random() ** 1.6; recipe(tr, t, 0.55 * Math.exp(-t * 6)); }
      }, 4);
      break;
    case 'creature':
      if (CREATURES[sub]) mono(CREATURES[sub].len, (tr) => CREATURES[sub].make(tr), 4);
      break;
    case 'bird':
      mono(2, (tr, k) => birdSong(tr, BIRD_ORDER[k % BIRD_ORDER.length]), 12);
      break;
    case 'loop':
      if (LOOPS[sub]) takes.push(LOOPS[sub](sr));
      break;
    case 'inst': { // inst.piano.60
      const m = Number(name.split('.')[2]);
      if (INSTRUMENTS[sub]) takes.push([finish(INSTRUMENTS[sub](sr, m), 0.8)]);
      break;
    }
    default:
      if (FX[kind]) mono(FX[kind].len, FX[kind].make, FX[kind].takes || 4);
  }
  return takes;
}

const MATS = Object.keys(RECIPES);
/** Every bank name the engine plays. A manifest may provide samples for any of them. */
export const SOUND_BANKS = [
  ...['step', 'dig', 'place', 'break'].flatMap((k) => MATS.map((m) => `${k}.${m}`)),
  ...Object.keys(CREATURES).map((c) => `creature.${c}`),
  ...Object.keys(FX), 'bird',
  ...Object.keys(LOOPS).map((l) => `loop.${l}`),
  ...Object.entries(INSTRUMENT_ROOTS).flatMap(([k, roots]) => roots.map((m) => `inst.${k}.${m}`)),
];

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------
export class SoundEngine {
  constructor() {
    this.ctx = null;
    this.out = null;
    this.volume = 0.7;
    this.levels = { sfx: 1, creature: 1, ambient: 0.6, music: 0.5 };
    this.buses = {};
    this.banks = new Map();
    this.bankGain = {};
    this.sampled = new Set();
    this.last = {};
    this.loops = {};
    this.listener = { x: 0, y: 0, z: 0 };
    this.cave = 0;
    this.sampleBase = 'sounds/';
  }

  /** Must be called from a user gesture (click / key) to unlock audio. */
  init() {
    if (this.ctx) {
      if (this.ctx.state !== 'running') this.ctx.resume();
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = (this.ctx = new AC());
    this.out = ctx.createGain();
    this.out.gain.value = this.volume;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.knee.value = 12;
    comp.ratio.value = 3;
    // Everything passes one low-pass at the end: wide open in air, closed down when your head is underwater.
    this.muffle = ctx.createBiquadFilter();
    this.muffle.type = 'lowpass';
    this.muffle.frequency.value = 20000;
    this.muffle.Q.value = 0.5;
    this.out.connect(this.muffle).connect(comp);
    comp.connect(ctx.destination);
    this.underwater = 0;

    // Two reverbs: a short open-air one and a long cave one, cross-faded by setEnvironment().
    this.sendOut = ctx.createGain(); this.sendOut.gain.value = 0.12;
    this.sendCave = ctx.createGain(); this.sendCave.gain.value = 0;
    const open = ctx.createConvolver(); open.buffer = this._impulse(0.9, 0.012, false);
    const cave = ctx.createConvolver(); cave.buffer = this._impulse(2.8, 0.03, true);
    this.sendOut.connect(open).connect(this.out);
    this.sendCave.connect(cave).connect(this.out);

    for (const k of Object.keys(this.levels)) {
      const g = ctx.createGain();
      g.gain.value = this.levels[k];
      g.connect(this.out);
      if (k !== 'music') { g.connect(this.sendOut); g.connect(this.sendCave); } // the music has its own hall
      this.buses[k] = g;
    }
    this.onInit?.();
    this.loadSamples();
    this._warm();
  }

  get ready() { return !!this.ctx && this.ctx.state === 'running'; }

  setVolume(v) {
    this.volume = v;
    if (this.out) this.out.gain.setTargetAtTime(v * (1 - 0.3 * (this.underwater || 0)), this.ctx.currentTime, 0.02);
  }

  /** Category volume: 'sfx' | 'creature' | 'ambient' | 'music'. */
  setLevel(kind, v) {
    this.levels[kind] = v;
    if (this.buses[kind]) this.buses[kind].gain.setTargetAtTime(v, this.ctx.currentTime, 0.02);
  }

  /** Camera position and look angles (yaw/pitch in radians, three.js YXZ convention). */
  setListener(x, y, z, yaw = 0, pitch = 0) {
    this.listener.x = x; this.listener.y = y; this.listener.z = z;
    if (!this.ctx) return;
    const cp = Math.cos(pitch), sp = Math.sin(pitch), sy = Math.sin(yaw), cy = Math.cos(yaw);
    const f = [-sy * cp, sp, -cy * cp], u = [sy * sp, cp, cy * sp];
    const L = this.ctx.listener, t = this.ctx.currentTime;
    if (L.positionX) {
      L.positionX.setValueAtTime(x, t); L.positionY.setValueAtTime(y, t); L.positionZ.setValueAtTime(z, t);
      L.forwardX.setValueAtTime(f[0], t); L.forwardY.setValueAtTime(f[1], t); L.forwardZ.setValueAtTime(f[2], t);
      L.upX.setValueAtTime(u[0], t); L.upY.setValueAtTime(u[1], t); L.upZ.setValueAtTime(u[2], t);
    } else {
      L.setPosition(x, y, z);
      L.setOrientation(f[0], f[1], f[2], u[0], u[1], u[2]);
    }
  }

  /** 0..1: how far the listener's head is under water. Muffles everything, music included. */
  setUnderwater(u) {
    if (!this.ctx) return;
    u = clamp01(u);
    if (Math.abs(u - this.underwater) < 0.01) return;
    this.underwater = u;
    const t = this.ctx.currentTime;
    this.muffle.frequency.setTargetAtTime(20000 * Math.pow(0.03, u), t, 0.08);
    this.out.gain.setTargetAtTime(this.volume * (1 - 0.3 * u), t, 0.1);
  }

  /** 0 = open air, 1 = enclosed cave: cross-fades the reverbs. */
  setEnvironment(c) {
    if (!this.ctx) return;
    c = clamp01(c);
    if (Math.abs(c - this.cave) < 0.01) return;
    this.cave = c;
    const t = this.ctx.currentTime;
    this.sendOut.gain.setTargetAtTime(0.12 * (1 - c), t, 0.8);
    this.sendCave.gain.setTargetAtTime(0.45 * c, t, 0.8);
  }

  /**
   * Play a take from a bank. pos = {x, y, z} places it in 3D; ref is the distance at which it
   * starts to fall off. Returns the source node, or null.
   */
  play(name, { pos = null, vol = 1, rate = 1, bus = 'sfx', delay = 0, vary = 0.05, ref = 3 } = {}) {
    if (!this.ready || vol <= 0.001) return null;
    if (pos && Math.hypot(pos.x - this.listener.x, pos.y - this.listener.y, pos.z - this.listener.z) > 56) return null;
    const bank = this._bank(name);
    if (!bank.length) return null;
    let k = Math.floor(Math.random() * bank.length);
    if (bank.length > 1 && k === this.last[name]) k = (k + 1) % bank.length;
    this.last[name] = k;
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = bank[k];
    src.playbackRate.value = rate * (1 + (Math.random() * 2 - 1) * vary);
    const g = ctx.createGain();
    g.gain.value = vol * (this.bankGain[name] ?? 1);
    src.connect(g);
    let node = g;
    if (pos) {
      // Air soaks up the highs of faraway sounds: past about 10 blocks they grow duller as well as quieter.
      const dist = Math.hypot(pos.x - this.listener.x, pos.y - this.listener.y, pos.z - this.listener.z);
      if (dist > 10) {
        const air = ctx.createBiquadFilter();
        air.type = 'lowpass';
        air.frequency.value = Math.max(900, 18000 * Math.exp(-(dist - 10) / 12));
        g.connect(air); node = air;
      }
      const pan = this._panner(pos, ref);
      node.connect(pan); node = pan;
    }
    node.connect(this.buses[bus] || this.out);
    src.start(ctx.currentTime + delay);
    return src;
  }

  // ------------------------------------------------------------ game sounds
  /** The player's own footstep. */
  step(mat, vol = 1, pitch = 1) {
    if (MAT_GAIN[mat]) this.play(`step.${mat}`, { vol: 0.32 * MAT_GAIN[mat] * vol, rate: pitch, vary: 0.07 });
  }

  /** A hit while mining. pos is the block centre. */
  dig(mat, pos = null) {
    if (MAT_GAIN[mat]) this.play(`dig.${mat}`, { pos, vol: 0.5 * MAT_GAIN[mat], rate: 0.95 });
  }

  breakBlock(mat, pos = null) {
    if (MAT_GAIN[mat]) this.play(`break.${mat}`, { pos, vol: 0.7 * MAT_GAIN[mat] });
  }

  place(mat, pos = null) {
    if (MAT_GAIN[mat]) this.play(`place.${mat}`, { pos, vol: 0.6 * MAT_GAIN[mat] });
  }

  splash(strength = 1) { this.play('splash', { vol: 0.55 * Math.min(1.4, Math.max(0.35, strength)) }); }
  swim() { this.play('swim', { vol: 0.32 }); }

  /** Animal call: cow, pig, chicken, deer, squirrel, bear. pos places it in 3D. */
  creature(kind, vol = 1, pitch = 1, pos = null) {
    this.play(`creature.${kind}`, { pos, vol: 0.7 * vol, rate: pitch, bus: 'creature', vary: 0.03, ref: 4 });
  }

  hurt() { this.play('hurt', { vol: 0.5 }); }
  eat() { this.play('eat', { vol: 0.4, vary: 0.1 }); }
  burp() { this.play('burp', { vol: 0.4 }); }
  pickup() { this.play('pickup', { vol: 0.22, vary: 0.15 }); }
  whoosh() { this.play('whoosh', { vol: 0.25, vary: 0.1 }); }
  click() { this.play('click', { vol: 0.2, vary: 0.03 }); }
  blip() { this.play('blip', { vol: 0.22, vary: 0 }); }

  /**
   * Call about once a second. Accepts { day, altitude, underground, water, cave } (water and cave
   * from 0 to 1), or the older (day, altitude, underground) arguments.
   */
  ambient(o, altitude, underground) {
    if (typeof o === 'number') o = { day: o, altitude, underground };
    if (!this.ready) return;
    const { day = 1, altitude: alt = 64, underground: ug = false, water = 0 } = o;
    const cave = o.cave ?? (ug ? 1 : 0);
    const rain = o.rain || 0, snow = o.snow || 0, trees = clamp01(o.trees || 0), sub = clamp01(o.submerged || 0);
    this._ensureLoops();
    const t = this.ctx.currentTime;
    const ramp = (name, v) => { if (this.loops[name]) this.loops[name].gain.gain.setTargetAtTime(v, t, 1.5); };
    const night = clamp01((0.4 - day) / 0.3);
    const dry = 1 - sub; // under water the world above fades, and the water's own sound takes over
    const gustiness = 1 + snow * 1.5 + (o.storm || 0) + rain * 0.6;
    ramp('wind', dry * (ug ? 0.02 : 0.16 + clamp01((alt - 72) / 40) * 0.5 + snow * 0.35 + (o.storm || 0) * 0.2));
    ramp('rain', dry * (ug ? rain * 0.05 : rain * (o.roofed ? 0.3 : 0.55)));
    if (this.loops.rain) this.loops.rain.tone.frequency.setTargetAtTime(o.roofed || ug ? 700 : 20000, t, 0.6); // rain on a roof is a dull drum
    ramp('water', clamp01(water) * 0.5 * dry);
    ramp('crickets', ug ? 0 : night * 0.28 * dry * (1 - rain * 0.8));
    ramp('cave', clamp01(cave) * 0.55);
    ramp('leaves', ug ? 0 : trees * 0.3 * Math.min(1.8, gustiness) * dry);
    ramp('underwater', sub * 0.7);
    this.setEnvironment(cave);

    const L = this.listener;
    if (!ug && sub < 0.5 && day > 0.35 && Math.random() < 0.16 * day * (1 - rain) * (0.6 + trees * 0.8)) {
      const a = rand(0, TAU), d = rand(8, 26);
      this.play('bird', { pos: { x: L.x + Math.cos(a) * d, y: L.y + rand(3, 10), z: L.z + Math.sin(a) * d },
        vol: rand(0.35, 0.7) * day, bus: 'ambient', vary: 0.04, ref: 12 });
    }
    if (cave > 0.5 && Math.random() < 0.14) {
      this.play('drip', { pos: { x: L.x + rand(-7, 7), y: L.y + rand(1, 4), z: L.z + rand(-7, 7) }, vol: 0.5, bus: 'ambient', vary: 0.1 });
    }
    if (cave > 0.7 && Math.random() < 0.012) {
      const a = rand(0, TAU);
      this.play('rumble', { pos: { x: L.x + Math.cos(a) * 20, y: L.y - rand(2, 10), z: L.z + Math.sin(a) * 20 }, vol: 0.8, bus: 'ambient', vary: 0.1, ref: 16 });
    }
    // Night voices: owls in the trees, frogs by the water.
    if (!ug && sub < 0.5 && night > 0.6) {
      if (trees > 0.2 && Math.random() < 0.035 * trees * (1 - rain)) {
        const a = rand(0, TAU), d = rand(14, 30);
        this.play('owl', { pos: { x: L.x + Math.cos(a) * d, y: L.y + rand(4, 9), z: L.z + Math.sin(a) * d }, vol: 0.55, bus: 'ambient', vary: 0.03, ref: 10 });
      }
      if (water > 0.15 && Math.random() < 0.12 * water) {
        const a = rand(0, TAU), d = rand(4, 12);
        for (let k = 0, n = 1 + ((Math.random() * 3) | 0); k < n; k++) {
          this.play('frog', { pos: { x: L.x + Math.cos(a) * d + rand(-2, 2), y: L.y - 1, z: L.z + Math.sin(a) * d + rand(-2, 2) },
            vol: 0.45, bus: 'ambient', vary: 0.08, delay: k * rand(0.3, 0.9), ref: 5 });
        }
      }
    }
  }

  // ------------------------------------------------------------ samples
  /**
   * Load recorded samples listed in sounds/manifest.json:
   *   { "step.grass": ["steps/grass1.ogg", "steps/grass2.ogg"], "creature.cow": { "files": ["cow.ogg"], "gain": 0.8 } }
   * A bank with at least one decoded file uses the recordings; the rest stay synthesised.
   */
  async loadSamples(base = this.sampleBase) {
    if (!this.ctx) return;
    let manifest;
    try {
      const r = await fetch(`${base}manifest.json`, { cache: 'no-cache' });
      if (!r.ok) return;
      manifest = await r.json();
    } catch { return; }
    const jobs = Object.entries(manifest).filter(([k]) => !k.startsWith('_')).map(async ([name, entry]) => {
      const files = Array.isArray(entry) ? entry : entry.files || [];
      const bufs = [];
      for (const f of files) {
        try {
          const r = await fetch(base + f);
          if (r.ok) bufs.push(await this.ctx.decodeAudioData(await r.arrayBuffer()));
        } catch (e) { console.warn('[audio] could not load', f, e); }
      }
      if (!bufs.length) return;
      this.banks.set(name, bufs);
      this.sampled.add(name);
      if (!Array.isArray(entry) && entry.gain != null) this.bankGain[name] = entry.gain;
      if (name.startsWith('loop.') && this.loops[name.slice(5)]) this._startLoop(name.slice(5));
    });
    await Promise.all(jobs);
    if (this.sampled.size) console.info(`[audio] recorded samples in use for ${this.sampled.size} sound bank(s)`);
  }

  /** Which banks use recordings and which are synthesised. */
  status() {
    return { sampled: [...this.sampled], synthesised: SOUND_BANKS.filter((b) => !this.sampled.has(b)) };
  }

  // ------------------------------------------------------------ internals
  _bank(name) {
    let bank = this.banks.get(name);
    if (bank) return bank;
    bank = this._toBuffers(generate(name, this.ctx.sampleRate));
    this.banks.set(name, bank);
    return bank;
  }

  _toBuffers(takes) {
    const sr = this.ctx.sampleRate;
    return takes.map((chs) => {
      const buf = this.ctx.createBuffer(chs.length, chs[0].length, sr);
      chs.forEach((d, c) => buf.getChannelData(c).set(d));
      return buf;
    });
  }

  /**
   * Generate every bank ahead of use. A Web Worker does it off the main thread; without one, banks
   * are built one at a time between frames. A sound needed sooner is built on the spot.
   */
  _warm() {
    const order = [
      ...MATS.map((m) => `step.${m}`), 'pickup', 'click', 'whoosh', 'hurt', 'splash', 'swim', 'eat',
      'loop.wind', 'loop.water', 'loop.crickets', 'loop.cave',
      ...MATS.flatMap((m) => [`dig.${m}`, `place.${m}`, `break.${m}`]),
      ...Object.keys(CREATURES).map((c) => `creature.${c}`), 'bird', 'drip', 'burp', 'blip',
      'loop.rain', 'loop.leaves', 'loop.underwater', 'thunder', 'craft', 'owl', 'frog', 'crackle', 'flap', 'plop', 'flop', 'rumble',
    ];
    // Instruments first, so the title music can start straight away.
    order.unshift(...Object.entries(INSTRUMENT_ROOTS).flatMap(([k, roots]) => roots.map((m) => `inst.${k}.${m}`)));
    const fallback = () => {
      const next = () => {
        while (order.length && this.banks.has(order[0])) order.shift();
        if (!order.length) return;
        this._bank(order.shift());
        setTimeout(next, 25);
      };
      setTimeout(next, 50);
    };
    let worker;
    try { worker = new Worker(new URL('./audio-worker.js', import.meta.url), { type: 'module' }); } catch { fallback(); return; }
    let left = order.length;
    worker.onmessage = (e) => {
      const { name, takes } = e.data;
      if (!this.banks.has(name)) this.banks.set(name, this._toBuffers(takes));
      if (--left <= 0) worker.terminate();
    };
    worker.onerror = () => { worker.terminate(); fallback(); };
    worker.postMessage({ names: order.slice(), sr: this.ctx.sampleRate });
  }

  _ensureLoops() {
    for (const name of Object.keys(LOOPS)) if (!this.loops[name]) this._startLoop(name);
  }

  _startLoop(name) {
    const bank = this._bank(`loop.${name}`);
    if (!bank.length) return;
    const ctx = this.ctx, old = this.loops[name];
    const src = ctx.createBufferSource();
    src.buffer = bank[0];
    src.loop = true;
    let g = old?.gain, tone = old?.tone;
    if (!g) {
      g = ctx.createGain(); g.gain.value = 0;
      tone = ctx.createBiquadFilter(); tone.type = 'lowpass'; tone.frequency.value = 20000; tone.Q.value = 0.6;
      tone.connect(g); g.connect(this.buses.ambient);
    }
    src.connect(tone);
    src.start(ctx.currentTime, Math.random() * bank[0].duration);
    if (old) old.src.stop();
    this.loops[name] = { src, gain: g, tone };
  }

  _panner(pos, ref) {
    const p = this.ctx.createPanner();
    p.panningModel = 'HRTF';
    p.distanceModel = 'inverse';
    p.refDistance = ref;
    p.maxDistance = 64;
    p.rolloffFactor = 1.3;
    if (p.positionX) { p.positionX.value = pos.x; p.positionY.value = pos.y; p.positionZ.value = pos.z; }
    else p.setPosition(pos.x, pos.y, pos.z);
    return p;
  }

  /** Stereo reverb impulse: decaying noise that darkens over time; caves add early echoes. */
  _impulse(decay, pre, cave) {
    const ctx = this.ctx, sr = ctx.sampleRate, n = Math.floor((decay + pre) * sr), s0 = Math.floor(pre * sr);
    const buf = ctx.createBuffer(2, n, sr);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c);
      let lp = 0;
      for (let i = s0; i < n; i++) {
        const tt = (i - s0) / sr;
        const k = 0.85 * Math.exp((-tt * 2.5) / decay) + 0.06;
        lp += k * (Math.random() * 2 - 1 - lp);
        d[i] = lp * Math.exp((-6.9 * tt) / decay);
      }
      if (cave) {
        for (let r = 0; r < 7; r++) {
          const at = Math.floor(rand(0.008, 0.08) * sr), amp = rand(0.4, 0.9) * (Math.random() < 0.5 ? -1 : 1);
          for (let i = 0; i < 80 && at + i < n; i++) d[at + i] += amp * (1 - i / 80) * (Math.random() * 2 - 1);
        }
      }
    }
    return buf;
  }
}
