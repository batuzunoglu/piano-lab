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
import { midiToFrequency } from "../src/input/pitch";
import {
  detectPolyphonicFrame,
  PolyphonicNoteTracker,
} from "../src/input/polyphonicDsp";
import { pieces } from "../src/curriculum";
import { ACADEMY_REPERTOIRE } from "../src/curriculum/repertoire";
import { eventsToNotationScore } from "../src/notation/model";
import {
  replayRecordingAcrossEngines,
  replayRecordingThroughSongPractice,
} from "../src/input/replayEngine";
import { selectEvents } from "../src/practice";
import {
  applySimultaneousGateDecision,
  buildPracticeTimeline,
  evaluateSimultaneousSet,
  initialGroupPractice,
  pruneCarryoverHeldMidis,
  recordRejectedGateExtraAttempt,
} from "../src/practice/groups";
import { defaultRecognitionConfig } from "../src/input/recognitionConfig";
import {
  buildPracticePresentationSnapshot,
  computePlaybackSnapshotAtBeat,
} from "../src/practice/presentation";
import { SimultaneousChordGate } from "../src/practice/chordFeedback";
import { PracticeTraceBuffer } from "../src/practice/trace";

function synthHarmonic(
  notes: { midi: number; amp: number }[],
  sampleRate = 48000,
  length = 4096,
): Float32Array {
  const weights = [1, 0.55, 0.3, 0.16];
  return Float32Array.from({ length }, (_, i) =>
    notes.reduce(
      (sum, { midi, amp }) =>
        sum +
        weights.reduce(
          (partial, w, k) =>
            partial +
            amp *
              w *
              Math.sin((2 * Math.PI * midiToFrequency(midi, 440) * (k + 1) * i) / sampleRate),
          0,
        ),
      0,
    ),
  );
}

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

