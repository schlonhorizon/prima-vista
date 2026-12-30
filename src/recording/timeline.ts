import { germanName, midiToPitch } from '../core/pitch';
import { functionInKey, rankKeys, splitHands, voicingText } from '../explore/analysis';
import { identifyChord, type ChordReading } from '../theory/chordIdentify';
import { germanKeyName, parseKeyId, type Key } from '../theory/key';
import type { MetronomeSegment, RecEvent, Recording, RecSource } from './types';

/** A note with its start and end (paired note-on/off). */
export interface PlayedNote {
  readonly midi: number;
  /** German name with octave, e.g. "Fis4". */
  readonly name: string;
  readonly on: number;
  readonly off: number;
  /** End of the sound including the sustain pedal. */
  readonly soundingOff: number;
  readonly vel: number;
  readonly ch: number;
  readonly src: RecSource;
  hand: 'L' | 'R';
  /** channel: MIDI channel of a split keyboard (reliable); gap: largest gap in a wide grip; split-point: running split point (estimate). */
  handMethod: 'channel' | 'gap' | 'split-point';
}

export interface PedalSpan {
  readonly down: number;
  readonly up: number;
}

export interface ChordSpan {
  /** International chord symbol ("B♭maj7/D"). */
  readonly symbol: string;
  readonly start: number;
  readonly end: number;
  /** Sounding notes (MIDI) of the longest moment of this chord. */
  readonly notes: readonly number[];
  readonly reading: ChordReading;
  /** Bass tone, close/open position, missing fifth, doublings. */
  readonly voicing: readonly string[];
  /** Roman numeral in the key, e.g. "V7" (null without key or if not diatonic/secondary). */
  readonly degree: string | null;
  /** Function text, e.g. "V7 · D⁷" or "leiterfremd". */
  readonly func: string | null;
}

export interface KeyInfo {
  /** Key given by the player (context field). */
  readonly given: Key | null;
  /** Estimated keys, best first, with correlation r (−1…1). */
  readonly ranked: readonly { key: Key; r: number }[];
  /** 0–1: how clearly the best estimate beats the second. */
  readonly confidence: number;
  /** Key used for degrees: the given one, else the estimate if reasonably clear. */
  readonly used: Key | null;
  /** Estimates per section (only when they differ from the overall estimate). */
  readonly sections: readonly { from: number; to: number; key: Key; confidence: number }[];
}

export interface RecordingAnalysis {
  readonly notes: readonly PlayedNote[];
  readonly pedal: readonly PedalSpan[];
  readonly chords: readonly ChordSpan[];
  readonly key: KeyInfo;
  /** How hands were assigned overall. */
  readonly handSource: 'channel' | 'estimate';
}

/** Minimum duration of a chord (ms), like the live history (shorter = passing moment). */
export const MIN_CHORD_MS = 300;
/** The same chord struck again within this gap counts as one chord span. */
const MERGE_GAP_MS = 1000;
const DEFAULT_SPLIT = 60; // C4

/** Pairs note-on/off events into notes (in order of their start). */
export function pairNotes(events: readonly RecEvent[], endMs: number): Omit<PlayedNote, 'soundingOff' | 'hand' | 'handMethod'>[] {
  const open = new Map<string, { midi: number; on: number; vel: number; ch: number; src: RecSource }[]>();
  const notes: Omit<PlayedNote, 'soundingOff' | 'hand' | 'handMethod'>[] = [];
  const push = (o: { midi: number; on: number; vel: number; ch: number; src: RecSource }, off: number) =>
    notes.push({ midi: o.midi, name: germanName(midiToPitch(o.midi)), on: o.on, off: Math.max(off, o.on), vel: o.vel, ch: o.ch, src: o.src });
  for (const e of events) {
    if (e.type !== 'on' && e.type !== 'off') continue;
    const key = `${e.src}:${e.ch}:${e.note}`;
    if (e.type === 'on') {
      const list = open.get(key) ?? [];
      list.push({ midi: e.note, on: e.t, vel: e.vel, ch: e.ch, src: e.src });
      open.set(key, list);
    } else {
      const o = open.get(key)?.shift();
      if (o) push(o, e.t);
    }
  }
  for (const list of open.values()) for (const o of list) push(o, endMs);
  return notes.sort((a, b) => a.on - b.on || a.midi - b.midi);
}

