import { t, useLocale } from "../i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import type { NoteEvent } from "../types";
import type { PianoAudio } from "../audio";
import { english, label } from "../theory";
import { Piano } from "./Piano";
import { keyboardLayout, waitTimeline, advanceCursor } from "./pianoGeometry";
const HEIGHT = 280,
  LINE = HEIGHT - 8,
  SCALE = 58;
export function PracticeRoll({
  events,
  position,
  bpm,
  range,
  playing,
  audio,
  demoEvents,
  accepted,
  wrong,
  pressed = [],
  onNote,
  onNoteUp,
  showNames,
}: {
  events: NoteEvent[];
  position: number;
  bpm: number;
  range: [number, number];
  playing: boolean;
  audio: PianoAudio;
  demoEvents: NoteEvent[];
  accepted: number[];
  wrong: number | null;
  pressed?: number[];
  onNote: (n: number) => void;
  onNoteUp?: (n: number) => void;
  showNames: boolean;
}) {
  useLocale();
  const timeline = useMemo(() => waitTimeline(events), [events]);
  const target =
    timeline[position]?.t ??
    (timeline.at(-1)?.t ?? 0) + (timeline.at(-1)?.d ?? 0);
  const [cursor, setCursor] = useState(target - 2);
  const cursorRef = useRef(target - 2);
  const reduced = useRef(
    typeof matchMedia !== "undefined" &&
      matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  useEffect(() => {
    let raf = 0,
      last = performance.now();
    const frame = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const beat = playing ? audio.playbackBeat : null;
      const value = playing
        ? (beat ?? (demoEvents[0]?.t ?? 0) - 2)
        : reduced.current
          ? target
          : advanceCursor(cursorRef.current, target, dt, bpm);
      cursorRef.current = value;
      setCursor(value);
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [target, bpm, playing, audio, demoEvents]);
  const keys = keyboardLayout(...range),
    byNote = new Map(keys.map((k) => [k.n, k]));
  const shown = playing ? demoEvents : timeline;
  const active = playing
    ? shown.filter((e) => e.t <= cursor && e.t + e.d > cursor)
    : events[position]
      ? [events[position]]
      : [];
  const displayCursor =
    reduced.current && playing
      ? shown.reduce(
          (beat, e) => (e.t <= cursor ? Math.max(beat, e.t) : beat),
          (shown[0]?.t ?? 0) - 2,
        )
      : cursor;
  const fingers = Object.fromEntries(
    active.filter((e) => e.f > 0).map((e) => [e.n, e.f]),
  );
  const waiting =
    !playing && position < events.length && cursor >= target - 0.01;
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
        target={active.map((e) => e.n)}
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
          {shown.map((e, i) => {
            if (!playing && i < position) return null;
            const bottom = LINE - (e.t - displayCursor) * SCALE;
            const height = Math.max(32, e.d * SCALE - 5);
            if (bottom < 0 || bottom - height > HEIGHT) return null;
            const k = byNote.get(e.n)!;
            return (
              <div
                key={i}
                className={`falling-note ${e.hand === "L" ? "left-hand" : ""} ${!playing && i === position ? "is-current" : ""}`}
                data-note={e.n}
                data-index={i}
                aria-label={t(
                  "{0}, {1} el, {2}",
                  label(e.n),
                  e.hand === "L" ? t("sol") : t("sağ"),
                  e.f ? t("Parmak {0}", e.f) : t("parmak belirtilmemiş"),
                )}
                style={{
                  left: `${k.center}%`,
                  width: `${k.width * 0.88}%`,
                  height,
                  transform: `translate(-50%, ${bottom - height}px)`,
                }}
              >
                <span>{english(e.n)}</span>
                {e.f > 0 ? <b>{e.f}</b> : <small>{t("—")}</small>}
              </div>
            );
          })}
          <div className="strike-line" />
          <span className="strike-label">{t("ÇALMA ÇİZGİSİ")}</span>
          {!playing && position >= events.length && (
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
        <span>{t("Daire içindeki sayı = parmak · 1 başparmak, 5 serçe")}</span>
      </div>
    </div>
  );
}
