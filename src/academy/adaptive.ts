import type { NoteEvent } from "../types";
import { weakerEvidence } from "../practice";
import { ACADEMY_LESSONS } from "./lessons";
import { ACADEMY_MODULES } from "./modules";
import { ACADEMY_REPERTOIRE } from "../curriculum/repertoire";
import {
  ALL_SKILLS,
  type AcademyCompletion,
  type AcademyLesson,
  type AcademyProgress,
  type LessonStep,
  type PlacementResult,
  type RepertoirePiece,
  type SkillId,
  type StepAssessment,
} from "./types";

export interface PlacementQuestion {
  id: string;
  skill: SkillId;
  prompt: string;
  hint: string;
  staffEvents?: NoteEvent[];
  clef?: "treble" | "bass" | "grand";
  timeSignature?: string;
  keySignature?: string;
  audioMidis?: number[];
  audioSequential?: boolean;
  choices: Array<{ id: string; label: string }>;
  correctChoiceId: string;
  weight: number;
}

export const PLACEMENT_QUESTIONS: readonly PlacementQuestion[] = [
  {
    id: "pl-1",
    skill: "keyboard",
    prompt: "İkili siyah tuş grubunun hemen solundaki beyaz tuş hangisidir?",
    hint: "Tüm piyano haritasının başlangıç nirengisidir.",
    choices: [
      { id: "c", label: "Do (C)" },
      { id: "f", label: "Fa (F)" },
      { id: "g", label: "Sol (G)" },
    ],
    correctChoiceId: "c",
    weight: 1,
  },
  {
    id: "pl-2",
    skill: "reading",
    prompt: "Sol anahtarında 2. çizgide görülen bu nirengi notası hangisidir?",
    hint: "Sol anahtarının kıvrımı tam bu çizgiyi sarar.",
    staffEvents: [{ n: 67, t: 0, d: 4, hand: "R", f: 5 }],
    clef: "treble",
    timeSignature: "4/4",
    keySignature: "C",
    choices: [
      { id: "e4", label: "Mi4 (E4)" },
      { id: "g4", label: "Sol4 (G4)" },
      { id: "b4", label: "Si4 (B4)" },
    ],
    correctChoiceId: "g4",
    weight: 1,
  },
  {
    id: "pl-3",
    skill: "reading",
    prompt: "Fa anahtarında iki noktanın arasındaki 4. çizgi hangi notadır?",
    hint: "Bas dizeğinin ana referans notasıdır.",
    staffEvents: [{ n: 53, t: 0, d: 4, hand: "L", f: 2 }],
    clef: "bass",
    timeSignature: "4/4",
    keySignature: "C",
    choices: [
      { id: "c3", label: "Do3 (C3)" },
      { id: "f3", label: "Fa3 (F3)" },
      { id: "g3", label: "Sol3 (G3)" },
    ],
    correctChoiceId: "f3",
    weight: 1,
  },
  {
    id: "pl-4",
    skill: "rhythm",
    prompt: "3/4 ölçüde toplam kaç tane dörtlük vuruş bulunur?",
    hint: "Üst rakam ölçüdeki vuruş sayısını, alt rakam vuruş birimini gösterir.",
    choices: [
      { id: "two", label: "2 vuruş" },
      { id: "three", label: "3 vuruş" },
      { id: "six", label: "6 sekizlik kadar ama dörtlük değil" },
    ],
    correctChoiceId: "three",
    weight: 1,
  },
  {
    id: "pl-5",
    skill: "scales-intervals",
    prompt: "Sol majör (G major) dizisinde hangi nota 1 yarım ses inceltilir?",
    hint: "Tam–Tam–Yarım–Tam–Tam–Tam–Yarım formülünü 7. derecede uygula.",
    choices: [
      { id: "cs", label: "Do♯ (C♯)" },
      { id: "fs", label: "Fa♯ (F♯)" },
      { id: "bb", label: "Si♭ (B♭)" },
    ],
    correctChoiceId: "fs",
    weight: 2,
  },
  {
    id: "pl-6",
    skill: "chords",
    prompt: "Re minör (Dm) akorunu oluşturan sesler hangileridir?",
    hint: "Minör üçlü = Kök + 3 yarım ses + 4 yarım ses.",
    choices: [
      { id: "dm", label: "Re – Fa – La" },
      { id: "dmaj", label: "Re – Fa♯ – La" },
      { id: "ddim", label: "Re – Fa – La♭" },
    ],
    correctChoiceId: "dm",
    weight: 2,
  },
  {
    id: "pl-7",
    skill: "chords",
    prompt: "Do majör tonunda C/E (1. çevrim) yazımında en alt (bas) ses hangisidir?",
    hint: "Bölü işaretinin sağındaki harf en alt sesi belirtir.",
    choices: [
      { id: "c", label: "Do (C)" },
      { id: "e", label: "Mi (E)" },
      { id: "g", label: "Sol (G)" },
    ],
    correctChoiceId: "e",
    weight: 2,
  },
  {
    id: "pl-8",
    skill: "ear-training",
    prompt: "Ses örneğini dinle: Do4’ten sonra çalınan aralık hangisidir?",
    hint: "Açık, boş ve kararlı 5’li tınıyı dinle.",
    audioMidis: [60, 67],
    audioSequential: true,
    choices: [
      { id: "m3", label: "Küçük 3’lü" },
      { id: "p4", label: "Tam 4’lü" },
      { id: "p5", label: "Tam 5’li" },
    ],
    correctChoiceId: "p5",
    weight: 2,
  },
];

