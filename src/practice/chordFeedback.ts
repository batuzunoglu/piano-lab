import { qualities, roots } from "../curriculum";
import type { DetectedPitch } from "../input/polyphony";
import type { Quality } from "../types";

export interface ChordMatchAnalysis {
  targetMidis: number[];
  detectedMidis: number[];
  matched: number[];
  missing: number[];
  extra: number[];
  exactMatch: boolean;
  avgConfidence: number;
  identifiedChord: string | null;
}

/**
 * Identifies a chord symbol (e.g. "C", "Am", "C/E", "G7") from MIDI pitches
 * using the built-in 12 roots and 9 chord qualities.
 */
export function identifyChordName(midis: number[]): string | null {
  if (midis.length < 3) return null;
  const sorted = [...new Set(midis)].sort((a, b) => a - b);
  const bassPc = ((sorted[0] % 12) + 12) % 12;
  const pcs = new Set(sorted.map((m) => ((m % 12) + 12) % 12));
  if (pcs.size < 3) return null;

  for (let r = 0; r < 12; r++) {
    for (const [q, def] of Object.entries(qualities) as [
      Quality,
      (typeof qualities)[Quality],
    ][]) {
      if (def.intervals.length !== pcs.size) continue;
      const expectedPcs = def.intervals.map((iv) => (r + iv) % 12);
      if (expectedPcs.every((pc) => pcs.has(pc))) {
        const baseName = roots[r] + def.suffix;
        if (bassPc === r) return baseName;
        return `${baseName}/${roots[bassPc]}`;
      }
    }
  }
  return null;
}

export function analyzeChordMatch(
  targetMidis: number[],
  detected: DetectedPitch[],
): ChordMatchAnalysis {
  const uniqueTarget = [...new Set(targetMidis)].sort((a, b) => a - b);
  const uniqueDetected = [...new Set(detected.map((d) => d.midi))].sort(
    (a, b) => a - b,
  );
  const targetSet = new Set(uniqueTarget);
  const detectedSet = new Set(uniqueDetected);

  const matched = uniqueTarget.filter((m) => detectedSet.has(m));
  const missing = uniqueTarget.filter((m) => !detectedSet.has(m));
  const extra = uniqueDetected.filter((m) => !targetSet.has(m));
  const avgConfidence =
    detected.length > 0
      ? detected.reduce((s, d) => s + d.confidence, 0) / detected.length
      : 0;

  return {
    targetMidis: uniqueTarget,
    detectedMidis: uniqueDetected,
    matched,
    missing,
    extra,
    exactMatch: missing.length === 0 && extra.length === 0 && matched.length > 0,
    avgConfidence,
    identifiedChord: identifyChordName(uniqueDetected),
  };
}

export type ChordGateRejectionReason =
  | "idle"
  | "missing"
  | "extra"
  | "low-confidence"
  | "stale-notes"
  | "already-consumed"
  | "arpeggio-spread"
  | "holding"
  | "accepted";

export interface ChordGateOptions {
  minConfidence?: number;
  maxOnsetSpreadMs?: number;
  minHoldFrames?: number;
  minHoldMs?: number;
  ignoreSustainedTailExtra?: boolean;
  sustainedTailGraceMs?: number;
}

export const DEFAULT_CHORD_GATE_OPTIONS = {
  maxOnsetSpreadMs: 260,
  minHoldFrames: 2,
  minHoldMs: 40,
  ignoreSustainedTailExtra: true,
  sustainedTailGraceMs: 80,
} as const;

export interface ChordGateEvaluation {
  analysis: ChordMatchAnalysis;
  accepted: boolean;
  reason: ChordGateRejectionReason;
  onsetSpreadMs: number | null;
  holdFrames: number;
  acceptedAttackIds: number[];
  sustainedTailMidis: number[];
  freshExtraMidis: number[];
  staleTargetMidis: number[];
  targetAvgConfidence: number;
}

