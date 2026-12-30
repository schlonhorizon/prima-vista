import type { ControlEvent, ControlListener, NoteEvent, NoteListener } from './types';

/** Merges all input sources into one note stream and tracks held keys. */
export class InputHub {
  private listeners = new Set<NoteListener>();
  private held = new Map<number, number>(); // midi -> number of sources holding it
  private pedalListeners = new Set<(down: boolean) => void>();
  private pedal = false;

  private controlListeners = new Set<ControlListener>();

  /** Any control message (all controllers, pitch bend, program change). */
  emitControl(event: ControlEvent): void {
    this.controlListeners.forEach((l) => l(event));
    if (event.type === 'cc' && event.controller === 64) this.emitPedal(event.value >= 64);
  }

  onControl(listener: ControlListener): () => void {
    this.controlListeners.add(listener);
    return () => this.controlListeners.delete(listener);
  }

  /** Sustain pedal (MIDI controller 64). */
  emitPedal(down: boolean): void {
    if (down === this.pedal) return;
    this.pedal = down;
    this.pedalListeners.forEach((l) => l(down));
  }

  isPedalDown(): boolean {
    return this.pedal;
  }

  onPedal(listener: (down: boolean) => void): () => void {
    this.pedalListeners.add(listener);
    return () => this.pedalListeners.delete(listener);
  }

  emit(event: NoteEvent): void {
    const count = this.held.get(event.midi) ?? 0;
    if (event.type === 'on') this.held.set(event.midi, count + 1);
    else if (count <= 1) this.held.delete(event.midi);
    else this.held.set(event.midi, count - 1);
    this.listeners.forEach((l) => l(event));
  }

  subscribe(listener: NoteListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  isHeld(midi: number): boolean {
    return this.held.has(midi);
  }

  heldNotes(): number[] {
    return [...this.held.keys()].sort((a, b) => a - b);
  }
}
