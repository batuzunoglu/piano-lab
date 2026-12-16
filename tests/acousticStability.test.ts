import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { analyze as analyzeWithPitchPlease } from "@markusstrasser/pitchplease";
import { translate } from "../src/i18n";
import {
  clearRecoverableDiagnosticsSession,
  getRecoverableDiagnosticsSession,
  setRecoverableBenchmark,
  setRecoverableLiveRecording,
} from "../src/input/diagnosticsSessionStore";
import { MicrophoneInput } from "../src/input/microphone";
import { midiToFrequency } from "../src/input/pitch";
import { PolyphonicNoteTracker } from "../src/input/polyphonicDsp";
import { LocalAudioRecorder } from "../src/input/recorder";
import {
  DEFAULT_MAX_TIMELINE_ENTRIES,
  downsampleDiagnosticTimeline,
  replayRecordingAcrossEngines,
  type DiagnosticLogEntry,
} from "../src/input/replayEngine";
import { SimultaneousChordGate } from "../src/practice/chordFeedback";
import { ErrorBoundary } from "../src/ui/ErrorBoundary";

function synthChord(
  midis: number[],
  sr = 48000,
  len = 48000,
  amp = 0.16,
): Float32Array {
  const buf = new Float32Array(len);
  const partials = [1.0, 0.55, 0.3];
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

class MockTrack {
  private listeners = new Map<string, Set<() => void>>();
  stopped = false;
  addEventListener(type: string, cb: () => void) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(cb);
  }
  removeEventListener(type: string, cb: () => void) {
    this.listeners.get(type)?.delete(cb);
  }
  stop() {
    this.stopped = true;
  }
  dispatchEnded() {
    for (const cb of [...(this.listeners.get("ended") ?? [])]) cb();
  }
}

