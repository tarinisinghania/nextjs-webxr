/**
 * Seismic audio — one voice per phase, built from that phase's own physics.
 *
 * ── The honest caveat ──────────────────────────────────────────────────────
 * Body waves run at roughly 0.01–20 Hz. Almost none of that is audible, so
 * every seismic sonification speeds the record up; 100–2000× is the usual
 * range, which lifts 0.05–5 Hz into 5–5000 Hz. This uses the same trick, but
 * synthesises rather than replays: the numbers below are real, the waveform
 * is not a recording. If you want it to be, see the note at the bottom.
 *
 * ── What maps to what ──────────────────────────────────────────────────────
 *   Vp  → the pressure voice,  f = Vp × 20 Hz per km/s
 *   Vs  → the shear voice,     f = Vs × 20 Hz per km/s
 *   Q   → how long it rings. Low Q = heavily attenuating = damped and short
 *   km  → the pulse interval, from the two-way vertical travel time
 *
 * The one that does the work: shear waves cannot propagate through a liquid,
 * so PKP's Vs is exactly 0 and its shear voice is exactly silent. You don't
 * fade it out for effect — crossing into the outer core removes half the
 * sound because half the sound has nowhere to travel.
 */

export type PhaseAudio = {
  phase: string;
  vp: number;         // km/s, path-averaged
  vs: number;         // km/s — 0 in the liquid outer core
  q: number;          // attenuation quality factor (PREM Qμ)
  km: number;         // depth reached
  lead: 'p' | 's';    // which arrival dominates the record for this phase
};

const HZ_PER_KMS = 20;          // the whole pitch scheme, in one number
const XFADE = 1.4;              // seconds to hand over between layers

type Voice = {
  gain: GainNode;
  pOsc: OscillatorNode;
  sOsc: OscillatorNode;
  sGain: GainNode;
  band: BiquadFilterNode;
  spec: PhaseAudio;
  period: number;
};