export function createEmptySkillMastery(initial = 0): Record<SkillId, number> {
  return ALL_SKILLS.reduce(
    (acc, skill) => {
      acc[skill] = initial;
      return acc;
    },
    {} as Record<SkillId, number>,
  );
}

export function createEmptyAcademyProgress(): AcademyProgress {
  return {
    completions: [],
    placement: null,
    lastLessonId: null,
    skillMastery: createEmptySkillMastery(0),
    reviewSchedule: {},
  };
}

export function scorePlacementAssessment(
  answers: Record<string, string>,
  nowIso = new Date().toISOString(),
): PlacementResult {
  const skillBaseline = createEmptySkillMastery(0);
  const counts = new Map<SkillId, { earned: number; total: number }>();

  let score = 0;
  let weightedEarned = 0;
  let weightedTotal = 0;

  for (const q of PLACEMENT_QUESTIONS) {
    const isCorrect = answers[q.id] === q.correctChoiceId;
    if (isCorrect) score += 1;
    weightedTotal += q.weight;
    if (isCorrect) weightedEarned += q.weight;

    const bucket = counts.get(q.skill) ?? { earned: 0, total: 0 };
    bucket.total += q.weight;
    if (isCorrect) bucket.earned += q.weight;
    counts.set(q.skill, bucket);
  }

  for (const [skill, bucket] of counts.entries()) {
    skillBaseline[skill] = Math.round((100 * bucket.earned) / Math.max(1, bucket.total));
  }

  const ratio = weightedEarned / Math.max(1, weightedTotal);
  let estimatedModuleId = "mod-01";
  if (ratio >= 0.85) estimatedModuleId = "mod-06";
  else if (ratio >= 0.7) estimatedModuleId = "mod-05";
  else if (ratio >= 0.55) estimatedModuleId = "mod-04";
  else if (ratio >= 0.4) estimatedModuleId = "mod-03";
  else if (ratio >= 0.25) estimatedModuleId = "mod-02";

  return {
    completedAt: nowIso,
    estimatedModuleId,
    score,
    total: PLACEMENT_QUESTIONS.length,
    skillBaseline,
  };
}

export interface AggregatedLessonAssessment {
  isComplete: boolean;
  missingStepIds: string[];
  evidence: AcademyCompletion["evidence"];
  pitchAccuracy: number;
  rhythmAccuracy: number | null;
  assisted: boolean;
  arpeggioUsed: boolean;
  experimentalAcoustic: boolean;
  simultaneousVerified: boolean;
  stepResults: StepAssessment[];
}

const ASSESSED_STEP_KINDS = new Set([
  "warmup",
  "practice",
  "rhythm",
  "chord-build",
  "ear",
]);

/**
 * Aggregate assessments across ALL required steps in a lesson (never overwriting earlier
 * step evidence with only the last step's result).
 */
