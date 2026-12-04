import { computeMagnitudeSpectrum, midiToFrequency } from "./pitch";
import type { DetectedPitch } from "./polyphony";

export interface PolyphonicDspOptions {
  a4Hz?: number;
  minRms?: number;
  minMidi?: number;
  maxMidi?: number;
  maxPolyphony?: number;
  minSalienceRatio?: number;
  fftSize?: number;
}

export interface PolyphonicFrameAnalysis {
  notes: DetectedPitch[];
  rms: number;
  peak: number;
  uncertain: boolean;
}

const DEFAULT_MIN_MIDI = 21; // A0 (27.5 Hz)
const DEFAULT_MAX_MIDI = 108; // C8 (4186.01 Hz)
const DEFAULT_MAX_POLYPHONY = 6;
const NUM_HARMONICS = 8;

function inharmonicityCoeff(midi: number): number {
  if (midi < 40) return 0.00015;
  if (midi < 60) return 0.00025;
  if (midi < 80) return 0.0004;
  return 0.00075;
}

function bandPeak(
  spec: Float32Array,
  binHz: number,
  targetHz: number,
): { mag: number; bin: number } {
  const center = targetHz / binHz;
  const spread = Math.max(1, Math.ceil(center * 0.022));
  const lo = Math.max(1, Math.floor(center - spread));
  const hi = Math.min(spec.length - 1, Math.ceil(center + spread));
  let best = 0;
  let bestBin = Math.round(center);
  for (let b = lo; b <= hi; b++) {
    if (spec[b] > best) {
      best = spec[b];
      bestBin = b;
    }
  }
  return { mag: best, bin: bestBin };
}

function isLocalSpectralPeak(
  spec: Float32Array,
  bin: number,
  radius = 2,
): boolean {
  const val = spec[bin];
  if (val <= 0) return false;
  const left = spec[Math.max(0, bin - radius)];
  const right = spec[Math.min(spec.length - 1, bin + radius)];
  return val >= left && val >= right;
}

function noteSalience(
  spec: Float32Array,
  binHz: number,
  nyquist: number,
  midi: number,
  a4Hz: number,
  globalPeak: number,
): {
  score: number;
  f1Mag: number;
  activePartials: number;
  partials: { bin: number; mag: number; k: number }[];
} {
  const f0 = midiToFrequency(midi, a4Hz);
  const B = inharmonicityCoeff(midi);
  let score = 0;
  let activePartials = 0;
  let f1Mag = 0;
  const partials: { bin: number; mag: number; k: number }[] = [];

  for (let k = 1; k <= NUM_HARMONICS; k++) {
    const fk = k * f0 * Math.sqrt(1 + B * k * k);
    if (fk >= nyquist) break;
    const { mag, bin } = bandPeak(spec, binHz, fk);
    if (k === 1) f1Mag = mag;
    const weight = 1 / k ** 0.72;
    const localBonus = isLocalSpectralPeak(spec, bin, 2) ? 1.0 : 0.45;
    // Penalize off-center matches in low register where bins are narrow compared to semitones
    const binDiff = Math.abs(bin - fk / binHz);
    const alignBonus =
      midi < 40 && k >= 2 ? Math.max(0.55, 1 - binDiff * 0.14) : 1.0;
    score += mag * weight * localBonus * alignBonus;
    if (mag > globalPeak * 0.08) activePartials++;
    partials.push({ bin, mag, k });
  }

  // Require fundamental presence for notes >= A2 (45), and low-partial energy for extreme bass (21..44).
  if (midi >= 45 && f1Mag < globalPeak * 0.06) {
    score *= 0.15;
  } else if (
    midi < 45 &&
    f1Mag < globalPeak * 0.015 &&
    (partials[1]?.mag ?? 0) < globalPeak * 0.06 &&
    (partials[2]?.mag ?? 0) < globalPeak * 0.06
  ) {
    score *= 0.15;
  }
  // Below treble (midi < 84), require at least 2 active partials so isolated single-bin noise spikes lose.
  if (midi < 84 && activePartials < 2) {
    score *= 0.25;
  }

  return { score, f1Mag, activePartials, partials };
}

