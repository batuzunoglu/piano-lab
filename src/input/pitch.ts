export type PitchAlgorithm = "yin-legacy" | "mpm" | "yin-harmonic";

export interface PitchEstimate {
  f: number;
  rms: number;
  peak: number;
  confidence: number;
  spectralFlux?: number;
  algorithm: PitchAlgorithm;
}

export interface PitchOptions {
  algorithm?: PitchAlgorithm;
  minRms?: number;
  minHz?: number;
  maxHz?: number;
  confidenceThreshold?: number;
  prevSpectrum?: Float32Array;
  onSpectrum?: (spectrum: Float32Array) => void;
}

export interface MidiMatch {
  midi: number;
  cents: number;
}

export function midiToFrequency(midi: number, a4Hz = 440): number {
  return a4Hz * 2 ** ((midi - 69) / 12);
}

export function frequencyToMidi(f: number, a4Hz = 440): MidiMatch {
  const exact = 69 + 12 * Math.log2(f / a4Hz);
  const midi = Math.round(exact);
  const cents = Math.round((exact - midi) * 100);
  return { midi, cents };
}

function nextPow2(n: number): number {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

/**
 * In-place iterative Cooley-Tukey radix-2 complex FFT.
 * `re` and `im` must have identical power-of-two length.
 */
function fftInPlace(
  re: Float64Array,
  im: Float64Array,
  inverse = false,
): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }
  const sign = inverse ? 1 : -1;
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const angle = (sign * 2 * Math.PI) / len;
    const wStepRe = Math.cos(angle);
    const wStepIm = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm;
        const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;
        const nextWRe = wRe * wStepRe - wIm * wStepIm;
        wIm = wRe * wStepIm + wIm * wStepRe;
        wRe = nextWRe;
      }
    }
  }
  if (inverse) {
    for (let i = 0; i < n; i++) {
      re[i] /= n;
      im[i] /= n;
    }
  }
}

function analyzeSignalStats(samples: Float32Array): {
  buf: Float32Array;
  rms: number;
  peak: number;
} {
  const n = samples.length;
  const buf = new Float32Array(n);
  let mean = 0;
  let rawPeak = 0;
  for (let i = 0; i < n; i++) {
    const v = samples[i];
    mean += v;
    const av = Math.abs(v);
    if (av > rawPeak) rawPeak = av;
  }
  mean /= n || 1;
  let sqSum = 0;
  for (let i = 0; i < n; i++) {
    const d = samples[i] - mean;
    buf[i] = d;
    sqSum += d * d;
  }
  return { buf, rms: Math.sqrt(sqSum / (n || 1)), peak: rawPeak };
}

function parabolicOffset(arr: Float32Array, idx: number): number {
  if (idx <= 0 || idx >= arr.length - 1) return 0;
  const a = arr[idx - 1];
  const b = arr[idx];
  const c = arr[idx + 1];
  const den = a - 2 * b + c;
  if (!Number.isFinite(den) || Math.abs(den) <= 1e-9) return 0;
  return Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / den));
}

/**
 * Computes exact fixed-window cross-correlation r[tau] = sum_{j=0}^{W-1} buf[j] * buf[j + tau]
 * and prefix energy array E_tau = sum_{j=0}^{W-1} buf[j + tau]^2 in O(M log M).
 */
function computeLagStats(
  buf: Float32Array,
  windowSize: number,
  maxLag: number,
): { cross: Float32Array; prefixSq: Float64Array } {
  const n = buf.length;
  const m = nextPow2(n + windowSize);
  const aRe = new Float64Array(m);
  const aIm = new Float64Array(m);
  const bRe = new Float64Array(m);
  const bIm = new Float64Array(m);

  for (let i = 0; i < windowSize; i++) aRe[i] = buf[i];
  for (let i = 0; i < n; i++) bRe[i] = buf[i];

  fftInPlace(aRe, aIm, false);
  fftInPlace(bRe, bIm, false);

  // conj(A) * B -> IFFT gives cross-correlation at positive lags
  const cRe = new Float64Array(m);
  const cIm = new Float64Array(m);
  for (let i = 0; i < m; i++) {
    cRe[i] = aRe[i] * bRe[i] + aIm[i] * bIm[i];
    cIm[i] = aRe[i] * bIm[i] - aIm[i] * bRe[i];
  }
  fftInPlace(cRe, cIm, true);

  const cross = new Float32Array(maxLag + 1);
  for (let lag = 0; lag <= maxLag; lag++) cross[lag] = cRe[lag];

  const prefixSq = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    prefixSq[i + 1] = prefixSq[i] + buf[i] * buf[i];
  }

  return { cross, prefixSq };
}

