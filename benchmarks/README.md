# Piano Lab Acoustic Benchmark Workflow

This directory stores local labeled WAV recordings used by `npm run benchmark` (`scripts/benchmark-acoustic.mjs`).

**Important:** No labeled real-piano recordings are checked into the repository by default. The benchmark keeps **synthetic**, **TimGM6mb SoundFont**, and **real-recording** results strictly separate and never fabricates physical hardware measurements.

## 1. Record a local WAV sample on macOS

Use QuickTime Player, Voice Memos (exported/converted), or Audacity to record isolated notes, repeated notes, scales, or quiet/loud passages from your acoustic piano into `benchmarks/recordings/`.

If you recorded `.m4a` or `.aiff` on macOS, convert it to 16-bit PCM WAV with the built-in `afconvert` tool:

```sh
afconvert -f WAVE -d LEI16 my-piano-take.m4a benchmarks/recordings/my-piano-take.wav
```

## 2. Create a matching `.labels.json` file

Generate a starter label file alongside your WAV:

```sh
node scripts/create-label-template.mjs benchmarks/recordings/my-piano-take.wav 440
```

Edit `benchmarks/recordings/my-piano-take.labels.json` with the MIDI note numbers (`60` = C4/Do4, `69` = A4/La4) and onset/offset timestamps in milliseconds (easily read from Audacity's time ruler). See [`sample.labels.example.json`](sample.labels.example.json) for the schema.

## 3. Run the reproducible benchmarks

Monophonic benchmark (results written to `docs/ACOUSTIC-BENCHMARK.json`):

```sh
npm run benchmark
```

Polyphonic chord/interval benchmark (place labeled polyphonic WAV + `.labels.json` pairs under `benchmarks/recordings/polyphonic/`, optionally adding a `"chords": [{ "midis": [60, 64, 67], "onsetMs": 400, "offsetMs": 1200, "label": "C maj" }]` array; results written to `docs/POLYPHONIC-BENCHMARK.json`):

```sh
npm run benchmark:polyphony
```

## 4. Evaluate private real-piano recordings locally (Diagnostics + Song Practice)

Place private `.wav` recordings (gitignored; never committed or published) under `benchmarks/recordings/` or pass any local directory/file path to evaluate both multi-engine replay and the song practice controller (`ode` or `rep-11`):

```sh
npm run evaluate:local -- benchmarks/recordings --piece ode --hand all --out benchmarks/local-results/report.json
```
