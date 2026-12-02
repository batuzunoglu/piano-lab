import { t, useLocale } from "../i18n";
import { useEffect, useRef, useState } from "react";
import { PianoAudio } from "../audio";
import { MidiInput } from "../input/midi";
import { MicrophoneInput } from "../input/microphone";
import type { Evidence } from "../types";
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
  const [level, setLevel] = useState(0);
  const [heard, setHeard] = useState<number | null>(null);
  const [midiStatus, setMidiStatus] = useState("");
  const alive = useRef(true);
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
        () => audio.playing || performance.now() < audio.mutedUntil,
      ),
  );
  useEffect(() => {
    alive.current = true;
    const hide = () => {
      mic.stop();
      setMicOn(false);
      audio.stop();
      audio.setMetronome(null);
    };
    window.addEventListener("pagehide", hide);
    return () => {
      alive.current = false;
      mic.stop();
      midi.dispose();
      audio.dispose();
      window.removeEventListener("pagehide", hide);
    };
  }, [audio, mic, midi]);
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
      return;
    }
    setPending(true);
    try {
      await mic.start();
      if (alive.current) {
        setMicOn(mic.running);
        setStatus("Tek nota dinleniyor. Akustik akor doğrulaması yapılmaz.");
      }
    } catch (e) {
      if (alive.current) setStatus((e as Error).message);
    } finally {
      if (alive.current) setPending(false);
    }
  }
  return {
    audio,
    manual,
    status,
    setStatus,
    micOn,
    pending,
    level,
    heard,
    toggleMic,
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
  return (
    <div className="input-section">
      <div className="toolbar">
        <button
          onClick={i.toggleMic}
          disabled={i.pending}
          className={i.micOn ? "active" : ""}
        >
          {i.pending
            ? t("İzin bekleniyor…")
            : i.micOn
              ? t("■ Mikrofonu kapat")
              : t("◉ Mikrofonu aç")}
        </button>
        <button onClick={() => void i.midi.connect()}>{t("MIDI bağla")}</button>
        {i.micOn && (
          <meter
            aria-label={t("Mikrofon seviyesi")}
            min={0}
            max={0.15}
            value={i.level}
          />
        )}
        <small>{t(i.midiStatus)}</small>
      </div>
      <p className="small" role="status">
        {t(i.status)}
      </p>
    </div>
  );
}