/**
 * Prevents accepting simultaneous chords from a single matching frame,
 * lingering sustain tails across exercise transitions, or slow sequential arpeggios,
 * while preserving physical attack consumption across exercise group transitions.
 */
export class SimultaneousChordGate {
  private minOnsetMs = 0;
  private holdFrames = 0;
  private firstHoldMs: number | null = null;
  private accepted = false;
  private consumedAttackIds = new Set<number>();
  private consumedFallbackKeys = new Set<string>();

  private addConsumedKey(key: string): void {
    this.consumedFallbackKeys.add(key);
    if (this.consumedFallbackKeys.size > 512) {
      const oldest = this.consumedFallbackKeys.values().next().value;
      if (oldest !== undefined) this.consumedFallbackKeys.delete(oldest);
    }
  }

  private addConsumedAttackId(id: number): void {
    this.consumedAttackIds.add(id);
    if (this.consumedAttackIds.size > 512) {
      const oldest = this.consumedAttackIds.values().next().value;
      if (oldest !== undefined) this.consumedAttackIds.delete(oldest);
    }
  }

  private isConsumedPitch(d: DetectedPitch): boolean {
    if (typeof d.attackId === "number" && d.attackId > 0) {
      return this.consumedAttackIds.has(d.attackId);
    }
    if (typeof d.onsetMs === "number") {
      return this.consumedFallbackKeys.has(`${d.midi}@${d.onsetMs}`);
    }
    return false;
  }

  /**
   * Advances to a new target group without discarding previously consumed physical attack IDs.
   */
  advanceGroup(transitionTimeMs: number, extraConsumedIds: number[] = []): void {
    this.minOnsetMs = Math.max(this.minOnsetMs, transitionTimeMs);
    this.holdFrames = 0;
    this.firstHoldMs = null;
    this.accepted = false;
    for (const id of extraConsumedIds) {
      if (id > 0) this.addConsumedAttackId(id);
    }
  }

  reset(
    transitionTimeMs = 0,
    options: { clearConsumed?: boolean } = {},
  ): void {
    this.minOnsetMs = transitionTimeMs;
    this.holdFrames = 0;
    this.firstHoldMs = null;
    this.accepted = false;
    if (options.clearConsumed || transitionTimeMs === 0) {
      this.consumedAttackIds.clear();
      this.consumedFallbackKeys.clear();
    }
  }

