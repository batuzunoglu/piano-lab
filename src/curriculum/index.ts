import catalogue from "./catalogue.json";
import type { Piece, ChordLesson, Quality } from "../types";
export const lessons = catalogue.lessons as Piece[];
export const pieces = catalogue.pieces as Piece[];
export const chordLessons = catalogue.chordLessons as ChordLesson[];
export const roots = catalogue.roots;
export const qualities = catalogue.types as Record<
  Quality,
  {
    label: string;
    suffix: string;
    intervals: number[];
    degrees: number[];
    formula: string;
    desc: string;
  }
>;
export const contentLocale = "tr";
