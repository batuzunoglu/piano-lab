import { percentileValue } from "./benchmark";
import {
  classifyInputQuality,
  CLIPPING_PEAK,
  defaultCalibration,
  type MicCalibration,
} from "./calibration";
import type { BenchmarkExpectedEvent } from "./guidedBenchmark";
import { AttackGate } from "./microphone";
import { estimatePitch, frequencyToMidi, midiToFrequency } from "./pitch";
import {
  computePitchBandEnergy,
  detectPolyphonicFrame,
  PolyphonicNoteTracker,
} from "./polyphonicDsp";
import type { DetectedPitch, PolyphonicEngineKind } from "./polyphony";
import {
  defaultRecognitionConfig,
  sanitizeRecognitionConfig,
  type AcousticRecognitionConfig,
} from "./recognitionConfig";
import { selectEvents } from "../practice";
import {
  applySimultaneousGateDecision,
  buildPracticeTimeline,
  initialGroupPractice,
  pruneCarryoverHeldMidis,
  recordRejectedGateExtraAttempt,
} from "../practice/groups";
import { SimultaneousChordGate } from "../practice/chordFeedback";
import type { PracticeTraceEntry } from "../practice/trace";
import type { HandChoice, Piece } from "../types";

export type ReplayEngineId = "monophonic-yin" | PolyphonicEngineKind;

export interface DiagnosticRawPrediction {
  midi: number;
  confidence: number;
  cents: number;
}

export interface DiagnosticLogEntry {
  timeMs: number;
  selectedEngine: ReplayEngineId;
  activeEngine: ReplayEngineId;
  rms: number;
  peak: number;
  clipping: boolean;
  rawPredictions: DiagnosticRawPrediction[];
  activeNotes: {
    midi: number;
    confidence: number;
    onsetMs?: number;
    attackId?: number;
  }[];
  onsets: number[];
  releases: number[];
  expectedMidis: number[];
  accepted: boolean;
  rejectedMidis: number[];
  rejectionReason: string | null;
  latencyMs: number | null;
}

export interface SustainedGuardSummary {
  targetMidis: number[];
  groupsCompletedOnSingleWindow: number;
  passed: boolean;
  status: "passed" | "failed" | "no-detection";
}

export interface EngineReplayResult {
  engine: ReplayEngineId;
  available: boolean;
  unavailableReason?: string;
  frameCount: number;
  durationMs: number;
  computeMsTotal: number;
  meanComputeMsPerFrame: number;
  expectedNotes: number;
  truePositives: number;
  missedNotes: number;
  duplicateTriggers: number;
  falsePositives: number;
  precision: number;
  recall: number;
  f1: number;
  expectedChords: number;
  exactChordMatches: number;
  exactChordAccuracy: number | null;
  medianLatencyMs: number | null;
  p95LatencyMs: number | null;
  medianAcousticLatencyMs: number | null;
  sustainedSingleNoteGuard: SustainedGuardSummary;
  timeline: DiagnosticLogEntry[];
}

export interface PitchPleaseOfflineFrame {
  emitTime: number;
  notes: { midi: number; prob: number }[];
}

export type PitchPleaseOfflineAnalyzer = (
  samples: Float32Array,
  sampleRate: number,
  options?: { model?: string; assetBaseUrl?: string },
) => Promise<PitchPleaseOfflineFrame[]>;

export interface ReplayOptions {
  calibration?: MicCalibration;
  config?: AcousticRecognitionConfig;
  engines?: ReplayEngineId[];
  analyzePitchPlease?: PitchPleaseOfflineAnalyzer;
  allowDevPitchPlease?: boolean;
  windowSize?: number;
  hopMs?: number;
  maxTimelineEntries?: number;
  signal?: AbortSignal;
  onEngineResult?: (result: EngineReplayResult) => void;
}

export const DEFAULT_MAX_TIMELINE_ENTRIES = 4000;

function isHighSignalEntry(entry: DiagnosticLogEntry): boolean {
  return (
    entry.accepted ||
    entry.onsets.length > 0 ||
    entry.releases.length > 0 ||
    entry.rejectedMidis.length > 0 ||
    entry.clipping
  );
}

/**
 * Caps diagnostic timelines in memory while preserving all onset, release,
 * decision, and clipping events before uniformly downsampling filler telemetry.
 */
export function downsampleDiagnosticTimeline(
  timeline: DiagnosticLogEntry[],
  maxEntries = DEFAULT_MAX_TIMELINE_ENTRIES,
): DiagnosticLogEntry[] {
  if (maxEntries <= 0) return [];
  if (timeline.length <= maxEntries) return timeline;

  const selected = new Uint8Array(timeline.length);
  const signalIndices: number[] = [];
  const fillerIndices: number[] = [];

  for (let i = 0; i < timeline.length; i++) {
    if (isHighSignalEntry(timeline[i])) {
      signalIndices.push(i);
    } else {
      fillerIndices.push(i);
    }
  }

  if (signalIndices.length >= maxEntries) {
    for (let k = 0; k < maxEntries; k++) {
      const idx =
        signalIndices[Math.floor((k * signalIndices.length) / maxEntries)];
      selected[idx] = 1;
    }
  } else {
    for (const idx of signalIndices) {
      selected[idx] = 1;
    }
    const remaining = maxEntries - signalIndices.length;
    if (remaining > 0 && fillerIndices.length > 0) {
      for (let k = 0; k < remaining; k++) {
        const idx =
          fillerIndices[Math.floor((k * fillerIndices.length) / remaining)];
        selected[idx] = 1;
      }
    }
  }

  const bounded: DiagnosticLogEntry[] = [];
  for (let i = 0; i < timeline.length; i++) {
    if (selected[i]) bounded.push(timeline[i]);
  }
  return bounded;
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;

function computeRmsAndPeak(samples: Float32Array): { rms: number; peak: number } {
  let sq = 0;
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const x = samples[i];
    sq += x * x;
    const ax = Math.abs(x);
    if (ax > peak) peak = ax;
  }
  return {
    rms: Math.sqrt(sq / (samples.length || 1)),
    peak,
  };
}

