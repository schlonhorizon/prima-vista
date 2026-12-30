import type { AudioEngine } from '../audio/audioEngine';
import type { KeyValueStorage } from '../core/storage';
import type { InputHub } from '../input/inputHub';
import type { MidiInput } from '../input/midiInput';
import { buildExport } from '../recording/exportData';
import { Player, type PlaybackTarget } from '../recording/player';
import { Recorder } from '../recording/recorder';
import { loadRecordingSettings, saveRecordingSettings, type RecordingSettings } from '../recording/recordingSettings';
import { RecordingStore } from '../recording/store';
import {
  displayTitle,
  emptyMeta,
  formatDuration,
  RECORDING_KINDS,
  type Recording,
  type RecordingMeta,
  type RecordingSummary,
} from '../recording/types';
import { ALL_KEYS, germanKeyName, keyId } from '../theory/key';
import { Metronome } from '../timing/metronome';
import type { FreePlayView } from './freePlayView';

function $<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
}

const CHECKPOINT_MS = 1000;

export interface RecordingUiDeps {
  hub: InputHub;
  audio: AudioEngine;
  midi: MidiInput;
  storage: KeyValueStorage;
  freePlay: FreePlayView;
  /** True while the free-play mode is shown (recording starts only there). */
  isFreePlay: () => boolean;
}

/**
 * Recording area of the free-play mode: start/stop (R), markers (comma), optional
 * metronome, context fields, the list of recordings (IndexedDB), playback and export.
 */
export class RecordingUi {
  private recorder = new Recorder();
  private store = new RecordingStore();
  private settings: RecordingSettings;
  private metronome: Metronome;
  private player: Player;
  private draftMeta: RecordingMeta = emptyMeta();
  private seq = 0;
  private persistChain: Promise<void> = Promise.resolve();
  private checkpointTimer: number | undefined;
  private clockTimer: number | undefined;
  private summaries: RecordingSummary[] = [];
  private selected: Recording | null = null;
  private exportCache: { id: string; version: string; bundle: ReturnType<typeof buildExport> } | null = null;
  private storageOk = true;

