import { afterEach, describe, expect, it } from "vitest";
import {
  buildDailyPlan,
  computeSkillMastery,
  createEmptyAcademyProgress,
  PLACEMENT_QUESTIONS,
  recordAcademyCompletion,
  scorePlacementAssessment,
} from "../src/academy/adaptive";
import {
  buildChordVoicing,
  checkConstructedChord,
  COMMON_PROGRESSIONS,
  harmonizeMelodyMidi,
  progressionToEvents,
} from "../src/academy/chordTheory";
import { ACADEMY_LESSONS, getLessonsForModule } from "../src/academy/lessons";
import { ACADEMY_MODULES } from "../src/academy/modules";
import { SKILL_LABELS } from "../src/academy/types";
import { lessons, pieces, chordLessons } from "../src/curriculum";
import { ACADEMY_REPERTOIRE } from "../src/curriculum/repertoire";
import { setLocale, translate } from "../src/i18n";
import academyDict from "../src/i18n/academy.en.json";
import uiDict from "../src/i18n/ui.en.json";
import {
  beatsToVexDuration,
  decomposeBeatsToRests,
  eventsToNotationScore,
  inferClef,
  midiToVexKey,
} from "../src/notation/model";
import {
  emptyProgress,
  parseBackup,
  saveAcademyLessonCompletion,
} from "../src/persistence";
import {
  buildNoteGroups,
  evaluateSimultaneousSet,
  evaluateSingleGroupNote,
  groupAccuracySummary,
  initialGroupPractice,
  scaleTempo,
  sliceLoopEvents,
  splitPhraseChunks,
} from "../src/practice/groups";

afterEach(() => {
  setLocale("tr");
});

describe("standard notation model", () => {
  it("infers treble, bass, and grand clefs accurately", () => {
    expect(inferClef([{ n: 60, t: 0, d: 1, hand: "R", f: 1 }])).toBe("treble");
    expect(inferClef([{ n: 48, t: 0, d: 1, hand: "L", f: 5 }])).toBe("bass");
    expect(
      inferClef([
        { n: 48, t: 0, d: 1, hand: "L", f: 5 },
        { n: 64, t: 0, d: 1, hand: "R", f: 3 },
      ]),
    ).toBe("grand");
  });

  it("maps MIDI pitches to sharp or flat Vex keys based on key signature", () => {
    expect(midiToVexKey(66, "G")).toEqual({
      key: "f#/4",
      pitch: "F#4",
      accidental: "#",
      step: "f",
    });
    expect(midiToVexKey(70, "F")).toEqual({
      key: "bb/4",
      pitch: "BB4",
      accidental: "b",
      step: "b",
    });
  });

  it("maps durations and decomposes rests cleanly", () => {
    expect(beatsToVexDuration(3)).toEqual({ duration: "h", dotted: true, beats: 3 });
    expect(beatsToVexDuration(0.5)).toEqual({ duration: "8", dotted: false, beats: 0.5 });
    expect(decomposeBeatsToRests(3)).toEqual([{ duration: "h", dotted: true, beats: 3 }]);
    expect(decomposeBeatsToRests(2.5)).toEqual([
      { duration: "h", dotted: false, beats: 2 },
      { duration: "8", dotted: false, beats: 0.5 },
    ]);
  });

  it("splits 3/4 and 4/4 events into grand-staff measures with group indices", () => {
    const score = eventsToNotationScore(
      [
        { n: 48, t: 0, d: 1, hand: "L", f: 5 },
        { n: 60, t: 0, d: 1, hand: "R", f: 1 },
        { n: 64, t: 0, d: 1, hand: "R", f: 3 },
        { n: 67, t: 3, d: 3, hand: "R", f: 5 },
      ],
      { clef: "auto", timeSignature: "3/4", keySignature: "C" },
    );
    expect(score.clef).toBe("grand");
    expect(score.measureCount).toBe(2);
    expect(score.measures[0].treble[0].notes.map((n) => n.midi)).toEqual([60, 64]);
    expect(score.measures[0].treble[0].groupIndex).toBe(0);
    expect(score.measures[1].treble[0].duration).toBe("h");
    expect(score.measures[1].treble[0].dotted).toBe(true);
  });
});

