import { useEffect, useMemo, useRef, useState } from "react";
import { t, useLocale } from "../i18n";
import { PianoAudio } from "../audio";
import { getModuleById } from "../academy/modules";
import type {
  AcademyCompletion,
  AcademyLesson as AcademyLessonType,
  LessonStep,
} from "../academy/types";
import type { Evidence, Piece } from "../types";
import { ChordBuilder } from "./ChordBuilder";
import { Practice, type PracticeSessionSummary } from "./Practice";
import { StaffNotation } from "./StaffNotation";

export function AcademyLesson({
  lesson,
  completedBefore,
  bestScores,
  onBest,
  onCompleteLesson,
  onActivity,
  onBack,
  onNextLesson,
}: {
  lesson: AcademyLessonType;
  completedBefore?: AcademyCompletion;
  bestScores: Record<string, number>;
  onBest: (key: string, value: number) => void;
  onCompleteLesson: (completion: AcademyCompletion) => void;
  onActivity: () => void;
  onBack: () => void;
  onNextLesson?: () => void;
}) {
  useLocale();
  const [stepIdx, setStepIdx] = useState(0);
  const [stepDone, setStepDone] = useState<Record<string, boolean>>({});
  const [lessonSaved, setLessonSaved] = useState(false);
  const [earSelected, setEarSelected] = useState<string | null>(null);
  const [earCorrect, setEarCorrect] = useState<boolean | null>(null);
  const [summary, setSummary] = useState<{
    evidence: Evidence;
    pitchAccuracy: number;
    rhythmAccuracy: number | null;
  }>({
    evidence: completedBefore?.evidence ?? "screen",
    pitchAccuracy: completedBefore?.pitchAccuracy ?? 100,
    rhythmAccuracy: completedBefore?.rhythmAccuracy ?? null,
  });

  const startedAtRef = useRef(Date.now());
  const previewAudio = useMemo(() => new PianoAudio(), []);

  useEffect(() => {
    setStepIdx(0);
    setStepDone({});
    setLessonSaved(false);
    setEarSelected(null);
    setEarCorrect(null);
    startedAtRef.current = Date.now();
    return () => {
      previewAudio.stop();
    };
  }, [lesson.id, previewAudio]);

  const moduleMeta = getModuleById(lesson.moduleId);
  const step: LessonStep | undefined = lesson.steps[stepIdx];
  const isLastStep = stepIdx >= lesson.steps.length - 1;

  function markStepDone(id: string) {
    setStepDone((prev) => ({ ...prev, [id]: true }));
  }

  function finishLesson(override?: Partial<typeof summary>) {
    const finalSummary = { ...summary, ...override };
    const durationSec = Math.max(
      10,
      Math.round((Date.now() - startedAtRef.current) / 1000),
    );
    const completion: AcademyCompletion = {
      lessonId: lesson.id,
      moduleId: lesson.moduleId,
      completedAt: new Date().toISOString(),
      evidence: finalSummary.evidence,
      pitchAccuracy: finalSummary.pitchAccuracy,
      rhythmAccuracy: finalSummary.rhythmAccuracy,
      durationSec,
    };
    setSummary(finalSummary);
    setLessonSaved(true);
    onCompleteLesson(completion);
  }

  function advanceOrFinish(override?: Partial<typeof summary>) {
    if (!step) return;
    markStepDone(step.id);
    if (isLastStep) {
      finishLesson(override);
    } else {
      setEarSelected(null);
      setEarCorrect(null);
      setStepIdx((i) => Math.min(lesson.steps.length - 1, i + 1));
    }
  }

  const practicePiece: Piece | null = useMemo(() => {
    if (!step?.events || step.events.length === 0) return null;
    const hasL = step.events.some((e) => e.hand === "L");
    const hasR = step.events.some((e) => e.hand === "R");
    return {
      id: `${lesson.id}:${step.id}`,
      name: step.title,
      desc: step.goal,
      level: moduleMeta?.title ?? lesson.moduleId,
      kind: "lesson",
      events: step.events,
      guide: step.body,
      tip: step.tip,
      defaultHand: hasL && hasR ? "all" : hasL ? "L" : "R",
    };
  }, [lesson.id, lesson.moduleId, moduleMeta?.title, step]);

  if (!step) return null;

  const isPracticeStep =
    (step.kind === "practice" ||
      step.kind === "warmup" ||
      step.kind === "rhythm") &&
    practicePiece !== null;

  return (
    <div className="academy-lesson" data-testid="academy-lesson">
      <div className="toolbar">
        <button type="button" onClick={onBack}>
          {t("← Akademiye dön")}
        </button>
        <span className="pill">
          {t("{0} · ~{1} dk", moduleMeta ? t(moduleMeta.title) : lesson.moduleId, lesson.estimatedMinutes)}
        </span>
        {completedBefore && (
          <span className="pill done-pill">
            {t("✓ Tamamlandı · %{0}", completedBefore.pitchAccuracy)}
          </span>
        )}
      </div>

      <div className="page-heading">
        <div>
          <span className="eyebrow">{t("AKADEMİ DERSİ")}</span>
          <h1>{t(lesson.title)}</h1>
          <p>{t(lesson.summary)}</p>
        </div>
        <span className="pill">
          {t("Adım {0} / {1}", stepIdx + 1, lesson.steps.length)}
        </span>
      </div>

      <section className="card objectives-card">
        <strong>{t("Ders hedefleri")}</strong>
        <ul>
          {lesson.objectives.map((obj) => (
            <li key={obj}>{t(obj)}</li>
          ))}
        </ul>
      </section>

      <nav className="stepper" aria-label={t("Ders adımları")}>
        {lesson.steps.map((s, idx) => (
          <button
            key={s.id}
            type="button"
            className={`step-pill ${idx === stepIdx ? "active" : ""} ${stepDone[s.id] ? "is-done" : ""}`}
            onClick={() => {
              setEarSelected(null);
              setEarCorrect(null);
              setStepIdx(idx);
            }}
          >
            {idx + 1}. {t(s.title)}
          </button>
        ))}
      </nav>

      <section className="card step-card">
        <div className="step-header">
          <span className="eyebrow">{t(step.kind.toUpperCase())}</span>
          <h2>{t(step.title)}</h2>
          <p>{t(step.body)}</p>
          <p className="tip">
            {t("Hedef:")} {t(step.goal)}
          </p>
        </div>

        {(step.kind === "concept" ||
          step.kind === "notation" ||
          step.kind === "review") && (
          <div className="step-content">
            {step.events && step.events.length > 0 && (
              <>
                <StaffNotation
                  events={step.events}
                  clef={step.clef ?? lesson.clef}
                  timeSignature={step.timeSignature ?? lesson.timeSignature}
                  keySignature={step.keySignature ?? lesson.keySignature}
                  showFingerings={!step.hideFingers}
                  showNoteNames={!step.hideNoteNames}
                />
                <div className="toolbar">
                  <button
                    type="button"
                    onClick={() => {
                      onActivity();
                      void previewAudio
                        .play(step.events!, 80)
                        .catch(() => {});
                    }}
                  >
                    {t("♪ Notasyonu dinle")}
                  </button>
                </div>
              </>
            )}

            <div className="toolbar">
              <button
                type="button"
                className="primary"
                onClick={() => advanceOrFinish()}
                data-testid="academy-step-next"
              >
                {isLastStep ? t("✓ Dersi tamamla") : t("Sonraki adım →")}
              </button>
            </div>
          </div>
        )}

        {step.kind === "ear" && step.earPrompt && (
          <div className="step-content" data-testid="ear-step">
            <div className="toolbar">
              <button
                type="button"
                className="primary"
                onClick={() => {
                  onActivity();
                  const ev = step.earPrompt!.targetMidis.map((n, i) => ({
                    n,
                    t: step.earPrompt!.sequential ? i * 0.75 : 0,
                    d: step.earPrompt!.sequential ? 0.75 : 1.5,
                    hand: "R" as const,
                    f: 1,
                  }));
                  void previewAudio.play(ev, 84).catch(() => {});
                }}
              >
                {t("♪ Ses örneğini dinle")}
              </button>
            </div>
            <div className="ear-choices">
              {step.earPrompt.choices.map((ch) => (
                <button
                  key={ch.id}
                  type="button"
                  className={earSelected === ch.id ? "active" : ""}
                  onClick={() => {
                    onActivity();
                    setEarSelected(ch.id);
                    const ok = ch.id === step.earPrompt!.correctChoiceId;
                    setEarCorrect(ok);
                    if (ok) markStepDone(step.id);
                  }}
                >
                  {t(ch.label)}
                </button>
              ))}
            </div>
            {earCorrect !== null && (
              <p className={`feedback ${earCorrect ? "" : "error"}`} role="status">
                {earCorrect
                  ? t("Doğru duydun! Devam edebilirsin.")
                  : `${t("Tekrar dinle.")} ${t(step.earPrompt.hint)}`}
              </p>
            )}
            <div className="toolbar">
              <button
                type="button"
                className="primary"
                disabled={!earCorrect}
                onClick={() => advanceOrFinish()}
              >
                {isLastStep ? t("✓ Dersi tamamla") : t("Sonraki adım →")}
              </button>
            </div>
          </div>
        )}

        {step.kind === "chord-build" && step.chordChallenge && (
          <div className="step-content">
            <ChordBuilder
              challenge={step.chordChallenge}
              onSuccess={(ev) => {
                onActivity();
                markStepDone(step.id);
                setSummary((prev) => ({ ...prev, evidence: ev }));
              }}
            />
            <div className="toolbar">
              <button
                type="button"
                className="primary"
                disabled={!stepDone[step.id]}
                onClick={() => advanceOrFinish()}
              >
                {isLastStep ? t("✓ Dersi tamamla") : t("Sonraki adım →")}
              </button>
            </div>
          </div>
        )}

        {isPracticeStep && practicePiece && (
          <div className="step-content">
            <Practice
              key={practicePiece.id}
              piece={practicePiece}
              clef={step.clef ?? lesson.clef}
              timeSignature={step.timeSignature ?? lesson.timeSignature}
              keySignature={step.keySignature ?? lesson.keySignature}
              defaultMode={step.practiceMode ?? "wait"}
              defaultView={step.defaultView ?? "combined"}
              hideFingersByDefault={step.hideFingers ?? false}
              hideNoteNamesByDefault={step.hideNoteNames ?? false}
              bestScores={bestScores}
              onBest={onBest}
              onActivity={onActivity}
              onComplete={(_, __, ev, correct, attempts) => {
                const pitchAcc = attempts
                  ? Math.round((100 * correct) / attempts)
                  : 100;
                markStepDone(step.id);
                setSummary((prev) => ({
                  ...prev,
                  evidence: ev,
                  pitchAccuracy: pitchAcc,
                }));
              }}
              onSessionComplete={(s: PracticeSessionSummary) => {
                advanceOrFinish({
                  evidence: s.evidence,
                  pitchAccuracy: s.pitchAccuracy,
                  rhythmAccuracy: s.rhythmAccuracy,
                });
              }}
            />
            <div className="toolbar">
              <button
                type="button"
                onClick={() =>
                  advanceOrFinish({
                    evidence: "self",
                    pitchAccuracy: 80,
                    rhythmAccuracy: null,
                  })
                }
              >
                {t("Akustik / öz değerlendirme ile adımı geç")}
              </button>
            </div>
          </div>
        )}
      </section>

      {lessonSaved && (
        <section className="card summary-banner" data-testid="lesson-completed-banner">
          <div>
            <strong>{t("✓ Ders tamamlandı ve kaydedildi!")}</strong>
            <p className="small">
              {t("Doğruluk: %{0}", summary.pitchAccuracy)}
              {summary.rhythmAccuracy !== null
                ? ` · ${t("Ritim: %{0}", summary.rhythmAccuracy)}`
                : ` · ${t("Ritim bekleme modunda ölçülmedi")}`}
            </p>
          </div>
          <div className="toolbar">
            <button type="button" onClick={onBack}>
              {t("Akademi yoluna dön")}
            </button>
            {onNextLesson && (
              <button type="button" className="primary" onClick={onNextLesson}>
                {t("Sıradaki ders →")}
              </button>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
