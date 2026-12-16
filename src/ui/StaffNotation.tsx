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
  acceptedGroupIds?: number[];
  skippedGroupIds?: number[];
  lastAcceptedGroupIndex?: number | null;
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

const DEFAULT_NOTE_COLOR = "#253c35";
const REST_COLOR = "#748079";
const PLAYBACK_COLOR = "#c7772d";
const ACTIVE_COLOR = "#1f6f50";
const ACCEPTED_COLOR = "#2c8c5e";
const WRONG_COLOR = "#c94a38";
const SUSTAINED_COLOR = "#2d6b82";
const COMPLETED_COLOR = "#7b8c84";
const SKIPPED_COLOR = "#b2875a";

function paintSvgElement(el: Element, color: string): void {
  const apply = (node: Element) => {
    const svgEl = node as SVGElement;
    const fillAttr = svgEl.getAttribute("fill");
    const strokeAttr = svgEl.getAttribute("stroke");
    if (fillAttr !== "none") {
      svgEl.style.fill = color;
    }
    if (strokeAttr && strokeAttr !== "none") {
      svgEl.style.stroke = color;
    } else if (
      svgEl.tagName.toLowerCase() === "path" &&
      fillAttr === "none" &&
      !strokeAttr
    ) {
      svgEl.style.stroke = color;
    }
  };
  apply(el);
  el.querySelectorAll("path, rect, use, polygon, ellipse, circle, line").forEach(
    apply,
  );
}

