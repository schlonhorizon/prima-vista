import { chroma, type PitchClass } from '../core/pitch';
import { interval, semitones } from './interval';
import {
  ALL_ROOTS,
  CHORD_SYMBOL_TYPES,
  chordSymbolText,
  chordSymbolTones,
  degreeLabel,
  noteName,
  type ChordSymbolType,
  type SymbolNotation,
} from './chordSymbols';
import { keyTones, type Key } from './key';

/**
 * Chord types used for recognising free playing: the practice catalogue (without
 * its slash types – any chord can appear over any bass) plus common types that
 * are not practised there.
 */
const EXTRA_TYPES: readonly ChordSymbolType[] = [
  { id: 'dim', level: 0, suffix: '°', name: 'vermindert', intervals: ['P1', 'm3', 'd5'], optional: [] },
  { id: 'aug', level: 0, suffix: '+', name: 'übermäßig', intervals: ['P1', 'M3', 'A5'], optional: [] },
  { id: 'm7b5', level: 0, suffix: 'm7♭5', name: 'halbvermindert', intervals: ['P1', 'm3', 'd5', 'm7'], optional: [] },
  { id: 'dim7', level: 0, suffix: '°7', name: 'verminderter Septakkord', intervals: ['P1', 'm3', 'd5', 'd7'], optional: [] },
  { id: '7b9', level: 0, suffix: '7♭9', name: 'Dominante mit kleiner None', intervals: ['P1', 'M3', 'P5', 'm7', 'm9'], optional: ['P5'] },
  { id: '7s9', level: 0, suffix: '7♯9', name: 'Dominante mit übermäßiger None', intervals: ['P1', 'M3', 'P5', 'm7', 'A9'], optional: ['P5'] },
  { id: '13', level: 0, suffix: '13', name: 'Dominant 13', intervals: ['P1', 'M3', 'P5', 'm7', 'M9', 'M13'], optional: ['P5', 'M9'] },
  { id: 'maj7s11', level: 0, suffix: 'maj7♯11', name: 'Major 7 ♯11', intervals: ['P1', 'M3', 'P5', 'M7', 'A11'], optional: ['P5'] },
];

/** Seventh chords are often played as shell voicings (1–3–7): their perfect fifth may be missing. */
const FIFTH_OPTIONAL = new Set(['7', 'maj7', 'm7', 'mmaj7']);

export const IDENTIFY_TYPES: readonly ChordSymbolType[] = [
  ...CHORD_SYMBOL_TYPES.filter((t) => !t.bassInterval).map((t) =>
    FIFTH_OPTIONAL.has(t.id) && !t.optional.includes('P5') ? { ...t, optional: [...t.optional, 'P5'] } : t,
  ),
  ...EXTRA_TYPES,
];

/** Small preference among equally good readings (lower = more common / preferred). */
const PREFERENCE: Record<string, number> = {
  maj: 0, min: 0, '7': 0.05, maj7: 0.05, m7: 0.05, m7b5: 0.1, dim7: 0.1, dim: 0.15, aug: 0.15,
  '9': 0.2, maj9: 0.2, m9: 0.2, sus4: 0.25, '7sus4': 0.25, sus2: 0.3, add9: 0.3, madd9: 0.3,
  '6': 0.35, m6: 0.35, '69': 0.35, m11: 0.4, mmaj7: 0.4, mmaj9: 0.45, '13': 0.45, '7b9': 0.45, '7s9': 0.45, maj7s11: 0.5,
};

const pcOf = (midi: number) => ((midi % 12) + 12) % 12;

export interface ChordReading {
  readonly root: PitchClass;
  readonly type: ChordSymbolType;
  /** Bass pitch class when it is not the root (slash chord), else null. */
  readonly bass: PitchClass | null;
  /** "Am7/C" in the chosen notation. */
  readonly symbol: string;
  /** Degree of each sounding note from the bass up, e.g. ["3", "5", "1"]. */
  readonly degrees: readonly string[];
  /** The optional fifth is not played. */
  readonly withoutFifth: boolean;
  readonly score: number;
}

