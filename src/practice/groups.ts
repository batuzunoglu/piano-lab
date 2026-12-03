import type { Evidence, Hand, NoteEvent } from "../types";
import { heldChord, weakerEvidence } from "./index";

export type PracticeMode = "wait" | "rhythm" | "listen-repeat";
export type NotationViewMode = "combined" | "keyboard" | "staff";

export interface TempoPreset {
  id: string;
  label: string;
  multiplier: number;
}

export const TEMPO_PRESETS: readonly TempoPreset[] = [
  { id: "slow-60", label: "%60", multiplier: 0.6 },
  { id: "slow-75", label: "%75", multiplier: 0.75 },
  { id: "steady-90", label: "%90", multiplier: 0.9 },
  { id: "full-100", label: "%100", multiplier: 1.0 },
] as const;

export interface NoteGroup {
  index: number;
  startBeat: number;
  durationBeats: number;
  measure: number;
  notes: NoteEvent[];
  midis: number[];
  hands: Hand[];
}

export interface PhraseChunk {
  index: number;
  startGroup: number;
  endGroup: number;
  startMeasure: number;
  endMeasure: number;
  events: NoteEvent[];
}

export interface GroupPracticeState {
  position: number;
  matchedMidis: number[];
  wrongMidis: number[];
  lastInput: number | null;
  attempts: number;
  correct: number;
  completed: boolean;
  evidence: Evidence;
  rhythmEligible: boolean;
  timingOffsetsMs: number[];
  onTimeHits: number;
  rhythmAttempts: number;
}

export function initialGroupPractice(
  mode: PracticeMode = "wait",
): GroupPracticeState {
  return {
    position: 0,
    matchedMidis: [],
    wrongMidis: [],
    lastInput: null,
    attempts: 0,
    correct: 0,
    completed: false,
    evidence: "midi",
    rhythmEligible: mode === "rhythm",
    timingOffsetsMs: [],
    onTimeHits: 0,
    rhythmAttempts: 0,
  };
}

/**
 * Group chronologically sorted NoteEvents into simultaneous onset groups.
 * Two events whose onset beat differs by <= simultaneousEpsilon belong to the same group.
 */
export function buildNoteGroups(
  events: NoteEvent[],
  options: { beatsPerMeasure?: number; simultaneousEpsilon?: number } = {},
): NoteGroup[] {
  const beatsPerMeasure = Math.max(1, options.beatsPerMeasure ?? 4);
  const eps = options.simultaneousEpsilon ?? 0.04;
  if (events.length === 0) return [];

  const sorted = [...events].sort((a, b) => a.t - b.t || a.n - b.n);
  const raw: NoteEvent[][] = [];

  for (const ev of sorted) {
    const last = raw[raw.length - 1];
    if (last && Math.abs(ev.t - last[0].t) <= eps) {
      last.push(ev);
    } else {
      raw.push([ev]);
    }
  }

  return raw.map((notes, index) => {
    const startBeat = notes[0].t;
    const durationBeats = Math.max(...notes.map((n) => Math.max(0.25, n.d)));
    const midis = [...new Set(notes.map((n) => n.n))].sort((a, b) => a - b);
    const hands = [...new Set(notes.map((n) => n.hand))] as Hand[];
    const measure = Math.floor((startBeat + 1e-6) / beatsPerMeasure) + 1;
    return {
      index,
      startBeat,
      durationBeats,
      measure,
      notes,
      midis,
      hands,
    };
  });
}

/**
 * Slice events belonging to an inclusive 1-based measure range and rebase timestamps to beat 0.
 */
export function sliceLoopEvents(
  events: NoteEvent[],
  loopMeasures: [number, number] | null,
  beatsPerMeasure = 4,
): NoteEvent[] {
  if (!loopMeasures) return events;
  const [rawStart, rawEnd] = loopMeasures;
  const startMeasure = Math.max(1, Math.min(rawStart, rawEnd));
  const endMeasure = Math.max(startMeasure, Math.max(rawStart, rawEnd));
  const minBeat = (startMeasure - 1) * beatsPerMeasure - 1e-6;
  const maxBeat = endMeasure * beatsPerMeasure - 1e-6;
  const sliced = events.filter((e) => e.t >= minBeat && e.t < maxBeat);
  if (sliced.length === 0) return [];
  const offset = (startMeasure - 1) * beatsPerMeasure;
  return sliced.map((e) => ({
    ...e,
    t: Math.max(0, Number((e.t - offset).toFixed(4))),
  }));
}

/**
 * Partition note groups into listen-and-repeat phrase chunks (default 2 measures per phrase).
 */