function rmsAtTime(
  samples: Float32Array,
  sampleRate: number,
  timeMs: number,
  winSamples = 2048,
): { rms: number; peak: number } {
  const end = Math.min(samples.length, Math.round((timeMs / 1000) * sampleRate));
  const start = Math.max(0, end - winSamples);
  if (end <= start) return { rms: 0, peak: 0 };
  return computeRmsAndPeak(samples.subarray(start, end));
}

function findAcousticEnergyOnsetMs(
  samples: Float32Array,
  sampleRate: number,
  windowStartMs: number,
  windowEndMs: number,
  minRms: number,
): number {
  const startSample = Math.max(
    0,
    Math.floor((windowStartMs / 1000) * sampleRate),
  );
  const endSample = Math.min(
    samples.length,
    Math.ceil((windowEndMs / 1000) * sampleRate),
  );
  const block = Math.max(128, Math.round(sampleRate * 0.015));
  for (let i = startSample; i + block <= endSample; i += block) {
    const { rms } = computeRmsAndPeak(samples.subarray(i, i + block));
    if (rms >= minRms) {
      return (i / sampleRate) * 1000;
    }
  }
  return windowStartMs;
}

interface TimelineEvalFrame {
  timeMs: number;
  active: DetectedPitch[];
  onsets: DetectedPitch[];
  releases: number[];
  rawPredictions: DiagnosticRawPrediction[];
  rms: number;
  peak: number;
  computeMs: number;
}

function findActiveExpectedEvent(
  events: BenchmarkExpectedEvent[],
  timeMs: number,
): BenchmarkExpectedEvent | null {
  for (const ev of events) {
    if (timeMs >= ev.onsetMs && timeMs <= ev.offsetMs) {
      return ev;
    }
  }
  return null;
}

function runSustainedFourRepeatGuard(
  targetMidis: number[],
  frames: TimelineEvalFrame[],
  minConfidence: number,
  config: AcousticRecognitionConfig,
): SustainedGuardSummary {
  if (targetMidis.length === 0 || frames.length === 0) {
    return {
      targetMidis,
      groupsCompletedOnSingleWindow: 0,
      passed: true,
      status: "no-detection",
    };
  }
  const gate = new SimultaneousChordGate();
  let completed = 0;
  for (const frame of frames) {
    if (completed >= 4) break;
    const dec = gate.evaluate(targetMidis, frame.active, frame.timeMs, {
      minConfidence,
      maxOnsetSpreadMs: config.maxOnsetSpreadMs,
      minHoldFrames: config.minHoldFrames,
      minHoldMs:
        targetMidis.length === 1
          ? config.singleNoteMinHoldMs
          : config.minHoldMs,
      ignoreSustainedTailExtra: config.ignoreSustainedTailExtra,
      sustainedTailGraceMs: config.sustainedTailGraceMs,
    });
    if (dec.accepted) {
      completed += 1;
      gate.advanceGroup(frame.timeMs, dec.acceptedAttackIds);
    }
  }
  const status: SustainedGuardSummary["status"] =
    completed === 0 ? "no-detection" : completed <= 1 ? "passed" : "failed";
  return {
    targetMidis,
    groupsCompletedOnSingleWindow: completed,
    passed: completed <= 1,
    status,
  };
}

