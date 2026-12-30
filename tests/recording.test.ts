import 'fake-indexeddb/auto';
import { unzipSync, strFromU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import type { NoteEvent } from '../src/input/types';
import { buildExport } from '../src/recording/exportData';
import { countProgressions, densityStats, estimateTempo, pedalStats, velocityStats } from '../src/recording/metrics';
import { PPQ, readMidi, writeMidi } from '../src/recording/midiFile';
import { Recorder, restoreRecording } from '../src/recording/recorder';
import { RecordingStore } from '../src/recording/store';
import { analyzeRecording, beatPosition, MIN_CHORD_MS, pairNotes, type ChordSpan } from '../src/recording/timeline';
import { emptyMeta, RECORDING_FORMAT_VERSION, type RecEvent, type Recording } from '../src/recording/types';
import { crc32 } from '../src/recording/zip';

const on = (midi: number, time: number, velocity = 80, channel?: number, source: NoteEvent['source'] = 'midi'): NoteEvent => ({ type: 'on', midi, velocity, time, source, channel });
const off = (midi: number, time: number, channel?: number, source: NoteEvent['source'] = 'midi'): NoteEvent => ({ type: 'off', midi, velocity: 0, time, source, channel });

function makeRecording(events: RecEvent[], durationMs: number, extra: Partial<Recording> = {}): Recording {
  return {
    formatVersion: RECORDING_FORMAT_VERSION,
    id: 'test',
    createdAt: '2026-12-30T14:05:00.000Z',
    durationMs,
    meta: emptyMeta(),
    events: [...events].sort((a, b) => a.t - b.t),
    markers: [],
    metronome: [],
    devices: ['Nord Stage 4'],
    ...extra,
  };
}

/** Block chords: each chord held for `len` ms, one after the other. */
function chordEvents(chords: number[][], len: number, start = 0, ch = 0): RecEvent[] {
  return chords.flatMap((notes, i) =>
    notes.flatMap((note) => [
      { t: start + i * len, type: 'on' as const, note, vel: 70 + (note % 20), ch, src: 'midi' as const },
      { t: start + (i + 1) * len - 20, type: 'off' as const, note, ch, src: 'midi' as const },
    ]),
  );
}

const C = [48, 64, 67, 72];
const Am = [45, 64, 69, 72];
const Dm7 = [50, 65, 69, 72];
const G7 = [43, 65, 67, 71];

describe('Recorder', () => {
  it('records notes, velocity, channels and controllers relative to the start', () => {
    let now = 1000;
    const r = new Recorder(() => now, () => new Date('2026-12-30T12:00:00Z'));
    r.start({ startOnFirstNote: false, autoStopMs: 0 }, emptyMeta(), ['Nord']);
    r.note(on(60, 1100.123, 90, 1));
    r.control({ type: 'cc', controller: 64, value: 127, channel: 0, time: 1200 });
    r.control({ type: 'cc', controller: 1, value: 40, channel: 0, time: 1250 });
    r.control({ type: 'pitchbend', value: -100, channel: 0, time: 1260 });
    r.note(off(60, 1500, 1));
    now = 2000;
    const m = r.marker('hier unsicher');
    expect(m?.t).toBe(1000);
    const rec = r.stop(2400)!;
    expect(rec.durationMs).toBe(1400);
    expect(rec.events).toEqual([
      { t: 100.12, type: 'on', note: 60, vel: 90, ch: 1, src: 'midi' },
      { t: 200, type: 'cc', cc: 64, value: 127, ch: 0 },
      { t: 250, type: 'cc', cc: 1, value: 40, ch: 0 },
      { t: 260, type: 'pitchbend', value: -100, ch: 0 },
      { t: 500, type: 'off', note: 60, ch: 1, src: 'midi' },
      { t: 1400, type: 'cc', cc: 64, value: 0, ch: 0 }, // held pedal released at the end
    ]);
    expect(rec.markers).toEqual([{ id: 'm1', t: 1000, note: 'hier unsicher' }]);
    expect(rec.devices).toEqual(['Nord']);
  });

  it('starts with the first note and keeps controller state from before', () => {
    const r = new Recorder(() => 0);
    r.start({ startOnFirstNote: true, autoStopMs: 0 }, emptyMeta());
    expect(r.getState()).toBe('armed');
    r.control({ type: 'cc', controller: 64, value: 100, channel: 0, time: 300 });
    r.note(off(55, 400)); // released key before start: ignored
    r.note(on(60, 5000));
    expect(r.getState()).toBe('recording');
    r.note(off(60, 5600));
    const rec = r.stop(6000)!;
    expect(rec.events[0]).toEqual({ t: 0, type: 'cc', cc: 64, value: 100, ch: 0 });
    expect(rec.events[1]).toMatchObject({ t: 0, type: 'on', note: 60 });
    expect(rec.durationMs).toBe(1000);
  });

  it('closes held notes at the end and detects silence for auto-stop', () => {
    let now = 0;
    const r = new Recorder(() => now);
    r.start({ startOnFirstNote: false, autoStopMs: 5000 }, emptyMeta());
    r.note(on(60, 100));
    now = 7000;
    expect(r.silenceExceeded()).toBe(false); // a key is still held
    r.note(off(60, 7000));
    now = 11000;
    expect(r.silenceExceeded()).toBe(false);
    now = 12100;
    expect(r.silenceExceeded()).toBe(true);
    const rec = r.stop(now, true)!;
    expect(rec.durationMs).toBe(8000); // one second after the last activity
  });

  it('returns nothing when no note was played', () => {
    const r = new Recorder(() => 0);
    r.start({ startOnFirstNote: false, autoStopMs: 0 }, emptyMeta());
    r.control({ type: 'cc', controller: 64, value: 127, channel: 0, time: 10 });
    expect(r.stop(100)).toBeNull();
  });

  it('records metronome segments with beat zero', () => {
    let now = 1000;
    const r = new Recorder(() => now);
    r.start({ startOnFirstNote: false, autoStopMs: 0 }, emptyMeta());
    r.metronome({ bpm: 120, beatsPerBar: 3, beatZeroAbs: 1500 }, 1400);
    r.note(on(60, 2000));
    r.note(off(60, 2200));
    now = 4000;
    const rec = r.stop()!;
    expect(rec.metronome).toEqual([{ from: 400, to: null, bpm: 120, beatsPerBar: 3, beatZero: 500 }]);
    expect(beatPosition(1000, rec.metronome)).toEqual({ beat: 1, bar: 1, beatInBar: 2 });
    expect(beatPosition(2000, rec.metronome)).toEqual({ beat: 3, bar: 2, beatInBar: 1 });
    expect(beatPosition(100, rec.metronome)).toBeNull();
  });

  it('hands out unflushed events once and restores from a draft', () => {
    let now = 0;
    const r = new Recorder(() => now);
    r.start({ startOnFirstNote: false, autoStopMs: 0 }, { ...emptyMeta(), title: 'Test' });
    r.note(on(60, 10));
    r.note(on(64, 20));
    const first = r.takeUnflushed();
    r.note(off(60, 300));
    const second = r.takeUnflushed();
    expect(first.length + second.length).toBe(3);
    expect(r.takeUnflushed()).toEqual([]);
    r.marker('neuer Teil', 250);
    now = 400;
    const draft = r.draft()!;
    const restored = restoreRecording(draft, [...first, ...second])!;
    expect(restored.recovered).toBe(true);
    expect(restored.meta.title).toBe('Test');
    expect(restored.durationMs).toBe(400);
    expect(restored.events.filter((e) => e.type === 'off').map((e) => (e as { note: number }).note).sort()).toEqual([60, 64]);
    expect(restored.markers[0].note).toBe('neuer Teil');
  });
});

describe('MIDI export', () => {
  const rec = makeRecording(
    [
      { t: 0, type: 'cc', cc: 64, value: 127, ch: 0 },
      { t: 12.5, type: 'on', note: 60, vel: 64, ch: 0, src: 'midi' },
      { t: 13, type: 'on', note: 48, vel: 50, ch: 1, src: 'midi' },
      { t: 500.25, type: 'off', note: 60, ch: 0, src: 'midi' },
      { t: 500.25, type: 'on', note: 60, vel: 100, ch: 0, src: 'midi' },
      { t: 750, type: 'pitchbend', value: 2000, ch: 0 },
      { t: 1000, type: 'off', note: 60, ch: 0, src: 'midi' },
      { t: 1200, type: 'off', note: 48, ch: 1, src: 'midi' },
      { t: 1300, type: 'cc', cc: 64, value: 0, ch: 0 },
    ],
    1500,
    { markers: [{ id: 'm1', t: 800, note: 'hier unsicher' }], meta: { ...emptyMeta(), title: 'Ballade' } },
  );

  it('writes a file that reads back with the same events and timing', () => {
    const parsed = readMidi(writeMidi(rec, { 0: 'Rechte Hand', 1: 'Linke Hand' }));
    expect(parsed.format).toBe(1);
    expect(parsed.ppq).toBe(PPQ);
    expect(parsed.trackNames).toEqual(['Ballade', 'Rechte Hand', 'Linke Hand']);
    const notes = parsed.events.filter((e) => e.kind === 'on' || e.kind === 'off');
    const expected = rec.events.filter((e) => e.type === 'on' || e.type === 'off');
    expect(notes).toHaveLength(expected.length);
    for (const e of expected) {
      const match = notes.find((n) => n.kind === e.type && n.data1 === (e as { note: number }).note && n.channel === e.ch && Math.abs(n.ms - e.t) < 0.6);
      expect(match, `${e.type} ${e.t}`).toBeTruthy();
      if (e.type === 'on') expect(match!.data2).toBe(e.vel);
    }
    // At the same time the repeated note is first released, then struck again.
    const at500 = notes.filter((n) => Math.abs(n.ms - 500.25) < 0.6).map((n) => n.kind);
    expect(at500).toEqual(['off', 'on']);
    const ccs = parsed.events.filter((e) => e.kind === 'cc');
    expect(ccs.map((c) => [c.data1, c.data2])).toEqual([[64, 127], [64, 0]]);
    const bend = parsed.events.find((e) => e.kind === 'pitchbend')!;
    expect(((bend.data2! << 7) | bend.data1!) - 8192).toBe(2000);
    const marker = parsed.events.find((e) => e.kind === 'meta' && e.metaType === 0x06)!;
    expect(marker.text).toBe('hier unsicher');
    expect(marker.ms).toBeCloseTo(800, 0);
  });

  it('aligns metronome beats to quarter notes and stores tempo and meter', () => {
    const withMetronome = { ...rec, metronome: [{ from: 0, to: null, bpm: 100, beatsPerBar: 3, beatZero: 250 }] };
    const parsed = readMidi(writeMidi(withMetronome));
    const tempo = parsed.events.find((e) => e.metaType === 0x51)!;
    expect(Number(tempo.text)).toBe(600000);
    const meter = parsed.events.find((e) => e.metaType === 0x58);
    expect(meter).toBeTruthy();
    // Beat 0 of the metronome (250 ms) lies on a whole quarter: tick multiple of PPQ.
    const first = parsed.events.find((e) => e.kind === 'on')!;
    const beatTicks = first.tick - Math.round(((12.5 - 250) / 600) * PPQ);
    expect(beatTicks % PPQ).toBe(0);
  });
});

describe('analysis', () => {
  it('pairs notes, extends them with the pedal and finds chords', () => {
    const events: RecEvent[] = [
      ...chordEvents([C, Am, Dm7, G7, C], 1000),
      { t: 4000, type: 'cc', cc: 64, value: 127, ch: 0 },
      { t: 4990, type: 'cc', cc: 64, value: 0, ch: 0 },
    ];
    const rec = makeRecording(events, 5500);
    const a = analyzeRecording(rec);
    expect(a.notes).toHaveLength(20);
    expect(a.chords.map((c) => c.symbol)).toEqual(['C', 'Am', 'Dm7', 'G7', 'C']);
    const lastC = a.notes.filter((n) => n.on === 4000);
    expect(lastC.every((n) => n.soundingOff === 4990)).toBe(true);
    expect(a.key.ranked[0]).toBeTruthy();
    expect(a.chords[3].degree).toBe('V7');
    expect(a.chords[0].voicing[0]).toContain('Grundton im Bass');
  });

  it('ignores passing moments shorter than the minimum chord length', () => {
    const events: RecEvent[] = [
      ...chordEvents([C], 1000),
      ...chordEvents([[50, 65, 69]], MIN_CHORD_MS - 100, 1000),
      ...chordEvents([C], 1000, 1200),
    ];
    const a = analyzeRecording(makeRecording(events, 2300));
    expect(a.chords.map((c) => c.symbol)).toEqual(['C']); // C … C within 1 s merges
  });

  it('assigns hands by MIDI channel of a split keyboard', () => {
    const events: RecEvent[] = [...chordEvents([[60, 64]], 500, 0, 0), ...chordEvents([[50]], 500, 0, 1)];
    const a = analyzeRecording(makeRecording(events, 600));
    expect(a.handSource).toBe('channel');
    expect(a.notes.find((n) => n.midi === 50)?.hand).toBe('L'); // channel 1 plays lower on average
  });

  it('estimates hands from the gap in wide grips', () => {
    const a = analyzeRecording(makeRecording(chordEvents([[36, 43, 64, 67, 72]], 800), 900));
    expect(a.handSource).toBe('estimate');
    expect(a.notes.filter((n) => n.hand === 'L').map((n) => n.midi)).toEqual([36, 43]);
  });

  it('counts chord progressions (repetitions collapsed)', () => {
    const span = (symbol: string, degree: string | null = null) => ({ symbol, degree }) as ChordSpan;
    const seq = ['C', 'Am', 'Dm7', 'G7', 'C', 'C', 'Am', 'Dm7', 'G7', 'C', 'F'].map((s) => span(s));
    const two = countProgressions(seq, 2);
    expect(two[0]).toMatchObject({ symbols: ['C', 'Am'], count: 2 });
    expect(two.find((p) => p.symbols.join() === 'G7,C')?.count).toBe(2);
    expect(two.some((p) => p.symbols.join() === 'C,C')).toBe(false);
    const four = countProgressions(seq, 4);
    expect(four.map((p) => p.symbols.join(' '))).toContain('C Am Dm7 G7');
    expect(countProgressions(seq, 4).every((p) => p.count >= 2)).toBe(true);
  });

  it('computes velocity, pedal and density statistics', () => {
    const notes = pairNotes(
      [
        { t: 0, type: 'on', note: 60, vel: 30, ch: 0, src: 'midi' },
        { t: 100, type: 'off', note: 60, ch: 0, src: 'midi' },
        { t: 5000, type: 'on', note: 62, vel: 90, ch: 0, src: 'midi' },
        { t: 5100, type: 'off', note: 62, ch: 0, src: 'midi' },
        { t: 15000, type: 'on', note: 64, vel: 120, ch: 0, src: 'midi' },
        { t: 15100, type: 'off', note: 64, ch: 0, src: 'midi' },
        { t: 16000, type: 'on', note: 65, vel: 100, ch: 0, src: 'computer' },
        { t: 16100, type: 'off', note: 65, ch: 0, src: 'computer' },
      ],
      20000,
    ).map((n) => ({ ...n, soundingOff: n.off, hand: 'R' as const, handMethod: 'split-point' as const }));
    const v = velocityStats(notes)!;
    expect([v.min, v.max, v.median]).toEqual([30, 120, 90]); // computer keyboard excluded
    expect(v.levels.find((l) => l.label === 'pp')!.share).toBeCloseTo(1 / 3);
    const p = pedalStats([{ down: 4000, up: 6000 }], notes, 20000);
    expect(p).toMatchObject({ presses: 1, downShare: 0.1, meanHoldMs: 2000, notesWithPedal: 0.25 });
    const d = densityStats(notes, 20000);
    expect(d.windowMs).toBe(10000);
    expect(d.perMinute).toEqual([12, 12]);
  });

  it('estimates a steady tempo without metronome', () => {
    const events: RecEvent[] = [];
    for (let i = 0; i < 100; i++) {
      const t = i * 600 + (i % 3) * 7; // 100 bpm, slightly uneven
      events.push({ t, type: 'on', note: 60 + (i % 5), vel: 80, ch: 0, src: 'midi' }, { t: t + 300, type: 'off', note: 60 + (i % 5), ch: 0, src: 'midi' });
    }
    const rec = makeRecording(events, 60500);
    const tempo = estimateTempo(analyzeRecording(rec).notes, rec.durationMs);
    expect(tempo.kind).toBe('estimate');
    if (tempo.kind === 'estimate') {
      expect(tempo.bpm).toBeGreaterThan(97);
      expect(tempo.bpm).toBeLessThan(103);
      expect(tempo.variation).toBeLessThan(0.03);
    }
  });

  it('measures timing against the metronome', () => {
    const events: RecEvent[] = [];
    for (let i = 0; i < 16; i++) {
      const t = 1000 + i * 500 - 15; // always 15 ms early at 120 bpm
      events.push({ t, type: 'on', note: 60, vel: 80, ch: 0, src: 'midi' }, { t: t + 200, type: 'off', note: 60, ch: 0, src: 'midi' });
    }
    const rec = makeRecording(events, 10000, { metronome: [{ from: 0, to: null, bpm: 120, beatsPerBar: 4, beatZero: 1000 }] });
    const { metrics } = buildExport(rec);
    expect(metrics.tempo).toMatchObject({ kind: 'metronome', bpm: 120, meanOffsetMs: -15, meanAbsMs: 15, within30: 1 });
  });
});

describe('export', () => {
  const events = chordEvents([Dm7, G7, C, Am, Dm7, G7, C, C], 1500);
  const rec = makeRecording(events, 12500, {
    meta: { title: 'Abendlied', kind: 'chords-vocals', piece: 'Der Mond ist aufgegangen', key: 'C-major', activity: 'habe dazu gesungen', questions: 'Wirkt meine linke Hand eintönig?' },
    markers: [{ id: 'm1', t: 4500, note: 'neuer Teil' }],
  });
  const bundle = buildExport(rec);

  it('JSON contains version, context, events with names and hands, chords and markers', () => {
    const json = JSON.parse(bundle.json());
    expect(json.format).toBe('prima-vista-recording');
    expect(json.formatVersion).toBe(1);
    expect(json.context).toMatchObject({ kindLabel: 'Akkorde mit Gesang', key: 'C-Dur', questions: 'Wirkt meine linke Hand eintönig?' });
    const firstOn = json.events.find((e: { type: string }) => e.type === 'on');
    expect(firstOn).toMatchObject({ tMs: 0, type: 'on', note: 50, name: 'D3', channel: 1, source: 'midi' });
    expect(['L', 'R']).toContain(firstOn.hand);
    expect(json.chords.map((c: { symbol: string }) => c.symbol).slice(0, 3)).toEqual(['Dm7', 'G7', 'C']);
    expect(json.chords[0]).toMatchObject({ degree: 'ii7', startMs: 0 });
    expect(json.markers[0]).toMatchObject({ tMs: 4500, note: 'neuer Teil' });
    expect(json.fieldGuide.events).toBeTruthy();
  });

  it('Markdown explains itself and lists context, figures, chords and progressions', () => {
    const md = bundle.markdown();
    expect(md.startsWith('# Klavier-Aufnahme: Abendlied')).toBe(true);
    expect(md).toContain('**Für die KI:**');
    expect(md).toContain('kein Audio');
    expect(md).toContain('> Wirkt meine linke Hand eintönig?');
    expect(md).toContain('habe dazu gesungen');
    expect(md).toMatch(/\*\*Noten:\*\* 32/);
    expect(md).toContain('Dm7 → G7 → C (ii7 → V7 → I) – 2×');
    expect(md).toContain('0:04 – „neuer Teil“');
    expect(md).toContain('| Akkord | Stufe | Anzahl |');
  });

  it('ZIP holds all three files intact', () => {
    const files = unzipSync(bundle.zip());
    const names = Object.keys(files).sort();
    expect(names).toEqual([`${bundle.baseName}.json`, `${bundle.baseName}.md`, `${bundle.baseName}.mid`].sort());
    expect(strFromU8(files[`${bundle.baseName}.md`])).toBe(bundle.markdown());
    expect(readMidi(files[`${bundle.baseName}.mid`]).format).toBe(1);
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });
});

describe('long recordings', () => {
  it('handle 30 minutes of dense playing quickly', () => {
    const r = new Recorder(() => 0);
    r.start({ startOnFirstNote: false, autoStopMs: 0 }, emptyMeta());
    const progression = [C, Am, Dm7, G7];
    let t = 0;
    // 30 minutes: a chord every 750 ms (left + right hand) plus a melody note every 250 ms.
    while (t < 30 * 60 * 1000) {
      const chord = progression[Math.floor(t / 3000) % 4];
      for (const n of chord) r.note(on(n, t, 60 + (n % 30)));
      for (let k = 0; k < 3; k++) {
        const mel = 76 + ((t / 250 + k) % 7);
        r.note(on(mel, t + k * 250, 90));
        r.note(off(mel, t + k * 250 + 200));
      }
      for (const n of chord) r.note(off(n, t + 700));
      if (t % 10000 === 0) r.control({ type: 'cc', controller: 64, value: t % 20000 ? 0 : 127, channel: 0, time: t + 10 });
      t += 750;
    }
    const rec = r.stop(t + 500)!;
    expect(rec.events.length).toBeGreaterThan(30000);
    const start = performance.now();
    const bundle = buildExport(rec);
    const md = bundle.markdown();
    const json = bundle.json();
    const midi = bundle.midi();
    const elapsed = performance.now() - start;
    expect(elapsed).toBeLessThan(15000);
    expect(md.length).toBeLessThan(20000); // stays compact
    expect(JSON.parse(json).events).toHaveLength(rec.events.length);
    expect(readMidi(midi).events.filter((e) => e.kind === 'on')).toHaveLength(rec.events.filter((e) => e.type === 'on').length);
    expect(bundle.analysis.chords.length).toBeGreaterThan(300);
    expect(bundle.metrics.progressions[2][0]).toMatchObject({ symbols: ['Dm7', 'G7'], degrees: ['ii7', 'V7'] });
    expect(elapsed).toBeLessThan(5000);
  }, 60000);
});

describe('RecordingStore (IndexedDB)', () => {
  it('saves, lists, updates and deletes recordings', async () => {
    const store = new RecordingStore();
    const rec = makeRecording(chordEvents([C], 1000), 1200, { id: 'a' });
    await store.save(rec);
    await store.save({ ...rec, id: 'b', createdAt: '2026-12-31T10:00:00.000Z' });
    expect((await store.list()).map((s) => s.id)).toEqual(['b', 'a']);
    expect((await store.list())[1]).toMatchObject({ noteCount: 4, durationMs: 1200 });
    await store.updateMeta('a', { ...emptyMeta(), title: 'Neu' });
    expect((await store.get('a'))?.meta.title).toBe('Neu');
    expect((await store.list()).find((s) => s.id === 'a')?.title).toBe('Neu');
    await store.delete('a');
    expect(await store.get('a')).toBeNull();
    expect((await store.list()).map((s) => s.id)).toEqual(['b']);
  });

  it('restores a recording interrupted by a reload from its checkpoints', async () => {
    const store = new RecordingStore();
    let now = 0;
    const r = new Recorder(() => now);
    const id = r.start({ startOnFirstNote: false, autoStopMs: 0 }, { ...emptyMeta(), title: 'Unterbrochen' });
    r.note(on(60, 100));
    r.note(on(64, 150));
    now = 1000;
    await store.checkpoint(r.draft()!, 0, r.takeUnflushed());
    r.note(off(60, 1200));
    r.marker('kurz vor dem Absturz', 1300);
    now = 2000;
    await store.checkpoint(r.draft()!, 1, r.takeUnflushed());
    // Page reload: the recorder is gone, only the database remains.
    const restored = await store.recover();
    expect(restored).toHaveLength(1);
    const rec = (await store.get(id))!;
    expect(rec.recovered).toBe(true);
    expect(rec.meta.title).toBe('Unterbrochen');
    expect(rec.durationMs).toBe(2000);
    expect(rec.events.filter((e) => e.type === 'on')).toHaveLength(2);
    expect(rec.events.filter((e) => e.type === 'off')).toHaveLength(2);
    expect(rec.markers[0].note).toBe('kurz vor dem Absturz');
    expect(await store.recover()).toEqual([]); // drafts are gone
  });
});

describe('recording settings', () => {
  it('are validated and fall back to defaults', async () => {
    const { sanitizeRecordingSettings, defaultRecordingSettings } = await import('../src/recording/recordingSettings');
    expect(sanitizeRecordingSettings(null)).toEqual(defaultRecordingSettings());
    expect(sanitizeRecordingSettings({ bpm: 999, autoStopSeconds: 1, beatsPerBar: 3, output: 'Nord Stage 4' })).toMatchObject({
      bpm: 260,
      autoStopSeconds: 3,
      beatsPerBar: 3,
      output: 'Nord Stage 4',
    });
  });
});