export function computeMagnitudeSpectrum(
  buf: Float32Array,
  minFftSize = 8192,
): Float32Array {
  const fftSize = Math.max(minFftSize, nextPow2(buf.length));
  const re = new Float64Array(fftSize);
  const im = new Float64Array(fftSize);
  const n = buf.length;
  // Hann window reduces spectral leakage across piano partials
  for (let i = 0; i < n; i++) {
    const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (n - 1 || 1)));
    re[i] = buf[i] * w;
  }
  fftInPlace(re, im, false);
  const half = fftSize >> 1;
  const mag = new Float32Array(half);
  for (let i = 0; i < half; i++) {
    mag[i] = Math.hypot(re[i], im[i]);
  }
  return mag;
}

function computeSpectralFlux(
  mag: Float32Array,
  prev?: Float32Array,
): number | undefined {
  if (!prev || prev.length !== mag.length) return undefined;
  let curNorm = 0;
  let prevNorm = 0;
  for (let i = 0; i < mag.length; i++) {
    curNorm += mag[i] * mag[i];
    prevNorm += prev[i] * prev[i];
  }
  const cScale = Math.sqrt(curNorm) || 1;
  const pScale = Math.sqrt(prevNorm) || 1;
  let flux = 0;
  for (let i = 0; i < mag.length; i++) {
    const diff = mag[i] / cScale - prev[i] / pScale;
    if (diff > 0) flux += diff;
  }
  return flux;
}

function peakNearHz(
  mag: Float32Array,
  sampleRate: number,
  targetHz: number,
  toleranceRatio = 0.04,
): number {
  const fftSize = mag.length * 2;
  const binHz = sampleRate / fftSize;
  const center = targetHz / binHz;
  const spread = Math.max(2, Math.ceil(center * toleranceRatio));
  const lo = Math.max(1, Math.floor(center - spread));
  const hi = Math.min(mag.length - 1, Math.ceil(center + spread));
  let best = 0;
  for (let i = lo; i <= hi; i++) {
    if (mag[i] > best) best = mag[i];
  }
  return best;
}

/**
 * Returns spectral peak around `targetHz` only if it is an actual local spectral peak
 * (not merely the monotonic skirt of a nearby stronger harmonic).
 */
function isolatedPeakNearHz(
  mag: Float32Array,
  sampleRate: number,
  targetHz: number,
  toleranceRatio = 0.05,
): number {
  const fftSize = mag.length * 2;
  const binHz = sampleRate / fftSize;
  const center = targetHz / binHz;
  const spread = Math.max(2, Math.ceil(center * toleranceRatio));
  const lo = Math.max(2, Math.floor(center - spread));
  const hi = Math.min(mag.length - 3, Math.ceil(center + spread));
  let best = 0;
  let bestIdx = -1;
  for (let i = lo; i <= hi; i++) {
    if (mag[i] > best) {
      best = mag[i];
      bestIdx = i;
    }
  }
  if (bestIdx < 0) return 0;
  // Require a genuine interior local maximum (greater than neighbors 2 bins away on both sides)
  const leftVal = mag[Math.max(0, bestIdx - 2)];
  const rightVal = mag[Math.min(mag.length - 1, bestIdx + 2)];
  if (best <= leftVal * 1.15 || best <= rightVal * 1.15) return 0;
  return best;
}

/**
 * Computes harmonic support for a candidate fundamental frequency.
 * `oddSupport` specifically measures fundamental + odd partials (1f, 3f, 5f)
 * relative to even partials (2f, 4f) to separate a missing-fundamental low note
 * from a true note one octave higher.
 */
function harmonicSupport(
  mag: Float32Array,
  sampleRate: number,
  f: number,
): { total: number; oddRatio: number; f1: number } {
  const nyquist = sampleRate * 0.48;
  const f1 = peakNearHz(mag, sampleRate, f, 0.045);
  const f2 = f * 2 < nyquist ? peakNearHz(mag, sampleRate, f * 2, 0.045) : 0;
  const f3 = f * 3 < nyquist ? peakNearHz(mag, sampleRate, f * 3, 0.05) : 0;
  const f4 = f * 4 < nyquist ? peakNearHz(mag, sampleRate, f * 4, 0.055) : 0;
  const f5 = f * 5 < nyquist ? peakNearHz(mag, sampleRate, f * 5, 0.06) : 0;
  const f6 = f * 6 < nyquist ? peakNearHz(mag, sampleRate, f * 6, 0.065) : 0;

  const total = f1 + 0.85 * f2 + 0.7 * f3 + 0.55 * f4 + 0.4 * f5 + 0.3 * f6;
  const oddEnergy = f1 + f3 + f5;
  const evenEnergy = f2 + f4 + f6;
  const oddRatio = oddEnergy / (evenEnergy + 1e-9);
  return { total, oddRatio, f1 };
}

