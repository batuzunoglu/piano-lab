import { CLIPPING_PEAK } from "./calibration";

export const DEFAULT_MAX_RECORDING_SECONDS = 120;

export interface LocalRecordingResult {
  samples: Float32Array;
  sampleRate: number;
  durationMs: number;
  clippedSamples: number;
  maxPeak: number;
  truncated: boolean;
}

export interface LocalRecordingOptions {
  maxDurationSec?: number;
  onLimitReached?: () => void;
}

const WORKLET_PROCESSOR_CODE = `
class PianoLabPcmRecorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.stopped = false;
    this.port.onmessage = (e) => {
      if (e.data === "stop") this.stopped = true;
    };
  }
  process(inputs) {
    if (this.stopped) return false;
    const input = inputs[0];
    if (input && input[0] && input[0].length > 0) {
      this.port.postMessage(new Float32Array(input[0]));
    }
    return true;
  }
}
registerProcessor("piano-lab-pcm-recorder", PianoLabPcmRecorder);
`;

const registeredContexts = new WeakMap<AudioContext, Promise<void>>();

async function registerRecorderWorklet(context: AudioContext): Promise<void> {
  const existing = registeredContexts.get(context);
  if (existing) {
    return existing;
  }
  const blob = new Blob([WORKLET_PROCESSOR_CODE], {
    type: "text/javascript",
  });
  const blobUrl = URL.createObjectURL(blob);
  const regPromise = context.audioWorklet
    .addModule(blobUrl)
    .catch((err) => {
      registeredContexts.delete(context);
      throw err;
    })
    .finally(() => {
      if (typeof URL?.revokeObjectURL === "function") {
        URL.revokeObjectURL(blobUrl);
      }
    });
  registeredContexts.set(context, regPromise);
  return regPromise;
}

export function mergePcmChunks(chunks: Float32Array[]): Float32Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Float32Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

/**
 * Local-only raw microphone PCM recorder.
 * Starts and stops only on explicit user action; audio never leaves the browser.
 */
export class LocalAudioRecorder {
  private chunks: Float32Array[] = [];
  private totalSamples = 0;
  private maxSamples = DEFAULT_MAX_RECORDING_SECONDS * 48000;
  private sampleRate = 48000;
  private clippedSamples = 0;
  private maxPeak = 0;
  private truncated = false;
  private recording = false;
  private startGeneration = 0;
  private limitReachedFired = false;
  private onLimitReached?: () => void;
  private sourceNode?: MediaStreamAudioSourceNode;
  private workletNode?: AudioWorkletNode;
  private scriptNode?: ScriptProcessorNode;
  private muteGain?: GainNode;
  private analyserTimer?: ReturnType<typeof setInterval>;

  isRecording(): boolean {
    return this.recording;
  }

  getDurationMs(): number {
    return this.sampleRate > 0
      ? Math.round((this.totalSamples / this.sampleRate) * 1000)
      : 0;
  }

  private pushChunk(chunk: Float32Array): void {
    if (!this.recording || chunk.length === 0) return;
    if (this.totalSamples >= this.maxSamples) return;

    const remaining = this.maxSamples - this.totalSamples;
    const hitLimit = chunk.length >= remaining;
    const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
    const copy = new Float32Array(slice);
    for (let i = 0; i < copy.length; i++) {
      const av = Math.abs(copy[i]);
      if (av > this.maxPeak) this.maxPeak = av;
      if (av >= CLIPPING_PEAK) this.clippedSamples += 1;
    }
    this.chunks.push(copy);
    this.totalSamples += copy.length;

    if (hitLimit && this.totalSamples >= this.maxSamples) {
      this.truncated = chunk.length > remaining;
      this.recording = false;
      this.cleanupNodes();
      if (!this.limitReachedFired) {
        this.limitReachedFired = true;
        try {
          this.onLimitReached?.();
        } catch {
          /* ignore consumer callback errors */
        }
      }
    }
  }

  private attachScriptOrAnalyserFallback(
    stream: MediaStream,
    context: AudioContext,
    analyserFallback?: AnalyserNode,
  ): void {
    const canUseScriptProcessor =
      typeof context.createScriptProcessor === "function" &&
      typeof context.createGain === "function" &&
      typeof context.createMediaStreamSource === "function";

    if (canUseScriptProcessor) {
      const source = context.createMediaStreamSource(stream);
      const proc = context.createScriptProcessor(2048, 1, 1);
      const mute = context.createGain();
      mute.gain.value = 0;
      proc.onaudioprocess = (ev: AudioProcessingEvent) => {
        const data = ev.inputBuffer.getChannelData(0);
        this.pushChunk(data);
      };
      source.connect(proc);
      proc.connect(mute);
      mute.connect(context.destination);
      this.sourceNode = source;
      this.scriptNode = proc;
      this.muteGain = mute;
      return;
    }

    if (analyserFallback) {
      const hopSamples = Math.max(256, Math.round(this.sampleRate * 0.03));
      const frame = new Float32Array(
        Math.max(hopSamples, analyserFallback.fftSize || 4096),
      );
      this.analyserTimer = setInterval(() => {
        if (!this.recording) return;
        analyserFallback.getFloatTimeDomainData(frame);
        this.pushChunk(frame.subarray(frame.length - hopSamples));
      }, 30);
    }
  }