export function splitPhraseChunks(
  groups: NoteGroup[],
  barsPerPhrase = 2,
): PhraseChunk[] {
  if (groups.length === 0) return [];
  const size = Math.max(1, barsPerPhrase);
  const buckets = new Map<number, NoteGroup[]>();
  for (const g of groups) {
    const bucketIdx = Math.floor((g.measure - 1) / size);
    const list = buckets.get(bucketIdx) ?? [];
    list.push(g);
    buckets.set(bucketIdx, list);
  }
  const chunks: PhraseChunk[] = [];
  for (const [idx, list] of [...buckets.entries()].sort((a, b) => a[0] - b[0])) {
    const startGroup = list[0].index;
    const endGroup = list[list.length - 1].index;
    const startMeasure = idx * size + 1;
    const endMeasure = Math.max(startMeasure, list[list.length - 1].measure);
    const events = list.flatMap((g) => g.notes);
    chunks.push({
      index: chunks.length,
      startGroup,
      endGroup,
      startMeasure,
      endMeasure,
      events,
    });
  }
  return chunks;
}

export function scaleTempo(baseBpm: number, multiplier: number): number {
  return Math.max(40, Math.min(180, Math.round((baseBpm * multiplier) / 5) * 5));
}

export function moveGroupPosition(
  state: GroupPracticeState,
  delta: number,
  totalGroups: number,
): GroupPracticeState {
  if (totalGroups <= 0) return state;
  const position = Math.max(0, Math.min(totalGroups, state.position + delta));
  return {
    ...state,
    position,
    matchedMidis: [],
    wrongMidis: [],
    lastInput: null,
    completed: state.completed && position === totalGroups,
  };
}

/**
 * Evaluate a single incoming note event (from screen click, MIDI note-on, or single-pitch mic)
 * against the active NoteGroup.
 *
 * Acceptance rules:
 * - 1-note group: accepts immediately if note matches target.
 * - Multi-note group with `midi`: checks `heldMidis` so all target notes must be held simultaneously
 *   with no unrelated wrong MIDI keys held (unless explicitly marked as arpeggio fallback).
 * - Multi-note group with `screen`: allows collecting held keys OR sequential screen taps on target keys
 *   so single-mouse desktop and mobile touch users can complete two-hand chords cleanly.
 * - Multi-note group with `microphone`: single-pitch mic cannot satisfy simultaneous chord groups unless
 *   `allowArpeggioFallback` is enabled or polyphonic chord detection supplies simultaneous sets.
 * - Timing: rhythm accuracy is ONLY recorded when `mode === "rhythm"`. Wait mode always keeps
 *   `rhythmEligible = false` and leaves rhythm metrics untouched.
 */
export function evaluateSingleGroupNote(
  state: GroupPracticeState,
  groups: NoteGroup[],
  midi: number,
  source: Evidence,
  options: {
    mode?: PracticeMode;
    heldMidis?: Set<number>;
    allowArpeggioFallback?: boolean;
    timingErrorMs?: number;
    timingToleranceMs?: number;
  } = {},
): GroupPracticeState {
  if (state.completed || state.position >= groups.length) return state;
  const mode = options.mode ?? "wait";
  const group = groups[state.position];
  const targetSet = new Set(group.midis);
  const attempts = state.attempts + 1;
  const rhythmEligible = mode === "rhythm";

  const nextTimingOffsets = [...state.timingOffsetsMs];
  let nextOnTimeHits = state.onTimeHits;
  let nextRhythmAttempts = state.rhythmAttempts;
  const recordTimingIfEligible = (matched: boolean) => {
    if (!rhythmEligible || !matched || options.timingErrorMs === undefined) {
      return;
    }
    const tol = options.timingToleranceMs ?? 240;
    nextRhythmAttempts += 1;
    nextTimingOffsets.push(options.timingErrorMs);
    if (Math.abs(options.timingErrorMs) <= tol) {
      nextOnTimeHits += 1;
    }
  };

  if (!targetSet.has(midi)) {
    return {
      ...state,
      lastInput: midi,
      attempts,
      wrongMidis: [...new Set([...state.wrongMidis, midi])],
      rhythmEligible,
      rhythmAttempts: rhythmEligible ? nextRhythmAttempts + 1 : nextRhythmAttempts,
    };
  }

  // Target note pressed
  if (group.midis.length === 1) {
    const position = state.position + 1;
    const completed = position >= groups.length;
    recordTimingIfEligible(true);
    return {
      position,
      matchedMidis: [],
      wrongMidis: [],
      lastInput: midi,
      attempts,
      correct: state.correct + 1,
      completed,
      evidence: weakerEvidence(state.evidence, source),
      rhythmEligible,
      timingOffsetsMs: nextTimingOffsets,
      onTimeHits: nextOnTimeHits,
      rhythmAttempts: nextRhythmAttempts,
    };
  }

  // Multi-note group
  if (source === "microphone" && !options.allowArpeggioFallback) {
    // Wait for polyphonic chord evaluation or explicit arpeggio fallback, just highlight partial feedback
    return {
      ...state,
      matchedMidis: [...new Set([...state.matchedMidis, midi])],
      wrongMidis: [],
      lastInput: midi,
      attempts,
      rhythmEligible,
    };
  }

  if (source === "midi" && !options.allowArpeggioFallback) {
    const held = options.heldMidis ?? new Set([midi]);
    const extraHeld = [...held].filter((n) => !targetSet.has(n));
    const allHeld = heldChord(group.midis, held);
    if (allHeld && extraHeld.length === 0) {
      const position = state.position + 1;
      recordTimingIfEligible(true);
      return {
        position,
        matchedMidis: [],
        wrongMidis: [],
        lastInput: midi,
        attempts,
        correct: state.correct + 1,
        completed: position >= groups.length,
        evidence: weakerEvidence(state.evidence, source),
        rhythmEligible,
        timingOffsetsMs: nextTimingOffsets,
        onTimeHits: nextOnTimeHits,
        rhythmAttempts: nextRhythmAttempts,
      };
    }
    const partial = group.midis.filter((n) => held.has(n));
    return {
      ...state,
      matchedMidis: partial,
      wrongMidis: extraHeld,
      lastInput: midi,
      attempts,
      rhythmEligible,
    };
  }

  // Screen input (or explicit arpeggio fallback) collects notes within the group until complete
  const nextMatched = [...new Set([...state.matchedMidis, midi])].sort(
    (a, b) => a - b,
  );
  if (nextMatched.length >= group.midis.length) {
    const position = state.position + 1;
    recordTimingIfEligible(true);
    return {
      position,
      matchedMidis: [],
      wrongMidis: [],
      lastInput: midi,
      attempts,
      correct: state.correct + 1,
      completed: position >= groups.length,
      evidence: weakerEvidence(state.evidence, source),
      rhythmEligible,
      timingOffsetsMs: nextTimingOffsets,
      onTimeHits: nextOnTimeHits,
      rhythmAttempts: nextRhythmAttempts,
    };
  }

  return {
    ...state,
    matchedMidis: nextMatched,
    wrongMidis: [],
    lastInput: midi,
    attempts,
    rhythmEligible,
  };
}