/** Sustain pedal spans from CC 64 (all channels). */
export function pedalSpans(events: readonly RecEvent[], endMs: number): PedalSpan[] {
  const spans: PedalSpan[] = [];
  let down: number | null = null;
  for (const e of events) {
    if (e.type !== 'cc' || e.cc !== 64) continue;
    if (e.value >= 64 && down === null) down = e.t;
    else if (e.value < 64 && down !== null) {
      spans.push({ down, up: e.t });
      down = null;
    }
  }
  if (down !== null) spans.push({ down, up: endMs });
  return spans;
}

function soundingEnd(off: number, pedal: readonly PedalSpan[], nextOnSameKey: number): number {
  const span = pedal.find((p) => p.down <= off && off < p.up);
  return Math.min(span ? span.up : off, nextOnSameKey);
}

/** Beat position of a time if the metronome ran then: beat (from beat 0), bar and beat in the bar (1-based). */
export function beatPosition(t: number, segments: readonly MetronomeSegment[]): { beat: number; bar: number; beatInBar: number } | null {
  const s = segments.find((seg) => t >= seg.from && (seg.to === null || t <= seg.to));
  if (!s) return null;
  const beat = (t - s.beatZero) / (60000 / s.bpm);
  const whole = Math.floor(beat + 1e-6);
  return {
    beat: Math.round(beat * 1000) / 1000,
    bar: Math.floor(whole / s.beatsPerBar) + 1,
    beatInBar: (((whole % s.beatsPerBar) + s.beatsPerBar) % s.beatsPerBar) + 1,
  };
}

function assignHands(notes: PlayedNote[]): 'channel' | 'estimate' {
  // Split keyboard: exactly two MIDI channels carry notes → the lower one is the left hand.
  const byChannel = new Map<number, number[]>();
  for (const n of notes) if (n.src === 'midi') byChannel.set(n.ch, [...(byChannel.get(n.ch) ?? []), n.midi]);
  if (byChannel.size === 2 && notes.every((n) => n.src === 'midi')) {
    const avg = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
    const [low] = [...byChannel.entries()].sort((a, b) => avg(a[1]) - avg(b[1]))[0];
    for (const n of notes) {
      n.hand = n.ch === low ? 'L' : 'R';
      n.handMethod = 'channel';
    }
    return 'channel';
  }
  // Otherwise like the live view: split a wide grip at the largest gap; between such
  // moments keep the last split point.
  let split = DEFAULT_SPLIT;
  const active: PlayedNote[] = [];
  for (const n of notes) {
    for (let i = active.length - 1; i >= 0; i--) if (active[i].soundingOff <= n.on) active.splice(i, 1);
    active.push(n);
    const parts = splitHands(active.map((a) => ({ midi: a.midi })));
    if (parts && parts.method === 'gap') {
      split = (parts.left[parts.left.length - 1] + parts.right[0]) / 2;
      n.hand = parts.left.includes(n.midi) ? 'L' : 'R';
      n.handMethod = 'gap';
    } else {
      n.hand = n.midi < split ? 'L' : 'R';
      n.handMethod = 'split-point';
    }
  }
  return 'estimate';
}

/** Pitch-class weights by sounding time (capped per note), for the key estimate. */
function keyWeights(notes: readonly PlayedNote[], from = -Infinity, to = Infinity): number[] {
  const w = Array(12).fill(0);
  for (const n of notes) {
    if (n.on < from || n.on >= to) continue;
    w[n.midi % 12] += Math.min(2000, Math.max(100, n.off - n.on)) / 1000;
  }
  return w;
}

function estimateKeys(notes: readonly PlayedNote[], given: Key | null, durationMs: number): KeyInfo {
  const ranked = rankKeys(keyWeights(notes)) ?? [];
  const confidence = ranked.length > 1 ? Math.max(0, Math.min(1, (ranked[0].r - ranked[1].r) * 4)) : 0;
  const used = given ?? (ranked.length && confidence > 0.2 ? ranked[0].key : null);
  // Sections of about a minute (at least 4) to spot key changes.
  const sections: { from: number; to: number; key: Key; confidence: number }[] = [];
  if (durationMs >= 120000 && ranked.length) {
    const count = Math.min(12, Math.max(4, Math.round(durationMs / 60000)));
    const size = durationMs / count;
    for (let i = 0; i < count; i++) {
      const r = rankKeys(keyWeights(notes, i * size, (i + 1) * size));
      if (!r) continue;
      const c = Math.max(0, Math.min(1, (r[0].r - r[1].r) * 4));
      if (c > 0.25 && germanKeyName(r[0].key) !== germanKeyName(ranked[0].key)) sections.push({ from: i * size, to: (i + 1) * size, key: r[0].key, confidence: c });
    }
  }
  return { given, ranked: ranked.slice(0, 3), confidence, used, sections };
}

