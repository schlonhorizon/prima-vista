import { germanName, midiToPitch } from '../core/pitch';
import type { ChordSpan, PlayedNote, PedalSpan, RecordingAnalysis } from './timeline';
import type { MetronomeSegment, Recording } from './types';

export interface RangeInfo {
  readonly count: number;
  readonly low: string;
  readonly high: string;
  readonly lowMidi: number;
  readonly highMidi: number;
  readonly semitones: number;
  /** Null when all notes came from the computer keyboard (fixed velocity). */
  readonly meanVelocity: number | null;
}

export interface VelocityStats {
  readonly min: number;
  readonly max: number;
  readonly mean: number;
  readonly median: number;
  readonly sd: number;
  /** Share (0–1) per dynamic level. */
  readonly levels: readonly { label: string; range: string; share: number }[];
}

export interface PedalStats {
  readonly presses: number;
  /** Share of the recording with the pedal down (0–1). */
  readonly downShare: number;
  readonly meanHoldMs: number;
  /** Share of notes started while the pedal was down (0–1). */
  readonly notesWithPedal: number;
}

export interface DensityStats {
  readonly windowMs: number;
  /** Notes per minute in each window. */
  readonly perMinute: readonly number[];
  readonly mean: number;
  readonly max: number;
}

export type TempoStats =
  | {
      readonly kind: 'metronome';
      readonly bpm: number;
      readonly beatsPerBar: number;
      /** Onsets (chords count once) compared with the nearest eighth of the metronome. */
      readonly onsets: number;
      /** Mean deviation in ms; negative = ahead of the beat. */
      readonly meanOffsetMs: number;
      readonly meanAbsMs: number;
      readonly sdMs: number;
      /** Share of onsets within ±30 ms. */
      readonly within30: number;
    }
  | {
      readonly kind: 'estimate';
      /** Median of the window estimates. */
      readonly bpm: number;
      readonly windows: readonly { from: number; bpm: number; confidence: number }[];
      readonly minBpm: number;
      readonly maxBpm: number;
      /** Coefficient of variation of the window tempos (0 = perfectly steady). */
      readonly variation: number;
    }
  | { readonly kind: 'none'; readonly reason: string };

export interface ChordCount {
  readonly symbol: string;
  readonly count: number;
  readonly totalMs: number;
  readonly degree: string | null;
  /** Most frequent voicings of this chord with counts. */
  readonly voicings: readonly { text: string; count: number }[];
}

export interface Progression {
  readonly symbols: readonly string[];
  readonly degrees: readonly (string | null)[];
  readonly count: number;
}

export interface Metrics {
  readonly durationMs: number;
  readonly noteCount: number;
  readonly playedMs: number;
  readonly overall: RangeInfo | null;
  readonly hands: { readonly L: RangeInfo | null; readonly R: RangeInfo | null };
  readonly handMethodShare: { channel: number; gap: number; splitPoint: number };
  readonly velocity: VelocityStats | null;
  readonly pedal: PedalStats;
  readonly density: DensityStats;
  readonly tempo: TempoStats;
  readonly chords: readonly ChordCount[];
  /** Share of the recording during which a chord was recognised (0–1). */
  readonly chordCoverage: number;
  readonly progressions: { readonly 2: readonly Progression[]; readonly 3: readonly Progression[]; readonly 4: readonly Progression[] };
  readonly sources: readonly string[];
  readonly controllers: readonly { cc: number; name: string; count: number }[];
}

const mean = (xs: readonly number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);
const sd = (xs: readonly number[]) => {
  const m = mean(xs);
  return xs.length > 1 ? Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1)) : 0;
};
const median = (xs: readonly number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};
const r1 = (x: number) => Math.round(x * 10) / 10;

export const DYNAMIC_LEVELS: ReadonlyArray<readonly [string, number, number]> = [
  ['pp', 1, 40],
  ['p', 41, 56],
  ['mp', 57, 72],
  ['mf', 73, 88],
  ['f', 89, 104],
  ['ff', 105, 127],
];

