import { germanName, midiToPitch, toMidi } from '../core/pitch';
import type { KeyValueStorage } from '../core/storage';
import { ChordExercise } from '../exercises/chords';
import { IntervalExercise } from '../exercises/intervals';
import { checkKeyAnswer, KeyQuizExercise } from '../exercises/keyQuiz';
import { RhythmExercise } from '../exercises/rhythm';
import { ADAPTIVE_STRENGTHS, adaptiveModifier } from '../exercises/adaptive';
import { CHORD_SYMBOL_ID, ChordSymbolExercise, chordSymbolItemKey, unlockedLevel } from '../exercises/chordSymbols';
import { CHORD_SYMBOL_TYPES } from '../theory/chordSymbols';
import { AudioEngine } from '../audio/audioEngine';
import { KeyContext } from '../exercises/keyContext';
import { WeightedSelector } from '../exercises/selection';
import { SingleNoteExercise } from '../exercises/singleNote';
import { taskPitches, type Exercise, type Task } from '../exercises/types';
import { ComputerKeyboardInput, OCTAVE_DOWN_CODE, OCTAVE_UP_CODE, PIANO_CODES } from '../input/computerKeyboard';
import { InputHub } from '../input/inputHub';
import { MidiInput, type MidiStatus } from '../input/midiInput';
import { MODES, type PracticeModeId } from '../modes';
import { StaffRenderer } from '../render/staffRenderer';
import { effectiveRange, loadSettings, saveSettings, type Settings } from '../settings';
import { StatsStore } from '../stats/statsStore';
import { fifthsOf, germanKeyName } from '../theory/key';
import { Trainer, type Slip, type TaskResult } from '../trainer/trainer';
import { KNOWLEDGE } from '../knowledge/providers';
import { KeyQuizPanel } from './keyQuizPanel';
import { ChordSymbolView } from './chordSymbolView';
import { KnowledgeUi } from './knowledgeUi';
import { FreePlayView } from './freePlayView';
import { RecordingUi } from './recordingUi';
import { RhythmUi } from './rhythmUi';
import { OnScreenKeyboard } from './onScreenKeyboard';
import { SettingsForm } from './settingsForm';
import { isTypingTarget, labelShortcutHints, matches, SHORTCUTS, type ShortcutId } from './shortcuts';
import { StatsTable } from './statsTable';

function $<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
}

interface SessionStats {
  correct: number;
  wrong: number;
  timeSum: number;
  timeCount: number;
}

/** Settings that only change the display, not the exercise. */
const DISPLAY_ONLY: ReadonlyArray<keyof Settings> = [
  'showNoteNames',
  'showComputerKeys',
  'selectionMode',
  'autoExplain',
  'computerPiano',
  // Read at the next task / next answer; changing them must not replace the current task.
  'pauseAfterCorrectMs',
  'retryUntilCorrect',
];

export class App {
  private settings: Settings;
  private hub = new InputHub();
  private stats: StatsStore;
  private midi = new MidiInput(this.hub);
  private computerKeys: ComputerKeyboardInput;
  private keyboard: OnScreenKeyboard;
  private staff: StaffRenderer;
  private statsTable: StatsTable;
  private keyContext: KeyContext;
  private exercises: Partial<Record<PracticeModeId, Exercise>>;
  private trainer: Trainer;
  private form!: SettingsForm;
  private keyQuiz!: KeyQuizPanel;
  private knowledge!: KnowledgeUi;
  private rhythm!: RhythmUi;
  private freePlay!: FreePlayView;
  private recording!: RecordingUi;
  private audio = new AudioEngine();
  private chordView = new ChordSymbolView();
  private symbolLevelBefore = 1;
  private session: SessionStats = { correct: 0, wrong: 0, timeSum: 0, timeCount: 0 };

  private feedbackEl = $('feedback');
  private detailEl = $('feedback-detail');

