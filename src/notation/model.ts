import {
  buildNoteGroups,
  sortNoteEventsChronologically,
} from "../practice/groups";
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
  tieId?: string;
  tieFromPrev?: boolean;
  tieToNext?: boolean;
}

export interface NotationSlot {
  measureIndex: number;
  beatOffset: number;
  startBeat: number;
  endBeat: number;
  duration: StaffDurationCode;
  dotted: boolean;
  beats: number;
  isRest: boolean;
  notes: NotationNote[];
  groupIndex: number | null;
  sustainGroupIndex?: number | null;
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

export const decomposeBeatsToDurations = decomposeBeatsToRests;

export function slotDurationSum(slots: readonly NotationSlot[]): number {
  return Number(
    slots.reduce((acc, slot) => acc + slot.beats, 0).toFixed(4),
  );
}

export function inferClef(
  events: NoteEvent[],
  requested: ClefMode = "auto",
): "treble" | "bass" | "grand" {
  if (requested !== "auto") return requested;
  const hasR = events.some((e) => e.hand === "R");
  const hasL = events.some((e) => e.hand === "L");
  if (hasR && hasL) return "grand";
  if (hasL && !hasR) return "bass";
  if (events.length > 0 && events.every((e) => e.n < 58)) return "bass";
  return "treble";
}

interface MeasureNoteSegment {
  measureIndex: number;
  offsetInMeasure: number;
  durationBeats: number;
  midi: number;
  hand: "R" | "L";
  finger: number;
  groupIndex: number | null;
  sustainGroupIndex: number;
  tieId?: string;
  tieFromPrev: boolean;
  tieToNext: boolean;
}

function splitEventsAcrossMeasures(
  events: NoteEvent[],
  groupIndexByEvent: WeakMap<NoteEvent, number>,
  beatsPerMeasure: number,
): MeasureNoteSegment[] {
  const segments: MeasureNoteSegment[] = [];
  let tieCounter = 0;

  for (const ev of events) {
    const start = Math.max(0, ev.t);
    const totalDur = Math.max(0.25, ev.d);
    const end = start + totalDur;
    const origGroup = groupIndexByEvent.get(ev) ?? 0;

    let pos = start;
    const tieId = `t${++tieCounter}`;
    let segIdx = 0;

    while (pos < end - 1e-5) {
      const m = Math.floor((pos + 1e-6) / beatsPerMeasure);
      const mStart = m * beatsPerMeasure;
      const mEnd = (m + 1) * beatsPerMeasure;
      const sliceEnd = Math.min(end, mEnd);
      const dur = Math.max(0.25, Math.round((sliceEnd - pos) * 4) / 4);
      const continues = sliceEnd < end - 1e-5;

      segments.push({
        measureIndex: m,
        offsetInMeasure: Math.max(0, Math.round((pos - mStart) * 4) / 4),
        durationBeats: Math.min(dur, Math.max(0.25, mEnd - pos)),
        midi: ev.n,
        hand: ev.hand,
        finger: ev.f,
        groupIndex: segIdx === 0 ? origGroup : null,
        sustainGroupIndex: origGroup,
        tieId: continues || segIdx > 0 ? tieId : undefined,
        tieFromPrev: segIdx > 0,
        tieToNext: continues,
      });

      pos = sliceEnd;
      segIdx += 1;
    }
  }

  return segments;
}

function buildHandMeasureSlots(
  handSegments: MeasureNoteSegment[],
  hand: "R" | "L",
  measureIndex: number,
  beatsPerMeasure: number,
  keySignature: string,
): NotationSlot[] {
  if (handSegments.length === 0) {
    let offset = 0;
    return decomposeBeatsToRests(beatsPerMeasure).map((r) => {
      const slot: NotationSlot = {
        measureIndex,
        beatOffset: offset,
        startBeat: Number((measureIndex * beatsPerMeasure + offset).toFixed(4)),
        endBeat: Number(
          (measureIndex * beatsPerMeasure + offset + r.beats).toFixed(4),
        ),
        duration: r.duration,
        dotted: r.dotted,
        beats: r.beats,
        isRest: true,
        notes: [],
        groupIndex: null,
        sustainGroupIndex: null,
        hand,
      };
      offset = Math.round((offset + r.beats) * 4) / 4;
      return slot;
    });
  }

  // Group segments occurring at the same offset within this hand & measure
  const grouped: Array<{
    offset: number;
    durationBeats: number;
    items: MeasureNoteSegment[];
  }> = [];

  const sorted = [...handSegments].sort(
    (a, b) => a.offsetInMeasure - b.offsetInMeasure || a.midi - b.midi,
  );

  for (const seg of sorted) {
    const offset = Math.min(
      Math.max(0, seg.offsetInMeasure),
      Math.max(0, beatsPerMeasure - 0.25),
    );
    const prev = grouped[grouped.length - 1];
    const prevGroup = prev?.items[0]?.groupIndex ?? null;
    const sameGroup =
      prevGroup === null ||
      seg.groupIndex === null ||
      prevGroup === seg.groupIndex;
    if (prev && Math.abs(prev.offset - offset) <= 0.05 && sameGroup) {
      prev.items.push(seg);
      prev.durationBeats = Math.max(prev.durationBeats, seg.durationBeats);
    } else {
      grouped.push({
        offset,
        durationBeats: Math.max(0.25, seg.durationBeats),
        items: [seg],
      });
    }
  }

  const slots: NotationSlot[] = [];
  let cursor = 0;

  for (let i = 0; i < grouped.length; i++) {
    const g = grouped[i];
    const startOffset = Math.max(cursor, g.offset);
    if (startOffset > cursor + 0.125) {
      for (const r of decomposeBeatsToRests(startOffset - cursor)) {
        slots.push({
          measureIndex,
          beatOffset: cursor,
          startBeat: Number((measureIndex * beatsPerMeasure + cursor).toFixed(4)),
          endBeat: Number(
            (measureIndex * beatsPerMeasure + cursor + r.beats).toFixed(4),
          ),
          duration: r.duration,
          dotted: r.dotted,
          beats: r.beats,
          isRest: true,
          notes: [],
          groupIndex: null,
          sustainGroupIndex: null,
          hand,
        });
        cursor = Math.round((cursor + r.beats) * 4) / 4;
      }
    }

    const nextOffset =
      i + 1 < grouped.length ? grouped[i + 1].offset : beatsPerMeasure;
    const room = Math.max(
      0.25,
      Math.round(Math.min(beatsPerMeasure - cursor, Math.max(0.25, nextOffset - cursor)) * 4) / 4,
    );
    if (cursor >= beatsPerMeasure - 1e-4) break;

    const targetDur = Math.min(g.durationBeats, room, beatsPerMeasure - cursor);
    const parts = decomposeBeatsToDurations(Math.max(0.25, targetDur));
    if (parts.length === 0) {
      const fallback = beatsToVexDuration(Math.min(targetDur, beatsPerMeasure - cursor));
      parts.push(fallback);
    }

    const primaryGroup =
      g.items.find((it) => it.groupIndex !== null)?.groupIndex ?? null;
    const sustainGroup = g.items[0]?.sustainGroupIndex ?? null;

    parts.forEach((part, pIdx) => {
      const isFirstPart = pIdx === 0;
      const isLastPart = pIdx === parts.length - 1;
      const intraTiePrefix = parts.length > 1 ? `intra-${measureIndex}-${i}` : undefined;

      slots.push({
        measureIndex,
        beatOffset: cursor,
        startBeat: Number((measureIndex * beatsPerMeasure + cursor).toFixed(4)),
        endBeat: Number(
          (measureIndex * beatsPerMeasure + cursor + part.beats).toFixed(4),
        ),
        duration: part.duration,
        dotted: part.dotted,
        beats: part.beats,
        isRest: false,
        groupIndex: isFirstPart ? primaryGroup : null,
        sustainGroupIndex: sustainGroup,
        hand,
        notes: g.items.map((item) => {
          const mapped = midiToVexKey(item.midi, keySignature);
          const tieFromPrev = isFirstPart ? item.tieFromPrev : true;
          const tieToNext = isLastPart ? item.tieToNext : true;
          const tieId = isLastPart && item.tieId
            ? item.tieId
            : isFirstPart && item.tieFromPrev && item.tieId
              ? item.tieId
              : intraTiePrefix
                ? `${intraTiePrefix}-${item.midi}`
                : undefined;

          return {
            midi: item.midi,
            key: mapped.key,
            pitch: mapped.pitch,
            accidental: mapped.accidental,
            finger: isFirstPart && !item.tieFromPrev && item.finger > 0 ? item.finger : undefined,
            tieId,
            tieFromPrev,
            tieToNext,
          };
        }),
      });
      cursor = Math.round((cursor + part.beats) * 4) / 4;
    });
  }

  if (cursor < beatsPerMeasure - 0.125) {
    for (const r of decomposeBeatsToRests(beatsPerMeasure - cursor)) {
      slots.push({
        measureIndex,
        beatOffset: cursor,
        startBeat: Number((measureIndex * beatsPerMeasure + cursor).toFixed(4)),
        endBeat: Number(
          (measureIndex * beatsPerMeasure + cursor + r.beats).toFixed(4),
        ),
        duration: r.duration,
        dotted: r.dotted,
        beats: r.beats,
        isRest: true,
        notes: [],
        groupIndex: null,
        sustainGroupIndex: null,
        hand,
      });
      cursor = Math.round((cursor + r.beats) * 4) / 4;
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

  const sortedEvents = sortNoteEventsChronologically(events);
  const groups = buildNoteGroups(sortedEvents, { beatsPerMeasure });
  const totalBeats =
    sortedEvents.length > 0
      ? Math.max(...sortedEvents.map((e) => e.t + Math.max(0.25, e.d)))
      : beatsPerMeasure;
  const measureCount = Math.max(
    1,
    Math.ceil((totalBeats - 1e-6) / beatsPerMeasure),
  );

  const groupIndexByEvent = new WeakMap<NoteEvent, number>();
  for (const g of groups) {
    for (const ev of g.notes) {
      groupIndexByEvent.set(ev, g.index);
    }
  }

  const allSegments = splitEventsAcrossMeasures(
    sortedEvents,
    groupIndexByEvent,
    beatsPerMeasure,
  );

  const measures: NotationMeasure[] = [];
  for (let m = 0; m < measureCount; m++) {
    const measureSegments = allSegments.filter((s) => s.measureIndex === m);

    const trebleSegs = measureSegments.filter((s) =>
      clef === "bass" ? false : clef === "treble" || s.hand === "R",
    );
    const bassSegs = measureSegments.filter((s) =>
      clef === "treble" ? false : clef === "bass" || s.hand === "L",
    );

    measures.push({
      measureIndex: m,
      treble:
        clef === "bass"
          ? []
          : buildHandMeasureSlots(
              trebleSegs,
              "R",
              m,
              beatsPerMeasure,
              keySignature,
            ),
      bass:
        clef === "treble"
          ? []
          : buildHandMeasureSlots(
              bassSegs,
              "L",
              m,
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
