// Blockhaven music: an original, generative score.
//
// Each piece is composed on the spot from a mood (title, day, night, cave, snow, rain): a key, a
// mode, a chord progression and a melody that states a phrase, repeats it with small changes, then
// answers it. It is played on instruments rendered by the sound engine (felt piano, harp, celesta,
// soft bass) plus a live string pad, all through a long hall reverb, with human timing and
// dynamics. In the world, pieces are separated by long silences so the music arrives now and then
// rather than running all the time. The aim is calm and warm: legato lines, slow tempos, no beeps.

import { INSTRUMENT_ROOTS } from './audio.js';

const rand = (a, b) => a + Math.random() * (b - a);
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const midiHz = (m) => 440 * 2 ** ((m - 69) / 12);

const MODES = {
  ionian: [0, 2, 4, 5, 7, 9, 11],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  aeolian: [0, 2, 3, 5, 7, 8, 10],
};

/**
 * Moods. progressions are scale degrees (0 = tonic); bpc = bars per chord; beats = per bar;
 * lead / accomp are instruments; arp = how the accompaniment moves ('flow' broken chords,
 * 'roll' a slow rolled chord per bar, 'sparse' a few long notes).
 */
const MOODS = {
  title: { modes: ['lydian', 'ionian'], roots: [52, 53, 55, 57], bpm: [66, 72], beats: [4], bpc: 2, lead: 'piano', accomp: 'piano',
    arp: 'flow', pad: 0.5, bass: true, bells: 0.25, sections: ['intro', 'A', 'A2', 'B', 'A', 'outro'],
    progressions: [[0, 4, 5, 3], [0, 3, 5, 4], [0, 5, 3, 4], [3, 4, 2, 5]], gain: 0.9 },
  day: { modes: ['ionian', 'lydian', 'mixolydian'], roots: [52, 53, 55, 57, 50], bpm: [64, 74], beats: [4, 3], bpc: 2, lead: 'piano', accomp: 'harp',
    arp: 'flow', pad: 0.3, bass: true, bells: 0.1, sections: ['intro', 'A', 'A2', 'B', 'outro'],
    progressions: [[0, 4, 5, 3], [0, 3, 4, 0], [5, 3, 0, 4], [0, 5, 1, 4], [0, 2, 3, 4]], gain: 0.8 },
  night: { modes: ['aeolian', 'dorian'], roots: [50, 52, 53, 45], bpm: [54, 62], beats: [3, 4], bpc: 2, lead: 'piano', accomp: 'piano',
    arp: 'roll', pad: 0.55, bass: true, bells: 0.15, sections: ['intro', 'A', 'B', 'A2', 'outro'],
    progressions: [[0, 5, 2, 6], [0, 3, 5, 4], [0, 6, 5, 6], [0, 3, 0, 4]], gain: 0.75 },
  cave: { modes: ['aeolian', 'dorian'], roots: [45, 47, 48], bpm: [44, 50], beats: [4], bpc: 4, lead: 'bell', accomp: 'piano',
    arp: 'sparse', pad: 0.8, bass: true, bells: 0, sections: ['intro', 'A', 'B', 'outro'],
    progressions: [[0, 5], [0, 1], [0, 6], [0, 3]], gain: 0.7 },
  snow: { modes: ['lydian', 'ionian'], roots: [55, 57, 60], bpm: [52, 58], beats: [3, 4], bpc: 2, lead: 'bell', accomp: 'harp',
    arp: 'roll', pad: 0.6, bass: false, bells: 0, sections: ['intro', 'A', 'A2', 'outro'],
    progressions: [[0, 1, 0, 4], [0, 4, 1, 0], [3, 1, 0, 0]], gain: 0.7 },
  rain: { modes: ['dorian', 'aeolian'], roots: [50, 52, 55], bpm: [56, 64], beats: [4], bpc: 2, lead: 'piano', accomp: 'piano',
    arp: 'flow', pad: 0.45, bass: true, bells: 0.08, sections: ['intro', 'A', 'B', 'A2', 'outro'],
    progressions: [[0, 3, 0, 3], [0, 6, 3, 0], [0, 2, 3, 4], [0, 5, 3, 6]], gain: 0.75 },
};