export class SeismicAudio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private verb: ConvolverNode | null = null;
  private wetBus: GainNode | null = null;
  private noise: AudioBufferSourceNode | null = null;
  private outside: GainNode | null = null;
  private voices = new Map<string, Voice>();
  private current: Voice | null = null;
  private timer: number | null = null;
  private nextPulse = 0;

  get running() { return this.ctx !== null; }

  /** Must be called from a real user gesture — browsers block audio otherwise. */
  start() {
    if (this.ctx) { void this.ctx.resume(); return; }
    const Ctor = window.AudioContext
      ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctor();
    this.ctx = ctx;

    this.master = ctx.createGain();
    this.master.gain.value = 0.9;
    this.master.connect(ctx.destination);

    // One shared reverb rather than one per layer: six convolvers all run even
    // at zero gain, and that is a lot of CPU for something you cannot hear.
    this.verb = ctx.createConvolver();
    this.verb.buffer = impulse(ctx, 4.2);
    this.wetBus = ctx.createGain();
    this.wetBus.gain.value = 1;
    this.wetBus.connect(this.verb);
    this.verb.connect(this.master);

    // one noise source feeds every voice's filter
    this.noise = ctx.createBufferSource();
    this.noise.buffer = pinkNoise(ctx, 3);
    this.noise.loop = true;
    this.noise.start();

    // outside: the whole column at once, far off
    this.outside = ctx.createGain();
    this.outside.gain.value = 0;
    this.outside.connect(this.master);
    const low = ctx.createOscillator();
    low.type = 'sine';
    low.frequency.value = 42;
    const lowG = ctx.createGain();
    lowG.gain.value = 0.22;
    low.connect(lowG).connect(this.outside);
    low.start();
    const hiss = ctx.createBiquadFilter();
    hiss.type = 'lowpass';
    hiss.frequency.value = 220;
    const hissG = ctx.createGain();
    hissG.gain.value = 0.5;
    this.noise.connect(hiss).connect(hissG).connect(this.outside);

    this.nextPulse = ctx.currentTime + 0.4;
    this.timer = window.setInterval(this.tick, 120);
    this.fade(this.outside.gain, 0.5, 2.5);
  }

  /** Hand over to another phase, or to null for outside. */
  goTo(spec: PhaseAudio | null) {
    if (!this.ctx) return;
    const next = spec ? this.voice(spec) : null;
    if (next === this.current) return;

    if (this.current) this.fade(this.current.gain.gain, 0, XFADE);
    if (next) this.fade(next.gain.gain, 1, XFADE);
    if (this.outside) this.fade(this.outside.gain, next ? 0.06 : 0.5, XFADE);

    this.current = next;
    // restart the pulse clock so the first arrival lands soon after you do
    this.nextPulse = this.ctx.currentTime + 0.5;
  }

  stop() {
    if (this.timer !== null) window.clearInterval(this.timer);
    this.timer = null;
    void this.ctx?.close();
    this.ctx = null;
    this.voices.clear();
    this.current = null;
  }

  // -- internals ------------------------------------------------------------

  /** Build a phase's voice the first time you reach it. */
  private voice(spec: PhaseAudio): Voice {
    const found = this.voices.get(spec.phase);
    if (found) return found;
    const ctx = this.ctx!;

    const gain = ctx.createGain();
    gain.gain.value = 0;
    gain.connect(this.master!);

    // Q sets how much of the voice goes to the reverb. The inner core has
    // Qμ ≈ 85, the most attenuating region in the Earth, so PKIKP arrives dry
    // and thudding while the lossless outer core rings on.
    const wet = ctx.createGain();
    wet.gain.value = clamp(spec.q / 600, 0.08, 0.85);
    gain.connect(wet).connect(this.wetBus!);

    // P and S travel the same rock at the same speeds — what separates them on
    // a seismogram is which arrival dominates the record. That's `lead`.
    const pOsc = ctx.createOscillator();
    pOsc.type = 'sawtooth';
    pOsc.frequency.value = spec.vp * HZ_PER_KMS;
    const pGain = ctx.createGain();
    pGain.gain.value = spec.lead === 'p' ? 0.17 : 0.06;
    const pLp = ctx.createBiquadFilter();
    pLp.type = 'lowpass';
    pLp.frequency.value = spec.vp * HZ_PER_KMS * 3;
    pOsc.connect(pLp).connect(pGain).connect(gain);
    pOsc.start();

    // the shear voice. Silent by construction when Vs is 0.
    const sOsc = ctx.createOscillator();
    sOsc.type = 'triangle';
    sOsc.frequency.value = Math.max(1, spec.vs * HZ_PER_KMS);
    const sGain = ctx.createGain();
    sGain.gain.value = spec.vs > 0 ? (spec.lead === 's' ? 0.26 : 0.08) : 0;
    sOsc.connect(sGain).connect(gain);
    sOsc.start();

    // noise bed, tuned to the pressure voice, narrower where Q is higher
    const band = ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.value = spec.vp * HZ_PER_KMS * 1.5;
    band.Q.value = clamp(spec.q / 90, 0.6, 9);
    const nGain = ctx.createGain();
    nGain.gain.value = 0.07;
    this.noise!.connect(band).connect(nGain).connect(gain);

    // two-way vertical travel time, slowed to something you can wait through
    const period = clamp((2 * spec.km) / spec.vp / 90, 1.8, 9);

    const v: Voice = { gain, pOsc, sOsc, sGain, band, spec, period };
    this.voices.set(spec.phase, v);
    return v;
  }

  /** Lookahead scheduler — the standard Web Audio pattern. */
  private tick = () => {
    const ctx = this.ctx, v = this.current;
    if (!ctx || !v) return;
    while (this.nextPulse < ctx.currentTime + 0.35) {
      this.arrival(v, this.nextPulse);
      this.nextPulse += v.period;
    }
  };

  /** One arrival: the P onset, then the S behind it if shear survives here. */
  private arrival(v: Voice, at: number) {
    const ctx = this.ctx!;
    const ring = clamp(v.spec.q / 120, 0.35, 3.2);

    const thump = (freq: number, t: number, amp: number, dur: number) => {
      const o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.setValueAtTime(freq * 1.6, t);
      o.frequency.exponentialRampToValueAtTime(freq, t + dur * 0.5);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(amp, t + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g).connect(v.gain);
      o.start(t); o.stop(t + dur + 0.05);
    };

    thump(v.spec.vp * HZ_PER_KMS * 0.5, at, v.spec.lead === 'p' ? 0.62 : 0.3, ring);

    if (v.spec.vs > 0) {
      // S lags P by the difference in their travel times over the same path —
      // heavier, later, which is the whole character of the S arrival
      const path = 2 * v.spec.km;
      const lag = (path / v.spec.vs - path / v.spec.vp) / 90;
      thump(v.spec.vs * HZ_PER_KMS * 0.5, at + clamp(lag, 0.2, 4),
        v.spec.lead === 's' ? 0.75 : 0.34, ring * 1.3);
    }
  }

  private fade(p: AudioParam, to: number, secs: number) {
    const now = this.ctx!.currentTime;
    p.cancelScheduledValues(now);
    p.setValueAtTime(p.value, now);
    p.linearRampToValueAtTime(to, now + secs);
  }
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/** Exponentially decaying noise — a usable reverb tail without an asset file. */
function impulse(ctx: AudioContext, secs: number) {
  const n = Math.floor(ctx.sampleRate * secs);
  const buf = ctx.createBuffer(2, n, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < n; i++) {
      d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 2.6);
    }
  }
  return buf;
}

/** Pink-ish noise. Earth noise is red/pink, not white — white sounds like a TV. */
function pinkNoise(ctx: AudioContext, secs: number) {
  const n = Math.floor(ctx.sampleRate * secs);
  const buf = ctx.createBuffer(1, n, ctx.sampleRate);
  const d = buf.getChannelData(0);
  let b0 = 0, b1 = 0, b2 = 0;
  for (let i = 0; i < n; i++) {
    const w = Math.random() * 2 - 1;
    b0 = 0.99765 * b0 + w * 0.0990460;
    b1 = 0.96300 * b1 + w * 0.2965164;
    b2 = 0.57000 * b2 + w * 1.0526913;
    d[i] = (b0 + b1 + b2 + w * 0.1848) * 0.2;
  }
  return buf;
}