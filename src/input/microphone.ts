import {
  CLIPPING_PEAK,
  classifyInputQuality,
  defaultCalibration,
  measureAmbientNoise,
  type AmbientMeasurement,
  type InputQuality,
  type MicCalibration,
} from "./calibration";
import {
  estimatePitch,
  frequencyToMidi,
  type PitchAlgorithm,
} from "./pitch";
import {
  detectPolyphonicFrame,
  PolyphonicNoteTracker,
} from "./polyphonicDsp";
import type { DetectedPitch } from "./polyphony";

export type BlockReason = "playback" | "metronome" | null;
export type MicDetectionMode = "monophonic" | "experimental-polyphonic";

export interface AttackMeta {
  confidence?: number;
  flux?: number;
  thresholdRms?: number;
}

export interface AttackGateResult {
  trigger: boolean;
  releasedNote: number | null;
  activeNote: number | null;
}

export interface MicFrameStatus {
  rms: number;
  peak: number;
  clipping: boolean;
  inputQuality: InputQuality;
  detectedMidi: number | null;
  frequencyHz: number | null;
  cents: number | null;
  confidence: number;
  uncertain: boolean;
  blockedReason: BlockReason;
}

export interface PolyphonicMicStatus {
  rms: number;
  peak: number;
  clipping: boolean;
  inputQuality: InputQuality;
  detectedNotes: DetectedPitch[];
  onsets: DetectedPitch[];
  uncertain: boolean;
  blockedReason: BlockReason;
}

export interface AmbientCalibrationResult extends AmbientMeasurement {
  calibration: MicCalibration;
}

export interface MicrophoneOptions {
  calibration?: MicCalibration;
  algorithm?: PitchAlgorithm;
  mode?: MicDetectionMode;
  onFrame?: (frame: MicFrameStatus) => void;
  onPolyphonicFrame?: (frame: PolyphonicMicStatus) => void;
  onRelease?: (midi: number) => void;
}

export class AttackGate {
  private last: number | null = null;
  private stable: number | null = null;
  private frames = 0;
  private releases = 0;
  private peak = 0;
  private attackPeak = 0;
  private minRmsSinceNote = 0;
  private gate = 0;

  reset(): void {
    this.last = null;
    this.stable = null;
    this.frames = 0;
    this.releases = 0;
    this.peak = 0;
    this.attackPeak = 0;
    this.minRmsSinceNote = 0;
    this.gate = 0;
  }

  feed(
    n: number | null,
    rms: number,
    time: number,
    meta?: AttackMeta,
  ): boolean {
    return this.feedDetailed(n, rms, time, meta).trigger;
  }

  feedDetailed(
    n: number | null,
    rms: number,
    time: number,
    meta: AttackMeta = {},
  ): AttackGateResult {
    const releaseFloor =
      meta.thresholdRms !== undefined ? meta.thresholdRms * 0.65 : 0;
    const weakConfidence =
      meta.confidence !== undefined && meta.confidence < 0.45;
    const shouldRelease = n === null || rms < releaseFloor || weakConfidence;

    if (shouldRelease) {
      let releasedNote: number | null = null;
      if (++this.releases >= 3) {
        releasedNote = this.last;
        this.last = null;
        this.stable = null;
        this.frames = 0;
        this.peak = 0;
        this.attackPeak = 0;
        this.minRmsSinceNote = 0;
      }
      return { trigger: false, releasedNote, activeNote: this.last };
    }

    this.releases = 0;
    this.frames = this.stable === n ? this.frames + 1 : 1;
    this.stable = n;

    const elapsed = time - this.gate;
    if (this.last === n) {
      if (elapsed < 180) {
        this.attackPeak = Math.max(this.attackPeak, rms);
        this.minRmsSinceNote = this.attackPeak;
      } else {
        this.minRmsSinceNote =
          this.minRmsSinceNote > 0 ? Math.min(this.minRmsSinceNote, rms) : rms;
      }
    }

    const reAttackEnvelope =
      this.last === n &&
      elapsed > 200 &&
      this.minRmsSinceNote > 0 &&
      ((this.minRmsSinceNote < this.attackPeak * 0.78 &&
        rms > this.minRmsSinceNote * 1.45) ||
        (rms > this.peak * 1.65 && (meta.flux ?? 0) >= 0.35));

    this.peak = this.peak ? this.peak * 0.82 + rms * 0.18 : rms;

    if (this.frames >= 2 && (this.last !== n || reAttackEnvelope)) {
      const previous = this.last !== null && this.last !== n ? this.last : null;
      this.last = n;
      this.gate = time;
      this.attackPeak = rms;
      this.minRmsSinceNote = rms;
      return {
        trigger: true,
        releasedNote: previous,
        activeNote: this.last,
      };
    }

    return { trigger: false, releasedNote: null, activeNote: this.last };
  }
}

