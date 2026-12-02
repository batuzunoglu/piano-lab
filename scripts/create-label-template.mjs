import { writeFileSync, existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";

const args = process.argv.slice(2);
if (args.length === 0) {
  console.error(
    "Usage: node scripts/create-label-template.mjs <path-to-recording.wav> [a4Hz]",
  );
  process.exit(1);
}

const wavPath = args[0];
const a4Hz = Number(args[1] ?? 440);
const stem = basename(wavPath, wavPath.slice(wavPath.lastIndexOf(".")));
const outPath = join(dirname(wavPath), `${stem}.labels.json`);

if (existsSync(outPath)) {
  console.error(`Refusing to overwrite existing label file: ${outPath}`);
  process.exit(1);
}

const template = {
  description: `Local acoustic piano recording (${stem})`,
  a4Hz: Number.isFinite(a4Hz) ? a4Hz : 440,
  notes: [
    { midi: 60, onsetMs: 500, offsetMs: 1200, tag: "C4 medium" },
    { midi: 62, onsetMs: 1500, offsetMs: 2200, tag: "D4 medium" },
  ],
};

writeFileSync(outPath, JSON.stringify(template, null, 2) + "\n");
console.log(`Created label template: ${outPath}`);
