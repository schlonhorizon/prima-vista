import type { ControlEvent, NoteEvent } from '../input/types';
import {
  emptyMeta,
  RECORDING_FORMAT_VERSION,
  type Marker,
  type MetronomeSegment,
  type RecEvent,
  type RecSource,
  type Recording,
  type RecordingMeta,
} from './types';

export interface RecorderOptions {
  /** Wait for the first note before the clock starts. */
  readonly startOnFirstNote: boolean;
  /** Stop automatically after this much silence (ms); 0 = off. */
  readonly autoStopMs: number;
}

export type RecorderState = 'idle' | 'armed' | 'recording';

/** What the recorder persists while recording (rewritten on changes; events go in chunks). */
export interface RecordingDraft {
  readonly id: string;
  readonly createdAt: string;
  readonly meta: RecordingMeta;
  readonly markers: readonly Marker[];
  readonly metronome: readonly MetronomeSegment[];
  readonly devices: readonly string[];
  /** Time of the last flush (ms since start), the minimum duration when restoring. */
  readonly lastT: number;
}

interface MetronomeRun {
  fromAbs: number;
  toAbs: number | null;
  bpm: number;
  beatsPerBar: number;
  beatZeroAbs: number;
}

const round = (ms: number) => Math.round(ms * 100) / 100;

let counter = 0;
const newId = (now: number) => `rec-${Date.now().toString(36)}-${(counter++).toString(36)}-${Math.floor(now % 1000)}`;

/**
 * Records note, pedal and controller events with their original timestamps
 * (performance.now() clock). Pure logic without timers or storage: the UI drives
 * `tick()` and persists `takeUnflushed()` / `draft()` regularly.
 */
export class Recorder {
  private state: RecorderState = 'idle';
  private options: RecorderOptions = { startOnFirstNote: false, autoStopMs: 0 };
  private id = '';
  private createdAt = '';
  private origin = 0;
  private events: RecEvent[] = [];
  private flushed = 0;
  private markers: Marker[] = [];
  private metronomeRuns: MetronomeRun[] = [];
  private meta: RecordingMeta = emptyMeta();
  private devices: string[] = [];
  private held = new Map<string, { note: number; ch: number; src: RecSource }>();
  /** Latest controller values while armed, replayed at t = 0. */
  private armedControls = new Map<string, ControlEvent>();
  private lastActivity = 0;
  private pedalDown = false;
  private markerCount = 0;

  constructor(private clock: () => number = () => performance.now(), private wallClock: () => Date = () => new Date()) {}

  getState(): RecorderState {
    return this.state;
  }

  getId(): string {
    return this.id;
  }

  start(options: RecorderOptions, meta: RecordingMeta, devices: readonly string[] = []): string {
    if (this.state !== 'idle') return this.id;
    this.options = options;
    this.meta = { ...meta };
    this.devices = [...devices];
    this.id = newId(this.clock());
    this.events = [];
    this.flushed = 0;
    this.markers = [];
    this.metronomeRuns = this.metronomeRuns.filter((r) => r.toAbs === null); // a running metronome continues
    this.held.clear();
    this.armedControls.clear();
    this.markerCount = 0;
    if (options.startOnFirstNote) this.state = 'armed';
    else this.begin(this.clock());
    return this.id;
  }

  private begin(at: number): void {
    this.state = 'recording';
    this.origin = at;
    this.lastActivity = at;
    this.createdAt = new Date(this.wallClock().getTime() - (this.clock() - at)).toISOString();
    for (const c of this.armedControls.values()) this.pushControl({ ...c, time: at });
    this.armedControls.clear();
  }

  /** Milliseconds since the start (0 while armed or idle). */
  elapsed(now = this.clock()): number {
    return this.state === 'recording' ? Math.max(0, now - this.origin) : 0;
  }

  note(e: NoteEvent): void {
    if (this.state === 'idle') return;
    if (this.state === 'armed') {
      if (e.type !== 'on') return;
      this.begin(e.time);
    }
    const ch = e.channel ?? 0;
    const t = round(Math.max(0, e.time - this.origin));
    const key = `${e.source}:${ch}:${e.midi}`;
    if (e.type === 'on') {
      this.events.push({ t, type: 'on', note: e.midi, vel: Math.max(1, Math.min(127, Math.round(e.velocity))), ch, src: e.source });
      this.held.set(key, { note: e.midi, ch, src: e.source });
    } else {
      // A note-off without a note-on (key held before the start) is dropped.
      if (!this.held.delete(key)) return;
      this.events.push({ t, type: 'off', note: e.midi, ch, src: e.source });
    }
    this.lastActivity = Math.max(this.lastActivity, e.time);
  }

  control(e: ControlEvent): void {
    if (this.state === 'idle') return;
    if (this.state === 'armed') {
      const key = e.type === 'cc' ? `cc:${e.channel}:${e.controller}` : `${e.type}:${e.channel}`;
      this.armedControls.set(key, e);
      return;
    }
    this.pushControl(e);
    this.lastActivity = Math.max(this.lastActivity, e.time);
  }

  private pushControl(e: ControlEvent): void {
    const t = round(Math.max(0, e.time - this.origin));
    if (e.type === 'cc') {
      this.events.push({ t, type: 'cc', cc: e.controller, value: e.value, ch: e.channel });
      if (e.controller === 64) this.pedalDown = e.value >= 64;
    } else this.events.push({ t, type: e.type, value: e.value, ch: e.channel });
  }