  evaluate(
    targetMidis: number[],
    detected: DetectedPitch[],
    nowMs: number,
    options: ChordGateOptions = {},
  ): ChordGateEvaluation {
    const minConfidence = options.minConfidence ?? 0.58;
    const maxOnsetSpreadMs =
      options.maxOnsetSpreadMs ?? DEFAULT_CHORD_GATE_OPTIONS.maxOnsetSpreadMs;
    const minHoldFrames =
      options.minHoldFrames ?? DEFAULT_CHORD_GATE_OPTIONS.minHoldFrames;
    const minHoldMs =
      options.minHoldMs ?? DEFAULT_CHORD_GATE_OPTIONS.minHoldMs;
    const ignoreSustainedTailExtra =
      options.ignoreSustainedTailExtra ??
      DEFAULT_CHORD_GATE_OPTIONS.ignoreSustainedTailExtra;
    const sustainedTailGraceMs =
      options.sustainedTailGraceMs ??
      DEFAULT_CHORD_GATE_OPTIONS.sustainedTailGraceMs;

    const analysis = analyzeChordMatch(targetMidis, detected);
    const targetSet = new Set(analysis.targetMidis);
    const matchedDetected = detected.filter((d) => targetSet.has(d.midi));
    const matchedOnsets = matchedDetected
      .filter((d) => typeof d.onsetMs === "number")
      .map((d) => d.onsetMs as number);
    const onsetSpreadMs =
      matchedOnsets.length >= 2
        ? Math.max(...matchedOnsets) - Math.min(...matchedOnsets)
        : null;

    const targetAvgConfidence =
      matchedDetected.length > 0
        ? matchedDetected.reduce((s, d) => s + d.confidence, 0) /
          matchedDetected.length
        : analysis.avgConfidence;

    const staleTargetMidis = [
      ...new Set(
        matchedDetected
          .filter(
            (d) =>
              typeof d.onsetMs === "number" && d.onsetMs < this.minOnsetMs,
          )
          .map((d) => d.midi),
      ),
    ];

    const consumedTargetFound = matchedDetected.some((d) =>
      this.isConsumedPitch(d),
    );

    const sustainedTailMidis: number[] = [];
    const freshExtraMidis: number[] = [];
    for (const d of detected) {
      if (targetSet.has(d.midi)) continue;
      const isConsumed = this.isConsumedPitch(d);
      const isOldTail =
        this.minOnsetMs > 0 &&
        typeof d.onsetMs === "number" &&
        d.onsetMs < this.minOnsetMs - sustainedTailGraceMs;
      if (ignoreSustainedTailExtra && (isConsumed || isOldTail)) {
        if (!sustainedTailMidis.includes(d.midi)) {
          sustainedTailMidis.push(d.midi);
        }
      } else if (!freshExtraMidis.includes(d.midi)) {
        freshExtraMidis.push(d.midi);
      }
    }

    if (this.accepted) {
      return {
        analysis,
        accepted: true,
        reason: "accepted",
        onsetSpreadMs,
        holdFrames: this.holdFrames,
        acceptedAttackIds: [],
        sustainedTailMidis,
        freshExtraMidis,
        staleTargetMidis,
        targetAvgConfidence,
      };
    }

    const reject = (reason: ChordGateRejectionReason): ChordGateEvaluation => {
      this.holdFrames = 0;
      this.firstHoldMs = null;
      return {
        analysis,
        accepted: false,
        reason,
        onsetSpreadMs,
        holdFrames: 0,
        acceptedAttackIds: [],
        sustainedTailMidis,
        freshExtraMidis,
        staleTargetMidis,
        targetAvgConfidence,
      };
    };

    if (analysis.detectedMidis.length === 0) return reject("idle");
    if (freshExtraMidis.length > 0) return reject("extra");
    if (analysis.missing.length > 0) return reject("missing");
    if (staleTargetMidis.length > 0) return reject("stale-notes");
    if (consumedTargetFound) return reject("already-consumed");
    if (targetAvgConfidence < minConfidence) return reject("low-confidence");
    if (onsetSpreadMs !== null && onsetSpreadMs > maxOnsetSpreadMs) {
      return reject("arpeggio-spread");
    }

    this.holdFrames += 1;
    if (this.firstHoldMs === null) {
      this.firstHoldMs = nowMs;
    }
    const heldMs = nowMs - this.firstHoldMs;
    if (this.holdFrames >= minHoldFrames && heldMs >= minHoldMs) {
      this.accepted = true;
      const acceptedAttackIds: number[] = [];
      for (const d of matchedDetected) {
        if (typeof d.attackId === "number" && d.attackId > 0) {
          this.addConsumedAttackId(d.attackId);
          if (!acceptedAttackIds.includes(d.attackId)) {
            acceptedAttackIds.push(d.attackId);
          }
        } else if (typeof d.onsetMs === "number") {
          this.addConsumedKey(`${d.midi}@${d.onsetMs}`);
        }
      }
      return {
        analysis,
        accepted: true,
        reason: "accepted",
        onsetSpreadMs,
        holdFrames: this.holdFrames,
        acceptedAttackIds,
        sustainedTailMidis,
        freshExtraMidis,
        staleTargetMidis,
        targetAvgConfidence,
      };
    }

    return {
      analysis,
      accepted: false,
      reason: "holding",
      onsetSpreadMs,
      holdFrames: this.holdFrames,
      acceptedAttackIds: [],
      sustainedTailMidis,
      freshExtraMidis,
      staleTargetMidis,
      targetAvgConfidence,
    };
  }
}
