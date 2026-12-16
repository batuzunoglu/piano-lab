import { describe, expect, it } from "vitest";
import { ACADEMY_LESSONS } from "../src/academy/lessons";
import { lessons, pieces } from "../src/curriculum";
import { ACADEMY_REPERTOIRE } from "../src/curriculum/repertoire";
import { midiToFrequency } from "../src/input/pitch";
import { parseMidi } from "../src/midi";
import {
  eventsToNotationScore,
  parseTimeSignature,
  slotDurationSum,
} from "../src/notation/model";
import { playbackEvents, selectEvents } from "../src/practice";
import {
  DEFAULT_CHORD_GATE_OPTIONS,
  SimultaneousChordGate,
} from "../src/practice/chordFeedback";
import {
  buildNoteGroups,
  buildPracticeTimeline,
  describeGroupActions,
  evaluateSimultaneousSet,
  evaluateSingleGroupNote,
  initialGroupPractice,
  sliceLoopEvents,
  splitPhraseChunks,
} from "../src/practice/groups";
import type { NoteEvent } from "../src/types";
import { waitTimeline } from "../src/ui/pianoGeometry";

const mkPitch = (
  midi: number,
  onsetMs: number,
  attackId: number,
  confidence = 0.9,
) => ({
  midi,
  frequencyHz: midiToFrequency(midi, 440),
  cents: 0,
  confidence,
  onsetLikely: false,
  onsetMs,
  attackId,
});

describe("Ode to Joy synchronization & shared group-aware timeline", () => {
  const ode = pieces.find((p) => p.id === "ode")!;

  it("begins with simultaneous C3 and E4 at t=0 and preserves individual durations across roll, notation, playback, and groups", () => {
    const timeline = buildPracticeTimeline(ode.events, { beatsPerMeasure: 4 });
    const roll = waitTimeline(ode.events);
    const playback = playbackEvents(timeline.events, false);
    const score = eventsToNotationScore(timeline.events, {
      clef: "grand",
      timeSignature: ode.timeSignature ?? "4/4",
      keySignature: ode.keySignature ?? "C",
    });

    // Group 0: simultaneous C3(48, d=4, f=5, L) and E4(64, d=1, f=3, R)
    expect(timeline.groups[0].startBeat).toBe(0);
    expect(timeline.groups[0].midis).toEqual([48, 64]);
    expect(timeline.groups[0].notes).toEqual([
      { n: 48, t: 0, d: 4, hand: "L", f: 5 },
      { n: 64, t: 0, d: 1, hand: "R", f: 3 },
    ]);

    // Roll and playback preserve exact t=0 simultaneous onset and individual d=4 vs d=1
    expect(roll[0]).toMatchObject({ n: 48, t: 0, d: 4, hand: "L", f: 5 });
    expect(roll[1]).toMatchObject({ n: 64, t: 0, d: 1, hand: "R", f: 3 });
    expect(playback[0]).toMatchObject({ n: 48, t: 0, d: 4 });
    expect(playback[1]).toMatchObject({ n: 64, t: 0, d: 1 });

    // Notation agrees on measure 1: bass has whole note C3 at beat 0; treble has quarter E4 at beat 0
    expect(score.measures[0].bass[0].beatOffset).toBe(0);
    expect(score.measures[0].bass[0].duration).toBe("w");
    expect(score.measures[0].bass[0].groupIndex).toBe(0);
    expect(score.measures[0].treble[0].beatOffset).toBe(0);
    expect(score.measures[0].treble[0].duration).toBe("q");
    expect(score.measures[0].treble[0].groupIndex).toBe(0);

    // Groups 1, 2, 3 keep C3(48) sustained while E4, F4, G4 are attacked
    expect(timeline.groups[1].startBeat).toBe(1);
    expect(timeline.groups[1].midis).toEqual([64]);
    expect(timeline.groups[1].sustainedMidis).toEqual([48]);
    expect(timeline.groups[1].repeatedMidis).toEqual([64]);

    expect(timeline.groups[2].midis).toEqual([65]);
    expect(timeline.groups[2].sustainedMidis).toEqual([48]);
    expect(timeline.groups[3].midis).toEqual([67]);
    expect(timeline.groups[3].sustainedMidis).toEqual([48]);

    // Group 4 (bar 2, t=4): G3 + G4, C3 released, G4 repeated
    expect(timeline.groups[4].startBeat).toBe(4);
    expect(timeline.groups[4].midis).toEqual([55, 67]);
    expect(timeline.groups[4].sustainedMidis).toEqual([]);
    expect(timeline.groups[4].releasedMidis).toContain(48);
    expect(timeline.groups[4].repeatedMidis).toEqual([67]);
  });

  it("supports R, L, and all hand selections cleanly", () => {
    const rightGroups = buildNoteGroups(selectEvents(ode.events, "R"));
    const leftGroups = buildNoteGroups(selectEvents(ode.events, "L"));
    const allGroups = buildNoteGroups(selectEvents(ode.events, "all"));

    expect(rightGroups[0].midis).toEqual([64]);
    expect(leftGroups[0].midis).toEqual([48]);
    expect(allGroups[0].midis).toEqual([48, 64]);
  });

  it("rebases loop slices and listen-repeat phrase chunks synchronously without spilling past bar boundaries", () => {
    const looped = sliceLoopEvents(ode.events, [2, 3], 4);
    const loopGroups = buildNoteGroups(looped, { beatsPerMeasure: 4 });
    expect(loopGroups[0].startBeat).toBe(0);
    expect(loopGroups[0].midis).toEqual([55, 67]);
    const loopScore = eventsToNotationScore(looped, { timeSignature: "4/4" });
    expect(loopScore.measureCount).toBe(2);

    const fullGroups = buildNoteGroups(ode.events, { beatsPerMeasure: 4 });
    const chunks = splitPhraseChunks(fullGroups, 2, 4);
    expect(chunks.length).toBe(4);
    expect(chunks[1].startMeasure).toBe(3);
    expect(chunks[1].beatOffset).toBe(8);
    // Phrase 2 events must rebase to beat 0 (not beat 8!) so staff & roll stay in sync
    const p2Groups = buildNoteGroups(chunks[1].events, { beatsPerMeasure: 4 });
    expect(p2Groups[0].startBeat).toBe(0);
    expect(p2Groups[0].midis).toEqual([48, 60]);
    const p2Score = eventsToNotationScore(chunks[1].events, {
      timeSignature: "4/4",
    });
    expect(p2Score.measureCount).toBe(2);
  });
});