/** Rhythms for one bar of melody, in beats. No dotted skips or busy runs: it should breathe. */
const RHYTHMS = {
  4: [[2, 1, 1], [1, 1, 2], [3, 1], [2, 2], [1.5, 0.5, 2], [4], [1, 1, 1, 1], [2, 1.5, 0.5]],
  3: [[2, 1], [1, 1, 1], [3], [1.5, 0.5, 1], [1, 2]],
};

/** Loudness of each instrument at full velocity (the rendered notes are peak-normalised). */
const NOTE_GAIN = { piano: 1.5, harp: 1.4, bell: 0.9, bass: 1.3 };

/** Silence between pieces (seconds). */
const GAP = { title: [3, 6], world: [70, 200], first: [25, 45] };

export class Music {
  constructor(engine) {
    this.engine = engine;
    this.mood = 'title';
    this.inWorld = false;
    this.piece = null;      // { events, i, start, gain, mood, end }
    this.nextAt = 0;        // context time at which the next piece may start
    this.timer = null;
    this.ready = false;
  }

  /** Called by the engine once its audio context exists. */
  attach() {
    const e = this.engine, ctx = e.ctx;
    this.ctx = ctx;
    this.bus = e.buses.music;
    // A long, soft hall for the music alone (the world's reverbs stay with the world).
    this.hall = ctx.createConvolver();
    this.hall.buffer = e._impulse(3.6, 0.025, false);
    this.wet = ctx.createGain(); this.wet.gain.value = 0.42;
    this.dry = ctx.createGain(); this.dry.gain.value = 0.85;
    this.input = ctx.createGain();
    this.input.connect(this.dry).connect(this.bus);
    this.input.connect(this.wet).connect(this.hall).connect(this.bus);
    this.padWave = ctx.createPeriodicWave(new Float32Array(9), Float32Array.from([0, 1, 0.42, 0.2, 0.11, 0.06, 0.035, 0.02, 0.01]));
    this.nextAt = ctx.currentTime + 1.5;
    this.timer = setInterval(() => this._schedule(), 120);
    this.ready = true;
  }

  /**
   * Tell the music where the player is. mood is one of the MOODS keys; inWorld is false on the
   * title screen. A big change of place (title and world, cave and surface) fades the current
   * piece out; smaller ones (day to night) wait for it to end.
   */
  update(mood, inWorld) {
    if (!MOODS[mood]) mood = 'day';
    const wasWorld = this.inWorld;
    this.inWorld = inWorld;
    if (mood === this.mood && wasWorld === inWorld) return;
    const p = this.piece, ctx = this.ctx;
    const big = wasWorld !== inWorld || mood === 'cave' || this.mood === 'cave';
    this.mood = mood;
    if (!ctx) return;
    if (wasWorld !== inWorld) {
      // Into a world: a little quiet first; back to the title: its theme soon after.
      const [a, b] = inWorld ? GAP.first : [1.5, 3];
      this.nextAt = ctx.currentTime + rand(a, b);
    }
    if (p && big) this._fadeOut(p, inWorld === wasWorld ? 6 : 2.5);
  }

  /** Stop at once (e.g. the music volume set to zero). */
  stop() { if (this.piece) this._fadeOut(this.piece, 0.5); }