/**
 * Iterative Harmonic Salience & Smooth-Envelope Spectral Subtraction.
 * Extracts up to `maxPolyphony` simultaneous piano notes without counting
 * harmonics of already-detected notes as separate played keys.
 */
export function detectPolyphonicFrame(
  samples: Float32Array,
  sampleRate: number,
  options: PolyphonicDspOptions = {},
): PolyphonicFrameAnalysis {
  const minRms = options.minRms ?? 0.007;
  const a4Hz = options.a4Hz ?? 440;
  const minMidi = options.minMidi ?? DEFAULT_MIN_MIDI;
  const maxMidi = options.maxMidi ?? DEFAULT_MAX_MIDI;
  const maxPolyphony = options.maxPolyphony ?? DEFAULT_MAX_POLYPHONY;
  const minSalienceRatio = options.minSalienceRatio ?? 0.27;
  const fftSize = options.fftSize ?? 16384;

  const n = samples.length;
  if (n < 64) {
    return { notes: [], rms: 0, peak: 0, uncertain: false };
  }

  let mean = 0;
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const v = samples[i];
    mean += v;
    const av = Math.abs(v);
    if (av > peak) peak = av;
  }
  mean /= n;

  const buf = new Float32Array(n);
  let sq = 0;
  for (let i = 0; i < n; i++) {
    const d = samples[i] - mean;
    buf[i] = d;
    sq += d * d;
  }
  const rms = Math.sqrt(sq / n);
  if (rms < minRms) {
    return { notes: [], rms, peak, uncertain: false };
  }

  const origSpec = computeMagnitudeSpectrum(buf, fftSize);
  const resSpec = new Float32Array(origSpec);
  const actualFftSize = origSpec.length * 2;
  const binHz = sampleRate / actualFftSize;
  const nyquist = sampleRate * 0.48;
  const hannLobeRadius = Math.max(3, Math.ceil(1.5 * (actualFftSize / n)));

  let globalPeak = 0;
  let totalOrigEnergy = 0;
  for (let i = 1; i < origSpec.length; i++) {
    const m = origSpec[i];
    if (m > globalPeak) globalPeak = m;
    totalOrigEnergy += m * m;
  }
  if (globalPeak <= 1e-9) {
    return { notes: [], rms, peak, uncertain: true };
  }

  const picked: { midi: number; score: number; f1Mag: number }[] = [];
  const pickedSet = new Set<number>();
  let firstScore = 0;

  for (let iter = 0; iter < maxPolyphony; iter++) {
    let bestMidi = -1;
    let bestScore = 0;
    let bestF1 = 0;
    let bestPartials: { bin: number; mag: number; k: number }[] = [];

    for (let midi = minMidi; midi <= maxMidi; midi++) {
      if (pickedSet.has(midi)) continue;
      // Suppress immediate semitone shoulder ghosts (+/- 1 semitone) of much louder picked notes unless strong
      const sal = noteSalience(
        resSpec,
        binHz,
        nyquist,
        midi,
        a4Hz,
        globalPeak,
      );
      if (sal.score > bestScore) {
        bestScore = sal.score;
        bestMidi = midi;
        bestF1 = sal.f1Mag;
        bestPartials = sal.partials;
      }
    }

    if (bestMidi < 0 || bestScore <= 0) break;

    if (iter === 0) {
      firstScore = bestScore;
      // Sub-octave guard for weak-fundamental bass notes (e.g. C2/A1 picked one octave high)
      const subMidi = bestMidi - 12;
      if (subMidi >= minMidi) {
        const subSal = noteSalience(
          resSpec,
          binHz,
          nyquist,
          subMidi,
          a4Hz,
          globalPeak,
        );
        const subF0 = midiToFrequency(subMidi, a4Hz);
        const p1 = bandPeak(origSpec, binHz, subF0).mag;
        const p3 = bandPeak(origSpec, binHz, subF0 * 3).mag;
        const p5 = bandPeak(origSpec, binHz, subF0 * 5).mag;
        const oddSupport = p1 + p3 + p5;
        if (
          subSal.score >= bestScore * 0.72 &&
          p1 >= globalPeak * 0.025 &&
          oddSupport > globalPeak * 0.25 &&
          p3 > globalPeak * 0.08
        ) {
          bestMidi = subMidi;
          bestScore = subSal.score;
          bestF1 = subSal.f1Mag;
          bestPartials = subSal.partials;
          firstScore = Math.max(firstScore, subSal.score);
        }
      }
    } else {
      if (bestScore < firstScore * minSalienceRatio) break;

      // Guard against counting harmonics (+12, +19, +24) or sub-harmonics (-12, -19, -24) as played notes
      const harmonicRelation = picked.some((p) => {
        const diff = bestMidi - p.midi;
        return diff === 12 || diff === 19 || diff === 24;
      });
      if (harmonicRelation) {
        const f0 = midiToFrequency(bestMidi, a4Hz);
        const resK2 = bandPeak(resSpec, binHz, f0 * 2).mag;
        if (bestF1 < globalPeak * 0.14 && resK2 < globalPeak * 0.08) {
          pickedSet.add(bestMidi);
          continue;
        }
      }
      // Reject phantom sub-harmonics below an already-picked note when their own fundamental is weak
      const subHarmonicPhantom = picked.some((p) => {
        const diff = p.midi - bestMidi;
        return (diff === 12 || diff === 19 || diff === 24) && bestF1 < globalPeak * 0.12;
      });
      if (subHarmonicPhantom) {
        pickedSet.add(bestMidi);
        continue;
      }
      // Reject neighbor ghosts caused by the Hann main lobe of a louder picked note
      const semitoneLeak = picked.some((p) => {
        const dist = Math.abs(bestMidi - p.midi);
        const maxWidth = Math.min(bestMidi, p.midi) < 36 ? 3 : 1;
        return dist > 0 && dist <= maxWidth && bestF1 < p.f1Mag * 0.6;
      });
      if (semitoneLeak) {
        pickedSet.add(bestMidi);
        continue;
      }
      // Reject low-energy residual candidates with negligible fundamental
      if (bestMidi >= 45 && bestF1 < globalPeak * 0.08) {
        break;
      }
      if (bestMidi < 45 && bestF1 < globalPeak * 0.025) {
        const f0 = midiToFrequency(bestMidi, a4Hz);
        if (
          bandPeak(resSpec, binHz, f0 * 2).mag < globalPeak * 0.1 &&
          bandPeak(resSpec, binHz, f0 * 3).mag < globalPeak * 0.1
        ) {
          break;
        }
      }
    }

    picked.push({ midi: bestMidi, score: bestScore, f1Mag: bestF1 });
    pickedSet.add(bestMidi);

    // Smooth-envelope spectral subtraction:
    // Cap subtraction on partials k >= 2 so genuinely doubled octaves/fifths preserve excess residual energy.
    const f1 = bestPartials[0]?.mag ?? bestF1;
    const f3 = bestPartials[2]?.mag ?? 0;
    const baseEnv = Math.max(f1, f3 * 0.9);
    const maxK2Ratio = bestMidi < 48 ? 1.25 : 0.95;

    for (const part of bestPartials) {
      let subtractTarget = part.mag;
      if (part.k === 2) {
        subtractTarget = Math.min(part.mag, baseEnv * maxK2Ratio);
      } else if (part.k >= 3) {
        subtractTarget = Math.min(part.mag, (baseEnv * 1.1) / Math.sqrt(part.k - 1));
      }

      const subtractPeak = Math.min(resSpec[part.bin], subtractTarget * 0.96);
      if (subtractPeak <= 0) continue;
      const ratio = subtractPeak / (resSpec[part.bin] || 1);
      const kernelRadius = Math.max(
        hannLobeRadius,
        Math.round(part.bin * 0.022),
      );
      for (let db = -kernelRadius; db <= kernelRadius; db++) {
        const idx = part.bin + db;
        if (idx <= 0 || idx >= resSpec.length) continue;
        const win = 0.5 * (1 + Math.cos((Math.PI * db) / (kernelRadius + 1)));
        resSpec[idx] = Math.max(0, resSpec[idx] * (1 - ratio * win));
      }
    }

    // Stop if remaining spectral energy is mostly exhausted (squared-magnitude 1.5% ~ 12% amplitude)
    let resEnergy = 0;
    for (let i = 1; i < resSpec.length; i++) {
      resEnergy += resSpec[i] * resSpec[i];
    }
    if (resEnergy < totalOrigEnergy * 0.015) break;
  }

  const notes: DetectedPitch[] = picked
    .map((p) => ({
      midi: p.midi,
      frequencyHz: midiToFrequency(p.midi, a4Hz),
      cents: 0,
      confidence: Math.max(
        0.1,
        Math.min(0.99, firstScore > 0 ? (0.55 + 0.42 * (p.score / firstScore)) : 0.5),
      ),
      onsetLikely: false,
    }))
    .sort((a, b) => a.midi - b.midi);

  return {
    notes,
    rms,
    peak,
    uncertain: notes.length === 0 || (notes[0]?.confidence ?? 0) < 0.65,
  };
}

