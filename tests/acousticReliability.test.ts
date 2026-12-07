import { describe, expect, it, vi } from "vitest";
import { analyze as analyzeWithPitchPlease } from "@markusstrasser/pitchplease";
import { PianoAudio } from "../src/audio";
import { midiToFrequency } from "../src/input/pitch";
import {
  buildExpectedEventsForScenario,
  getGuidedScenario,
  GUIDED_BENCHMARK_SCENARIOS,
} from "../src/input/guidedBenchmark";
import {
  AttackGate,
  MicrophoneInput,
  type PolyphonicMicStatus,
} from "../src/input/microphone";
import { PolyphonicNoteTracker } from "../src/input/polyphonicDsp";
import {
  defaultRecognitionConfig,
  loadRecognitionConfig,
  resetRecognitionConfig,
  sanitizeRecognitionConfig,
  saveRecognitionConfig,
} from "../src/input/recognitionConfig";
import {
  replayRecordingAcrossEngines,
  serializeDiagnosticCsv,
  serializeDiagnosticJson,
} from "../src/input/replayEngine";
import { SimultaneousChordGate } from "../src/practice/chordFeedback";

function synthChord(
  midis: number[],
  sr = 48000,
  len = 48000,
  amp = 0.16,
): Float32Array {
  const buf = new Float32Array(len);
  const partials = [1.0, 0.62, 0.36, 0.2, 0.11, 0.06];
  for (const m of midis) {
    const f0 = midiToFrequency(m, 440);
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      for (let k = 1; k <= partials.length; k++) {
        if (k * f0 >= sr * 0.45) break;
        buf[i] += amp * partials[k - 1] * Math.sin(2 * Math.PI * k * f0 * t);
      }
    }
  }
  return buf;
}

const mkPitch = (midi: number, confidence = 0.88) => ({
  midi,
  frequencyHz: midiToFrequency(midi, 440),
  cents: 0,
  confidence,
  onsetLikely: false,
});