export class MicrophoneInput {
  private stream?: MediaStream;
  private context?: AudioContext;
  private source?: MediaStreamAudioSourceNode;
  private analyser?: AnalyserNode;
  private raf = 0;
  private generation = 0;
  private gate = new AttackGate();
  private polyTracker = new PolyphonicNoteTracker();
  private mode: MicDetectionMode;
  private prevSpectrum?: Float32Array;
  private clipUntil = 0;
  private calibration: MicCalibration;
  private ambientCollector?: (rms: number) => void;
  running = false;

  constructor(
    private onNote: (n: number) => void,
    private onLevel: (rms: number, n: number | null) => void,
    private blocked: () => boolean | BlockReason,
    private options: MicrophoneOptions = {},
  ) {
    this.calibration = options.calibration
      ? { ...options.calibration }
      : defaultCalibration();
    this.mode = options.mode ?? "monophonic";
  }

  getMode(): MicDetectionMode {
    return this.mode;
  }

  setMode(mode: MicDetectionMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    this.gate.reset();
    this.polyTracker.reset();
    this.prevSpectrum = undefined;
  }

  getCalibration(): MicCalibration {
    return { ...this.calibration };
  }

  setCalibration(calibration: MicCalibration): void {
    this.calibration = { ...calibration };
  }

  async restartWithDevice(
    deviceId: string | null,
    devices?: Pick<MediaDevices, "getUserMedia">,
  ): Promise<void> {
    this.calibration = { ...this.calibration, deviceId };
    if (!this.running) return;
    this.stop();
    await this.start(devices);
  }