export function aggregateStepAssessments(
  steps: readonly LessonStep[],
  results: Record<string, StepAssessment>,
): AggregatedLessonAssessment {
  const requiredSteps = steps.filter((s) => s.kind !== "review");
  const missingStepIds = requiredSteps
    .filter((s) => !results[s.id])
    .map((s) => s.id);
  const completedList = steps
    .map((s) => results[s.id])
    .filter((r): r is StepAssessment => Boolean(r));

  const interactiveResults = completedList.filter((r) =>
    ASSESSED_STEP_KINDS.has(r.kind),
  );
  const pool =
    interactiveResults.length > 0 ? interactiveResults : completedList;

  let evidence: AcademyCompletion["evidence"] =
    pool[0]?.evidence ?? "screen";
  for (const r of pool) {
    evidence = weakerEvidence(evidence, r.evidence);
  }

  const pitchAccuracy =
    pool.length > 0
      ? Math.round(
          pool.reduce((sum, r) => sum + r.pitchAccuracy, 0) / pool.length,
        )
      : 0;

  const timed = pool.filter(
    (r): r is StepAssessment & { rhythmAccuracy: number } =>
      r.rhythmAccuracy !== null && Number.isFinite(r.rhythmAccuracy),
  );
  const rhythmAccuracy =
    timed.length > 0
      ? Math.round(
          timed.reduce((sum, r) => sum + r.rhythmAccuracy, 0) / timed.length,
        )
      : null;

  const assisted = completedList.some((r) => r.assisted);
  const arpeggioUsed = completedList.some((r) => r.arpeggioUsed);
  const experimentalAcoustic = completedList.some(
    (r) => r.experimentalAcoustic,
  );
  const simultaneousVerified =
    interactiveResults.length > 0 &&
    interactiveResults.every((r) => r.simultaneousVerified) &&
    !assisted &&
    !arpeggioUsed &&
    !experimentalAcoustic &&
    evidence !== "self";

  return {
    isComplete: missingStepIds.length === 0 && requiredSteps.length > 0,
    missingStepIds,
    evidence,
    pitchAccuracy,
    rhythmAccuracy,
    assisted,
    arpeggioUsed,
    experimentalAcoustic,
    simultaneousVerified,
    stepResults: completedList,
  };
}

function completionEvidenceFactor(comp: AcademyCompletion): number {
  let base: number;
  switch (comp.evidence) {
    case "midi":
      base = 1.0;
      break;
    case "screen":
      base = 0.85;
      break;
    case "microphone":
      base = comp.experimentalAcoustic ? 0.65 : 0.8;
      break;
    case "self":
      base = 0.55;
      break;
    case "legacy":
      base = 0.5;
      break;
  }
  if (comp.assisted || comp.arpeggioUsed) {
    base *= 0.78;
  }
  return base;
}

/**
 * Compute deterministic 0..100 skill mastery across all 8 skills.
 * Note:
 * - Self-checks, assisted/arpeggio runs, and experimental acoustic runs are weighted strictly below
 *   unassisted verified MIDI/screen checks.
 * - `rhythm` mastery is NEVER boosted by untimed Wait mode (`rhythmAccuracy === null`).
 */
export function computeSkillMastery(
  completions: readonly AcademyCompletion[],
  placement: PlacementResult | null,
): Record<SkillId, number> {
  const mastery = createEmptySkillMastery(0);

  if (placement) {
    for (const skill of ALL_SKILLS) {
      // Placement gives a modest starting indicator (capped at 45) until confirmed by real lessons
      mastery[skill] = Math.round((placement.skillBaseline[skill] ?? 0) * 0.45);
    }
  }

  const lessonById = new Map(ACADEMY_LESSONS.map((l) => [l.id, l]));
  const skillBuckets = new Map<SkillId, number[]>();

  for (const comp of completions) {
    const lesson = lessonById.get(comp.lessonId);
    if (!lesson) continue;
    const factor = completionEvidenceFactor(comp);
    const pitchScore = Math.max(0, Math.min(100, comp.pitchAccuracy)) * factor;

    for (const skill of lesson.skills) {
      if (skill === "rhythm") {
        // Untimed Wait mode does NOT verify rhythm accuracy!
        if (comp.rhythmAccuracy === null) continue;
        const rhythmScore =
          Math.max(0, Math.min(100, comp.rhythmAccuracy)) * factor;
        const arr = skillBuckets.get("rhythm") ?? [];
        arr.push(Math.round(0.4 * pitchScore + 0.6 * rhythmScore));
        skillBuckets.set("rhythm", arr);
      } else {
        const arr = skillBuckets.get(skill) ?? [];
        arr.push(Math.round(pitchScore));
        skillBuckets.set(skill, arr);
      }
    }
  }

  for (const [skill, values] of skillBuckets.entries()) {
    if (values.length === 0) continue;
    const avg = values.reduce((a, b) => a + b, 0) / values.length;
    const coverageBoost = Math.min(1, values.length / 3);
    const computed = Math.round(avg * (0.7 + 0.3 * coverageBoost));
    mastery[skill] = Math.max(mastery[skill], Math.min(100, computed));
  }

  return mastery;
}

