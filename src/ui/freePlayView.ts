import { englishPitchClassName, germanName, type Pitch } from '../core/pitch';
import { analyze, estimateKey, functionInKey, type Analysis, type PartAnalysis } from '../explore/analysis';
import { FreePlayState, HISTORY_SETTLE_MS } from '../explore/state';
import type { InputHub } from '../input/inputHub';
import type { NoteEvent } from '../input/types';
import { StaffRenderer } from '../render/staffRenderer';
import type { FreePlaySettings } from '../settings';
import { germanKeyName, parseKeyId, type Key } from '../theory/key';
import { identifyChord } from '../theory/chordIdentify';

function $<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
}

/**
 * "Freies Spiel": shows live what is being played – notes on the grand staff,
 * the chord with alternatives, formula, voicing, span, function in the key,
 * fitting scales, both hands separately and a short chord history.
 */
export class FreePlayView {
  private state: FreePlayState;
  private staff = new StaffRenderer($('staff'));
  private active = false;
  private frame = 0;
  private settleTimer: number | undefined;
  private lastNotes = '';
  /** Notes of each chord in the history, to show its function in the key. */
  private historyNotes = new Map<string, number[]>();

  constructor(hub: InputHub, private settings: () => FreePlaySettings) {
    this.state = new FreePlayState(() => this.settings().pedal);
    hub.subscribe((e) => {
      this.state.handle(e);
      if (this.active) this.schedule();
    });
    hub.onPedal((down) => {
      this.state.setPedal(down);
      if (this.active) this.schedule();
    });
    $('fp-clear').addEventListener('click', (e) => {
      (e.currentTarget as HTMLElement).blur();
      this.state.clearHistory();
      this.historyNotes.clear();
      this.render();
    });
  }

  /** Events from playing back a recording (not from the inputs). */
  feed(e: NoteEvent): void {
    this.state.handle(e);
    if (this.active) this.schedule();
  }

  feedPedal(down: boolean): void {
    this.state.setPedal(down);
    if (this.active) this.schedule();
  }

  show(): void {
    this.active = true;
    $('freeplay-panel').hidden = false;
    this.lastNotes = '';
    this.render();
  }

  hide(): void {
    this.active = false;
    $('freeplay-panel').hidden = true;
  }

  isActive(): boolean {
    return this.active;
  }

  /** Re-render after a settings change or resize. */
  refresh(): void {
    if (!this.active) return;
    this.lastNotes = '';
    this.render();
  }

