import type { Evidence, Hand, NoteEvent } from "../types";
import type { ChordGateEvaluation } from "./chordFeedback";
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
  stepBeats: number;
  measure: number;
  notes: NoteEvent[];
  midis: number[];
  hands: Hand[];
  sustainedNotes: NoteEvent[];
  sustainedMidis: number[];
  releasedNotes: NoteEvent[];
  releasedMidis: number[];
  repeatedMidis: number[];
}

export interface TimelineEntry extends NoteEvent {
  groupIndex: number;
  endBeat: number;
}

export interface PracticeTimeline {
  events: NoteEvent[];
  groups: NoteGroup[];
  beatsPerMeasure: number;
  totalBeats: number;
  timelineEntries: TimelineEntry[];
}

export interface PhraseChunk {
  index: number;
  startGroup: number;
  endGroup: number;
  startMeasure: number;
  endMeasure: number;
  beatOffset: number;
  events: NoteEvent[];
}

export interface HandActionPress {
  midi: number;
  hand: Hand;
  finger: number;
  durationBeats: number;
  isRepeat: boolean;
}

export interface HandActionHold {
  midi: number;
  hand: Hand;
  finger: number;
  remainingBeats: number;
}

export interface HandActionRelease {
  midi: number;
  hand: Hand;
  finger: number;
}

export interface HandActionCue {
  press: HandActionPress[];
  hold: HandActionHold[];
  release: HandActionRelease[];
}

export interface GroupActionDescription {
  L: HandActionCue;
  R: HandActionCue;
}

export interface GroupPracticeState {
  position: number;
  acceptedGroups: number[];
  matchedMidis: number[];
  wrongMidis: number[];
  carryoverHeldMidis: number[];
  lastInput: number | null;
  attempts: number;
  correct: number;
  completed: boolean;
  evidence: Evidence;
  assisted: boolean;
  arpeggioUsed: boolean;
  experimentalAcoustic: boolean;
  simultaneousVerified: boolean;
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
    acceptedGroups: [],
    matchedMidis: [],
    wrongMidis: [],
    carryoverHeldMidis: [],
    lastInput: null,
    attempts: 0,
    correct: 0,
    completed: false,
    evidence: "midi",
    assisted: false,
    arpeggioUsed: false,
    experimentalAcoustic: false,
    simultaneousVerified: true,
    rhythmEligible: mode === "rhythm",
    timingOffsetsMs: [],
    onTimeHits: 0,
    rhythmAttempts: 0,
  };
}

export function sortNoteEventsChronologically(
  events: readonly NoteEvent[],
): NoteEvent[] {
  return [...events].sort(
    (a, b) =>
      a.t - b.t ||
      a.n - b.n ||
      (a.hand === b.hand ? 0 : a.hand === "L" ? -1 : 1),
  );
}

/**
 * Group chronologically sorted NoteEvents into simultaneous onset groups,
 * tracking sustained accompaniment, releases, and repeated attacks.
 */
