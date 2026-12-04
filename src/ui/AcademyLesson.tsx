import { useEffect, useMemo, useRef, useState } from "react";
import { t, useLocale } from "../i18n";
import { PianoAudio } from "../audio";
import { aggregateStepAssessments } from "../academy/adaptive";
import { getModuleById } from "../academy/modules";
import type {
  AcademyCompletion,
  AcademyLesson as AcademyLessonType,
  LessonStep,
  StepAssessment,
} from "../academy/types";
import { evidenceLabel } from "../persistence";
import type { Piece } from "../types";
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
  const [stepResults, setStepResults] = useState<Record<string, StepAssessment>>({});
  const [lessonSaved, setLessonSaved] = useState(false);
  const [finalCompletion, setFinalCompletion] = useState<AcademyCompletion | null>(
    null,
  );
  const [missingWarning, setMissingWarning] = useState(false);
  const [earSelected, setEarSelected] = useState<string | null>(null);
  const [earCorrect, setEarCorrect] = useState<boolean | null>(null);

  const startedAtRef = useRef(Date.now());
  const previewAudio = useMemo(() => new PianoAudio(), []);

  useEffect(() => {
    setStepIdx(0);
    setStepResults({});
    setLessonSaved(false);
    setFinalCompletion(null);
    setMissingWarning(false);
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

  const aggregated = useMemo(
    () => aggregateStepAssessments(lesson.steps, stepResults),
    [lesson.steps, stepResults],
  );

  function recordAndMaybeAdvance(
    targetStep: LessonStep,
    patch: Partial<StepAssessment>,
    shouldAdvance: boolean,
  ) {
    const assessment: StepAssessment = {
      stepId: targetStep.id,
      kind: targetStep.kind,
      evidence: patch.evidence ?? "screen",
      pitchAccuracy: patch.pitchAccuracy ?? 100,
      rhythmAccuracy: patch.rhythmAccuracy ?? null,
      assisted: patch.assisted ?? false,
      arpeggioUsed: patch.arpeggioUsed ?? false,
      experimentalAcoustic: patch.experimentalAcoustic ?? false,
      simultaneousVerified: patch.simultaneousVerified ?? true,
      completedAt: new Date().toISOString(),
    };

    const nextResults = {
      ...stepResults,
      [targetStep.id]: assessment,
    };
    setStepResults(nextResults);
    setMissingWarning(false);

    if (!shouldAdvance) return;

    if (!isLastStep) {
      setEarSelected(null);
      setEarCorrect(null);
      setStepIdx((i) => Math.min(lesson.steps.length - 1, i + 1));
      return;
    }

    const nextAgg = aggregateStepAssessments(lesson.steps, nextResults);
    if (!nextAgg.isComplete) {
      setMissingWarning(true);
      return;
    }

    const durationSec = Math.max(
      10,
      Math.round((Date.now() - startedAtRef.current) / 1000),
    );
    const completion: AcademyCompletion = {
      lessonId: lesson.id,
      moduleId: lesson.moduleId,
      completedAt: new Date().toISOString(),
      evidence: nextAgg.evidence,
      pitchAccuracy: nextAgg.pitchAccuracy,
      rhythmAccuracy: nextAgg.rhythmAccuracy,
      durationSec,
      assisted: nextAgg.assisted,
      arpeggioUsed: nextAgg.arpeggioUsed,
      experimentalAcoustic: nextAgg.experimentalAcoustic,
      simultaneousVerified: nextAgg.simultaneousVerified,
      stepResults: nextAgg.stepResults,
    };
    setFinalCompletion(completion);
    setLessonSaved(true);
    onCompleteLesson(completion);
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
  const stepRequiresBothHands =
    (step.events ?? []).some((e) => e.hand === "R") &&
    (step.events ?? []).some((e) => e.hand === "L");

  const firstMissingIdx = lesson.steps.findIndex((s) =>
    aggregated.missingStepIds.includes(s.id),
  );

  return (
    <div className="academy-lesson" data-testid="academy-lesson">
      <div className="toolbar">
        <button type="button" onClick={onBack}>
          {t("← Akademiye dön")}
        </button>
        <span className="pill">
          {t(
            "{0} · ~{1} dk",
            moduleMeta ? t(moduleMeta.title) : lesson.moduleId,
            lesson.estimatedMinutes,
          )}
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
            className={`step-pill ${idx === stepIdx ? "active" : ""} ${stepResults[s.id] ? "is-done" : ""}`}
            onClick={() => {
              setEarSelected(null);
              setEarCorrect(null);
              setMissingWarning(false);
              setStepIdx(idx);
            }}
          >
            {idx + 1}. {t(s.title)}
          </button>
        ))}
      </nav>

      {missingWarning && aggregated.missingStepIds.length > 0 && (
        <section
          className="card missing-steps-banner"
          role="status"
          data-testid="missing-steps-warning"
        >
          <p className="feedback error">
            {t(
              "Dersi tamamlamak için tüm adımları bitirmelisin ({0} adım eksik).",
              aggregated.missingStepIds.length,
            )}
          </p>
          {firstMissingIdx >= 0 && (
            <button
              type="button"
              onClick={() => {
                setMissingWarning(false);
                setStepIdx(firstMissingIdx);
              }}
            >
              {t("İlk eksik adıma git →")}
            </button>
          )}
        </section>
      )}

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
                      void previewAudio.play(step.events!, 80).catch(() => {});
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
                onClick={() =>
                  recordAndMaybeAdvance(
                    step,
                    {
                      evidence: "screen",
                      pitchAccuracy: 100,
                      rhythmAccuracy: null,
                    },
                    true,
                  )
                }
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
                    if (ok) {
                      recordAndMaybeAdvance(
                        step,
                        {
                          evidence: "screen",
                          pitchAccuracy: 100,
                          rhythmAccuracy: null,
                        },
                        false,
                      );
                    }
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
                disabled={!earCorrect && !stepResults[step.id]}
                onClick={() => {
                  const existing = stepResults[step.id];
                  if (existing) {
                    recordAndMaybeAdvance(step, existing, true);
                  }
                }}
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
              onSuccess={(ev, meta) => {
                onActivity();
                recordAndMaybeAdvance(
                  step,
                  {
                    evidence: ev,
                    pitchAccuracy: 100,
                    rhythmAccuracy: null,
                    assisted: Boolean(meta?.assisted),
                    simultaneousVerified: !meta?.assisted,
                  },
                  false,
                );
              }}
            />
            <div className="toolbar">
              <button
                type="button"
                className="primary"
                disabled={!stepResults[step.id]}
                onClick={() => {
                  const existing = stepResults[step.id];
                  if (existing) {
                    recordAndMaybeAdvance(step, existing, true);
                  }
                }}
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
              requireFullHands={stepRequiresBothHands}
              bestScores={bestScores}
              onBest={onBest}
              onActivity={onActivity}
              onComplete={() => {}}
              onSessionComplete={(s: PracticeSessionSummary) => {
                recordAndMaybeAdvance(
                  step,
                  {
                    evidence: s.evidence,
                    pitchAccuracy: s.pitchAccuracy,
                    rhythmAccuracy: s.rhythmAccuracy,
                    assisted: s.assisted,
                    arpeggioUsed: s.arpeggioUsed,
                    experimentalAcoustic: s.experimentalAcoustic,
                    simultaneousVerified: s.simultaneousVerified,
                  },
                  true,
                );
              }}
            />
            <div className="toolbar">
              <button
                type="button"
                onClick={() =>
                  recordAndMaybeAdvance(
                    step,
                    {
                      evidence: "self",
                      pitchAccuracy: 80,
                      rhythmAccuracy: null,
                      assisted: true,
                      simultaneousVerified: false,
                    },
                    true,
                  )
                }
              >
                {t("Akustik / öz değerlendirme ile adımı geç")}
              </button>
            </div>
          </div>
        )}
      </section>

      {lessonSaved && finalCompletion && (
        <section
          className="card summary-banner"
          data-testid="lesson-completed-banner"
        >
          <div>
            <strong>{t("✓ Ders tamamlandı ve kaydedildi!")}</strong>
            <p className="small">
              {t("Doğruluk: %{0}", finalCompletion.pitchAccuracy)}
              {finalCompletion.rhythmAccuracy !== null
                ? ` · ${t("Ritim: %{0}", finalCompletion.rhythmAccuracy)}`
                : ` · ${t("Ritim bekleme modunda ölçülmedi")}`}
              {" · "}
              {t(evidenceLabel[finalCompletion.evidence])}
              {(finalCompletion.assisted || finalCompletion.arpeggioUsed) &&
                ` · ${t("Destekli / Arpej")}`}
              {finalCompletion.experimentalAcoustic &&
                ` · ${t("Deneysel akustik")}`}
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