describe("practice acceptance consistency, attack consumption, and repeated notes", () => {
  const ode = pieces.find((p) => p.id === "ode")!;
  const groups = buildPracticeTimeline(ode.events, { beatsPerMeasure: 4 }).groups;

  it("keeps SimultaneousChordGate and evaluateSimultaneousSet consistent when accompaniment is sustained", () => {
    const gate = new SimultaneousChordGate();
    let state = initialGroupPractice("wait");

    // Frame 1 & 2 for Group 0: C3 + E4
    const c3 = mkPitch(48, 100, 1);
    const e4 = mkPitch(64, 110, 2);
    gate.evaluate(groups[0].midis, [c3, e4], 110, DEFAULT_CHORD_GATE_OPTIONS);
    const d0 = gate.evaluate(
      groups[0].midis,
      [c3, e4],
      160,
      DEFAULT_CHORD_GATE_OPTIONS,
    );
    expect(d0.accepted).toBe(true);

    // One correct chord advances exactly one group (position 0 -> 1)
    state = evaluateSimultaneousSet(
      state,
      groups,
      d0.analysis.detectedMidis,
      "microphone",
      { sustainedMidis: d0.sustainedTailMidis },
    );
    expect(state.position).toBe(1);
    expect(state.acceptedGroups).toEqual([0]);
    gate.advanceGroup(160, d0.acceptedAttackIds, d0.acceptedFallbackKeys);

    // Group 1 target is [64], while C3(48) stays sustained from Group 0.
    // Re-attacking E4 (attackId=3) while C3 (attackId=1) sustains must be accepted by BOTH gate and evaluateSimultaneousSet!
    const e4Repeat = mkPitch(64, 300, 3);
    const hold1 = gate.evaluate(
      groups[1].midis,
      [c3, e4Repeat],
      300,
      {
        ...DEFAULT_CHORD_GATE_OPTIONS,
        allowedSustainedMidis: groups[1].sustainedMidis,
      },
    );
    expect(hold1.accepted).toBe(false);
    expect(hold1.reason).toBe("holding");
    expect(hold1.sustainedTailMidis).toEqual([48]);
    expect(hold1.freshExtraMidis).toEqual([]);

    const d1 = gate.evaluate(
      groups[1].midis,
      [c3, e4Repeat],
      360,
      {
        ...DEFAULT_CHORD_GATE_OPTIONS,
        allowedSustainedMidis: groups[1].sustainedMidis,
      },
    );
    expect(d1.accepted).toBe(true);
    expect(d1.sustainedTailMidis).toEqual([48]);

    state = evaluateSimultaneousSet(
      state,
      groups,
      d1.analysis.detectedMidis,
      "microphone",
      { sustainedMidis: d1.sustainedTailMidis },
    );
    expect(state.position).toBe(2);
    expect(state.acceptedGroups).toEqual([0, 1]);
  });

  it("does not consume attack IDs inside evaluate() before advanceGroup() is called", () => {
    const gate = new SimultaneousChordGate();
    const p1 = mkPitch(60, 100, 10);
    gate.evaluate([60], [p1], 100, DEFAULT_CHORD_GATE_OPTIONS);
    const d1 = gate.evaluate([60], [p1], 160, DEFAULT_CHORD_GATE_OPTIONS);
    expect(d1.accepted).toBe(true);
    expect(d1.acceptedAttackIds).toEqual([10]);

    // If progression did NOT happen yet (advanceGroup not called), pitch 10 is NOT consumed yet
    expect(gate.isPitchConsumed(p1)).toBe(false);
    const dStillAvailable = gate.evaluate(
      [60],
      [p1],
      210,
      DEFAULT_CHORD_GATE_OPTIONS,
    );
    expect(dStillAvailable.accepted).toBe(true);

    // After advanceGroup commits progression, attackId 10 IS consumed and cannot satisfy a repeated C4
    gate.advanceGroup(210, d1.acceptedAttackIds, d1.acceptedFallbackKeys);
    expect(gate.isPitchConsumed(p1)).toBe(true);
    const repeatedWithoutNewAttack = gate.evaluate(
      [60],
      [p1],
      250,
      DEFAULT_CHORD_GATE_OPTIONS,
    );
    expect(repeatedWithoutNewAttack.accepted).toBe(false);
  });

  it("requires independent physical attacks for repeated notes under both MIDI carryover and acoustic polyphony", () => {
    // 1. Acoustic gate: holding C3 + E4 from Group 0 cannot satisfy Group 1 (repeated E4) without a new attackId
    const gate = new SimultaneousChordGate();
    const c3 = mkPitch(48, 100, 1);
    const e4 = mkPitch(64, 100, 2);
    gate.evaluate([48, 64], [c3, e4], 100, DEFAULT_CHORD_GATE_OPTIONS);
    const d0 = gate.evaluate([48, 64], [c3, e4], 160, DEFAULT_CHORD_GATE_OPTIONS);
    expect(d0.accepted).toBe(true);
    gate.advanceGroup(160, d0.acceptedAttackIds, d0.acceptedFallbackKeys);

    const staleRepeat = gate.evaluate([64], [c3, e4], 220, {
      ...DEFAULT_CHORD_GATE_OPTIONS,
      allowedSustainedMidis: [48],
    });
    expect(staleRepeat.accepted).toBe(false);
    expect(["stale-notes", "already-consumed"]).toContain(staleRepeat.reason);

    // 2. MIDI carryover: Ode to Joy Group 3 (G4=67) -> Group 4 (G3=55 + G4=67)
    // Holding G4 while striking G3 must NOT satisfy Group 4 until G4 is released and re-pressed!
    let s = initialGroupPractice("wait");
    s = { ...s, position: 3, acceptedGroups: [0, 1, 2], correct: 3 };
    s = evaluateSingleGroupNote(s, groups, 67, "midi", {
      heldMidis: new Set([67]),
      allowedSustainedMidis: groups[3].sustainedMidis,
    });
    expect(s.position).toBe(4);
    expect(s.carryoverHeldMidis).toContain(67);

    // Press G3(55) while G4(67) is still held from previous group
    s = evaluateSingleGroupNote(s, groups, 55, "midi", {
      heldMidis: new Set([55, 67]),
      allowedSustainedMidis: groups[4].sustainedMidis,
    });
    expect(s.position).toBe(4);
    expect(s.matchedMidis).toEqual([55]);

    // Simulate release of G4 (prune carryover), then fresh press of G4
    s = { ...s, carryoverHeldMidis: [] };
    s = evaluateSingleGroupNote(s, groups, 67, "midi", {
      heldMidis: new Set([55, 67]),
      allowedSustainedMidis: groups[4].sustainedMidis,
    });
    expect(s.position).toBe(5);
  });

  it("allows sustained accompaniment in MIDI mode while rejecting genuine wrong extra keys", () => {
    const twoHandSustained: NoteEvent[] = [
      { n: 48, t: 0, d: 4, hand: "L", f: 5 },
      { n: 64, t: 0, d: 1, hand: "R", f: 3 },
      { n: 64, t: 1, d: 1, hand: "R", f: 3 },
      { n: 67, t: 1, d: 1, hand: "R", f: 5 },
    ];
    const g = buildPracticeTimeline(twoHandSustained).groups;
    let s = initialGroupPractice("wait");
    s = evaluateSingleGroupNote(s, g, 48, "midi", { heldMidis: new Set([48]) });
    s = evaluateSingleGroupNote(s, g, 64, "midi", { heldMidis: new Set([48, 64]) });
    expect(s.position).toBe(1);

    // Simulate releasing E4(64) while keeping C3(48) sustained
    s = { ...s, carryoverHeldMidis: [48] };

    // Pressing wrong note F4(65) while C3 is held must report wrongMidis=[65] without advancing
    s = evaluateSingleGroupNote(s, g, 65, "midi", {
      heldMidis: new Set([48, 65]),
      allowedSustainedMidis: g[1].sustainedMidis,
    });
    expect(s.position).toBe(1);
    expect(s.wrongMidis).toEqual([65]);

    // Releasing F4 and playing E4 + G4 while C3(48) stays sustained advances Group 1
    s = evaluateSingleGroupNote(s, g, 64, "midi", {
      heldMidis: new Set([48, 64]),
      allowedSustainedMidis: g[1].sustainedMidis,
    });
    s = evaluateSingleGroupNote(s, g, 67, "midi", {
      heldMidis: new Set([48, 64, 67]),
      allowedSustainedMidis: g[1].sustainedMidis,
    });
    expect(s.position).toBe(2);
    expect(s.completed).toBe(true);
  });
});

