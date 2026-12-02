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
