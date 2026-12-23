import { t, useLocale, pieceName } from "../i18n";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Piece, HandChoice, Evidence, NoteEvent, Hand } from "../types";
import { playbackEvents, selectEvents, weakerEvidence } from "../practice";
import {
  applySimultaneousGateDecision,
  buildPracticeTimeline,
  describeGroupActions,
  evaluateSingleGroupNote,
  expectedBeatTimeMs,
  groupAccuracySummary,
  initialGroupPractice,
  moveGroupPosition,
  pruneCarryoverHeldMidis,
  recordRejectedGateExtraAttempt,
  scaleTempo,
  sliceLoopEvents,
  splitPhraseChunks,
  TEMPO_PRESETS,
  type HandActionCue,
  type NotationViewMode,
  type PracticeMode,
} from "../practice/groups";
import {
  SimultaneousChordGate,
  type ChordGateRejectionReason,
} from "../practice/chordFeedback";
import type { PolyphonicMicStatus } from "../input/microphone";
import { defaultRecognitionConfig } from "../input/recognitionConfig";
import {
  buildPracticePresentationSnapshot,
  computePlaybackSnapshotAtBeat,
  type PlaybackSnapshot,
  type RecentAcceptanceFlash,
} from "../practice/presentation";
import {
  globalPracticeTrace,
  installPracticeTraceGlobal,
} from "../practice/trace";
import { parseTimeSignature, type ClefMode } from "../notation/model";
import { label, english, fingerNames } from "../theory";
import { evidenceLabel } from "../persistence";
import { Piano } from "./Piano";
import { PracticeRoll } from "./PracticeRoll";
import { StaffNotation } from "./StaffNotation";
import { exerciseRange } from "./pianoGeometry";
import { useInstruments, InputControls } from "./useInstruments";
import { QUALITY_LABEL } from "./MicCalibrationPanel";

export interface SessionProps {
  onComplete: (
    id: string,
    hand: HandChoice,
    evidence: Evidence,
    correct: number,
    attempts: number,
  ) => void;
  onActivity: () => void;
}

export interface PracticeSessionSummary {
  id: string;
  hand: HandChoice;
  fullHands: boolean;
  evidence: Evidence;
  pitchAccuracy: number;
  rhythmAccuracy: number | null;
  mode: PracticeMode;
  assisted: boolean;
  arpeggioUsed: boolean;
  experimentalAcoustic: boolean;
  simultaneousVerified: boolean;
}

interface PolyLiveState {
  matched: number[];
  missing: number[];
  wrong: number[];
  sustained: number[];
  reason: ChordGateRejectionReason;
}

const IDLE_POLY_LIVE_STATE: PolyLiveState = {
  matched: [],
  missing: [],
  wrong: [],
  sustained: [],
  reason: "idle",
};