describe("acoustic diagnostics & audio lifecycle stability", () => {
  const origAudioContext = globalThis.AudioContext;
  const origAudioWorkletNode = globalThis.AudioWorkletNode;
  const origURLCreate = globalThis.URL?.createObjectURL;
  const origURLRevoke = globalThis.URL?.revokeObjectURL;

  afterEach(() => {
    globalThis.AudioContext = origAudioContext;
    globalThis.AudioWorkletNode = origAudioWorkletNode;
    if (globalThis.URL) {
      globalThis.URL.createObjectURL = origURLCreate;
      globalThis.URL.revokeObjectURL = origURLRevoke;
    }
    clearRecoverableDiagnosticsSession();
    vi.restoreAllMocks();
  });

  it("caches AudioWorklet registration across repeated start/stop cycles and enforces recording cap", async () => {
    const addModule = vi.fn(async () => {});
    const sentMessages: unknown[] = [];
    type MockPort = {
      onmessage: ((ev: MessageEvent<Float32Array>) => void) | null;
      postMessage: (m: unknown) => void;
    };
    const portHolder: { port: MockPort | null } = { port: null };

    class MockWorkletNode {
      port: MockPort = {
        onmessage: null,
        postMessage: (m: unknown) => sentMessages.push(m),
      };
      onprocessorerror: (() => void) | null = null;
      connect = vi.fn();
      disconnect = vi.fn();
      constructor() {
        portHolder.port = this.port;
      }
    }

    globalThis.AudioWorkletNode =
      MockWorkletNode as unknown as typeof AudioWorkletNode;
    globalThis.URL.createObjectURL = vi.fn(() => "blob:mock-worklet");
    globalThis.URL.revokeObjectURL = vi.fn();

    const mockContext = {
      sampleRate: 48000,
      destination: {},
      audioWorklet: { addModule },
      createMediaStreamSource: () => ({ connect: vi.fn(), disconnect: vi.fn() }),
      createGain: () => ({
        gain: { value: 1 },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }),
    } as unknown as AudioContext;

    const mockStream = {
      getAudioTracks: () => [],
      getTracks: () => [],
    } as unknown as MediaStream;

    const recorder = new LocalAudioRecorder();
    for (let i = 0; i < 5; i++) {
      await recorder.start(mockStream, mockContext);
      portHolder.port?.onmessage?.({
        data: new Float32Array([0.1, -0.1, 0.2, -0.2]),
      } as MessageEvent<Float32Array>);
      const res = recorder.stop();
      expect(res.samples.length).toBe(4);
      expect(res.truncated).toBe(false);
    }

    expect(addModule).toHaveBeenCalledTimes(1);
    expect(sentMessages.filter((m) => m === "stop")).toHaveLength(5);

    // Verify recording duration cap triggers onLimitReached and truncates cleanly
    let limitReachedCount = 0;
    await recorder.start(mockStream, mockContext, undefined, {
      maxDurationSec: 1,
      onLimitReached: () => {
        limitReachedCount += 1;
      },
    });
    const oversized = new Float32Array(50000);
    oversized.fill(0.05);
    portHolder.port?.onmessage?.({
      data: oversized,
    } as MessageEvent<Float32Array>);
    expect(limitReachedCount).toBe(1);
    expect(recorder.isRecording()).toBe(false);
    const capped = recorder.stop();
    expect(capped.samples.length).toBe(48000);
    expect(capped.truncated).toBe(true);
  });

  it("falls back to ScriptProcessorNode when AudioWorklet initialization fails", async () => {
    const addModule = vi.fn(async () => {
      throw new Error("worklet addModule failed");
    });

    class ThrowingWorkletNode {
      constructor() {
        throw new Error("should not construct worklet after addModule rejects");
      }
    }

    globalThis.AudioWorkletNode =
      ThrowingWorkletNode as unknown as typeof AudioWorkletNode;
    globalThis.URL.createObjectURL = vi.fn(() => "blob:mock-fail");
    globalThis.URL.revokeObjectURL = vi.fn();

    let scriptProc: {
      onaudioprocess: ((ev: AudioProcessingEvent) => void) | null;
    } | null = null;
    const mockContext = {
      sampleRate: 48000,
      destination: {},
      audioWorklet: { addModule },
      createMediaStreamSource: () => ({ connect: vi.fn(), disconnect: vi.fn() }),
      createGain: () => ({
        gain: { value: 1 },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }),
      createScriptProcessor: () => {
        const proc = {
          onaudioprocess: null as ((ev: AudioProcessingEvent) => void) | null,
          connect: vi.fn(),
          disconnect: vi.fn(),
        };
        scriptProc = proc;
        return proc;
      },
    } as unknown as AudioContext;

    const recorder = new LocalAudioRecorder();
    await recorder.start({} as MediaStream, mockContext);
    expect(scriptProc).not.toBeNull();
    scriptProc!.onaudioprocess?.({
      inputBuffer: { getChannelData: () => new Float32Array([0.3, -0.3]) },
    } as unknown as AudioProcessingEvent);
    const rec = recorder.stop();
    expect(rec.samples).toEqual(new Float32Array([0.3, -0.3]));
  });

  it("handles rapid DSP <-> PitchPlease switching, superseded start(), fallback, and unexpected mic disconnect cleanly", async () => {
    const track = new MockTrack();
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

    const stoppedDetectors: string[] = [];
    const fallbackReasons: string[] = [];
    const disconnects: string[] = [];

    const mic = new MicrophoneInput(
      () => {},
      () => {},
      () => null,
      {
        mode: "experimental-polyphonic",
        polyphonicEngine: "pitchplease-piano",
        loadPitchPlease: async () => ({
          create: () => ({
            start: async () => {
              await new Promise((r) => setTimeout(r, 25));
              return true;
            },
            stop: () => stoppedDetectors.push("slow"),
          }),
        }),
        onPolyphonicEngineFallback: (_engine, reason) =>
          fallbackReasons.push(reason),
        onStreamEnded: (reason) => disconnects.push(reason),
      },
    );

    const fakeDevices = {
      getUserMedia: async () =>
        ({
          getAudioTracks: () => [track],
          getTracks: () => [track],
        }) as unknown as MediaStream,
    } as Pick<MediaDevices, "getUserMedia">;

    await mic.start(fakeDevices);
    // Immediately switch to DSP before slow PitchPlease detector finishes starting
    mic.setPolyphonicEngine("dsp-harmonic-salience");
    await new Promise((r) => setTimeout(r, 45));
    expect(stoppedDetectors.length).toBeGreaterThanOrEqual(1);
    expect(mic.getPolyphonicEngine()).toBe("dsp-harmonic-salience");

    // Simulate unexpected hardware disconnect
    track.dispatchEnded();
    expect(mic.running).toBe(false);
    expect(disconnects).toHaveLength(1);

    // Failing PitchPlease loader falls back safely without unhandled rejection
    const track2 = new MockTrack();
    const mic2 = new MicrophoneInput(
      () => {},
      () => {},
      () => null,
      {
        mode: "experimental-polyphonic",
        polyphonicEngine: "pitchplease-piano",
        loadPitchPlease: async () => {
          throw new Error("AudioWorklet unavailable");
        },
        onPolyphonicEngineFallback: (_engine, reason) =>
          fallbackReasons.push(reason),
        onStreamEnded: (reason) => disconnects.push(reason),
      },
    );
    await mic2.start({
      getUserMedia: async () =>
        ({
          getAudioTracks: () => [track2],
          getTracks: () => [track2],
        }) as unknown as MediaStream,
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(mic2.getPolyphonicEngine()).toBe("dsp-harmonic-salience");
    expect(fallbackReasons).toContain("AudioWorklet unavailable");

    // Intentional stop MUST NOT fire onStreamEnded
    mic2.stop();
    expect(disconnects).toHaveLength(1);
  });

  it(
    "keeps sustained-note tracking stable over 500 frames and bounds long multi-engine replay timelines",
    async () => {
      const tracker = new PolyphonicNoteTracker();
      const gate = new SimultaneousChordGate();
      let completions = 0;

      for (let i = 0; i < 500; i++) {
        const timeMs = i * 25;
        const fed = tracker.feed(
          [
            {
              midi: 60,
              frequencyHz: midiToFrequency(60, 440),
              cents: 0,
              confidence: 0.9,
              onsetLikely: false,
            },
          ],
          0.14,
          timeMs,
          0.01,
        );
        const dec = gate.evaluate([60], fed.active, timeMs, {
          minConfidence: 0.55,
          minHoldFrames: 2,
          minHoldMs: 25,
        });
        if (dec.accepted) {
          completions += 1;
          gate.advanceGroup(timeMs, dec.acceptedAttackIds);
        }
      }
      expect(completions).toBe(1);

      const chord4s = synthChord([60, 64, 67], 22050, 22050 * 4, 0.14);
      const expected = [
        {
          stepIndex: 0,
          label: "C major",
          kind: "chord" as const,
          midis: [60, 64, 67],
          onsetMs: 1000,
          offsetMs: 5000,
        },
      ];

      // 9-second synthetic WAV still exceeds 250 frames on all 3 engines (294 YIN/DSP, ~775 PitchPlease)
      // while avoiding redundant trailing silence inside ONNX neural inference.
      const sr = 22050;
      const wav9s = new Float32Array(sr * 9);
      wav9s.set(chord4s, sr * 1);

      const results = await replayRecordingAcrossEngines(
        {
          samples: wav9s,
          sampleRate: sr,
          expectedEvents: expected,
        },
        {
          maxTimelineEntries: 250,
          analyzePitchPlease: (s, r) =>
            analyzeWithPitchPlease(s, r, { model: "piano" }),
        },
      );

      expect(results).toHaveLength(3);
      for (const r of results) {
        expect(r.available).toBe(true);
        expect(r.frameCount).toBeGreaterThan(250);
        expect(r.timeline.length).toBeLessThanOrEqual(250);
        expect(r.timeline.length).toBeLessThanOrEqual(
          DEFAULT_MAX_TIMELINE_ENTRIES,
        );
      }

      // Also verify long 14-second replay timeline bounding and silent-frame fast-path performance
      const wav14s = new Float32Array(sr * 14);
      wav14s.set(chord4s, sr * 1);
      const longDspResults = await replayRecordingAcrossEngines(
        {
          samples: wav14s,
          sampleRate: sr,
          expectedEvents: expected,
        },
        {
          engines: ["monophonic-yin", "dsp-harmonic-salience"],
          maxTimelineEntries: 250,
        },
      );
      expect(longDspResults).toHaveLength(2);
      for (const r of longDspResults) {
        expect(r.available).toBe(true);
        expect(r.frameCount).toBeGreaterThan(400);
        expect(r.timeline.length).toBeLessThanOrEqual(250);
        expect(r.computeMsTotal).toBeLessThan(1500);
      }

      // Verify AbortSignal cancels mid-replay cleanly
      const abortCtrl = new AbortController();
      abortCtrl.abort();
      const abortedRes = await replayRecordingAcrossEngines(
        { samples: wav9s, sampleRate: sr },
        { signal: abortCtrl.signal },
      );
      expect(abortedRes).toEqual([]);

      // Verify downsampleDiagnosticTimeline keeps high-signal rows first
      const syntheticTimeline: DiagnosticLogEntry[] = Array.from(
        { length: 1000 },
        (_, idx) => ({
          timeMs: idx * 10,
          selectedEngine: "dsp-harmonic-salience",
          activeEngine: "dsp-harmonic-salience",
          rms: 0.05,
          peak: 0.1,
          clipping: false,
          rawPredictions: [],
          activeNotes: [],
          onsets: idx === 555 ? [60] : [],
          releases: [],
          expectedMidis: [60],
          accepted: idx === 555,
          rejectedMidis: [],
          rejectionReason: null,
          latencyMs: null,
        }),
      );
      const downsampled = downsampleDiagnosticTimeline(syntheticTimeline, 50);
      expect(downsampled).toHaveLength(50);
      expect(downsampled.some((e) => e.timeMs === 5550 && e.accepted)).toBe(
        true,
      );
    },
    // PitchPlease ONNX neural inference can take ~2-4s under parallel CI workers.
    20_000,
  );

  it("defends translate() against non-strings and preserves ErrorBoundary recovery UI + session store", () => {
    expect(translate(undefined as unknown as string, "en")).toBe("");
    expect(translate(null as unknown as string, "tr")).toBe("");

    setRecoverableLiveRecording({
      samples: new Float32Array([0.1, -0.1, 0.2]),
      sampleRate: 48000,
      durationMs: 100,
      clippedSamples: 0,
      truncated: false,
      entries: [],
    });
    setRecoverableBenchmark({
      samples: new Float32Array([0.1, 0.2]),
      sampleRate: 48000,
      expectedEvents: [],
      label: "Test",
    });
    expect(getRecoverableDiagnosticsSession().liveRecording?.samples.length).toBe(3);

    const errState = ErrorBoundary.getDerivedStateFromError(
      new Error("Simulated worklet crash"),
    );
    expect(errState.hasError).toBe(true);
    expect(errState.error?.message).toBe("Simulated worklet crash");

    const boundary = new ErrorBoundary({
      scope: "section",
      children: null,
    });
    boundary.state = errState;
    const html = renderToStaticMarkup(boundary.render());
    expect(html).toContain("Simulated worklet crash");
    expect(html).toContain("Görünümü yeniden yükle");
    expect(html).toContain("Son kaydı WAV olarak indir");
  });

  it("prevents stale async AudioWorklet initialization on an older AudioContext from disconnecting a newer active recording", async () => {
    type MockPort = {
      onmessage: ((ev: MessageEvent<Float32Array>) => void) | null;
      postMessage: ReturnType<typeof vi.fn>;
    };
    interface CreatedNode {
      context: AudioContext;
      port: MockPort;
      disconnect: ReturnType<typeof vi.fn>;
    }
    const createdNodes: CreatedNode[] = [];

    class TrackingWorkletNode {
      port: MockPort = {
        onmessage: null,
        postMessage: vi.fn(),
      };
      onprocessorerror: (() => void) | null = null;
      connect = vi.fn();
      disconnect = vi.fn();
      constructor(context: AudioContext) {
        createdNodes.push({
          context,
          port: this.port,
          disconnect: this.disconnect,
        });
      }
    }

    globalThis.AudioWorkletNode =
      TrackingWorkletNode as unknown as typeof AudioWorkletNode;
    globalThis.URL.createObjectURL = vi.fn(() => "blob:mock-race");
    globalThis.URL.revokeObjectURL = vi.fn();

    let resolveCtx1!: () => void;
    const ctx1Promise = new Promise<void>((res) => {
      resolveCtx1 = res;
    });
    const ctx1Source = { connect: vi.fn(), disconnect: vi.fn() };
    const ctx1Mute = {
      gain: { value: 1 },
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
    const ctx1 = {
      sampleRate: 48000,
      destination: {},
      audioWorklet: { addModule: vi.fn(() => ctx1Promise) },
      createMediaStreamSource: () => ctx1Source,
      createGain: () => ctx1Mute,
    } as unknown as AudioContext;

    const ctx2Source = { connect: vi.fn(), disconnect: vi.fn() };
    const ctx2Mute = {
      gain: { value: 1 },
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
    const ctx2 = {
      sampleRate: 48000,
      destination: {},
      audioWorklet: { addModule: vi.fn(async () => {}) },
      createMediaStreamSource: () => ctx2Source,
      createGain: () => ctx2Mute,
    } as unknown as AudioContext;

    const stream = {
      getAudioTracks: () => [],
      getTracks: () => [],
    } as unknown as MediaStream;

    const recorder = new LocalAudioRecorder();
    const start1 = recorder.start(stream, ctx1);
    await Promise.resolve();

    // Start newer recording on ctx2 while ctx1 worklet registration is still pending
    await recorder.start(stream, ctx2);
    const node2 = createdNodes.find((n) => n.context === ctx2);
    expect(node2).toBeDefined();
    node2!.port.onmessage?.({
      data: new Float32Array([0.11, -0.11]),
    } as MessageEvent<Float32Array>);

    // Resolve stale ctx1 registration: MUST NOT stop/disconnect ctx2 nodes
    resolveCtx1();
    await start1;

    expect(recorder.isRecording()).toBe(true);
    expect(ctx2Source.disconnect).not.toHaveBeenCalled();
    expect(ctx2Mute.disconnect).not.toHaveBeenCalled();
    expect(node2!.disconnect).not.toHaveBeenCalled();
    expect(node2!.port.postMessage).not.toHaveBeenCalledWith("stop");

    // Newer ctx2 stream must continue accepting chunks cleanly
    node2!.port.onmessage?.({
      data: new Float32Array([0.22, -0.22]),
    } as MessageEvent<Float32Array>);
    const rec12 = recorder.stop();
    expect(rec12.samples).toEqual(new Float32Array([0.11, -0.11, 0.22, -0.22]));

    // Now test stale rejection race (ctx3 rejects after ctx4 is already active)
    let rejectCtx3!: (err: Error) => void;
    const ctx3Promise = new Promise<void>((_, rej) => {
      rejectCtx3 = rej;
    });
    const ctx3 = {
      sampleRate: 48000,
      destination: {},
      audioWorklet: { addModule: vi.fn(() => ctx3Promise) },
      createMediaStreamSource: () => ({ connect: vi.fn(), disconnect: vi.fn() }),
      createGain: () => ({
        gain: { value: 1 },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }),
    } as unknown as AudioContext;

    const ctx4Source = { connect: vi.fn(), disconnect: vi.fn() };
    const ctx4Mute = {
      gain: { value: 1 },
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
    const ctx4 = {
      sampleRate: 48000,
      destination: {},
      audioWorklet: { addModule: vi.fn(async () => {}) },
      createMediaStreamSource: () => ctx4Source,
      createGain: () => ctx4Mute,
    } as unknown as AudioContext;

    const start3 = recorder.start(stream, ctx3);
    await Promise.resolve();
    await recorder.start(stream, ctx4);
    const node4 = createdNodes.find((n) => n.context === ctx4);
    expect(node4).toBeDefined();

    rejectCtx3(new Error("late addModule failure"));
    await start3;

    expect(recorder.isRecording()).toBe(true);
    expect(ctx4Source.disconnect).not.toHaveBeenCalled();
    expect(ctx4Mute.disconnect).not.toHaveBeenCalled();
    expect(node4!.disconnect).not.toHaveBeenCalled();
    expect(node4!.port.postMessage).not.toHaveBeenCalledWith("stop");

    node4!.port.onmessage?.({
      data: new Float32Array([0.33, -0.33]),
    } as MessageEvent<Float32Array>);
    const rec34 = recorder.stop();
    expect(rec34.samples).toEqual(new Float32Array([0.33, -0.33]));
  });
});
