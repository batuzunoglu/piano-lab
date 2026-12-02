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
