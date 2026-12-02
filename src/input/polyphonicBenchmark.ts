import { AttackGate } from "./microphone";
import { percentileValue, type RecordingSource } from "./benchmark";
import { estimatePitch, frequencyToMidi } from "./pitch";
import {
  detectPolyphonicFrame,
  PolyphonicNoteTracker,
} from "./polyphonicDsp";

export type PolyphonicDetectorType =
  | "monophonic"
  | "experimental-polyphonic";

export interface PolyphonicNoteEvent {
  midi: number;
  onsetMs: number;
  offsetMs?: number;
  tag?: string;
}

export interface LabeledChordEvent {
  midis: number[];
  onsetMs: number;
  offsetMs?: number;
  label?: string;
}

export interface PolyphonicRecording {
  id: string;
  source: RecordingSource;
  description: string;
  sampleRate: number;
  samples: Float32Array;
  notes: PolyphonicNoteEvent[];
  chords?: LabeledChordEvent[];
  a4Hz?: number;
}

export interface PolyphonicBenchmarkConfig {
  detector: PolyphonicDetectorType;
  windowSize?: number;
  hopMs?: number;
  thresholdRms?: number;
  afterMs?: number;
}

export interface PolyphonicRecordingEvaluation {
  id: string;
  source: RecordingSource;
  detector: PolyphonicDetectorType;
  windowSize: number;
  hopMs: number;
  totalExpectedNotes: number;
  totalDetectedNotes: number;
  truePositiveNotes: number;
  wrongPitchNotes: number;
  octaveErrors: number;
  missedNotes: number;
  falsePositives: number;
  notePrecision: number;
  noteRecall: number;
  noteF1: number;
  octaveErrorRate: number;
  totalExpectedChords: number;
  chordExactMatches: number;
  chordPrecision: number;
  chordRecall: number;
  chordF1: number;
  computeMsSamples: number[];
  offlineDetectionLatenciesMs: number[];
  medianComputeMs: number;
  p95ComputeMs: number;
  medianOfflineDetectionLatencyMs: number | null;
  p95OfflineDetectionLatencyMs: number | null;
}

