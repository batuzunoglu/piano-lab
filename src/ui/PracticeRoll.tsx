import { t, useLocale } from "../i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import type { NoteEvent } from "../types";
import type { PianoAudio } from "../audio";
import type { NoteGroup, PracticeMode } from "../practice/groups";
import type { PlaybackSnapshot } from "../practice/presentation";
import { english, label } from "../theory";
import { Piano } from "./Piano";
import { keyboardLayout, waitTimeline } from "./pianoGeometry";

const HEIGHT = 280,
  LINE = HEIGHT - 8,
  SCALE = 58;

interface RollRenderNote extends NoteEvent {
  groupIndex: number;
  endBeat: number;
  flatIndex: number;
}

export function PracticeRoll({
  mode = "wait",
  groups,
  groupPosition,
  events,
  bpm,
  rhythmAnchorMs = null,
  countInBeat = null,
  beatsPerMeasure = 4,
  range,
  playing,
  audio,
  demoEvents,
  playbackSnapshot,
  lastAcceptedGroupIndex = null,
  accepted,
  sustained,
  wrong,
  pressed = [],
  onNote,
  onNoteUp,
  showNames,
  showFingers = true,
}: {
  mode?: PracticeMode;
  groups: NoteGroup[];
  groupPosition: number;
  events: NoteEvent[];
  bpm: number;
  rhythmAnchorMs?: number | null;
  countInBeat?: number | null;
  beatsPerMeasure?: number;
  range: [number, number];
  playing: boolean;
  audio: PianoAudio;
  demoEvents: NoteEvent[];
  playbackSnapshot?: PlaybackSnapshot;
  lastAcceptedGroupIndex?: number | null;
  accepted: number[];
  sustained?: number[];
  wrong: number | number[] | null;
  pressed?: number[];
  onNote: (n: number) => void;
  onNoteUp?: (n: number) => void;
  showNames: boolean;
  showFingers?: boolean;
}) {
  useLocale();

  const rollNotes: RollRenderNote[] = useMemo(() => {
    if (groups.length > 0) {
      let flatIndex = 0;
      return groups.flatMap((g) =>
        g.notes.map((ev) => ({
          ...ev,
          groupIndex: g.index,
          endBeat: Number((ev.t + Math.max(0.125, ev.d)).toFixed(4)),
          flatIndex: flatIndex++,
        })),
      );
    }
    return waitTimeline(events).map((ev, idx) => ({
      ...ev,
      groupIndex: idx,
      endBeat: Number((ev.t + Math.max(0.125, ev.d)).toFixed(4)),
      flatIndex: idx,
    }));
  }, [groups, events]);

  const demoTimeline = useMemo(() => waitTimeline(demoEvents), [demoEvents]);

  const activeGroup = groups[groupPosition];
  const lastEndBeat = useMemo(
    () =>
      rollNotes.length > 0
        ? Math.max(...rollNotes.map((e) => e.endBeat))
        : 0,
    [rollNotes],
  );
  const target = activeGroup ? activeGroup.startBeat : lastEndBeat;
  const firstBeat = groups[0]?.startBeat ?? 0;

  const [cursor, setCursor] = useState(target);
  const cursorRef = useRef(target);
  const reduced = useRef(
    typeof matchMedia !== "undefined" &&
      matchMedia("(prefers-reduced-motion: reduce)").matches,
  );

  useEffect(() => {
    if (!playing && mode !== "rhythm") {
      if (Math.abs(target - cursorRef.current) > 1e-4) {
        cursorRef.current = target;
        setCursor(target);
      }
      return;
    }

    let raf = 0;
    const frame = () => {
      let value: number;
      if (playing) {
        const beat = audio.playbackBeat;
        value = beat ?? (demoTimeline[0]?.t ?? 0) - 2;
      } else {
        // Rhythm mode: drive playhead from the shared metronome/rhythm clock
        const countInBars = Math.max(1, Math.round(beatsPerMeasure));
        const clock = audio.getMetronomeClock();
        if (countInBeat !== null && clock) {
          const elapsedLeadBeats =
            ((performance.now() - clock.startWallMs) * bpm) / 60000;
          value = firstBeat - countInBars + elapsedLeadBeats;
        } else if (countInBeat !== null) {
          value = firstBeat - (countInBars - countInBeat + 1);
        } else if (rhythmAnchorMs !== null) {
          const elapsedBeats = ((performance.now() - rhythmAnchorMs) * bpm) / 60000;
          value = firstBeat + elapsedBeats;
        } else if (clock) {
          const elapsedBeats = ((performance.now() - clock.startWallMs) * bpm) / 60000;
          value = firstBeat + elapsedBeats;
        } else {
          value = target;
        }
      }
      if (Math.abs(value - cursorRef.current) > 1e-4) {
        cursorRef.current = value;
        setCursor(value);
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [
    mode,
    target,
    firstBeat,
    bpm,
    rhythmAnchorMs,
    countInBeat,
    beatsPerMeasure,
    playing,
    audio,
    demoTimeline,
  ]);

  const { keys, byNote } = useMemo(() => {
    const k = keyboardLayout(range[0], range[1]);
    return { keys: k, byNote: new Map(k.map((item) => [item.n, item])) };
  }, [range]);

  const displayCursor =
    reduced.current && playing
      ? demoTimeline.reduce(
          (beat, e) => (e.t <= cursor ? Math.max(beat, e.t) : beat),
          (demoTimeline[0]?.t ?? 0) - 2,
        )
      : cursor;

  const playbackActive = useMemo(() => {
    if (!playing) return [];
    return demoTimeline.filter((e) => e.t <= cursor && e.t + e.d > cursor);
  }, [playing, demoTimeline, cursor]);

  const playbackLatestOnset = useMemo(() => {
    if (playbackActive.length === 0) return 0;
    return Math.max(...playbackActive.map((e) => e.t));
  }, [playbackActive]);

  const targetMidis = useMemo(() => {
    if (playing) {
      if (playbackSnapshot) return playbackSnapshot.playbackTargetMidis;
      return [
        ...new Set(
          playbackActive
            .filter((e) => Math.abs(e.t - playbackLatestOnset) <= 0.04)
            .map((e) => e.n),
        ),
      ];
    }
    return activeGroup ? activeGroup.midis : [];
  }, [
    playing,
    playbackSnapshot,
    playbackActive,
    playbackLatestOnset,
    activeGroup,
  ]);

  const sustainedMidis = useMemo(() => {
    if (playing) {
      if (playbackSnapshot) return playbackSnapshot.playbackSustainedMidis;
      return [
        ...new Set(
          playbackActive
            .filter((e) => e.t < playbackLatestOnset - 0.04)
            .map((e) => e.n),
        ),
      ];
    }
    return sustained ?? (activeGroup ? activeGroup.sustainedMidis : []);
  }, [
    playing,
    playbackSnapshot,
    playbackActive,
    playbackLatestOnset,
    sustained,
    activeGroup,
  ]);

  const fingers = useMemo(() => {
    if (!showFingers) return {};
    const map: Record<number, number> = {};
    if (playing) {
      for (const e of playbackActive) {
        if (e.f > 0) map[e.n] = e.f;
      }
      return map;
    }
    if (!activeGroup) return map;
    for (const e of activeGroup.sustainedNotes) {
      if (e.f > 0) map[e.n] = e.f;
    }
    for (const e of activeGroup.notes) {
      if (e.f > 0) map[e.n] = e.f;
    }
    return map;
  }, [showFingers, playing, playbackActive, activeGroup]);

  const wrongSet = useMemo(() => {
    if (wrong === null || wrong === undefined) return new Set<number>();
    return new Set(Array.isArray(wrong) ? wrong : [wrong]);
  }, [wrong]);
  const acceptedSet = useMemo(() => new Set(accepted), [accepted]);

  const waiting =
    !playing && groupPosition < groups.length && cursor >= target - 0.01;

  const shownNotes: RollRenderNote[] = useMemo(() => {
    if (!playing) return rollNotes;
    return demoTimeline.map((ev, idx) => ({
      ...ev,
      groupIndex: idx,
      endBeat: Number((ev.t + Math.max(0.125, ev.d)).toFixed(4)),
      flatIndex: idx,
    }));
  }, [playing, rollNotes, demoTimeline]);

  return (
    <div className="practice-instrument">
      <div className="roll-toolbar">
        <span>{playing ? t("DİNLE VE TAKİP ET") : t("NOTALARI TAKİP ET")}</span>
        <span>
          {playing
            ? t("Tempo ile akış")
            : waiting
              ? t("Sıra sende · hedef tuşa bas")
              : t("Notalar yaklaşıyor")}
        </span>
      </div>
      <Piano
        lo={range[0]}
        hi={range[1]}
        target={targetMidis}
        sustained={sustainedMidis}
        fingers={fingers}
        accepted={accepted}
        wrong={wrong}
        pressed={pressed}
        onNote={onNote}
        onNoteUp={onNoteUp}
        showNames={showNames}
      >
        <div
          className="falling-roll"
          aria-label={t("Aşağı akan notalar")}
          data-cursor={cursor.toFixed(3)}
        >
          {keys
            .filter((k) => !k.black)
            .map((k) => (
              <div
                key={k.n}
                className="roll-lane"
                style={{ left: `${k.left}%`, width: `${k.width}%` }}
              />
            ))}
          {Array.from(
            { length: 8 },
            (_, i) => Math.floor(displayCursor) + i,
          ).map((beat) => (
            <div
              key={beat}
              className="roll-beat"
              style={{ top: LINE - (beat - displayCursor) * SCALE }}
            />
          ))}
          {shownNotes.map((e) => {
            const isPast = !playing && e.groupIndex < groupPosition;
            const isAcceptedFlash =
              !playing &&
              lastAcceptedGroupIndex !== null &&
              e.groupIndex === lastAcceptedGroupIndex;
            const isSustainedBar = isPast && e.endBeat > target + 0.01;
            if (isPast && !isSustainedBar && !isAcceptedFlash) return null;

            const bottom = LINE - (e.t - displayCursor) * SCALE;
            const height = Math.max(32, e.d * SCALE - 5);
            if (bottom < 0 || bottom - height > HEIGHT) return null;
            const k = byNote.get(e.n);
            if (!k) return null;

            const isCurrent = !playing && e.groupIndex === groupPosition;
            const isMatchedCurrent = isCurrent && acceptedSet.has(e.n);
            const isWrongCurrent = isCurrent && wrongSet.has(e.n);

            return (
              <div
                key={`${e.flatIndex}-${e.n}-${e.t}-${e.hand}`}
                className={`falling-note ${e.hand === "L" ? "left-hand" : ""} ${isCurrent ? "is-current" : ""} ${isSustainedBar ? "is-sustained" : ""} ${isAcceptedFlash ? "is-accepted-flash" : ""} ${isMatchedCurrent ? "is-matched" : ""} ${isWrongCurrent ? "is-wrong" : ""}`}
                data-note={e.n}
                data-index={e.flatIndex}
                data-group={e.groupIndex}
                aria-label={t(
                  "{0}, {1} el, {2}",
                  label(e.n),
                  e.hand === "L" ? t("sol") : t("sağ"),
                  showFingers && e.f
                    ? t("Parmak {0}", e.f)
                    : t("parmak belirtilmemiş"),
                )}
                style={{
                  left: `${k.center}%`,
                  width: `${k.width * 0.88}%`,
                  height,
                  transform: `translate(-50%, ${bottom - height}px)`,
                }}
              >
                <span>{english(e.n)}</span>
                {showFingers ? (
                  e.f > 0 ? (
                    <b>{e.f}</b>
                  ) : (
                    <small>{t("—")}</small>
                  )
                ) : null}
              </div>
            );
          })}
          <div className="strike-line" />
          <span className="strike-label">{t("ÇALMA ÇİZGİSİ")}</span>
          {!playing && groupPosition >= groups.length && (
            <div className="roll-finished">
              {t("✓ Bu bölümün sonuna geldin")}
            </div>
          )}
        </div>
      </Piano>
      <div className="roll-help">
        <span>
          <i className="right-dot" />
          {t(" Sağ el ")}
          <i className="left-dot" />
          {t(" Sol el")}
        </span>
        <span>
          {showFingers
            ? t("Daire içindeki sayı = parmak · 1 başparmak, 5 serçe")
            : t("Parmak numaraları gizli")}
        </span>
      </div>
    </div>
  );
}
