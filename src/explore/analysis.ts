import { chroma, germanName, englishPitchClassName, pitch, type Pitch, type PitchClass } from '../core/pitch';
import { identifyChord, intervalNameForSemitones, spellPitchClass, type ChordReading } from '../theory/chordIdentify';
import { chordFunction, diatonicChord, romanNumeral } from '../theory/chords';
import type { SymbolNotation } from '../theory/chordSymbols';
import { interval, semitones, transposePitchClass } from '../theory/interval';
import { ALL_KEYS, fifthsOf, keyScale, type Key } from '../theory/key';
import { buildScale, SCALES } from '../theory/scales';

const pcOf = (midi: number) => ((midi % 12) + 12) % 12;

// --- key estimation -----------------------------------------------------

/** Krumhansl–Kessler key profiles (major, minor), index 0 = tonic. */
const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

function correlation(a: readonly number[], b: readonly number[]): number {
  const mean = (x: readonly number[]) => x.reduce((s, v) => s + v, 0) / x.length;
  const ma = mean(a);
  const mb = mean(b);
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < a.length; i++) {
    num += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  return da > 0 && db > 0 ? num / Math.sqrt(da * db) : 0;
}

/** Key for a tonic pitch class and mode, spelled with at most 6 accidentals (F♯ over G♭). */
export function keyForChroma(pc: number, mode: Key['mode']): Key {
  const candidates = ALL_KEYS.filter((k) => k.mode === mode && chroma(k.tonic) === pc);
  return candidates.sort((a, b) => Math.abs(fifthsOf(a)) - Math.abs(fifthsOf(b)) || fifthsOf(b) - fifthsOf(a))[0];
}

export interface KeyEstimate {
  readonly key: Key;
  /** 0–1: how clearly the best key beats the second. */
  readonly confidence: number;
}

/**
 * Estimates the key from pitch-class weights (e.g. how often each pitch class was
 * played recently) with the Krumhansl–Schmuckler method. Null without enough material.
 */
export function estimateKey(weights: readonly number[]): KeyEstimate | null {
  const ranked = rankKeys(weights);
  if (!ranked) return null;
  return { key: ranked[0].key, confidence: Math.max(0, Math.min(1, (ranked[0].r - ranked[1].r) * 4)) };
}

/** All 24 keys ranked by correlation with the profile (null without enough material). */
export function rankKeys(weights: readonly number[]): { key: Key; r: number }[] | null {
  const total = weights.reduce((s, w) => s + w, 0);
  if (total < 6 || weights.filter((w) => w > 0).length < 4) return null;
  const scored: { key: Key; r: number }[] = [];
  for (let pc = 0; pc < 12; pc++) {
    const rotated = weights.map((_, i) => weights[(i + pc) % 12]);
    scored.push({ key: keyForChroma(pc, 'major'), r: correlation(rotated, MAJOR_PROFILE) });
    scored.push({ key: keyForChroma(pc, 'minor'), r: correlation(rotated, MINOR_PROFILE) });
  }
  return scored.sort((a, b) => b.r - a.r);
}

// --- harmonic function ----------------------------------------------------

const DOMINANT_TYPES = new Set(['maj', '7', '9', '7b9', '7s9', '13', '7sus4']);
const CORE_INTERVALS = new Set(['P1', 'm3', 'M3', 'd5', 'P5', 'A5', 'd7', 'm7', 'M7']);

