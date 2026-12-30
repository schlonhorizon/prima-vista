/**
 * Recording format (stored in IndexedDB, exported as JSON). All times are
 * milliseconds since the start of the recording, on the performance.now() clock
 * (sub-millisecond resolution, rounded to 0.01 ms).
 */
export const RECORDING_FORMAT_VERSION = 1;

export type RecSource = 'midi' | 'computer' | 'screen';

export type RecEvent =
  | { readonly t: number; readonly type: 'on'; readonly note: number; readonly vel: number; readonly ch: number; readonly src: RecSource }
  | { readonly t: number; readonly type: 'off'; readonly note: number; readonly ch: number; readonly src: RecSource }
  | { readonly t: number; readonly type: 'cc'; readonly cc: number; readonly value: number; readonly ch: number }
  | { readonly t: number; readonly type: 'pitchbend'; readonly value: number; readonly ch: number }
  | { readonly t: number; readonly type: 'program'; readonly value: number; readonly ch: number };

export interface Marker {
  readonly id: string;
  readonly t: number;
  note: string;
}

/** A stretch of the recording during which the metronome ran. */
export interface MetronomeSegment {
  readonly from: number;
  /** End (ms), null = until the end of the recording. */
  readonly to: number | null;
  readonly bpm: number;
  readonly beatsPerBar: number;
  /** Time of beat 0 (first downbeat) in ms; can be before `from` or negative. */
  readonly beatZero: number;
}

export type RecordingKind = '' | 'sheet' | 'chords-vocals' | 'improvisation' | 'exercise' | 'other';

export const RECORDING_KINDS: ReadonlyArray<readonly [RecordingKind, string]> = [
  ['', '– nicht angegeben –'],
  ['sheet', 'Lied nach Noten'],
  ['chords-vocals', 'Akkorde mit Gesang'],
  ['improvisation', 'Improvisation'],
  ['exercise', 'Übung'],
  ['other', 'Sonstiges'],
];

export interface RecordingMeta {
  title: string;
  kind: RecordingKind;
  /** Piece or song. */
  piece: string;
  /** Key id ("E♭-major") or '' if unknown. */
  key: string;
  /** What I did while playing ("habe dazu gesungen"). */
  activity: string;
  /** Questions for the analysis. */
  questions: string;
}

export function emptyMeta(): RecordingMeta {
  return { title: '', kind: '', piece: '', key: '', activity: '', questions: '' };
}

export interface Recording {
  readonly formatVersion: number;
  readonly id: string;
  /** ISO time of the start. */
  readonly createdAt: string;
  readonly durationMs: number;
  meta: RecordingMeta;
  readonly events: readonly RecEvent[];
  markers: Marker[];
  readonly metronome: readonly MetronomeSegment[];
  /** MIDI input devices connected during the recording. */
  readonly devices: readonly string[];
  /** Restored after the page was reloaded during the recording. */
  readonly recovered?: boolean;
}

/** Small record for the list (stored separately so the list loads fast). */
export interface RecordingSummary {
  readonly id: string;
  readonly createdAt: string;
  readonly durationMs: number;
  readonly noteCount: number;
  readonly title: string;
  readonly kind: RecordingKind;
  readonly recovered?: boolean;
}

export function summarize(r: Recording): RecordingSummary {
  return {
    id: r.id,
    createdAt: r.createdAt,
    durationMs: r.durationMs,
    noteCount: r.events.filter((e) => e.type === 'on').length,
    title: r.meta.title,
    kind: r.meta.kind,
    ...(r.recovered ? { recovered: true } : {}),
  };
}

/** "Aufnahme vom 30.12.2026, 14:05" */
export function defaultTitle(createdAt: string): string {
  const d = new Date(createdAt);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `Aufnahme vom ${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}, ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function displayTitle(r: { title: string; createdAt: string }): string {
  return r.title.trim() || defaultTitle(r.createdAt);
}

/** "3:07" or "1:02:05" */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}
