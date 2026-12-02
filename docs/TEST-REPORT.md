# Test report

## Acoustic Piano Recognition milestone — 2026-12-02

Final verification: 2026-12-02. Production build: **PASS**. Vitest: **44/44 passed** across 5 files. Playwright: **26/26 passed** (13 desktop Chrome, 13 iPhone-sized Chromium). Acoustic benchmark: **PASS** (`npm run benchmark`).
No experimental polyphonic detector is enabled by default. **Physical acoustic piano + Mac microphone hardware remains untested.**

### Summary of changes verified

- **Calibration & persistence (`src/input/calibration.ts`):** Input device selection, robust median/p75 ambient noise measurement, adaptive threshold calculation, clipping and input quality classification (`silent`, `too-quiet`, `good`, `clipping`, `noisy`, `blocked`), A4 tuning reference clamping (`415–466 Hz`), and strict versioned local storage at `pianolab:mic-calibration:v1`.
- **Single-note DSP (`src/input/pitch.ts`):** Full-rate FFT-accelerated `yin-harmonic` (default) and `mpm` detectors alongside `yin-legacy` for side-by-side comparison. Spectral isolated-peak harmonic disambiguation resolves weak-fundamental bass octave-up errors while guarding against short-lag (C8) and leakage-induced octave-down errors.
- **Onset/release & interference (`src/input/microphone.ts`, `src/audio/index.ts`):** 4096-sample analysis window (~85.3 ms at 48 kHz) at 30 ms hop, decay-valley tracking for repeated notes over sustain tails, adaptive release thresholds, 600 ms clipping hold, and separate playback vs metronome blocking (`getBlockReason()`) that resets gate/spectrum state on unblock.
- **Polyphonic research & interface (`src/input/polyphony.ts`, `docs/POLYPHONIC-RESEARCH.md`):** Modular `PitchDetector` interface with `MonophonicPitchDetector` as default and an unvalidated `ExperimentalPolyphonicDetector` scaffold strictly marked `experimental: true` and `verified: false`.
- **UX & localization (`src/ui/MicCalibrationPanel.tsx`, `src/ui/useInstruments.tsx`, `src/ui/Practice.tsx`, `src/i18n/ui.en.json`):** Collapsible calibration panel, setup guide, live quality/clipping badge, confidence & cents deviation telemetry, and clear uncertainty prompts in Turkish and English.

### Reproducible Acoustic Benchmark (`npm run benchmark` -> `docs/ACOUSTIC-BENCHMARK.json`)

Evaluated across two offline suites kept strictly separate, plus a local WAV recording directory (`benchmarks/recordings/`, currently **0** real-piano WAV recordings):

#### 1. Synthetic benchmark suite (5 recordings, 26 expected notes)

| Algorithm | Detected | Accuracy | Precision | Recall | Octave Err | Missed | Dupes | Compute p50/p95 (ms) | Feedback p50/p95 (ms) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `yin-legacy` | 25 | 96.0% | 96.0% | 92.3% | 0.0% | 1 | 0 | 0.675 / 0.723 | 145.667 / 179.917 |
| `mpm` | 19 | 100.0% | 100.0% | 73.1% | 0.0% | 7 | 0 | 0.524 / 0.608 | 85.333 / 109.333 |
| `yin-harmonic` (default) | 25 | 100.0% | 100.0% | 96.2% | 0.0% | 1 | 0 | 0.840 / 1.015 | 85.333 / 115.333 |

#### 2. TimGM6mb SoundFont suite (4 recordings, 24 expected notes — studio-rendered samples, NOT live microphone audio)

| Algorithm | Detected | Accuracy | Precision | Recall | Octave Err | Missed | Dupes | Compute p50/p95 (ms) | Feedback p50/p95 (ms) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `yin-legacy` | 24 | 66.7% | 66.7% | 66.7% | 8.3% | 4 | 3 | 5.561 / 6.026 | 236.179 / 357.506 |
| `mpm` | 26 | 61.5% | 61.5% | 66.7% | 7.7% | 2 | 3 | 0.506 / 0.552 | 127.120 / 159.887 |
| `yin-harmonic` (default) | 29 | 69.0% | 69.0% | 83.3% | 6.9% | 0 | 3 | 0.524 / 0.930 | 129.739 / 197.671 |

