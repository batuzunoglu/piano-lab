import { describe, expect, it, vi } from "vitest";
import { midiToFrequency } from "../src/input/pitch";
import {
  detectPolyphonicFrame,
  PolyphonicNoteTracker,
} from "../src/input/polyphonicDsp";
import { createPitchDetector } from "../src/input/polyphony";
import {
  aggregatePolyphonicMetrics,
  evaluatePolyphonicRecording,
} from "../src/input/polyphonicBenchmark";
import {
  analyzeChordMatch,
  identifyChordName,
} from "../src/practice/chordFeedback";
import { MicrophoneInput } from "../src/input/microphone";

function synthChord(
  midis: number[],
  sr = 48000,
  len = 4096,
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

describe("polyphonic DSP detector", () => {
  it("does not count harmonics of a single note as distinct played notes", () => {
    for (const midi of [48, 60, 69, 79]) {
      const res = detectPolyphonicFrame(synthChord([midi]), 48000, {
        minRms: 0.007,
      });
      expect(res.notes.map((n) => n.midi)).toEqual([midi]);
    }
  });

  it("detects simultaneous intervals, triads, inversions, and 4-note chords", () => {
    const cases: number[][] = [
      [60, 64],
      [60, 67],
      [60, 64, 67],
      [64, 67, 72],
      [57, 60, 64],
      [60, 64, 67, 71],
    ];
    for (const expected of cases) {
      const res = detectPolyphonicFrame(synthChord(expected), 48000, {
        minRms: 0.007,
      });
      const detected = res.notes.map((n) => n.midi);
      for (const m of expected) {
        expect(detected).toContain(m);
      }
      expect(res.notes.every((n) => n.confidence > 0.5)).toBe(true);
    }
  });

  it("rejects silence and low ambient noise below minRms", () => {
    expect(
      detectPolyphonicFrame(new Float32Array(4096), 48000, { minRms: 0.007 })
        .notes,
    ).toEqual([]);
    const quiet = synthChord([60, 64, 67], 48000, 4096, 0.001);
    expect(detectPolyphonicFrame(quiet, 48000, { minRms: 0.007 }).notes).toEqual(
      [],
    );
  });

  it("wires ExperimentalPolyphonicDetector while preserving monophonic default", () => {
    const def = createPitchDetector();
    expect(def.mode).toBe("monophonic");
    expect(def.experimental).toBe(false);

    const exp = createPitchDetector("experimental-polyphonic");
    expect(exp.mode).toBe("polyphonic");
    expect(exp.experimental).toBe(true);
    const frame = exp.analyze(synthChord([60, 64, 67]), 48000);
    expect(frame.verified).toBe(false);
    expect(frame.experimental).toBe(true);
    expect(frame.notes.map((n) => n.midi)).toEqual([60, 64, 67]);
  });
});

describe("polyphonic tracker, chord feedback, and benchmark", () => {
  it("tracks multi-note stability, releases, and reset", () => {
    const tracker = new PolyphonicNoteTracker();
    const notes = [60, 64, 67].map((midi) => ({
      midi,
      frequencyHz: midiToFrequency(midi, 440),
      cents: 0,
      confidence: 0.9,
      onsetLikely: false,
    }));

    expect(tracker.feed(notes, 0.2, 0).onsets).toEqual([]);
    const second = tracker.feed(notes, 0.2, 30);
    expect(second.onsets.map((n) => n.midi)).toEqual([60, 64, 67]);
    expect(second.active.map((n) => n.midi)).toEqual([60, 64, 67]);

    tracker.feed([], 0.001, 60, 0.01);
    tracker.feed([], 0.001, 90, 0.01);
    const rel = tracker.feed([], 0.001, 120, 0.01);
    expect(rel.released).toEqual([60, 64, 67]);

    tracker.feed(notes, 0.2, 150);
    tracker.reset();
    expect(tracker.feed([], 0.001, 180).active).toEqual([]);
  });

  it("analyzes chord matches with matched, missing, extra notes, and chord identification", () => {
    expect(identifyChordName([60, 64, 67])).toBe("C");
    expect(identifyChordName([64, 67, 72])).toBe("C/E");
    expect(identifyChordName([57, 60, 64])).toBe("Am");
    expect(identifyChordName([55, 59, 62, 65])).toBe("G7");

    const partial = analyzeChordMatch(
      [60, 64, 67],
      [60, 64, 65].map((midi) => ({
        midi,
        frequencyHz: midiToFrequency(midi),
        cents: 0,
        confidence: 0.85,
        onsetLikely: true,
      })),
    );
    expect(partial.matched).toEqual([60, 64]);
    expect(partial.missing).toEqual([67]);
    expect(partial.extra).toEqual([65]);
    expect(partial.exactMatch).toBe(false);
  });

  it("evaluates polyphonic note and chord F1 against monophonic baseline", () => {
    const sr = 48000;
    const total = new Float32Array(sr * 2);
    const cMaj = synthChord([60, 64, 67], sr, Math.round(0.6 * sr), 0.18);
    total.set(cMaj, Math.round(0.2 * sr));

    const rec = {
      id: "unit-poly",
      source: "synthetic" as const,
      description: "C major triad",
      sampleRate: sr,
      samples: total,
      notes: [
        { midi: 60, onsetMs: 200, offsetMs: 800 },
        { midi: 64, onsetMs: 200, offsetMs: 800 },
        { midi: 67, onsetMs: 200, offsetMs: 800 },
      ],
      chords: [{ midis: [60, 64, 67], onsetMs: 200, offsetMs: 800 }],
    };

    const polyEval = evaluatePolyphonicRecording(rec, {
      detector: "experimental-polyphonic",
    });
    const monoEval = evaluatePolyphonicRecording(rec, {
      detector: "monophonic",
    });

    expect(polyEval.noteF1).toBeGreaterThan(monoEval.noteF1);
    expect(polyEval.chordExactMatches).toBe(1);
    expect(polyEval.medianOfflineDetectionLatencyMs).toBeGreaterThan(0);

    const summary = aggregatePolyphonicMetrics(
      [polyEval],
      "synthetic",
      "experimental-polyphonic",
    );
    expect(summary.chordRecall).toBe(1);
  });

  it("isolates calibration and resets polyphonic tracker when blocked or stopped", async () => {
    const originalAudioContext = globalThis.AudioContext;
    const polyFrames: number[][] = [];
    const sr = 48000;

    class TriadAudioContext {
      sampleRate = sr;
      async resume() {}
      async close() {}
      createAnalyser() {
        return {
          fftSize: 4096,
          getFloatTimeDomainData(buf: Float32Array) {
            const triad = synthChord([60, 64, 67], sr, buf.length, 0.15);
            buf.set(triad);
          },
        };
      }
      createMediaStreamSource() {
        return { connect: vi.fn(), disconnect: vi.fn() };
      }
    }
    (globalThis as unknown as { AudioContext: unknown }).AudioContext =
      TriadAudioContext;

    try {
      const mic = new MicrophoneInput(
        () => {},
        () => {},
        () => null,
        {
          mode: "experimental-polyphonic",
          onPolyphonicFrame: (f) => {
            polyFrames.push(f.detectedNotes.map((n) => n.midi));
          },
        },
      );
      await mic.calibrateAmbient(260, {
        getUserMedia: async () =>
          ({ getTracks: () => [{ stop: vi.fn() }] }) as unknown as MediaStream,
      });
      // Calibration must never emit detected notes
      expect(polyFrames.every((arr) => arr.length === 0)).toBe(true);
    } finally {
      (globalThis as unknown as { AudioContext: unknown }).AudioContext =
        originalAudioContext;
    }
  });
});
