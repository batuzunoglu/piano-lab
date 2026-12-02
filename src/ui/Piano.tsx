import { t, useLocale } from "../i18n";
import { useId } from "react";
import type { ReactNode } from "react";
import { keyboardLayout } from "./pianoGeometry";
import { label, english } from "../theory";
export function Piano({
  target = [],
  accepted = [],
  wrong = null,
  onNote,
  showNames = true,
  lo = 48,
  hi = 84,
  fingers = {},
  children,
}: {
  target?: number[];
  accepted?: number[];
  wrong?: number | null;
  onNote: (n: number) => void;
  showNames?: boolean;
  lo?: number;
  hi?: number;
  fingers?: Record<number, number>;
  children?: ReactNode;
}) {
  useLocale();
  const pianoId = useId();
  const keys = keyboardLayout(lo, hi);
  const minWidth = Math.max(440, keys.filter((k) => !k.black).length * 34);
  return (
    <div className="piano-scroll">
      <div className="piano-surface" style={{ minWidth }}>
        {children}
        <div className="piano" aria-label={t("Piyano klavyesi")}>
          {keys.map(({ n, black, left, width }) => {
            return (
              <button
                key={n}
                aria-label={label(n)}
                aria-describedby={
                  fingers[n] > 0 ? `${pianoId}-${n}` : undefined
                }
                title={english(n)}
                className={`key ${black ? "black" : "white"} ${target.includes(n) ? "target" : ""} ${accepted.includes(n) ? "accepted" : ""} ${wrong === n ? "wrong" : ""}`}
                style={{
                  left: `${left}%`,
                  width: `${width}%`,
                }}
                onClick={() => onNote(n)}
              >
                {showNames && (!black || target.includes(n)) ? (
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
                {fingers[n] > 0 && (
                  <span id={`${pianoId}-${n}`} className="sr-only">
                    {target.includes(n) ? t("Hedef tuş. ") : ""}
                    {t("Önerilen parmak:")} {fingers[n]}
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
}
