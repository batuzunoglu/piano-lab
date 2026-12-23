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
  extraMinConfidence?: number;
  maxOnsetSpreadMs?: number;
  minHoldFrames?: number;
  minHoldMs?: number;
  ignoreSustainedTailExtra?: boolean;
  sustainedTailGraceMs?: number;
  allowedSustainedMidis?: number[];
}

export const DEFAULT_CHORD_GATE_OPTIONS = {
  maxOnsetSpreadMs: 260,
  minHoldFrames: 2,
  minHoldMs: 30,
  ignoreSustainedTailExtra: true,
  sustainedTailGraceMs: 80,
} as const;

export interface ChordGateEvaluation {
  analysis: ChordMatchAnalysis;
  accepted: boolean;
  reason: ChordGateRejectionReason;
  onsetSpreadMs: number | null;
  holdFrames: number;
  holdElapsedMs: number;
  consumedAttackIds: number[];
  acceptedAttackIds: number[];
  acceptedFallbackKeys: string[];
  sustainedTailMidis: number[];
  freshExtraMidis: number[];
  tentativeExtraMidis: number[];
  staleTargetMidis: number[];
  targetAvgConfidence: number;
}

/**
 * Prevents accepting simultaneous chords from a single matching frame,
 * lingering sustain tails across exercise transitions, or slow sequential arpeggios,
 * while consuming physical attack IDs only when the caller commits progression via advanceGroup().
 */
export class SimultaneousChordGate {
  private minOnsetMs = 0;
  private lastResetBoundaryMs = 0;
  private maxConsumedAttackId = 0;
  private holdFrames = 0;
  private firstHoldMs: number | null = null;
  private lastLiveHoldMs: number | null = null;
  private retainedFlickerFrames = 0;
  private holdAttackSignature: string | null = null;
  private consumedAttackIds = new Set<number>();
  private consumedFallbackKeys = new Set<string>();
  private consumedMidiPeakEnergy = new Map<number, number>();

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

  isPitchConsumed(d: DetectedPitch): boolean {
    if (typeof d.attackId === "number" && d.attackId > 0) {
      return this.consumedAttackIds.has(d.attackId);
    }
    if (typeof d.onsetMs === "number") {
      return this.consumedFallbackKeys.has(`${d.midi}@${d.onsetMs}`);
    }
    return false;
  }

  getMinOnsetMs(): number {
    return this.minOnsetMs;
  }

  getConsumedAttackIds(): number[] {
    return [...this.consumedAttackIds];
  }

  /**
   * Consume a single detected pitch (used during explicit arpeggio-fallback partial matches).
   */
  consumePitch(d: DetectedPitch): void {
    if (typeof d.attackId === "number" && d.attackId > 0) {
      this.addConsumedAttackId(d.attackId);
    } else if (typeof d.onsetMs === "number") {
      this.addConsumedKey(`${d.midi}@${d.onsetMs}`);
    }
    if (typeof d.energy === "number" && d.energy > 0) {
      const prev = this.consumedMidiPeakEnergy.get(d.midi) ?? 0;
      if (d.energy > prev) this.consumedMidiPeakEnergy.set(d.midi, d.energy);
    }
  }

  /**
   * Advances to a new target group and commits consumed physical attack IDs/keys.
   */
  advanceGroup(
    transitionTimeMs: number,
    extraConsumedIds: number[] = [],
    extraFallbackKeys: string[] = [],
    acceptedMaxOnsetMs?: number,
    acceptedMidiEnergies?: Record<number, number>,
  ): void {
    const hasConsumedTransition =
      extraConsumedIds.length > 0 || extraFallbackKeys.length > 0;
    if (hasConsumedTransition) {
      this.minOnsetMs =
        typeof acceptedMaxOnsetMs === "number"
          ? Math.max(this.minOnsetMs, acceptedMaxOnsetMs)
          : Math.max(this.minOnsetMs, transitionTimeMs);
      for (const id of extraConsumedIds) {
        if (id > 0) {
          this.addConsumedAttackId(id);
          if (id > this.maxConsumedAttackId) this.maxConsumedAttackId = id;
        }
      }
      for (const key of extraFallbackKeys) {
        if (key) this.addConsumedKey(key);
      }
      if (acceptedMidiEnergies) {
        for (const [mStr, energy] of Object.entries(acceptedMidiEnergies)) {
          const midi = Number(mStr);
          if (Number.isFinite(midi) && typeof energy === "number" && energy > 0) {
            this.consumedMidiPeakEnergy.set(midi, energy);
          }
        }
      }
    } else {
      this.minOnsetMs = Math.max(this.minOnsetMs, transitionTimeMs);
      this.lastResetBoundaryMs = Math.max(
        this.lastResetBoundaryMs,
        transitionTimeMs,
      );
    }
    this.holdFrames = 0;
    this.firstHoldMs = null;
    this.lastLiveHoldMs = null;
    this.retainedFlickerFrames = 0;
    this.holdAttackSignature = null;
  }

