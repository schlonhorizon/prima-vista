import type { RecEvent, Recording } from './types';

/** Ticks per quarter note: 960 → about 0.5 ms at 120 bpm. */
export const PPQ = 960;
const DEFAULT_BPM = 120;

/** Track layout and time grid of the exported file. */
export interface MidiLayout {
  readonly bpm: number;
  readonly beatsPerBar: number | null;
  /** Clock time (ms, relative to the recording) of tick 0; ≤ 0 so beats land on whole quarters. */
  readonly originMs: number;
}

export function midiLayout(rec: Recording): MidiLayout {
  const seg = rec.metronome[0];
  if (!seg) return { bpm: DEFAULT_BPM, beatsPerBar: null, originMs: 0 };
  const beatMs = 60000 / seg.bpm;
  // Shift so that metronome beats fall on quarter notes in a DAW (Logic shows bars correctly).
  const originMs = seg.beatZero - Math.ceil(seg.beatZero / beatMs - 1e-9) * beatMs;
  return { bpm: seg.bpm, beatsPerBar: seg.beatsPerBar, originMs };
}

function vlq(value: number): number[] {
  let v = Math.max(0, Math.round(value));
  const bytes = [v & 0x7f];
  while ((v >>= 7)) bytes.unshift((v & 0x7f) | 0x80);
  return bytes;
}

const text = (s: string) => [...new TextEncoder().encode(s)];

