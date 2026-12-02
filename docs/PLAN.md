# Milestone 1 implementation plan

1. Extract catalogue and sample assets reproducibly. Test deep equality against prototype-generated content, IDs, counts, notes, durations, fingers, chord steps and original SHA-256.
2. Implement pure theory, MIDI parsing, practice transitions and versioned progress. Test all 720 chord combinations, extra/repeated notes, mode resets, malformed imports, legacy evidence, corruption and storage failure.
3. Implement audio and input adapters preserving samples/YIN/Web MIDI. Test scheduling cancellation and permission failure; synthetic pitch tests are not real-piano accuracy evidence.
4. Build responsive Turkish React views with navigation, lesson guides, hand selection, keyboard/roll, playback, metronome, quiz, chord progression, MIDI import and progress backup/restore.
5. Run TypeScript/build/unit/integration and Playwright flows, inspect desktop/mobile rendering, fix failures; document commands, results, licensing, prioritized follow-ups and real-device checklist. Final independent review.

Review focus: late microphone permission results; playback must not count as practice input; skipped/revisited notes must not create completion; partial chord courses must not be reported complete; backup validation must reject unsupported versions and invalid numeric values.

## Completion record — 2026-12-02

All five steps completed. Original HTML preserved; 22 unit/integration tests and 16 desktop/mobile browser tests passed; production build passed. Independent reviewer findings fixed and regression-tested. Source/config/test parity between project and local verification copy: 29 files. No Git repository was present, so no commits or branch operations were performed. No deployment. See TEST-REPORT.md for measurements, environment workaround and untested hardware.

## Acoustic Piano Recognition milestone — 2026-12-02

Implemented on branch `feat/acoustic-piano-recognition`:
1. Microphone calibration & persistence (`src/input/calibration.ts`, `MicCalibrationPanel.tsx`): device selection, ambient noise floor measurement, adaptive threshold, clipping/quality classification, adjustable A4 reference (415–466 Hz), and local setup guidance.
2. Improved monophonic pitch detection (`src/input/pitch.ts`): full-rate FFT-accelerated YIN with isolated-peak harmonic disambiguation (`yin-harmonic`), compared against `yin-legacy` and `mpm`.
3. Improved onset/release tracking and playback/metronome separation (`src/input/microphone.ts`, `src/audio/index.ts`).
4. Reproducible WAV/synthetic/SoundFont benchmarking framework (`src/input/wav.ts`, `src/input/benchmark.ts`, `scripts/benchmark-acoustic.mjs`, `benchmarks/README.md`).
5. Modular polyphonic interface (`src/input/polyphony.ts`) and research comparison (`docs/POLYPHONIC-RESEARCH.md`); experimental polyphony remains disabled by default.
6. Practice UX integration (detected note, confidence, tuning deviation, input quality, uncertainty feedback) with full Turkish and English localization and unit/integration/E2E regression tests.
7. Realistic piano key press/release (`noteOn`/`noteOff` with natural decay and damping, keyboard `keydown`/`keyup`, pointer press/release, spacebar & MIDI CC64 sustain, MIDI velocity, stuck-note guards), Free Play mode, calibration isolation, and matched-frame + causal benchmark corrections.
