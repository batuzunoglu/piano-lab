import type { NoteEvent, Evidence, HandChoice } from "../types";
export interface PracticeState {
  position: number;
  correct: number;
  attempts: number;
  accepted: number[];
  heard: number | null;
  wrong: boolean;
  completed: boolean;
  evidence: Evidence;
}
export const initialPractice = (): PracticeState => ({
  position: 0,
  correct: 0,
  attempts: 0,
  accepted: [],
  heard: null,
  wrong: false,
  completed: false,
  evidence: "midi",
});
const rank: Record<Evidence, number> = {
  midi: 0,
  microphone: 1,
  screen: 2,
  self: 3,
  legacy: 4,
};
export const weakerEvidence = (a: Evidence, b: Evidence): Evidence =>
  rank[a] > rank[b] ? a : b;
export function press(
  s: PracticeState,
  events: NoteEvent[],
  n: number,
  source: Evidence,
): PracticeState {
  if (s.position >= events.length) return s;
  const right = n === events[s.position].n;
  const accepted = right
    ? [...new Set([...s.accepted, s.position])]
    : s.accepted;
  return {
    ...s,
    position: s.position + (right ? 1 : 0),
    correct: accepted.length,
    attempts: s.attempts + 1,
    accepted,
    heard: n,
    wrong: !right,
    completed: accepted.length === events.length,
    evidence: right ? weakerEvidence(s.evidence, source) : s.evidence,
  };
}
export function move(
  s: PracticeState,
  delta: number,
  length: number,
): PracticeState {
  return {
    ...s,
    position: Math.max(0, Math.min(length, s.position + delta)),
    completed: false,
    heard: null,
    wrong: false,
  };
}
export const heldChord = (wanted: number[], held: Set<number>) =>
  wanted.length === held.size && wanted.every((n) => held.has(n));
export const selectEvents = (events: NoteEvent[], hand: HandChoice) =>
  events
    .filter((e) => hand === "all" || e.hand === hand)
    .sort((a, b) => a.t - b.t || a.n - b.n);
export function playbackEvents(events: NoteEvent[], sequential: boolean) {
  let t = 0;
  return events.map((e) => {
    const x = { ...e, t: sequential ? t : e.t };
    t += e.d;
    return x;
  });
}
