import { AttackGate } from "./microphone";
import {
  estimatePitch,
  frequencyToMidi,
  type PitchAlgorithm,
} from "./pitch";

export type RecordingSource = "synthetic" | "soundfont" | "real-recording";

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
}

export interface RecordingEvaluation {
  id: string;
  source: RecordingSource;
  algorithm: PitchAlgorithm;
  totalExpected: number;
  totalDetected: number;
  truePositives: number;
  wrongPitch: number;
  octaveErrors: number;
  missedNotes: number;
  duplicateDetections: number;
  falsePositives: number;
  pitchAccuracy: number;
  precision: number;
  recall: number;
  octaveErrorRate: number;
  computeMsSamples: number[];
  feedbackLatenciesMs: number[];
  medianComputeMs: number;
  p95ComputeMs: number;
  medianFeedbackLatencyMs: number | null;
  p95FeedbackLatencyMs: number | null;
}

export interface SuiteSummary {
  source: RecordingSource;
  algorithm: PitchAlgorithm;
  recordings: number;
  totalExpected: number;
  totalDetected: number;
  truePositives: number;
  wrongPitch: number;
  octaveErrors: number;
  missedNotes: number;
  duplicateDetections: number;
  falsePositives: number;
  pitchAccuracy: number;
  precision: number;
  recall: number;
  octaveErrorRate: number;
  medianComputeMs: number;
  p95ComputeMs: number;
  medianFeedbackLatencyMs: number | null;
  p95FeedbackLatencyMs: number | null;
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
  const windowSize =
    config.windowSize ?? (algorithm === "yin-legacy" ? 8192 : 4096);
  const hopMs = config.hopMs ?? (algorithm === "yin-legacy" ? 65 : 30);
  const hopSamples = Math.max(1, Math.round((hopMs / 1000) * recording.sampleRate));
  const thresholdRms = config.thresholdRms ?? 0.007;
  const a4Hz = recording.a4Hz ?? 440;
  const beforeMs = config.onsetToleranceBeforeMs ?? 50;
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

  // Match detections to expected labeled notes
  const matched = new Array<boolean>(recording.notes.length).fill(false);
  const feedbackLatenciesMs: number[] = [];
  let truePositives = 0;
  let wrongPitch = 0;
  let octaveErrors = 0;
  let duplicateDetections = 0;
  let falsePositives = 0;

  for (const det of detections) {
    let bestExactIdx = -1;
    let bestExactDist = Infinity;
    let bestWrongIdx = -1;
    let bestWrongDist = Infinity;

    for (let i = 0; i < recording.notes.length; i++) {
      if (matched[i]) continue;
      const gt = recording.notes[i];
      if (det.timeMs < gt.onsetMs - beforeMs || det.timeMs > gt.onsetMs + afterMs) {
        continue;
      }
      const dist = Math.abs(det.timeMs - gt.onsetMs);
      if (det.midi === gt.midi && dist < bestExactDist) {
        bestExactDist = dist;
        bestExactIdx = i;
      } else if (dist < bestWrongDist) {
        bestWrongDist = dist;
        bestWrongIdx = i;
      }
    }

    if (bestExactIdx >= 0) {
      matched[bestExactIdx] = true;
      truePositives++;
      feedbackLatenciesMs.push(
        Math.max(0, det.timeMs - recording.notes[bestExactIdx].onsetMs),
      );
    } else if (bestWrongIdx >= 0) {
      matched[bestWrongIdx] = true;
      wrongPitch++;
      const diff = Math.abs(det.midi - recording.notes[bestWrongIdx].midi);
      if (diff > 0 && diff % 12 === 0) octaveErrors++;
    } else {
      const isDuplicate = recording.notes.some(
        (gt, idx) =>
          matched[idx] &&
          gt.midi === det.midi &&
          det.timeMs >= gt.onsetMs - beforeMs &&
          det.timeMs <= (gt.offsetMs ?? gt.onsetMs + 1000),
      );
      if (isDuplicate) duplicateDetections++;
      falsePositives++;
    }
  }

  const missedNotes = matched.filter((m) => !m).length;
  const totalExpected = recording.notes.length;
  const totalDetected = detections.length;

  return {
    id: recording.id,
    source: recording.source,
    algorithm,
    totalExpected,
    totalDetected,
    truePositives,
    wrongPitch,
    octaveErrors,
    missedNotes,
    duplicateDetections,
    falsePositives,
    pitchAccuracy: totalDetected > 0 ? round3(truePositives / totalDetected) : 0,
    precision: totalDetected > 0 ? round3(truePositives / totalDetected) : 0,
    recall: totalExpected > 0 ? round3(truePositives / totalExpected) : 0,
    octaveErrorRate:
      totalDetected > 0 ? round3(octaveErrors / totalDetected) : 0,
    computeMsSamples,
    feedbackLatenciesMs,
    medianComputeMs: round3(percentileValue(computeMsSamples, 0.5) ?? 0),
    p95ComputeMs: round3(percentileValue(computeMsSamples, 0.95) ?? 0),
    medianFeedbackLatencyMs:
      feedbackLatenciesMs.length > 0
        ? round3(percentileValue(feedbackLatenciesMs, 0.5) ?? 0)
        : null,
    p95FeedbackLatencyMs:
      feedbackLatenciesMs.length > 0
        ? round3(percentileValue(feedbackLatenciesMs, 0.95) ?? 0)
        : null,
  };
}

export function aggregateMetrics(
  evaluations: RecordingEvaluation[],
  source: RecordingSource,
  algorithm: PitchAlgorithm,
): SuiteSummary {
  const filtered = evaluations.filter(
    (e) => e.source === source && e.algorithm === algorithm,
  );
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
  const falsePositives = filtered.reduce((s, e) => s + e.falsePositives, 0);
  const allCompute = filtered.flatMap((e) => e.computeMsSamples);
  const allLatencies = filtered.flatMap((e) => e.feedbackLatenciesMs);

  return {
    source,
    algorithm,
    recordings: filtered.length,
    totalExpected,
    totalDetected,
    truePositives,
    wrongPitch,
    octaveErrors,
    missedNotes,
    duplicateDetections,
    falsePositives,
    pitchAccuracy: totalDetected > 0 ? round3(truePositives / totalDetected) : 0,
    precision: totalDetected > 0 ? round3(truePositives / totalDetected) : 0,
    recall: totalExpected > 0 ? round3(truePositives / totalExpected) : 0,
    octaveErrorRate:
      totalDetected > 0 ? round3(octaveErrors / totalDetected) : 0,
    medianComputeMs: round3(percentileValue(allCompute, 0.5) ?? 0),
    p95ComputeMs: round3(percentileValue(allCompute, 0.95) ?? 0),
    medianFeedbackLatencyMs:
      allLatencies.length > 0
        ? round3(percentileValue(allLatencies, 0.5) ?? 0)
        : null,
    p95FeedbackLatencyMs:
      allLatencies.length > 0
        ? round3(percentileValue(allLatencies, 0.95) ?? 0)
        : null,
  };
}
