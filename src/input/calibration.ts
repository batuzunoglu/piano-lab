export const CALIBRATION_STORAGE_KEY = "pianolab:mic-calibration:v1";

export type InputQuality =
  | "silent"
  | "too-quiet"
  | "good"
  | "clipping"
  | "noisy"
  | "blocked";

export type AmbientEnvironment = "quiet" | "moderate" | "noisy";

export interface AudioInputDevice {
  deviceId: string;
  label: string;
}

export interface MicCalibration {
  version: 1;
  deviceId: string | null;
  noiseFloorRms: number;
  thresholdRms: number;
  a4Hz: number;
  calibratedAt: string | null;
}

export interface AmbientMeasurement {
  noiseFloorRms: number;
  peakNoiseRms: number;
  thresholdRms: number;
  environment: AmbientEnvironment;
}

export const DEFAULT_A4_HZ = 440;
export const MIN_A4_HZ = 415;
export const MAX_A4_HZ = 466;
export const DEFAULT_NOISE_FLOOR_RMS = 0.002;
export const DEFAULT_THRESHOLD_RMS = 0.008;
export const MIN_THRESHOLD_RMS = 0.004;
export const MAX_THRESHOLD_RMS = 0.12;
export const CLIPPING_PEAK = 0.96;

export const defaultCalibration = (): MicCalibration => ({
  version: 1,
  deviceId: null,
  noiseFloorRms: DEFAULT_NOISE_FLOOR_RMS,
  thresholdRms: DEFAULT_THRESHOLD_RMS,
  a4Hz: DEFAULT_A4_HZ,
  calibratedAt: null,
});

export function clampA4Hz(hz: number): number {
  if (!Number.isFinite(hz)) return DEFAULT_A4_HZ;
  const clamped = Math.max(MIN_A4_HZ, Math.min(MAX_A4_HZ, hz));
  return Math.round(clamped * 2) / 2;
}

export function clampThresholdRms(rms: number): number {
  if (!Number.isFinite(rms)) return DEFAULT_THRESHOLD_RMS;
  const clamped = Math.max(MIN_THRESHOLD_RMS, Math.min(MAX_THRESHOLD_RMS, rms));
  return Math.round(clamped * 10000) / 10000;
}

export function computeAdaptiveThreshold(
  noiseFloorRms: number,
  peakNoiseRms = 0,
): number {
  const floor =
    Number.isFinite(noiseFloorRms) && noiseFloorRms >= 0 ? noiseFloorRms : 0;
  const peak =
    Number.isFinite(peakNoiseRms) && peakNoiseRms >= 0 ? peakNoiseRms : 0;
  return clampThresholdRms(Math.max(0.005, floor * 3.2, peak * 1.45));
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  const frac = idx - lo;
  return sorted[lo] * (1 - frac) + sorted[hi] * frac;
}

/**
 * Estimates ambient noise floor using median and 75th-percentile RMS so a single
 * transient bump during calibration does not over-inflate the detection threshold.
 */
export function measureAmbientNoise(rmsSamples: number[]): AmbientMeasurement {
  const clean = rmsSamples
    .filter((v) => typeof v === "number" && Number.isFinite(v) && v >= 0)
    .sort((a, b) => a - b);

  if (clean.length === 0) {
    return {
      noiseFloorRms: DEFAULT_NOISE_FLOOR_RMS,
      peakNoiseRms: 0.003,
      thresholdRms: DEFAULT_THRESHOLD_RMS,
      environment: "quiet",
    };
  }

  const noiseFloorRms = Math.round(percentile(clean, 0.5) * 10000) / 10000;
  const peakNoiseRms = Math.round(percentile(clean, 0.75) * 10000) / 10000;
  const thresholdRms = computeAdaptiveThreshold(noiseFloorRms, peakNoiseRms);
  const environment: AmbientEnvironment =
    noiseFloorRms < 0.004
      ? "quiet"
      : noiseFloorRms < 0.015
        ? "moderate"
        : "noisy";

  return { noiseFloorRms, peakNoiseRms, thresholdRms, environment };
}

