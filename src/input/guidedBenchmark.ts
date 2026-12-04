export type GuidedScenarioId =
  | "sustained-single"
  | "repeated-notes"
  | "scales-asc-desc"
  | "dynamics-p-mf-f"
  | "simultaneous-chords"
  | "background-silence"
  | "sustain-pedal";

export interface BenchmarkStepPrompt {
  id: string;
  label: string;
  instruction: string;
  midis: number[];
  durationMs: number;
  kind: "single" | "chord" | "silence";
  dynamicHint?: "p" | "mf" | "f";
  pedalHint?: "down" | "up";
}

export interface GuidedBenchmarkScenario {
  id: GuidedScenarioId;
  title: string;
  description: string;
  leadInMs: number;
  steps: BenchmarkStepPrompt[];
}

export interface BenchmarkExpectedEvent {
  stepIndex: number;
  label: string;
  kind: "single" | "chord" | "silence";
  midis: number[];
  onsetMs: number;
  offsetMs: number;
}

export const GUIDED_BENCHMARK_SCENARIOS: readonly GuidedBenchmarkScenario[] = [
  {
    id: "sustained-single",
    title: "Uzayan tek notalar",
    description:
      "Tek tuşları basılı tutup bırakın; uzayan sesin sahte tekrar tetiklememesini test eder.",
    leadInMs: 1000,
    steps: [
      {
        id: "sus-c4",
        label: "Do4 (uzat ~2.5 sn)",
        instruction: "Do4 tuşuna bir kez bas ve ~2.5 saniye basılı tut.",
        midis: [60],
        durationMs: 2500,
        kind: "single",
      },
      {
        id: "sus-rest-1",
        label: "Sustur",
        instruction: "Tuşu bırak ve sesi tamamen sustur.",
        midis: [],
        durationMs: 700,
        kind: "silence",
      },
      {
        id: "sus-c3",
        label: "Do3 (bas · ~2.5 sn)",
        instruction: "Do3 tuşuna bas ve bas kaydını ~2.5 saniye tut.",
        midis: [48],
        durationMs: 2500,
        kind: "single",
      },
      {
        id: "sus-rest-2",
        label: "Sustur",
        instruction: "Tuşu bırak ve kısa bir boşluk ver.",
        midis: [],
        durationMs: 700,
        kind: "silence",
      },
      {
        id: "sus-c5",
        label: "Do5 (tiz · ~2.5 sn)",
        instruction: "Do5 tuşuna bas ve ~2.5 saniye tut.",
        midis: [72],
        durationMs: 2500,
        kind: "single",
      },
    ],
  },
  {
    id: "repeated-notes",
    title: "Tekrarlanan aynı notalar",
    description:
      "Aynı tuşa ayrı vuruşlarla basıldığında kaçırılan veya birleşen vuruşları ölçer.",
    leadInMs: 1000,
    steps: [
      {
        id: "rep-c4-1",
        label: "Do4 · 1. vuruş",
        instruction: "Do4 tuşuna net bir kez bas ve bırak.",
        midis: [60],
        durationMs: 750,
        kind: "single",
      },
      {
        id: "rep-c4-2",
        label: "Do4 · 2. vuruş",
        instruction: "Do4 tuşuna 2. kez bas.",
        midis: [60],
        durationMs: 750,
        kind: "single",
      },
      {
        id: "rep-c4-3",
        label: "Do4 · 3. vuruş",
        instruction: "Do4 tuşuna 3. kez bas.",
        midis: [60],
        durationMs: 750,
        kind: "single",
      },
      {
        id: "rep-c4-4",
        label: "Do4 · 4. vuruş",
        instruction: "Do4 tuşuna 4. kez bas.",
        midis: [60],
        durationMs: 750,
        kind: "single",
      },
      {
        id: "rep-gap",
        label: "Kısa nefes",
        instruction: "Tüm tuşları bırak.",
        midis: [],
        durationMs: 650,
        kind: "silence",
      },
      {
        id: "rep-g4-1",
        label: "Sol4 · 1. vuruş",
        instruction: "Sol4 tuşuna 1. kez bas.",
        midis: [67],
        durationMs: 750,
        kind: "single",
      },
      {
        id: "rep-g4-2",
        label: "Sol4 · 2. vuruş",
        instruction: "Sol4 tuşuna 2. kez bas.",
        midis: [67],
        durationMs: 750,
        kind: "single",
      },
      {
        id: "rep-g4-3",
        label: "Sol4 · 3. vuruş",
        instruction: "Sol4 tuşuna 3. kez bas.",
        midis: [67],
        durationMs: 750,
        kind: "single",
      },
      {
        id: "rep-g4-4",
        label: "Sol4 · 4. vuruş",
        instruction: "Sol4 tuşuna 4. kez bas.",
        midis: [67],
        durationMs: 750,
        kind: "single",
      },
    ],
  },
  {
    id: "scales-asc-desc",
    title: "Çıkıcı ve inici gam (Do majör)",
    description:
      "Komşu notalarda geçiş gecikmesini, oktav hatasını ve bağlı çalım takibini ölçer.",
    leadInMs: 1000,
    steps: [60, 62, 64, 65, 67, 69, 71, 72, 71, 69, 67, 65, 64, 62, 60].map(
      (midi, idx) => ({
        id: `scale-${idx}-${midi}`,
        label: `Gam adım ${idx + 1}`,
        instruction: "Adım adım legato akışla bas.",
        midis: [midi],
        durationMs: 650,
        kind: "single" as const,
      }),
    ),
  },
  {
    id: "dynamics-p-mf-f",
    title: "Farklı gürlükler (p / mf / f)",
    description:
      "Çok hafif (p), orta (mf) ve güçlü (f) tuş vuruşlarında RMS eşiğinin hassasiyetini test eder.",
    leadInMs: 1000,
    steps: [
      {
        id: "dyn-p-c4",
        label: "Do4 · piano (p)",
        instruction: "Do4 tuşuna çok hafif (piano) bas.",
        midis: [60],
        durationMs: 950,
        kind: "single",
        dynamicHint: "p",
      },
      {
        id: "dyn-mf-c4",
        label: "Do4 · mezzo-forte (mf)",
        instruction: "Do4 tuşuna orta güçte (mf) bas.",
        midis: [60],
        durationMs: 950,
        kind: "single",
        dynamicHint: "mf",
      },
      {
        id: "dyn-f-c4",
        label: "Do4 · forte (f)",
        instruction: "Do4 tuşuna güçlü (forte) bas.",
        midis: [60],
        durationMs: 950,
        kind: "single",
        dynamicHint: "f",
      },
      {
        id: "dyn-gap",
        label: "Sustur",
        instruction: "Tuşları bırak.",
        midis: [],
        durationMs: 600,
        kind: "silence",
      },
      {
        id: "dyn-p-g4",
        label: "Sol4 · piano (p)",
        instruction: "Sol4 tuşuna çok hafif (piano) bas.",
        midis: [67],
        durationMs: 950,
        kind: "single",
        dynamicHint: "p",
      },
      {
        id: "dyn-mf-g4",
        label: "Sol4 · mezzo-forte (mf)",
        instruction: "Sol4 tuşuna orta güçte (mf) bas.",
        midis: [67],
        durationMs: 950,
        kind: "single",
        dynamicHint: "mf",
      },
      {
        id: "dyn-f-g4",
        label: "Sol4 · forte (f)",
        instruction: "Sol4 tuşuna güçlü (forte) bas.",
        midis: [67],
        durationMs: 950,
        kind: "single",
        dynamicHint: "f",
      },
    ],
  },
  {
    id: "simultaneous-chords",
    title: "Eşzamanlı akorlar ve iki el",
    description:
      "C, F, G, Am üçlülerini ve bas + üçlü dört sesli eşzamanlı akor doğruluğunu ölçer.",
    leadInMs: 1000,
    steps: [
      {
        id: "chord-c",
        label: "Do Majör (Do4+Mi4+Sol4)",
        instruction: "Do4, Mi4 ve Sol4 tuşlarına aynı anda bas.",
        midis: [60, 64, 67],
        durationMs: 1600,
        kind: "chord",
      },
      {
        id: "chord-f",
        label: "Fa Majör (Fa4+La4+Do5)",
        instruction: "Fa4, La4 ve Do5 tuşlarına aynı anda bas.",
        midis: [65, 69, 72],
        durationMs: 1600,
        kind: "chord",
      },
      {
        id: "chord-g",
        label: "Sol Majör (Sol4+Si4+Re5)",
        instruction: "Sol4, Si4 ve Re5 tuşlarına aynı anda bas.",
        midis: [67, 71, 74],
        durationMs: 1600,
        kind: "chord",
      },
      {
        id: "chord-am",
        label: "La Minör (La3+Do4+Mi4)",
        instruction: "La3, Do4 ve Mi4 tuşlarına aynı anda bas.",
        midis: [57, 60, 64],
        durationMs: 1600,
        kind: "chord",
      },
      {
        id: "chord-2h",
        label: "İki el C (Do3+Do4+Mi4+Sol4)",
        instruction: "Sol el Do3 ve sağ el Do4+Mi4+Sol4 ile birlikte bas.",
        midis: [48, 60, 64, 67],
        durationMs: 1800,
        kind: "chord",
      },
    ],
  },
  {
    id: "background-silence",
    title: "Arka plan sessizliği (yanlış pozitif)",
    description:
      "Hiçbir tuşa basmadan 5 saniye oda gürültüsünü kaydeder; sahte tetiklemeleri ölçer.",
    leadInMs: 600,
    steps: [
      {
        id: "silence-5s",
        label: "5 sn sessizlik",
        instruction: "Ellerini piyanodan çek ve 5 saniye sessiz kal.",
        midis: [],
        durationMs: 5000,
        kind: "silence",
      },
    ],
  },
  {
    id: "sustain-pedal",
    title: "Sustain pedalı kullanımı",
    description:
      "Pedal basılıyken uzayan armoni altında yeni saldırıların ayrışmasını test eder.",
    leadInMs: 1000,
    steps: [
      {
        id: "ped-c4",
        label: "Pedal basılı · Do4",
        instruction: "Sağ pedalı basılı tut ve Do4 çal.",
        midis: [60],
        durationMs: 850,
        kind: "single",
        pedalHint: "down",
      },
      {
        id: "ped-e4",
        label: "Pedal basılı · Mi4",
        instruction: "Pedalı bırakmadan Mi4 çal.",
        midis: [64],
        durationMs: 850,
        kind: "single",
        pedalHint: "down",
      },
      {
        id: "ped-g4",
        label: "Pedal basılı · Sol4",
        instruction: "Pedalı bırakmadan Sol4 çal.",
        midis: [67],
        durationMs: 1000,
        kind: "single",
        pedalHint: "down",
      },
      {
        id: "ped-clear",
        label: "Pedalı bırak",
        instruction: "Sustain pedalını kaldırıp tınıyı temizle.",
        midis: [],
        durationMs: 800,
        kind: "silence",
        pedalHint: "up",
      },
      {
        id: "ped-next",
        label: "Pedalsız Fa4+La4",
        instruction: "Pedalsız olarak Fa4 ve La4 birlikte bas.",
        midis: [65, 69],
        durationMs: 1400,
        kind: "chord",
        pedalHint: "up",
      },
    ],
  },
];

export function getGuidedScenario(
  id: GuidedScenarioId,
): GuidedBenchmarkScenario {
  return (
    GUIDED_BENCHMARK_SCENARIOS.find((s) => s.id === id) ??
    GUIDED_BENCHMARK_SCENARIOS[0]
  );
}

export function buildExpectedEventsForScenario(
  scenario: GuidedBenchmarkScenario,
  customOffsetsMs?: { onsetMs: number; offsetMs: number }[],
): BenchmarkExpectedEvent[] {
  let cursor = scenario.leadInMs;
  return scenario.steps.map((step, idx) => {
    const timing = customOffsetsMs?.[idx];
    const onsetMs = timing ? timing.onsetMs : cursor;
    const offsetMs = timing ? timing.offsetMs : cursor + step.durationMs;
    cursor = offsetMs;
    return {
      stepIndex: idx,
      label: step.label,
      kind: step.kind,
      midis: [...step.midis],
      onsetMs,
      offsetMs,
    };
  });
}
