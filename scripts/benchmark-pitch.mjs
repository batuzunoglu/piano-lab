import { pitch } from "../src/input/pitch.ts";
const rows = [];
for (const f of [110, 220, 440, 880]) {
  const samples = Float32Array.from(
    { length: 8192 },
    (_, i) => 0.2 * Math.sin((2 * Math.PI * f * i) / 48000),
  );
  const t = performance.now();
  let result;
  for (let i = 0; i < 25; i++) result = pitch(samples, 48000);
  rows.push({
    inputHz: f,
    estimatedHz: Number(result.f.toFixed(3)),
    errorCents: Number((1200 * Math.log2(result.f / f)).toFixed(3)),
    meanComputeMs: Number(((performance.now() - t) / 25).toFixed(3)),
  });
}
console.log(
  JSON.stringify(
    {
      kind: "Synthetic sine waves only; NOT acoustic accuracy or end-to-end latency",
      sampleRate: 48000,
      windowSamples: 8192,
      windowMs: 8192 / 48,
      iterations: 25,
      rows,
    },
    null,
    2,
  ),
);
