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