export const CC_NAMES: Readonly<Record<number, string>> = {
  1: 'Modulation', 2: 'Breath', 4: 'Fußcontroller', 7: 'Lautstärke', 10: 'Panorama', 11: 'Expression',
  64: 'Sustain-Pedal', 65: 'Portamento', 66: 'Sostenuto-Pedal', 67: 'Soft-Pedal (una corda)', 123: 'Alle Noten aus',
};

function range(notes: readonly PlayedNote[]): RangeInfo | null {
  if (!notes.length) return null;
  let lo = 127;
  let hi = 0;
  for (const n of notes) {
    lo = Math.min(lo, n.midi);
    hi = Math.max(hi, n.midi);
  }
  return {
    count: notes.length,
    low: germanName(midiToPitch(lo)),
    high: germanName(midiToPitch(hi)),
    lowMidi: lo,
    highMidi: hi,
    semitones: hi - lo,
    meanVelocity: notes.some((n) => n.src !== 'computer') ? r1(mean(notes.filter((n) => n.src !== 'computer').map((n) => n.vel))) : null,
  };
}

export function velocityStats(notes: readonly PlayedNote[]): VelocityStats | null {
  // Computer-keyboard notes have a fixed velocity and say nothing about touch.
  const vels = notes.filter((n) => n.src !== 'computer').map((n) => n.vel);
  if (!vels.length) return null;
  return {
    min: Math.min(...vels),
    max: Math.max(...vels),
    mean: r1(mean(vels)),
    median: median(vels),
    sd: r1(sd(vels)),
    levels: DYNAMIC_LEVELS.map(([label, lo, hi]) => ({
      label,
      range: `${lo}–${hi}`,
      share: vels.filter((v) => v >= lo && v <= hi).length / vels.length,
    })),
  };
}

export function pedalStats(pedal: readonly PedalSpan[], notes: readonly PlayedNote[], durationMs: number): PedalStats {
  const downMs = pedal.reduce((s, p) => s + (p.up - p.down), 0);
  const withPedal = notes.filter((n) => pedal.some((p) => p.down <= n.on && n.on < p.up)).length;
  return {
    presses: pedal.length,
    downShare: durationMs > 0 ? downMs / durationMs : 0,
    meanHoldMs: pedal.length ? downMs / pedal.length : 0,
    notesWithPedal: notes.length ? withPedal / notes.length : 0,
  };
}

export function densityStats(notes: readonly PlayedNote[], durationMs: number): DensityStats {
  const windowMs = durationMs <= 120000 ? 10000 : durationMs <= 600000 ? 30000 : 60000;
  const count = Math.max(1, Math.ceil(durationMs / windowMs));
  const bins = Array(count).fill(0);
  for (const n of notes) bins[Math.min(count - 1, Math.floor(n.on / windowMs))]++;
  // The last window may be shorter.
  const perMinute = bins.map((c, i) => {
    const len = Math.min(windowMs, durationMs - i * windowMs);
    return Math.round((c / Math.max(len, 1000)) * 60000);
  });
  return { windowMs, perMinute, mean: Math.round(mean(perMinute)), max: Math.max(...perMinute) };
}

/** Onsets with near-simultaneous notes (a chord, within 40 ms) merged into one. */
export function onsetGroups(notes: readonly PlayedNote[], windowMs = 40): { t: number; strength: number }[] {
  const groups: { t: number; strength: number }[] = [];
  for (const n of [...notes].sort((a, b) => a.on - b.on)) {
    const last = groups[groups.length - 1];
    if (last && n.on - last.t <= windowMs) last.strength += n.vel / 127;
    else groups.push({ t: n.on, strength: n.vel / 127 });
  }
  return groups;
}

