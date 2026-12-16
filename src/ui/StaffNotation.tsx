import { useEffect, useMemo, useRef, useState } from "react";
import type { Beam, StaveNote } from "vexflow";
import { t, useLocale } from "../i18n";
import {
  eventsToNotationScore,
  KEY_SIGNATURE_ACCIDENTALS,
  type ClefMode,
  type NotationSlot,
  type TimeSignature,
} from "../notation/model";
import type { NoteEvent } from "../types";

type VexFlowModule = typeof import("vexflow");

let vexFlowPromise: Promise<VexFlowModule> | null = null;
function loadVexFlow(): Promise<VexFlowModule> {
  if (!vexFlowPromise) {
    vexFlowPromise = import("vexflow");
  }
  return vexFlowPromise;
}

export interface StaffNotationProps {
  events: NoteEvent[];
  clef?: ClefMode;
  timeSignature?: string | TimeSignature;
  keySignature?: string;
  activeGroupIndex?: number | null;
  activeBeat?: number | null;
  playbackGroupIndex?: number | null;
  acceptedMidis?: number[];
  wrongMidis?: number[];
  showFingerings?: boolean;
  showNoteNames?: boolean;
  loopRange?: [number, number] | null;
  startMeasureNumber?: number;
  compact?: boolean;
  label?: string;
}

interface BuiltVoiceNotes {
  notes: StaveNote[];
  beams: Beam[];
  slotsWithSorted: Array<{
    slot: NotationSlot;
    staveNote: StaveNote;
    sortedMidis: Array<{
      midi: number;
      tieId?: string;
      tieFromPrev?: boolean;
      tieToNext?: boolean;
    }>;
  }>;
}

