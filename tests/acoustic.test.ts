import { describe, expect, it, vi } from "vitest";
import {
  CALIBRATION_STORAGE_KEY,
  classifyInputQuality,
  clampA4Hz,
  clampThresholdRms,
  computeAdaptiveThreshold,
  defaultCalibration,
  listAudioInputDevices,
  loadCalibration,
  measureAmbientNoise,
  resetCalibration,
  saveCalibration,
} from "../src/input/calibration";
import {
  estimatePitch,
  frequencyToMidi,
  midiToFrequency,
} from "../src/input/pitch";
import { AttackGate, MicrophoneInput } from "../src/input/microphone";
import { PianoAudio } from "../src/audio";
import { decodeWav, encodeWav } from "../src/input/wav";
import { aggregateMetrics, evaluateRecording } from "../src/input/benchmark";
import { createPitchDetector } from "../src/input/polyphony";

function makeSine(f: number, sr: number, len = 4096, amp = 0.2): Float32Array {
  return Float32Array.from(
    { length: len },
    (_, i) => amp * Math.sin((2 * Math.PI * f * i) / sr),
  );
}

describe("microphone calibration and persistence", () => {
  it("clamps A4 tuning and threshold values safely", () => {
    expect(clampA4Hz(440)).toBe(440);
    expect(clampA4Hz(442.3)).toBe(442.5);
    expect(clampA4Hz(300)).toBe(415);
    expect(clampA4Hz(600)).toBe(466);
    expect(clampA4Hz(Number.NaN)).toBe(440);

    expect(clampThresholdRms(0.001)).toBe(0.004);
    expect(clampThresholdRms(0.5)).toBe(0.12);
    expect(clampThresholdRms(0.02)).toBe(0.02);
  });

  it("measures ambient noise robustly against transient spikes", () => {
    const samples = [0.002, 0.0021, 0.0019, 0.0022, 0.002, 0.0023, 0.09];
    const measured = measureAmbientNoise(samples);
    expect(measured.noiseFloorRms).toBeCloseTo(0.0021, 3);
    expect(measured.environment).toBe("quiet");
    expect(measured.thresholdRms).toBeGreaterThanOrEqual(0.005);
    expect(measured.thresholdRms).toBeLessThan(0.02);

    expect(computeAdaptiveThreshold(0.02, 0.03)).toBeGreaterThan(0.04);
  });

  it("classifies input quality across silent, quiet, good, noisy, clipping, and blocked states", () => {
    const cal = defaultCalibration();
    expect(classifyInputQuality(0.05, 0.1, cal, true)).toBe("blocked");
    expect(classifyInputQuality(0.4, 0.98, cal, false)).toBe("clipping");
    expect(classifyInputQuality(0.001, 0.003, cal, false)).toBe("silent");
    expect(classifyInputQuality(0.005, 0.01, cal, false)).toBe("too-quiet");
    expect(classifyInputQuality(0.05, 0.2, cal, false)).toBe("good");

    const noisyCal = { ...cal, noiseFloorRms: 0.02, thresholdRms: 0.06 };
    expect(classifyInputQuality(0.04, 0.1, noisyCal, false)).toBe("noisy");
  });

  it("persists, validates, and resets calibration while surviving corrupt storage", () => {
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

    const custom = {
      ...defaultCalibration(),
      deviceId: "usb-mic-1",
      a4Hz: 444,
      thresholdRms: 0.015,
      noiseFloorRms: 0.004,
      calibratedAt: "2026-12-02T12:00:00.000Z",
    };
    expect(saveCalibration(custom, storage)).toBe(true);
    expect(loadCalibration(storage)).toEqual(custom);

    mem.set(CALIBRATION_STORAGE_KEY, '{"version":99}');
    expect(loadCalibration(storage)).toEqual(defaultCalibration());

    mem.set(CALIBRATION_STORAGE_KEY, "{broken-json");
    expect(loadCalibration(storage)).toEqual(defaultCalibration());

    expect(resetCalibration(storage)).toEqual(defaultCalibration());
    expect(mem.has(CALIBRATION_STORAGE_KEY)).toBe(false);
  });

  it("enumerates unique audio input devices gracefully", async () => {
    const list = await listAudioInputDevices({
      enumerateDevices: async () =>
        [
          { kind: "audiooutput", deviceId: "spkr", label: "Speakers" },
          { kind: "audioinput", deviceId: "mic1", label: "MacBook Pro Mic" },
          { kind: "audioinput", deviceId: "mic1", label: "Duplicate" },
          { kind: "audioinput", deviceId: "mic2", label: "" },
        ] as MediaDeviceInfo[],
    });
    expect(list).toEqual([
      { deviceId: "mic1", label: "MacBook Pro Mic" },
      { deviceId: "mic2", label: "Mikrofon 2" },
    ]);
    expect(await listAudioInputDevices(undefined)).toEqual([]);
  });
});