describe("acoustic recognition reliability regressions", () => {
  it("prevents a single sustained C4 from completing four repeated C4 target groups (DSP + PitchPlease 11.6ms + AttackGate)", () => {
    // 1. DSP cadence (30ms hop): holding C4 for 2 seconds across [60], [60], [60], [60]
    const dspTracker = new PolyphonicNoteTracker();
    const dspGate = new SimultaneousChordGate();
    let dspAcceptedCount = 0;
    const dspRejectionReasons: string[] = [];

    for (let t = 0; t <= 2000; t += 30) {
      const rms = Math.max(0.02, 0.22 * Math.exp(-t / 1200));
      const tracked = dspTracker.feed([mkPitch(60, 0.9)], rms, t, 0.008);
      if (dspAcceptedCount < 4) {
        const evalRes = dspGate.evaluate([60], tracked.active, t, {
          minConfidence: 0.58,
          minHoldFrames: 2,
          minHoldMs: 25,
        });
        if (evalRes.accepted) {
          dspAcceptedCount += 1;
          dspGate.advanceGroup(t, evalRes.acceptedAttackIds);
        } else if (evalRes.reason !== "idle" && evalRes.reason !== "holding") {
          dspRejectionReasons.push(evalRes.reason);
        }
      }
    }
    expect(dspAcceptedCount).toBe(1);
    expect(
      dspRejectionReasons.some(
        (r) => r === "stale-notes" || r === "already-consumed",
      ),
    ).toBe(true);

    // Now test 4 genuine separate strikes (release gap >= 70ms between strikes)
    const freshTracker = new PolyphonicNoteTracker();
    const freshGate = new SimultaneousChordGate();
    let freshAccepted = 0;
    const strikeTimes = [100, 600, 1100, 1600];
    for (let t = 0; t <= 2000; t += 30) {
      const activeStrike = strikeTimes.some((s) => t >= s && t < s + 300);
      const tracked = freshTracker.feed(
        activeStrike ? [mkPitch(60, 0.9)] : [],
        activeStrike ? 0.2 : 0.001,
        t,
        0.008,
      );
      if (freshAccepted < 4) {
        const evalRes = freshGate.evaluate([60], tracked.active, t, {
          minConfidence: 0.58,
          minHoldFrames: 2,
          minHoldMs: 25,
        });
        if (evalRes.accepted) {
          freshAccepted += 1;
          freshGate.advanceGroup(t, evalRes.acceptedAttackIds);
        }
      }
    }
    expect(freshAccepted).toBe(4);

    // 2. Simulated PitchPlease ~11.6ms frame cadence with brief single-frame glitches in the tail
    const ppTracker = new PolyphonicNoteTracker();
    const ppGate = new SimultaneousChordGate();
    let ppAccepted = 0;
    for (let idx = 0; idx < 180; idx++) {
      const t = idx * 11.6;
      const dropout = idx === 30 || idx === 31; // 23.2ms micro-glitch must NOT release the sustained note
      const rms = Math.max(0.015, 0.2 * Math.exp(-t / 1300));
      const tracked = ppTracker.feed(
        dropout ? [] : [mkPitch(60, 0.72)],
        rms,
        t,
        0.003,
        { minReleaseFrames: 3, minReleaseMs: 55 },
      );
      if (ppAccepted < 4) {
        const evalRes = ppGate.evaluate([60], tracked.active, t, {
          minConfidence: 0.28,
          minHoldFrames: 2,
          minHoldMs: 25,
        });
        if (evalRes.accepted) {
          ppAccepted += 1;
          ppGate.advanceGroup(t, evalRes.acceptedAttackIds);
        }
      }
    }
    expect(ppAccepted).toBe(1);

    // 3. Monophonic AttackGate on sustained single note
    const monoGate = new AttackGate();
    let monoTriggers = 0;
    for (let t = 0; t <= 2000; t += 30) {
      const rms = Math.max(0.02, 0.22 * Math.exp(-t / 1200));
      if (monoGate.feed(60, rms, t, { confidence: 0.9, thresholdRms: 0.008 })) {
        monoTriggers += 1;
      }
    }
    expect(monoTriggers).toBe(1);
  });

  it("preserves monotonic physical attackId across transitions and ignores decaying prior tails when scoring next note", () => {
    const tracker = new PolyphonicNoteTracker();
    const gate = new SimultaneousChordGate();

    // Strike C4 cleanly
    tracker.feed([mkPitch(60, 0.88)], 0.2, 100);
    const f2 = tracker.feed([mkPitch(60, 0.9)], 0.19, 130);
    const c4AttackId = f2.active[0]?.attackId;
    expect(typeof c4AttackId).toBe("number");
    expect(c4AttackId).toBeGreaterThan(0);

    const d1 = gate.evaluate([60], f2.active, 130, {
      minConfidence: 0.58,
      minHoldFrames: 2,
      minHoldMs: 20,
    });
    expect(d1.accepted).toBe(false);
    const d2 = gate.evaluate([60], f2.active, 160, {
      minConfidence: 0.58,
      minHoldFrames: 2,
      minHoldMs: 20,
    });
    expect(d2.accepted).toBe(true);
    expect(d2.acceptedAttackIds).toEqual([c4AttackId]);

    // Transition to target D4 (62) while C4 continues ringing quietly (low conf 0.35 tail)
    gate.advanceGroup(160, d2.acceptedAttackIds);

    // Re-evaluating with ONLY consumed C4 at a timestamp >= minOnsetMs rejects with already-consumed or stale-notes
    const consumedCheck = gate.evaluate(
      [60],
      [{ ...mkPitch(60, 0.9), onsetMs: 200, attackId: c4AttackId }],
      210,
      { minConfidence: 0.58, minHoldFrames: 1, minHoldMs: 0 },
    );
    expect(consumedCheck.accepted).toBe(false);
    expect(consumedCheck.reason).toBe("already-consumed");

    // Strike D4 while weak consumed C4 tail still rings -> C4 is ignored as sustained tail, D4 confidence isn't diluted
    tracker.feed([mkPitch(60, 0.32), mkPitch(62, 0.84)], 0.17, 250);
    const withD4 = tracker.feed([mkPitch(60, 0.32), mkPitch(62, 0.86)], 0.16, 280);
    const evalD4_1 = gate.evaluate([62], withD4.active, 250, {
      minConfidence: 0.58,
      minHoldFrames: 2,
      minHoldMs: 25,
      ignoreSustainedTailExtra: true,
    });
    expect(evalD4_1.accepted).toBe(false);
    expect(evalD4_1.reason).toBe("holding");
    expect(evalD4_1.sustainedTailMidis).toEqual([60]);
    expect(evalD4_1.freshExtraMidis).toEqual([]);

    const evalD4_2 = gate.evaluate([62], withD4.active, 290, {
      minConfidence: 0.58,
      minHoldFrames: 2,
      minHoldMs: 25,
      ignoreSustainedTailExtra: true,
    });
    expect(evalD4_2.accepted).toBe(true);

    // Newly struck wrong note (C#4 = 61) while expecting E4 (64) IS still rejected as "extra"
    gate.advanceGroup(290, evalD4_2.acceptedAttackIds);
    tracker.feed([mkPitch(64, 0.86), mkPitch(61, 0.82)], 0.2, 350);
    const wrongExtra = tracker.feed(
      [mkPitch(64, 0.86), mkPitch(61, 0.84)],
      0.19,
      380,
    );
    const badEval = gate.evaluate([64], wrongExtra.active, 380, {
      minConfidence: 0.58,
      ignoreSustainedTailExtra: true,
    });
    expect(badEval.accepted).toBe(false);
    expect(badEval.reason).toBe("extra");
    expect(badEval.freshExtraMidis).toEqual([61]);
  });

  it("reduces default metronome mute window, supports headphone mode, and preserves tracker state across metronome blocks", async () => {
    const audio = new PianoAudio(
      () =>
        ({
          state: "running",
          currentTime: 0,
          destination: {},
          createOscillator: () => ({
            frequency: { value: 0 },
            connect: vi.fn(),
            start: vi.fn(),
            stop: vi.fn(),
            onended: null,
          }),
          createGain: () => ({
            connect: vi.fn(),
            gain: {
              setValueAtTime: vi.fn(),
              exponentialRampToValueAtTime: vi.fn(),
            },
          }),
        }) as unknown as AudioContext,
    );

    expect(audio.getMetronomeMuteMs()).toBe(55);
    audio.setMetronomeMuteMs(0);
    expect(audio.getMetronomeMuteMs()).toBe(0);
    audio.setMetronome(120);
    await Promise.resolve();
    expect(audio.getBlockReason()).toBeNull();
    audio.setMetronome(null);

    // Verify MicrophoneInput preserves PolyphonicNoteTracker state across metronome blocks
    const originalAudioContext = globalThis.AudioContext;
    const sr = 48000;
    let blockState: "metronome" | "playback" | null = null;
    const frames: PolyphonicMicStatus[] = [];

    class SustainMockAudioContext {
      sampleRate = sr;
      async resume() {}
      async close() {}
      createAnalyser() {
        return {
          fftSize: 4096,
          getFloatTimeDomainData(buf: Float32Array) {
            buf.set(synthChord([60], sr, buf.length, 0.16));
          },
        };
      }
      createMediaStreamSource() {
        return { connect: vi.fn(), disconnect: vi.fn() };
      }
    }
    (globalThis as unknown as { AudioContext: unknown }).AudioContext =
      SustainMockAudioContext;

    try {
      const mic = new MicrophoneInput(
        () => {},
        () => {},
        () => blockState,
        {
          mode: "experimental-polyphonic",
          onPolyphonicFrame: (f) => frames.push(f),
        },
      );
      await mic.start({
        getUserMedia: async () =>
          ({ getTracks: () => [{ stop: vi.fn() }] }) as unknown as MediaStream,
      });

      await new Promise((r) => setTimeout(r, 110));
      const initialOnsets = frames.flatMap((f) => f.onsets.map((o) => o.midi));
      const firstAttackId = frames.find((f) => f.onsets.length > 0)?.onsets[0]
        ?.attackId;
      expect(initialOnsets.filter((m) => m === 60)).toHaveLength(1);
      expect(firstAttackId).toBeGreaterThan(0);

      // Brief metronome block must NOT cause a duplicate onset on the sustained note afterwards
      blockState = "metronome";
      await new Promise((r) => setTimeout(r, 70));
      blockState = null;
      const beforeResumeLen = frames.length;
      await new Promise((r) => setTimeout(r, 90));
      const afterOnsets = frames
        .slice(beforeResumeLen)
        .flatMap((f) => f.onsets.map((o) => o.midi));
      const resumedNote = frames.at(-1)?.detectedNotes.find((n) => n.midi === 60);
      expect(afterOnsets).toEqual([]);
      expect(resumedNote?.attackId).toBe(firstAttackId);

      // Full playback block DOES reset tracker
      blockState = "playback";
      await new Promise((r) => setTimeout(r, 70));
      blockState = null;
      const beforePlaybackResume = frames.length;
      await new Promise((r) => setTimeout(r, 110));
      const postPlaybackOnsets = frames
        .slice(beforePlaybackResume)
        .flatMap((f) => f.onsets.map((o) => o.midi));
      expect(postPlaybackOnsets).toContain(60);

      mic.stop();
    } finally {
      (globalThis as unknown as { AudioContext: unknown }).AudioContext =
        originalAudioContext;
    }
  });

  it("persists and clamps configurable recognition thresholds safely", () => {
    const mem = new Map<string, string>();
    const storage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => {
        mem.set(k, v);
      },
      removeItem: (k: string) => {
        mem.delete(k);
      },
    };
    const custom = sanitizeRecognitionConfig({
      metronomeMuteMs: 0,
      minReleaseMs: 120,
      pitchPleaseMinConfidence: 0.42,
      dspMinConfidence: 0.5,
      ignoreSustainedTailExtra: false,
    });
    expect(custom.metronomeMuteMs).toBe(0);
    expect(saveRecognitionConfig(custom, storage)).toBe(true);
    expect(loadRecognitionConfig(storage)).toEqual(custom);
    expect(resetRecognitionConfig(storage)).toEqual(defaultRecognitionConfig());
  });

  it("provides all 7 guided scenarios and replays recordings consistently across YIN, DSP, and PitchPlease with JSON/CSV export", async () => {
    expect(GUIDED_BENCHMARK_SCENARIOS.map((s) => s.id)).toEqual([
      "sustained-single",
      "repeated-notes",
      "scales-asc-desc",
      "dynamics-p-mf-f",
      "simultaneous-chords",
      "background-silence",
      "sustain-pedal",
    ]);

    // Synthesize a recording matching the C4 note + C major chord scenario
    const sr = 48000;
    const total = new Float32Array(sr * 3);
    const nC4 = synthChord([60], sr, Math.round(0.7 * sr), 0.18);
    const cChord = synthChord([60, 64, 67], sr, Math.round(0.8 * sr), 0.16);
    // Apply piano-like attack/decay envelope so PitchPlease recognizes attacks cleanly
    for (let i = 0; i < nC4.length; i++) {
      nC4[i] *= Math.min(1, i / (0.008 * sr)) * Math.exp(-(i / sr) / 0.6);
    }
    for (let i = 0; i < cChord.length; i++) {
      cChord[i] *= Math.min(1, i / (0.008 * sr)) * Math.exp(-(i / sr) / 0.6);
    }
    total.set(nC4, Math.round(0.2 * sr));
    total.set(cChord, Math.round(1.4 * sr));

    const expected = [
      {
        stepIndex: 0,
        label: "C4",
        kind: "single" as const,
        midis: [60],
        onsetMs: 200,
        offsetMs: 900,
      },
      {
        stepIndex: 1,
        label: "C major",
        kind: "chord" as const,
        midis: [60, 64, 67],
        onsetMs: 1400,
        offsetMs: 2200,
      },
    ];

    const results = await replayRecordingAcrossEngines(
      { samples: total, sampleRate: sr, expectedEvents: expected },
      {
        analyzePitchPlease: (samples, rate) =>
          analyzeWithPitchPlease(samples, rate, { model: "piano" }),
      },
    );

    expect(results.map((r) => r.engine)).toEqual([
      "monophonic-yin",
      "dsp-harmonic-salience",
      "pitchplease-piano",
    ]);
    for (const r of results) {
      expect(r.available).toBe(true);
      expect(r.sustainedSingleNoteGuard.passed).toBe(true);
    }

    const dspRes = results.find((r) => r.engine === "dsp-harmonic-salience")!;
    const ppRes = results.find((r) => r.engine === "pitchplease-piano")!;
    expect(dspRes.precision).toBeGreaterThan(0.5);
    expect(dspRes.recall).toBeGreaterThan(0.5);
    expect(dspRes.exactChordAccuracy).toBe(1);
    expect(ppRes.exactChordAccuracy).toBe(1);

    const json = serializeDiagnosticJson({
      exportedAt: "2026-12-04T00:00:00.000Z",
      calibration: {
        version: 1,
        deviceId: null,
        noiseFloorRms: 0.002,
        thresholdRms: 0.008,
        a4Hz: 440,
        calibratedAt: null,
      },
      config: defaultRecognitionConfig(),
      scenarioId: "simultaneous-chords",
      timeline: dspRes.timeline.slice(0, 10),
    });
    expect(JSON.parse(json).scenarioId).toBe("simultaneous-chords");

    const csv = serializeDiagnosticCsv(dspRes.timeline.slice(0, 10));
    expect(csv.split("\n")[0]).toContain("rejection_reason");

    const scenarioEvents = buildExpectedEventsForScenario(
      getGuidedScenario("sustained-single"),
    );
    expect(scenarioEvents[0].onsetMs).toBe(1000);
  });
});