function buildStaveNotes(
  vf: VexFlowModule,
  slots: NotationSlot[],
  clefName: "treble" | "bass",
  keySignature: string,
  options: {
    activeGroupIndex: number | null;
    activeBeat: number | null;
    playbackGroupIndex: number | null;
    acceptedSet: Set<number>;
    wrongSet: Set<number>;
    showFingerings: boolean;
    showNoteNames: boolean;
  },
): BuiltVoiceNotes {
  const { Accidental, Annotation, Beam: VfBeam, Dot, StaveNote: VfStaveNote } = vf;
  const keySigMap = KEY_SIGNATURE_ACCIDENTALS[keySignature] ?? {};
  const measureAccidentals = new Map<string, string>();
  const staveNotes: StaveNote[] = [];
  const slotsWithSorted: BuiltVoiceNotes["slotsWithSorted"] = [];

  for (const slot of slots) {
    if (slot.isRest || slot.notes.length === 0) {
      const restKey = clefName === "bass" ? "d/3" : "b/4";
      const dur = `${slot.duration}r`;
      const restNote = new VfStaveNote({
        clef: clefName,
        keys: [restKey],
        duration: dur,
      });
      if (slot.dotted) {
        Dot.buildAndAttach([restNote], { all: true });
      }
      restNote.setStyle({ fillStyle: "#748079", strokeStyle: "#748079" });
      staveNotes.push(restNote);
      slotsWithSorted.push({ slot, staveNote: restNote, sortedMidis: [] });
      continue;
    }

    const sortedNotes = [...slot.notes].sort((a, b) => a.midi - b.midi);
    const dur = slot.dotted ? `${slot.duration}d` : slot.duration;
    const note = new VfStaveNote({
      clef: clefName,
      keys: sortedNotes.map((n) => n.key),
      duration: dur,
      autoStem: true,
    });
    if (slot.dotted) {
      Dot.buildAndAttach([note], { all: true });
    }

    sortedNotes.forEach((n, idx) => {
      const [pitchPart, oct] = n.key.split("/");
      const step = pitchPart[0];
      const currentAcc = n.accidental ?? "";
      const pitchCell = `${step}/${oct}`;
      const activeAcc = measureAccidentals.get(pitchCell) ?? keySigMap[step] ?? "";
      // Suppress redundant accidental reminders on pure continuation ties unless bar already changed
      if (!n.tieFromPrev && currentAcc !== activeAcc) {
        const symbol = currentAcc === "" ? "n" : currentAcc;
        note.addModifier(new Accidental(symbol), idx);
        measureAccidentals.set(pitchCell, currentAcc);
      } else if (n.tieFromPrev && currentAcc !== activeAcc) {
        measureAccidentals.set(pitchCell, currentAcc);
      }
    });

    const effectiveGroup = slot.groupIndex ?? slot.sustainGroupIndex ?? null;
    const isPlayback =
      options.playbackGroupIndex !== null &&
      effectiveGroup === options.playbackGroupIndex;
    const isActive =
      options.activeGroupIndex !== null &&
      effectiveGroup === options.activeGroupIndex;
    const isSustained =
      !isActive &&
      options.activeBeat !== null &&
      slot.startBeat < options.activeBeat - 0.01 &&
      slot.endBeat > options.activeBeat + 0.01;
    const isCompleted =
      !isSustained &&
      options.activeGroupIndex !== null &&
      effectiveGroup !== null &&
      effectiveGroup < options.activeGroupIndex;

    if (isPlayback) {
      note.setStyle({ fillStyle: "#c7772d", strokeStyle: "#c7772d" });
    } else if (isActive && slot.groupIndex !== null) {
      note.setStyle({ fillStyle: "#1f6f50", strokeStyle: "#1f6f50" });
      sortedNotes.forEach((n, idx) => {
        if (options.wrongSet.has(n.midi)) {
          note.setKeyStyle(idx, {
            fillStyle: "#c94a38",
            strokeStyle: "#c94a38",
          });
        } else if (options.acceptedSet.has(n.midi)) {
          note.setKeyStyle(idx, {
            fillStyle: "#2c8c5e",
            strokeStyle: "#2c8c5e",
          });
        }
      });
    } else if (isActive) {
      note.setStyle({ fillStyle: "#2c8c5e", strokeStyle: "#2c8c5e" });
    } else if (isSustained) {
      note.setStyle({ fillStyle: "#2d6b82", strokeStyle: "#2d6b82" });
    } else if (isCompleted) {
      note.setStyle({ fillStyle: "#7b8c84", strokeStyle: "#7b8c84" });
    } else {
      note.setStyle({ fillStyle: "#253c35", strokeStyle: "#253c35" });
    }

    if (options.showFingerings && slot.groupIndex !== null) {
      const fingers = sortedNotes
        .map((n) => n.finger)
        .filter((f): f is number => typeof f === "number" && f > 0);
      if (fingers.length > 0) {
        const ann = new Annotation(fingers.join("-"))
          .setVerticalJustification(
            clefName === "bass"
              ? Annotation.VerticalJustify.BOTTOM
              : Annotation.VerticalJustify.TOP,
          )
          .setFont("Inter", 11, "600");
        note.addModifier(ann, 0);
      }
    }

    if (
      options.showNoteNames &&
      isActive &&
      slot.groupIndex !== null &&
      !options.showFingerings
    ) {
      const names = sortedNotes.map((n) => n.pitch.replace(/\d+/, "")).join(" ");
      const ann = new Annotation(names)
        .setVerticalJustification(Annotation.VerticalJustify.TOP)
        .setFont("Inter", 10, "500");
      note.addModifier(ann, 0);
    }

    staveNotes.push(note);
    slotsWithSorted.push({
      slot,
      staveNote: note,
      sortedMidis: sortedNotes.map((n) => ({
        midi: n.midi,
        tieId: n.tieId,
        tieFromPrev: n.tieFromPrev,
        tieToNext: n.tieToNext,
      })),
    });
  }

  const beams: Beam[] = [];
  let run: StaveNote[] = [];
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    const sn = staveNotes[i];
    if (!slot.isRest && (slot.duration === "8" || slot.duration === "16")) {
      run.push(sn);
    } else {
      if (run.length >= 2) {
        beams.push(new VfBeam(run));
      }
      run = [];
    }
  }
  if (run.length >= 2) {
    beams.push(new VfBeam(run));
  }

  return { notes: staveNotes, beams, slotsWithSorted };
}

