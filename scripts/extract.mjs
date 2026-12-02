import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { createHash } from "node:crypto";
const html = readFileSync("Piano-Lab-3.html", "utf8");
export function originalCatalogue() {
  const data = html.slice(
    html.indexOf("function seq("),
    html.indexOf("let libraryMode="),
  );
  const chords = html.slice(
    html.indexOf("const roots="),
    html.indexOf("function chordOptions("),
  );
  return JSON.parse(
    JSON.stringify(
      runInNewContext(
        data + "\n" + chords + "\n({lessons,pieces,chordLessons,roots,types})",
      ),
    ),
  );
}
if (process.argv[1]?.endsWith("extract.mjs")) {
  mkdirSync("src/curriculum", { recursive: true });
  mkdirSync("public/audio", { recursive: true });
  writeFileSync(
    "src/curriculum/catalogue.json",
    JSON.stringify(originalCatalogue(), null, 2) + "\n",
  );
  const samples = JSON.parse(
    html.slice(
      html.indexOf("const pianoData=") + 16,
      html.indexOf(", pianoCache="),
    ),
  );
  for (const [n, b64] of Object.entries(samples))
    writeFileSync(`public/audio/${n}.mp3`, Buffer.from(b64, "base64"));
  writeFileSync(
    "public/audio/LICENSE.txt",
    html
      .slice(html.indexOf("TimGM6mb-derived audio samples:"))
      .replace(/-->\s*$/, ""),
  );
  writeFileSync(
    "docs/PROTOTYPE.sha256",
    createHash("sha256").update(html).digest("hex") + "  Piano-Lab-3.html\n",
  );
  console.log(
    `Extracted ${Object.keys(samples).length} samples and complete curriculum.`,
  );
}
