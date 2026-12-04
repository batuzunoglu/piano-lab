import type { BenchmarkExpectedEvent } from "./guidedBenchmark";
import type { DiagnosticLogEntry, EngineReplayResult } from "./replayEngine";

export interface RecoverableLiveRecording {
  samples: Float32Array;
  sampleRate: number;
  durationMs: number;
  clippedSamples: number;
  truncated: boolean;
  entries: DiagnosticLogEntry[];
}

export interface RecoverableBenchAudio {
  samples: Float32Array;
  sampleRate: number;
  expectedEvents: BenchmarkExpectedEvent[];
  label: string;
}

export interface RecoverableDiagnosticsSession {
  liveRecording: RecoverableLiveRecording | null;
  benchAudio: RecoverableBenchAudio | null;
  replayResults: EngineReplayResult[];
}

let session: RecoverableDiagnosticsSession = {
  liveRecording: null,
  benchAudio: null,
  replayResults: [],
};

export function getRecoverableDiagnosticsSession(): RecoverableDiagnosticsSession {
  return {
    liveRecording: session.liveRecording,
    benchAudio: session.benchAudio,
    replayResults: session.replayResults,
  };
}

export function setRecoverableLiveRecording(
  liveRecording: RecoverableLiveRecording | null,
): void {
  session = { ...session, liveRecording };
}

export function setRecoverableBenchmark(
  benchAudio: RecoverableBenchAudio | null,
  replayResults: EngineReplayResult[] = session.replayResults,
): void {
  session = { ...session, benchAudio, replayResults };
}

export function setRecoverableReplayResults(
  replayResults: EngineReplayResult[],
): void {
  session = { ...session, replayResults };
}

export function clearRecoverableDiagnosticsSession(): void {
  session = {
    liveRecording: null,
    benchAudio: null,
    replayResults: [],
  };
}
