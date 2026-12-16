export type Hand = "R" | "L";
export type HandChoice = Hand | "all";
export interface NoteEvent {
  n: number;
  t: number;
  d: number;
  hand: Hand;
  f: number;
}
export interface Piece {
  id: string;
  name: string;
  desc: string;
  level: string;
  kind: "lesson" | "song";
  events: NoteEvent[];
  guide?: string;
  tip?: string;
  defaultHand?: HandChoice;
  clef?: "treble" | "bass" | "grand" | "auto";
  timeSignature?: string;
  keySignature?: string;
}
export type Quality =
  "maj" | "min" | "dim" | "aug" | "sus2" | "sus4" | "dom7" | "maj7" | "min7";
export interface ChordStep {
  r: number;
  q: Quality;
  i: number;
}
export interface ChordLesson {
  title: string;
  text: string;
  tip: string;
  hand?: Hand;
  steps: ChordStep[] | null;
}
export type Evidence = "screen" | "midi" | "microphone" | "self" | "legacy";
