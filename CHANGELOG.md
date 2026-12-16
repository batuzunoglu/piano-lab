# Changelog

## Unreleased — Song Practice Correctness & Fingering Reliability

- Unify notation (`src/notation/model.ts`, `src/ui/StaffNotation.tsx`), scheduled playback (`src/audio/index.ts`), falling-note roll (`src/ui/PracticeRoll.tsx`, `src/ui/pianoGeometry.ts`), keyboard highlights (`src/ui/Piano.tsx`), and practice evaluation (`src/practice/groups.ts`, `src/ui/Practice.tsx`) onto a shared group-aware timeline (`buildPracticeTimeline`) that preserves simultaneous onsets, individual note durations, rests, overlaps, and sustained accompaniment (including rebased `listen-repeat` phrase chunks and clamped section loops).
- Fix `waitTimeline` so simultaneous notes (such as Ode to Joy's opening `C3` + `E4`) share exact onset times and individual durations instead of being serialized sequentially, render sustained held bars/keys/staff notes distinctly while subsequent melody notes are played, and ensure playback uses minimum-onset `t0`.
- Fix practice acceptance consistency and input routing:
  - Separate sustained accompaniment (`sustainedMidis`, `allowedSustainedMidis`) from newly attacked keys (`carryoverHeldMidis`) across MIDI, screen, and polyphonic mic modes so previously sustained notes no longer cause `evaluateSimultaneousSet` rejections after `SimultaneousChordGate` accepts.
  - Commit physical `attackId`s and fallback keys only inside `SimultaneousChordGate.advanceGroup()` after actual group progression succeeds.
  - Enforce independent physical key releases and re-attacks for repeated melody notes (`repeatedMidis`), including across single-note-to-chord transitions.
  - Resolve the routing conflict between experimental polyphonic mic mode and `arpeggioFallback` so both can operate together without deadlocking.
  - Surface clear **Detected correctly**, **Missing**, **Incorrect / extra**, and **Keep holding** (`practice-note-status`) feedback across all practice views.
- Upgrade two-hand fingering & action guidance (`HandFingerGuideCard` via `describeGroupActions`): separate left-hand and right-hand panels showing note name + octave, finger number and finger name, all required fingers for simultaneous chords, explicit **Press** / **Release & press** / **Hold** / **Release** cues, consistent `showFingers` visibility enforcement across `combined`/`staff`/`keyboard` views, and explicit non-authoritative handling (no invented fingerings) for imported `.mid` files.
- Audit all 12 technique lessons, 17 classic pieces (`src/curriculum/catalogue.json` with piece-level `clef`/`timeSignature`/`keySignature` wired through `src/types.ts` and `src/App.tsx`), 12 Academy repertoire pieces (`src/curriculum/repertoire.ts`), and 30 Academy lessons (`src/academy/lessons.ts`) for synchronization, meter/barline timing, hand assignments, reviewed beginner fingerings (`1–5`), non-overlapping same-hand durations, and playable transitions while preserving `Piano-Lab-3.html` and all 30 audio samples untouched.
- Add regression unit/integration suite (`tests/songPractice.test.ts`, updated `tests/roll.test.ts` and `tests/core.test.ts`) and desktop/mobile Playwright E2E suite (`tests/e2e/songPractice.spec.ts`, updated `tests/e2e/app.spec.ts`).

## Unreleased — Acoustic Recognition Reliability & Real-Piano Diagnostics

- Separate physical note tracking (`PolyphonicNoteTracker` in `src/input/polyphonicDsp.ts` with monotonic `attackId`) from exercise progression (`SimultaneousChordGate.advanceGroup()` in `src/practice/chordFeedback.ts`, `src/ui/Practice.tsx`, `src/ui/Chords.tsx`), removing tracker resets across accepted/skipped transitions so a single sustained keystroke can satisfy at most one target group instead of completing repeated target notes.
- Deliver experimental polyphonic microphone frames synchronously via `useInstruments` (`src/ui/useInstruments.tsx`) and evaluate `SimultaneousChordGate` directly on every frame rather than lossy React effect batching.
- Reduce default metronome muting window from `150 ms` to configurable `55 ms` (with `0 ms` headphone mode in `src/audio/index.ts` and `src/ui/MicCalibrationPanel.tsx`), and pause onset detection during `"metronome"` blocks in `src/input/microphone.ts` without resetting active note history (preserving `"playback"` full tracker resets).
- Separate lingering tails of already-consumed/previous notes (`sustainedTailMidis`) from newly struck wrong notes (`freshExtraMidis`) in `SimultaneousChordGate`, compute `targetAvgConfidence` on matched targets only, add a minimum elapsed release duration guard (`minReleaseMs`), and add configurable RMS gating/bypass for PitchPlease soft notes.
- Add persistent configurable recognition thresholds (`src/input/recognitionConfig.ts`, `pianolab:recognition-config:v1`) so settings remain calibratable on a real acoustic piano without hardcoding synthetic assumptions.
- Add the **Acoustic Diagnostics & Guided Real-Piano Benchmark** screen (`src/ui/AcousticDiagnostics.tsx`, `src/input/recorder.ts`, `src/input/guidedBenchmark.ts`, `src/input/replayEngine.ts`, `"diagnostics"` route in `src/App.tsx`): live YIN/DSP/dev-PitchPlease inspection, RMS/clipping waveform scope, raw predictions, onsets/releases, exact rejection reasons, selected vs active engine indicators, 7 guided real-piano test scenarios, consent-gated local WAV/JSON/CSV capture & export, reproducible multi-engine WAV replay, and sustained 4x-repeat regression guard verification (`tests/acousticReliability.test.ts`, `tests/e2e/diagnostics.spec.ts`).
- Stabilize local development & long-running acoustic diagnostics against intermittent blank/white screens:
  - Configure Chokidar polling (`server.watch.usePolling` + `ignored`) and non-blocking async cached reads in `pitchpleaseDevPlugin` (`vite.config.ts`) so macOS iCloud Drive metadata/eviction events cannot trigger continuous dev-server restarts, HTTP 500 reload errors, or HTTP event-loop stalls.
  - Cache `piano-lab-pcm-recorder` `AudioWorklet` registration per `AudioContext` (`WeakMap`), isolate `CaptureNodeHandle` cleanup per `startGeneration` so stale async `addModule` resolution/rejection never stops or disconnects a newer session, add clean processor `"stop"` shutdown, and enforce a 120-second recording limit (`src/input/recorder.ts`).
  - Preserve active partial live recordings, diagnostic entries, and guided benchmark recordings (plus expected scenario events) into `diagnosticsSessionStore` on `AcousticDiagnostics` unmount/navigation (`src/ui/AcousticDiagnostics.tsx`).
  - Handle unexpected `MediaStreamTrack` `"ended"` disconnections, guarantee single-teardown PitchPlease cleanup, and guard closed `AudioContext` teardown (`src/input/microphone.ts`, `src/audio/index.ts`).
  - Throttle React telemetry state updates (~80–120 ms) while preserving synchronous per-frame note gating (`src/ui/useInstruments.tsx`, `src/ui/AcousticDiagnostics.tsx`), bound live/replay timelines (`downsampleDiagnosticTimeline`, `MAX_LIVE_RECORDED_ENTRIES = 4000`) with `AbortSignal` cancellation and cooperative yielding (`src/input/replayEngine.ts`), and eliminate stale guided-benchmark closures / double-finish races.
  - Add `app`- and `section`-scoped React `ErrorBoundary` components (`src/ui/ErrorBoundary.tsx`, `src/main.tsx`, `src/App.tsx`) backed by `src/input/diagnosticsSessionStore.ts` so captured WAV audio and diagnostic results remain recoverable, defend `translate()` against non-string inputs (`src/i18n/index.ts`), and expand automated stability tests (`tests/acousticStability.test.ts`, `tests/e2e/stability.spec.ts`).

## Unreleased — Piano Academy V1

- Add a data-driven 12-module curriculum (`src/academy/modules.ts`, `docs/CURRICULUM.md`): Modules 1–6 are active with **30 complete original interactive lessons** (`src/academy/lessons.ts`), while Modules 7–12 remain explicitly marked `"planned"` with zero placeholder lessons and cannot be marked complete.
- Add bundled, lazy-loaded **standard musical notation** using MIT `vexflow@5.11.0` (`src/notation/model.ts`, `src/ui/StaffNotation.tsx`) loaded via dynamic `import("vexflow")` so the initial bundle stays slim (`571K` initial + `1.3M` async `vexflow` chunk), supporting treble, bass, and grand staves, key & time signatures (`4/4`, `3/4`, etc.), cross-bar sustained note ties (`StaveTie`), overlap clamping, dotted durations, rests, accidental tracking, finger numbers, loop highlights, chronological repeated-note playback highlighting, and selectable Practice views (`combined`, `staff`, `keyboard`).
- Implement first-class **simultaneous note groups** (`src/practice/groups.ts`), MIDI `onHeld`-before-`onNote` ordering with onset timestamps (`src/input/midi.ts`, `src/ui/useInstruments.tsx`), mixed single-note + chord evaluation under experimental polyphonic mic mode, anti-skip/loop/partial-hand/incomplete-phrase completion guards, simultaneous two-hand demonstration playback, shared metronome clock + count-in rhythm grading (`src/audio/index.ts`), arpeggio-vs-simultaneous separation, Wait mode (`rhythmAccuracy = null`), Listen-and-Repeat phrase chunking, bar looping, and slow-practice presets (`%60`–`%100`).
- Aggregate assessments across all required lesson steps (`aggregateStepAssessments()` in `src/academy/adaptive.ts`, `src/ui/AcademyLesson.tsx`) so earlier `"self"`, `"assisted"`, `"experimentalAcoustic"`, or timed `"rhythm"` results are never overwritten by the final step and skipped steps block unearned completion.
- Add systematic chord theory & unguided chord construction (`src/academy/chordTheory.ts`, `src/ui/ChordBuilder.tsx`) covering triad/7th formulas, inversions, `I–IV–V–I` voice leading, and melody harmonization without pre-highlighting answers.
- Add 12 original or verified public-domain beginner repertoire pieces (`src/curriculum/repertoire.ts`, `docs/REPERTOIRE-LICENSES.md`) linked to Modules 1–6, integrated with Academy Dashboard and the Song Library (`Akademi repertuvarı`), while preserving all 17 prototype songs and 12 technique lessons.
- Add optional skippable 8-item Placement Assessment, 8-skill mastery computation, daily practice + spaced-repetition recommendations (`src/academy/adaptive.ts`, `src/ui/PlacementView.tsx`, `src/ui/AcademyDashboard.tsx`, `src/ui/AcademyLesson.tsx`), backward-compatible `pianolab:progress:v1` `academy` persistence (`src/persistence/index.ts`), and full Turkish/English localization (`src/i18n/academy.en.json`, `src/i18n/ui.en.json`).
- Add unit/integration suite `tests/academy.test.ts` and desktop/mobile Playwright E2E suite `tests/e2e/academy.spec.ts`.

## Unreleased — Experimental Polyphonic Acoustic Recognition (Issue #2)

- Keep `@markusstrasser/pitchplease@3.1.0` (`piano` model) strictly optional in local dev (omitting its `.bin` weights from public production `dist/` builds until upstream redistribution rights are clarified) alongside built-in zero-dependency DSP (`src/input/polyphonicDsp.ts`) as the default experimental polyphonic engine, while keeping `yin-harmonic` monophonic detection as the sole production default.
- Upgrade `detectPolyphonicFrame` and `PolyphonicNoteTracker` (`src/input/polyphonicDsp.ts`) to full 88-key MIDI bounds (`21–108`), default `maxPolyphony = 6`, improved bass sub-octave / energy floors, and arpeggio-safe per-note `onsetMs` tracking.
- Add `SimultaneousChordGate` (`src/practice/chordFeedback.ts`, `src/ui/Chords.tsx`) requiring multi-frame holds, simultaneous onset spreads (`<= 220 ms`), and fresh strikes after exercise/step transitions to reject arpeggios, wrong/extra notes, and stale sustain tails.
- Extend `npm run benchmark:polyphony` (`src/input/polyphonicBenchmark.ts`, `scripts/benchmark-polyphonic.mjs`, `docs/POLYPHONIC-BENCHMARK.json`) to compare `monophonic`, `experimental-polyphonic` (DSP), and `pitchplease-piano` on identical fixtures with CPU %, exact chord accuracy, and adversarial false-chord-acceptance tests.
- Add regression tests in `tests/polyphony.test.ts` and `tests/e2e/polyphony.spec.ts`, and document PitchPlease API, MIT/weight-provenance audit, offline bundling, and benchmark findings in `docs/POLYPHONIC-RESEARCH.md` and `docs/TEST-REPORT.md`.

## Unreleased — Acoustic Piano Recognition milestone

- Add microphone calibration (`src/input/calibration.ts`, `src/ui/MicCalibrationPanel.tsx`) with input device selection, median/p75 ambient noise measurement, adaptive threshold, clipping/quality classification, adjustable A4 tuning reference (`415–466 Hz`), setup guidance, and `pianolab:mic-calibration:v1` persistence.
- Upgrade monophonic pitch estimation (`src/input/pitch.ts`) to full-rate FFT-accelerated YIN with isolated-peak harmonic disambiguation (`yin-harmonic`), evaluated alongside `yin-legacy` and `mpm`.
- Improve `AttackGate` and `MicrophoneInput` (`src/input/microphone.ts`, `src/audio/index.ts`) with 4096-sample windows at 30 ms hops, decay-valley repeated-note triggers, adaptive release, and separate playback vs metronome blocking.
- Add reproducible WAV/synthetic/SoundFont benchmark framework (`src/input/wav.ts`, `src/input/benchmark.ts`, `scripts/benchmark-acoustic.mjs`, `benchmarks/README.md`, `docs/ACOUSTIC-BENCHMARK.json`).
- Add modular polyphonic interface (`src/input/polyphony.ts`) and comparative research (`docs/POLYPHONIC-RESEARCH.md`), keeping `MonophonicPitchDetector` as default.
- Display detected note, confidence, tuning cents deviation, input quality, and clear uncertainty guidance in Turkish and English, with regression unit and Playwright E2E coverage.
- Implement realistic piano key press/release (`PianoAudio.noteOn`/`noteOff`, `keydown`/`keyup`, virtual piano pointer press/release, spacebar & MIDI CC64 sustain pedal, MIDI velocity scaling, early-release async handling, and window blur/visibility stuck-note protection), plus a bilingual Free Play mode (`FreePlay.tsx`).
- Isolate ambient calibration from advancing exercises, enforce strictly causal two-pass benchmark matching with `onsetPitchAccuracy`/`eventPrecision`/`eventRecall`, distinguish `offlineDetectionLatency` from live microphone latency, and evaluate matched-frame alongside production-pipeline configurations.

## 1.1.0 — English support and public repository, 2026-12-02

- Add a persistent English/Türkçe language control, translated navigation, feedback, errors, accessibility labels and the complete built-in curriculum.
- Use English letter note names when English is selected; preserve practice state, original content, imported titles and progress across language switches.
- Add English desktop/mobile screenshots and a public-facing README with portable setup, input guidance, architecture and limitations.
- Include the attributed TimGM6mb source archive and upstream copyright record; retain the original prototype and audio assets unchanged.
- Add GitHub Actions build, unit and browser checks. Local verification: production build, 30 unit/integration tests and 24 desktop/mobile browser tests pass.

## 1.0.1 — Practice roll, 2026-12-02

- Keep keyboard geometry fixed across the exercise and align falling notes precisely with their piano keys.
- Animate upcoming notes downward, pause wait-mode targets at the playing line, and synchronize listening with the audio clock after a two-beat lead-in.
- Show existing finger suggestions on note bars, target keys and chord keys, with accessible descriptions and a finger-number legend.
- Share horizontal scrolling between notes and keys on mobile; distinguish hands by color and honor reduced-motion preferences.
- Verified production build, 26 unit/integration tests and 20 desktop/mobile browser tests.

## 1.0.0 — Milestone 1, 2026-12-01

- Inspected and documented standalone architecture; preserved original HTML and all curriculum/sample content.
- Introduced React/TypeScript/Vite and separate curriculum, theory, practice, MIDI import, audio, input, persistence and UI modules.
- Added Turkish dashboard, learning path, song library, chord workshop/explorer and responsive practice views.
- Retained keyboard/touch/microphone/MIDI input, sample playback, piano roll, fingering, metronome, hand controls, chord quizzes and self-check.
- Added versioned backup/restore, legacy migration, imported MIDI persistence, practice minutes and explicit evidence labels.
- Added migration/unit/integration and desktop/mobile Playwright coverage; independent review addressed backup validation and MIDI held-note/display issues.
- No experimental polyphonic detection, public deployment or remote repository changes.
