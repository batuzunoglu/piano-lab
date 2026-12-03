import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { createServer } from "vite";

const ROOT = resolve(import.meta.dirname, "..");

function createRng(seed = 2026) {
  let s = seed >>> 0;
  return () => {
    s = (1664525 * s + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function synthPolyphonicSequence(events, totalSec, sampleRate, options = {}) {
  const { a4Hz = 440, noiseRms = 0 } = options;
  const nSamples = Math.round(totalSec * sampleRate);
  const out = new Float32Array(nSamples);
  const rng = createRng(91);

  for (const ev of events) {
    const f0 = a4Hz * 2 ** ((ev.midi - 69) / 12);
    const startSample = Math.round((ev.onsetMs / 1000) * sampleRate);
    const durSamples = Math.round(((ev.durMs ?? 800) / 1000) * sampleRate);
    const amp = ev.amp ?? 0.2;
    const decayTau = (ev.decayMs ?? 480) / 1000;
    const B = ev.midi < 48 ? 0.00018 : 0.00035;
    const partials =
      ev.midi < 48
        ? [0.45, 1.0, 0.72, 0.45, 0.28, 0.16]
        : [1.0, 0.62, 0.36, 0.2, 0.11, 0.06];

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

function mixResampledSample(
  target,
  source,
  srcRate,
  dstRate,
  targetMidi,
  rootMidi,
  startSample,
  durSec,
  gain = 0.32,
) {
  const pitchRatio = 2 ** ((targetMidi - rootMidi) / 12);
  const step = (srcRate / dstRate) * pitchRatio;
  const maxFrames = Math.min(
    Math.round(durSec * dstRate),
    target.length - startSample,
  );
  for (let i = 0; i < maxFrames; i++) {
    const srcIdx = i * step;
    const i0 = Math.floor(srcIdx);
    if (i0 + 1 >= source.length) break;
    const frac = srcIdx - i0;
    const val = source[i0] * (1 - frac) + source[i0 + 1] * frac;
    let fade = 1;
    if (i > maxFrames - 1200) fade = (maxFrames - i) / 1200;
    target[startSample + i] += val * gain * fade;
  }
}

function buildChordCase(chords, spacingMs, durMs, sampleRate, options = {}) {
  const noteEvents = [];
  const labeledNotes = [];
  const labeledChords = [];
  chords.forEach((ch, idx) => {
    const onsetMs = 150 + idx * spacingMs;
    for (const midi of ch.midis) {
      noteEvents.push({
        midi,
        onsetMs,
        durMs,
        amp: ch.amp ?? 0.2,
        decayMs: ch.decayMs ?? 480,
      });
      labeledNotes.push({ midi, onsetMs, offsetMs: onsetMs + durMs });
    }
    labeledChords.push({
      midis: ch.midis,
      onsetMs,
      offsetMs: onsetMs + durMs,
      label: ch.label,
    });
  });
  const totalSec = (150 + chords.length * spacingMs + 400) / 1000;
  return {
    samples: synthPolyphonicSequence(noteEvents, totalSec, sampleRate, options),
    notes: labeledNotes,
    chords: labeledChords,
  };
}

async function main() {
  const server = await createServer({
    root: ROOT,
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "silent",
  });

  const tempDir = mkdtempSync(join(tmpdir(), "piano-lab-poly-"));

  try {
    const polyBenchMod = await server.ssrLoadModule(
      "/src/input/polyphonicBenchmark.ts",
    );
    const wavMod = await server.ssrLoadModule("/src/input/wav.ts");
    const {
      evaluatePolyphonicRecordingAsync,
      aggregatePolyphonicMetrics,
    } = polyBenchMod;
    const { decodeWav } = wavMod;

    const sampleRate = 48000;
    const recordings = [];

    // 1. Synthetic polyphonic suite
    {
      // 1a. Single-note harmonic isolation control (must NOT invent phantom played harmonics)
      const singles = buildChordCase(
        [
          { midis: [48], label: "C3 single" },
          { midis: [60], label: "C4 single" },
          { midis: [69], label: "A4 single" },
          { midis: [79], label: "G5 single" },
        ],
        850,
        620,
        sampleRate,
      );
      recordings.push({
        id: "synth-single-control",
        source: "synthetic",
        description:
          "Single-note control to verify harmonics are not counted as played chord tones",
        sampleRate,
        ...singles,
      });

      // 1b. Intervals (m3, M3, P4, P5, M6)
      const intervals = buildChordCase(
        [
          { midis: [60, 63], label: "m3 C4+Eb4" },
          { midis: [60, 64], label: "M3 C4+E4" },
          { midis: [60, 65], label: "P4 C4+F4" },
          { midis: [60, 67], label: "P5 C4+G4" },
          { midis: [60, 69], label: "M6 C4+A4" },
        ],
        900,
        680,
        sampleRate,
      );
      recordings.push({
        id: "synth-intervals",
        source: "synthetic",
        description: "Two-note intervals across C4 octave",
        sampleRate,
        ...intervals,
      });

      // 1c. Major/minor triads and inversions
      const triads = buildChordCase(
        [
          { midis: [60, 64, 67], label: "C maj root" },
          { midis: [64, 67, 72], label: "C/E 1st inv" },
          { midis: [67, 72, 76], label: "C/G 2nd inv" },
          { midis: [57, 60, 64], label: "A min root" },
          { midis: [65, 69, 72], label: "F maj root" },
          { midis: [55, 59, 62], label: "G maj root" },
        ],
        950,
        720,
        sampleRate,
      );
      recordings.push({
        id: "synth-triads-inversions",
        source: "synthetic",
        description: "Major/minor triads and inversions",
        sampleRate,
        ...triads,
      });

      // 1d. Octave/fifth collisions & 4-note chords
      const collisions = buildChordCase(
        [
          { midis: [48, 60], label: "Octave C3+C4" },
          { midis: [48, 55, 60], label: "Power chord C3+G3+C4" },
          { midis: [48, 60, 64, 67], label: "4-note C3+C4+E4+G4" },
          { midis: [60, 64, 67, 71], label: "Cmaj7" },
          { midis: [55, 59, 62, 65], label: "G7" },
        ],
        1050,
        780,
        sampleRate,
      );
      recordings.push({
        id: "synth-collisions-4note",
        source: "synthetic",
        description: "Octave/fifth collisions and 4-note seventh chords",
        sampleRate,
        ...collisions,
      });

      // 1e. Registers, dynamics (quiet/normal/loud), and ambient noise
      const dynNoise = buildChordCase(
        [
          { midis: [36, 40, 43], label: "Bass C2+E2+G2", amp: 0.2 },
          { midis: [72, 76, 79], label: "Treble C5+E5+G5", amp: 0.2 },
          { midis: [60, 64, 67], label: "Quiet triad", amp: 0.06 },
          { midis: [60, 64, 67], label: "Loud triad", amp: 0.38 },
        ],
        1000,
        720,
        sampleRate,
        { noiseRms: 0.008 },
      );
      recordings.push({
        id: "synth-registers-dynamics-noise",
        source: "synthetic",
        description:
          "Bass/treble triads, quiet/loud dynamics, and 0.008 RMS room noise",
        sampleRate,
        ...dynNoise,
      });

      // 1f. Overlapping sustain tails + repeated chord re-attack
      const repEvents = [
        // Overlapping arpeggio C4 -> E4 -> G4
        { midi: 60, onsetMs: 120, durMs: 1400, amp: 0.22, decayMs: 650 },
        { midi: 64, onsetMs: 420, durMs: 1100, amp: 0.22, decayMs: 650 },
        { midi: 67, onsetMs: 720, durMs: 800, amp: 0.22, decayMs: 650 },
        // Repeated C major chord strike over tail
        { midi: 60, onsetMs: 1900, durMs: 900, amp: 0.22, decayMs: 600 },
        { midi: 64, onsetMs: 1900, durMs: 900, amp: 0.22, decayMs: 600 },
        { midi: 67, onsetMs: 1900, durMs: 900, amp: 0.22, decayMs: 600 },
        { midi: 60, onsetMs: 2550, durMs: 750, amp: 0.25, decayMs: 500 },
        { midi: 64, onsetMs: 2550, durMs: 750, amp: 0.25, decayMs: 500 },
        { midi: 67, onsetMs: 2550, durMs: 750, amp: 0.25, decayMs: 500 },
      ];
      recordings.push({
        id: "synth-sustain-reattack",
        source: "synthetic",
        description:
          "Overlapping sustain arpeggio and repeated C major triad over ringing tail",
        sampleRate,
        samples: synthPolyphonicSequence(repEvents, 3.8, sampleRate),
        notes: repEvents.map((e) => ({
          midi: e.midi,
          onsetMs: e.onsetMs,
          offsetMs: e.onsetMs + e.durMs,
        })),
        chords: [
          { midis: [60, 64, 67], onsetMs: 1900, offsetMs: 2500, label: "C maj #1" },
          { midis: [60, 64, 67], onsetMs: 2550, offsetMs: 3300, label: "C maj #2" },
        ],
      });

      // 1g. Extreme 88-key register extremes (A0=21, C1=24, C7=96, C8=108) & 5-6 note chords
      const extreme6 = buildChordCase(
        [
          { midis: [21], label: "A0 extreme bass" },
          { midis: [24], label: "C1 bass" },
          { midis: [96], label: "C7 treble" },
          { midis: [108], label: "C8 extreme treble" },
          { midis: [48, 55, 60, 64, 67], label: "5-note C spread" },
          { midis: [48, 55, 60, 64, 67, 72], label: "6-note C two-hand" },
        ],
        1000,
        750,
        sampleRate,
      );
      recordings.push({
        id: "synth-extreme-registers-6note",
        source: "synthetic",
        description:
          "Full 88-key range extremes (A0..C8) and 5-6 note two-hand voicings",
        sampleRate,
        ...extreme6,
      });

      // 1h. Adversarial false-chord-acceptance tests
      const advEvents = [
        // Segment 1 (150ms): C minor instead of target C major
        { midi: 60, onsetMs: 150, durMs: 700, amp: 0.2 },
        { midi: 63, onsetMs: 150, durMs: 700, amp: 0.2 },
        { midi: 67, onsetMs: 150, durMs: 700, amp: 0.2 },
        // Segment 2 (1150ms): C major + extra F4 instead of target C major
        { midi: 60, onsetMs: 1150, durMs: 700, amp: 0.18 },
        { midi: 64, onsetMs: 1150, durMs: 700, amp: 0.18 },
        { midi: 65, onsetMs: 1150, durMs: 700, amp: 0.18 },
        { midi: 67, onsetMs: 1150, durMs: 700, amp: 0.18 },
        // Segment 3 (2150ms): Slow overlapping arpeggio (320ms spacing)
        { midi: 60, onsetMs: 2150, durMs: 1200, amp: 0.22, decayMs: 750 },
        { midi: 64, onsetMs: 2470, durMs: 900, amp: 0.22, decayMs: 750 },
        { midi: 67, onsetMs: 2790, durMs: 700, amp: 0.22, decayMs: 750 },
        // Segment 4 (3650ms): C major struck before transition at 3920ms, decaying across step 2
        { midi: 60, onsetMs: 3650, durMs: 850, amp: 0.22, decayMs: 650 },
        { midi: 64, onsetMs: 3650, durMs: 850, amp: 0.22, decayMs: 650 },
        { midi: 67, onsetMs: 3650, durMs: 850, amp: 0.22, decayMs: 650 },
      ];
      recordings.push({
        id: "synth-adversarial-chords",
        source: "synthetic",
        description:
          "Wrong chord, extra-note chord, slow overlapping arpeggio, and stale transition tail",
        sampleRate,
        samples: synthPolyphonicSequence(advEvents, 4.9, sampleRate),
        notes: advEvents.map((e) => ({
          midi: e.midi,
          onsetMs: e.onsetMs,
          offsetMs: e.onsetMs + e.durMs,
        })),
        chords: [],
        negativeChordTests: [
          {
            id: "wrong-cm-for-c",
            kind: "wrong-chord",
            targetMidis: [60, 64, 67],
            windowStartMs: 150,
            windowEndMs: 850,
            description: "C minor played against C major target",
          },
          {
            id: "extra-f4-for-c",
            kind: "extra-note",
            targetMidis: [60, 64, 67],
            windowStartMs: 1150,
            windowEndMs: 1850,
            description: "C4+E4+F4+G4 played against C major target",
          },
          {
            id: "slow-arp-for-c",
            kind: "arpeggio",
            targetMidis: [60, 64, 67],
            windowStartMs: 2150,
            windowEndMs: 3450,
            description: "Sequential 320ms-spaced C4->E4->G4 arpeggio against C major target",
          },
          {
            id: "stale-tail-transition",
            kind: "stale-transition",
            targetMidis: [60, 64, 67],
            windowStartMs: 3920,
            windowEndMs: 4550,
            transitionMs: 3920,
            description: "Sustained C major tail ringing across transition at 3920ms",
          },
        ],
      });
    }

    // 2. TimGM6mb SoundFont polyphonic suite (studio-rendered samples, NOT live mic audio)
    const decoder = findMp3Decoder();
    let soundfontAvailable = false;
    if (decoder) {
      const rootFor = (n) =>
        Math.max(21, Math.min(108, 21 + 3 * Math.round((n - 21) / 3)));
      const neededRoots = new Set();
      const sfSpecs = [
        {
          id: "sf-single-control",
          desc: "TimGM6mb single-note control (C3, C4, G4, C5)",
          chords: [
            { midis: [48], label: "C3" },
            { midis: [60], label: "C4" },
            { midis: [67], label: "G4" },
            { midis: [72], label: "C5" },
          ],
          spacingMs: 1100,
          durSec: 0.85,
        },
        {
          id: "sf-intervals-triads",
          desc: "TimGM6mb intervals, major/minor triads, and inversions",
          chords: [
            { midis: [60, 67], label: "P5 C4+G4" },
            { midis: [60, 64, 67], label: "C maj" },
            { midis: [64, 67, 72], label: "C/E 1st inv" },
            { midis: [57, 60, 64], label: "A min" },
            { midis: [65, 69, 72], label: "F maj" },
            { midis: [55, 59, 62], label: "G maj" },
          ],
          spacingMs: 1150,
          durSec: 0.9,
        },
        {
          id: "sf-collisions-4note",
          desc: "TimGM6mb octave collision, 4-note Cmaj7/G7, and bass triad",
          chords: [
            { midis: [48, 60], label: "C3+C4 octave" },
            { midis: [60, 64, 67, 71], label: "Cmaj7" },
            { midis: [55, 59, 62, 65], label: "G7" },
            { midis: [48, 52, 55], label: "C3 maj" },
          ],
          spacingMs: 1200,
          durSec: 0.95,
        },
      ];

      for (const spec of sfSpecs) {
        for (const ch of spec.chords) {
          for (const m of ch.midis) neededRoots.add(rootFor(m));
        }
      }

      const decodedRoots = new Map();
      let sfRate = 44100;
      for (const root of neededRoots) {
        const mp3Path = join(ROOT, "public/audio", `${root}.mp3`);
        if (!existsSync(mp3Path)) continue;
        const wavPath = join(tempDir, `${root}.wav`);
        decodeMp3ToWav(decoder, mp3Path, wavPath);
        const decoded = decodeWav(readFileSync(wavPath));
        sfRate = decoded.sampleRate;
        decodedRoots.set(root, decoded.samples);
      }

      if (decodedRoots.size >= neededRoots.size) {
        soundfontAvailable = true;
        for (const spec of sfSpecs) {
          const totalSec = (150 + spec.chords.length * spec.spacingMs + 500) / 1000;
          const buf = new Float32Array(Math.round(totalSec * sampleRate));
          const notes = [];
          const chords = [];
          spec.chords.forEach((ch, idx) => {
            const onsetMs = 150 + idx * spec.spacingMs;
            const startSample = Math.round((onsetMs / 1000) * sampleRate);
            const gain =
              ch.midis.length >= 4 ? 0.55 : ch.midis.length >= 2 ? 0.7 : 0.95;
            for (const m of ch.midis) {
              const r = rootFor(m);
              mixResampledSample(
                buf,
                decodedRoots.get(r),
                sfRate,
                sampleRate,
                m,
                r,
                startSample,
                spec.durSec,
                gain,
              );
              notes.push({
                midi: m,
                onsetMs,
                offsetMs: onsetMs + spec.durSec * 1000,
              });
            }
            chords.push({
              midis: ch.midis,
              onsetMs,
              offsetMs: onsetMs + spec.durSec * 1000,
              label: ch.label,
            });
          });
          recordings.push({
            id: spec.id,
            source: "soundfont",
            description: spec.desc,
            sampleRate,
            samples: buf,
            notes,
            chords,
          });
        }

        // SoundFont adversarial false-chord-acceptance recording
        const sfAdvEvents = [
          // 1. C minor played vs C major target
          { midi: 60, onsetMs: 150, durSec: 0.75, gain: 0.7 },
          { midi: 63, onsetMs: 150, durSec: 0.75, gain: 0.7 },
          { midi: 67, onsetMs: 150, durSec: 0.75, gain: 0.7 },
          // 2. Extra F4 played vs C major target
          { midi: 60, onsetMs: 1150, durSec: 0.75, gain: 0.55 },
          { midi: 64, onsetMs: 1150, durSec: 0.75, gain: 0.55 },
          { midi: 65, onsetMs: 1150, durSec: 0.75, gain: 0.55 },
          { midi: 67, onsetMs: 1150, durSec: 0.75, gain: 0.55 },
          // 3. Sequential arpeggio C4 -> E4 -> G4 at 320ms steps
          { midi: 60, onsetMs: 2150, durSec: 1.25, gain: 0.7 },
          { midi: 64, onsetMs: 2470, durSec: 0.95, gain: 0.7 },
          { midi: 67, onsetMs: 2790, durSec: 0.75, gain: 0.7 },
          // 4. Stale chord ringing past simulated transition at 3950ms
          { midi: 60, onsetMs: 3650, durSec: 0.9, gain: 0.7 },
          { midi: 64, onsetMs: 3650, durSec: 0.9, gain: 0.7 },
          { midi: 67, onsetMs: 3650, durSec: 0.9, gain: 0.7 },
        ];
        const advNeeded = new Set(sfAdvEvents.map((e) => rootFor(e.midi)));
        for (const r of advNeeded) {
          if (!decodedRoots.has(r)) {
            const mp3Path = join(ROOT, "public/audio", `${r}.mp3`);
            if (existsSync(mp3Path)) {
              const wavPath = join(tempDir, `${r}.wav`);
              decodeMp3ToWav(decoder, mp3Path, wavPath);
              decodedRoots.set(r, decodeWav(readFileSync(wavPath)).samples);
            }
          }
        }
        const sfAdvBuf = new Float32Array(Math.round(5.0 * sampleRate));
        for (const ev of sfAdvEvents) {
          const r = rootFor(ev.midi);
          mixResampledSample(
            sfAdvBuf,
            decodedRoots.get(r),
            sfRate,
            sampleRate,
            ev.midi,
            r,
            Math.round((ev.onsetMs / 1000) * sampleRate),
            ev.durSec,
            ev.gain,
          );
        }
        recordings.push({
          id: "sf-adversarial-chords",
          source: "soundfont",
          description:
            "TimGM6mb wrong chord, extra-note chord, slow overlapping arpeggio, and stale tail across transition",
          sampleRate,
          samples: sfAdvBuf,
          notes: sfAdvEvents.map((e) => ({
            midi: e.midi,
            onsetMs: e.onsetMs,
            offsetMs: e.onsetMs + e.durSec * 1000,
          })),
          chords: [],
          negativeChordTests: [
            {
              id: "sf-wrong-cm",
              kind: "wrong-chord",
              targetMidis: [60, 64, 67],
              windowStartMs: 150,
              windowEndMs: 850,
              description: "C minor played against C major target",
            },
            {
              id: "sf-extra-f4",
              kind: "extra-note",
              targetMidis: [60, 64, 67],
              windowStartMs: 1150,
              windowEndMs: 1850,
              description: "C4+E4+F4+G4 played against C major target",
            },
            {
              id: "sf-slow-arp",
              kind: "arpeggio",
              targetMidis: [60, 64, 67],
              windowStartMs: 2150,
              windowEndMs: 3450,
              description: "Sequential 320ms-spaced C4->E4->G4 arpeggio",
            },
            {
              id: "sf-stale-tail",
              kind: "stale-transition",
              targetMidis: [60, 64, 67],
              windowStartMs: 3950,
              windowEndMs: 4600,
              transitionMs: 3950,
              description: "Sustained C major tail across step transition",
            },
          ],
        });
      }
    }

    // 3. Real acoustic polyphonic WAVs in benchmarks/recordings/polyphonic/
    const realDir = join(ROOT, "benchmarks", "recordings", "polyphonic");
    let realRecordingCount = 0;
    if (existsSync(realDir)) {
      const files = readdirSync(realDir).filter((f) =>
        f.toLowerCase().endsWith(".wav"),
      );
      for (const file of files) {
        const stem = basename(file, file.slice(file.lastIndexOf(".")));
        const labelPath = join(realDir, `${stem}.labels.json`);
        if (!existsSync(labelPath)) continue;
        const decoded = decodeWav(readFileSync(join(realDir, file)));
        const meta = JSON.parse(readFileSync(labelPath, "utf8"));
        if (!Array.isArray(meta.notes)) continue;
        realRecordingCount++;
        recordings.push({
          id: `real-${stem}`,
          source: "real-recording",
          description: meta.description ?? `Local polyphonic WAV: ${file}`,
          sampleRate: decoded.sampleRate,
          samples: decoded.samples,
          notes: meta.notes,
          chords: Array.isArray(meta.chords) ? meta.chords : [],
          negativeChordTests: Array.isArray(meta.negativeChordTests)
            ? meta.negativeChordTests
            : [],
          a4Hz: meta.a4Hz ?? 440,
        });
      }
    }

    const detectors = [
      "monophonic",
      "experimental-polyphonic",
      "pitchplease-piano",
    ];
    const evaluations = [];
    for (const rec of recordings) {
      const thresholdRms =
        rec.id === "synth-registers-dynamics-noise" ? 0.024 : 0.007;
      for (const detector of detectors) {
        evaluations.push(
          await evaluatePolyphonicRecordingAsync(rec, {
            detector,
            windowSize: 4096,
            hopMs: 30,
            thresholdRms,
          }),
        );
      }
    }

    const sources = ["synthetic"];
    if (soundfontAvailable) sources.push("soundfont");
    if (realRecordingCount > 0) sources.push("real-recording");

    const summaries = [];
    for (const source of sources) {
      for (const detector of detectors) {
        summaries.push(aggregatePolyphonicMetrics(evaluations, source, detector));
      }
    }

    const ppAssetRel = [
      "pitchplease.js",
      "engine/worklet.js",
      "engine/incport.wasm",
      "engine/incport-relaxed.wasm",
      "models/piano.bin",
    ];
    const ppAssetBytes = Object.fromEntries(
      ppAssetRel.map((rel) => {
        const p = join(ROOT, "node_modules/@markusstrasser/pitchplease", rel);
        return [rel, existsSync(p) ? statSync(p).size : 0];
      }),
    );

    const report = {
      generatedAt: new Date().toISOString(),
      disclaimer:
        "Offline synthetic and TimGM6mb SoundFont polyphonic benchmarks use equivalent onset tracking and SimultaneousChordGate criteria. Offline detection latency excludes hardware mic/OS driver latency. Real physical piano performance remains UNTESTED until labeled WAV recordings are supplied.",
      bundleAndAssetFootprint: {
        dspZeroDependencyBytes: 0,
        pitchpleasePackageJsBytes: ppAssetBytes["pitchplease.js"],
        pitchpleaseRuntimeAssetsTotalBytes:
          ppAssetBytes["engine/worklet.js"] +
          ppAssetBytes["engine/incport.wasm"] +
          ppAssetBytes["engine/incport-relaxed.wasm"] +
          ppAssetBytes["models/piano.bin"],
        pitchpleaseAssetBreakdownBytes: ppAssetBytes,
      },
      targetGates: {
        realPianoNoteF1Target: 0.85,
        p95LatencyMsTarget: 200,
        realPianoStatus: "UNTESTED (0 labeled physical piano recordings)",
      },
      realRecordingsFound: realRecordingCount,
      soundfontAvailable,
      summaries,
      perRecording: evaluations.map(
        ({ computeMsSamples: _c, offlineDetectionLatenciesMs: _l, ...rest }) =>
          rest,
      ),
    };

    const outPath = join(ROOT, "docs", "POLYPHONIC-BENCHMARK.json");
    writeFileSync(outPath, JSON.stringify(report, null, 2) + "\n");

    console.log(
      "\n=== Piano Lab Polyphonic Benchmark Comparison ===",
    );
    console.table(
      summaries.map((s) => ({
        Source: s.source,
        Detector: s.detector,
        "Note P/R/F1": `${Math.round(s.notePrecision * 100)}%/${Math.round(s.noteRecall * 100)}%/${s.noteF1}`,
        OctErr: `${Math.round(s.octaveErrorRate * 100)}%`,
        "Chord Acc/Tot": `${Math.round(s.chordAccuracy * 100)}% (${s.chordExactMatches}/${s.totalExpectedChords})`,
        "False Chord Acc": `${s.falseChordAcceptances}/${s.totalNegativeChordTests}`,
        "CPU %RT": `${s.cpuPercentRealtime}%`,
        "Mean ms/frame": s.meanComputeMsPerFrame,
        "Compute p50/p95 (ms)":
          s.medianComputeMs !== null && s.p95ComputeMs !== null
            ? `${s.medianComputeMs}/${s.p95ComputeMs}`
            : "n/a (batch)",
        "OfflineLatency p50/p95 (ms)":
          s.medianOfflineDetectionLatencyMs !== null
            ? `${s.medianOfflineDetectionLatencyMs}/${s.p95OfflineDetectionLatencyMs}`
            : "n/a",
      })),
    );
    console.log("\n=== Per-Recording Note F1 & Chord Breakdown ===");
    console.table(
      evaluations
        .filter((e) => e.detector !== "monophonic")
        .map((e) => ({
          Source: e.source,
          Recording: e.id,
          Detector: e.detector,
          NoteF1: e.noteF1,
          OctErr: `${Math.round(e.octaveErrorRate * 100)}%`,
          ChordAcc:
            e.totalExpectedChords > 0
              ? `${e.chordExactMatches}/${e.totalExpectedChords}`
              : "-",
          FalseAcc:
            e.totalNegativeChordTests > 0
              ? `${e.falseChordAcceptances}/${e.totalNegativeChordTests}`
              : "-",
          "CPU%": e.cpuPercentRealtime,
        })),
    );
    console.log(`Saved full report to ${outPath}`);
  } finally {
    await server.close();
    rmSync(tempDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