  async calibrateAmbient(
    durationMs = 1500,
    devices?: Pick<MediaDevices, "getUserMedia">,
  ): Promise<AmbientCalibrationResult> {
    const wasRunning = this.running;
    if (!wasRunning) {
      await this.start(devices);
    }

    const samples: number[] = [];
    this.ambientCollector = (rms: number) => {
      samples.push(rms);
    };

    try {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, Math.max(250, durationMs));
      });
    } finally {
      this.ambientCollector = undefined;
      if (!wasRunning) {
        this.stop();
      }
    }

    const measured = measureAmbientNoise(samples);
    this.calibration = {
      ...this.calibration,
      noiseFloorRms: measured.noiseFloorRms,
      thresholdRms: measured.thresholdRms,
      calibratedAt: new Date().toISOString(),
    };

    return { ...measured, calibration: this.getCalibration() };
  }

  async start(
    devices:
      | Pick<MediaDevices, "getUserMedia">
      | undefined = navigator.mediaDevices,
  ) {
    const generation = ++this.generation;
    if (!devices?.getUserMedia)
      throw Error("Mikrofon için localhost veya HTTPS kullanın.");
    try {
      const audioConstraints: MediaTrackConstraints = {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      };
      if (this.calibration.deviceId) {
        audioConstraints.deviceId = { ideal: this.calibration.deviceId };
      }

      const stream = await devices.getUserMedia({
        audio: audioConstraints,
        video: false,
      });
      if (generation !== this.generation) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      this.stream = stream;
      this.context = new AudioContext();
      await this.context.resume();
      if (generation !== this.generation) {
        stream.getTracks().forEach((t) => t.stop());
        void this.context?.close();
        this.stream = undefined;
        this.context = undefined;
        return;
      }
      this.analyser = this.context.createAnalyser();
      this.analyser.fftSize = 4096;
      this.source = this.context.createMediaStreamSource(stream);
      this.source.connect(this.analyser);
      this.running = true;
      this.gate = new AttackGate();
      this.polyTracker.reset();
      this.prevSpectrum = undefined;
      this.clipUntil = 0;

      const data = new Float32Array(this.analyser.fftSize);
      let last = 0;
      const listen = (now: number) => {
        if (!this.running || !this.analyser || !this.context) return;
        this.raf = scheduleFrame(listen);
        if (now - last < 30) return;
        last = now;
        this.analyser.getFloatTimeDomainData(data);

        let sq = 0;
        let peak = 0;
        for (let i = 0; i < data.length; i++) {
          const x = data[i];
          sq += x * x;
          const ax = Math.abs(x);
          if (ax > peak) peak = ax;
        }
        const rms = Math.sqrt(sq / (data.length || 1));

        if (peak >= CLIPPING_PEAK) this.clipUntil = now + 600;
        const clipping = peak >= CLIPPING_PEAK || now < this.clipUntil;

        // Ambient calibration collects RMS only and never triggers exercise notes.
        if (this.ambientCollector) {
          this.ambientCollector(rms);
          this.gate.reset();
          this.polyTracker.reset();
          this.prevSpectrum = undefined;
          this.onLevel(rms, null);
          const quality = classifyInputQuality(rms, peak, this.calibration, false);
          this.options.onFrame?.({
            rms,
            peak,
            clipping,
            inputQuality: quality,
            detectedMidi: null,
            frequencyHz: null,
            cents: null,
            confidence: 0,
            uncertain: false,
            blockedReason: null,
          });
          this.options.onPolyphonicFrame?.({
            rms,
            peak,
            clipping,
            inputQuality: quality,
            detectedNotes: [],
            onsets: [],
            uncertain: false,
            blockedReason: null,
          });
          return;
        }

        const blockRaw = this.blocked();
        const blockedReason: BlockReason =
          blockRaw === true ? "playback" : blockRaw === false ? null : blockRaw;

        if (blockedReason !== null) {
          this.gate.reset();
          this.polyTracker.reset();
          this.prevSpectrum = undefined;
          this.onLevel(rms, null);
          this.options.onFrame?.({
            rms,
            peak,
            clipping,
            inputQuality: "blocked",
            detectedMidi: null,
            frequencyHz: null,
            cents: null,
            confidence: 0,
            uncertain: false,
            blockedReason,
          });
          this.options.onPolyphonicFrame?.({
            rms,
            peak,
            clipping,
            inputQuality: "blocked",
            detectedNotes: [],
            onsets: [],
            uncertain: false,
            blockedReason,
          });
          return;
        }

        if (this.mode === "experimental-polyphonic") {
          const polyRes = detectPolyphonicFrame(data, this.context.sampleRate, {
            a4Hz: this.calibration.a4Hz,
            minRms: this.calibration.thresholdRms,
          });
          const tracked = this.polyTracker.feed(
            polyRes.notes,
            rms,
            now,
            this.calibration.thresholdRms,
          );
          const inputQuality = classifyInputQuality(
            rms,
            peak,
            this.calibration,
            false,
          );
          const primary = tracked.active[0] ?? null;
          this.onLevel(rms, primary ? primary.midi : null);
          this.options.onFrame?.({
            rms,
            peak,
            clipping,
            inputQuality,
            detectedMidi: primary ? primary.midi : null,
            frequencyHz: primary ? primary.frequencyHz : null,
            cents: primary ? primary.cents : null,
            confidence: primary ? primary.confidence : 0,
            uncertain: polyRes.uncertain,
            blockedReason: null,
          });
          this.options.onPolyphonicFrame?.({
            rms,
            peak,
            clipping,
            inputQuality,
            detectedNotes: tracked.active,
            onsets: tracked.onsets,
            uncertain: polyRes.uncertain,
            blockedReason: null,
          });
          return;
        }

        let nextSpectrum: Float32Array | undefined;
        const p = estimatePitch(data, this.context.sampleRate, {
          algorithm: this.options.algorithm ?? "yin-harmonic",
          minRms: this.calibration.thresholdRms,
          prevSpectrum: this.prevSpectrum,
          onSpectrum: (spec) => {
            nextSpectrum = spec;
          },
        });
        if (nextSpectrum) this.prevSpectrum = nextSpectrum;

        const match = p ? frequencyToMidi(p.f, this.calibration.a4Hz) : null;
        const valid =
          p &&
          match &&
          match.midi >= 21 &&
          match.midi <= 108 &&
          Math.abs(match.cents) <= 45
            ? match.midi
            : null;

        const inputQuality = classifyInputQuality(
          rms,
          peak,
          this.calibration,
          false,
        );
        const uncertain =
          rms >= this.calibration.thresholdRms &&
          (valid === null || (p?.confidence ?? 0) < 0.72);

        this.onLevel(rms, valid);
        this.options.onFrame?.({
          rms,
          peak,
          clipping,
          inputQuality,
          detectedMidi: valid,
          frequencyHz: p ? p.f : null,
          cents: valid !== null && match ? match.cents : null,
          confidence: p ? p.confidence : 0,
          uncertain,
          blockedReason: null,
        });

        const gateRes = this.gate.feedDetailed(valid, rms, now, {
          confidence: p?.confidence,
          flux: p?.spectralFlux,
          thresholdRms: this.calibration.thresholdRms,
        });
        if (gateRes.releasedNote !== null) {
          this.options.onRelease?.(gateRes.releasedNote);
        }
        if (gateRes.trigger && valid !== null) {
          this.onNote(valid);
        }
      };
      this.raf = scheduleFrame(listen);
    } catch (e) {
      this.stop();
      throw Error(
        e instanceof DOMException && e.name === "NotAllowedError"
          ? "Mikrofon izni alınamadı. Tarayıcı ve macOS ayarlarını kontrol edin."
          : "Mikrofon açılamadı. Ekran klavyesiyle devam edebilirsiniz.",
      );
    }
  }

  stop() {
    this.generation++;
    this.running = false;
    this.ambientCollector = undefined;
    cancelFrame(this.raf);
    this.source?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    void this.context?.close();
    this.stream = undefined;
    this.context = undefined;
    this.analyser = undefined;
    this.prevSpectrum = undefined;
    this.gate = new AttackGate();
    this.polyTracker.reset();
  }
}

const scheduleFrame = (cb: (now: number) => void): number => {
  if (typeof requestAnimationFrame !== "undefined") {
    return requestAnimationFrame(cb);
  }
  return Number(setTimeout(() => cb(performance.now()), 30));
};

const cancelFrame = (id: number) => {
  if (typeof cancelAnimationFrame !== "undefined") {
    cancelAnimationFrame(id);
  } else {
    clearTimeout(id);
  }
};
