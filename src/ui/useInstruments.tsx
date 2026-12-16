import { t, useLocale } from "../i18n";
import { useCallback, useEffect, useRef, useState } from "react";
import { PianoAudio } from "../audio";
import { MidiInput } from "../input/midi";
import {
  MicrophoneInput,
  type EngineLifecycleState,
  type MicFrameStatus,
  type PolyphonicMicStatus,
} from "../input/microphone";
import type { DetectedPitch, PolyphonicEngineKind } from "../input/polyphony";
import {
  loadStoredInputPreference,
  saveInputPreference,
} from "../input/inputPreference";
import {
  loadRecognitionConfig,
  resetRecognitionConfig,
  saveRecognitionConfig,
  sanitizeRecognitionConfig,
  type AcousticRecognitionConfig,
} from "../input/recognitionConfig";
import {
  clampA4Hz,
  clampThresholdRms,
  listAudioInputDevices,
  loadCalibration,
  resetCalibration,
  saveCalibration,
  type AmbientEnvironment,
  type AudioInputDevice,
  type MicCalibration,
} from "../input/calibration";
import type { Evidence } from "../types";
import { MicCalibrationPanel, QUALITY_LABEL } from "./MicCalibrationPanel";

export interface UseInstrumentsOptions {
  octaveOffset?: number;
  enableSpaceSustain?: boolean;
  initialPolyphonicExperimental?: boolean;
  initialPolyphonicEngine?: PolyphonicEngineKind;
  onPolyphonicFrame?: (frame: PolyphonicMicStatus) => void;
  onMicFrame?: (frame: MicFrameStatus) => void;
  onMicDisconnected?: (reason: string) => void;
  uiTelemetryIntervalMs?: number;
}

const KEY_BASE_NOTES: Record<string, number> = {
  a: 60,
  w: 61,
  s: 62,
  e: 63,
  d: 64,
  f: 65,
  t: 66,
  g: 67,
  y: 68,
  h: 69,
  u: 70,
  j: 71,
  k: 72,
};