/** "V7 · D⁷", "vi · Tp", "V7/ii · Zwischendominante", or "leiterfremd". */
export function functionInKey(reading: ChordReading, key: Key): string {
  const root = chroma(reading.root);
  const scale = keyScale(key).map(chroma);
  const degree = scale.indexOf(root) + 1;
  const typeId = reading.type.id;
  if (degree > 0) {
    // Reduce extended chords to their core (Dm9 → Dm7, C6 → C) and compare it with
    // the diatonic chord of that degree.
    const core = reading.type.intervals.filter((id) => CORE_INTERVALS.has(id));
    const hasThird = core.some((id) => id === 'm3' || id === 'M3');
    const seventh = core.some((id) => id.endsWith('7'));
    const diatonic = diatonicChord(key, degree, seventh);
    if (hasThird) {
      const pcsOfCore = new Set(core.map((id) => (root + semitones(interval(id))) % 12));
      const pcsOfDiatonic = diatonic.tones.map(chroma);
      // A missing fifth (optional) still counts.
      const fits = [...pcsOfCore].every((p) => pcsOfDiatonic.includes(p)) && pcsOfCore.size >= pcsOfDiatonic.length - (core.some((id) => id.endsWith('5')) ? 0 : 1);
      if (fits) return `${romanNumeral(diatonic)} · ${chordFunction(diatonic)}`;
    } else {
      // sus chords: no third, but all tones in the scale.
      const pcs = reading.type.intervals.map((id) => (root + semitones(interval(id))) % 12);
      if (pcs.every((p) => scale.includes(p))) return `${romanNumeral(diatonic).replace(/[°ø+]/g, '')}sus · leitereigen`;
    }
  }
  // Secondary dominant: a major/dominant chord a fifth above a diatonic degree (not the tonic).
  if (DOMINANT_TYPES.has(typeId)) {
    const target = scale.indexOf((root + 5) % 12);
    if (target > 0) {
      const targetChord = diatonicChord(key, target + 1, false);
      if (!['diminished'].includes(targetChord.quality)) {
        return `V${typeId === 'maj' ? '' : '7'}/${romanNumeral(targetChord)} · Zwischendominante`;
      }
    }
  }
  return 'leiterfremd';
}

// --- hands ------------------------------------------------------------------

export interface HandSplit {
  readonly left: number[];
  readonly right: number[];
  /** How the split was found: MIDI channel (split keyboard) or the largest gap (estimate). */
  readonly method: 'channel' | 'gap';
}

/**
 * Splits sounding notes into left and right hand: by MIDI channel when the
 * keyboard sends two zones on different channels, otherwise – only if the notes
 * span more than a ninth (too wide for one hand) – at the largest gap.
 */
export function splitHands(notes: readonly { midi: number; channel?: number }[]): HandSplit | null {
  if (notes.length < 2) return null;
  const sorted = [...notes].sort((a, b) => a.midi - b.midi);
  const channels = [...new Set(sorted.map((n) => n.channel).filter((c): c is number => c !== undefined))];
  if (channels.length === 2) {
    const lowChannel = sorted[0].channel!;
    return {
      left: sorted.filter((n) => n.channel === lowChannel).map((n) => n.midi),
      right: sorted.filter((n) => n.channel !== lowChannel).map((n) => n.midi),
      method: 'channel',
    };
  }
  const midis = sorted.map((n) => n.midi);
  if (midis[midis.length - 1] - midis[0] <= 14) return null;
  let gapAt = 1;
  for (let i = 1; i < midis.length; i++) if (midis[i] - midis[i - 1] > midis[gapAt] - midis[gapAt - 1]) gapAt = i;
  return { left: midis.slice(0, gapAt), right: midis.slice(gapAt), method: 'gap' };
}

// --- analysis of one moment -------------------------------------------------

export interface PartAnalysis {
  /** Sounding notes, low to high, spelled. */
  readonly notes: readonly Pitch[];
  /** Short description: chord symbol, interval or single note. */
  readonly summary: string;
  readonly readings: readonly ChordReading[];
  /** Interval name when exactly two pitch classes sound. */
  readonly interval: string | null;
}

export interface Analysis extends PartAnalysis {
  /** Voicing description: bass tone, close/open position, missing fifth, doublings. */
  readonly voicing: readonly string[];
  /** "1 Oktave + große Terz (16 Halbtöne) – mit einer Hand greifbar" */
  readonly span: string | null;
  /** Harmonic function in the key (if a key is known and a chord was recognised). */
  readonly func: string | null;
  /** Scales on the chord root that contain all chord tones. */
  readonly scales: readonly string[];
  readonly hands: { left: PartAnalysis; right: PartAnalysis; method: HandSplit['method'] } | null;
}

function spell(midi: number, reading: ChordReading | undefined, key: Key | null): Pitch {
  const pc = pcOf(midi);
  let spelled: PitchClass | undefined;
  if (reading) {
    const r = chroma(reading.root);
    const id = reading.type.intervals.find((iv) => (r + semitones(interval(iv))) % 12 === pc);
    // Chord tones are spelled from the root (C♯ major has E♯, not F).
    if (id) spelled = transposePitchClass(reading.root, interval(id));
  }
  spelled ??= spellPitchClass(pc, key);
  // Octave from the MIDI number, corrected for B♯/C♭ crossing the octave boundary.
  const natural = [0, 2, 4, 5, 7, 9, 11][['C', 'D', 'E', 'F', 'G', 'A', 'B'].indexOf(spelled.step)];
  const octave = Math.floor((midi - natural - spelled.alter) / 12) - 1;
  return pitch(spelled.step, spelled.alter, octave);
}