/**
 * Legacy prototype YIN estimator (12 kHz downsampled, naive O(N^2) lags).
 * Retained for side-by-side benchmarking and regression checks.
 */
export function estimatePitchYinLegacy(
  samples: Float32Array,
  sampleRate: number,
  options: PitchOptions = {},
): PitchEstimate | null {
  const minRms = options.minRms ?? 0.007;
  const minHz = options.minHz ?? 26;
  const maxHz = options.maxHz ?? 2300;
  const stride = Math.max(1, Math.floor(sampleRate / 12000));
  const sr = sampleRate / stride;
  const n = Math.floor(samples.length / stride);
  if (n < 16) return null;

  const buf = new Float32Array(n);
  let mean = 0;
  let peak = 0;
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let j = 0; j < stride; j++) {
      const s = samples[i * stride + j];
      sum += s;
      const av = Math.abs(s);
      if (av > peak) peak = av;
    }
    buf[i] = sum / stride;
    mean += buf[i];
  }
  mean /= n;
  let rms = 0;
  for (let i = 0; i < n; i++) {
    buf[i] -= mean;
    rms += buf[i] * buf[i];
  }
  rms = Math.sqrt(rms / n);
  if (rms < minRms) return null;

  const maxLag = Math.min(Math.floor(sr / minHz), Math.floor(n / 2) - 1);
  const minLag = Math.max(2, Math.floor(sr / maxHz));
  if (minLag >= maxLag) return null;
  const size = n - maxLag;
  const cm = new Float32Array(maxLag + 1);
  cm[0] = 1;
  let sum = 0;
  for (let lag = 1; lag <= maxLag; lag++) {
    let diff = 0;
    for (let j = 0; j < size; j++) {
      const z = buf[j] - buf[j + lag];
      diff += z * z;
    }
    sum += diff;
    cm[lag] = sum ? (diff * lag) / sum : 1;
  }

  let lag = -1;
  for (let i = minLag; i < maxLag; i++) {
    if (cm[i] < 0.15) {
      while (i + 1 <= maxLag && cm[i + 1] < cm[i]) i++;
      lag = i;
      break;
    }
  }
  if (lag < 0) {
    let b = minLag;
    for (let i = minLag + 1; i <= maxLag; i++) if (cm[i] < cm[b]) b = i;
    if (cm[b] > 0.25) return null;
    lag = b;
  }

  const off = parabolicOffset(cm, lag);
  const f = sr / (lag + off);
  return {
    f,
    rms,
    peak,
    confidence: Math.max(0, Math.min(1, 1 - cm[lag])),
    algorithm: "yin-legacy",
  };
}

/**
 * McLeod Pitch Method (MPM) using FFT-accelerated Normalized Square Difference Function.
 */
export function estimatePitchMpm(
  samples: Float32Array,
  sampleRate: number,
  options: PitchOptions = {},
): PitchEstimate | null {
  const minRms = options.minRms ?? 0.007;
  const minHz = options.minHz ?? 26;
  const maxHz = options.maxHz ?? 4300;
  const confidenceThreshold = options.confidenceThreshold ?? 0.68;

  const { buf, rms, peak } = analyzeSignalStats(samples);
  if (rms < minRms || samples.length < 64) return null;

  const n = buf.length;
  const maxLag = Math.min(
    Math.floor(sampleRate / minHz),
    Math.floor(n * 0.58),
  );
  const minLag = Math.max(2, Math.floor(sampleRate / maxHz));
  const windowSize = n - maxLag;
  if (minLag >= maxLag || windowSize < 32) return null;

  const { cross, prefixSq } = computeLagStats(buf, windowSize, maxLag);
  const e0 = prefixSq[windowSize];
  const nsdf = new Float32Array(maxLag + 1);
  for (let lag = 0; lag <= maxLag; lag++) {
    const eTau = prefixSq[windowSize + lag] - prefixSq[lag];
    const den = e0 + eTau;
    nsdf[lag] = den > 1e-12 ? (2 * cross[lag]) / den : 0;
  }

  // Find key maxima in positive NSDF lobes
  const maxima: { lag: number; val: number }[] = [];
  let inPositive = false;
  let curMaxLag = -1;
  let curMaxVal = -Infinity;
  for (let lag = minLag; lag <= maxLag; lag++) {
    const v = nsdf[lag];
    if (v > 0) {
      if (!inPositive) {
        inPositive = true;
        curMaxLag = lag;
        curMaxVal = v;
      } else if (v > curMaxVal) {
        curMaxLag = lag;
        curMaxVal = v;
      }
    } else if (inPositive) {
      maxima.push({ lag: curMaxLag, val: curMaxVal });
      inPositive = false;
    }
  }
  if (inPositive && curMaxLag >= minLag) {
    maxima.push({ lag: curMaxLag, val: curMaxVal });
  }
  if (maxima.length === 0) return null;

  let nMax = -Infinity;
  for (const m of maxima) if (m.val > nMax) nMax = m.val;
  if (nMax < confidenceThreshold) return null;

  const cutoff = 0.85 * nMax;
  const chosen = maxima.find((m) => m.val >= cutoff) ?? maxima[0];
  const off = parabolicOffset(nsdf, chosen.lag);
  const f = sampleRate / (chosen.lag + off);

  return {
    f,
    rms,
    peak,
    confidence: Math.max(0, Math.min(1, chosen.val)),
    algorithm: "mpm",
  };
}

