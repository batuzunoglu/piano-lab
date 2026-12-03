import { qualities, roots } from "../curriculum";
import { chord, label } from "../theory";
import type { Hand, NoteEvent, Quality } from "../types";

export interface ChordConstructionFormula {
  quality: Quality;
  intervals: number[];
  semitoneSteps: string;
  degreePattern: string;
  character: string;
}

export const CHORD_FORMULAS: Record<Quality, ChordConstructionFormula> = {
  maj: {
    quality: "maj",
    intervals: [0, 4, 7],
    semitoneSteps: "4 + 3 yarım ses",
    degreePattern: "1 · 3 · 5",
    character: "Parlak, dengeli ve kararlı tını",
  },
  min: {
    quality: "min",
    intervals: [0, 3, 7],
    semitoneSteps: "3 + 4 yarım ses",
    degreePattern: "1 · ♭3 · 5",
    character: "İçe dönük ve lirik tını",
  },
  dim: {
    quality: "dim",
    intervals: [0, 3, 6],
    semitoneSteps: "3 + 3 yarım ses",
    degreePattern: "1 · ♭3 · ♭5",
    character: "Gerilimli ve çözülmek isteyen tını",
  },
  aug: {
    quality: "aug",
    intervals: [0, 4, 8],
    semitoneSteps: "4 + 4 yarım ses",
    degreePattern: "1 · 3 · ♯5",
    character: "Yükselen, asılı kalan renk",
  },
  sus2: {
    quality: "sus2",
    intervals: [0, 2, 7],
    semitoneSteps: "2 + 5 yarım ses",
    degreePattern: "1 · 2 · 5",
    character: "Açık, modern ve havadar tını",
  },
  sus4: {
    quality: "sus4",
    intervals: [0, 5, 7],
    semitoneSteps: "5 + 2 yarım ses",
    degreePattern: "1 · 4 · 5",
    character: "Üçlüye çözülmeyi bekleyen tını",
  },
  dom7: {
    quality: "dom7",
    intervals: [0, 4, 7, 10],
    semitoneSteps: "4 + 3 + 3 yarım ses",
    degreePattern: "1 · 3 · 5 · ♭7",
    character: "Güçlü dominant gerilim; I akoruna çeker",
  },
  maj7: {
    quality: "maj7",
    intervals: [0, 4, 7, 11],
    semitoneSteps: "4 + 3 + 4 yarım ses",
    degreePattern: "1 · 3 · 5 · 7",
    character: "Sıcak, geniş ve caz rengi",
  },
  min7: {
    quality: "min7",
    intervals: [0, 3, 7, 10],
    semitoneSteps: "3 + 4 + 3 yarım ses",
    degreePattern: "1 · ♭3 · 5 · ♭7",
    character: "Yumuşak minör derinlik",
  },
};

export interface DiatonicChordDegree {
  roman: string;
  degreeIndex: number; // 0..6
  semitoneOffset: number;
  quality: Quality;
  harmonicFunction: "T" | "S" | "D";
  functionLabel: string;
}

export const MAJOR_DIATONIC_CHORDS: readonly DiatonicChordDegree[] = [
  { roman: "I", degreeIndex: 0, semitoneOffset: 0, quality: "maj", harmonicFunction: "T", functionLabel: "Tonik (ev)" },
  { roman: "ii", degreeIndex: 1, semitoneOffset: 2, quality: "min", harmonicFunction: "S", functionLabel: "Subdominant (hareket)" },
  { roman: "iii", degreeIndex: 2, semitoneOffset: 4, quality: "min", harmonicFunction: "T", functionLabel: "Tonik rengi" },
  { roman: "IV", degreeIndex: 3, semitoneOffset: 5, quality: "maj", harmonicFunction: "S", functionLabel: "Subdominant (açılım)" },
  { roman: "V", degreeIndex: 4, semitoneOffset: 7, quality: "maj", harmonicFunction: "D", functionLabel: "Dominant (gerilim)" },
  { roman: "vi", degreeIndex: 5, semitoneOffset: 9, quality: "min", harmonicFunction: "T", functionLabel: "İlgili minör tonik" },
  { roman: "vii°", degreeIndex: 6, semitoneOffset: 11, quality: "dim", harmonicFunction: "D", functionLabel: "Yeden eksik akor" },
] as const;