export function useInstruments(
  onNote: (n: number, e: Evidence, timestampMs?: number) => void,
  onHeld?: (s: Set<number>) => void,
  options: UseInstrumentsOptions = {},
) {
  const octaveOffset = options.octaveOffset ?? 0;
  const enableSpaceSustain = options.enableSpaceSustain ?? true;
  const octaveRef = useRef(octaveOffset);
  const spaceEnableRef = useRef(enableSpaceSustain);
  octaveRef.current = octaveOffset;
  spaceEnableRef.current = enableSpaceSustain;

  const noteRef = useRef(onNote),
    heldRef = useRef(onHeld),
    polyFrameCbRef = useRef(options.onPolyphonicFrame),
    micFrameCbRef = useRef(options.onMicFrame),
    micDisconnectedCbRef = useRef(options.onMicDisconnected),
    telemetryIntervalRef = useRef(options.uiTelemetryIntervalMs ?? 80);
  noteRef.current = onNote;
  heldRef.current = onHeld;
  polyFrameCbRef.current = options.onPolyphonicFrame;
  micFrameCbRef.current = options.onMicFrame;
  micDisconnectedCbRef.current = options.onMicDisconnected;
  telemetryIntervalRef.current = options.uiTelemetryIntervalMs ?? 80;
  const [audio] = useState(() => new PianoAudio());
  const [status, setStatus] = useState("Ekran klavyesi hazır");
  const [micOn, setMicOn] = useState(false);
  const [pending, setPending] = useState(false);
  const [calibrating, setCalibrating] = useState(false);
  const [ambientEnvironment, setAmbientEnvironment] =
    useState<AmbientEnvironment | null>(null);
  const [level, setLevel] = useState(0);
  const [heard, setHeard] = useState<number | null>(null);
  const [pressed, setPressed] = useState<number[]>([]);
  const [sustainOn, setSustainOn] = useState(false);
  const [micFrame, setMicFrame] = useState<MicFrameStatus | null>(null);
  const pitchPleaseAvailable = import.meta.env.DEV;
  const [storedPref] = useState(() => loadStoredInputPreference());
  const initialPolyExperimental =
    storedPref !== null
      ? storedPref.recognitionMode === "experimental-polyphonic"
      : (options.initialPolyphonicExperimental ?? false);
  const initialRequestedEngine: PolyphonicEngineKind =
    storedPref !== null
      ? storedPref.polyphonicEngine
      : (options.initialPolyphonicEngine ?? "dsp-harmonic-salience");
  const initialRuntimeEngine: PolyphonicEngineKind = pitchPleaseAvailable
    ? initialRequestedEngine
    : "dsp-harmonic-salience";
  const initialUnavailableReason =
    initialPolyExperimental &&
    initialRequestedEngine === "pitchplease-piano" &&
    !pitchPleaseAvailable
      ? "PitchPlease bu ortamda yalnızca yerel geliştirme modunda kullanılabilir."
      : null;

  const [polyphonicExperimental, setPolyphonicExperimentalState] = useState(
    initialPolyExperimental,
  );
  const [polyphonicEngine, setRequestedPolyphonicEngineState] =
    useState<PolyphonicEngineKind>(initialRequestedEngine);
  const [activePolyphonicEngine, setActivePolyphonicEngine] =
    useState<PolyphonicEngineKind>(initialRuntimeEngine);
  const [engineState, setEngineState] = useState<EngineLifecycleState>(
    initialUnavailableReason ? "unavailable" : "idle",
  );
  const [fallbackReason, setFallbackReason] = useState<string | null>(
    initialUnavailableReason,
  );
  const [polyNotes, setPolyNotes] = useState<DetectedPitch[]>([]);
  const [polyRawNotes, setPolyRawNotes] = useState<DetectedPitch[]>([]);
  const [polyOnsets, setPolyOnsets] = useState<DetectedPitch[]>([]);
  const [polyReleased, setPolyReleased] = useState<number[]>([]);
  const [recognitionConfig, setRecognitionConfigState] =
    useState<AcousticRecognitionConfig>(() => loadRecognitionConfig());

  const persistPref = useCallback(
    (mode: boolean, eng: PolyphonicEngineKind) => {
      saveInputPreference({
        version: 1,
        recognitionMode: mode ? "experimental-polyphonic" : "monophonic",
        polyphonicEngine: eng,
        updatedAt: new Date().toISOString(),
      });
    },
    [],
  );

  const polyphonicExperimentalRef = useRef(polyphonicExperimental);
  polyphonicExperimentalRef.current = polyphonicExperimental;
  const polyphonicEngineRef = useRef(polyphonicEngine);
  polyphonicEngineRef.current = polyphonicEngine;

  const setPolyphonicExperimental = useCallback(
    (enabled: boolean, opts: { persist?: boolean } = {}) => {
      setPolyphonicExperimentalState(enabled);
      if (opts.persist !== false) {
        persistPref(enabled, polyphonicEngineRef.current);
      }
    },
    [persistPref],
  );

  const selectPolyphonicEngine = useCallback(
    (next: PolyphonicEngineKind, opts: { persist?: boolean } = {}) => {
      setRequestedPolyphonicEngineState(next);
      if (!pitchPleaseAvailable && next === "pitchplease-piano") {
        setActivePolyphonicEngine("dsp-harmonic-salience");
        setEngineState("unavailable");
        setFallbackReason(
          "PitchPlease bu ortamda yalnızca yerel geliştirme modunda kullanılabilir.",
        );
      } else {
        setFallbackReason(null);
      }
      if (opts.persist !== false) {
        persistPref(polyphonicExperimentalRef.current, next);
      }
    },
    [pitchPleaseAvailable, persistPref],
  );
  const updateRecognitionConfig = useCallback(
    (patch: Partial<AcousticRecognitionConfig>) => {
      setRecognitionConfigState((prev) =>
        sanitizeRecognitionConfig({ ...prev, ...patch }),
      );
    },
    [],
  );
  const resetRecognitionConfigState = useCallback(() => {
    setRecognitionConfigState(resetRecognitionConfig());
  }, []);
  const [polyFrameTimeMs, setPolyFrameTimeMs] = useState(0);
  const [calibration, setCalibration] = useState<MicCalibration>(() =>
    loadCalibration(),
  );
  const [devices, setDevices] = useState<AudioInputDevice[]>([]);
  const [midiStatus, setMidiStatus] = useState("");
  const alive = useRef(true);
  const pressedSetRef = useRef(new Set<number>());
  const heldKeyboardRef = useRef(new Map<string, number>());
  const spaceHeldRef = useRef(false);

  const syncPressed = useCallback(() => {
    if (alive.current) {
      setPressed(Array.from(pressedSetRef.current));
    }
  }, []);

  const setSustain = useCallback(
    (active: boolean) => {
      audio.setSustain(active);
      if (alive.current) setSustainOn(audio.sustain);
    },
    [audio],
  );

  const toggleSustain = useCallback(() => {
    setSustain(!audio.sustain);
  }, [audio, setSustain]);

  const clearPolyphonicDetections = useCallback((resetTracker = false) => {
    if (resetTracker) {
      micRef.current?.resetPolyphonicTracker();
    }
    if (alive.current) {
      setPolyNotes([]);
      setPolyRawNotes([]);
      setPolyOnsets([]);
      setPolyReleased([]);
    }
  }, []);

  const releaseAllNotes = useCallback(() => {
    heldKeyboardRef.current.clear();
    spaceHeldRef.current = false;
    pressedSetRef.current.clear();
    syncPressed();
    setPressed([]);
    setPolyNotes([]);
    if (alive.current) setSustainOn(false);
    audio.releaseAll();
  }, [audio, syncPressed]);

  const refreshDevices = useCallback(async () => {
    const list = await listAudioInputDevices();
    if (alive.current) setDevices(list);
  }, []);

  const [midi] = useState(
    () =>
      new MidiInput(
        (n, velocity, timestampMs) => {
          if (!audio.playing) {
            void audio.noteOn(n, velocity ?? 0.85).catch(() => {});
            pressedSetRef.current.add(n);
            syncPressed();
            setHeard(n);
            noteRef.current(n, "midi", timestampMs ?? performance.now());
          }
        },
        (s) => {
          if (!audio.playing) heldRef.current?.(s);
        },
        setMidiStatus,
        {
          onNoteOff: (n) => {
            pressedSetRef.current.delete(n);
            syncPressed();
            audio.noteOff(n);
          },
          onSustain: (active) => {
            setSustain(active);
          },
        },
      ),
  );
  const micRef = useRef<MicrophoneInput | null>(null);
  const micTimeRef = useRef(0);
  const lastLevelUiMsRef = useRef(0);
  const lastHeardRef = useRef<number | null>(null);
  const lastMicFrameUiMsRef = useRef(0);
  const lastMicClippingRef = useRef(false);
  const lastMicBlockedRef = useRef<MicFrameStatus["blockedReason"]>(null);
  const lastPolyUiMsRef = useRef(0);
  const lastPolyEngineRef = useRef<PolyphonicEngineKind | null>(null);
  const lastPolyClippingRef = useRef(false);
  const lastPolyBlockedRef = useRef<PolyphonicMicStatus["blockedReason"]>(null);
  const engineStateRef = useRef<EngineLifecycleState>(engineState);
  engineStateRef.current = engineState;
  const [mic] = useState(
    () =>
      new MicrophoneInput(
        (n, timestampMs) =>
          noteRef.current(
            n,
            "microphone",
            timestampMs ??
              (micTimeRef.current > 0 ? micTimeRef.current : performance.now()),
          ),
        (r, n) => {
          const now = performance.now();
          micTimeRef.current = now;
          if (!alive.current) return;
          const interval = Math.max(0, telemetryIntervalRef.current);
          if (
            n !== lastHeardRef.current ||
            now - lastLevelUiMsRef.current >= interval
          ) {
            lastLevelUiMsRef.current = now;
            lastHeardRef.current = n;
            setLevel(r);
            setHeard(n);
          }
        },
        () => audio.getBlockReason(),
        {
          calibration,
          recognitionConfig,
          mode: initialPolyExperimental
            ? "experimental-polyphonic"
            : "monophonic",
          polyphonicEngine: initialRuntimeEngine,
          onFrame: (frame) => {
            micFrameCbRef.current?.(frame);
            if (!alive.current) return;
            const now = frame.timeMs;
            const interval = Math.max(0, telemetryIntervalRef.current);
            const significant =
              frame.triggered ||
              frame.releasedMidi !== null ||
              frame.clipping !== lastMicClippingRef.current ||
              frame.blockedReason !== lastMicBlockedRef.current;
            if (significant || now - lastMicFrameUiMsRef.current >= interval) {
              lastMicFrameUiMsRef.current = now;
              lastMicClippingRef.current = frame.clipping;
              lastMicBlockedRef.current = frame.blockedReason;
              setMicFrame(frame);
            }
          },
          onPolyphonicFrame: (frame) => {
            polyFrameCbRef.current?.(frame);
            if (!alive.current) return;
            const now = frame.timeMs;
            const interval = Math.max(0, telemetryIntervalRef.current);
            const significant =
              frame.onsets.length > 0 ||
              frame.released.length > 0 ||
              frame.activeEngine !== lastPolyEngineRef.current ||
              frame.clipping !== lastPolyClippingRef.current ||
              frame.blockedReason !== lastPolyBlockedRef.current;
            if (significant || now - lastPolyUiMsRef.current >= interval) {
              lastPolyUiMsRef.current = now;
              lastPolyClippingRef.current = frame.clipping;
              lastPolyBlockedRef.current = frame.blockedReason;
              setPolyNotes(frame.detectedNotes);
              setPolyRawNotes(frame.rawNotes);
              setPolyOnsets(frame.onsets);
              setPolyReleased(frame.released);
              setPolyFrameTimeMs(frame.timeMs);
              if (lastPolyEngineRef.current !== frame.activeEngine) {
                lastPolyEngineRef.current = frame.activeEngine;
                setActivePolyphonicEngine(frame.activeEngine);
              }
            }
          },
          onEngineStateChange: (info) => {
            if (!alive.current) return;
            lastPolyEngineRef.current = info.activeEngine;
            setActivePolyphonicEngine(info.activeEngine);
            if (
              !pitchPleaseAvailable &&
              polyphonicEngineRef.current === "pitchplease-piano" &&
              polyphonicExperimentalRef.current
            ) {
              setEngineState("unavailable");
              setFallbackReason(
                "PitchPlease bu ortamda yalnızca yerel geliştirme modunda kullanılabilir.",
              );
            } else {
              setEngineState(info.engineState);
              setFallbackReason(info.fallbackReason);
            }
          },
          onPolyphonicEngineFallback: (engine, reason) => {
            if (alive.current) {
              // Keep requested `polyphonicEngine` untouched; update active/fallback state separately
              lastPolyEngineRef.current = engine;
              setActivePolyphonicEngine(engine);
              setEngineState("fallback");
              setFallbackReason(reason);
              setStatus(
                "PitchPlease ses motoru yüklenemedi; yerleşik DSP yedek motoruna geçildi.",
              );
            }
          },
          onStreamEnded: (reason) => {
            if (!alive.current) return;
            lastLevelUiMsRef.current = 0;
            lastMicFrameUiMsRef.current = 0;
            lastPolyUiMsRef.current = 0;
            lastHeardRef.current = null;
            lastPolyEngineRef.current = null;
            setMicOn(false);
            setPending(false);
            setCalibrating(false);
            setLevel(0);
            setHeard(null);
            setMicFrame(null);
            setPolyNotes([]);
            setPolyRawNotes([]);
            setPolyOnsets([]);
            setPolyReleased([]);
            setActivePolyphonicEngine("dsp-harmonic-salience");
            setEngineState("idle");
            setFallbackReason(null);
            setStatus(
              "Mikrofon bağlantısı kesildi. Cihazı kontrol edip tekrar açın.",
            );
            micDisconnectedCbRef.current?.(reason);
          },
        },
      ),
  );
  micRef.current = mic;

  useEffect(() => {
    const runtimeEngine: PolyphonicEngineKind = pitchPleaseAvailable
      ? polyphonicEngine
      : "dsp-harmonic-salience";
    mic.setPolyphonicEngine(runtimeEngine);
    if (!pitchPleaseAvailable && polyphonicEngine === "pitchplease-piano") {
      setActivePolyphonicEngine("dsp-harmonic-salience");
      setEngineState("unavailable");
      setFallbackReason(
        "PitchPlease bu ortamda yalnızca yerel geliştirme modunda kullanılabilir.",
      );
    }
  }, [polyphonicEngine, pitchPleaseAvailable, mic]);

  useEffect(() => {
    mic.setMode(
      polyphonicExperimental ? "experimental-polyphonic" : "monophonic",
    );
    if (!polyphonicExperimental) {
      setPolyNotes([]);
      setPolyRawNotes([]);
      setPolyOnsets([]);
      setPolyReleased([]);
      setActivePolyphonicEngine("dsp-harmonic-salience");
      lastPolyEngineRef.current = null;
      setEngineState(mic.running ? "active" : "idle");
      setFallbackReason(null);
    }
  }, [polyphonicExperimental, mic]);

  useEffect(() => {
    mic.setCalibration(calibration);
    saveCalibration(calibration);
  }, [calibration, mic]);

  useEffect(() => {
    mic.setRecognitionConfig(recognitionConfig);
    audio.setMetronomeMuteMs(recognitionConfig.metronomeMuteMs);
    saveRecognitionConfig(recognitionConfig);
  }, [recognitionConfig, mic, audio]);

  useEffect(() => {
    alive.current = true;
    void refreshDevices();
    const md =
      typeof navigator !== "undefined" ? navigator.mediaDevices : undefined;
    const onDeviceChange = () => {
      void refreshDevices();
    };
    md?.addEventListener?.("devicechange", onDeviceChange);

    const onBlur = () => {
      releaseAllNotes();
    };
    const onVisibility = () => {
      if (document.hidden) releaseAllNotes();
    };
    const hide = () => {
      mic.stop();
      setMicOn(false);
      setMicFrame(null);
      setPolyNotes([]);
      releaseAllNotes();
      audio.stop();
      audio.setMetronome(null);
    };
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", hide);
    return () => {
      alive.current = false;
      md?.removeEventListener?.("devicechange", onDeviceChange);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", hide);
      mic.stop();
      midi.dispose();
      audio.dispose();
    };
  }, [audio, mic, midi, refreshDevices, releaseAllNotes]);

  const noteDown = useCallback(
    (n: number, source: Evidence = "screen", velocity = 0.85) => {
      if (audio.playing) return;
      const onsetMs = performance.now();
      void audio
        .noteOn(n, velocity)
        .catch(() =>
          setStatus("Ses çalınamadı. Tarayıcı ses ayarlarını kontrol edin."),
        );
      pressedSetRef.current.add(n);
      syncPressed();
      setHeard(n);
      noteRef.current(n, source, onsetMs);
    },
    [audio, syncPressed],
  );

  const noteUp = useCallback(
    (n: number) => {
      pressedSetRef.current.delete(n);
      syncPressed();
      audio.noteOff(n);
    },
    [audio, syncPressed],
  );

  const manual = useCallback(
    (n: number) => {
      noteDown(n, "screen", 0.85);
    },
    [noteDown],
  );

  const noteDownRef = useRef(noteDown);
  const noteUpRef = useRef(noteUp);
  const setSustainRef = useRef(setSustain);
  noteDownRef.current = noteDown;
  noteUpRef.current = noteUp;
  setSustainRef.current = setSustain;

  useEffect(() => {
    const isInteractiveTarget = (target: EventTarget | null) =>
      target instanceof HTMLElement &&
      (["INPUT", "SELECT", "BUTTON", "TEXTAREA"].includes(target.tagName) ||
        target.isContentEditable);

    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.repeat ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        isInteractiveTarget(e.target)
      ) {
        return;
      }
      if (spaceEnableRef.current && (e.code === "Space" || e.key === " ")) {
        e.preventDefault();
        if (!spaceHeldRef.current) {
          spaceHeldRef.current = true;
          setSustainRef.current(true);
        }
        return;
      }
      const key = e.key.toLowerCase();
      const base = KEY_BASE_NOTES[key];
      if (base !== undefined) {
        e.preventDefault();
        const midiNote = Math.max(
          21,
          Math.min(108, base + octaveRef.current * 12),
        );
        if (!heldKeyboardRef.current.has(key)) {
          heldKeyboardRef.current.set(key, midiNote);
          noteDownRef.current(midiNote, "screen", 0.85);
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (spaceEnableRef.current && (e.code === "Space" || e.key === " ")) {
        if (spaceHeldRef.current) {
          spaceHeldRef.current = false;
          setSustainRef.current(false);
        }
        return;
      }
      const key = e.key.toLowerCase();
      const heldMidi = heldKeyboardRef.current.get(key);
      if (heldMidi !== undefined) {
        heldKeyboardRef.current.delete(key);
        noteUpRef.current(heldMidi);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, []);

  async function toggleMic() {
    if (micOn) {
      mic.stop();
      lastLevelUiMsRef.current = 0;
      lastMicFrameUiMsRef.current = 0;
      lastPolyUiMsRef.current = 0;
      lastHeardRef.current = null;
      lastPolyEngineRef.current = null;
      lastMicClippingRef.current = false;
      lastMicBlockedRef.current = null;
      lastPolyClippingRef.current = false;
      lastPolyBlockedRef.current = null;
      setMicOn(false);
      setLevel(0);
      setHeard(null);
      setMicFrame(null);
      setPolyNotes([]);
      setPolyRawNotes([]);
      setPolyOnsets([]);
      setPolyReleased([]);
      setActivePolyphonicEngine("dsp-harmonic-salience");
      setEngineState(initialUnavailableReason ? "unavailable" : "idle");
      setFallbackReason(initialUnavailableReason);
      return;
    }
    setPending(true);
    try {
      await mic.start();
      if (alive.current) {
        setMicOn(mic.running);
        const curState = mic.getEngineLifecycleState();
        if (
          curState !== "fallback" &&
          engineStateRef.current !== "fallback" &&
          engineStateRef.current !== "unavailable"
        ) {
          setStatus(
            polyphonicExperimentalRef.current
              ? "Deneysel çoklu nota dinleniyor. Akustik akorlar yaklaşık tahmindir."
              : "Tek nota dinleniyor. Akustik akor doğrulaması yapılmaz.",
          );
        }
        void refreshDevices();
      }
    } catch (e) {
      if (alive.current) setStatus((e as Error).message);
    } finally {
      if (alive.current) setPending(false);
    }
  }

  async function selectDevice(deviceId: string | null) {
    setCalibration((prev) => ({ ...prev, deviceId }));
    if (micOn) {
      setPending(true);
      try {
        await mic.restartWithDevice(deviceId);
        if (alive.current) setMicOn(mic.running);
      } catch (e) {
        if (alive.current) {
          setMicOn(false);
          setStatus((e as Error).message);
        }
      } finally {
        if (alive.current) setPending(false);
      }
    }
  }

  async function runAmbientCalibration() {
    setCalibrating(true);
    try {
      const result = await mic.calibrateAmbient(1200);
      if (alive.current) {
        setCalibration(result.calibration);
        setAmbientEnvironment(result.environment);
        setStatus("Ortam kalibrasyonu tamamlandı.");
        void refreshDevices();
      }
    } catch (e) {
      if (alive.current) setStatus((e as Error).message);
    } finally {
      if (alive.current) setCalibrating(false);
    }
  }

  function updateThreshold(thresholdRms: number) {
    setCalibration((prev) => ({
      ...prev,
      thresholdRms: clampThresholdRms(thresholdRms),
    }));
  }

  function updateA4Hz(a4Hz: number) {
    setCalibration((prev) => ({ ...prev, a4Hz: clampA4Hz(a4Hz) }));
  }

  function resetMicCalibration() {
    const fresh = resetCalibration();
    setCalibration(fresh);
    setAmbientEnvironment(null);
    setStatus("Mikrofon kalibrasyonu sıfırlandı.");
  }

  const requestedEngine: "monophonic-yin" | PolyphonicEngineKind =
    polyphonicExperimental ? polyphonicEngine : "monophonic-yin";
  const activeEngine: "monophonic-yin" | PolyphonicEngineKind =
    polyphonicExperimental ? activePolyphonicEngine : "monophonic-yin";

  return {
    audio,
    manual,
    noteDown,
    noteUp,
    pressed,
    sustainOn,
    setSustain,
    toggleSustain,
    releaseAllNotes,
    status,
    setStatus,
    micOn,
    pending,
    calibrating,
    ambientEnvironment,
    level,
    heard,
    micFrame,
    polyNotes,
    polyRawNotes,
    polyOnsets,
    polyReleased,
    polyFrameTimeMs,
    polyphonicExperimental,
    setPolyphonicExperimental,
    polyphonicEngine,
    requestedEngine,
    activePolyphonicEngine,
    activeEngine,
    engineState,
    fallbackReason,
    pitchPleaseAvailable,
    setPolyphonicEngine: selectPolyphonicEngine,
    clearPolyphonicDetections,
    calibration,
    recognitionConfig,
    updateRecognitionConfig,
    resetRecognitionConfig: resetRecognitionConfigState,
    mic,
    devices,
    toggleMic,
    selectDevice,
    refreshDevices,
    runAmbientCalibration,
    updateThreshold,
    updateA4Hz,
    resetMicCalibration,
    midi,
    midiStatus,
  };
}

export type Instruments = ReturnType<typeof useInstruments>;

export function InputControls({
  instruments: i,
}: {
  instruments: Instruments;
}) {
  useLocale();
  const [showSettings, setShowSettings] = useState(false);

  return (
    <div className="input-section">
      <div className="toolbar">
        <button
          onClick={i.toggleMic}
          disabled={i.pending || i.calibrating}
          className={i.micOn ? "active" : ""}
        >
          {i.pending
            ? t("İzin bekleniyor…")
            : i.micOn
              ? t("■ Mikrofonu kapat")
              : t("◉ Mikrofonu aç")}
        </button>
        <button onClick={() => void i.midi.connect()}>{t("MIDI bağla")}</button>
        <button
          type="button"
          aria-pressed={i.sustainOn}
          className={i.sustainOn ? "active" : ""}
          onClick={i.toggleSustain}
        >
          {t("Sustain: ")}
          {i.sustainOn ? t("açık") : t("kapalı")}
        </button>
        <button
          type="button"
          aria-expanded={showSettings}
          className={showSettings ? "active" : ""}
          onClick={() => setShowSettings((v) => !v)}
        >
          {t("⚙ Mikrofon ayarları")}
        </button>
        {i.micOn && (
          <>
            <meter
              aria-label={t("Mikrofon seviyesi")}
              min={0}
              max={0.2}
              low={i.calibration.thresholdRms}
              high={0.14}
              optimum={0.05}
              value={i.level}
            />
            {i.micFrame && (
              <span
                className={`pill ${i.micFrame.clipping ? "warn" : ""}`}
                data-testid="input-quality-pill"
              >
                {t(
                  QUALITY_LABEL[
                    i.micFrame.clipping ? "clipping" : i.micFrame.inputQuality
                  ],
                )}
              </span>
            )}
            <span className="pill" data-testid="engine-status-pill">
              {i.activeEngine === "monophonic-yin"
                ? t("Motor: Tek nota YIN")
                : i.activeEngine === "pitchplease-piano"
                  ? t("Motor: PitchPlease")
                  : i.engineState === "initializing"
                    ? t("Motor: DSP (PitchPlease hazırlanıyor)")
                    : i.engineState === "fallback" ||
                        i.engineState === "unavailable"
                      ? t("Motor: Yerleşik DSP (yedek)")
                      : t("Motor: Yerleşik DSP")}
            </span>
          </>
        )}
        <small>{t(i.midiStatus)}</small>
      </div>
      {(i.engineState === "fallback" || i.engineState === "unavailable") &&
        i.fallbackReason && (
          <p className="small error" data-testid="engine-fallback-reason">
            {t("İstenen: {0} · Aktif: {1} ({2})", i.requestedEngine, i.activeEngine, t(i.fallbackReason))}
          </p>
        )}
      <p className="small" role="status">
        {t(i.status)}
      </p>
      {showSettings && (
        <MicCalibrationPanel
          calibration={i.calibration}
          devices={i.devices}
          calibrating={i.calibrating}
          ambientEnvironment={i.ambientEnvironment}
          micOn={i.micOn}
          level={i.level}
          clipping={i.micFrame?.clipping ?? false}
          inputQuality={i.micFrame?.inputQuality ?? "silent"}
          onSelectDevice={(id) => void i.selectDevice(id)}
          onRefreshDevices={() => void i.refreshDevices()}
          onRunAmbientCalibration={() => void i.runAmbientCalibration()}
          onUpdateThreshold={i.updateThreshold}
          onUpdateA4Hz={i.updateA4Hz}
          onResetCalibration={i.resetMicCalibration}
          polyphonicExperimental={i.polyphonicExperimental}
          onTogglePolyphonic={(enabled) => i.setPolyphonicExperimental(enabled)}
          polyphonicEngine={i.polyphonicEngine}
          activePolyphonicEngine={i.activePolyphonicEngine}
          engineState={i.engineState}
          fallbackReason={i.fallbackReason}
          allowPitchPlease={i.pitchPleaseAvailable}
          onSelectPolyphonicEngine={(eng) => i.setPolyphonicEngine(eng)}
          recognitionConfig={i.recognitionConfig}
          onUpdateRecognitionConfig={i.updateRecognitionConfig}
        />
      )}
    </div>
  );
}
