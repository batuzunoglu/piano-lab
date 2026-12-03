import { useEffect, useMemo, useRef } from "react";
import {
  Accidental,
  Annotation,
  Beam,
  Dot,
  Formatter,
  Renderer,
  Stave,
  StaveConnector,
  StaveNote,
  Voice,
} from "vexflow";
import { t, useLocale } from "../i18n";
import {
  eventsToNotationScore,
  KEY_SIGNATURE_ACCIDENTALS,
  type ClefMode,
  type NotationSlot,
  type TimeSignature,
} from "../notation/model";
import type { NoteEvent } from "../types";

export interface StaffNotationProps {
  events: NoteEvent[];
  clef?: ClefMode;
  timeSignature?: string | TimeSignature;
  keySignature?: string;
  activeGroupIndex?: number | null;
  playbackGroupIndex?: number | null;
  acceptedMidis?: number[];
  wrongMidis?: number[];
  showFingerings?: boolean;
  showNoteNames?: boolean;
  loopRange?: [number, number] | null;
  compact?: boolean;
  label?: string;
}

function buildStaveNotes(
  slots: NotationSlot[],
  clefName: "treble" | "bass",
  keySignature: string,
  options: {
    activeGroupIndex: number | null;
    playbackGroupIndex: number | null;
    acceptedSet: Set<number>;
    wrongSet: Set<number>;
    showFingerings: boolean;
    showNoteNames: boolean;
  },
): { notes: StaveNote[]; beams: Beam[] } {
  const keySigMap = KEY_SIGNATURE_ACCIDENTALS[keySignature] ?? {};
  const measureAccidentals = new Map<string, string>();
  const staveNotes: StaveNote[] = [];

  for (const slot of slots) {
    if (slot.isRest || slot.notes.length === 0) {
      const restKey = clefName === "bass" ? "d/3" : "b/4";
      const dur = `${slot.duration}r`;
      const restNote = new StaveNote({
        clef: clefName,
        keys: [restKey],
        duration: dur,
      });
      if (slot.dotted) {
        Dot.buildAndAttach([restNote], { all: true });
      }
      restNote.setStyle({ fillStyle: "#748079", strokeStyle: "#748079" });
      staveNotes.push(restNote);
      continue;
    }

    const sortedNotes = [...slot.notes].sort((a, b) => a.midi - b.midi);
    const dur = slot.dotted ? `${slot.duration}d` : slot.duration;
    const note = new StaveNote({
      clef: clefName,
      keys: sortedNotes.map((n) => n.key),
      duration: dur,
      autoStem: true,
    });
    if (slot.dotted) {
      Dot.buildAndAttach([note], { all: true });
    }

    // Apply accidentals accurately relative to key signature and measure state
    sortedNotes.forEach((n, idx) => {
      const [pitchPart] = n.key.split("/");
      const step = pitchPart[0];
      const currentAcc = n.accidental ?? "";
      const activeAcc =
        measureAccidentals.get(pitchPart.replace(/[#b]/g, "") + "/" + n.key.split("/")[1]) ??
        keySigMap[step] ??
        "";
      const pitchCell = `${step}/${n.key.split("/")[1]}`;
      if (currentAcc !== activeAcc) {
        const symbol = currentAcc === "" ? "n" : currentAcc;
        note.addModifier(new Accidental(symbol), idx);
        measureAccidentals.set(pitchCell, currentAcc);
      }
    });

    // Color state for group & individual noteheads
    const isPlayback =
      options.playbackGroupIndex !== null &&
      slot.groupIndex === options.playbackGroupIndex;
    const isActive =
      options.activeGroupIndex !== null &&
      slot.groupIndex === options.activeGroupIndex;
    const isCompleted =
      options.activeGroupIndex !== null &&
      slot.groupIndex !== null &&
      slot.groupIndex < options.activeGroupIndex;

    if (isPlayback) {
      note.setStyle({ fillStyle: "#c7772d", strokeStyle: "#c7772d" });
    } else if (isActive) {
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
    } else if (isCompleted) {
      note.setStyle({ fillStyle: "#7b8c84", strokeStyle: "#7b8c84" });
    } else {
      note.setStyle({ fillStyle: "#253c35", strokeStyle: "#253c35" });
    }

    if (options.showFingerings) {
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

    if (options.showNoteNames && isActive && !options.showFingerings) {
      const names = sortedNotes.map((n) => n.pitch.replace(/\d+/, "")).join(" ");
      const ann = new Annotation(names)
        .setVerticalJustification(Annotation.VerticalJustify.TOP)
        .setFont("Inter", 10, "500");
      note.addModifier(ann, 0);
    }

    staveNotes.push(note);
  }

  // Generate clean beams for contiguous non-rest eighth/sixteenth groups
  const beams: Beam[] = [];
  let run: StaveNote[] = [];
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    const sn = staveNotes[i];
    if (!slot.isRest && (slot.duration === "8" || slot.duration === "16")) {
      run.push(sn);
    } else {
      if (run.length >= 2) {
        beams.push(new Beam(run));
      }
      run = [];
    }
  }
  if (run.length >= 2) {
    beams.push(new Beam(run));
  }

  return { notes: staveNotes, beams };
}

export function StaffNotation({
  events,
  clef = "auto",
  timeSignature = "4/4",
  keySignature = "C",
  activeGroupIndex = null,
  playbackGroupIndex = null,
  acceptedMidis = [],
  wrongMidis = [],
  showFingerings = true,
  showNoteNames = false,
  loopRange = null,
  compact = false,
  label,
}: StaffNotationProps) {
  useLocale();
  const hostRef = useRef<HTMLDivElement>(null);

  const score = useMemo(
    () => eventsToNotationScore(events, { clef, timeSignature, keySignature }),
    [events, clef, timeSignature, keySignature],
  );

  const acceptedKey = acceptedMidis.join(",");
  const wrongKey = wrongMidis.join(",");

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    host.innerHTML = "";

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
    const totalHeight = isGrand
      ? topY + bassOffsetY + 115
      : topY + 125;

    const renderer = new Renderer(host, Renderer.Backends.SVG);
    renderer.resize(totalWidth, totalHeight);
    const ctx = renderer.getContext();

    const acceptedSet = new Set(acceptedMidis);
    const wrongSet = new Set(wrongMidis);
    const timeStr = `${score.timeSignature.beats}/${score.timeSignature.beatValue}`;
    const hasKeySig =
      score.keySignature &&
      score.keySignature !== "C" &&
      score.keySignature !== "Am";

    let x = leftMargin;
    for (let m = 0; m < score.measures.length; m++) {
      const measure = score.measures[m];
      const w = m === 0 ? firstMeasureWidth : measureWidth;
      const inLoop =
        loopRange !== null &&
        m + 1 >= Math.min(loopRange[0], loopRange[1]) &&
        m + 1 <= Math.max(loopRange[0], loopRange[1]);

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
        trebleStave.setMeasure(m + 1);
        trebleStave.setContext(ctx).draw();
      }
      if (bassStave) {
        if (!trebleStave) bassStave.setMeasure(m + 1);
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
          .setType(m === score.measures.length - 1 ? "boldDoubleRight" : "singleRight")
          .setContext(ctx)
          .draw();
      }

      const voices: Voice[] = [];
      const trebleBuilt =
        trebleStave && measure.treble.length > 0
          ? buildStaveNotes(measure.treble, "treble", score.keySignature, {
              activeGroupIndex,
              playbackGroupIndex,
              acceptedSet,
              wrongSet,
              showFingerings,
              showNoteNames,
            })
          : null;
      const bassBuilt =
        bassStave && measure.bass.length > 0
          ? buildStaveNotes(measure.bass, "bass", score.keySignature, {
              activeGroupIndex,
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
          vIdx += 1;
        }
        if (bassBuilt && bassBuilt.notes.length > 0 && bassStave) {
          voices[vIdx].draw(ctx, bassStave);
          bassBuilt.beams.forEach((b) => b.setContext(ctx).draw());
        }
      }

      x += w;
    }

    const svg = host.querySelector("svg");
    if (svg) {
      svg.setAttribute("data-testid", "staff-notation-svg");
      svg.setAttribute("role", "img");
      svg.setAttribute(
        "aria-label",
        label ??
          t(
            "{0} ölçülük nota dizeği",
            score.measureCount,
          ),
      );
    }
  }, [
    score,
    activeGroupIndex,
    playbackGroupIndex,
    acceptedKey,
    wrongKey,
    showFingerings,
    showNoteNames,
    loopRange,
    compact,
    label,
  ]);

  return (
    <div
      className={`staff-wrap ${compact ? "is-compact" : ""}`}
      data-testid="staff-notation"
    >
      <div className="staff-scroll" ref={hostRef} />
    </div>
  );
}