function metronomeTempo(notes: readonly PlayedNote[], segments: readonly MetronomeSegment[]): TempoStats | null {
  const seg = [...segments].sort((a, b) => ((b.to ?? Infinity) - b.from) - ((a.to ?? Infinity) - a.from))[0];
  if (!seg) return null;
  const offsets: number[] = [];
  for (const g of onsetGroups(notes)) {
    const s = segments.find((x) => g.t >= x.from && (x.to === null || g.t <= x.to));
    if (!s) continue;
    const step = 60000 / s.bpm / 2; // nearest eighth
    const pos = (g.t - s.beatZero) / step;
    offsets.push((pos - Math.round(pos)) * step);
  }
  if (offsets.length < 4) return null;
  return {
    kind: 'metronome',
    bpm: seg.bpm,
    beatsPerBar: seg.beatsPerBar,
    onsets: offsets.length,
    meanOffsetMs: r1(mean(offsets)),
    meanAbsMs: r1(mean(offsets.map(Math.abs))),
    sdMs: r1(sd(offsets)),
    within30: offsets.filter((o) => Math.abs(o) <= 30).length / offsets.length,
  };
}

/**
 * Tempo estimate without metronome: autocorrelation of the onset envelope in
 * windows of 20 s (hop 10 s), lags of 60–200 bpm with a mild preference for
 * 80–140 bpm (against octave errors). Only windows with a clear peak count.
 */
export function estimateTempo(notes: readonly PlayedNote[], durationMs: number): TempoStats {
  const BIN = 10;
  const groups = onsetGroups(notes);
  if (groups.length < 16 || durationMs < 10000) return { kind: 'none', reason: 'zu wenige Anschläge für eine Tempo-Schätzung' };
  const bins = Math.ceil(durationMs / BIN) + 1;
  const env = new Float32Array(bins);
  for (const g of groups) env[Math.min(bins - 1, Math.round(g.t / BIN))] += g.strength;
  // Gaussian smoothing (σ = 3 bins) so slightly uneven onsets still correlate.
  const kernel = [-6, -5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5, 6].map((x) => Math.exp(-(x * x) / 18));
  const smooth = new Float32Array(bins);
  for (let i = 0; i < bins; i++) {
    if (!env[i]) continue;
    for (let k = 0; k < kernel.length; k++) {
      const j = i + k - 6;
      if (j >= 0 && j < bins) smooth[j] += env[i] * kernel[k];
    }
  }
  const WIN = 2000; // 20 s
  const HOP = 1000;
  const minLag = 30; // 200 bpm
  const maxLag = 100; // 60 bpm
  const windows: { from: number; bpm: number; confidence: number }[] = [];
  for (let start = 0; start === 0 || start + WIN <= bins; start += HOP) {
    const end = Math.min(bins, start + WIN);
    if (end - start < 1000) break;
    let zero = 0;
    for (let i = start; i < end; i++) zero += smooth[i] * smooth[i];
    if (zero === 0) continue;
    let best = 0;
    let bestLag = 0;
    let bestRaw = 0;
    for (let lag = minLag; lag <= maxLag; lag++) {
      let ac = 0;
      for (let i = start; i + lag < end; i++) ac += smooth[i] * smooth[i + lag];
      const bpm = 60000 / (lag * BIN);
      const prior = Math.exp(-((Math.log2(bpm / 110)) ** 2) / (2 * 0.5 ** 2));
      const score = (ac / zero) * prior;
      if (score > best) {
        best = score;
        bestLag = lag;
        bestRaw = ac / zero;
      }
    }
    if (bestLag && bestRaw >= 0.3) windows.push({ from: start * BIN, bpm: r1(60000 / (bestLag * BIN)), confidence: Math.round(bestRaw * 100) / 100 });
    if (end === bins) break;
  }
  if (!windows.length) return { kind: 'none', reason: 'kein gleichmäßiger Puls erkennbar (frei im Tempo gespielt oder zu unregelmäßig)' };
  const bpms = windows.map((w) => w.bpm);
  return {
    kind: 'estimate',
    bpm: r1(median(bpms)),
    windows,
    minBpm: Math.min(...bpms),
    maxBpm: Math.max(...bpms),
    variation: Math.round((sd(bpms) / mean(bpms)) * 1000) / 1000,
  };
}

