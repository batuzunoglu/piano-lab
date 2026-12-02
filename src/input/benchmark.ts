import { AttackGate } from "./microphone";
import {
  estimatePitch,
  frequencyToMidi,
  type PitchAlgorithm,
} from "./pitch";

export type RecordingSource = "synthetic" | "soundfont" | "real-recording";
export type ComparisonMode = "matched-frame" | "production-pipeline";

export interface LabeledNote {
  midi: number;
  onsetMs: number;
  offsetMs?: number;
  tag?: string;
}

export interface BenchmarkRecording {
  id: string;
  source: RecordingSource;
  description: string;
  sampleRate: number;
  samples: Float32Array;
  notes: LabeledNote[];
  a4Hz?: number;
}

export interface BenchmarkConfig {
  algorithm: PitchAlgorithm;
  windowSize?: number;
  hopMs?: number;
  thresholdRms?: number;
  onsetToleranceBeforeMs?: number;
  onsetToleranceAfterMs?: number;
  comparisonMode?: ComparisonMode;
}

export interface RecordingEvaluation {
  id: string;
  source: RecordingSource;
  comparisonMode: ComparisonMode;
  algorithm: PitchAlgorithm;
  windowSize: number;
  hopMs: number;
  totalExpected: number;
  totalDetected: number;
  truePositives: number;
  wrongPitch: number;
  octaveErrors: number;
  missedNotes: number;
  duplicateDetections: number;
  spuriousFalsePositives: number;
  onsetPitchAccuracy: number;
  eventPrecision: number;
  eventRecall: number;
  eventF1: number;
  octaveErrorRate: number;
  computeMsSamples: number[];
  offlineDetectionLatenciesMs: number[];
  medianComputeMs: number;
  p95ComputeMs: number;
  medianOfflineDetectionLatencyMs: number | null;
  p95OfflineDetectionLatencyMs: number | null;
}

export interface SuiteSummary {
  source: RecordingSource;
  comparisonMode: ComparisonMode;
  algorithm: PitchAlgorithm;
  windowSize: number;
  hopMs: number;
  recordings: number;
  totalExpected: number;
  totalDetected: number;
  truePositives: number;
  wrongPitch: number;
  octaveErrors: number;
  missedNotes: number;
  duplicateDetections: number;
  spuriousFalsePositives: number;
  onsetPitchAccuracy: number;
  eventPrecision: number;
  eventRecall: number;
  eventF1: number;
  octaveErrorRate: number;
  medianComputeMs: number;
  p95ComputeMs: number;
  medianOfflineDetectionLatencyMs: number | null;
  p95OfflineDetectionLatencyMs: number | null;
}

export function percentileValue(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] * (1 - (idx - lo)) + sorted[hi] * (idx - lo);
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