describe("Phase 2: acoustic recognition, per-pitch tracking, and gate hold invariants", () => {
  it("A3: eliminates the C3+E4 Hann-skirt ghost (A#2) while preserving real wrong-note and rep-11 chord detection", () => {
    // Exact audit reproduction signal: 48 kHz 4096 samples, harmonics [1, 0.55, 0.3, 0.16], amp 0.15 each
    const opening = synthHarmonic(
      [
        { midi: 48, amp: 0.15 },
        { midi: 64, amp: 0.15 },
      ],
      48000,
      4096,
    );
    const frame = detectPolyphonicFrame(opening, 48000);
    expect(frame.notes.map((n) => n.midi)).toEqual([48, 64]);

    const tracker = new PolyphonicNoteTracker();
    const gate = new SimultaneousChordGate();
    tracker.feed(frame.notes, frame.rms, 100);
    const s2 = tracker.feed(frame.notes, frame.rms, 133);
    expect(gate.evaluate([48, 64], s2.active, 133).reason).toBe("holding");
    const s3 = tracker.feed(frame.notes, frame.rms, 175);
    const acceptDec = gate.evaluate([48, 64], s3.active, 175);
    expect(acceptDec.accepted).toBe(true);
    expect(acceptDec.reason).toBe("accepted");

    // Imbalanced dynamics: loud C3 (0.15) + softer E4 (0.06) still detects both cleanly without ghost
    const imbalanced = synthHarmonic(
      [
        { midi: 48, amp: 0.15 },
        { midi: 64, amp: 0.06 },
      ],
      48000,
      4096,
    );
    expect(
      detectPolyphonicFrame(imbalanced, 48000).notes.map((n) => n.midi),
    ).toEqual([48, 64]);

    // Academy rep-11 opening: C3 + G3 + E4
    const rep11Opening = synthHarmonic(
      [
        { midi: 48, amp: 0.13 },
        { midi: 55, amp: 0.12 },
        { midi: 64, amp: 0.14 },
      ],
      48000,
      4096,
    );
    const repMidis = detectPolyphonicFrame(rep11Opening, 48000).notes.map(
      (n) => n.midi,
    );
    expect(repMidis).toContain(48);
    expect(repMidis).toContain(55);
    expect(repMidis).toContain(64);

    // Genuine wrong extra F#4 (66) alongside C3+E4 MUST still reject as "extra"
    const withWrongFSharp = synthHarmonic(
      [
        { midi: 48, amp: 0.15 },
        { midi: 64, amp: 0.15 },
        { midi: 66, amp: 0.15 },
      ],
      48000,
      4096,
    );
    const wrongFrame = detectPolyphonicFrame(withWrongFSharp, 48000);
    expect(wrongFrame.notes.map((n) => n.midi)).toEqual([48, 64, 66]);
    const wrongTracker = new PolyphonicNoteTracker();
    const wrongGate = new SimultaneousChordGate();
    wrongTracker.feed(wrongFrame.notes, wrongFrame.rms, 100);
    const w2 = wrongTracker.feed(wrongFrame.notes, wrongFrame.rms, 133);
    const wDec = wrongGate.evaluate([48, 64], w2.active, 133);
    expect(wDec.accepted).toBe(false);
    expect(wDec.reason).toBe("extra");
    expect(wDec.freshExtraMidis).toEqual([66]);
  });

  it("A4: blocks acceptance on empty release-grace frames, enforces hold attack-ID continuity, and separates tentative extras", () => {
    const tracker = new PolyphonicNoteTracker();
    const gate = new SimultaneousChordGate();
    const clean = [
      {
        midi: 48,
        frequencyHz: midiToFrequency(48, 440),
        cents: 0,
        confidence: 0.96,
        onsetLikely: false,
      },
      {
        midi: 64,
        frequencyHz: midiToFrequency(64, 440),
        cents: 0,
        confidence: 0.88,
        onsetLikely: false,
      },
    ];

    tracker.feed(clean, 0.2, 100);
    const f133 = tracker.feed(clean, 0.2, 133);
    expect(gate.evaluate([48, 64], f133.active, 133).reason).toBe("holding");

    // Two empty frames only emit retained grace notes -> MUST NOT accept
    const f166 = tracker.feed([], 0, 166);
    expect(f166.active.every((n) => n.retained === true)).toBe(true);
    expect(gate.evaluate([48, 64], f166.active, 166).accepted).toBe(false);

    const f199 = tracker.feed([], 0, 199);
    const d199 = gate.evaluate([48, 64], f199.active, 199);
    expect(d199.accepted).toBe(false);
    expect(d199.reason).toBe("missing");

    // Two different attack IDs across consecutive frames must NOT combine to pass 2-frame hold
    const idGate = new SimultaneousChordGate();
    const mkDirect = (midi: number, attackId: number, onsetMs: number, conf = 0.9) => ({
      midi,
      frequencyHz: midiToFrequency(midi, 440),
      cents: 0,
      confidence: conf,
      onsetLikely: false,
      attackId,
      onsetMs,
      retained: false,
    });
    expect(
      idGate.evaluate([60], [mkDirect(60, 1, 100)], 100, {
        minHoldFrames: 2,
        minHoldMs: 30,
      }).reason,
    ).toBe("holding");
    const switched = idGate.evaluate([60], [mkDirect(60, 2, 150)], 150, {
      minHoldFrames: 2,
      minHoldMs: 30,
    });
    expect(switched.accepted).toBe(false);
    expect(switched.holdFrames).toBe(1);

    // Tentative extra does not reject while confident extra does
    const tentGate = new SimultaneousChordGate();
    tentGate.evaluate(
      [48, 64],
      [mkDirect(48, 10, 200), mkDirect(64, 11, 200), { ...mkDirect(46, 12, 200, 0.42), tentative: true }],
      200,
    );
    const tent2 = tentGate.evaluate(
      [48, 64],
      [mkDirect(48, 10, 200), mkDirect(64, 11, 200), { ...mkDirect(46, 12, 200, 0.42), tentative: true }],
      250,
    );
    expect(tent2.accepted).toBe(true);
    expect(tent2.tentativeExtraMidis).toEqual([46]);
  });

  it("A5: uses per-pitch energy for reattacks, detects short release gaps, and preserves pre-transition fresh attacks", () => {
    // 1. Per-pitch energy: sustained C3 + restruck E4 -> ONLY E4 gets a new attackId
    const energyTracker = new PolyphonicNoteTracker();
    const mkE = (midi: number, energy: number, conf = 0.9) => ({
      midi,
      frequencyHz: midiToFrequency(midi, 440),
      cents: 0,
      confidence: conf,
      onsetLikely: false,
      energy,
    });
    energyTracker.feed([mkE(48, 0.14), mkE(64, 0.14)], 0.18, 0);
    const init = energyTracker.feed([mkE(48, 0.14), mkE(64, 0.14)], 0.18, 33);
    const c3Id = init.active.find((n) => n.midi === 48)!.attackId;
    const e4Id1 = init.active.find((n) => n.midi === 64)!.attackId;

    // E4 decays to 0.04 at 250ms while C3 decays gently to 0.10
    energyTracker.feed([mkE(48, 0.10), mkE(64, 0.04)], 0.11, 250);
    // E4 surges to 0.13 at 310ms while C3 continues decaying to 0.095 -> ONLY E4 restrikes
    const afterSurge = energyTracker.feed([mkE(48, 0.095), mkE(64, 0.13)], 0.17, 310);
    expect(afterSurge.active.find((n) => n.midi === 48)?.attackId).toBe(c3Id);
    expect(afterSurge.active.find((n) => n.midi === 64)?.attackId).not.toBe(e4Id1);

    // 2. Without per-pitch energy, global RMS dip+surge (0.11 -> 0.04 -> 0.095) does NOT retrigger held C3+E4
    const globalProbeTracker = new PolyphonicNoteTracker();
    const mkSimple = (midi: number) => ({
      midi,
      frequencyHz: midiToFrequency(midi, 440),
      cents: 0,
      confidence: 0.9,
      onsetLikely: false,
    });
    globalProbeTracker.feed([mkSimple(48), mkSimple(64)], 0.11, 0);
    const gInit = globalProbeTracker.feed([mkSimple(48), mkSimple(64)], 0.11, 33);
    const gC3Id = gInit.active.find((n) => n.midi === 48)!.attackId;
    globalProbeTracker.feed([mkSimple(48), mkSimple(64)], 0.04, 250);
    const gAfter = globalProbeTracker.feed([mkSimple(48), mkSimple(64)], 0.095, 310);
    expect(gAfter.active.find((n) => n.midi === 48)?.attackId).toBe(gC3Id);

    // 3. Missed release over 2 missing frames (>= 55ms) followed by louder return creates fresh attackId
    const gapTracker = new PolyphonicNoteTracker();
    gapTracker.feed([mkSimple(64)], 0.11, 0);
    const g1 = gapTracker.feed([mkSimple(64)], 0.11, 33);
    const oldE4Id = g1.active[0].attackId;
    gapTracker.feed([mkSimple(64)], 0.08, 66);
    gapTracker.feed([], 0.002, 99);
    gapTracker.feed([], 0.002, 132);
    gapTracker.feed([mkSimple(64)], 0.11, 165);
    const reE4 = gapTracker.feed([mkSimple(64)], 0.10, 198);
    expect(reE4.active[0].attackId).not.toBe(oldE4Id);

    // 4. Unconsumed fresh attack stamped at 150ms BEFORE 166ms transition frame accepts at 199ms
    const transGate = new SimultaneousChordGate();
    const openingConsumed = [
      { ...mkSimple(48), attackId: 1, onsetMs: 100 },
      { ...mkSimple(64), attackId: 2, onsetMs: 100 },
    ];
    transGate.evaluate([48, 64], openingConsumed, 100, { minHoldFrames: 2, minHoldMs: 40 });
    const d166 = transGate.evaluate([48, 64], openingConsumed, 166, {
      minHoldFrames: 2,
      minHoldMs: 40,
    });
    expect(d166.accepted).toBe(true);
    transGate.advanceGroup(166, d166.acceptedAttackIds, [], 100);

    const nextGroupFrames = [
      { ...mkSimple(48), attackId: 1, onsetMs: 100 }, // consumed sustained bass
      { ...mkSimple(64), attackId: 3, onsetMs: 150 }, // fresh E4 struck 16ms before 166ms processing boundary
    ];
    const n1 = transGate.evaluate([64], nextGroupFrames, 199, {
      allowedSustainedMidis: [48],
      minHoldFrames: 2,
      minHoldMs: 25,
    });
    expect(n1.reason).toBe("holding");
    const n2 = transGate.evaluate([64], nextGroupFrames, 232, {
      allowedSustainedMidis: [48],
      minHoldFrames: 2,
      minHoldMs: 25,
    });
    expect(n2.accepted).toBe(true);
  });
});