export interface ChordProgressionTemplate {
  id: string;
  title: string;
  romans: string[];
  steps: Array<{ semitoneOffset: number; quality: Quality; inversion: 0 | 1 | 2 }>;
  desc: string;
}

export const COMMON_PROGRESSIONS: readonly ChordProgressionTemplate[] = [
  {
    id: "prog-I-IV-V-I",
    title: "I – IV – V – I (Klasik kadans)",
    romans: ["I", "IV", "V", "I"],
    steps: [
      { semitoneOffset: 0, quality: "maj", inversion: 0 },
      { semitoneOffset: 5, quality: "maj", inversion: 2 }, // smooth voice leading in C: C-E-G -> C-F-A
      { semitoneOffset: 7, quality: "maj", inversion: 1 }, // B-D-G
      { semitoneOffset: 0, quality: "maj", inversion: 0 }, // C-E-G
    ],
    desc: "Tonik–Subdominant–Dominant–Tonik dengesini en yakın ses bağlantısıyla verir.",
  },
  {
    id: "prog-I-V-vi-IV",
    title: "I – V – vi – IV (Pop ve şarkı eşliği)",
    romans: ["I", "V", "vi", "IV"],
    steps: [
      { semitoneOffset: 0, quality: "maj", inversion: 0 },
      { semitoneOffset: 7, quality: "maj", inversion: 1 },
      { semitoneOffset: 9, quality: "min", inversion: 0 },
      { semitoneOffset: 5, quality: "maj", inversion: 2 },
    ],
    desc: "Modern şarkıların büyük bölümünde duyulan döngüsel armoni.",
  },
  {
    id: "prog-ii-V7-I",
    title: "ii – V7 – I (Yumuşak geçiş kadansı)",
    romans: ["ii", "V7", "I"],
    steps: [
      { semitoneOffset: 2, quality: "min", inversion: 1 },
      { semitoneOffset: 7, quality: "dom7", inversion: 0 },
      { semitoneOffset: 0, quality: "maj", inversion: 0 },
    ],
    desc: "ii akorundan yediye ve eve pürüzsüz çözülüm.",
  },
] as const;

export function buildChordVoicing(
  rootPc: number,
  quality: Quality,
  inversion: 0 | 1 | 2 = 0,
  octave = 4,
): {
  midis: number[];
  names: string[];
  bassPc: number;
  symbol: string;
} {
  const built = chord(rootPc, quality, inversion, octave <= 3 ? "L" : "R");
  const midis = built.notes.map((n) => n.n);
  const names = midis.map((m) => label(m));
  const bassPc = ((midis[0] % 12) + 12) % 12;
  const baseSymbol = roots[((rootPc % 12) + 12) % 12] + qualities[quality].suffix;
  const symbol =
    bassPc === ((rootPc % 12) + 12) % 12
      ? baseSymbol
      : `${baseSymbol}/${roots[bassPc]}`;
  return { midis, names, bassPc, symbol };
}

export interface ChordCheckResult {
  correct: boolean;
  pitchClassesMatch: boolean;
  inversionMatch: boolean;
  expectedMidis: number[];
  selectedPcs: number[];
  missingPcs: number[];
  extraPcs: number[];
  feedback: string;
}

/**
 * Evaluate unguided chord construction from learner-selected MIDI pitches.
 * Never reveals target notes preemptively inside validation; gives constructive pitch-class and inversion feedback.
 */
