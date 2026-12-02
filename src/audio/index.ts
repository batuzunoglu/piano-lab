import type { NoteEvent } from "../types";
const rootFor = (n: number) =>
  Math.max(21, Math.min(108, 21 + 3 * Math.round((n - 21) / 3)));
export class PianoAudio {
  private context?: AudioContext;
  private cache = new Map<number, Promise<AudioBuffer>>();
  private voices = new Set<AudioBufferSourceNode>();
  private timers: ReturnType<typeof setTimeout>[] = [];
  private token = 0;
  private metro?: ReturnType<typeof setInterval>;
  private timeline?: { start: number; first: number; beat: number };
  get playbackBeat() {
    return this.timeline && this.context
      ? this.timeline.first +
          (this.context.currentTime - this.timeline.start) / this.timeline.beat
      : null;
  }
  private playbackMutedUntil = 0;
  private metronomeMutedUntil = 0;
  get mutedUntil() {
    return Math.max(this.playbackMutedUntil, this.metronomeMutedUntil);
  }
  getBlockReason(now = performance.now()): "playback" | "metronome" | null {
    if (this.playing || now < this.playbackMutedUntil) return "playback";
    if (now < this.metronomeMutedUntil) return "metronome";
    return null;
  }
  playing = false;
  constructor(
    private factory = () => new AudioContext(),
    private fetcher: typeof fetch = (...args) => fetch(...args),
  ) {}
  get ctx() {
    return (this.context ??= this.factory());
  }
  async unlock() {
    if (this.ctx.state === "suspended") await this.ctx.resume();
  }
  private buffer(n: number) {
    if (!this.cache.has(n))
      this.cache.set(
        n,
        this.fetcher(`${import.meta.env.BASE_URL}audio/${n}.mp3`)
          .then((r) => {
            if (!r.ok) throw Error("Piyano örneği yüklenemedi.");
            return r.arrayBuffer();
          })
          .then((b) => this.ctx.decodeAudioData(b))
          .catch((e) => {
            this.cache.delete(n);
            throw e;
          }),
      );
    return this.cache.get(n)!;
  }
  private schedule(n: number, d: number, when: number, buffer: AudioBuffer) {
    const source = this.ctx.createBufferSource(),
      gain = this.ctx.createGain(),
      hold = Math.min(3.3, Math.max(0.1, d));
    source.buffer = buffer;
    source.playbackRate.value = 2 ** ((n - rootFor(n)) / 12);
    gain.gain.setValueAtTime(0.55, when);
    gain.gain.setValueAtTime(0.55, when + hold);
    gain.gain.exponentialRampToValueAtTime(0.001, when + hold + 0.28);
    source.connect(gain);
    gain.connect(this.ctx.destination);
    source.start(when);
    source.stop(when + hold + 0.3);
    this.voices.add(source);
    source.onended = () => {
      this.voices.delete(source);
      source.disconnect?.();
      gain.disconnect?.();
    };
    this.playbackMutedUntil = Math.max(
      this.playbackMutedUntil,
      performance.now() +
        Math.max(0, when - this.ctx.currentTime) * 1000 +
        (hold + 0.4) * 1000,
    );
  }
  async tone(n: number, d = 0.35) {
    const token = this.token;
    await this.unlock();
    const buffer = await this.buffer(rootFor(n));
    if (token === this.token) this.schedule(n, d, this.ctx.currentTime, buffer);
  }
  async play(
    events: NoteEvent[],
    bpm: number,
    onNote?: (n: number | null) => void,
    leadInBeats = 0,
  ) {
    this.stop();
    if (!events.length) return;
    this.playing = true;
    const token = this.token;
    try {
      await this.unlock();
      const buffers = await Promise.all(
        events.map((e) => this.buffer(rootFor(e.n))),
      );
      if (token !== this.token) return;
      const beat = 60 / bpm,
        t0 = events[0].t,
        now = this.ctx.currentTime + 0.06 + leadInBeats * beat;
      this.timeline = { start: now, first: t0, beat };
      events.forEach((e, i) => {
        const delay = Math.max(0, e.t - t0) * beat;
        this.schedule(e.n, e.d * beat * 0.88, now + delay, buffers[i]);
        this.timers.push(
          setTimeout(
            () => {
              if (token === this.token) onNote?.(e.n);
            },
            (delay + 0.06 + leadInBeats * beat) * 1000,
          ),
        );
      });
      const end = Math.max(...events.map((e) => e.t + e.d));
      this.timers.push(
        setTimeout(
          () => {
            if (token === this.token) {
              this.stop();
              onNote?.(null);
            }
          },
          ((end - t0 + leadInBeats) * beat + 0.4) * 1000,
        ),
      );
    } catch (e) {
      if (token === this.token) this.stop();
      throw e;
    }
  }
  stop() {
    this.token++;
    this.timeline = undefined;
    this.timers.forEach(clearTimeout);
    this.timers = [];
    for (const v of this.voices) {
      try {
        v.stop();
      } catch {
        /* already ended */
      }
    }
    this.voices.clear();
    this.playing = false;
    this.playbackMutedUntil = performance.now() + 300;
  }
  setMetronome(bpm: number | null) {
    if (this.metro) clearInterval(this.metro);
    this.metro = undefined;
    if (bpm === null) {
      this.metronomeMutedUntil = 0;
      return;
    }
    const tick = () => {
      const a = this.ctx,
        o = a.createOscillator(),
        g = a.createGain(),
        t = a.currentTime;
      o.frequency.value = 1200;
      g.gain.setValueAtTime(0.07, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.035);
      o.connect(g);
      g.connect(a.destination);
      o.start(t);
      o.stop(t + 0.04);
      o.onended = () => {
        o.disconnect();
        g.disconnect();
      };
      this.metronomeMutedUntil = Math.max(
        this.metronomeMutedUntil,
        performance.now() + 150,
      );
    };
    void this.unlock().then(() => {
      if (this.metro) tick();
    });
    this.metro = setInterval(tick, 60000 / bpm);
  }
  dispose() {
    this.stop();
    this.setMetronome(null);
    void this.context?.close();
  }
}