  async start(
    stream: MediaStream,
    context: AudioContext,
    analyserFallback?: AnalyserNode,
    options: LocalRecordingOptions = {},
  ): Promise<void> {
    if (this.recording) {
      this.stop();
    }
    const gen = ++this.startGeneration;
    this.chunks = [];
    this.totalSamples = 0;
    this.clippedSamples = 0;
    this.maxPeak = 0;
    this.truncated = false;
    this.limitReachedFired = false;
    this.onLimitReached = options.onLimitReached;
    this.sampleRate = context.sampleRate || 48000;
    const maxSec = Math.max(
      1,
      options.maxDurationSec ?? DEFAULT_MAX_RECORDING_SECONDS,
    );
    this.maxSamples = Math.max(1, Math.round(this.sampleRate * maxSec));
    this.recording = true;

    const canUseWorklet =
      typeof AudioWorkletNode !== "undefined" &&
      typeof context.audioWorklet?.addModule === "function" &&
      typeof context.createGain === "function" &&
      typeof URL?.createObjectURL === "function";

    if (canUseWorklet) {
      try {
        await registerRecorderWorklet(context);
        if (!this.recording || gen !== this.startGeneration) {
          this.cleanupNodes();
          return;
        }
        const source = context.createMediaStreamSource(stream);
        const worklet = new AudioWorkletNode(
          context,
          "piano-lab-pcm-recorder",
          { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1 },
        );
        const mute = context.createGain();
        mute.gain.value = 0;
        worklet.port.onmessage = (e: MessageEvent<Float32Array>) => {
          if (e.data instanceof Float32Array) {
            this.pushChunk(e.data);
          }
        };
        worklet.onprocessorerror = () => {
          if (!this.recording || gen !== this.startGeneration) return;
          this.cleanupNodes();
          try {
            this.attachScriptOrAnalyserFallback(
              stream,
              context,
              analyserFallback,
            );
          } catch {
            this.recording = false;
          }
        };
        source.connect(worklet);
        worklet.connect(mute);
        mute.connect(context.destination);
        this.sourceNode = source;
        this.workletNode = worklet;
        this.muteGain = mute;
        return;
      } catch {
        this.cleanupNodes();
        if (!this.recording || gen !== this.startGeneration) return;
      }
    }

    if (!this.recording || gen !== this.startGeneration) return;
    this.attachScriptOrAnalyserFallback(stream, context, analyserFallback);
  }

  private cleanupNodes(): void {
    if (this.analyserTimer) {
      clearInterval(this.analyserTimer);
      this.analyserTimer = undefined;
    }
    try {
      if (this.workletNode) {
        this.workletNode.port.onmessage = null;
        this.workletNode.onprocessorerror = null;
        this.workletNode.port.postMessage("stop");
        this.workletNode.disconnect();
      }
    } catch {
      /* ignore teardown errors */
    }
    try {
      if (this.scriptNode) {
        this.scriptNode.onaudioprocess = null;
        this.scriptNode.disconnect();
      }
    } catch {
      /* ignore teardown errors */
    }
    try {
      this.sourceNode?.disconnect();
      this.muteGain?.disconnect();
    } catch {
      /* ignore teardown errors */
    }
    this.workletNode = undefined;
    this.scriptNode = undefined;
    this.sourceNode = undefined;
    this.muteGain = undefined;
  }

  stop(): LocalRecordingResult {
    this.startGeneration++;
    this.recording = false;
    this.onLimitReached = undefined;
    this.cleanupNodes();
    const samples = mergePcmChunks(this.chunks);
    const result: LocalRecordingResult = {
      samples,
      sampleRate: this.sampleRate,
      durationMs:
        this.sampleRate > 0
          ? Math.round((samples.length / this.sampleRate) * 1000)
          : 0,
      clippedSamples: this.clippedSamples,
      maxPeak: Math.round(this.maxPeak * 10000) / 10000,
      truncated: this.truncated,
    };
    this.chunks = [];
    this.totalSamples = 0;
    return result;
  }
}
