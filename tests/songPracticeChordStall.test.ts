import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { analyze as analyzeWithPitchPlease } from "@markusstrasser/pitchplease";
import { pieces } from "../src/curriculum";
import { ACADEMY_REPERTOIRE } from "../src/curriculum/repertoire";
import { defaultCalibration } from "../src/input/calibration";
import { midiToFrequency } from "../src/input/pitch";
import {
  computePitchBandEnergy,
  detectPolyphonicFrame,
  PolyphonicNoteTracker,
} from "../src/input/polyphonicDsp";
import type { DetectedPitch } from "../src/input/polyphony";
import { defaultRecognitionConfig } from "../src/input/recognitionConfig";
import { decodeWav, type DecodedWav } from "../src/input/wav";
import { selectEvents } from "../src/practice";
import { SimultaneousChordGate } from "../src/practice/chordFeedback";
import {
  applySimultaneousGateDecision,
  buildPracticeTimeline,
  evaluateSingleGroupNote,
  initialGroupPractice,
  pruneCarryoverHeldMidis,
  recordRejectedGateExtraAttempt,
} from "../src/practice/groups";
import { buildPracticePresentationSnapshot } from "../src/practice/presentation";
import {
  PracticeTraceBuffer,
  type PracticeTraceEntry,
} from "../src/practice/trace";

const ROOT = resolve(import.meta.dirname, "..");

function findDecoder(): "afconvert" | "ffmpeg" | null {
  if (existsSync("/usr/bin/afconvert")) return "afconvert";
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return "ffmpeg";
  } catch {
    return null;
  }
}

function normalizePeak(samples: Float32Array, targetPeak = 0.7): Float32Array {
  let max = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i]);
    if (a > max) max = a;
  }
  if (max <= 1e-6) return samples;
  const scale = targetPeak / max;
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = samples[i] * scale;
  return out;
}

function rootFor(midi: number): number {
  return Math.max(21, Math.min(108, Math.round(midi / 3) * 3));
}

interface FixtureNote {
  midi: number;
  onsetMs: number;
  durMs: number;
  gain?: number;
}

function synthHarmonicFixture(
  notes: FixtureNote[],
  totalSec: number,
  sampleRate = 48000,
): Float32Array {
  const out = new Float32Array(Math.round(totalSec * sampleRate));
  const weights = [1, 0.55, 0.3, 0.16];
  for (const n of notes) {
    const start = Math.round((n.onsetMs / 1000) * sampleRate);
    const len = Math.round((n.durMs / 1000) * sampleRate);
    const f0 = midiToFrequency(n.midi, 440);
    const amp = (n.gain ?? 0.35) * 0.42;
    for (let i = 0; i < len && start + i < out.length; i++) {
      const t = i / sampleRate;
      const env = Math.min(1, t / 0.008) * Math.exp(-t / 0.65);
      let s = 0;
      for (let k = 0; k < weights.length; k++) {
        s += weights[k] * Math.sin(2 * Math.PI * f0 * (k + 1) * t);
      }
      out[start + i] += amp * env * s;
    }
  }
  return out;
}

function mixSample(
  out: Float32Array,
  src: Float32Array,
  srcRate: number,
  dstRate: number,
  targetMidi: number,
  rootMidi: number,
  startSec: number,
  durSec: number,
  gain: number,
): void {
  const step = (srcRate / dstRate) * 2 ** ((targetMidi - rootMidi) / 12);
  const start = Math.round(startSec * dstRate);
  const len = Math.min(Math.round(durSec * dstRate), out.length - start);
  for (let i = 0; i < len; i++) {
    const idx = i * step;
    const i0 = Math.floor(idx);
    if (i0 + 1 >= src.length) break;
    const frac = idx - i0;
    let fade = 1;
    if (i > len - 1200) fade = (len - i) / 1200;
    if (i < 96) fade = Math.min(fade, i / 96);
    out[start + i] += (src[i0] * (1 - frac) + src[i0 + 1] * frac) * gain * fade;
  }
}

const decoder = findDecoder();
const tempDir = decoder ? mkdtempSync(join(tmpdir(), "piano-lab-i13-")) : null;
const sampleBank = new Map<number, DecodedWav>();

function getSample(midi: number): DecodedWav | null {
  if (!decoder || !tempDir) return null;
  const root = rootFor(midi);
  if (sampleBank.has(root)) return sampleBank.get(root)!;
  const mp3 = join(ROOT, "public/audio", `${root}.mp3`);
  if (!existsSync(mp3)) return null;
  const wav = join(tempDir, `${root}.wav`);
  if (decoder === "afconvert") {
    execFileSync("/usr/bin/afconvert", [
      "-f",
      "WAVE",
      "-d",
      "LEI16",
      mp3,
      wav,
    ]);
  } else {
    execFileSync(
      "ffmpeg",
      ["-y", "-loglevel", "error", "-i", mp3, "-ac", "1", "-c:a", "pcm_s16le", wav],
      { stdio: "ignore" },
    );
  }
  const decoded = decodeWav(readFileSync(wav));
  const normalized = {
    ...decoded,
    samples: normalizePeak(decoded.samples, 0.7),
  };
  sampleBank.set(root, normalized);
  return normalized;
}