export function classifyInputQuality(
  rms: number,
  peak: number,
  calibration: MicCalibration,
  blocked: boolean,
): InputQuality {
  if (blocked) return "blocked";
  if (Number.isFinite(peak) && peak >= CLIPPING_PEAK) return "clipping";
  const level = Number.isFinite(rms) && rms >= 0 ? rms : 0;
  if (
    level < calibration.noiseFloorRms * 1.35 &&
    level < calibration.thresholdRms
  ) {
    return "silent";
  }
  if (level < calibration.thresholdRms) {
    return calibration.noiseFloorRms >= 0.015 ? "noisy" : "too-quiet";
  }
  return "good";
}

function getDefaultStorage(): Pick<Storage, "getItem" | "setItem" | "removeItem"> | undefined {
  return typeof localStorage !== "undefined" ? localStorage : undefined;
}

export function loadCalibration(
  storage: Pick<Storage, "getItem"> | undefined = getDefaultStorage(),
): MicCalibration {
  const fallback = defaultCalibration();
  if (!storage) return fallback;
  try {
    const raw = storage.getItem(CALIBRATION_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return fallback;
    }
    const obj = parsed as Record<string, unknown>;
    if (obj.version !== 1) return fallback;

    const deviceId =
      obj.deviceId === null
        ? null
        : typeof obj.deviceId === "string" && obj.deviceId.length <= 256
          ? obj.deviceId
          : null;

    const noiseFloorRms =
      typeof obj.noiseFloorRms === "number" &&
      Number.isFinite(obj.noiseFloorRms) &&
      obj.noiseFloorRms >= 0 &&
      obj.noiseFloorRms <= 1
        ? Math.round(obj.noiseFloorRms * 10000) / 10000
        : fallback.noiseFloorRms;

    const thresholdRms =
      typeof obj.thresholdRms === "number" && Number.isFinite(obj.thresholdRms)
        ? clampThresholdRms(obj.thresholdRms)
        : fallback.thresholdRms;

    const a4Hz =
      typeof obj.a4Hz === "number" && Number.isFinite(obj.a4Hz)
        ? clampA4Hz(obj.a4Hz)
        : fallback.a4Hz;

    const calibratedAt =
      obj.calibratedAt === null
        ? null
        : typeof obj.calibratedAt === "string" &&
            obj.calibratedAt.length <= 64 &&
            Number.isFinite(Date.parse(obj.calibratedAt))
          ? obj.calibratedAt
          : null;

    return {
      version: 1,
      deviceId,
      noiseFloorRms,
      thresholdRms,
      a4Hz,
      calibratedAt,
    };
  } catch {
    return fallback;
  }
}

export function saveCalibration(
  calibration: MicCalibration,
  storage: Pick<Storage, "setItem"> | undefined = getDefaultStorage(),
): boolean {
  if (!storage) return false;
  try {
    const sanitized: MicCalibration = {
      version: 1,
      deviceId: calibration.deviceId,
      noiseFloorRms:
        Number.isFinite(calibration.noiseFloorRms) && calibration.noiseFloorRms >= 0
          ? Math.round(calibration.noiseFloorRms * 10000) / 10000
          : DEFAULT_NOISE_FLOOR_RMS,
      thresholdRms: clampThresholdRms(calibration.thresholdRms),
      a4Hz: clampA4Hz(calibration.a4Hz),
      calibratedAt: calibration.calibratedAt,
    };
    storage.setItem(CALIBRATION_STORAGE_KEY, JSON.stringify(sanitized));
    return true;
  } catch {
    return false;
  }
}

export function resetCalibration(
  storage: Pick<Storage, "removeItem"> | undefined = getDefaultStorage(),
): MicCalibration {
  try {
    storage?.removeItem(CALIBRATION_STORAGE_KEY);
  } catch {
    /* ignore blocked storage */
  }
  return defaultCalibration();
}

export async function listAudioInputDevices(
  devices: Pick<MediaDevices, "enumerateDevices"> | undefined =
    typeof navigator !== "undefined" ? navigator.mediaDevices : undefined,
): Promise<AudioInputDevice[]> {
  if (!devices?.enumerateDevices) return [];
  try {
    const list = await devices.enumerateDevices();
    const seen = new Set<string>();
    const result: AudioInputDevice[] = [];
    for (const d of list) {
      if (d.kind !== "audioinput" || !d.deviceId || seen.has(d.deviceId)) {
        continue;
      }
      seen.add(d.deviceId);
      result.push({
        deviceId: d.deviceId,
        label: d.label?.trim() || `Mikrofon ${result.length + 1}`,
      });
    }
    return result;
  } catch {
    return [];
  }
}
