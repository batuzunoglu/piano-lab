import { t, useLocale } from "../i18n";
import { useEffect, useState } from "react";
import { label } from "../theory";
import { identifyChordName } from "../practice/chordFeedback";
import { Piano } from "./Piano";
import { InputControls, useInstruments } from "./useInstruments";
import { QUALITY_LABEL } from "./MicCalibrationPanel";

const RANGES = [
  { id: "low", lo: 36, hi: 72, label: "Do2–Do5 (3 oktav)" },
  { id: "mid", lo: 48, hi: 84, label: "Do3–Do6 (3 oktav)" },
  { id: "high", lo: 60, hi: 96, label: "Do4–Do7 (3 oktav)" },
] as const;

export function FreePlay({ onActivity }: { onActivity: () => void }) {
  useLocale();
  const [rangeId, setRangeId] = useState<(typeof RANGES)[number]["id"]>("mid");
  const [octaveOffset, setOctaveOffset] = useState(0);
  const [names, setNames] = useState(true);
  const [metro, setMetro] = useState(false);
  const [bpm, setBpm] = useState(80);
  const [lastNotes, setLastNotes] = useState<number[]>([]);

  const input = useInstruments(
    (n) => {
      onActivity();
      setLastNotes((prev) => [...prev.slice(-7), n]);
    },
    undefined,
    { octaveOffset, enableSpaceSustain: true },
  );

  useEffect(() => {
    input.audio.setMetronome(metro ? bpm : null);
    return () => input.audio.setMetronome(null);
  }, [metro, bpm, input.audio]);

  const activeRange = RANGES.find((r) => r.id === rangeId) ?? RANGES[1];

  return (
    <>
      <div className="page-heading">
        <div>
          <span className="eyebrow">{t("DERS OLMADAN ÇAL")}</span>
          <h1>{t("Serbest piyano stüdyosu.")}</h1>
          <p>
            {t(
              "Tuşlara basılı tut, akorlar dene ve boşluk tuşuyla sustain pedalını kullan.",
            )}
          </p>
        </div>
        <span className="pill" data-testid="freeplay-sustain-pill">
          {input.sustainOn ? t("Sustain pedalı: açık") : t("Sustain pedalı: kapalı")}
        </span>
      </div>

      <section className="card practice-card">
        <div className="toolbar">
          <label>
            {t("Klavye aralığı")}
            <select
              aria-label={t("Klavye aralığı")}
              value={rangeId}
              onChange={(e) =>
                setRangeId(e.target.value as (typeof RANGES)[number]["id"])
              }
            >
              {RANGES.map((r) => (
                <option key={r.id} value={r.id}>
                  {t(r.label)}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t("Bilgisayar klavyesi oktavı")}
            <select
              aria-label={t("Bilgisayar klavyesi oktavı")}
              value={octaveOffset}
              onChange={(e) => setOctaveOffset(Number(e.target.value))}
            >
              <option value={-1}>{t("3. oktav (Do3–Do4)")}</option>
              <option value={0}>{t("4. oktav (Do4–Do5)")}</option>
              <option value={1}>{t("5. oktav (Do5–Do6)")}</option>
            </select>
          </label>
          <button type="button" onClick={input.releaseAllNotes}>
            {t("Tüm sesleri sustur")}
          </button>
        </div>

        <div className="practice-metrics">
          <div>
            <small>{t("Basılı tuşlar")}</small>
            <strong data-testid="freeplay-held">
              {input.pressed.length
                ? input.pressed.map((n) => label(n)).join(" · ")
                : "—"}
            </strong>
            <span>
              {input.sustainOn
                ? t("Pedal basılı — bırakılan sesler uzar")
                : t("Doğal piyano sönümü · bırakınca susar")}
            </span>
          </div>
          <div>
            <small>{t("Algılanan nota")}</small>
            <strong data-testid="freeplay-detected">
              {input.polyphonicExperimental && input.micOn && input.polyNotes.length
                ? input.polyNotes.map((d) => label(d.midi)).join(" · ")
                : input.heard !== null
                  ? label(input.heard)
                  : "—"}
            </strong>
            {input.micOn && input.polyphonicExperimental ? (
              <span className="mic-telemetry">
                {input.polyNotes.length
                  ? (identifyChordName(input.polyNotes.map((d) => d.midi)) ??
                    t("Deneysel çoklu nota"))
                  : t("Deneysel akor modu")}
              </span>
            ) : input.micOn && input.micFrame ? (
              <span className="mic-telemetry">
                {input.micFrame.detectedMidi !== null
                  ? t(
                      "%{0} güven · {1}",
                      Math.round(input.micFrame.confidence * 100),
                      Math.abs(input.micFrame.cents ?? 0) <= 5
                        ? t("Akortlu")
                        : `${(input.micFrame.cents ?? 0) > 0 ? "+" : ""}${input.micFrame.cents} cent`,
                    )
                  : t(
                      QUALITY_LABEL[
                        input.micFrame.clipping
                          ? "clipping"
                          : input.micFrame.inputQuality
                      ],
                    )}
              </span>
            ) : (
              <span>{t("Ekran, klavye, MIDI veya mikrofon")}</span>
            )}
          </div>
          <div>
            <small>{t("Son çalınanlar")}</small>
            <strong className="freeplay-trail">
              {lastNotes.length ? lastNotes.map((n) => label(n)).join(" ") : "—"}
            </strong>
            <span>{t("İlerleme kaydı yazılmaz; çalışma süresi sayılır.")}</span>
          </div>
        </div>

        <Piano
          lo={activeRange.lo}
          hi={activeRange.hi}
          pressed={input.pressed}
          accepted={input.pressed}
          onNote={input.manual}
          onNoteUp={input.noteUp}
          showNames={names}
        />

        <p className="feedback" role="status">
          {input.micOn && input.micFrame?.clipping
            ? t(
                "Giriş seviyesi çok yüksek (kırpılma). Mikrofondan biraz uzaklaş.",
              )
            : input.micOn && input.micFrame?.uncertain
              ? t(
                  "Ses net algılanamadı — tek nota çalın veya mikrofona yaklaşın.",
                )
              : t(
                  "İstediğin notaları veya akorları çal. Boşluk tuşu sustain pedalını tutar.",
                )}
        </p>

        <div className="toolbar">
          <button
            className={metro ? "active" : ""}
            onClick={() => setMetro(!metro)}
          >
            {t("Metronom: ")}
            {metro ? t("açık") : t("kapalı")}
          </button>
          <label className="tempo">
            {t("Tempo · ")}
            {bpm}
            {t(" BPM")}
            <input
              aria-label="Tempo"
              type="range"
              min="40"
              max="160"
              step="5"
              value={bpm}
              onChange={(e) => setBpm(+e.target.value)}
            />
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={names}
              onChange={(e) => setNames(e.target.checked)}
            />
            {t("Nota isimleri")}
          </label>
        </div>

        <InputControls instruments={input} />
        <p className="small">
          {t(
            "A S D F G H J K · W E T Y U = seçili oktav. Boşluk = sustain pedalı. MIDI hız (velocity) ve CC64 pedalı desteklenir.",
          )}
        </p>
      </section>
    </>
  );
}
