import { t, useLocale, pieceName } from "../i18n";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Piece, HandChoice, Evidence, NoteEvent } from "../types";
import { playbackEvents, selectEvents } from "../practice";
import {
  buildNoteGroups,
  evaluateSimultaneousSet,
  evaluateSingleGroupNote,
  groupAccuracySummary,
  initialGroupPractice,
  moveGroupPosition,
  scaleTempo,
  sliceLoopEvents,
  splitPhraseChunks,
  TEMPO_PRESETS,
  type NotationViewMode,
  type PracticeMode,
} from "../practice/groups";
import {
  DEFAULT_CHORD_GATE_OPTIONS,
  SimultaneousChordGate,
} from "../practice/chordFeedback";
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
  evidence: Evidence;
  pitchAccuracy: number;
  rhythmAccuracy: number | null;
  mode: PracticeMode;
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
  onSessionComplete?: (summary: PracticeSessionSummary) => void;
} & SessionProps) {
  useLocale();
  const [hand, setHand] = useState<HandChoice>(
    piece.defaultHand ?? (piece.events.some((e) => e.hand === "R") ? "R" : "L"),
  );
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
  const [showFingers, setShowFingers] = useState(!hideFingersByDefault);
  const [arpeggioFallback, setArpeggioFallback] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [playbackGroup, setPlaybackGroup] = useState<number | null>(null);
  const [rollRun, setRollRun] = useState(0);
  const [demoEvents, setDemoEvents] = useState<NoteEvent[]>([]);
  const [loopEnabled, setLoopEnabled] = useState(false);
  const [loopStart, setLoopStart] = useState(1);
  const [loopEnd, setLoopEnd] = useState(2);
  const [phraseIdx, setPhraseIdx] = useState(0);

  const saved = useRef(false);
  const sessionStartRef = useRef<number | null>(null);
  const chordGateRef = useRef(new SimultaneousChordGate());
  const heldRef = useRef<Set<number>>(new Set());

  const effectiveBpm = scaleTempo(bpm, tempoScale);
  const parsedTs = useMemo(
    () => parseTimeSignature(timeSignature),
    [timeSignature],
  );
  const beatsPerMeasure =
    parsedTs.beatValue === 8
      ? parsedTs.beats / 2
      : parsedTs.beats * (4 / parsedTs.beatValue);
  const handEvents = useMemo(() => selectEvents(piece.events, hand), [piece, hand]);
  const totalMeasures = useMemo(() => {
    const maxBeat = handEvents.reduce(
      (mx, e) => Math.max(mx, e.t + Math.max(0.25, e.d)),
      0,
    );
    return Math.max(1, Math.ceil((maxBeat - 1e-6) / beatsPerMeasure));
  }, [handEvents, beatsPerMeasure]);

  const activeLoopRange: [number, number] | null =
    loopEnabled && totalMeasures >= 2
      ? [
          Math.max(1, Math.min(loopStart, totalMeasures)),
          Math.max(1, Math.min(Math.max(loopStart, loopEnd), totalMeasures)),
        ]
      : null;

  const baseEvents = useMemo(
    () => sliceLoopEvents(handEvents, activeLoopRange, beatsPerMeasure),
    [handEvents, activeLoopRange, beatsPerMeasure],
  );
  const allGroups = useMemo(
    () => buildNoteGroups(baseEvents, { beatsPerMeasure }),
    [baseEvents, beatsPerMeasure],
  );
  const phraseChunks = useMemo(() => splitPhraseChunks(allGroups, 2), [allGroups]);

  const activeChunk =
    mode === "listen-repeat" && phraseChunks.length > 0
      ? phraseChunks[Math.min(phraseIdx, phraseChunks.length - 1)]
      : null;

  const events = activeChunk ? activeChunk.events : baseEvents;
  const groups = useMemo(
    () => buildNoteGroups(events, { beatsPerMeasure }),
    [events, beatsPerMeasure],
  );
  const currentGroup = groups[state.position];
  const primaryNote = currentGroup?.notes[0];
  const groupsRef = useRef(groups);
  groupsRef.current = groups;

  const finishIfNeeded = useCallback(
    (next: typeof stateRef.current, activeHand: HandChoice) => {
      onBest(piece.id + ":" + activeHand, next.correct);
      if (next.completed && !saved.current) {
        saved.current = true;
        onComplete(
          piece.id,
          activeHand,
          next.evidence,
          next.correct,
          next.attempts,
        );
        const summary = groupAccuracySummary(next);
        onSessionComplete?.({
          id: piece.id,
          hand: activeHand,
          evidence: next.evidence,
          pitchAccuracy: summary.pitchAccuracy,
          rhythmAccuracy: summary.rhythmAccuracy,
          mode: modeRef.current,
        });
      }
    },
    [piece.id, onBest, onComplete, onSessionComplete],
  );

  const computeTimingErrorMs = useCallback(
    (groupIndex: number): number | undefined => {
      if (modeRef.current !== "rhythm") return undefined;
      const g = groupsRef.current[groupIndex];
      if (!g) return undefined;
      if (sessionStartRef.current === null) {
        sessionStartRef.current = performance.now();
        return 0;
      }
      const baseStart = groupsRef.current[0]?.startBeat ?? 0;
      const expectedBeatOffset = g.startBeat - baseStart;
      const expectedMs =
        sessionStartRef.current + (expectedBeatOffset * 60000) / effectiveBpm;
      return Math.round(performance.now() - expectedMs);
    },
    [effectiveBpm],
  );

  const input = useInstruments(
    (n, source) => {
      onActivity();
      const currentG = groupsRef.current[stateRef.current.position];
      // When experimental polyphony is active for multi-note groups via mic, let SimultaneousChordGate handle chords cleanly
      if (
        source === "microphone" &&
        currentG &&
        currentG.midis.length > 1 &&
        !arpeggioFallback
      ) {
        return;
      }
      const next = evaluateSingleGroupNote(
        stateRef.current,
        groupsRef.current,
        n,
        source,
        {
          mode: modeRef.current,
          heldMidis: heldRef.current,
          allowArpeggioFallback: arpeggioFallback,
          timingErrorMs: computeTimingErrorMs(stateRef.current.position),
        },
      );
      if (next.position !== stateRef.current.position) {
        chordGateRef.current.reset();
        input.clearPolyphonicDetections();
      }
      stateRef.current = next;
      setState(next);
      finishIfNeeded(next, hand);
    },
    (held) => {
      heldRef.current = held;
    },
  );

  // Experimental acoustic polyphonic evaluation for multi-note simultaneous groups
  useEffect(() => {
    if (
      !input.micOn ||
      !input.polyphonicExperimental ||
      !currentGroup ||
      currentGroup.midis.length <= 1 ||
      stateRef.current.completed
    ) {
      return;
    }
    const minConfidence =
      input.activePolyphonicEngine === "pitchplease-piano" ? 0.36 : 0.7;
    const decision = chordGateRef.current.evaluate(
      currentGroup.midis,
      input.polyNotes,
      input.polyFrameTimeMs || performance.now(),
      {
        ...DEFAULT_CHORD_GATE_OPTIONS,
        minConfidence,
      },
    );
    if (decision.accepted) {
      onActivity();
      const next = evaluateSimultaneousSet(
        stateRef.current,
        groupsRef.current,
        decision.analysis.detectedMidis,
        "microphone",
        {
          mode: modeRef.current,
          timingErrorMs: computeTimingErrorMs(stateRef.current.position),
        },
      );
      stateRef.current = next;
      setState(next);
      chordGateRef.current.reset();
      input.clearPolyphonicDetections();
      finishIfNeeded(next, hand);
    }
  }, [
    input.micOn,
    input.polyphonicExperimental,
    input.polyNotes,
    input.polyFrameTimeMs,
    input.activePolyphonicEngine,
    currentGroup,
    hand,
    onActivity,
    computeTimingErrorMs,
    finishIfNeeded,
    input,
  ]);

  function stop() {
    input.audio.stop();
    setPlaying(false);
    setPlaybackGroup(null);
    setRollRun((n) => n + 1);
  }

  function reset(nextMode: PracticeMode = mode) {
    stop();
    saved.current = false;
    sessionStartRef.current = null;
    chordGateRef.current.reset();
    const s = initialGroupPractice(nextMode);
    stateRef.current = s;
    setState(s);
  }

  useEffect(() => {
    const activeMetro = metro || mode === "rhythm";
    input.audio.setMetronome(activeMetro ? effectiveBpm : null);
    return () => input.audio.setMetronome(null);
  }, [metro, mode, effectiveBpm, input.audio]);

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
    const sequence = playbackEvents(
      chosen,
      piece.kind === "lesson" && hand === "all",
    );
    setDemoEvents(sequence);
    try {
      await input.audio.play(
        sequence,
        effectiveBpm,
        (midi) => {
          if (midi === null) {
            setPlaying(false);
            setPlaybackGroup(null);
            setRollRun((r) => r + 1);
          } else {
            const matchIdx = groups.findIndex((g) => g.midis.includes(midi));
            if (matchIdx >= 0) setPlaybackGroup(matchIdx);
          }
        },
        2,
      );
    } catch {
      input.setStatus(t("Ses yüklenemedi. Tekrar deneyin."));
      setPlaying(false);
      setPlaybackGroup(null);
    }
  }

  const range = exerciseRange(piece.events);
  const accuracy = groupAccuracySummary(state);

  // Align PracticeRoll cursor with the first note of the current simultaneous group
  const rollPosition = useMemo(() => {
    if (!currentGroup || state.position >= groups.length) return events.length;
    const idx = events.findIndex(
      (e) =>
        Math.abs(e.t - currentGroup.startBeat) <= 0.05 &&
        currentGroup.midis.includes(e.n),
    );
    return idx >= 0 ? idx : Math.min(state.position, events.length);
  }, [currentGroup, state.position, groups.length, events]);

  const rollFingers = useMemo(() => {
    const map: Record<number, number> = {};
    if (!showFingers || !currentGroup) return map;
    for (const n of currentGroup.notes) {
      if (n.f > 0) map[n.n] = n.f;
    }
    return map;
  }, [currentGroup, showFingers]);

  const modeBadgeLabel =
    mode === "wait"
      ? t("Bekleme modu")
      : mode === "rhythm"
        ? t("Ritim modu")
        : t("Dinle ve tekrarla");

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
        <div className="finger-guide" aria-label={t("Parmak rehberi")}>
          <span>{primaryNote?.hand === "L" ? t("SOL EL") : t("SAĞ EL")}</span>
          <div className="fingers">
            {[1, 2, 3, 4, 5].map((f) => (
              <b
                key={f}
                className={
                  showFingers &&
                  currentGroup?.notes.some((n) => n.f === f)
                    ? "selected"
                    : ""
                }
              >
                {f}
              </b>
            ))}
          </div>
          <small>
            {showFingers && primaryNote?.f
              ? t(fingerNames[primaryNote.f])
              : t("Parmak seçimi serbest")}
          </small>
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
              <option
                value="R"
                disabled={!piece.events.some((e) => e.hand === "R")}
              >
                {t("Sağ el")}
              </option>
              <option
                value="L"
                disabled={!piece.events.some((e) => e.hand === "L")}
              >
                {t("Sol el")}
              </option>
              <option
                value="all"
                disabled={
                  !piece.events.some((e) => e.hand === "R") ||
                  !piece.events.some((e) => e.hand === "L")
                }
              >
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
            }}
          >
            {t("→")}
          </button>
          <button className="primary" onClick={listen}>
            {playing ? t("■ Durdur") : t("▶ Dinle / izle")}
          </button>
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
            <button
              disabled={phraseIdx === 0 || playing}
              onClick={() => {
                setPhraseIdx((p) => Math.max(0, p - 1));
                reset();
              }}
            >
              {t("← Önceki cümle")}
            </button>
            <button
              disabled={phraseIdx >= phraseChunks.length - 1 || playing}
              onClick={() => {
                setPhraseIdx((p) =>
                  Math.min(phraseChunks.length - 1, p + 1),
                );
                reset();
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
              {currentGroup ? label(currentGroup.midis[0]) : t("✓ Bitti")}
            </strong>
            <span>
              {currentGroup
                ? currentGroup.midis.length > 1
                  ? `${currentGroup.midis.map(label).join(" + ")} · ${currentGroup.durationBeats} ${t("vuruş")}`
                  : t(
                      "{0} · {1} vuruş",
                      english(currentGroup.midis[0]),
                      currentGroup.durationBeats,
                    )
                : state.completed
                  ? t(evidenceLabel[state.evidence])
                  : t("Atlanan notaları tekrar çalış.")}
            </span>
          </div>
          <div>
            <small>{t("Algılanan nota")}</small>
            <strong>
              {input.micOn && input.polyphonicExperimental && input.polyNotes.length > 0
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
              {state.position}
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

        <progress
          className="progress"
          max={groups.length || 1}
          value={state.position}
          aria-label={t("Alıştırma ilerlemesi")}
        />

        {(view === "combined" || view === "staff") && (
          <StaffNotation
            events={events}
            clef={hand === "L" ? "bass" : hand === "R" ? "treble" : clef}
            timeSignature={timeSignature}
            keySignature={keySignature}
            activeGroupIndex={state.completed ? null : state.position}
            playbackGroupIndex={playbackGroup}
            acceptedMidis={state.matchedMidis}
            wrongMidis={state.wrongMidis}
            showFingerings={showFingers}
            showNoteNames={names}
            loopRange={activeLoopRange}
          />
        )}

        {view === "staff" ? (
          <div className="practice-instrument">
            <Piano
              lo={range[0]}
              hi={range[1]}
              target={currentGroup ? currentGroup.midis : []}
              fingers={rollFingers}
              accepted={state.matchedMidis}
              wrong={state.wrongMidis[0] ?? null}
              pressed={input.pressed}
              onNote={input.manual}
              onNoteUp={input.noteUp}
              showNames={names}
            />
          </div>
        ) : (
          <PracticeRoll
            key={hand + ":" + rollRun + ":" + mode + ":" + (activeLoopRange?.join("-") ?? "all")}
            events={events}
            position={rollPosition}
            bpm={effectiveBpm}
            range={range}
            playing={playing}
            audio={input.audio}
            demoEvents={demoEvents}
            accepted={
              state.matchedMidis.length > 0
                ? state.matchedMidis
                : input.heard !== null && state.wrongMidis.length === 0
                  ? [input.heard]
                  : []
            }
            wrong={state.wrongMidis[0] ?? null}
            pressed={input.pressed}
            onNote={input.manual}
            onNoteUp={input.noteUp}
            showNames={names}
          />
        )}

        <div className="legend">
          <span>{t("● Hedef")}</span>
          <span>{t("● Kabul edilen")}</span>
          <span>{t("● Tekrar dene")}</span>
        </div>

        <p className={`feedback ${state.wrongMidis.length > 0 ? "error" : ""}`} role="status">
          {state.wrongMidis.length > 0
            ? t(
                "{0} çalındı. Hedef {1}; bir daha dene.",
                label(state.wrongMidis[0]),
                currentGroup ? currentGroup.midis.map(label).join(" + ") : "",
              )
            : state.completed
              ? t("Çalışma kaydedildi. Ellerini gevşet ve kısa bir mola ver.")
              : playing
                ? t("Örneği dinle; bittiğinde sıra sende.")
                : input.micOn && input.micFrame?.clipping
                  ? t(
                      "Giriş seviyesi çok yüksek (kırpılma). Mikrofondan biraz uzaklaş.",
                    )
                  : input.micOn && input.micFrame?.uncertain
                    ? t(
                        "Ses net algılanamadı — tek nota çalın veya mikrofona yaklaşın.",
                      )
                    : currentGroup && currentGroup.midis.length > 1
                      ? t("Hazırsan yeşil notaları birlikte çal.")
                      : t("Hazırsan yeşil notayı çal. Acele etmene gerek yok.")}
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
              checked={showFingers}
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
                      const val = Math.max(1, Math.min(totalMeasures, +e.target.value || 1));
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
                      const val = Math.max(loopStart, Math.min(totalMeasures, +e.target.value || loopStart));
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