function HandFingerGuideCard({
  guideHand,
  cue,
  showFingers,
  isImportedMidi,
  isCompleted,
}: {
  guideHand: Hand;
  cue: HandActionCue;
  showFingers: boolean;
  isImportedMidi: boolean;
  isCompleted: boolean;
}) {
  const fingerOrder = guideHand === "L" ? [5, 4, 3, 2, 1] : [1, 2, 3, 4, 5];
  const pressFingers = new Set(
    showFingers
      ? cue.press.map((p) => p.finger).filter((f) => f > 0)
      : [],
  );
  const holdFingers = new Set(
    showFingers
      ? cue.hold.map((h) => h.finger).filter((f) => f > 0)
      : [],
  );
  const hasActions =
    cue.press.length > 0 || cue.hold.length > 0 || cue.release.length > 0;

  return (
    <div
      className={`finger-hand-card ${guideHand === "L" ? "is-left" : "is-right"}`}
      data-testid={`finger-guide-${guideHand}`}
    >
      <span className="finger-hand-title">
        {guideHand === "L" ? t("SOL EL") : t("SAĞ EL")}
      </span>
      <div className="fingers" aria-hidden="true">
        {fingerOrder.map((f) => {
          const isPress = pressFingers.has(f);
          const isHold = !isPress && holdFingers.has(f);
          return (
            <b
              key={f}
              className={`${isPress ? "selected" : ""} ${isHold ? "held" : ""}`}
            >
              {f}
            </b>
          );
        })}
      </div>
      {isCompleted ? (
        <small className="finger-empty">{t("Bölüm tamamlandı")}</small>
      ) : !hasActions ? (
        <small className="finger-empty">{t("Bu vuruşta dinlen")}</small>
      ) : (
        <ul className="finger-actions">
          {cue.press.map((item) => (
            <li key={`p-${item.midi}-${item.finger}`} className="finger-action-row">
              <span
                className={`action-badge ${item.isRepeat ? "repeat" : "press"}`}
              >
                {item.isRepeat ? t("Bırak ve bas") : t("Bas")}
              </span>
              <strong>{label(item.midi)}</strong>
              {showFingers && item.finger > 0 ? (
                <span>
                  {t("Parmak {0}", item.finger)} · {t(fingerNames[item.finger])}
                </span>
              ) : isImportedMidi ? (
                <span>{t("Parmak belirtilmemiş (içe aktarılan MIDI)")}</span>
              ) : null}
            </li>
          ))}
          {cue.hold.map((item) => (
            <li key={`h-${item.midi}-${item.finger}`} className="finger-action-row">
              <span className="action-badge hold">{t("Tut")}</span>
              <strong>{label(item.midi)}</strong>
              {showFingers && item.finger > 0 ? (
                <span>
                  {t("Parmak {0}", item.finger)} · {t(fingerNames[item.finger])}
                </span>
              ) : null}
            </li>
          ))}
          {cue.release.map((item) => (
            <li key={`r-${item.midi}-${item.finger}`} className="finger-action-row">
              <span className="action-badge release">{t("Bırak")}</span>
              <strong>{label(item.midi)}</strong>
              {showFingers && item.finger > 0 ? (
                <span>
                  {t("Parmak {0}", item.finger)} · {t(fingerNames[item.finger])}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function Practice({
  piece,
  onComplete,
  onActivity,
  onNext,
  bestScores,
  onBest,
  clef = "auto",
  timeSignature = "4/4",
  keySignature = "C",
  defaultView = "combined",
  defaultMode = "wait",
  allowViewSwitch = true,
  hideFingersByDefault = false,
  hideNoteNamesByDefault = false,
  requireFullHands = false,
  onSessionComplete,
}: {
  piece: Piece;
  onNext?: () => void;
  bestScores: Record<string, number>;
  onBest: (key: string, value: number) => void;
  clef?: ClefMode;
  timeSignature?: string;
  keySignature?: string;
  defaultView?: NotationViewMode;
  defaultMode?: PracticeMode;
  allowViewSwitch?: boolean;
  hideFingersByDefault?: boolean;
  hideNoteNamesByDefault?: boolean;
  requireFullHands?: boolean;
  onSessionComplete?: (summary: PracticeSessionSummary) => void;
} & SessionProps) {
  useLocale();
  const isImportedMidi = piece.id.startsWith("midi-");
  const hasRightHand = piece.events.some((e) => e.hand === "R");
  const hasLeftHand = piece.events.some((e) => e.hand === "L");
  const hasBothHands = hasRightHand && hasLeftHand;

  const initialHand: HandChoice =
    piece.defaultHand ?? (hasBothHands ? "all" : hasRightHand ? "R" : "L");
  const initialHasSimultaneous = useMemo(
    () =>
      buildPracticeTimeline(selectEvents(piece.events, initialHand)).groups.some(
        (g) => g.midis.length > 1,
      ),
    [piece.events, initialHand],
  );
  const [hand, setHand] = useState<HandChoice>(initialHand);
  const [mode, setMode] = useState<PracticeMode>(defaultMode);
  const [view, setView] = useState<NotationViewMode>(defaultView);
  const [state, setState] = useState(() => initialGroupPractice(defaultMode));
  const stateRef = useRef(state);
  const modeRef = useRef(mode);
  modeRef.current = mode;

  const [bpm, setBpm] = useState(80);
  const [tempoScale, setTempoScale] = useState(1.0);
  const [metro, setMetro] = useState(defaultMode === "rhythm");
  const [names, setNames] = useState(!hideNoteNamesByDefault);
  const [showFingers, setShowFingers] = useState(
    !hideFingersByDefault && !isImportedMidi,
  );
  const [arpeggioFallback, setArpeggioFallback] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [rollRun, setRollRun] = useState(0);
  const [demoEvents, setDemoEvents] = useState<NoteEvent[]>([]);
  const [loopEnabled, setLoopEnabled] = useState(false);
  const [loopStart, setLoopStart] = useState(1);
  const [loopEnd, setLoopEnd] = useState(2);
  const [phraseIdx, setPhraseIdx] = useState(0);
  const [completedPhrases, setCompletedPhrases] = useState<number[]>([]);
  const [countInBeat, setCountInBeat] = useState<number | null>(null);
  const [rhythmAnchorMs, setRhythmAnchorMs] = useState<number | null>(null);
  const [playbackSnapshot, setPlaybackSnapshot] = useState<PlaybackSnapshot>({
    beat: null,
    playbackGroupIndex: null,
    playbackTargetMidis: [],
    playbackSustainedMidis: [],
  });
  const [lastAccepted, setLastAccepted] =
    useState<RecentAcceptanceFlash | null>(null);
  const [partialHandNotice, setPartialHandNotice] = useState(false);
  const [polyGateReason, setPolyGateReason] =
    useState<ChordGateRejectionReason>("idle");
  const [polyLiveState, setPolyLiveState] =
    useState<PolyLiveState>(IDLE_POLY_LIVE_STATE);

  const saved = useRef(false);
  const rhythmAnchorRef = useRef<number | null>(null);
  const countInPendingRef = useRef(false);
  const lastRejectedAttemptKeyRef = useRef<string | null>(null);
  const lastGuardTraceKeyRef = useRef<string | null>(null);
  const lastAcceptedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const polyLiveStateRef = useRef<PolyLiveState>(IDLE_POLY_LIVE_STATE);
  const polyGateReasonRef = useRef<ChordGateRejectionReason>("idle");
  const chordGateRef = useRef(new SimultaneousChordGate());
  const heldRef = useRef<Set<number>>(new Set());
  const polyExpRef = useRef(false);
  const handRef = useRef(hand);
  handRef.current = hand;
  const arpeggioFallbackRef = useRef(arpeggioFallback);
  arpeggioFallbackRef.current = arpeggioFallback;
  const recognitionConfigRef = useRef(defaultRecognitionConfig());
  const handlePolyFrameRef = useRef<(frame: PolyphonicMicStatus) => void>(
    () => {},
  );

  useEffect(() => {
    installPracticeTraceGlobal();
    return () => {
      if (lastAcceptedTimerRef.current) {
        clearTimeout(lastAcceptedTimerRef.current);
      }
    };
  }, []);

  const flashAcceptedGroup = useCallback(
    (group: (typeof groupsRef.current)[number] | undefined, attackIds?: number[]) => {
      if (!group) return;
      if (lastAcceptedTimerRef.current) {
        clearTimeout(lastAcceptedTimerRef.current);
      }
      setLastAccepted({
        groupIndex: group.index,
        midis: group.midis,
        atMs: performance.now(),
        attackIds,
      });
      lastAcceptedTimerRef.current = setTimeout(() => {
        setLastAccepted(null);
        lastAcceptedTimerRef.current = null;
      }, 480);
    },
    [],
  );

  const updatePolyLiveUi = useCallback(
    (nextReason: ChordGateRejectionReason, nextLive: PolyLiveState) => {
      const prev = polyLiveStateRef.current;
      const sameArr = (a: number[], b: number[]) =>
        a.length === b.length && a.every((v, idx) => v === b[idx]);
      if (polyGateReasonRef.current !== nextReason) {
        polyGateReasonRef.current = nextReason;
        setPolyGateReason(nextReason);
      }
      if (
        prev.reason !== nextLive.reason ||
        !sameArr(prev.matched, nextLive.matched) ||
        !sameArr(prev.missing, nextLive.missing) ||
        !sameArr(prev.wrong, nextLive.wrong) ||
        !sameArr(prev.sustained, nextLive.sustained)
      ) {
        polyLiveStateRef.current = nextLive;
        setPolyLiveState(nextLive);
      }
    },
    [],
  );

  const effectiveShowFingers = showFingers && !isImportedMidi;
  const effectiveBpm = scaleTempo(bpm, tempoScale);
  const parsedTs = useMemo(
    () => parseTimeSignature(timeSignature),
    [timeSignature],
  );
  const beatsPerMeasure =
    parsedTs.beatValue === 8
      ? parsedTs.beats / 2
      : parsedTs.beats * (4 / parsedTs.beatValue);
  const beatsPerBarCountIn = Math.max(1, Math.round(beatsPerMeasure));

  const handEvents = useMemo(
    () => selectEvents(piece.events, hand),
    [piece, hand],
  );
  const totalMeasures = useMemo(() => {
    const maxBeat = handEvents.reduce(
      (mx, e) => Math.max(mx, e.t + Math.max(0.25, e.d)),
      0,
    );
    return Math.max(1, Math.ceil((maxBeat - 1e-6) / beatsPerMeasure));
  }, [handEvents, beatsPerMeasure]);

  const activeLoopRange: [number, number] | null = useMemo(
    () =>
      loopEnabled && totalMeasures >= 2
        ? [
            Math.max(1, Math.min(loopStart, totalMeasures)),
            Math.max(1, Math.min(Math.max(loopStart, loopEnd), totalMeasures)),
          ]
        : null,
    [loopEnabled, totalMeasures, loopStart, loopEnd],
  );

  const baseEvents = useMemo(
    () => sliceLoopEvents(handEvents, activeLoopRange, beatsPerMeasure),
    [handEvents, activeLoopRange, beatsPerMeasure],
  );
  const baseTimeline = useMemo(
    () => buildPracticeTimeline(baseEvents, { beatsPerMeasure }),
    [baseEvents, beatsPerMeasure],
  );
  const phraseChunks = useMemo(
    () => splitPhraseChunks(baseTimeline.groups, 2, beatsPerMeasure),
    [baseTimeline.groups, beatsPerMeasure],
  );

  const activeChunk =
    mode === "listen-repeat" && phraseChunks.length > 0
      ? phraseChunks[Math.min(phraseIdx, phraseChunks.length - 1)]
      : null;

  const activeTimeline = useMemo(
    () =>
      activeChunk
        ? buildPracticeTimeline(activeChunk.events, { beatsPerMeasure })
        : baseTimeline,
    [activeChunk, baseTimeline, beatsPerMeasure],
  );
  const events = activeTimeline.events;
  const groups = activeTimeline.groups;
  const currentGroup = groups[state.position];
  const groupsRef = useRef(groups);
  groupsRef.current = groups;
  const loopEnabledRef = useRef(loopEnabled);
  loopEnabledRef.current = loopEnabled;
  const phraseChunksRef = useRef(phraseChunks);
  phraseChunksRef.current = phraseChunks;
  const phraseIdxRef = useRef(phraseIdx);
  phraseIdxRef.current = phraseIdx;
  const completedPhrasesRef = useRef(completedPhrases);
  completedPhrasesRef.current = completedPhrases;
  const phraseSummariesRef = useRef<Map<number, typeof stateRef.current>>(
    new Map(),
  );

  const finishIfNeeded = useCallback(
    (next: typeof stateRef.current, activeHand: HandChoice) => {
      onBest(piece.id + ":" + activeHand, next.correct);

      // Section loops are drills only — never award full piece/lesson completion
      if (loopEnabledRef.current) return;
      if (!next.completed) return;

      let finalState = next;

      // In Listen-and-Repeat mode, require ALL phrase chunks before recording full completion
      // and aggregate evidence/accuracy across every completed phrase.
      if (
        modeRef.current === "listen-repeat" &&
        phraseChunksRef.current.length > 0
      ) {
        const curPhrase = phraseIdxRef.current;
        phraseSummariesRef.current.set(curPhrase, next);
        const nextPhrases = completedPhrasesRef.current.includes(curPhrase)
          ? completedPhrasesRef.current
          : [...completedPhrasesRef.current, curPhrase];
        completedPhrasesRef.current = nextPhrases;
        setCompletedPhrases(nextPhrases);

        if (nextPhrases.length < phraseChunksRef.current.length) {
          const nextPending = phraseChunksRef.current.findIndex(
            (_, i) => !nextPhrases.includes(i),
          );
          if (nextPending >= 0) {
            setPhraseIdx(nextPending);
          }
          const fresh = initialGroupPractice("listen-repeat");
          stateRef.current = fresh;
          setState(fresh);
          return;
        }

        const allPhrases = [...phraseSummariesRef.current.values()];
        if (allPhrases.length > 1) {
          finalState = {
            ...next,
            correct: allPhrases.reduce((s, p) => s + p.correct, 0),
            attempts: allPhrases.reduce((s, p) => s + p.attempts, 0),
            evidence: allPhrases.reduce<Evidence>(
              (acc, p) => weakerEvidence(acc, p.evidence),
              allPhrases[0].evidence,
            ),
            assisted: allPhrases.some((p) => p.assisted),
            arpeggioUsed: allPhrases.some((p) => p.arpeggioUsed),
            experimentalAcoustic: allPhrases.some((p) => p.experimentalAcoustic),
            simultaneousVerified: allPhrases.every((p) => p.simultaneousVerified),
            timingOffsetsMs: allPhrases.flatMap((p) => p.timingOffsetsMs),
            onTimeHits: allPhrases.reduce((s, p) => s + p.onTimeHits, 0),
            rhythmAttempts: allPhrases.reduce((s, p) => s + p.rhythmAttempts, 0),
          };
        }
      }

      const fullHands = !hasBothHands || activeHand === "all";
      if (requireFullHands && !fullHands) {
        setPartialHandNotice(true);
        return;
      }

      if (!saved.current) {
        saved.current = true;
        onComplete(
          piece.id,
          activeHand,
          finalState.evidence,
          finalState.correct,
          finalState.attempts,
        );
        const summary = groupAccuracySummary(finalState);
        onSessionComplete?.({
          id: piece.id,
          hand: activeHand,
          fullHands,
          evidence: finalState.evidence,
          pitchAccuracy: summary.pitchAccuracy,
          rhythmAccuracy: summary.rhythmAccuracy,
          mode: modeRef.current,
          assisted: finalState.assisted,
          arpeggioUsed: finalState.arpeggioUsed,
          experimentalAcoustic: finalState.experimentalAcoustic,
          simultaneousVerified: finalState.simultaneousVerified,
        });
      }
    },
    [
      piece.id,
      onBest,
      onComplete,
      onSessionComplete,
      hasBothHands,
      requireFullHands,
    ],
  );

  const computeTimingErrorMs = useCallback(
    (
      groupIndex: number,
      onsetWallMs?: number,
      allowInitAnchor = true,
    ): number | undefined => {
      if (modeRef.current !== "rhythm") return undefined;
      const g = groupsRef.current[groupIndex];
      if (!g) return undefined;
      const now = onsetWallMs ?? performance.now();
      const baseStart = groupsRef.current[0]?.startBeat ?? 0;

      if (rhythmAnchorRef.current === null) {
        if (!allowInitAnchor) return undefined;
        const clock = inputAudioRef.current?.getMetronomeClock();
        if (clock) {
          const intervalMs = 60000 / Math.max(30, clock.bpm);
          const elapsedBeats = Math.round((now - clock.startWallMs) / intervalMs);
          rhythmAnchorRef.current = clock.startWallMs + elapsedBeats * intervalMs;
        } else {
          rhythmAnchorRef.current = now;
        }
        setRhythmAnchorMs(rhythmAnchorRef.current);
      }

      const expected = expectedBeatTimeMs(
        rhythmAnchorRef.current,
        g.startBeat,
        baseStart,
        effectiveBpm,
      );
      return Math.round(now - expected);
    },
    [effectiveBpm],
  );

  const input = useInstruments(
    (n, source, timestampMs) => {
      onActivity();
      // In experimental polyphonic mic mode, all mic inputs (simultaneous or arpeggio fallback) flow through handlePolyFrameRef
      if (source === "microphone" && polyExpRef.current) {
        return;
      }
      if (modeRef.current === "rhythm" && countInPendingRef.current) {
        return;
      }
      const prevPos = stateRef.current.position;
      const prevGroup = groupsRef.current[prevPos];
      const matchesTarget = prevGroup ? prevGroup.midis.includes(n) : false;
      const next = evaluateSingleGroupNote(
        stateRef.current,
        groupsRef.current,
        n,
        source,
        {
          mode: modeRef.current,
          heldMidis: heldRef.current,
          allowedSustainedMidis: prevGroup?.sustainedMidis,
          allowArpeggioFallback: arpeggioFallbackRef.current,
          timingErrorMs: computeTimingErrorMs(
            prevPos,
            timestampMs,
            matchesTarget,
          ),
        },
      );
      if (next.position !== prevPos) {
        chordGateRef.current.advanceGroup(performance.now());
        lastRejectedAttemptKeyRef.current = null;
        flashAcceptedGroup(prevGroup);
        updatePolyLiveUi("idle", IDLE_POLY_LIVE_STATE);
        input.clearPolyphonicDetections(false);
      }
      stateRef.current = next;
      setState(next);
      finishIfNeeded(next, handRef.current);
    },
    (held) => {
      heldRef.current = held;
      const cur = stateRef.current;
      if (cur.carryoverHeldMidis.some((n) => !held.has(n))) {
        const pruned = {
          ...cur,
          carryoverHeldMidis: cur.carryoverHeldMidis.filter((n) => held.has(n)),
        };
        stateRef.current = pruned;
        setState(pruned);
      }
    },
    {
      initialPolyphonicExperimental: initialHasSimultaneous,
      onPolyphonicFrame: (frame) => {
        handlePolyFrameRef.current(frame);
      },
      onMicFrame: (frame) => {
        if (!polyExpRef.current && (frame.triggered || frame.blockedReason !== null)) {
          const curGroup = groupsRef.current[stateRef.current.position];
          globalPracticeTrace.record({
            timeMs: Math.round(frame.timeMs),
            phase: "frame",
            pieceId: piece.id,
            engineRequested: "monophonic-yin",
            engineActive: "monophonic-yin",
            engineState: frame.blockedReason ? "idle" : "active",
            blockReason: frame.blockedReason,
            rawCandidates:
              frame.rawDetectedMidi !== null
                ? [
                    {
                      midi: frame.rawDetectedMidi,
                      confidence: Math.round(frame.rawConfidence * 1000) / 1000,
                      cents: frame.rawCents ?? undefined,
                    },
                  ]
                : [],
            trackedActive:
              frame.detectedMidi !== null
                ? [
                    {
                      midi: frame.detectedMidi,
                      confidence: Math.round(frame.confidence * 1000) / 1000,
                    },
                  ]
                : [],
            onsets:
              frame.triggered && frame.detectedMidi !== null
                ? [frame.detectedMidi]
                : [],
            releases: frame.releasedMidi !== null ? [frame.releasedMidi] : [],
            gateReason: frame.rejectionReason,
            groupIndex: curGroup?.index ?? null,
            expectedGroupId: curGroup?.index ?? null,
            expectedMidis: curGroup?.midis ?? [],
            allowedSustainedMidis: curGroup?.sustainedMidis ?? [],
            accepted: false,
            renderedTargetMidis: curGroup?.midis ?? [],
            renderedAcceptedCount: stateRef.current.acceptedGroups.length,
            renderedWrongMidis: stateRef.current.wrongMidis,
            guardExit:
              curGroup &&
              curGroup.midis.length > 1 &&
              !arpeggioFallbackRef.current
                ? "mono-chord-conflict"
                : null,
          });
        }
      },
    },
  );
  const inputAudioRef = useRef(input.audio);
  inputAudioRef.current = input.audio;
  polyExpRef.current = input.polyphonicExperimental;
  recognitionConfigRef.current = input.recognitionConfig;

  const modeSwitchMountedRef = useRef(false);
  useEffect(() => {
    if (!input.micOn) {
      setPolyLiveState(IDLE_POLY_LIVE_STATE);
      setPolyGateReason("idle");
      polyLiveStateRef.current = IDLE_POLY_LIVE_STATE;
      polyGateReasonRef.current = "idle";
      lastRejectedAttemptKeyRef.current = null;
      lastGuardTraceKeyRef.current = null;
      chordGateRef.current.reset(performance.now(), { clearConsumed: false });
    }
  }, [input.micOn]);

  useEffect(() => {
    if (!modeSwitchMountedRef.current) {
      modeSwitchMountedRef.current = true;
      return;
    }
    setPolyLiveState(IDLE_POLY_LIVE_STATE);
    setPolyGateReason("idle");
    polyLiveStateRef.current = IDLE_POLY_LIVE_STATE;
    polyGateReasonRef.current = "idle";
    lastRejectedAttemptKeyRef.current = null;
    lastGuardTraceKeyRef.current = null;
    const cur = stateRef.current;
    if (!cur.completed && (cur.matchedMidis.length > 0 || cur.wrongMidis.length > 0)) {
      const cleaned = { ...cur, matchedMidis: [], wrongMidis: [] };
      stateRef.current = cleaned;
      setState(cleaned);
    }
    chordGateRef.current.reset(performance.now(), { clearConsumed: false });
  }, [input.polyphonicExperimental, input.polyphonicEngine, arpeggioFallback]);

  const formatGateFeedback = (
    reason: ChordGateRejectionReason,
    groupMidis: number[],
    wrongMidis: number[],
    matchedCount: number,
  ): string => {
    if (wrongMidis.length > 0 || reason === "extra") {
      return t(
        "{0} çalındı. Hedef {1}; bir daha dene.",
        wrongMidis.map(label).join(" + "),
        groupMidis.map(label).join(" + "),
      );
    }
    if (reason === "arpeggio-spread") {
      return t(
        "Notalar aralıklı geldi — tuşlara birlikte bas veya arpej yedeğini aç.",
      );
    }
    if (reason === "low-confidence") {
      return t(
        "Notalar zayıf algılandı — biraz daha net çal veya mikrofona yaklaş.",
      );
    }
    if (reason === "already-consumed" || reason === "stale-notes") {
      return t("Tuşu bırakıp yeniden vur.");
    }
    if (reason === "missing" && matchedCount >= groupMidis.length && groupMidis.length > 0) {
      return t(
        "Bir nota onay sırasında kesildi — tuşları birlikte kısa süre tut.",
      );
    }
    if (reason === "holding") {
      return t("Notalar algılandı — kısa süre tut, onaylanıyor…");
    }
    return groupMidis.length > 1
      ? t("Hazırsan yeşil notaları birlikte çal.")
      : t("Hazırsan yeşil notayı çal. Acele etmene gerek yok.");
  };

  // Synchronous per-frame experimental polyphonic evaluation preserving physical tracker state
  handlePolyFrameRef.current = (frame: PolyphonicMicStatus) => {
    const activeGroup = groupsRef.current[stateRef.current.position];
    const recordGuardExit = (guardExit: string) => {
      const key = `${activeGroup?.index ?? -1}|${guardExit}`;
      if (lastGuardTraceKeyRef.current === key) return;
      lastGuardTraceKeyRef.current = key;
      globalPracticeTrace.record({
        timeMs: Math.round(frame.timeMs),
        phase: "frame",
        pieceId: piece.id,
        engineRequested: frame.requestedEngine,
        engineActive: frame.activeEngine,
        engineState: frame.engineState,
        blockReason: frame.blockedReason,
        rawCandidates: [],
        trackedActive: [],
        onsets: [],
        releases: [],
        gateReason: null,
        groupIndex: activeGroup?.index ?? null,
        expectedGroupId: activeGroup?.index ?? null,
        expectedMidis: activeGroup?.midis ?? [],
        allowedSustainedMidis: activeGroup?.sustainedMidis ?? [],
        missingMidis: [],
        freshExtraMidis: [],
        accepted: false,
        renderedTargetMidis: activeGroup?.midis ?? [],
        renderedAcceptedCount: stateRef.current.acceptedGroups.length,
        renderedWrongMidis: stateRef.current.wrongMidis,
        guardExit,
      });
    };

    if (!polyExpRef.current || !activeGroup || stateRef.current.completed) {
      return;
    }
    if (frame.blockedReason !== null) {
      recordGuardExit(`blocked:${frame.blockedReason}`);
      return;
    }
    if (modeRef.current === "rhythm" && countInPendingRef.current) {
      recordGuardExit("count-in");
      return;
    }
    lastGuardTraceKeyRef.current = null;
    // Prune released/disappeared carryover midis cleanly in acoustic mode
    const prunedCarryover = pruneCarryoverHeldMidis(
      stateRef.current.carryoverHeldMidis,
      frame.detectedNotes.map((d) => d.midi),
      frame.released,
    );
    if (prunedCarryover !== stateRef.current.carryoverHeldMidis) {
      const nextCur = {
        ...stateRef.current,
        carryoverHeldMidis: prunedCarryover,
      };
      stateRef.current = nextCur;
      setState(nextCur);
    }
    const cfg = recognitionConfigRef.current;
    const minConfidence =
      frame.activeEngine === "pitchplease-piano"
        ? cfg.pitchPleaseMinConfidence
        : cfg.dspMinConfidence;
    const minHoldMs =
      activeGroup.midis.length === 1 ? cfg.singleNoteMinHoldMs : cfg.minHoldMs;

    // Arpeggio fallback under experimental polyphonic mic: process fresh unconsumed attacks sequentially
    if (arpeggioFallbackRef.current && activeGroup.midis.length > 1) {
      const minOnsetMs = chordGateRef.current.getMinOnsetMs();
      const targetSet = new Set(activeGroup.midis);
      const sustainedSet = new Set(activeGroup.sustainedMidis);
      const freshNotes = frame.detectedNotes.filter((d) => {
        if (chordGateRef.current.isPitchConsumed(d)) return false;
        if (typeof d.onsetMs === "number" && d.onsetMs < minOnsetMs) return false;
        return d.confidence >= minConfidence;
      });
      const freshWrongMidis = [
        ...new Set(
          freshNotes
            .filter((d) => !targetSet.has(d.midi) && !sustainedSet.has(d.midi))
            .map((d) => d.midi),
        ),
      ];
      const freshTargets = freshNotes.filter(
        (d) =>
          targetSet.has(d.midi) &&
          !stateRef.current.matchedMidis.includes(d.midi),
      );

      for (const d of freshTargets) {
        const prevPos = stateRef.current.position;
        const prevMatchedCount = stateRef.current.matchedMidis.length;
        const next = evaluateSingleGroupNote(
          stateRef.current,
          groupsRef.current,
          d.midi,
          "microphone",
          {
            mode: modeRef.current,
            allowArpeggioFallback: true,
            allowedSustainedMidis: activeGroup.sustainedMidis,
            timingErrorMs: computeTimingErrorMs(
              prevPos,
              d.onsetMs ?? frame.timeMs,
            ),
          },
        );
        const advanced =
          next.position !== prevPos ||
          (next.completed && !stateRef.current.completed);
        const matchedMore = next.matchedMidis.length > prevMatchedCount;
        stateRef.current = next;
        setState(next);

        if (advanced) {
          onActivity();
          chordGateRef.current.advanceGroup(
            frame.timeMs,
            typeof d.attackId === "number" && d.attackId > 0
              ? [d.attackId]
              : [],
            typeof d.onsetMs === "number" ? [`${d.midi}@${d.onsetMs}`] : [],
          );
          flashAcceptedGroup(activeGroup);
          updatePolyLiveUi("idle", IDLE_POLY_LIVE_STATE);
          input.clearPolyphonicDetections(false);
          finishIfNeeded(next, handRef.current);
          return;
        }
        if (matchedMore) {
          onActivity();
          chordGateRef.current.consumePitch(d);
        }
      }

      const curMatched = stateRef.current.matchedMidis;
      const curMissing = activeGroup.midis.filter(
        (m) => !curMatched.includes(m),
      );
      const nextReason: ChordGateRejectionReason =
        freshWrongMidis.length > 0
          ? "extra"
          : curMissing.length > 0
            ? "missing"
            : "holding";
      updatePolyLiveUi(nextReason, {
        matched: curMatched,
        missing: curMissing,
        wrong: freshWrongMidis,
        sustained: activeGroup.sustainedMidis,
        reason: nextReason,
      });
      return;
    }

    const decision = chordGateRef.current.evaluate(
      activeGroup.midis,
      frame.detectedNotes,
      frame.timeMs,
      {
        minConfidence,
        maxOnsetSpreadMs: cfg.maxOnsetSpreadMs,
        minHoldFrames: cfg.minHoldFrames,
        minHoldMs,
        ignoreSustainedTailExtra: cfg.ignoreSustainedTailExtra,
        sustainedTailGraceMs: cfg.sustainedTailGraceMs,
        allowedSustainedMidis: activeGroup.sustainedMidis,
      },
    );
    updatePolyLiveUi(decision.reason, {
      matched: decision.analysis.matched,
      missing: decision.analysis.missing,
      wrong: decision.freshExtraMidis,
      sustained: decision.sustainedTailMidis,
      reason: decision.reason,
    });

    if (decision.reason === "idle") {
      lastRejectedAttemptKeyRef.current = null;
      if (stateRef.current.wrongMidis.length > 0) {
        const cleared = { ...stateRef.current, wrongMidis: [] };
        stateRef.current = cleared;
        setState(cleared);
      }
    } else if (
      decision.reason === "extra" &&
      decision.freshExtraMidis.length > 0
    ) {
      const rejected = recordRejectedGateExtraAttempt(
        stateRef.current,
        activeGroup.index,
        frame.detectedNotes,
        decision.freshExtraMidis,
        lastRejectedAttemptKeyRef.current,
      );
      lastRejectedAttemptKeyRef.current = rejected.nextAttemptKey;
      if (rejected.state !== stateRef.current) {
        stateRef.current = rejected.state;
        setState(rejected.state);
      }
    } else if (stateRef.current.wrongMidis.length > 0) {
      const cleared = { ...stateRef.current, wrongMidis: [] };
      stateRef.current = cleared;
      setState(cleared);
    }

    const posBefore = stateRef.current.position;
    const acceptedBefore = [...stateRef.current.acceptedGroups];
    let posAfter = posBefore;
    let acceptedAfter = acceptedBefore;

    if (decision.accepted) {
      onActivity();
      const matchedSet = new Set(decision.analysis.matched);
      const matchedEntries = frame.detectedNotes.filter((d) =>
        matchedSet.has(d.midi),
      );
      const onsetTimes = matchedEntries
        .map((d) => d.onsetMs)
        .filter((t): t is number => typeof t === "number" && Number.isFinite(t));
      const meanOnsetMs =
        onsetTimes.length > 0
          ? onsetTimes.reduce((a, b) => a + b, 0) / onsetTimes.length
          : frame.timeMs;

      const maxAcceptedOnsetMs =
        onsetTimes.length > 0 ? Math.max(...onsetTimes) : frame.timeMs;

      const acceptedMidiEnergies: Record<number, number> = {};
      for (const d of matchedEntries) {
        if (typeof d.energy === "number" && d.energy > 0) {
          acceptedMidiEnergies[d.midi] = d.energy;
        }
      }

      const { state: next, progressed } = applySimultaneousGateDecision(
        stateRef.current,
        groupsRef.current,
        decision,
        "microphone",
        {
          mode: modeRef.current,
          timingErrorMs: computeTimingErrorMs(posBefore, meanOnsetMs, true),
        },
      );
      stateRef.current = next;
      posAfter = next.position;
      acceptedAfter = [...next.acceptedGroups];
      setState(next);
      // Consume physical attack IDs ONLY when group progression actually succeeds
      if (progressed) {
        chordGateRef.current.advanceGroup(
          frame.timeMs,
          decision.acceptedAttackIds,
          decision.acceptedFallbackKeys,
          maxAcceptedOnsetMs,
          acceptedMidiEnergies,
        );
        lastRejectedAttemptKeyRef.current = null;
        flashAcceptedGroup(activeGroup, decision.acceptedAttackIds);
        updatePolyLiveUi("idle", IDLE_POLY_LIVE_STATE);
        finishIfNeeded(next, handRef.current);
      }
    }

    if (
      frame.rawNotes.length > 0 ||
      frame.detectedNotes.length > 0 ||
      decision.accepted
    ) {
      globalPracticeTrace.record({
        timeMs: Math.round(frame.timeMs),
        phase: decision.accepted ? "accept" : "gate",
        pieceId: piece.id,
        engineRequested: frame.requestedEngine,
        engineActive: frame.activeEngine,
        engineState: frame.engineState,
        blockReason: frame.blockedReason,
        rawCandidates: frame.rawNotes.map((n) => ({
          midi: n.midi,
          confidence: Math.round(n.confidence * 1000) / 1000,
          cents: n.cents,
          energy: n.energy,
        })),
        trackedActive: frame.detectedNotes.map((n) => ({
          midi: n.midi,
          confidence: Math.round(n.confidence * 1000) / 1000,
          onsetMs: n.onsetMs,
          attackId: n.attackId,
          retained: n.retained,
          energy: n.energy,
        })),
        onsets: frame.onsets.map((o) => o.midi),
        releases: frame.released,
        gateReason: decision.reason,
        groupIndex: activeGroup.index,
        expectedGroupId: activeGroup.index,
        expectedMidis: activeGroup.midis,
        allowedSustainedMidis: activeGroup.sustainedMidis,
        missingMidis: decision.analysis.missing,
        freshExtraMidis: decision.freshExtraMidis,
        sustainedTailMidis: decision.sustainedTailMidis,
        tentativeExtraMidis: decision.tentativeExtraMidis,
        onsetSpreadMs: decision.onsetSpreadMs,
        holdFrames: decision.holdFrames,
        holdElapsedMs: decision.holdElapsedMs,
        consumedAttackIds: decision.consumedAttackIds,
        statePositionBefore: posBefore,
        statePositionAfter: posAfter,
        acceptedGroupIdsBefore: acceptedBefore,
        acceptedGroupIdsAfter: acceptedAfter,
        accepted: decision.accepted,
        renderedTargetMidis: activeGroup.midis,
        renderedAcceptedCount: acceptedAfter.length,
        renderedWrongMidis: decision.freshExtraMidis,
        renderedFeedback: formatGateFeedback(
          decision.reason,
          activeGroup.midis,
          decision.freshExtraMidis,
          decision.analysis.matched.length,
        ),
        guardExit: null,
      });
    }
  };

  function stop() {
    input.audio.stop();
    setPlaying(false);
    setPlaybackSnapshot({
      beat: null,
      playbackGroupIndex: null,
      playbackTargetMidis: [],
      playbackSustainedMidis: [],
    });
    setRollRun((n) => n + 1);
  }

  function reset(nextMode: PracticeMode = mode, resetPhrases = true) {
    stop();
    saved.current = false;
    setPartialHandNotice(false);
    rhythmAnchorRef.current = null;
    setRhythmAnchorMs(null);
    countInPendingRef.current = false;
    lastRejectedAttemptKeyRef.current = null;
    if (lastAcceptedTimerRef.current) {
      clearTimeout(lastAcceptedTimerRef.current);
      lastAcceptedTimerRef.current = null;
    }
    setLastAccepted(null);
    setCountInBeat(null);
    chordGateRef.current.reset(performance.now(), { clearConsumed: true });
    updatePolyLiveUi("idle", IDLE_POLY_LIVE_STATE);
    input.clearPolyphonicDetections(false);
    if (resetPhrases) {
      setCompletedPhrases([]);
      completedPhrasesRef.current = [];
      phraseSummariesRef.current.clear();
    }
    const s = initialGroupPractice(nextMode);
    stateRef.current = s;
    setState(s);
  }

  // Synchronized shared metronome clock (runs with beat/downbeat accent and count-in hook)
  useEffect(() => {
    const activeMetro = metro || mode === "rhythm";
    if (!activeMetro) {
      input.audio.setMetronome(null);
      setCountInBeat(null);
      countInPendingRef.current = false;
      return;
    }
    input.audio.setMetronome(effectiveBpm, {
      beatsPerMeasure: beatsPerBarCountIn,
      onBeat: (beatIdx, beatWallMs) => {
        if (!countInPendingRef.current) return;
        const stepInCountIn = (beatIdx % beatsPerBarCountIn) + 1;
        setCountInBeat(stepInCountIn);
        if (stepInCountIn === beatsPerBarCountIn) {
          const intervalMs = 60000 / Math.max(30, effectiveBpm);
          rhythmAnchorRef.current = beatWallMs + intervalMs;
          setRhythmAnchorMs(rhythmAnchorRef.current);
          countInPendingRef.current = false;
          setTimeout(() => setCountInBeat(null), Math.round(intervalMs * 0.7));
        }
      },
    });
    return () => input.audio.setMetronome(null);
  }, [metro, mode, effectiveBpm, beatsPerBarCountIn, input.audio]);

  function startRhythmCountIn() {
    reset("rhythm");
    setMetro(true);
    countInPendingRef.current = true;
    setCountInBeat(1);
    input.audio.setMetronome(effectiveBpm, {
      beatsPerMeasure: beatsPerBarCountIn,
      onBeat: (beatIdx, beatWallMs) => {
        if (!countInPendingRef.current) return;
        if (beatIdx < beatsPerBarCountIn) {
          setCountInBeat(beatIdx + 1);
        }
        if (beatIdx >= beatsPerBarCountIn) {
          rhythmAnchorRef.current = beatWallMs;
          setRhythmAnchorMs(beatWallMs);
          countInPendingRef.current = false;
          setCountInBeat(null);
        }
      },
    });
  }

  // Drive single synchronized demo playback snapshot across Staff, Roll, and Staff-only Keyboard
  useEffect(() => {
    if (!playing || demoEvents.length === 0) return;
    let raf = 0;
    let lastGroup: number | null = null;
    let lastBeatKey = "";
    const step = () => {
      const snap = computePlaybackSnapshotAtBeat(
        demoEvents,
        groupsRef.current,
        inputAudioRef.current?.playbackBeat ?? null,
      );
      const beatKey =
        snap.beat !== null ? snap.beat.toFixed(2) : "null";
      if (
        snap.playbackGroupIndex !== lastGroup ||
        beatKey !== lastBeatKey
      ) {
        lastGroup = snap.playbackGroupIndex;
        lastBeatKey = beatKey;
        setPlaybackSnapshot(snap);
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, demoEvents]);

  async function listen() {
    if (playing) {
      stop();
      return;
    }
    setPlaying(true);
    const chosen =
      state.position < groups.length
        ? groups.slice(state.position).flatMap((g) => g.notes)
        : events;
    // Always preserve simultaneous two-hand onsets and individual durations
    const sequence = playbackEvents(chosen, false);
    setDemoEvents(sequence);
    try {
      await input.audio.play(
        sequence,
        effectiveBpm,
        (midi) => {
          if (midi === null) {
            setPlaying(false);
            setPlaybackSnapshot({
              beat: null,
              playbackGroupIndex: null,
              playbackTargetMidis: [],
              playbackSustainedMidis: [],
            });
            setRollRun((r) => r + 1);
          }
        },
        2,
      );
    } catch {
      input.setStatus(t("Ses yüklenemedi. Tekrar deneyin."));
      setPlaying(false);
    }
  }

  const range = exerciseRange(piece.events);
  const accuracy = groupAccuracySummary(state);

  const rollFingers = useMemo(() => {
    const map: Record<number, number> = {};
    if (!effectiveShowFingers || !currentGroup) return map;
    for (const n of currentGroup.sustainedNotes) {
      if (n.f > 0) map[n.n] = n.f;
    }
    for (const n of currentGroup.notes) {
      if (n.f > 0) map[n.n] = n.f;
    }
    return map;
  }, [currentGroup, effectiveShowFingers]);

  const handActions = useMemo(
    () => describeGroupActions(groups, state.position),
    [groups, state.position],
  );

  const polyLiveActive =
    input.micOn && input.polyphonicExperimental && currentGroup !== undefined;
  // Never style detected-but-rejected notes as accepted! Only show reducer-confirmed matches
  // or live "holding" confirmation progress as accepted/green.
  const polyHoldingMatched =
    polyLiveActive && polyGateReason === "holding" ? polyLiveState.matched : [];
  const effectiveMatchedMidis =
    state.matchedMidis.length > 0
      ? state.matchedMidis
      : polyHoldingMatched;
  const effectiveWrongMidis =
    state.wrongMidis.length > 0
      ? state.wrongMidis
      : polyLiveActive
        ? polyLiveState.wrong
        : [];
  const effectiveMissingMidis = currentGroup
    ? currentGroup.midis.filter((m) => !effectiveMatchedMidis.includes(m))
    : [];

  const presentation = useMemo(
    () =>
      buildPracticePresentationSnapshot({
        mode,
        playing,
        completed: state.completed,
        countInBeat,
        position: state.position,
        groups,
        acceptedGroupIds: state.acceptedGroups,
        candidateMatchedMidis: effectiveMatchedMidis,
        wrongMidis: effectiveWrongMidis,
        lastAccepted,
        playheadBeat: currentGroup?.startBeat ?? 0,
        playback: playbackSnapshot,
      }),
    [
      mode,
      playing,
      state.completed,
      countInBeat,
      state.position,
      groups,
      state.acceptedGroups,
      effectiveMatchedMidis,
      effectiveWrongMidis,
      lastAccepted,
      currentGroup,
      playbackSnapshot,
    ],
  );

  const modeBadgeLabel =
    mode === "wait"
      ? t("Bekleme modu")
      : mode === "rhythm"
        ? t("Ritim modu")
        : t("Dinle ve tekrarla");

  const skippedCount = presentation.skippedGroupIds.length;
  const guideHands: Hand[] =
    hand === "all" ? ["L", "R"] : hand === "L" ? ["L"] : ["R"];
  const startMeasureNumber =
    activeChunk?.startMeasure ?? (activeLoopRange ? activeLoopRange[0] : 1);
  const monoChordConflict = Boolean(
    input.micOn &&
      !input.polyphonicExperimental &&
      !arpeggioFallback &&
      currentGroup &&
      currentGroup.midis.length > 1 &&
      !state.completed,
  );
  const carryoverBlocked = useMemo(
    () =>
      currentGroup
        ? currentGroup.midis.filter((m) =>
            state.carryoverHeldMidis.includes(m),
          )
        : [],
    [currentGroup, state.carryoverHeldMidis],
  );

  return (
    <>
      <div className="page-heading">
        <div>
          <span className="eyebrow">
            {piece.kind === "lesson"
              ? t("ADIM ADIM TEKNİK")
              : t("PARÇA ÇALIŞMASI")}
          </span>
          <h1>{pieceName(piece)}</h1>
          <p>{t(piece.desc)}</p>
        </div>
        <span className="pill">{modeBadgeLabel}</span>
      </div>

      <section className="practice-guide">
        <div>
          <span className="eyebrow">{t("BUGÜNKÜ HEDEFİN")}</span>
          <h2>
            {piece.kind === "lesson"
              ? t("Rahatla, dinle, sonra sen çal.")
              : t("Önce bir el, sonra diğeri.")}
          </h2>
          <p>
            {(piece.guide ? t(piece.guide) : undefined) ??
              t(
                "Sağ ve sol eli ayrı ayrı çalış. İçe aktarılan notaların parmak numaraları belirtilmez.",
              )}
          </p>
          <p className="tip">
            {t("✦")}{" "}
            {(piece.tip ? t(piece.tip) : undefined) ??
              t("Yavaş tempoda başla; zorlandığın bölümü tekrar et.")}
          </p>
        </div>
        <div className="finger-guide" data-testid="finger-guide" aria-label={t("Parmak rehberi")}>
          <div className={`finger-hands ${guideHands.length > 1 ? "is-two-hand" : ""}`}>
            {guideHands.map((gh) => (
              <HandFingerGuideCard
                key={gh}
                guideHand={gh}
                cue={handActions[gh]}
                showFingers={effectiveShowFingers}
                isImportedMidi={isImportedMidi}
                isCompleted={state.completed || !currentGroup}
              />
            ))}
          </div>
          {isImportedMidi ? (
            <small className="finger-guide-note" data-testid="imported-midi-finger-note">
              {t("İçe aktarılan MIDI dosyalarında doğrulanmış parmak numarası bulunmaz.")}
            </small>
          ) : !showFingers ? (
            <small className="finger-guide-note" data-testid="fingers-hidden-note">
              {t("Parmak numaraları gizli")}
            </small>
          ) : null}
        </div>
      </section>

      <section className="card practice-card">
        <div className="toolbar">
          <label>
            {t("El seçimi")}
            <select
              aria-label={t("El seçimi")}
              value={hand}
              onChange={(e) => {
                setHand(e.target.value as HandChoice);
                reset();
              }}
            >
              <option value="R" disabled={!hasRightHand}>
                {t("Sağ el")}
              </option>
              <option value="L" disabled={!hasLeftHand}>
                {t("Sol el")}
              </option>
              <option value="all" disabled={!hasBothHands}>
                {t("İki el · eşzamanlı")}
              </option>
            </select>
          </label>

          <label>
            {t("Çalışma biçimi")}
            <select
              aria-label={t("Çalışma biçimi")}
              value={mode}
              onChange={(e) => {
                const nextMode = e.target.value as PracticeMode;
                setMode(nextMode);
                if (nextMode === "rhythm") setMetro(true);
                reset(nextMode);
              }}
            >
              <option value="wait">{t("Bekleme modu (ritimsiz)")}</option>
              <option value="rhythm">{t("Ritimli çalışma")}</option>
              <option value="listen-repeat">{t("Dinle ve tekrarla")}</option>
            </select>
          </label>

          {allowViewSwitch && (
            <label>
              {t("Görünüm")}
              <select
                aria-label={t("Görünüm")}
                value={view}
                onChange={(e) => setView(e.target.value as NotationViewMode)}
              >
                <option value="combined">{t("Dizek + klavye")}</option>
                <option value="staff">{t("Yalnızca nota dizeği")}</option>
                <option value="keyboard">{t("Akan notalar + klavye")}</option>
              </select>
            </label>
          )}

          <button onClick={() => reset()}>{t("↻ Baştan")}</button>
          <button
            aria-label={t("Önceki nota")}
            disabled={state.position === 0 || playing}
            onClick={() => {
              const s = moveGroupPosition(stateRef.current, -1, groups.length);
              stateRef.current = s;
              setState(s);
              chordGateRef.current.advanceGroup(performance.now());
              lastRejectedAttemptKeyRef.current = null;
              setLastAccepted(null);
              updatePolyLiveUi("idle", IDLE_POLY_LIVE_STATE);
            }}
          >
            {t("←")}
          </button>
          <button
            aria-label={t("Notayı atla")}
            disabled={state.position >= groups.length || playing}
            onClick={() => {
              const s = moveGroupPosition(stateRef.current, 1, groups.length);
              stateRef.current = s;
              setState(s);
              chordGateRef.current.advanceGroup(performance.now());
              lastRejectedAttemptKeyRef.current = null;
              setLastAccepted(null);
              updatePolyLiveUi("idle", IDLE_POLY_LIVE_STATE);
            }}
          >
            {t("→")}
          </button>
          <button className="primary" onClick={listen}>
            {playing ? t("■ Durdur") : t("▶ Dinle / izle")}
          </button>
          {mode === "rhythm" && (
            <button
              type="button"
              onClick={startRhythmCountIn}
              data-testid="rhythm-countin-btn"
            >
              {countInBeat !== null
                ? t("Geri sayım: {0}", countInBeat)
                : t("▶ Geri sayımla başlat")}
            </button>
          )}
        </div>

        {mode === "listen-repeat" && phraseChunks.length > 0 && (
          <div className="toolbar phrase-bar">
            <span className="pill">
              {t(
                "Cümle {0} / {1} · Ölçü {2}–{3}",
                phraseIdx + 1,
                phraseChunks.length,
                activeChunk?.startMeasure ?? 1,
                activeChunk?.endMeasure ?? 1,
              )}
            </span>
            <span className="pill">
              {t(
                "{0} / {1} cümle tamamlandı",
                completedPhrases.length,
                phraseChunks.length,
              )}
            </span>
            <button
              disabled={phraseIdx === 0 || playing}
              onClick={() => {
                setPhraseIdx((p) => Math.max(0, p - 1));
                reset("listen-repeat", false);
              }}
            >
              {t("← Önceki cümle")}
            </button>
            <button
              disabled={phraseIdx >= phraseChunks.length - 1 || playing}
              onClick={() => {
                setPhraseIdx((p) => Math.min(phraseChunks.length - 1, p + 1));
                reset("listen-repeat", false);
              }}
            >
              {t("Sonraki cümle →")}
            </button>
          </div>
        )}

        <div className="practice-metrics">
          <div>
            <small>{t("Çalman gereken")}</small>
            <strong data-testid="target-note">
              {currentGroup
                ? currentGroup.midis.map(label).join(" + ")
                : state.completed
                  ? t("✓ Bitti")
                  : t("Eksik notalar")}
            </strong>
            <span>
              {currentGroup
                ? currentGroup.midis.length > 1
                  ? `${currentGroup.midis.map(english).join(" + ")} · ${currentGroup.durationBeats} ${t("vuruş")}`
                  : t(
                      "{0} · {1} vuruş",
                      english(currentGroup.midis[0]),
                      currentGroup.durationBeats,
                    )
                : state.completed
                  ? t(evidenceLabel[state.evidence])
                  : t("Atlanan {0} grup var.", skippedCount)}
            </span>
          </div>
          <div>
            <small>{t("Algılanan nota")}</small>
            <strong>
              {input.micOn &&
              input.polyphonicExperimental &&
              input.polyNotes.length > 0
                ? input.polyNotes.map((n) => label(n.midi)).join(" ")
                : input.heard !== null
                  ? label(input.heard)
                  : "—"}
            </strong>
            {input.micOn && input.micFrame ? (
              <span className="mic-telemetry">
                {input.micFrame.detectedMidi !== null
                  ? t(
                      "%{0} güven · {1}",
                      Math.round(input.micFrame.confidence * 100),
                      Math.abs(input.micFrame.cents ?? 0) <= 5
                        ? t("Akortlu")
                        : `${(input.micFrame.cents ?? 0) > 0 ? "+" : ""}${input.micFrame.cents} cent`,
                    )
                  : t(
                      QUALITY_LABEL[
                        input.micFrame.clipping
                          ? "clipping"
                          : input.micFrame.inputQuality
                      ],
                    )}
              </span>
            ) : (
              <span>
                {currentGroup && currentGroup.midis.length > 1
                  ? t("Eşzamanlı grup veya arpej yedeği")
                  : t("Mikrofon yalnızca tek nota")}
              </span>
            )}
          </div>
          <div>
            <small>{t("İlerlemen")}</small>
            <strong>
              {state.acceptedGroups.length}
              <em>
                {t(" / ")}
                {groups.length}
              </em>
            </strong>
            <span>
              {accuracy.pitchAccuracy}
              {accuracy.rhythmAccuracy !== null
                ? t("% nota · %{0} ritim", accuracy.rhythmAccuracy)
                : t("% nota doğruluğu · ritim ölçülmez")}
            </span>
            <span>
              {t("En iyi: ")}
              {bestScores[piece.id + ":" + hand] ?? 0}
              {t(" grup")}
            </span>
          </div>
        </div>

        {monoChordConflict && (
          <div
            className="mono-chord-guard"
            data-testid="mono-chord-guard"
            role="alert"
          >
            <div>
              <strong>
                {t("Tek nota mikrofonu eşzamanlı akoru ilerletemez.")}
              </strong>
              <p className="small">
                {t(
                  "Bu adımda birden fazla tuşa aynı anda basılıyor. İlerlemek için bir el seç, arpej yedeğini aç veya deneysel çoklu nota modunu etkinleştir.",
                )}
              </p>
            </div>
            <div className="toolbar">
              {hasRightHand && hand !== "R" && (
                <button
                  type="button"
                  onClick={() => {
                    setHand("R");
                    reset();
                  }}
                >
                  {t("Sağ elle çalış")}
                </button>
              )}
              <button
                type="button"
                onClick={() => setArpeggioFallback(true)}
              >
                {t("Arpej yedeğini aç")}
              </button>
              <button
                type="button"
                className="primary"
                onClick={() => input.setPolyphonicExperimental(true)}
              >
                {t("Deneysel çoklu notayı aç")}
              </button>
            </div>
          </div>
        )}

        {currentGroup && (
          <div
            className="practice-note-status"
            data-testid="practice-note-status"
          >
            <div className="status-chip is-matched" data-testid="status-matched">
              <small>{t("Doğru algılanan")}</small>
              <strong>
                {effectiveMatchedMidis.length > 0
                  ? effectiveMatchedMidis.map(label).join(" · ")
                  : "—"}
              </strong>
            </div>
            <div className="status-chip is-missing" data-testid="status-missing">
              <small>{t("Eksik")}</small>
              <strong>
                {effectiveMissingMidis.length > 0
                  ? effectiveMissingMidis.map(label).join(" · ")
                  : "—"}
              </strong>
            </div>
            <div
              className={`status-chip is-wrong ${effectiveWrongMidis.length > 0 ? "has-error" : ""}`}
              data-testid="status-wrong"
            >
              <small>{t("Yanlış / fazla")}</small>
              <strong>
                {effectiveWrongMidis.length > 0
                  ? effectiveWrongMidis.map(label).join(" · ")
                  : "—"}
              </strong>
            </div>
            {currentGroup.sustainedMidis.length > 0 && (
              <div
                className="status-chip is-sustained"
                data-testid="status-sustained"
              >
                <small>{t("Tutulacak")}</small>
                <strong>
                  {currentGroup.sustainedMidis.map(label).join(" · ")}
                </strong>
              </div>
            )}
            {lastAccepted && (
              <div
                className="status-chip is-accepted-flash"
                data-testid="last-accepted-badge"
              >
                <small>{t("Son kabul edilen")}</small>
                <strong>{lastAccepted.midis.map(label).join(" · ")}</strong>
              </div>
            )}
            {skippedCount > 0 && (
              <div
                className="status-chip is-skipped"
                data-testid="status-skipped"
              >
                <small>{t("Atlanan")}</small>
                <strong>{skippedCount}</strong>
              </div>
            )}
          </div>
        )}

        <progress
          className="progress"
          max={groups.length || 1}
          value={state.acceptedGroups.length}
          aria-label={t("Alıştırma ilerlemesi")}
        />

        {(view === "combined" || view === "staff") && (
          <StaffNotation
            events={events}
            clef={hand === "L" ? "bass" : hand === "R" ? "treble" : clef}
            timeSignature={timeSignature}
            keySignature={keySignature}
            activeGroupIndex={presentation.activeGroupIndex}
            activeBeat={presentation.activeGroupBeat}
            playbackGroupIndex={presentation.playback.playbackGroupIndex}
            acceptedGroupIds={presentation.acceptedGroupIds}
            skippedGroupIds={presentation.skippedGroupIds}
            lastAcceptedGroupIndex={lastAccepted?.groupIndex ?? null}
            acceptedMidis={effectiveMatchedMidis}
            wrongMidis={effectiveWrongMidis}
            showFingerings={effectiveShowFingers}
            showNoteNames={names}
            loopRange={activeLoopRange}
            startMeasureNumber={startMeasureNumber}
          />
        )}

        {view === "staff" ? (
          <div className="practice-instrument">
            <Piano
              lo={range[0]}
              hi={range[1]}
              target={presentation.activeTargetMidis}
              sustained={presentation.sustainedMidis}
              fingers={rollFingers}
              accepted={playing ? [] : effectiveMatchedMidis}
              wrong={playing ? [] : effectiveWrongMidis}
              pressed={input.pressed}
              onNote={input.manual}
              onNoteUp={input.noteUp}
              showNames={names}
            />
          </div>
        ) : (
          <PracticeRoll
            key={
              hand +
              ":" +
              rollRun +
              ":" +
              mode +
              ":" +
              phraseIdx +
              ":" +
              (activeLoopRange?.join("-") ?? "all")
            }
            mode={mode}
            groups={groups}
            groupPosition={state.position}
            events={events}
            bpm={effectiveBpm}
            rhythmAnchorMs={rhythmAnchorMs}
            countInBeat={countInBeat}
            beatsPerMeasure={beatsPerMeasure}
            range={range}
            playing={playing}
            audio={input.audio}
            demoEvents={demoEvents}
            playbackSnapshot={playbackSnapshot}
            lastAcceptedGroupIndex={lastAccepted?.groupIndex ?? null}
            accepted={effectiveMatchedMidis}
            sustained={presentation.sustainedMidis}
            wrong={effectiveWrongMidis}
            pressed={input.pressed}
            onNote={input.manual}
            onNoteUp={input.noteUp}
            showNames={names}
            showFingers={effectiveShowFingers}
          />
        )}

        <div className="legend">
          <span>{t("● Hedef")}</span>
          <span>{t("● Kabul edilen")}</span>
          <span>{t("● Tekrar dene")}</span>
          <span>{t("● Tutulan")}</span>
        </div>

        <p
          className={`feedback ${effectiveWrongMidis.length > 0 || carryoverBlocked.length > 0 || partialHandNotice || (polyLiveActive && (polyGateReason === "arpeggio-spread" || polyGateReason === "low-confidence" || polyGateReason === "already-consumed" || polyGateReason === "stale-notes")) ? "error" : ""}`}
          role="status"
          data-testid="practice-feedback"
          data-gate-reason={polyLiveActive ? polyGateReason : "none"}
        >
          {partialHandNotice
            ? t(
                "Tek el çalışıldı. İki elli dersi tamamlamak için 'İki el · eşzamanlı' ile çal.",
              )
            : effectiveWrongMidis.length > 0
              ? t(
                  "{0} çalındı. Hedef {1}; bir daha dene.",
                  effectiveWrongMidis.map(label).join(" + "),
                  currentGroup ? currentGroup.midis.map(label).join(" + ") : "",
                )
              : carryoverBlocked.length > 0
                ? t(
                    "Tekrarlanan notayı ({0}) çalmak için tuşu bırakıp yeniden bas.",
                    carryoverBlocked.map(label).join(" + "),
                  )
                : !currentGroup && !state.completed
                  ? t(
                      "Bazı notalar atlandı. Dersi tamamlamak için baştan veya geri gidip eksikleri çal.",
                    )
                  : state.completed
                    ? t("Çalışma kaydedildi. Ellerini gevşet ve kısa bir mola ver.")
                    : playing
                      ? t("Örneği dinle; bittiğinde sıra sende.")
                      : loopEnabled
                        ? t(
                            "Bölüm döngüsü açık — bu mod tam ders/parça tamamlanması olarak kaydedilmez.",
                          )
                        : input.micOn && input.micFrame?.clipping
                          ? t(
                              "Giriş seviyesi çok yüksek (kırpılma). Mikrofondan biraz uzaklaş.",
                            )
                          : polyLiveActive && polyGateReason === "arpeggio-spread"
                            ? t(
                                "Notalar aralıklı geldi — tuşlara birlikte bas veya arpej yedeğini aç.",
                              )
                            : polyLiveActive && polyGateReason === "low-confidence"
                              ? t(
                                  "Notalar zayıf algılandı — biraz daha net çal veya mikrofona yaklaş.",
                                )
                              : polyLiveActive &&
                                  (polyGateReason === "already-consumed" ||
                                    polyGateReason === "stale-notes")
                                ? t("Tuşu bırakıp yeniden vur.")
                                : polyLiveActive &&
                                    polyGateReason === "missing" &&
                                    currentGroup &&
                                    polyLiveState.matched.length >=
                                      currentGroup.midis.length
                                  ? t(
                                      "Bir nota onay sırasında kesildi — tuşları birlikte kısa süre tut.",
                                    )
                                  : polyLiveActive && polyGateReason === "holding"
                                    ? t(
                                        "Notalar algılandı — kısa süre tut, onaylanıyor…",
                                      )
                                    : input.micOn && input.micFrame?.uncertain
                                      ? input.polyphonicExperimental
                                        ? t(
                                            "Ses net algılanamadı — biraz daha net çalın veya mikrofona yaklaşın.",
                                          )
                                        : t(
                                            "Ses net algılanamadı — tek nota çalın veya mikrofona yaklaşın.",
                                          )
                                      : monoChordConflict
                                        ? t(
                                            "Tek nota mikrofonu bu eşzamanlı adımı ilerletemez — yukarıdan tek el, arpej yedeği veya deneysel çoklu nota seçin.",
                                          )
                                        : currentGroup &&
                                            currentGroup.midis.length > 1
                                          ? t(
                                              "Hazırsan yeşil notaları birlikte çal.",
                                            )
                                          : t(
                                              "Hazırsan yeşil notayı çal. Acele etmene gerek yok.",
                                            )}
        </p>

        <div className="toolbar">
          <button
            disabled={!currentGroup || playing}
            onClick={() => {
              if (!currentGroup) return;
              void input.audio
                .play(
                  currentGroup.notes.map((ev) => ({ ...ev, t: 0, d: 0.7 })),
                  effectiveBpm,
                )
                .catch(() => input.setStatus(t("Ses çalınamadı.")));
            }}
          >
            {t("♪ Notayı dinle")}
          </button>
          <button
            className={metro ? "active" : ""}
            onClick={() => setMetro(!metro)}
          >
            {t("Metronom: ")}
            {metro ? t("açık") : t("kapalı")}
          </button>
          <label className="tempo">
            {t("Tempo · ")}
            {effectiveBpm}
            {t(" BPM")}
            <input
              aria-label="Tempo"
              type="range"
              min="40"
              max="160"
              step="5"
              value={bpm}
              onChange={(e) => setBpm(+e.target.value)}
            />
          </label>
          <div className="preset-row" role="group" aria-label={t("Hız önayarları")}>
            {TEMPO_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                className={Math.abs(tempoScale - p.multiplier) < 0.01 ? "active" : ""}
                onClick={() => setTempoScale(p.multiplier)}
              >
                {p.label}
              </button>
            ))}
          </div>
          <label className="check">
            <input
              type="checkbox"
              checked={names}
              onChange={(e) => setNames(e.target.checked)}
            />
            {t("Nota isimleri")}
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={effectiveShowFingers}
              disabled={isImportedMidi}
              onChange={(e) => setShowFingers(e.target.checked)}
            />
            {t("Parmak numaraları")}
          </label>
          {groups.some((g) => g.midis.length > 1) && (
            <label className="check">
              <input
                type="checkbox"
                checked={arpeggioFallback}
                onChange={(e) => setArpeggioFallback(e.target.checked)}
              />
              {t("Akorlarda sırayla çal (arpej yedeği)")}
            </label>
          )}
        </div>

        {totalMeasures >= 2 && (
          <div className="toolbar loop-bar">
            <label className="check">
              <input
                type="checkbox"
                data-testid="loop-toggle"
                checked={loopEnabled}
                onChange={(e) => {
                  setLoopEnabled(e.target.checked);
                  reset();
                }}
              />
              {t("Bölüm döngüsü")}
            </label>
            {loopEnabled && (
              <>
                <label>
                  {t("Başlangıç ölçüsü")}
                  <input
                    type="number"
                    min={1}
                    max={totalMeasures}
                    value={loopStart}
                    onChange={(e) => {
                      const val = Math.max(
                        1,
                        Math.min(totalMeasures, +e.target.value || 1),
                      );
                      setLoopStart(val);
                      if (val > loopEnd) setLoopEnd(val);
                      reset();
                    }}
                  />
                </label>
                <label>
                  {t("Bitiş ölçüsü")}
                  <input
                    type="number"
                    min={loopStart}
                    max={totalMeasures}
                    value={loopEnd}
                    onChange={(e) => {
                      const val = Math.max(
                        loopStart,
                        Math.min(totalMeasures, +e.target.value || loopStart),
                      );
                      setLoopEnd(val);
                      reset();
                    }}
                  />
                </label>
              </>
            )}
          </div>
        )}

        <InputControls instruments={input} />
        <p className="small">
          {t(
            "A S D F G H J K = Do4–Do5 · W E T Y U = diyezler. Tekrarlanan notalarda tuşu bırakıp yeniden bas. Ses cihazında işlenir.",
          )}
        </p>
        {onNext && <button onClick={onNext}>{t("Sonraki ders →")}</button>}
      </section>
    </>
  );
}
