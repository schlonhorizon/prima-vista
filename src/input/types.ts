export type InputSourceKind = 'midi' | 'screen' | 'computer';

export interface NoteEvent {
  readonly type: 'on' | 'off';
  readonly midi: number;
  readonly velocity: number;
  /** Event time in the performance.now() time base. */
  readonly time: number;
  readonly source: InputSourceKind;
  /** MIDI channel 0–15 (MIDI only); a split keyboard sends its zones on different channels. */
  readonly channel?: number;
}

export type NoteListener = (event: NoteEvent) => void;

/** Non-note MIDI messages: control change (incl. sustain pedal CC 64), pitch bend, program change. */
export type ControlEvent =
  | { readonly type: 'cc'; readonly controller: number; readonly value: number; readonly channel: number; readonly time: number }
  | { readonly type: 'pitchbend'; readonly value: number; readonly channel: number; readonly time: number }
  | { readonly type: 'program'; readonly value: number; readonly channel: number; readonly time: number };

export type ControlListener = (event: ControlEvent) => void;
