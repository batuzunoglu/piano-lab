import { buildNoteGroups } from "../practice/groups";
import type { NoteEvent } from "../types";

export type ClefMode = "treble" | "bass" | "grand" | "auto";
export type StaffDurationCode = "w" | "h" | "q" | "8" | "16";

export interface TimeSignature {
  beats: number;
  beatValue: number;
}

export interface NotationNote {
  midi: number;
  key: string;
  pitch: string;
  accidental?: "#" | "b";
  finger?: number;
}

export interface NotationSlot {
  measureIndex: number;
  beatOffset: number;
  duration: StaffDurationCode;
  dotted: boolean;
  isRest: boolean;
  notes: NotationNote[];
  groupIndex: number | null;
  hand: "R" | "L";
}

export interface NotationMeasure {
  measureIndex: number;
  treble: NotationSlot[];
  bass: NotationSlot[];
}

export interface NotationScore {
  clef: "treble" | "bass" | "grand";
  timeSignature: TimeSignature;
  keySignature: string;
  beatsPerMeasure: number;
  measures: NotationMeasure[];
  measureCount: number;
}

const SHARP_NAMES = [
  "c",
  "c#",
  "d",
  "d#",
  "e",
  "f",
  "f#",
  "g",
  "g#",
  "a",
  "a#",
  "b",
] as const;

const FLAT_NAMES = [
  "c",
  "db",
  "d",
  "eb",
  "e",
  "f",
  "gb",
  "g",
  "ab",
  "a",
  "bb",
  "b",
] as const;

const FLAT_KEYS = new Set(["F", "Bb", "Eb", "Ab", "Db", "Gb", "Dm", "Gm", "Cm"]);

export const KEY_SIGNATURE_ACCIDENTALS: Record<
  string,
  Record<string, "#" | "b">
> = {
  C: {},
  Am: {},
  G: { f: "#" },
  Em: { f: "#" },
  D: { f: "#", c: "#" },
  Bm: { f: "#", c: "#" },
  A: { f: "#", c: "#", g: "#" },
  F: { b: "b" },
  Dm: { b: "b" },
  Bb: { b: "b", e: "b" },
  Gm: { b: "b", e: "b" },
  Eb: { b: "b", e: "b", a: "b" },
};

export function parseTimeSignature(
  input: string | TimeSignature | undefined,
): TimeSignature {
  if (!input) return { beats: 4, beatValue: 4 };
  if (typeof input !== "string") {
    return {
      beats: Math.max(1, input.beats),
      beatValue: Math.max(1, input.beatValue),
    };
  }
  const match = /^(\d+)\s*\/\s*(\d+)$/.exec(input.trim());
  if (!match) return { beats: 4, beatValue: 4 };
  return {
    beats: Math.max(1, Number(match[1])),
    beatValue: Math.max(1, Number(match[2])),
  };
}

export function midiToVexKey(
  midi: number,
  keySignature = "C",
): { key: string; pitch: string; accidental?: "#" | "b"; step: string } {
  const octave = Math.floor(midi / 12) - 1;
  const pc = ((midi % 12) + 12) % 12;
  const useFlats = FLAT_KEYS.has(keySignature);
  const name = (useFlats ? FLAT_NAMES : SHARP_NAMES)[pc];
  const step = name[0];
  const accidental = name.length > 1 ? (name[1] as "#" | "b") : undefined;
  return {
    key: `${name}/${octave}`,
    pitch: `${name.toUpperCase()}${octave}`,
    accidental,
    step,
  };
}

const DURATION_TABLE: Array<{
  beats: number;
  duration: StaffDurationCode;
  dotted: boolean;
}> = [
  { beats: 4, duration: "w", dotted: false },
  { beats: 3, duration: "h", dotted: true },
  { beats: 2, duration: "h", dotted: false },
  { beats: 1.5, duration: "q", dotted: true },
  { beats: 1, duration: "q", dotted: false },
  { beats: 0.75, duration: "8", dotted: true },
  { beats: 0.5, duration: "8", dotted: false },
  { beats: 0.25, duration: "16", dotted: false },
];

export function beatsToVexDuration(beats: number): {
  duration: StaffDurationCode;
  dotted: boolean;
  beats: number;
} {
  let best = DURATION_TABLE[4];
  let bestDiff = Infinity;
  for (const row of DURATION_TABLE) {
    const diff = Math.abs(row.beats - beats);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = row;
    }
  }
  return best;
}

export function decomposeBeatsToRests(
  totalBeats: number,
): Array<{ duration: StaffDurationCode; dotted: boolean; beats: number }> {
  const result: Array<{
    duration: StaffDurationCode;
    dotted: boolean;
    beats: number;
  }> = [];
  let rem = Math.round(totalBeats * 4) / 4;
  for (const row of DURATION_TABLE) {
    while (rem >= row.beats - 1e-4) {
      result.push({ duration: row.duration, dotted: row.dotted, beats: row.beats });
      rem = Math.round((rem - row.beats) * 4) / 4;
    }
  }
  return result;
}

export function inferClef(events: NoteEvent[], requested: ClefMode = "auto"): "treble" | "bass" | "grand" {
  if (requested !== "auto") return requested;
  const hasR = events.some((e) => e.hand === "R");
  const hasL = events.some((e) => e.hand === "L");
  if (hasR && hasL) return "grand";
  if (hasL && !hasR) return "bass";
  if (events.length > 0 && events.every((e) => e.n < 58)) return "bass";
  return "treble";
}

