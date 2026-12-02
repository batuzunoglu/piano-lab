import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { createServer } from "vite";

const ROOT = resolve(import.meta.dirname, "..");

function createRng(seed = 1337) {
  let s = seed >>> 0;
  return () => {
    s = (1664525 * s + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function synthPianoLikeSequence(notes, totalSec, sampleRate, options = {}) {
  const { a4Hz = 440, noiseRms = 0, weakBassFundamental = true } = options;
  const nSamples = Math.round(totalSec * sampleRate);
  const out = new Float32Array(nSamples);
  const rng = createRng(42);

  for (const note of notes) {
    const f0 = a4Hz * 2 ** ((note.midi - 69) / 12);
    const startSample = Math.round((note.onsetMs / 1000) * sampleRate);
    const durSamples = Math.round(((note.durMs ?? 700) / 1000) * sampleRate);
    const amp = note.amp ?? 0.35;
    const decayTau = (note.decayMs ?? 420) / 1000;
    const isBass = note.midi < 48;
    const B = isBass ? 0.00018 : 0.00035;

    const partials = isBass && weakBassFundamental
      ? [0.22, 1.0, 0.72, 0.45, 0.28, 0.16]
      : [1.0, 0.65, 0.38, 0.22, 0.12, 0.06];

    for (let i = 0; i < durSamples && startSample + i < nSamples; i++) {
      const t = i / sampleRate;
      const attack = Math.min(1, i / (0.008 * sampleRate));
      const env = attack * Math.exp(-t / decayTau);
      let v = 0;
      for (let k = 1; k <= partials.length; k++) {
        const fk = k * f0 * Math.sqrt(1 + B * k * k);
        if (fk >= sampleRate * 0.45) break;
        v += partials[k - 1] * Math.sin(2 * Math.PI * fk * t);
      }
      out[startSample + i] += amp * env * (v / 1.8);
    }
  }

  if (noiseRms > 0) {
    for (let i = 0; i < nSamples; i++) {
      // Uniform [-1, 1] has variance 1/3 -> scale by sqrt(3) * noiseRms
      out[i] += (rng() * 2 - 1) * Math.sqrt(3) * noiseRms;
    }
  }

  return out;
}

function findMp3Decoder() {
  if (existsSync("/usr/bin/afconvert")) return "afconvert";
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return "ffmpeg";
  } catch {
    return null;
  }
}

function decodeMp3ToWav(decoder, mp3Path, wavPath) {
  if (decoder === "afconvert") {
    execFileSync("/usr/bin/afconvert", [
      "-f",
      "WAVE",
      "-d",
      "LEI16",
      mp3Path,
      wavPath,
    ]);
  } else {
    execFileSync(
      "ffmpeg",
      ["-y", "-loglevel", "error", "-i", mp3Path, "-ac", "1", wavPath],
      { stdio: "ignore" },
    );
  }
}

function mixSegment(target, source, startSample, maxSamples, gain = 1) {
  const len = Math.min(source.length, maxSamples, target.length - startSample);
  for (let i = 0; i < len; i++) {
    let fade = 1;
    if (i > len - 1200) fade = (len - i) / 1200;
    target[startSample + i] += source[i] * gain * fade;
  }
}

async function main() {
  const server = await createServer({
    root: ROOT,
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "silent",
  });

  const tempDir = mkdtempSync(join(tmpdir(), "piano-lab-bench-"));

  try {
    const benchmarkMod = await server.ssrLoadModule("/src/input/benchmark.ts");
    const wavMod = await server.ssrLoadModule("/src/input/wav.ts");
    const { evaluateRecording, aggregateMetrics } = benchmarkMod;
    const { decodeWav } = wavMod;

    const sampleRate = 48000;
    const recordings = [];

    // 1. Synthetic benchmark suite
    {
      const regMidis = [21, 28, 36, 48, 60, 69, 79, 88, 96, 108];
      const regNotes = regMidis.map((midi, idx) => ({
        midi,
        onsetMs: 120 + idx * 750,
        durMs: 550,
      }));
      recordings.push({
        id: "synth-registers",
        source: "synthetic",
        description:
          "Synthetic 88-key register sweep (A0–C8) with weak bass fundamentals",
        sampleRate,
        samples: synthPianoLikeSequence(regNotes, 8.2, sampleRate),
        notes: regNotes.map(({ midi, onsetMs, durMs }) => ({
          midi,
          onsetMs,
          offsetMs: onsetMs + durMs,
        })),
      });

      const dynNotes = [
        { midi: 48, onsetMs: 100, durMs: 550, amp: 0.05 },
        { midi: 60, onsetMs: 850, durMs: 550, amp: 0.75 },
        { midi: 72, onsetMs: 1600, durMs: 550, amp: 0.05 },
        { midi: 79, onsetMs: 2350, durMs: 550, amp: 0.75 },
      ];
      recordings.push({
        id: "synth-dynamics",
        source: "synthetic",
        description: "Quiet (pp) vs loud (ff) synthetic notes across registers",
        sampleRate,
        samples: synthPianoLikeSequence(dynNotes, 3.2, sampleRate),
        notes: dynNotes.map(({ midi, onsetMs, durMs }) => ({
          midi,
          onsetMs,
          offsetMs: onsetMs + durMs,
        })),
      });

      const repNotes = [0, 1, 2, 3].map((i) => ({
        midi: 60,
        onsetMs: 120 + i * 480,
        durMs: 950,
        decayMs: 650,
        amp: 0.36,
      }));
      recordings.push({
        id: "synth-repeated-sustain",
        source: "synthetic",
        description: "Repeated C4 attacks over overlapping decay tails",
        sampleRate,
        samples: synthPianoLikeSequence(repNotes, 2.8, sampleRate),
        notes: repNotes.map(({ midi, onsetMs }) => ({
          midi,
          onsetMs,
          offsetMs: onsetMs + 420,
        })),
      });

      const noisyNotes = [
        { midi: 48, onsetMs: 150, durMs: 600, amp: 0.25 },
        { midi: 64, onsetMs: 900, durMs: 600, amp: 0.25 },
        { midi: 67, onsetMs: 1650, durMs: 600, amp: 0.25 },
        { midi: 72, onsetMs: 2400, durMs: 600, amp: 0.25 },
      ];
      recordings.push({
        id: "synth-ambient-noise",
        source: "synthetic",
        description: "Synthetic notes with constant 0.008 RMS broadband ambient noise",
        sampleRate,
        samples: synthPianoLikeSequence(noisyNotes, 3.4, sampleRate, {
          noiseRms: 0.008,
        }),
        notes: noisyNotes.map(({ midi, onsetMs, durMs }) => ({
          midi,
          onsetMs,
          offsetMs: onsetMs + durMs,
        })),
      });

      const detunedNotes = [
        { midi: 57, onsetMs: 120, durMs: 550 },
        { midi: 60, onsetMs: 820, durMs: 550 },
        { midi: 69, onsetMs: 1520, durMs: 550 },
        { midi: 76, onsetMs: 2220, durMs: 550 },
      ];
      recordings.push({
        id: "synth-detuned-444",
        source: "synthetic",
        description: "Synthetic tones tuned to A4 = 444 Hz",
        sampleRate,
        a4Hz: 444,
        samples: synthPianoLikeSequence(detunedNotes, 3.1, sampleRate, {
          a4Hz: 444,
        }),
        notes: detunedNotes.map(({ midi, onsetMs, durMs }) => ({
          midi,
          onsetMs,
          offsetMs: onsetMs + durMs,
        })),
      });
    }

    // 2. TimGM6mb SoundFont suite (studio-rendered samples, NOT live microphone audio)
    const decoder = findMp3Decoder();
    let soundfontAvailable = false;
    if (decoder) {
      const sampleMidis = [24, 30, 36, 42, 48, 54, 60, 66, 72, 78, 84, 90, 96, 102];
      const decodedMap = new Map();
      let sfRate = 44100;
      for (const midi of sampleMidis) {
        const mp3Path = join(ROOT, "public/audio", `${midi}.mp3`);
        if (!existsSync(mp3Path)) continue;
        const wavPath = join(tempDir, `${midi}.wav`);
        decodeMp3ToWav(decoder, mp3Path, wavPath);
        const decoded = decodeWav(readFileSync(wavPath));
        sfRate = decoded.sampleRate;
        decodedMap.set(midi, decoded.samples);
      }

      if (decodedMap.size >= 10) {
        soundfontAvailable = true;

        // 2a. Isolated full-range samples (C1 to F#7)
        const scaleMidis = [24, 36, 48, 54, 60, 66, 72, 84, 96, 102].filter((m) =>
          decodedMap.has(m),
        );
        const scaleBuf = new Float32Array(Math.round((scaleMidis.length * 1.15 + 0.5) * sfRate));
        const scaleLabels = [];
        scaleMidis.forEach((m, idx) => {
          const onsetMs = 150 + idx * 1150;
          const startSample = Math.round((onsetMs / 1000) * sfRate);
          mixSegment(scaleBuf, decodedMap.get(m), startSample, Math.round(0.9 * sfRate), 0.9);
          scaleLabels.push({ midi: m, onsetMs, offsetMs: onsetMs + 900 });
        });
        recordings.push({
          id: "sf-isolated-range",
          source: "soundfont",
          description:
            "TimGM6mb SoundFont isolated samples from C1 (24) to F#7 (102)",
          sampleRate: sfRate,
          samples: scaleBuf,
          notes: scaleLabels,
        });

        // 2b. Repeated C4 attacks with overlapping decay tails
        if (decodedMap.has(60)) {
          const c4 = decodedMap.get(60);
          const repBuf = new Float32Array(Math.round(3.0 * sfRate));
          const repLabels = [];
          for (let i = 0; i < 4; i++) {
            const onsetMs = 120 + i * 520;
            const startSample = Math.round((onsetMs / 1000) * sfRate);
            mixSegment(repBuf, c4, startSample, Math.round(1.1 * sfRate), 0.85);
            repLabels.push({ midi: 60, onsetMs, offsetMs: onsetMs + 480 });
          }
          recordings.push({
            id: "sf-repeated-c4",
            source: "soundfont",
            description: "TimGM6mb C4 repeated strikes over overlapping decay tails",
            sampleRate: sfRate,
            samples: repBuf,
            notes: repLabels,
          });
        }

        // 2c. Overlapping sustain melody (C3 -> G3 -> C4 -> E4 -> G4 -> C5)
        const arpMidis = [48, 54, 60, 66, 72, 84].filter((m) => decodedMap.has(m));
        const arpBuf = new Float32Array(Math.round((arpMidis.length * 0.65 + 1.0) * sfRate));
        const arpLabels = [];
        arpMidis.forEach((m, idx) => {
          const onsetMs = 120 + idx * 600;
          const startSample = Math.round((onsetMs / 1000) * sfRate);
          mixSegment(arpBuf, decodedMap.get(m), startSample, Math.round(1.3 * sfRate), 0.85);
          arpLabels.push({ midi: m, onsetMs, offsetMs: onsetMs + 550 });
        });
        recordings.push({
          id: "sf-overlapping-tails",
          source: "soundfont",
          description: "TimGM6mb sequential notes with overlapping sustain tails",
          sampleRate: sfRate,
          samples: arpBuf,
          notes: arpLabels,
        });

        // 2d. Quiet low-register notes with subtle room-floor noise
        const lowMidis = [24, 30, 36, 42].filter((m) => decodedMap.has(m));
        const lowBuf = new Float32Array(Math.round((lowMidis.length * 1.15 + 0.5) * sfRate));
        const rng = createRng(99);
        for (let i = 0; i < lowBuf.length; i++) {
          lowBuf[i] = (rng() * 2 - 1) * Math.sqrt(3) * 0.002;
        }
        const lowLabels = [];
        lowMidis.forEach((m, idx) => {
          const onsetMs = 150 + idx * 1100;
          const startSample = Math.round((onsetMs / 1000) * sfRate);
          mixSegment(lowBuf, decodedMap.get(m), startSample, Math.round(0.85 * sfRate), 0.5);
          lowLabels.push({ midi: m, onsetMs, offsetMs: onsetMs + 850 });
        });
        recordings.push({
          id: "sf-quiet-bass",
          source: "soundfont",
          description: "TimGM6mb quiet bass samples (C1–F#2) with 0.002 RMS noise floor",
          sampleRate: sfRate,
          samples: lowBuf,
          notes: lowLabels,
        });
      }
    }

    // 3. Real WAV recordings in benchmarks/recordings/
    const recDir = join(ROOT, "benchmarks", "recordings");
    let realRecordingCount = 0;
    if (existsSync(recDir)) {
      const files = readdirSync(recDir).filter((f) => f.toLowerCase().endsWith(".wav"));
      for (const file of files) {
        const stem = basename(file, file.slice(file.lastIndexOf(".")));
        const labelPath = join(recDir, `${stem}.labels.json`);
        if (!existsSync(labelPath)) continue;
        const decoded = decodeWav(readFileSync(join(recDir, file)));
        const meta = JSON.parse(readFileSync(labelPath, "utf8"));
        if (!Array.isArray(meta.notes)) continue;
        realRecordingCount++;
        recordings.push({
          id: `real-${stem}`,
          source: "real-recording",
          description: meta.description ?? `Local WAV recording: ${file}`,
          sampleRate: decoded.sampleRate,
          samples: decoded.samples,
          notes: meta.notes,
          a4Hz: meta.a4Hz ?? 440,
        });
      }
    }

    const algorithms = ["yin-legacy", "mpm", "yin-harmonic"];
    const evaluations = [];
    for (const rec of recordings) {
      const thresholdRms = rec.id === "synth-ambient-noise" ? 0.025 : 0.007;
      // 1. Fair matched-frame comparison (identical 4096-sample window, 30 ms hop)
      for (const algorithm of algorithms) {
        evaluations.push(
          evaluateRecording(rec, {
            algorithm,
            windowSize: 4096,
            hopMs: 30,
            thresholdRms,
            comparisonMode: "matched-frame",
          }),
        );
      }
      // 2. Production-pipeline comparison (legacy 8192/65ms baseline vs new 4096/30ms default)
      evaluations.push(
        evaluateRecording(rec, {
          algorithm: "yin-legacy",
          windowSize: 8192,
          hopMs: 65,
          thresholdRms,
          comparisonMode: "production-pipeline",
        }),
      );
      evaluations.push(
        evaluateRecording(rec, {
          algorithm: "yin-harmonic",
          windowSize: 4096,
          hopMs: 30,
          thresholdRms,
          comparisonMode: "production-pipeline",
        }),
      );
    }

    const sources = ["synthetic"];
    if (soundfontAvailable) sources.push("soundfont");
    if (realRecordingCount > 0) sources.push("real-recording");

    const matchedFrameSummaries = [];
    const productionPipelineSummaries = [];
    for (const source of sources) {
      for (const algorithm of algorithms) {
        matchedFrameSummaries.push(
          aggregateMetrics(evaluations, source, algorithm, "matched-frame"),
        );
      }
      for (const algorithm of ["yin-legacy", "yin-harmonic"]) {
        productionPipelineSummaries.push(
          aggregateMetrics(
            evaluations,
            source,
            algorithm,
            "production-pipeline",
          ),
        );
      }
    }

    const report = {
      generatedAt: new Date().toISOString(),
      disclaimer:
        "Synthetic and TimGM6mb SoundFont evaluations are offline benchmarks; reported offlineDetectionLatency reflects window+hop+gate stabilization only and excludes real microphone/OS audio driver latency.",
      realRecordingsFound: realRecordingCount,
      realRecordingsNote:
        realRecordingCount === 0
          ? "No labeled real-piano WAV recordings found in benchmarks/recordings/. See benchmarks/README.md to record and label local samples."
          : `${realRecordingCount} local labeled WAV recording(s) evaluated.`,
      soundfontAvailable,
      matchedFrameSummaries,
      productionPipelineSummaries,
      perRecording: evaluations.map(
        ({ computeMsSamples: _c, offlineDetectionLatenciesMs: _l, ...rest }) =>
          rest,
      ),
    };

    const outPath = join(ROOT, "docs", "ACOUSTIC-BENCHMARK.json");
    writeFileSync(outPath, JSON.stringify(report, null, 2) + "\n");

    const formatRows = (list) =>
      list.map((s) => ({
        Source: s.source,
        Algorithm: `${s.algorithm} (${s.windowSize}/${s.hopMs}ms)`,
        Expected: s.totalExpected,
        Detected: s.totalDetected,
        "OnsetAcc": `${Math.round(s.onsetPitchAccuracy * 100)}%`,
        Precision: `${Math.round(s.eventPrecision * 100)}%`,
        Recall: `${Math.round(s.eventRecall * 100)}%`,
        OctaveErr: `${Math.round(s.octaveErrorRate * 100)}%`,
        Missed: s.missedNotes,
        Dupes: s.duplicateDetections,
        SpuriousFP: s.spuriousFalsePositives,
        "Compute p50/p95 (ms)": `${s.medianComputeMs}/${s.p95ComputeMs}`,
        "OfflineLatency p50/p95 (ms)":
          s.medianOfflineDetectionLatencyMs !== null
            ? `${s.medianOfflineDetectionLatencyMs}/${s.p95OfflineDetectionLatencyMs}`
            : "n/a",
      }));

    console.log("\n=== Matched-Frame Comparison (4096 samples / 30 ms hop) ===");
    console.table(formatRows(matchedFrameSummaries));
    console.log("\n=== Production-Pipeline Comparison (Legacy 8192/65ms vs New 4096/30ms) ===");
    console.table(formatRows(productionPipelineSummaries));
    console.log(`Saved full report to ${outPath}`);
    if (realRecordingCount === 0) {
      console.log(`Note: ${report.realRecordingsNote}`);
    }
  } finally {
    await server.close();
    rmSync(tempDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
