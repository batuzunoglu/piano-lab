import { t, useLocale, messages, setLocale, pieceName } from "./i18n";
import { useEffect, useRef, useState } from "react";
import { lessons, pieces, chordLessons } from "./curriculum";
import { ACADEMY_REPERTOIRE } from "./curriculum/repertoire";
import {
  createEmptyAcademyProgress,
  computeSkillMastery,
} from "./academy/adaptive";
import { ACADEMY_LESSONS, getAcademyLessonById } from "./academy/lessons";
import type { AcademyCompletion, PlacementResult, RepertoirePiece } from "./academy/types";

import {
  emptyProgress,
  loadProgress,
  saveProgress,
  parseBackup,
  recordCompletion,
  saveAcademyLessonCompletion,
  evidenceLabel,
} from "./persistence";
import type { Progress } from "./persistence";
import type { Piece, Evidence, HandChoice } from "./types";
import { parseMidi } from "./midi";
import { Practice } from "./ui/Practice";
import { Chords } from "./ui/Chords";
import { FreePlay } from "./ui/FreePlay";
import { AcousticDiagnostics } from "./ui/AcousticDiagnostics";
import { AcademyDashboard } from "./ui/AcademyDashboard";
import { AcademyLesson } from "./ui/AcademyLesson";
import { PlacementView } from "./ui/PlacementView";
import { ErrorBoundary } from "./ui/ErrorBoundary";
import "./styles.css";
type Page =
  | "dashboard"
  | "academy"
  | "learn"
  | "songs"
  | "chords"
  | "freeplay"
  | "diagnostics"
  | "settings"
  | "practice"
  | "chordPractice"
  | "academyLesson"
  | "placement";
