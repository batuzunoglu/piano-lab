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

function isCenteredSpectralPeak(
  spec: Float32Array,
  binHz: number,
  targetHz: number,
  lobeRadiusBins: number,
): boolean {
  const { mag, bin } = bandPeak(spec, binHz, targetHz);
  if (mag <= 0) return false;
  const centerBin = targetHz / binHz;
  // If the max magnitude inside the search band is pinned to the edge and still rising outward,
  // it lies on the monotonic shoulder of a stronger neighboring partial rather than its own peak.
  const edgeSpread = Math.max(1, Math.ceil(centerBin * 0.022));
  const loEdge = Math.max(1, Math.floor(centerBin - edgeSpread));
  const hiEdge = Math.min(spec.length - 1, Math.ceil(centerBin + edgeSpread));
  if (
    (bin === loEdge && bin > 1 && spec[bin - 1] > mag) ||
    (bin === hiEdge && bin + 1 < spec.length && spec[bin + 1] > mag)
  ) {
    return false;
  }
  const r = Math.max(2, Math.min(lobeRadiusBins, bin - 1, spec.length - 1 - bin));
  const leftMin = Math.min(
    spec[Math.max(0, bin - r)],
    spec[Math.max(0, bin - Math.max(1, Math.floor(r * 0.6)))],
  );
  const rightMin = Math.min(
    spec[Math.min(spec.length - 1, bin + r)],
    spec[Math.min(spec.length - 1, bin + Math.max(1, Math.floor(r * 0.6)))],
  );
  return mag > leftMin * 1.12 && mag > rightMin * 1.12;
}

/**
 * Lightweight Goertzel partial energy probe for non-DSP detectors (e.g. PitchPlease)
 * so per-pitch reattack detection uses partial-band energy rather than global RMS alone.
 */