/**
 * Evaluate a detected simultaneous chord set (e.g. from SimultaneousChordGate or MIDI snapshot).
 */
export function evaluateSimultaneousSet(
  state: GroupPracticeState,
  groups: NoteGroup[],
  detectedMidis: number[],
  source: Evidence,
  options: {
    mode?: PracticeMode;
    timingErrorMs?: number;
    timingToleranceMs?: number;
  } = {},
): GroupPracticeState {
  if (state.completed || state.position >= groups.length) return state;
  const mode = options.mode ?? "wait";
  const group = groups[state.position];
  const targetSet = new Set(group.midis);
  const detectedSet = new Set(detectedMidis);
  const matched = group.midis.filter((n) => detectedSet.has(n));
  const extra = detectedMidis.filter((n) => !targetSet.has(n));
  const complete = matched.length === group.midis.length && extra.length === 0;
  const rhythmEligible = mode === "rhythm";

  if (!complete) {
    return {
      ...state,
      matchedMidis: matched,
      wrongMidis: extra,
      lastInput: detectedMidis[0] ?? state.lastInput,
      attempts: state.attempts + (extra.length > 0 ? 1 : 0),
      rhythmEligible,
    };
  }

  const position = state.position + 1;
  const nextTimingOffsets = [...state.timingOffsetsMs];
  let nextOnTimeHits = state.onTimeHits;
  let nextRhythmAttempts = state.rhythmAttempts;
  if (rhythmEligible && options.timingErrorMs !== undefined) {
    nextRhythmAttempts += 1;
    nextTimingOffsets.push(options.timingErrorMs);
    if (Math.abs(options.timingErrorMs) <= (options.timingToleranceMs ?? 240)) {
      nextOnTimeHits += 1;
    }
  }

  return {
    position,
    matchedMidis: [],
    wrongMidis: [],
    lastInput: detectedMidis[0] ?? null,
    attempts: state.attempts + 1,
    correct: state.correct + 1,
    completed: position >= groups.length,
    evidence: weakerEvidence(state.evidence, source),
    rhythmEligible,
    timingOffsetsMs: nextTimingOffsets,
    onTimeHits: nextOnTimeHits,
    rhythmAttempts: nextRhythmAttempts,
  };
}

export function groupAccuracySummary(state: GroupPracticeState): {
  pitchAccuracy: number;
  rhythmAccuracy: number | null;
} {
  const pitchAccuracy =
    state.attempts > 0
      ? Math.round((100 * state.correct) / state.attempts)
      : 0;
  const rhythmAccuracy =
    state.rhythmEligible && state.rhythmAttempts > 0
      ? Math.round((100 * state.onTimeHits) / state.rhythmAttempts)
      : null;
  return { pitchAccuracy, rhythmAccuracy };
}
