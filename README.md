<div align="center">

# Piano Lab

### A piano-learning studio that lives on your computer.

Build a daily practice habit with guided lessons, songs, chord exploration, and a piano roll that shows what to play next.

**Turkish & English · Local-first · No account · No backend · No paid services**

[![Build and test](https://github.com/batuzunoglu/piano-lab/actions/workflows/ci.yml/badge.svg)](https://github.com/batuzunoglu/piano-lab/actions/workflows/ci.yml)

[Quick start](#quick-start) · [Practice](#make-your-first-session) · [How-it-works](docs/ARCHITECTURE.md) · [Test report](docs/TEST-REPORT.md) · [Roadmap](#roadmap)

</div>

![Piano Lab dashboard with learning paths, practice progress, and a piano illustration](docs/screenshots/dashboard-en-desktop.png)

Piano Lab is designed for adult beginners, including musicians learning piano as a second instrument. Start with the on-screen keyboard, connect a digital piano through MIDI, or try single-note practice on an acoustic piano using your microphone. Your progress stays in your browser, and microphone audio is processed locally.

**Development status: pre-beta.** Acoustic recognition is experimental; controlled browser tests are not physical-piano validation. A hosted beta will be announced after the release checklist is satisfied.

This is an actively developed learning app. The original standalone prototype has been migrated to **React, TypeScript, and Vite**, preserving its lesson catalogue and audio assets. See [recognition and compatibility limits](#recognition-and-compatibility) before relying on automatic feedback.

## What you can do

| Explore | Practice |
| --- | --- |
| **12-module Piano Academy** (Modules 1–6 active: 30 interactive lessons; Modules 7–12 planned) | Follow structured lessons with goals, warm-ups, staff notation, ear training, and spaced review |
| **Standard staff notation & piano roll** (bundled MIT VexFlow + falling-note roll) | Switch views (`Staff + keyboard`, `Staff only`, `Falling notes`), practice modes (`Wait`, `Timed rhythm`, `Listen & repeat`), loop sections, and `%60–%100` slow-practice presets |
| **12 original & public-domain repertoire pieces** + preserved 17 songs & 12 technique lessons | Filter by Academy repertoire or classic song library, choose right/left/both simultaneous hands, and inspect license/provenance |
| **8 chord lessons + unguided Chord Builder** | Construct triads, inversions, and 7th chords from semitone formulas without highlighted answers, plus free exploration across 12 roots and 9 qualities |
| **On-screen, computer keyboard, microphone, and MIDI input** | Simultaneous `NoteGroup` checking, natural piano decay, Spacebar/CC64 sustain, Free Play, and **Acoustic Diagnostics** |
| **Local progress, optional placement & backups** | Track 8 skills, separate timing mastery from Wait mode, distinguish evidence sources, and export/restore versioned backups |

A metronome, note previews, local acoustic piano playback, and MIDI-file import are included. Imported songs are saved with your progress and included in exported backups.

![Practice view showing descending notes, fingering, and the piano keyboard](docs/screenshots/practice-en-desktop.png)

## Quick start

Install **Node.js 22.12 or later** and npm. From a local checkout of this repository:

```sh
git clone https://github.com/batuzunoglu/piano-lab.git
cd piano-lab
npm ci
npm run dev
```

Open [Piano Lab on localhost](http://127.0.0.1:5173).

Dependencies need an internet connection for the initial installation. The running app uses local assets, including its piano samples; it has no runtime backend, analytics, external fonts, or CDN scripts. Keep the local server running while you practice.

For an optimized production build:

```sh
npm run build
npm run preview
```

Vite writes the build to `dist/`. Use a web server to serve it; opening the React entry HTML directly is unsupported. Microphone access requires **localhost or HTTPS**, browser permission, and the appropriate operating-system permission. For stability inside cloud-synced folders on macOS (such as iCloud Drive on `Desktop`), `vite.config.ts` uses polling-based file watching (`server.watch.usePolling`) so filesystem metadata syncs do not trigger spurious server restarts during practice.

## Make your first session

1. Choose **Türkçe** or **English** using the language control. Turkish is the default; your selection is remembered. The interface and the full built-in curriculum are available in both languages.
2. Open the learning path and choose a technique lesson, or explore the song library and chord lessons.
3. Select the hand you want to work on, read the guidance, and listen to the reference.
4. Practice using the on-screen keys, computer keyboard, MIDI input, or single-note microphone mode. Use self-check when automatic input cannot assess your exercise.
5. Return to the dashboard to see your practice history. Export a backup periodically to keep a copy outside the browser.

### Computer keyboard

These keys play one chromatic octave, from middle C to the C above:

| Key | A | W | S | E | D | F | T | G | Y | H | U | J | K |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Note | C4 | C♯4 | D4 | D♯4 | E4 | F4 | F♯4 | G4 | G♯4 | A4 | A♯4 | B4 | C5 |

Shortcuts ignore held-key repeats and are inactive while a form field or button has focus. Use **Tab** to navigate controls and **Enter/Space** to activate focused buttons. On-screen keys also work with touch.

## Progress that says what was checked

Completion records keep the selected hand and the source of evidence:

- **MIDI:** checks the notes received from the instrument. Chord checks can require the exact simultaneous held-note set.
- **Screen or computer keyboard:** checks note selection in the interface.
- **Microphone:** records an unbenchmarked single-pitch estimate.
- **Self-check:** records your own assessment.
- **Legacy progress:** retains its original, unknown evidence status.

These records do not certify posture, rhythm, expression, or technique. Completing one hand records that hand; a worked lesson is not a claim of mastery in both hands.

Practice time counts in five-second increments while the tab is visible and a note or self-check occurred within the previous 30 seconds. Reading, listening, and unattended tabs do not add practice minutes. Note accuracy uses accepted notes divided by attempts in completed checked sessions; self-checks and legacy records are excluded.

### Back up your work

Progress uses versioned browser storage at `pianolab:progress:v1`, with export/import for progress and imported songs. Backups are portable files; **restoring a backup replaces current progress**, so export first.

Browser storage belongs to a particular origin. Different ports, browsers, and devices have separate progress, and clearing browser data can remove it. Legacy progress migrates on the same origin, but storage from a `file://` copy of the prototype cannot be read automatically by localhost. Invalid stored data is preserved rather than silently overwritten; a valid backup can be imported to recover.

MIDI import supports Standard MIDI Files in formats 0/1 with PPQ timing, up to **2 MB and 5,000 notes per file**, with **50 imported songs**. Practice uses the selected BPM; imported tempo metadata does not override it.

## Recognition and compatibility

| Area | Current status |
| --- | --- |
| Desktop | Chrome on macOS is the primary target; desktop Chromium flows are automated |
| Mobile | Responsive layout tested in iPhone-sized Chromium emulation; actual Safari/iPhone verification remains outstanding |
| Digital piano | Web MIDI adapter and simulated note-on/off tests; real hardware validation remains outstanding |
| Acoustic piano | Local FFT YIN+harmonic single-pitch estimation, device selection, ambient noise calibration, clipping/quality meter, A4 tuning reference, **Acoustic Diagnostics lab** with live raw telemetry, configurable thresholds, and consent-gated 7-scenario guided benchmark + multi-engine WAV/JSON/CSV replay; live physical piano recordings and real-hardware latency remain for the user to capture on their instrument |
| Acoustic chords | Opt-in **experimental** chord mode: built-in zero-dependency DSP (`0.912` Note F1, `100%` exact chords (14/14) on the limited TimGM6mb SoundFont offline benchmark) is default; optional local PitchPlease `3.1.0` (`0.824` Note F1, `100%` SoundFont exact chords (14/14)) is excluded from `dist/` builds until redistribution rights are clarified; shared pipeline prevents sustained single notes from advancing multiple targets and lets real-piano recordings replay across YIN, DSP, and local dev PitchPlease |
| Offline use | Local server and local runtime assets (including locally bundled MIT VexFlow SVG notation); installable PWA and service-worker caching are planned |
| Timing and notation | Metronome, standard musical staff notation (`VexFlow`), visual piano roll, timed Rhythm mode (separating pitch vs timing accuracy from untimed Wait mode), Listen-and-Repeat phrase chunks, section loops, and slow-tempo presets are available |

Browser input APIs vary by platform. Mobile layout coverage does not establish microphone or MIDI support on every mobile browser. The microphone can confuse harmonics, sustained notes, low or quiet notes, overlapping notes, and room noise. Synthetic sine-wave tests are regression checks, not evidence of reliable acoustic-piano recognition.

See the [test report](docs/TEST-REPORT.md) for measured results and the [manual test checklist](docs/MANUAL-TESTS.md) for the remaining device work.

## Development and tests

```sh
npm test                         # Unit and integration tests
npx playwright install chromium  # One-time browser installation
npm run test:e2e                  # Desktop and mobile-sized browser flows
npm run benchmark                # Reproducible synthetic, SoundFont, and local WAV benchmark
npm run benchmark:polyphony      # PitchPlease vs DSP vs monophonic polyphonic benchmark
npm run build                    # TypeScript checks and production build
```

The suites cover catalogue preservation, music theory, MIDI parsing, practice transitions, progress migration and backup validation, audio scheduling, microphone failure handling, and user flows. Browser tests also exercise lesson completion, song selection, chord practice, persistence, keyboard input, and the practice roll. Current results and known gaps are documented in [TEST-REPORT.md](docs/TEST-REPORT.md).

### Project layout

```text
src/
  curriculum/    Built-in lesson, song, and chord data
  theory/        Note naming, frequencies, spelling, and inversions
  audio/         Local sample playback, scheduling, and metronome
  input/         Microphone, Web MIDI adapters, local PCM recorder, guided benchmark, and multi-engine replay
  midi/          MIDI-file parsing
  practice/      Practice transitions and completion evidence
  persistence/   Versioned storage, migration, and backups
  i18n/          Turkish and English localization
  ui/            Dashboard, library, lessons, explorer, and practice
public/audio/    Local piano samples and their license notice
tests/          Automated checks and browser flows
docs/           Architecture, test results, and development notes
```

[`Piano-Lab-3.html`](Piano-Lab-3.html) remains the unchanged standalone reference and fallback. `npm run extract` regenerates the extracted prototype catalogue, samples, and hash. Review curriculum changes before running it so intentional edits can be reconciled.

## Roadmap

- [x] Separate the prototype into a runnable React/TypeScript app with tested data migration.
- [x] Add a dashboard, learning path, song library, chord explorer, and versioned local progress.
- [x] Add duration-based falling notes, stable keyboard alignment, and visible finger guidance.
- [x] Provide Turkish and English interface and built-in curriculum content.
- [ ] Expand teaching progression, rhythm exercises, staff notation, and reviewed beginner arrangements.
- [x] Add microphone calibration, adaptive noise threshold, A4 tuning reference, FFT YIN+harmonic single-note recognition, and reproducible WAV benchmark harness.
- [ ] Validate microphone and MIDI behavior on real instruments with labeled live-piano recordings; publish physical hardware accuracy and latency results.
- [ ] Develop and benchmark experimental acoustic polyphony before making recognition claims.
- [ ] Add richer practice modes, adaptive reviews, and input-specific simultaneous-note exercises.
- [ ] Deliver an installable PWA and complete Chrome/macOS and Safari/iOS device verification.

The [prioritized issue list](docs/ISSUES.md) tracks the remaining work. Read the [architecture notes](docs/ARCHITECTURE.md) for design decisions and the [changelog](CHANGELOG.md) for completed changes.

## Credits and licensing

The app preserves 30 local piano samples from the prototype, attributed there to the **TimGM6mb SoundFont**, Tim Brechbill and David Bolton, rendered through FluidSynth. The supplied GPL-2 notice and source reference are retained in [`public/audio/LICENSE.txt`](public/audio/LICENSE.txt).

The attributed upstream SoundFont source archive and Debian copyright record are included in [`third-party/timgm6mb`](third-party/timgm6mb/README.md), with the archive checksum checked against Debian's source manifest. The prototype's exact original rendering settings are not available.

The exercises and 17 simplified arrangements were migrated from the supplied prototype. They are not authoritative score editions; further editorial and arrangement-provenance review is tracked in the roadmap. No external score files were downloaded or added in this migration. Composer credits do not imply a blanket license for every arrangement.

`@markusstrasser/pitchplease@3.1.0` (`package.json` and `README.md` declare MIT; upstream GitHub repo lacks a root `LICENSE` file and `engine/vendor.json` cites MAESTRO-trained weights `weights-bp8LR1` without a separate weight-license file) is kept strictly optional in local dev (`vite.config.ts`) and its model weights are excluded from public production `dist/` builds until redistribution rights are clarified. Built-in DSP (`dsp-harmonic-salience`) is the default experimental engine.

React and React DOM use MIT licenses; development dependencies retain their own licenses. No paid service is required. Original project-owned software is offered under the MIT terms in [LICENSE](LICENSE), subject to the explicit [license scope](LICENSE-SCOPE.md). Third-party assets and arrangements are not relicensed by this notice. See [third-party provenance and license review](docs/THIRD-PARTY.md) for the scope and outstanding checks.

## Contributing and privacy

Read [CONTRIBUTING.md](CONTRIBUTING.md), [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md), [SECURITY.md](SECURITY.md), and the [privacy notice](PRIVACY.md). See [public beta readiness](docs/PUBLIC-BETA-READINESS.md) for launch gates. Please do not attach private recordings, progress backups, imported MIDI or identifiable diagnostic logs to public issues.
