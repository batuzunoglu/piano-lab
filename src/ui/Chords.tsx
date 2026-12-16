import { t, useLocale } from "../i18n";
import { useEffect, useRef, useState } from "react";
import { chordLessons, qualities, roots } from "../curriculum";
import { chord, label } from "../theory";
import type { Quality, Hand, Evidence } from "../types";
import { heldChord, weakerEvidence } from "../practice";
import {
  analyzeChordMatch,
  SimultaneousChordGate,
  type ChordGateRejectionReason,
} from "../practice/chordFeedback";
import type { PolyphonicMicStatus } from "../input/microphone";
import { defaultRecognitionConfig } from "../input/recognitionConfig";
import { Piano } from "./Piano";
import { useInstruments, InputControls } from "./useInstruments";
import type { SessionProps } from "./Practice";
export function Chords({
  lessonIndex,
  onComplete,
  onActivity,
}: { lessonIndex: number } & SessionProps) {
  useLocale();
  const lesson = chordLessons[lessonIndex];
  const [step, setStep] = useState(0),
    [root, setRoot] = useState(0),
    [quality, setQuality] = useState<Quality>("maj"),
    [inversion, setInversion] = useState(0),
    [hand, setHand] = useState<Hand>(lesson.hand ?? "R");
  const [mode, setMode] = useState("learn"),
    [method, setMethod] = useState("arp"),
    [revealed, setRevealed] = useState(false),
    [position, setPosition] = useState(0),
    [finished, setFinished] = useState(false),
    [held, setHeld] = useState<Set<number>>(new Set()),
    [wrong, setWrong] = useState<number | null>(null),
    [feedback, setFeedback] = useState(
      "Akoru dinle, sonra seslerini sırayla çal.",
    ),
    [bpm, setBpm] = useState(80),
    [metro, setMetro] = useState(false),
    [courseDone, setCourseDone] = useState(false);
  const progress = useRef({
    pos: 0,
    finished: false,
    evidence: "midi" as Evidence,
    correct: 0,
    attempts: 0,
  });
  const spec = lesson.steps?.[step] ?? { r: root, q: quality, i: inversion };
  const c = chord(spec.r, spec.q, spec.i, hand);
  const visible = mode === "learn" || revealed || finished;
  const targetMidis = c.notes.map((x) => x.n);
  const methodRef = useRef(method);
  methodRef.current = method;
  const targetMidisRef = useRef(targetMidis);
  targetMidisRef.current = targetMidis;
  const chordGateRef = useRef(new SimultaneousChordGate());
  const recognitionConfigRef = useRef(defaultRecognitionConfig());
  const handlePolyFrameRef = useRef<(frame: PolyphonicMicStatus) => void>(
    () => {},
  );
  const [polyGateReason, setPolyGateReason] =
    useState<ChordGateRejectionReason>("idle");
  function finish(evidence: Evidence) {
    if (progress.current.finished) return;
    progress.current.finished = true;
    progress.current.evidence = weakerEvidence(
      progress.current.evidence,
      evidence,
    );
    setFinished(true);
    setFeedback(
      evidence === "self"
        ? "Öz değerlendirme: otomatik ses doğrulaması yapılmadı."
        : "Bu akor tamamlandı. Bir sonraki adıma hazırsın.",
    );
    if (!lesson.steps)
      onComplete(
        "explorer",
        hand,
        progress.current.evidence,
        progress.current.correct,
        progress.current.attempts,
      );
  }
  const input = useInstruments(
    (n, source) => {
      if (method !== "arp" || progress.current.finished) return;
      onActivity();
      progress.current.attempts++;
      if (n === c.notes[progress.current.pos]?.n) {
        progress.current.pos++;
        progress.current.correct++;
        progress.current.evidence = weakerEvidence(
          progress.current.evidence,
          source,
        );
        setPosition(progress.current.pos);
        setWrong(null);
        if (progress.current.pos === c.notes.length) finish(source);
        else setFeedback("Doğru! Sıradaki sesi çal.");
      } else {
        setWrong(n);
        setFeedback("Bu nota akorun sıradaki sesi değil. Tekrar dene.");
      }
    },
    (s) => {
      setHeld(s);
      if (method !== "block" || progress.current.finished) return;
      onActivity();
      if (
        heldChord(
          c.notes.map((x) => x.n),
          s,
        )
      ) {
        progress.current.attempts += c.notes.length;
        progress.current.correct += c.notes.length;
        finish("midi");
      } else if ([...s].some((n) => !c.notes.some((x) => x.n === n))) {
        progress.current.attempts++;
        setFeedback("Fazladan nota var. Tuşları bırakıp yeniden dene.");
      }
    },
    {
      onPolyphonicFrame: (frame) => {
        handlePolyFrameRef.current(frame);
      },
    },
  );
  recognitionConfigRef.current = input.recognitionConfig;
  const polyAnalysis =
    method === "acoustic-poly"
      ? analyzeChordMatch(targetMidis, input.polyNotes)
      : null;
  const { clearPolyphonicDetections, setPolyphonicExperimental } = input;
  const prevPolyExpRef = useRef(input.polyphonicExperimental);

  useEffect(() => {
    // Keep method and mic beta toggle synchronized when user switches either control
    if (prevPolyExpRef.current !== input.polyphonicExperimental) {
      prevPolyExpRef.current = input.polyphonicExperimental;
      if (!input.polyphonicExperimental && method === "acoustic-poly") {
        setMethod("arp");
      } else if (input.polyphonicExperimental && method === "arp") {
        setMethod("acoustic-poly");
      }
    }
  }, [input.polyphonicExperimental, method]);

  const handleMethodChange = (nextMethod: string) => {
    setMethod(nextMethod);
    const nextPoly = nextMethod === "acoustic-poly";
    prevPolyExpRef.current = nextPoly;
    setPolyphonicExperimental(nextPoly, { persist: false });
    restart();
  };

  // Advance simultaneous-chord acceptance gate without resetting tracker attack history
  useEffect(() => {
    chordGateRef.current.advanceGroup(performance.now());
    setPolyGateReason("idle");
    clearPolyphonicDetections(false);
  }, [
    lessonIndex,
    step,
    spec.r,
    spec.q,
    spec.i,
    hand,
    method,
    clearPolyphonicDetections,
  ]);

  handlePolyFrameRef.current = (frame: PolyphonicMicStatus) => {
    if (
      methodRef.current !== "acoustic-poly" ||
      progress.current.finished ||
      frame.blockedReason !== null
    ) {
      return;
    }
    const cfg = recognitionConfigRef.current;
    const minConfidence =
      frame.activeEngine === "pitchplease-piano"
        ? cfg.pitchPleaseMinConfidence
        : cfg.dspMinConfidence;
    const ev = chordGateRef.current.evaluate(
      targetMidisRef.current,
      frame.detectedNotes,
      frame.timeMs,
      {
        minConfidence,
        maxOnsetSpreadMs: cfg.maxOnsetSpreadMs,
        minHoldFrames: cfg.minHoldFrames,
        minHoldMs: cfg.minHoldMs,
        ignoreSustainedTailExtra: cfg.ignoreSustainedTailExtra,
        sustainedTailGraceMs: cfg.sustainedTailGraceMs,
      },
    );
    setPolyGateReason(ev.reason);
    if (ev.reason === "arpeggio-spread") {
      setFeedback("Notaları sırayla değil aynı anda bas.");
    } else if (
      ev.reason === "stale-notes" ||
      ev.reason === "already-consumed"
    ) {
      setFeedback("Önceki tuşları bırakıp akoru yeniden bas.");
    } else if (ev.reason === "extra") {
      setFeedback("Fazladan nota var. Tuşları bırakıp yeniden dene.");
    }
    if (ev.accepted) {
      onActivity();
      chordGateRef.current.advanceGroup(frame.timeMs, ev.acceptedAttackIds);
      progress.current.attempts += targetMidisRef.current.length;
      progress.current.correct += targetMidisRef.current.length;
      finish("microphone");
    }
  };

  function reset() {
    input.audio.stop();
    chordGateRef.current.reset(performance.now(), { clearConsumed: true });
    setPolyGateReason("idle");
    clearPolyphonicDetections(false);
    progress.current.pos = 0;
    progress.current.finished = false;
    setPosition(0);
    setFinished(false);
    setHeld(new Set());
    setWrong(null);
    setRevealed(false);
    setFeedback("Yeni deneme. Ellerini rahat bırak ve başla.");
  }
  function restart() {
    reset();
    setStep(0);
    setCourseDone(false);
    progress.current = {
      pos: 0,
      finished: false,
      evidence: "midi",
      correct: 0,
      attempts: 0,
    };
  }
  useEffect(() => {
    input.audio.setMetronome(metro ? bpm : null);
    return () => input.audio.setMetronome(null);
  }, [metro, bpm, input.audio]);
  function next() {
    if (!lesson.steps || !finished || courseDone) return;
    if (step === lesson.steps.length - 1) {
      onComplete(
        "chord-" + lessonIndex,
        hand,
        progress.current.evidence,
        progress.current.correct,
        progress.current.attempts,
      );
      setCourseDone(true);
      setFeedback("Tebrikler! Akor dersi kaydedildi.");
    } else {
      reset();
      setStep(step + 1);
    }
  }
  async function play(arp: boolean) {
    try {
      await input.audio.play(
        c.notes.map((x, i) => ({
          n: x.n,
          t: arp ? i * 0.5 : 0,
          d: arp ? 1 : 2,
          hand,
          f: x.f,
        })),
        bpm,
      );
    } catch {
      input.setStatus("Ses yüklenemedi. Tekrar deneyin.");
    }
  }
  return (
    <>
      <div className="page-heading">
        <div>
          <span className="eyebrow">
            {lesson.steps
              ? t("AKOR OKULU · {0} / 8", lessonIndex + 1)
              : t("108 AKOR · SINIRSIZ KEŞİF")}
          </span>
          <h1>{t(lesson.title)}</h1>
          <p>{t(lesson.text)}</p>
        </div>
        <span className="pill">
          {lesson.steps
            ? t("{0} / {1} adım", step + 1, lesson.steps.length)
            : t("Serbest çalışma")}
        </span>
      </div>
      <div className="practice-guide">
        <p>
          {t("✦ ")}
          {t(lesson.tip)}
        </p>
      </div>
      <section className="card practice-card">
        <div className="chord-controls">
          <label>
            {t("Kök nota")}
            <select
              value={spec.r}
              disabled={!!lesson.steps}
              onChange={(e) => {
                setRoot(+e.target.value);
                reset();
              }}
            >
              {roots.map((r, i) => (
                <option key={r} value={i}>
                  {r}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t("Akor türü")}
            <select
              value={spec.q}
              disabled={!!lesson.steps}
              onChange={(e) => {
                setQuality(e.target.value as Quality);
                setInversion(0);
                reset();
              }}
            >
              {Object.entries(qualities).map(([q, qualityType]) => (
                <option key={q} value={q}>
                  {t(qualityType.label)}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t("Çevrim")}
            <select
              value={spec.i}
              disabled={!!lesson.steps}
              onChange={(e) => {
                setInversion(+e.target.value);
                reset();
              }}
            >
              {qualities[spec.q].intervals.map((_, i) => (
                <option key={i} value={i}>
                  {i ? t("{0}. çevrim", i) : t("Kök konumu")}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t("El ve oktav")}
            <select
              value={hand}
              onChange={(e) => {
                setHand(e.target.value as Hand);
                restart();
              }}
            >
              <option value="R">{t("Sağ el · 4. oktav")}</option>
              <option value="L">{t("Sol el · 3. oktav")}</option>
            </select>
          </label>
          <label>
            {t("Çalışma modu")}
            <select
              value={mode}
              onChange={(e) => {
                setMode(e.target.value);
                restart();
              }}
            >
              <option value="learn">{t("Öğren · notaları göster")}</option>
              <option value="quiz">{t("Kendini test et")}</option>
            </select>
          </label>
          <label>
            {t("Giriş yöntemi")}
            <select
              value={method}
              onChange={(e) => handleMethodChange(e.target.value)}
            >
              <option value="arp">{t("Mikrofon / ekran · sırayla")}</option>
              <option value="acoustic-poly">
                {t("Mikrofon · deneysel akorlar")}
              </option>
              <option value="block">{t("MIDI · eşzamanlı")}</option>
              <option value="self">{t("Akustik · öz değerlendirme")}</option>
            </select>
          </label>
        </div>
        <div className="chord-display">
          <div>
            <span className="eyebrow">{c.type.formula}</span>
            <h2>
              {c.name}
              <small>{t(c.type.label)}</small>
            </h2>
            <p>{t(c.type.desc)}</p>
          </div>
          <div className="chord-notes">
            {c.notes.map((n, i) => (
              <div
                key={n.n}
                className={
                  i < position || held.has(n.n) || finished ? "hit" : ""
                }
              >
                <strong>
                  {visible ? n.name : i < position ? n.name : "?"}
                </strong>
                <small>
                  {visible ? t("Parmak {0}", n.f) : t("Notayı bul")}
                </small>
              </div>
            ))}
          </div>
        </div>
        <div className="toolbar">
          <button className="primary" onClick={() => void play(false)}>
            {t("♪ Akoru dinle")}
          </button>
          <button onClick={() => void play(true)}>{t("♪ Arpeji dinle")}</button>
          <button onClick={() => input.audio.stop()}>{t("■ Durdur")}</button>
          {!visible && (
            <button onClick={() => setRevealed(true)}>
              {t("Notaları göster")}
            </button>
          )}
        </div>
        <Piano
          fingers={
            visible ? Object.fromEntries(c.notes.map((n) => [n.n, n.f])) : {}
          }
          lo={hand === "R" ? 60 : 48}
          hi={Math.max(
            hand === "R" ? 84 : 72,
            Math.ceil(c.notes.at(-1)!.n / 12) * 12,
          )}
          target={visible ? c.notes.map((x) => x.n) : []}
          accepted={
            method === "block"
              ? [...held]
              : method === "acoustic-poly"
                ? (polyAnalysis?.matched ?? [])
                : c.notes.slice(0, position).map((x) => x.n)
          }
          wrong={
            method === "acoustic-poly" ? (polyAnalysis?.extra[0] ?? null) : wrong
          }
          pressed={input.pressed}
          onNote={input.manual}
          onNoteUp={input.noteUp}
        />
        <p className="feedback" role="status">
          {t(feedback)}
        </p>
        {method === "acoustic-poly" && polyAnalysis && (
          <div
            className="poly-feedback"
            data-testid="poly-chord-feedback"
          >
            <div className="poly-feedback-head">
              <span className="pill warn">
                {t("Deneysel · doğrulanmamış tahmin")}
              </span>
              <span className="pill">
                {input.activePolyphonicEngine === "pitchplease-piano"
                  ? t("Motor: PitchPlease")
                  : t("Motor: Yerleşik DSP")}
              </span>
              {polyAnalysis.identifiedChord && (
                <strong>
                  {t("Algılanan akor: {0}", polyAnalysis.identifiedChord)}
                </strong>
              )}
              {polyGateReason === "arpeggio-spread" && (
                <small>{t("Ayrı vurulan arpej — birlikte bas")}</small>
              )}
              {(polyGateReason === "stale-notes" ||
                polyGateReason === "already-consumed") && (
                <small>{t("Önceki akor kalıntısı — yeniden bas")}</small>
              )}
              {polyAnalysis.detectedMidis.length > 0 && (
                <small>
                  {t(
                    "%{0} güven",
                    Math.round(polyAnalysis.avgConfidence * 100),
                  )}
                </small>
              )}
            </div>
            <div className="poly-feedback-rows">
              <span>
                {t("Eşleşen:")}{" "}
                {polyAnalysis.matched.length
                  ? polyAnalysis.matched.map((m) => label(m)).join(" · ")
                  : "—"}
              </span>
              <span>
                {t("Eksik:")}{" "}
                {polyAnalysis.missing.length
                  ? polyAnalysis.missing.map((m) => label(m)).join(" · ")
                  : "—"}
              </span>
              <span>
                {t("Fazla:")}{" "}
                {polyAnalysis.extra.length
                  ? polyAnalysis.extra.map((m) => label(m)).join(" · ")
                  : "—"}
              </span>
            </div>
            <div className="toolbar">
              {!input.micOn && (
                <button
                  type="button"
                  className="primary"
                  onClick={() => void input.toggleMic()}
                >
                  {t("◉ Mikrofonu aç")}
                </button>
              )}
              <button
                type="button"
                onClick={() => handleMethodChange("arp")}
              >
                {t("Arpej moduna geç")}
              </button>
              <button
                type="button"
                onClick={() => handleMethodChange("self")}
              >
                {t("Öz değerlendirmeye geç")}
              </button>
            </div>
          </div>
        )}
        <div className="toolbar">
          <span className="pill">
            {finished
              ? t("✓ Akor tamamlandı")
              : method === "arp"
                ? t("{0} / {1} ses", position, c.notes.length)
                : method === "acoustic-poly"
                  ? t("Akustik akor · deneysel")
                  : method === "self"
                    ? t("Öz değerlendirme")
                    : t("MIDI notalarını birlikte bas")}
          </span>
          <button onClick={reset} disabled={courseDone}>
            {t("↻ Tekrar")}
          </button>
          {method === "self" && (
            <button
              disabled={finished}
              onClick={() => {
                onActivity();
                finish("self");
              }}
            >
              {t("✓ Çaldım · öz değerlendirme")}
            </button>
          )}
          {lesson.steps && (
            <button
              className="primary"
              disabled={!finished || courseDone}
              onClick={next}
            >
              {courseDone
                ? t("✓ Ders kaydedildi")
                : step === lesson.steps.length - 1
                  ? t("Dersi bitir")
                  : t("Sonraki akor →")}
            </button>
          )}
        </div>
        {lesson.steps && (
          <div className="step-chips">
            {lesson.steps.map((s, i) => (
              <span key={i} className={step === i ? "current" : ""}>
                {i < step ? "✓ " : ""}
                {roots[s.r]}
                {qualities[s.q].suffix}
                {s.i ? t(" / {0}. ç.", s.i) : ""}
              </span>
            ))}
          </div>
        )}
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
        </div>
        <InputControls instruments={input} />
        <p className="small">
          {t(
            "Mikrofon yalnızca tek tek çalınan notaları tahmin eder. Akustik eşzamanlı akorlar otomatik doğrulanmaz. MIDI kontrolü nota kümesini doğrular; zamanlama ve teknik ölçülmez. Parmak numaraları öneridir.",
          )}
        </p>
      </section>
    </>
  );
}
