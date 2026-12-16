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
  computePitchBandEnergy,
  detectPolyphonicFrame,
  PolyphonicNoteTracker,
} from "./polyphonicDsp";
import {
  defaultRecognitionConfig,
  sanitizeRecognitionConfig,
  type AcousticRecognitionConfig,
} from "./recognitionConfig";
import type { DetectedPitch, PolyphonicEngineKind } from "./polyphony";

export type BlockReason = "playback" | "metronome" | null;
export type MicDetectionMode = "monophonic" | "experimental-polyphonic";
export type EngineLifecycleState =
  | "idle"
  | "initializing"
  | "active"
  | "fallback"
  | "unavailable";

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

export type MonophonicRejectionReason =
  | "below-rms-threshold"
  | "no-pitch-or-low-confidence"
  | "out-of-piano-range"
  | "cents-out-of-tune"
  | "sustained-or-debouncing"
  | null;

export interface MicFrameStatus {
  timeMs: number;
  rms: number;
  peak: number;
  clipping: boolean;
  inputQuality: InputQuality;
  detectedMidi: number | null;
  frequencyHz: number | null;
  cents: number | null;
  confidence: number;
  rawDetectedMidi: number | null;
  rawFrequencyHz: number | null;
  rawCents: number | null;
  rawConfidence: number;
  triggered: boolean;
  releasedMidi: number | null;
  rejectionReason: MonophonicRejectionReason;
  computeMs: number;
  uncertain: boolean;
  blockedReason: BlockReason;
}

export interface PolyphonicMicStatus {
  timeMs: number;
  rms: number;
  peak: number;
  clipping: boolean;
  inputQuality: InputQuality;
  engine: PolyphonicEngineKind;
  selectedEngine: PolyphonicEngineKind;
  requestedEngine: PolyphonicEngineKind;
  activeEngine: PolyphonicEngineKind;
  engineState: EngineLifecycleState;
  fallbackReason: string | null;
  rawNotes: DetectedPitch[];
  detectedNotes: DetectedPitch[];
  onsets: DetectedPitch[];
  released: number[];
  rmsGatedOutCount: number;
  computeMs: number;
  uncertain: boolean;
  blockedReason: BlockReason;
}

export interface AmbientCalibrationResult extends AmbientMeasurement {
  calibration: MicCalibration;
}

export interface PitchPleaseLiveDetector {
  start(source?: MediaStream): Promise<boolean>;
  stop(): void;
}

export interface PitchPleaseModuleLike {
  create(options: {
    model?: string;
    assetBaseUrl?: string;
    onNotes?: (notes: { midi: number; prob: number }[]) => void;
    onError?: (error: Error) => void;
  }): PitchPleaseLiveDetector;
}

export interface MicrophoneOptions {
  calibration?: MicCalibration;
  recognitionConfig?: AcousticRecognitionConfig;
  algorithm?: PitchAlgorithm;
  mode?: MicDetectionMode;
  polyphonicEngine?: PolyphonicEngineKind;
  loadPitchPlease?: () => Promise<PitchPleaseModuleLike>;
  onFrame?: (frame: MicFrameStatus) => void;
  onPolyphonicFrame?: (frame: PolyphonicMicStatus) => void;
  onPolyphonicEngineFallback?: (
    engine: PolyphonicEngineKind,
    reason: string,
  ) => void;
  onEngineStateChange?: (info: {
    requestedEngine: PolyphonicEngineKind;
    activeEngine: PolyphonicEngineKind;
    engineState: EngineLifecycleState;
    fallbackReason: string | null;
  }) => void;
  onStreamEnded?: (reason: string) => void;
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
  private analyserBuf?: Float32Array<ArrayBuffer>;
  private raf = 0;
  private generation = 0;
  private gate = new AttackGate();
  private polyTracker = new PolyphonicNoteTracker();
  private mode: MicDetectionMode;
  private polyEngine: PolyphonicEngineKind;
  private requestedPolyEngine: PolyphonicEngineKind;
  private engineState: EngineLifecycleState = "idle";
  private fallbackReason: string | null = null;
  private ppDetector: PitchPleaseLiveDetector | null = null;
  private stoppedPpDetectors = new WeakSet<PitchPleaseLiveDetector>();
  private ppReady = false;
  private ppGeneration = 0;
  private prevSpectrum?: Float32Array;
  private clipUntil = 0;
  private calibration: MicCalibration;
  private recognitionConfig: AcousticRecognitionConfig;
  private ambientCollector?: (rms: number) => void;
  private trackCleanup?: () => void;
  running = false;

