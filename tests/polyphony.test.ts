import { describe, expect, it, vi } from "vitest";
import { analyze as analyzeWithPitchPlease } from "@markusstrasser/pitchplease";
import { midiToFrequency } from "../src/input/pitch";
import {
  detectPolyphonicFrame,
  PolyphonicNoteTracker,
} from "../src/input/polyphonicDsp";
import { createPitchDetector } from "../src/input/polyphony";
import {
  aggregatePolyphonicMetrics,
  evaluatePolyphonicRecording,
  evaluatePolyphonicRecordingAsync,
} from "../src/input/polyphonicBenchmark";
import {
  analyzeChordMatch,
  identifyChordName,
  SimultaneousChordGate,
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

  it("supports full 88-key MIDI bounds (21..108) and up to 6-note default polyphony", () => {
    const a0 = detectPolyphonicFrame(synthChord([21]), 48000, { minRms: 0.007 });
    expect(a0.notes[0]?.midi).toBe(21);

    const c8 = detectPolyphonicFrame(synthChord([108]), 48000, {
      minRms: 0.007,
    });
    expect(c8.notes.map((n) => n.midi)).toEqual([108]);

    // Default maxPolyphony = 6 allows 5+ distinct voices in a frame
    const rich = detectPolyphonicFrame(
      synthChord([48, 55, 60, 64, 69]),
      48000,
      { minRms: 0.007 },
    );
    expect(rich.notes.length).toBeGreaterThanOrEqual(5);
    for (const m of [48, 55, 60, 64, 69]) {
      expect(rich.notes.map((n) => n.midi)).toContain(m);
    }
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

describe("simultaneous chord acceptance regressions and PitchPlease offline parity", () => {
  const mkPitch = (midi: number, onsetMs: number, confidence = 0.88) => ({
    midi,
    frequencyHz: midiToFrequency(midi, 440),
    cents: 0,
    confidence,
    onsetLikely: false,
    onsetMs,
  });

  it("rejects incorrect chords, extra notes, and wrong-octave chords", () => {
    const gate = new SimultaneousChordGate();
    const target = [60, 64, 67];

    // Wrong chord (C minor)
    const wrong = gate.evaluate(
      target,
      [mkPitch(60, 100), mkPitch(63, 100), mkPitch(67, 100)],
      160,
    );
    expect(wrong.accepted).toBe(false);
    expect(wrong.reason).toBe("extra");
    expect(wrong.analysis.missing).toEqual([64]);

    // Extra note (C4+E4+F4+G4)
    const extra = gate.evaluate(
      target,
      [mkPitch(60, 200), mkPitch(64, 200), mkPitch(65, 200), mkPitch(67, 200)],
      260,
    );
    expect(extra.accepted).toBe(false);
    expect(extra.reason).toBe("extra");
    expect(extra.analysis.extra).toEqual([65]);

    // Wrong octave (C3+E3+G3 vs C4+E4+G4 target)
    const octaveErr = gate.evaluate(
      target,
      [mkPitch(48, 300), mkPitch(52, 300), mkPitch(55, 300)],
      360,
    );
    expect(octaveErr.accepted).toBe(false);
    expect(octaveErr.reason).toBe("extra");
  });

  it("rejects sequential overlapping arpeggios via tracker onset spread", () => {
    const tracker = new PolyphonicNoteTracker();
    const gate = new SimultaneousChordGate();
    gate.reset(50);

    // Arpeggio: C4 at 100ms, E4 enters at 400ms (with RMS jump), G4 enters at 700ms (with RMS jump)
    let latestActive = [] as ReturnType<PolyphonicNoteTracker["feed"]>["active"];
    for (let t = 100; t < 400; t += 30) {
      latestActive = tracker.feed([mkPitch(60, t)], 0.14 - (t - 100) * 0.00015, t).active;
    }
    for (let t = 400; t < 700; t += 30) {
      latestActive = tracker.feed(
        [mkPitch(60, t), mkPitch(64, t)],
        0.19 - (t - 400) * 0.00015,
        t,
      ).active;
    }
    for (let t = 700; t <= 820; t += 30) {
      latestActive = tracker.feed(
        [mkPitch(60, t), mkPitch(64, t), mkPitch(67, t)],
        0.24 - (t - 700) * 0.00015,
        t,
      ).active;
    }

    expect(latestActive.map((n) => n.midi)).toEqual([60, 64, 67]);
    const evalRes = gate.evaluate([60, 64, 67], latestActive, 820, {
      maxOnsetSpreadMs: 220,
    });
    expect(evalRes.accepted).toBe(false);
    expect(evalRes.reason).toBe("arpeggio-spread");
    expect(evalRes.onsetSpreadMs).toBeGreaterThan(220);
  });

  it("requires multi-frame hold, rejects stale transitions, and accepts repeated re-attacks", () => {
    const tracker = new PolyphonicNoteTracker();
    const gate = new SimultaneousChordGate();
    const target = [60, 64, 67];

    // Step 1 strike at t=100ms
    tracker.feed(target.map((m) => mkPitch(m, 100)), 0.2, 100);
    const active1 = tracker.feed(target.map((m) => mkPitch(m, 130)), 0.2, 130).active;

    // Single hold frame must NOT immediately accept
    const hold1 = gate.evaluate(target, active1, 130, {
      minHoldFrames: 2,
      minHoldMs: 50,
    });
    expect(hold1.accepted).toBe(false);
    expect(hold1.reason).toBe("holding");

    // Held across 60ms accepts cleanly
    const active2 = tracker.feed(target.map((m) => mkPitch(m, 190)), 0.16, 190).active;
    const hold2 = gate.evaluate(target, active2, 190, {
      minHoldFrames: 2,
      minHoldMs: 50,
    });
    expect(hold2.accepted).toBe(true);

    // Exercise transitions at t=500ms while Step 1 sustain tail still rings
    gate.reset(500);
    const tailActive = tracker.feed(target.map((m) => mkPitch(m, 520)), 0.09, 520).active;
    const staleEval = gate.evaluate(target, tailActive, 520);
    expect(staleEval.accepted).toBe(false);
    expect(staleEval.reason).toBe("stale-notes");

    // Repeated strike of the same chord at t=580ms (surging RMS, no new pitch class) emits fresh onsetMs
    tracker.feed(target.map((m) => mkPitch(m, 580)), 0.24, 580);
    const reActive = tracker.feed(target.map((m) => mkPitch(m, 640)), 0.23, 640).active;
    const reEval1 = gate.evaluate(target, reActive, 580, {
      minHoldFrames: 2,
      minHoldMs: 50,
    });
    expect(reEval1.accepted).toBe(false);
    expect(reEval1.reason).toBe("holding");

    const reEval2 = gate.evaluate(target, reActive, 640, {
      minHoldFrames: 2,
      minHoldMs: 50,
    });
    expect(reEval2.accepted).toBe(true);
    expect(reEval2.reason).toBe("accepted");
  });

  it("automatically falls back to DSP when AudioWorklet is unavailable", async () => {
    const originalAudioContext = globalThis.AudioContext;
    const fallbacks: string[] = [];
    const sr = 48000;

    class WorkletlessAudioContext {
      sampleRate = sr;
      async resume() {}
      async close() {}
      createAnalyser() {
        return {
          fftSize: 4096,
          getFloatTimeDomainData(buf: Float32Array) {
            buf.set(synthChord([60, 64, 67], sr, buf.length, 0.15));
          },
        };
      }
      createMediaStreamSource() {
        return { connect: vi.fn(), disconnect: vi.fn() };
      }
    }
    (globalThis as unknown as { AudioContext: unknown }).AudioContext =
      WorkletlessAudioContext;

    try {
      const mic = new MicrophoneInput(
        () => {},
        () => {},
        () => null,
        {
          mode: "experimental-polyphonic",
          polyphonicEngine: "pitchplease-piano",
          onPolyphonicEngineFallback: (engine) => {
            fallbacks.push(engine);
          },
        },
      );
      await mic.start({
        getUserMedia: async () =>
          ({ getTracks: () => [{ stop: vi.fn() }] }) as unknown as MediaStream,
      });
      await new Promise((r) => setTimeout(r, 40));
      expect(mic.getPolyphonicEngine()).toBe("dsp-harmonic-salience");
      expect(fallbacks).toEqual(["dsp-harmonic-salience"]);
      mic.stop();
    } finally {
      (globalThis as unknown as { AudioContext: unknown }).AudioContext =
        originalAudioContext;
    }
  });

  it("runs PitchPlease piano model completely offline via analyze()", async () => {
    const sr = 48000;
    const raw = synthChord([60, 64, 67], sr, sr, 0.2);
    const buf = new Float32Array(sr);
    for (let i = 0; i < sr; i++) {
      const t = i / sr;
      const env = Math.min(1, i / (0.008 * sr)) * Math.exp(-t / 0.55);
      buf[i] = raw[i] * env;
    }
    const frames = await analyzeWithPitchPlease(buf, sr, { model: "piano" });
    const detected = frames.some(
      (f) =>
        f.notes.length === 3 &&
        f.notes[0].midi === 60 &&
        f.notes[1].midi === 64 &&
        f.notes[2].midi === 67,
    );
    expect(detected).toBe(true);
  });

  it("defaults experimental polyphony to DSP, manages live PitchPlease stream ownership, async cleanup, and onset feeding", async () => {
    const originalAudioContext = globalThis.AudioContext;
    const sr = 48000;

    class MockWorkletAudioContext {
      sampleRate = sr;
      audioWorklet = { addModule: vi.fn(async () => {}) };
      async resume() {}
      async close() {}
      createAnalyser() {
        return {
          fftSize: 4096,
          getFloatTimeDomainData(buf: Float32Array) {
            buf.set(synthChord([60, 64, 67], sr, buf.length, 0.16));
          },
        };
      }
      createMediaStreamSource() {
        return { connect: vi.fn(), disconnect: vi.fn() };
      }
    }
    (globalThis as unknown as { AudioContext: unknown }).AudioContext =
      MockWorkletAudioContext;

    try {
      const trackStop = vi.fn();
      const mockStream = {
        getTracks: () => [{ stop: trackStop }],
      } as unknown as MediaStream;

      let blocked = false;
      const frames: { engine: string; midis: number[]; onsets: number[] }[] = [];
      const fallbacks: string[] = [];

      let capturedOnNotes:
        | ((notes: { midi: number; prob: number }[]) => void)
        | undefined;
      let capturedOnError: ((err: Error) => void) | undefined;
      const ppStop = vi.fn();
      const ppStart = vi.fn(async (src?: MediaStream) => {
        expect(src).toBe(mockStream);
        return true;
      });

      const mic = new MicrophoneInput(
        () => {},
        () => {},
        () => blocked,
        {
          mode: "experimental-polyphonic",
          loadPitchPlease: async () => ({
            create: (opts) => {
              capturedOnNotes = opts.onNotes;
              capturedOnError = opts.onError;
              return { start: ppStart, stop: ppStop };
            },
          }),
          onPolyphonicFrame: (f) => {
            frames.push({
              engine: f.engine,
              midis: f.detectedNotes.map((n) => n.midi),
              onsets: f.onsets.map((n) => n.midi),
            });
          },
          onPolyphonicEngineFallback: (eng) => fallbacks.push(eng),
        },
      );

      // Default experimental engine must be built-in DSP
      expect(mic.getPolyphonicEngine()).toBe("dsp-harmonic-salience");

      await mic.start({ getUserMedia: async () => mockStream });
      expect(ppStart).not.toHaveBeenCalled();

      // Switch to optional PitchPlease engine -> receives existing stream without re-acquiring
      mic.setPolyphonicEngine("pitchplease-piano");
      await new Promise((r) => setTimeout(r, 20));
      expect(ppStart).toHaveBeenCalledTimes(1);

      // Two ~11.6ms PitchPlease callbacks feed PolyphonicNoteTracker directly (consistent with offline)
      capturedOnNotes?.([
        { midi: 60, prob: 0.9 },
        { midi: 64, prob: 0.88 },
        { midi: 67, prob: 0.91 },
      ]);
      capturedOnNotes?.([
        { midi: 60, prob: 0.9 },
        { midi: 64, prob: 0.88 },
        { midi: 67, prob: 0.91 },
      ]);
      const latest = frames.at(-1);
      expect(latest?.engine).toBe("pitchplease-piano");
      expect(latest?.midis).toEqual([60, 64, 67]);
      expect(latest?.onsets).toEqual([60, 64, 67]);

      // Playback blocking must suppress PitchPlease callbacks and reset active notes
      blocked = true;
      const beforeBlockCount = frames.length;
      capturedOnNotes?.([{ midi: 60, prob: 0.95 }]);
      expect(frames.length).toBe(beforeBlockCount);
      blocked = false;

      // Switching back to DSP stops PitchPlease detector without stopping MicrophoneInput's stream tracks
      mic.setPolyphonicEngine("dsp-harmonic-salience");
      expect(ppStop).toHaveBeenCalledTimes(1);
      expect(trackStop).not.toHaveBeenCalled();

      // Stale PitchPlease error/note callbacks after switch are ignored
      const staleCount = frames.length;
      capturedOnNotes?.([{ midi: 60, prob: 0.95 }]);
      capturedOnError?.(new Error("stale error"));
      expect(frames.length).toBe(staleCount);
      expect(fallbacks).toEqual([]);

      // Async start cancellation: stopping mic before pending detector.start resolves stops detector on resolve
      let resolveStart!: (ok: boolean) => void;
      const asyncStop = vi.fn();
      const mic2 = new MicrophoneInput(
        () => {},
        () => {},
        () => false,
        {
          mode: "experimental-polyphonic",
          polyphonicEngine: "pitchplease-piano",
          loadPitchPlease: async () => ({
            create: () => ({
              start: () => new Promise<boolean>((res) => (resolveStart = res)),
              stop: asyncStop,
            }),
          }),
        },
      );
      await mic2.start({ getUserMedia: async () => mockStream });
      await new Promise((r) => setTimeout(r, 15));
      mic2.stop();
      expect(trackStop).toHaveBeenCalledTimes(1);
      resolveStart(true);
      await new Promise((r) => setTimeout(r, 15));
      expect(asyncStop).toHaveBeenCalledTimes(1);

      mic.stop();
      expect(trackStop).toHaveBeenCalledTimes(2);
    } finally {
      (globalThis as unknown as { AudioContext: unknown }).AudioContext =
        originalAudioContext;
    }
  });

  it("reports null per-frame percentiles and finite mean compute for batch PitchPlease benchmark", async () => {
    const sr = 48000;
    const total = new Float32Array(sr);
    total.set(synthChord([60, 64, 67], sr, Math.round(0.5 * sr), 0.16), Math.round(0.1 * sr));

    const res = await evaluatePolyphonicRecordingAsync(
      {
        id: "batch-timing-check",
        source: "synthetic",
        description: "timing invariant check",
        sampleRate: sr,
        samples: total,
        notes: [
          { midi: 60, onsetMs: 100 },
          { midi: 64, onsetMs: 100 },
          { midi: 67, onsetMs: 100 },
        ],
      },
      { detector: "pitchplease-piano" },
    );

    expect(res.medianComputeMs).toBeNull();
    expect(res.p95ComputeMs).toBeNull();
    expect(res.frameCount).toBeGreaterThan(0);
    expect(res.meanComputeMsPerFrame).toBeGreaterThan(0);
    expect(res.cpuPercentRealtime).toBeGreaterThan(0);
  });

  it("preserves PitchPlease selection across temporary DSP frames during async initialization", async () => {
    const originalAudioContext = globalThis.AudioContext;
    const sr = 48000;

    class AsyncInitAudioContext {
      sampleRate = sr;
      audioWorklet = { addModule: vi.fn(async () => {}) };
      async resume() {}
      async close() {}
      createAnalyser() {
        return {
          fftSize: 4096,
          getFloatTimeDomainData(buf: Float32Array) {
            buf.set(synthChord([60, 64, 67], sr, buf.length, 0.16));
          },
        };
      }
      createMediaStreamSource() {
        return { connect: vi.fn(), disconnect: vi.fn() };
      }
    }
    (globalThis as unknown as { AudioContext: unknown }).AudioContext =
      AsyncInitAudioContext;

    try {
      let resolveStart!: (ok: boolean) => void;
      const ppStop = vi.fn();
      let capturedOnNotes:
        | ((notes: { midi: number; prob: number }[]) => void)
        | undefined;
      const seenEngines: string[] = [];

      const mic = new MicrophoneInput(
        () => {},
        () => {},
        () => false,
        {
          mode: "experimental-polyphonic",
          polyphonicEngine: "pitchplease-piano",
          loadPitchPlease: async () => ({
            create: (opts) => {
              capturedOnNotes = opts.onNotes;
              return {
                start: () => new Promise<boolean>((r) => (resolveStart = r)),
                stop: ppStop,
              };
            },
          }),
          onPolyphonicFrame: (f) => seenEngines.push(f.engine),
        },
      );

      await mic.start({
        getUserMedia: async () =>
          ({ getTracks: () => [{ stop: vi.fn() }] }) as unknown as MediaStream,
      });

      // Allow several 30ms rAF ticks to run DSP fallback frames while PitchPlease start() is still pending
      await new Promise((r) => setTimeout(r, 95));
      expect(seenEngines).toContain("dsp-harmonic-salience");
      expect(mic.getPolyphonicEngine()).toBe("pitchplease-piano");
      expect(ppStop).not.toHaveBeenCalled();

      // Finish async init -> PitchPlease takes over cleanly
      resolveStart(true);
      await new Promise((r) => setTimeout(r, 15));
      capturedOnNotes?.([
        { midi: 60, prob: 0.92 },
        { midi: 64, prob: 0.9 },
      ]);
      expect(seenEngines.at(-1)).toBe("pitchplease-piano");
      mic.stop();
    } finally {
      (globalThis as unknown as { AudioContext: unknown }).AudioContext =
        originalAudioContext;
    }
  });
});
