/**
 * Web Audio output, purely synthetic (no sample files). Times are given on the
 * performance.now() clock and converted to the audio clock, so all timing in the
 * app shares one base with the input events.
 */
export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;

  /** Creates/resumes the AudioContext; call from a user gesture (browser autoplay rules). */
  async ensureRunning(): Promise<boolean> {
    try {
      if (!this.ctx) {
        const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) return false;
        this.ctx = new Ctor({ latencyHint: 'interactive' });
        this.master = this.ctx.createGain();
        this.master.connect(this.ctx.destination);
      }
      if (this.ctx.state !== 'running') await this.ctx.resume();
      return this.ctx.state === 'running';
    } catch {
      return false;
    }
  }

  setVolume(volume: number): void {
    if (this.master) this.master.gain.value = Math.max(0, Math.min(1, volume));
  }

  /** Converts a performance.now() time (ms) to AudioContext time (s). */
  toAudioTime(perfMs: number): number {
    const ctx = this.ctx!;
    const stamp = typeof ctx.getOutputTimestamp === 'function' ? ctx.getOutputTimestamp() : null;
    if (stamp && stamp.performanceTime && stamp.contextTime !== undefined) {
      return stamp.contextTime + (perfMs - stamp.performanceTime) / 1000;
    }
    return ctx.currentTime + (perfMs - performance.now()) / 1000;
  }

  /** A short wooden click; accented clicks are higher and a little louder. */
  click(perfMs: number, accent: boolean): void {
    const ctx = this.ctx;
    if (!ctx || !this.master || ctx.state !== 'running') return;
    const t = Math.max(ctx.currentTime, this.toAudioTime(perfMs));
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(accent ? 1760 : 1320, t);
    osc.frequency.exponentialRampToValueAtTime(accent ? 1100 : 880, t + 0.03);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(accent ? 0.9 : 0.6, t + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.06);
    osc.connect(gain).connect(this.master);
    osc.start(t);
    osc.stop(t + 0.07);
  }

  isRunning(): boolean {
    return !!this.ctx && this.ctx.state === 'running';
  }

  /**
   * A simple synthetic piano tone: a few harmonics with a fast attack, a decay that
   * is longer for low notes, brightness by velocity, and a short release at the end.
   * Returns a function that stops the tone early.
   */
  piano(midi: number, velocity: number, startMs: number, endMs: number): () => void {
    const ctx = this.ctx;
    if (!ctx || !this.master || ctx.state !== 'running') return () => undefined;
    const t0 = Math.max(ctx.currentTime, this.toAudioTime(startMs));
    const t1 = Math.max(t0 + 0.05, this.toAudioTime(endMs));
    const freq = 440 * 2 ** ((midi - 69) / 12);
    const v = Math.max(0.05, velocity / 127);
    const out = ctx.createGain();
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = Math.min(16000, freq * (2 + v * 10));
    filter.Q.value = 0.3;
    // Decay time: about 6 s in the bass, under 1.5 s in the treble.
    const decay = Math.max(1.2, 7 - (midi - 21) * 0.07);
    const peak = 0.22 * v ** 1.4;
    out.gain.setValueAtTime(0.0001, t0);
    out.gain.exponentialRampToValueAtTime(peak, t0 + 0.006);
    out.gain.exponentialRampToValueAtTime(peak * 0.35, t0 + 0.25);
    out.gain.setTargetAtTime(0.0001, t0 + 0.25, decay / 4);
    out.gain.cancelAndHoldAtTime?.(t1);
    out.gain.setTargetAtTime(0.0001, t1, 0.08);
    const oscs = [
      [1, 1, 'triangle'],
      [2, 0.45, 'sine'],
      [3, 0.18, 'sine'],
      [4, 0.08, 'sine'],
    ] as const;
    const nodes = oscs.map(([mult, gain, type]) => {
      const osc = ctx.createOscillator();
      osc.type = type;
      osc.frequency.value = freq * mult * (1 + (mult - 1) * 0.0008); // slight inharmonicity
      const g = ctx.createGain();
      g.gain.value = gain;
      osc.connect(g).connect(filter);
      osc.start(t0);
      osc.stop(t1 + 0.6);
      return osc;
    });
    filter.connect(out).connect(this.master);
    return () => {
      const now = ctx.currentTime;
      out.gain.cancelScheduledValues(now);
      out.gain.setTargetAtTime(0.0001, now, 0.03);
      nodes.forEach((o) => {
        try {
          o.stop(now + 0.2);
        } catch {
          // already stopped
        }
      });
    };
  }
}