  // ---------------------------------------------------------------- scheduling
  _schedule() {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const now = ctx.currentTime;
    if (this.engine.levels.music <= 0.001) { if (this.piece) this.stop(); this.nextAt = Math.max(this.nextAt, now + 5); return; }
    // Wait until every instrument has been rendered (in the background), so nothing stutters.
    if (!this.instReady) {
      this.instReady = Object.entries(INSTRUMENT_ROOTS).every(([k, roots]) => roots.every((m) => this.engine.banks.has(`inst.${k}.${m}`)));
      if (!this.instReady) return;
    }
    let p = this.piece;
    if (!p && now >= this.nextAt) p = this.piece = this._compose(this.mood, now + 0.4);
    if (!p) return;
    const ahead = now + 1.6; // generous, so a throttled background tab doesn't stutter
    while (p.i < p.events.length && p.start + p.events[p.i].t < ahead) {
      const ev = p.events[p.i++];
      this._play(p, ev, p.start + ev.t);
    }
    if (p.i >= p.events.length && now > p.end) {
      setTimeout(() => p.gain.disconnect(), 8000);
      this.piece = null;
      const [a, b] = this.inWorld ? GAP.world : GAP.title;
      this.nextAt = now + rand(a, b);
    }
  }

  _fadeOut(p, secs) {
    const t = this.ctx.currentTime;
    p.gain.gain.cancelScheduledValues(t);
    p.gain.gain.setValueAtTime(p.gain.gain.value, t);
    p.gain.gain.linearRampToValueAtTime(0, t + secs);
    p.i = p.events.length; // nothing more gets scheduled
    p.end = t + secs;
    setTimeout(() => { try { p.gain.disconnect(); } catch { /* already gone */ } }, (secs + 6) * 1000);
    if (this.piece === p) {
      this.piece = null;
      this.nextAt = Math.max(this.nextAt, t + secs + (this.inWorld ? rand(8, 20) : 2));
    }
  }

  /** One note on a rendered instrument: the nearest rendered register, pitched to the exact note. */
  _play(p, ev, when) {
    const ctx = this.ctx;
    if (ev.inst === 'pad') return this._pad(p, ev, when);
    const roots = INSTRUMENT_ROOTS[ev.inst];
    let root = roots[0];
    for (const r of roots) if (Math.abs(r - ev.m) < Math.abs(root - ev.m)) root = r;
    const bank = this.engine._bank(`inst.${ev.inst}.${root}`);
    if (!bank.length) return;
    const src = ctx.createBufferSource();
    src.buffer = bank[0];
    src.playbackRate.value = 2 ** ((ev.m - root) / 12);
    const g = ctx.createGain();
    // Velocity shapes loudness and brightness, like a real hammer or pluck.
    const tone = ctx.createBiquadFilter();
    tone.type = 'lowpass';
    tone.frequency.value = Math.min(16000, 900 + ev.v * ev.v * 7000 + midiHz(ev.m) * 2);
    g.gain.value = 0;
    g.gain.setValueAtTime(0, when);
    const amp = ev.v * NOTE_GAIN[ev.inst];
    g.gain.linearRampToValueAtTime(amp, when + 0.006);
    const off = when + ev.d;
    g.gain.setValueAtTime(amp, off);
    g.gain.setTargetAtTime(0, off, ev.inst === 'bell' ? 0.6 : 0.28); // a damper lifting gently, not a cut
    src.connect(tone).connect(g).connect(p.gain);
    src.start(when);
    src.stop(off + 2.5);
  }

  /** A soft string pad held under a chord: two slightly detuned voices per note, slow swell. */
  _pad(p, ev, when) {
    const ctx = this.ctx;
    const g = ctx.createGain(), lp = ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 700 + ev.v * 500; lp.Q.value = 0.5;
    const att = Math.min(2.5, ev.d * 0.4), rel = 3;
    g.gain.setValueAtTime(0, when);
    g.gain.linearRampToValueAtTime(ev.v * 0.16, when + att);
    g.gain.setValueAtTime(ev.v * 0.16, when + ev.d);
    g.gain.linearRampToValueAtTime(0, when + ev.d + rel);
    lp.connect(g).connect(p.gain);
    for (const m of ev.chord) {
      for (const cents of [-7, 6]) {
        const o = ctx.createOscillator();
        o.setPeriodicWave(this.padWave);
        o.frequency.value = midiHz(m);
        o.detune.value = cents + rand(-2, 2);
        o.connect(lp);
        o.start(when); o.stop(when + ev.d + rel + 0.1);
      }
    }
  }