export function evaluateRecording(
  recording: BenchmarkRecording,
  config: BenchmarkConfig,
): RecordingEvaluation {
  const { algorithm } = config;
  const comparisonMode = config.comparisonMode ?? "matched-frame";
  const windowSize = config.windowSize ?? 4096;
  const hopMs = config.hopMs ?? 30;
  const hopSamples = Math.max(
    1,
    Math.round((hopMs / 1000) * recording.sampleRate),
  );
  const thresholdRms = config.thresholdRms ?? 0.007;
  const a4Hz = recording.a4Hz ?? 440;
  // Strictly causal matching by default: detections cannot match future onsets.
  const beforeMs = config.onsetToleranceBeforeMs ?? 0;
  const afterMs = config.onsetToleranceAfterMs ?? 400;

  const gate = new AttackGate();
  let prevSpectrum: Float32Array | undefined;
  const computeMsSamples: number[] = [];
  const detections: { midi: number; timeMs: number }[] = [];

  const totalSamples = recording.samples.length;
  for (let start = 0; start + windowSize <= totalSamples; start += hopSamples) {
    const frame = recording.samples.subarray(start, start + windowSize);
    const frameTimeMs = ((start + windowSize) / recording.sampleRate) * 1000;

    let sq = 0;
    for (let i = 0; i < frame.length; i++) sq += frame[i] * frame[i];
    const rms = Math.sqrt(sq / frame.length);

    let nextSpectrum: Float32Array | undefined;
    const t0 = performance.now();
    const est = estimatePitch(frame, recording.sampleRate, {
      algorithm,
      minRms: thresholdRms,
      prevSpectrum,
      onSpectrum: (s) => {
        nextSpectrum = s;
      },
    });
    const dt = performance.now() - t0;
    computeMsSamples.push(dt);
    if (nextSpectrum) prevSpectrum = nextSpectrum;

    const match = est ? frequencyToMidi(est.f, a4Hz) : null;
    const valid =
      est &&
      match &&
      match.midi >= 21 &&
      match.midi <= 108 &&
      Math.abs(match.cents) <= 45
        ? match.midi
        : null;

    if (
      gate.feed(valid, rms, frameTimeMs, {
        confidence: est?.confidence,
        flux: est?.spectralFlux,
        thresholdRms,
      }) &&
      valid !== null
    ) {
      detections.push({ midi: valid, timeMs: frameTimeMs });
    }
  }

  // Two-pass causal matching:
  // Pass 1: exact pitch matches first so wrong-pitch transients never steal an exact match.
  // Pass 2: wrong-pitch matches on remaining unmatched ground-truth notes.
  // Pass 3: classify leftovers as duplicate detections or spurious false positives.
  const matchedGt = new Array<boolean>(recording.notes.length).fill(false);
  const detConsumed = new Array<boolean>(detections.length).fill(false);
  const offlineDetectionLatenciesMs: number[] = [];
  let truePositives = 0;
  let wrongPitch = 0;
  let octaveErrors = 0;
  let duplicateDetections = 0;
  let spuriousFalsePositives = 0;

  for (let dIdx = 0; dIdx < detections.length; dIdx++) {
    const det = detections[dIdx];
    let bestGtIdx = -1;
    let bestDist = Infinity;
    for (let gIdx = 0; gIdx < recording.notes.length; gIdx++) {
      if (matchedGt[gIdx]) continue;
      const gt = recording.notes[gIdx];
      if (det.midi !== gt.midi) continue;
      if (
        det.timeMs < gt.onsetMs - beforeMs ||
        det.timeMs > gt.onsetMs + afterMs
      ) {
        continue;
      }
      const dist = Math.abs(det.timeMs - gt.onsetMs);
      if (dist < bestDist) {
        bestDist = dist;
        bestGtIdx = gIdx;
      }
    }
    if (bestGtIdx >= 0) {
      matchedGt[bestGtIdx] = true;
      detConsumed[dIdx] = true;
      truePositives++;
      offlineDetectionLatenciesMs.push(
        Math.max(0, det.timeMs - recording.notes[bestGtIdx].onsetMs),
      );
    }
  }

  for (let dIdx = 0; dIdx < detections.length; dIdx++) {
    if (detConsumed[dIdx]) continue;
    const det = detections[dIdx];
    let bestGtIdx = -1;
    let bestDist = Infinity;
    for (let gIdx = 0; gIdx < recording.notes.length; gIdx++) {
      if (matchedGt[gIdx]) continue;
      const gt = recording.notes[gIdx];
      if (
        det.timeMs < gt.onsetMs - beforeMs ||
        det.timeMs > gt.onsetMs + afterMs
      ) {
        continue;
      }
      const dist = Math.abs(det.timeMs - gt.onsetMs);
      if (dist < bestDist) {
        bestDist = dist;
        bestGtIdx = gIdx;
      }
    }
    if (bestGtIdx >= 0) {
      matchedGt[bestGtIdx] = true;
      detConsumed[dIdx] = true;
      wrongPitch++;
      const diff = Math.abs(det.midi - recording.notes[bestGtIdx].midi);
      if (diff > 0 && diff % 12 === 0) octaveErrors++;
    }
  }

  for (let dIdx = 0; dIdx < detections.length; dIdx++) {
    if (detConsumed[dIdx]) continue;
    const det = detections[dIdx];
    const isDuplicate = recording.notes.some(
      (gt, idx) =>
        matchedGt[idx] &&
        gt.midi === det.midi &&
        det.timeMs >= gt.onsetMs - beforeMs &&
        det.timeMs <= (gt.offsetMs ?? gt.onsetMs + 1000),
    );
    if (isDuplicate) duplicateDetections++;
    else spuriousFalsePositives++;
  }

  const missedNotes = matchedGt.filter((m) => !m).length;
  const totalExpected = recording.notes.length;
  const totalDetected = detections.length;
  const matchedOnsets = truePositives + wrongPitch;
  const eventPrecision = totalDetected > 0 ? round3(truePositives / totalDetected) : 0;
  const eventRecall = totalExpected > 0 ? round3(truePositives / totalExpected) : 0;
  const eventF1 =
    eventPrecision + eventRecall > 0
      ? round3((2 * eventPrecision * eventRecall) / (eventPrecision + eventRecall))
      : 0;

  return {
    id: recording.id,
    source: recording.source,
    comparisonMode,
    algorithm,
    windowSize,
    hopMs,
    totalExpected,
    totalDetected,
    truePositives,
    wrongPitch,
    octaveErrors,
    missedNotes,
    duplicateDetections,
    spuriousFalsePositives,
    onsetPitchAccuracy:
      matchedOnsets > 0 ? round3(truePositives / matchedOnsets) : 0,
    eventPrecision,
    eventRecall,
    eventF1,
    octaveErrorRate:
      matchedOnsets > 0 ? round3(octaveErrors / matchedOnsets) : 0,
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

export function aggregateMetrics(
  evaluations: RecordingEvaluation[],
  source: RecordingSource,
  algorithm: PitchAlgorithm,
  comparisonMode: ComparisonMode = "matched-frame",
): SuiteSummary {
  const filtered = evaluations.filter(
    (e) =>
      e.source === source &&
      e.algorithm === algorithm &&
      e.comparisonMode === comparisonMode,
  );
  const windowSize = filtered[0]?.windowSize ?? 4096;
  const hopMs = filtered[0]?.hopMs ?? 30;
  const totalExpected = filtered.reduce((s, e) => s + e.totalExpected, 0);
  const totalDetected = filtered.reduce((s, e) => s + e.totalDetected, 0);
  const truePositives = filtered.reduce((s, e) => s + e.truePositives, 0);
  const wrongPitch = filtered.reduce((s, e) => s + e.wrongPitch, 0);
  const octaveErrors = filtered.reduce((s, e) => s + e.octaveErrors, 0);
  const missedNotes = filtered.reduce((s, e) => s + e.missedNotes, 0);
  const duplicateDetections = filtered.reduce(
    (s, e) => s + e.duplicateDetections,
    0,
  );
  const spuriousFalsePositives = filtered.reduce(
    (s, e) => s + e.spuriousFalsePositives,
    0,
  );
  const allCompute = filtered.flatMap((e) => e.computeMsSamples);
  const allLatencies = filtered.flatMap((e) => e.offlineDetectionLatenciesMs);

  const matchedOnsets = truePositives + wrongPitch;
  const eventPrecision = totalDetected > 0 ? round3(truePositives / totalDetected) : 0;
  const eventRecall = totalExpected > 0 ? round3(truePositives / totalExpected) : 0;
  const eventF1 =
    eventPrecision + eventRecall > 0
      ? round3((2 * eventPrecision * eventRecall) / (eventPrecision + eventRecall))
      : 0;

  return {
    source,
    comparisonMode,
    algorithm,
    windowSize,
    hopMs,
    recordings: filtered.length,
    totalExpected,
    totalDetected,
    truePositives,
    wrongPitch,
    octaveErrors,
    missedNotes,
    duplicateDetections,
    spuriousFalsePositives,
    onsetPitchAccuracy:
      matchedOnsets > 0 ? round3(truePositives / matchedOnsets) : 0,
    eventPrecision,
    eventRecall,
    eventF1,
    octaveErrorRate:
      matchedOnsets > 0 ? round3(octaveErrors / matchedOnsets) : 0,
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
