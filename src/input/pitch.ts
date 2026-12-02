// Migrated YIN estimator from the prototype. Synthetic tests do not establish acoustic reliability.
export function pitch(samples: Float32Array, sampleRate: number) {
  let stride = Math.max(1, Math.floor(sampleRate / 12000)),
    sr = sampleRate / stride,
    N = Math.floor(samples.length / stride),
    buf = new Float32Array(N),
    mean = 0,
    rms = 0;
  for (let i = 0; i < N; i++) {
    let sum = 0;
    for (let j = 0; j < stride; j++) sum += samples[i * stride + j];
    buf[i] = sum / stride;
    mean += buf[i];
  }
  mean /= N;
  for (let i = 0; i < N; i++) {
    buf[i] -= mean;
    rms += buf[i] * buf[i];
  }
  rms = Math.sqrt(rms / N);
  if (rms < 0.007) return null;
  let maxLag = Math.min(Math.floor(sr / 26), Math.floor(N / 2) - 1),
    minLag = Math.max(2, Math.floor(sr / 2300)),
    size = N - maxLag,
    cm = new Float32Array(maxLag + 1);
  cm[0] = 1;
  let sum = 0;
  for (let lag = 1; lag <= maxLag; lag++) {
    let diff = 0;
    for (let j = 0; j < size; j++) {
      let z = buf[j] - buf[j + lag];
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
  let a = cm[lag - 1],
    b = cm[lag],
    c = cm[lag + 1],
    den = a - 2 * b + c,
    off =
      Number.isFinite(den) && Math.abs(den) > 1e-8 ? (0.5 * (a - c)) / den : 0;
  let f = sr / (lag + Math.max(-0.5, Math.min(0.5, off)));
  return { f, rms, confidence: 1 - b };
}