/**
 * The chord of a moment: all sounding notes; if they form no chord, the
 * accompaniment without the top note (melody over a chord); then the left hand alone.
 */
function readChord(midis: number[], active: readonly PlayedNote[], key: Key | null): { reading: ChordReading; midis: number[] } | null {
  const tryRead = (ms: number[]) => {
    const reading = new Set(ms.map((m) => m % 12)).size >= 3 ? identifyChord(ms, 'international', key)[0] : undefined;
    return reading ? { reading, midis: ms } : null;
  };
  const left = [...new Set(active.filter((a) => a.hand === 'L').map((a) => a.midi))].sort((a, b) => a - b);
  return (
    tryRead(midis) ??
    (midis.length >= 4 ? tryRead(midis.slice(0, -1)) : null) ??
    (left.length >= 3 && left.length < midis.length ? tryRead(left) : null)
  );
}

function chordSpans(notes: readonly PlayedNote[], key: Key | null): ChordSpan[] {
  // Change points: every start and (sounding) end.
  const changes = [...new Set(notes.flatMap((n) => [n.on, n.soundingOff]))].sort((a, b) => a - b);
  const byStart = [...notes].sort((a, b) => a.on - b.on);
  const active: PlayedNote[] = [];
  let next = 0;
  interface State { t: number; end: number; midis: number[]; reading: ChordReading | null }
  const states: State[] = [];
  const cache = new Map<string, { reading: ChordReading; midis: number[] } | null>();
  for (let i = 0; i < changes.length - 1; i++) {
    const t = changes[i];
    while (next < byStart.length && byStart[next].on <= t) active.push(byStart[next++]);
    for (let j = active.length - 1; j >= 0; j--) if (active[j].soundingOff <= t) active.splice(j, 1);
    const midis = [...new Set(active.map((a) => a.midi))].sort((a, b) => a - b);
    const cacheKey = midis.join(',');
    let found = cache.get(cacheKey);
    if (found === undefined) {
      found = readChord(midis, active, key);
      cache.set(cacheKey, found);
    }
    states.push({ t, end: changes[i + 1], midis: found?.midis ?? midis, reading: found?.reading ?? null });
  }
  // 1. Runs of consecutive moments with the same chord (a melody note on top of a
  //    held chord changes the moment, not the chord).
  const runs: { symbol: string; start: number; end: number; best: State }[] = [];
  for (const s of states) {
    const symbol = s.reading?.symbol ?? '';
    const last = runs[runs.length - 1];
    if (last && last.symbol === symbol && last.end === s.t) {
      last.end = s.end;
      if (s.end - s.t > last.best.end - last.best.t) last.best = s;
    } else runs.push({ symbol, start: s.t, end: s.end, best: s });
  }
  // 2. Long enough runs only; the same chord struck again shortly after counts once.
  const spans: typeof runs = [];
  for (const run of runs) {
    if (!run.symbol || run.end - run.start < MIN_CHORD_MS) continue;
    const last = spans[spans.length - 1];
    if (last && last.symbol === run.symbol && run.start - last.end < MERGE_GAP_MS) {
      last.end = run.end;
      if (run.best.end - run.best.t > last.best.end - last.best.t) last.best = run.best;
    } else spans.push({ ...run });
  }
  return spans.map((sp) => {
    const reading = sp.best.reading!;
    const func = key ? functionInKey(reading, key) : null;
    const degree = func && func !== 'leiterfremd' ? func.split(' · ')[0] : null;
    return { symbol: sp.symbol, start: sp.start, end: sp.end, notes: sp.best.midis, reading, voicing: voicingText(sp.best.midis, reading), degree, func };
  });
}

/** Everything derived from the raw events: notes, hands, pedal, key, chords. */
export function analyzeRecording(rec: Recording): RecordingAnalysis {
  const pedal = pedalSpans(rec.events, rec.durationMs);
  const paired = pairNotes(rec.events, rec.durationMs);
  const nextOn = new Map<number, number>();
  const notes: PlayedNote[] = new Array(paired.length);
  for (let i = paired.length - 1; i >= 0; i--) {
    const n = paired[i];
    notes[i] = { ...n, soundingOff: soundingEnd(n.off, pedal, nextOn.get(n.midi) ?? Infinity), hand: 'R', handMethod: 'split-point' };
    nextOn.set(n.midi, n.on);
  }
  const handSource = assignHands(notes);
  const key = estimateKeys(notes, rec.meta.key ? parseKeyId(rec.meta.key) : null, rec.durationMs);
  return { notes, pedal, chords: chordSpans(notes, key.used), key, handSource };
}
