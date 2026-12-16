import type { NoteEvent } from "../types";

const rootFor = (n: number) =>
  Math.max(21, Math.min(108, 21 + 3 * Math.round((n - 21) / 3)));

interface LiveVoice {
  id: number;
  note: number;
  peakGain: number;
  released: boolean;
  damped: boolean;
  cancelled?: boolean;
  source?: AudioBufferSourceNode;
  gain?: GainNode;
}

export class PianoAudio {
  private context?: AudioContext;
  private cache = new Map<number, Promise<AudioBuffer>>();
  private voices = new Set<AudioBufferSourceNode>();
  private liveVoices = new Map<number, LiveVoice[]>();
  private heldKeys = new Set<number>();
  private sustainedNotes = new Set<number>();
  private sustainPedal = false;
  private liveToken = 0;
  private nextVoiceId = 1;
  private timers: ReturnType<typeof setTimeout>[] = [];
  private token = 0;
  private metro?: ReturnType<typeof setInterval>;
  private metroClock: {
    bpm: number;
    startWallMs: number;
    beatIndex: number;
    beatsPerMeasure: number;
  } | null = null;
  getMetronomeClock() {
    return this.metroClock ? { ...this.metroClock } : null;
  }
  private timeline?: {
    start: number;
    first: number;
    beat: number;
    initialCtxTime: number;
    wallStartMs: number;
  };
  get playbackBeat() {
    if (!this.timeline || !this.context) return null;
    if (this.context.currentTime > this.timeline.initialCtxTime) {
      return (
        this.timeline.first +
        (this.context.currentTime - this.timeline.start) / this.timeline.beat
      );
    }
    return (
      this.timeline.first +
      (performance.now() - this.timeline.wallStartMs) /
        1000 /
        this.timeline.beat
    );
  }
  private playbackMutedUntil = 0;
  private metronomeMutedUntil = 0;
  private metronomeMuteMs = 55;
  setMetronomeMuteMs(ms: number) {
    if (!Number.isFinite(ms)) return;
    this.metronomeMuteMs = Math.max(0, Math.min(250, Math.round(ms)));
    if (this.metronomeMuteMs === 0) {
      this.metronomeMutedUntil = 0;
    }
  }
  getMetronomeMuteMs() {
    return this.metronomeMuteMs;
  }
  get mutedUntil() {
    return Math.max(this.playbackMutedUntil, this.metronomeMutedUntil);
  }
  getPlaybackResumeInMs(now = performance.now()): number {
    if (
      this.playing ||
      this.liveVoices.size > 0 ||
      this.heldKeys.size > 0
    ) {
      return Math.max(1, Math.ceil(this.playbackMutedUntil - now));
    }
    return Math.max(0, Math.ceil(this.playbackMutedUntil - now));
  }
  get sustain() {
    return this.sustainPedal;
  }
  getBlockReason(now = performance.now()): "playback" | "metronome" | null {
    if (
      this.playing ||
      this.liveVoices.size > 0 ||
      this.heldKeys.size > 0 ||
      now < this.playbackMutedUntil
    ) {
      return "playback";
    }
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

  private removeLiveVoice(voice: LiveVoice) {
    const list = this.liveVoices.get(voice.note);
    if (!list) return;
    const next = list.filter((v) => v.id !== voice.id);
    if (next.length) this.liveVoices.set(voice.note, next);
    else this.liveVoices.delete(voice.note);
  }

  private dampVoice(voice: LiveVoice, dampSeconds: number) {
    if (voice.damped) return;
    const { source, gain } = voice;
    if (!source || !gain || !this.context) return;
    voice.damped = true;
    voice.released = true;
    const t = this.context.currentTime;
    const current =
      typeof gain.gain.value === "number" &&
      Number.isFinite(gain.gain.value) &&
      gain.gain.value > 0.002
        ? gain.gain.value
        : voice.peakGain;
    try {
      gain.gain.cancelScheduledValues?.(t);
      gain.gain.setValueAtTime(Math.max(0.002, current), t);
      gain.gain.exponentialRampToValueAtTime(0.0008, t + dampSeconds);
      source.stop(t + dampSeconds + 0.03);
    } catch {
      /* source may have already stopped */
    }
    this.playbackMutedUntil = Math.max(
      this.playbackMutedUntil,
      performance.now() + (dampSeconds + 0.35) * 1000,
    );
  }

  private dampDurationFor(n: number) {
    if (n < 48) return 0.24;
    if (n < 72) return 0.16;
    return 0.11;
  }

  async noteOn(n: number, velocity = 0.85) {
    const vel = Math.max(0.05, Math.min(1, velocity));
    const peakGain = Number((0.1 + 0.65 * vel ** 1.35).toFixed(4));
    const token = this.liveToken;

    this.heldKeys.add(n);
    this.sustainedNotes.delete(n);

    // Smoothly damp any started previous voice on the same key, and cancel any pending decode
    const prev = this.liveVoices.get(n);
    if (prev?.length) {
      for (const v of [...prev]) {
        if (v.source) {
          this.dampVoice(v, 0.045);
        } else {
          v.cancelled = true;
          v.released = true;
          this.removeLiveVoice(v);
        }
      }
    }

    const voice: LiveVoice = {
      id: this.nextVoiceId++,
      note: n,
      peakGain,
      released: false,
      damped: false,
    };
    const existing = this.liveVoices.get(n) ?? [];
    existing.push(voice);
    this.liveVoices.set(n, existing);

    try {
      await this.unlock();
      const buffer = await this.buffer(rootFor(n));
      if (token !== this.liveToken || voice.cancelled) {
        this.removeLiveVoice(voice);
        return;
      }

      const source = this.ctx.createBufferSource();
      const gain = this.ctx.createGain();
      const now = this.ctx.currentTime;
      source.buffer = buffer;
      source.playbackRate.value = 2 ** ((n - rootFor(n)) / 12);
      gain.gain.setValueAtTime(peakGain, now);
      source.connect(gain);
      gain.connect(this.ctx.destination);

      voice.source = source;
      voice.gain = gain;
      source.onended = () => {
        this.removeLiveVoice(voice);
        source.disconnect?.();
        gain.disconnect?.();
      };

      source.start(now);
      const bufferSec =
        typeof buffer.duration === "number" && buffer.duration > 0
          ? buffer.duration / source.playbackRate.value
          : 4;
      this.playbackMutedUntil = Math.max(
        this.playbackMutedUntil,
        performance.now() + Math.min(5000, bufferSec * 1000 + 250),
      );

      // If key was released (and not sustained) before async sample decoding finished, damp right away
      if (voice.released) {
        this.dampVoice(voice, Math.min(0.12, this.dampDurationFor(n)));
      }
    } catch (e) {
      this.removeLiveVoice(voice);
      throw e;
    }
  }

  noteOff(n: number) {
    this.heldKeys.delete(n);
    if (this.sustainPedal) {
      this.sustainedNotes.add(n);
      return;
    }
    const list = this.liveVoices.get(n);
    if (!list?.length) return;
    const damp = this.dampDurationFor(n);
    for (const v of list) {
      v.released = true;
      if (v.source) {
        this.dampVoice(v, damp);
      }
    }
  }

  setSustain(active: boolean) {
    this.sustainPedal = active;
    if (!active && this.sustainedNotes.size > 0) {
      for (const n of Array.from(this.sustainedNotes)) {
        if (this.heldKeys.has(n)) continue;
        const list = this.liveVoices.get(n);
        if (list?.length) {
          const damp = this.dampDurationFor(n);
          for (const v of list) {
            v.released = true;
            if (v.source) this.dampVoice(v, damp);
          }
        }
      }
      this.sustainedNotes.clear();
    }
  }

  releaseAll() {
    this.liveToken++;
    this.heldKeys.clear();
    this.sustainedNotes.clear();
    this.sustainPedal = false;
    for (const list of this.liveVoices.values()) {
      for (const v of list) {
        v.released = true;
        if (v.source) this.dampVoice(v, 0.06);
      }
    }
    this.liveVoices.clear();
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
    onNote?: (n: number | null, eventIndex?: number, beat?: number) => void,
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
        t0 = Math.min(...events.map((e) => e.t)),
        initialCtxTime = this.ctx.currentTime,
        offsetSec = 0.06 + leadInBeats * beat,
        now = initialCtxTime + offsetSec;
      this.timeline = {
        start: now,
        first: t0,
        beat,
        initialCtxTime,
        wallStartMs: performance.now() + offsetSec * 1000,
      };
      events.forEach((e, i) => {
        const delay = Math.max(0, e.t - t0) * beat;
        this.schedule(e.n, e.d * beat * 0.88, now + delay, buffers[i]);
        this.timers.push(
          setTimeout(
            () => {
              if (token === this.token) onNote?.(e.n, i, e.t);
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
    const hadAudibleOutput =
      this.playing ||
      this.voices.size > 0 ||
      this.liveVoices.size > 0 ||
      this.heldKeys.size > 0;
    this.token++;
    this.releaseAll();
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
    // Cancel any future mute reservation left by long scheduled demos; retain only a brief tail guard
    // when audible output was actually interrupted, and zero blocking on silent resets.
    this.playbackMutedUntil = hadAudibleOutput ? performance.now() + 180 : 0;
  }
  setMetronome(
    bpm: number | null,
    options?: {
      beatsPerMeasure?: number;
      onBeat?: (
        beatIndex: number,
        beatWallMs: number,
        isDownbeat: boolean,
      ) => void;
    },
  ) {
    if (this.metro) clearInterval(this.metro);
    this.metro = undefined;
    this.metroClock = null;
    if (bpm === null) {
      this.metronomeMutedUntil = 0;
      return;
    }
    const beatsPerMeasure = Math.max(1, options?.beatsPerMeasure ?? 4);
    const intervalMs = 60000 / bpm;
    this.metroClock = {
      bpm,
      startWallMs: performance.now(),
      beatIndex: 0,
      beatsPerMeasure,
    };
    const tick = () => {
      if (!this.metroClock) return;
      const idx = this.metroClock.beatIndex;
      const isDownbeat = idx % beatsPerMeasure === 0;
      const beatWallMs = this.metroClock.startWallMs + idx * intervalMs;
      this.metroClock.beatIndex = idx + 1;
      const a = this.ctx,
        o = a.createOscillator(),
        g = a.createGain(),
        t = a.currentTime;
      o.frequency.value = isDownbeat ? 1320 : 1000;
      g.gain.setValueAtTime(isDownbeat ? 0.085 : 0.06, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.035);
      o.connect(g);
      g.connect(a.destination);
      o.start(t);
      o.stop(t + 0.04);
      o.onended = () => {
        o.disconnect();
        g.disconnect();
      };
      if (this.metronomeMuteMs > 0) {
        this.metronomeMutedUntil = Math.max(
          this.metronomeMutedUntil,
          performance.now() + this.metronomeMuteMs,
        );
      }
      options?.onBeat?.(idx, beatWallMs, isDownbeat);
    };
    void this.unlock()
      .then(() => {
        if (this.metro && this.metroClock) {
          this.metroClock.startWallMs = performance.now();
          this.metroClock.beatIndex = 0;
          tick();
        }
      })
      .catch(() => {});
    this.metro = setInterval(tick, intervalMs);
  }
  dispose() {
    this.stop();
    this.setMetronome(null);
    if (this.context && this.context.state !== "closed") {
      void this.context.close().catch(() => {});
    }
  }
}
