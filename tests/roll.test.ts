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
it("gives repeated/simultaneous wait-mode notes their own steps with durations", () => {
  expect(
    waitTimeline([
      { t: 0, d: 1 },
      { t: 0, d: 0.5 },
      { t: 1, d: 2 },
    ]).map((e) => e.t),
  ).toEqual([0, 1, 1.5]);
});
it("moves notes down and stops at the target without passing it", () => {
  expect(advanceCursor(-2, 0, 0.5, 60)).toBe(-1.5);
  expect(advanceCursor(-0.1, 0, 1, 80)).toBe(0);
  expect(advanceCursor(2, 0, 0.1, 80)).toBe(0);
});