export function buildNoteGroups(
  events: NoteEvent[],
  options: { beatsPerMeasure?: number; simultaneousEpsilon?: number } = {},
): NoteGroup[] {
  const beatsPerMeasure = Math.max(1, options.beatsPerMeasure ?? 4);
  const eps = options.simultaneousEpsilon ?? 0.04;
  if (events.length === 0) return [];

  const sorted = sortNoteEventsChronologically(events);
  const raw: NoteEvent[][] = [];

  for (const ev of sorted) {
    const last = raw[raw.length - 1];
    if (last && Math.abs(ev.t - last[0].t) <= eps) {
      last.push(ev);
    } else {
      raw.push([ev]);
    }
  }

  const baseGroups = raw.map((notes, index) => {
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

  return baseGroups.map((group, idx) => {
    const startBeat = group.startBeat;
    const nextGroup = baseGroups[idx + 1];
    const stepBeats = nextGroup
      ? Math.max(0.125, Number((nextGroup.startBeat - startBeat).toFixed(4)))
      : group.durationBeats;

    const attackSet = new Set(group.midis);

    // Notes started in an earlier group that are still sounding across startBeat
    const sustainedNotes: NoteEvent[] = [];
    for (let j = 0; j < idx; j++) {
      for (const prevEv of baseGroups[j].notes) {
        const endBeat = prevEv.t + Math.max(0.125, prevEv.d);
        if (
          prevEv.t < startBeat - eps &&
          endBeat > startBeat + eps &&
          !attackSet.has(prevEv.n)
        ) {
          sustainedNotes.push(prevEv);
        }
      }
    }
    sustainedNotes.sort((a, b) => a.n - b.n);
    const sustainedMidis = [...new Set(sustainedNotes.map((n) => n.n))].sort(
      (a, b) => a - b,
    );

    const prevGroup = idx > 0 ? baseGroups[idx - 1] : null;
    const releasedNotes: NoteEvent[] = [];
    const prevSoundingMidis = new Set<number>();

    if (prevGroup) {
      // Any note attacked in prevGroup or sustained during prevGroup was sounding at prevGroup.startBeat
      const prevSustained = new Set<NoteEvent>();
      for (let j = 0; j < idx - 1; j++) {
        for (const earlierEv of baseGroups[j].notes) {
          const endBeat = earlierEv.t + Math.max(0.125, earlierEv.d);
          if (
            earlierEv.t < prevGroup.startBeat - eps &&
            endBeat > prevGroup.startBeat + eps
          ) {
            prevSustained.add(earlierEv);
          }
        }
      }

      const prevCandidates = [...prevGroup.notes, ...prevSustained];
      for (const cand of prevCandidates) {
        prevSoundingMidis.add(cand.n);
        const endBeat = cand.t + Math.max(0.125, cand.d);
        if (endBeat <= startBeat + eps) {
          releasedNotes.push(cand);
        }
      }
    }

    releasedNotes.sort((a, b) => a.n - b.n);
    const releasedMidis = [...new Set(releasedNotes.map((n) => n.n))].sort(
      (a, b) => a - b,
    );
    const repeatedMidis = group.midis.filter((m) => prevSoundingMidis.has(m));

    return {
      ...group,
      stepBeats,
      sustainedNotes,
      sustainedMidis,
      releasedNotes,
      releasedMidis,
      repeatedMidis,
    };
  });
}

/**
 * Shared group-aware timeline consumed across playback, falling-note roll,
 * staff notation, keyboard highlighting, and practice evaluation.
 */
export function buildPracticeTimeline(
  events: NoteEvent[],
  options: { beatsPerMeasure?: number; simultaneousEpsilon?: number } = {},
): PracticeTimeline {
  const beatsPerMeasure = Math.max(1, options.beatsPerMeasure ?? 4);
  const sorted = sortNoteEventsChronologically(events);
  const groups = buildNoteGroups(sorted, {
    beatsPerMeasure,
    simultaneousEpsilon: options.simultaneousEpsilon,
  });
  const totalBeats =
    sorted.length > 0
      ? Math.max(...sorted.map((e) => e.t + Math.max(0.25, e.d)))
      : 0;
  const timelineEntries: TimelineEntry[] = groups.flatMap((g) =>
    g.notes.map((ev) => ({
      ...ev,
      groupIndex: g.index,
      endBeat: Number((ev.t + Math.max(0.125, ev.d)).toFixed(4)),
    })),
  );
  return {
    events: sorted,
    groups,
    beatsPerMeasure,
    totalBeats,
    timelineEntries,
  };
}

/**
 * Describe per-hand press, hold, and release actions for the active note group.
 */
export function describeGroupActions(
  groups: readonly NoteGroup[],
  position: number,
): GroupActionDescription {
  const empty: GroupActionDescription = {
    L: { press: [], hold: [], release: [] },
    R: { press: [], hold: [], release: [] },
  };
  const group = groups[position];
  if (!group) return empty;

  const repeatSet = new Set(group.repeatedMidis);
  const pressSet = new Set(group.midis);

  for (const ev of group.notes) {
    empty[ev.hand].press.push({
      midi: ev.n,
      hand: ev.hand,
      finger: ev.f,
      durationBeats: ev.d,
      isRepeat: repeatSet.has(ev.n),
    });
  }

  for (const ev of group.sustainedNotes) {
    const remainingBeats = Math.max(
      0,
      Number((ev.t + Math.max(0.125, ev.d) - group.startBeat).toFixed(4)),
    );
    empty[ev.hand].hold.push({
      midi: ev.n,
      hand: ev.hand,
      finger: ev.f,
      remainingBeats,
    });
  }

  const seenRelease = new Set<string>();
  for (const ev of group.releasedNotes) {
    if (pressSet.has(ev.n)) continue;
    const key = `${ev.hand}:${ev.n}`;
    if (seenRelease.has(key)) continue;
    seenRelease.add(key);
    empty[ev.hand].release.push({
      midi: ev.n,
      hand: ev.hand,
      finger: ev.f,
    });
  }

  for (const h of ["L", "R"] as const) {
    empty[h].press.sort((a, b) => a.midi - b.midi);
    empty[h].hold.sort((a, b) => a.midi - b.midi);
    empty[h].release.sort((a, b) => a.midi - b.midi);
  }

  return empty;
}

/**
 * Slice events belonging to an inclusive 1-based measure range, rebasing timestamps
 * to beat 0 and clamping durations so notes do not spill past the loop boundary.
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
  const endBeat = endMeasure * beatsPerMeasure;
  const maxBeat = endBeat - 1e-6;
  const sliced = events.filter((e) => e.t >= minBeat && e.t < maxBeat);
  if (sliced.length === 0) return [];
  const offset = (startMeasure - 1) * beatsPerMeasure;
  return sliced.map((e) => {
    const maxDur = Math.max(0.25, Number((endBeat - e.t).toFixed(4)));
    return {
      ...e,
      t: Math.max(0, Number((e.t - offset).toFixed(4))),
      d: Math.min(e.d, maxDur),
    };
  });
}

/**
 * Partition note groups into listen-and-repeat phrase chunks (default 2 measures per phrase),
 * rebasing chunk event timestamps relative to the start of the phrase.
 */
export function splitPhraseChunks(
  groups: NoteGroup[],
  barsPerPhrase = 2,
  beatsPerMeasure = 4,
): PhraseChunk[] {
  if (groups.length === 0) return [];
  const size = Math.max(1, barsPerPhrase);
  const bpmMeasure = Math.max(1, beatsPerMeasure);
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
    const beatOffset = (startMeasure - 1) * bpmMeasure;
    const phraseEndBeat = endMeasure * bpmMeasure;
    const events = list.flatMap((g) =>
      g.notes.map((ev) => {
        const maxDur = Math.max(
          0.25,
          Number((phraseEndBeat - ev.t).toFixed(4)),
        );
        return {
          ...ev,
          t: Math.max(0, Number((ev.t - beatOffset).toFixed(4))),
          d: Math.min(ev.d, maxDur),
        };
      }),
    );
    chunks.push({
      index: chunks.length,
      startGroup,
      endGroup,
      startMeasure,
      endMeasure,
      beatOffset,
      events,
    });
  }
  return chunks;
}

export function scaleTempo(baseBpm: number, multiplier: number): number {
  return Math.max(40, Math.min(180, Math.round((baseBpm * multiplier) / 5) * 5));
}

export function expectedBeatTimeMs(
  anchorWallMs: number,
  groupStartBeat: number,
  baseStartBeat: number,
  bpm: number,
): number {
  const safeBpm = Math.max(30, bpm);
  return anchorWallMs + ((groupStartBeat - baseStartBeat) * 60000) / safeBpm;
}

/**
 * Navigate manually between note groups without marking skipped groups completed.
 */
export function moveGroupPosition(
  state: GroupPracticeState,
  delta: number,
  totalGroups: number,
): GroupPracticeState {
  if (totalGroups <= 0) return state;
  const position = Math.max(0, Math.min(totalGroups, state.position + delta));
  const completed =
    state.acceptedGroups.length >= totalGroups && position >= totalGroups;
  return {
    ...state,
    position,
    matchedMidis: [],
    wrongMidis: [],
    carryoverHeldMidis: [],
    lastInput: null,
    completed,
  };
}

function advanceAcceptedGroup(
  state: GroupPracticeState,
  groups: NoteGroup[],
  activeGroup: NoteGroup,
  source: Evidence,
  meta: {
    rhythmEligible: boolean;
    nextTimingOffsets: number[];
    nextOnTimeHits: number;
    nextRhythmAttempts: number;
    attempts: number;
    lastInput: number | null;
    assistedDelta: boolean;
    arpeggioDelta: boolean;
    experimentalDelta: boolean;
    simultaneousDelta: boolean;
    nextCarryoverHeldMidis?: number[];
  },
): GroupPracticeState {
  const acceptedGroups = state.acceptedGroups.includes(activeGroup.index)
    ? state.acceptedGroups
    : [...state.acceptedGroups, activeGroup.index];

  // Jump to first remaining unaccepted group >= current position+1, else wrap/end
  let nextPos = state.position + 1;
  while (
    nextPos < groups.length &&
    acceptedGroups.includes(groups[nextPos].index)
  ) {
    nextPos++;
  }
  if (nextPos >= groups.length && acceptedGroups.length < groups.length) {
    const firstMissing = groups.findIndex(
      (g) => !acceptedGroups.includes(g.index),
    );
    if (firstMissing >= 0) nextPos = firstMissing;
  }

  const completed =
    groups.length > 0 && acceptedGroups.length === groups.length;
  const arpeggioUsed = state.arpeggioUsed || meta.arpeggioDelta;
  const assisted = state.assisted || meta.assistedDelta || arpeggioUsed;
  const experimentalAcoustic =
    state.experimentalAcoustic || meta.experimentalDelta;

  return {
    position: completed ? groups.length : nextPos,
    acceptedGroups,
    matchedMidis: [],
    wrongMidis: [],
    carryoverHeldMidis: meta.nextCarryoverHeldMidis ?? [],
    lastInput: meta.lastInput,
    attempts: meta.attempts,
    correct: acceptedGroups.length,
    completed,
    evidence: weakerEvidence(state.evidence, source),
    assisted,
    arpeggioUsed,
    experimentalAcoustic,
    simultaneousVerified:
      state.simultaneousVerified &&
      meta.simultaneousDelta &&
      !arpeggioUsed &&
      !experimentalAcoustic,
    rhythmEligible: meta.rhythmEligible,
    timingOffsetsMs: meta.nextTimingOffsets,
    onTimeHits: meta.nextOnTimeHits,
    rhythmAttempts: meta.nextRhythmAttempts,
  };
}

/**
 * Evaluate a single incoming note event (from screen click, MIDI note-on, or single-pitch mic)
 * against the active NoteGroup.
 * Distinguishes newly attacked keys from previously held carryover keys and legitimately sustained notes.
 */
export function evaluateSingleGroupNote(
  state: GroupPracticeState,
  groups: NoteGroup[],
  midi: number,
  source: Evidence,
  options: {
    mode?: PracticeMode;
    heldMidis?: Set<number>;
    allowedSustainedMidis?: number[];
    allowArpeggioFallback?: boolean;
    timingErrorMs?: number;
    timingToleranceMs?: number;
  } = {},
): GroupPracticeState {
  if (state.completed || state.position >= groups.length) return state;
  const mode = options.mode ?? "wait";
  const group = groups[state.position];
  const targetSet = new Set(group.midis);
  const allowedSustainedSet = new Set(
    options.allowedSustainedMidis ?? group.sustainedMidis,
  );
  // Receiving a fresh note-on for `midi` proves a new physical attack on `midi`
  const nextCarryover = state.carryoverHeldMidis.filter((n) => n !== midi);
  const carryoverSet = new Set(nextCarryover);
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
      carryoverHeldMidis: nextCarryover,
      lastInput: midi,
      attempts,
      wrongMidis: [...new Set([...state.wrongMidis, midi])],
      rhythmEligible,
      rhythmAttempts: rhythmEligible ? nextRhythmAttempts + 1 : nextRhythmAttempts,
    };
  }

  // 1-note group completes cleanly on fresh target strike (ignoring legitimately sustained accompaniment)
  if (group.midis.length === 1) {
    if (source === "midi" && options.heldMidis) {
      const extraHeld = [...options.heldMidis].filter(
        (n) => !targetSet.has(n) && !allowedSustainedSet.has(n),
      );
      if (extraHeld.length > 0) {
        return {
          ...state,
          carryoverHeldMidis: nextCarryover,
          matchedMidis: [],
          wrongMidis: extraHeld,
          lastInput: midi,
          attempts,
          rhythmEligible,
        };
      }
    }
    recordTimingIfEligible(true);
    return advanceAcceptedGroup(state, groups, group, source, {
      rhythmEligible,
      nextTimingOffsets,
      nextOnTimeHits,
      nextRhythmAttempts,
      attempts,
      lastInput: midi,
      assistedDelta: false,
      arpeggioDelta: false,
      experimentalDelta: false,
      simultaneousDelta: true,
      nextCarryoverHeldMidis: options.heldMidis
        ? [...options.heldMidis]
        : [midi],
    });
  }

  // Multi-note group with single-pitch microphone cannot verify simultaneous chords unless explicit arpeggio fallback is enabled.
  // Do NOT accumulate matchedMidis so explicit mono mode never displays all chord notes as matched/accepted while unable to advance.
  if (source === "microphone" && !options.allowArpeggioFallback) {
    return {
      ...state,
      carryoverHeldMidis: nextCarryover,
      matchedMidis: [],
      wrongMidis: [],
      lastInput: midi,
      attempts,
      rhythmEligible,
    };
  }

  // Multi-note group with MIDI requires all chord notes freshly held together (unless explicit arpeggio fallback requested)
  if (source === "midi" && !options.allowArpeggioFallback) {
    const held = options.heldMidis ?? new Set([midi]);
    const extraHeld = [...held].filter(
      (n) => !targetSet.has(n) && !allowedSustainedSet.has(n),
    );
    const freshMatched = group.midis.filter(
      (n) => held.has(n) && !carryoverSet.has(n),
    );
    const allFreshHeld =
      freshMatched.length === group.midis.length && extraHeld.length === 0;
    if (allFreshHeld) {
      recordTimingIfEligible(true);
      return advanceAcceptedGroup(state, groups, group, source, {
        rhythmEligible,
        nextTimingOffsets,
        nextOnTimeHits,
        nextRhythmAttempts,
        attempts,
        lastInput: midi,
        assistedDelta: false,
        arpeggioDelta: false,
        experimentalDelta: false,
        simultaneousDelta: true,
        nextCarryoverHeldMidis: [...held],
      });
    }
    return {
      ...state,
      carryoverHeldMidis: nextCarryover,
      matchedMidis: freshMatched,
      wrongMidis: extraHeld,
      lastInput: midi,
      attempts,
      rhythmEligible,
    };
  }

  // Multi-note group via sequential screen taps or explicit arpeggio fallback: marks arpeggioUsed/assisted
  const held = options.heldMidis;
  const isSimultaneousScreenHold =
    !options.allowArpeggioFallback &&
    source === "screen" &&
    held !== undefined &&
    (() => {
      const extraHeld = [...held].filter(
        (n) => !targetSet.has(n) && !allowedSustainedSet.has(n),
      );
      const freshMatched = group.midis.filter(
        (n) => held.has(n) && !carryoverSet.has(n),
      );
      return freshMatched.length === group.midis.length && extraHeld.length === 0;
    })();

  if (isSimultaneousScreenHold) {
    recordTimingIfEligible(true);
    return advanceAcceptedGroup(state, groups, group, source, {
      rhythmEligible,
      nextTimingOffsets,
      nextOnTimeHits,
      nextRhythmAttempts,
      attempts,
      lastInput: midi,
      assistedDelta: false,
      arpeggioDelta: false,
      experimentalDelta: false,
      simultaneousDelta: true,
      nextCarryoverHeldMidis: held ? [...held] : [midi],
    });
  }

  const nextMatched = [...new Set([...state.matchedMidis, midi])].sort(
    (a, b) => a - b,
  );
  if (nextMatched.length >= group.midis.length) {
    recordTimingIfEligible(true);
    return advanceAcceptedGroup(state, groups, group, source, {
      rhythmEligible,
      nextTimingOffsets,
      nextOnTimeHits,
      nextRhythmAttempts,
      attempts,
      lastInput: midi,
      assistedDelta: true,
      arpeggioDelta: true,
      experimentalDelta: false,
      simultaneousDelta: false,
      nextCarryoverHeldMidis: held ? [...held] : [],
    });
  }

  return {
    ...state,
    carryoverHeldMidis: nextCarryover,
    matchedMidis: nextMatched,
    wrongMidis: [],
    lastInput: midi,
    attempts,
    rhythmEligible,
  };
}

