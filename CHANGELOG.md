# Changelog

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
