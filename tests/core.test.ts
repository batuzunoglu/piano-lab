import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { createHash } from "node:crypto";
import {
  lessons,
  pieces,
  chordLessons,
  roots,
  qualities,
} from "../src/curriculum";
import { chord, spellChord, hz, label } from "../src/theory";
import { initialPractice, press, move, heldChord } from "../src/practice";
import {
  emptyProgress,
  parseBackup,
  loadProgress,
  recordCompletion,
} from "../src/persistence";
import { parseMidi } from "../src/midi";
describe("lossless migration", () => {
  it("preserves all source content and the original file", () => {
    const html = readFileSync("Piano-Lab-3.html", "utf8");
    const source =
      html.slice(
        html.indexOf("function seq("),
        html.indexOf("let libraryMode="),
      ) +
      html.slice(
        html.indexOf("const roots="),
        html.indexOf("function chordOptions("),
      );
    const original = JSON.parse(
      JSON.stringify(
        runInNewContext(
          source + ";({lessons,pieces,chordLessons,roots,types})",
        ),
      ),
    );
    const meta = (items: Array<{ id: string; name: string; desc: string; level: string }>) =>
      items.map(({ id, name, desc, level }) => ({ id, name, desc, level }));
    expect(meta(lessons)).toEqual(meta(original.lessons));
    expect(meta(pieces)).toEqual(meta(original.pieces));
    expect(chordLessons).toEqual(original.chordLessons);
    expect(qualities).toEqual(original.types);
    expect(roots).toEqual(original.roots);
    expect([
      lessons.length,
      pieces.length,
      chordLessons.filter((l) => l.steps).length,
    ]).toEqual([12, 17, 8]);
    expect(createHash("sha256").update(html).digest("hex")).toBe(
      readFileSync("docs/PROTOTYPE.sha256", "utf8").split(" ")[0],
    );
  });
});
describe("musical theory", () => {
  it("spells notes and intervals", () => {
    expect(hz(69)).toBe(440);
    expect(label(60)).toBe("Do4");
    expect(spellChord(1, "maj")).toEqual(["D♭", "F", "A♭"]);
    expect(spellChord(6, "maj7")).toEqual(["F♯", "A♯", "C♯", "E♯"]);
  });
  it("covers all 720 valid combinations and preserves inversion pitch classes", () => {
    let count = 0;
    for (let r = 0; r < 12; r++)
      for (const q of Object.keys(qualities) as (keyof typeof qualities)[])
        for (let i = 0; i < qualities[q].intervals.length; i++)
          for (const h of ["R", "L"] as const) {
            const c = chord(r, q, i, h);
            expect(c.notes).toHaveLength(qualities[q].intervals.length);
            expect(c.notes.map((x) => x.n)).toEqual(
              c.notes.map((x) => x.n).sort((a, b) => a - b),
            );
            expect(
              c.notes.map((x) => (x.n - r) % 12).sort((a, b) => a - b),
            ).toEqual([...qualities[q].intervals].sort((a, b) => a - b));
            count++;
          }
    expect(count).toBe(720);
  });
});
describe("practice transitions", () => {
  const events = lessons[0].events;
  it("tracks wrong and repeated notes and provenance", () => {
    let s = initialPractice();
    s = press(s, events, 61, "screen");
    expect(s.position).toBe(0);
    s = press(s, events, 60, "midi");
    expect(s.position).toBe(1);
    for (let i = 0; i < 3; i++) s = press(s, events, 60, "midi");
    expect(s.completed).toBe(true);
    expect(s.correct).toBe(4);
    expect(s.attempts).toBe(5);
    expect(s.evidence).toBe("midi");
  });
  it("cannot complete by skipping or revisiting", () => {
    let s = move(initialPractice(), 1, 4);
    for (let i = 0; i < 3; i++) s = press(s, events, 60, "screen");
    expect(s.completed).toBe(false);
    expect(move(s, -1, 4).completed).toBe(false);
  });
  it("requires exact held sets", () => {
    expect(heldChord([60, 64, 67], new Set([60, 64, 67]))).toBe(true);
    expect(heldChord([60, 64, 67], new Set([60, 64, 67, 61]))).toBe(false);
    expect(heldChord([60, 64, 67], new Set([60, 64]))).toBe(false);
  });
});
describe("versioned progress", () => {
  it("roundtrips and rejects invalid/future backups", () => {
    const p = recordCompletion(emptyProgress(), "posture", "R", "self", 4, 4);
    expect(parseBackup(JSON.stringify(p))).toEqual(p);
    expect(() => parseBackup('{"version":9}')).toThrow();
    expect(() =>
      parseBackup(JSON.stringify({ ...p, activeSeconds: -1 })),
    ).toThrow();
    expect(() =>
      parseBackup(JSON.stringify({ ...p, imported: [{ id: "oops" }] })),
    ).toThrow();
  });
  it("migrates legacy completion without claiming verified input", () => {
    const map = new Map([
      ["pianolab:complete:posture", "1"],
      ["pianolab:chord:done:0", "1"],
    ]);
    const result = loadProgress({ getItem: (k) => map.get(k) ?? null });
    expect(result.progress.records[0].evidence).toBe("legacy");
    expect(result.progress.records).toHaveLength(2);
  });
  it("survives inaccessible or corrupt storage", () => {
    expect(
      loadProgress({
        getItem: () => {
          throw Error("denied");
        },
      }).warning,
    ).toBeTruthy();
    expect(loadProgress({ getItem: () => "{bad" }).warning).toBeTruthy();
  });
});
const midi = (body: number[]) =>
  new Uint8Array([
    77,
    84,
    104,
    100,
    0,
    0,
    0,
    6,
    0,
    0,
    0,
    1,
    0,
    96,
    77,
    84,
    114,
    107,
    0,
    0,
    0,
    body.length,
    ...body,
  ]).buffer;