  constructor(private storage: KeyValueStorage) {
    this.settings = loadSettings(storage);
    this.stats = new StatsStore(storage);
    const range = effectiveRange(this.settings);
    const middle = Math.round((toMidi(range.low) + toMidi(range.high)) / 2);
    this.computerKeys = new ComputerKeyboardInput(this.hub, midiToPitch(middle).octave);
    this.keyboard = new OnScreenKeyboard($('keyboard'), this.hub);
    this.staff = new StaffRenderer($('staff'));
    this.statsTable = new StatsTable($('stats-groups'), this.stats);
    this.keyContext = new KeyContext(() => this.settings.key);

    // Later: add an adaptive modifier computed from this.stats (ROADMAP Teil 6).
    const selector = () => new WeightedSelector();
    const common = () => ({
      staff: this.settings.staff,
      range: effectiveRange(this.settings),
      weighting: this.settings.weighting,
    });
    this.exercises = {
      notes: new SingleNoteExercise(
        () => ({ ...common(), mode: this.settings.staff, accidentals: this.settings.accidentals }),
        selector(),
      ),
      intervals: new IntervalExercise(
        () => ({ ...common(), settings: this.settings.intervals, chordWindowMs: this.settings.chordWindowMs }),
        this.keyContext,
        selector(),
      ),
      chords: new ChordExercise(
        () => ({ ...common(), settings: this.settings.chords, chordWindowMs: this.settings.chordWindowMs }),
        this.keyContext,
        selector(),
        () => Object.keys(this.stats.allItems()),
      ),
      keys: new KeyQuizExercise(() => ({ staff: this.settings.staff, settings: this.settings.keyQuiz }), selector()),
      chordsymbols: new ChordSymbolExercise(
        () => this.settings.chordSymbols,
        this.stats,
        new WeightedSelector({
          modifiers: [
            adaptiveModifier(
              this.stats,
              () => CHORD_SYMBOL_TYPES.map(chordSymbolItemKey),
              () => (this.settings.chordSymbols.adaptive ? ADAPTIVE_STRENGTHS[this.settings.chordSymbols.adaptiveStrength] : null),
            ),
          ],
        }),
        () => this.settings.chordWindowMs,
      ),
      // Rhythm patterns repeat naturally (quarter, quarter …), so no repeat avoidance.
      rhythm: new RhythmExercise(() => this.settings.rhythm, new WeightedSelector({ avoidRepeat: false })),
    };
    this.trainer = new Trainer(
      this.exercise(),
      this.hub,
      this.stats,
      {
        onTask: (task) => this.showTask(task),
        onResult: (result) => this.showResult(result),
        onSlip: (slip) => this.showSlip(slip),
      },
      {},
      {
        retryUntilCorrect: (task) =>
          task.exerciseId === CHORD_SYMBOL_ID ? this.settings.chordSymbols.retryUntilCorrect : this.settings.retryUntilCorrect,
        pauseAfterCorrectMs: () => this.settings.pauseAfterCorrectMs,
      },
    );
  }

