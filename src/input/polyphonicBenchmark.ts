import { analyze as analyzeWithPitchPlease } from "@markusstrasser/pitchplease";
import { AttackGate } from "./microphone";
import { percentileValue, type RecordingSource } from "./benchmark";
import { estimatePitch, frequencyToMidi, midiToFrequency } from "./pitch";
import {
  detectPolyphonicFrame,
  PolyphonicNoteTracker,
} from "./polyphonicDsp";
import type { DetectedPitch } from "./polyphony";
import {
  DEFAULT_CHORD_GATE_OPTIONS,
  SimultaneousChordGate,
} from "../practice/chordFeedback";

export type PolyphonicDetectorType =
  | "monophonic"
  | "experimental-polyphonic"
  | "pitchplease-piano";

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

export interface NegativeChordCase {
  id: string;
  kind: "wrong-chord" | "extra-note" | "arpeggio" | "stale-transition";
  targetMidis: number[];
  windowStartMs: number;
  windowEndMs: number;
  transitionMs?: number;
  description: string;
}

export interface PolyphonicRecording {
  id: string;
  source: RecordingSource;
  description: string;
  sampleRate: number;
  samples: Float32Array;
  notes: PolyphonicNoteEvent[];
  chords?: LabeledChordEvent[];
  negativeChordTests?: NegativeChordCase[];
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
  audioDurationMs: number;
  frameCount: number;
  totalComputeMs: number;
  meanComputeMsPerFrame: number;
  cpuPercentRealtime: number;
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
  chordAccuracy: number;
  chordPrecision: number;
  chordRecall: number;
  chordF1: number;
  totalNegativeChordTests: number;
  falseChordAcceptances: number;
  falseChordAcceptanceRate: number;
  computeMsSamples: number[];
  offlineDetectionLatenciesMs: number[];
  medianComputeMs: number | null;
  p95ComputeMs: number | null;
  medianOfflineDetectionLatencyMs: number | null;
  p95OfflineDetectionLatencyMs: number | null;
}

