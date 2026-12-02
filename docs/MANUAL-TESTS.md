# Real-device acceptance — not yet executed

Automated desktop Chrome and mobile viewport tests do not replace these checks.

## Chrome on a Mac with acoustic piano

- [ ] Fresh microphone permission grant, denial, macOS denial, permission revocation.
- [ ] Input gain/distance variations; level meter reacts; no audio leaves device.
- [ ] A2–C7 isolated notes at soft/medium/loud dynamics, repeated notes, release, pedal tails.
- [ ] Repeat same note without full silence; inspect double-trigger and missed-attack rates.
- [ ] Experimental polyphonic chords: test intervals, major/minor triads, inversions, octave dyads, and 4-note 7th chords across soft/medium/loud dynamics; record labeled WAVs under `benchmarks/recordings/polyphonic/` and run `npm run benchmark:polyphony`.
- [ ] Verify experimental acoustic chord detections never produce MIDI-verified completion badges and gracefully fall back to arpeggio or self-check.
- [ ] Speaker playback/metronome suppression and headphones; verify feedback cannot advance practice.
- [ ] Late permission grant after leaving practice releases microphone and shows no recording indicator.
- [ ] Real MIDI keyboard note-on/off and velocity-zero note-off; wrong/extra/held notes, USB disconnect, reconnect.
- [ ] Listen to samples, chord/block playback, overlapping song hands, stop, tempo changes and tab backgrounding.

## Safari on iPhone (actual device)

- [ ] Local HTTPS static build or trusted local HTTPS dev environment; Safari microphone permission and secure context.
- [ ] Audio unlock on tap, interruption by call/lock, resume/reload, headphones.
- [ ] Portrait and landscape scrolling, horizontal piano scroll, repeated touch notes, readable controls.
- [ ] VoiceOver labels, focus order and screen keyboard activation.
- [ ] Import/export through Files and storage persistence/private-mode limitations.
- [ ] Web MIDI unsupported message offers screen/microphone alternatives.

## Acoustic benchmark plan

No labeled piano recordings were supplied and no real acoustic accuracy or end-to-end latency has been measured. Build a consented local corpus across multiple pianos, registers, dynamics, microphone positions, noise and sustain conditions. Annotate onsets, releases and pitches; report pitch accuracy, octave errors, onset misses/duplicates and median/p95 note-to-feedback latency. Hold out instruments/rooms. Keep polyphonic work separate and experimental until measured; never label guesses as verified. Synthetic sine-wave checks are algorithm regression tests only.