  start(): void {
    this.midi.onStatusChange((s) => this.renderMidiStatus(s));
    void this.midi.start();

    this.computerKeys.attach();
    this.computerKeys.onChange(() => this.updateKeyboardLabels());
    for (const [id, delta] of [['octave-down', -1], ['octave-up', 1]] as const) {
      $(id).addEventListener('click', (e) => {
        (e.currentTarget as HTMLElement).blur();
        this.computerKeys.setOctave(this.computerKeys.getOctave() + delta);
      });
    }
    this.setupSelection();
    this.setupShortcuts();
    this.freePlay = new FreePlayView(this.hub, () => this.settings.freePlay);
    this.recording = new RecordingUi({
      hub: this.hub,
      audio: this.audio,
      midi: this.midi,
      storage: this.storage,
      freePlay: this.freePlay,
      isFreePlay: () => this.isFreePlay(),
    });
    this.rhythm = new RhythmUi(this.hub, this.audio, this.trainer, () => this.settings.rhythm, (latencyMs) =>
      this.commit({ ...this.settings, rhythm: { ...this.settings.rhythm, latencyMs } }),
    );
    this.knowledge = new KnowledgeUi({
      trainer: this.trainer,
      autoExplain: () => this.settings.autoExplain,
      currentLesson: () => (this.isFreePlay() ? 'lessons/freeplay' : (KNOWLEDGE[this.exercise().id]?.lesson ?? null)),
    });
    this.keyQuiz = new KeyQuizPanel(
      $('key-quiz'),
      ({ major, minor }) => {
        const task = this.trainer.currentTask();
        if (!task || task.answer !== 'choice' || !task.key) return;
        this.trainer.answerChoice(checkKeyAnswer(task, major, minor), `${germanKeyName(major)} / ${germanKeyName(minor)}`);
      },
      () => this.commit({ ...this.settings, keyQuiz: { ...this.settings.keyQuiz, showCircle: !this.settings.keyQuiz.showCircle } }),
    );

    this.form = new SettingsForm($<HTMLFormElement>('settings'), {
      get: () => this.settings,
      change: (next) => this.commit(next),
      rangeInfo: () => this.rangeInfo(),
      unlockedSymbolLevel: () => unlockedLevel(this.stats),
    });
    $('reset-stats').addEventListener('click', () => {
      if (window.confirm('Gesamte Statistik (alle Modi) wirklich löschen?')) this.stats.reset();
    });
    this.stats.onChange(() => this.renderStatsTable());

    this.renderModes();
    this.applySettings();
    this.renderSession();
    if (this.isFreePlay()) this.enterFreePlay();
    else this.trainer.next();

    let lastWidth = window.innerWidth;
    window.addEventListener('resize', () => {
      if (window.innerWidth === lastWidth) return;
      lastWidth = window.innerWidth;
      const task = this.trainer.currentTask();
      if (this.isFreePlay()) this.freePlay.refresh();
      else if (task?.info?.kind === 'rhythm') this.rhythm.redraw();
      else if (task) this.staff.render(task.layout, task.steps, 'none', task.key);
    });
  }

  private isFreePlay(): boolean {
    return this.settings.practice === 'freeplay';
  }

  /** Free playing: no tasks – the trainer pauses, the live analysis takes the sheet. */
  private enterFreePlay(): void {
    this.trainer.pause();
    this.rhythm.show(null);
    this.knowledge.clearTask();
    this.keyboard.setSelectionMode(false);
    for (const id of ['rhythm-card', 'key-quiz', 'chord-result', 'selection-bar', 'session', 'stats-panel']) $(id).hidden = true;
    $('keyboard-card').hidden = false;
    $('task-caption').textContent = '';
    this.feedbackEl.textContent = '';
    this.detailEl.textContent = '';
    $('skip-button').hidden = true;
    this.freePlay.show();
    this.recording.show(true);
  }

  private leaveFreePlay(): void {
    this.freePlay.hide();
    this.recording.show(false);
    $('session').hidden = false;
    $('stats-panel').hidden = false;
    $('skip-button').hidden = false;
  }

  private exercise(): Exercise {
    return this.exercises[this.settings.practice] ?? this.exercises.notes!;
  }

  // --- Modes -------------------------------------------------------------