function chunk(type: string, data: number[]): number[] {
  const n = data.length;
  return [...text(type), (n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff, ...data];
}

interface TimedBytes {
  tick: number;
  order: number;
  bytes: number[];
}

function track(events: TimedBytes[]): number[] {
  events.sort((a, b) => a.tick - b.tick || a.order - b.order);
  const data: number[] = [];
  let last = 0;
  for (const e of events) {
    data.push(...vlq(e.tick - last), ...e.bytes);
    last = e.tick;
  }
  data.push(0x00, 0xff, 0x2f, 0x00); // end of track
  return chunk('MTrk', data);
}

const meta = (type: number, payload: number[]) => [0xff, type, ...vlq(payload.length), ...payload];

/**
 * Standard MIDI file (format 1): track 1 holds tempo, time signature, title and
 * markers; then one track per MIDI channel (a split keyboard → left and right hand
 * on separate tracks). Without metronome the tempo is 120 bpm, so the timing is
 * exact but bars are meaningless.
 */
export function writeMidi(rec: Recording, trackNames: Record<number, string> = {}): Uint8Array {
  const layout = midiLayout(rec);
  const usPerQuarter = Math.round(60000000 / layout.bpm);
  const tick = (ms: number) => Math.round(((ms - layout.originMs) * PPQ * 1000) / usPerQuarter);

  const conductor: TimedBytes[] = [
    { tick: 0, order: 0, bytes: meta(0x03, text(rec.meta.title || 'Prima Vista')) },
    { tick: 0, order: 1, bytes: meta(0x51, [(usPerQuarter >> 16) & 0xff, (usPerQuarter >> 8) & 0xff, usPerQuarter & 0xff]) },
  ];
  if (layout.beatsPerBar) conductor.push({ tick: 0, order: 2, bytes: meta(0x58, [layout.beatsPerBar, 2, 24, 8]) });
  for (const m of rec.markers) conductor.push({ tick: tick(m.t), order: 3, bytes: meta(0x06, text(m.note || 'Marker')) });

  const byChannel = new Map<number, TimedBytes[]>();
  const add = (ch: number, t: number, order: number, bytes: number[]) => {
    const list = byChannel.get(ch) ?? [];
    list.push({ tick: tick(t), order, bytes });
    byChannel.set(ch, list);
  };
  rec.events.forEach((e: RecEvent, i) => {
    const ch = e.ch & 0x0f;
    switch (e.type) {
      // At equal ticks: offs before ons (a repeated note is not cut), controllers in between.
      case 'off': add(ch, e.t, i, [0x80 | ch, e.note, 64]); break;
      case 'cc': add(ch, e.t, 1e7 + i, [0xb0 | ch, e.cc, e.value]); break;
      case 'program': add(ch, e.t, 1e7 + i, [0xc0 | ch, e.value]); break;
      case 'pitchbend': {
        const v = Math.max(0, Math.min(16383, e.value + 8192));
        add(ch, e.t, 1e7 + i, [0xe0 | ch, v & 0x7f, v >> 7]);
        break;
      }
      case 'on': add(ch, e.t, 2e7 + i, [0x90 | ch, e.note, e.vel]); break;
    }
  });
  const tracks = [...byChannel.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([ch, events]) => track([{ tick: 0, order: -1, bytes: meta(0x03, text(trackNames[ch] ?? `Kanal ${ch + 1}`)) }, ...events]));
  const header = chunk('MThd', [0, 1, 0, tracks.length + 1, (PPQ >> 8) & 0xff, PPQ & 0xff]);
  return new Uint8Array([...header, ...track(conductor), ...tracks.flat()]);
}

// --- reading (used by the tests and for checking exports) ---------------------

export interface ParsedMidiEvent {
  readonly tick: number;
  readonly ms: number;
  readonly track: number;
  readonly kind: 'on' | 'off' | 'cc' | 'program' | 'pitchbend' | 'meta';
  readonly channel?: number;
  readonly data1?: number;
  readonly data2?: number;
  readonly metaType?: number;
  readonly text?: string;
}

export interface ParsedMidi {
  readonly format: number;
  readonly ppq: number;
  readonly trackNames: readonly string[];
  readonly events: readonly ParsedMidiEvent[];
}

export function readMidi(bytes: Uint8Array): ParsedMidi {
  let pos = 0;
  const u32 = () => ((bytes[pos++] << 24) | (bytes[pos++] << 16) | (bytes[pos++] << 8) | bytes[pos++]) >>> 0;
  const u16 = () => (bytes[pos++] << 8) | bytes[pos++];
  const str = (n: number) => new TextDecoder().decode(bytes.slice(pos, (pos += n)));
  const readVlq = () => {
    let v = 0;
    let b: number;
    do {
      b = bytes[pos++];
      v = (v << 7) | (b & 0x7f);
    } while (b & 0x80);
    return v;
  };
  if (str(4) !== 'MThd') throw new Error('Keine MIDI-Datei');
  u32();
  const format = u16();
  const count = u16();
  const ppq = u16();
  const raw: Omit<ParsedMidiEvent, 'ms'>[] = [];
  const trackNames: string[] = [];
  for (let t = 0; t < count; t++) {
    if (str(4) !== 'MTrk') throw new Error('Ungültige Spur');
    const end = u32() + pos;
    let tick = 0;
    let status = 0;
    trackNames[t] = '';
    while (pos < end) {
      tick += readVlq();
      let b = bytes[pos];
      if (b & 0x80) pos++;
      else b = status; // running status
      if (b === 0xff) {
        const type = bytes[pos++];
        const len = readVlq();
        const payload = bytes.slice(pos, pos + len);
        pos += len;
        const txt = new TextDecoder().decode(payload);
        if (type === 0x03) trackNames[t] = txt;
        raw.push({ tick, track: t, kind: 'meta', metaType: type, text: type === 0x51 ? String((payload[0] << 16) | (payload[1] << 8) | payload[2]) : txt });
        continue;
      }
      if (b === 0xf0 || b === 0xf7) {
        pos += readVlq();
        continue;
      }
      status = b;
      const cmd = b & 0xf0;
      const channel = b & 0x0f;
      const d1 = bytes[pos++];
      const d2 = cmd === 0xc0 || cmd === 0xd0 ? undefined : bytes[pos++];
      const kind = cmd === 0x90 ? (d2 ? 'on' : 'off') : cmd === 0x80 ? 'off' : cmd === 0xb0 ? 'cc' : cmd === 0xc0 ? 'program' : cmd === 0xe0 ? 'pitchbend' : null;
      if (kind) raw.push({ tick, track: t, kind, channel, data1: d1, data2: d2 });
    }
    pos = end;
  }
  // Tempo map → milliseconds.
  const tempos = raw.filter((e) => e.kind === 'meta' && e.metaType === 0x51).map((e) => ({ tick: e.tick, us: Number(e.text) })).sort((a, b) => a.tick - b.tick);
  if (!tempos.length || tempos[0].tick > 0) tempos.unshift({ tick: 0, us: 500000 });
  const toMs = (tick: number) => {
    let ms = 0;
    for (let i = 0; i < tempos.length; i++) {
      const next = tempos[i + 1]?.tick ?? Infinity;
      if (tick <= tempos[i].tick) break;
      ms += ((Math.min(tick, next) - tempos[i].tick) * tempos[i].us) / ppq / 1000;
    }
    return ms;
  };
  const events = raw.map((e) => ({ ...e, ms: toMs(e.tick) })).sort((a, b) => a.tick - b.tick);
  return { format, ppq, trackNames, events };
}
