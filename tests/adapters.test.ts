import { it, expect, vi } from "vitest";
import { pitch } from "../src/input/pitch";
import { MidiInput } from "../src/input/midi";
import { MicrophoneInput, AttackGate } from "../src/input/microphone";
import { PianoAudio } from "../src/audio";
it("estimates synthetic pitch and rejects silence", () => {
  expect(pitch(new Float32Array(8192), 48000)).toBeNull();
  for (const f of [110, 220, 440, 880]) {
    const a = Float32Array.from(
      { length: 8192 },
      (_, i) => 0.2 * Math.sin((2 * Math.PI * f * i) / 48000),
    );
    expect(Math.abs(pitch(a, 48000)!.f - f)).toBeLessThan(2);
  }
});
it("MIDI adapter handles note on/off, zero velocity, repeated attacks and disconnect", () => {
  const notes: number[] = [];
  const held: number[][] = [];
  const midi = new MidiInput(
    (n) => notes.push(n),
    (s) => held.push([...s]),
    () => {},
  );
  midi.message([144, 60, 100]);
  midi.message([144, 60, 100]);
  midi.message([144, 60, 0]);
  midi.message([144, 60, 100]);
  midi.message([128, 60, 0]);
  expect(notes).toEqual([60, 60]);
  expect(held.at(-1)).toEqual([]);
  midi.clear();
  expect(midi.held.size).toBe(0);
});
it("attack gate releases sustained/repeated notes", () => {
  const g = new AttackGate();
  expect(g.feed(60, 0.1, 0)).toBe(false);
  expect(g.feed(60, 0.1, 70)).toBe(true);
  expect(g.feed(60, 0.1, 300)).toBe(false);
  g.feed(null, 0, 370);
  g.feed(null, 0, 440);
  g.feed(null, 0, 510);
  expect(g.feed(60, 0.1, 600)).toBe(false);
  expect(g.feed(60, 0.1, 670)).toBe(true);
});
it("permission failure produces a recoverable error", async () => {
  const m = new MicrophoneInput(
    () => {},
    () => {},
    () => false,
  );
  await expect(
    m.start({
      getUserMedia: async () => {
        throw new DOMException("Denied", "NotAllowedError");
      },
    } as Pick<MediaDevices, "getUserMedia">),
  ).rejects.toThrow("Mikrofon");
  m.stop();
});
it("cancels a microphone request that resolves after stop", async () => {
  const stop = vi.fn();
  let resolve!: (s: MediaStream) => void;
  const m = new MicrophoneInput(
    () => {},
    () => {},
    () => false,
  );
  const pending = m.start({
    getUserMedia: () => new Promise<MediaStream>((r) => (resolve = r)),
  } as Pick<MediaDevices, "getUserMedia">);
  m.stop();
  resolve({ getTracks: () => [{ stop }] } as unknown as MediaStream);
  await pending;
  expect(stop).toHaveBeenCalledOnce();
  expect(m.running).toBe(false);
});
it("schedules local sample playback on the audio clock and cancels voices", async () => {
  const start = vi.fn(),
    stop = vi.fn(),
    rate = { value: 0 };
  const context = {
    state: "running",
    currentTime: 10,
    destination: {},
    decodeAudioData: vi.fn(async () => ({})),
    createBufferSource: () => ({
      buffer: null,
      playbackRate: rate,
      connect: vi.fn(),
      start,
      stop,
      onended: null,
    }),
    createGain: () => ({
      connect: vi.fn(),
      gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
    }),
  } as unknown as AudioContext;
  const engine = new PianoAudio(
    () => context,
    async () =>
      ({ ok: true, arrayBuffer: async () => new ArrayBuffer(1) }) as Response,
  );
  await engine.play(
    [
      { n: 60, t: 0, d: 1, hand: "R", f: 1 },
      { n: 64, t: 1, d: 0.5, hand: "R", f: 3 },
    ],
    60,
  );
  expect(start.mock.calls.map((x) => x[0])).toEqual([10.06, 11.06]);
  engine.stop();
  expect(stop.mock.calls.length).toBeGreaterThanOrEqual(4);
});
it("does not schedule notes after stop while samples are loading", async () => {
  let resolve!: (r: Response) => void;
  const start = vi.fn();
  const context = {
    state: "running",
    currentTime: 0,
    decodeAudioData: async () => ({}),
    createBufferSource: () => ({ start }),
  } as unknown as AudioContext;
  const engine = new PianoAudio(
    () => context,
    () => new Promise<Response>((r) => (resolve = r)),
  );
  const pending = engine.play([{ n: 60, t: 0, d: 1, hand: "R", f: 1 }], 80);
  await Promise.resolve();
  engine.stop();
  resolve({
    ok: true,
    arrayBuffer: async () => new ArrayBuffer(1),
  } as Response);
  await pending;
  expect(start).not.toHaveBeenCalled();
  expect(engine.playing).toBe(false);
});
it("cancels superseded same-note voices during pending decode and preserves early-release damping", async () => {
  const startedGains: number[] = [];
  const start = vi.fn();
  const stop = vi.fn();
  const ramp = vi.fn();
  let resolveFetch!: (r: Response) => void;

  const context = {
    state: "running",
    currentTime: 2,
    destination: {},
    decodeAudioData: vi.fn(async () => ({ duration: 2 })),
    createBufferSource: () => ({
      buffer: null,
      playbackRate: { value: 1 },
      connect: vi.fn(),
      disconnect: vi.fn(),
      start,
      stop,
      onended: null,
    }),
    createGain: () => {
      const gainObj = {
        value: 0,
        setValueAtTime: vi.fn((v: number) => {
          gainObj.value = v;
          if (startedGains.length === start.mock.calls.length) {
            startedGains.push(v);
          }
        }),
        exponentialRampToValueAtTime: ramp,
        cancelScheduledValues: vi.fn(),
      };
      return {
        connect: vi.fn(),
        disconnect: vi.fn(),
        gain: gainObj,
      };
    },
  } as unknown as AudioContext;

  const engine = new PianoAudio(
    () => context,
    () => new Promise<Response>((r) => (resolveFetch = r)),
  );

  // Retrigger the same note (MIDI 60) twice while sample fetch/decode is pending
  const first = engine.noteOn(60, 0.5);
  const second = engine.noteOn(60, 0.9);
  await Promise.resolve();
  resolveFetch({
    ok: true,
    arrayBuffer: async () => new ArrayBuffer(8),
  } as Response);
  await Promise.all([first, second]);

  // Only the second voice should start; the superseded pending voice must stay cancelled
  expect(start).toHaveBeenCalledTimes(1);
  expect(stop).not.toHaveBeenCalled();
  engine.noteOff(60);
  expect(stop).toHaveBeenCalledTimes(1);
  expect(ramp).toHaveBeenCalledTimes(1);

  // Early noteOff before pending decode on a single note must still damp immediately once decoded
  let resolveEarly!: (r: Response) => void;
  const engine2 = new PianoAudio(
    () => context,
    () => new Promise<Response>((r) => (resolveEarly = r)),
  );
  const pEarly = engine2.noteOn(64, 0.8);
  engine2.noteOff(64);
  await Promise.resolve();
  resolveEarly({
    ok: true,
    arrayBuffer: async () => new ArrayBuffer(8),
  } as Response);
  await pEarly;
  expect(start).toHaveBeenCalledTimes(2);
  expect(stop).toHaveBeenCalledTimes(2);
  expect(ramp).toHaveBeenCalledTimes(2);
});