/**
 * Full-rate FFT-accelerated YIN with spectral harmonic disambiguation.
 * Reduces bass missing-fundamental octave-up errors and high-register quantization error.
 */
export function estimatePitchYinHarmonic(
  samples: Float32Array,
  sampleRate: number,
  options: PitchOptions = {},
): PitchEstimate | null {
  const minRms = options.minRms ?? 0.007;
  const minHz = options.minHz ?? 26;
  const maxHz = options.maxHz ?? 4300;
  const confidenceThreshold = options.confidenceThreshold ?? 0.68;

  const { buf, rms, peak } = analyzeSignalStats(samples);
  if (rms < minRms || samples.length < 64) return null;

  const n = buf.length;
  const maxLag = Math.min(
    Math.floor(sampleRate / minHz),
    Math.floor(n * 0.58),
  );
  const minLag = Math.max(2, Math.floor(sampleRate / maxHz));
  const windowSize = n - maxLag;
  if (minLag >= maxLag || windowSize < 32) return null;

  const { cross, prefixSq } = computeLagStats(buf, windowSize, maxLag);
  const e0 = prefixSq[windowSize];

  const cm = new Float32Array(maxLag + 1);
  cm[0] = 1;
  let runningSum = 0;
  for (let lag = 1; lag <= maxLag; lag++) {
    const eTau = prefixSq[windowSize + lag] - prefixSq[lag];
    const diff = Math.max(0, e0 + eTau - 2 * cross[lag]);
    runningSum += diff;
    cm[lag] = runningSum > 1e-12 ? (diff * lag) / runningSum : 1;
  }

  // Collect CMNDF local minima plus global minimum
  const maxAllowedCm = Math.max(0.28, 1 - confidenceThreshold + 0.04);
  const candidates: number[] = [];
  let globalBestLag = minLag;
  for (let lag = minLag; lag < maxLag; lag++) {
    if (cm[lag] < cm[globalBestLag]) globalBestLag = lag;
    if (
      lag > minLag &&
      cm[lag] <= cm[lag - 1] &&
      cm[lag] <= cm[lag + 1] &&
      cm[lag] < maxAllowedCm
    ) {
      candidates.push(lag);
    }
  }
  if (cm[maxLag] < cm[globalBestLag]) globalBestLag = maxLag;
  if (candidates.length === 0) {
    if (cm[globalBestLag] > maxAllowedCm) return null;
    candidates.push(globalBestLag);
  }

  const mag = computeMagnitudeSpectrum(buf);
  options.onSpectrum?.(mag);
  const spectralFlux = computeSpectralFlux(mag, options.prevSpectrum);

  // Pick initial YIN candidate: first local minimum below 0.15, else global minimum
  let chosenLag =
    candidates.find((lag) => cm[lag] < 0.15) ?? globalBestLag;

  // Check for missing/weak-fundamental octave-up or 12th-up errors:
  // If an integer multiple lag (~2x or ~3x) is also a periodic dip and exhibits
  // clear odd-harmonic spectral energy (f_sub, 3*f_sub, 5*f_sub), prefer the lower fundamental.
  const baseHz = sampleRate / (chosenLag + parabolicOffset(cm, chosenLag));
  const baseSupport = harmonicSupport(mag, sampleRate, baseHz);
  const maxMag = mag.reduce((m, v) => (v > m ? v : m), 1e-9);

  for (const mult of [2, 3]) {
    const targetLag = Math.round(chosenLag * mult);
    if (targetLag > maxLag) continue;
    const searchLo = Math.max(minLag, Math.floor(targetLag * 0.94));
    const searchHi = Math.min(maxLag, Math.ceil(targetLag * 1.06));
    let subLag = -1;
    let subCm = Infinity;
    for (let l = searchLo; l <= searchHi; l++) {
      if (cm[l] < subCm) {
        subCm = cm[l];
        subLag = l;
      }
    }
    if (subLag < 0 || subCm > Math.min(0.32, cm[chosenLag] + 0.18)) continue;

    const subHz = sampleRate / (subLag + parabolicOffset(cm, subLag));
    if (subHz < minHz) continue;
    const subSupport = harmonicSupport(mag, sampleRate, subHz);

    // For mult=2 (octave down): require odd partials (f/2, 3f/2) to be real isolated peaks.
    // A pure tone or true higher octave has ~0 isolated odd-partial peaks below/between harmonics.
    if (mult === 2) {
      const fSub1 = isolatedPeakNearHz(mag, sampleRate, subHz, 0.06);
      const fSub3 = isolatedPeakNearHz(mag, sampleRate, subHz * 3, 0.05);
      const oddPeak = Math.max(fSub1, fSub3);
      if (
        oddPeak > maxMag * 0.08 &&
        subSupport.oddRatio >= 0.22 &&
        subSupport.total > baseSupport.total * 1.05
      ) {
        chosenLag = subLag;
        break;
      }
    } else if (mult === 3) {
      const fSub1 = isolatedPeakNearHz(mag, sampleRate, subHz, 0.06);
      const fSub2 = isolatedPeakNearHz(mag, sampleRate, subHz * 2, 0.05);
      if (
        Math.max(fSub1, fSub2) > maxMag * 0.1 &&
        subSupport.total > baseSupport.total * 1.15
      ) {
        chosenLag = subLag;
        break;
      }
    }
  }

  // Guard against accidental octave-down subharmonic pick when first dip was missed
  // (also handles very short lags near C8 where integer lag discretization inflates cm[lag])
  let correctedConfidence: number | null = null;
  if (chosenLag >= minLag * 2) {
    const halfLo = Math.max(minLag, Math.floor(chosenLag * 0.47));
    const halfHi = Math.min(maxLag, Math.ceil(chosenLag * 0.53));
    let halfLag = -1;
    let halfCm = Infinity;
    for (let l = halfLo; l <= halfHi; l++) {
      if (cm[l] < halfCm) {
        halfCm = cm[l];
        halfLag = l;
      }
    }
    const maxHalfCm = halfLag < 24 ? 0.48 : 0.25;
    if (halfLag >= minLag && halfCm < maxHalfCm) {
      const curHz = sampleRate / (chosenLag + parabolicOffset(cm, chosenLag));
      const curSupport = harmonicSupport(mag, sampleRate, curHz);
      if (curSupport.oddRatio < 0.08 && curSupport.f1 < maxMag * 0.05) {
        correctedConfidence = Math.max(1 - cm[chosenLag], 1 - halfCm);
        chosenLag = halfLag;
      }
    }
  }

  const confidence = Math.max(
    0,
    Math.min(1, correctedConfidence ?? 1 - cm[chosenLag]),
  );
  if (confidence < confidenceThreshold) return null;

  const off = parabolicOffset(cm, chosenLag);
  const f = sampleRate / (chosenLag + off);
  if (!Number.isFinite(f) || f < minHz || f > maxHz) return null;

  return {
    f,
    rms,
    peak,
    confidence,
    spectralFlux,
    algorithm: "yin-harmonic",
  };
}

export function estimatePitch(
  samples: Float32Array,
  sampleRate: number,
  options: PitchOptions = {},
): PitchEstimate | null {
  const algo = options.algorithm ?? "yin-harmonic";
  if (algo === "yin-legacy") {
    return estimatePitchYinLegacy(samples, sampleRate, options);
  }
  if (algo === "mpm") {
    return estimatePitchMpm(samples, sampleRate, options);
  }
  return estimatePitchYinHarmonic(samples, sampleRate, options);
}

/**
 * Backward-compatible monophonic pitch helper used by existing code and tests.
 */
export function pitch(samples: Float32Array, sampleRate: number) {
  const res = estimatePitch(samples, sampleRate, { algorithm: "yin-harmonic" });
  return res ? { f: res.f, rms: res.rms, confidence: res.confidence } : null;
}