  constructor(
    private onNote: (n: number, timestampMs?: number) => void,
    private onLevel: (rms: number, n: number | null) => void,
    private blocked: () => boolean | BlockReason,
    private options: MicrophoneOptions = {},
  ) {
    this.calibration = options.calibration
      ? { ...options.calibration }
      : defaultCalibration();
    this.recognitionConfig = options.recognitionConfig
      ? sanitizeRecognitionConfig(options.recognitionConfig)
      : defaultRecognitionConfig();
    this.mode = options.mode ?? "monophonic";
    this.polyEngine = options.polyphonicEngine ?? "dsp-harmonic-salience";
    this.requestedPolyEngine = this.polyEngine;
    this.engineState =
      this.mode === "experimental-polyphonic" &&
      this.requestedPolyEngine === "dsp-harmonic-salience"
        ? "active"
        : "idle";
  }

  getRecognitionConfig(): AcousticRecognitionConfig {
    return { ...this.recognitionConfig };
  }

  setRecognitionConfig(config: AcousticRecognitionConfig): void {
    this.recognitionConfig = sanitizeRecognitionConfig(config);
  }

  getMediaStream(): MediaStream | undefined {
    return this.stream;
  }

  getAudioContext(): AudioContext | undefined {
    return this.context;
  }

  getAnalyserNode(): AnalyserNode | undefined {
    return this.analyser;
  }

  getSampleRate(): number {
    return this.context?.sampleRate ?? 48000;
  }

  getLatestTimeDomainBuffer(): Float32Array | null {
    if (!this.analyserBuf) return null;
    return new Float32Array(this.analyserBuf);
  }

  getMode(): MicDetectionMode {
    return this.mode;
  }

  private notifyEngineState(): void {
    this.options.onEngineStateChange?.({
      requestedEngine: this.requestedPolyEngine,
      activeEngine: this.getActivePolyphonicEngine(),
      engineState: this.engineState,
      fallbackReason: this.fallbackReason,
    });
  }

  setMode(mode: MicDetectionMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    this.gate.reset();
    this.polyTracker.reset();
    this.prevSpectrum = undefined;
    if (mode === "experimental-polyphonic") {
      this.polyEngine = this.requestedPolyEngine;
      this.fallbackReason = null;
      if (this.running && this.requestedPolyEngine === "pitchplease-piano") {
        void this.ensurePitchPleaseStarted();
      } else {
        this.engineState = this.running
          ? this.requestedPolyEngine === "dsp-harmonic-salience"
            ? "active"
            : "idle"
          : "idle";
        this.notifyEngineState();
      }
    } else {
      this.stopPitchPlease();
      this.engineState = this.running ? "active" : "idle";
      this.fallbackReason = null;
      this.notifyEngineState();
    }
  }

  getPolyphonicEngine(): PolyphonicEngineKind {
    return this.polyEngine;
  }

  getRequestedPolyphonicEngine(): PolyphonicEngineKind {
    return this.requestedPolyEngine;
  }

  getActivePolyphonicEngine(): PolyphonicEngineKind {
    if (this.polyEngine === "pitchplease-piano" && !this.ppReady) {
      return "dsp-harmonic-salience";
    }
    return this.polyEngine;
  }