function buildStaveNotes(
  vf: VexFlowModule,
  slots: NotationSlot[],
  clefName: "treble" | "bass",
  keySignature: string,
  options: {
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
      restNote.setStyle({ fillStyle: REST_COLOR, strokeStyle: REST_COLOR });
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

    note.setStyle({
      fillStyle: DEFAULT_NOTE_COLOR,
      strokeStyle: DEFAULT_NOTE_COLOR,
    });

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
  acceptedGroupIds,
  skippedGroupIds,
  lastAcceptedGroupIndex = null,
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
  const renderedNotesRef = useRef<BuiltVoiceNotes["slotsWithSorted"]>([]);
  const [renderEpoch, setRenderEpoch] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);

  const score = useMemo(
    () => eventsToNotationScore(events, { clef, timeSignature, keySignature }),
    [events, clef, timeSignature, keySignature],
  );

  const acceptedKey = acceptedMidis.join(",");
  const wrongKey = wrongMidis.join(",");
  const acceptedGroupIdsKey = acceptedGroupIds ? acceptedGroupIds.join(",") : "";
  const skippedGroupIdsKey = skippedGroupIds ? skippedGroupIds.join(",") : "";
  const loopKey = loopRange ? `${loopRange[0]}-${loopRange[1]}` : "none";

  // Stage 1: Structural VexFlow SVG engraving (runs ONLY when score, fingerings, loop bounds, or dimensions change)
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
        const recordedSlots: BuiltVoiceNotes["slotsWithSorted"] = [];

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
                  showFingerings,
                  showNoteNames,
                })
              : null;
          const bassBuilt =
            bassStave && measure.bass.length > 0
              ? buildStaveNotes(vf, measure.bass, "bass", score.keySignature, {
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
              recordedSlots.push(...trebleBuilt.slotsWithSorted);
              vIdx += 1;
            }
            if (bassBuilt && bassBuilt.notes.length > 0 && bassStave) {
              voices[vIdx].draw(ctx, bassStave);
              bassBuilt.beams.forEach((b) => b.setContext(ctx).draw());
              drawMatchedTies(bassBuilt, openTiesBass);
              recordedSlots.push(...bassBuilt.slotsWithSorted);
            }
          }

          x += w;
        }

        renderedNotesRef.current = recordedSlots;
        const svg = targetHost.querySelector("svg");
        if (svg) {
          svg.setAttribute("data-testid", "staff-notation-svg");
          svg.setAttribute("role", "img");
          svg.setAttribute(
            "aria-label",
            label ?? t("{0} ölçülük nota dizeği", score.measureCount),
          );
        }
        setRenderEpoch((e) => e + 1);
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
    // `loopKey` encodes `loopRange` cleanly so parent reference churn never triggers re-engraving.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [score, showFingerings, showNoteNames, loopKey, startMeasureNumber, compact, label]);

  // Stage 2: In-place SVG highlight/status patching with zero full-SVG destruction
  useEffect(() => {
    const slots = renderedNotesRef.current;
    if (!slots.length) return;
    const acceptedSet = new Set(acceptedMidis);
    const wrongSet = new Set(wrongMidis);
    const acceptedGroupIdSet = acceptedGroupIds
      ? new Set(acceptedGroupIds)
      : null;
    const skippedGroupIdSet = skippedGroupIds ? new Set(skippedGroupIds) : null;

    for (const entry of slots) {
      const svgEl = entry.staveNote.getSVGElement();
      if (!svgEl) continue;

      const { slot, sortedMidis } = entry;
      if (slot.isRest || slot.notes.length === 0) {
        svgEl.setAttribute("data-status", "rest");
        paintSvgElement(svgEl, REST_COLOR);
        continue;
      }

      const effectiveGroup = slot.groupIndex ?? slot.sustainGroupIndex ?? null;
      if (effectiveGroup !== null) {
        svgEl.setAttribute("data-group-index", String(effectiveGroup));
      }

      const isPlayback =
        playbackGroupIndex !== null && effectiveGroup === playbackGroupIndex;
      const isFlashAccepted =
        lastAcceptedGroupIndex !== null &&
        effectiveGroup === lastAcceptedGroupIndex;
      const isActive =
        activeGroupIndex !== null && effectiveGroup === activeGroupIndex;
      const isSustained =
        !isActive &&
        activeBeat !== null &&
        slot.startBeat < activeBeat - 0.01 &&
        slot.endBeat > activeBeat + 0.01;
      const isAccepted =
        !isSustained &&
        !isActive &&
        effectiveGroup !== null &&
        (acceptedGroupIdSet
          ? acceptedGroupIdSet.has(effectiveGroup)
          : activeGroupIndex !== null && effectiveGroup < activeGroupIndex);
      const isSkipped =
        !isSustained &&
        !isActive &&
        !isAccepted &&
        effectiveGroup !== null &&
        (skippedGroupIdSet
          ? skippedGroupIdSet.has(effectiveGroup)
          : false);

      let status = "pending";
      let baseColor = DEFAULT_NOTE_COLOR;
      if (isPlayback) {
        status = "playback";
        baseColor = PLAYBACK_COLOR;
      } else if (isFlashAccepted) {
        status = "accepted-flash";
        baseColor = ACCEPTED_COLOR;
      } else if (isActive) {
        status = slot.groupIndex !== null ? "active" : "sustained";
        baseColor = slot.groupIndex !== null ? ACTIVE_COLOR : ACCEPTED_COLOR;
      } else if (isSustained) {
        status = "sustained";
        baseColor = SUSTAINED_COLOR;
      } else if (isAccepted) {
        status = "accepted";
        baseColor = COMPLETED_COLOR;
      } else if (isSkipped) {
        status = "skipped";
        baseColor = SKIPPED_COLOR;
      }

      svgEl.setAttribute("data-status", status);
      paintSvgElement(svgEl, baseColor);

      if (!isPlayback && isActive && slot.groupIndex !== null) {
        const heads = svgEl.querySelectorAll(".vf-notehead");
        sortedMidis.forEach((m, idx) => {
          const head = heads[idx];
          if (!head) return;
          if (wrongSet.has(m.midi)) {
            paintSvgElement(head, WRONG_COLOR);
          } else if (acceptedSet.has(m.midi)) {
            paintSvgElement(head, ACCEPTED_COLOR);
          }
        });
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    renderEpoch,
    activeGroupIndex,
    activeBeat,
    playbackGroupIndex,
    acceptedGroupIdsKey,
    skippedGroupIdsKey,
    lastAcceptedGroupIndex,
    acceptedKey,
    wrongKey,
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
