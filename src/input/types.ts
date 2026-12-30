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
