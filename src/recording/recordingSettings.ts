import type { KeyValueStorage } from '../core/storage';

export interface RecordingSettings {
  /** The clock starts with the first note. */
  startOnFirstNote: boolean;
  autoStop: boolean;
  /** Seconds of silence before auto-stop. */
  autoStopSeconds: number;
  bpm: number;
  beatsPerBar: number;
  /** Metronome click audible (otherwise only the visual pulse). */
  click: boolean;
  /** Playback: 'audio' or the name of a MIDI output. */
  output: string;
}

export const RECORDING_SETTINGS_KEY = 'prima-vista.recording.v1';

export function defaultRecordingSettings(): RecordingSettings {
  return { startOnFirstNote: true, autoStop: false, autoStopSeconds: 20, bpm: 90, beatsPerBar: 4, click: true, output: 'audio' };
}

const clampInt = (v: unknown, lo: number, hi: number, d: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : d;

export function sanitizeRecordingSettings(raw: unknown): RecordingSettings {
  const d = defaultRecordingSettings();
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<RecordingSettings>;
  return {
    startOnFirstNote: typeof r.startOnFirstNote === 'boolean' ? r.startOnFirstNote : d.startOnFirstNote,
    autoStop: typeof r.autoStop === 'boolean' ? r.autoStop : d.autoStop,
    autoStopSeconds: clampInt(r.autoStopSeconds, 3, 600, d.autoStopSeconds),
    bpm: clampInt(r.bpm, 30, 260, d.bpm),
    beatsPerBar: clampInt(r.beatsPerBar, 2, 7, d.beatsPerBar),
    click: typeof r.click === 'boolean' ? r.click : d.click,
    output: typeof r.output === 'string' && r.output ? r.output : d.output,
  };
}

export function loadRecordingSettings(storage: KeyValueStorage): RecordingSettings {
  try {
    return sanitizeRecordingSettings(JSON.parse(storage.get(RECORDING_SETTINGS_KEY) ?? 'null'));
  } catch {
    return defaultRecordingSettings();
  }
}

export function saveRecordingSettings(storage: KeyValueStorage, s: RecordingSettings): void {
  storage.set(RECORDING_SETTINGS_KEY, JSON.stringify(s));
}