  constructor(private deps: RecordingUiDeps) {
    this.settings = loadRecordingSettings(deps.storage);
    this.metronome = new Metronome(deps.audio);
    this.player = new Player(deps.audio, {
      onEvent: (e) => {
        if (!this.deps.isFreePlay()) return;
        if (e.type === 'on' || e.type === 'off') {
          this.deps.freePlay.feed({ type: e.type, midi: e.note, velocity: e.type === 'on' ? e.vel : 0, time: performance.now(), source: 'midi', channel: e.ch });
        } else if (e.type === 'cc' && e.cc === 64) this.deps.freePlay.feedPedal(e.value >= 64);
      },
      onPosition: (ms) => this.renderPosition(ms),
      onEnd: () => this.onPlaybackEnd(),
    });
    deps.hub.subscribe((e) => {
      const before = this.recorder.getState();
      this.recorder.note(e);
      if (before === 'armed' && this.recorder.getState() === 'recording') this.onRecordingBegan();
    });
    deps.hub.onControl((e) => this.recorder.control(e));
    deps.midi.onStatusChange(() => this.renderOutputs());
    this.metronome.onBeat((beat) => {
      const dot = $('rec-metro-dot');
      dot.classList.remove('pulse', 'accent');
      void dot.offsetWidth; // restart the animation
      dot.classList.add('pulse');
      if (beat.accent) dot.classList.add('accent');
    });
    this.setupControls();
    this.buildMetaForm($('rec-draft-form'), () => this.draftMeta, (meta) => {
      this.draftMeta = meta;
      this.recorder.setMeta(meta);
    });
    this.buildMetaForm($('rec-detail-form'), () => this.selected?.meta ?? emptyMeta(), (meta) => void this.saveSelectedMeta(meta));
    window.addEventListener('pagehide', () => this.checkpoint());
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') this.checkpoint();
    });
    this.renderRecorder();
    void this.init();
  }

  private async init(): Promise<void> {
    try {
      const restored = await this.store.recover();
      await this.refreshList();
      if (restored.length) {
        this.status(`Eine unterbrochene Aufnahme wurde wiederhergestellt: „${displayTitle({ title: restored[0].meta.title, createdAt: restored[0].createdAt })}“ (${formatDuration(restored[0].durationMs)}).`);
      }
    } catch (err) {
      this.storageOk = false;
      this.status(`Aufnahmen können in diesem Browser nicht gespeichert werden (${err instanceof Error ? err.message : String(err)}).`);
    }
  }

  /** The recording card is shown in free play only; a running recording continues elsewhere. */
  show(visible: boolean): void {
    $('recording-card').hidden = !visible;
    if (!visible) this.player.stop();
  }

  isRecording(): boolean {
    return this.recorder.getState() !== 'idle';
  }

  // --- shortcuts ------------------------------------------------------------------

  /** R: start (only in free play) or stop. Returns false if not handled. */
  toggleShortcut(): boolean {
    if (!this.isRecording() && !this.deps.isFreePlay()) return false;
    void this.toggle();
    return true;
  }

  /** Comma: marker while recording. */
  markerShortcut(): boolean {
    if (this.recorder.getState() !== 'recording') return false;
    this.addMarker();
    return true;
  }

  // --- recording ------------------------------------------------------------------

  private async toggle(): Promise<void> {
    if (this.isRecording()) return this.stop(false);
    this.player.stop();
    this.renderPlayButton();
    const devices = this.deps.midi.getStatus().state === 'connected' ? (this.deps.midi.getStatus() as { devices: string[] }).devices : [];
    this.recorder.start(
      { startOnFirstNote: this.settings.startOnFirstNote, autoStopMs: this.settings.autoStop ? this.settings.autoStopSeconds * 1000 : 0 },
      this.draftMeta,
      devices,
    );
    this.seq = 0;
    $('rec-markers').replaceChildren();
    if (this.recorder.getState() === 'recording') this.onRecordingBegan();
    else this.status('Bereit – die Aufnahme beginnt mit der ersten Note.');
    this.renderRecorder();
    this.clockTimer = window.setInterval(() => this.renderClock(), 250);
  }

  private onRecordingBegan(): void {
    this.status('Aufnahme läuft. Die Live-Erkennung läuft weiter.');
    this.renderRecorder();
    window.clearInterval(this.checkpointTimer);
    this.checkpointTimer = window.setInterval(() => this.checkpoint(), CHECKPOINT_MS);
    this.checkpoint();
  }

  /** Persists new events and the draft (markers, context, metronome); also checks auto-stop. */
  private checkpoint(): void {
    if (this.recorder.getState() !== 'recording') return;
    if (this.recorder.silenceExceeded()) {
      void this.stop(true);
      return;
    }
    if (!this.storageOk) return;
    const draft = this.recorder.draft();
    if (!draft) return;
    const events = this.recorder.takeUnflushed();
    const seq = this.seq++;
    this.persistChain = this.persistChain.then(() => this.store.checkpoint(draft, seq, events)).catch(() => undefined);
  }

  private async stop(auto: boolean): Promise<void> {
    if (!this.isRecording()) return;
    window.clearInterval(this.checkpointTimer);
    window.clearInterval(this.clockTimer);
    const id = this.recorder.getId();
    const rec = this.recorder.stop(performance.now(), auto);
    this.renderRecorder();
    $('rec-markers').hidden = true;
    if (!rec) {
      this.status('Es wurde nichts gespielt – keine Aufnahme gespeichert.');
      if (id) this.persistChain = this.persistChain.then(() => this.store.finish(null, id)).catch(() => undefined);
      return;
    }
    try {
      await this.persistChain;
      await this.store.finish(rec, id);
      this.draftMeta = emptyMeta();
      this.fillMetaForm($('rec-draft-form'), this.draftMeta);
      ($('rec-draft') as HTMLDetailsElement).open = false;
      await this.refreshList();
      await this.select(rec.id);
      this.status(`${auto ? 'Nach Stille automatisch gestoppt. ' : ''}Gespeichert: ${formatDuration(rec.durationMs)}, ${rec.events.filter((e) => e.type === 'on').length} Noten. Unten kannst du Angaben ergänzen und exportieren.`);
    } catch (err) {
      this.selected = rec; // keep it in memory so it can still be exported
      this.renderDetail();
      this.status(`Speichern fehlgeschlagen (${err instanceof Error ? err.message : String(err)}). Bitte jetzt exportieren.`);
    }
  }

  private addMarker(): void {
    const input = $<HTMLInputElement>('rec-marker-note');
    const marker = this.recorder.marker(input.value);
    if (!marker) return;
    input.value = '';
    const li = document.createElement('li');
    const time = document.createElement('strong');
    time.textContent = formatDuration(marker.t);
    const note = document.createElement('input');
    note.type = 'text';
    note.value = marker.note;
    note.placeholder = 'Notiz (optional)';
    note.maxLength = 120;
    note.setAttribute('aria-label', `Notiz zum Marker bei ${formatDuration(marker.t)}`);
    note.addEventListener('input', () => this.recorder.setMarkerNote(marker.id, note.value));
    li.append(time, note);
    $('rec-markers').append(li);
    $('rec-markers').hidden = false;
    this.checkpoint();
  }

  // --- metronome --------------------------------------------------------------------

  private async toggleMetronome(): Promise<void> {
    if (this.metronome.isRunning()) {
      this.metronome.stop();
      this.recorder.metronome(null);
    } else {
      if (this.settings.click) await this.deps.audio.ensureRunning();
      this.startMetronome();
    }
    $('rec-metro-toggle').setAttribute('aria-pressed', String(this.metronome.isRunning()));
  }

  private startMetronome(): void {
    const transport = { bpm: this.settings.bpm, beatsPerBar: this.settings.beatsPerBar, startTime: performance.now() + 120 };
    this.metronome.start(transport, { sound: this.settings.click, lastBeat: Infinity });
    this.recorder.metronome({ bpm: transport.bpm, beatsPerBar: transport.beatsPerBar, beatZeroAbs: transport.startTime });
  }

  // --- controls ---------------------------------------------------------------------

  private setupControls(): void {
    const blurAfter = (fn: () => void) => (e: Event) => {
      (e.currentTarget as HTMLElement).blur(); // keep keys free for the computer piano
      fn();
    };
    $('rec-toggle').addEventListener('click', blurAfter(() => void this.toggle()));
    $('rec-marker').addEventListener('click', blurAfter(() => this.addMarker()));
    $('rec-metro-toggle').addEventListener('click', blurAfter(() => void this.toggleMetronome()));
    const first = $<HTMLInputElement>('rec-first-note');
    const auto = $<HTMLInputElement>('rec-autostop');
    const autoS = $<HTMLInputElement>('rec-autostop-s');
    const bpm = $<HTMLInputElement>('rec-bpm');
    const meter = $<HTMLSelectElement>('rec-meter');
    const click = $<HTMLInputElement>('rec-click');
    first.checked = this.settings.startOnFirstNote;
    auto.checked = this.settings.autoStop;
    autoS.value = String(this.settings.autoStopSeconds);
    bpm.value = String(this.settings.bpm);
    meter.value = String(this.settings.beatsPerBar);
    click.checked = this.settings.click;
    const update = (patch: Partial<RecordingSettings>, restartMetronome = false) => {
      this.settings = { ...this.settings, ...patch };
      saveRecordingSettings(this.deps.storage, this.settings);
      if (restartMetronome && this.metronome.isRunning()) this.startMetronome();
    };
    first.addEventListener('change', () => update({ startOnFirstNote: first.checked }));
    auto.addEventListener('change', () => update({ autoStop: auto.checked }));
    autoS.addEventListener('change', () => {
      const v = Math.min(600, Math.max(3, Math.round(Number(autoS.value) || 20)));
      autoS.value = String(v);
      update({ autoStopSeconds: v });
    });
    bpm.addEventListener('change', () => {
      const v = Math.min(260, Math.max(30, Math.round(Number(bpm.value) || 90)));
      bpm.value = String(v);
      update({ bpm: v }, true);
    });
    meter.addEventListener('change', () => update({ beatsPerBar: Number(meter.value) }, true));
    click.addEventListener('change', () => {
      if (click.checked) void this.deps.audio.ensureRunning();
      update({ click: click.checked }, true);
    });

    $('rec-detail-close').addEventListener('click', () => {
      this.player.reset();
      this.selected = null;
      this.renderDetail();
      this.renderList();
    });
    $('rec-play').addEventListener('click', blurAfter(() => void this.togglePlay()));
    $<HTMLSelectElement>('rec-output').addEventListener('change', (e) => {
      const wasPlaying = this.player.isPlaying();
      this.player.stop();
      update({ output: (e.currentTarget as HTMLSelectElement).value });
      if (wasPlaying) void this.togglePlay();
    });
    const seek = $<HTMLInputElement>('rec-seek');
    seek.addEventListener('change', () => {
      if (!this.selected) return;
      const ms = (Number(seek.value) / 1000) * this.selected.durationMs;
      if (this.player.isPlaying()) void this.player.play(this.selected, this.target(), ms);
      else {
        this.player.reset();
        this.seekTo = ms;
        this.renderPosition(ms);
      }
    });
    $('rec-copy').addEventListener('click', () => void this.copySummary());
    $('rec-dl-md').addEventListener('click', () => this.download('md'));
    $('rec-dl-json').addEventListener('click', () => this.download('json'));
    $('rec-dl-mid').addEventListener('click', () => this.download('mid'));
    $('rec-dl-zip').addEventListener('click', () => this.download('zip'));
    $('rec-delete').addEventListener('click', () => void this.deleteSelected());
  }

  private seekTo = 0;

  // --- context form -------------------------------------------------------------------

  private buildMetaForm(container: HTMLElement, get: () => RecordingMeta, change: (meta: RecordingMeta) => void): void {
    const field = (label: string, el: HTMLElement, wide = false) => {
      const l = document.createElement('label');
      if (wide) l.className = 'wide';
      l.append(label, el);
      container.append(l);
      return el;
    };
    const input = (name: keyof RecordingMeta, placeholder: string) => {
      const i = document.createElement('input');
      i.type = 'text';
      i.name = name;
      i.maxLength = 200;
      i.placeholder = placeholder;
      return i;
    };
    field('Titel', input('title', 'z. B. Abendlied, Versuch 3'));
    const kind = document.createElement('select');
    kind.name = 'kind';
    for (const [value, label] of RECORDING_KINDS) kind.append(new Option(label, value));
    field('Art', kind);
    field('Stück / Song', input('piece', 'z. B. Der Mond ist aufgegangen'));
    const key = document.createElement('select');
    key.name = 'key';
    key.append(new Option('unbekannt', ''));
    for (const mode of ['major', 'minor'] as const) {
      const group = document.createElement('optgroup');
      group.label = mode === 'major' ? 'Dur' : 'Moll';
      for (const k of ALL_KEYS.filter((x) => x.mode === mode)) group.append(new Option(germanKeyName(k), keyId(k)));
      key.append(group);
    }
    field('Tonart (falls bekannt)', key);
    field('Was ich dabei gemacht habe', input('activity', 'z. B. habe dazu gesungen, linke Hand nach Gehör'), true);
    const questions = document.createElement('textarea');
    questions.name = 'questions';
    questions.maxLength = 2000;
    questions.placeholder = 'z. B. Wirkt meine linke Hand eintönig? Wo werde ich unruhig?';
    field('Meine Fragen an die Analyse', questions, true);
    let timer: number | undefined;
    const read = (): RecordingMeta => {
      const v = (n: string) => (container.querySelector<HTMLInputElement>(`[name="${n}"]`)?.value ?? '').trim();
      return { title: v('title'), kind: v('kind') as RecordingMeta['kind'], piece: v('piece'), key: v('key'), activity: v('activity'), questions: v('questions') };
    };
    container.addEventListener('input', () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => change(read()), 400);
    });
    container.addEventListener('change', () => {
      window.clearTimeout(timer);
      change(read());
    });
    this.fillMetaForm(container, get());
  }

  private fillMetaForm(container: HTMLElement, meta: RecordingMeta): void {
    for (const [name, value] of Object.entries(meta)) {
      const el = container.querySelector<HTMLInputElement>(`[name="${name}"]`);
      if (el) el.value = value;
    }
  }

  private async saveSelectedMeta(meta: RecordingMeta): Promise<void> {
    if (!this.selected) return;
    this.selected = { ...this.selected, meta };
    this.exportCache = null;
    this.renderDetailHead();
    try {
      await this.store.updateMeta(this.selected.id, meta);
      await this.refreshList();
    } catch {
      this.status('Änderung konnte nicht gespeichert werden.');
    }
  }

  // --- list and detail ------------------------------------------------------------------

  private async refreshList(): Promise<void> {
    this.summaries = await this.store.list();
    this.renderList();
  }

  private renderList(): void {
    $('rec-empty').hidden = this.summaries.length > 0;
    $('rec-list').replaceChildren(
      ...this.summaries.map((s) => {
        const li = document.createElement('li');
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'rec-item';
        if (this.selected?.id === s.id) b.setAttribute('aria-current', 'true');
        const title = document.createElement('span');
        title.className = 'rec-item-title';
        title.textContent = displayTitle(s);
        if (s.recovered) {
          const tag = document.createElement('span');
          tag.className = 'rec-tag';
          tag.textContent = 'wiederhergestellt';
          title.append(tag);
        }
        const dur = document.createElement('span');
        dur.className = 'rec-item-duration';
        dur.textContent = formatDuration(s.durationMs);
        const meta = document.createElement('span');
        meta.className = 'rec-item-meta';
        const kind = RECORDING_KINDS.find(([k]) => k === s.kind)?.[1];
        meta.textContent = [new Date(s.createdAt).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' }), `${s.noteCount} Noten`, s.kind ? kind : '']
          .filter(Boolean)
          .join(' · ');
        b.append(title, dur, meta);
        b.addEventListener('click', () => void this.select(s.id));
        li.append(b);
        return li;
      }),
    );
  }

  private async select(id: string): Promise<void> {
    this.player.reset();
    this.seekTo = 0;
    this.selected = await this.store.get(id);
    this.exportCache = null;
    $('rec-export-status').textContent = '';
    this.renderDetail();
    this.renderList();
  }

  private renderDetail(): void {
    const rec = this.selected;
    $('rec-detail').hidden = !rec;
    if (!rec) return;
    this.renderDetailHead();
    this.fillMetaForm($('rec-detail-form'), rec.meta);
    this.renderOutputs();
    this.renderPlayButton();
    this.renderPosition(0);
  }

  private renderDetailHead(): void {
    const rec = this.selected;
    if (!rec) return;
    $('rec-detail-title').textContent = displayTitle({ title: rec.meta.title, createdAt: rec.createdAt });
    const notes = rec.events.filter((e) => e.type === 'on').length;
    $('rec-detail-sub').textContent = [
      new Date(rec.createdAt).toLocaleString('de-DE', { dateStyle: 'full', timeStyle: 'short' }),
      formatDuration(rec.durationMs),
      `${notes} Noten`,
      rec.markers.length ? `${rec.markers.length} Marker` : '',
      rec.metronome.length ? `Metronom ${rec.metronome[0].bpm} bpm` : '',
    ]
      .filter(Boolean)
      .join(' · ');
  }

  private async deleteSelected(): Promise<void> {
    const rec = this.selected;
    if (!rec) return;
    if (!window.confirm(`Aufnahme „${displayTitle({ title: rec.meta.title, createdAt: rec.createdAt })}“ wirklich löschen? Das lässt sich nicht rückgängig machen.`)) return;
    this.player.reset();
    await this.store.delete(rec.id);
    this.selected = null;
    this.renderDetail();
    await this.refreshList();
    this.status('Aufnahme gelöscht.');
  }

  // --- playback -------------------------------------------------------------------------

  private renderOutputs(): void {
    const select = $<HTMLSelectElement>('rec-output');
    const outputs = this.deps.midi.outputs();
    select.replaceChildren(new Option('Klavierklang (Browser)', 'audio'), ...outputs.map((o) => new Option(`MIDI: ${o.name ?? 'Ausgang'}`, o.name ?? o.id)));
    const wanted = [...select.options].some((o) => o.value === this.settings.output) ? this.settings.output : 'audio';
    select.value = wanted;
  }

  private target(): PlaybackTarget {
    const value = $<HTMLSelectElement>('rec-output').value;
    const output = this.deps.midi.outputs().find((o) => (o.name ?? o.id) === value);
    return output ? { kind: 'midi', output } : { kind: 'audio' };
  }

  private async togglePlay(): Promise<void> {
    if (!this.selected) return;
    if (this.player.isPlaying()) {
      this.player.stop();
      this.seekTo = this.player.position();
    } else {
      if (this.isRecording()) {
        this.status('Während einer Aufnahme ist keine Wiedergabe möglich.');
        return;
      }
      const from = this.seekTo >= this.selected.durationMs ? 0 : this.seekTo;
      await this.player.play(this.selected, this.target(), from);
    }
    this.renderPlayButton();
  }

  private onPlaybackEnd(): void {
    this.seekTo = 0;
    this.renderPlayButton();
    this.renderPosition(0);
  }

  private renderPlayButton(): void {
    $('rec-play').textContent = this.player.isPlaying() ? 'Pause' : 'Abspielen';
  }

  private renderPosition(ms: number): void {
    const rec = this.selected;
    if (!rec) return;
    $<HTMLInputElement>('rec-seek').value = String(rec.durationMs ? Math.round((ms / rec.durationMs) * 1000) : 0);
    $('rec-pos').textContent = `${formatDuration(ms)} / ${formatDuration(rec.durationMs)}`;
  }

  // --- export --------------------------------------------------------------------------

  private bundle(): ReturnType<typeof buildExport> | null {
    const rec = this.selected;
    if (!rec) return null;
    const version = JSON.stringify(rec.meta) + rec.markers.length;
    if (this.exportCache?.id !== rec.id || this.exportCache.version !== version) {
      this.exportCache = { id: rec.id, version, bundle: buildExport(rec) };
    }
    return this.exportCache.bundle;
  }

  private async copySummary(): Promise<void> {
    const b = this.bundle();
    if (!b) return;
    const text = b.markdown();
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      // Fallback for browsers without clipboard permission.
      const area = document.createElement('textarea');
      area.value = text;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.append(area);
      area.select();
      ok = document.execCommand('copy');
      area.remove();
    }
    $('rec-export-status').textContent = ok
      ? `Zusammenfassung kopiert (${text.length.toLocaleString('de-DE')} Zeichen) – jetzt einfach in den Chat einfügen. Für Details das JSON mitschicken.`
      : 'Kopieren nicht möglich – bitte „Markdown“ herunterladen.';
  }

  private download(kind: 'md' | 'json' | 'mid' | 'zip'): void {
    const b = this.bundle();
    if (!b) return;
    const [data, type] =
      kind === 'md' ? [b.markdown(), 'text/markdown;charset=utf-8']
      : kind === 'json' ? [b.json(), 'application/json']
      : kind === 'mid' ? [b.midi(), 'audio/midi']
      : [b.zip(), 'application/zip'];
    const blob = new Blob([data as BlobPart], { type });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${b.baseName}.${kind}`;
    document.body.append(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    $('rec-export-status').textContent = `${a.download} heruntergeladen.`;
  }

  // --- rendering -----------------------------------------------------------------------

  private status(text: string): void {
    $('rec-status').textContent = text;
  }

  private renderRecorder(): void {
    const state = this.recorder.getState();
    const card = $('recording-card');
    card.classList.toggle('armed', state === 'armed');
    card.classList.toggle('recording', state === 'recording');
    $('rec-toggle').setAttribute('aria-pressed', String(state !== 'idle'));
    $('rec-toggle-label').textContent = state === 'idle' ? 'Aufnahme starten' : 'Aufnahme stoppen';
    $<HTMLButtonElement>('rec-marker').disabled = state !== 'recording';
    $('rec-indicator').hidden = state !== 'recording';
    $('rec-draft').querySelector('summary')!.firstChild!.textContent = state === 'idle' ? 'Angaben zur nächsten Aufnahme ' : 'Angaben zur laufenden Aufnahme ';
    if (state === 'idle' && !$('rec-status').textContent) this.status('Bereit. Starte mit dem Button oder R.');
    this.renderClock();
  }

  private renderClock(): void {
    const text = formatDuration(this.recorder.elapsed());
    $('rec-time').textContent = text;
    $('rec-indicator-time').textContent = text;
    if (this.recorder.getState() === 'recording' && this.recorder.silenceExceeded()) void this.stop(true);
  }
}
