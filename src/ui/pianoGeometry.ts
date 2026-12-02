import { isBlack } from "../theory";
export function keyboardLayout(lo: number, hi: number) {
  const notes = Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);
  const whites = notes.filter((n) => !isBlack(n));
  const width = 100 / whites.length;
  return notes.map((n) => {
    const index = whites.filter((x) => x < n).length,
      black = isBlack(n);
    const left = black ? index * width - width * 0.31 : index * width;
    const w = black ? width * 0.62 : width;
    return { n, black, left, width: w, center: left + w / 2 };
  });
}
export function exerciseRange(events: { n: number }[]): [number, number] {
  const notes = events.map((e) => e.n);
  return [
    Math.max(21, Math.min(48, Math.floor(Math.min(60, ...notes) / 12) * 12)),
    Math.min(108, Math.max(76, Math.ceil(Math.max(60, ...notes) / 12) * 12)),
  ];
}
export function waitTimeline<T extends { t: number; d: number }>(
  events: T[],
): T[] {
  let time = 0;
  return events.map((e) => {
    const result = { ...e, t: time };
    time += e.d;
    return result;
  });
}
export const advanceCursor = (
  cursor: number,
  target: number,
  seconds: number,
  bpm: number,
) =>
  cursor > target ? target : Math.min(target, cursor + (seconds * bpm) / 60);
