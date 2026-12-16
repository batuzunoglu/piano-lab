import type { EngineLifecycleState } from "../input/microphone";
import type { PolyphonicEngineKind } from "../input/polyphony";

export const DEFAULT_MAX_TRACE_ENTRIES = 500;

export type TracePhase =
  | "frame"
  | "gate"
  | "accept"
  | "skip"
  | "reset"
  | "engine"
  | "playback";

export interface TraceRawCandidate {
  midi: number;
  confidence: number;
  cents?: number;
  energy?: number;
}

export interface TraceTrackedPitch {
  midi: number;
  confidence: number;
  onsetMs?: number;
  attackId?: number;
  retained?: boolean;
  energy?: number;
}

export interface PracticeTraceEntry {
  timeMs: number;
  phase: TracePhase;
  pieceId?: string;
  engineRequested: "monophonic-yin" | PolyphonicEngineKind;
  engineActive: "monophonic-yin" | PolyphonicEngineKind;
  engineState: EngineLifecycleState;
  blockReason: "playback" | "metronome" | null;
  rawCandidates: TraceRawCandidate[];
  trackedActive: TraceTrackedPitch[];
  onsets: number[];
  releases: number[];
  gateReason: string | null;
  groupIndex: number | null;
  accepted: boolean;
  tentativeExtraMidis?: number[];
  renderedTargetMidis: number[];
  renderedAcceptedCount: number;
  renderedWrongMidis: number[];
}

/**
 * Local in-memory bounded ring buffer capturing synchronized practice traces
 * using a single monotonic performance.now() timebase. Never leaves the browser.
 */
export class PracticeTraceBuffer {
  private entries: PracticeTraceEntry[] = [];
  constructor(private readonly maxEntries = DEFAULT_MAX_TRACE_ENTRIES) {}

  record(entry: PracticeTraceEntry): void {
    this.entries.push(entry);
    if (this.entries.length > this.maxEntries) {
      this.entries.splice(0, this.entries.length - this.maxEntries);
    }
  }

  getEntries(): PracticeTraceEntry[] {
    return [...this.entries];
  }

  clear(): void {
    this.entries = [];
  }

  get size(): number {
    return this.entries.length;
  }
}

export const globalPracticeTrace = new PracticeTraceBuffer(
  DEFAULT_MAX_TRACE_ENTRIES,
);

declare global {
  interface Window {
    __pianoLabTrace?: {
      getEntries: () => PracticeTraceEntry[];
      clear: () => void;
    };
  }
}

export function installPracticeTraceGlobal(): void {
  if (typeof window === "undefined") return;
  if (!window.__pianoLabTrace) {
    window.__pianoLabTrace = {
      getEntries: () => globalPracticeTrace.getEntries(),
      clear: () => globalPracticeTrace.clear(),
    };
  }
}
