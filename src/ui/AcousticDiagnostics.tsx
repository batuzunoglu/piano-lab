import { t, useLocale } from "../i18n";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { label } from "../theory";
import type { MicFrameStatus, PolyphonicMicStatus } from "../input/microphone";
import { CLIPPING_PEAK } from "../input/calibration";
import { decodeWav, encodeWav } from "../input/wav";
import {
  DEFAULT_MAX_RECORDING_SECONDS,
  LocalAudioRecorder,
} from "../input/recorder";
import {
  getRecoverableDiagnosticsSession,
  setRecoverableBenchmark,
  setRecoverableLiveRecording,
  setRecoverableReplayResults,
  type RecoverableLiveRecording,
} from "../input/diagnosticsSessionStore";
import {
  buildExpectedEventsForScenario,
  getGuidedScenario,
  GUIDED_BENCHMARK_SCENARIOS,
  type BenchmarkExpectedEvent,
  type GuidedBenchmarkScenario,
  type GuidedScenarioId,
} from "../input/guidedBenchmark";
import {
  replayRecordingAcrossEngines,
  serializeDiagnosticCsv,
  serializeDiagnosticJson,
  type DiagnosticLogEntry,
  type EngineReplayResult,
  type ReplayEngineId,
} from "../input/replayEngine";
import { SimultaneousChordGate } from "../practice/chordFeedback";
import { loadStoredInputPreference } from "../input/inputPreference";
import { Piano } from "./Piano";
import { QUALITY_LABEL } from "./MicCalibrationPanel";
import { useInstruments } from "./useInstruments";

type DiagTab = "live" | "benchmark";
type LogFilter = "all" | "onsets" | "decisions";

const TARGET_PRESETS = [
  { id: "c4", label: "Do4 (Tek nota)", midis: [60], repeatCount: 1 },
  { id: "c4-4x", label: "Do4 × 4 (Tekrar testi)", midis: [60], repeatCount: 4 },
  { id: "c4-g4", label: "Do4 + Sol4 (Beşli)", midis: [60, 67], repeatCount: 1 },
  { id: "c-maj", label: "Do Majör (C4+E4+G4)", midis: [60, 64, 67], repeatCount: 1 },
  {
    id: "c-2h",
    label: "İki el C (C3+C4+E4+G4)",
    midis: [48, 60, 64, 67],
    repeatCount: 1,
  },
] as const;

const REJECTION_LABELS: Record<string, string> = {
  idle: "Bekleniyor (ses yok)",
  missing: "Eksik hedef nota",
  extra: "Fazladan yeni nota çalındı",
  "low-confidence": "Güven eşiğinin altında",
  "stale-notes": "Önceki vuruşun kalıntısı (bırakıp yeniden vur)",
  "already-consumed": "Bu vuruş önceki adımı tamamladı (bırakıp yeniden vur)",
  "arpeggio-spread": "Notalar ayrı vuruldu (arpej yayılımı)",
  holding: "Kararlı kare bekleniyor…",
  accepted: "Kabul edildi",
  "below-rms-threshold": "RMS algılama eşiğinin altında",
  "no-pitch-or-low-confidence": "Perde net değil / düşük YIN güveni",
  "out-of-piano-range": "Piyano aralığı (A0–C8) dışında",
  "cents-out-of-tune": "Cent sapması sınır dışında",
  "sustained-or-debouncing": "Uzayan ses / tekrar sönümlemesi",
  "blocked-metronome": "Metronom tıklaması susturma penceresi",
  "blocked-playback": "Uygulama sesi çalıyor",
  "silence-false-positive": "Sessizlikte sahte tetik",
};

const MAX_LIVE_RECORDED_ENTRIES = 4000;
const MAX_IMPORT_WAV_BYTES = 30 * 1024 * 1024;
const WAVEFORM_DRAW_INTERVAL_MS = 50;
const DECISION_UI_INTERVAL_MS = 100;
const LOG_FLUSH_INTERVAL_MS = 120;

const ENGINE_LABELS: Record<ReplayEngineId, string> = {
  "monophonic-yin": "Monofonik YIN",
  "dsp-harmonic-salience": "DSP Çoklu Nota",
  "pitchplease-piano": "PitchPlease",
};

