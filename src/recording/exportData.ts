import { germanKeyName, parseKeyId } from '../theory/key';
import { CC_NAMES, computeMetrics, type Metrics, type TempoStats } from './metrics';
import { writeMidi } from './midiFile';
import { analyzeRecording, beatPosition, type PlayedNote, type RecordingAnalysis } from './timeline';
import { displayTitle, formatDuration, RECORDING_FORMAT_VERSION, RECORDING_KINDS, type Recording } from './types';
import { createZip } from './zip';

export interface ExportBundle {
  readonly analysis: RecordingAnalysis;
  readonly metrics: Metrics;
  readonly baseName: string;
  json(): string;
  markdown(): string;
  midi(): Uint8Array;
  zip(): Uint8Array;
}

const kindLabel = (kind: Recording['meta']['kind']) => RECORDING_KINDS.find(([k]) => k === kind)?.[1] ?? '';
const pct = (x: number) => `${Math.round(x * 100)} %`;
const sec = (ms: number) => `${(ms / 1000).toLocaleString('de-DE', { maximumFractionDigits: 1 })} s`;
const r2 = (x: number) => Math.round(x * 100) / 100;
/** German number format for the Markdown summary ("81,3"). */
const de = (x: number) => x.toLocaleString('de-DE', { maximumFractionDigits: 2 });

export function baseName(rec: Recording): string {
  const d = new Date(rec.createdAt);
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
  const slug = rec.meta.title
    .toLowerCase()
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);
  return `prima-vista-${stamp}${slug ? `-${slug}` : ''}`;
}

function handNames(a: RecordingAnalysis): Record<number, string> {
  if (a.handSource !== 'channel') return {};
  const names: Record<number, string> = {};
  for (const n of a.notes) names[n.ch] = `${n.hand === 'L' ? 'Linke Hand' : 'Rechte Hand'} (Kanal ${n.ch + 1})`;
  return names;
}

function handText(a: RecordingAnalysis): string {
  return a.handSource === 'channel'
    ? 'zuverlässig, weil das Keyboard die beiden Hände (Split-Zonen) auf verschiedenen MIDI-Kanälen sendet'
    : 'nur geschätzt: Bei weiten Griffen wird an der größten Lücke getrennt, sonst gilt der zuletzt erkannte Trennpunkt (anfangs C4); Überkreuzen und eng beieinander spielende Hände werden falsch zugeordnet';
}

// --- JSON --------------------------------------------------------------------