/** Spelling of a pitch class: as a tone of the key if possible, else lead-sheet spelling. */
export function spellPitchClass(pc: number, key: Key | null): PitchClass {
  if (key) {
    const tone = keyTones(key).find((t) => chroma(t) === pc);
    if (tone) return tone;
  }
  return ALL_ROOTS[pc];
}

/**
 * All chord readings of the sounding notes (at least three different pitch
 * classes), best first. A reading needs every non-optional tone of the type and
 * nothing outside it; the root in the bass is strongly preferred.
 */
/** Semitones of each type's intervals (all / required / optional), computed once. */
const TYPE_STEPS = new Map<ChordSymbolType, { all: number[]; required: number[]; optional: number[] }>();
function typeSteps(type: ChordSymbolType) {
  let s = TYPE_STEPS.get(type);
  if (!s) {
    const semis = (id: string) => semitones(interval(id)) % 12;
    s = {
      all: type.intervals.map(semis),
      required: type.intervals.filter((id) => !type.optional.includes(id)).map(semis),
      optional: type.optional.map(semis),
    };
    TYPE_STEPS.set(type, s);
  }
  return s;
}

/**
 * All chord readings of the sounding notes (at least three different pitch
 * classes), best first. A reading needs every non-optional tone of the type and
 * nothing outside it; the root in the bass is strongly preferred.
 */
export function identifyChord(midis: readonly number[], notation: SymbolNotation, key: Key | null = null): ChordReading[] {
  const sorted = [...midis].sort((a, b) => a - b);
  const pcs = new Set(sorted.map(pcOf));
  if (pcs.size < 3) return [];
  const bassPc = pcOf(sorted[0]);
  let mask = 0;
  for (const p of pcs) mask |= 1 << p;
  const readings: ChordReading[] = [];
  for (let r = 0; r < 12; r++) {
    for (const type of IDENTIFY_TYPES) {
      const st = typeSteps(type);
      let allMask = 0;
      for (const x of st.all) allMask |= 1 << ((r + x) % 12);
      if (mask & ~allMask) continue; // a sounding tone outside the chord
      let ok = true;
      for (const x of st.required) if (!(mask & (1 << ((r + x) % 12)))) ok = false;
      if (!ok) continue;
      const root = spellPitchClass(r, key);
      const tones = chordSymbolTones(root, type);
      const toneOf = (pc: number) => tones.find((t) => chroma(t.pc) === pc);
      const missingOptional = st.optional.some((x) => !(mask & (1 << ((r + x) % 12))));
      const rootInBass = bassPc === r;
      const bassTone = toneOf(bassPc)!.pc;
      const score =
        (rootInBass ? 10 : 0) - type.intervals.length * 0.3 - (missingOptional ? 0.5 : 0) - (PREFERENCE[type.id] ?? 0.5);
      const symbol = chordSymbolText(root, type, notation) + (rootInBass ? '' : `/${noteName(bassTone, notation)}`);
      readings.push({
        root,
        type,
        bass: rootInBass ? null : bassTone,
        symbol,
        degrees: sorted.map((m) => degreeLabel(toneOf(pcOf(m))!.intervalId)),
        withoutFifth: type.optional.includes('P5') && !pcs.has((r + 7) % 12),
        score,
      });
    }
  }
  return readings.sort((a, b) => b.score - a.score);
}

const INTERVAL_NAMES = [
  'Prime', 'kleine Sekunde', 'große Sekunde', 'kleine Terz', 'große Terz', 'reine Quarte', 'Tritonus',
  'reine Quinte', 'kleine Sexte', 'große Sexte', 'kleine Septime', 'große Septime',
];

/** "große Terz", "Oktave", "Oktave + reine Quinte" (from the number of semitones). */
export function intervalNameForSemitones(semis: number): string {
  const n = Math.abs(semis);
  const octaves = Math.floor(n / 12);
  const rest = n % 12;
  if (rest === 0) return n === 0 ? 'Prime' : octaves === 1 ? 'Oktave' : `${octaves} Oktaven`;
  const base = INTERVAL_NAMES[rest];
  if (octaves === 0) return base;
  return `${octaves === 1 ? 'Oktave' : `${octaves} Oktaven`} + ${base}`;
}
