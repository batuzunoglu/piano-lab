# Milestone 1 architecture and decisions

## Prototype inspection (before implementation)
`Piano-Lab-3.html` is a 1 MB standalone file: inline CSS, imperative DOM rendering, global practice/chord state, 30 embedded MP3 samples, YIN pitch detection, Web MIDI and SMF parsing. Data generators produce 12 technique lessons, 17 pieces and 8 chord lessons plus an explorer. Chords cover 12 roots and 9 qualities, with 720 valid root/quality/inversion/hand combinations. Melody wait mode sorts simultaneous events sequentially; reference playback retains overlapping song parts. The chord school supports sequential input, exact held MIDI sets, self-check and hidden-note quizzes.

Limitations: unversioned localStorage cannot identify input evidence; lessons may be marked complete for only one hand; microphone pitch has not been benchmarked; pitch checking is not rhythm checking; imports are session-only; timing uses JS timers; no PWA; scores are simplified, not authoritative editions. Some finger assignments are generic. Samples are TimGM6mb-derived GPL-2 audio and must retain attribution/license. No acoustic polyphony is present.

## Chosen design
React + TypeScript + Vite, local assets and browser storage, no backend. A direct HTML reskin would retain global coupling; an iframe wrapper would not deliver the requested architecture. The chosen migration extracts data exactly and rebuilds UI/state around typed module boundaries. User authorized pragmatic autonomous decisions; no additional design approval needed. Work stays in the supplied directory (not a Git checkout).

- `curriculum`: frozen extracted prototype data and typed catalogue.
- `theory`: note names, frequency, spelling and inversions.
- `audio`: local sample decoding, scheduled playback, live polyphonic `noteOn()`/`noteOff()` with natural sample decay while held and register-aware release damping, sustain pedal (`setSustain()`), `releaseAll()`, MIDI velocity gain scaling, metronome, and separate playback/live-voice vs metronome blocking (`getBlockReason()`).
- `input`:
  - `calibration.ts`: device enumeration, median/p75 ambient noise floor measurement, adaptive RMS threshold, clipping/quality classification, adjustable A4 reference (`415–466 Hz`), and versioned storage (`pianolab:mic-calibration:v1`).
  - `pitch.ts`: radix-2 FFT-accelerated `yin-harmonic` (full-rate YIN + isolated-peak spectral harmonic disambiguation, default) and `mpm` alongside `yin-legacy`, plus A4-parameterized MIDI/cents mapping.
  - `microphone.ts`: 4096-sample `AnalyserNode` loop at 30 ms hop, `AttackGate` with decay-valley repeated-note detection and adaptive release, `calibrateAmbient()`, gate reset on playback/metronome unblock, and experimental polyphonic routing defaulting to built-in `dsp-harmonic-salience` with optional local PitchPlease `3.1.0` (`AudioWorklet`, `@vite-ignore` dynamic URL loading without bundling model weights into `dist/`, shared stream ownership, async stop cleanup, direct `onNotes` tracker feeding, and automatic fallback to DSP).
  - `polyphony.ts` & `polyphonicDsp.ts`: full 88-key (`21–108`) up to 6-voice iterative harmonic salience + smooth-envelope spectral subtraction (`detectPolyphonicFrame`, `PolyphonicNoteTracker` tracking per-note `onsetMs` without letting new voices overwrite arpeggio onsets) alongside `PolyphonicEngineKind` (`pitchplease-piano` | `dsp-harmonic-salience`), keeping `MonophonicPitchDetector` (`yin-harmonic`) as the sole default.
  - `wav.ts`, `benchmark.ts` & `polyphonicBenchmark.ts`: PCM/float WAV decoder/encoder and streaming evaluators for monophonic, DSP, and PitchPlease `piano` fixtures, including exact chord accuracy, CPU % of real-time, and adversarial false-chord-acceptance tests.
- `midi`: bounded format 0/1 PPQ parser (tempo metadata does not override selected BPM).
- `practice`: pure sequential and held-set transitions, evidence tracking, and `chordFeedback.ts` (`analyzeChordMatch`, `identifyChordName`, and `SimultaneousChordGate` requiring multi-frame hold, simultaneous onset spread <= 220 ms, and fresh onsets after exercise/step transitions).
- `persistence`: schema version, validation, legacy migration, export/import.
- `ui`: dashboard, learning path, songs, chord school/explorer, free play (`FreePlay.tsx`), practice, shared piano with pointer press/release and stuck-note protection, and collapsible `MicCalibrationPanel` with input quality, confidence, cents deviation, and uncertainty feedback.
- `i18n`: English UI and curriculum dictionaries keyed by preserved Turkish source strings, with interpolation and a React locale subscription. Turkish remains the default. `pianolab:locale:v1` saves the selected language separately from progress. Content is translated at display time; IDs, notes, imported user titles and practice state remain unchanged. English uses letter note names; Turkish uses solfège.

Completion records carry hand and evidence. Screen checks verify UI note choice only; microphone is an unbenchmarked single-pitch estimate; MIDI checks verify note input, not technique or timing; self and legacy completion are never promoted to verified. Practice minutes count recent interaction while the tab is visible, not merely an open page. Imported songs persist in the versioned backup. Original HTML remains byte-identical.

## Scope boundary
Preserve existing modes and assets; no new polyphonic claims, staff notation, timing grading, PWA, remote deployment or replacement samples in Milestone 1. Local development requires dependencies once, then runs without network. All runtime assets are local.