it("MIDI adapter fires onHeld before onNote including the newly pressed note and forwards timestamp", () => {
  const heldSnapshotsDuringOnNote: number[][] = [];
  const timestamps: Array<number | undefined> = [];
  let latestHeld = new Set<number>();

  const midi = new MidiInput(
    (_n, _vel, ts) => {
      heldSnapshotsDuringOnNote.push([...latestHeld].sort((a, b) => a - b));
      timestamps.push(ts);
    },
    (s) => {
      latestHeld = s;
    },
    () => {},
  );

  midi.message([144, 60, 90], 100);
  midi.message([144, 64, 90], 105);
  midi.message([144, 67, 90], 110);

  expect(heldSnapshotsDuringOnNote).toEqual([
    [60],
    [60, 64],
    [60, 64, 67],
  ]);
  expect(timestamps).toEqual([100, 105, 110]);
});

it("PianoAudio.play passes chronological (note, index, beat) for repeated notes and tracks shared metronome clock", async () => {
  vi.useFakeTimers();
  try {
    const start = vi.fn(),
      oscStart = vi.fn();
    const context = {
      state: "running",
      currentTime: 5,
      destination: {},
      decodeAudioData: vi.fn(async () => ({})),
      createBufferSource: () => ({
        buffer: null,
        playbackRate: { value: 1 },
        connect: vi.fn(),
        start,
        stop: vi.fn(),
        onended: null,
      }),
      createOscillator: () => ({
        frequency: { value: 0 },
        connect: vi.fn(),
        start: oscStart,
        stop: vi.fn(),
        onended: null,
      }),
      createGain: () => ({
        connect: vi.fn(),
        gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
      }),
    } as unknown as AudioContext;

    const engine = new PianoAudio(
      () => context,
      async () =>
        ({ ok: true, arrayBuffer: async () => new ArrayBuffer(1) }) as Response,
    );

    const beatsSeen: number[] = [];
    engine.setMetronome(120, { beatsPerMeasure: 4 });
    expect(engine.getMetronomeClock()?.bpm).toBe(120);
    engine.setMetronome(null);
    expect(engine.getMetronomeClock()).toBeNull();

    const playPromise = engine.play(
      [
        { n: 60, t: 0, d: 1, hand: "R", f: 1 },
        { n: 60, t: 1, d: 1, hand: "R", f: 1 },
        { n: 64, t: 1, d: 1, hand: "R", f: 3 },
      ],
      120,
      (n, _idx, beat) => {
        if (n !== null && typeof beat === "number") beatsSeen.push(beat);
      },
      0,
    );
    await vi.runAllTimersAsync();
    await playPromise;

    expect(beatsSeen).toEqual([0, 1, 1]);
  } finally {
    vi.useRealTimers();
  }
});