/**
 * Evaluate a detected simultaneous set (from SimultaneousChordGate / experimental polyphonic mic or simultaneous snapshot).
 * Works cleanly for BOTH 1-note targets and multi-note chord targets inside mixed exercises,
 * while tolerating legitimately sustained notes passed in `options.sustainedMidis`
 * and tentative/ghost notes already tolerated by SimultaneousChordGate via `options.ignoredExtraMidis`.
 */
export function evaluateSimultaneousSet(
  state: GroupPracticeState,
  groups: NoteGroup[],
  detectedMidis: number[],
  source: Evidence,
  options: {
    mode?: PracticeMode;
    sustainedMidis?: number[];
    ignoredExtraMidis?: number[];
    timingErrorMs?: number;
    timingToleranceMs?: number;
  } = {},
): GroupPracticeState {
  if (state.completed || state.position >= groups.length) return state;
  const mode = options.mode ?? "wait";
  const group = groups[state.position];
  const targetSet = new Set(group.midis);
  const sustainedSet = new Set(options.sustainedMidis ?? []);
  const ignoredExtraSet = new Set(options.ignoredExtraMidis ?? []);
  const detectedSet = new Set(detectedMidis);
  const matched = group.midis.filter((n) => detectedSet.has(n));
  const extra = detectedMidis.filter(
    (n) =>
      !targetSet.has(n) && !sustainedSet.has(n) && !ignoredExtraSet.has(n),
  );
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

  return advanceAcceptedGroup(state, groups, group, source, {
    rhythmEligible,
    nextTimingOffsets,
    nextOnTimeHits,
    nextRhythmAttempts,
    attempts: state.attempts + 1,
    lastInput: matched[0] ?? detectedMidis[0] ?? null,
    assistedDelta: false,
    arpeggioDelta: false,
    experimentalDelta: source === "microphone",
    simultaneousDelta: source === "midi" || source === "screen",
    nextCarryoverHeldMidis: [...detectedSet].filter(
      (n) => !ignoredExtraSet.has(n),
    ),
  });
}

