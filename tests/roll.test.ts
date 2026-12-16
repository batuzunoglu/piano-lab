import { expect, it } from "vitest";
import {
  keyboardLayout,
  exerciseRange,
  waitTimeline,
  advanceCursor,
} from "../src/ui/pianoGeometry";
it("uses exact shared key centers, including black keys", () => {
  const keys = keyboardLayout(60, 72);
  expect(keys.find((k) => k.n === 60)?.center).toBe(6.25);
  expect(keys.find((k) => k.n === 61)?.center).toBe(12.5);
  expect(keys.find((k) => k.n === 72)?.center).toBe(93.75);
});
it("keeps a single range covering the complete exercise", () => {
  expect(exerciseRange([{ n: 21 }, { n: 108 }])).toEqual([21, 108]);
  expect(exerciseRange([{ n: 60 }, { n: 84 }])).toEqual([48, 84]);
});
it("preserves simultaneous onsets, individual durations, rests and sustained accompaniment", () => {
  const timeline = waitTimeline([
    { n: 64, t: 0, d: 1 },
    { n: 48, t: 0, d: 4 },
    { n: 64, t: 1, d: 1 },
    { n: 67, t: 3, d: 2 },
  ]);
  expect(timeline.map((e) => [e.n, e.t, e.d])).toEqual([
    [48, 0, 4],
    [64, 0, 1],
    [64, 1, 1],
    [67, 3, 2],
  ]);
});
it("moves notes down and stops at the target without passing it", () => {
  expect(advanceCursor(-2, 0, 0.5, 60)).toBe(-1.5);
  expect(advanceCursor(-0.1, 0, 1, 80)).toBe(0);
  expect(advanceCursor(2, 0, 0.1, 80)).toBe(0);
});