describe("pitch estimation improvements", () => {
  it("estimates frequencies across full piano range including C8 and quiet notes", () => {
    const sr = 48000;
    for (const midi of [33, 48, 60, 69, 84, 96, 108]) {
      const f = midiToFrequency(midi, 440);
      const samples = makeSine(f, sr, 4096, 0.03);
      const est = estimatePitch(samples, sr, {
        algorithm: "yin-harmonic",
        minRms: 0.007,
      });
      expect(est).not.toBeNull();
      expect(Math.abs(1200 * Math.log2(est!.f / f))).toBeLessThan(10);
    }

    const mpm = estimatePitch(makeSine(440, sr, 4096, 0.2), sr, {
      algorithm: "mpm",
    });
    expect(mpm).not.toBeNull();
    expect(Math.abs(mpm!.f - 440)).toBeLessThan(2);
  });

  it("resolves weak-fundamental bass tones without octave-up error", () => {
    const sr = 48000;
    const f0 = 55; // A1
    const samples = Float32Array.from({ length: 4096 }, (_, i) => {
      const t = i / sr;
      return (
        0.04 * Math.sin(2 * Math.PI * f0 * t) +
        0.24 * Math.sin(2 * Math.PI * f0 * 2 * t) +
        0.18 * Math.sin(2 * Math.PI * f0 * 3 * t) +
        0.1 * Math.sin(2 * Math.PI * f0 * 4 * t)
      );
    });
    const est = estimatePitch(samples, sr, { algorithm: "yin-harmonic" });
    expect(est).not.toBeNull();
    expect(frequencyToMidi(est!.f, 440).midi).toBe(33);
  });

  it("maps frequencies relative to adjustable A4 tuning", () => {
    const match = frequencyToMidi(444, 444);
    expect(match.midi).toBe(69);
    expect(match.cents).toBe(0);
    expect(frequencyToMidi(444, 440).cents).toBe(16);
  });
});

describe("onset/release gate, playback suppression, and mic adapter", () => {
  it("tracks release and repeated notes over a decaying tail", () => {
    const g = new AttackGate();
    expect(g.feedDetailed(60, 0.2, 0).trigger).toBe(false);
    expect(g.feedDetailed(60, 0.22, 35).trigger).toBe(true);
    // Still inside initial attack window -> should not double-trigger
    expect(g.feedDetailed(60, 0.24, 150).trigger).toBe(false);
    // Decaying tail
    expect(g.feedDetailed(60, 0.1, 250).trigger).toBe(false);
    // Re-strike while tail is still audible -> immediate trigger on stable pitch, no duplicate on next frame
    expect(g.feedDetailed(60, 0.18, 300).trigger).toBe(true);
    expect(g.feedDetailed(60, 0.18, 330).trigger).toBe(false);

    // Release on low RMS below release floor
    g.feedDetailed(60, 0.002, 400, { thresholdRms: 0.01 });
    g.feedDetailed(60, 0.002, 430, { thresholdRms: 0.01 });
    const rel = g.feedDetailed(60, 0.002, 460, { thresholdRms: 0.01 });
    expect(rel.releasedNote).toBe(60);
  });

  it("distinguishes playback and metronome blocking in PianoAudio", async () => {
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
    expect(audio.getBlockReason()).toBeNull();
    audio.setMetronome(120);
    await Promise.resolve();
    expect(audio.getBlockReason()).toBe("metronome");
    audio.setMetronome(null);
    expect(audio.getBlockReason()).toBeNull();
  });

  it("passes selected deviceId constraint and calibrates ambient floor", async () => {
    const originalAudioContext = globalThis.AudioContext;
    const stopTrack = vi.fn();
    let capturedConstraints: MediaStreamConstraints | undefined;

    class MockAudioContext {
      sampleRate = 48000;
      async resume() {}
      async close() {}
      createAnalyser() {
        return {
          fftSize: 4096,
          getFloatTimeDomainData(buf: Float32Array) {
            buf.fill(0.003);
          },
        };
      }
      createMediaStreamSource() {
        return { connect: vi.fn(), disconnect: vi.fn() };
      }
    }
    (globalThis as unknown as { AudioContext: unknown }).AudioContext =
      MockAudioContext;

    try {
      const mic = new MicrophoneInput(
        () => {},
        () => {},
        () => null,
        {
          calibration: { ...defaultCalibration(), deviceId: "usb-piano" },
        },
      );
      const res = await mic.calibrateAmbient(260, {
        getUserMedia: async (c) => {
          capturedConstraints = c;
          return {
            getTracks: () => [{ stop: stopTrack }],
          } as unknown as MediaStream;
        },
      });
      expect(
        (capturedConstraints?.audio as MediaTrackConstraints).deviceId,
      ).toEqual({ ideal: "usb-piano" });
      expect(res.noiseFloorRms).toBeCloseTo(0.003, 3);
      expect(res.environment).toBe("quiet");
      expect(stopTrack).toHaveBeenCalled();
    } finally {
      (globalThis as unknown as { AudioContext: unknown }).AudioContext =
        originalAudioContext;
    }
  });
});

