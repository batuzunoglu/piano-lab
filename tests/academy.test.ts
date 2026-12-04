import { afterEach, describe, expect, it } from "vitest";
import {
  aggregateStepAssessments,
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
  slotDurationSum,
} from "../src/notation/model";
import {
  emptyProgress,
  parseBackup,
  saveAcademyLessonCompletion,
} from "../src/persistence";
import { playbackEvents } from "../src/practice";
import {
  DEFAULT_CHORD_GATE_OPTIONS,
  SimultaneousChordGate,
} from "../src/practice/chordFeedback";
import {
  buildNoteGroups,
  evaluateSimultaneousSet,
  evaluateSingleGroupNote,
  expectedBeatTimeMs,
  groupAccuracySummary,
  initialGroupPractice,
  moveGroupPosition,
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

  it("splits cross-bar sustained notes with ties and keeps exact bar durations under overlap", () => {
    const score = eventsToNotationScore(
      [
        { n: 60, t: 0, d: 2.5, hand: "R", f: 1 },
        { n: 64, t: 3, d: 2, hand: "R", f: 3 },
      ],
      { clef: "treble", timeSignature: "4/4", keySignature: "C" },
    );
    expect(score.measureCount).toBe(2);
    expect(slotDurationSum(score.measures[0].treble)).toBe(4);
    expect(slotDurationSum(score.measures[1].treble)).toBe(4);

    // Beat 0 note with 2.5 duration decomposes into h + 8 tied intra-measure
    expect(score.measures[0].treble[0].duration).toBe("h");
    expect(score.measures[0].treble[0].notes[0].tieToNext).toBe(true);
    expect(score.measures[0].treble[1].duration).toBe("8");
    expect(score.measures[0].treble[1].notes[0].tieFromPrev).toBe(true);

    // Beat 3 note crossing barline has tieToNext in bar 0 and tieFromPrev continuation in bar 1
    const bar0End = score.measures[0].treble.find((s) => s.beatOffset === 3)!;
    const bar1Start = score.measures[1].treble[0];
    expect(bar0End.notes[0].tieToNext).toBe(true);
    expect(bar0End.groupIndex).toBe(1);
    expect(bar1Start.notes[0].tieFromPrev).toBe(true);
    expect(bar1Start.notes[0].tieId).toBe(bar0End.notes[0].tieId);
    expect(bar1Start.groupIndex).toBeNull();
    expect(bar1Start.sustainGroupIndex).toBe(1);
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

  it("never awards completion when groups are skipped and separates arpeggio from simultaneous mastery", () => {
    const groups = buildNoteGroups(twoHandEvents, { beatsPerMeasure: 4 });
    let s = initialGroupPractice("wait");
    // Skip first group via moveGroupPosition
    s = moveGroupPosition(s, 1, groups.length);
    // Play second group cleanly
    s = evaluateSingleGroupNote(s, groups, 67, "midi", {
      mode: "wait",
      heldMidis: new Set([67]),
    });
    expect(s.completed).toBe(false);
    expect(s.acceptedGroups).toEqual([1]);

    // Completing multi-note group via arpeggio fallback marks arpeggioUsed/assisted, not simultaneousVerified
    let arp = initialGroupPractice("wait");
    for (const midi of [48, 60, 64]) {
      arp = evaluateSingleGroupNote(arp, groups, midi, "midi", {
        mode: "wait",
        heldMidis: new Set([midi]),
        allowArpeggioFallback: true,
      });
    }
    expect(arp.arpeggioUsed).toBe(true);
    expect(arp.assisted).toBe(true);
    expect(arp.simultaneousVerified).toBe(false);
  });

  it("handles mixed single-note and simultaneous chord targets under experimental polyphonic gate", () => {
    const mixedGroups = buildNoteGroups([
      { n: 60, t: 0, d: 1, hand: "R", f: 1 },
      { n: 60, t: 1, d: 1, hand: "R", f: 1 },
      { n: 64, t: 1, d: 1, hand: "R", f: 3 },
      { n: 67, t: 1, d: 1, hand: "R", f: 5 },
      { n: 62, t: 2, d: 1, hand: "R", f: 2 },
    ]);
    const gate = new SimultaneousChordGate();
    let state = initialGroupPractice("wait");

    // Single-note step (index 0)
    const p60 = { midi: 60, confidence: 0.9, frequencyHz: 261.63, cents: 0, onsetLikely: true, onsetMs: 100 };
    gate.evaluate([60], [p60], 100, DEFAULT_CHORD_GATE_OPTIONS);
    const d1 = gate.evaluate([60], [p60], 160, DEFAULT_CHORD_GATE_OPTIONS);
    expect(d1.accepted).toBe(true);
    state = evaluateSimultaneousSet(state, mixedGroups, d1.analysis.detectedMidis, "microphone");
    expect(state.position).toBe(1);
    gate.reset(160);

    // 3-note chord step (index 1)
    const triad = [
      { midi: 60, confidence: 0.9, frequencyHz: 261.63, cents: 0, onsetLikely: true, onsetMs: 220 },
      { midi: 64, confidence: 0.9, frequencyHz: 329.63, cents: 0, onsetLikely: true, onsetMs: 225 },
      { midi: 67, confidence: 0.9, frequencyHz: 392.0, cents: 0, onsetLikely: true, onsetMs: 225 },
    ];
    gate.evaluate([60, 64, 67], triad, 230, DEFAULT_CHORD_GATE_OPTIONS);
    const d2 = gate.evaluate([60, 64, 67], triad, 290, DEFAULT_CHORD_GATE_OPTIONS);
    expect(d2.accepted).toBe(true);
    state = evaluateSimultaneousSet(state, mixedGroups, d2.analysis.detectedMidis, "microphone");
    expect(state.position).toBe(2);
    expect(state.experimentalAcoustic).toBe(true);
    expect(state.simultaneousVerified).toBe(false);
    gate.reset(290);

    // Trailing single note (index 2)
    const p62 = { midi: 62, confidence: 0.9, frequencyHz: 293.66, cents: 0, onsetLikely: true, onsetMs: 360 };
    gate.evaluate([62], [p62], 360, DEFAULT_CHORD_GATE_OPTIONS);
    const d3 = gate.evaluate([62], [p62], 420, DEFAULT_CHORD_GATE_OPTIONS);
    expect(d3.accepted).toBe(true);
    state = evaluateSimultaneousSet(state, mixedGroups, d3.analysis.detectedMidis, "microphone");
    expect(state.completed).toBe(true);
  });

  it("preserves simultaneous demo playback timestamps and computes beat timing against shared anchor", () => {
    const seq = playbackEvents(twoHandEvents, false);
    expect(seq.map((e) => e.t)).toEqual([0, 0, 0, 4]);
    expect(expectedBeatTimeMs(1000, 2, 0, 120)).toBe(2000);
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

    const lesson5Steps = ACADEMY_LESSONS[0].steps;
    // Partial step results block completion
    const incomplete = aggregateStepAssessments(lesson5Steps, {
      [lesson5Steps[2].id]: {
        stepId: lesson5Steps[2].id,
        kind: lesson5Steps[2].kind,
        evidence: "midi",
        pitchAccuracy: 100,
        rhythmAccuracy: null,
        assisted: false,
        arpeggioUsed: false,
        experimentalAcoustic: false,
        simultaneousVerified: true,
        completedAt: "2026-12-03T10:00:00.000Z",
      },
    });
    expect(incomplete.isComplete).toBe(false);
    expect(incomplete.missingStepIds.length).toBe(2);

    // Full step results preserve earlier "self" evidence rather than overwriting with last step's "midi"
    const aggregated = aggregateStepAssessments(lesson5Steps, {
      [lesson5Steps[0].id]: {
        stepId: lesson5Steps[0].id,
        kind: lesson5Steps[0].kind,
        evidence: "screen",
        pitchAccuracy: 100,
        rhythmAccuracy: null,
        assisted: false,
        arpeggioUsed: false,
        experimentalAcoustic: false,
        simultaneousVerified: true,
        completedAt: "2026-12-03T10:00:00.000Z",
      },
      [lesson5Steps[1].id]: {
        stepId: lesson5Steps[1].id,
        kind: lesson5Steps[1].kind,
        evidence: "self",
        pitchAccuracy: 80,
        rhythmAccuracy: null,
        assisted: true,
        arpeggioUsed: false,
        experimentalAcoustic: false,
        simultaneousVerified: false,
        completedAt: "2026-12-03T10:01:00.000Z",
      },
      [lesson5Steps[2].id]: {
        stepId: lesson5Steps[2].id,
        kind: lesson5Steps[2].kind,
        evidence: "midi",
        pitchAccuracy: 100,
        rhythmAccuracy: 90,
        assisted: false,
        arpeggioUsed: false,
        experimentalAcoustic: false,
        simultaneousVerified: true,
        completedAt: "2026-12-03T10:02:00.000Z",
      },
    });
    expect(aggregated.isComplete).toBe(true);
    expect(aggregated.evidence).toBe("self");
    expect(aggregated.assisted).toBe(true);
    expect(aggregated.pitchAccuracy).toBe(90);
    expect(aggregated.rhythmAccuracy).toBe(90);

    // Assisted completion scores strictly below unassisted MIDI completion
    const assistedMastery = computeSkillMastery(
      [
        {
          lessonId: "acad-01-01",
          moduleId: "mod-01",
          completedAt: "2026-12-03T10:05:00.000Z",
          evidence: "midi",
          pitchAccuracy: 100,
          rhythmAccuracy: null,
          durationSec: 60,
          assisted: true,
          arpeggioUsed: true,
        },
      ],
      null,
    );
    expect(midiCheck.skillMastery.keyboard).toBeGreaterThan(
      assistedMastery.keyboard,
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
