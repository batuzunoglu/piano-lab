import { t, useLocale } from "../i18n";
import { memo, useEffect, useId, useMemo, useRef } from "react";
import type { ReactNode } from "react";
import { keyboardLayout } from "./pianoGeometry";
import { label, english } from "../theory";

export const Piano = memo(function Piano({
  target = [],
  accepted = [],
  sustained = [],
  wrong = null,
  pressed = [],
  onNote,
  onNoteUp,
  showNames = true,
  lo = 48,
  hi = 84,
  fingers = {},
  children,
}: {
  target?: number[];
  accepted?: number[];
  sustained?: number[];
  wrong?: number | number[] | null;
  pressed?: number[];
  onNote: (n: number) => void;
  onNoteUp?: (n: number) => void;
  showNames?: boolean;
  lo?: number;
  hi?: number;
  fingers?: Record<number, number>;
  children?: ReactNode;
}) {
  useLocale();
  const pianoId = useId();
  const keys = useMemo(() => keyboardLayout(lo, hi), [lo, hi]);
  const minWidth = Math.max(440, keys.filter((k) => !k.black).length * 34);
  const activePointers = useRef(new Map<number, number>());
  const suppressClick = useRef(false);
  const noteUpRef = useRef(onNoteUp);
  noteUpRef.current = onNoteUp;

  const wrongSet = useMemo(() => {
    if (wrong === null || wrong === undefined) return new Set<number>();
    return new Set(Array.isArray(wrong) ? wrong : [wrong]);
  }, [wrong]);
  const targetSet = useMemo(() => new Set(target), [target]);
  const acceptedSet = useMemo(() => new Set(accepted), [accepted]);
  const sustainedSet = useMemo(() => new Set(sustained), [sustained]);
  const pressedSet = useMemo(() => new Set(pressed), [pressed]);

  useEffect(() => {
    const releasePointer = (pointerId: number) => {
      const note = activePointers.current.get(pointerId);
      if (note !== undefined) {
        activePointers.current.delete(pointerId);
        noteUpRef.current?.(note);
      }
    };
    const releaseAllPointers = () => {
      if (!activePointers.current.size) return;
      for (const note of activePointers.current.values()) {
        noteUpRef.current?.(note);
      }
      activePointers.current.clear();
    };
    const onPointerEnd = (e: PointerEvent) => releasePointer(e.pointerId);
    window.addEventListener("pointerup", onPointerEnd);
    window.addEventListener("pointercancel", onPointerEnd);
    window.addEventListener("blur", releaseAllPointers);
    return () => {
      window.removeEventListener("pointerup", onPointerEnd);
      window.removeEventListener("pointercancel", onPointerEnd);
      window.removeEventListener("blur", releaseAllPointers);
      releaseAllPointers();
    };
  }, []);

  return (
    <div className="piano-scroll">
      <div className="piano-surface" style={{ minWidth }}>
        {children}
        <div className="piano" aria-label={t("Piyano klavyesi")}>
          {keys.map(({ n, black, left, width }) => {
            const isTarget = targetSet.has(n);
            const isAccepted = acceptedSet.has(n);
            const isSustained = !isTarget && sustainedSet.has(n);
            const isWrong = wrongSet.has(n);
            const isPressed = pressedSet.has(n);
            const hasDesc = fingers[n] > 0 || isSustained;
            return (
              <button
                key={n}
                aria-label={label(n)}
                aria-describedby={hasDesc ? `${pianoId}-${n}` : undefined}
                title={english(n)}
                className={`key ${black ? "black" : "white"} ${isTarget ? "target" : ""} ${isAccepted ? "accepted" : ""} ${isSustained ? "sustained" : ""} ${isWrong ? "wrong" : ""} ${isPressed ? "pressed" : ""}`}
                style={{
                  left: `${left}%`,
                  width: `${width}%`,
                }}
                onPointerDown={(e) => {
                  if (e.pointerType === "mouse" && e.button !== 0) return;
                  suppressClick.current = true;
                  const prev = activePointers.current.get(e.pointerId);
                  if (prev !== undefined && prev !== n) {
                    onNoteUp?.(prev);
                  }
                  activePointers.current.set(e.pointerId, n);
                  onNote(n);
                }}
                onPointerUp={(e) => {
                  const note = activePointers.current.get(e.pointerId);
                  if (note !== undefined) {
                    activePointers.current.delete(e.pointerId);
                    onNoteUp?.(note);
                  }
                }}
                onPointerCancel={(e) => {
                  const note = activePointers.current.get(e.pointerId);
                  if (note !== undefined) {
                    activePointers.current.delete(e.pointerId);
                    onNoteUp?.(note);
                  }
                }}
                onClick={(e) => {
                  if (suppressClick.current && e.detail > 0) {
                    suppressClick.current = false;
                    return;
                  }
                  suppressClick.current = false;
                  onNote(n);
                  if (onNoteUp) {
                    setTimeout(() => onNoteUp(n), 220);
                  }
                }}
              >
                {showNames && (!black || isTarget || isSustained) ? (
                  <span>{label(n)}</span>
                ) : null}
                {fingers[n] > 0 && (
                  <b
                    className="key-finger"
                    aria-label={t("Parmak {0}", fingers[n])}
                  >
                    {fingers[n]}
                  </b>
                )}
                {isSustained && (
                  <small className="key-hold-badge">{t("Tut")}</small>
                )}
                {hasDesc && (
                  <span id={`${pianoId}-${n}`} className="sr-only">
                    {isTarget ? t("Hedef tuş. ") : ""}
                    {isSustained ? t("Tutulacak tuş. ") : ""}
                    {fingers[n] > 0
                      ? `${t("Önerilen parmak:")} ${fingers[n]}`
                      : ""}
                  </span>
                )}
                {n === 60 && <i />}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
});