function buildJson(rec: Recording, a: RecordingAnalysis, m: Metrics): unknown {
  const key = rec.meta.key ? parseKeyId(rec.meta.key) : null;
  const noteByOn = new Map<string, PlayedNote>();
  const noteByOff = new Map<string, PlayedNote>();
  for (const n of a.notes) {
    noteByOn.set(`${n.src}:${n.ch}:${n.midi}:${n.on}`, n);
    noteByOff.set(`${n.src}:${n.ch}:${n.midi}:${n.off}`, n);
  }
  const beats = (t: number) => {
    const b = beatPosition(t, rec.metronome);
    return b ? { beat: b.beat, bar: b.bar, beatInBar: b.beatInBar } : {};
  };
  return {
    format: 'prima-vista-recording',
    formatVersion: RECORDING_FORMAT_VERSION,
    exportedAt: new Date().toISOString(),
    about:
      'Aufnahme von freiem Klavierspiel aus der Web-App „Prima Vista“ (Blattspiel-Trainer). Erfasst wurden nur MIDI-Daten ' +
      '(Tasten, Anschlagstärke, Sustain-Pedal, Controller) – kein Audio, kein Gesang. Zeiten in Millisekunden ab Aufnahmebeginn. ' +
      'Notennamen deutsch (H = englisch B, B = englisch B♭, C4 = MIDI 60 = eingestrichenes c), Akkordsymbole international. ' +
      'Felder unter "notes", "chords", "keyEstimate" und "metrics" sowie "hand" sind automatisch abgeleitet und können falsch sein.',
    fieldGuide: {
      events: 'Rohdaten in zeitlicher Reihenfolge. type: on (Taste gedrückt), off (losgelassen), cc (Controller; 64 = Sustain-Pedal, ≥64 = unten), pitchbend (−8192…8191), program. velocity 1–127. channel 1–16. source: midi, computer (Computertastatur, feste Anschlagstärke 100), screen (Bildschirmtastatur). beat/bar/beatInBar nur, wenn das Metronom lief (beat 0 = erste Zählzeit).',
      notes: 'Gepaarte Noten mit Dauer. soundingEndMs = Klangende inklusive Pedal. hand L/R mit handMethod: channel (zuverlässig), gap (weiter Griff an der größten Lücke getrennt), split-point (Schätzung über den letzten Trennpunkt).',
      chords: 'Akkorde aus gleichzeitig klingenden Tönen (inkl. Pedal), mindestens 0,3 s; derselbe Akkord innerhalb 1 s erneut angeschlagen zählt als einer. formula = Stufen der klingenden Töne vom Bass aufwärts. degree = Stufe in der verwendeten Tonart (keyEstimate.usedForDegrees).',
      markers: 'Vom Spieler während der Aufnahme gesetzte Marker mit optionaler Notiz.',
      metronome: 'Abschnitte, in denen das Metronom der App lief (Tempo, Taktart, Zeit der ersten Zählzeit).',
    },
    recording: {
      id: rec.id,
      title: displayTitle({ title: rec.meta.title, createdAt: rec.createdAt }),
      createdAt: rec.createdAt,
      durationMs: rec.durationMs,
      duration: formatDuration(rec.durationMs),
      devices: rec.devices,
      inputSources: m.sources,
      recoveredAfterReload: !!rec.recovered,
    },
    context: {
      kind: rec.meta.kind || null,
      kindLabel: kindLabel(rec.meta.kind) || null,
      piece: rec.meta.piece || null,
      key: key ? germanKeyName(key) : null,
      activity: rec.meta.activity || null,
      questions: rec.meta.questions || null,
    },
    metronome: rec.metronome.map((s) => ({ fromMs: s.from, toMs: s.to, bpm: s.bpm, beatsPerBar: s.beatsPerBar, beatZeroMs: s.beatZero })),
    keyEstimate: {
      given: a.key.given ? germanKeyName(a.key.given) : null,
      candidates: a.key.ranked.map((k) => ({ key: germanKeyName(k.key), correlation: r2(k.r) })),
      confidence: r2(a.key.confidence),
      usedForDegrees: a.key.used ? germanKeyName(a.key.used) : null,
      sections: a.key.sections.map((s) => ({ fromMs: Math.round(s.from), toMs: Math.round(s.to), key: germanKeyName(s.key), confidence: r2(s.confidence) })),
    },
    handAssignment: a.handSource,
    events: rec.events.map((e) => {
      if (e.type === 'on' || e.type === 'off') {
        const n = (e.type === 'on' ? noteByOn : noteByOff).get(`${e.src}:${e.ch}:${e.note}:${e.t}`);
        return {
          tMs: e.t,
          ...beats(e.t),
          type: e.type,
          note: e.note,
          name: n?.name,
          ...(e.type === 'on' ? { velocity: e.vel } : {}),
          channel: e.ch + 1,
          hand: n?.hand,
          source: e.src,
        };
      }
      if (e.type === 'cc') {
        return {
          tMs: e.t,
          ...beats(e.t),
          type: 'cc',
          controller: e.cc,
          controllerName: CC_NAMES[e.cc] ?? null,
          value: e.value,
          ...(e.cc === 64 ? { pedal: e.value >= 64 ? 'down' : 'up' } : {}),
          channel: e.ch + 1,
        };
      }
      return { tMs: e.t, ...beats(e.t), type: e.type, value: e.value, channel: e.ch + 1 };
    }),
    notes: a.notes.map((n) => ({
      startMs: n.on,
      endMs: n.off,
      durationMs: r2(n.off - n.on),
      soundingEndMs: r2(n.soundingOff),
      ...beats(n.on),
      note: n.midi,
      name: n.name,
      velocity: n.vel,
      channel: n.ch + 1,
      hand: n.hand,
      handMethod: n.handMethod,
      source: n.src,
    })),
    pedal: a.pedal.map((p) => ({ downMs: p.down, upMs: p.up })),
    chords: a.chords.map((c) => ({
      symbol: c.symbol,
      startMs: r2(c.start),
      endMs: r2(c.end),
      ...beats(c.start),
      notes: c.notes.map((midi) => a.notes.find((n) => n.midi === midi)?.name ?? String(midi)),
      formula: c.reading.degrees,
      voicing: c.voicing,
      degree: c.degree,
      function: c.func,
    })),
    markers: rec.markers.map((mk) => ({ tMs: mk.t, time: formatDuration(mk.t), ...beats(mk.t), note: mk.note || null })),
    metrics: m,
  };
}

