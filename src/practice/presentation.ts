import type { NoteEvent } from "../types";
import type { NoteGroup, PracticeMode } from "./groups";

export interface RecentAcceptanceFlash {
  groupIndex: number;
  midis: number[];
  atMs: number;
  attackIds?: number[];
}

export interface PlaybackSnapshot {
  beat: number | null;
  playbackGroupIndex: number | null;
  playbackTargetMidis: number[];
  playbackSustainedMidis: number[];
}

export interface PracticePresentationSnapshot {
  mode: PracticeMode;
  phase: "idle" | "count-in" | "listening" | "playback" | "completed";
  activeGroupIndex: number | null;
  activeGroupBeat: number | null;
  activeTargetMidis: number[];
  sustainedMidis: number[];
  acceptedGroupIds: number[];
  skippedGroupIds: number[];
  candidateMatchedMidis: number[];
  wrongMidis: number[];
  lastAccepted: RecentAcceptanceFlash | null;
  playheadBeat: number;
  playback: PlaybackSnapshot;
}

/**
 * Derive a single synchronized playback snapshot across Staff, Roll, and Keyboard
 * from a shared beat position on the demo timeline.
 */
export function computePlaybackSnapshotAtBeat(
  demoTimeline: NoteEvent[],
  groups: NoteGroup[],
  beat: number | null,
): PlaybackSnapshot {
  if (beat === null || demoTimeline.length === 0) {
    return {
      beat,
      playbackGroupIndex: null,
      playbackTargetMidis: [],
      playbackSustainedMidis: [],
    };
  }
  const active = demoTimeline.filter(
    (e) => e.t <= beat + 1e-4 && e.t + Math.max(0.125, e.d) > beat + 1e-4,
  );
  if (active.length === 0) {
    return {
      beat,
      playbackGroupIndex: null,
      playbackTargetMidis: [],
      playbackSustainedMidis: [],
    };
  }
  const latestOnset = Math.max(...active.map((e) => e.t));
  const playbackTargetMidis = [
    ...new Set(
      active
        .filter((e) => Math.abs(e.t - latestOnset) <= 0.04)
        .map((e) => e.n),
    ),
  ].sort((a, b) => a - b);
  const playbackSustainedMidis = [
    ...new Set(
      active
        .filter((e) => e.t < latestOnset - 0.04)
        .map((e) => e.n),
    ),
  ].sort((a, b) => a - b);
  let matchIdx = groups.findIndex(
    (g) => Math.abs(g.startBeat - latestOnset) <= 0.04,
  );
  if (matchIdx < 0) {
    matchIdx = groups.findIndex((g) =>
      g.midis.some((m) => playbackTargetMidis.includes(m)),
    );
  }
  return {
    beat,
    playbackGroupIndex: matchIdx >= 0 ? groups[matchIdx].index : null,
    playbackTargetMidis,
    playbackSustainedMidis,
  };
}

export function buildPracticePresentationSnapshot(params: {
  mode: PracticeMode;
  playing: boolean;
  completed: boolean;
  countInBeat: number | null;
  position: number;
  groups: NoteGroup[];
  acceptedGroupIds: number[];
  candidateMatchedMidis: number[];
  wrongMidis: number[];
  lastAccepted: RecentAcceptanceFlash | null;
  playheadBeat: number;
  playback: PlaybackSnapshot;
}): PracticePresentationSnapshot {
  const activeGroup = params.groups[params.position] ?? null;
  const acceptedSet = new Set(params.acceptedGroupIds);
  const skippedGroupIds = params.groups
    .filter((g) => g.index < params.position && !acceptedSet.has(g.index))
    .map((g) => g.index);

  const phase: PracticePresentationSnapshot["phase"] = params.playing
    ? "playback"
    : params.completed
      ? "completed"
      : params.countInBeat !== null
        ? "count-in"
        : activeGroup
          ? "listening"
          : "idle";

  return {
    mode: params.mode,
    phase,
    activeGroupIndex: params.completed || !activeGroup ? null : activeGroup.index,
    activeGroupBeat: params.completed || !activeGroup ? null : activeGroup.startBeat,
    activeTargetMidis: params.playing
      ? params.playback.playbackTargetMidis
      : activeGroup
        ? activeGroup.midis
        : [],
    sustainedMidis: params.playing
      ? params.playback.playbackSustainedMidis
      : activeGroup
        ? activeGroup.sustainedMidis
        : [],
    acceptedGroupIds: params.acceptedGroupIds,
    skippedGroupIds,
    candidateMatchedMidis: params.candidateMatchedMidis,
    wrongMidis: params.wrongMidis,
    lastAccepted: params.lastAccepted,
    playheadBeat: params.playheadBeat,
    playback: params.playback,
  };
}