export interface PolyphonicSuiteSummary {
  source: RecordingSource;
  detector: PolyphonicDetectorType;
  windowSize: number;
  hopMs: number;
  recordings: number;
  audioDurationMs: number;
  frameCount: number;
  totalComputeMs: number;
  meanComputeMsPerFrame: number;
  cpuPercentRealtime: number;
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
  chordAccuracy: number;
  chordPrecision: number;
  chordRecall: number;
  chordF1: number;
  totalNegativeChordTests: number;
  falseChordAcceptances: number;
  falseChordAcceptanceRate: number;
  medianComputeMs: number | null;
  p95ComputeMs: number | null;
  medianOfflineDetectionLatencyMs: number | null;
  p95OfflineDetectionLatencyMs: number | null;
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

interface TimelineFrame {
  timeMs: number;
  notes: DetectedPitch[];
}

function frameRmsAtTime(
  samples: Float32Array,
  sampleRate: number,
  timeMs: number,
  winSamples = 2048,
): number {
  const end = Math.min(samples.length, Math.round((timeMs / 1000) * sampleRate));
  const start = Math.max(0, end - winSamples);
  const count = end - start;
  if (count <= 0) return 0;
  let sq = 0;
  for (let i = start; i < end; i++) sq += samples[i] * samples[i];
  return Math.sqrt(sq / count);
}

function scoreTimeline(
  recording: PolyphonicRecording,
  detector: PolyphonicDetectorType,
  windowSize: number,
  hopMs: number,
  afterMs: number,
  audioDurationMs: number,
  totalComputeMs: number,
  computeMsSamples: number[],
  noteOnsets: { midi: number; timeMs: number }[],
  activeFrames: TimelineFrame[],
): PolyphonicRecordingEvaluation {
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

  const minConfidence = detector === "pitchplease-piano" ? 0.36 : 0.7;

  // Chord-level evaluation using identical SimultaneousChordGate acceptance criteria
  const chords = recording.chords ?? [];
  let chordExactMatches = 0;
  let chordWrongOrPartial = 0;
  for (const ch of chords) {
    const windowFrames = activeFrames.filter(
      (f) => f.timeMs >= ch.onsetMs && f.timeMs <= ch.onsetMs + afterMs,
    );
    const gate = new SimultaneousChordGate();
    gate.reset(Math.max(0, ch.onsetMs - 25));
    let accepted = false;
    for (const f of windowFrames) {
      const ev = gate.evaluate(ch.midis, f.notes, f.timeMs, {
        ...DEFAULT_CHORD_GATE_OPTIONS,
        minConfidence,
      });
      if (ev.accepted) {
        accepted = true;
        break;
      }
    }
    if (accepted) {
      chordExactMatches++;
    } else if (windowFrames.some((f) => f.notes.length > 0)) {
      chordWrongOrPartial++;
    }
  }

  // Adversarial negative chord tests (false chord acceptance)
  const negativeTests = recording.negativeChordTests ?? [];
  let falseChordAcceptances = 0;
  for (const neg of negativeTests) {
    const windowFrames = activeFrames.filter(
      (f) => f.timeMs >= neg.windowStartMs && f.timeMs <= neg.windowEndMs,
    );
    const gate = new SimultaneousChordGate();
    gate.reset(neg.transitionMs ?? Math.max(0, neg.windowStartMs - 25));
    let acceptedFalsely = false;
    for (const f of windowFrames) {
      const ev = gate.evaluate(neg.targetMidis, f.notes, f.timeMs, {
        ...DEFAULT_CHORD_GATE_OPTIONS,
        minConfidence,
      });
      if (ev.accepted) {
        acceptedFalsely = true;
        break;
      }
    }
    if (acceptedFalsely) {
      falseChordAcceptances++;
    }
  }

  const totalExpectedChords = chords.length;
  const chordDenominator = chordExactMatches + chordWrongOrPartial;
  const chordAccuracy =
    totalExpectedChords > 0
      ? round3(chordExactMatches / totalExpectedChords)
      : 0;
  const chordPrecision =
    chordDenominator > 0 ? round3(chordExactMatches / chordDenominator) : 0;
  const chordRecall = chordAccuracy;
  const chordF1 =
    chordPrecision + chordRecall > 0
      ? round3(
          (2 * chordPrecision * chordRecall) / (chordPrecision + chordRecall),
        )
      : 0;
  const totalNegativeChordTests = negativeTests.length;
  const falseChordAcceptanceRate =
    totalNegativeChordTests > 0
      ? round3(falseChordAcceptances / totalNegativeChordTests)
      : 0;

  const frameCount = activeFrames.length;
  return {
    id: recording.id,
    source: recording.source,
    detector,
    windowSize,
    hopMs,
    audioDurationMs: round3(audioDurationMs),
    frameCount,
    totalComputeMs: round3(totalComputeMs),
    meanComputeMsPerFrame:
      frameCount > 0 ? round3(totalComputeMs / frameCount) : 0,
    cpuPercentRealtime:
      audioDurationMs > 0 ? round3((totalComputeMs / audioDurationMs) * 100) : 0,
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
    chordAccuracy,
    chordPrecision,
    chordRecall,
    chordF1,
    totalNegativeChordTests,
    falseChordAcceptances,
    falseChordAcceptanceRate,
    computeMsSamples,
    offlineDetectionLatenciesMs,
    medianComputeMs:
      computeMsSamples.length > 0
        ? round3(percentileValue(computeMsSamples, 0.5) ?? 0)
        : null,
    p95ComputeMs:
      computeMsSamples.length > 0
        ? round3(percentileValue(computeMsSamples, 0.95) ?? 0)
        : null,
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

export function evaluatePolyphonicRecording(
  recording: PolyphonicRecording,
  config: PolyphonicBenchmarkConfig,
): PolyphonicRecordingEvaluation {
  const { detector } = config;
  if (detector === "pitchplease-piano") {
    throw new Error(
      "Use evaluatePolyphonicRecordingAsync() for pitchplease-piano.",
    );
  }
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
  const activeFrames: TimelineFrame[] = [];
  let totalComputeMs = 0;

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
      const dt = performance.now() - t0;
      computeMsSamples.push(dt);
      totalComputeMs += dt;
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
      const monoPitch: DetectedPitch[] =
        gateRes.activeNote !== null
          ? [
              {
                midi: gateRes.activeNote,
                frequencyHz: midiToFrequency(gateRes.activeNote, a4Hz),
                cents: 0,
                confidence: est?.confidence ?? 0.8,
                onsetLikely: gateRes.trigger,
                onsetMs: gateRes.trigger ? frameTimeMs : undefined,
              },
            ]
          : [];
      activeFrames.push({ timeMs: frameTimeMs, notes: monoPitch });
    } else {
      const t0 = performance.now();
      const res = detectPolyphonicFrame(frame, recording.sampleRate, {
        a4Hz,
        minRms: thresholdRms,
      });
      const tracked = polyTracker.feed(res.notes, rms, frameTimeMs, thresholdRms);
      const dt = performance.now() - t0;
      computeMsSamples.push(dt);
      totalComputeMs += dt;

      for (const onset of tracked.onsets) {
        noteOnsets.push({ midi: onset.midi, timeMs: frameTimeMs });
      }
      activeFrames.push({ timeMs: frameTimeMs, notes: tracked.active });
    }
  }

  const audioDurationMs = (recording.samples.length / recording.sampleRate) * 1000;
  return scoreTimeline(
    recording,
    detector,
    windowSize,
    hopMs,
    afterMs,
    audioDurationMs,
    totalComputeMs,
    computeMsSamples,
    noteOnsets,
    activeFrames,
  );
}

let pitchPleaseWarmed = false;

export async function evaluatePolyphonicRecordingAsync(
  recording: PolyphonicRecording,
  config: PolyphonicBenchmarkConfig,
): Promise<PolyphonicRecordingEvaluation> {
  if (config.detector !== "pitchplease-piano") {
    return evaluatePolyphonicRecording(recording, config);
  }

  if (!pitchPleaseWarmed) {
    await analyzeWithPitchPlease(new Float32Array(4096), recording.sampleRate, {
      model: "piano",
    });
    pitchPleaseWarmed = true;
  }

  const thresholdRms = config.thresholdRms ?? 0.007;
  const afterMs = config.afterMs ?? 380;
  const a4Hz = recording.a4Hz ?? 440;

  const t0 = performance.now();
  const frames = await analyzeWithPitchPlease(
    recording.samples,
    recording.sampleRate,
    { model: "piano" },
  );
  const totalComputeMs = performance.now() - t0;
  // PitchPlease analyzes the full signal in one batch WASM/worklet pass; per-frame percentiles are n/a.
  const computeMsSamples: number[] = [];

  const tracker = new PolyphonicNoteTracker();
  const noteOnsets: { midi: number; timeMs: number }[] = [];
  const activeFrames: TimelineFrame[] = [];

  for (const frame of frames) {
    const emitMs = frame.emitTime * 1000;
    const rms = frameRmsAtTime(recording.samples, recording.sampleRate, emitMs);
    const detected: DetectedPitch[] = frame.notes.map((n) => ({
      midi: n.midi,
      frequencyHz: midiToFrequency(n.midi, a4Hz),
      cents: 0,
      confidence: n.prob,
      onsetLikely: false,
    }));
    const tracked = tracker.feed(detected, rms, emitMs, thresholdRms);
    for (const onset of tracked.onsets) {
      noteOnsets.push({ midi: onset.midi, timeMs: emitMs });
    }
    activeFrames.push({ timeMs: emitMs, notes: tracked.active });
  }

  const audioDurationMs = (recording.samples.length / recording.sampleRate) * 1000;
  return scoreTimeline(
    recording,
    "pitchplease-piano",
    512,
    11.6,
    afterMs,
    audioDurationMs,
    totalComputeMs,
    computeMsSamples,
    noteOnsets,
    activeFrames,
  );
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
  const audioDurationMs = filtered.reduce((s, e) => s + e.audioDurationMs, 0);
  const frameCount = filtered.reduce((s, e) => s + e.frameCount, 0);
  const totalComputeMs = filtered.reduce((s, e) => s + e.totalComputeMs, 0);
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
  const totalNegativeChordTests = filtered.reduce(
    (s, e) => s + e.totalNegativeChordTests,
    0,
  );
  const falseChordAcceptances = filtered.reduce(
    (s, e) => s + e.falseChordAcceptances,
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

  const chordWithTargets = filtered.filter((e) => e.totalExpectedChords > 0);
  const avgChordPrec =
    chordWithTargets.length > 0
      ? round3(
          chordWithTargets.reduce((s, e) => s + e.chordPrecision, 0) /
            chordWithTargets.length,
        )
      : 0;
  const chordAccuracy =
    totalExpectedChords > 0
      ? round3(chordExactMatches / totalExpectedChords)
      : 0;
  const chordRecall = chordAccuracy;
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
    audioDurationMs: round3(audioDurationMs),
    frameCount,
    totalComputeMs: round3(totalComputeMs),
    meanComputeMsPerFrame:
      frameCount > 0 ? round3(totalComputeMs / frameCount) : 0,
    cpuPercentRealtime:
      audioDurationMs > 0 ? round3((totalComputeMs / audioDurationMs) * 100) : 0,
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
    chordAccuracy,
    chordPrecision: avgChordPrec,
    chordRecall,
    chordF1,
    totalNegativeChordTests,
    falseChordAcceptances,
    falseChordAcceptanceRate:
      totalNegativeChordTests > 0
        ? round3(falseChordAcceptances / totalNegativeChordTests)
        : 0,
    medianComputeMs:
      allCompute.length > 0
        ? round3(percentileValue(allCompute, 0.5) ?? 0)
        : null,
    p95ComputeMs:
      allCompute.length > 0
        ? round3(percentileValue(allCompute, 0.95) ?? 0)
        : null,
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