// --- Markdown ------------------------------------------------------------------

function tempoText(t: TempoStats): string {
  if (t.kind === 'metronome') {
    const side = t.meanOffsetMs < -5 ? 'eher vor dem Schlag' : t.meanOffsetMs > 5 ? 'eher hinter dem Schlag' : 'im Schnitt genau auf dem Schlag';
    return `Metronom ${t.bpm} bpm, ${t.beatsPerBar}er-Takt. Abweichung der Anschläge (Akkorde einmal gezählt, ${t.onsets}) vom nächsten Achtel: Ø ${de(t.meanAbsMs)} ms (Streuung ${de(t.sdMs)} ms), ${side} (Ø ${t.meanOffsetMs > 0 ? '+' : ''}${de(t.meanOffsetMs)} ms); ${pct(t.within30)} innerhalb ±30 ms.`;
  }
  if (t.kind === 'estimate') {
    const steady = t.variation < 0.03 ? 'sehr gleichmäßig' : t.variation < 0.07 ? 'recht gleichmäßig' : t.variation < 0.15 ? 'schwankend' : 'stark schwankend';
    return `ohne Metronom, grob geschätzt (Autokorrelation, mögliche Verdopplung/Halbierung): etwa ${de(t.bpm)} bpm, je 20-s-Abschnitt ${de(t.minBpm)}–${de(t.maxBpm)} bpm (${steady}, Variationskoeffizient ${de(t.variation)}).`;
  }
  return `nicht messbar – ${t.reason}.`;
}

function sparkline(values: readonly number[]): string {
  const blocks = '▁▂▃▄▅▆▇█';
  const max = Math.max(1, ...values);
  return values.map((v) => blocks[Math.min(7, Math.floor((v / max) * 7.999))]).join('');
}

const MAX_TIMELINE = 160;