  reset(
    transitionTimeMs = 0,
    options: { clearConsumed?: boolean } = {},
  ): void {
    this.minOnsetMs = transitionTimeMs;
    this.lastResetBoundaryMs = transitionTimeMs;
    this.holdFrames = 0;
    this.firstHoldMs = null;
    this.lastLiveHoldMs = null;
    this.retainedFlickerFrames = 0;
    this.holdAttackSignature = null;
    if (options.clearConsumed || transitionTimeMs === 0) {
      this.consumedAttackIds.clear();
      this.consumedFallbackKeys.clear();
      this.consumedMidiPeakEnergy.clear();
      this.maxConsumedAttackId = 0;
    }
  }

  evaluate(
    targetMidis: number[],
    detected: DetectedPitch[],
    nowMs: number,
    options: ChordGateOptions = {},
  ): ChordGateEvaluation {
    const minConfidence = options.minConfidence ?? 0.58;
    const extraMinConfidence = Math.max(
      minConfidence,
      options.extraMinConfidence ?? minConfidence,
    );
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
    const allowedSustainedSet = new Set(options.allowedSustainedMidis ?? []);

    const analysis = analyzeChordMatch(targetMidis, detected);
    const targetSet = new Set(analysis.targetMidis);
    const matchedDetected = detected.filter((d) => targetSet.has(d.midi));
    const liveMatched = matchedDetected.filter((d) => d.retained !== true);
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
    const minMatchedConfidence =
      matchedDetected.length > 0
        ? Math.min(...matchedDetected.map((d) => d.confidence))
        : 0;

    const staleTargetMidis = [
      ...new Set(
        matchedDetected
          .filter((d) => {
            if (typeof d.onsetMs !== "number") return false;
            if (d.onsetMs < this.lastResetBoundaryMs) return true;
            // An unconsumed strictly newer attackId (stabilized just before group transition) stays valid!
            if (
              typeof d.attackId === "number" &&
              d.attackId > 0 &&
              this.maxConsumedAttackId > 0 &&
              d.attackId > this.maxConsumedAttackId
            ) {
              return false;
            }
            return d.onsetMs < this.minOnsetMs;
          })
          .map((d) => d.midi),
      ),
    ];

    const consumedTargetFound = matchedDetected.some((d) =>
      this.isPitchConsumed(d),
    );

    const sustainedTailMidis: number[] = [];
    const tentativeExtraMidis: number[] = [];
    const freshExtraMidis: number[] = [];
    for (const d of detected) {
      if (targetSet.has(d.midi)) continue;
      const isConsumed = this.isPitchConsumed(d);
      const isOldTail =
        this.minOnsetMs > 0 &&
        typeof d.onsetMs === "number" &&
        d.onsetMs < this.minOnsetMs - sustainedTailGraceMs &&
        !(
          typeof d.attackId === "number" &&
          d.attackId > this.maxConsumedAttackId &&
          d.onsetMs >= this.lastResetBoundaryMs
        );
      const prevConsumedEnergy = this.consumedMidiPeakEnergy.get(d.midi);
      const isWeakSustainedReemergence =
        allowedSustainedSet.has(d.midi) &&
        prevConsumedEnergy !== undefined &&
        prevConsumedEnergy > 0 &&
        typeof d.energy === "number" &&
        d.energy > 0 &&
        d.energy <= prevConsumedEnergy * 0.45;
      const isExpectedSustained =
        allowedSustainedSet.has(d.midi) &&
        (isConsumed ||
          isOldTail ||
          isWeakSustainedReemergence ||
          (this.minOnsetMs > 0 &&
            typeof d.onsetMs === "number" &&
            d.onsetMs < this.minOnsetMs));
      if (
        (ignoreSustainedTailExtra && (isConsumed || isOldTail)) ||
        isExpectedSustained
      ) {
        if (!sustainedTailMidis.includes(d.midi)) {
          sustainedTailMidis.push(d.midi);
        }
      } else if (
        d.retained === true ||
        d.tentative === true ||
        d.confidence < extraMinConfidence
      ) {
        if (!tentativeExtraMidis.includes(d.midi)) {
          tentativeExtraMidis.push(d.midi);
        }
      } else if (!freshExtraMidis.includes(d.midi)) {
        freshExtraMidis.push(d.midi);
      }
    }

    const reject = (reason: ChordGateRejectionReason): ChordGateEvaluation => {
      this.holdFrames = 0;
      this.firstHoldMs = null;
      this.lastLiveHoldMs = null;
      this.retainedFlickerFrames = 0;
      this.holdAttackSignature = null;
      return {
        analysis,
        accepted: false,
        reason,
        onsetSpreadMs,
        holdFrames: 0,
        holdElapsedMs: 0,
        consumedAttackIds: this.getConsumedAttackIds(),
        acceptedAttackIds: [],
        acceptedFallbackKeys: [],
        sustainedTailMidis,
        freshExtraMidis,
        tentativeExtraMidis,
        staleTargetMidis,
        targetAvgConfidence,
      };
    };

    const holdSig = matchedDetected
      .map((d) => `${d.midi}:${d.attackId ?? d.onsetMs ?? 0}`)
      .sort()
      .join(",");

    if (analysis.detectedMidis.length === 0) return reject("idle");
    if (freshExtraMidis.length > 0) return reject("extra");
    if (analysis.missing.length > 0) return reject("missing");
    if (staleTargetMidis.length > 0) return reject("stale-notes");
    if (consumedTargetFound) return reject("already-consumed");
    if (
      targetAvgConfidence < minConfidence ||
      minMatchedConfidence < minConfidence * 0.85
    ) {
      return reject("low-confidence");
    }
    if (onsetSpreadMs !== null && onsetSpreadMs > maxOnsetSpreadMs) {
      return reject("arpeggio-spread");
    }

    // Release-grace frames (not directly observed in this frame) must never count as missing-free hold evidence
    // or trigger acceptance. Tolerate at most 1 brief retained flicker mid-hold under the exact same attack signature
    // when at least one target pitch remains live, so momentary acoustic dropout does not reset the entire hold.
    if (liveMatched.length < analysis.targetMidis.length) {
      const canBridgeFlicker =
        liveMatched.length > 0 &&
        this.holdFrames >= 1 &&
        this.retainedFlickerFrames < 1 &&
        this.firstHoldMs !== null &&
        this.lastLiveHoldMs !== null &&
        nowMs - this.lastLiveHoldMs <= 90 &&
        this.holdAttackSignature === holdSig;
      if (!canBridgeFlicker) {
        return reject("missing");
      }
      this.retainedFlickerFrames += 1;
      return {
        analysis,
        accepted: false,
        reason: "holding",
        onsetSpreadMs,
        holdFrames: this.holdFrames,
        holdElapsedMs: Math.max(0, nowMs - (this.firstHoldMs ?? nowMs)),
        consumedAttackIds: this.getConsumedAttackIds(),
        acceptedAttackIds: [],
        acceptedFallbackKeys: [],
        sustainedTailMidis,
        freshExtraMidis,
        tentativeExtraMidis,
        staleTargetMidis,
        targetAvgConfidence,
      };
    }

    if (this.holdAttackSignature !== null && this.holdAttackSignature !== holdSig) {
      this.holdFrames = 0;
      this.firstHoldMs = null;
      this.lastLiveHoldMs = null;
      this.retainedFlickerFrames = 0;
    }
    this.holdAttackSignature = holdSig;
    this.retainedFlickerFrames = 0;
    this.lastLiveHoldMs = nowMs;

    this.holdFrames += 1;
    if (this.firstHoldMs === null) {
      this.firstHoldMs = nowMs;
    }
    const heldMs = nowMs - this.firstHoldMs;
    if (this.holdFrames >= minHoldFrames && heldMs >= minHoldMs) {
      const acceptedAttackIds: number[] = [];
      const acceptedFallbackKeys: string[] = [];
      for (const d of matchedDetected) {
        if (typeof d.attackId === "number" && d.attackId > 0) {
          if (!acceptedAttackIds.includes(d.attackId)) {
            acceptedAttackIds.push(d.attackId);
          }
        } else if (typeof d.onsetMs === "number") {
          const key = `${d.midi}@${d.onsetMs}`;
          if (!acceptedFallbackKeys.includes(key)) {
            acceptedFallbackKeys.push(key);
          }
        }
      }
      return {
        analysis,
        accepted: true,
        reason: "accepted",
        onsetSpreadMs,
        holdFrames: this.holdFrames,
        holdElapsedMs: heldMs,
        consumedAttackIds: this.getConsumedAttackIds(),
        acceptedAttackIds,
        acceptedFallbackKeys,
        sustainedTailMidis,
        freshExtraMidis,
        tentativeExtraMidis,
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
      holdElapsedMs: heldMs,
      consumedAttackIds: this.getConsumedAttackIds(),
      acceptedAttackIds: [],
      acceptedFallbackKeys: [],
      sustainedTailMidis,
      freshExtraMidis,
      tentativeExtraMidis,
      staleTargetMidis,
      targetAvgConfidence,
    };
  }
}