function scoreReplayTimeline(
  engine: ReplayEngineId,
  frames: TimelineEvalFrame[],
  expectedEvents: BenchmarkExpectedEvent[],
  samples: Float32Array,
  sampleRate: number,
  calibration: MicCalibration,
  config: AcousticRecognitionConfig,
  computeMsTotal: number,
  durationMs: number,
  maxTimelineEntries = DEFAULT_MAX_TIMELINE_ENTRIES,
): EngineReplayResult {
  const minConfidence =
    engine === "pitchplease-piano"
      ? config.pitchPleaseMinConfidence
      : engine === "dsp-harmonic-salience"
        ? config.dspMinConfidence
        : config.monophonicConfidenceThreshold;

  // Build flat expected note instances and chord windows
  interface GtNote {
    midi: number;
    onsetMs: number;
    offsetMs: number;
    acousticOnsetMs: number;
  }
  const gtNotes: GtNote[] = [];
  const gtChords: { midis: number[]; onsetMs: number; offsetMs: number }[] = [];

  for (const ev of expectedEvents) {
    if (ev.kind === "silence" || ev.midis.length === 0) continue;
    const acousticOnsetMs = findAcousticEnergyOnsetMs(
      samples,
      sampleRate,
      ev.onsetMs,
      ev.offsetMs,
      Math.max(0.003, calibration.thresholdRms * 0.8),
    );
    for (const midi of ev.midis) {
      gtNotes.push({
        midi,
        onsetMs: ev.onsetMs,
        offsetMs: ev.offsetMs,
        acousticOnsetMs,
      });
    }
    if (ev.midis.length > 1) {
      gtChords.push({
        midis: [...ev.midis],
        onsetMs: ev.onsetMs,
        offsetMs: ev.offsetMs,
      });
    }
  }

  // Extract onset events
  const onsets: { midi: number; timeMs: number }[] = [];
  for (const f of frames) {
    for (const on of f.onsets) {
      onsets.push({ midi: on.midi, timeMs: f.timeMs });
    }
  }

  const matchedGt = new Array<boolean>(gtNotes.length).fill(false);
  const detConsumed = new Array<boolean>(onsets.length).fill(false);
  const latenciesMs: number[] = [];
  const acousticLatenciesMs: number[] = [];
  let truePositives = 0;

  for (let dIdx = 0; dIdx < onsets.length; dIdx++) {
    const det = onsets[dIdx];
    let bestIdx = -1;
    let bestDist = Infinity;
    for (let gIdx = 0; gIdx < gtNotes.length; gIdx++) {
      if (matchedGt[gIdx]) continue;
      const gt = gtNotes[gIdx];
      if (det.midi !== gt.midi) continue;
      const windowEnd = gt.offsetMs + 250;
      if (det.timeMs < gt.onsetMs - 40 || det.timeMs > windowEnd) continue;
      const dist = Math.abs(det.timeMs - gt.onsetMs);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = gIdx;
      }
    }
    if (bestIdx >= 0) {
      matchedGt[bestIdx] = true;
      detConsumed[dIdx] = true;
      truePositives += 1;
      latenciesMs.push(Math.max(0, det.timeMs - gtNotes[bestIdx].onsetMs));
      acousticLatenciesMs.push(
        Math.max(0, det.timeMs - gtNotes[bestIdx].acousticOnsetMs),
      );
    }
  }

  let duplicateTriggers = 0;
  let falsePositives = 0;
  for (let dIdx = 0; dIdx < onsets.length; dIdx++) {
    if (detConsumed[dIdx]) continue;
    const det = onsets[dIdx];
    const isDuplicate = gtNotes.some(
      (gt, idx) =>
        matchedGt[idx] &&
        gt.midi === det.midi &&
        det.timeMs >= gt.onsetMs &&
        det.timeMs <= gt.offsetMs + 150,
    );
    if (isDuplicate) duplicateTriggers += 1;
    else falsePositives += 1;
  }

  const missedNotes = matchedGt.filter((m) => !m).length;
  const totalExpected = gtNotes.length;
  const totalDetected = onsets.length;
  const precision =
    totalDetected > 0 ? round3(truePositives / totalDetected) : totalExpected === 0 ? 1 : 0;
  const recall =
    totalExpected > 0 ? round3(truePositives / totalExpected) : totalDetected === 0 ? 1 : 0;
  const f1 =
    precision + recall > 0
      ? round3((2 * precision * recall) / (precision + recall))
      : 0;

  // Evaluate chords using SimultaneousChordGate
  let exactChordMatches = 0;
  for (const ch of gtChords) {
    const gate = new SimultaneousChordGate();
    gate.reset(Math.max(0, ch.onsetMs - 25), { clearConsumed: true });
    for (const f of frames) {
      if (f.timeMs < ch.onsetMs || f.timeMs > ch.offsetMs + 250) continue;
      const ev = gate.evaluate(ch.midis, f.active, f.timeMs, {
        minConfidence,
        maxOnsetSpreadMs: config.maxOnsetSpreadMs,
        minHoldFrames: config.minHoldFrames,
        minHoldMs: config.minHoldMs,
        ignoreSustainedTailExtra: config.ignoreSustainedTailExtra,
        sustainedTailGraceMs: config.sustainedTailGraceMs,
      });
      if (ev.accepted) {
        exactChordMatches += 1;
        break;
      }
    }
  }

  // Evaluate live gate trace across whole timeline
  const timelineGate = new SimultaneousChordGate();
  let lastStepIndex: number | null = null;
  let stepAccepted = false;
  const timeline: DiagnosticLogEntry[] = [];

  for (const f of frames) {
    const ev = findActiveExpectedEvent(expectedEvents, f.timeMs);
    const stepIdx = ev ? ev.stepIndex : null;
    if (stepIdx !== lastStepIndex) {
      lastStepIndex = stepIdx;
      stepAccepted = false;
      if (ev && ev.kind !== "silence" && ev.midis.length > 0) {
        timelineGate.reset(Math.max(0, ev.onsetMs - 25));
      } else {
        timelineGate.advanceGroup(f.timeMs);
      }
    }

    let accepted = false;
    let rejectionReason: string | null = null;
    let rejectedMidis: number[] = [];
    const expectedMidis = ev?.midis ?? [];

    if (expectedMidis.length > 0 && !stepAccepted) {
      const evalRes = timelineGate.evaluate(expectedMidis, f.active, f.timeMs, {
        minConfidence,
        maxOnsetSpreadMs: config.maxOnsetSpreadMs,
        minHoldFrames: config.minHoldFrames,
        minHoldMs:
          expectedMidis.length === 1
            ? config.singleNoteMinHoldMs
            : config.minHoldMs,
        ignoreSustainedTailExtra: config.ignoreSustainedTailExtra,
        sustainedTailGraceMs: config.sustainedTailGraceMs,
      });
      accepted = evalRes.accepted;
      rejectionReason = evalRes.accepted ? null : evalRes.reason;
      rejectedMidis = evalRes.freshExtraMidis;
      if (evalRes.accepted) {
        stepAccepted = true;
        timelineGate.advanceGroup(f.timeMs, evalRes.acceptedAttackIds);
      }
    } else if (ev?.kind === "silence" && f.onsets.length > 0) {
      rejectionReason = "silence-false-positive";
      rejectedMidis = f.onsets.map((o) => o.midi);
    }

    const activeFirst = f.active[0];
    const latencyMs =
      ev && accepted && typeof activeFirst?.onsetMs === "number"
        ? Math.max(0, Math.round(f.timeMs - activeFirst.onsetMs))
        : f.computeMs > 0
          ? round3(f.computeMs)
          : null;

    timeline.push({
      timeMs: Math.round(f.timeMs),
      selectedEngine: engine,
      activeEngine: engine,
      rms: round3(f.rms),
      peak: round3(f.peak),
      clipping: f.peak >= CLIPPING_PEAK,
      rawPredictions: f.rawPredictions,
      activeNotes: f.active.map((a) => ({
        midi: a.midi,
        confidence: round3(a.confidence),
        onsetMs: a.onsetMs !== undefined ? Math.round(a.onsetMs) : undefined,
        attackId: a.attackId,
      })),
      onsets: f.onsets.map((o) => o.midi),
      releases: f.releases,
      expectedMidis,
      accepted,
      rejectedMidis,
      rejectionReason,
      latencyMs,
    });
  }

  // Test the sustained 4x-repeat invariant using the first non-empty step's frames
  const firstActiveEv = expectedEvents.find(
    (ev) => ev.kind !== "silence" && ev.midis.length > 0,
  );
  const guardFrames = firstActiveEv
    ? frames.filter(
        (f) =>
          f.timeMs >= firstActiveEv.onsetMs && f.timeMs <= firstActiveEv.offsetMs,
      )
    : [];
  const sustainedSingleNoteGuard = runSustainedFourRepeatGuard(
    firstActiveEv?.midis ?? [],
    guardFrames,
    minConfidence,
    config,
  );

  return {
    engine,
    available: true,
    frameCount: frames.length,
    durationMs: Math.round(durationMs),
    computeMsTotal: round3(computeMsTotal),
    meanComputeMsPerFrame:
      frames.length > 0 ? round3(computeMsTotal / frames.length) : 0,
    expectedNotes: totalExpected,
    truePositives,
    missedNotes,
    duplicateTriggers,
    falsePositives,
    precision,
    recall,
    f1,
    expectedChords: gtChords.length,
    exactChordMatches,
    exactChordAccuracy:
      gtChords.length > 0 ? round3(exactChordMatches / gtChords.length) : null,
    medianLatencyMs:
      latenciesMs.length > 0
        ? round3(percentileValue(latenciesMs, 0.5) ?? 0)
        : null,
    p95LatencyMs:
      latenciesMs.length > 0
        ? round3(percentileValue(latenciesMs, 0.95) ?? 0)
        : null,
    medianAcousticLatencyMs:
      acousticLatenciesMs.length > 0
        ? round3(percentileValue(acousticLatenciesMs, 0.5) ?? 0)
        : null,
    sustainedSingleNoteGuard,
    timeline: downsampleDiagnosticTimeline(timeline, maxTimelineEntries),
  };
}