export function checkConstructedChord(
  selectedMidis: number[],
  expectedRootPc: number,
  expectedQuality: Quality,
  expectedInversion: 0 | 1 | 2 = 0,
  options: { exactInversion?: boolean } = {},
): ChordCheckResult {
  const uniqueSorted = [...new Set(selectedMidis)].sort((a, b) => a - b);
  const expected = buildChordVoicing(
    expectedRootPc,
    expectedQuality,
    expectedInversion,
    4,
  );
  const expectedPcs = qualities[expectedQuality].intervals.map(
    (iv) => (((expectedRootPc + iv) % 12) + 12) % 12,
  );
  const selectedPcs = [
    ...new Set(uniqueSorted.map((m) => ((m % 12) + 12) % 12)),
  ];

  const missingPcs = expectedPcs.filter((pc) => !selectedPcs.includes(pc));
  const extraPcs = selectedPcs.filter((pc) => !expectedPcs.includes(pc));
  const pitchClassesMatch =
    missingPcs.length === 0 && extraPcs.length === 0 && selectedPcs.length > 0;

  const expectedBassPc = expectedPcs[expectedInversion % expectedPcs.length];
  const actualBassPc = uniqueSorted.length > 0 ? ((uniqueSorted[0] % 12) + 12) % 12 : -1;
  const inversionMatch = !options.exactInversion || actualBassPc === expectedBassPc;

  const correct = pitchClassesMatch && inversionMatch;

  let feedback = "Harika! Akor sesleri doğru kuruldu.";
  if (uniqueSorted.length === 0) {
    feedback = "Klavyeden veya enstrümanından akor seslerini seç.";
  } else if (!pitchClassesMatch) {
    if (extraPcs.length > 0 && missingPcs.length > 0) {
      feedback = "Bazı sesler akora ait değil ve eksik aralık var. Formülü tekrar kontrol et.";
    } else if (extraPcs.length > 0) {
      feedback = "Akorun dışında kalan bir ses seçildi. Yalnızca kurulu aralıkları bırak.";
    } else {
      feedback = "Doğru yoldasın, ancak akorun eksik sesi var.";
    }
  } else if (!inversionMatch) {
    feedback = "Ses sınıfları doğru, fakat bas (en alt) ses istenen çevrimle eşleşmiyor.";
  }

  return {
    correct,
    pitchClassesMatch,
    inversionMatch,
    expectedMidis: expected.midis,
    selectedPcs,
    missingPcs,
    extraPcs,
    feedback,
  };
}

/**
 * Suggest a diatonic chord (I, IV, or V) to harmonize a given melody pitch in a major key.
 */
export function harmonizeMelodyMidi(
  melodyMidi: number,
  keyRootPc = 0,
): {
  roman: "I" | "IV" | "V";
  rootPc: number;
  quality: Quality;
  leftHandMidis: number[];
} {
  const pc = ((melodyMidi % 12) + 12) % 12;
  const rel = ((pc - keyRootPc) % 12 + 12) % 12;
  // Priority: I contains {0,4,7}; V contains {7,11,2}; IV contains {5,9,0}
  if (rel === 0 || rel === 4 || rel === 7) {
    const r = keyRootPc % 12;
    return {
      roman: "I",
      rootPc: r,
      quality: "maj",
      leftHandMidis: buildChordVoicing(r, "maj", 0, 3).midis,
    };
  }
  if (rel === 2 || rel === 11) {
    const r = (keyRootPc + 7) % 12;
    return {
      roman: "V",
      rootPc: r,
      quality: "maj",
      leftHandMidis: buildChordVoicing(r, "maj", 1, 3).midis,
    };
  }
  const r = (keyRootPc + 5) % 12;
  return {
    roman: "IV",
    rootPc: r,
    quality: "maj",
    leftHandMidis: buildChordVoicing(r, "maj", 2, 3).midis,
  };
}

/**
 * Convert a chord progression template into simultaneous NoteEvent groups for Practice / StaffNotation.
 */
export function progressionToEvents(
  template: ChordProgressionTemplate,
  keyRootPc = 0,
  hand: Hand = "L",
  beatsPerChord = 2,
): NoteEvent[] {
  const events: NoteEvent[] = [];
  template.steps.forEach((step, idx) => {
    const rootPc = (keyRootPc + step.semitoneOffset) % 12;
    const voicing = buildChordVoicing(
      rootPc,
      step.quality,
      step.inversion,
      hand === "L" ? 3 : 4,
    );
    const fingers = hand === "L" ? [5, 3, 1, 1] : [1, 3, 5, 5];
    voicing.midis.forEach((midi, ni) => {
      events.push({
        n: midi,
        t: idx * beatsPerChord,
        d: beatsPerChord,
        hand,
        f: fingers[ni] ?? 1,
      });
    });
  });
  return events;
}