describe("first-class simultaneous note groups & modes", () => {
  const twoHandEvents = [
    { n: 48, t: 0, d: 1, hand: "L" as const, f: 5 },
    { n: 60, t: 0, d: 1, hand: "R" as const, f: 1 },
    { n: 64, t: 0, d: 1, hand: "R" as const, f: 3 },
    { n: 67, t: 4, d: 1, hand: "R" as const, f: 5 },
  ];

  it("groups simultaneous notes and slices bar loops cleanly", () => {
    const groups = buildNoteGroups(twoHandEvents, { beatsPerMeasure: 4 });
    expect(groups).toHaveLength(2);
    expect(groups[0].midis).toEqual([48, 60, 64]);
    expect(groups[0].measure).toBe(1);
    expect(groups[1].measure).toBe(2);

    const looped = sliceLoopEvents(twoHandEvents, [2, 2], 4);
    expect(looped).toHaveLength(1);
    expect(looped[0].t).toBe(0);
    expect(looped[0].n).toBe(67);
  });

  it("enforces simultaneous MIDI chords and blocks wait-mode rhythm credit", () => {
    const groups = buildNoteGroups(twoHandEvents);
    let waitState = initialGroupPractice("wait");
    expect(waitState.rhythmEligible).toBe(false);

    // Partial MIDI hold is not yet complete
    waitState = evaluateSingleGroupNote(waitState, groups, 48, "midi", {
      mode: "wait",
      heldMidis: new Set([48, 60]),
    });
    expect(waitState.position).toBe(0);
    expect(waitState.matchedMidis).toEqual([48, 60]);

    // Complete simultaneous MIDI hold advances group 0
    waitState = evaluateSingleGroupNote(waitState, groups, 64, "midi", {
      mode: "wait",
      heldMidis: new Set([48, 60, 64]),
    });
    expect(waitState.position).toBe(1);
    expect(groupAccuracySummary(waitState).rhythmAccuracy).toBeNull();

    // Wrong note does not advance
    const beforeWrong = waitState;
    waitState = evaluateSingleGroupNote(waitState, groups, 66, "midi", {
      mode: "wait",
      heldMidis: new Set([66]),
    });
    expect(waitState.position).toBe(beforeWrong.position);
    expect(waitState.wrongMidis).toEqual([66]);
  });

  it("evaluates simultaneous microphone sets separately and tracks timed rhythm mode", () => {
    const groups = buildNoteGroups(twoHandEvents);
    let rhythmState = initialGroupPractice("rhythm");

    // Wrong extra note in simultaneous chord fails
    rhythmState = evaluateSimultaneousSet(
      rhythmState,
      groups,
      [48, 60, 64, 65],
      "microphone",
      { mode: "rhythm", timingErrorMs: 40 },
    );
    expect(rhythmState.position).toBe(0);
    expect(rhythmState.wrongMidis).toEqual([65]);

    // Exact simultaneous match advances and records timing offset
    rhythmState = evaluateSimultaneousSet(
      rhythmState,
      groups,
      [48, 60, 64],
      "microphone",
      { mode: "rhythm", timingErrorMs: 40 },
    );
    expect(rhythmState.position).toBe(1);

    // Second group outside tolerance misses timing window
    rhythmState = evaluateSingleGroupNote(rhythmState, groups, 67, "midi", {
      mode: "rhythm",
      heldMidis: new Set([67]),
      timingErrorMs: 420,
    });
    expect(rhythmState.completed).toBe(true);
    const acc = groupAccuracySummary(rhythmState);
    expect(acc.rhythmAccuracy).toBe(50);
  });

  it("chunks listen-and-repeat phrases and scales tempo presets", () => {
    const groups = buildNoteGroups(twoHandEvents, { beatsPerMeasure: 4 });
    const chunks = splitPhraseChunks(groups, 1);
    expect(chunks).toHaveLength(2);
    expect(scaleTempo(80, 0.75)).toBe(60);
  });
});

