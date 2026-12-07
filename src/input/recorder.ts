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

interface CaptureNodeHandle {
  generation: number;
  sourceNode?: MediaStreamAudioSourceNode;
  workletNode?: AudioWorkletNode;
  scriptNode?: ScriptProcessorNode;
  muteGain?: GainNode;
  analyserTimer?: ReturnType<typeof setInterval>;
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
  private activeHandle?: CaptureNodeHandle;

  isRecording(): boolean {
    return this.recording;
  }

  getDurationMs(): number {
    return this.sampleRate > 0
      ? Math.round((this.totalSamples / this.sampleRate) * 1000)
      : 0;
  }

  private pushChunk(chunk: Float32Array, gen: number): void {
    if (!this.recording || gen !== this.startGeneration || chunk.length === 0) {
      return;
    }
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
      this.cleanupNodes(gen);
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
    analyserFallback: AnalyserNode | undefined,
    gen: number,
  ): void {
    if (!this.recording || gen !== this.startGeneration) return;

    const canUseScriptProcessor =
      typeof context.createScriptProcessor === "function" &&
      typeof context.createGain === "function" &&
      typeof context.createMediaStreamSource === "function";

    if (canUseScriptProcessor) {
      const handle: CaptureNodeHandle = { generation: gen };
      try {
        const source = context.createMediaStreamSource(stream);
        handle.sourceNode = source;
        const proc = context.createScriptProcessor(2048, 1, 1);
        handle.scriptNode = proc;
        const mute = context.createGain();
        handle.muteGain = mute;
        mute.gain.value = 0;
        proc.onaudioprocess = (ev: AudioProcessingEvent) => {
          const data = ev.inputBuffer.getChannelData(0);
          this.pushChunk(data, gen);
        };
        source.connect(proc);
        proc.connect(mute);
        mute.connect(context.destination);
        if (!this.recording || gen !== this.startGeneration) {
          this.disposeHandle(handle);
          return;
        }
        this.cleanupNodes();
        this.activeHandle = handle;
      } catch {
        this.disposeHandle(handle);
        throw new Error("ScriptProcessor fallback initialization failed");
      }
      return;
    }

    if (analyserFallback) {
      const hopSamples = Math.max(256, Math.round(this.sampleRate * 0.03));
      const frame = new Float32Array(
        Math.max(hopSamples, analyserFallback.fftSize || 4096),
      );
      const handle: CaptureNodeHandle = { generation: gen };
      handle.analyserTimer = setInterval(() => {
        if (!this.recording || gen !== this.startGeneration) return;
        analyserFallback.getFloatTimeDomainData(frame);
        this.pushChunk(frame.subarray(frame.length - hopSamples), gen);
      }, 30);
      this.cleanupNodes();
      this.activeHandle = handle;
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
      let pendingHandle: CaptureNodeHandle | undefined;
      try {
        await registerRecorderWorklet(context);
        if (!this.recording || gen !== this.startGeneration) {
          return;
        }
        const handle: CaptureNodeHandle = { generation: gen };
        pendingHandle = handle;
        const source = context.createMediaStreamSource(stream);
        handle.sourceNode = source;
        const worklet = new AudioWorkletNode(
          context,
          "piano-lab-pcm-recorder",
          { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1 },
        );
        handle.workletNode = worklet;
        const mute = context.createGain();
        handle.muteGain = mute;
        mute.gain.value = 0;
        worklet.port.onmessage = (e: MessageEvent<Float32Array>) => {
          if (e.data instanceof Float32Array) {
            this.pushChunk(e.data, gen);
          }
        };
        worklet.onprocessorerror = () => {
          if (!this.recording || gen !== this.startGeneration) return;
          this.cleanupNodes(gen);
          try {
            this.attachScriptOrAnalyserFallback(
              stream,
              context,
              analyserFallback,
              gen,
            );
          } catch {
            this.recording = false;
          }
        };
        source.connect(worklet);
        worklet.connect(mute);
        mute.connect(context.destination);
        if (!this.recording || gen !== this.startGeneration) {
          this.disposeHandle(handle);
          return;
        }
        this.cleanupNodes();
        this.activeHandle = handle;
        return;
      } catch {
        if (pendingHandle) {
          this.disposeHandle(pendingHandle);
        }
        if (!this.recording || gen !== this.startGeneration) return;
      }
    }

    if (!this.recording || gen !== this.startGeneration) return;
    this.attachScriptOrAnalyserFallback(stream, context, analyserFallback, gen);
  }

  private disposeHandle(handle: CaptureNodeHandle): void {
    if (handle.analyserTimer) {
      clearInterval(handle.analyserTimer);
      handle.analyserTimer = undefined;
    }
    try {
      if (handle.workletNode) {
        handle.workletNode.port.onmessage = null;
        handle.workletNode.onprocessorerror = null;
        handle.workletNode.port.postMessage("stop");
        handle.workletNode.disconnect();
      }
    } catch {
      /* ignore teardown errors */
    }
    try {
      if (handle.scriptNode) {
        handle.scriptNode.onaudioprocess = null;
        handle.scriptNode.disconnect();
      }
    } catch {
      /* ignore teardown errors */
    }
    try {
      handle.sourceNode?.disconnect();
      handle.muteGain?.disconnect();
    } catch {
      /* ignore teardown errors */
    }
    handle.workletNode = undefined;
    handle.scriptNode = undefined;
    handle.sourceNode = undefined;
    handle.muteGain = undefined;
  }

  private cleanupNodes(generation?: number): void {
    const handle = this.activeHandle;
    if (!handle) return;
    if (generation !== undefined && handle.generation !== generation) return;
    this.activeHandle = undefined;
    this.disposeHandle(handle);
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