export function pruneCarryoverHeldMidis(
  carryoverHeldMidis: number[],
  activeMidis: number[],
  releasedMidis: number[],
): number[] {
  if (carryoverHeldMidis.length === 0) return carryoverHeldMidis;
  const releasedSet = new Set(releasedMidis);
  const activeSet = new Set(activeMidis);
  const pruned = carryoverHeldMidis.filter(
    (m) => !releasedSet.has(m) && activeSet.has(m),
  );
  return pruned.length === carryoverHeldMidis.length
    ? carryoverHeldMidis
    : pruned;
}

/**
 * Shared progression bridge between SimultaneousChordGate decisions and
 * GroupPracticeState used identically by live Practice.tsx and offline replayEngine.ts.
 */
export function applySimultaneousGateDecision(
  state: GroupPracticeState,
  groups: NoteGroup[],
  decision: Pick<
    ChordGateEvaluation,
    | "accepted"
    | "analysis"
    | "sustainedTailMidis"
    | "tentativeExtraMidis"
    | "freshExtraMidis"
  >,
  source: Evidence,
  options: {
    mode?: PracticeMode;
    timingErrorMs?: number;
    timingToleranceMs?: number;
  } = {},
): { state: GroupPracticeState; progressed: boolean } {
  if (!decision.accepted || decision.freshExtraMidis.length > 0) {
    return { state, progressed: false };
  }
  const prevPosition = state.position;
  const prevAcceptedCount = state.acceptedGroups.length;
  const prevCompleted = state.completed;
  const next = evaluateSimultaneousSet(
    state,
    groups,
    decision.analysis.detectedMidis,
    source,
    {
      mode: options.mode,
      sustainedMidis: decision.sustainedTailMidis,
      ignoredExtraMidis: decision.tentativeExtraMidis,
      timingErrorMs: options.timingErrorMs,
      timingToleranceMs: options.timingToleranceMs,
    },
  );
  const progressed =
    next.position !== prevPosition ||
    next.acceptedGroups.length > prevAcceptedCount ||
    (next.completed && !prevCompleted);
  return { state: next, progressed };
}

/**
 * Deduplicate rejected genuine-extra attempts per physical attack signature across frames.
 */
export function recordRejectedGateExtraAttempt(
  state: GroupPracticeState,
  groupIndex: number,
  detectedNotes: { midi: number; attackId?: number; onsetMs?: number }[],
  freshExtraMidis: number[],
  lastAttemptKey: string | null,
): { state: GroupPracticeState; nextAttemptKey: string | null } {
  if (freshExtraMidis.length === 0) {
    return { state, nextAttemptKey: lastAttemptKey };
  }
  const extraSig = detectedNotes
    .filter((d) => freshExtraMidis.includes(d.midi))
    .map((d) => `${d.midi}:${d.attackId ?? d.onsetMs ?? 0}`)
    .sort()
    .join(",");
  const attemptKey = `${groupIndex}|${extraSig}`;
  if (lastAttemptKey === attemptKey) {
    return { state, nextAttemptKey: lastAttemptKey };
  }
  return {
    state: {
      ...state,
      attempts: state.attempts + 1,
      wrongMidis: [...freshExtraMidis],
      lastInput: freshExtraMidis[0] ?? state.lastInput,
    },
    nextAttemptKey: attemptKey,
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
