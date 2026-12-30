import type { NoteEvent } from '../input/types';

export interface SoundingNote {
  readonly midi: number;
  readonly channel?: number;
}

/** How long a set of notes must stay unchanged to enter the chord history (ms). */
export const HISTORY_SETTLE_MS = 350;
const HISTORY_LENGTH = 12;
/** Older notes count less for the key estimate (per new note). */
const KEY_DECAY = 0.97;

/**
 * State of free playing: which notes sound (held keys, plus keys released while
 * the sustain pedal is down), weights per pitch class for the key estimate, and a
 * history of the chords that were held for a moment.
 */
export class FreePlayState {
  private held = new Map<number, SoundingNote>();
  private sustained = new Map<number, SoundingNote>();
  private pedal = false;
  readonly keyWeights: number[] = Array(12).fill(0);
  private history: string[] = [];
  private pending: { label: string; since: number } | null = null;

  constructor(private usePedal: () => boolean = () => true) {}

  handle(event: NoteEvent): void {
    const note: SoundingNote = event.channel === undefined ? { midi: event.midi } : { midi: event.midi, channel: event.channel };
    if (event.type === 'on') {
      this.held.set(event.midi, note);
      this.sustained.delete(event.midi);
      for (let i = 0; i < 12; i++) this.keyWeights[i] *= KEY_DECAY;
      this.keyWeights[event.midi % 12] += 1;
    } else {
      const was = this.held.get(event.midi);
      this.held.delete(event.midi);
      if (this.pedal && this.usePedal() && was) this.sustained.set(event.midi, was);
    }
  }

  setPedal(down: boolean): void {
    this.pedal = down;
    if (!down) this.sustained.clear();
  }

  isPedalDown(): boolean {
    return this.pedal;
  }

  /** Notes sounding now, low to high. */
  sounding(): SoundingNote[] {
    const all = new Map(this.sustained);
    for (const [m, n] of this.held) all.set(m, n);
    return [...all.values()].sort((a, b) => a.midi - b.midi);
  }

  /**
   * Feed the current chord label (or '' for silence/no chord). A label that stays
   * the same for HISTORY_SETTLE_MS is added to the history, unless it repeats the last entry.
   */
  observe(label: string, now: number): boolean {
    if (!label) {
      this.pending = null;
      return false;
    }
    if (!this.pending || this.pending.label !== label) {
      this.pending = { label, since: now };
      return false;
    }
    if (now - this.pending.since < HISTORY_SETTLE_MS || this.history[this.history.length - 1] === label) return false;
    this.history.push(label);
    if (this.history.length > HISTORY_LENGTH) this.history.shift();
    return true;
  }

  chordHistory(): readonly string[] {
    return this.history;
  }

  clearHistory(): void {
    this.history = [];
    this.pending = null;
    this.keyWeights.fill(0);
  }
}