function buildAudioFixture(
  notes: FixtureNote[],
  totalSec: number,
  sampleRate = 48000,
): { samples: Float32Array; source: "soundfont" | "synthetic" } {
  if (decoder && notes.every((n) => getSample(n.midi) !== null)) {
    const out = new Float32Array(Math.round(totalSec * sampleRate));
    for (const n of notes) {
      const s = getSample(n.midi)!;
      mixSample(
        out,
        s.samples,
        s.sampleRate,
        sampleRate,
        n.midi,
        rootFor(n.midi),
        n.onsetMs / 1000,
        n.durMs / 1000,
        n.gain ?? 0.35,
      );
    }
    return { samples: out, source: "soundfont" };
  }
  return {
    samples: synthHarmonicFixture(notes, totalSec, sampleRate),
    source: "synthetic",
  };
}

function computeRms(buf: Float32Array): number {
  let sq = 0;
  for (let i = 0; i < buf.length; i++) sq += buf[i] * buf[i];
  return Math.sqrt(sq / (buf.length || 1));
}

async function runSongPipeline(options: {
  pieceId: string;
  events: Parameters<typeof selectEvents>[0];
  hand?: "all" | "R" | "L";
  maxGroups: number;
  samples: Float32Array;
  sampleRate?: number;
  engine: "dsp-harmonic-salience" | "pitchplease-piano";
  hopMs?: number;
  injectOneFrameFlicker?: boolean;
}) {
  const sr = options.sampleRate ?? 48000;
  const hopMs = options.hopMs ?? 33.333;
  const cal = defaultCalibration();
  const cfg = defaultRecognitionConfig();
  const { groups } = buildPracticeTimeline(
    selectEvents(options.events, options.hand ?? "all"),
  );
  const targetGroups = groups.slice(0, options.maxGroups);
  const tracker = new PolyphonicNoteTracker();
  const gate = new SimultaneousChordGate();
  const traceBuf = new PracticeTraceBuffer(500);
  let state = initialGroupPractice("wait");
  let lastRejectedKey: string | null = null;
  let armedFlicker = false;
  let flickerDone = false;

  const minConfidence =
    options.engine === "pitchplease-piano"
      ? cfg.pitchPleaseMinConfidence
      : cfg.dspMinConfidence;

  const evalFrame = (
    timeMs: number,
    rawNotes: DetectedPitch[],
    activeInput: DetectedPitch[],
    onsets: DetectedPitch[],
    releases: number[],
  ) => {
    const g = targetGroups[state.position];
    if (!g || state.completed) return;

    let activeNotes = activeInput;
    if (
      options.injectOneFrameFlicker &&
      !flickerDone &&
      state.position === 0 &&
      activeNotes.some((n) => n.midi === 48 && !n.retained) &&
      activeNotes.some((n) => n.midi === 64 && !n.retained)
    ) {
      if (armedFlicker) {
        activeNotes = activeNotes.map((n) =>
          n.midi === 64 ? { ...n, retained: true } : n,
        );
        flickerDone = true;
      } else {
        armedFlicker = true;
      }
    }

    const pruned = pruneCarryoverHeldMidis(
      state.carryoverHeldMidis,
      activeNotes.map((n) => n.midi),
      releases,
    );
    if (pruned !== state.carryoverHeldMidis) {
      state = { ...state, carryoverHeldMidis: pruned };
    }

    const ev = gate.evaluate(g.midis, activeNotes, timeMs, {
      minConfidence,
      maxOnsetSpreadMs: cfg.maxOnsetSpreadMs,
      minHoldFrames: cfg.minHoldFrames,
      minHoldMs: g.midis.length === 1 ? cfg.singleNoteMinHoldMs : cfg.minHoldMs,
      ignoreSustainedTailExtra: cfg.ignoreSustainedTailExtra,
      sustainedTailGraceMs: cfg.sustainedTailGraceMs,
      allowedSustainedMidis: g.sustainedMidis,
    });

    if (ev.reason === "idle") {
      lastRejectedKey = null;
      if (state.wrongMidis.length > 0) state = { ...state, wrongMidis: [] };
    } else if (ev.reason === "extra" && ev.freshExtraMidis.length > 0) {
      const rej = recordRejectedGateExtraAttempt(
        state,
        g.index,
        activeNotes,
        ev.freshExtraMidis,
        lastRejectedKey,
      );
      lastRejectedKey = rej.nextAttemptKey;
      state = rej.state;
    } else if (state.wrongMidis.length > 0) {
      state = { ...state, wrongMidis: [] };
    }

    const posBefore = state.position;
    const accBefore = [...state.acceptedGroups];
    let posAfter = posBefore;
    let accAfter = accBefore;

    if (ev.accepted) {
      const matchedEntries = activeNotes.filter((d) =>
        ev.analysis.matched.includes(d.midi),
      );
      const maxOnset = Math.max(
        ...matchedEntries
          .map((d) => d.onsetMs)
          .filter((t): t is number => typeof t === "number"),
        timeMs,
      );
      const acceptedEnergies: Record<number, number> = {};
      for (const d of matchedEntries) {
        if (typeof d.energy === "number" && d.energy > 0) {
          acceptedEnergies[d.midi] = d.energy;
        }
      }
      const { state: next, progressed } = applySimultaneousGateDecision(
        state,
        targetGroups,
        ev,
        "microphone",
        { mode: "wait" },
      );
      state = next;
      posAfter = next.position;
      accAfter = [...next.acceptedGroups];
      if (progressed) {
        lastRejectedKey = null;
        gate.advanceGroup(
          timeMs,
          ev.acceptedAttackIds,
          ev.acceptedFallbackKeys,
          maxOnset,
          acceptedEnergies,
        );
      }
    }

    if (rawNotes.length > 0 || activeNotes.length > 0 || ev.accepted) {
      const entry: PracticeTraceEntry = {
        timeMs: Math.round(timeMs),
        phase: ev.accepted ? "accept" : "gate",
        pieceId: options.pieceId,
        engineRequested: options.engine,
        engineActive: options.engine,
        engineState: "active",
        blockReason: null,
        rawCandidates: rawNotes.map((n) => ({
          midi: n.midi,
          confidence: Math.round(n.confidence * 1000) / 1000,
          energy: n.energy,
        })),
        trackedActive: activeNotes.map((n) => ({
          midi: n.midi,
          confidence: Math.round(n.confidence * 1000) / 1000,
          onsetMs: n.onsetMs,
          attackId: n.attackId,
          retained: n.retained,
          energy: n.energy,
        })),
        onsets: onsets.map((o) => o.midi),
        releases,
        gateReason: ev.reason,
        groupIndex: g.index,
        expectedGroupId: g.index,
        expectedMidis: g.midis,
        allowedSustainedMidis: g.sustainedMidis,
        missingMidis: ev.analysis.missing,
        freshExtraMidis: ev.freshExtraMidis,
        sustainedTailMidis: ev.sustainedTailMidis,
        tentativeExtraMidis: ev.tentativeExtraMidis,
        onsetSpreadMs: ev.onsetSpreadMs,
        holdFrames: ev.holdFrames,
        holdElapsedMs: ev.holdElapsedMs,
        consumedAttackIds: ev.consumedAttackIds,
        statePositionBefore: posBefore,
        statePositionAfter: posAfter,
        acceptedGroupIdsBefore: accBefore,
        acceptedGroupIdsAfter: accAfter,
        accepted: ev.accepted,
        renderedTargetMidis: g.midis,
        renderedAcceptedCount: accAfter.length,
        renderedWrongMidis: ev.freshExtraMidis,
        guardExit: null,
      };
      traceBuf.record(entry);
    }
  };

  if (options.engine === "pitchplease-piano") {
    const ppFrames = await analyzeWithPitchPlease(options.samples, sr, {
      model: "piano",
    });
    const effectiveMinRms = cal.thresholdRms * cfg.pitchPleaseRmsGateFactor;
    const floorBypassMin = Math.max(0.0008, cal.noiseFloorRms * 1.15);
    for (const pf of ppFrames) {
      const timeMs = pf.emitTime * 1000;
      const centerIdx = Math.min(
        options.samples.length,
        Math.max(0, Math.round((timeMs / 1000) * sr)),
      );
      const chunk = options.samples.subarray(
        Math.max(0, centerIdx - 2048),
        centerIdx,
      );
      const rms = computeRms(chunk);
      const raw: DetectedPitch[] = pf.notes
        .filter((n) => n.midi >= 21 && n.midi <= 108)
        .map((n) => ({
          midi: n.midi,
          frequencyHz: midiToFrequency(n.midi, cal.a4Hz),
          cents: 0,
          confidence: n.prob,
          onsetLikely: false,
          energy:
            chunk.length >= 64
              ? computePitchBandEnergy(chunk, sr, n.midi, cal.a4Hz)
              : undefined,
        }));
      const gated = raw.filter(
        (n) =>
          rms >= effectiveMinRms ||
          (n.confidence >= cfg.pitchPleaseBypassRmsProb && rms >= floorBypassMin),
      );
      const tracked = tracker.feed(gated, rms, timeMs, effectiveMinRms, {
        minStableFrames: cfg.minStableFrames,
        minReleaseFrames: cfg.minReleaseFrames,
        minReleaseMs: cfg.minReleaseMs,
        reAttackCooldownMs: cfg.reAttackCooldownMs,
        reAttackDipRatio: cfg.reAttackDipRatio,
        reAttackSurgeRatio: cfg.reAttackSurgeRatio,
        bypassGlobalRmsConfidence: cfg.pitchPleaseBypassRmsProb,
      });
      evalFrame(timeMs, raw, tracked.active, tracked.onsets, tracked.released);
    }
  } else {
    const hopSamples = Math.max(128, Math.round((hopMs / 1000) * sr));
    for (let start = 0; start + 4096 <= options.samples.length; start += hopSamples) {
      const chunk = options.samples.subarray(start, start + 4096);
      const timeMs = ((start + 4096) / sr) * 1000;
      const rms = computeRms(chunk);
      const res =
        rms < cal.thresholdRms
          ? { notes: [] }
          : detectPolyphonicFrame(chunk, sr, {
              a4Hz: cal.a4Hz,
              minRms: cal.thresholdRms,
            });
      const tracked = tracker.feed(res.notes, rms, timeMs, cal.thresholdRms, {
        minStableFrames: cfg.minStableFrames,
        minReleaseFrames: cfg.minReleaseFrames,
        minReleaseMs: cfg.minReleaseMs,
        reAttackCooldownMs: cfg.reAttackCooldownMs,
        reAttackDipRatio: cfg.reAttackDipRatio,
        reAttackSurgeRatio: cfg.reAttackSurgeRatio,
      });
      evalFrame(
        timeMs,
        res.notes,
        tracked.active,
        tracked.onsets,
        tracked.released,
      );
    }
  }

  return { state, trace: traceBuf.getEntries(), groups: targetGroups };
}