export function StaffNotation({
  events,
  clef = "auto",
  timeSignature = "4/4",
  keySignature = "C",
  activeGroupIndex = null,
  activeBeat = null,
  playbackGroupIndex = null,
  acceptedMidis = [],
  wrongMidis = [],
  showFingerings = true,
  showNoteNames = false,
  loopRange = null,
  startMeasureNumber = 1,
  compact = false,
  label,
}: StaffNotationProps) {
  useLocale();
  const hostRef = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);

  const score = useMemo(
    () => eventsToNotationScore(events, { clef, timeSignature, keySignature }),
    [events, clef, timeSignature, keySignature],
  );

  const acceptedKey = acceptedMidis.join(",");
  const wrongKey = wrongMidis.join(",");

  useEffect(() => {
    let cancelled = false;
    const host = hostRef.current;
    if (!host) return;

    void loadVexFlow()
      .then((vf) => {
        if (cancelled || !hostRef.current) return;
        setLoading(false);
        setLoadError(false);

        const targetHost = hostRef.current;
        targetHost.innerHTML = "";

        const { Formatter, Renderer, Stave, StaveConnector, StaveTie, Voice } = vf;

        const isGrand = score.clef === "grand";
        const firstMeasureWidth = compact ? 235 : 275;
        const measureWidth = compact ? 195 : 228;
        const leftMargin = 18;
        const topY = compact ? 18 : 26;
        const bassOffsetY = isGrand ? (compact ? 92 : 104) : 0;
        const totalWidth = Math.max(
          compact ? 290 : 520,
          leftMargin * 2 +
            firstMeasureWidth +
            Math.max(0, score.measures.length - 1) * measureWidth,
        );
        const totalHeight = isGrand ? topY + bassOffsetY + 115 : topY + 125;

        const renderer = new Renderer(targetHost, Renderer.Backends.SVG);
        renderer.resize(totalWidth, totalHeight);
        const ctx = renderer.getContext();

        const acceptedSet = new Set(acceptedMidis);
        const wrongSet = new Set(wrongMidis);
        const timeStr = `${score.timeSignature.beats}/${score.timeSignature.beatValue}`;
        const hasKeySig =
          score.keySignature &&
          score.keySignature !== "C" &&
          score.keySignature !== "Am";

        const openTiesTreble = new Map<
          string,
          { note: StaveNote; keyIndex: number }
        >();
        const openTiesBass = new Map<
          string,
          { note: StaveNote; keyIndex: number }
        >();

        const drawMatchedTies = (
          built: BuiltVoiceNotes,
          openMap: Map<string, { note: StaveNote; keyIndex: number }>,
        ) => {
          for (const entry of built.slotsWithSorted) {
            entry.sortedMidis.forEach((m, keyIndex) => {
              if (m.tieFromPrev && m.tieId) {
                const startRef = openMap.get(m.tieId);
                if (startRef) {
                  new StaveTie({
                    firstNote: startRef.note,
                    lastNote: entry.staveNote,
                    firstIndexes: [startRef.keyIndex],
                    lastIndexes: [keyIndex],
                  })
                    .setContext(ctx)
                    .draw();
                  openMap.delete(m.tieId);
                }
              }
              if (m.tieToNext && m.tieId) {
                openMap.set(m.tieId, { note: entry.staveNote, keyIndex });
              }
            });
          }
        };

        let x = leftMargin;
        for (let m = 0; m < score.measures.length; m++) {
          const measure = score.measures[m];
          const w = m === 0 ? firstMeasureWidth : measureWidth;
          const displayMeasure = startMeasureNumber + m;
          const inLoop =
            loopRange !== null &&
            displayMeasure >= Math.min(loopRange[0], loopRange[1]) &&
            displayMeasure <= Math.max(loopRange[0], loopRange[1]);

          if (inLoop) {
            ctx.save();
            ctx.setFillStyle("rgba(49, 93, 76, 0.06)");
            ctx.fillRect(x, topY - 10, w, isGrand ? bassOffsetY + 95 : 95);
            ctx.restore();
          }

          const trebleStave =
            score.clef !== "bass" ? new Stave(x, topY, w) : null;
          const bassStave =
            score.clef !== "treble"
              ? new Stave(x, topY + bassOffsetY, w)
              : null;

          if (m === 0) {
            if (trebleStave) {
              trebleStave.addClef("treble").addTimeSignature(timeStr);
              if (hasKeySig) trebleStave.addKeySignature(score.keySignature);
            }
            if (bassStave) {
              bassStave.addClef("bass").addTimeSignature(timeStr);
              if (hasKeySig) bassStave.addKeySignature(score.keySignature);
            }
          }

          if (trebleStave) {
            trebleStave.setMeasure(displayMeasure);
            trebleStave.setContext(ctx).draw();
          }
          if (bassStave) {
            if (!trebleStave) bassStave.setMeasure(displayMeasure);
            bassStave.setContext(ctx).draw();
          }

          if (trebleStave && bassStave) {
            if (m === 0) {
              new StaveConnector(trebleStave, bassStave)
                .setType("brace")
                .setContext(ctx)
                .draw();
              new StaveConnector(trebleStave, bassStave)
                .setType("singleLeft")
                .setContext(ctx)
                .draw();
            }
            new StaveConnector(trebleStave, bassStave)
              .setType(
                m === score.measures.length - 1
                  ? "boldDoubleRight"
                  : "singleRight",
              )
              .setContext(ctx)
              .draw();
          }

          const voices: InstanceType<typeof Voice>[] = [];
          const trebleBuilt =
            trebleStave && measure.treble.length > 0
              ? buildStaveNotes(vf, measure.treble, "treble", score.keySignature, {
                  activeGroupIndex,
                  activeBeat,
                  playbackGroupIndex,
                  acceptedSet,
                  wrongSet,
                  showFingerings,
                  showNoteNames,
                })
              : null;
          const bassBuilt =
            bassStave && measure.bass.length > 0
              ? buildStaveNotes(vf, measure.bass, "bass", score.keySignature, {
                  activeGroupIndex,
                  activeBeat,
                  playbackGroupIndex,
                  acceptedSet,
                  wrongSet,
                  showFingerings,
                  showNoteNames,
                })
              : null;

          if (trebleBuilt && trebleBuilt.notes.length > 0 && trebleStave) {
            const v = new Voice({
              numBeats: score.timeSignature.beats,
              beatValue: score.timeSignature.beatValue,
            }).setStrict(false);
            v.addTickables(trebleBuilt.notes);
            voices.push(v);
          }

          if (bassBuilt && bassBuilt.notes.length > 0 && bassStave) {
            const v = new Voice({
              numBeats: score.timeSignature.beats,
              beatValue: score.timeSignature.beatValue,
            }).setStrict(false);
            v.addTickables(bassBuilt.notes);
            voices.push(v);
          }

          if (voices.length > 0) {
            const formatWidth = Math.max(85, w - (m === 0 ? 96 : 28));
            const formatter = new Formatter().joinVoices(voices);
            formatter.format(voices, formatWidth);

            let vIdx = 0;
            if (trebleBuilt && trebleBuilt.notes.length > 0 && trebleStave) {
              voices[vIdx].draw(ctx, trebleStave);
              trebleBuilt.beams.forEach((b) => b.setContext(ctx).draw());
              drawMatchedTies(trebleBuilt, openTiesTreble);
              vIdx += 1;
            }
            if (bassBuilt && bassBuilt.notes.length > 0 && bassStave) {
              voices[vIdx].draw(ctx, bassStave);
              bassBuilt.beams.forEach((b) => b.setContext(ctx).draw());
              drawMatchedTies(bassBuilt, openTiesBass);
            }
          }

          x += w;
        }

        const svg = targetHost.querySelector("svg");
        if (svg) {
          svg.setAttribute("data-testid", "staff-notation-svg");
          svg.setAttribute("role", "img");
          svg.setAttribute(
            "aria-label",
            label ?? t("{0} ölçülük nota dizeği", score.measureCount),
          );
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLoading(false);
          setLoadError(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    score,
    activeGroupIndex,
    activeBeat,
    playbackGroupIndex,
    acceptedKey,
    wrongKey,
    showFingerings,
    showNoteNames,
    loopRange,
    startMeasureNumber,
    compact,
    label,
  ]);

  return (
    <div
      className={`staff-wrap ${compact ? "is-compact" : ""}`}
      data-testid="staff-notation"
    >
      {loading && <p className="small">{t("Nota dizeği yükleniyor…")}</p>}
      {loadError && (
        <p className="small error">{t("Nota dizeği yüklenemedi.")}</p>
      )}
      <div className="staff-scroll" ref={hostRef} />
    </div>
  );
}
