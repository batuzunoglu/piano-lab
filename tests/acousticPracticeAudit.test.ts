import { afterEach, describe, expect, it, vi } from "vitest";
import { PianoAudio } from "../src/audio";
import {
  defaultInputPreference,
  INPUT_PREFERENCE_STORAGE_KEY,
  loadInputPreference,
  loadStoredInputPreference,
  resetInputPreference,
  sanitizeInputPreference,
  saveInputPreference,
} from "../src/input/inputPreference";
import { MicrophoneInput, type PolyphonicMicStatus } from "../src/input/microphone";
import { PracticeTraceBuffer } from "../src/practice/trace";

function makeMemStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
}

describe("Phase 1: input reliability, playback mute reset, and traces", () => {
  const origAudioContext = globalThis.AudioContext;

  afterEach(() => {
    globalThis.AudioContext = origAudioContext;
    vi.restoreAllMocks();
  });

  it("persists recognition mode and requested engine across views/reloads with strict schema validation", () => {
    const storage = makeMemStorage();
    expect(loadStoredInputPreference(storage)).toBeNull();
    expect(loadInputPreference(storage)).toEqual(defaultInputPreference());

    const ok = saveInputPreference(
      {
        version: 1,
        recognitionMode: "experimental-polyphonic",
        polyphonicEngine: "pitchplease-piano",
        updatedAt: "2026-12-16T12:00:00.000Z",
      },
      storage,
    );
    expect(ok).toBe(true);
    expect(loadStoredInputPreference(storage)).toEqual({
      version: 1,
      recognitionMode: "experimental-polyphonic",
      polyphonicEngine: "pitchplease-piano",
      updatedAt: "2026-12-16T12:00:00.000Z",
    });

    // Reject corrupt or wrong-version payloads cleanly
    storage.setItem(
      INPUT_PREFERENCE_STORAGE_KEY,
      JSON.stringify({
        version: 2,
        recognitionMode: "experimental-polyphonic",
      }),
    );
    expect(loadStoredInputPreference(storage)).toBeNull();

    expect(
      sanitizeInputPreference({
        recognitionMode: "bogus" as unknown as "monophonic",
        polyphonicEngine: "unknown" as unknown as "dsp-harmonic-salience",
      }),
    ).toEqual(defaultInputPreference());

    expect(resetInputPreference(storage)).toEqual(defaultInputPreference());
    expect(loadStoredInputPreference(storage)).toBeNull();
  });

  it("separates requested, initializing, active, and fallback engine states without overwriting user request", async () => {
    class StubAudioContext {
      state = "running";
      sampleRate = 48000;
      async resume() {}
      async close() {
        this.state = "closed";
      }
      createAnalyser() {
        return {
          fftSize: 4096,
          getFloatTimeDomainData: (buf: Float32Array) => buf.fill(0),
        };
      }
      createMediaStreamSource() {
        return { connect: vi.fn(), disconnect: vi.fn() };
      }
    }
    globalThis.AudioContext =
      StubAudioContext as unknown as typeof AudioContext;

    const states: string[] = [];
    const frames: PolyphonicMicStatus[] = [];
    const fallbacks: { engine: string; reason: string }[] = [];

    let resolveStart!: (ok: boolean) => void;
    const mic = new MicrophoneInput(
      () => {},
      () => {},
      () => null,
      {
        mode: "experimental-polyphonic",
        polyphonicEngine: "pitchplease-piano",
        loadPitchPlease: async () => ({
          create: () => ({
            start: () => new Promise<boolean>((r) => (resolveStart = r)),
            stop: vi.fn(),
          }),
        }),
        onEngineStateChange: (info) =>
          states.push(
            `${info.engineState}:${info.requestedEngine}->${info.activeEngine}`,
          ),
        onPolyphonicFrame: (f) => frames.push(f),
        onPolyphonicEngineFallback: (engine, reason) =>
          fallbacks.push({ engine, reason }),
      },
    );

    const fakeDevices = {
      getUserMedia: async () =>
        ({
          getAudioTracks: () => [],
          getTracks: () => [],
        }) as unknown as MediaStream,
    } as Pick<MediaDevices, "getUserMedia">;

    await mic.start(fakeDevices);
    expect(mic.getRequestedPolyphonicEngine()).toBe("pitchplease-piano");
    expect(mic.getEngineLifecycleState()).toBe("initializing");
    expect(mic.getActivePolyphonicEngine()).toBe("dsp-harmonic-salience");

    // Simulate failed startup -> active engine falls back to DSP while requested stays pitchplease-piano
    resolveStart(false);
    await new Promise((r) => setTimeout(r, 15));

    expect(mic.getRequestedPolyphonicEngine()).toBe("pitchplease-piano");
    expect(mic.getPolyphonicEngine()).toBe("dsp-harmonic-salience");
    expect(mic.getActivePolyphonicEngine()).toBe("dsp-harmonic-salience");
    expect(mic.getEngineLifecycleState()).toBe("fallback");
    expect(mic.getFallbackReason()).toBe("PitchPlease start returned false");
    expect(fallbacks).toHaveLength(1);
    expect(states.some((s) => s.startsWith("initializing:"))).toBe(true);
    expect(states.some((s) => s.startsWith("fallback:"))).toBe(true);

    mic.stop();
  });

  it("clears future playback mute deadline on canceled playback and adds zero block on silent stop", async () => {
    let fakeCtxTime = 0;
    const fakeNow = { val: 100 };
    vi.spyOn(performance, "now").mockImplementation(() => fakeNow.val);

    const fakeSource = () => ({
      buffer: null,
      playbackRate: { value: 1 },
      connect: vi.fn(),
      disconnect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
      onended: null as null | (() => void),
    });

    const fakeGain = () => ({
      connect: vi.fn(),
      disconnect: vi.fn(),
      gain: {
        value: 0.55,
        setValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
        cancelScheduledValues: vi.fn(),
      },
    });

    const fakeCtx = {
      state: "running",
      get currentTime() {
        return fakeCtxTime;
      },
      destination: {},
      resume: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
      decodeAudioData: vi.fn(async () => ({ duration: 2.0 }) as AudioBuffer),
      createBufferSource: fakeSource,
      createGain: fakeGain,
    } as unknown as AudioContext;

    const fetcher = vi.fn(async () => ({
      ok: true,
      arrayBuffer: async () => new ArrayBuffer(8),
    })) as unknown as typeof fetch;

    const audio = new PianoAudio(() => fakeCtx, fetcher);

    // Calling stop() with no audible output adds 0 ms of blocking
    audio.stop();
    expect(audio.getBlockReason(fakeNow.val)).toBeNull();
    expect(audio.getPlaybackResumeInMs(fakeNow.val)).toBe(0);

    // Start a 25-second scheduled sequence at t=100ms
    const longEvents = [
      { n: 60, t: 0, d: 1, hand: "R" as const, f: 1 },
      { n: 64, t: 30, d: 4, hand: "R" as const, f: 3 },
    ];
    await audio.play(longEvents, 80, undefined, 2);
    expect(audio.getBlockReason(fakeNow.val)).toBe("playback");

    // Cancel playback early at 2100ms -> should NOT stay muted for 25s!
    fakeNow.val = 2100;
    fakeCtxTime = 2.0;
    audio.stop();
    expect(audio.getPlaybackResumeInMs(2100)).toBeLessThanOrEqual(200);
    // After brief 180ms tail settles, microphone is completely unblocked
    fakeNow.val = 2300;
    expect(audio.getBlockReason(2300)).toBeNull();
    expect(audio.getPlaybackResumeInMs(2300)).toBe(0);
  });

  it("maintains bounded structured practice traces on a common timebase", () => {
    const buf = new PracticeTraceBuffer(3);
    for (let i = 0; i < 5; i++) {
      buf.record({
        timeMs: 100 + i * 33,
        phase: "gate",
        pieceId: "ode",
        engineRequested: "dsp-harmonic-salience",
        engineActive: "dsp-harmonic-salience",
        engineState: "active",
        blockReason: null,
        rawCandidates: [{ midi: 48, confidence: 0.9 }],
        trackedActive: [{ midi: 48, confidence: 0.9, attackId: i + 1 }],
        onsets: i === 0 ? [48] : [],
        releases: [],
        gateReason: "holding",
        groupIndex: 0,
        accepted: false,
        renderedTargetMidis: [48, 64],
        renderedAcceptedCount: 0,
        renderedWrongMidis: [],
      });
    }
    expect(buf.size).toBe(3);
    expect(buf.getEntries().map((e) => e.timeMs)).toEqual([166, 199, 232]);
    buf.clear();
    expect(buf.size).toBe(0);
  });
});