afterAll(() => {
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

describe("Issue #13 regressions: simultaneous note acceptance without stalling", () => {
  const ode = pieces.find((p) => p.id === "ode")!;
  const rep11 = ACADEMY_REPERTOIRE.find((p) => p.id === "rep-11")!;
  const frere = pieces.find((p) => p.id === "frere")!;
  const london = pieces.find((p) => p.id === "london")!;

  it("never accumulates matchedMidis for multi-note groups in explicit monophonic mic mode", () => {
    const groups = buildPracticeTimeline(selectEvents(ode.events, "all")).groups;
    let state = initialGroupPractice("wait");
    state = evaluateSingleGroupNote(state, groups, 48, "microphone", {
      mode: "wait",
      allowArpeggioFallback: false,
    });
    state = evaluateSingleGroupNote(state, groups, 64, "microphone", {
      mode: "wait",
      allowArpeggioFallback: false,
    });
    expect(state.position).toBe(0);
    expect(state.acceptedGroups).toEqual([]);
    expect(state.matchedMidis).toEqual([]);
    expect(state.wrongMidis).toEqual([]);
  });

  it("prevents spurious held-bass re-attacks during melody onset bleed and allows genuine restrikes", () => {
    const tracker = new PolyphonicNoteTracker();
    const mk = (midi: number, energy: number, confidence = 0.92): DetectedPitch => ({
      midi,
      frequencyHz: midiToFrequency(midi, 440),
      cents: 0,
      confidence,
      onsetLikely: false,
      energy,
    });

    // Establish sustained C3 (energy 0.06)
    tracker.feed([mk(48, 0.06)], 0.08, 0);
    const init = tracker.feed([mk(48, 0.06)], 0.08, 30);
    const c3Id = init.active[0].attackId;

    // Bass decays to 0.0094, then melody E4 strikes at t=900 causing minor bass ripple to 0.0145 (< 0.65 * 0.06)
    tracker.feed([mk(48, 0.0094)], 0.015, 600);
    tracker.feed([mk(48, 0.01), mk(64, 0.05)], 0.06, 900);
    const afterMelody = tracker.feed([mk(48, 0.0145), mk(64, 0.05)], 0.08, 930);
    const c3After = afterMelody.active.find((n) => n.midi === 48);
    expect(c3After?.attackId).toBe(c3Id);
    expect(afterMelody.onsets.some((o) => o.midi === 48)).toBe(false);

    // Genuine strong restrike of C3 (0.055 >= 0.42 * 0.06 and > 1.5 * 0.0094) DOES mint a fresh attackId
    const restrike = tracker.feed([mk(48, 0.055)], 0.09, 1200);
    const c3Restruck = restrike.active.find((n) => n.midi === 48);
    expect(c3Restruck?.attackId).not.toBe(c3Id);
    expect(restrike.onsets.some((o) => o.midi === 48)).toBe(true);
  });

  it("bridges a single brief retained flicker during hold without accepting on the retained frame", () => {
    const gate = new SimultaneousChordGate();
    const live = (midi: number, attackId: number): DetectedPitch => ({
      midi,
      frequencyHz: midiToFrequency(midi, 440),
      cents: 0,
      confidence: 0.92,
      onsetLikely: false,
      onsetMs: 100,
      attackId,
      retained: false,
    });

    // Frame 1 (live): enter holding (holdFrames=1)
    const d1 = gate.evaluate([48, 64], [live(48, 1), live(64, 2)], 100, {
      minConfidence: 0.58,
      minHoldFrames: 2,
      minHoldMs: 30,
    });
    expect(d1.reason).toBe("holding");
    expect(d1.holdFrames).toBe(1);

    // Frame 2 (1 target retained flicker): stays holding, does NOT reset to missing, does NOT accept
    const d2 = gate.evaluate(
      [48, 64],
      [live(48, 1), { ...live(64, 2), retained: true }],
      133,
      { minConfidence: 0.58, minHoldFrames: 2, minHoldMs: 30 },
    );
    expect(d2.accepted).toBe(false);
    expect(d2.reason).toBe("holding");
    expect(d2.holdFrames).toBe(1);

    // Frame 3 (live again): accepts cleanly on 2nd live frame
    const d3 = gate.evaluate([48, 64], [live(48, 1), live(64, 2)], 166, {
      minConfidence: 0.58,
      minHoldFrames: 2,
      minHoldMs: 30,
    });
    expect(d3.accepted).toBe(true);
    expect(d3.holdFrames).toBe(2);
    expect(d3.holdElapsedMs).toBe(66);

    // Two consecutive retained frames MUST reject as missing
    const gate2 = new SimultaneousChordGate();
    gate2.evaluate([48, 64], [live(48, 1), live(64, 2)], 100, {
      minConfidence: 0.58,
      minHoldFrames: 2,
      minHoldMs: 30,
    });
    expect(
      gate2.evaluate(
        [48, 64],
        [live(48, 1), { ...live(64, 2), retained: true }],
        133,
        { minConfidence: 0.58, minHoldFrames: 2, minHoldMs: 30 },
      ).reason,
    ).toBe("holding");
    const dFail = gate2.evaluate(
      [48, 64],
      [live(48, 1), { ...live(64, 2), retained: true }],
      166,
      { minConfidence: 0.58, minHoldFrames: 2, minHoldMs: 30 },
    );
    expect(dFail.accepted).toBe(false);
    expect(dFail.reason).toBe("missing");
  });

  it("advances ode (5 groups), rep-11 (triad), frere (octave), and london (12th) on BOTH DSP and PitchPlease without stalling", async () => {
    const odeFx = buildAudioFixture(
      [
        { midi: 48, onsetMs: 150, durMs: 2850, gain: 0.35 },
        { midi: 64, onsetMs: 150, durMs: 550, gain: 0.35 },
        { midi: 64, onsetMs: 900, durMs: 550, gain: 0.35 },
        { midi: 65, onsetMs: 1650, durMs: 550, gain: 0.35 },
        { midi: 67, onsetMs: 2400, durMs: 550, gain: 0.35 },
        { midi: 55, onsetMs: 3150, durMs: 700, gain: 0.35 },
        { midi: 67, onsetMs: 3150, durMs: 700, gain: 0.35 },
      ],
      4.2,
    );
    const rep11Fx = buildAudioFixture(
      [
        { midi: 48, onsetMs: 150, durMs: 650, gain: 0.3 },
        { midi: 55, onsetMs: 150, durMs: 650, gain: 0.3 },
        { midi: 64, onsetMs: 150, durMs: 650, gain: 0.35 },
        { midi: 64, onsetMs: 900, durMs: 600, gain: 0.35 },
        { midi: 65, onsetMs: 1650, durMs: 600, gain: 0.35 },
        { midi: 67, onsetMs: 2400, durMs: 600, gain: 0.35 },
        { midi: 43, onsetMs: 3150, durMs: 700, gain: 0.3 },
        { midi: 55, onsetMs: 3150, durMs: 700, gain: 0.3 },
        { midi: 67, onsetMs: 3150, durMs: 700, gain: 0.35 },
      ],
      4.2,
    );
    const frereFx = buildAudioFixture(
      [
        { midi: 48, onsetMs: 150, durMs: 2800, gain: 0.35 },
        { midi: 60, onsetMs: 150, durMs: 550, gain: 0.35 },
        { midi: 62, onsetMs: 900, durMs: 550, gain: 0.35 },
        { midi: 64, onsetMs: 1650, durMs: 550, gain: 0.35 },
        { midi: 60, onsetMs: 2400, durMs: 550, gain: 0.35 },
      ],
      3.3,
    );
    const londonFx = buildAudioFixture(
      [
        { midi: 48, onsetMs: 150, durMs: 2800, gain: 0.35 },
        { midi: 67, onsetMs: 150, durMs: 550, gain: 0.35 },
        { midi: 69, onsetMs: 900, durMs: 550, gain: 0.35 },
        { midi: 67, onsetMs: 1650, durMs: 550, gain: 0.35 },
        { midi: 65, onsetMs: 2400, durMs: 550, gain: 0.35 },
      ],
      3.3,
    );

    for (const engine of [
      "dsp-harmonic-salience",
      "pitchplease-piano",
    ] as const) {
      const rOde = await runSongPipeline({
        pieceId: "ode",
        events: ode.events,
        maxGroups: 5,
        samples: odeFx.samples,
        engine,
      });
      expect(rOde.state.acceptedGroups, `${engine} ode`).toEqual([0, 1, 2, 3, 4]);
      const acceptEntry = rOde.trace.find((e) => e.accepted && e.groupIndex === 0);
      expect(acceptEntry?.expectedGroupId).toBe(0);
      expect(acceptEntry?.expectedMidis).toEqual([48, 64]);
      expect(acceptEntry?.statePositionBefore).toBe(0);
      expect(acceptEntry?.statePositionAfter).toBe(1);
      expect(acceptEntry?.acceptedGroupIdsAfter).toEqual([0]);
      expect(acceptEntry?.holdFrames).toBeGreaterThanOrEqual(2);
      expect(acceptEntry?.holdElapsedMs).toBeGreaterThanOrEqual(30);

      const rRep = await runSongPipeline({
        pieceId: "rep-11",
        events: rep11.events,
        maxGroups: 5,
        samples: rep11Fx.samples,
        engine,
      });
      expect(rRep.state.acceptedGroups, `${engine} rep-11`).toEqual([0, 1, 2, 3, 4]);

      const rFrere = await runSongPipeline({
        pieceId: "frere",
        events: frere.events,
        maxGroups: 4,
        samples: frereFx.samples,
        engine,
      });
      expect(rFrere.state.acceptedGroups, `${engine} frere`).toEqual([0, 1, 2, 3]);

      const rLondon = await runSongPipeline({
        pieceId: "london",
        events: london.events,
        maxGroups: 4,
        samples: londonFx.samples,
        engine,
      });
      expect(rLondon.state.acceptedGroups, `${engine} london`).toEqual([0, 1, 2, 3]);
    }
  }, 20000);

  it("handles staggered onsets, unequal velocities, repeated chords, chord changes, and 1-frame flicker", async () => {
    const cases = [
      buildAudioFixture(
        [
          { midi: 48, onsetMs: 150, durMs: 900, gain: 0.35 },
          { midi: 64, onsetMs: 240, durMs: 900, gain: 0.35 },
        ],
        1.4,
      ),
      buildAudioFixture(
        [
          { midi: 48, onsetMs: 150, durMs: 900, gain: 0.35 },
          { midi: 64, onsetMs: 300, durMs: 900, gain: 0.35 },
        ],
        1.5,
      ),
      buildAudioFixture(
        [
          { midi: 48, onsetMs: 150, durMs: 900, gain: 0.5 },
          { midi: 64, onsetMs: 150, durMs: 900, gain: 0.175 },
        ],
        1.4,
      ),
      buildAudioFixture(
        [
          { midi: 48, onsetMs: 150, durMs: 900, gain: 0.175 },
          { midi: 64, onsetMs: 150, durMs: 900, gain: 0.5 },
        ],
        1.4,
      ),
    ];

    for (const fx of cases) {
      const r = await runSongPipeline({
        pieceId: "ode",
        events: ode.events,
        maxGroups: 1,
        samples: fx.samples,
        engine: "dsp-harmonic-salience",
      });
      expect(r.state.acceptedGroups).toEqual([0]);
    }

    // Fresh repeated chord [48,64] -> [48,64]
    const repChordEvents = [
      { n: 48, t: 0, d: 1, hand: "L" as const, f: 5 },
      { n: 64, t: 0, d: 1, hand: "R" as const, f: 3 },
      { n: 48, t: 1, d: 1, hand: "L" as const, f: 5 },
      { n: 64, t: 1, d: 1, hand: "R" as const, f: 3 },
    ];
    const repChordFx = buildAudioFixture(
      [
        { midi: 48, onsetMs: 150, durMs: 500, gain: 0.35 },
        { midi: 64, onsetMs: 150, durMs: 500, gain: 0.35 },
        { midi: 48, onsetMs: 950, durMs: 500, gain: 0.35 },
        { midi: 64, onsetMs: 950, durMs: 500, gain: 0.35 },
      ],
      1.8,
    );
    const rRepChord = await runSongPipeline({
      pieceId: "repeat-chord",
      events: repChordEvents,
      maxGroups: 2,
      samples: repChordFx.samples,
      engine: "dsp-harmonic-salience",
    });
    expect(rRepChord.state.acceptedGroups).toEqual([0, 1]);

    // Chord change [48,64] -> [55,67]
    const changeEvents = [
      { n: 48, t: 0, d: 1, hand: "L" as const, f: 5 },
      { n: 64, t: 0, d: 1, hand: "R" as const, f: 3 },
      { n: 55, t: 1, d: 1, hand: "L" as const, f: 1 },
      { n: 67, t: 1, d: 1, hand: "R" as const, f: 5 },
    ];
    const changeFx = buildAudioFixture(
      [
        { midi: 48, onsetMs: 150, durMs: 550, gain: 0.35 },
        { midi: 64, onsetMs: 150, durMs: 550, gain: 0.35 },
        { midi: 55, onsetMs: 950, durMs: 550, gain: 0.35 },
        { midi: 67, onsetMs: 950, durMs: 550, gain: 0.35 },
      ],
      1.8,
    );
    const rChange = await runSongPipeline({
      pieceId: "change-chord",
      events: changeEvents,
      maxGroups: 2,
      samples: changeFx.samples,
      engine: "dsp-harmonic-salience",
    });
    expect(rChange.state.acceptedGroups).toEqual([0, 1]);

    // 1-frame retained target flicker during hold still accepts cleanly
    const flickerFx = buildAudioFixture(
      [
        { midi: 48, onsetMs: 150, durMs: 900, gain: 0.35 },
        { midi: 64, onsetMs: 150, durMs: 900, gain: 0.35 },
      ],
      1.4,
    );
    const rFlicker = await runSongPipeline({
      pieceId: "ode",
      events: ode.events,
      maxGroups: 1,
      samples: flickerFx.samples,
      engine: "dsp-harmonic-salience",
      injectOneFrameFlicker: true,
    });
    expect(rFlicker.state.acceptedGroups).toEqual([0]);
  });

  it("rejects missing note, wrong extra, slow sequential arpeggio (both engines), silence, and held chord with 0 false advances", async () => {
    const missingFx = buildAudioFixture(
      [{ midi: 48, onsetMs: 150, durMs: 900, gain: 0.35 }],
      1.4,
    );
    const extraFx = buildAudioFixture(
      [
        { midi: 48, onsetMs: 150, durMs: 900, gain: 0.32 },
        { midi: 64, onsetMs: 150, durMs: 900, gain: 0.32 },
        { midi: 66, onsetMs: 150, durMs: 900, gain: 0.32 },
      ],
      1.4,
    );
    const slowArpFx = buildAudioFixture(
      [
        { midi: 48, onsetMs: 150, durMs: 1200, gain: 0.35 },
        { midi: 64, onsetMs: 550, durMs: 800, gain: 0.35 },
      ],
      1.6,
    );
    const silence = new Float32Array(48000 * 1.2);

    for (const engine of [
      "dsp-harmonic-salience",
      "pitchplease-piano",
    ] as const) {
      for (const [label, samples] of [
        ["missing", missingFx.samples],
        ["extra", extraFx.samples],
        ["slow-arp", slowArpFx.samples],
        ["silence", silence],
      ] as const) {
        const r = await runSongPipeline({
          pieceId: "ode",
          events: ode.events,
          maxGroups: 1,
          samples,
          engine,
        });
        expect(r.state.acceptedGroups, `${engine} ${label}`).toEqual([]);
        if (label === "extra") {
          expect(r.trace.some((e) => e.gateReason === "extra")).toBe(true);
        }
        if (label === "slow-arp") {
          expect(
            r.trace.some((e) => e.gateReason === "arpeggio-spread"),
            `${engine} slow-arp reason`,
          ).toBe(true);
        }
      }
    }

    // Held/consumed chord must never advance group 1 (repeated E4 over sustained C3)
    const odeGroups = buildPracticeTimeline(selectEvents(ode.events, "all")).groups;
    const gate = new SimultaneousChordGate();
    const opening = [
      { midi: 48, frequencyHz: 130.81, cents: 0, confidence: 0.92, onsetLikely: false, onsetMs: 100, attackId: 1 },
      { midi: 64, frequencyHz: 329.63, cents: 0, confidence: 0.91, onsetLikely: false, onsetMs: 100, attackId: 2 },
    ];
    gate.evaluate(odeGroups[0].midis, opening, 100, { minConfidence: 0.58, minHoldFrames: 2, minHoldMs: 30 });
    const acc = gate.evaluate(odeGroups[0].midis, opening, 140, { minConfidence: 0.58, minHoldFrames: 2, minHoldMs: 30 });
    expect(acc.accepted).toBe(true);
    gate.advanceGroup(140, acc.acceptedAttackIds, [], 100);
    const heldCheck = gate.evaluate(odeGroups[1].midis, opening, 200, {
      minConfidence: 0.58,
      minHoldFrames: 2,
      minHoldMs: 30,
      allowedSustainedMidis: odeGroups[1].sustainedMidis,
    });
    expect(heldCheck.accepted).toBe(false);
    expect(["stale-notes", "already-consumed"]).toContain(heldCheck.reason);

    // Presentation snapshot keeps rejected wrong detections out of accepted highlights
    const snap = buildPracticePresentationSnapshot({
      mode: "wait",
      playing: false,
      completed: false,
      countInBeat: null,
      position: 0,
      groups: odeGroups,
      acceptedGroupIds: [],
      candidateMatchedMidis: [],
      wrongMidis: [66],
      lastAccepted: null,
      playheadBeat: 0,
      playback: {
        beat: null,
        playbackGroupIndex: null,
        playbackTargetMidis: [],
        playbackSustainedMidis: [],
      },
    });
    expect(snap.candidateMatchedMidis).toEqual([]);
    expect(snap.wrongMidis).toEqual([66]);
    expect(snap.acceptedGroupIds).toEqual([]);
  }, 15000);

  it("handles synthetic triple-octave rep-11 (43+55+67) across all OSes and rejects phantom middle/upper octaves", async () => {
    // Explicitly exercise synthHarmonicFixture (the Linux CI path when no MP3 decoder is present)
    const rep11Synth = synthHarmonicFixture(
      [
        { midi: 48, onsetMs: 150, durMs: 650, gain: 0.3 },
        { midi: 55, onsetMs: 150, durMs: 650, gain: 0.3 },
        { midi: 64, onsetMs: 150, durMs: 650, gain: 0.35 },
        { midi: 64, onsetMs: 900, durMs: 600, gain: 0.35 },
        { midi: 65, onsetMs: 1650, durMs: 600, gain: 0.35 },
        { midi: 67, onsetMs: 2400, durMs: 600, gain: 0.35 },
        { midi: 43, onsetMs: 3150, durMs: 700, gain: 0.3 },
        { midi: 55, onsetMs: 3150, durMs: 700, gain: 0.3 },
        { midi: 67, onsetMs: 3150, durMs: 700, gain: 0.35 },
      ],
      4.2,
    );
    const rSynth = await runSongPipeline({
      pieceId: "rep-11",
      events: rep11.events,
      maxGroups: 5,
      samples: rep11Synth,
      engine: "dsp-harmonic-salience",
    });
    expect(rSynth.state.acceptedGroups).toEqual([0, 1, 2, 3, 4]);

    // Negative octave controls (synthetic): single bass notes must NOT emit phantom +12 octaves
    for (const [bass, upper] of [
      [43, 55],
      [36, 48],
      [48, 60],
    ] as const) {
      const solo = synthHarmonicFixture(
        [{ midi: bass, onsetMs: 150, durMs: 700, gain: 0.35 }],
        1.1,
      );
      const res = detectPolyphonicFrame(
        solo.subarray(Math.round(0.3 * 48000), Math.round(0.3 * 48000) + 4096),
        48000,
      );
      expect(res.notes.map((n) => n.midi), `solo ${bass}`).toEqual([bass]);
      expect(res.notes.map((n) => n.midi)).not.toContain(upper);
    }

    // Two-octave span G2+G4 (43+67) WITHOUT G3 (55) must NOT falsely detect 55 or accept [43,55,67]
    const spanSynth = synthHarmonicFixture(
      [
        { midi: 43, onsetMs: 150, durMs: 700, gain: 0.3 },
        { midi: 67, onsetMs: 150, durMs: 700, gain: 0.35 },
      ],
      1.1,
    );
    const spanFrame = detectPolyphonicFrame(
      spanSynth.subarray(Math.round(0.3 * 48000), Math.round(0.3 * 48000) + 4096),
      48000,
    );
    expect(spanFrame.notes.map((n) => n.midi)).not.toContain(55);
    expect(spanFrame.notes.map((n) => n.midi)).toEqual([43, 67]);

    const spanNo55 = await runSongPipeline({
      pieceId: "rep-11-no-g3",
      events: [
        { n: 43, t: 0, d: 1, hand: "L", f: 5 },
        { n: 55, t: 0, d: 1, hand: "L", f: 1 },
        { n: 67, t: 0, d: 1, hand: "R", f: 5 },
      ],
      maxGroups: 1,
      samples: spanSynth,
      engine: "dsp-harmonic-salience",
    });
    expect(spanNo55.state.acceptedGroups).toEqual([]);

    // Also verify SoundFont negative octave controls when decoder is available
    if (decoder) {
      for (const [bass, upper] of [
        [43, 55],
        [36, 48],
        [48, 60],
      ] as const) {
        const soloSf = buildAudioFixture(
          [{ midi: bass, onsetMs: 150, durMs: 700, gain: 0.35 }],
          1.1,
        );
        const res = detectPolyphonicFrame(
          soloSf.samples.subarray(
            Math.round(0.35 * 48000),
            Math.round(0.35 * 48000) + 4096,
          ),
          48000,
        );
        expect(res.notes.map((n) => n.midi), `sf solo ${bass}`).not.toContain(upper);
      }

      const spanSf = buildAudioFixture(
        [
          { midi: 43, onsetMs: 150, durMs: 700, gain: 0.3 },
          { midi: 67, onsetMs: 150, durMs: 700, gain: 0.35 },
        ],
        1.1,
      );
      const spanSfFrame = detectPolyphonicFrame(
        spanSf.samples.subarray(
          Math.round(0.35 * 48000),
          Math.round(0.35 * 48000) + 4096,
        ),
        48000,
      );
      expect(spanSfFrame.notes.map((n) => n.midi)).not.toContain(55);
      const spanSfRun = await runSongPipeline({
        pieceId: "rep-11-sf-no-g3",
        events: [
          { n: 43, t: 0, d: 1, hand: "L", f: 5 },
          { n: 55, t: 0, d: 1, hand: "L", f: 1 },
          { n: 67, t: 0, d: 1, hand: "R", f: 5 },
        ],
        maxGroups: 1,
        samples: spanSf.samples,
        engine: "dsp-harmonic-salience",
      });
      expect(spanSfRun.state.acceptedGroups).toEqual([]);
    }
  });
});
