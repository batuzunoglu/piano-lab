import { getLocale } from "../i18n";
import { roots, qualities } from "../curriculum";
import type { Quality, Hand } from "../types";
const names = [
  "Do",
  "Do♯",
  "Re",
  "Re♯",
  "Mi",
  "Fa",
  "Fa♯",
  "Sol",
  "Sol♯",
  "La",
  "La♯",
  "Si",
];
const letters = [
  "C",
  "C♯",
  "D",
  "D♯",
  "E",
  "F",
  "F♯",
  "G",
  "G♯",
  "A",
  "A♯",
  "B",
];
export const label = (n: number) =>
  (getLocale() === "en" ? letters : names)[((n % 12) + 12) % 12] +
  (Math.floor(n / 12) - 1);
export const english = (n: number) =>
  letters[((n % 12) + 12) % 12] + (Math.floor(n / 12) - 1);
export const hz = (n: number) => 440 * 2 ** ((n - 69) / 12);
export const isBlack = (n: number) => [1, 3, 6, 8, 10].includes(n % 12);
export const fingerNames = [
  "",
  "Başparmak",
  "İşaret parmağı",
  "Orta parmak",
  "Yüzük parmağı",
  "Serçe parmak",
];
export function spellChord(r: number, q: Quality) {
  const natural: Record<string, number> = {
      C: 0,
      D: 2,
      E: 4,
      F: 5,
      G: 7,
      A: 9,
      B: 11,
    },
    letters7 = "CDEFGAB",
    start = letters7.indexOf(roots[r][0]);
  return qualities[q].intervals.map((v, i) => {
    const l = letters7[(start + qualities[q].degrees[i]) % 7],
      delta = ((r + v - natural[l] + 18) % 12) - 6;
    return l + (delta > 0 ? "♯".repeat(delta) : "♭".repeat(-delta));
  });
}
export function chord(r: number, q: Quality, i: number, h: Hand) {
  const type = qualities[q];
  const spelling = spellChord(r, q);
  const notes = type.intervals.map((v, j) => ({
    n: (h === "R" ? 60 : 48) + r + v,
    name: spelling[j],
    f: 0,
  }));
  for (let j = 0; j < i; j++) {
    const x = notes.shift()!;
    notes.push({ ...x, n: x.n + 12 });
  }
  const fingers =
    notes.length === 3
      ? h === "R"
        ? i === 1
          ? [1, 2, 5]
          : [1, 3, 5]
        : i === 2
          ? [5, 2, 1]
          : [5, 3, 1]
      : h === "R"
        ? [1, 2, 3, 5]
        : [5, 3, 2, 1];
  return {
    name: roots[r] + type.suffix + (i ? "/" + notes[0].name : ""),
    type,
    notes: notes.map((x, j) => ({ ...x, f: fingers[j] })),
  };
}