  /** Sets a marker now (only while recording). */
  marker(note = '', now = this.clock()): Marker | null {
    if (this.state !== 'recording') return null;
    const m: Marker = { id: `m${++this.markerCount}`, t: round(now - this.origin), note: note.trim() };
    this.markers.push(m);
    return m;
  }

  setMarkerNote(id: string, note: string): void {
    const m = this.markers.find((x) => x.id === id);
    if (m) m.note = note;
  }

  getMarkers(): readonly Marker[] {
    return this.markers;
  }

  setMeta(meta: RecordingMeta): void {
    this.meta = { ...meta };
  }

  /** The metronome started (transport beat 0 at `beatZeroAbs`) or stopped (null). Absolute times. */
  metronome(run: { bpm: number; beatsPerBar: number; beatZeroAbs: number } | null, now = this.clock()): void {
    const open = this.metronomeRuns.find((r) => r.toAbs === null);
    if (open) open.toAbs = now;
    if (run) this.metronomeRuns.push({ fromAbs: now, toAbs: null, ...run });
  }

  private segments(end: number): MetronomeSegment[] {
    if (this.state === 'idle' && !this.id) return [];
    return this.metronomeRuns
      .map((r) => ({
        from: round(Math.max(0, r.fromAbs - this.origin)),
        to: r.toAbs === null ? null : round(Math.min(end, r.toAbs - this.origin)),
        bpm: r.bpm,
        beatsPerBar: r.beatsPerBar,
        beatZero: round(r.beatZeroAbs - this.origin),
      }))
      .filter((s) => s.to === null || s.to > s.from);
  }

  /** True when auto-stop should end the recording now (silence long enough). */
  silenceExceeded(now = this.clock()): boolean {
    return (
      this.state === 'recording' &&
      this.options.autoStopMs > 0 &&
      this.held.size === 0 &&
      this.events.length > 0 &&
      now - this.lastActivity >= this.options.autoStopMs
    );
  }

  /** Events not yet persisted (and marks them as persisted). */
  takeUnflushed(): RecEvent[] {
    const out = this.events.slice(this.flushed);
    this.flushed = this.events.length;
    return out;
  }

  draft(now = this.clock()): RecordingDraft | null {
    if (this.state !== 'recording') return null;
    return {
      id: this.id,
      createdAt: this.createdAt,
      meta: { ...this.meta },
      markers: this.markers.map((m) => ({ ...m })),
      metronome: this.segments(now - this.origin),
      devices: [...this.devices],
      lastT: round(now - this.origin),
    };
  }

  /**
   * Ends the recording. Held notes and a held pedal are released at the end. With
   * auto-stop the end is one second after the last activity. Null if nothing was played.
   */
  stop(now = this.clock(), byAutoStop = false): Recording | null {
    if (this.state !== 'recording') {
      this.state = 'idle';
      this.id = '';
      return null;
    }
    const endAbs = byAutoStop ? Math.min(now, this.lastActivity + 1000) : now;
    const end = round(Math.max(0, endAbs - this.origin));
    for (const h of this.held.values()) this.events.push({ t: end, type: 'off', note: h.note, ch: h.ch, src: h.src });
    if (this.pedalDown) this.events.push({ t: end, type: 'cc', cc: 64, value: 0, ch: 0 });
    this.held.clear();
    const hasNotes = this.events.some((e) => e.type === 'on');
    const recording: Recording = {
      formatVersion: RECORDING_FORMAT_VERSION,
      id: this.id,
      createdAt: this.createdAt,
      durationMs: end,
      meta: { ...this.meta },
      events: [...this.events].sort((a, b) => a.t - b.t),
      markers: this.markers.filter((m) => m.t <= end).map((m) => ({ ...m })),
      metronome: this.segments(end),
      devices: [...this.devices],
    };
    this.state = 'idle';
    this.id = '';
    this.pedalDown = false;
    this.metronomeRuns = this.metronomeRuns.filter((r) => r.toAbs === null);
    return hasNotes ? recording : null;
  }
}

/** Rebuilds a recording from a draft and its persisted events (after a reload during recording). */
export function restoreRecording(draft: RecordingDraft, events: readonly RecEvent[]): Recording | null {
  const sorted = [...events].sort((a, b) => a.t - b.t);
  if (!sorted.some((e) => e.type === 'on')) return null;
  const end = Math.max(draft.lastT, sorted[sorted.length - 1].t);
  // Release notes and pedal that were still held.
  const held = new Map<string, RecEvent & { type: 'on' }>();
  let pedal = false;
  for (const e of sorted) {
    if (e.type === 'on') held.set(`${e.src}:${e.ch}:${e.note}`, e);
    else if (e.type === 'off') held.delete(`${e.src}:${e.ch}:${e.note}`);
    else if (e.type === 'cc' && e.cc === 64) pedal = e.value >= 64;
  }
  const closing: RecEvent[] = [...held.values()].map((e) => ({ t: end, type: 'off', note: e.note, ch: e.ch, src: e.src }));
  if (pedal) closing.push({ t: end, type: 'cc', cc: 64, value: 0, ch: 0 });
  return {
    formatVersion: RECORDING_FORMAT_VERSION,
    id: draft.id,
    createdAt: draft.createdAt,
    durationMs: end,
    meta: { ...draft.meta },
    events: [...sorted, ...closing],
    markers: draft.markers.map((m) => ({ ...m })),
    metronome: draft.metronome.map((s) => (s.to === null ? { ...s, to: end } : s)),
    devices: [...draft.devices],
    recovered: true,
  };
}