export interface PolyphonicSuiteSummary {
  source: RecordingSource;
  detector: PolyphonicDetectorType;
  windowSize: number;
  hopMs: number;
  recordings: number;
  totalExpectedNotes: number;
  totalDetectedNotes: number;
  truePositiveNotes: number;
  wrongPitchNotes: number;
  octaveErrors: number;
  missedNotes: number;
  falsePositives: number;
  notePrecision: number;
  noteRecall: number;
  noteF1: number;
  octaveErrorRate: number;
  totalExpectedChords: number;
  chordExactMatches: number;
  chordPrecision: number;
  chordRecall: number;
  chordF1: number;
  medianComputeMs: number;
  p95ComputeMs: number;
  medianOfflineDetectionLatencyMs: number | null;
  p95OfflineDetectionLatencyMs: number | null;
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

function sameSet(a: number[], b: Set<number>): boolean {
  if (a.length !== b.size) return false;
  for (const m of a) if (!b.has(m)) return false;
  return true;
}

export function evaluatePolyphonicRecording(
  recording: PolyphonicRecording,
  config: PolyphonicBenchmarkConfig,
): PolyphonicRecordingEvaluation {
  const { detector } = config;
  const windowSize = config.windowSize ?? 4096;
  const hopMs = config.hopMs ?? 30;
  const hopSamples = Math.max(
    1,
    Math.round((hopMs / 1000) * recording.sampleRate),
  );
  const thresholdRms = config.thresholdRms ?? 0.007;
  const afterMs = config.afterMs ?? 380;
  const a4Hz = recording.a4Hz ?? 440;

  const monoGate = new AttackGate();
  const polyTracker = new PolyphonicNoteTracker();
  let prevSpectrum: Float32Array | undefined;

  const computeMsSamples: number[] = [];
  const noteOnsets: { midi: number; timeMs: number }[] = [];
  const activeFrames: { timeMs: number; midis: Set<number> }[] = [];

  for (
    let start = 0;
    start + windowSize <= recording.samples.length;
    start += hopSamples
  ) {
    const frame = recording.samples.subarray(start, start + windowSize);
    const frameTimeMs = ((start + windowSize) / recording.sampleRate) * 1000;

    let sq = 0;
    for (let i = 0; i < frame.length; i++) sq += frame[i] * frame[i];
    const rms = Math.sqrt(sq / frame.length);

    if (detector === "monophonic") {
      let nextSpec: Float32Array | undefined;
      const t0 = performance.now();
      const est = estimatePitch(frame, recording.sampleRate, {
        algorithm: "yin-harmonic",
        minRms: thresholdRms,
        prevSpectrum,
        onSpectrum: (s) => {
          nextSpec = s;
        },
      });
      computeMsSamples.push(performance.now() - t0);
      if (nextSpec) prevSpectrum = nextSpec;

      const match = est ? frequencyToMidi(est.f, a4Hz) : null;
      const valid =
        est &&
        match &&
        match.midi >= 21 &&
        match.midi <= 108 &&
        Math.abs(match.cents) <= 45
          ? match.midi
          : null;

      const gateRes = monoGate.feedDetailed(valid, rms, frameTimeMs, {
        confidence: est?.confidence,
        flux: est?.spectralFlux,
        thresholdRms,
      });
      if (gateRes.trigger && valid !== null) {
        noteOnsets.push({ midi: valid, timeMs: frameTimeMs });
      }
      activeFrames.push({
        timeMs: frameTimeMs,
        midis:
          gateRes.activeNote !== null
            ? new Set([gateRes.activeNote])
            : new Set(),
      });
    } else {
      const t0 = performance.now();
      const res = detectPolyphonicFrame(frame, recording.sampleRate, {
        a4Hz,
        minRms: thresholdRms,
      });
      const tracked = polyTracker.feed(res.notes, rms, frameTimeMs, thresholdRms);
      computeMsSamples.push(performance.now() - t0);

      for (const onset of tracked.onsets) {
        noteOnsets.push({ midi: onset.midi, timeMs: frameTimeMs });
      }
      activeFrames.push({
        timeMs: frameTimeMs,
        midis: new Set(tracked.active.map((n) => n.midi)),
      });
    }
  }

  // Strictly causal two-pass note matching
  const matchedGt = new Array<boolean>(recording.notes.length).fill(false);
  const detConsumed = new Array<boolean>(noteOnsets.length).fill(false);
  const offlineDetectionLatenciesMs: number[] = [];
  let truePositiveNotes = 0;
  let wrongPitchNotes = 0;
  let octaveErrors = 0;

  for (let dIdx = 0; dIdx < noteOnsets.length; dIdx++) {
    const det = noteOnsets[dIdx];
    let bestGtIdx = -1;
    let bestDist = Infinity;
    for (let gIdx = 0; gIdx < recording.notes.length; gIdx++) {
      if (matchedGt[gIdx]) continue;
      const gt = recording.notes[gIdx];
      if (det.midi !== gt.midi) continue;
      if (det.timeMs < gt.onsetMs || det.timeMs > gt.onsetMs + afterMs) continue;
      const dist = det.timeMs - gt.onsetMs;
      if (dist < bestDist) {
        bestDist = dist;
        bestGtIdx = gIdx;
      }
    }
    if (bestGtIdx >= 0) {
      matchedGt[bestGtIdx] = true;
      detConsumed[dIdx] = true;
      truePositiveNotes++;
      offlineDetectionLatenciesMs.push(
        Math.max(0, det.timeMs - recording.notes[bestGtIdx].onsetMs),
      );
    }
  }

  for (let dIdx = 0; dIdx < noteOnsets.length; dIdx++) {
    if (detConsumed[dIdx]) continue;
    const det = noteOnsets[dIdx];
    let bestGtIdx = -1;
    let bestDist = Infinity;
    for (let gIdx = 0; gIdx < recording.notes.length; gIdx++) {
      if (matchedGt[gIdx]) continue;
      const gt = recording.notes[gIdx];
      if (det.timeMs < gt.onsetMs || det.timeMs > gt.onsetMs + afterMs) continue;
      const dist = det.timeMs - gt.onsetMs;
      if (dist < bestDist) {
        bestDist = dist;
        bestGtIdx = gIdx;
      }
    }
    if (bestGtIdx >= 0) {
      matchedGt[bestGtIdx] = true;
      detConsumed[dIdx] = true;
      wrongPitchNotes++;
      const diff = Math.abs(det.midi - recording.notes[bestGtIdx].midi);
      if (diff > 0 && diff % 12 === 0) octaveErrors++;
    }
  }

  const falsePositives = detConsumed.filter((c) => !c).length;
  const missedNotes = matchedGt.filter((m) => !m).length;
  const totalExpectedNotes = recording.notes.length;
  const totalDetectedNotes = noteOnsets.length;
  const notePrecision =
    totalDetectedNotes > 0 ? round3(truePositiveNotes / totalDetectedNotes) : 0;
  const noteRecall =
    totalExpectedNotes > 0 ? round3(truePositiveNotes / totalExpectedNotes) : 0;
  const noteF1 =
    notePrecision + noteRecall > 0
      ? round3((2 * notePrecision * noteRecall) / (notePrecision + noteRecall))
      : 0;
  const matchedOnsets = truePositiveNotes + wrongPitchNotes;

  // Chord-level evaluation: exact simultaneous active set within [onsetMs, onsetMs + afterMs]
  const chords = recording.chords ?? [];
  let chordExactMatches = 0;
  let chordWrongOrPartial = 0;
  for (const ch of chords) {
    const windowFrames = activeFrames.filter(
      (f) => f.timeMs >= ch.onsetMs && f.timeMs <= ch.onsetMs + afterMs,
    );
    const hasExact = windowFrames.some((f) => sameSet(ch.midis, f.midis));
    if (hasExact) {
      chordExactMatches++;
    } else if (windowFrames.some((f) => f.midis.size > 0)) {
      chordWrongOrPartial++;
    }
  }

  const totalExpectedChords = chords.length;
  const chordDenominator = chordExactMatches + chordWrongOrPartial;
  const chordPrecision =
    chordDenominator > 0 ? round3(chordExactMatches / chordDenominator) : 0;
  const chordRecall =
    totalExpectedChords > 0
      ? round3(chordExactMatches / totalExpectedChords)
      : 0;
  const chordF1 =
    chordPrecision + chordRecall > 0
      ? round3(
          (2 * chordPrecision * chordRecall) / (chordPrecision + chordRecall),
        )
      : 0;

  return {
    id: recording.id,
    source: recording.source,
    detector,
    windowSize,
    hopMs,
    totalExpectedNotes,
    totalDetectedNotes,
    truePositiveNotes,
    wrongPitchNotes,
    octaveErrors,
    missedNotes,
    falsePositives,
    notePrecision,
    noteRecall,
    noteF1,
    octaveErrorRate:
      matchedOnsets > 0 ? round3(octaveErrors / matchedOnsets) : 0,
    totalExpectedChords,
    chordExactMatches,
    chordPrecision,
    chordRecall,
    chordF1,
    computeMsSamples,
    offlineDetectionLatenciesMs,
    medianComputeMs: round3(percentileValue(computeMsSamples, 0.5) ?? 0),
    p95ComputeMs: round3(percentileValue(computeMsSamples, 0.95) ?? 0),
    medianOfflineDetectionLatencyMs:
      offlineDetectionLatenciesMs.length > 0
        ? round3(percentileValue(offlineDetectionLatenciesMs, 0.5) ?? 0)
        : null,
    p95OfflineDetectionLatencyMs:
      offlineDetectionLatenciesMs.length > 0
        ? round3(percentileValue(offlineDetectionLatenciesMs, 0.95) ?? 0)
        : null,
  };
}

export function aggregatePolyphonicMetrics(
  evaluations: PolyphonicRecordingEvaluation[],
  source: RecordingSource,
  detector: PolyphonicDetectorType,
): PolyphonicSuiteSummary {
  const filtered = evaluations.filter(
    (e) => e.source === source && e.detector === detector,
  );
  const windowSize = filtered[0]?.windowSize ?? 4096;
  const hopMs = filtered[0]?.hopMs ?? 30;
  const totalExpectedNotes = filtered.reduce(
    (s, e) => s + e.totalExpectedNotes,
    0,
  );
  const totalDetectedNotes = filtered.reduce(
    (s, e) => s + e.totalDetectedNotes,
    0,
  );
  const truePositiveNotes = filtered.reduce(
    (s, e) => s + e.truePositiveNotes,
    0,
  );
  const wrongPitchNotes = filtered.reduce((s, e) => s + e.wrongPitchNotes, 0);
  const octaveErrors = filtered.reduce((s, e) => s + e.octaveErrors, 0);
  const missedNotes = filtered.reduce((s, e) => s + e.missedNotes, 0);
  const falsePositives = filtered.reduce((s, e) => s + e.falsePositives, 0);
  const totalExpectedChords = filtered.reduce(
    (s, e) => s + e.totalExpectedChords,
    0,
  );
  const chordExactMatches = filtered.reduce(
    (s, e) => s + e.chordExactMatches,
    0,
  );
  const allCompute = filtered.flatMap((e) => e.computeMsSamples);
  const allLatencies = filtered.flatMap((e) => e.offlineDetectionLatenciesMs);

  const notePrecision =
    totalDetectedNotes > 0 ? round3(truePositiveNotes / totalDetectedNotes) : 0;
  const noteRecall =
    totalExpectedNotes > 0 ? round3(truePositiveNotes / totalExpectedNotes) : 0;
  const noteF1 =
    notePrecision + noteRecall > 0
      ? round3((2 * notePrecision * noteRecall) / (notePrecision + noteRecall))
      : 0;
  const matchedOnsets = truePositiveNotes + wrongPitchNotes;

  const avgChordPrec =
    filtered.filter((e) => e.totalExpectedChords > 0).length > 0
      ? round3(
          filtered
            .filter((e) => e.totalExpectedChords > 0)
            .reduce((s, e) => s + e.chordPrecision, 0) /
            filtered.filter((e) => e.totalExpectedChords > 0).length,
        )
      : 0;
  const chordRecall =
    totalExpectedChords > 0
      ? round3(chordExactMatches / totalExpectedChords)
      : 0;
  const chordF1 =
    avgChordPrec + chordRecall > 0
      ? round3((2 * avgChordPrec * chordRecall) / (avgChordPrec + chordRecall))
      : 0;

  return {
    source,
    detector,
    windowSize,
    hopMs,
    recordings: filtered.length,
    totalExpectedNotes,
    totalDetectedNotes,
    truePositiveNotes,
    wrongPitchNotes,
    octaveErrors,
    missedNotes,
    falsePositives,
    notePrecision,
    noteRecall,
    noteF1,
    octaveErrorRate:
      matchedOnsets > 0 ? round3(octaveErrors / matchedOnsets) : 0,
    totalExpectedChords,
    chordExactMatches,
    chordPrecision: avgChordPrec,
    chordRecall,
    chordF1,
    medianComputeMs: round3(percentileValue(allCompute, 0.5) ?? 0),
    p95ComputeMs: round3(percentileValue(allCompute, 0.95) ?? 0),
    medianOfflineDetectionLatencyMs:
      allLatencies.length > 0
        ? round3(percentileValue(allLatencies, 0.5) ?? 0)
        : null,
    p95OfflineDetectionLatencyMs:
      allLatencies.length > 0
        ? round3(percentileValue(allLatencies, 0.95) ?? 0)
        : null,
  };
}
