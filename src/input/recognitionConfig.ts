export const RECOGNITION_CONFIG_STORAGE_KEY = "pianolab:recognition-config:v1";

export interface AcousticRecognitionConfig {
  version: 1;
  metronomeMuteMs: number;
  minStableFrames: number;
  minReleaseFrames: number;
  minReleaseMs: number;
  reAttackCooldownMs: number;
  reAttackDipRatio: number;
  reAttackSurgeRatio: number;
  pitchPleaseRmsGateFactor: number;
  pitchPleaseBypassRmsProb: number;
  dspMinConfidence: number;
  pitchPleaseMinConfidence: number;
  maxOnsetSpreadMs: number;
  minHoldFrames: number;
  minHoldMs: number;
  singleNoteMinHoldMs: number;
  ignoreSustainedTailExtra: boolean;
  sustainedTailGraceMs: number;
  monophonicConfidenceThreshold: number;
  monophonicCentsTolerance: number;
}

export const DEFAULT_RECOGNITION_CONFIG: Readonly<AcousticRecognitionConfig> =
  Object.freeze({
    version: 1,
    metronomeMuteMs: 55,
    minStableFrames: 2,
    minReleaseFrames: 3,
    minReleaseMs: 55,
    reAttackCooldownMs: 240,
    reAttackDipRatio: 0.72,
    reAttackSurgeRatio: 1.5,
    pitchPleaseRmsGateFactor: 0.35,
    pitchPleaseBypassRmsProb: 0.65,
    dspMinConfidence: 0.58,
    pitchPleaseMinConfidence: 0.28,
    maxOnsetSpreadMs: 260,
    minHoldFrames: 2,
    minHoldMs: 40,
    singleNoteMinHoldMs: 25,
    ignoreSustainedTailExtra: true,
    sustainedTailGraceMs: 80,
    monophonicConfidenceThreshold: 0.62,
    monophonicCentsTolerance: 48,
  });

export const defaultRecognitionConfig = (): AcousticRecognitionConfig => ({
  ...DEFAULT_RECOGNITION_CONFIG,
});

function clampInt(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

function clampFloat(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
  decimals = 2,
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  const clamped = Math.max(min, Math.min(max, value));
  const scale = 10 ** decimals;
  return Math.round(clamped * scale) / scale;
}

export function sanitizeRecognitionConfig(
  raw: Partial<AcousticRecognitionConfig> | Record<string, unknown> | null | undefined,
): AcousticRecognitionConfig {
  const base = defaultRecognitionConfig();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return base;
  const obj = raw as Record<string, unknown>;
  return {
    version: 1,
    metronomeMuteMs: clampInt(obj.metronomeMuteMs, base.metronomeMuteMs, 0, 250),
    minStableFrames: clampInt(obj.minStableFrames, base.minStableFrames, 1, 5),
    minReleaseFrames: clampInt(
      obj.minReleaseFrames,
      base.minReleaseFrames,
      1,
      10,
    ),
    minReleaseMs: clampInt(obj.minReleaseMs, base.minReleaseMs, 0, 250),
    reAttackCooldownMs: clampInt(
      obj.reAttackCooldownMs,
      base.reAttackCooldownMs,
      100,
      600,
    ),
    reAttackDipRatio: clampFloat(
      obj.reAttackDipRatio,
      base.reAttackDipRatio,
      0.4,
      0.92,
      2,
    ),
    reAttackSurgeRatio: clampFloat(
      obj.reAttackSurgeRatio,
      base.reAttackSurgeRatio,
      1.15,
      2.5,
      2,
    ),
    pitchPleaseRmsGateFactor: clampFloat(
      obj.pitchPleaseRmsGateFactor,
      base.pitchPleaseRmsGateFactor,
      0,
      1,
      2,
    ),
    pitchPleaseBypassRmsProb: clampFloat(
      obj.pitchPleaseBypassRmsProb,
      base.pitchPleaseBypassRmsProb,
      0.3,
      1,
      2,
    ),
    dspMinConfidence: clampFloat(
      obj.dspMinConfidence,
      base.dspMinConfidence,
      0.2,
      0.95,
      2,
    ),
    pitchPleaseMinConfidence: clampFloat(
      obj.pitchPleaseMinConfidence,
      base.pitchPleaseMinConfidence,
      0.15,
      0.9,
      2,
    ),
    maxOnsetSpreadMs: clampInt(
      obj.maxOnsetSpreadMs,
      base.maxOnsetSpreadMs,
      80,
      500,
    ),
    minHoldFrames: clampInt(obj.minHoldFrames, base.minHoldFrames, 1, 6),
    minHoldMs: clampInt(obj.minHoldMs, base.minHoldMs, 0, 200),
    singleNoteMinHoldMs: clampInt(
      obj.singleNoteMinHoldMs,
      base.singleNoteMinHoldMs,
      0,
      150,
    ),
    ignoreSustainedTailExtra:
      typeof obj.ignoreSustainedTailExtra === "boolean"
        ? obj.ignoreSustainedTailExtra
        : base.ignoreSustainedTailExtra,
    sustainedTailGraceMs: clampInt(
      obj.sustainedTailGraceMs,
      base.sustainedTailGraceMs,
      0,
      300,
    ),
    monophonicConfidenceThreshold: clampFloat(
      obj.monophonicConfidenceThreshold,
      base.monophonicConfidenceThreshold,
      0.35,
      0.9,
      2,
    ),
    monophonicCentsTolerance: clampInt(
      obj.monophonicCentsTolerance,
      base.monophonicCentsTolerance,
      20,
      65,
    ),
  };
}

function getDefaultStorage():
  | Pick<Storage, "getItem" | "setItem" | "removeItem">
  | undefined {
  return typeof localStorage !== "undefined" ? localStorage : undefined;
}

export function loadRecognitionConfig(
  storage: Pick<Storage, "getItem"> | undefined = getDefaultStorage(),
): AcousticRecognitionConfig {
  const fallback = defaultRecognitionConfig();
  if (!storage) return fallback;
  try {
    const raw = storage.getItem(RECOGNITION_CONFIG_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return fallback;
    }
    if ((parsed as Record<string, unknown>).version !== 1) return fallback;
    return sanitizeRecognitionConfig(parsed as Record<string, unknown>);
  } catch {
    return fallback;
  }
}

export function saveRecognitionConfig(
  config: AcousticRecognitionConfig,
  storage: Pick<Storage, "setItem"> | undefined = getDefaultStorage(),
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(
      RECOGNITION_CONFIG_STORAGE_KEY,
      JSON.stringify(sanitizeRecognitionConfig(config)),
    );
    return true;
  } catch {
    return false;
  }
}

export function resetRecognitionConfig(
  storage: Pick<Storage, "removeItem"> | undefined = getDefaultStorage(),
): AcousticRecognitionConfig {
  try {
    storage?.removeItem(RECOGNITION_CONFIG_STORAGE_KEY);
  } catch {
    /* ignore blocked storage */
  }
  return defaultRecognitionConfig();
}
