import { useMemo, useState } from "react";
import { t, useLocale } from "../i18n";
import { PianoAudio } from "../audio";
import {
  PLACEMENT_QUESTIONS,
  scorePlacementAssessment,
} from "../academy/adaptive";
import { getModuleById } from "../academy/modules";
import { SKILL_LABELS, type PlacementResult } from "../academy/types";
import { StaffNotation } from "./StaffNotation";

export function PlacementView({
  existingResult,
  onSaveResult,
  onStartModule,
  onSkip,
}: {
  existingResult: PlacementResult | null;
  onSaveResult: (result: PlacementResult) => void;
  onStartModule: (moduleId: string) => void;
  onSkip: () => void;
}) {
  useLocale();
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [result, setResult] = useState<PlacementResult | null>(existingResult);
  const audio = useMemo(() => new PianoAudio(), []);

  function submit() {
    const scored = scorePlacementAssessment(answers);
    setResult(scored);
    onSaveResult(scored);
  }

  const answeredCount = Object.keys(answers).length;
  const recommendedMod = result ? getModuleById(result.estimatedModuleId) : null;

  return (
    <div className="placement-view" data-testid="placement-view">
      <div className="toolbar">
        <button type="button" onClick={onSkip}>
          {t("← Akademiye dön (atla)")}
        </button>
      </div>

      <div className="page-heading">
        <div>
          <span className="eyebrow">{t("İSTEĞE BAĞLI SEVİYE BELİRLEME")}</span>
          <h1>{t("Başlangıç noktanı belirle")}</h1>
          <p>
            {t(
              "Başka bir enstrümandan geliyorsan veya nota/akor bilgin varsa bu 8 kısa soru sana uygun modülü önerir. İstediğin zaman atlayıp 1. modülden başlayabilirsin.",
            )}
          </p>
        </div>
        <span className="pill">
          {t("{0} / {1} yanıt", answeredCount, PLACEMENT_QUESTIONS.length)}
        </span>
      </div>

      {result && recommendedMod && (
        <section
          className="card summary-banner"
          data-testid="placement-result"
        >
          <div>
            <span className="eyebrow">{t("ÖNERİLEN BAŞLANGIÇ")}</span>
            <h2>
              {t(recommendedMod.title)} ({result.score} / {result.total})
            </h2>
            <p className="small">
              {t(
                "Önceki modüller kilitlenmez; dilediğin derse serbestçe geçebilirsin.",
              )}
            </p>
          </div>
          <button
            type="button"
            className="primary"
            onClick={() => onStartModule(recommendedMod.id)}
          >
            {t("Bu modülle başla →")}
          </button>
        </section>
      )}

      <div className="placement-list">
        {PLACEMENT_QUESTIONS.map((q, idx) => (
          <section className="card placement-card" key={q.id}>
            <span className="eyebrow">
              {t("SORU {0}", idx + 1)} · {t(SKILL_LABELS[q.skill])}
            </span>
            <h3>{t(q.prompt)}</h3>
            {q.staffEvents && (
              <StaffNotation
                events={q.staffEvents}
                clef={q.clef ?? "treble"}
                timeSignature={q.timeSignature ?? "4/4"}
                keySignature={q.keySignature ?? "C"}
                compact={true}
                showFingerings={false}
              />
            )}
            {q.audioMidis && (
              <div className="toolbar">
                <button
                  type="button"
                  onClick={() => {
                    const ev = q.audioMidis!.map((n, i) => ({
                      n,
                      t: q.audioSequential ? i * 0.7 : 0,
                      d: q.audioSequential ? 0.7 : 1.4,
                      hand: "R" as const,
                      f: 1,
                    }));
                    void audio.play(ev, 84).catch(() => {});
                  }}
                >
                  {t("♪ Örneği dinle")}
                </button>
              </div>
            )}
            <div className="ear-choices">
              {q.choices.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  className={answers[q.id] === c.id ? "active" : ""}
                  onClick={() =>
                    setAnswers((prev) => ({ ...prev, [q.id]: c.id }))
                  }
                >
                  {t(c.label)}
                </button>
              ))}
            </div>
          </section>
        ))}
      </div>

      <div className="toolbar">
        <button type="button" onClick={onSkip}>
          {t("Atla ve 1. Modülden başla")}
        </button>
        <button
          type="button"
          className="primary"
          onClick={submit}
          data-testid="placement-submit"
        >
          {t("Sonucu hesapla")}
        </button>
      </div>
    </div>
  );
}