function downloadText(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function downloadBinary(filename: string, bytes: Uint8Array, mime: string) {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function AcousticDiagnostics() {
  useLocale();
  const [tab, setTab] = useState<DiagTab>("live");
  const [selectedEngineUi, setSelectedEngineUi] = useState<ReplayEngineId>(() => {
    const stored = loadStoredInputPreference();
    if (!stored) return "dsp-harmonic-salience";
    return stored.recognitionMode === "monophonic"
      ? "monophonic-yin"
      : stored.polyphonicEngine;
  });
  const [targetPresetId, setTargetPresetId] = useState<string>("c4-4x");
  const [expectedMidis, setExpectedMidis] = useState<number[]>([60]);
  const [repeatTotal, setRepeatTotal] = useState<number>(4);
  const [repeatCompleted, setRepeatCompleted] = useState<number>(0);

  const [lastDecision, setLastDecision] = useState<{
    accepted: boolean;
    rejectedMidis: number[];
    sustainedTailMidis: number[];
    reason: string | null;
    latencyMs: number | null;
    gateLatencyMs: number | null;
    computeMs: number;
    timeMs: number;
  }>({
    accepted: false,
    rejectedMidis: [],
    sustainedTailMidis: [],
    reason: "idle",
    latencyMs: null,
    gateLatencyMs: null,
    computeMs: 0,
    timeMs: 0,
  });

  const [logFilter, setLogFilter] = useState<LogFilter>("all");
  const [logs, setLogs] = useState<DiagnosticLogEntry[]>([]);
  const [metro, setMetro] = useState(false);
  const [bpm, setBpm] = useState(80);
  const [showThresholds, setShowThresholds] = useState(true);

  const [consentGranted, setConsentGranted] = useState(false);
  const [isRecordingLive, setIsRecordingLive] = useState(false);
  const [diagError, setDiagError] = useState("");
  const [liveRecording, setLiveRecording] =
    useState<RecoverableLiveRecording | null>(
      () => getRecoverableDiagnosticsSession().liveRecording,
    );

  // Guided benchmark & replay state
  const [scenarioId, setScenarioId] =
    useState<GuidedScenarioId>("sustained-single");
  const [guidedAudibleMetronome, setGuidedAudibleMetronome] = useState(false);
  const [guidedPhase, setGuidedPhase] = useState<
    "idle" | "countdown" | "running" | "done"
  >("idle");
  const [guidedStepIdx, setGuidedStepIdx] = useState(0);
  const [guidedRemainingMs, setGuidedRemainingMs] = useState(0);
  const [benchAudio, setBenchAudio] = useState<{
    samples: Float32Array;
    sampleRate: number;
    expectedEvents: BenchmarkExpectedEvent[];
    label: string;
  } | null>(() => getRecoverableDiagnosticsSession().benchAudio);
  const [replayRunning, setReplayRunning] = useState(false);
  const [replayResults, setReplayResults] = useState<EngineReplayResult[]>(
    () => getRecoverableDiagnosticsSession().replayResults,
  );
  const [benchError, setBenchError] = useState("");

  const aliveRef = useRef(true);
  const recorderRef = useRef(new LocalAudioRecorder());
  const liveRecordedEntriesRef = useRef<DiagnosticLogEntry[]>([]);
  const recordingLiveRef = useRef(false);
  const recordingGuidedRef = useRef(false);
  const guidedScenarioRef = useRef<GuidedBenchmarkScenario | null>(null);
  const guidedStepTimingsRef = useRef<{ onsetMs: number; offsetMs: number }[]>(
    [],
  );
  const pendingLogsRef = useRef<DiagnosticLogEntry[]>([]);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const chordGateRef = useRef(new SimultaneousChordGate());
  const replayAbortRef = useRef<AbortController | null>(null);
  const guidedFinishingRef = useRef(false);
  const lastWaveformDrawMsRef = useRef(0);
  const lastDecisionUiMsRef = useRef(0);
  const lastDecisionStateRef = useRef(lastDecision);

  const selectedEngineRef = useRef<ReplayEngineId>(selectedEngineUi);
  selectedEngineRef.current = selectedEngineUi;
  const expectedMidisRef = useRef(expectedMidis);
  expectedMidisRef.current = expectedMidis;
  const repeatTotalRef = useRef(repeatTotal);
  repeatTotalRef.current = repeatTotal;
  const repeatCompletedRef = useRef(repeatCompleted);
  repeatCompletedRef.current = repeatCompleted;
  const guidedTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const onMicFrameRef = useRef<(frame: MicFrameStatus) => void>(() => {});
  const onPolyFrameRef = useRef<(frame: PolyphonicMicStatus) => void>(() => {});
  const onMicDisconnectedRef = useRef<(reason: string) => void>(() => {});

  const input = useInstruments(
    () => {},
    undefined,
    {
      initialPolyphonicExperimental: true,
      initialPolyphonicEngine: "dsp-harmonic-salience",
      onMicFrame: (frame) => onMicFrameRef.current(frame),
      onPolyphonicFrame: (frame) => onPolyFrameRef.current(frame),
      onMicDisconnected: (reason) => onMicDisconnectedRef.current(reason),
    },
  );
  const inputRef = useRef(input);
  inputRef.current = input;
  const calibrationRef = useRef(input.calibration);
  calibrationRef.current = input.calibration;
  const recognitionConfigRef = useRef(input.recognitionConfig);
  recognitionConfigRef.current = input.recognitionConfig;
  const guidedAudibleMetronomeRef = useRef(guidedAudibleMetronome);
  guidedAudibleMetronomeRef.current = guidedAudibleMetronome;

  const updateDecisionUi = useCallback(
    (next: {
      accepted: boolean;
      rejectedMidis: number[];
      sustainedTailMidis: number[];
      reason: string | null;
      latencyMs: number | null;
      gateLatencyMs: number | null;
      computeMs: number;
      timeMs: number;
    }) => {
      if (!aliveRef.current) return;
      const prev = lastDecisionStateRef.current;
      const changed =
        next.accepted !== prev.accepted ||
        next.reason !== prev.reason ||
        next.rejectedMidis.length !== prev.rejectedMidis.length ||
        next.sustainedTailMidis.length !== prev.sustainedTailMidis.length;
      if (
        changed ||
        next.timeMs - lastDecisionUiMsRef.current >= DECISION_UI_INTERVAL_MS
      ) {
        lastDecisionUiMsRef.current = next.timeMs;
        lastDecisionStateRef.current = next;
        setLastDecision(next);
      }
    },
    [],
  );

  const flushPendingLogs = useCallback(() => {
    if (!aliveRef.current || pendingLogsRef.current.length === 0) return;
    const batch = pendingLogsRef.current.splice(0);
    setLogs((prev) => [...batch.reverse(), ...prev].slice(0, 120));
  }, []);

  const pushDiagnosticEntry = useCallback((entry: DiagnosticLogEntry) => {
    if (!aliveRef.current) return;
    pendingLogsRef.current.push(entry);
    if (pendingLogsRef.current.length > 240) {
      pendingLogsRef.current.splice(0, pendingLogsRef.current.length - 240);
    }
    if (
      recordingLiveRef.current &&
      liveRecordedEntriesRef.current.length < MAX_LIVE_RECORDED_ENTRIES
    ) {
      liveRecordedEntriesRef.current.push(entry);
    }
  }, []);

  const drawWaveform = useCallback(
    (rms: number, clipping: boolean, nowMs: number) => {
      if (
        !aliveRef.current ||
        nowMs - lastWaveformDrawMsRef.current < WAVEFORM_DRAW_INTERVAL_MS
      ) {
        return;
      }
      lastWaveformDrawMsRef.current = nowMs;
      const canvas = canvasRef.current;
      const buf = inputRef.current.mic.getLatestTimeDomainBuffer();
      if (!canvas) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = "#f7f6f1";
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = "#d9d4c7";
      ctx.beginPath();
      ctx.moveTo(0, h / 2);
      ctx.lineTo(w, h / 2);
      ctx.stroke();

      if (buf && buf.length > 0) {
        ctx.strokeStyle = clipping ? "#b83b2a" : "#284c3e";
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        const step = Math.max(1, Math.floor(buf.length / w));
        for (let x = 0; x < w; x++) {
          const sample = buf[Math.min(buf.length - 1, x * step)] ?? 0;
          const y = h / 2 - Math.max(-1, Math.min(1, sample)) * (h * 0.44);
          if (x === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      } else {
        const barH = Math.min(h - 8, rms * h * 2.5);
        ctx.fillStyle = clipping ? "#b83b2a" : "#284c3e";
        ctx.fillRect(8, (h - barH) / 2, w - 16, Math.max(2, barH));
      }
    },
    [],
  );

  onMicFrameRef.current = (frame: MicFrameStatus) => {
    drawWaveform(frame.rms, frame.clipping, frame.timeMs);
    if (selectedEngineRef.current !== "monophonic-yin") return;

    const target = expectedMidisRef.current;
    const isRepeatMode = repeatTotalRef.current > 1;
    let accepted = false;
    let reason: string | null = frame.rejectionReason;
    let rejectedMidis: number[] = [];

    if (frame.blockedReason !== null) {
      reason =
        frame.blockedReason === "metronome"
          ? "blocked-metronome"
          : "blocked-playback";
    } else if (frame.triggered && frame.detectedMidi !== null) {
      if (target.length === 1 && target[0] === frame.detectedMidi) {
        if (!isRepeatMode || repeatCompletedRef.current < repeatTotalRef.current) {
          accepted = true;
          reason = "accepted";
          if (isRepeatMode) {
            const nextCount = Math.min(
              repeatTotalRef.current,
              repeatCompletedRef.current + 1,
            );
            repeatCompletedRef.current = nextCount;
            setRepeatCompleted(nextCount);
          }
        } else {
          reason = "accepted";
        }
      } else if (target.length > 0) {
        rejectedMidis = [frame.detectedMidi];
        reason = "extra";
      }
    }

    updateDecisionUi({
      accepted,
      rejectedMidis,
      sustainedTailMidis: [],
      reason,
      latencyMs: frame.computeMs > 0 ? Math.round(frame.computeMs * 10) / 10 : null,
      gateLatencyMs: accepted ? 0 : null,
      computeMs: frame.computeMs,
      timeMs: frame.timeMs,
    });

    if (
      frame.triggered ||
      frame.releasedMidi !== null ||
      rejectedMidis.length > 0 ||
      frame.clipping ||
      frame.blockedReason !== null ||
      frame.rms >= calibrationRef.current.thresholdRms * 0.8
    ) {
      pushDiagnosticEntry({
        timeMs: Math.round(frame.timeMs),
        selectedEngine: "monophonic-yin",
        activeEngine: "monophonic-yin",
        rms: Math.round(frame.rms * 10000) / 10000,
        peak: Math.round(frame.peak * 10000) / 10000,
        clipping: frame.clipping,
        rawPredictions:
          frame.rawDetectedMidi !== null
            ? [
                {
                  midi: frame.rawDetectedMidi,
                  confidence: Math.round(frame.rawConfidence * 100) / 100,
                  cents: frame.rawCents ?? 0,
                },
              ]
            : [],
        activeNotes:
          frame.detectedMidi !== null
            ? [
                {
                  midi: frame.detectedMidi,
                  confidence: Math.round(frame.confidence * 100) / 100,
                },
              ]
            : [],
        onsets:
          frame.triggered && frame.detectedMidi !== null
            ? [frame.detectedMidi]
            : [],
        releases: frame.releasedMidi !== null ? [frame.releasedMidi] : [],
        expectedMidis: target,
        accepted,
        rejectedMidis,
        rejectionReason: reason,
        latencyMs: frame.computeMs > 0 ? Math.round(frame.computeMs * 10) / 10 : null,
      });
    }
  };

  onPolyFrameRef.current = (frame: PolyphonicMicStatus) => {
    drawWaveform(frame.rms, frame.clipping, frame.timeMs);
    if (selectedEngineRef.current === "monophonic-yin") return;

    const target = expectedMidisRef.current;
    const cfg = recognitionConfigRef.current;
    const minConfidence =
      frame.activeEngine === "pitchplease-piano"
        ? cfg.pitchPleaseMinConfidence
        : cfg.dspMinConfidence;

    let accepted = false;
    let reason: string | null = "idle";
    let rejectedMidis: number[] = [];
    let sustainedTailMidis: number[] = [];
    let gateLatencyMs: number | null = null;
    const latencyMs: number | null =
      frame.computeMs > 0 ? Math.round(frame.computeMs * 10) / 10 : null;

    if (frame.blockedReason !== null) {
      reason =
        frame.blockedReason === "metronome"
          ? "blocked-metronome"
          : "blocked-playback";
    } else if (
      target.length > 0 &&
      (repeatTotalRef.current <= 1 ||
        repeatCompletedRef.current < repeatTotalRef.current)
    ) {
      const ev = chordGateRef.current.evaluate(
        target,
        frame.detectedNotes,
        frame.timeMs,
        {
          minConfidence,
          maxOnsetSpreadMs: cfg.maxOnsetSpreadMs,
          minHoldFrames: cfg.minHoldFrames,
          minHoldMs:
            target.length === 1 ? cfg.singleNoteMinHoldMs : cfg.minHoldMs,
          ignoreSustainedTailExtra: cfg.ignoreSustainedTailExtra,
          sustainedTailGraceMs: cfg.sustainedTailGraceMs,
        },
      );
      reason = ev.reason;
      rejectedMidis = ev.freshExtraMidis;
      sustainedTailMidis = ev.sustainedTailMidis;

      const matchedNote = frame.detectedNotes.find((n) =>
        target.includes(n.midi),
      );
      if (ev.accepted) {
        accepted = true;
        if (typeof matchedNote?.onsetMs === "number") {
          gateLatencyMs = Math.max(
            0,
            Math.round(frame.timeMs - matchedNote.onsetMs),
          );
        }
        chordGateRef.current.advanceGroup(frame.timeMs, ev.acceptedAttackIds);
        if (repeatTotalRef.current > 1) {
          const nextCount = Math.min(
            repeatTotalRef.current,
            repeatCompletedRef.current + 1,
          );
          repeatCompletedRef.current = nextCount;
          setRepeatCompleted(nextCount);
        }
      }
    }

    updateDecisionUi({
      accepted,
      rejectedMidis,
      sustainedTailMidis,
      reason,
      latencyMs: gateLatencyMs ?? latencyMs,
      gateLatencyMs,
      computeMs: frame.computeMs,
      timeMs: frame.timeMs,
    });

    if (
      accepted ||
      frame.onsets.length > 0 ||
      frame.released.length > 0 ||
      rejectedMidis.length > 0 ||
      frame.clipping ||
      frame.rawNotes.length > 0 ||
      frame.blockedReason !== null
    ) {
      pushDiagnosticEntry({
        timeMs: Math.round(frame.timeMs),
        selectedEngine: frame.selectedEngine,
        activeEngine: frame.activeEngine,
        rms: Math.round(frame.rms * 10000) / 10000,
        peak: Math.round(frame.peak * 10000) / 10000,
        clipping: frame.clipping,
        rawPredictions: frame.rawNotes.map((n) => ({
          midi: n.midi,
          confidence: Math.round(n.confidence * 100) / 100,
          cents: n.cents,
        })),
        activeNotes: frame.detectedNotes.map((n) => ({
          midi: n.midi,
          confidence: Math.round(n.confidence * 100) / 100,
          onsetMs: n.onsetMs !== undefined ? Math.round(n.onsetMs) : undefined,
          attackId: n.attackId,
        })),
        onsets: frame.onsets.map((n) => n.midi),
        releases: frame.released,
        expectedMidis: target,
        accepted,
        rejectedMidis,
        rejectionReason: accepted ? null : reason,
        latencyMs,
      });
    }
  };

  const selectEngine = useCallback(
    (next: ReplayEngineId) => {
      setSelectedEngineUi(next);
      chordGateRef.current.reset(performance.now(), { clearConsumed: true });
      setRepeatCompleted(0);
      repeatCompletedRef.current = 0;
      if (next === "monophonic-yin") {
        input.setPolyphonicExperimental(false);
      } else {
        input.setPolyphonicExperimental(true);
        input.setPolyphonicEngine(next);
      }
    },
    [input],
  );

  // Sync metronome in live mode
  useEffect(() => {
    if (tab !== "live") {
      input.audio.setMetronome(null);
      return;
    }
    input.audio.setMetronome(metro ? bpm : null);
    return () => input.audio.setMetronome(null);
  }, [tab, metro, bpm, input.audio]);

  const saveCompletedLiveRecording = useCallback(
    (rec: ReturnType<LocalAudioRecorder["stop"]>) => {
      recordingLiveRef.current = false;
      const saved: RecoverableLiveRecording = {
        ...rec,
        entries: [...liveRecordedEntriesRef.current],
      };
      setRecoverableLiveRecording(saved);
      if (aliveRef.current) {
        setIsRecordingLive(false);
        setLiveRecording(saved);
      }
    },
    [],
  );

  const savePartialGuidedRecording = useCallback(
    (
      rec: ReturnType<LocalAudioRecorder["stop"]>,
      updateState = true,
    ) => {
      recordingGuidedRef.current = false;
      if (rec.samples.length === 0) return null;
      const scenario = guidedScenarioRef.current ?? activeScenarioRef.current;
      const timings = guidedStepTimingsRef.current;
      const expectedEvents = buildExpectedEventsForScenario(
        scenario,
        timings.length === scenario.steps.length ? timings : undefined,
      );
      const bench = {
        samples: rec.samples,
        sampleRate: rec.sampleRate,
        expectedEvents,
        label: t(scenario.title),
      };
      setRecoverableBenchmark(bench, []);
      if (updateState && aliveRef.current) {
        setBenchAudio(bench);
      }
      return bench;
    },
    [],
  );

  useEffect(() => {
    aliveRef.current = true;
    const logFlushTimer = setInterval(flushPendingLogs, LOG_FLUSH_INTERVAL_MS);
    return () => {
      aliveRef.current = false;
      clearInterval(logFlushTimer);
      pendingLogsRef.current = [];
      replayAbortRef.current?.abort();
      replayAbortRef.current = null;
      const wasLive = recordingLiveRef.current;
      const wasGuided =
        recordingGuidedRef.current || guidedTimerRef.current !== null;
      if (guidedTimerRef.current) {
        clearInterval(guidedTimerRef.current);
        guidedTimerRef.current = null;
      }
      recordingLiveRef.current = false;
      recordingGuidedRef.current = false;
      if (recorderRef.current.isRecording()) {
        const rec = recorderRef.current.stop();
        if (
          wasLive &&
          (rec.samples.length > 0 || liveRecordedEntriesRef.current.length > 0)
        ) {
          saveCompletedLiveRecording(rec);
        } else if (wasGuided) {
          savePartialGuidedRecording(rec, false);
        }
      }
      inputRef.current.audio.setMetronome(null);
    };
  }, [flushPendingLogs, saveCompletedLiveRecording, savePartialGuidedRecording]);

  useEffect(() => {
    setSelectedEngineUi(input.requestedEngine);
  }, [input.requestedEngine]);

  const activeEngineId: ReplayEngineId = input.activeEngine;

  const engineMismatch =
    selectedEngineUi !== activeEngineId &&
    (input.micOn ||
      input.engineState === "fallback" ||
      input.engineState === "unavailable");

  const applyPreset = (id: string) => {
    const p = TARGET_PRESETS.find((x) => x.id === id);
    if (!p) return;
    setTargetPresetId(id);
    setExpectedMidis([...p.midis]);
    setRepeatTotal(p.repeatCount);
    setRepeatCompleted(0);
    repeatCompletedRef.current = 0;
    chordGateRef.current.reset(performance.now(), { clearConsumed: true });
  };

  const toggleExpectedKey = (midi: number) => {
    setTargetPresetId("custom");
    setRepeatTotal(1);
    setRepeatCompleted(0);
    repeatCompletedRef.current = 0;
    setExpectedMidis((prev) =>
      prev.includes(midi)
        ? prev.filter((m) => m !== midi)
        : [...prev, midi].sort((a, b) => a - b),
    );
    chordGateRef.current.reset(performance.now(), { clearConsumed: true });
  };

  const activeScenario = getGuidedScenario(scenarioId);
  const activeScenarioRef = useRef(activeScenario);
  activeScenarioRef.current = activeScenario;

  onMicDisconnectedRef.current = () => {
    if (!aliveRef.current) return;
    if (recordingLiveRef.current) {
      const rec = recorderRef.current.stop();
      saveCompletedLiveRecording(rec);
      setDiagError(t("Mikrofon bağlantısı kesildi; kaydedilen bölüm korundu."));
    } else {
      setDiagError(
        t("Mikrofon bağlantısı kesildi. Cihazı kontrol edip tekrar açın."),
      );
    }

    if (recordingGuidedRef.current || guidedTimerRef.current) {
      if (guidedTimerRef.current) {
        clearInterval(guidedTimerRef.current);
        guidedTimerRef.current = null;
      }
      guidedFinishingRef.current = false;
      inputRef.current.audio.setMetronome(null);
      const rec = recorderRef.current.stop();
      savePartialGuidedRecording(rec, true);
      setGuidedPhase("idle");
      setBenchError(t("Mikrofon bağlantısı kesildi; kaydedilen bölüm korundu."));
    }
  };

  const startLiveRecording = async () => {
    if (!consentGranted) return;
    setDiagError("");
    try {
      if (!inputRef.current.mic.running) {
        await inputRef.current.toggleMic();
      }
      if (!aliveRef.current) return;
      const stream = inputRef.current.mic.getMediaStream();
      const ctx = inputRef.current.mic.getAudioContext();
      if (!stream || !ctx) {
        if (aliveRef.current) {
          setDiagError(t("Mikrofon açılamadı. Önce mikrofon iznini verin."));
        }
        return;
      }
      liveRecordedEntriesRef.current = [];
      recordingGuidedRef.current = false;
      recordingLiveRef.current = true;
      await recorderRef.current.start(
        stream,
        ctx,
        inputRef.current.mic.getAnalyserNode(),
        {
          maxDurationSec: DEFAULT_MAX_RECORDING_SECONDS,
          onLimitReached: () => {
            if (!recordingLiveRef.current) return;
            const rec = recorderRef.current.stop();
            saveCompletedLiveRecording(rec);
            if (aliveRef.current) {
              setDiagError(
                t(
                  "Maksimum kayıt süresine ({0} sn) ulaşıldı; kayıt güvenle durduruldu.",
                  DEFAULT_MAX_RECORDING_SECONDS,
                ),
              );
            }
          },
        },
      );
      if (!aliveRef.current) {
        if (recorderRef.current.isRecording()) {
          recorderRef.current.stop();
        }
        recordingLiveRef.current = false;
        return;
      }
      setIsRecordingLive(recorderRef.current.isRecording());
    } catch (e) {
      recordingLiveRef.current = false;
      if (aliveRef.current) {
        setIsRecordingLive(false);
        setDiagError(`${t("Kayıt başlatılamadı:")} ${(e as Error).message}`);
      }
    }
  };

  const stopLiveRecording = () => {
    const rec = recorderRef.current.stop();
    saveCompletedLiveRecording(rec);
  };

  const sendLiveToReplay = async () => {
    if (!liveRecording || liveRecording.samples.length === 0) return;
    const scenario = activeScenarioRef.current;
    const expectedEvents: BenchmarkExpectedEvent[] = [
      {
        stepIndex: 0,
        label: expectedMidis.map((m) => label(m)).join("+") || scenario.title,
        kind: expectedMidis.length > 1 ? "chord" : "single",
        midis: [...expectedMidis],
        onsetMs: 0,
        offsetMs: liveRecording.durationMs,
      },
    ];
    const nextBench = {
      samples: liveRecording.samples,
      sampleRate: liveRecording.sampleRate,
      expectedEvents,
      label: t("Canlı tanılama kaydı"),
    };
    setBenchAudio(nextBench);
    setRecoverableBenchmark(nextBench, []);
    setTab("benchmark");
    await runReplayForAudio(
      liveRecording.samples,
      liveRecording.sampleRate,
      expectedEvents,
    );
  };

  const runReplayForAudio = async (
    samples: Float32Array,
    sampleRate: number,
    expectedEvents: BenchmarkExpectedEvent[],
  ) => {
    replayAbortRef.current?.abort();
    const controller = new AbortController();
    replayAbortRef.current = controller;

    try {
      if (inputRef.current.mic.running && !recorderRef.current.isRecording()) {
        await inputRef.current.toggleMic();
      }
      if (!aliveRef.current || controller.signal.aborted) return;
      setReplayRunning(true);
      setReplayResults([]);
      setRecoverableReplayResults([]);
      setBenchError("");

      const engines: ReplayEngineId[] = inputRef.current.pitchPleaseAvailable
        ? ["monophonic-yin", "dsp-harmonic-salience", "pitchplease-piano"]
        : ["monophonic-yin", "dsp-harmonic-salience"];
      const res = await replayRecordingAcrossEngines(
        { samples, sampleRate, expectedEvents },
        {
          calibration: calibrationRef.current,
          config: recognitionConfigRef.current,
          engines,
          allowDevPitchPlease: inputRef.current.pitchPleaseAvailable,
          signal: controller.signal,
          onEngineResult: (row) => {
            if (!aliveRef.current || controller.signal.aborted) return;
            setReplayResults((prev) => {
              const next = [
                ...prev.filter((x) => x.engine !== row.engine),
                row,
              ];
              setRecoverableReplayResults(next);
              return next;
            });
          },
        },
      );
      if (!aliveRef.current || controller.signal.aborted) return;
      setReplayResults(res);
      setRecoverableReplayResults(res);
    } catch (e) {
      if (!controller.signal.aborted && aliveRef.current) {
        setBenchError((e as Error).message);
      }
    } finally {
      if (replayAbortRef.current === controller) {
        replayAbortRef.current = null;
      }
      if (aliveRef.current && !controller.signal.aborted) {
        setReplayRunning(false);
      }
    }
  };

  const finishGuidedRecording = useCallback(
    async (stepTimings: { onsetMs: number; offsetMs: number }[]) => {
      if (guidedFinishingRef.current) return;
      guidedFinishingRef.current = true;
      try {
        if (guidedTimerRef.current) {
          clearInterval(guidedTimerRef.current);
          guidedTimerRef.current = null;
        }
        if (guidedAudibleMetronomeRef.current) {
          inputRef.current.audio.setMetronome(null);
        }
        recordingGuidedRef.current = false;
        const rec = recorderRef.current.stop();
        if (!aliveRef.current) return;
        setGuidedPhase("done");
        if (rec.samples.length === 0) return;
        const scenario = guidedScenarioRef.current ?? activeScenarioRef.current;
        const expectedEvents = buildExpectedEventsForScenario(
          scenario,
          stepTimings.length === scenario.steps.length
            ? stepTimings
            : undefined,
        );
        const nextBench = {
          samples: rec.samples,
          sampleRate: rec.sampleRate,
          expectedEvents,
          label: t(scenario.title),
        };
        setBenchAudio(nextBench);
        setRecoverableBenchmark(nextBench, []);
        await runReplayForAudio(rec.samples, rec.sampleRate, expectedEvents);
      } catch (e) {
        if (aliveRef.current) {
          setBenchError((e as Error).message);
          setGuidedPhase("idle");
        }
      } finally {
        guidedFinishingRef.current = false;
      }
    },
    [],
  );

  const startGuidedBenchmark = async () => {
    if (!consentGranted) return;
    setBenchError("");
    setReplayResults([]);
    setRecoverableReplayResults([]);
    guidedFinishingRef.current = false;

    try {
      if (!inputRef.current.mic.running) {
        await inputRef.current.toggleMic();
      }
      if (!aliveRef.current) return;
      const stream = inputRef.current.mic.getMediaStream();
      const ctx = inputRef.current.mic.getAudioContext();
      if (!stream || !ctx) {
        if (aliveRef.current) {
          setBenchError(t("Mikrofon açılamadı. Önce mikrofon iznini verin."));
        }
        return;
      }
      const scenario = activeScenarioRef.current;
      recordingLiveRef.current = false;
      recordingGuidedRef.current = true;
      guidedScenarioRef.current = scenario;
      guidedStepTimingsRef.current = [];
      await recorderRef.current.start(
        stream,
        ctx,
        inputRef.current.mic.getAnalyserNode(),
        {
          maxDurationSec: DEFAULT_MAX_RECORDING_SECONDS,
          onLimitReached: () => {
            if (!aliveRef.current) return;
            setBenchError(
              t(
                "Maksimum kayıt süresine ({0} sn) ulaşıldı; kayıt güvenle durduruldu.",
                DEFAULT_MAX_RECORDING_SECONDS,
              ),
            );
            void finishGuidedRecording([...guidedStepTimingsRef.current]);
          },
        },
      );

      if (!aliveRef.current) {
        if (recorderRef.current.isRecording()) {
          recorderRef.current.stop();
        }
        recordingGuidedRef.current = false;
        return;
      }
      if (guidedAudibleMetronomeRef.current) {
        inputRef.current.audio.setMetronome(80);
      }

      const startWall = performance.now();
      const stepTimings = guidedStepTimingsRef.current;
      let currentIdx = -1;
      let currentStepStart = startWall + scenario.leadInMs;

      setGuidedPhase("countdown");
      setGuidedStepIdx(0);
      setGuidedRemainingMs(scenario.leadInMs);

      if (guidedTimerRef.current) clearInterval(guidedTimerRef.current);
      guidedTimerRef.current = setInterval(() => {
        if (!aliveRef.current || guidedFinishingRef.current) return;
        const now = performance.now();
        const elapsed = now - startWall;
        if (elapsed < scenario.leadInMs) {
          setGuidedPhase("countdown");
          setGuidedRemainingMs(Math.max(0, scenario.leadInMs - elapsed));
          return;
        }

        if (currentIdx === -1) {
          currentIdx = 0;
          currentStepStart = startWall + scenario.leadInMs;
          setGuidedPhase("running");
          setGuidedStepIdx(0);
        }

        const step = scenario.steps[currentIdx];
        if (!step) {
          void finishGuidedRecording(stepTimings);
          return;
        }
        const stepElapsed = now - currentStepStart;
        if (stepElapsed >= step.durationMs) {
          stepTimings.push({
            onsetMs: Math.round(currentStepStart - startWall),
            offsetMs: Math.round(now - startWall),
          });
          currentIdx += 1;
          currentStepStart = now;
          if (currentIdx >= scenario.steps.length) {
            void finishGuidedRecording(stepTimings);
            return;
          }
          setGuidedStepIdx(currentIdx);
          setGuidedRemainingMs(scenario.steps[currentIdx].durationMs);
        } else {
          setGuidedRemainingMs(Math.max(0, step.durationMs - stepElapsed));
        }
      }, 60);
    } catch (e) {
      recordingGuidedRef.current = false;
      if (aliveRef.current) {
        setBenchError(`${t("Kayıt başlatılamadı:")} ${(e as Error).message}`);
        setGuidedPhase("idle");
      }
    }
  };

  const stopGuidedEarly = () => {
    void finishGuidedRecording([]);
  };

  const handleImportWav = async (file: File | undefined) => {
    if (!file) return;
    setBenchError("");
    try {
      if (file.size > MAX_IMPORT_WAV_BYTES) {
        setBenchError(
          t(
            "WAV dosyası çok büyük (en fazla {0} MB desteklenir).",
            Math.round(MAX_IMPORT_WAV_BYTES / (1024 * 1024)),
          ),
        );
        return;
      }
      const buf = await file.arrayBuffer();
      if (!aliveRef.current) return;
      const decoded = decodeWav(buf);
      const expectedEvents = buildExpectedEventsForScenario(
        activeScenarioRef.current,
      );
      const nextBench = {
        samples: decoded.samples,
        sampleRate: decoded.sampleRate,
        expectedEvents,
        label: file.name,
      };
      setBenchAudio(nextBench);
      setRecoverableBenchmark(nextBench, []);
      await runReplayForAudio(
        decoded.samples,
        decoded.sampleRate,
        expectedEvents,
      );
    } catch (e) {
      if (aliveRef.current) {
        setBenchError((e as Error).message);
      }
    }
  };

  const filteredLogs = useMemo(() => {
    return logs
      .filter((l) => {
        if (logFilter === "onsets") {
          return l.onsets.length > 0 || l.releases.length > 0;
        }
        if (logFilter === "decisions") {
          return (
            l.accepted ||
            l.rejectedMidis.length > 0 ||
            (l.rejectionReason !== null && l.rejectionReason !== "idle")
          );
        }
        return true;
      })
      .slice(0, 40);
  }, [logs, logFilter]);

  const rawPredictionsList =
    selectedEngineUi === "monophonic-yin"
      ? input.micFrame?.rawDetectedMidi !== null &&
        input.micFrame?.rawDetectedMidi !== undefined
        ? [
            {
              midi: input.micFrame.rawDetectedMidi,
              confidence: input.micFrame.rawConfidence,
              cents: input.micFrame.rawCents ?? 0,
            },
          ]
        : []
      : input.polyRawNotes.map((n) => ({
          midi: n.midi,
          confidence: n.confidence,
          cents: n.cents,
        }));

  const currentRms = input.micFrame?.rms ?? input.level ?? 0;
  const currentPeak = input.micFrame?.peak ?? 0;
  const currentClipping =
    input.micFrame?.clipping ?? currentPeak >= CLIPPING_PEAK;

  const activeGuidedStep = activeScenario.steps[guidedStepIdx];

  return (
    <div className="diagnostics-page" data-testid="diagnostics-page">
      <div className="page-heading">
        <div>
          <span className="eyebrow">{t("GERÇEK PİYANO TANI VE ÖLÇÜM")}</span>
          <h1>{t("Akustik tanılama laboratuvarı.")}</h1>
          <p>
            {t(
              "Ham mikrofon sinyali, motor tahminleri, ret nedenleri ve aynı kayıt üzerinde motor karşılaştırması. Tüm ses cihazda kalır.",
            )}
          </p>
        </div>
        <div className="diag-engine-badges">
          <span className="pill" data-testid="diag-selected-engine">
            {t("Seçili motor:")} {t(ENGINE_LABELS[selectedEngineUi])}
          </span>
          <span
            className={`pill ${engineMismatch ? "warn" : ""}`}
            data-testid="diag-active-engine"
          >
            {t("Etkin motor:")}{" "}
            {input.micOn
              ? input.engineState === "initializing"
                ? `${t(ENGINE_LABELS[activeEngineId])} (${t("hazırlanıyor…")})`
                : input.engineState === "fallback"
                  ? `${t(ENGINE_LABELS[activeEngineId])} (${t("yedek")})`
                  : input.engineState === "unavailable"
                    ? `${t(ENGINE_LABELS[activeEngineId])} (${t("kullanılamıyor")})`
                    : t(ENGINE_LABELS[activeEngineId])
              : input.engineState === "unavailable"
                ? `${t(ENGINE_LABELS[activeEngineId])} (${t("kullanılamıyor")})`
                : t("Mikrofon kapalı")}
          </span>
        </div>
      </div>

      <div className="diag-tabs" role="tablist" aria-label={t("Tanılama sekmeleri")}>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "live"}
          className={tab === "live" ? "primary" : ""}
          onClick={() => setTab("live")}
        >
          {t("Canlı tanılama")}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "benchmark"}
          className={tab === "benchmark" ? "primary" : ""}
          onClick={() => setTab("benchmark")}
        >
          {t("Gerçek piyano testi & tekrar oynatma")}
        </button>
      </div>

      {tab === "live" && (
        <>
          <section className="card">
            <div className="toolbar">
              <button
                type="button"
                className={input.micOn ? "active" : "primary"}
                disabled={input.pending || input.calibrating}
                onClick={() => void input.toggleMic()}
              >
                {input.pending
                  ? t("İzin bekleniyor…")
                  : input.micOn
                    ? t("■ Mikrofonu kapat")
                    : t("◉ Mikrofonu aç")}
              </button>

              <label>
                {t("Tanılama motoru")}
                <select
                  aria-label={t("Tanılama motoru")}
                  value={selectedEngineUi}
                  onChange={(e) =>
                    selectEngine(e.target.value as ReplayEngineId)
                  }
                >
                  <option value="monophonic-yin">
                    {t("Monofonik YIN (Harmonik)")}
                  </option>
                  <option value="dsp-harmonic-salience">
                    {t("DSP Çoklu Nota (Deneysel)")}
                  </option>
                  {input.pitchPleaseAvailable && (
                    <option value="pitchplease-piano">
                      {t("PitchPlease · Piyano Modeli (Yerel)")}
                    </option>
                  )}
                </select>
              </label>

              <label>
                {t("Mikrofon cihazı")}
                <select
                  aria-label={t("Mikrofon cihazı")}
                  value={input.calibration.deviceId ?? ""}
                  onChange={(e) =>
                    void input.selectDevice(e.target.value || null)
                  }
                >
                  <option value="">{t("Varsayılan sistem mikrofonu")}</option>
                  {input.devices.map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label}
                    </option>
                  ))}
                </select>
              </label>

              <button
                type="button"
                disabled={input.calibrating}
                onClick={() => void input.runAmbientCalibration()}
              >
                {input.calibrating
                  ? t("Ortam ölçülüyor…")
                  : t("Ortam gürültüsünü ölç")}
              </button>

              <button
                type="button"
                className={metro ? "active" : ""}
                onClick={() => setMetro((m) => !m)}
              >
                {t("Metronom: ")}
                {metro ? t("açık") : t("kapalı")}
              </button>

              {metro && (
                <label className="tempo">
                  {bpm} {t("BPM")}
                  <input
                    aria-label={t("Tanılama temposu")}
                    type="range"
                    min={40}
                    max={160}
                    step={5}
                    value={bpm}
                    onChange={(e) => setBpm(Number(e.target.value))}
                  />
                </label>
              )}
            </div>
            {(diagError || input.status) && (
              <p
                className={diagError ? "feedback error" : "small"}
                role="status"
                data-testid="diag-status"
              >
                {diagError || t(input.status)}
              </p>
            )}

            <div className="diag-grid">
              <div className="diag-panel">
                <strong>{t("Ham sinyal ve RMS")}</strong>
                <canvas
                  ref={canvasRef}
                  width={420}
                  height={88}
                  className="diag-scope"
                  aria-label={t("Canlı mikrofon dalga biçimi")}
                />
                <div className="diag-kv-grid">
                  <div>
                    <small>{t("RMS")}</small>
                    <strong data-testid="diag-rms">
                      {currentRms.toFixed(4)}
                    </strong>
                  </div>
                  <div>
                    <small>{t("Tepe (Peak)")}</small>
                    <strong>{currentPeak.toFixed(4)}</strong>
                  </div>
                  <div>
                    <small>{t("Algılama eşiği")}</small>
                    <strong>{input.calibration.thresholdRms.toFixed(4)}</strong>
                  </div>
                  <div>
                    <small>{t("Gürültü tabanı")}</small>
                    <strong>{input.calibration.noiseFloorRms.toFixed(4)}</strong>
                  </div>
                </div>
                <div className="toolbar">
                  <span
                    className={`pill ${currentClipping ? "warn" : ""}`}
                    data-testid="diag-clipping"
                  >
                    {currentClipping
                      ? t("Kırpılıyor (Clipping)")
                      : t("Kırpılma yok")}
                  </span>
                  <span className="pill">
                    {input.micFrame
                      ? t(QUALITY_LABEL[input.micFrame.inputQuality])
                      : t("Mikrofon kapalı")}
                  </span>
                  <span className="pill">
                    {t("Engel:")}{" "}
                    {input.micFrame?.blockedReason === "metronome"
                      ? t("Metronom ({0} ms)", input.recognitionConfig.metronomeMuteMs)
                      : input.micFrame?.blockedReason === "playback"
                        ? t("Uygulama sesi")
                        : t("Yok")}
                  </span>
                </div>
              </div>

              <div className="diag-panel">
                <strong>{t("Motor çıktısı, olaylar ve ret nedenleri")}</strong>
                <div className="diag-kv-grid">
                  <div>
                    <small>{t("Beklenen notalar")}</small>
                    <strong data-testid="diag-expected">
                      {expectedMidis.length
                        ? expectedMidis.map((m) => label(m)).join(" + ")
                        : "—"}
                      {repeatTotal > 1
                        ? ` (${repeatCompleted}/${repeatTotal})`
                        : ""}
                    </strong>
                  </div>
                  <div>
                    <small>{t("Ham tahminler (güven)")}</small>
                    <strong data-testid="diag-raw-predictions">
                      {rawPredictionsList.length
                        ? rawPredictionsList
                            .map(
                              (r) =>
                                `${label(r.midi)} (${Math.round(r.confidence * 100)}%)`,
                            )
                            .join(" · ")
                        : "—"}
                    </strong>
                  </div>
                  <div>
                    <small>{t("Aktif izlenen notalar")}</small>
                    <strong data-testid="diag-active-notes">
                      {selectedEngineUi === "monophonic-yin"
                        ? input.micFrame?.detectedMidi !== null &&
                          input.micFrame?.detectedMidi !== undefined
                          ? label(input.micFrame.detectedMidi)
                          : "—"
                        : input.polyNotes.length
                          ? input.polyNotes
                              .map(
                                (n) =>
                                  `${label(n.midi)}#${n.attackId ?? 0}`,
                              )
                              .join(" · ")
                          : "—"}
                    </strong>
                  </div>
                  <div>
                    <small>{t("Gecikme (Kapı / CPU)")}</small>
                    <strong data-testid="diag-latency">
                      {lastDecision.gateLatencyMs !== null
                        ? `${lastDecision.gateLatencyMs} ms (${t("kapı")}) · ${Math.round(lastDecision.computeMs * 10) / 10} ms (${t("CPU")})`
                        : `${Math.round(lastDecision.computeMs * 10) / 10} ms (${t("CPU")})`}
                    </strong>
                  </div>
                </div>
                <div className="toolbar">
                  <span className="pill">
                    {t("Başlangıçlar:")}{" "}
                    {input.polyOnsets.length
                      ? input.polyOnsets.map((o) => label(o.midi)).join(" ")
                      : input.micFrame?.triggered &&
                          input.micFrame.detectedMidi !== null
                        ? label(input.micFrame.detectedMidi)
                        : "—"}
                  </span>
                  <span className="pill">
                    {t("Bırakmalar:")}{" "}
                    {input.polyReleased.length
                      ? input.polyReleased.map((m) => label(m)).join(" ")
                      : input.micFrame?.releasedMidi !== null &&
                          input.micFrame?.releasedMidi !== undefined
                        ? label(input.micFrame.releasedMidi)
                        : "—"}
                  </span>
                  <span
                    className={`pill ${lastDecision.accepted ? "done-pill" : lastDecision.rejectedMidis.length ? "warn" : ""}`}
                    data-testid="diag-rejection-reason"
                  >
                    {lastDecision.accepted
                      ? t("Kabul edildi")
                      : t(
                          REJECTION_LABELS[lastDecision.reason ?? "idle"] ??
                            lastDecision.reason ??
                            "Bekleniyor",
                        )}
                  </span>
                </div>
                {lastDecision.rejectedMidis.length > 0 && (
                  <small>
                    {t("Reddedilen notalar:")}{" "}
                    {lastDecision.rejectedMidis.map((m) => label(m)).join(", ")}
                  </small>
                )}
                {lastDecision.sustainedTailMidis.length > 0 && (
                  <small>
                    {t("Uzayan kuyruk (yeni hata sayılmaz):")}{" "}
                    {lastDecision.sustainedTailMidis
                      .map((m) => label(m))
                      .join(", ")}
                  </small>
                )}
              </div>
            </div>

            <div className="diag-target-bar">
              <strong>{t("Hedef nota / tekrar koruma testi")}</strong>
              <div className="toolbar">
                {TARGET_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className={targetPresetId === p.id ? "active" : ""}
                    onClick={() => applyPreset(p.id)}
                  >
                    {t(p.label)}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => {
                    chordGateRef.current.reset(performance.now(), {
                      clearConsumed: true,
                    });
                    setRepeatCompleted(0);
                    repeatCompletedRef.current = 0;
                  }}
                >
                  {t("↻ Sayacı sıfırla")}
                </button>
              </div>
              <Piano
                lo={48}
                hi={76}
                target={expectedMidis}
                accepted={
                  lastDecision.accepted
                    ? expectedMidis
                    : selectedEngineUi === "monophonic-yin"
                      ? input.micFrame?.detectedMidi &&
                        expectedMidis.includes(input.micFrame.detectedMidi)
                        ? [input.micFrame.detectedMidi]
                        : []
                      : input.polyNotes
                          .map((n) => n.midi)
                          .filter((m) => expectedMidis.includes(m))
                }
                sustained={lastDecision.sustainedTailMidis}
                wrong={lastDecision.rejectedMidis}
                pressed={input.pressed}
                onNote={toggleExpectedKey}
                showNames
              />
            </div>
          </section>

          <section className="card">
            <div className="toolbar">
              <strong>{t("Yerel kayıt ve tanılama dışa aktarımı")}</strong>
              <label className="check">
                <input
                  type="checkbox"
                  data-testid="diag-consent"
                  checked={consentGranted}
                  onChange={(e) => setConsentGranted(e.target.checked)}
                />
                {t(
                  "Mikrofon sesini yalnızca bu cihazda geçici olarak kaydetmeyi ve dosya indirmeyi onaylıyorum",
                )}
              </label>
            </div>
            <div className="toolbar">
              <button
                type="button"
                className={isRecordingLive ? "active" : "primary"}
                disabled={!consentGranted}
                onClick={() =>
                  isRecordingLive
                    ? stopLiveRecording()
                    : void startLiveRecording()
                }
              >
                {isRecordingLive
                  ? t("■ Kaydı durdur")
                  : t("● Ham mikrofon kaydı başlat")}
              </button>
              <button
                type="button"
                disabled={!consentGranted || !liveRecording}
                onClick={() => {
                  if (!liveRecording) return;
                  downloadBinary(
                    `piano-lab-diag-${Date.now()}.wav`,
                    encodeWav(liveRecording.samples, liveRecording.sampleRate),
                    "audio/wav",
                  );
                }}
              >
                {t("WAV dışa aktar")}
              </button>
              <button
                type="button"
                disabled={!consentGranted || (logs.length === 0 && !liveRecording)}
                onClick={() => {
                  const entries =
                    liveRecording?.entries.length
                      ? liveRecording.entries
                      : logs;
                  downloadText(
                    `piano-lab-diag-${Date.now()}.json`,
                    serializeDiagnosticJson({
                      exportedAt: new Date().toISOString(),
                      calibration: input.calibration,
                      config: input.recognitionConfig,
                      timeline: entries,
                    }),
                    "application/json",
                  );
                }}
              >
                {t("Tanılama JSON")}
              </button>
              <button
                type="button"
                disabled={!consentGranted || (logs.length === 0 && !liveRecording)}
                onClick={() => {
                  const entries =
                    liveRecording?.entries.length
                      ? liveRecording.entries
                      : logs;
                  downloadText(
                    `piano-lab-diag-${Date.now()}.csv`,
                    serializeDiagnosticCsv(entries),
                    "text/csv",
                  );
                }}
              >
                {t("Tanılama CSV")}
              </button>
              {liveRecording && (
                <button
                  type="button"
                  onClick={() => void sendLiveToReplay()}
                >
                  {t("Tüm motorlarda tekrar oynat →")}
                </button>
              )}
            </div>
            {liveRecording && (
              <p className="small">
                {t(
                  "Kaydedilen süre: {0} ms · Kırpılan örnek: {1} · Olay sayısı: {2}",
                  liveRecording.durationMs,
                  liveRecording.clippedSamples,
                  liveRecording.entries.length,
                )}
                {liveRecording.truncated
                  ? t(" (kayıt üst sınırı nedeniyle kesildi)")
                  : ""}
              </p>
            )}
          </section>

          <section className="card">
            <div className="toolbar">
              <strong>{t("Yapılandırılabilir algılama eşikleri")}</strong>
              <button
                type="button"
                onClick={() => setShowThresholds((v) => !v)}
              >
                {showThresholds ? t("Gizle") : t("Göster")}
              </button>
              <button
                type="button"
                onClick={() => input.resetRecognitionConfig()}
              >
                {t("Varsayılana sıfırla")}
              </button>
            </div>
            {showThresholds && (
              <div className="mic-cal-grid">
                <label className="mic-cal-field">
                  <span>
                    {t("Metronom susturma penceresi (ms) · {0}", input.recognitionConfig.metronomeMuteMs)}
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={250}
                    step={5}
                    value={input.recognitionConfig.metronomeMuteMs}
                    onChange={(e) =>
                      input.updateRecognitionConfig({
                        metronomeMuteMs: Number(e.target.value),
                      })
                    }
                  />
                </label>
                <label className="mic-cal-field">
                  <span>
                    {t("Bırakma minimum süresi (ms) · {0}", input.recognitionConfig.minReleaseMs)}
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={250}
                    step={5}
                    value={input.recognitionConfig.minReleaseMs}
                    onChange={(e) =>
                      input.updateRecognitionConfig({
                        minReleaseMs: Number(e.target.value),
                      })
                    }
                  />
                </label>
                <label className="mic-cal-field">
                  <span>
                    {t("DSP minimum güven · {0}", input.recognitionConfig.dspMinConfidence.toFixed(2))}
                  </span>
                  <input
                    type="range"
                    min={0.2}
                    max={0.95}
                    step={0.02}
                    value={input.recognitionConfig.dspMinConfidence}
                    onChange={(e) =>
                      input.updateRecognitionConfig({
                        dspMinConfidence: Number(e.target.value),
                      })
                    }
                  />
                </label>
                <label className="mic-cal-field">
                  <span>
                    {t("PitchPlease minimum güven · {0}", input.recognitionConfig.pitchPleaseMinConfidence.toFixed(2))}
                  </span>
                  <input
                    type="range"
                    min={0.15}
                    max={0.9}
                    step={0.02}
                    value={input.recognitionConfig.pitchPleaseMinConfidence}
                    onChange={(e) =>
                      input.updateRecognitionConfig({
                        pitchPleaseMinConfidence: Number(e.target.value),
                      })
                    }
                  />
                </label>
                <label className="mic-cal-field">
                  <span>
                    {t("PitchPlease RMS çarpanı · {0}", input.recognitionConfig.pitchPleaseRmsGateFactor.toFixed(2))}
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={input.recognitionConfig.pitchPleaseRmsGateFactor}
                    onChange={(e) =>
                      input.updateRecognitionConfig({
                        pitchPleaseRmsGateFactor: Number(e.target.value),
                      })
                    }
                  />
                </label>
                <label className="mic-cal-field">
                  <span>
                    {t("Monofonik YIN güven eşiği · {0}", input.recognitionConfig.monophonicConfidenceThreshold.toFixed(2))}
                  </span>
                  <input
                    type="range"
                    min={0.35}
                    max={0.9}
                    step={0.02}
                    value={input.recognitionConfig.monophonicConfidenceThreshold}
                    onChange={(e) =>
                      input.updateRecognitionConfig({
                        monophonicConfidenceThreshold: Number(e.target.value),
                      })
                    }
                  />
                </label>
                <label className="mic-cal-field">
                  <span>
                    {t("Akor eşzamanlı yayılım (ms) · {0}", input.recognitionConfig.maxOnsetSpreadMs)}
                  </span>
                  <input
                    type="range"
                    min={80}
                    max={500}
                    step={10}
                    value={input.recognitionConfig.maxOnsetSpreadMs}
                    onChange={(e) =>
                      input.updateRecognitionConfig({
                        maxOnsetSpreadMs: Number(e.target.value),
                      })
                    }
                  />
                </label>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={input.recognitionConfig.ignoreSustainedTailExtra}
                    onChange={(e) =>
                      input.updateRecognitionConfig({
                        ignoreSustainedTailExtra: e.target.checked,
                      })
                    }
                  />
                  {t("Önceki uzayan notaları fazladan nota sayma")}
                </label>
              </div>
            )}
          </section>

          <section className="card">
            <div className="toolbar">
              <strong>{t("Olay günlüğü")}</strong>
              <select
                aria-label={t("Olay günlüğü filtresi")}
                value={logFilter}
                onChange={(e) => setLogFilter(e.target.value as LogFilter)}
              >
                <option value="all">{t("Tüm kareler")}</option>
                <option value="onsets">{t("Başlangıç / Bırakma")}</option>
                <option value="decisions">{t("Kabul / Ret")}</option>
              </select>
              <button type="button" onClick={() => setLogs([])}>
                {t("Günlüğü temizle")}
              </button>
            </div>
            <div className="diag-table-wrap">
              <table className="diag-table">
                <thead>
                  <tr>
                    <th>{t("Zaman")}</th>
                    <th>{t("Etkin motor")}</th>
                    <th>{t("RMS")}</th>
                    <th>{t("Ham tahmin")}</th>
                    <th>{t("Başlangıç / Bırak")}</th>
                    <th>{t("Durum / Ret nedeni")}</th>
                    <th>{t("Gecikme")}</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredLogs.length === 0 ? (
                    <tr>
                      <td colSpan={7}>
                        {t("Henüz tanılama olayı yok. Mikrofonu açıp piyano çalın.")}
                      </td>
                    </tr>
                  ) : (
                    filteredLogs.map((row, idx) => (
                      <tr key={`${row.timeMs}-${idx}`}>
                        <td>{row.timeMs} ms</td>
                        <td>{t(ENGINE_LABELS[row.activeEngine])}</td>
                        <td>
                          {row.rms.toFixed(4)}
                          {row.clipping ? " (!)" : ""}
                        </td>
                        <td>
                          {row.rawPredictions.length
                            ? row.rawPredictions
                                .map(
                                  (r) =>
                                    `${label(r.midi)}:${Math.round(r.confidence * 100)}%`,
                                )
                                .join(" ")
                            : "—"}
                        </td>
                        <td>
                          {row.onsets.length
                            ? `+${row.onsets.map((m) => label(m)).join(",")}`
                            : ""}
                          {row.releases.length
                            ? ` -${row.releases.map((m) => label(m)).join(",")}`
                            : ""}
                          {!row.onsets.length && !row.releases.length ? "—" : ""}
                        </td>
                        <td>
                          {row.accepted
                            ? t("Kabul edildi")
                            : t(
                                REJECTION_LABELS[row.rejectionReason ?? "idle"] ??
                                  row.rejectionReason ??
                                  "—",
                              )}
                        </td>
                        <td>
                          {row.latencyMs !== null ? `${row.latencyMs} ms` : "—"}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}

      {tab === "benchmark" && (
        <>
          <section className="card">
            <div className="toolbar">
              <label>
                {t("Rehberli piyano testi")}
                <select
                  aria-label={t("Rehberli piyano testi")}
                  value={scenarioId}
                  onChange={(e) => {
                    setScenarioId(e.target.value as GuidedScenarioId);
                    setGuidedPhase("idle");
                  }}
                >
                  {GUIDED_BENCHMARK_SCENARIOS.map((s) => (
                    <option key={s.id} value={s.id}>
                      {t(s.title)}
                    </option>
                  ))}
                </select>
              </label>

              <label className="check">
                <input
                  type="checkbox"
                  checked={guidedAudibleMetronome}
                  onChange={(e) => setGuidedAudibleMetronome(e.target.checked)}
                />
                {t("Rehber sırasında sesli metronom (yalnızca kulaklıkla)")}
              </label>

              <label className="check">
                <input
                  type="checkbox"
                  data-testid="bench-consent"
                  checked={consentGranted}
                  onChange={(e) => setConsentGranted(e.target.checked)}
                />
                {t("Yerel kayıt ve dışa aktarımı onayla")}
              </label>
            </div>

            <p>{t(activeScenario.description)}</p>

            <div className="diag-guided-banner" data-testid="diag-guided-prompt">
              {guidedPhase === "countdown" && (
                <>
                  <span className="pill">{t("HAZIRLAN")}</span>
                  <h2>{t("Kayıt başlıyor…")}</h2>
                  <p>{Math.ceil(guidedRemainingMs / 1000)} s</p>
                </>
              )}
              {guidedPhase === "running" && activeGuidedStep && (
                <>
                  <span className="pill">
                    {t("Adım {0} / {1}", guidedStepIdx + 1, activeScenario.steps.length)}
                  </span>
                  <h2>{t(activeGuidedStep.label)}</h2>
                  <p>{t(activeGuidedStep.instruction)}</p>
                  <div className="toolbar">
                    <strong>
                      {activeGuidedStep.midis.length
                        ? activeGuidedStep.midis.map((m) => label(m)).join(" + ")
                        : t("Sessiz / Sustur")}
                    </strong>
                    {activeGuidedStep.dynamicHint && (
                      <span className="pill">
                        {t("Gürlük:")} {activeGuidedStep.dynamicHint}
                      </span>
                    )}
                    {activeGuidedStep.pedalHint && (
                      <span className="pill">
                        {activeGuidedStep.pedalHint === "down"
                          ? t("Pedal basılı")
                          : t("Pedalı bırak")}
                      </span>
                    )}
                    <span className="pill">
                      {(guidedRemainingMs / 1000).toFixed(1)} s
                    </span>
                  </div>
                </>
              )}
              {(guidedPhase === "idle" || guidedPhase === "done") && (
                <>
                  <span className="pill">
                    {t("{0} adım", activeScenario.steps.length)}
                  </span>
                  <h2>{t(activeScenario.title)}</h2>
                  <p>
                    {t(
                      "Kayıt sırasında ekrandaki yönergeye göre piyanonda çalın; ardından aynı ses üç motorda da yeniden oynatılır.",
                    )}
                  </p>
                </>
              )}
            </div>

            <div className="toolbar">
              {guidedPhase === "countdown" || guidedPhase === "running" ? (
                <button
                  type="button"
                  className="active"
                  onClick={stopGuidedEarly}
                >
                  {t("■ Kaydı bitir ve analiz et")}
                </button>
              ) : (
                <button
                  type="button"
                  className="primary"
                  disabled={!consentGranted}
                  onClick={() => void startGuidedBenchmark()}
                >
                  {t("▶ Rehberli testi kaydet")}
                </button>
              )}

              <label className="file-button">
                {t("WAV dosyası içe aktar")}
                <input
                  aria-label={t("WAV dosyası içe aktar")}
                  type="file"
                  accept=".wav,audio/wav"
                  onChange={(e) => {
                    void handleImportWav(e.target.files?.[0]);
                    e.target.value = "";
                  }}
                />
              </label>

              {benchAudio && (
                <button
                  type="button"
                  disabled={replayRunning}
                  onClick={() =>
                    void runReplayForAudio(
                      benchAudio.samples,
                      benchAudio.sampleRate,
                      benchAudio.expectedEvents,
                    )
                  }
                >
                  {replayRunning
                    ? t("Motorlar çalıştırılıyor…")
                    : t("↻ Aynı kaydı tüm motorlarda tekrar oynat")}
                </button>
              )}
            </div>

            {benchError && (
              <p className="feedback error" role="status">
                {benchError}
              </p>
            )}
          </section>

          {benchAudio && (
            <section className="card">
              <div className="toolbar">
                <strong>
                  {t("Motor karşılaştırma sonuçları")} · {benchAudio.label}
                </strong>
                <button
                  type="button"
                  disabled={!consentGranted}
                  onClick={() =>
                    downloadBinary(
                      `piano-lab-${scenarioId}-${Date.now()}.wav`,
                      encodeWav(benchAudio.samples, benchAudio.sampleRate),
                      "audio/wav",
                    )
                  }
                >
                  {t("WAV indir")}
                </button>
                <button
                  type="button"
                  disabled={!consentGranted || replayResults.length === 0}
                  onClick={() => {
                    const summaryRows = replayResults.map(
                      ({ timeline: _tl, ...rest }) => rest,
                    );
                    const combinedTimeline = replayResults.flatMap(
                      (r) => r.timeline,
                    );
                    downloadText(
                      `piano-lab-benchmark-${scenarioId}-${Date.now()}.json`,
                      serializeDiagnosticJson({
                        exportedAt: new Date().toISOString(),
                        calibration: input.calibration,
                        config: input.recognitionConfig,
                        scenarioId,
                        results: summaryRows,
                        timeline: combinedTimeline,
                      }),
                      "application/json",
                    );
                  }}
                >
                  {t("Rapor JSON indir")}
                </button>
                <button
                  type="button"
                  disabled={!consentGranted || replayResults.length === 0}
                  onClick={() => {
                    const combinedTimeline = replayResults.flatMap(
                      (r) => r.timeline,
                    );
                    downloadText(
                      `piano-lab-benchmark-${scenarioId}-${Date.now()}.csv`,
                      serializeDiagnosticCsv(combinedTimeline),
                      "text/csv",
                    );
                  }}
                >
                  {t("Olay CSV indir")}
                </button>
              </div>

              <div className="diag-table-wrap">
                <table className="diag-table" data-testid="diag-replay-table">
                  <thead>
                    <tr>
                      <th>{t("Motor")}</th>
                      <th>{t("Precision")}</th>
                      <th>{t("Recall")}</th>
                      <th>{t("F1")}</th>
                      <th>{t("Kaçırılan")}</th>
                      <th>{t("Yinelenen")}</th>
                      <th>{t("Yanlış pozitif")}</th>
                      <th>{t("Akor doğruluğu")}</th>
                      <th>{t("Gecikme (Med / P95)")}</th>
                      <th>{t("Uzayan 4× koruma")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {replayResults.map((r) => (
                      <tr key={r.engine}>
                        <td>{t(ENGINE_LABELS[r.engine])}</td>
                        {!r.available ? (
                          <td colSpan={9}>
                            {t(r.unavailableReason ?? "Kullanılamıyor")}
                          </td>
                        ) : (
                          <>
                            <td>{Math.round(r.precision * 100)}%</td>
                            <td>{Math.round(r.recall * 100)}%</td>
                            <td>{Math.round(r.f1 * 100)}%</td>
                            <td>{r.missedNotes}</td>
                            <td>{r.duplicateTriggers}</td>
                            <td>{r.falsePositives}</td>
                            <td>
                              {r.exactChordAccuracy !== null
                                ? `${Math.round(r.exactChordAccuracy * 100)}%`
                                : "—"}
                            </td>
                            <td>
                              {r.medianLatencyMs !== null
                                ? `${Math.round(r.medianLatencyMs)} / ${Math.round(r.p95LatencyMs ?? r.medianLatencyMs)} ms`
                                : "—"}
                            </td>
                            <td>
                              {r.sustainedSingleNoteGuard.status === "no-detection"
                                ? t(
                                    "Algılanamadı ({0}/4)",
                                    r.sustainedSingleNoteGuard
                                      .groupsCompletedOnSingleWindow,
                                  )
                                : r.sustainedSingleNoteGuard.passed
                                  ? t(
                                      "✓ Geçti ({0}/4)",
                                      r.sustainedSingleNoteGuard
                                        .groupsCompletedOnSingleWindow,
                                    )
                                  : t(
                                      "✗ Hata ({0}/4)",
                                      r.sustainedSingleNoteGuard
                                        .groupsCompletedOnSingleWindow,
                                    )}
                            </td>
                          </>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