describe("Phase 3: shared group-ID presentation state and notation alignment", () => {
  it("V1/V2: derives explicit accepted/skipped group IDs, lastAccepted isolation, and synchronized playback snapshots", () => {
    const events = [
      { n: 48, t: 0, d: 4, hand: "L" as const, f: 5 },
      { n: 64, t: 0, d: 1, hand: "R" as const, f: 3 },
      { n: 64, t: 1, d: 1, hand: "R" as const, f: 3 },
      { n: 65, t: 2, d: 1, hand: "R" as const, f: 4 },
    ];
    const { groups } = buildPracticeTimeline(events);

    // Group 0 accepted, Group 1 skipped, cursor on Group 2
    const snap = buildPracticePresentationSnapshot({
      mode: "wait",
      playing: false,
      completed: false,
      countInBeat: null,
      position: 2,
      groups,
      acceptedGroupIds: [0],
      candidateMatchedMidis: [],
      wrongMidis: [],
      lastAccepted: null,
      playheadBeat: 2,
      playback: {
        beat: null,
        playbackGroupIndex: null,
        playbackTargetMidis: [],
        playbackSustainedMidis: [],
      },
    });
    expect(snap.activeGroupIndex).toBe(2);
    expect(snap.acceptedGroupIds).toEqual([0]);
    expect(snap.skippedGroupIds).toEqual([1]);
    expect(snap.sustainedMidis).toEqual([48]);

    // Playback snapshot at beat 1.25 highlights group 1 (E4) while C3 remains sustained
    const playSnap = computePlaybackSnapshotAtBeat(events, groups, 1.25);
    expect(playSnap.playbackGroupIndex).toBe(1);
    expect(playSnap.playbackTargetMidis).toEqual([64]);
    expect(playSnap.playbackSustainedMidis).toEqual([48]);
  });

  it("V2: preserves distinct group indices for rapid non-simultaneous right-hand notes on staff", () => {
    const rapidMidi = [
      { n: 60, t: 0, d: 1, hand: "R" as const, f: 1 },
      { n: 64, t: 4 / 96, d: 1, hand: "R" as const, f: 3 },
    ];
    const { groups } = buildPracticeTimeline(rapidMidi);
    expect(groups).toHaveLength(2);
    const score = eventsToNotationScore(rapidMidi, { clef: "treble" });
    const nonRest = score.measures[0].treble.filter((s) => !s.isRest);
    expect(nonRest.map((s) => s.groupIndex)).toEqual([0, 1]);
  });
});