describe("curriculum, chord theory, and repertoire integrity", () => {
  it("preserves existing 12 technique lessons, 17 songs, and 8 chord lessons", () => {
    expect(lessons).toHaveLength(12);
    expect(pieces).toHaveLength(17);
    expect(chordLessons.length).toBeGreaterThanOrEqual(8);
  });

  it("defines 12 progressive modules: 1–6 active (30 lessons) and 7–12 planned (0 lessons)", () => {
    expect(ACADEMY_MODULES).toHaveLength(12);
    const active = ACADEMY_MODULES.filter((m) => m.status === "active");
    const planned = ACADEMY_MODULES.filter((m) => m.status === "planned");
    expect(active.map((m) => m.order)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(planned.map((m) => m.order)).toEqual([7, 8, 9, 10, 11, 12]);

    expect(ACADEMY_LESSONS).toHaveLength(30);
    const ids = new Set(ACADEMY_LESSONS.map((l) => l.id));
    expect(ids.size).toBe(30);

    for (const mod of active) {
      const modLessons = getLessonsForModule(mod.id);
      expect(modLessons).toHaveLength(5);
      expect(mod.repertoireIds).toHaveLength(2);
    }

    for (const mod of planned) {
      expect(mod.lessonIds).toEqual([]);
      expect(mod.repertoireIds).toEqual([]);
      expect(getLessonsForModule(mod.id)).toEqual([]);
    }
  });

  it("includes 12 repertoire pieces with provenance, license, fingerings, and sections", () => {
    expect(ACADEMY_REPERTOIRE).toHaveLength(12);
    for (const rep of ACADEMY_REPERTOIRE) {
      expect(["Original (Piano Lab)", "Public Domain"]).toContain(rep.license);
      expect(rep.provenance.length).toBeGreaterThan(10);
      expect(rep.sections.length).toBeGreaterThanOrEqual(2);
      expect(rep.events.length).toBeGreaterThan(0);
    }
  });

  it("validates unguided chord construction, inversions, progressions, and harmonization", () => {
    const fMaj = buildChordVoicing(5, "maj", 0, 4);
    expect(fMaj.midis).toEqual([65, 69, 72]);

    expect(checkConstructedChord([65, 69, 72], 5, "maj", 0).correct).toBe(true);
    expect(checkConstructedChord([65, 68, 72], 5, "maj", 0).correct).toBe(false);

    // 1st inversion check C/E requires bass note E when exactInversion = true
    expect(
      checkConstructedChord([60, 64, 67], 0, "maj", 1, { exactInversion: true }).correct,
    ).toBe(false);
    expect(
      checkConstructedChord([64, 67, 72], 0, "maj", 1, { exactInversion: true }).correct,
    ).toBe(true);

    expect(progressionToEvents(COMMON_PROGRESSIONS[0], 0, "L").length).toBeGreaterThanOrEqual(12);
    expect(harmonizeMelodyMidi(65, 0).roman).toBe("IV");
    expect(harmonizeMelodyMidi(62, 0).roman).toBe("V");
  });
});

describe("placement, adaptive review, persistence, and bilingual coverage", () => {
  it("scores optional placement without unlocking full mastery without practice", () => {
    const allCorrect = Object.fromEntries(
      PLACEMENT_QUESTIONS.map((q) => [q.id, q.correctChoiceId]),
    );
    const high = scorePlacementAssessment(allCorrect);
    expect(high.estimatedModuleId).toBe("mod-06");
    const masteryFromPlacement = computeSkillMastery([], high);
    expect(masteryFromPlacement.chords).toBeLessThanOrEqual(45);

    const low = scorePlacementAssessment({});
    expect(low.estimatedModuleId).toBe("mod-01");
  });

  it("separates wait-mode rhythm mastery and weighs self-check below MIDI", () => {
    const waitComp = recordAcademyCompletion(createEmptyAcademyProgress(), {
      lessonId: "acad-03-01", // includes rhythm skill
      moduleId: "mod-03",
      completedAt: "2026-12-03T10:00:00.000Z",
      evidence: "midi",
      pitchAccuracy: 100,
      rhythmAccuracy: null, // wait mode
      durationSec: 120,
    });
    expect(waitComp.skillMastery.rhythm).toBe(0);

    const rhythmComp = recordAcademyCompletion(createEmptyAcademyProgress(), {
      lessonId: "acad-03-01",
      moduleId: "mod-03",
      completedAt: "2026-12-03T10:05:00.000Z",
      evidence: "midi",
      pitchAccuracy: 100,
      rhythmAccuracy: 95,
      durationSec: 120,
    });
    expect(rhythmComp.skillMastery.rhythm).toBeGreaterThan(60);

    const selfCheck = recordAcademyCompletion(createEmptyAcademyProgress(), {
      lessonId: "acad-01-01",
      moduleId: "mod-01",
      completedAt: "2026-12-03T10:05:00.000Z",
      evidence: "self",
      pitchAccuracy: 100,
      rhythmAccuracy: null,
      durationSec: 60,
    });
    const midiCheck = recordAcademyCompletion(createEmptyAcademyProgress(), {
      lessonId: "acad-01-01",
      moduleId: "mod-01",
      completedAt: "2026-12-03T10:05:00.000Z",
      evidence: "midi",
      pitchAccuracy: 100,
      rhythmAccuracy: null,
      durationSec: 60,
    });
    expect(midiCheck.skillMastery.keyboard).toBeGreaterThan(
      selfCheck.skillMastery.keyboard,
    );
  });

  it("recommends next active lesson and due review without ever completing planned modules", () => {
    const progressed = recordAcademyCompletion(createEmptyAcademyProgress(), {
      lessonId: "acad-01-01",
      moduleId: "mod-01",
      completedAt: "2026-12-01T10:00:00.000Z",
      evidence: "screen",
      pitchAccuracy: 70,
      rhythmAccuracy: null,
      durationSec: 90,
    });
    const plan = buildDailyPlan(
      progressed,
      Date.parse("2026-12-10T10:00:00.000Z"),
    );
    expect(plan.nextLesson?.id).toBe("acad-01-02");
    expect(plan.dueReviewLesson?.id).toBe("acad-01-01");
    expect(plan.activeTotalCount).toBe(30);
    expect(plan.activeCompletionCount).toBe(1);
  });

  it("preserves backward-compatible backups and validates academy payload", () => {
    const legacy = emptyProgress();
    const parsedLegacy = parseBackup(JSON.stringify(legacy));
    expect(parsedLegacy.academy).toBeUndefined();

    const withAcademy = saveAcademyLessonCompletion(legacy, {
      lessonId: "acad-01-01",
      moduleId: "mod-01",
      completedAt: "2026-12-03T10:00:00.000Z",
      evidence: "screen",
      pitchAccuracy: 90,
      rhythmAccuracy: null,
      durationSec: 65,
    });
    const roundTripped = parseBackup(JSON.stringify(withAcademy));
    expect(roundTripped.academy?.completions).toHaveLength(1);
    expect(roundTripped.academy?.lastLessonId).toBe("acad-01-01");
  });

  it("translates all Academy modules, lessons, repertoire, and placement items into English", () => {
    const combined = {
      ...(uiDict as Record<string, string>),
      ...(academyDict as Record<string, string>),
    };
    const inspect = [
      ...Object.values(SKILL_LABELS),
      ...ACADEMY_MODULES.flatMap((m) => [m.title, m.subtitle, ...m.objectives]),
      ...ACADEMY_LESSONS.flatMap((l) => [
        l.title,
        l.summary,
        ...l.objectives,
        ...l.steps.flatMap((s) => [
          s.title,
          s.body,
          s.goal,
          ...(s.tip ? [s.tip] : []),
          ...(s.chordChallenge ? [s.chordChallenge.prompt] : []),
          ...(s.earPrompt
            ? [
                s.earPrompt.hint,
                ...s.earPrompt.choices.map((c) => c.label),
              ]
            : []),
        ]),
      ]),
      ...ACADEMY_REPERTOIRE.flatMap((r) => [
        r.name,
        r.desc,
        r.level,
        r.guide ?? "",
        r.tip ?? "",
        r.provenance,
        r.license,
      ]),
      ...PLACEMENT_QUESTIONS.flatMap((q) => [
        q.prompt,
        q.hint,
        ...q.choices.map((c) => c.label),
      ]),
    ].filter(Boolean);

    for (const s of inspect) {
      expect(combined[s], `Missing EN translation for: ${s}`).toBeTruthy();
      expect(translate(s, "en")).toBe(combined[s]);
    }
  });
});