function buildHandMeasureSlots(
  handEvents: Array<{ event: NoteEvent; groupIndex: number }>,
  hand: "R" | "L",
  measureIndex: number,
  measureStart: number,
  beatsPerMeasure: number,
  keySignature: string,
): NotationSlot[] {
  if (handEvents.length === 0) {
    return decomposeBeatsToRests(beatsPerMeasure).map((r, idx) => ({
      measureIndex,
      beatOffset: idx === 0 ? 0 : r.beats,
      duration: r.duration,
      dotted: r.dotted,
      isRest: true,
      notes: [],
      groupIndex: null,
      hand,
    }));
  }

  // Group simultaneously within the same hand & measure
  const grouped: Array<{
    offset: number;
    durationBeats: number;
    items: Array<{ event: NoteEvent; groupIndex: number }>;
  }> = [];
  for (const item of [...handEvents].sort(
    (a, b) => a.event.t - b.event.t || a.event.n - b.event.n,
  )) {
    const offset = Math.max(
      0,
      Math.round((item.event.t - measureStart) * 4) / 4,
    );
    const prev = grouped[grouped.length - 1];
    if (prev && Math.abs(prev.offset - offset) <= 0.05) {
      prev.items.push(item);
      prev.durationBeats = Math.max(prev.durationBeats, item.event.d);
    } else {
      grouped.push({
        offset,
        durationBeats: Math.max(0.25, item.event.d),
        items: [item],
      });
    }
  }

  const slots: NotationSlot[] = [];
  let cursor = 0;

  for (let i = 0; i < grouped.length; i++) {
    const g = grouped[i];
    if (g.offset > cursor + 0.125) {
      for (const r of decomposeBeatsToRests(g.offset - cursor)) {
        slots.push({
          measureIndex,
          beatOffset: cursor,
          duration: r.duration,
          dotted: r.dotted,
          isRest: true,
          notes: [],
          groupIndex: null,
          hand,
        });
        cursor += r.beats;
      }
    }

    const nextOffset =
      i + 1 < grouped.length ? grouped[i + 1].offset : beatsPerMeasure;
    const maxAvail = Math.max(0.25, Math.min(beatsPerMeasure - cursor, nextOffset - g.offset > 0 ? Math.min(g.durationBeats, nextOffset - g.offset) : g.durationBeats));
    const dur = beatsToVexDuration(Math.min(g.durationBeats, Math.max(0.25, maxAvail)));

    slots.push({
      measureIndex,
      beatOffset: g.offset,
      duration: dur.duration,
      dotted: dur.dotted,
      isRest: false,
      groupIndex: g.items[0].groupIndex,
      hand,
      notes: g.items.map(({ event }) => {
        const mapped = midiToVexKey(event.n, keySignature);
        return {
          midi: event.n,
          key: mapped.key,
          pitch: mapped.pitch,
          accidental: mapped.accidental,
          finger: event.f > 0 ? event.f : undefined,
        };
      }),
    });
    cursor = Math.max(cursor, g.offset) + dur.beats;
  }

  if (cursor < beatsPerMeasure - 0.125) {
    for (const r of decomposeBeatsToRests(beatsPerMeasure - cursor)) {
      slots.push({
        measureIndex,
        beatOffset: cursor,
        duration: r.duration,
        dotted: r.dotted,
        isRest: true,
        notes: [],
        groupIndex: null,
        hand,
      });
      cursor += r.beats;
    }
  }

  return slots;
}

export function eventsToNotationScore(
  events: NoteEvent[],
  options: {
    clef?: ClefMode;
    timeSignature?: string | TimeSignature;
    keySignature?: string;
  } = {},
): NotationScore {
  const timeSignature = parseTimeSignature(options.timeSignature);
  const beatsPerMeasure =
    timeSignature.beatValue === 8
      ? timeSignature.beats / 2
      : timeSignature.beats * (4 / timeSignature.beatValue);
  const keySignature = options.keySignature ?? "C";
  const clef = inferClef(events, options.clef ?? "auto");

  const groups = buildNoteGroups(events, { beatsPerMeasure });
  const totalBeats =
    events.length > 0
      ? Math.max(...events.map((e) => e.t + Math.max(0.25, e.d)))
      : beatsPerMeasure;
  const measureCount = Math.max(1, Math.ceil((totalBeats - 1e-6) / beatsPerMeasure));

  const groupIndexByEvent = new WeakMap<NoteEvent, number>();
  for (const g of groups) {
    for (const ev of g.notes) {
      groupIndexByEvent.set(ev, g.index);
    }
  }

  const measures: NotationMeasure[] = [];
  for (let m = 0; m < measureCount; m++) {
    const start = m * beatsPerMeasure - 1e-6;
    const end = (m + 1) * beatsPerMeasure - 1e-6;
    const measureEvents = events.filter((e) => e.t >= start && e.t < end);

    const trebleEvents = measureEvents
      .filter((e) => (clef === "bass" ? false : clef === "treble" || e.hand === "R"))
      .map((e) => ({ event: e, groupIndex: groupIndexByEvent.get(e) ?? 0 }));

    const bassEvents = measureEvents
      .filter((e) => (clef === "treble" ? false : clef === "bass" || e.hand === "L"))
      .map((e) => ({ event: e, groupIndex: groupIndexByEvent.get(e) ?? 0 }));

    measures.push({
      measureIndex: m,
      treble:
        clef === "bass"
          ? []
          : buildHandMeasureSlots(
              trebleEvents,
              "R",
              m,
              m * beatsPerMeasure,
              beatsPerMeasure,
              keySignature,
            ),
      bass:
        clef === "treble"
          ? []
          : buildHandMeasureSlots(
              bassEvents,
              "L",
              m,
              m * beatsPerMeasure,
              beatsPerMeasure,
              keySignature,
            ),
    });
  }

  return {
    clef,
    timeSignature,
    keySignature,
    beatsPerMeasure,
    measures,
    measureCount,
  };
}
