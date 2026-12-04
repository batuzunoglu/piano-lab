import { lessons, pieces, chordLessons } from "../curriculum";
import {
  createEmptySkillMastery,
  recordAcademyCompletion as applyAcademyCompletion,
} from "../academy/adaptive";
import { ALL_SKILLS, type AcademyProgress } from "../academy/types";
import type { Evidence, HandChoice, Piece } from "../types";
export const STORAGE_KEY = "pianolab:progress:v1";
export interface Completion {
  id: string;
  hand: HandChoice;
  evidence: Evidence;
  correct: number;
  attempts: number;
  date: string;
}
export interface Progress {
  version: 1;
  activeSeconds: number;
  records: Completion[];
  imported: Piece[];
  lastId: string | null;
  bestScores: Record<string, number>;
  academy?: AcademyProgress;
}
export const emptyProgress = (): Progress => ({
  version: 1,
  activeSeconds: 0,
  records: [],
  imported: [],
  lastId: null,
  bestScores: {},
});
const obj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const finite = (n: unknown, max = 1e9): n is number =>
  typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= max;
const text = (s: unknown, max = 2000): s is string =>
  typeof s === "string" && s.length <= max;
export function parseBackup(raw: string): Progress {
  if (raw.length > 5e6) throw Error("Yedek en fazla 5 MB olabilir.");
  const p: unknown = JSON.parse(raw);
  const invalid = () => {
    throw Error("Geçersiz veya desteklenmeyen yedek sürümü.");
  };
  if (
    !obj(p) ||
    p.version !== 1 ||
    !finite(p.activeSeconds) ||
    !Array.isArray(p.records) ||
    p.records.length > 10000 ||
    !Array.isArray(p.imported) ||
    p.imported.length > 50 ||
    !(p.lastId === null || text(p.lastId, 150))
  )
    return invalid();
  for (const r of p.records) {
    if (
      !obj(r) ||
      !text(r.id, 150) ||
      typeof r.hand !== "string" ||
      !["R", "L", "all"].includes(r.hand) ||
      typeof r.evidence !== "string" ||
      !["midi", "screen", "microphone", "self", "legacy"].includes(
        r.evidence,
      ) ||
      !finite(r.correct, 5000) ||
      !finite(r.attempts) ||
      r.correct > r.attempts ||
      !text(r.date, 50) ||
      !Number.isFinite(Date.parse(r.date))
    )
      return invalid();
  }
  const ids = new Set<string>([...lessons, ...pieces].map((x) => x.id));
  for (const s of p.imported) {
    if (
      !obj(s) ||
      !text(s.id, 150) ||
      !s.id.startsWith("midi-") ||
      ids.has(s.id) ||
      !text(s.name, 200) ||
      !text(s.desc) ||
      !text(s.level, 200) ||
      s.kind !== "song" ||
      !Array.isArray(s.events) ||
      !s.events.length ||
      s.events.length > 5000
    )
      return invalid();
    if (s.guide !== undefined && !text(s.guide)) return invalid();
    if (s.tip !== undefined && !text(s.tip)) return invalid();
    if (
      s.defaultHand !== undefined &&
      (typeof s.defaultHand !== "string" ||
        !["R", "L", "all"].includes(s.defaultHand))
    )
      return invalid();
    ids.add(s.id);
    for (const e of s.events) {
      if (
        !obj(e) ||
        !finite(e.n, 108) ||
        !Number.isInteger(e.n) ||
        e.n < 21 ||
        !finite(e.t, 1e7) ||
        !finite(e.d, 1e6) ||
        e.d === 0 ||
        typeof e.hand !== "string" ||
        !["R", "L"].includes(e.hand) ||
        !finite(e.f, 5) ||
        !Number.isInteger(e.f)
      )
        return invalid();
    }
  }
  if (p.bestScores === undefined) p.bestScores = {};
  if (
    !obj(p.bestScores) ||
    Object.keys(p.bestScores).length > 1000 ||
    Object.entries(p.bestScores).some(
      ([k, v]) => k.length > 160 || !finite(v, 5000) || !Number.isInteger(v),
    )
  )
    return invalid();
  if (p.academy !== undefined) {
    const a = p.academy;
    if (
      !obj(a) ||
      !Array.isArray(a.completions) ||
      a.completions.length > 500 ||
      !(a.lastLessonId === null || text(a.lastLessonId, 150)) ||
      !(a.placement === null || obj(a.placement)) ||
      !obj(a.skillMastery) ||
      !obj(a.reviewSchedule)
    )
      return invalid();

    for (const c of a.completions) {
      if (
        !obj(c) ||
        !text(c.lessonId, 150) ||
        !text(c.moduleId, 80) ||
        !text(c.completedAt, 60) ||
        !Number.isFinite(Date.parse(c.completedAt)) ||
        typeof c.evidence !== "string" ||
        !["midi", "screen", "microphone", "self", "legacy"].includes(c.evidence) ||
        !finite(c.pitchAccuracy, 100) ||
        !(c.rhythmAccuracy === null || finite(c.rhythmAccuracy, 100)) ||
        !finite(c.durationSec, 86400) ||
        (c.assisted !== undefined && typeof c.assisted !== "boolean") ||
        (c.arpeggioUsed !== undefined && typeof c.arpeggioUsed !== "boolean") ||
        (c.experimentalAcoustic !== undefined &&
          typeof c.experimentalAcoustic !== "boolean") ||
        (c.simultaneousVerified !== undefined &&
          typeof c.simultaneousVerified !== "boolean")
      )
        return invalid();
      if (c.stepResults !== undefined) {
        if (!Array.isArray(c.stepResults) || c.stepResults.length > 50)
          return invalid();
        for (const sr of c.stepResults) {
          if (
            !obj(sr) ||
            !text(sr.stepId, 100) ||
            !text(sr.kind, 30) ||
            typeof sr.evidence !== "string" ||
            !["midi", "screen", "microphone", "self", "legacy"].includes(
              sr.evidence,
            ) ||
            !finite(sr.pitchAccuracy, 100) ||
            !(sr.rhythmAccuracy === null || finite(sr.rhythmAccuracy, 100)) ||
            typeof sr.assisted !== "boolean" ||
            typeof sr.arpeggioUsed !== "boolean" ||
            typeof sr.experimentalAcoustic !== "boolean" ||
            typeof sr.simultaneousVerified !== "boolean" ||
            !text(sr.completedAt, 60) ||
            !Number.isFinite(Date.parse(sr.completedAt))
          )
            return invalid();
        }
      }
    }

    if (a.placement !== null) {
      const pl = a.placement;
      if (
        !text(pl.completedAt, 60) ||
        !Number.isFinite(Date.parse(pl.completedAt)) ||
        !text(pl.estimatedModuleId, 80) ||
        !finite(pl.score, 50) ||
        !finite(pl.total, 50) ||
        !obj(pl.skillBaseline)
      )
        return invalid();
    }

    const mastery = createEmptySkillMastery(0);
    for (const skill of ALL_SKILLS) {
      const val = a.skillMastery[skill];
      if (val !== undefined) {
        if (!finite(val, 100)) return invalid();
        mastery[skill] = val;
      }
    }
    a.skillMastery = mastery;

    for (const [k, v] of Object.entries(a.reviewSchedule)) {
      if (k.length > 150 || !text(v, 60) || !Number.isFinite(Date.parse(v)))
        return invalid();
    }
  }
  return p as unknown as Progress;
}
export function loadProgress(storage: Pick<Storage, "getItem">): {
  progress: Progress;
  warning: string;
} {
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (raw) return { progress: parseBackup(raw), warning: "" };
    const p = emptyProgress();
    for (const item of [...lessons, ...pieces])
      for (const hand of ["R", "L", "all"]) {
        const best = Number(
          storage.getItem("pianolab:" + item.id + ":" + hand),
        );
        if (Number.isInteger(best) && best > 0 && best <= 5000)
          p.bestScores[item.id + ":" + hand] = best;
      }
    for (const s of [...lessons, ...pieces])
      if (storage.getItem("pianolab:complete:" + s.id) === "1")
        p.records.push({
          id: s.id,
          hand: "all",
          evidence: "legacy",
          correct: 0,
          attempts: 0,
          date: new Date().toISOString(),
        });
    chordLessons.slice(0, 8).forEach((_, i) => {
      if (storage.getItem("pianolab:chord:done:" + i) === "1")
        p.records.push({
          id: "chord-" + i,
          hand: "all",
          evidence: "legacy",
          correct: 0,
          attempts: 0,
          date: new Date().toISOString(),
        });
    });
    return {
      progress: p,
      warning: p.records.length
        ? "Eski ilerleme aktarıldı; doğrulama yöntemi bilinmiyor."
        : "",
    };
  } catch {
    return {
      progress: emptyProgress(),
      warning:
        "Yerel kayıt okunamadı. Mevcut kayıt korunur; yeni ilerleme için yedek dışa aktarın.",
    };
  }
}
export function saveProgress(
  storage: Pick<Storage, "setItem">,
  p: Progress,
): string {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(p));
    return "";
  } catch {
    return "İlerleme kaydedilemedi. Lütfen yedek dışa aktarın.";
  }
}
export function recordCompletion(
  p: Progress,
  id: string,
  hand: HandChoice,
  evidence: Evidence,
  correct: number,
  attempts: number,
): Progress {
  return {
    ...p,
    records: [
      ...p.records,
      { id, hand, evidence, correct, attempts, date: new Date().toISOString() },
    ].slice(-10000),
  };
}

export function saveAcademyLessonCompletion(
  p: Progress,
  completion: Parameters<typeof applyAcademyCompletion>[1],
): Progress {
  return {
    ...p,
    academy: applyAcademyCompletion(p.academy, completion),
  };
}
export const evidenceLabel: Record<Evidence, string> = {
  screen: "Ekran kontrolü",
  midi: "MIDI ile doğrulandı",
  microphone: "Tek nota tahmini",
  self: "Öz değerlendirme",
  legacy: "Eski kayıt · yöntem bilinmiyor",
};
