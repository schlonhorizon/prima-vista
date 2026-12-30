import { describe, expect, it } from 'vitest';
import { parsePitchId, pitchId, toMidi } from '../src/core/pitch';
import { analyze, estimateKey, functionInKey, keyForChroma, splitHands } from '../src/explore/analysis';
import { identifyChord, intervalNameForSemitones } from '../src/theory/chordIdentify';
import { germanKeyName, parseKeyId } from '../src/theory/key';

const m = (ids: string) => ids.split(' ').map((id) => toMidi(parsePitchId(id)!));
const names = (ids: string, key: string | null = null) => identifyChord(m(ids), 'international', key ? parseKeyId(key) : null).map((r) => r.symbol);

describe('identifyChord', () => {
  it('recognises chords in any inversion and names slash chords', () => {
    expect(names('C4 E4 G4')[0]).toBe('C');
    expect(names('E3 G3 C4')[0]).toBe('C/E');
    expect(names('B3 D4 F4 G4')[0]).toBe('G7/B');
    expect(names('F3 A3 E4 G4')[0]).toBe('Fmaj9');
    expect(names('D3 F3 A3 C4')[0]).toBe('Dm7');
  });

  it('prefers the reading with the root in the bass and lists alternatives', () => {
    expect(names('C3 E3 G3 A3').slice(0, 2)).toEqual(['C6', 'Am7/C']);
    expect(names('A2 C3 E3 G3')[0]).toBe('Am7');
    expect(names('B3 D4 F4 A4')[0]).toBe('Bm7♭5');
  });

  it('spells roots with the key when known', () => {
    expect(names('C#4 F4 G#4')[0]).toBe('D♭');
    expect(names('C#4 F4 G#4', 'C#-major')[0]).toBe('C♯');
    expect(identifyChord(m('Bb3 D4 F4'), 'german')[0].symbol).toBe('B');
    expect(identifyChord(m('B3 D#4 F#4'), 'german')[0].symbol).toBe('H');
  });

  it('needs three different pitch classes', () => {
    expect(names('C4 G4')).toEqual([]);
    expect(intervalNameForSemitones(16)).toBe('Oktave + große Terz');
    expect(intervalNameForSemitones(7)).toBe('reine Quinte');
  });
});

describe('analyze', () => {
  it('describes voicing, span and degrees', () => {
    const a = analyze(m('E3 C4 G4 E5').map((midi) => ({ midi })), 'international', null);
    expect(a.summary).toBe('C/E');
    expect(a.readings[0].degrees).toEqual(['3', '1', '5', '3']);
    expect(a.voicing).toContain('Terz im Bass');
    expect(a.voicing).toContain('weite Lage');
    expect(a.voicing.some((v) => v.startsWith('verdoppelt'))).toBe(true);
    expect(a.span).toContain('zwei Hände nötig');
  });

  it('spells chord tones from the root', () => {
    const a = analyze(m('C#4 F4 G#4').map((midi) => ({ midi })), 'international', parseKeyId('C#-major'));
    expect(a.notes.map(pitchId)).toEqual(['C#4', 'E#4', 'G#4']);
  });

  it('names intervals and single notes', () => {
    expect(analyze(m('C4 E4').map((midi) => ({ midi })), 'international', null).interval).toBe('große Terz');
    expect(analyze(m('C3 G3').map((midi) => ({ midi })), 'international', null).summary).toBe('C5 (Quinte)');
  });

  it('suggests scales that contain the chord', () => {
    const a = analyze(m('D3 F3 A3 C4').map((midi) => ({ midi })), 'international', null);
    expect(a.scales).toContain('Dorisch');
    expect(a.scales).toContain('Natürliches Moll');
  });

  it('analyses both hands separately', () => {
    const a = analyze(m('C2 C3 E4 G4 B4 D5').map((midi) => ({ midi })), 'international', null);
    expect(a.summary).toBe('Cmaj9');
    expect(a.hands?.left.summary).toBe('C in Oktaven');
    expect(a.hands?.right.summary).toBe('Em7');
  });
});

describe('splitHands', () => {
  it('uses MIDI channels of a split keyboard', () => {
    const notes = [{ midi: 60, channel: 1 }, { midi: 64, channel: 0 }, { midi: 67, channel: 0 }];
    expect(splitHands(notes)).toEqual({ left: [60], right: [64, 67], method: 'channel' });
  });

  it('splits at the largest gap only when one hand cannot reach', () => {
    expect(splitHands(m('C4 E4 G4 C5').map((midi) => ({ midi })))).toBeNull();
    expect(splitHands(m('C2 G2 E4 G4').map((midi) => ({ midi })))).toMatchObject({ left: m('C2 G2'), right: m('E4 G4'), method: 'gap' });
  });
});

describe('key and function', () => {
  it('estimates the key from played pitch classes', () => {
    const w = Array(12).fill(0);
    for (const pc of [7, 9, 11, 0, 2, 4, 6, 7, 2, 7, 11]) w[pc] += 1; // G major melody
    expect(germanKeyName(estimateKey(w)!.key)).toBe('G-Dur');
    expect(estimateKey(Array(12).fill(0))).toBeNull();
    expect(germanKeyName(keyForChroma(6, 'major'))).toBe('Fis-Dur');
    expect(germanKeyName(keyForChroma(1, 'major'))).toBe('Des-Dur');
  });

  it('names function and secondary dominants', () => {
    const key = parseKeyId('C-major')!;
    const fn = (ids: string) => functionInKey(identifyChord(m(ids), 'international', key)[0], key);
    expect(fn('G3 B3 D4 F4')).toBe('V7 · D⁷');
    expect(fn('A3 C4 E4')).toBe('vi · Tp');
    expect(fn('A3 C#4 E4 G4')).toBe('V7/ii · Zwischendominante');
    expect(fn('Eb3 G3 Bb3')).toBe('leiterfremd');
    expect(fn('D3 F3 A3 C4 E4')).toBe('ii7 · Sp');
    expect(fn('C3 E3 G3 B3 D4')).toBe('Imaj7 · T');
    expect(fn('C3 E3 G3 A3')).toBe('I · T');
    expect(fn('G3 C4 D4 F4')).toBe('V7sus · leitereigen');
  });
});