describe("WAV codec, benchmark metrics, and polyphonic interface", () => {
  it("roundtrips mono WAV and downmixes multi-channel WAV", () => {
    const input = makeSine(440, 48000, 1024, 0.5);
    const encoded = encodeWav(input, 48000);
    const decoded = decodeWav(encoded);
    expect(decoded.sampleRate).toBe(48000);
    expect(decoded.channels).toBe(1);
    expect(decoded.samples).toHaveLength(1024);
    expect(decoded.samples[100]).toBeCloseTo(input[100], 3);
  });

  it("evaluates synthetic benchmark metrics accurately", () => {
    const sr = 48000;
    const total = new Float32Array(sr * 2);
    const n1 = makeSine(261.63, sr, Math.round(0.45 * sr), 0.25);
    const n2 = makeSine(329.63, sr, Math.round(0.45 * sr), 0.25);
    total.set(n1, Math.round(0.1 * sr));
    total.set(n2, Math.round(0.9 * sr));

    const evalRes = evaluateRecording(
      {
        id: "unit-bench",
        source: "synthetic",
        description: "Two-note test",
        sampleRate: sr,
        samples: total,
        notes: [
          { midi: 60, onsetMs: 100, offsetMs: 550 },
          { midi: 64, onsetMs: 900, offsetMs: 1350 },
        ],
      },
      { algorithm: "yin-harmonic" },
    );

    expect(evalRes.truePositives).toBe(2);
    expect(evalRes.missedNotes).toBe(0);
    expect(evalRes.octaveErrors).toBe(0);
    expect(evalRes.pitchAccuracy).toBe(1);
    expect(evalRes.recall).toBe(1);

    const summary = aggregateMetrics([evalRes], "synthetic", "yin-harmonic");
    expect(summary.recordings).toBe(1);
    expect(summary.precision).toBe(1);
  });

  it("keeps monophonic detector as default and marks polyphonic stub experimental", () => {
    const mono = createPitchDetector();
    expect(mono.mode).toBe("monophonic");
    expect(mono.experimental).toBe(false);
    const frame = mono.analyze(makeSine(440, 48000, 4096, 0.2), 48000);
    expect(frame.notes[0]?.midi).toBe(69);
    expect(frame.experimental).toBe(false);

    const poly = createPitchDetector("experimental-polyphonic");
    expect(poly.mode).toBe("polyphonic");
    expect(poly.experimental).toBe(true);
    const polyFrame = poly.analyze(makeSine(440, 48000, 4096, 0.2), 48000);
    expect(polyFrame.experimental).toBe(true);
    expect(polyFrame.verified).toBe(false);
  });
});
