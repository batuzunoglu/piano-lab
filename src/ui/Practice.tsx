import { t, useLocale, pieceName } from "../i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Piece, HandChoice, Evidence, NoteEvent } from "../types";
import {
  initialPractice,
  press,
  move,
  selectEvents,
  playbackEvents,
} from "../practice";
import { label, english, fingerNames } from "../theory";
import { evidenceLabel } from "../persistence";
import { PracticeRoll } from "./PracticeRoll";
import { exerciseRange } from "./pianoGeometry";
import { useInstruments, InputControls } from "./useInstruments";
import { QUALITY_LABEL } from "./MicCalibrationPanel";
export interface SessionProps {
  onComplete: (
    id: string,
    hand: HandChoice,
    evidence: Evidence,
    correct: number,
    attempts: number,
  ) => void;
  onActivity: () => void;
}
export function Practice({
  piece,
  onComplete,
  onActivity,
  onNext,
  bestScores,
  onBest,
}: {
  piece: Piece;
  onNext?: () => void;
  bestScores: Record<string, number>;
  onBest: (key: string, value: number) => void;
} & SessionProps) {
  useLocale();
  const [hand, setHand] = useState<HandChoice>(
    piece.defaultHand ?? (piece.events.some((e) => e.hand === "R") ? "R" : "L"),
  );
  const [state, setState] = useState(initialPractice);
  const stateRef = useRef(state);
  const [bpm, setBpm] = useState(80),
    [metro, setMetro] = useState(false),
    [names, setNames] = useState(true),
    [, setDemo] = useState<number | null>(null),
    [playing, setPlaying] = useState(false);
  const [rollRun, setRollRun] = useState(0);
  const [demoEvents, setDemoEvents] = useState<NoteEvent[]>([]);
  const saved = useRef(false);
  const events = useMemo(() => selectEvents(piece.events, hand), [piece, hand]);
  const current = events[state.position];
  const input = useInstruments((n, source) => {
    onActivity();
    const next = press(stateRef.current, events, n, source);
    stateRef.current = next;
    setState(next);
    onBest(piece.id + ":" + hand, next.correct);
    if (next.completed && !saved.current) {
      saved.current = true;
      onComplete(piece.id, hand, next.evidence, next.correct, next.attempts);
    }
  });
  function stop() {
    input.audio.stop();
    setPlaying(false);
    setDemo(null);
    setRollRun((n) => n + 1);
  }
  function reset() {
    stop();
    saved.current = false;
    const s = initialPractice();
    stateRef.current = s;
    setState(s);
  }
  useEffect(() => {
    input.audio.setMetronome(metro ? bpm : null);
    return () => input.audio.setMetronome(null);
  }, [metro, bpm, input.audio]);
  async function listen() {
    if (playing) {
      stop();
      return;
    }
    setPlaying(true);
    const chosen = events.slice(
      state.position < events.length ? state.position : 0,
    );
    const sequence = playbackEvents(
      chosen,
      piece.kind === "lesson" && hand === "all",
    );
    setDemoEvents(sequence);
    try {
      await input.audio.play(
        sequence,
        bpm,
        (n) => {
          setDemo(n);
          if (n === null) {
            setPlaying(false);
            setRollRun((r) => r + 1);
          }
        },
        2,
      );
    } catch {
      input.setStatus("Ses yüklenemedi. Tekrar deneyin.");
      setPlaying(false);
    }
  }
  const range = exerciseRange(piece.events);
  return (
    <>
      <div className="page-heading">
        <div>
          <span className="eyebrow">
            {piece.kind === "lesson"
              ? t("ADIM ADIM TEKNİK")
              : t("PARÇA ÇALIŞMASI")}
          </span>
          <h1>{pieceName(piece)}</h1>
          <p>{t(piece.desc)}</p>
        </div>
        <span className="pill">{t("Bekleme modu")}</span>
      </div>
      <section className="practice-guide">
        <div>
          <span className="eyebrow">{t("BUGÜNKÜ HEDEFİN")}</span>
          <h2>
            {piece.kind === "lesson"
              ? t("Rahatla, dinle, sonra sen çal.")
              : t("Önce bir el, sonra diğeri.")}
          </h2>
          <p>
            {(piece.guide ? t(piece.guide) : undefined) ??
              t(
                "Sağ ve sol eli ayrı ayrı çalış. İçe aktarılan notaların parmak numaraları belirtilmez.",
              )}
          </p>
          <p className="tip">
            {t("✦")}{" "}
            {(piece.tip ? t(piece.tip) : undefined) ??
              t("Yavaş tempoda başla; zorlandığın bölümü tekrar et.")}
          </p>
        </div>
        <div className="finger-guide" aria-label={t("Parmak rehberi")}>
          <span>{current?.hand === "L" ? t("SOL EL") : t("SAĞ EL")}</span>
          <div className="fingers">
            {[1, 2, 3, 4, 5].map((f) => (
              <b key={f} className={f === current?.f ? "selected" : ""}>
                {f}
              </b>
            ))}
          </div>
          <small>
            {current?.f
              ? t(fingerNames[current.f])
              : t("Parmak seçimi serbest")}
          </small>
        </div>
      </section>
      <section className="card practice-card">
        <div className="toolbar">
          <label>
            {t("El seçimi")}
            <select
              aria-label={t("El seçimi")}
              value={hand}
              onChange={(e) => {
                setHand(e.target.value as HandChoice);
                reset();
              }}
            >
              <option
                value="R"
                disabled={!piece.events.some((e) => e.hand === "R")}
              >
                {t("Sağ el")}
              </option>
              <option
                value="L"
                disabled={!piece.events.some((e) => e.hand === "L")}
              >
                {t("Sol el")}
              </option>
              <option
                value="all"
                disabled={
                  !piece.events.some((e) => e.hand === "R") ||
                  !piece.events.some((e) => e.hand === "L")
                }
              >
                {t("İki el · sırayla")}
              </option>
            </select>
          </label>
          <button onClick={reset}>{t("↻ Baştan")}</button>
          <button
            aria-label={t("Önceki nota")}
            disabled={state.position === 0 || playing}
            onClick={() => {
              const s = move(stateRef.current, -1, events.length);
              stateRef.current = s;
              setState(s);
            }}
          >
            {t("←")}
          </button>
          <button
            aria-label={t("Notayı atla")}
            disabled={state.position >= events.length || playing}
            onClick={() => {
              const s = move(stateRef.current, 1, events.length);
              stateRef.current = s;
              setState(s);
            }}
          >
            {t("→")}
          </button>
          <button className="primary" onClick={listen}>
            {playing ? t("■ Durdur") : t("▶ Dinle / izle")}
          </button>
        </div>
        <div className="practice-metrics">
          <div>
            <small>{t("Çalman gereken")}</small>
            <strong data-testid="target-note">
              {current ? label(current.n) : t("✓ Bitti")}
            </strong>
            <span>
              {current
                ? t("{0} · {1} vuruş", english(current.n), current.d)
                : state.completed
                  ? t(evidenceLabel[state.evidence])
                  : t("Atlanan notaları tekrar çalış.")}
            </span>
          </div>
          <div>
            <small>{t("Algılanan nota")}</small>
            <strong>{input.heard !== null ? label(input.heard) : "—"}</strong>
            {input.micOn && input.micFrame ? (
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
              <span>{t("Mikrofon yalnızca tek nota")}</span>
            )}
          </div>
          <div>
            <small>{t("İlerlemen")}</small>
            <strong>
              {state.position}
              <em>
                {t(" / ")}
                {events.length}
              </em>
            </strong>
            <span>
              {state.attempts
                ? Math.round((100 * state.correct) / state.attempts)
                : 0}
              {t("% nota doğruluğu · ritim ölçülmez")}
            </span>
            <span>
              {t("En iyi: ")}
              {bestScores[piece.id + ":" + hand] ?? 0}
              {t(" nota")}
            </span>
          </div>
        </div>
        <progress
          className="progress"
          max={events.length || 1}
          value={state.position}
          aria-label={t("Alıştırma ilerlemesi")}
        />
        <PracticeRoll
          key={hand + ":" + rollRun}
          events={events}
          position={state.position}
          bpm={bpm}
          range={range}
          playing={playing}
          audio={input.audio}
          demoEvents={demoEvents}
          accepted={state.heard !== null && !state.wrong ? [state.heard] : []}
          wrong={state.wrong ? state.heard : null}
          pressed={input.pressed}
          onNote={input.manual}
          onNoteUp={input.noteUp}
          showNames={names}
        />
        <div className="legend">
          <span>{t("● Hedef")}</span>
          <span>{t("● Kabul edilen")}</span>
          <span>{t("● Tekrar dene")}</span>
        </div>
        <p className={`feedback ${state.wrong ? "error" : ""}`} role="status">
          {state.wrong
            ? t(
                "{0} çalındı. Hedef {1}; bir daha dene.",
                label(state.heard!),
                current ? label(current.n) : "",
              )
            : state.completed
              ? t("Çalışma kaydedildi. Ellerini gevşet ve kısa bir mola ver.")
              : playing
                ? t("Örneği dinle; bittiğinde sıra sende.")
                : input.micOn && input.micFrame?.clipping
                  ? t(
                      "Giriş seviyesi çok yüksek (kırpılma). Mikrofondan biraz uzaklaş.",
                    )
                  : input.micOn && input.micFrame?.uncertain
                    ? t(
                        "Ses net algılanamadı — tek nota çalın veya mikrofona yaklaşın.",
                      )
                    : t("Hazırsan yeşil notayı çal. Acele etmene gerek yok.")}
        </p>
        <div className="toolbar">
          <button
            disabled={!current || playing}
            onClick={() =>
              void input.audio
                .tone(current.n, 0.65)
                .catch(() => input.setStatus(t("Ses çalınamadı.")))
            }
          >
            {t("♪ Notayı dinle")}
          </button>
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
            "A S D F G H J K = Do4–Do5 · W E T Y U = diyezler. Tekrarlanan notalarda tuşu bırakıp yeniden bas. Ses cihazında işlenir.",
          )}
        </p>
        {onNext && <button onClick={onNext}>{t("Sonraki ders →")}</button>}
      </section>
    </>
  );
}