  // ---------------------------------------------------------------- composing
  _compose(moodName, start) {
    const M = MOODS[moodName] || MOODS.day;
    const mode = MODES[pick(M.modes)], root = pick(M.roots);
    const bpm = rand(M.bpm[0], M.bpm[1]), beat = 60 / bpm, beats = pick(M.beats);
    const prog = pick(M.progressions);
    const barsPerSection = prog.length * M.bpc;
    const events = [];
    const add = (t, inst, m, v, d) => events.push({ t, inst, m: Math.round(m), v: Math.max(0.05, Math.min(1, v)), d });
    const jit = () => rand(-0.012, 0.012);

    // Scale helpers: degree index -> MIDI (degree 7 is an octave up).
    const deg = (i) => root + 12 * Math.floor(i / 7) + mode[((i % 7) + 7) % 7];
    const chordDegs = (c) => [c, c + 2, c + 4];
    const isChordTone = (i, c) => chordDegs(c).some((x) => ((x - i) % 7 + 7) % 7 === 0);

    // A melody line for one pass through the progression: a gentle walk that leans on chord tones.
    const makeLine = (lo, hi) => {
      const line = []; // per bar: [{beat, len, d (degree) | null}]
      let cur = lo + Math.floor((hi - lo) / 2);
      for (let bar = 0; bar < barsPerSection; bar++) {
        const c = prog[Math.floor(bar / M.bpc)];
        const rh = pick(RHYTHMS[beats]);
        const notes = [];
        let b = 0;
        rh.forEach((len, k) => {
          if (k > 0 && Math.random() < 0.12) { notes.push({ beat: b, len, d: null }); b += len; return; }
          // Strong beats settle on a chord tone near where the line is; weak beats step.
          if (b === 0 || len >= 2) {
            let best = cur, bd = 99;
            for (let i = cur - 3; i <= cur + 3; i++) if (i >= lo && i <= hi && isChordTone(i, c) && Math.abs(i - cur) < bd) { best = i; bd = Math.abs(i - cur); }
            cur = best;
          } else {
            const step = pick([-1, -1, 1, 1, -2, 2, 0]);
            cur = Math.max(lo, Math.min(hi, cur + step));
          }
          notes.push({ beat: b, len, d: cur });
          b += len;
        });
        line.push(notes);
      }
      // Phrase ends rest on the tonic chord's tones, held.
      const last = line[line.length - 1];
      const tail = last[last.length - 1];
      if (tail.d != null) { let best = tail.d; for (let i = tail.d - 2; i <= tail.d + 2; i++) if (isChordTone(i, prog[prog.length - 1])) { best = i; break; } tail.d = best; }
      return line;
    };
    const vary = (line, amount) => line.map((bar) => bar.map((n) => (n.d != null && n.beat > 0 && Math.random() < amount
      ? { ...n, d: n.d + pick([-1, 1]) } : { ...n })));

    const lineA = makeLine(7, 14);
    const lineB = makeLine(9, 16);
    let t = 0;
    const leadInst = M.lead;

    M.sections.forEach((sec, si) => {
      const intro = sec === 'intro', outro = sec === 'outro';
      const line = sec === 'A' ? lineA : sec === 'A2' ? vary(lineA, 0.3) : sec === 'B' ? lineB : null;
      const secLen = barsPerSection * beats * beat;
      for (let bar = 0; bar < barsPerSection; bar++) {
        // Rubato: the last bar of each section and the whole outro slow a little.
        const slow = (bar === barsPerSection - 1 ? 1.12 : 1) * (outro ? 1 + bar * 0.05 : 1);
        const bt = beat * slow, barT = t;
        const ci = Math.floor(bar / M.bpc), c = prog[ci];
        const chordStart = bar % M.bpc === 0;
        const cd = chordDegs(c);
        const low = cd.map((d) => deg(d) - 12); // close voicing an octave below the tonic
        let bassNote = deg(c) - 24;
        while (bassNote < 33) bassNote += 12; // keep the bass where speakers can carry it
        const dyn = intro ? 0.55 : outro ? 0.5 - bar * 0.03 : sec === 'B' ? 0.8 : 0.7;

        if (chordStart) {
          const chordLen = M.bpc * beats * bt;
          if (M.pad > 0) add(barT, 'pad', 0, M.pad * dyn, chordLen + 0.2), events[events.length - 1].chord = low.map((m) => m - (moodName === 'cave' ? 12 : 0));
          if (M.bass && !intro) add(barT + jit(), 'bass', bassNote, 0.55 * dyn, chordLen * 0.95);
        }

        // Accompaniment.
        if (M.arp === 'flow' && !(intro && bar < 2)) {
          // Broken chord in flowing quarter notes, low to high and back, legato (each note rings on).
          const tones = [low[0], low[2], low[1] + 12, low[2] + 12, low[1] + 12, low[2]];
          const steps = beats === 3 ? [0, 1, 2] : [0, 1, 2, 3];
          const ofs = bar % 2 ? 2 : 0;
          steps.forEach((k, j) => add(barT + j * bt + jit(), M.accomp, tones[(k + ofs) % tones.length], (j === 0 ? 0.42 : 0.3) * dyn, bt * (beats - j) + 0.4));
        } else if (M.arp === 'roll' || (M.arp === 'flow' && intro)) {
          // One slowly rolled chord per bar, bottom to top.
          const tones = [low[0], low[2], low[1] + 12, low[0] + 12];
          tones.forEach((m, j) => add(barT + j * 0.09 + jit(), M.accomp, m, (0.34 - j * 0.03) * dyn, beats * bt + 0.6));
        } else if (M.arp === 'sparse' && (bar % 2 === 0)) {
          add(barT + jit(), M.accomp, low[0], 0.35 * dyn, beats * bt * 2);
          if (Math.random() < 0.6) add(barT + bt * rand(1, beats) + jit(), M.accomp, pick(low) + 12, 0.25 * dyn, beats * bt);
        }

        // Melody.
        if (line) {
          for (const n of line[bar]) {
            if (n.d == null) continue;
            const m = deg(n.d) + (leadInst === 'bell' ? 12 : 0);
            const accent = n.beat === 0 ? 0.08 : 0;
            add(barT + n.beat * bt + jit(), leadInst, m, (0.5 + accent + rand(-0.05, 0.05)) * dyn + 0.1, n.len * bt * 1.05 + 0.15);
            // Now and then the celesta doubles a long note an octave up, very softly.
            if (M.bells && n.len >= 2 && Math.random() < M.bells) add(barT + n.beat * bt + 0.02, 'bell', m + 12, 0.22 * dyn, n.len * bt);
          }
        } else if (moodName === 'cave' && Math.random() < 0.35) {
          add(barT + bt * rand(0, beats) + jit(), 'bell', deg(pick(cd)) + 12, 0.25, beats * bt);
        }
        t += beats * bt;
      }
      // Final chord of the piece: held and left to ring.
      if (si === M.sections.length - 1) {
        const tonic = chordDegs(0).map((d) => deg(d) - 12);
        add(t + 0.1, 'pad', 0, (M.pad || 0.3) * 0.5, 6), events[events.length - 1].chord = tonic;
        tonic.forEach((m, j) => add(t + 0.1 + j * 0.12, M.accomp, m, 0.3 - j * 0.04, 5));
        if (M.bass) add(t + 0.1, 'bass', deg(0) - (deg(0) - 24 < 33 ? 12 : 24), 0.4, 5);
        add(t + 0.5, leadInst, deg(7) + (leadInst === 'bell' ? 12 : 0), 0.35, 5);
        t += 6;
      }
      void secLen;
    });

    events.sort((a, b) => a.t - b.t);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(M.gain, start + 2);
    gain.connect(this.input);
    return { events, i: 0, start, gain, mood: moodName, end: start + t + 6 };
  }
}