  getEngineLifecycleState(): EngineLifecycleState {
    return this.engineState;
  }

  getFallbackReason(): string | null {
    return this.fallbackReason;
  }

  setPolyphonicEngine(engine: PolyphonicEngineKind): void {
    const unchanged =
      this.requestedPolyEngine === engine &&
      this.polyEngine === engine &&
      this.fallbackReason === null;
    if (unchanged) return;
    this.requestedPolyEngine = engine;
    this.polyEngine = engine;
    this.fallbackReason = null;
    this.polyTracker.reset();
    if (
      engine === "pitchplease-piano" &&
      this.running &&
      this.mode === "experimental-polyphonic"
    ) {
      void this.ensurePitchPleaseStarted();
    } else {
      if (engine !== "pitchplease-piano") {
        this.stopPitchPlease();
      }
      this.engineState =
        this.running && this.mode === "experimental-polyphonic"
          ? engine === "dsp-harmonic-salience"
            ? "active"
            : "idle"
          : "idle";
      this.notifyEngineState();
    }
  }

  resetPolyphonicTracker(): void {
    this.polyTracker.reset();
  }

  private getBlockReason(): BlockReason {
    const raw = this.blocked();
    return raw === true ? "playback" : raw === false ? null : raw;
  }

  private sampleSignalMetrics(now: number): {
    rms: number;
    peak: number;
    clipping: boolean;
  } {
    const data = this.analyserBuf;
    if (
      !this.running ||
      !this.analyser ||
      !data ||
      data.length === 0 ||
      !this.context ||
      this.context.state === "closed"
    ) {
      return { rms: 0, peak: 0, clipping: now < this.clipUntil };
    }
    this.analyser.getFloatTimeDomainData(data);
    let sq = 0;
    let peak = 0;
    for (let i = 0; i < data.length; i++) {
      const x = data[i];
      sq += x * x;
      const ax = Math.abs(x);
      if (ax > peak) peak = ax;
    }
    const rms = Math.sqrt(sq / data.length);
    if (peak >= CLIPPING_PEAK) this.clipUntil = now + 600;
    const clipping = peak >= CLIPPING_PEAK || now < this.clipUntil;
    return { rms, peak, clipping };
  }

