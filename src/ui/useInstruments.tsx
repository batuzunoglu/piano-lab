import { t, useLocale } from "../i18n";
import { useCallback, useEffect, useRef, useState } from "react";
import { PianoAudio } from "../audio";
import { MidiInput } from "../input/midi";
import { MicrophoneInput, type MicFrameStatus } from "../input/microphone";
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

export function useInstruments(
  onNote: (n: number, e: Evidence) => void,
  onHeld?: (s: Set<number>) => void,
) {
  const noteRef = useRef(onNote),
    heldRef = useRef(onHeld);
  noteRef.current = onNote;
  heldRef.current = onHeld;
  const [audio] = useState(() => new PianoAudio());
  const [status, setStatus] = useState("Ekran klavyesi hazır");
  const [micOn, setMicOn] = useState(false);
  const [pending, setPending] = useState(false);
  const [calibrating, setCalibrating] = useState(false);
  const [ambientEnvironment, setAmbientEnvironment] =
    useState<AmbientEnvironment | null>(null);
  const [level, setLevel] = useState(0);
  const [heard, setHeard] = useState<number | null>(null);
  const [micFrame, setMicFrame] = useState<MicFrameStatus | null>(null);
  const [calibration, setCalibration] = useState<MicCalibration>(() =>
    loadCalibration(),
  );
  const [devices, setDevices] = useState<AudioInputDevice[]>([]);
  const [midiStatus, setMidiStatus] = useState("");
  const alive = useRef(true);

  const refreshDevices = useCallback(async () => {
    const list = await listAudioInputDevices();
    if (alive.current) setDevices(list);
  }, []);

  const [midi] = useState(
    () =>
      new MidiInput(
        (n) => {
          if (!audio.playing) {
            setHeard(n);
            noteRef.current(n, "midi");
          }
        },
        (s) => {
          if (!audio.playing) heldRef.current?.(s);
        },
        setMidiStatus,
      ),
  );
  const [mic] = useState(
    () =>
      new MicrophoneInput(
        (n) => noteRef.current(n, "microphone"),
        (r, n) => {
          setLevel(r);
          setHeard(n);
        },
        () => audio.getBlockReason(),
        {
          calibration,
          onFrame: (frame) => {
            if (alive.current) setMicFrame(frame);
          },
        },
      ),
  );

  useEffect(() => {
    mic.setCalibration(calibration);
    saveCalibration(calibration);
  }, [calibration, mic]);

  useEffect(() => {
    alive.current = true;
    void refreshDevices();
    const md = typeof navigator !== "undefined" ? navigator.mediaDevices : undefined;
    const onDeviceChange = () => {
      void refreshDevices();
    };
    md?.addEventListener?.("devicechange", onDeviceChange);
    const hide = () => {
      mic.stop();
      setMicOn(false);
      setMicFrame(null);
      audio.stop();
      audio.setMetronome(null);
    };
    window.addEventListener("pagehide", hide);
    return () => {
      alive.current = false;
      md?.removeEventListener?.("devicechange", onDeviceChange);
      mic.stop();
      midi.dispose();
      audio.dispose();
      window.removeEventListener("pagehide", hide);
    };
  }, [audio, mic, midi, refreshDevices]);

  const manual = (n: number) => {
    if (audio.playing) return;
    void audio
      .tone(n)
      .catch(() =>
        setStatus("Ses çalınamadı. Tarayıcı ses ayarlarını kontrol edin."),
      );
    setHeard(n);
    noteRef.current(n, "screen");
  };
  const manualRef = useRef(manual);
  manualRef.current = manual;
  useEffect(() => {
    const keys: Record<string, number> = {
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
    const listener = (e: KeyboardEvent) => {
      if (
        e.repeat ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        (e.target instanceof HTMLElement &&
          (["INPUT", "SELECT", "BUTTON", "TEXTAREA"].includes(
            e.target.tagName,
          ) ||
            e.target.isContentEditable))
      )
        return;
      const n = keys[e.key.toLowerCase()];
      if (n !== undefined) {
        e.preventDefault();
        manualRef.current(n);
      }
    };
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  async function toggleMic() {
    if (micOn) {
      mic.stop();
      setMicOn(false);
      setLevel(0);
      setMicFrame(null);
      return;
    }
    setPending(true);
    try {
      await mic.start();
      if (alive.current) {
        setMicOn(mic.running);
        setStatus("Tek nota dinleniyor. Akustik akor doğrulaması yapılmaz.");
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

  return {
    audio,
    manual,
    status,
    setStatus,
    micOn,
    pending,
    calibrating,
    ambientEnvironment,
    level,
    heard,
    micFrame,
    calibration,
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
          </>
        )}
        <small>{t(i.midiStatus)}</small>
      </div>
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
        />
      )}
    </div>
  );
}
