import type { ClefMode } from "../notation/model";
import type { NotationViewMode, PracticeMode } from "../practice/groups";
import type { Evidence, NoteEvent, Piece, Quality } from "../types";

export type SkillId =
  | "keyboard"
  | "reading"
  | "rhythm"
  | "technique"
  | "scales-intervals"
  | "chords"
  | "two-hand"
  | "ear-training";

export const ALL_SKILLS: readonly SkillId[] = [
  "keyboard",
  "reading",
  "rhythm",
  "technique",
  "scales-intervals",
  "chords",
  "two-hand",
  "ear-training",
] as const;

export const SKILL_LABELS: Record<SkillId, string> = {
  keyboard: "Klavye coğrafyası",
  reading: "Nota okuma",
  rhythm: "Ritim ve ölçü",
  technique: "Teknik ve parmak",
  "scales-intervals": "Diziler ve aralıklar",
  chords: "Akorlar ve armoni",
  "two-hand": "İki el koordinasyonu",
  "ear-training": "Kulak eğitimi",
};

export type ModuleStatus = "active" | "planned";
export type DifficultyLevel =
  | "beginner"
  | "early-elementary"
  | "elementary"
  | "intermediate";

export interface AcademyModule {
  id: string;
  order: number;
  title: string;
  subtitle: string;
  status: ModuleStatus;
  difficulty: DifficultyLevel;
  skills: SkillId[];
  prerequisites: string[];
  objectives: string[];
  estimatedMinutes: number;
  lessonIds: string[];
  repertoireIds: string[];
}

export type LessonStepKind =
  | "concept"
  | "warmup"
  | "notation"
  | "practice"
  | "chord-build"
  | "ear"
  | "rhythm"
  | "review";

export interface ChordBuildChallenge {
  rootPc: number;
  quality: Quality;
  inversion: 0 | 1 | 2;
  exactInversion?: boolean;
  prompt: string;
}

export interface EarChoice {
  id: string;
  label: string;
}

export interface EarPromptChallenge {
  kind: "interval" | "chord" | "melody";
  targetMidis: number[];
  sequential: boolean;
  choices: EarChoice[];
  correctChoiceId: string;
  hint: string;
}

export interface LessonStep {
  id: string;
  kind: LessonStepKind;
  title: string;
  body: string;
  goal: string;
  tip?: string;
  events?: NoteEvent[];
  clef?: ClefMode;
  timeSignature?: string;
  keySignature?: string;
  practiceMode?: PracticeMode;
  defaultView?: NotationViewMode;
  hideFingers?: boolean;
  hideNoteNames?: boolean;
  chordChallenge?: ChordBuildChallenge;
  earPrompt?: EarPromptChallenge;
}

export interface AcademyLesson {
  id: string;
  moduleId: string;
  order: number;
  title: string;
  summary: string;
  prerequisites: string[];
  objectives: string[];
  skills: SkillId[];
  difficulty: DifficultyLevel;
  estimatedMinutes: number;
  clef: ClefMode;
  timeSignature: string;
  keySignature: string;
  steps: LessonStep[];
  completionRule: {
    minPitchAccuracy: number;
    requirePracticeStep: boolean;
    requireRhythmMode?: boolean;
  };
}

export interface RepertoireSection {
  id: string;
  title: string;
  startMeasure: number;
  endMeasure: number;
}

export interface RepertoirePiece extends Piece {
  moduleId: string;
  clef: ClefMode;
  timeSignature: string;
  keySignature: string;
  bpm: number;
  sections: RepertoireSection[];
  provenance: string;
  license: "Public Domain" | "Original (Piano Lab)";
}

export interface StepAssessment {
  stepId: string;
  kind: LessonStepKind;
  evidence: Evidence;
  pitchAccuracy: number;
  rhythmAccuracy: number | null;
  assisted: boolean;
  arpeggioUsed: boolean;
  experimentalAcoustic: boolean;
  simultaneousVerified: boolean;
  completedAt: string;
}

export interface AcademyCompletion {
  lessonId: string;
  moduleId: string;
  completedAt: string;
  evidence: Evidence;
  pitchAccuracy: number;
  rhythmAccuracy: number | null;
  durationSec: number;
  assisted?: boolean;
  arpeggioUsed?: boolean;
  experimentalAcoustic?: boolean;
  simultaneousVerified?: boolean;
  stepResults?: StepAssessment[];
}

export interface PlacementResult {
  completedAt: string;
  estimatedModuleId: string;
  score: number;
  total: number;
  skillBaseline: Record<SkillId, number>;
}

export interface AcademyProgress {
  completions: AcademyCompletion[];
  placement: PlacementResult | null;
  lastLessonId: string | null;
  skillMastery: Record<SkillId, number>;
  reviewSchedule: Record<string, string>;
}