async function resolveBrowserDevPitchPleaseAnalyzer(): Promise<PitchPleaseOfflineAnalyzer | null> {
  if (typeof window === "undefined" || !import.meta.env.DEV) {
    return null;
  }
  try {
    const mod = (await import(
      /* @vite-ignore */ new URL(
        "./pitchplease/pitchplease.js",
        window.location.href,
      ).href
    )) as { analyze?: PitchPleaseOfflineAnalyzer };
    if (typeof mod.analyze !== "function") return null;
    const assetBaseUrl = new URL("./pitchplease/", window.location.href).href;
    return (samples, sampleRate, opts) =>
      mod.analyze!(samples, sampleRate, {
        model: "piano",
        assetBaseUrl,
        ...opts,
      });
  } catch {
    return null;
  }
}

export async function replayRecordingAcrossEngines(
  input: {
    samples: Float32Array;
    sampleRate: number;
    expectedEvents?: BenchmarkExpectedEvent[];
  },
  options: ReplayOptions = {},
): Promise<EngineReplayResult[]> {
  const { samples, sampleRate } = input;
  const calibration = options.calibration ?? defaultCalibration();
  const config = sanitizeRecognitionConfig(
    options.config ?? defaultRecognitionConfig(),
  );
  const expectedEvents = input.expectedEvents ?? [];
  const windowSize = options.windowSize ?? 4096;
  const hopMs = options.hopMs ?? 30;
  const hopSamples = Math.max(1, Math.round((hopMs / 1000) * sampleRate));
  const durationMs = sampleRate > 0 ? (samples.length / sampleRate) * 1000 : 0;
  const maxTimelineEntries =
    options.maxTimelineEntries ?? DEFAULT_MAX_TIMELINE_ENTRIES;
  const signal = options.signal;

  const engines: ReplayEngineId[] = options.engines ?? [
    "monophonic-yin",
    "dsp-harmonic-salience",
    "pitchplease-piano",
  ];

  const results: EngineReplayResult[] = [];
  const yieldToLoop = () => new Promise<void>((r) => setTimeout(r, 0));
  const emitResult = async (res: EngineReplayResult) => {
    if (signal?.aborted) return;
    results.push(res);
    options.onEngineResult?.(res);
    await yieldToLoop();
  };

  for (const engine of engines) {
    if (signal?.aborted) return results;
    if (engine === "monophonic-yin") {
      const gate = new AttackGate();
      let prevSpec: Float32Array | undefined;
      let attackId = 0;
      let curAttackId = 0;
      let curOnsetMs = 0;
      let computeMsTotal = 0;
      let lastYield = performance.now();
      const frames: TimelineEvalFrame[] = [];

      for (let start = 0; start + windowSize <= samples.length; start += hopSamples) {
        if (signal?.aborted) return results;
        const chunk = samples.subarray(start, start + windowSize);
        const timeMs = ((start + windowSize) / sampleRate) * 1000;
        const { rms, peak } = computeRmsAndPeak(chunk);
        let nextSpec: Float32Array | undefined;
        const t0 = performance.now();
        const est =
          rms < calibration.thresholdRms
            ? null
            : estimatePitch(chunk, sampleRate, {
                algorithm: "yin-harmonic",
                minRms: calibration.thresholdRms,
                confidenceThreshold: config.monophonicConfidenceThreshold,
                prevSpectrum: prevSpec,
                onSpectrum: (s) => {
                  nextSpec = s;
                },
              });
        const computeMs = performance.now() - t0;
        computeMsTotal += computeMs;
        if (nextSpec) prevSpec = nextSpec;

        const match = est ? frequencyToMidi(est.f, calibration.a4Hz) : null;
        const valid =
          est &&
          match &&
          match.midi >= 21 &&
          match.midi <= 108 &&
          Math.abs(match.cents) <= config.monophonicCentsTolerance
            ? match.midi
            : null;

        const gateRes = gate.feedDetailed(valid, rms, timeMs, {
          confidence: est?.confidence,
          flux: est?.spectralFlux,
          thresholdRms: calibration.thresholdRms,
        });
        const onsets: DetectedPitch[] = [];
        const releases: number[] = [];
        if (gateRes.releasedNote !== null) {
          releases.push(gateRes.releasedNote);
        }
        if (gateRes.trigger && valid !== null && match && est) {
          attackId += 1;
          curAttackId = attackId;
          curOnsetMs = timeMs;
          onsets.push({
            midi: valid,
            frequencyHz: est.f,
            cents: match.cents,
            confidence: est.confidence,
            onsetLikely: true,
            onsetMs: timeMs,
            attackId: curAttackId,
          });
        }
        const active: DetectedPitch[] =
          gateRes.activeNote !== null
            ? [
                {
                  midi: gateRes.activeNote,
                  frequencyHz:
                    est?.f ?? midiToFrequency(gateRes.activeNote, calibration.a4Hz),
                  cents: match?.cents ?? 0,
                  confidence: est?.confidence ?? 0.75,
                  onsetLikely: gateRes.trigger,
                  onsetMs: curOnsetMs,
                  attackId: curAttackId,
                },
              ]
            : [];

        frames.push({
          timeMs,
          active,
          onsets,
          releases,
          rawPredictions:
            est && match
              ? [
                  {
                    midi: match.midi,
                    confidence: round3(est.confidence),
                    cents: match.cents,
                  },
                ]
              : [],
          rms,
          peak,
          computeMs,
        });
        if (performance.now() - lastYield >= 40) {
          await yieldToLoop();
          lastYield = performance.now();
          if (signal?.aborted) return results;
        }
      }

      if (signal?.aborted) return results;
      await emitResult(
        scoreReplayTimeline(
          engine,
          frames,
          expectedEvents,
          samples,
          sampleRate,
          calibration,
          config,
          computeMsTotal,
          durationMs,
          maxTimelineEntries,
        ),
      );
      continue;
    }

    if (engine === "dsp-harmonic-salience") {
      const tracker = new PolyphonicNoteTracker();
      let computeMsTotal = 0;
      let lastYield = performance.now();
      const frames: TimelineEvalFrame[] = [];

      for (let start = 0; start + windowSize <= samples.length; start += hopSamples) {
        if (signal?.aborted) return results;
        const chunk = samples.subarray(start, start + windowSize);
        const timeMs = ((start + windowSize) / sampleRate) * 1000;
        const { rms, peak } = computeRmsAndPeak(chunk);
        const t0 = performance.now();
        const res =
          rms < calibration.thresholdRms
            ? { notes: [], rms, peak, uncertain: false }
            : detectPolyphonicFrame(chunk, sampleRate, {
                a4Hz: calibration.a4Hz,
                minRms: calibration.thresholdRms,
              });
        const tracked = tracker.feed(
          res.notes,
          rms,
          timeMs,
          calibration.thresholdRms,
          {
            minStableFrames: config.minStableFrames,
            minReleaseFrames: config.minReleaseFrames,
            minReleaseMs: config.minReleaseMs,
            reAttackCooldownMs: config.reAttackCooldownMs,
            reAttackDipRatio: config.reAttackDipRatio,
            reAttackSurgeRatio: config.reAttackSurgeRatio,
          },
        );
        const computeMs = performance.now() - t0;
        computeMsTotal += computeMs;

        frames.push({
          timeMs,
          active: tracked.active,
          onsets: tracked.onsets,
          releases: tracked.released,
          rawPredictions: res.notes.map((n) => ({
            midi: n.midi,
            confidence: round3(n.confidence),
            cents: n.cents,
          })),
          rms,
          peak,
          computeMs,
        });
        if (performance.now() - lastYield >= 40) {
          await yieldToLoop();
          lastYield = performance.now();
          if (signal?.aborted) return results;
        }
      }

      if (signal?.aborted) return results;
      await emitResult(
        scoreReplayTimeline(
          engine,
          frames,
          expectedEvents,
          samples,
          sampleRate,
          calibration,
          config,
          computeMsTotal,
          durationMs,
          maxTimelineEntries,
        ),
      );
      continue;
    }

    // pitchplease-piano (dev-only / injected)
    const analyzer =
      options.analyzePitchPlease ?? (await resolveBrowserDevPitchPleaseAnalyzer());
    if (signal?.aborted) return results;
    if (!analyzer) {
      await emitResult({
        engine,
        available: false,
        unavailableReason:
          "PitchPlease bu ortamda yalnızca yerel geliştirme modunda kullanılabilir.",
        frameCount: 0,
        durationMs: Math.round(durationMs),
        computeMsTotal: 0,
        meanComputeMsPerFrame: 0,
        expectedNotes: expectedEvents.reduce((s, e) => s + e.midis.length, 0),
        truePositives: 0,
        missedNotes: expectedEvents.reduce((s, e) => s + e.midis.length, 0),
        duplicateTriggers: 0,
        falsePositives: 0,
        precision: 0,
        recall: 0,
        f1: 0,
        expectedChords: expectedEvents.filter((e) => e.midis.length > 1).length,
        exactChordMatches: 0,
        exactChordAccuracy: null,
        medianLatencyMs: null,
        p95LatencyMs: null,
        medianAcousticLatencyMs: null,
        sustainedSingleNoteGuard: {
          targetMidis: expectedEvents.find((e) => e.midis.length > 0)?.midis ?? [],
          groupsCompletedOnSingleWindow: 0,
          passed: true,
          status: "no-detection",
        },
        timeline: [],
      });
      continue;
    }

    let ppFrames: PitchPleaseOfflineFrame[];
    const t0 = performance.now();
    try {
      ppFrames = await analyzer(samples, sampleRate);
    } catch (err) {
      if (signal?.aborted) return results;
      await emitResult({
        engine,
        available: false,
        unavailableReason:
          (err as Error)?.message ??
          "PitchPlease bu ortamda yalnızca yerel geliştirme modunda kullanılabilir.",
        frameCount: 0,
        durationMs: Math.round(durationMs),
        computeMsTotal: 0,
        meanComputeMsPerFrame: 0,
        expectedNotes: expectedEvents.reduce((s, e) => s + e.midis.length, 0),
        truePositives: 0,
        missedNotes: expectedEvents.reduce((s, e) => s + e.midis.length, 0),
        duplicateTriggers: 0,
        falsePositives: 0,
        precision: 0,
        recall: 0,
        f1: 0,
        expectedChords: expectedEvents.filter((e) => e.midis.length > 1).length,
        exactChordMatches: 0,
        exactChordAccuracy: null,
        medianLatencyMs: null,
        p95LatencyMs: null,
        medianAcousticLatencyMs: null,
        sustainedSingleNoteGuard: {
          targetMidis: expectedEvents.find((e) => e.midis.length > 0)?.midis ?? [],
          groupsCompletedOnSingleWindow: 0,
          passed: true,
          status: "no-detection",
        },
        timeline: [],
      });
      continue;
    }
    const computeMsTotal = performance.now() - t0;
    if (signal?.aborted) return results;

    const tracker = new PolyphonicNoteTracker();
    const effectiveMinRms =
      calibration.thresholdRms * config.pitchPleaseRmsGateFactor;
    const floorBypassMin = Math.max(0.0008, calibration.noiseFloorRms * 1.15);
    let lastYield = performance.now();
    const frames: TimelineEvalFrame[] = [];

    for (const pf of ppFrames) {
      if (signal?.aborted) return results;
      const timeMs = pf.emitTime * 1000;
      const { rms, peak } = rmsAtTime(samples, sampleRate, timeMs);
      const centerIdx = Math.min(
        samples.length,
        Math.max(0, Math.round((timeMs / 1000) * sampleRate)),
      );
      const winStart = Math.max(0, centerIdx - 2048);
      const chunk = samples.subarray(winStart, centerIdx);
      const raw: DetectedPitch[] = pf.notes
        .filter((n) => n.midi >= 21 && n.midi <= 108)
        .map((n) => ({
          midi: n.midi,
          frequencyHz: midiToFrequency(n.midi, calibration.a4Hz),
          cents: 0,
          confidence: n.prob,
          onsetLikely: false,
          energy:
            chunk.length >= 64
              ? computePitchBandEnergy(chunk, sampleRate, n.midi, calibration.a4Hz)
              : undefined,
        }));
      const gated = raw.filter(
        (n) =>
          rms >= effectiveMinRms ||
          (n.confidence >= config.pitchPleaseBypassRmsProb &&
            rms >= floorBypassMin),
      );
      const tracked = tracker.feed(gated, rms, timeMs, effectiveMinRms, {
        minStableFrames: config.minStableFrames,
        minReleaseFrames: config.minReleaseFrames,
        minReleaseMs: config.minReleaseMs,
        reAttackCooldownMs: config.reAttackCooldownMs,
        reAttackDipRatio: config.reAttackDipRatio,
        reAttackSurgeRatio: config.reAttackSurgeRatio,
        bypassGlobalRmsConfidence: config.pitchPleaseBypassRmsProb,
      });

      frames.push({
        timeMs,
        active: tracked.active,
        onsets: tracked.onsets,
        releases: tracked.released,
        rawPredictions: raw.map((n) => ({
          midi: n.midi,
          confidence: round3(n.confidence),
          cents: 0,
        })),
        rms,
        peak,
        computeMs:
          ppFrames.length > 0 ? computeMsTotal / ppFrames.length : 0,
      });
      if (performance.now() - lastYield >= 40) {
        await yieldToLoop();
        lastYield = performance.now();
      }
    }

    await emitResult(
      scoreReplayTimeline(
        engine,
        frames,
        expectedEvents,
        samples,
        sampleRate,
        calibration,
        config,
        computeMsTotal,
        durationMs,
        maxTimelineEntries,
      ),
    );
  }

  return results;
}