#### 3. Real acoustic piano WAV recordings

- **0 recordings evaluated.** No physical piano WAV recordings were supplied or committed. Never extrapolate synthetic or SoundFont metrics to live room acoustics or real microphone hardware.

### Limitations, assumptions, and unresolved issues

- **Overlapping sustain tails:** In `sf-overlapping-tails` (where notes overlap for ~700 ms at 600 ms spacing), all monophonic estimators produce wrong-pitch/duplicate detections during multi-note overlap because simultaneous notes violate monophony.
- **Very quiet bass below threshold:** Notes whose RMS falls below `thresholdRms` (default `0.007`) are intentionally gated as silence/ambient noise; quiet rooms should run ambient noise calibration to lower the threshold when appropriate.
- **Latency definition:** Reported feedback latency in `ACOUSTIC-BENCHMARK.json` measures analysis window + hop + gate stabilization from labeled note onset; browser/OS audio driver input buffer latency (~10–40 ms) adds on top in live hardware use.
- **Real-device verification:** Fresh macOS microphone permissions, real Mac mic + upright/grand piano accuracy, headphone vs speaker bleed, Web MIDI hardware, and iPhone Safari HTTPS behavior remain untested (see [MANUAL-TESTS.md](MANUAL-TESTS.md)).

---

# Milestone 1 test report

Final verification: 2026-12-02. No experimental polyphonic recognition was implemented.

## English support and public repository — 2026-12-02

Production build: **PASS**. Vitest: **30/30 passed**. Playwright: **24/24 passed** (12 desktop Chrome, 12 iPhone-sized Chromium). Both languages are covered; Turkish remains the default. No new runtime dependencies were added.

English tests verify navigation, curriculum and chord text, letter note names, lesson completion, translated history, persisted language after reload, switching languages mid-exercise without resetting progress, song search, hand controls, backup errors and mobile overflow. Unit tests cover complete curriculum dictionary coverage, interpolation, whitespace preservation, missing/invalid/blocked locale storage, note-name switching, immutable source content and preserved user-imported titles. The initial English browser test failed because the language control did not yet exist; the final suite passes. A whitespace lookup edge case was caught and fixed; a backup-error assertion was corrected to match the actual translated sentence.

English dashboard and practice screenshots were captured on desktop and mobile and visually inspected; no page errors were observed. A separate static review found no actionable localization issues. The original HTML/catalogue and all sample-preservation tests still pass. Hardware MIDI, acoustic piano and actual iPhone Safari remain untested.

GitHub Actions runs the same build, unit and browser commands with Node 24 on Linux. Local results above do not substitute for the remote workflow result. No application hosting deployment is configured.

## Practice-roll follow-up — 2026-12-02

Production build: PASS. Vitest: **26/26 passed**. Playwright: **20/20 passed**, comprising 10 desktop and 10 iPhone-sized Chromium tests. Commands are unchanged below.

Added shared key/note geometry, a keyboard range fixed for the entire exercise, duration-based descending notes, an audio-clock-driven listening timeline with a two-beat lead-in, and finger badges on notes and target keys. Wait mode pauses at the playing line. Reduced-motion playback advances in steps. Unknown fingering remains unspecified.

New checks cover white/black key centers, full-exercise range, sequential timing, cursor clamping, note/key alignment, downward motion, stationary keyboard geometry, waiting at the line, playback movement, finger visibility and accessible descriptions, and reduced motion. Desktop and mobile instrument screenshots were visually inspected. An initial browser assertion used viewport coordinates affected by Playwright scrolling; it was corrected to measure movement relative to the roll, then the complete suite passed. Review found missing accessible finger descriptions and continuous motion under reduced-motion preferences; both were fixed and tested.

Mobile coverage remains Chromium emulation, not actual iPhone Safari. Real piano and hardware MIDI checks remain untested. The original HTML remains unchanged; migration regression checks pass.

## Original milestone results

| Check | Result |
| --- | --- |
| TypeScript strict check + Vite production build | PASS |
| Vitest unit/integration suite | 22 / 22 passed |
| Playwright desktop Chrome | 8 / 8 passed |
| Playwright iPhone 13-sized Chrome viewport | 8 / 8 passed |
| Original HTML and catalogue preservation | PASS; SHA-256 and deep-equality checks |
| Sample preservation | PASS; all 30 samples byte-identical |
| Explorer combinations | PASS; all 720 valid combinations |
| Dependency audit after patched tooling install | 0 known vulnerabilities (2026-12-01 install audit) |
| Desktop/mobile dashboard visual inspection | PASS; screenshots retained |
| Real acoustic piano / hardware MIDI / actual iPhone Safari | NOT TESTED |

