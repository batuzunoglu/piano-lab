import { useRef, useState } from "react";
import { t, useLocale } from "../i18n";
import {
  buildChordVoicing,
  CHORD_FORMULAS,
  checkConstructedChord,
  type ChordCheckResult,
} from "../academy/chordTheory";
import type { ChordBuildChallenge } from "../academy/types";
import { label } from "../theory";
import type { Evidence } from "../types";
import { Piano } from "./Piano";
import { InputControls, useInstruments } from "./useInstruments";

export function ChordBuilder({
  challenge,
  onSuccess,
}: {
  challenge: ChordBuildChallenge;
  onSuccess?: (evidence: Evidence, meta?: { assisted: boolean }) => void;
}) {
  useLocale();
  const [selected, setSelected] = useState<number[]>([]);
  const [result, setResult] = useState<ChordCheckResult | null>(null);
  const [showFormula, setShowFormula] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [lastEvidence, setLastEvidence] = useState<Evidence>("screen");

  const expected = buildChordVoicing(
    challenge.rootPc,
    challenge.quality,
    challenge.inversion,
    4,
  );
  const formula = CHORD_FORMULAS[challenge.quality];

  const seenPolyAttackIdsRef = useRef(new Set<number>());

  const input = useInstruments(
    (midi, source) => {
      setLastEvidence(source);
      setResult(null);
      if (source === "screen") {
        // Toggle click on screen keyboard so single-pointer users can build triads/7ths easily
        setSelected((prev) =>
          prev.includes(midi)
            ? prev.filter((m) => m !== midi)
            : [...prev, midi].sort((a, b) => a - b),
        );
      } else {
        setSelected((prev) =>
          prev.includes(midi) ? prev : [...prev, midi].sort((a, b) => a - b),
        );
      }
    },
    undefined,
    {
      onPolyphonicFrame: (frame) => {
        if (frame.blockedReason !== null || frame.onsets.length === 0) return;
        const freshMidis: number[] = [];
        for (const o of frame.onsets) {
          if (typeof o.attackId === "number" && o.attackId > 0) {
            if (seenPolyAttackIdsRef.current.has(o.attackId)) continue;
            seenPolyAttackIdsRef.current.add(o.attackId);
          }
          freshMidis.push(o.midi);
        }
        if (freshMidis.length === 0) return;
        setLastEvidence("microphone");
        setResult(null);
        setSelected((prev) =>
          [...new Set([...prev, ...freshMidis])].sort((a, b) => a - b),
        );
      },
    },
  );

  function check() {
    const res = checkConstructedChord(
      selected,
      challenge.rootPc,
      challenge.quality,
      challenge.inversion,
      { exactInversion: challenge.exactInversion },
    );
    setResult(res);
    if (res.correct) {
      onSuccess?.(lastEvidence, { assisted: revealed });
    }
  }

  function clear() {
    setSelected([]);
    setResult(null);
  }

  return (
    <div className="chord-builder card" data-testid="chord-builder">
      <div className="builder-head">
        <div>
          <span className="eyebrow">{t("YÖNLENDİRMESİZ AKOR KURULUMU")}</span>
          <h3>{t(challenge.prompt)}</h3>
        </div>
        <div className="toolbar">
          <button type="button" onClick={() => setShowFormula((v) => !v)}>
            {showFormula ? t("Formülü gizle") : t("Formül ipucu")}
          </button>
          <button
            type="button"
            onClick={() => {
              void input.audio
                .play(
                  expected.midis.map((n) => ({
                    n,
                    t: 0,
                    d: 1.5,
                    hand: "R" as const,
                    f: 1,
                  })),
                  80,
                )
                .catch(() => {});
            }}
          >
            {t("♪ Referans akoru dinle")}
          </button>
        </div>
      </div>

      {showFormula && (
        <p className="small">
          {t("Yapı:")} {t(formula.degreePattern)} ({t(formula.semitoneSteps)})
        </p>
      )}

      <Piano
        lo={48}
        hi={79}
        target={revealed ? expected.midis : []}
        accepted={result?.correct ? selected : []}
        wrong={
          result && !result.correct && selected.length > 0
            ? selected.find((m) =>
                result.extraPcs.includes(((m % 12) + 12) % 12),
              ) ?? null
            : null
        }
        pressed={selected}
        onNote={input.manual}
        onNoteUp={input.noteUp}
        showNames={true}
      />

      <div className="builder-footer">
        <div className="builder-selected">
          <small>{t("Seçili sesler:")}</small>{" "}
          <strong>
            {selected.length > 0
              ? selected.map((m) => label(m)).join(" · ")
              : t("Henüz tuş seçilmedi")}
          </strong>
        </div>
        <div className="toolbar">
          <button type="button" onClick={clear}>
            {t("Temizle")}
          </button>
          <button
            type="button"
            onClick={() => setRevealed((r) => !r)}
          >
            {revealed ? t("Cevabı gizle") : t("Cevabı göster")}
          </button>
          <button
            type="button"
            className="primary"
            onClick={check}
            data-testid="chord-builder-check"
          >
            {t("Akoru kontrol et")}
          </button>
        </div>
      </div>

      {result && (
        <p
          className={`feedback ${result.correct ? "" : "error"}`}
          role="status"
          data-testid="chord-builder-feedback"
        >
          {t(result.feedback)}
        </p>
      )}

      <InputControls instruments={input} />
    </div>
  );
}