/** Collapses immediate repetitions (C C G → C G). */
function collapse(chords: readonly ChordSpan[]): ChordSpan[] {
  const out: ChordSpan[] = [];
  for (const c of chords) if (out[out.length - 1]?.symbol !== c.symbol) out.push(c);
  return out;
}

/** Most frequent chord sequences of length n (count ≥ 2), most frequent first. */
export function countProgressions(chords: readonly ChordSpan[], n: number, limit = 8): Progression[] {
  const seq = collapse(chords);
  const counts = new Map<string, Progression & { count: number }>();
  for (let i = 0; i + n <= seq.length; i++) {
    const part = seq.slice(i, i + n);
    const key = part.map((c) => c.symbol).join(' → ');
    const entry = counts.get(key);
    if (entry) entry.count++;
    else counts.set(key, { symbols: part.map((c) => c.symbol), degrees: part.map((c) => c.degree), count: 1 });
  }
  return [...counts.values()]
    .filter((p) => p.count >= 2)
    .sort((a, b) => b.count - a.count)
    .slice(0, limit);
}

export function countChords(chords: readonly ChordSpan[]): ChordCount[] {
  const map = new Map<string, { count: number; totalMs: number; degree: string | null; voicings: Map<string, number> }>();
  for (const c of chords) {
    const e = map.get(c.symbol) ?? { count: 0, totalMs: 0, degree: c.degree, voicings: new Map() };
    e.count++;
    e.totalMs += c.end - c.start;
    const v = c.voicing.join(', ');
    e.voicings.set(v, (e.voicings.get(v) ?? 0) + 1);
    map.set(c.symbol, e);
  }
  return [...map.entries()]
    .map(([symbol, e]) => ({
      symbol,
      count: e.count,
      totalMs: e.totalMs,
      degree: e.degree,
      voicings: [...e.voicings.entries()].map(([text, count]) => ({ text, count })).sort((a, b) => b.count - a.count).slice(0, 3),
    }))
    .sort((a, b) => b.count - a.count || b.totalMs - a.totalMs);
}

export function computeMetrics(rec: Recording, a: RecordingAnalysis): Metrics {
  const { notes } = a;
  let playedMs = 0;
  let cursor = -Infinity;
  for (const n of [...notes].sort((x, y) => x.on - y.on)) {
    const from = Math.max(cursor, n.on);
    if (n.soundingOff > from) playedMs += n.soundingOff - from;
    cursor = Math.max(cursor, n.soundingOff);
  }
  const share = (m: PlayedNote['handMethod']) => (notes.length ? notes.filter((n) => n.handMethod === m).length / notes.length : 0);
  const controllers = new Map<number, number>();
  for (const e of rec.events) if (e.type === 'cc') controllers.set(e.cc, (controllers.get(e.cc) ?? 0) + 1);
  const chordMs = a.chords.reduce((s, c) => s + (c.end - c.start), 0);
  return {
    durationMs: rec.durationMs,
    noteCount: notes.length,
    playedMs,
    overall: range(notes),
    hands: { L: range(notes.filter((n) => n.hand === 'L')), R: range(notes.filter((n) => n.hand === 'R')) },
    handMethodShare: { channel: share('channel'), gap: share('gap'), splitPoint: share('split-point') },
    velocity: velocityStats(notes),
    pedal: pedalStats(a.pedal, notes, rec.durationMs),
    density: densityStats(notes, rec.durationMs),
    tempo: metronomeTempo(notes, rec.metronome) ?? estimateTempo(notes, rec.durationMs),
    chords: countChords(a.chords),
    chordCoverage: rec.durationMs ? chordMs / rec.durationMs : 0,
    progressions: { 2: countProgressions(a.chords, 2), 3: countProgressions(a.chords, 3), 4: countProgressions(a.chords, 4) },
    sources: [...new Set(notes.map((n) => n.src))],
    controllers: [...controllers.entries()].map(([cc, count]) => ({ cc, name: CC_NAMES[cc] ?? `Controller ${cc}`, count })).sort((x, y) => y.count - x.count),
  };
}