The build generated approximately 300 kB of JS (90 kB gzip), 20 kB CSS (5 kB gzip), plus local audio assets. No runtime backend, CDN, external font or paid API dependency was added.

## Commands

```sh
npm run build
npm test
PIANO_BROWSER_PATH='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' npm run test:e2e
node scripts/benchmark-pitch.mjs
```

Node 24.22.3, TypeScript 5.9.3, Vite 8.4.0, Vitest 5.1.2. Browser tests use installed Chrome through Playwright; the mobile project is Chromium device emulation, **not Safari/iOS verification**.

## What the tests establish

- Exact migration of all 12 lessons, 17 songs, 8 chord lessons plus explorer, including descriptions, guides, tips, fingers, durations, onsets and chord steps; original HTML hash unchanged.
- Pitch naming/frequency, enharmonic chord spelling, inversions and all 720 root/quality/inversion/hand combinations.
- Sequential acceptance, wrong/repeated notes, skip/revisit completion safety, exact simultaneous MIDI sets and MIDI note-off/velocity-zero handling.
- MIDI running status, note durations, simultaneous events, malformed/truncated event rejection.
- Versioned backup roundtrip, unsupported version and invalid values, strict enums, unsafe optional-text rejection, legacy completion and best-score migration, inaccessible/corrupt storage.
- Local audio-clock scheduling and stopping both active and still-loading playback.
- Synthetic pitch estimation, release/repeated-note gate, denied microphone permission, late permission resolution after stopping.
- End-to-end lesson completion and reload, export/restore, song search/hand selection, reference playback/metronome, chord quiz/course completion, separate self-check evidence, persistent MIDI import, invalid backup feedback, keyboard input and microphone denial.
- MIDI regression: an extra physically held note remains tracked after retry and cannot falsely verify the target chord; MIDI detected-note display updates.
- Lesson/chord search retains original lesson identity; mobile document has no unintended horizontal overflow. The piano keyboard intentionally scrolls horizontally.
- Tested lesson flow makes no remote runtime requests.

## Independent review

A separate reviewer found three correctness issues: optional backup fields could crash React, retry could forget physically held MIDI notes, and detected-note feedback did not update for MIDI. These were fixed and covered by validation and browser regression tests. No outstanding important reviewer findings remain.

## Environment and earlier failures

The Desktop directory intermittently offloaded generated files (`compressed,dataless`), causing blocked reads, TypeScript/Vite delays and early browser-test timeouts. Dependencies were reinstalled in `/private/tmp/piano-lab-deps`; source was copied to `/private/tmp/piano-lab-run` for final verification. The source/config/test copy was compared byte-for-byte with the authoritative project. The temporary copy is a testing workaround, not the source of record. The final production files and screenshots are copied back into the project.

Earlier checks exposed a JSX file with a `.ts` extension and an over-broad test mock cast; both were corrected. An early verification run started before the local copy finished synchronizing, producing transient missing-export/empty-JSON errors; it is not counted as final evidence. Final checks ran after synchronization. The first browser rerun was prevented by an approval-review usage limit; it was successfully rerun after continuation. No public deployment occurred.

## Pitch measurements and limits

`SYNTHETIC-PITCH.json` records four clean sine waves at 110, 220, 440 and 880 Hz, 48 kHz sample rate, 8,192 samples, 25 iterations each. Estimated frequency error was 0.071–2.037 cents; mean estimator compute time was 0.676–1.037 ms on this machine. The analysis window alone spans 170.7 ms, with polling/stability gates and device latency in addition. **Compute time is not input-to-feedback latency.**

These are synthetic regression measurements, not acoustic-piano accuracy. There are no labeled real-piano recordings or measured end-to-end microphone latency results. Failure risks include harmonics/octave errors, room noise, quiet attacks, low registers, sustain tails, repeated notes and overlapping notes. Simultaneous acoustic recognition is not supported. Follow `MANUAL-TESTS.md` and the separate benchmark plan before making reliability claims.