function buildMarkdown(rec: Recording, a: RecordingAnalysis, m: Metrics): string {
  const out: string[] = [];
  const title = displayTitle({ title: rec.meta.title, createdAt: rec.createdAt });
  const given = rec.meta.key ? parseKeyId(rec.meta.key) : null;
  out.push(`# Klavier-Aufnahme: ${title}`, '');
  out.push(
    `> **Für die KI:** Dies ist die automatische Zusammenfassung einer MIDI-Aufnahme von freiem Klavierspiel, aufgenommen mit der Web-App „Prima Vista“ (ein Blattspiel-Trainer) ` +
      `über ${rec.devices.length ? `USB-MIDI (${rec.devices.join(', ')})` : m.sources.includes('midi') ? 'USB-MIDI' : 'die Computertastatur bzw. Bildschirmtastatur'}. ` +
      'Erfasst sind nur Tastenanschläge (Tonhöhe, Zeitpunkt, Dauer, Anschlagstärke 1–127), das Sustain-Pedal und weitere Controller – **kein Audio, also weder Gesang noch Klang oder Ausdruck jenseits der Anschlagstärke**. ' +
      `Alles Weitere hat die App abgeleitet und kann falsch sein: Akkorde aus gleichzeitig klingenden Tönen (inkl. Pedal, mindestens 0,3 s – gebrochene Akkorde ohne Pedal fehlen deshalb oft), ` +
      `die Handzuordnung ist ${handText(a)}; Tonart per Krumhansl-Schmuckler-Profil; Tempo ${m.tempo.kind === 'metronome' ? 'gegen das mitlaufende Metronom gemessen' : 'ohne Metronom nur grob geschätzt'}. ` +
      'Notennamen deutsch (H = engl. B, B = engl. B♭, C4 = MIDI 60), Akkordsymbole international (B♭ = dt. B), Zeiten als Minute:Sekunde ab Aufnahmebeginn. ' +
      'Die vollständigen Rohdaten (jede Note, jedes Pedal-Ereignis) stehen in der zugehörigen JSON-Datei. ' +
      'Bitte beantworte die Fragen des Spielers und beschreibe Muster, Gewohnheiten, Stärken und konkrete Übungsvorschläge.',
    '',
  );

  out.push('## Kontext (vom Spieler)', '');
  const ctx: [string, string][] = [
    ['Art', kindLabel(rec.meta.kind)],
    ['Stück / Song', rec.meta.piece],
    ['Tonart (angegeben)', given ? germanKeyName(given) : ''],
    ['Dabei gemacht', rec.meta.activity],
  ];
  const filled = ctx.filter(([, v]) => v.trim());
  if (filled.length) out.push(...filled.map(([k, v]) => `- **${k}:** ${v.trim()}`));
  else out.push('- keine Angaben');
  if (rec.meta.questions.trim()) out.push('', '**Fragen an die Analyse:**', '', ...rec.meta.questions.trim().split('\n').map((l) => `> ${l}`));
  out.push('');

  out.push('## Aufnahme', '');
  const date = new Date(rec.createdAt).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' });
  out.push(`- **Datum:** ${date} · **Dauer:** ${formatDuration(rec.durationMs)}`);
  const seg = rec.metronome;
  out.push(`- **Metronom:** ${seg.length ? seg.map((s) => `${s.bpm} bpm, ${s.beatsPerBar}er-Takt (${formatDuration(s.from)}–${formatDuration(s.to ?? rec.durationMs)})`).join('; ') : 'aus'}`);
  if (rec.recovered) out.push('- Nach einem Neuladen der Seite wiederhergestellt (das Ende kann fehlen).');
  out.push('');

  out.push('## Kennzahlen', '');
  out.push(`- **Noten:** ${m.noteCount} (Ø ${m.density.mean} pro Minute) · klingend in ${pct(m.durationMs ? m.playedMs / m.durationMs : 0)} der Zeit`);
  if (m.overall) out.push(`- **Tonumfang gesamt:** ${m.overall.low}–${m.overall.high} (${m.overall.semitones} Halbtöne)`);
  for (const [hand, label] of [['L', 'Linke Hand'], ['R', 'Rechte Hand']] as const) {
    const h = m.hands[hand];
    if (h) out.push(`- **${label}:** ${h.count} Noten, ${h.low}–${h.high} (${h.semitones} Halbtöne)${h.meanVelocity !== null ? `, Ø Anschlag ${de(h.meanVelocity)}` : ''}`);
  }
  const hm = m.handMethodShare;
  out.push(`- **Handzuordnung:** ${a.handSource === 'channel' ? 'per MIDI-Kanal (zuverlässig)' : `geschätzt (${pct(hm.gap)} an einer Lücke zwischen den Händen, ${pct(hm.splitPoint)} über den Trennpunkt)`}`);
  if (m.velocity) {
    const v = m.velocity;
    out.push(
      `- **Anschlagstärke (1–127):** Ø ${de(v.mean)}, Median ${de(v.median)}, Streuung ${de(v.sd)}, ${v.min}–${v.max} · ` +
        v.levels.map((l) => `${l.label} ${pct(l.share)}`).join(' · '),
    );
  } else out.push('- **Anschlagstärke:** nicht aussagekräftig (Computertastatur, feste Stärke)');
  const p = m.pedal;
  out.push(
    p.presses
      ? `- **Pedal:** ${p.presses}× getreten, unten in ${pct(p.downShare)} der Zeit, Ø ${sec(p.meanHoldMs)} gehalten; ${pct(p.notesWithPedal)} der Noten mit Pedal angeschlagen`
      : '- **Pedal:** nicht benutzt',
  );
  out.push(`- **Notendichte** (Noten/Minute je ${m.density.windowMs / 1000} s): ${sparkline(m.density.perMinute)} ${m.density.perMinute.join(' · ')}`);
  out.push(`- **Tempo:** ${tempoText(m.tempo)}`);
  const otherCc = m.controllers.filter((c) => c.cc !== 64);
  if (otherCc.length) out.push(`- **Weitere Controller:** ${otherCc.map((c) => `${c.name} (${c.count})`).join(', ')}`);
  out.push('');

  out.push('## Tonart', '');
  if (a.key.ranked.length) {
    const sure = a.key.confidence > 0.5 ? 'ziemlich sicher' : a.key.confidence > 0.2 ? 'vermutlich' : 'unsicher';
    out.push(`- **Geschätzt:** ${germanKeyName(a.key.ranked[0].key)} (${sure}; Übereinstimmung r = ${de(r2(a.key.ranked[0].r))})`);
    if (a.key.ranked.length > 1) out.push(`- **Alternativen:** ${a.key.ranked.slice(1).map((k) => `${germanKeyName(k.key)} (r = ${de(r2(k.r))})`).join(', ')}`);
  } else out.push('- Zu wenig Material für eine Schätzung.');
  if (given) out.push(`- **Angegeben:** ${germanKeyName(given)}`);
  if (a.key.sections.length) out.push(`- **Abschnitte mit anderer Tonart:** ${a.key.sections.map((s) => `${formatDuration(s.from)}–${formatDuration(s.to)} ${germanKeyName(s.key)}`).join(', ')}`);
  out.push(`- **Stufen beziehen sich auf:** ${a.key.used ? germanKeyName(a.key.used) : '– (keine ausreichend sichere Tonart)'}`, '');

  out.push('## Akkorde', '');
  if (!a.chords.length) {
    out.push('Keine Akkorde erkannt (zu wenig gleichzeitig klingende Töne, z. B. Melodie, Einzeltöne oder gebrochene Akkorde ohne Pedal).', '');
  } else {
    out.push(`Erkannt in ${pct(m.chordCoverage)} der Zeit · ${a.chords.length} ${a.chords.length === 1 ? 'Akkord' : 'Akkorde'}, ${m.chords.length} verschiedene.`, '');
    out.push('**Zeitleiste** (Start Akkord(Stufe)):', '');
    const shown = a.chords.slice(0, MAX_TIMELINE);
    out.push(shown.map((c) => `${formatDuration(c.start)} ${c.symbol}${c.degree ? `(${c.degree})` : ''}`).join(' · '));
    if (a.chords.length > MAX_TIMELINE) out.push('', `… gekürzt – ${a.chords.length - MAX_TIMELINE} weitere im JSON.`);
    out.push('', '**Häufigkeit und Voicings:**', '', '| Akkord | Stufe | Anzahl | Dauer gesamt | häufigstes Voicing |', '| --- | --- | ---: | ---: | --- |');
    for (const c of m.chords.slice(0, 15)) {
      const v = c.voicings[0];
      out.push(`| ${c.symbol} | ${c.degree ?? '–'} | ${c.count} | ${sec(c.totalMs)} | ${v ? `${v.text}${c.count > 1 ? ` (${v.count}/${c.count})` : ''}` : ''} |`);
    }
    if (m.chords.length > 15) out.push('', `… und ${m.chords.length - 15} weitere Akkorde (siehe JSON).`);
    for (const n of [2, 3, 4] as const) {
      const list = m.progressions[n];
      if (!list.length) continue;
      out.push('', `**Häufigste ${n}er-Folgen:**`, '');
      for (const pr of list.slice(0, 6)) {
        const deg = pr.degrees.every((d) => d) ? ` (${pr.degrees.join(' → ')})` : '';
        out.push(`- ${pr.symbols.join(' → ')}${deg} – ${pr.count}×`);
      }
    }
    out.push('');
  }

  out.push('## Marker', '');
  if (rec.markers.length) out.push(...rec.markers.map((mk) => `- ${formatDuration(mk.t)}${mk.note ? ` – „${mk.note}“` : ' (ohne Notiz)'}`));
  else out.push('- keine');
  out.push('');
  return out.join('\n');
}

/** Analyses a recording once and offers all export formats. */
export function buildExport(rec: Recording): ExportBundle {
  const analysis = analyzeRecording(rec);
  const metrics = computeMetrics(rec, analysis);
  const name = baseName(rec);
  const bundle: ExportBundle = {
    analysis,
    metrics,
    baseName: name,
    json: () => JSON.stringify(buildJson(rec, analysis, metrics), null, 1),
    markdown: () => buildMarkdown(rec, analysis, metrics),
    midi: () => writeMidi(rec, handNames(analysis)),
    zip: () =>
      createZip([
        { name: `${name}.md`, data: bundle.markdown() },
        { name: `${name}.json`, data: bundle.json() },
        { name: `${name}.mid`, data: bundle.midi() },
      ]),
  };
  return bundle;
}