export interface PolyphonicTrackerResult {
  onsets: DetectedPitch[];
  active: DetectedPitch[];
  released: number[];
}

export interface PolyphonicTrackerOptions {
  minStableFrames?: number;
  minReleaseFrames?: number;
  minReleaseMs?: number;
  reAttackCooldownMs?: number;
  reAttackDipRatio?: number;
  reAttackSurgeRatio?: number;
  releaseRmsRatio?: number;
  bypassGlobalRmsConfidence?: number;
}

interface TrackedPitchState {
  stableFrames: number;
  missingFrames: number;
  firstMissingMs: number | null;
  active: boolean;
  attackId: number;
  lastTriggerMs: number;
  attackRms: number;
  minRmsSinceOnset: number;
  latest: DetectedPitch;
}

/**
 * Multi-note stability and onset/release gate for polyphonic frame outputs.
 * Prevents single-frame transient false triggers and tracks re-attacks over ringing tails
 * with a monotonic physical `attackId` so each physical attack is uniquely identified.
 */
export class PolyphonicNoteTracker {
  private states = new Map<number, TrackedPitchState>();
  private lastNewActivationMs = -Infinity;
  private nextAttackId = 1;

  reset(): void {
    this.states.clear();
    this.lastNewActivationMs = -Infinity;
  }

