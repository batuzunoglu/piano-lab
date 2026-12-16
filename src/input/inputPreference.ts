import type { PolyphonicEngineKind } from "./polyphony";

export const INPUT_PREFERENCE_STORAGE_KEY = "pianolab:input-preference:v1";

export type RecognitionModePref = "monophonic" | "experimental-polyphonic";

export interface InputPreference {
  version: 1;
  recognitionMode: RecognitionModePref;
  polyphonicEngine: PolyphonicEngineKind;
  updatedAt: string | null;
}

export const DEFAULT_INPUT_PREFERENCE: Readonly<InputPreference> = Object.freeze({
  version: 1,
  recognitionMode: "monophonic",
  polyphonicEngine: "dsp-harmonic-salience",
  updatedAt: null,
});

export const defaultInputPreference = (): InputPreference => ({
  ...DEFAULT_INPUT_PREFERENCE,
});

function isValidMode(v: unknown): v is RecognitionModePref {
  return v === "monophonic" || v === "experimental-polyphonic";
}

function isValidEngine(v: unknown): v is PolyphonicEngineKind {
  return v === "dsp-harmonic-salience" || v === "pitchplease-piano";
}

export function sanitizeInputPreference(
  raw: Partial<InputPreference> | Record<string, unknown> | null | undefined,
): InputPreference {
  const base = defaultInputPreference();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return base;
  const obj = raw as Record<string, unknown>;
  return {
    version: 1,
    recognitionMode: isValidMode(obj.recognitionMode)
      ? obj.recognitionMode
      : base.recognitionMode,
    polyphonicEngine: isValidEngine(obj.polyphonicEngine)
      ? obj.polyphonicEngine
      : base.polyphonicEngine,
    updatedAt: typeof obj.updatedAt === "string" ? obj.updatedAt : null,
  };
}

function getDefaultStorage():
  | Pick<Storage, "getItem" | "setItem" | "removeItem">
  | undefined {
  return typeof localStorage !== "undefined" ? localStorage : undefined;
}

/**
 * Returns null if no persisted input preference exists yet so views can distinguish
 * an unconfigured first visit from an explicit user choice.
 */
export function loadStoredInputPreference(
  storage: Pick<Storage, "getItem"> | undefined = getDefaultStorage(),
): InputPreference | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(INPUT_PREFERENCE_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    if ((parsed as Record<string, unknown>).version !== 1) return null;
    return sanitizeInputPreference(parsed as Record<string, unknown>);
  } catch {
    return null;
  }
}

export function loadInputPreference(
  storage: Pick<Storage, "getItem"> | undefined = getDefaultStorage(),
): InputPreference {
  return loadStoredInputPreference(storage) ?? defaultInputPreference();
}

export function saveInputPreference(
  pref: InputPreference,
  storage: Pick<Storage, "setItem"> | undefined = getDefaultStorage(),
): boolean {
  if (!storage) return false;
  try {
    const sanitized = sanitizeInputPreference({
      ...pref,
      updatedAt: pref.updatedAt ?? new Date().toISOString(),
    });
    storage.setItem(INPUT_PREFERENCE_STORAGE_KEY, JSON.stringify(sanitized));
    return true;
  } catch {
    return false;
  }
}

export function resetInputPreference(
  storage: Pick<Storage, "removeItem"> | undefined = getDefaultStorage(),
): InputPreference {
  try {
    storage?.removeItem(INPUT_PREFERENCE_STORAGE_KEY);
  } catch {
    /* ignore blocked storage */
  }
  return defaultInputPreference();
}
