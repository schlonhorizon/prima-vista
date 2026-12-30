import type { AudioEngine } from '../audio/audioEngine';
import { pairNotes, pedalSpans } from './timeline';
import type { RecEvent, Recording } from './types';

export type PlaybackTarget = { kind: 'audio' } | { kind: 'midi'; output: MIDIOutput };

export interface PlayerCallbacks {
  /** Called near the moment of each note/pedal event (for the live view). */
  onEvent?: (e: RecEvent) => void;
  onPosition?: (ms: number) => void;
  onEnd?: () => void;
}

const LOOKAHEAD_MS = 250;
const TICK_MS = 30;

/**
 * Plays a recording back with a look-ahead scheduler: to a MIDI output (the
 * keyboard plays it with its own sound; timestamps are passed to `send`) or with
 * the synthetic piano. The sustain pedal is sent as CC 64 to MIDI; for the
 * synthetic piano it lengthens the notes.
 */
export class Player {
  private timer: number | undefined;
  private visual: number[] = [];
  private startPerf = 0;
  private fromMs = 0;
  private next = 0;
  private rec: Recording | null = null;
  private target: PlaybackTarget = { kind: 'audio' };
  private stopVoices: (() => void)[] = [];
  private soundingMidi = new Set<string>();
  /** Synthetic piano: notes with pedal-extended ends, sorted by start. */
  private audioNotes: { on: number; end: number; midi: number; vel: number }[] = [];
  private playing = false;
  private visualCursor = 0;

  constructor(private audio: AudioEngine, private callbacks: PlayerCallbacks = {}) {}

  isPlaying(): boolean {
    return this.playing;
  }

  position(): number {
    if (!this.rec) return 0;
    return this.playing ? Math.min(this.rec.durationMs, performance.now() - this.startPerf) : this.fromMs;
  }

  async play(rec: Recording, target: PlaybackTarget, fromMs = 0): Promise<void> {
    this.stop();
    this.rec = rec;
    this.target = target;
    this.fromMs = Math.max(0, Math.min(fromMs, rec.durationMs));
    if (target.kind === 'audio') {
      await this.audio.ensureRunning();
      const pedal = pedalSpans(rec.events, rec.durationMs);
      this.audioNotes = pairNotes(rec.events, rec.durationMs).map((n) => {
        const span = pedal.find((p) => p.down <= n.off && n.off < p.up);
        return { on: n.on, end: span ? span.up : n.off, midi: n.midi, vel: n.vel };
      });
    } else if (fromMs > 0) {
      // Restore the pedal state at the start position.
      const lastPedal = [...rec.events].reverse().find((e) => e.type === 'cc' && e.cc === 64 && e.t < fromMs);
      if (lastPedal && lastPedal.type === 'cc' && lastPedal.value >= 64) target.output.send([0xb0 | lastPedal.ch, 64, lastPedal.value]);
    }
    const times = target.kind === 'audio' ? this.audioNotes.map((n) => n.on) : rec.events.map((e) => e.t);
    this.next = times.findIndex((t) => t >= this.fromMs);
    if (this.next < 0) this.next = times.length;
    this.visualCursor = 0;
    this.startPerf = performance.now() + 80 - this.fromMs;
    this.playing = true;
    this.tick();
    this.timer = window.setInterval(() => this.tick(), TICK_MS);
  }

  private tick(): void {
    const rec = this.rec;
    if (!rec || !this.playing) return;
    const now = performance.now();
    const horizon = now - this.startPerf + LOOKAHEAD_MS;
    if (this.target.kind === 'audio') {
      while (this.next < this.audioNotes.length && this.audioNotes[this.next].on <= horizon) {
        const n = this.audioNotes[this.next++];
        this.stopVoices.push(this.audio.piano(n.midi, n.vel, this.startPerf + n.on, this.startPerf + n.end));
      }
    } else {
      const out = this.target.output;
      while (this.next < rec.events.length && rec.events[this.next].t <= horizon) {
        const e = rec.events[this.next++];
        const at = this.startPerf + e.t;
        const ch = e.ch & 0x0f;
        if (e.type === 'on') {
          out.send([0x90 | ch, e.note, e.vel], at);
          this.soundingMidi.add(`${ch}:${e.note}`);
        } else if (e.type === 'off') {
          out.send([0x80 | ch, e.note, 64], at);
          this.soundingMidi.delete(`${ch}:${e.note}`);
        } else if (e.type === 'cc') out.send([0xb0 | ch, e.cc, e.value], at);
        else if (e.type === 'pitchbend') {
          const v = Math.max(0, Math.min(16383, e.value + 8192));
          out.send([0xe0 | ch, v & 0x7f, v >> 7], at);
        }
        // Program changes are not sent back: they would switch the keyboard's sound.
      }
    }
    // Visual events for the live view (notes and pedal) shortly before they sound.
    if (this.callbacks.onEvent) {
      const from = this.visualCursor;
      while (this.visualCursor < rec.events.length && rec.events[this.visualCursor].t <= horizon) this.visualCursor++;
      for (let i = from; i < this.visualCursor; i++) {
        const e = rec.events[i];
        if (e.t < this.fromMs) continue;
        if (e.type === 'on' || e.type === 'off' || (e.type === 'cc' && e.cc === 64)) {
          this.visual.push(window.setTimeout(() => this.callbacks.onEvent?.(e), Math.max(0, this.startPerf + e.t - performance.now())));
        }
      }
    }
    this.callbacks.onPosition?.(Math.min(rec.durationMs, now - this.startPerf));
    if (now - this.startPerf >= rec.durationMs + 300) {
      this.stop();
      this.fromMs = 0;
      this.callbacks.onEnd?.();
    }
  }

  /** Stops playback and silences everything (MIDI: note-offs, pedal up, all notes off). */
  stop(): void {
    if (this.playing && this.rec) this.fromMs = Math.min(this.rec.durationMs, performance.now() - this.startPerf);
    this.playing = false;
    window.clearInterval(this.timer);
    this.visual.forEach((t) => window.clearTimeout(t));
    this.visual = [];
    this.visualCursor = 0;
    this.stopVoices.forEach((s) => s());
    this.stopVoices = [];
    if (this.target.kind === 'midi') {
      const out = this.target.output;
      // Clear messages scheduled in the future, then release everything now.
      (out as MIDIOutput & { clear?: () => void }).clear?.();
      for (const key of this.soundingMidi) {
        const [ch, note] = key.split(':').map(Number);
        out.send([0x80 | ch, note, 0]);
      }
      const channels = new Set((this.rec?.events ?? []).map((e) => e.ch & 0x0f));
      for (const ch of channels) {
        out.send([0xb0 | ch, 64, 0]);
        out.send([0xb0 | ch, 123, 0]);
      }
    }
    this.soundingMidi.clear();
  }

  /** Forget the position (a different recording is selected). */
  reset(): void {
    this.stop();
    this.rec = null;
    this.fromMs = 0;
  }
}
