# Prioritized follow-ups

## P1 — next teaching / release gates

1. Complete real-device checklist (`docs/MANUAL-TESTS.md`) and collect labeled live-piano WAV recordings under `benchmarks/recordings/`. Calibration, adaptive thresholds, FFT YIN+harmonic detection, and the reproducible benchmark harness are now implemented, while real-hardware acoustic verification remains open.
2. Review arrangement accuracy, rhythm, fingering and editorial provenance. The attributed SoundFont source archive, checksum and copyright record are now included; original sample-rendering settings remain unavailable.
3. Milestone 2: curriculum expansion, notation, warm-ups/reviews, meaningful accompaniment and song sections/loops.
4. Experimental polyphonic recognition: modular `PitchDetector` interface (`src/input/polyphony.ts`) and research evaluation (`docs/POLYPHONIC-RESEARCH.md`) are complete; next step is prototyping and benchmarking a causal ONNX or NMF multi-pitch detector against labeled acoustic chord recordings before enabling in UI.

## P2 — planned experience and release work

5. First-class simultaneous note groups for songs and input-specific acceptance; current melody wait mode intentionally remains sequential.
6. Timing grading, listen-and-repeat, ear training, adaptive review and richer completion criteria across both hands.
7. PWA/service worker, installation and production offline-cache upgrade strategy (Milestone 5).
8. English and Turkish UI/content localization is complete; future curriculum additions must include both languages. Review translations as the teaching content evolves.
9. Tempo-map/time-signature/sustain import, MIDI hand reassignment and imported-file removal UI. Current SMF preserves PPQ onsets/durations and assigns C4+ to right hand.
10. Hardware-dependent low-latency measurement, longer sustain and velocity-layer sample upgrade with license review. Metronome still uses a JS interval; note playback is scheduled on Web Audio's clock.
11. Schema v2 multi-tab conflict resolution and interrupted-session resume; current persistence resumes selected content and completed history, not the unfinished note position. Last writer wins between tabs.
