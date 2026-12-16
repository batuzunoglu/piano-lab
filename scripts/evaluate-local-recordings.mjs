#!/usr/bin/env node
/**
 * Evaluates local private WAV recordings (e.g. consented real-piano takes)
 * against both multi-engine Diagnostics replay and the actual song practice
 * controller (`replayRecordingThroughSongPractice`).
 *
 * Private audio under `benchmarks/recordings/` is gitignored and never uploaded.
 *
 * Usage:
 *   npm run evaluate:local -- [dirOrWavPath] [--piece ode|rep-11] [--hand all|R|L] [--out report.json]
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { analyze as analyzeWithPitchPlease } from "@markusstrasser/pitchplease";
import { createServer } from "vite";

const ROOT = resolve(import.meta.dirname, "..");

function parseArgs(argv) {
  let targetPath = join(ROOT, "benchmarks/recordings");
  let pieceId = "ode";
  let hand = "all";
  let outFile = null;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--piece" && argv[i + 1]) {
      pieceId = argv[++i];
    } else if (a === "--hand" && argv[i + 1]) {
      hand = argv[++i];
    } else if (a === "--out" && argv[i + 1]) {
      outFile = resolve(ROOT, argv[++i]);
    } else if (!a.startsWith("--")) {
      targetPath = resolve(process.cwd(), a);
    }
  }
  return { targetPath, pieceId, hand, outFile };
}

function collectWavs(p) {
  if (!existsSync(p)) return [];
  const st = statSync(p);
  if (st.isFile()) {
    return p.toLowerCase().endsWith(".wav") ? [p] : [];
  }
  const out = [];
  for (const entry of readdirSync(p, { withFileTypes: true })) {
    const full = join(p, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectWavs(full));
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".wav")) {
      out.push(full);
    }
  }
  return out.sort();
}

function labelsToExpectedEvents(labelsObj) {
  const events = [];
  let idx = 0;
  if (Array.isArray(labelsObj?.chords)) {
    for (const ch of labelsObj.chords) {
      if (Array.isArray(ch.midis) && typeof ch.onsetMs === "number") {
        events.push({
          stepIndex: idx++,
          label: ch.label ?? ch.midis.join("+"),
          kind: ch.midis.length > 1 ? "chord" : "single",
          midis: ch.midis,
          onsetMs: ch.onsetMs,
          offsetMs: ch.offsetMs ?? ch.onsetMs + 900,
        });
      }
    }
  }
  if (events.length === 0 && Array.isArray(labelsObj?.notes)) {
    for (const n of labelsObj.notes) {
      if (typeof n.midi === "number" && typeof n.onsetMs === "number") {
        events.push({
          stepIndex: idx++,
          label: String(n.midi),
          kind: "single",
          midis: [n.midi],
          onsetMs: n.onsetMs,
          offsetMs: n.offsetMs ?? n.onsetMs + 700,
        });
      }
    }
  }
  return events;
}

const args = parseArgs(process.argv.slice(2));
const wavFiles = collectWavs(args.targetPath);

if (wavFiles.length === 0) {
  console.log(
    `No local .wav recordings found under ${args.targetPath}.\n` +
      `Place consented private 16-bit PCM .wav files (and optional .labels.json sidecars)\n` +
      `under benchmarks/recordings/ or pass a directory/file path to evaluate locally.`,
  );
  process.exit(0);
}

const vite = await createServer({
  configFile: false,
  server: { middlewareMode: true, ws: false },
  appType: "custom",
});

try {
  const { decodeWav } = await vite.ssrLoadModule("/src/input/wav.ts");
  const { defaultCalibration } = await vite.ssrLoadModule("/src/input/calibration.ts");
  const { replayRecordingAcrossEngines, replayRecordingThroughSongPractice } =
    await vite.ssrLoadModule("/src/input/replayEngine.ts");
  const { pieces } = await vite.ssrLoadModule("/src/curriculum/index.ts");
  const { ACADEMY_REPERTOIRE } = await vite.ssrLoadModule("/src/curriculum/repertoire.ts");

  const piece =
    pieces.find((s) => s.id === args.pieceId) ??
    ACADEMY_REPERTOIRE.find((s) => s.id === args.pieceId);

  const report = [];
  for (const wavPath of wavFiles) {
    const wavBuf = readFileSync(wavPath);
    const decoded = decodeWav(wavBuf);
    const sidecarPath = join(
      dirname(wavPath),
      `${basename(wavPath, ".wav")}.labels.json`,
    );
    let expectedEvents = [];
    if (existsSync(sidecarPath)) {
      expectedEvents = labelsToExpectedEvents(
        JSON.parse(readFileSync(sidecarPath, "utf8")),
      );
    }

    const cal = defaultCalibration();
    const diagResults = await replayRecordingAcrossEngines(
      {
        samples: decoded.samples,
        sampleRate: decoded.sampleRate,
        expectedEvents,
      },
      {
        calibration: cal,
        analyzePitchPlease: (samples, rate) =>
          analyzeWithPitchPlease(samples, rate, { model: "piano" }),
      },
    );

    const songResults = [];
    if (piece) {
      for (const eng of ["dsp-harmonic-salience", "pitchplease-piano"]) {
        songResults.push(
          await replayRecordingThroughSongPractice(
            piece,
            args.hand,
            { samples: decoded.samples, sampleRate: decoded.sampleRate },
            {
              engine: eng,
              calibration: cal,
              analyzePitchPlease: (samples, rate) =>
                analyzeWithPitchPlease(samples, rate, { model: "piano" }),
            },
          ),
        );
      }
    }

    console.log(`\n=== ${wavPath} (${decoded.sampleRate} Hz, ${(decoded.samples.length / decoded.sampleRate).toFixed(2)}s) ===`);
    console.table(
      diagResults.map((r) => ({
        Engine: r.engine,
        F1: r.f1,
        ChordAcc: r.exactChordAccuracy,
        Missed: r.missedNotes,
        FalsePos: r.falsePositives,
        SustainGuard: r.sustainedSingleNoteGuard.status,
      })),
    );
    if (songResults.length > 0) {
      console.table(
        songResults.map((s) => ({
          Piece: `${s.pieceId}:${s.hand}`,
          Engine: s.engine,
          Accepted: `${s.acceptedGroups}/${s.totalGroups}`,
          Attempts: s.attempts,
          Ghosts: s.ghostMidisSeen.join(",") || "-",
        })),
      );
    }

    report.push({
      file: wavPath,
      sampleRate: decoded.sampleRate,
      durationSec: Number((decoded.samples.length / decoded.sampleRate).toFixed(2)),
      diagnostics: diagResults.map(({ timeline: _t, ...rest }) => rest),
      songPractice: songResults.map(({ trace: _tr, ...rest }) => rest),
    });
  }

  if (args.outFile) {
    mkdirSync(dirname(args.outFile), { recursive: true });
    writeFileSync(args.outFile, JSON.stringify({ generatedAt: new Date().toISOString(), report }, null, 2));
    console.log(`\nWrote local evaluation report to ${args.outFile}`);
  }
} finally {
  await vite.close();
}