export function computePitchBandEnergy(
  samples: Float32Array,
  sampleRate: number,
  midi: number,
  a4Hz = 440,
): number {
  const n = Math.min(samples.length, 2048);
  if (n < 64) return 0;
  const start = samples.length - n;
  const f0 = midiToFrequency(midi, a4Hz);
  let energySq = 0;
  for (const mult of [1, 2]) {
    const freq = f0 * mult;
    if (freq >= sampleRate * 0.45) continue;
    const omega = (2 * Math.PI * freq) / sampleRate;
    const coeff = 2 * Math.cos(omega);
    let q1 = 0;
    let q2 = 0;
    for (let i = 0; i < n; i++) {
      const q0 = coeff * q1 - q2 + samples[start + i];
      q2 = q1;
      q1 = q0;
    }
    const power = Math.max(0, q1 * q1 + q2 * q2 - q1 * q2 * coeff);
    const amp = (2 * Math.sqrt(power)) / n;
    const weight = mult === 1 ? 1 : 0.6;
    energySq += (amp * weight) ** 2;
  }
  return Math.sqrt(energySq);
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
  let k1EdgeRising = false;
  let k2EdgeRising = false;
  const partials: { bin: number; mag: number; k: number }[] = [];

  for (let k = 1; k <= NUM_HARMONICS; k++) {
    const fk = k * f0 * Math.sqrt(1 + B * k * k);
    if (fk >= nyquist) break;
    const { mag, bin } = bandPeak(spec, binHz, fk);
    if (k === 1) f1Mag = mag;
    const weight = 1 / k ** 0.72;
    const edgeRising =
      (bin > 1 && spec[bin - 1] > mag) ||
      (bin + 1 < spec.length && spec[bin + 1] > mag);
    if (k === 1) k1EdgeRising = edgeRising;
    if (k === 2) k2EdgeRising = edgeRising;
    const localBonus = edgeRising
      ? 0.25
      : isLocalSpectralPeak(spec, bin, 2)
        ? 1.0
        : 0.45;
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
  } else if (k1EdgeRising && k2EdgeRising) {
    // Both k=1 and k=2 lie on monotonic slopes of stronger neighbors (skirt sub-harmonic ghost)
    score *= 0.2;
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

  const picked: {
    midi: number;
    score: number;
    f1Mag: number;
    partials: { bin: number; mag: number; k: number }[];
  }[] = [];
  const pickedSet = new Set<number>();
  let firstScore = 0;
  const hannHalfWidthHz = (2 * sampleRate) / n;
  const peakRadius = Math.max(2, Math.ceil((1.5 * actualFftSize) / n));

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
        const doubleSubMidi = subMidi - 12;
        const doubleSubStronger =
          doubleSubMidi >= minMidi &&
          noteSalience(resSpec, binHz, nyquist, doubleSubMidi, a4Hz, globalPeak)
            .score > subSal.score;
        const subF0 = midiToFrequency(subMidi, a4Hz);
        const p1 = bandPeak(origSpec, binHz, subF0).mag;
        const p3 = bandPeak(origSpec, binHz, subF0 * 3).mag;
        const p5 = bandPeak(origSpec, binHz, subF0 * 5).mag;
        const oddSupport = p1 + p3 + p5;
        if (
          !doubleSubStronger &&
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

      const f0 = midiToFrequency(bestMidi, a4Hz);
      const B = inharmonicityCoeff(bestMidi);
      const f2 = 2 * f0 * Math.sqrt(1 + B * 4);
      const f3 = 3 * f0 * Math.sqrt(1 + B * 9);
      const hasCenteredK1 = isCenteredSpectralPeak(origSpec, binHz, f0, peakRadius);
      const hasCenteredK2 =
        f2 < nyquist && isCenteredSpectralPeak(origSpec, binHz, f2, peakRadius);
      const hasCenteredK3 =
        f3 < nyquist && isCenteredSpectralPeak(origSpec, binHz, f3, peakRadius);

      // Suppress main-lobe spectral-skirt ghosts sitting inside the Hann main lobe of an already-picked note
      const nearMainLobe = picked.some((p) => {
        const pF0 = midiToFrequency(p.midi, a4Hz);
        const hzDist = Math.abs(f0 - pF0);
        if (hzDist > hannHalfWidthHz * 1.15) return false;
        // A genuine close interval (e.g. C3+D3 or A#2+C3) resolves centered k=2 (2*f0 spacing is doubled),
        // whereas a pure single-note Hann skirt lacks independent centered peaks.
        return !(hasCenteredK2 && (hasCenteredK1 || hasCenteredK3));
      });
      if (nearMainLobe) {
        pickedSet.add(bestMidi);
        continue;
      }

      // Guard against counting harmonics (+12, +19, +24) or sub-harmonics (-12, -19, -24) as played notes
      const harmonicRelation = picked.some((p) => {
        const diff = bestMidi - p.midi;
        return diff === 12 || diff === 19 || diff === 24;
      });
      if (harmonicRelation) {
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
        const maxWidth = Math.min(bestMidi, p.midi) < 36 ? 3 : 2;
        return (
          dist > 0 &&
          dist <= maxWidth &&
          bestF1 < p.f1Mag * 0.65 &&
          !(hasCenteredK1 && hasCenteredK2)
        );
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
        if (
          bandPeak(resSpec, binHz, f0 * 2).mag < globalPeak * 0.1 &&
          bandPeak(resSpec, binHz, f0 * 3).mag < globalPeak * 0.1
        ) {
          break;
        }
      }
    }

    picked.push({
      midi: bestMidi,
      score: bestScore,
      f1Mag: bestF1,
      partials: bestPartials,
    });
    pickedSet.add(bestMidi);

    // Smooth-envelope spectral subtraction:
    // Cap subtraction on partials k >= 2 so genuinely doubled octaves/fifths preserve excess residual energy.
    const f1 = bestPartials[0]?.mag ?? bestF1;
    const f3 = bestPartials[2]?.mag ?? 0;
    const baseEnv = Math.max(f1, f3 * 0.9);
    const maxK2Ratio = bestMidi < 48 && f3 > f1 * 0.55 ? 1.25 : 0.95;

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
        Math.ceil((1.9 * actualFftSize) / n),
        hannLobeRadius,
        Math.round(part.bin * 0.024),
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
    .map((p) => {
      const p1 = p.partials[0]?.mag ?? p.f1Mag;
      const p2 = p.partials[1]?.mag ?? 0;
      const p3 = p.partials[2]?.mag ?? 0;
      const partialEnergy =
        Math.sqrt(p1 * p1 + (0.6 * p2) ** 2 + (0.35 * p3) ** 2) / n;
      return {
        midi: p.midi,
        frequencyHz: midiToFrequency(p.midi, a4Hz),
        cents: 0,
        confidence: Math.max(
          0.1,
          Math.min(0.99, firstScore > 0 ? 0.55 + 0.42 * (p.score / firstScore) : 0.5),
        ),
        onsetLikely: false,
        energy: partialEnergy,
      };
    })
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
  attackEnergy: number;
  minEnergySinceOnset: number;
  preGapLevel: number;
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

    const hasPerPitchEnergy = [...present.values()].some(
      (d) => typeof d.energy === "number" && d.energy > 0,
    );
    const activeCount = [...this.states.values()].filter((s) => s.active).length;

    // Update detected notes
    for (const [midi, pitch] of present.entries()) {
      const pitchEnergy =
        typeof pitch.energy === "number" && pitch.energy > 0
          ? pitch.energy
          : null;
      const trackLevel = pitchEnergy ?? rms;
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
          attackEnergy: pitchEnergy ?? 0,
          minEnergySinceOnset: pitchEnergy ?? 0,
          preGapLevel: trackLevel,
          latest: { ...pitch, retained: false },
        };
        this.states.set(midi, prev);
        if (minStableFrames > 1) {
          continue;
        }
      } else {
        const gapFrames = prev.missingFrames;
        const gapElapsedMs =
          prev.firstMissingMs !== null ? timeMs - prev.firstMissingMs : 0;
        const returnedWithGapSurge =
          prev.active &&
          gapFrames >= 2 &&
          gapElapsedMs >= minReleaseMs &&
          prev.preGapLevel > 0 &&
          trackLevel >= prev.preGapLevel * 1.15;

        prev.missingFrames = 0;
        prev.firstMissingMs = null;
        if (returnedWithGapSurge) {
          // A real key release (>= minReleaseMs) followed by a louder restrike begins a fresh attack
          prev.active = false;
          prev.stableFrames = 1;
          prev.attackId = 0;
          prev.attackRms = rms;
          prev.minRmsSinceOnset = rms;
          prev.attackEnergy = pitchEnergy ?? 0;
          prev.minEnergySinceOnset = pitchEnergy ?? 0;
        } else {
          prev.stableFrames += 1;
        }
        prev.latest = { ...pitch, retained: false };
      }

      if (!prev.active) {
        if (prev.stableFrames >= minStableFrames) {
          const attackId = this.nextAttackId++;
          prev.active = true;
          prev.attackId = attackId;
          prev.lastTriggerMs = timeMs;
          prev.attackRms = rms;
          prev.minRmsSinceOnset = rms;
          prev.attackEnergy = pitchEnergy ?? 0;
          prev.minEnergySinceOnset = pitchEnergy ?? 0;
          prev.preGapLevel = trackLevel;
          const onsetNote: DetectedPitch = {
            ...pitch,
            onsetLikely: true,
            onsetMs: prev.lastTriggerMs,
            attackId,
            retained: false,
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
          if (pitchEnergy !== null) {
            prev.attackEnergy = Math.max(prev.attackEnergy, pitchEnergy);
            prev.minEnergySinceOnset = prev.attackEnergy;
          }
        } else {
          prev.minRmsSinceOnset = Math.min(prev.minRmsSinceOnset, rms);
          if (pitchEnergy !== null && prev.attackEnergy > 0) {
            prev.minEnergySinceOnset =
              prev.minEnergySinceOnset > 0
                ? Math.min(prev.minEnergySinceOnset, pitchEnergy)
                : pitchEnergy;
          }
        }
        prev.preGapLevel = trackLevel;

        let reAttack = false;
        if (pitchEnergy !== null && prev.attackEnergy > 0) {
          // Per-pitch spectral energy envelope detects single-key restrikes cleanly while sustained companion notes stay untouched.
          // Guard against decaying-tail beating and new companion-note onset bleed creating spurious attackIds.
          const minAttackRecovery = suppressGlobalReattack
            ? prev.attackEnergy * 0.65
            : prev.attackEnergy * 0.42;
          const requiredSurgeRatio = suppressGlobalReattack
            ? Math.max(reAttackSurgeRatio, 1.8)
            : reAttackSurgeRatio;
          reAttack =
            elapsed > reAttackCooldownMs &&
            prev.minEnergySinceOnset > 0 &&
            prev.minEnergySinceOnset < prev.attackEnergy * reAttackDipRatio &&
            pitchEnergy > prev.minEnergySinceOnset * requiredSurgeRatio &&
            pitchEnergy >= minAttackRecovery;
        } else if (!hasPerPitchEnergy && !suppressGlobalReattack) {
          // Legacy fallback when no per-pitch energy is supplied:
          // solo pitches use dip+surge; multi-note textures also require exceeding prior attack RMS
          const soloOrStrongRestrike =
            activeCount <= 1 ||
            (present.size === activeCount && rms >= prev.attackRms * 1.05);
          reAttack =
            soloOrStrongRestrike &&
            elapsed > reAttackCooldownMs &&
            prev.minRmsSinceOnset < prev.attackRms * reAttackDipRatio &&
            rms > prev.minRmsSinceOnset * reAttackSurgeRatio;
        }

        if (reAttack) {
          const attackId = this.nextAttackId++;
          prev.attackId = attackId;
          prev.lastTriggerMs = timeMs;
          prev.attackRms = rms;
          prev.minRmsSinceOnset = rms;
          prev.attackEnergy = pitchEnergy ?? 0;
          prev.minEnergySinceOnset = pitchEnergy ?? 0;
          const onsetNote: DetectedPitch = {
            ...pitch,
            onsetLikely: true,
            onsetMs: prev.lastTriggerMs,
            attackId,
            retained: false,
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
            retained: false,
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
            retained: true,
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
