import type { Page } from "@playwright/test";

export interface HarmonicNoteSpec {
  midi: number;
  amplitude?: number;
  harmonics?: number[];
}

export interface StreamSegmentSpec {
  startMs: number;
  durationMs: number;
  notes?: HarmonicNoteSpec[];
  samples?: {
    url: string;
    midi: number;
    rootMidi: number;
    gain?: number;
  }[];
}

/**
 * Installs a native Web Audio capture fixture on the Playwright page.
 * Overrides ONLY `navigator.mediaDevices.getUserMedia` (returning a real cloned
 * MediaStreamTrack from `AudioContext.createMediaStreamDestination()`) and
 * `enumerateDevices`, leaving Chromium's native `AudioContext`, `AnalyserNode`,
 * `AudioWorklet`, and FFT/resampling paths intact.
 */
export async function installNativeWebAudioMicFixture(
  page: Page,
  options: { rejectPitchPleaseWorklet?: boolean } = {},
): Promise<void> {
  await page.addInitScript(
    ({ rejectPitchPleaseWorklet }) => {
      if (rejectPitchPleaseWorklet) {
        const proto =
          typeof AudioWorklet !== "undefined" ? AudioWorklet.prototype : null;
        if (proto) {
          const origAddModule = proto.addModule;
          proto.addModule = function (
            url: string | URL,
            opts?: WorkletOptions,
          ): Promise<void> {
            if (String(url).includes("pitchplease")) {
              return Promise.reject(
                new Error("Simulated PitchPlease worklet bootstrap failure"),
              );
            }
            return origAddModule.call(this, url, opts);
          };
        }
      }

      let captureCtx: AudioContext | null = null;
      let captureDest: MediaStreamAudioDestinationNode | null = null;
      const bufferCache = new Map<string, Promise<AudioBuffer>>();

      function ensureDest(): {
        ctx: AudioContext;
        dest: MediaStreamAudioDestinationNode;
      } {
        if (!captureCtx) {
          captureCtx = new AudioContext();
        }
        if (!captureDest) {
          captureDest = captureCtx.createMediaStreamDestination();
        }
        return { ctx: captureCtx, dest: captureDest };
      }

      async function loadAudioBuffer(
        ctx: AudioContext,
        url: string,
      ): Promise<AudioBuffer> {
        let p = bufferCache.get(url);
        if (!p) {
          p = fetch(url)
            .then((r) => r.arrayBuffer())
            .then((ab) => ctx.decodeAudioData(ab));
          bufferCache.set(url, p);
        }
        return p;
      }

      Object.defineProperty(navigator.mediaDevices, "enumerateDevices", {
        configurable: true,
        value: async () => [
          {
            kind: "audioinput",
            deviceId: "native-webaudio-test-mic",
            label: "Native WebAudio Fixture Mic",
            groupId: "test-group",
            toJSON() {
              return this;
            },
          },
        ],
      });

      Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
        configurable: true,
        value: async () => {
          const { ctx, dest } = ensureDest();
          if (ctx.state === "suspended") {
            await ctx.resume();
          }
          // Keep destination graph live even during silence
          const silentGain = ctx.createGain();
          silentGain.gain.value = 0;
          const osc = ctx.createOscillator();
          osc.connect(silentGain);
          silentGain.connect(dest);
          osc.start();
          const tracks = dest.stream.getAudioTracks();
          return new MediaStream(tracks.map((t) => t.clone()));
        },
      });

      const activeNodes: AudioNode[] = [];

      function stopAllFixtureSources() {
        for (const node of activeNodes.splice(0)) {
          try {
            if ("stop" in node && typeof (node as OscillatorNode).stop === "function") {
              (node as OscillatorNode).stop();
            }
          } catch {
            /* ignore */
          }
          try {
            node.disconnect();
          } catch {
            /* ignore */
          }
        }
      }

      async function playNativeSequence(segments: StreamSegmentSpec[]) {
        const { ctx, dest } = ensureDest();
        if (ctx.state === "suspended") {
          await ctx.resume();
        }
        const t0 = ctx.currentTime + 0.03;

        for (const seg of segments) {
          const start = t0 + seg.startMs / 1000;
          const end = start + seg.durationMs / 1000;

          if (seg.notes) {
            for (const note of seg.notes) {
              const f0 = 440 * 2 ** ((note.midi - 69) / 12);
              const weights = note.harmonics ?? [1, 0.55, 0.3, 0.16];
              const baseAmp = note.amplitude ?? 0.09;
              weights.forEach((w, kIdx) => {
                const freq = f0 * (kIdx + 1);
                if (freq >= ctx.sampleRate * 0.45) return;
                const osc = ctx.createOscillator();
                const gain = ctx.createGain();
                osc.type = "sine";
                osc.frequency.setValueAtTime(freq, start);
                gain.gain.setValueAtTime(0.0001, start);
                gain.gain.linearRampToValueAtTime(
                  Math.max(0.0005, baseAmp * w),
                  start + 0.012,
                );
                gain.gain.setValueAtTime(
                  Math.max(0.0005, baseAmp * w),
                  Math.max(start + 0.015, end - 0.015),
                );
                gain.gain.linearRampToValueAtTime(0.0001, end);
                osc.connect(gain);
                gain.connect(dest);
                osc.start(start);
                osc.stop(end + 0.01);
                activeNodes.push(osc, gain);
              });
            }
          }

          if (seg.samples) {
            for (const smp of seg.samples) {
              const buf = await loadAudioBuffer(ctx, smp.url);
              const src = ctx.createBufferSource();
              const gain = ctx.createGain();
              src.buffer = buf;
              src.playbackRate.setValueAtTime(
                2 ** ((smp.midi - smp.rootMidi) / 12),
                start,
              );
              gain.gain.setValueAtTime(smp.gain ?? 0.35, start);
              gain.gain.setValueAtTime(
                smp.gain ?? 0.35,
                Math.max(start + 0.02, end - 0.02),
              );
              gain.gain.linearRampToValueAtTime(0.0001, end);
              src.connect(gain);
              gain.connect(dest);
              src.start(start);
              src.stop(end + 0.02);
              activeNodes.push(src, gain);
            }
          }
        }
      }

      (
        window as unknown as {
          __pianoLabNativeAudio?: {
            playSequence: (segments: StreamSegmentSpec[]) => Promise<void>;
            stopAll: () => void;
          };
        }
      ).__pianoLabNativeAudio = {
        playSequence: playNativeSequence,
        stopAll: stopAllFixtureSources,
      };
    },
    { rejectPitchPleaseWorklet: Boolean(options.rejectPitchPleaseWorklet) },
  );
}