  private renderModes(): void {
    const nav = $('modes');
    nav.replaceChildren(
      ...MODES.map((mode) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'mode';
        button.textContent = mode.label;
        button.dataset.mode = mode.id;
        if (!mode.ready || (!this.exercises[mode.id] && mode.id !== 'freeplay')) {
          button.disabled = true;
          button.classList.add('planned');
          button.title = 'In Planung – siehe Roadmap';
        } else {
          button.addEventListener('click', () => {
            button.blur(); // keep the space bar free for confirming a selection
            this.selectMode(mode.id);
          });
        }
        return button;
      }),
    );
    this.updateModeNav();
  }

  private updateModeNav(): void {
    $('modes').querySelectorAll<HTMLButtonElement>('.mode').forEach((b) => {
      const active = b.dataset.mode === this.settings.practice;
      b.classList.toggle('active', active);
      if (active) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    });
  }

  private selectMode(mode: PracticeModeId): void {
    if (mode === this.settings.practice) return;
    this.commit({ ...this.settings, practice: mode });
  }

  // --- Trainer callbacks -------------------------------------------------

  private showTask(task: Task): void {
    const rhythm = task.info?.kind === 'rhythm';
    $('rhythm-card').hidden = !rhythm;
    this.rhythm.show(rhythm ? task : null);
    const symbol = task.exerciseId === CHORD_SYMBOL_ID;
    if (symbol) {
      this.chordView.show(task);
      this.symbolLevelBefore = unlockedLevel(this.stats);
    } else {
      $('chord-result').hidden = true;
      if (!rhythm) this.staff.render(task.layout, task.steps, 'none', task.key);
    }
    // Name the key for playing tasks; for choice tasks the key is the question.
    $('task-caption').textContent = task.key && task.answer === 'play' ? germanKeyName(task.key) : '';
    this.feedbackEl.textContent = task.message ?? '';
    this.feedbackEl.className = 'feedback';
    this.detailEl.textContent = '';
    const quiz = task.exerciseId === this.exercises.keys?.id;
    $('key-quiz').hidden = !quiz;
    $('keyboard-card').hidden = quiz || rhythm;
    if (quiz) this.keyQuiz.reset();
    const multi = task.answer === 'play' && taskPitches(task).length > 1;
    this.keyboard.setSelectionMode(this.settings.selectionMode && multi);
    $('selection-bar').hidden = !this.keyboard.isSelecting();
    this.knowledge.onTask(task);
  }

  private showResult(r: TaskResult): void {
    const { task } = r;
    if (task.info?.kind === 'rhythm') return this.showRhythmResult(r);
    const symbol = task.exerciseId === CHORD_SYMBOL_ID;
    if (symbol) this.chordView.showResult(r);
    else this.staff.render(task.layout, task.steps, r.skipped ? 'none' : r.correct ? 'correct' : 'wrong', task.key);
    const time = r.reactionMs !== null ? ` · ${formatMs(r.reactionMs)}` : '';
    const names = (midis: readonly number[]) => midis.map((m) => germanName(midiToPitch(m))).join(', ');
    if (r.skipped) {
      this.feedbackEl.textContent = `Übersprungen – Lösung: ${task.label}`;
      this.feedbackEl.className = 'feedback skipped';
      this.detailEl.textContent = task.detail ?? '';
      r.expected.forEach((m) => this.keyboard.flash(m, 'hint', 2400));
    } else if (r.correct) {
      this.session.correct++;
      if (r.reactionMs !== null) {
        this.session.timeSum += r.reactionMs;
        this.session.timeCount++;
      }
      const how = r.corrected ? ' (nach Korrektur)' : r.assisted ? ' (mit Tipp)' : '';
      this.feedbackEl.textContent = `Richtig${how}: ${task.label}${time}`;
      this.feedbackEl.className = 'feedback correct';
      this.detailEl.textContent = task.detail ?? '';
      r.expected.forEach((m) => this.keyboard.flash(m, 'correct', 600));
    } else {
      this.session.wrong++;
      const parts: string[] = [];
      if (task.detail) parts.push(task.detail);
      if (r.answerText) parts.push(`deine Antwort: ${r.answerText}`);
      if (r.timeout) parts.push('nicht alle Töne im Zeitfenster');
      const partlyRight = r.played.some((m) => r.expected.includes(m)) || r.timeout;
      if (!partlyRight && r.played.length > 0) parts.push(`gespielt: ${names(r.played)}`);
      else {
        if (r.missing.length > 0) parts.push(`fehlt: ${names(r.missing)}`);
        if (r.extra.length > 0) parts.push(`zu viel: ${names(r.extra)}`);
      }
      this.feedbackEl.textContent = `Falsch – gesucht: ${task.label}`;
      this.feedbackEl.className = 'feedback wrong';
      this.detailEl.textContent = parts.join(' · ');
      r.played.filter((m) => !r.expected.includes(m)).forEach((m) => this.keyboard.flash(m, 'wrong', 1200));
      r.expected.forEach((m) => this.keyboard.flash(m, 'hint', 2400));
    }
    if (symbol) {
      // Tones, formula and mistakes are shown in the result panel.
      this.detailEl.textContent = '';
      const unlocked = unlockedLevel(this.stats);
      if (!this.settings.chordSymbols.unlockAll && unlocked > this.symbolLevelBefore) {
        this.detailEl.textContent = `Level ${unlocked} freigeschaltet – in den Einstellungen wählbar.`;
        this.form.updateSymbolLevels();
      }
    }
    this.keyboard.clearSelection();
    this.knowledge.onResult(task);
    if (task.exerciseId === this.exercises.keys?.id && task.key) this.keyQuiz.showSolution(fifthsOf(task.key));
    $('m-last').textContent = r.reactionMs !== null ? formatMs(r.reactionMs) : '–';
    this.renderSession();
  }

  /** Retry mode: a wrong key is only marked; the task stays on screen. */
  private showSlip(slip: Slip): void {
    slip.extra.forEach((m) => this.keyboard.flash(m, 'wrong', 700));
    const info = slip.task.info;
    let hint = 'Nicht ganz – probier weiter.';
    if (slip.bassWrong) {
      hint = info?.kind === 'chordsym' && info.type.bassInterval
        ? 'Alle Töne stimmen – jetzt noch den Basston nach unten.'
        : 'Alle Töne stimmen – jetzt noch den Grundton nach unten.';
    }
    this.feedbackEl.textContent = hint;
    this.feedbackEl.className = 'feedback retry';
    this.detailEl.textContent = 'Überspringen mit → oder dem Button, falls du nicht weiterkommst.';
  }

  /** Rhythm: the notation with per-note marks is drawn by RhythmUi. */
  private showRhythmResult(r: TaskResult): void {
    const assisted = r.assisted ? ' (mit Tipp)' : '';
    if (r.skipped) {
      this.rhythm.abort();
      this.feedbackEl.textContent = 'Übersprungen – so wird gezählt:';
      this.feedbackEl.className = 'feedback skipped';
    } else if (r.correct) {
      this.session.correct++;
      this.feedbackEl.textContent = `Richtig${assisted}: ${r.answerText}`;
      this.feedbackEl.className = 'feedback correct';
    } else {
      this.session.wrong++;
      this.feedbackEl.textContent = `Noch nicht ganz${assisted}: ${r.answerText}`;
      this.feedbackEl.className = 'feedback wrong';
    }
    this.detailEl.textContent = `Zählen: ${r.task.detail ?? ''}`;
    this.knowledge.onResult(r.task);
    $('m-last').textContent = '–';
    this.renderSession();
  }

  // --- Selection mode (on-screen keyboard, several notes) -----------------

  private setupSelection(): void {
    const confirm = $<HTMLButtonElement>('confirm-selection');
    this.keyboard.onSelectionChange((selected) => (confirm.disabled = selected.length === 0));
    confirm.addEventListener('click', () => this.keyboard.confirmSelection());
  }

  // --- Keyboard shortcuts (one handler for the whole app) ----------------

  private setupShortcuts(): void {
    labelShortcutHints();
    $('skip-button').addEventListener('click', () => this.trainer.skip());
    $('shortcuts-button').addEventListener('click', () => this.openShortcuts());
    $('shortcuts-close').addEventListener('click', () => $<HTMLDialogElement>('shortcuts-dialog').close());
    window.addEventListener('keydown', (e) => this.onShortcut(e));
  }

  private onShortcut(e: KeyboardEvent): void {
    if (isTypingTarget(e) || $<HTMLDialogElement>('shortcuts-dialog').open) return;
    if (this.knowledge.isDialogOpen()) return; // the lesson dialog handles Esc itself
    const target = e.target as HTMLElement | null;
    const onButton = target?.tagName === 'BUTTON' || target?.tagName === 'SUMMARY';
    const run = (id: ShortcutId, action: () => boolean | void) => {
      if (!matches(e, id)) return false;
      if (action() !== false) e.preventDefault();
      return true;
    };
    run('tip', () => this.knowledge.showTip()) ||
      run('explain', () => this.knowledge.toggleExplanation()) ||
      run('lesson', () => this.knowledge.openLesson()) ||
      run('skip', () => this.trainer.skip()) ||
      run('record', () => this.recording.toggleShortcut()) ||
      run('marker', () => this.recording.markerShortcut()) ||
      run('help', () => this.openShortcuts()) ||
      run('close', () => this.knowledge.closeCard()) ||
      (!onButton && run('next', () => this.knowledge.continueIfHeld())) ||
      (!onButton && run('confirm', () => {
        if (this.rhythm.isActive()) {
          if (!e.repeat) this.rhythm.input(e.timeStamp || performance.now());
          return;
        }
        if (!this.keyboard.isSelecting()) return false;
        this.keyboard.confirmSelection();
      }));
  }

  private openShortcuts(): void {
    const label = (code: string) => this.computerKeys.keyLabel(code);
    const white = ['KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyG', 'KeyH', 'KeyJ', 'KeyK', 'KeyL', 'Semicolon', 'Quote'];
    const black = PIANO_CODES.filter((c) => !white.includes(c) && c !== OCTAVE_DOWN_CODE && c !== OCTAVE_UP_CODE);
    const rows: [string[], string][] = [
      ...(['tip', 'explain', 'lesson', 'skip', 'record', 'marker', 'next', 'confirm', 'close', 'help'] as const).map(
        (id) => [[SHORTCUTS[id].display], SHORTCUTS[id].description] as [string[], string],
      ),
      [[label(OCTAVE_DOWN_CODE), label(OCTAVE_UP_CODE)], 'Oktave der Computertastatur tiefer / höher'],
      [white.map(label), 'Weiße Klaviertasten'],
      [black.map(label), 'Schwarze Klaviertasten'],
    ];
    $('shortcuts-list').replaceChildren(
      ...rows.flatMap(([keys, text]) => {
        const dt = document.createElement('dt');
        for (const part of keys) {
          const kbd = document.createElement('kbd');
          kbd.textContent = part;
          dt.append(kbd, ' ');
        }
        const dd = document.createElement('dd');
        dd.textContent = text;
        return [dt, dd];
      }),
    );
    $<HTMLDialogElement>('shortcuts-dialog').showModal();
  }

  // --- Rendering ---------------------------------------------------------

  private renderSession(): void {
    const s = this.session;
    const total = s.correct + s.wrong;
    $('m-correct').textContent = String(s.correct);
    $('m-wrong').textContent = String(s.wrong);
    $('m-rate').textContent = total > 0 ? `${Math.round((s.correct / total) * 100)} %` : '–';
    $('m-avg').textContent = s.timeCount > 0 ? formatMs(s.timeSum / s.timeCount) : '–';
  }

  private renderMidiStatus(status: MidiStatus): void {
    const el = $('midi-status');
    let cls = 'info';
    let text: string;
    switch (status.state) {
      case 'pending':
        text = 'MIDI wird gesucht …';
        break;
      case 'connected':
        cls = 'ok';
        text = `MIDI verbunden: ${status.devices.join(', ')}`;
        break;
      case 'no-devices':
        text = 'Kein MIDI-Gerät gefunden – schließe dein Keyboard per USB an. Bis dahin klappt alles mit Maus oder Computertastatur.';
        break;
      case 'denied':
        text = 'MIDI-Zugriff nicht erlaubt – spiel einfach mit Maus oder Computertastatur.';
        break;
      case 'unsupported':
        text = status.insecure
          ? 'MIDI braucht HTTPS oder localhost – spiel einfach mit Maus oder Computertastatur.'
          : 'Dieser Browser unterstützt kein Web MIDI (z. B. Chrome oder Edge verwenden) – Maus und Computertastatur funktionieren trotzdem.';
        break;
    }
    el.className = `midi-status ${cls}`;
    el.innerHTML = '<span class="dot"></span>';
    el.append(text);
  }

  private renderStatsTable(): void {
    this.statsTable.render(this.exercise().statsGroups());
  }

  private updateKeyboardLabels(): void {
    $('pc-octave').textContent = String(this.computerKeys.getOctave());
    $('octave-hint').textContent =
      `Tasten ${this.computerKeys.keyLabel('KeyA')}–${this.computerKeys.keyLabel('KeyK')}, ` +
      `Oktave mit ${this.computerKeys.keyLabel(OCTAVE_DOWN_CODE)} / ${this.computerKeys.keyLabel(OCTAVE_UP_CODE)}`;
    this.keyboard.setLabels({
      noteNames: this.settings.showNoteNames,
      computerKeys: this.settings.showComputerKeys ? this.computerKeys.labelsByMidi() : null,
    });
  }

  private rangeInfo(): string {
    const range = effectiveRange(this.settings);
    return (
      `Geübt wird ${germanName(range.low)}–${germanName(range.high)}. ` +
      'Mehr als 4 Hilfslinien werden mit 8va/8vb notiert.'
    );
  }

  // --- Settings ----------------------------------------------------------

  private commit(next: Settings): void {
    const exerciseKey = (s: Settings) => {
      const copy: Partial<Settings> = { ...s };
      for (const k of DISPLAY_ONLY) delete copy[k];
      return JSON.stringify({
        ...copy,
        keyQuiz: { ...s.keyQuiz, showCircle: null },
        rhythm: { ...s.rhythm, sound: null, volume: null, latencyMs: null },
      });
    };
    const modeChanged = next.practice !== this.settings.practice;
    const exerciseChanged = exerciseKey(next) !== exerciseKey(this.settings);
    this.settings = next;
    saveSettings(this.storage, next);
    this.applySettings();
    if (this.isFreePlay()) {
      if (modeChanged) this.enterFreePlay();
      else this.freePlay.refresh();
      return;
    }
    if (modeChanged && this.freePlay.isActive()) this.leaveFreePlay();
    if (modeChanged) this.trainer.setExercise(this.exercise());
    else if (exerciseChanged) this.trainer.next();
    else {
      // Display-only change: re-evaluate the selection mode for the current task.
      const task = this.trainer.currentTask();
      if (task && !this.trainer.isWaiting() && task.info?.kind !== 'rhythm') this.showTask(task);
    }
  }

  private applySettings(): void {
    const range = effectiveRange(this.settings);
    // Chord symbols are played anywhere: show C3–B5 on the on-screen keyboard.
    if (this.settings.practice === 'chordsymbols') this.keyboard.setRange(48, 83);
    // Free playing: the whole piano.
    else if (this.isFreePlay()) this.keyboard.setRange(21, 108);
    else this.keyboard.setRange(toMidi(range.low), toMidi(range.high));
    this.updateKeyboardLabels();
    this.updateModeNav();
    this.keyQuiz.setCircleVisible(this.settings.keyQuiz.showCircle);
    this.computerKeys.setEnabled(this.settings.computerPiano);
    this.knowledge.updateButtons();
    this.form.showFor(this.settings.practice);
    this.form.updateRangeInfo();
    this.renderStatsTable();
  }
}

function formatMs(ms: number): string {
  return ms < 10000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}