  private schedule(): void {
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => this.render());
    // A chord held for a moment goes into the history.
    window.clearTimeout(this.settleTimer);
    this.settleTimer = window.setTimeout(() => this.render(), HISTORY_SETTLE_MS + 30);
  }

  /** Fixed key, the estimate (if clear enough), or none. */
  private currentKey(): { key: Key | null; text: string } {
    const s = this.settings();
    if (s.keyMode === 'off') return { key: null, text: 'Tonart: aus' };
    if (s.keyMode === 'fixed') {
      const key = parseKeyId(s.key);
      return { key, text: key ? `Tonart: ${germanKeyName(key)} (fest)` : 'Tonart: –' };
    }
    const estimate = estimateKey(this.state.keyWeights);
    if (!estimate) return { key: null, text: 'Tonart: wird erkannt, sobald du etwas mehr spielst …' };
    const sure = estimate.confidence > 0.5 ? 'ziemlich sicher' : estimate.confidence > 0.2 ? 'vermutlich' : 'unsicher';
    return { key: estimate.confidence > 0.2 ? estimate.key : null, text: `Tonart: ${germanKeyName(estimate.key)} (erkannt, ${sure})` };
  }

  private render(): void {
    if (!this.active) return;
    const s = this.settings();
    const notes = this.state.sounding();
    const { key, text: keyText } = this.currentKey();
    const a = analyze(notes, s.notation, key, s.hands);

    // History: a chord (or interval) held for a moment.
    const label = a.readings[0]?.symbol ?? '';
    if (this.state.observe(label, performance.now())) this.historyNotes.set(label, notes.map((n) => n.midi));

    const signature = s.keyMode === 'fixed' ? key : null;
    const notesKey = notes.map((n) => n.midi).join(',') + `|${signature ? germanKeyName(signature) : ''}`;
    if (notesKey !== this.lastNotes) {
      this.lastNotes = notesKey;
      this.staff.render('grand', a.notes.length ? [{ pitches: a.notes }] : [], 'none', signature);
    }

    $('fp-chord').textContent = notes.length === 0 ? '' : a.summary || '–';
    $('fp-hint').hidden = notes.length > 0;
    $('fp-alternatives').textContent =
      a.readings.length > 1 ? `auch deutbar als: ${a.readings.slice(1, 4).map((r) => r.symbol).join(' · ')}` : '';
    this.renderFacts(a, key);
    this.renderHands(a);
    $('fp-key').textContent = keyText;
    $('fp-pedal').hidden = !this.state.isPedalDown();
    this.renderHistory(key);
  }

  private renderFacts(a: Analysis, key: Key | null): void {
    const rows: [string, string][] = [];
    if (a.notes.length) rows.push(['Töne', a.notes.map((p) => this.noteLabel(p)).join(' – ')]);
    const best = a.readings[0];
    if (best) rows.push(['Formel', best.degrees.join(' – ')]);
    if (a.interval) rows.push(['Intervall', a.interval]);
    if (a.voicing.length) rows.push(['Lage', a.voicing.join(' · ')]);
    if (a.span) rows.push(['Spannweite', a.span]);
    if (a.func && key) rows.push([`In ${germanKeyName(key)}`, a.func]);
    if (a.scales.length) rows.push(['Passende Tonleitern', a.scales.join(', ')]);
    $('fp-facts').replaceChildren(
      ...rows.map(([dt, dd]) => {
        const div = document.createElement('div');
        const t = document.createElement('dt');
        t.textContent = dt;
        const d = document.createElement('dd');
        d.textContent = dd;
        div.append(t, d);
        return div;
      }),
    );
  }

  private renderHands(a: Analysis): void {
    const box = $('fp-hands');
    box.hidden = !a.hands;
    if (!a.hands) return;
    const part = (title: string, p: PartAnalysis) => {
      const div = document.createElement('div');
      div.className = 'fp-hand';
      const h = document.createElement('h3');
      h.textContent = title;
      const name = document.createElement('p');
      name.className = 'fp-hand-name';
      name.textContent = p.summary || '–';
      const tones = document.createElement('p');
      tones.className = 'fp-hand-notes';
      // A single note is already named in the line above.
      tones.textContent = p.notes.length === 1 ? 'Einzelton' : p.notes.map((n) => this.noteLabel(n)).join(' – ');
      div.append(h, name, tones);
      return div;
    };
    const how = document.createElement('p');
    how.className = 'fp-hands-method';
    how.textContent = a.hands.method === 'channel' ? 'Aufgeteilt nach MIDI-Kanal (Split am Keyboard)' : 'Aufteilung geschätzt (größte Lücke)';
    box.replaceChildren(part('Linke Hand', a.hands.left), part('Rechte Hand', a.hands.right), how);
  }

  private renderHistory(key: Key | null): void {
    const history = this.state.chordHistory();
    $('fp-history-wrap').hidden = history.length === 0;
    $('fp-history').replaceChildren(
      ...history.map((label) => {
        const chip = document.createElement('span');
        chip.className = 'fp-chip';
        chip.textContent = label;
        if (key) {
          // Re-derive the function of the stored symbol from its first reading.
          const fn = this.functionOfLabel(label, key);
          if (fn) {
            const small = document.createElement('small');
            small.textContent = fn;
            chip.append(small);
          }
        }
        return chip;
      }),
    );
  }

  /** Roman numeral of a history entry in the key (computed from the symbol's notes). */
  private functionOfLabel(label: string, key: Key): string | null {
    const midis = this.historyNotes.get(label);
    if (!midis) return null;
    const reading = identifyChord(midis, this.settings().notation, key)[0];
    return reading ? functionInKey(reading, key).split(' · ')[0] : null;
  }

  private noteLabel(p: Pitch): string {
    return this.settings().notation === 'german' ? germanName(p) : `${englishPitchClassName(p)}${p.octave}`;
  }
}
