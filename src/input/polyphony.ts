import {
  estimatePitch,
  frequencyToMidi,
  type PitchAlgorithm,
} from "./pitch";
import { detectPolyphonicFrame } from "./polyphonicDsp";

export type DetectionMode = "monophonic" | "polyphonic";
export type PolyphonicEngineKind =
  | "pitchplease-piano"
  | "dsp-harmonic-salience";

export interface DetectedPitch {
  midi: number;
  frequencyHz: number;
  cents: number;
  confidence: number;
  onsetLikely: boolean;
  onsetMs?: number;
  attackId?: number;
  energy?: number;
  tentative?: boolean;
  retained?: boolean;
}

export interface NoteDetectionFrame {
  mode: DetectionMode;
  experimental: boolean;
  verified: boolean;
  notes: DetectedPitch[];
  rms: number;
  peak: number;
  spectralFlux?: number;
  uncertain: boolean;
}

export interface DetectorAnalyzeOptions {
  a4Hz?: number;
  minRms?: number;
  minMidi?: number;
  maxMidi?: number;
  algorithm?: PitchAlgorithm;
  confidenceThreshold?: number;
  maxPolyphony?: number;
}

export interface PitchDetector {
  readonly id: string;
  readonly mode: DetectionMode;
  readonly experimental: boolean;
  analyze(
    samples: Float32Array,
    sampleRate: number,
    options?: DetectorAnalyzeOptions,
  ): NoteDetectionFrame;
  reset(): void;
}

/**
 * Default production monophonic detector wrapping FFT-accelerated YIN + harmonic disambiguation.
 */
export class MonophonicPitchDetector implements PitchDetector {
  readonly id = "monophonic-yin-harmonic";
  readonly mode: DetectionMode = "monophonic";
  readonly experimental = false;
  private prevSpectrum: Float32Array | undefined;

  analyze(
    samples: Float32Array,
    sampleRate: number,
    options: DetectorAnalyzeOptions = {},
  ): NoteDetectionFrame {
    let rms = 0;
    let peak = 0;
    for (let i = 0; i < samples.length; i++) {
      const v = samples[i];
      rms += v * v;
      const av = Math.abs(v);
      if (av > peak) peak = av;
    }
    rms = Math.sqrt(rms / (samples.length || 1));

    let nextSpectrum: Float32Array | undefined;
    const est = estimatePitch(samples, sampleRate, {
      algorithm: options.algorithm ?? "yin-harmonic",
      minRms: options.minRms ?? 0.007,
      confidenceThreshold: options.confidenceThreshold ?? 0.68,
      prevSpectrum: this.prevSpectrum,
      onSpectrum: (spec) => {
        nextSpectrum = spec;
      },
    });
    if (nextSpectrum) this.prevSpectrum = nextSpectrum;

    if (!est) {
      return {
        mode: this.mode,
        experimental: false,
        verified: false,
        notes: [],
        rms,
        peak,
        uncertain: rms >= (options.minRms ?? 0.007),
      };
    }

    const a4Hz = options.a4Hz ?? 440;
    const { midi, cents } = frequencyToMidi(est.f, a4Hz);
    const inPianoRange = midi >= 21 && midi <= 108 && Math.abs(cents) <= 45;

    return {
      mode: this.mode,
      experimental: false,
      verified: false,
      notes: inPianoRange
        ? [
            {
              midi,
              frequencyHz: est.f,
              cents,
              confidence: est.confidence,
              onsetLikely: (est.spectralFlux ?? 0) > 0.35,
            },
          ]
        : [],
      rms: est.rms,
      peak: est.peak,
      spectralFlux: est.spectralFlux,
      uncertain: !inPianoRange || est.confidence < 0.7,
    };
  }

  reset(): void {
    this.prevSpectrum = undefined;
  }
}

/**
 * Experimental zero-dependency polyphonic DSP detector using iterative harmonic salience
 * and smooth-envelope spectral subtraction. Opt-in only; never claims verified recognition.
 */
export class ExperimentalPolyphonicDetector implements PitchDetector {
  readonly id = "experimental-polyphonic-harmonic-salience";
  readonly mode: DetectionMode = "polyphonic";
  readonly experimental = true;

  analyze(
    samples: Float32Array,
    sampleRate: number,
    options: DetectorAnalyzeOptions = {},
  ): NoteDetectionFrame {
    const res = detectPolyphonicFrame(samples, sampleRate, {
      a4Hz: options.a4Hz,
      minRms: options.minRms,
      minMidi: options.minMidi,
      maxMidi: options.maxMidi,
      maxPolyphony: options.maxPolyphony,
    });

    return {
      mode: this.mode,
      experimental: true,
      verified: false,
      notes: res.notes,
      rms: res.rms,
      peak: res.peak,
      uncertain: res.uncertain,
    };
  }

  reset(): void {
    /* frame-level spectral extractor; temporal tracking lives in PolyphonicNoteTracker */
  }
}

export type DetectorKind = "monophonic" | "experimental-polyphonic";

export function createPitchDetector(
  kind: DetectorKind = "monophonic",
): PitchDetector {
  if (kind === "experimental-polyphonic") {
    return new ExperimentalPolyphonicDetector();
  }
  return new MonophonicPitchDetector();
}