describe("fingering guidance, press/hold/release cues, and unreviewed MIDI imports", () => {
  it("generates separate L/R press, hold, and release instructions", () => {
    const ode = pieces.find((p) => p.id === "ode")!;
    const groups = buildPracticeTimeline(ode.events, { beatsPerMeasure: 4 }).groups;

    const act0 = describeGroupActions(groups, 0);
    expect(act0.L.press).toEqual([
      { midi: 48, hand: "L", finger: 5, durationBeats: 4, isRepeat: false },
    ]);
    expect(act0.R.press).toEqual([
      { midi: 64, hand: "R", finger: 3, durationBeats: 1, isRepeat: false },
    ]);
    expect(act0.L.hold).toEqual([]);
    expect(act0.R.release).toEqual([]);

    const act1 = describeGroupActions(groups, 1);
    expect(act1.L.press).toEqual([]);
    expect(act1.L.hold).toEqual([
      { midi: 48, hand: "L", finger: 5, remainingBeats: 3 },
    ]);
    expect(act1.R.press).toEqual([
      { midi: 64, hand: "R", finger: 3, durationBeats: 1, isRepeat: true },
    ]);

    const act4 = describeGroupActions(groups, 4);
    expect(act4.L.release.map((r) => r.midi)).toEqual([48]);
    expect(act4.L.press.map((p) => p.midi)).toEqual([55]);
    expect(act4.R.press).toEqual([
      { midi: 67, hand: "R", finger: 5, durationBeats: 1, isRepeat: true },
    ]);
  });

  it("leaves imported MIDI fingerings unspecified (f = 0)", () => {
    const track = [0, 144, 60, 90, 96, 128, 60, 0, 0, 255, 47, 0];
    const buf = new Uint8Array([
      77, 84, 104, 100, 0, 0, 0, 6, 0, 0, 0, 1, 0, 96,
      77, 84, 114, 107, 0, 0, 0, track.length, ...track,
    ]).buffer;
    const parsed = parseMidi(buf);
    expect(parsed.every((e) => e.f === 0)).toBe(true);
  });
});