describe("Phase 4: diagnostics replay alignment & song practice controller parity", () => {
  it("D1: aligns timeline gate cutoffs with exact chord checks and reports no-detection on silence", async () => {
    // 2s 48 kHz PCM: silent to 1000ms, then C4+E4+G4 harmonics 1000..1800ms, labeled 1100..1800ms
    const sr = 48000;
    const total = new Float32Array(sr * 2);
    const triad = synthHarmonic(
      [
        { midi: 60, amp: 0.14 },
        { midi: 64, amp: 0.14 },
        { midi: 67, amp: 0.14 },
      ],
      sr,
      Math.round(0.8 * sr),
    );
    total.set(triad, sr);

    const res = await replayRecordingAcrossEngines(
      {
        samples: total,
        sampleRate: sr,
        expectedEvents: [
          {
            stepIndex: 0,
            label: "C major",
            kind: "chord",
            midis: [60, 64, 67],
            onsetMs: 1100,
            offsetMs: 1800,
          },
        ],
      },
      { engines: ["dsp-harmonic-salience"] },
    );
    expect(res).toHaveLength(1);
    expect(res[0].exactChordAccuracy).toBe(1);
    expect(res[0].timeline.some((e) => e.accepted)).toBe(true);

    // All-zero PCM must report sustained guard status as "no-detection" (never fake 4/4 or passed on silence)
    const silentRes = await replayRecordingAcrossEngines(
      {
        samples: new Float32Array(sr * 2),
        sampleRate: sr,
        expectedEvents: [
          {
            stepIndex: 0,
            label: "C4",
            kind: "single",
            midis: [60],
            onsetMs: 500,
            offsetMs: 1800,
          },
        ],
      },
      { engines: ["dsp-harmonic-salience"] },
    );
    expect(silentRes[0].sustainedSingleNoteGuard.status).toBe("no-detection");
    expect(
      silentRes[0].sustainedSingleNoteGuard.groupsCompletedOnSingleWindow,
    ).toBe(0);
  });

  it("replays opening phrases through actual song practice controller for catalogue ode and academy rep-11", async () => {
    const sr = 48000;
    const ode = pieces.find((s) => s.id === "ode")!;
    const rep11 = ACADEMY_REPERTOIRE.find((s) => s.id === "rep-11")!;
    expect(ode).toBeDefined();
    expect(rep11).toBeDefined();

    // Synthesize Ode opening: C3+E4 (0.1..0.65s), held C3 + restruck E4 (0.75..1.25s), held C3 + F4 (1.35..1.85s), held C3 + G4 (1.95..2.45s)
    const wav = new Float32Array(Math.round(sr * 2.8));
    const addTone = (
      midi: number,
      startSec: number,
      durSec: number,
      amp = 0.14,
    ) => {
      const start = Math.round(startSec * sr);
      const len = Math.round(durSec * sr);
      const tone = synthHarmonic([{ midi, amp }], sr, len);
      for (let i = 0; i < len && start + i < wav.length; i++) {
        const env = Math.min(1, i / (0.01 * sr)) * Math.exp(-(i / sr) / 0.8);
        wav[start + i] += tone[i] * env;
      }
    };
    addTone(48, 0.1, 2.35, 0.14); // Sustained C3
    addTone(64, 0.1, 0.45, 0.14); // E4 group 0
    addTone(64, 0.75, 0.45, 0.14); // Repeated E4 group 1
    addTone(65, 1.35, 0.45, 0.14); // F4 group 2
    addTone(67, 1.95, 0.45, 0.14); // G4 group 3

    const odeRun = await replayRecordingThroughSongPractice(
      ode,
      "all",
      { samples: wav, sampleRate: sr },
      { engine: "dsp-harmonic-salience", maxGroups: 4 },
    );
    expect(odeRun.available).toBe(true);
    expect(odeRun.acceptedGroups).toBeGreaterThanOrEqual(3);
    expect(odeRun.ghostMidisSeen).not.toContain(46);
    expect(odeRun.trace.some((t) => t.accepted && t.groupIndex === 0)).toBe(
      true,
    );

    // Verify Academy rep-11 opening (C3 + G3 + E4) progresses through song practice controller
    const repWav = new Float32Array(Math.round(sr * 1.2));
    repWav.set(
      synthHarmonic(
        [
          { midi: 48, amp: 0.13 },
          { midi: 55, amp: 0.12 },
          { midi: 64, amp: 0.14 },
        ],
        sr,
        Math.round(0.7 * sr),
      ),
      Math.round(0.15 * sr),
    );
    const repRun = await replayRecordingThroughSongPractice(
      rep11,
      "all",
      { samples: repWav, sampleRate: sr },
      { engine: "dsp-harmonic-salience", maxGroups: 2 },
    );
    expect(repRun.acceptedGroups).toBeGreaterThanOrEqual(1);
    expect(repRun.trace.some((t) => t.accepted && t.groupIndex === 0)).toBe(
      true,
    );
  });

  it("unifies SimultaneousChordGate and evaluateSimultaneousSet when tentativeExtraMidis are present while rejecting genuine wrong extras and syncing views", () => {
    const ode = pieces.find((s) => s.id === "ode")!;
    const { groups } = buildPracticeTimeline(selectEvents(ode.events, "all"));

    // 1. Direct evaluateSimultaneousSet honors ignoredExtraMidis and excludes them from carryoverHeldMidis
    const directState = evaluateSimultaneousSet(
      initialGroupPractice("wait"),
      groups,
      [46, 48, 64],
      "microphone",
      { mode: "wait", ignoredExtraMidis: [46] },
    );
    expect(directState.position).toBe(1);
    expect(directState.acceptedGroups).toEqual([0]);
    expect(directState.wrongMidis).toEqual([]);
    expect(directState.carryoverHeldMidis).toEqual([48, 64]);

    // 2. All three tentative extra pathways (low confidence, retained: true, tentative: true)
    // must pass through SimultaneousChordGate -> applySimultaneousGateDecision and advance EXACTLY one group
    const tentativeCases: {
      name: string;
      extraNote: {
        midi: number;
        confidence: number;
        retained?: boolean;
        tentative?: boolean;
      };
    }[] = [
      { name: "low-confidence", extraNote: { midi: 46, confidence: 0.42 } },
      {
        name: "retained-grace",
        extraNote: { midi: 46, confidence: 0.85, retained: true },
      },
      {
        name: "explicit-tentative",
        extraNote: { midi: 46, confidence: 0.85, tentative: true },
      },
    ];

    for (const tc of tentativeCases) {
      const gate = new SimultaneousChordGate();
      let state = initialGroupPractice("wait");
      const frame1 = [
        { midi: 48, frequencyHz: 130.81, cents: 0, confidence: 0.92, onsetLikely: true, onsetMs: 100, attackId: 1 },
        { midi: 64, frequencyHz: 329.63, cents: 0, confidence: 0.91, onsetLikely: true, onsetMs: 105, attackId: 2 },
        { midi: tc.extraNote.midi, frequencyHz: 116.54, cents: 0, confidence: tc.extraNote.confidence, onsetLikely: true, onsetMs: 108, attackId: 99, retained: tc.extraNote.retained, tentative: tc.extraNote.tentative },
      ];
      const d1 = gate.evaluate(groups[0].midis, frame1, 100, {
        minConfidence: 0.65,
        minHoldFrames: 2,
        minHoldMs: 45,
        allowedSustainedMidis: groups[0].sustainedMidis,
      });
      expect(d1.accepted, tc.name).toBe(false);
      expect(d1.reason, tc.name).toBe("holding");
      expect(d1.tentativeExtraMidis, tc.name).toEqual([46]);

      const d2 = gate.evaluate(groups[0].midis, frame1, 160, {
        minConfidence: 0.65,
        minHoldFrames: 2,
        minHoldMs: 45,
        allowedSustainedMidis: groups[0].sustainedMidis,
      });
      expect(d2.accepted, tc.name).toBe(true);
      expect(d2.tentativeExtraMidis, tc.name).toEqual([46]);
      expect(d2.freshExtraMidis, tc.name).toEqual([]);

      const applied = applySimultaneousGateDecision(
        state,
        groups,
        d2,
        "microphone",
        { mode: "wait" },
      );
      expect(applied.progressed, tc.name).toBe(true);
      state = applied.state;
      expect(state.position, tc.name).toBe(1);
      expect(state.acceptedGroups, tc.name).toEqual([0]);
      expect(state.wrongMidis, tc.name).toEqual([]);
      expect(state.carryoverHeldMidis, tc.name).toEqual([48, 64]);

      gate.advanceGroup(
        160,
        d2.acceptedAttackIds,
        d2.acceptedFallbackKeys,
        105,
      );

      // Re-evaluating the same held C3+E4 on subsequent frames must NOT advance group 1 (repeated E4 requires release & re-attack)
      const repeatCheck = gate.evaluate(groups[1].midis, frame1, 210, {
        minConfidence: 0.65,
        minHoldFrames: 2,
        minHoldMs: 45,
        allowedSustainedMidis: groups[1].sustainedMidis,
      });
      expect(repeatCheck.accepted, tc.name).toBe(false);
      expect(["stale-notes", "already-consumed"]).toContain(repeatCheck.reason);
      expect(state.position, tc.name).toBe(1);

      // Presentation snapshot after accepting group 0 + while hovering on group 1 stays synchronized
      const pres = buildPracticePresentationSnapshot({
        mode: "wait",
        playing: false,
        completed: state.completed,
        countInBeat: null,
        position: state.position,
        groups,
        acceptedGroupIds: state.acceptedGroups,
        candidateMatchedMidis: [],
        wrongMidis: state.wrongMidis,
        lastAccepted: {
          groupIndex: 0,
          midis: [48, 64],
          atMs: 160,
          attackIds: d2.acceptedAttackIds,
        },
        playheadBeat: groups[1].startBeat,
        playback: {
          beat: null,
          playbackGroupIndex: null,
          playbackTargetMidis: [],
          playbackSustainedMidis: [],
        },
      });
      expect(pres.activeGroupIndex).toBe(1);
      expect(pres.acceptedGroupIds).toEqual([0]);
      expect(pres.skippedGroupIds).toEqual([]);
      expect(pres.lastAccepted?.groupIndex).toBe(0);
      expect(pres.lastAccepted?.midis).toEqual([48, 64]);
      expect(pres.activeTargetMidis).toEqual([64]);
      expect(pres.sustainedMidis).toEqual([48]);
      expect(pres.wrongMidis).toEqual([]);

      // Group 1 (sustained C3 + fresh re-attacked E4 + tentative 46) advances exactly 1 -> 2
      const g1Frame = [
        { midi: 48, frequencyHz: 130.81, cents: 0, confidence: 0.9, onsetLikely: false, onsetMs: 100, attackId: 1 },
        { midi: 64, frequencyHz: 329.63, cents: 0, confidence: 0.92, onsetLikely: true, onsetMs: 280, attackId: 3 },
        { midi: 46, frequencyHz: 116.54, cents: 0, confidence: 0.4, onsetLikely: true, onsetMs: 280, attackId: 100 },
      ];
      gate.evaluate(groups[1].midis, g1Frame, 280, {
        minConfidence: 0.65,
        minHoldFrames: 2,
        minHoldMs: 45,
        allowedSustainedMidis: groups[1].sustainedMidis,
      });
      const g1Acc = gate.evaluate(groups[1].midis, g1Frame, 340, {
        minConfidence: 0.65,
        minHoldFrames: 2,
        minHoldMs: 45,
        allowedSustainedMidis: groups[1].sustainedMidis,
      });
      expect(g1Acc.accepted, tc.name).toBe(true);
      expect(g1Acc.tentativeExtraMidis, tc.name).toEqual([46]);
      const applied2 = applySimultaneousGateDecision(
        state,
        groups,
        g1Acc,
        "microphone",
        { mode: "wait" },
      );
      expect(applied2.progressed, tc.name).toBe(true);
      expect(applied2.state.position, tc.name).toBe(2);
      expect(applied2.state.acceptedGroups, tc.name).toEqual([0, 1]);
      expect(applied2.state.carryoverHeldMidis, tc.name).toEqual([48, 64]);
    }

    // 3. Genuine wrong extra (confidence >= extraMinConfidence) MUST block gate AND progression
    const wrongGate = new SimultaneousChordGate();
    const wrongFrame = [
      { midi: 48, frequencyHz: 130.81, cents: 0, confidence: 0.92, onsetLikely: true, onsetMs: 100, attackId: 1 },
      { midi: 64, frequencyHz: 329.63, cents: 0, confidence: 0.91, onsetLikely: true, onsetMs: 102, attackId: 2 },
      { midi: 66, frequencyHz: 369.99, cents: 0, confidence: 0.86, onsetLikely: true, onsetMs: 104, attackId: 3 },
    ];
    const wrongEval = wrongGate.evaluate(groups[0].midis, wrongFrame, 160, {
      minConfidence: 0.65,
      minHoldFrames: 2,
      minHoldMs: 45,
      allowedSustainedMidis: groups[0].sustainedMidis,
    });
    expect(wrongEval.accepted).toBe(false);
    expect(wrongEval.reason).toBe("extra");
    expect(wrongEval.freshExtraMidis).toEqual([66]);
    const blocked = applySimultaneousGateDecision(
      initialGroupPractice("wait"),
      groups,
      wrongEval,
      "microphone",
      { mode: "wait" },
    );
    expect(blocked.progressed).toBe(false);
    expect(blocked.state.position).toBe(0);
    const rej = recordRejectedGateExtraAttempt(
      blocked.state,
      0,
      wrongFrame,
      wrongEval.freshExtraMidis,
      null,
    );
    expect(rej.state.attempts).toBe(1);
    expect(rej.state.wrongMidis).toEqual([66]);
  });

  it("keeps live Practice progression and offline replayRecordingThroughSongPractice identical on tentative-ghost and genuine-wrong audio", async () => {
    const sr = 48000;
    const ode = pieces.find((s) => s.id === "ode")!;
    const { groups } = buildPracticeTimeline(selectEvents(ode.events, "all"));
    const targetGroups = groups.slice(0, 2);

    // Part A: DSP audio with genuine wrong C3+E4+F#4 (0.1..0.45s) followed by gap, then C3+E4 + soft tentative F#4 (0.8..1.25s)
    const cfg = {
      ...defaultRecognitionConfig(),
      dspMinConfidence: 0.72,
    };
    const wav = new Float32Array(Math.round(sr * 1.45));
    // First segment: loud wrong extra F#4 (amp 0.11 alongside C3 0.13, E4 0.11)
    wav.set(
      synthHarmonic(
        [
          { midi: 48, amp: 0.13 },
          { midi: 64, amp: 0.11 },
          { midi: 66, amp: 0.11 },
        ],
        sr,
        Math.round(0.35 * sr),
      ),
      Math.round(0.1 * sr),
    );
    // Second segment: C3 0.13, E4 0.11, and soft tentative F#4 0.048 (confidence between 0.66 and 0.71 < 0.72)
    wav.set(
      synthHarmonic(
        [
          { midi: 48, amp: 0.13 },
          { midi: 64, amp: 0.11 },
          { midi: 66, amp: 0.048 },
        ],
        sr,
        Math.round(0.45 * sr),
      ),
      Math.round(0.8 * sr),
    );

    const dspReplay = await replayRecordingThroughSongPractice(
      ode,
      "all",
      { samples: wav, sampleRate: sr },
      { engine: "dsp-harmonic-salience", config: cfg, maxGroups: 2 },
    );
    expect(dspReplay.acceptedGroups).toBe(1);
    expect(dspReplay.ghostMidisSeen).toContain(66);
    const dspWrongFrame = dspReplay.trace.find(
      (t) => !t.accepted && t.renderedWrongMidis.includes(66),
    );
    const dspAcceptedWithTentative = dspReplay.trace.find(
      (t) => t.accepted && (t.tentativeExtraMidis ?? []).includes(66),
    );
    expect(dspWrongFrame).toBeDefined();
    expect(dspAcceptedWithTentative).toBeDefined();
    expect(dspAcceptedWithTentative?.renderedWrongMidis).toEqual([]);

    // Part B: Verify live-controller parity on the exact same PitchPlease frame sequence:
    // Segment 1 (0..250ms): genuine wrong extra 66 (0.88) -> must reject and increment attempts once
    // Segment 2 (400..650ms): targets + tentative low-conf 46 (0.41) -> must accept & advance 1 group ONLY
    const mockAnalyzer = async () => {
      const frames: {
        emitTime: number;
        notes: { midi: number; prob: number }[];
      }[] = [];
      for (let t = 50; t <= 220; t += 15) {
        frames.push({
          emitTime: t / 1000,
          notes: [
            { midi: 48, prob: 0.93 },
            { midi: 64, prob: 0.91 },
            { midi: 66, prob: 0.88 },
          ],
        });
      }
      for (let t = 450; t <= 620; t += 15) {
        frames.push({
          emitTime: t / 1000,
          notes: [
            { midi: 48, prob: 0.94 },
            { midi: 64, prob: 0.91 },
            { midi: 46, prob: 0.41 },
          ],
        });
      }
      return frames;
    };

    const ppCfg = {
      ...defaultRecognitionConfig(),
      pitchPleaseMinConfidence: 0.58,
    };
    const toneWav = new Float32Array(Math.round(sr * 0.7));
    toneWav.set(
      synthHarmonic([{ midi: 48, amp: 0.12 }, { midi: 64, amp: 0.12 }], sr, Math.round(0.2 * sr)),
      Math.round(0.05 * sr),
    );
    toneWav.set(
      synthHarmonic([{ midi: 48, amp: 0.12 }, { midi: 64, amp: 0.12 }], sr, Math.round(0.2 * sr)),
      Math.round(0.45 * sr),
    );

    const ppReplay = await replayRecordingThroughSongPractice(
      ode,
      "all",
      { samples: toneWav, sampleRate: sr },
      {
        engine: "pitchplease-piano",
        config: ppCfg,
        analyzePitchPlease: mockAnalyzer,
        maxGroups: 2,
      },
    );

    // Replay the EXACT trace's tracked frames through Practice.tsx's exact live gate + progression bridge
    const liveGate = new SimultaneousChordGate();
    let liveState = initialGroupPractice("wait");
    let liveLastRejectedKey: string | null = null;
    const liveAcceptedDecisions: boolean[] = [];

    for (const tr of ppReplay.trace) {
      const g = targetGroups[liveState.position];
      if (!g) break;
      liveState = {
        ...liveState,
        carryoverHeldMidis: pruneCarryoverHeldMidis(
          liveState.carryoverHeldMidis,
          tr.trackedActive.map((n) => n.midi),
          tr.releases,
        ),
      };
      const tracked = tr.trackedActive.map((n) => ({
        midi: n.midi,
        frequencyHz: midiToFrequency(n.midi, 440),
        cents: 0,
        confidence: n.confidence,
        onsetLikely: false,
        onsetMs: n.onsetMs,
        attackId: n.attackId,
        retained: n.retained,
        energy: n.energy,
      }));
      const ev = liveGate.evaluate(g.midis, tracked, tr.timeMs, {
        minConfidence: ppCfg.pitchPleaseMinConfidence,
        maxOnsetSpreadMs: ppCfg.maxOnsetSpreadMs,
        minHoldFrames: ppCfg.minHoldFrames,
        minHoldMs: g.midis.length === 1 ? ppCfg.singleNoteMinHoldMs : ppCfg.minHoldMs,
        ignoreSustainedTailExtra: ppCfg.ignoreSustainedTailExtra,
        sustainedTailGraceMs: ppCfg.sustainedTailGraceMs,
        allowedSustainedMidis: g.sustainedMidis,
      });
      liveAcceptedDecisions.push(ev.accepted);
      if (ev.reason === "idle") {
        liveLastRejectedKey = null;
      } else if (ev.reason === "extra" && ev.freshExtraMidis.length > 0) {
        const rej = recordRejectedGateExtraAttempt(
          liveState,
          g.index,
          tracked,
          ev.freshExtraMidis,
          liveLastRejectedKey,
        );
        liveLastRejectedKey = rej.nextAttemptKey;
        liveState = rej.state;
      }
      if (ev.accepted) {
        const { state: next, progressed } = applySimultaneousGateDecision(
          liveState,
          targetGroups,
          ev,
          "microphone",
          { mode: "wait" },
        );
        liveState = next;
        if (progressed) {
          liveLastRejectedKey = null;
          liveGate.advanceGroup(
            tr.timeMs,
            ev.acceptedAttackIds,
            ev.acceptedFallbackKeys,
          );
        }
      }
    }

    expect(ppReplay.acceptedGroups).toBe(1);
    expect(ppReplay.attempts).toBe(2); // 1 rejected wrong attempt + 1 accepted attempt
    expect(ppReplay.ghostMidisSeen).toEqual([66]);
    expect(liveState.acceptedGroups.length).toBe(ppReplay.acceptedGroups);
    expect(liveState.attempts).toBe(ppReplay.attempts);
    expect(liveState.completed).toBe(ppReplay.completed);
    expect(liveAcceptedDecisions).toEqual(ppReplay.trace.map((t) => t.accepted));
    const accTrace = ppReplay.trace.find((t) => t.accepted);
    expect(accTrace?.tentativeExtraMidis).toEqual([46]);
    expect(accTrace?.renderedWrongMidis).toEqual([]);
  });
});
