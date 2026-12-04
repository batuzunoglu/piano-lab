import { useState } from "react";
import { t, useLocale, pieceName } from "../i18n";
import { buildDailyPlan } from "../academy/adaptive";
import { getLessonsForModule } from "../academy/lessons";
import { ACADEMY_MODULES, getModuleById } from "../academy/modules";
import {
  ALL_SKILLS,
  SKILL_LABELS,
  type AcademyProgress,
  type RepertoirePiece,
} from "../academy/types";
import { getRepertoireByModule } from "../curriculum/repertoire";
import { evidenceLabel } from "../persistence";

export function AcademyDashboard({
  academy,
  onOpenLesson,
  onOpenPlacement,
  onOpenRepertoire,
}: {
  academy: AcademyProgress;
  onOpenLesson: (lessonId: string) => void;
  onOpenPlacement: () => void;
  onOpenRepertoire: (piece: RepertoirePiece) => void;
}) {
  useLocale();
  const [selectedModuleId, setSelectedModuleId] = useState<string>(
    academy.placement?.estimatedModuleId ?? "mod-01",
  );
  const plan = buildDailyPlan(academy);
  const completionMap = new Map(
    academy.completions.map((c) => [c.lessonId, c]),
  );

  const selectedModule = getModuleById(selectedModuleId) ?? ACADEMY_MODULES[0];
  const selectedLessons = getLessonsForModule(selectedModule.id);
  const selectedRepertoire = getRepertoireByModule(selectedModule.id);

  return (
    <div className="academy-dashboard" data-testid="academy-dashboard">
      <div className="page-heading">
        <div>
          <span className="eyebrow">{t("PİYANO AKADEMİSİ V1")}</span>
          <h1>{t("Yapılandırılmış müzisyenlik kursu")}</h1>
          <p>
            {t(
              "12 modüllük yol haritası · İlk 6 modülde 30 etkileşimli ders, nota dizeği okuma, ritim, akor kuruluşu ve 12 repertuvar parçası.",
            )}
          </p>
        </div>
        <div className="toolbar">
          <button
            type="button"
            onClick={onOpenPlacement}
            data-testid="open-placement-btn"
          >
            {academy.placement
              ? t("Seviye testi ({0}/{1})", academy.placement.score, academy.placement.total)
              : t("Seviye belirleme (isteğe bağlı)")}
          </button>
        </div>
      </div>

      {/* Daily adaptive plan */}
      <section className="academy-plan-grid">
        <div className="card plan-card primary-plan">
          <span className="eyebrow">{t("BUGÜNKÜ DERSİN")}</span>
          <h2>
            {plan.nextLesson
              ? t(plan.nextLesson.title)
              : t("İlk 6 modül tamamlandı")}
          </h2>
          <p className="small">
            {plan.nextLesson
              ? t(plan.nextLesson.summary)
              : t("Tamamlanan dersleri tekrar ederek hız ve ritim kararlılığını artır.")}
          </p>
          <div className="toolbar">
            {plan.nextLesson && (
              <button
                type="button"
                className="primary"
                onClick={() => onOpenLesson(plan.nextLesson!.id)}
                data-testid="continue-academy-btn"
              >
                {t("Dersi aç →")}
              </button>
            )}
            <span className="pill">
              {t(
                "{0} / {1} ders tamamlandı",
                plan.activeCompletionCount,
                plan.activeTotalCount,
              )}
            </span>
          </div>
        </div>

        <div className="card plan-card">
          <span className="eyebrow">{t("ARALIKLI TEKRAR VE ODAK")}</span>
          {plan.dueReviewLesson ? (
            <>
              <h3>{t(plan.dueReviewLesson.title)}</h3>
              <p className="small">
                {t("Tekrar zamanı gelen ders — kalıcı hafıza için kısa bir dönüş.")}
              </p>
              <button
                type="button"
                onClick={() => onOpenLesson(plan.dueReviewLesson!.id)}
              >
                {t("Tekrar et")}
              </button>
            </>
          ) : (
            <>
              <h3>{t(SKILL_LABELS[plan.weakestSkill])}</h3>
              <p className="small">
                {t(
                  "Öncelikli gelişim alanı (%{0}). İlgili derslerle güçlendirebilirsin.",
                  plan.weakestSkillScore,
                )}
              </p>
            </>
          )}
          {plan.recommendedRepertoire && (
            <div className="rep-inline">
              <small>{t("Modül parçası:")}</small>{" "}
              <button
                type="button"
                className="link-btn"
                onClick={() => onOpenRepertoire(plan.recommendedRepertoire!)}
              >
                {pieceName(plan.recommendedRepertoire)} →
              </button>
            </div>
          )}
        </div>
      </section>

      {/* 8-skill mastery panel */}
      <section className="card">
        <div className="section-head">
          <h2>{t("8 temel beceri gelişimi")}</h2>
          <p className="small">
            {t(
              "Ritim ustalığı yalnızca ritimli moddaki ölçümlerde artar; öz değerlendirmeler ayrı ağırlık taşır.",
            )}
          </p>
        </div>
        <div className="skills-grid">
          {ALL_SKILLS.map((skill) => {
            const val = academy.skillMastery[skill] ?? 0;
            return (
              <div className="skill-item" key={skill}>
                <div className="skill-top">
                  <span>{t(SKILL_LABELS[skill])}</span>
                  <strong>%{val}</strong>
                </div>
                <progress max={100} value={val} />
              </div>
            );
          })}
        </div>
      </section>

      {/* Selected active module detail */}
      {selectedModule.status === "active" && (
        <section className="card selected-module-card">
          <div className="section-head">
            <div>
              <span className="eyebrow">
                {t("MODÜL {0} / 12 · AKTİF KURS", selectedModule.order)}
              </span>
              <h2>{t(selectedModule.title)}</h2>
              <p>{t(selectedModule.subtitle)}</p>
            </div>
            <span className="pill">
              ~{selectedModule.estimatedMinutes} {t("dk")}
            </span>
          </div>

          <div className="lesson-list">
            {selectedLessons.map((lesson) => {
              const comp = completionMap.get(lesson.id);
              return (
                <div className="lesson-row" key={lesson.id}>
                  <div>
                    <strong>{t(lesson.title)}</strong>
                    <p className="small">{t(lesson.summary)}</p>
                    <div className="lesson-tags">
                      <span className="pill">{lesson.clef === "grand" ? t("Büyük dizek") : lesson.clef === "bass" ? t("Fa anahtarı") : t("Sol anahtarı")}</span>
                      <span className="pill">{lesson.timeSignature}</span>
                      {comp && (
                        <>
                          <span className="pill done-pill">
                            ✓ %{comp.pitchAccuracy} ·{" "}
                            {t(evidenceLabel[comp.evidence])}
                          </span>
                          {(comp.assisted || comp.arpeggioUsed) && (
                            <span className="pill planned-pill">
                              {t("Destekli / Arpej")}
                            </span>
                          )}
                          {comp.experimentalAcoustic && (
                            <span className="pill planned-pill">
                              {t("Deneysel akustik")}
                            </span>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    className={comp ? "" : "primary"}
                    onClick={() => onOpenLesson(lesson.id)}
                    data-testid={`open-lesson-${lesson.id}`}
                  >
                    {comp ? t("Tekrar çalış") : t("Dersi başlat")}
                  </button>
                </div>
              );
            })}
          </div>

          {selectedRepertoire.length > 0 && (
            <div className="module-repertoire">
              <h3>{t("Bu modülün repertuvar parçaları")}</h3>
              <div className="grid two-col">
                {selectedRepertoire.map((rep) => (
                  <div className="card rep-card" key={rep.id}>
                    <span className="pill">{t(rep.license)}</span>
                    <strong>{pieceName(rep)}</strong>
                    <p className="small">{t(rep.desc)}</p>
                    <small className="small">{t(rep.provenance)}</small>
                    <button
                      type="button"
                      onClick={() => onOpenRepertoire(rep)}
                      data-testid={`open-rep-${rep.id}`}
                    >
                      {t("Parçayı çalış →")}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {/* Full 12-module roadmap */}
      <section>
        <div className="section-head">
          <h2>{t("12 modüllük tam müfredat haritası")}</h2>
          <p className="small">
            {t(
              "Modül 1–6 tam etkileşimli ders ve repertuvar içerir; Modül 7–12 yol haritası olarak planlanmıştır.",
            )}
          </p>
        </div>
        <div className="grid module-grid">
          {ACADEMY_MODULES.map((mod) => {
            const isPlanned = mod.status === "planned";
            const doneCount = mod.lessonIds.filter((id) =>
              completionMap.has(id),
            ).length;
            return (
              <div
                key={mod.id}
                className={`card module-card ${selectedModule.id === mod.id ? "selected" : ""} ${isPlanned ? "is-planned" : ""}`}
                data-testid={`module-card-${mod.id}`}
              >
                <div className="module-card-top">
                  <span className="eyebrow">
                    {t("MODÜL {0}", mod.order)}
                  </span>
                  <span className={`pill ${isPlanned ? "planned-pill" : "done-pill"}`}>
                    {isPlanned
                      ? t("Planlandı")
                      : t("{0} / {1} ders", doneCount, mod.lessonIds.length)}
                  </span>
                </div>
                <h3>{t(mod.title)}</h3>
                <p className="small">{t(mod.subtitle)}</p>
                <ul className="module-objectives">
                  {mod.objectives.slice(0, 2).map((o) => (
                    <li key={o}>{t(o)}</li>
                  ))}
                </ul>
                {!isPlanned ? (
                  <button
                    type="button"
                    onClick={() => setSelectedModuleId(mod.id)}
                  >
                    {selectedModule.id === mod.id
                      ? t("Seçili modül")
                      : t("Dersleri görüntüle")}
                  </button>
                ) : (
                  <button type="button" disabled>
                    {t("Yakında (planlanan modül)")}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