const nav = [
  ["dashboard", "◈"],
  ["academy", "☷"],
  ["learn", "≋"],
  ["songs", "♫"],
  ["chords", "♮"],
  ["freeplay", "♩"],
  ["diagnostics", "⌖"],
  ["settings", "◷"],
] as const;
function safeLoad() {
  try {
    return loadProgress(localStorage);
  } catch {
    return {
      progress: emptyProgress(),
      warning: "Yerel depolama kullanılamıyor. Yedek dışa aktarın.",
    };
  }
}
export default function App() {
  const locale = useLocale();
  const navigation = messages[locale];
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
  const [initial] = useState(safeLoad);
  const [progress, setProgress] = useState<Progress>(initial.progress);
  const [notice, setNotice] = useState(initial.warning);
  const [page, setPage] = useState<Page>("dashboard");
  const [selected, setSelected] = useState<Piece>(lessons[0]);
  const [academyLessonId, setAcademyLessonId] = useState<string>(
    initial.progress.academy?.lastLessonId ?? ACADEMY_LESSONS[0].id,
  );
  const [chordIndex, setChordIndex] = useState(0);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [run, setRun] = useState(0);
  const activity = useRef(0);
  const progressRef = useRef(progress);
  const safeToSave = useRef(!initial.warning.includes("okunamadı"));
  progressRef.current = progress;
  useEffect(() => {
    if (safeToSave.current) {
      try {
        const warning = saveProgress(localStorage, progress);
        if (warning) setNotice(warning);
      } catch {
        setNotice("İlerleme kaydedilemedi. Yedek dışa aktarın.");
      }
    }
  }, [progress]);
  useEffect(() => {
    const timer = setInterval(() => {
      if (!document.hidden && Date.now() - activity.current < 30000)
        setProgress((p) => ({ ...p, activeSeconds: p.activeSeconds + 5 }));
    }, 5000);
    return () => clearInterval(timer);
  }, []);
  const all = [
    ...lessons,
    ...pieces,
    ...ACADEMY_REPERTOIRE,
    ...progress.imported,
  ];
  const academyState = progress.academy ?? createEmptyAcademyProgress();
  const completed = new Set(
    progress.records.filter((r) => r.id !== "explorer").map((r) => r.id),
  );
  const resume =
    all.find((s) => s.id === progress.lastId) ??
    lessons.find((s) => !completed.has(s.id)) ??
    lessons[0];
  function navigate(p: Page) {
    setPage(p);
    setSearch("");
    setFilter("all");
    activity.current = 0;
    window.scrollTo(0, 0);
  }
  function open(s: Piece) {
    setSelected(s);
    setRun((x) => x + 1);
    setProgress((p) => ({ ...p, lastId: s.id }));
    navigate("practice");
  }
  function openChord(i: number) {
    setChordIndex(i);
    setRun((x) => x + 1);
    navigate("chordPractice");
  }
  function openAcademyLesson(id: string) {
    setAcademyLessonId(id);
    setProgress((p) => ({
      ...p,
      academy: {
        ...(p.academy ?? createEmptyAcademyProgress()),
        lastLessonId: id,
      },
    }));
    navigate("academyLesson");
  }
  function handleAcademyCompletion(completion: AcademyCompletion) {
    setProgress((p) => saveAcademyLessonCompletion(p, completion));
  }
  function handlePlacementResult(result: PlacementResult) {
    setProgress((p) => {
      const prev = p.academy ?? createEmptyAcademyProgress();
      return {
        ...p,
        academy: {
          ...prev,
          placement: result,
          skillMastery: computeSkillMastery(prev.completions, result),
        },
      };
    });
  }
  function complete(
    id: string,
    hand: HandChoice,
    evidence: Evidence,
    correct: number,
    attempts: number,
  ) {
    setProgress((p) =>
      recordCompletion(p, id, hand, evidence, correct, attempts),
    );
  }
  const activityCallback = () => {
    activity.current = Date.now();
  };
  async function importMidi(file: File | undefined) {
    if (!file) return;
    try {
      if (progress.imported.length >= 50)
        throw Error("En fazla 50 MIDI dosyası saklanabilir.");
      if (file.size > 2e6) throw Error("Dosya en fazla 2 MB olabilir.");
      const events = parseMidi(await file.arrayBuffer());
      const s: Piece = {
        id: "midi-" + crypto.randomUUID(),
        name: file.name.replace(/\.midi?$/i, "").slice(0, 200),
        kind: "song",
        desc: "Yerel MIDI · Do4 altı sol el; notalar sırayla kontrol edilir.",
        level: `MIDI · ${events.length} nota`,
        events,
      };
      setProgress((p) => ({ ...p, imported: [...p.imported, s] }));
      open(s);
      setNotice("MIDI eklendi. İlerlemenle birlikte cihazında saklanır.");
    } catch (e) {
      setNotice((e as Error).message);
    }
  }
  async function importBackup(file: File | undefined) {
    if (!file) return;
    try {
      if (file.size > 5e6) throw Error("Yedek en fazla 5 MB olabilir.");
      const p = parseBackup(await file.text());
      safeToSave.current = true;
      setProgress(p);
      navigate("settings");
      setNotice("Yedek geri yüklendi.");
    } catch (e) {
      setNotice("Yedek yüklenemedi: " + (e as Error).message);
    }
  }
  function download() {
    const blob = new Blob([JSON.stringify(progressRef.current, null, 2)], {
        type: "application/json",
      }),
      url = URL.createObjectURL(blob),
      a = document.createElement("a");
    a.href = url;
    a.download = "piano-lab-yedek.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const stats = progress.records.filter(
    (r) => r.evidence !== "self" && r.evidence !== "legacy",
  );
  const attempts = stats.reduce((s, r) => s + r.attempts, 0),
    correct = stats.reduce((s, r) => s + r.correct, 0);
  const accuracy = attempts
    ? `${Math.round((100 * correct) / attempts)}%`
    : "—";
  function badge(id: string) {
    const records = progress.records.filter((r) => r.id === id);
    return records.length ? (
      <span className="completion">
        {t("✓ ")}
        {t(evidenceLabel[records.at(-1)!.evidence])}
      </span>
    ) : null;
  }
  return (
    <div className="app-shell">
      <a className="skip-link" href="#main">
        {t("İçeriğe geç")}
      </a>
      <aside className="sidebar">
        <a
          className="brand"
          href="#"
          onClick={(e) => {
            e.preventDefault();
            navigate("dashboard");
          }}
        >
          <span className="brand-icon">{t("▥")}</span>
          <span>
            {t("Piano Lab")}
            <small>{t("KİŞİSEL PİYANO STÜDYON")}</small>
          </span>
        </a>
        <nav aria-label={t("Ana menü")}>
          {nav.map(([id, icon]) => (
            <button
              key={id}
              aria-current={
                page === id ||
                (page === "practice" && id === "learn") ||
                (page === "chordPractice" && id === "chords") ||
                ((page === "academyLesson" || page === "placement") &&
                  id === "academy")
                  ? "page"
                  : undefined
              }
              onClick={() => navigate(id)}
            >
              <span>{icon}</span>
              {navigation[id]}
              <b>{t("↗")}</b>
            </button>
          ))}
        </nav>
        <div className="sidebar-note">
          <span className="online-dot" />
          {t(" Tamamen sana ait")}
          <p>
            {t("Hesap yok. Abonelik yok.")}
            <br />
            {t("Müziğin ve ilerlemen bu cihazda.")}
          </p>
          <span className="small">{t("Yavaş başla. Her gün biraz çal.")}</span>
        </div>
        <div className="sidebar-bottom">
          {t("LOCAL FIRST ")}
          <span>{t("v1.1")}</span>
        </div>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <span>
            {page === "practice"
              ? t("Çalışma odası")
              : page === "chordPractice"
                ? t("Akor atölyesi")
                : navigation[page]}
          </span>
          <div>
            <span className="online-dot" />
            {t(" Yerel çalışma")}{" "}
            <select
              className="language-select"
              aria-label="Dil / Language"
              value={locale}
              onChange={(e) => setLocale(e.target.value as "tr" | "en")}
            >
              <option value="tr">Türkçe</option>
              <option value="en">English</option>
            </select>
            <span className="avatar">{t("PL")}</span>
          </div>
        </header>
        <main id="main" tabIndex={-1}>
          <ErrorBoundary
            scope="section"
            resetKey={`${page}:${run}:${academyLessonId}:${chordIndex}:${selected.id}`}
            onNavigateHome={() => navigate("dashboard")}
          >
          {notice && (
            <div className="notice" role="status">
              <span>{t(notice)}</span>
              <button
                aria-label={t("Bildirimi kapat")}
                onClick={() => setNotice("")}
              >
                {t("×")}
              </button>
            </div>
          )}
          {page === "dashboard" && (
            <>
              <div className="page-heading">
                <div>
                  <span className="eyebrow">{t("HER GÜN BİR KÜÇÜK ADIM")}</span>
                  <h1>{t("Bugün biraz müzik yapalım.")}</h1>
                  <p>
                    {t("Piyanonun başına geç. Gerisini birlikte öğreniriz.")}
                  </p>
                </div>
                <span className="date-tag">
                  {t("KENDİ HIZINDA, KENDİ RİTMİNDE")}
                </span>
              </div>
              <section className="hero">
                <div className="hero-copy">
                  <span className="eyebrow">
                    {t("KALDIĞIN YERDEN DEVAM ET")}
                  </span>
                  <h2>{pieceName(resume).replace(/^\d+ · /, "")}</h2>
                  <p>
                    {t(resume.desc)}
                    <br />
                    {t("Kısa bir çalışma, sağlam bir alışkanlık.")}
                  </p>
                  <button onClick={() => open(resume)}>
                    {t("Çalışmaya başla ")}
                    <span>{t("→")}</span>
                  </button>
                  <small>{t("◷ 5–10 dakikalık bir mola ayır")}</small>
                </div>
                <div className="hero-art" aria-hidden="true">
                  <span className="orbit o1" />
                  <span className="orbit o2" />
                  <span className="music-mark">{t("♪")}</span>
                  <div className="illustration-piano">
                    {Array.from({ length: 11 }, (_, i) => (
                      <i key={i}>{![2, 6, 9].includes(i) && <b />}</i>
                    ))}
                  </div>
                  <span className="art-caption">
                    {t("BİR NOTAYLA BAŞLAR.")}
                  </span>
                </div>
              </section>
              <section className="stats" aria-label={t("İlerleme özeti")}>
                <div>
                  <span className="stat-icon">{t("◷")}</span>
                  <div>
                    <small>{t("Çalışma süresi")}</small>
                    <strong>
                      {Math.floor(progress.activeSeconds / 60)}{" "}
                      <em>{t("dk")}</em>
                    </strong>
                  </div>
                </div>
                <div>
                  <span className="stat-icon">{t("✓")}</span>
                  <div>
                    <small>{t("Çalışılan ders")}</small>
                    <strong>
                      {lessons.filter((l) => completed.has(l.id)).length}{" "}
                      <em>{t("/ 12")}</em>
                    </strong>
                  </div>
                </div>
                <div>
                  <span className="stat-icon">{t("◎")}</span>
                  <div>
                    <small>{t("Nota doğruluğu")}</small>
                    <strong>{accuracy}</strong>
                    <small>{t("Tamamlanan kontrollü denemeler")}</small>
                  </div>
                </div>
              </section>
              <div className="section-heading">
                <div>
                  <span className="eyebrow">{t("BİR SONRAKİ ADIMIN")}</span>
                  <h2>{t("Sağlam bir temel kur.")}</h2>
                </div>
                <button
                  className="text-button"
                  onClick={() => navigate("learn")}
                >
                  {t("Tüm dersler →")}
                </button>
              </div>
              <div className="path-preview">
                {lessons.slice(0, 3).map((l, i) => (
                  <button
                    className="lesson-card"
                    key={l.id}
                    onClick={() => open(l)}
                  >
                    <span className="lesson-number">
                      {t("0")}
                      {i + 1}
                      <small>{completed.has(l.id) ? "✓" : "↗"}</small>
                    </span>
                    <h3>{pieceName(l).replace(/^\d+ · /, "")}</h3>
                    <p>{t(l.desc)}</p>
                    <div className="card-bottom">
                      {completed.has(l.id) ? t("Çalışıldı") : t("Başlangıç")}
                      <span>{t("Çalış →")}</span>
                    </div>
                  </button>
                ))}
              </div>
              <div className="section-heading">
                <h2>{t("Müziği keşfet.")}</h2>
              </div>
              <div className="discovery-grid">
                <button
                  className="discovery-card"
                  onClick={() => navigate("songs")}
                >
                  <span>{t("♫")}</span>
                  <div>
                    <small>{t("17 BAŞLANGIÇ PARÇASI")}</small>
                    <h3>{t("Sevdiğin bir melodiyle başla.")}</h3>
                    <p>{t("Tek tek notalardan ilk parçana.")}</p>
                  </div>
                  <b>{t("↗")}</b>
                </button>
                <button
                  className="discovery-card peach"
                  onClick={() => navigate("chords")}
                >
                  <span>{t("♮")}</span>
                  <div>
                    <small>{t("8 DERS + SERBEST KEŞİF")}</small>
                    <h3>{t("Akorların dünyasına gir.")}</h3>
                    <p>{t("Sesleri tanı, renkleri duy.")}</p>
                  </div>
                  <b>{t("↗")}</b>
                </button>
                <button
                  className="discovery-card"
                  onClick={() => navigate("academy")}
                  data-testid="dashboard-academy-btn"
                >
                  <span>{t("☷")}</span>
                  <div>
                    <small>{t("PİYANO AKADEMİSİ · 12 MODÜL")}</small>
                    <h3>{t("Yapılandırılmış müfredatı aç.")}</h3>
                    <p>
                      {t(
                        "Nota dizeği, ritim modu, akor kuruluşu ve iki el koordinasyonu.",
                      )}
                    </p>
                  </div>
                  <b>{t("↗")}</b>
                </button>
              </div>
            </>
          )}
          {page === "academy" && (
            <AcademyDashboard
              academy={academyState}
              onOpenLesson={openAcademyLesson}
              onOpenPlacement={() => navigate("placement")}
              onOpenRepertoire={(rep) => open(rep)}
            />
          )}
          {page === "placement" && (
            <PlacementView
              existingResult={academyState.placement}
              onSaveResult={handlePlacementResult}
              onStartModule={(moduleId) => {
                const first = ACADEMY_LESSONS.find(
                  (l) => l.moduleId === moduleId,
                );
                if (first) openAcademyLesson(first.id);
                else navigate("academy");
              }}
              onSkip={() => navigate("academy")}
            />
          )}
          {page === "academyLesson" && (() => {
            const activeLesson =
              getAcademyLessonById(academyLessonId) ?? ACADEMY_LESSONS[0];
            const idx = ACADEMY_LESSONS.findIndex(
              (l) => l.id === activeLesson.id,
            );
            const nextLesson =
              idx >= 0 && idx + 1 < ACADEMY_LESSONS.length
                ? ACADEMY_LESSONS[idx + 1]
                : undefined;
            const prevCompletion = academyState.completions.find(
              (c) => c.lessonId === activeLesson.id,
            );
            return (
              <AcademyLesson
                key={activeLesson.id}
                lesson={activeLesson}
                completedBefore={prevCompletion}
                bestScores={progress.bestScores}
                onBest={(key, value) =>
                  setProgress((p) =>
                    value > (p.bestScores[key] ?? 0)
                      ? { ...p, bestScores: { ...p.bestScores, [key]: value } }
                      : p,
                  )
                }
                onCompleteLesson={handleAcademyCompletion}
                onActivity={activityCallback}
                onBack={() => navigate("academy")}
                onNextLesson={
                  nextLesson
                    ? () => openAcademyLesson(nextLesson.id)
                    : undefined
                }
              />
            );
          })()}
          {page === "learn" && (
            <>
              <div className="page-heading">
                <div>
                  <span className="eyebrow">{t("12 DERS · ADIM ADIM")}</span>
                  <h1>{t("Öğrenme yolun.")}</h1>
                  <p>
                    {t(
                      "Oturuştan ilk arpejine. Her adımı kendi hızında tamamla.",
                    )}
                  </p>
                </div>
              </div>
              <div className="practice-guide">
                <p>
                  {t(
                    "Önce dinle, sonra yavaşça çal. Derslerde nota seçimi kontrol edilir; ritim ve duruşu kendin değerlendir.",
                  )}
                </p>
              </div>
              <div className="library-tools">
                <input
                  className="search"
                  type="search"
                  aria-label={t("Ders ara")}
                  placeholder={t("Bir ders ara…")}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
              <div className="lesson-list">
                {lessons.map(
                  (l, i) =>
                    pieceName(l)
                      .toLocaleLowerCase(locale)
                      .includes(search.toLocaleLowerCase(locale)) && (
                      <button
                        key={l.id}
                        className="lesson-row"
                        onClick={() => open(l)}
                      >
                        <span className="row-number">
                          {String(i + 1).padStart(2, "0")}
                        </span>
                        <div>
                          <h3>{pieceName(l).replace(/^\d+ · /, "")}</h3>
                          <p>{t(l.desc)}</p>
                          {badge(l.id)}
                        </div>
                        <span className="row-meta">
                          {t(l.level)}
                          <b>{t("→")}</b>
                        </span>
                      </button>
                    ),
                )}
              </div>
            </>
          )}
          {page === "songs" && (
            <>
              <div className="page-heading">
                <div>
                  <span className="eyebrow">{t("MELODİDEN MÜZİĞE")}</span>
                  <h1>{t("Şarkı kütüphanesi.")}</h1>
                  <p>
                    {t("17 basitleştirilmiş parça ve kendi MIDI dosyaların.")}
                  </p>
                </div>
                <label className="file-button">
                  {t("＋ MIDI içe aktar")}
                  <input
                    aria-label={t("MIDI içe aktar")}
                    type="file"
                    accept=".mid,.midi"
                    onChange={(e) => {
                      void importMidi(e.target.files?.[0]);
                      e.target.value = "";
                    }}
                  />
                </label>
              </div>
              <div className="library-tools">
                <input
                  className="search"
                  type="search"
                  aria-label={t("Şarkı ara")}
                  placeholder={t("Bir melodi ara…")}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                <select
                  aria-label={t("Şarkı filtresi")}
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                >
                  <option value="all">{t("Tüm parçalar")}</option>
                  <option value="academy">{t("Akademi repertuvarı (12 parça)")}</option>
                  <option value="two">{t("İki el")}</option>
                  <option value="one">{t("Tek el")}</option>
                  <option value="import">{t("MIDI dosyalarım")}</option>
                </select>
              </div>
              <div className="song-grid">
                {(filter === "academy"
                  ? [...ACADEMY_REPERTOIRE]
                  : [...pieces, ...progress.imported]
                )
                  .filter(
                    (s) =>
                      pieceName(s)
                        .toLocaleLowerCase(locale)
                        .includes(search.toLocaleLowerCase(locale)) &&
                      (filter === "all" ||
                        filter === "academy" ||
                        (filter === "import" && s.id.startsWith("midi-")) ||
                        (filter === "two" &&
                          s.events.some((e) => e.hand === "L") &&
                          s.events.some((e) => e.hand === "R")) ||
                        (filter === "one" &&
                          (!s.events.some((e) => e.hand === "L") ||
                            !s.events.some((e) => e.hand === "R")))),
                  )
                  .map((s, i) => (
                    <button
                      className="song-card"
                      key={s.id}
                      onClick={() => open(s)}
                    >
                      <div
                        className={`song-art art-${i % 4}`}
                        aria-hidden="true"
                      >
                        <span>{["♫", "♩", "𝄞", "♪"][i % 4]}</span>
                        <small>
                          {t("PIANO LAB / ")}
                          {String(i + 1).padStart(2, "0")}
                        </small>
                      </div>
                      <div className="song-info">
                        <small>{t(s.level)}</small>
                        <h3>{pieceName(s)}</h3>
                        <p>{t(s.desc)}</p>
                        {"license" in s && (
                          <span className="pill">
                            {t((s as RepertoirePiece).license)}
                          </span>
                        )}
                        {badge(s.id)}
                        <span className="song-action">
                          {t("Parçayı çalış →")}
                        </span>
                      </div>
                    </button>
                  ))}
              </div>
              {!(filter === "academy"
                ? [...ACADEMY_REPERTOIRE]
                : [...pieces, ...progress.imported]
              ).some((s) =>
                pieceName(s)
                  .toLocaleLowerCase(locale)
                  .includes(search.toLocaleLowerCase(locale)),
              ) && (
                <p className="empty">{t("Bu aramayla eşleşen parça yok.")}</p>
              )}
            </>
          )}
          {page === "chords" && (
            <>
              <div className="page-heading">
                <div>
                  <span className="eyebrow">{t("BİRLİKTE ÇALAN SESLER")}</span>
                  <h1>{t("Akor atölyesi.")}</h1>
                  <p>
                    {t(
                      "Önce sesleri tanı. Sonra geçişleri ve çevrimleri keşfet.",
                    )}
                  </p>
                </div>
              </div>
              <button className="explorer-banner" onClick={() => openChord(8)}>
                <div>
                  <span className="eyebrow">{t("SERBEST KEŞİF")}</span>
                  <h2>{t("Bir akor, birçok renk.")}</h2>
                  <p>{t("12 kök · 9 akor türü · tüm çevrimler · iki el")}</p>
                </div>
                <span>
                  {t("C")}
                  <span>{t("maj7")}</span>
                  {t(" ↗")}
                </span>
              </button>
              <div className="library-tools">
                <input
                  className="search"
                  type="search"
                  aria-label={t("Akor dersi ara")}
                  placeholder={t("Bir ders ara…")}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
              <div className="path-preview chord-library">
                {chordLessons.slice(0, 8).map(
                  (l, i) =>
                    t(l.title)
                      .toLocaleLowerCase(locale)
                      .includes(search.toLocaleLowerCase(locale)) && (
                      <button
                        className="lesson-card"
                        key={t(l.title)}
                        onClick={() => openChord(i)}
                      >
                        <span className="lesson-number">
                          {String(i + 1).padStart(2, "0")}
                          <small>{t("↗")}</small>
                        </span>
                        <h3>{t(l.title)}</h3>
                        <p>{t(l.tip)}</p>
                        {badge("chord-" + i)}
                        <div className="card-bottom">
                          {l.steps?.length}
                          {t(" akor adımı")}
                          <span>{t("Başla →")}</span>
                        </div>
                      </button>
                    ),
                )}
              </div>
            </>
          )}
          {page === "practice" && (
            <Practice
              key={selected.id + run}
              piece={selected}
              clef={"clef" in selected ? (selected as RepertoirePiece).clef : "auto"}
              timeSignature={
                "timeSignature" in selected
                  ? (selected as RepertoirePiece).timeSignature
                  : "4/4"
              }
              keySignature={
                "keySignature" in selected
                  ? (selected as RepertoirePiece).keySignature
                  : "C"
              }
              bestScores={progress.bestScores}
              onBest={(key, value) =>
                setProgress((p) =>
                  value > (p.bestScores[key] ?? 0)
                    ? { ...p, bestScores: { ...p.bestScores, [key]: value } }
                    : p,
                )
              }
              onComplete={complete}
              onActivity={activityCallback}
              onNext={
                selected.kind === "lesson" && lessons.indexOf(selected) < 11
                  ? () => open(lessons[lessons.indexOf(selected) + 1])
                  : undefined
              }
            />
          )}
          {page === "chordPractice" && (
            <Chords
              key={chordIndex + ":" + run}
              lessonIndex={chordIndex}
              onComplete={complete}
              onActivity={activityCallback}
            />
          )}
          {page === "freeplay" && (
            <FreePlay key={"freeplay:" + run} onActivity={activityCallback} />
          )}
          {page === "diagnostics" && (
            <AcousticDiagnostics key={"diagnostics:" + run} />
          )}
          {page === "settings" && (
            <>
              <div className="page-heading">
                <div>
                  <span className="eyebrow">{t("HER DENEME BİR ADIM")}</span>
                  <h1>{t("İlerlemen, seninle.")}</h1>
                  <p>
                    {Math.floor(progress.activeSeconds / 60)}
                    {t(" dakika etkin çalışma · ")}
                    {progress.records.length}
                    {t(" tamamlanan deneme")}
                  </p>
                </div>
              </div>
              <section className="card backup-card">
                <h2>{t("Yerel yedeğin")}</h2>
                <p>
                  {t(
                    "İlerlemen ve MIDI dosyaların bu tarayıcıda saklanır. Başka bir cihaza geçmeden önce yedek al.",
                  )}
                </p>
                <div className="toolbar">
                  <button className="primary" onClick={download}>
                    {t("Yedek dışa aktar")}
                  </button>
                  <label className="file-button">
                    {t("Yedek geri yükle")}
                    <input
                      aria-label={t("Yedek geri yükle")}
                      type="file"
                      accept=".json"
                      onChange={(e) => {
                        void importBackup(e.target.files?.[0]);
                        e.target.value = "";
                      }}
                    />
                  </label>
                </div>
                <p className="small">
                  {t(
                    "Geri yükleme, bu cihazdaki mevcut ilerlemeyi yedekteki kayıtlarla değiştirir. Önce güncel yedeğini dışa aktar.",
                  )}
                </p>
              </section>
              <section className="card">
                <h2>{t("Çalışma geçmişi")}</h2>
                <p className="small">
                  {t(
                    "MIDI: nota girişi doğrulandı. Ekran: nota seçimi kontrolü. Mikrofon: ölçülmemiş tek nota tahmini. Öz değerlendirme ve eski kayıtlar otomatik doğrulama değildir.",
                  )}
                </p>
                {!progress.records.length ? (
                  <div className="empty">
                    {t("İlk notanla başla. Çalışmaların burada görünecek.")}
                  </div>
                ) : (
                  <div className="history">
                    {progress.records
                      .slice()
                      .reverse()
                      .map((r, i) => (
                        <div key={i}>
                          <div>
                            <strong>
                              {all.find((s) => s.id === r.id)
                                ? pieceName(all.find((s) => s.id === r.id)!)
                                : t(
                                    (r.id.startsWith("chord-")
                                      ? chordLessons[Number(r.id.slice(6))]
                                          ?.title
                                      : t("Akor keşfi")) ?? r.id,
                                  )}
                            </strong>
                            <small>
                              {new Date(r.date).toLocaleDateString(locale)}
                              {t(" ·")}{" "}
                              {r.hand === "R"
                                ? t("Sağ el")
                                : r.hand === "L"
                                  ? t("Sol el")
                                  : t("İki el / eski kayıt")}
                            </small>
                          </div>
                          <span className="pill">
                            {t(evidenceLabel[r.evidence])}
                          </span>
                          <span>
                            {r.attempts
                              ? Math.round((100 * r.correct) / r.attempts) + "%"
                              : "—"}
                          </span>
                        </div>
                      ))}
                  </div>
                )}
              </section>
            </>
          )}
          </ErrorBoundary>
          <footer>
            <span>
              {t("Piano Lab ")}
              <i>{t("·")}</i>
              {t(" Küçük adımlar, gerçek müzik.")}
            </span>
            <details>
              <summary>{t("Ses kaynağı ve sınırlar")}</summary>
              <p>
                {t("TimGM6mb · Tim Brechbill / David Bolton · GPL-2.")}{" "}
                <a href={`${import.meta.env.BASE_URL}audio/LICENSE.txt`}>
                  {t("Lisans metni")}
                </a>
                {t(
                  ". Ses örnekleri yereldir. Mikrofon verisi sunucuya gönderilmez. Akustik akor algılama ve ritim doğrulama bu sürümde yoktur.",
                )}
              </p>
            </details>
          </footer>
        </main>
      </div>
    </div>
  );
}