describe("comprehensive repertoire & lesson audit invariants", () => {
  const allItems: Array<{
    label: string;
    events: NoteEvent[];
    timeSignature?: string;
    keySignature?: string;
  }> = [
    ...lessons.map((l) => ({
      label: `lesson:${l.id}`,
      events: l.events,
      timeSignature: l.timeSignature,
      keySignature: l.keySignature,
    })),
    ...pieces.map((p) => ({
      label: `piece:${p.id}`,
      events: p.events,
      timeSignature: p.timeSignature,
      keySignature: p.keySignature,
    })),
    ...ACADEMY_REPERTOIRE.map((r) => ({
      label: `repertoire:${r.id}`,
      events: r.events,
      timeSignature: r.timeSignature,
      keySignature: r.keySignature,
    })),
    ...ACADEMY_LESSONS.flatMap((l) =>
      l.steps
        .filter((s) => s.events && s.events.length > 0)
        .map((s) => ({
          label: `academy:${l.id}:${s.id}`,
          events: s.events!,
          timeSignature: s.timeSignature ?? l.timeSignature,
          keySignature: s.keySignature ?? l.keySignature,
        })),
    ),
  ];

  it("validates pitch bounds, durations, fingerings, non-overlapping same-hand voices, no key collisions, and exact measure sums across all built-in items", () => {
    expect(allItems.length).toBeGreaterThanOrEqual(60);

    for (const item of allItems) {
      const ts = parseTimeSignature(item.timeSignature);
      const beatsPerMeasure =
        ts.beatValue === 8 ? ts.beats / 2 : ts.beats * (4 / ts.beatValue);
      const timeline = buildPracticeTimeline(item.events, { beatsPerMeasure });

      for (const ev of timeline.events) {
        expect(ev.n, `${item.label} midi`).toBeGreaterThanOrEqual(21);
        expect(ev.n, `${item.label} midi`).toBeLessThanOrEqual(108);
        expect(ev.t, `${item.label} t`).toBeGreaterThanOrEqual(0);
        expect(ev.d, `${item.label} d`).toBeGreaterThan(0);
        expect(["R", "L"], `${item.label} hand`).toContain(ev.hand);
        expect([1, 2, 3, 4, 5], `${item.label} finger on ${ev.n}@${ev.t}`).toContain(
          ev.f,
        );
      }

      // Check simultaneous chord fingerings, spans, and no same-MIDI collisions across hands
      for (const g of timeline.groups) {
        for (const h of ["R", "L"] as const) {
          const hn = g.notes
            .filter((n) => n.hand === h)
            .sort((a, b) => a.n - b.n);
          if (hn.length > 1) {
            expect(
              hn[hn.length - 1].n - hn[0].n,
              `${item.label} ${h} span at t=${g.startBeat}`,
            ).toBeLessThanOrEqual(12);
            for (let k = 1; k < hn.length; k++) {
              const low = hn[k - 1];
              const high = hn[k];
              expect(
                low.f,
                `${item.label} ${h} duplicate finger at t=${g.startBeat}`,
              ).not.toBe(high.f);
              if (h === "R") {
                expect(
                  low.f,
                  `${item.label} R inverted finger at t=${g.startBeat}`,
                ).toBeLessThan(high.f);
              } else {
                expect(
                  low.f,
                  `${item.label} L inverted finger at t=${g.startBeat}`,
                ).toBeGreaterThan(high.f);
              }
            }
          }
        }
      }

      // No same-hand consecutive note overlaps
      for (const h of ["R", "L"] as const) {
        const handEvs = timeline.events.filter((e) => e.hand === h);
        for (let i = 1; i < handEvs.length; i++) {
          const prev = handEvs[i - 1];
          const cur = handEvs[i];
          if (Math.abs(prev.t - cur.t) <= 0.04) continue;
          expect(
            prev.t + prev.d,
            `${item.label} ${h} overlap ${prev.n}@${prev.t} -> ${cur.n}@${cur.t}`,
          ).toBeLessThanOrEqual(cur.t + 0.04);
        }
      }

      // No L/R overlapping same-MIDI physical key collision
      const lEvs = timeline.events.filter((e) => e.hand === "L");
      const rEvs = timeline.events.filter((e) => e.hand === "R");
      for (const le of lEvs) {
        for (const re of rEvs) {
          if (le.n !== re.n) continue;
          const overlap =
            le.t < re.t + re.d - 0.04 && re.t < le.t + le.d - 0.04;
          expect(
            overlap,
            `${item.label} L/R collision on MIDI ${le.n} at ${le.t}/${re.t}`,
          ).toBe(false);
        }
      }

      // Staff notation score yields exact measure sums for active staves
      const score = eventsToNotationScore(timeline.events, {
        timeSignature: item.timeSignature,
        keySignature: item.keySignature,
      });
      for (const m of score.measures) {
        if (m.treble.length > 0) {
          expect(
            slotDurationSum(m.treble),
            `${item.label} treble bar ${m.measureIndex + 1}`,
          ).toBe(score.beatsPerMeasure);
        }
        if (m.bass.length > 0) {
          expect(
            slotDurationSum(m.bass),
            `${item.label} bass bar ${m.measureIndex + 1}`,
          ).toBe(score.beatsPerMeasure);
        }
      }
    }
  });
});