export function formatQualityLabel(rms: number, peak: number, cal: MicCalibration): string {
  return classifyInputQuality(rms, peak, cal, false);
}

export function serializeDiagnosticJson(payload: {
  exportedAt: string;
  calibration: MicCalibration;
  config: AcousticRecognitionConfig;
  scenarioId?: string;
  results?: Omit<EngineReplayResult, "timeline">[];
  timeline: DiagnosticLogEntry[];
}): string {
  return JSON.stringify(payload, null, 2);
}

function escapeCsvField(value: string | number | boolean | null): string {
  const s = value === null ? "" : String(value);
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function serializeDiagnosticCsv(entries: DiagnosticLogEntry[]): string {
  const header = [
    "time_ms",
    "selected_engine",
    "active_engine",
    "rms",
    "peak",
    "clipping",
    "raw_predictions",
    "active_notes",
    "onsets",
    "releases",
    "expected_midis",
    "accepted",
    "rejected_midis",
    "rejection_reason",
    "latency_ms",
  ].join(",");

  const rows = entries.map((e) =>
    [
      e.timeMs,
      e.selectedEngine,
      e.activeEngine,
      e.rms,
      e.peak,
      e.clipping,
      e.rawPredictions
        .map((r) => `${r.midi}@${r.confidence.toFixed(2)}`)
        .join(";"),
      e.activeNotes
        .map((a) => `${a.midi}#${a.attackId ?? 0}@${a.onsetMs ?? 0}`)
        .join(";"),
      e.onsets.join(";"),
      e.releases.join(";"),
      e.expectedMidis.join(";"),
      e.accepted,
      e.rejectedMidis.join(";"),
      e.rejectionReason ?? "",
      e.latencyMs ?? "",
    ]
      .map(escapeCsvField)
      .join(","),
  );

  return [header, ...rows].join("\n");
}

export interface SongPracticeReplayResult {
  pieceId: string;
  hand: HandChoice;
  engine: ReplayEngineId;
  available: boolean;
  unavailableReason?: string;
  totalGroups: number;
  acceptedGroups: number;
  completed: boolean;
  attempts: number;
  frameCount: number;
  rejectionCounts: Record<string, number>;
  ghostMidisSeen: number[];
  trace: PracticeTraceEntry[];
}

/**
 * Replays an offline recording through the exact song-practice controller pipeline
 * (`PolyphonicNoteTracker` -> `SimultaneousChordGate` -> `evaluateSimultaneousSet`)
 * against a real curriculum/song piece, recording a structured trace on a shared timebase.
 */
export async function replayRecordingThroughSongPractice(
  piece: Pick<Piece, "id" | "events">,
  hand: HandChoice,
  input: { samples: Float32Array; sampleRate: number },
  options: {
    engine?: ReplayEngineId;
    calibration?: MicCalibration;
    config?: AcousticRecognitionConfig;
    analyzePitchPlease?: PitchPleaseOfflineAnalyzer;
    hopMs?: number;
    windowSize?: number;
    maxGroups?: number;
  } = {},
): Promise<SongPracticeReplayResult> {
  const engine = options.engine ?? "dsp-harmonic-salience";
  const calibration = options.calibration ?? defaultCalibration();
  const config = options.config
    ? sanitizeRecognitionConfig(options.config)
    : defaultRecognitionConfig();
  const hopMs = options.hopMs ?? 30;
  const windowSize = options.windowSize ?? 4096;
  const selected = selectEvents(piece.events, hand);
  const { groups } = buildPracticeTimeline(selected);
  const targetGroups =
    typeof options.maxGroups === "number"
      ? groups.slice(0, options.maxGroups)
      : groups;

  let practiceState = initialGroupPractice("wait");
  let lastRejectedAttemptKey: string | null = null;
  const gate = new SimultaneousChordGate();
  const rejectionCounts: Record<string, number> = {};
  const ghostSet = new Set<number>();
  const trace: PracticeTraceEntry[] = [];
  const { samples, sampleRate } = input;
  const minConfidence =
    engine === "pitchplease-piano"
      ? config.pitchPleaseMinConfidence
      : engine === "dsp-harmonic-salience"
        ? config.dspMinConfidence
        : config.monophonicConfidenceThreshold;

  const evalFrame = (
    timeMs: number,
    rawPredictions: DetectedPitch[],
    activeNotes: DetectedPitch[],
    onsets: DetectedPitch[],
    releases: number[],
  ) => {
    const activeGroup = targetGroups[practiceState.position];
    if (!activeGroup || practiceState.completed) return;
    practiceState = {
      ...practiceState,
      carryoverHeldMidis: pruneCarryoverHeldMidis(
        practiceState.carryoverHeldMidis,
        activeNotes.map((n) => n.midi),
        releases,
      ),
    };

    const ev = gate.evaluate(activeGroup.midis, activeNotes, timeMs, {
      minConfidence,
      maxOnsetSpreadMs: config.maxOnsetSpreadMs,
      minHoldFrames: config.minHoldFrames,
      minHoldMs:
        activeGroup.midis.length === 1
          ? config.singleNoteMinHoldMs
          : config.minHoldMs,
      ignoreSustainedTailExtra: config.ignoreSustainedTailExtra,
      sustainedTailGraceMs: config.sustainedTailGraceMs,
      allowedSustainedMidis: activeGroup.sustainedMidis,
    });
    if (!ev.accepted && ev.reason !== "idle") {
      rejectionCounts[ev.reason] = (rejectionCounts[ev.reason] ?? 0) + 1;
    }
    if (ev.reason === "idle") {
      lastRejectedAttemptKey = null;
    } else if (ev.reason === "extra" && ev.freshExtraMidis.length > 0) {
      const rejected = recordRejectedGateExtraAttempt(
        practiceState,
        activeGroup.index,
        activeNotes,
        ev.freshExtraMidis,
        lastRejectedAttemptKey,
      );
      lastRejectedAttemptKey = rejected.nextAttemptKey;
      practiceState = rejected.state;
    }
    for (const extra of ev.freshExtraMidis) {
      ghostSet.add(extra);
    }

    const prevPosBefore = practiceState.position;
    const prevAcceptedBefore = [...practiceState.acceptedGroups];

    if (
      rawPredictions.length > 0 ||
      activeNotes.length > 0 ||
      ev.accepted
    ) {
      let nextPosAfter = prevPosBefore;
      let nextAcceptedAfter = prevAcceptedBefore;
      if (ev.accepted) {
        const onsetTimes = activeNotes
          .filter((d) => ev.analysis.matched.includes(d.midi))
          .map((d) => d.onsetMs)
          .filter((t): t is number => typeof t === "number");
        const maxOnset =
          onsetTimes.length > 0 ? Math.max(...onsetTimes) : timeMs;
        const acceptedEnergies: Record<number, number> = {};
        for (const d of activeNotes) {
          if (
            ev.analysis.matched.includes(d.midi) &&
            typeof d.energy === "number" &&
            d.energy > 0
          ) {
            acceptedEnergies[d.midi] = d.energy;
          }
        }
        const { state: next, progressed } = applySimultaneousGateDecision(
          practiceState,
          targetGroups,
          ev,
          "microphone",
          { mode: "wait" },
        );
        practiceState = next;
        nextPosAfter = next.position;
        nextAcceptedAfter = [...next.acceptedGroups];
        if (progressed) {
          lastRejectedAttemptKey = null;
          gate.advanceGroup(
            timeMs,
            ev.acceptedAttackIds,
            ev.acceptedFallbackKeys,
            maxOnset,
            acceptedEnergies,
          );
        }
      }
      trace.push({
        timeMs: Math.round(timeMs),
        phase: ev.accepted ? "accept" : "gate",
        pieceId: piece.id,
        engineRequested: engine,
        engineActive: engine,
        engineState: "active",
        blockReason: null,
        rawCandidates: rawPredictions.map((n) => ({
          midi: n.midi,
          confidence: round3(n.confidence),
          energy: n.energy,
        })),
        trackedActive: activeNotes.map((n) => ({
          midi: n.midi,
          confidence: round3(n.confidence),
          onsetMs: n.onsetMs,
          attackId: n.attackId,
          retained: n.retained,
          energy: n.energy,
        })),
        onsets: onsets.map((o) => o.midi),
        releases,
        gateReason: ev.reason,
        groupIndex: activeGroup.index,
        accepted: ev.accepted,
        tentativeExtraMidis: ev.tentativeExtraMidis,
        expectedGroupId: activeGroup.index,
        expectedMidis: activeGroup.midis,
        allowedSustainedMidis: activeGroup.sustainedMidis,
        missingMidis: ev.analysis.missing,
        freshExtraMidis: ev.freshExtraMidis,
        sustainedTailMidis: ev.sustainedTailMidis,
        onsetSpreadMs: ev.onsetSpreadMs,
        holdFrames: ev.holdFrames,
        holdElapsedMs: ev.holdElapsedMs,
        consumedAttackIds: ev.consumedAttackIds,
        statePositionBefore: prevPosBefore,
        statePositionAfter: nextPosAfter,
        acceptedGroupIdsBefore: prevAcceptedBefore,
        acceptedGroupIdsAfter: nextAcceptedAfter,
        renderedTargetMidis: activeGroup.midis,
        renderedAcceptedCount: nextAcceptedAfter.length,
        renderedWrongMidis: ev.freshExtraMidis,
        guardExit: null,
      });
    } else if (ev.accepted) {
      const onsetTimes = activeNotes
        .filter((d) => ev.analysis.matched.includes(d.midi))
        .map((d) => d.onsetMs)
        .filter((t): t is number => typeof t === "number");
      const maxOnset =
        onsetTimes.length > 0 ? Math.max(...onsetTimes) : timeMs;
      const { state: next, progressed } = applySimultaneousGateDecision(
        practiceState,
        targetGroups,
        ev,
        "microphone",
        { mode: "wait" },
      );
      practiceState = next;
      if (progressed) {
        lastRejectedAttemptKey = null;
        gate.advanceGroup(
          timeMs,
          ev.acceptedAttackIds,
          ev.acceptedFallbackKeys,
          maxOnset,
        );
      }
    }
  };

  let frameCount = 0;
  if (engine === "pitchplease-piano") {
    const analyzer =
      options.analyzePitchPlease ??
      (await resolveBrowserDevPitchPleaseAnalyzer());
    if (!analyzer) {
      return {
        pieceId: piece.id,
        hand,
        engine,
        available: false,
        unavailableReason:
          "PitchPlease bu ortamda yalnızca yerel geliştirme modunda kullanılabilir.",
        totalGroups: targetGroups.length,
        acceptedGroups: 0,
        completed: false,
        attempts: 0,
        frameCount: 0,
        rejectionCounts: {},
        ghostMidisSeen: [],
        trace: [],
      };
    }
    const ppFrames = await analyzer(samples, sampleRate);
    const tracker = new PolyphonicNoteTracker();
    const effectiveMinRms =
      calibration.thresholdRms * config.pitchPleaseRmsGateFactor;
    const floorBypassMin = Math.max(0.0008, calibration.noiseFloorRms * 1.15);
    for (const pf of ppFrames) {
      frameCount++;
      const timeMs = pf.emitTime * 1000;
      const { rms } = rmsAtTime(samples, sampleRate, timeMs);
      const centerIdx = Math.min(
        samples.length,
        Math.max(0, Math.round((timeMs / 1000) * sampleRate)),
      );
      const chunk = samples.subarray(Math.max(0, centerIdx - 2048), centerIdx);
      const raw: DetectedPitch[] = pf.notes
        .filter((n) => n.midi >= 21 && n.midi <= 108)
        .map((n) => ({
          midi: n.midi,
          frequencyHz: midiToFrequency(n.midi, calibration.a4Hz),
          cents: 0,
          confidence: n.prob,
          onsetLikely: false,
          energy:
            chunk.length >= 64
              ? computePitchBandEnergy(chunk, sampleRate, n.midi, calibration.a4Hz)
              : undefined,
        }));
      const gated = raw.filter(
        (n) =>
          rms >= effectiveMinRms ||
          (n.confidence >= config.pitchPleaseBypassRmsProb &&
            rms >= floorBypassMin),
      );
      const tracked = tracker.feed(gated, rms, timeMs, effectiveMinRms, {
        minStableFrames: config.minStableFrames,
        minReleaseFrames: config.minReleaseFrames,
        minReleaseMs: config.minReleaseMs,
        reAttackCooldownMs: config.reAttackCooldownMs,
        reAttackDipRatio: config.reAttackDipRatio,
        reAttackSurgeRatio: config.reAttackSurgeRatio,
        bypassGlobalRmsConfidence: config.pitchPleaseBypassRmsProb,
      });
      evalFrame(timeMs, raw, tracked.active, tracked.onsets, tracked.released);
    }
  } else {
    const hopSamples = Math.max(128, Math.round((hopMs / 1000) * sampleRate));
    const tracker = new PolyphonicNoteTracker();
    const monoGate = new AttackGate();
    let prevSpec: Float32Array | undefined;
    let attackId = 0;
    let curAttackId = 0;
    let curOnsetMs = 0;
    for (
      let start = 0;
      start + windowSize <= samples.length;
      start += hopSamples
    ) {
      frameCount++;
      const chunk = samples.subarray(start, start + windowSize);
      const timeMs = ((start + windowSize) / sampleRate) * 1000;
      const { rms } = computeRmsAndPeak(chunk);
      if (engine === "dsp-harmonic-salience") {
        const res =
          rms < calibration.thresholdRms
            ? { notes: [] }
            : detectPolyphonicFrame(chunk, sampleRate, {
                a4Hz: calibration.a4Hz,
                minRms: calibration.thresholdRms,
              });
        const tracked = tracker.feed(
          res.notes,
          rms,
          timeMs,
          calibration.thresholdRms,
          {
            minStableFrames: config.minStableFrames,
            minReleaseFrames: config.minReleaseFrames,
            minReleaseMs: config.minReleaseMs,
            reAttackCooldownMs: config.reAttackCooldownMs,
            reAttackDipRatio: config.reAttackDipRatio,
            reAttackSurgeRatio: config.reAttackSurgeRatio,
          },
        );
        evalFrame(
          timeMs,
          res.notes,
          tracked.active,
          tracked.onsets,
          tracked.released,
        );
      } else {
        let nextSpec: Float32Array | undefined;
        const est =
          rms < calibration.thresholdRms
            ? null
            : estimatePitch(chunk, sampleRate, {
                algorithm: "yin-harmonic",
                minRms: calibration.thresholdRms,
                confidenceThreshold: config.monophonicConfidenceThreshold,
                prevSpectrum: prevSpec,
                onSpectrum: (s) => {
                  nextSpec = s;
                },
              });
        if (nextSpec) prevSpec = nextSpec;
        const match = est ? frequencyToMidi(est.f, calibration.a4Hz) : null;
        const valid =
          est &&
          match &&
          match.midi >= 21 &&
          match.midi <= 108 &&
          Math.abs(match.cents) <= config.monophonicCentsTolerance
            ? match.midi
            : null;
        const gateRes = monoGate.feedDetailed(valid, rms, timeMs, {
          confidence: est?.confidence,
          flux: est?.spectralFlux,
          thresholdRms: calibration.thresholdRms,
        });
        if (gateRes.trigger && valid !== null) {
          curAttackId = ++attackId;
          curOnsetMs = timeMs;
        } else if (gateRes.releasedNote !== null) {
          curAttackId = 0;
        }
        const active: DetectedPitch[] =
          gateRes.activeNote !== null && valid === gateRes.activeNote
            ? [
                {
                  midi: gateRes.activeNote,
                  frequencyHz: midiToFrequency(
                    gateRes.activeNote,
                    calibration.a4Hz,
                  ),
                  cents: match?.cents ?? 0,
                  confidence: est?.confidence ?? 0.8,
                  onsetLikely: gateRes.trigger,
                  onsetMs: curOnsetMs,
                  attackId: curAttackId,
                },
              ]
            : [];
        evalFrame(
          timeMs,
          active,
          active,
          gateRes.trigger ? active : [],
          gateRes.releasedNote !== null ? [gateRes.releasedNote] : [],
        );
      }
    }
  }

  return {
    pieceId: piece.id,
    hand,
    engine,
    available: true,
    totalGroups: targetGroups.length,
    acceptedGroups: practiceState.acceptedGroups.length,
    completed: practiceState.completed,
    attempts: practiceState.attempts,
    frameCount,
    rejectionCounts,
    ghostMidisSeen: [...ghostSet].sort((a, b) => a - b),
    trace,
  };
}