  private emitPolyphonicState(
    gatedNotes: DetectedPitch[],
    rawNotes: DetectedPitch[],
    rawUncertain: boolean,
    engine: PolyphonicEngineKind,
    now: number,
    rms: number,
    peak: number,
    clipping: boolean,
    computeMs: number,
  ): void {
    const cfg = this.recognitionConfig;
    const effectiveMinRms =
      engine === "pitchplease-piano"
        ? this.calibration.thresholdRms * cfg.pitchPleaseRmsGateFactor
        : this.calibration.thresholdRms;
    const tracked = this.polyTracker.feed(
      gatedNotes,
      rms,
      now,
      effectiveMinRms,
      {
        minStableFrames: cfg.minStableFrames,
        minReleaseFrames: cfg.minReleaseFrames,
        minReleaseMs: cfg.minReleaseMs,
        reAttackCooldownMs: cfg.reAttackCooldownMs,
        reAttackDipRatio: cfg.reAttackDipRatio,
        reAttackSurgeRatio: cfg.reAttackSurgeRatio,
        bypassGlobalRmsConfidence:
          engine === "pitchplease-piano"
            ? cfg.pitchPleaseBypassRmsProb
            : undefined,
      },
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
      timeMs: now,
      rms,
      peak,
      clipping,
      inputQuality,
      detectedMidi: primary ? primary.midi : null,
      frequencyHz: primary ? primary.frequencyHz : null,
      cents: primary ? primary.cents : null,
      confidence: primary ? primary.confidence : 0,
      rawDetectedMidi: rawNotes[0]?.midi ?? null,
      rawFrequencyHz: rawNotes[0]?.frequencyHz ?? null,
      rawCents: rawNotes[0]?.cents ?? null,
      rawConfidence: rawNotes[0]?.confidence ?? 0,
      triggered: tracked.onsets.length > 0,
      releasedMidi: tracked.released[0] ?? null,
      rejectionReason: null,
      computeMs,
      uncertain: rawUncertain,
      blockedReason: null,
    });
    this.options.onPolyphonicFrame?.({
      timeMs: now,
      rms,
      peak,
      clipping,
      inputQuality,
      engine,
      selectedEngine: this.requestedPolyEngine,
      requestedEngine: this.requestedPolyEngine,
      activeEngine: engine,
      engineState: this.engineState,
      fallbackReason: this.fallbackReason,
      rawNotes,
      detectedNotes: tracked.active,
      onsets: tracked.onsets,
      released: tracked.released,
      rmsGatedOutCount: Math.max(0, rawNotes.length - gatedNotes.length),
      computeMs,
      uncertain: rawUncertain,
      blockedReason: null,
    });
  }

  private stopDetectorOnce(detector: PitchPleaseLiveDetector): void {
    if (this.stoppedPpDetectors.has(detector)) return;
    this.stoppedPpDetectors.add(detector);
    try {
      detector.stop();
    } catch {
      /* ignore stop errors during teardown */
    }
  }

  private stopPitchPlease(): void {
    this.ppGeneration++;
    this.ppReady = false;
    if (this.ppDetector) {
      this.stopDetectorOnce(this.ppDetector);
      this.ppDetector = null;
    }
  }

  private async ensurePitchPleaseStarted(): Promise<void> {
    if (
      !this.running ||
      !this.stream ||
      this.mode !== "experimental-polyphonic" ||
      this.polyEngine !== "pitchplease-piano"
    ) {
      return;
    }
    this.stopPitchPlease();
    this.engineState = "initializing";
    this.fallbackReason = null;
    this.notifyEngineState();
    const gen = this.ppGeneration;
    const stream = this.stream;

    const isCurrent = () =>
      gen === this.ppGeneration &&
      this.running &&
      this.stream === stream &&
      this.mode === "experimental-polyphonic" &&
      this.polyEngine === "pitchplease-piano";

    const fallbackToDsp = (reason: string) => {
      if (!isCurrent()) return;
      this.stopPitchPlease();
      this.polyTracker.reset();
      // Preserve requestedPolyEngine while updating active execution engine & lifecycle state
      this.polyEngine = "dsp-harmonic-salience";
      this.engineState = "fallback";
      this.fallbackReason = reason;
      this.options.onPolyphonicEngineFallback?.("dsp-harmonic-salience", reason);
      this.notifyEngineState();
    };

    if (
      !this.options.loadPitchPlease &&
      (typeof this.context?.audioWorklet?.addModule !== "function" ||
        typeof window === "undefined")
    ) {
      fallbackToDsp("AudioWorklet unavailable");
      return;
    }

    try {
      const mod = this.options.loadPitchPlease
        ? await this.options.loadPitchPlease()
        : ((await import(
            /* @vite-ignore */ new URL(
              "./pitchplease/pitchplease.js",
              window.location.href,
            ).href
          )) as PitchPleaseModuleLike);
      if (!isCurrent()) {
        return;
      }
      const assetBaseUrl =
        typeof window !== "undefined"
          ? new URL("./pitchplease/", window.location.href).href
          : undefined;
      const detector = mod.create({
        model: "piano",
        assetBaseUrl,
        onNotes: (notes) => {
          if (!isCurrent() || !this.ppReady) return;
          const now =
            typeof performance !== "undefined" ? performance.now() : Date.now();
          const blockReason = this.getBlockReason();
          if (this.ambientCollector || blockReason !== null) {
            if (this.ambientCollector || blockReason === "playback") {
              this.polyTracker.reset();
            }
            return;
          }

          const a4 = this.calibration.a4Hz;
          const { rms, peak, clipping } = this.sampleSignalMetrics(now);
          const buf = this.analyserBuf;
          const sr = this.context?.sampleRate ?? 48000;
          const rawNotes: DetectedPitch[] = notes
            .filter((n) => n.midi >= 21 && n.midi <= 108)
            .map((n) => ({
              midi: n.midi,
              frequencyHz: a4 * 2 ** ((n.midi - 69) / 12),
              cents: 0,
              confidence: n.prob,
              onsetLikely: false,
              energy:
                buf && buf.length >= 64
                  ? computePitchBandEnergy(buf, sr, n.midi, a4)
                  : undefined,
            }));

          const cfg = this.recognitionConfig;
          const effectiveMinRms =
            this.calibration.thresholdRms * cfg.pitchPleaseRmsGateFactor;
          const floorBypassMin = Math.max(
            0.0008,
            this.calibration.noiseFloorRms * 1.15,
          );
          const gatedNotes: DetectedPitch[] = rawNotes.filter(
            (n) =>
              rms >= effectiveMinRms ||
              (n.confidence >= cfg.pitchPleaseBypassRmsProb &&
                rms >= floorBypassMin),
          );
          const uncertain =
            rms >= effectiveMinRms && gatedNotes.length === 0;
          this.emitPolyphonicState(
            gatedNotes,
            rawNotes,
            uncertain,
            "pitchplease-piano",
            now,
            rms,
            peak,
            clipping,
            0,
          );
        },
        onError: (err) => {
          fallbackToDsp(err.message);
        },
      });
      this.ppDetector = detector;
      const ok = await detector.start(stream);
      if (!isCurrent()) {
        this.stopDetectorOnce(detector);
        if (this.ppDetector === detector) {
          this.ppDetector = null;
        }
        return;
      }
      if (!ok) {
        fallbackToDsp("PitchPlease start returned false");
        return;
      }
      this.ppReady = true;
      this.engineState = "active";
      this.fallbackReason = null;
      this.notifyEngineState();
    } catch (e) {
      fallbackToDsp((e as Error)?.message ?? "PitchPlease initialization failed");
    }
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
    if (this.running || this.stream) {
      this.stop();
    }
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
      const tracks =
        stream.getAudioTracks?.() ?? stream.getTracks?.() ?? [];
      const onEnded = () => {
        if (!this.running || generation !== this.generation) return;
        this.stop();
        try {
          this.options.onStreamEnded?.("Mikrofon bağlantısı kesildi.");
        } catch {
          /* ignore consumer callback errors */
        }
      };
      for (const track of tracks) {
        track.addEventListener?.("ended", onEnded);
      }
      this.trackCleanup = () => {
        for (const track of tracks) {
          track.removeEventListener?.("ended", onEnded);
        }
      };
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
      this.analyserBuf = new Float32Array(this.analyser.fftSize);
      this.source = this.context.createMediaStreamSource(stream);
      this.source.connect(this.analyser);
      this.running = true;
      this.gate = new AttackGate();
      this.polyTracker.reset();
      this.prevSpectrum = undefined;
      this.clipUntil = 0;
      this.polyEngine = this.requestedPolyEngine;
      this.fallbackReason = null;
      if (
        this.mode === "experimental-polyphonic" &&
        this.requestedPolyEngine === "pitchplease-piano"
      ) {
        this.engineState = "initializing";
        this.notifyEngineState();
        void this.ensurePitchPleaseStarted();
      } else {
        this.engineState = "active";
        this.notifyEngineState();
      }

      const data = this.analyserBuf;
      let last = 0;
      const listen = (rafNow: number) => {
        if (!this.running || !this.analyser || !this.context) return;
        this.raf = scheduleFrame(listen);
        if (rafNow - last < 30) return;
        last = rafNow;
        const now =
          typeof performance !== "undefined" ? performance.now() : rafNow;
        const { rms, peak, clipping } = this.sampleSignalMetrics(now);

        // Ambient calibration collects RMS only and never triggers exercise notes.
        if (this.ambientCollector) {
          this.ambientCollector(rms);
          this.gate.reset();
          this.polyTracker.reset();
          this.prevSpectrum = undefined;
          this.onLevel(rms, null);
          const quality = classifyInputQuality(rms, peak, this.calibration, false);
          this.options.onFrame?.({
            timeMs: now,
            rms,
            peak,
            clipping,
            inputQuality: quality,
            detectedMidi: null,
            frequencyHz: null,
            cents: null,
            confidence: 0,
            rawDetectedMidi: null,
            rawFrequencyHz: null,
            rawCents: null,
            rawConfidence: 0,
            triggered: false,
            releasedMidi: null,
            rejectionReason: null,
            computeMs: 0,
            uncertain: false,
            blockedReason: null,
          });
          this.options.onPolyphonicFrame?.({
            timeMs: now,
            rms,
            peak,
            clipping,
            inputQuality: quality,
            engine: this.getActivePolyphonicEngine(),
            selectedEngine: this.requestedPolyEngine,
            requestedEngine: this.requestedPolyEngine,
            activeEngine: this.getActivePolyphonicEngine(),
            engineState: this.engineState,
            fallbackReason: this.fallbackReason,
            rawNotes: [],
            detectedNotes: [],
            onsets: [],
            released: [],
            rmsGatedOutCount: 0,
            computeMs: 0,
            uncertain: false,
            blockedReason: null,
          });
          return;
        }

        const blockedReason = this.getBlockReason();

        if (blockedReason !== null) {
          // Only full app audio playback resets physical note tracking; a brief metronome click
          // pauses new onset evaluation without wiping sustained note attackIds/onsetMs.
          if (blockedReason === "playback") {
            this.gate.reset();
            this.polyTracker.reset();
            this.prevSpectrum = undefined;
          }
          this.onLevel(rms, null);
          this.options.onFrame?.({
            timeMs: now,
            rms,
            peak,
            clipping,
            inputQuality: "blocked",
            detectedMidi: null,
            frequencyHz: null,
            cents: null,
            confidence: 0,
            rawDetectedMidi: null,
            rawFrequencyHz: null,
            rawCents: null,
            rawConfidence: 0,
            triggered: false,
            releasedMidi: null,
            rejectionReason: null,
            computeMs: 0,
            uncertain: false,
            blockedReason,
          });
          this.options.onPolyphonicFrame?.({
            timeMs: now,
            rms,
            peak,
            clipping,
            inputQuality: "blocked",
            engine: this.getActivePolyphonicEngine(),
            selectedEngine: this.requestedPolyEngine,
            requestedEngine: this.requestedPolyEngine,
            activeEngine: this.getActivePolyphonicEngine(),
            engineState: this.engineState,
            fallbackReason: this.fallbackReason,
            rawNotes: [],
            detectedNotes: [],
            onsets: [],
            released: [],
            rmsGatedOutCount: 0,
            computeMs: 0,
            uncertain: false,
            blockedReason,
          });
          return;
        }

        if (this.mode === "experimental-polyphonic") {
          // When PitchPlease AudioWorklet is ready, its ~11.6 ms onNotes callback feeds PolyphonicNoteTracker directly.
          if (this.polyEngine === "pitchplease-piano" && this.ppReady) {
            return;
          }
          const t0 =
            typeof performance !== "undefined" ? performance.now() : now;
          const polyRes = detectPolyphonicFrame(data, this.context.sampleRate, {
            a4Hz: this.calibration.a4Hz,
            minRms: this.calibration.thresholdRms,
          });
          const computeMs =
            (typeof performance !== "undefined" ? performance.now() : now) - t0;
          this.emitPolyphonicState(
            polyRes.notes,
            polyRes.notes,
            polyRes.uncertain,
            "dsp-harmonic-salience",
            now,
            rms,
            peak,
            clipping,
            computeMs,
          );
          return;
        }

        const cfg = this.recognitionConfig;
        let nextSpectrum: Float32Array | undefined;
        const t0 = typeof performance !== "undefined" ? performance.now() : now;
        const p = estimatePitch(data, this.context.sampleRate, {
          algorithm: this.options.algorithm ?? "yin-harmonic",
          minRms: this.calibration.thresholdRms,
          confidenceThreshold: cfg.monophonicConfidenceThreshold,
          prevSpectrum: this.prevSpectrum,
          onSpectrum: (spec) => {
            nextSpectrum = spec;
          },
        });
        const computeMs =
          (typeof performance !== "undefined" ? performance.now() : now) - t0;
        if (nextSpectrum) this.prevSpectrum = nextSpectrum;

        const match = p ? frequencyToMidi(p.f, this.calibration.a4Hz) : null;
        const valid =
          p &&
          match &&
          match.midi >= 21 &&
          match.midi <= 108 &&
          Math.abs(match.cents) <= cfg.monophonicCentsTolerance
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
          (valid === null ||
            (p?.confidence ?? 0) < Math.max(0.65, cfg.monophonicConfidenceThreshold));

        const gateRes = this.gate.feedDetailed(valid, rms, now, {
          confidence: p?.confidence,
          flux: p?.spectralFlux,
          thresholdRms: this.calibration.thresholdRms,
        });
        if (gateRes.releasedNote !== null) {
          this.options.onRelease?.(gateRes.releasedNote);
        }
        const triggered = gateRes.trigger && valid !== null;
        if (triggered) {
          this.onNote(valid, now);
        }

        let rejectionReason: MonophonicRejectionReason = null;
        if (!triggered) {
          if (rms < this.calibration.thresholdRms) {
            rejectionReason = "below-rms-threshold";
          } else if (!p) {
            rejectionReason = "no-pitch-or-low-confidence";
          } else if (!match || match.midi < 21 || match.midi > 108) {
            rejectionReason = "out-of-piano-range";
          } else if (Math.abs(match.cents) > cfg.monophonicCentsTolerance) {
            rejectionReason = "cents-out-of-tune";
          } else {
            rejectionReason = "sustained-or-debouncing";
          }
        }

        this.onLevel(rms, valid);
        this.options.onFrame?.({
          timeMs: now,
          rms,
          peak,
          clipping,
          inputQuality,
          detectedMidi: valid,
          frequencyHz: p ? p.f : null,
          cents: valid !== null && match ? match.cents : null,
          confidence: p ? p.confidence : 0,
          rawDetectedMidi: match ? match.midi : null,
          rawFrequencyHz: p ? p.f : null,
          rawCents: match ? match.cents : null,
          rawConfidence: p ? p.confidence : 0,
          triggered,
          releasedMidi: gateRes.releasedNote,
          rejectionReason,
          computeMs,
          uncertain,
          blockedReason: null,
        });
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
    this.trackCleanup?.();
    this.trackCleanup = undefined;
    this.stopPitchPlease();
    cancelFrame(this.raf);
    try {
      this.source?.disconnect();
    } catch {
      /* ignore disconnect errors during teardown */
    }
    try {
      this.stream?.getTracks().forEach((t) => t.stop());
    } catch {
      /* ignore track stop errors */
    }
    if (this.context && this.context.state !== "closed") {
      void this.context.close().catch(() => {});
    }
    this.source = undefined;
    this.stream = undefined;
    this.context = undefined;
    this.analyser = undefined;
    this.analyserBuf = undefined;
    this.prevSpectrum = undefined;
    this.polyEngine = this.requestedPolyEngine;
    this.engineState = "idle";
    this.fallbackReason = null;
    this.gate = new AttackGate();
    this.polyTracker.reset();
    this.notifyEngineState();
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