export function analyzePart(midis: readonly number[], notation: SymbolNotation, key: Key | null): PartAnalysis {
  const sorted = [...midis].sort((a, b) => a - b);
  const readings = identifyChord(sorted, notation, key);
  const best = readings[0];
  const notes = sorted.map((m) => spell(m, best, key));
  const pcs = [...new Set(sorted.map(pcOf))];
  const name = (p: Pitch) => (notation === 'german' ? germanName(p, false) : englishPitchClassName(p));
  let summary = '';
  let intervalName: string | null = null;
  if (best) summary = best.symbol;
  else if (pcs.length === 2) {
    intervalName = intervalNameForSemitones(sorted[sorted.length - 1] - sorted[0]);
    const fifth = (pcs[1] - pcs[0] + 12) % 12 === 7 || (pcs[0] - pcs[1] + 12) % 12 === 7;
    summary = fifth && sorted.length >= 2 ? `${name(notes[0])}5 (Quinte)` : `${name(notes[0])} – ${name(notes[notes.length - 1])}`;
  } else if (pcs.length === 1) {
    summary = sorted.length > 1 ? `${name(notes[0])} in Oktaven` : germanName(notes[0]);
  }
  return { notes, summary, readings, interval: intervalName };
}

/** Voicing description: bass tone, close/open position, missing fifth, doublings. */
export function voicingText(sorted: readonly number[], reading: ChordReading): string[] {
  const out: string[] = [];
  const bassDegree = reading.degrees[0];
  const names: Record<string, string> = { '1': 'Grundton', '3': 'Terz', '♭3': 'Terz', '5': 'Quinte', '♭5': 'Quinte', '♯5': 'Quinte', '7': 'Septime', '♭7': 'Septime' };
  out.push(bassDegree === '1' ? 'Grundton im Bass (Grundstellung)' : `${names[bassDegree] ?? `${bassDegree}.`} im Bass`);
  out.push(sorted[sorted.length - 1] - sorted[0] <= 12 ? 'enge Lage' : 'weite Lage');
  if (reading.withoutFifth) out.push('ohne Quinte');
  const counts = new Map<number, number>();
  for (const m of sorted) counts.set(pcOf(m), (counts.get(pcOf(m)) ?? 0) + 1);
  const doubled = [...counts.entries()].filter(([, c]) => c > 1).map(([pc]) => reading.degrees[sorted.findIndex((m) => pcOf(m) === pc)]);
  if (doubled.length) out.push(`verdoppelt: ${[...new Set(doubled)].join(', ')}`);
  return out;
}

function spanText(sorted: readonly number[]): string | null {
  if (sorted.length < 2) return null;
  const semis = sorted[sorted.length - 1] - sorted[0];
  const reach = semis <= 12 ? 'mit einer Hand greifbar' : semis <= 14 ? 'für große Hände greifbar' : 'zwei Hände nötig';
  return `${intervalNameForSemitones(semis)} (${semis} Halbtöne) – ${reach}`;
}

function scaleSuggestions(reading: ChordReading): string[] {
  const root = pitch(reading.root.step, reading.root.alter, 4);
  const r = chroma(reading.root);
  const chordPcs = reading.type.intervals.map((id) => (r + semitones(interval(id))) % 12);
  return SCALES.filter((s) => {
    const pcs = new Set(buildScale(root, s).map(chroma));
    return chordPcs.every((p) => pcs.has(p));
  })
    .filter((s) => s.id !== 'ionian' && s.id !== 'aeolian') // same as major / natural minor
    .slice(0, 4)
    .map((s) => s.name);
}

/** Full analysis of the notes sounding right now. */
export function analyze(
  notes: readonly { midi: number; channel?: number }[],
  notation: SymbolNotation,
  key: Key | null,
  splitIntoHands = true,
): Analysis {
  const sorted = [...notes].map((n) => n.midi).sort((a, b) => a - b);
  const part = analyzePart(sorted, notation, key);
  const best = part.readings[0];
  const split = splitIntoHands ? splitHands(notes) : null;
  return {
    ...part,
    voicing: best ? voicingText(sorted, best) : [],
    span: spanText(sorted),
    func: best && key ? functionInKey(best, key) : null,
    scales: best ? scaleSuggestions(best) : [],
    hands: split
      ? { left: analyzePart(split.left, notation, key), right: analyzePart(split.right, notation, key), method: split.method }
      : null,
  };
}