describe("MIDI import", () => {
  it("parses duration, running status, repeated notes and simultaneous events", () => {
    const notes = parseMidi(
      midi([
        0, 144, 60, 90, 0, 64, 90, 96, 128, 60, 0, 0, 64, 0, 0, 144, 60, 90, 96,
        60, 0, 0, 255, 47, 0,
      ]),
    );
    expect(notes.map((e) => [e.n, e.t, e.d])).toEqual([
      [60, 0, 1],
      [64, 0, 1],
      [60, 1, 1],
    ]);
  });
  it("rejects truncated files and event overruns", () => {
    expect(() => parseMidi(new ArrayBuffer(2))).toThrow();
    expect(() => parseMidi(midi([0, 144, 60]))).toThrow();
    expect(() => parseMidi(midi([0, 255, 1, 127]))).toThrow();
  });
});
describe("best scores and backup render safety", () => {
  it("preserves old per-hand best scores separately from evidence", () => {
    const map = new Map([["pianolab:posture:R", "3"]]);
    expect(
      loadProgress({ getItem: (k) => map.get(k) ?? null }).progress.bestScores[
        "posture:R"
      ],
    ).toBe(3);
  });
  it("rejects unrenderable optional imported text", () => {
    const p = emptyProgress();
    p.imported = [
      {
        id: "midi-x",
        kind: "song",
        name: "x",
        desc: "x",
        level: "x",
        events: [{ n: 60, t: 0, d: 1, hand: "R", f: 0 }],
        guide: {} as string,
      },
    ];
    expect(() => parseBackup(JSON.stringify(p))).toThrow();
  });
});
describe("strict backup enums", () => {
  it("rejects arrays that stringify as hands", () => {
    const p = recordCompletion(emptyProgress(), "posture", "R", "screen", 4, 4);
    (p.records[0] as unknown as { hand: unknown }).hand = ["R"];
    expect(() => parseBackup(JSON.stringify(p))).toThrow();
  });
});
describe("audio asset migration", () => {
  it("retains all 30 embedded samples byte for byte", () => {
    const html = readFileSync("Piano-Lab-3.html", "utf8");
    const data = JSON.parse(
      html.slice(
        html.indexOf("const pianoData=") + 16,
        html.indexOf(", pianoCache="),
      ),
    ) as Record<string, string>;
    expect(Object.keys(data)).toHaveLength(30);
    for (const [n, b64] of Object.entries(data))
      expect(
        readFileSync(`public/audio/${n}.mp3`).equals(
          Buffer.from(b64, "base64"),
        ),
      ).toBe(true);
  });
});