  feed(
    detected: DetectedPitch[],
    rms: number,
    timeMs: number,
    thresholdRms = 0.007,
    options: PolyphonicTrackerOptions = {},
  ): PolyphonicTrackerResult {
    const minStableFrames = Math.max(1, options.minStableFrames ?? 2);
    const minReleaseFrames = Math.max(1, options.minReleaseFrames ?? 3);
    const minReleaseMs = Math.max(0, options.minReleaseMs ?? 55);
    const reAttackCooldownMs = Math.max(60, options.reAttackCooldownMs ?? 240);
    const reAttackDipRatio = options.reAttackDipRatio ?? 0.72;
    const reAttackSurgeRatio = options.reAttackSurgeRatio ?? 1.5;
    const releaseRmsRatio = options.releaseRmsRatio ?? 0.65;
    const bypassConf = options.bypassGlobalRmsConfidence;

    const releaseFloor = thresholdRms * releaseRmsRatio;
    const present = new Map<number, DetectedPitch>();
    for (const d of detected) {
      if (
        rms >= releaseFloor ||
        (bypassConf !== undefined && d.confidence >= bypassConf && rms >= 0.0005)
      ) {
        present.set(d.midi, d);
      }
    }

    const onsets: DetectedPitch[] = [];
    const active: DetectedPitch[] = [];
    const released: number[] = [];

    // First identify whether any brand-new pitch is activating on this frame
    let hasNewActivation = false;
    for (const [midi] of present.entries()) {
      const prev = this.states.get(midi);
      if (
        (!prev && minStableFrames <= 1) ||
        (prev && !prev.active && prev.stableFrames + 1 >= minStableFrames)
      ) {
        hasNewActivation = true;
        break;
      }
    }
    if (hasNewActivation) {
      this.lastNewActivationMs = timeMs;
    }
    const suppressGlobalReattack =
      hasNewActivation || timeMs - this.lastNewActivationMs <= 140;

    // Update detected notes
    for (const [midi, pitch] of present.entries()) {
      let prev = this.states.get(midi);
      if (!prev) {
        prev = {
          stableFrames: 1,
          missingFrames: 0,
          firstMissingMs: null,
          active: false,
          attackId: 0,
          lastTriggerMs: 0,
          attackRms: rms,
          minRmsSinceOnset: rms,
          latest: pitch,
        };
        this.states.set(midi, prev);
        if (minStableFrames > 1) {
          continue;
        }
      } else {
        prev.missingFrames = 0;
        prev.firstMissingMs = null;
        prev.stableFrames += 1;
        prev.latest = pitch;
      }

      if (!prev.active) {
        if (prev.stableFrames >= minStableFrames) {
          const attackId = this.nextAttackId++;
          prev.active = true;
          prev.attackId = attackId;
          prev.lastTriggerMs = timeMs;
          prev.attackRms = rms;
          prev.minRmsSinceOnset = rms;
          const onsetNote: DetectedPitch = {
            ...pitch,
            onsetLikely: true,
            onsetMs: prev.lastTriggerMs,
            attackId,
          };
          prev.latest = onsetNote;
          onsets.push(onsetNote);
          active.push(onsetNote);
        }
      } else {
        const elapsed = timeMs - prev.lastTriggerMs;
        if (elapsed < 180) {
          prev.attackRms = Math.max(prev.attackRms, rms);
          prev.minRmsSinceOnset = prev.attackRms;
        } else {
          prev.minRmsSinceOnset = Math.min(prev.minRmsSinceOnset, rms);
        }

        // Only detect a re-attack when no new note joined the texture (avoids overwriting
        // earlier onsetMs values during slow arpeggios where global RMS jumps on a new key).
        const reAttack =
          !suppressGlobalReattack &&
          elapsed > reAttackCooldownMs &&
          prev.minRmsSinceOnset < prev.attackRms * reAttackDipRatio &&
          rms > prev.minRmsSinceOnset * reAttackSurgeRatio;
        if (reAttack) {
          const attackId = this.nextAttackId++;
          prev.attackId = attackId;
          prev.lastTriggerMs = timeMs;
          prev.attackRms = rms;
          prev.minRmsSinceOnset = rms;
          const onsetNote: DetectedPitch = {
            ...pitch,
            onsetLikely: true,
            onsetMs: prev.lastTriggerMs,
            attackId,
          };
          prev.latest = onsetNote;
          onsets.push(onsetNote);
          active.push(onsetNote);
        } else {
          const heldNote: DetectedPitch = {
            ...pitch,
            onsetLikely: false,
            onsetMs: prev.lastTriggerMs,
            attackId: prev.attackId,
          };
          prev.latest = heldNote;
          active.push(heldNote);
        }
      }
    }

    // Age out missing notes (require both consecutive frames and minimum elapsed absence)
    for (const [midi, state] of Array.from(this.states.entries())) {
      if (present.has(midi)) continue;
      if (state.firstMissingMs === null) {
        state.firstMissingMs = timeMs;
      }
      state.missingFrames += 1;
      state.stableFrames = 0;
      if (state.active) {
        const missingElapsed = timeMs - state.firstMissingMs;
        if (
          state.missingFrames >= minReleaseFrames &&
          missingElapsed >= minReleaseMs
        ) {
          released.push(midi);
          this.states.delete(midi);
        } else {
          active.push({
            ...state.latest,
            onsetLikely: false,
            onsetMs: state.lastTriggerMs,
            attackId: state.attackId,
          });
        }
      } else if (state.missingFrames >= 2) {
        this.states.delete(midi);
      }
    }

    active.sort((a, b) => a.midi - b.midi);
    onsets.sort((a, b) => a.midi - b.midi);
    released.sort((a, b) => a - b);
    return { onsets, active, released };
  }
}