export function nextReviewIso(
  previousIso: string,
  pitchAccuracy: number,
  evidence: AcademyCompletion["evidence"],
): string {
  const base = Date.parse(previousIso) || Date.now();
  const days =
    evidence === "self"
      ? 1
      : pitchAccuracy >= 90
        ? 5
        : pitchAccuracy >= 75
          ? 3
          : 1;
  return new Date(base + days * 86_400_000).toISOString();
}

export function recordAcademyCompletion(
  current: AcademyProgress | undefined,
  completion: AcademyCompletion,
): AcademyProgress {
  const base = current ?? createEmptyAcademyProgress();
  const completions = [
    ...base.completions.filter((c) => c.lessonId !== completion.lessonId),
    completion,
  ];
  const reviewSchedule = {
    ...base.reviewSchedule,
    [completion.lessonId]: nextReviewIso(
      completion.completedAt,
      completion.pitchAccuracy,
      completion.evidence,
    ),
  };
  return {
    completions,
    placement: base.placement,
    lastLessonId: completion.lessonId,
    skillMastery: computeSkillMastery(completions, base.placement),
    reviewSchedule,
  };
}

export interface DailyPracticePlan {
  nextLesson: AcademyLesson | null;
  dueReviewLesson: AcademyLesson | null;
  weakestSkill: SkillId;
  weakestSkillScore: number;
  recommendedRepertoire: RepertoirePiece | null;
  activeCompletionCount: number;
  activeTotalCount: number;
}

export function buildDailyPlan(
  progress: AcademyProgress | undefined,
  nowMs = Date.now(),
): DailyPracticePlan {
  const safe = progress ?? createEmptyAcademyProgress();
  const completedIds = new Set(safe.completions.map((c) => c.lessonId));

  // Only inspect active lessons in Modules 1..6 (Modules 7..12 stay planned with lessonIds=[])
  const activeLessons = ACADEMY_LESSONS.filter((l) => {
    const mod = ACADEMY_MODULES.find((m) => m.id === l.moduleId);
    return mod?.status === "active";
  });

  // Start scan from placement recommendation if learner hasn't done lessons yet
  let startModuleOrder = 1;
  if (safe.placement && safe.completions.length === 0) {
    const mod = ACADEMY_MODULES.find(
      (m) => m.id === safe.placement?.estimatedModuleId,
    );
    if (mod) startModuleOrder = mod.order;
  }

  const orderedPool = [
    ...activeLessons.filter((l) => {
      const mod = ACADEMY_MODULES.find((m) => m.id === l.moduleId);
      return (mod?.order ?? 1) >= startModuleOrder;
    }),
    ...activeLessons,
  ];

  const nextLesson =
    orderedPool.find((l) => !completedIds.has(l.id)) ?? activeLessons[0] ?? null;

  // Due spaced-repetition review: oldest past-due completion (or lowest accuracy completion)
  let dueReviewLesson: AcademyLesson | null = null;
  const dueEntries = Object.entries(safe.reviewSchedule)
    .filter(([, iso]) => {
      const ts = Date.parse(iso);
      return Number.isFinite(ts) && ts <= nowMs;
    })
    .sort((a, b) => Date.parse(a[1]) - Date.parse(b[1]));

  if (dueEntries.length > 0) {
    dueReviewLesson =
      activeLessons.find((l) => l.id === dueEntries[0][0]) ?? null;
  } else if (safe.completions.length > 0) {
    const lowest = [...safe.completions].sort(
      (a, b) => a.pitchAccuracy - b.pitchAccuracy,
    )[0];
    if (lowest && lowest.pitchAccuracy < 90) {
      dueReviewLesson =
        activeLessons.find((l) => l.id === lowest.lessonId) ?? null;
    }
  }

  let weakestSkill: SkillId = ALL_SKILLS[0];
  let weakestSkillScore = Infinity;
  for (const skill of ALL_SKILLS) {
    const val = safe.skillMastery[skill] ?? 0;
    if (val < weakestSkillScore) {
      weakestSkillScore = val;
      weakestSkill = skill;
    }
  }

  const targetModuleId = nextLesson?.moduleId ?? safe.placement?.estimatedModuleId ?? "mod-01";
  const recommendedRepertoire =
    ACADEMY_REPERTOIRE.find((r) => r.moduleId === targetModuleId) ??
    ACADEMY_REPERTOIRE[0] ??
    null;

  return {
    nextLesson,
    dueReviewLesson,
    weakestSkill,
    weakestSkillScore: Number.isFinite(weakestSkillScore) ? weakestSkillScore : 0,
    recommendedRepertoire,
    activeCompletionCount: completedIds.size,
    activeTotalCount: activeLessons.length,
  };
}
