# Test report

## Song Practice Simultaneous Chord Stall Fix (Issue #13) — 2026-12-22

Final verification on branch `fix/song-practice-detected-chord-stall` (branched from `origin/main` `95e2216`):

- **Vitest (`npm test`):** **PASS — 12/12 files, 130/130 tests** (including new `tests/songPracticeChordStall.test.ts`, 6/6).
- **Playwright (`npm run test:e2e`):** **PASS — 70/70 tests** across Desktop Chrome and Mobile iPhone 13 Chromium emulation (`2.2m`).
- **Typecheck & Vite build:** `npx tsc --noEmit --incremental false --types node,react,react-dom && npx vite build` **PASS** (0 errors; `dist/assets/index-BI5tuYTS.js` 714.97 kB / 216.38 kB gzip, lazy `dist/assets/vexflow-Dj39SHgN.js` 1,393.36 kB / 776.60 kB gzip; **0** `.bin`/`.wav` files in `dist/`). Note: plain `npm run build` in this local macOS iCloud checkout failed strictly on 6 empty duplicate directories under `node_modules/@types/* 2` (`chai 2`, `deep-eql 2`, `estree 2`, `node 2`, `react 2`, `react-dom 2`).
- **Polyphonic benchmark (`npm run benchmark:polyphony` -> `docs/POLYPHONIC-BENCHMARK.json`):** **PASS** — SoundFont DSP `Note F1 = 0.912`, `Chord Acc = 100% (14/14)`, `False Chord Acc = 0/4`; SoundFont PitchPlease `Note F1 = 0.824`, `Chord Acc = 100% (14/14)`, `False Chord Acc = 0/4`; Synthetic DSP `Note F1 = 0.898`, `Chord Acc = 88% (28/32)`, `False Chord Acc = 0/4`; Synthetic PitchPlease `Note F1 = 0.631`, `Chord Acc = 69% (22/32)`, `False Chord Acc = 0/4`.
- **Local real-recording evaluation (`npm run evaluate:local`):** **0** `.wav` files present under `benchmarks/recordings/`. This is **not** a real-piano pass.
- **Prototype integrity (`shasum -a 256 -c docs/PROTOTYPE.sha256`):** **PASS** (`Piano-Lab-3.html: OK`).
- **Live physical acoustic piano + Mac microphone:** **PENDING** owner retest on Chrome/macOS.

## Acoustic Practice Reliability (PR #7 Audit Remediation) — 2026-12-16

Final verification: 2026-12-16. Production build (`npm run build`): **PASS** (`tsc --noEmit --incremental false` 0 errors; `dist/index.html` 0.42 kB / 0.30 kB gzip, `dist/assets/index-PYyJfT52.css` 33.24 kB / 8.19 kB gzip, `dist/assets/index-CtLItWFi.js` 708.86 kB / 215.00 kB gzip, lazy `dist/assets/vexflow-Dj39SHgN.js` 1,393.36 kB / 776.60 kB gzip; **0** `.bin` PitchPlease model weights emitted in `dist/`). Prototype integrity (`shasum -a 256 -c docs/PROTOTYPE.sha256`): **PASS** (`Piano-Lab-3.html: OK`). Vitest (`npm test`): **124/124 passed** in `3.76s` across 11 files (`tests/acousticPracticeAudit.test.ts` 13/13, `tests/songPractice.test.ts` 10/10, `tests/roll.test.ts` 4/4, `tests/core.test.ts` 15/15, `tests/academy.test.ts` 21/21, `tests/acoustic.test.ts` 19/19, `tests/acousticReliability.test.ts` 5/5, `tests/acousticStability.test.ts` 6/6, `tests/adapters.test.ts` 10/10, `tests/i18n.test.ts` 4/4, `tests/polyphony.test.ts` 17/17). Polyphonic benchmark (`npm run benchmark:polyphony` -> `docs/POLYPHONIC-BENCHMARK.json`): **PASS** (SoundFont DSP Exact Chord Accuracy `100.0%`, `0/4` false chords across all detectors). Local real-recording evaluation CLI (`npm run evaluate:local`): **PASS** (`0` local `.wav` files present in workspace; exits 0). Playwright (`npm run test:e2e`): **68/68 passed** (34 Desktop Chrome, 34 Mobile iPhone 13 Chromium emulation, including `tests/e2e/acousticPractice.spec.ts` 10/10 using real Chromium `AudioContext.createMediaStreamDestination()` native Web Audio streams alongside existing MIDI/mocked suites). **Physical acoustic piano + Mac microphone accuracy/latency across multiple pianos, speaker bleed, physical iPhone Safari HTTPS capture, and the 4 unincluded local piano recordings remain unmeasured/unverified on physical hardware; `PitchPlease` remains strictly dev-only.**

### Before/After Remediation Matrix (Audit Findings A1–A7, V1–V3, D1–D2, Mode Coverage)

| Finding | Before (`main` at `866265eb`) | After (`feat/acoustic-practice-reliability`) |
| --- | --- | --- |
| **A1** Engine persistence & lifecycle | Mode/requested engine reset across views & reloads; `fallbackToDsp` overwrote requested `PitchPlease`; `lastPolyEngineRef` could stall updates after stop | Persisted via `pianolab:input-preference:v1` (`src/input/inputPreference.ts`); `EngineLifecycleState` separates `requested` / `initializing` / `active` / `fallback` / `unavailable` (`src/input/microphone.ts`, `MicCalibrationPanel.tsx`, `useInstruments.tsx`) |
| **A2** Monophonic chord dead end | Mono mic in both-hands Ode displayed green matches for `C3` & `E4` while progress stalled at `0` with contradictory prompt | Explicit `mono-chord-guard` banner in `Practice.tsx` surfaces one-click remedies (Right hand, Arpeggio fallback, Experimental polyphony) whenever simultaneous target + mono mic + no arpeggio are active |
| **A3** `C3 + E4` DSP ghost (`A♯2` / `B2`) | Equal-amplitude `C3 + E4` triggered phantom `A♯2` (MIDI `46`); `C3 + E4 + F♯4` shifted `C3` to `B2` (`47`); blocked native-WebAudio Ode opening | Strict FFT local-peak check + `k=1/2` skirt sub-harmonic suppression + Hann main-lobe ghost filter + widened subtraction in `polyphonicDsp.ts` eliminates phantom `A♯2`/`B2`; native Web Audio completes `ode` & `rep-11` openings |
| **A4** Gate tentative vs genuine extras, grace & hold continuity | Empty release-grace frames could satisfy hold counts; identity changes during hold accepted; no per-target floor or tentative distinction | `SimultaneousChordGate` separates `tentativeExtraMidis`, enforces per-target confidence floor (`minConfidence * 0.85`), ignores `retained` grace frames for hold/accept, enforces hold `attackId` continuity; unified `applySimultaneousGateDecision` / `evaluateSimultaneousSet` (`ignoredExtraMidis`) ensures tentative ghosts accepted by the gate advance progression identically in both `Practice.tsx` and `replayEngine.ts`, while genuine wrong extras (`C3 + E4 + F♯4`) remain rejected |
| **A5** Global reattack envelope, stale boundary & carryover | Whole-frame RMS dip/surge gave sustained `C3` a new `attackId`; transition frame timestamp discarded strictly newer unconsumed `attackId`s; poly releases didn't prune `carryoverHeldMidis` | Goertzel `computePitchBandEnergy` + per-pitch energy reattack tracking (`polyphonicDsp.ts`); `SimultaneousChordGate` preserves unconsumed strictly newer `attackId`s (`lastResetBoundaryMs` + `maxConsumedAttackId`); `Practice.tsx` prunes `carryoverHeldMidis` on poly release/disappearance |
| **A6** Policy alignment & attempt accounting | `Chords.tsx` beta checkbox desynced from chord method & leaked global state; strict poly rejections didn't increment `attempts` | `Chords.tsx` & `ChordBuilder.tsx` synchronize cleanly without overwriting global prefs on unmount; strict polyphonic rejections deduplicated by physical signature increment `attempts` |
| **A7** Canceled playback mute & rhythm/count-in guards | Stopping Ode early kept `getBlockReason() === "playback"` up to ~25.9 s; `stop()` blocked 300 ms even silently; wrong first key / count-in could lock Rhythm anchor | `PianoAudio.stop()` tracks `hadAudibleOutput` and clears immediately on silent stop (`180 ms` tail only if audio actually played); `countInPendingRef` blocks premature acceptance; wrong keys never lock `rhythmAnchorRef`; monophonic callback forwards frame `now` |
| **V1** Wait alignment, Rhythm clock & shared playback | Roll lagged 57 px behind accepted Wait group; Rhythm playhead parked; Demo drifted across 3 clocks/states | Shared `PracticePresentationSnapshot` & `computePlaybackSnapshotAtBeat` (`src/practice/presentation.ts`) immediately snap Wait strike line, drive Rhythm/Demo playhead continuously via single rAF, and synchronize Staff + Roll + Staff-only Keyboard |
| **V2** Acceptance flash, skipped marks & score coalescing | Transition cleared matched highlights immediately; skipped notes styled green; VexFlow coalesced closely spaced `groupIndex` segments | Explicit `lastAccepted` transient flash + `status-skipped` / `acceptedGroupIds` / `skippedGroupIds` styling (`StaffNotation.tsx`, `Practice.tsx`); `buildHandMeasureSlots` (`src/notation/model.ts`) never merges distinct `groupIndex` values |
| **V3** Unnecessary full SVG redraws | Looping/idle frames caused **60** full SVG replacements in 2 s via unstable `loopRange` & `InnerHTML = ""` rebuilds | Memoized `activeLoopRange`, deduplicated `liveState` updates, memoized `Piano.tsx`, and two-stage `StaffNotation.tsx` DOM patching (`0` SVG replacements under `MutationObserver`) |
| **D1** Diagnostics vs song practice parity | Diagnostics painted rejected poly detections as green accepted keys, conflated compute vs gate latency, passed silent repeat guards, and drifted `timelineGate` by 25 ms | `AcousticDiagnostics.tsx` highlights only `lastDecision.accepted` / `expectedMidis` & full `rejectedMidis`/`sustainedTailMidis`, separates `gateLatencyMs` vs `computeMs`, renders `no-detection` on silence; `replayEngine.ts` aligns `-25 ms` gate cutoff & adds `replayRecordingThroughSongPractice` |
| **D2** Acoustic E2E & local recording workflow | No E2E tested native Web Audio `AudioContext.createMediaStreamDestination()` through full song progression; no CLI for local private recordings | Added 5 native-Web-Audio E2E scenarios (`chromium` & `mobile`, 10 tests total) covering persistence/fallback, canceled playback + mono guard, `ode` + `rep-11` + wrong extra rejection, Wait/Skip/`0`-SVG-redraws, and tentative-ghost acceptance + full-view synchronization; added `npm run evaluate:local` |
| **Modes** Multi-phrase & practice modes | Multi-phrase Listen-and-Repeat overwrote prior phrase evidence; Rhythm count-in/anchor lacked guards | `Practice.tsx` accumulates all completed Listen-and-Repeat phrase evidence (`weakerEvidence` / `AND`ed `simultaneousVerified`) and enforces Rhythm count-in + anchor guards |

### Before/After Polyphonic Benchmark (`npm run benchmark:polyphony` -> `docs/POLYPHONIC-BENCHMARK.json`)

> **Disclaimer:** Synthetic and TimGM6mb SoundFont offline benchmarks measure deterministic algorithmic behavior only and **cannot establish reliability on physical acoustic pianos**. Physics-grounded DSP local-peak and Hann-lobe checks were verified without tuning thresholds to private recordings.

| Source | Detector | Metric | Before (`main`) | After (Commit 2 / Current) |
| --- | --- | --- | --- | --- |
| Synthetic (8 recs, 98 notes, 32 chords, 4 neg) | `experimental-polyphonic` (DSP) | Note P / R / F1 | 68.8% / 96.9% / `0.805` | **83.6%** / 93.9% / **`0.885`** |
| Synthetic (8 recs, 98 notes, 32 chords, 4 neg) | `experimental-polyphonic` (DSP) | Exact Chord Acc / False Chords | 87.5% (28/32) / `0/4` | 87.5% (28/32) / `0/4` |
| Synthetic (8 recs, 98 notes, 32 chords, 4 neg) | `pitchplease-piano` | Note P / R / F1 | 45.2% / 100.0% / `0.623` | **46.8%** / 96.9% / **`0.631`** |
| Synthetic (8 recs, 98 notes, 32 chords, 4 neg) | `pitchplease-piano` | Exact Chord Acc / False Chords | 46.9% (15/32) / `0/4` | **65.6% (21/32)** / `0/4` |
| SoundFont (TimGM6mb, 4 recs, 47 notes, 14 chords, 4 neg) | `experimental-polyphonic` (DSP) | Note P / R / F1 | 75.8% / 100.0% / `0.862` | **83.9%** / 100.0% / **`0.912`** |
| SoundFont (TimGM6mb, 4 recs, 47 notes, 14 chords, 4 neg) | `experimental-polyphonic` (DSP) | Exact Chord Acc / False Chords | 92.9% (13/14) / `0/4` | **100.0% (14/14)** / `0/4` |
| SoundFont (TimGM6mb, 4 recs, 47 notes, 14 chords, 4 neg) | `pitchplease-piano` | Note P / R / F1 | 67.1% / 100.0% / `0.803` | **70.1%** / 100.0% / **`0.824`** |
| SoundFont (TimGM6mb, 4 recs, 47 notes, 14 chords, 4 neg) | `pitchplease-piano` | Exact Chord Acc / False Chords | 100.0% (14/14) / `0/4` | **100.0% (14/14)** / `0/4` |
| Private real-piano WAVs (`benchmarks/recordings/`) | — | `npm run evaluate:local` | Tooling absent | **0 local WAVs in workspace (untested here; CLI verified)** |

### Key Implementation Decisions

- **Preserving `monophonic` production default & explicit incompatibility guard:** Left `yin-harmonic` as the fresh-visit default rather than silently switching users onto experimental polyphony, paired with persisted choices (`pianolab:input-preference:v1`) and `mono-chord-guard` in two-hand passages.
- **Physics-grounded ghost suppression without threshold overfitting:** Rejected tuning `minSalienceRatio` against specific test amplitudes; instead enforced strict FFT local-peak checks (`edgeRising`), harmonic skirt rejection (`k1EdgeRising && k2EdgeRising`), Hann main-lobe ghost filtering (`hannHalfWidthHz`), widened subtraction (`1.9 * actualFftSize / n`), and Goertzel `computePitchBandEnergy` (`f0`, `2*f0`).
- **Two-stage VexFlow DOM patching (`StaffNotation.tsx`):** Preserved full VexFlow layout stability by keeping SVG DOM nodes intact across live feedback, playback, and loop ticks and mutating `style.fill`/`style.stroke` + `data-status` attributes in place.
- **Dev-only PitchPlease & local-only private audio evaluation:** Verified `0` `.bin` weights in `dist/` and kept real-piano audio paths gitignored while providing `replayRecordingThroughSongPractice` + `npm run evaluate:local` for offline owner evaluation.

### Unresolved Limitations & Hardware Status

- **Physical acoustic pianos & Mac microphones:** Detection accuracy, pedal decay/mud, dynamic range (`pp`/`ff`), and acoustic onset latency across real upright/grand pianos and rooms remain **UNTESTED** in CI/headless environments; the 4 privately collected recordings referenced in the audit are not present in this repository and must be evaluated locally via `npm run evaluate:local`.
- **Real speaker bleed vs acoustic capture:** `PianoAudio.stop()` and metronome gating (`55 ms` default / `0 ms` headphone) were verified deterministically and with browser fixtures, not under live room reverberation near piano strings.
- **Physical iPhone Safari HTTPS audio capture:** Playwright `mobile` tests use Chromium iPhone 13 emulation, not WebKit/iOS Safari hardware audio session scheduling (`docs/MANUAL-TESTS.md`).
- **PitchPlease redistribution:** `@markusstrasser/pitchplease` remains gated behind `import.meta.env.DEV` until upstream weight redistribution rights are clarified.

---

## Song Practice Correctness & Fingering Reliability — 2026-12-16

Final verification: 2026-12-16. Production build (`npm run build`): **PASS** (`tsc --noEmit --incremental false` 0 errors; `dist/index.html` 0.42 kB, `dist/assets/index-C7FmU4Ry.css` 32.73 kB, `dist/assets/index-BEbG69ew.js` 685.16 kB / 208.38 kB gzip, lazy `dist/assets/vexflow-Dj39SHgN.js` 1,393.36 kB / 776.60 kB gzip; **0** `.bin` PitchPlease model weights emitted in `dist/`). Prototype integrity (`shasum -a 256 -c docs/PROTOTYPE.sha256`): **PASS** (`Piano-Lab-3.html: OK`). Vitest (`npm test`): **111/111 passed** in `3.69s` across 10 files (`tests/songPractice.test.ts` 10/10, `tests/roll.test.ts` 4/4, `tests/core.test.ts` 15/15, `tests/academy.test.ts` 21/21, `tests/acoustic.test.ts` 19/19, `tests/acousticReliability.test.ts` 5/5, `tests/acousticStability.test.ts` 6/6 in `3.36s`, `tests/adapters.test.ts` 10/10, `tests/i18n.test.ts` 4/4, `tests/polyphony.test.ts` 17/17). Playwright (`npm run test:e2e`): **58/58 passed** in `1.7m` (29 Desktop Chrome, 29 iPhone 13 Chromium emulation, including `tests/e2e/songPractice.spec.ts` 6/6). **Physical hardware validation (real acoustic piano + Mac microphone, hardware Web MIDI keyboards, and physical iPhone Safari HTTPS) remains to be manually executed per `docs/MANUAL-TESTS.md`.**

### CI Timeout Root-Cause Fix (`actions/runs/49817778514`)

- **Observed CI failure:** GitHub Actions `ubuntu-latest` CI run `49817778514` passed 110/111 unit tests but failed at `5032 ms` (`TestTimeoutError: Test timed out in 5000ms`) in `tests/acousticStability.test.ts:309` (*keeps sustained-note tracking stable over 500 frames and bounds long multi-engine replay timelines*).
- **Root cause:** Running `@markusstrasser/pitchplease` ONNX neural inference over a 14-second synthetic WAV (`1,206` PitchPlease frames — 4 s C-major triad + 9 s trailing silence) accounted for ~80–85% of test runtime (~2.7–3.5 s in PitchPlease alone and `4.07–4.30 s` total locally on Apple Silicon), leaving less than `1 s` margin below Vitest's default `5000 ms` timeout under parallel CI workers alongside `tests/polyphony.test.ts` and `tests/acousticReliability.test.ts`. In addition, `src/input/replayEngine.ts` ran `estimatePitch` / `detectPolyphonicFrame` on sub-threshold silent windows and lacked cancellation/yield checks in its PitchPlease post-processing loop.
- **Fixes verified:**
  - `src/input/replayEngine.ts`: Added an exact `rms < calibration.thresholdRms` fast path in both the `monophonic-yin` and `dsp-harmonic-salience` replay loops (matching the internal `minRms` early returns in `estimatePitchYinHarmonic` and `detectPolyphonicFrame`), plus `signal?.aborted` checks and 40 ms cooperative `yieldToLoop()` calls inside the `pitchplease-piano` `ppFrames` loop.
  - `tests/acousticStability.test.ts`: Preserved every sustained-note, multi-engine (`> 250` frames + timeline bounding), `AbortSignal`, and `downsampleDiagnosticTimeline` assertion; trimmed unnecessary trailing silence in the 3-engine PitchPlease WAV from `14 s` to `9 s` (`> 250` frames on all 3 engines); added an explicit `14 s` YIN + DSP long-recording performance check (`frameCount > 400`, `computeMsTotal < 1500`); and set an explicit `20_000 ms` timeout on that neural-inference test (isolated runtime dropped to `3,249 ms`, `3,333 ms` for the file; `3,262 ms` inside full parallel `npm test`).

### Song practice & fingering verification summary

- **Shared group-aware synchronization (`src/practice/groups.ts`, `src/ui/pianoGeometry.ts`, `src/ui/PracticeRoll.tsx`, `src/notation/model.ts`, `src/ui/StaffNotation.tsx`, `src/audio/index.ts`):** Verified `buildPracticeTimeline` and `waitTimeline` preserve simultaneous onsets (e.g., Ode to Joy `C3` + `E4` at `t=0`), individual note durations (`4` beats vs `1` beat), rests, overlaps, and sustained accompaniment across playback, falling-note bars, staff notation, and keyboard keys, plus rebased `listen-repeat` phrase chunks and clamped section loops.
- **Practice acceptance & routing (`src/practice/chordFeedback.ts`, `src/practice/groups.ts`, `src/ui/Practice.tsx`):** Verified `SimultaneousChordGate` commits attack IDs only on progression in `advanceGroup()`, accepts sustained accompaniment (`sustainedTailMidis` / `allowedSustainedMidis`) consistently with `evaluateSimultaneousSet`, enforces fresh physical attacks for repeated notes across MIDI carryover and polyphonic mic, resolves the experimental polyphonic mic + `arpeggioFallback` deadlock, and displays matched, missing, incorrect, and sustained notes.
- **Two-hand fingering & repertoire audit (`src/ui/Practice.tsx`, `src/ui/Piano.tsx`, `src/curriculum/catalogue.json`, `src/curriculum/repertoire.ts`, `src/academy/lessons.ts`):** Verified separate L/R fingering and `Press` / `Release & press` / `Hold` / `Release` action panels, universal `showFingers` visibility across `combined`/`staff`/`keyboard` views, unreviewed imported MIDI fingering suppression, and full automated repertoire invariants across all 12 lessons, 17 classic pieces, 12 Academy repertoire pieces, and 30 Academy lessons (keeping `Piano-Lab-3.html` SHA-256 and all 30 audio samples unchanged).

---

## Acoustic Recognition Reliability & Diagnostics milestone — 2026-12-04

Final verification: 2026-12-07. Production build (`npm run build`): **PASS** (`tsc --noEmit --incremental false` 0 errors; `dist/index.html` 0.42 kB, `dist/assets/index-DWBqC_RA.js` 671.62 kB / 204.74 kB gzip, lazy `dist/assets/vexflow-Dj39SHgN.js` 1,393.36 kB; **0** `.bin` PitchPlease model weights emitted in `dist/`). Vitest (`npm test`): **101/101 passed** across 9 files (`tests/acousticStability.test.ts` 6/6, `tests/acousticReliability.test.ts` 5/5 + all 90 existing tests). Playwright (`npm run test:e2e`): **52/52 passed** (26 Desktop Chrome, 26 iPhone 13 Chromium emulation, including `tests/e2e/stability.spec.ts`). Live Vite dev-server verification (2026-12-04): **PASS** (continuous 72.9 s headless Chromium real-time Acoustic Diagnostics run with mock microphone across 16 engine-switching & recording cycles recorded `Main-frame navigations: 1`, `PageErrors: 0`, `ConsoleErrors: 0`, and zero spurious Vite restarts). **Physical acoustic piano + Mac microphone recordings remain to be captured by the user using the Guided Benchmark tool; synthetic/mocked checks do not substitute for live physical-piano calibration.**

### Stability & white-screen root causes fixed & verified

- **macOS iCloud Drive reload/restart storm & blocking dev asset middleware (`vite.config.ts`):** When running from iCloud-synced folders (`~/Desktop`), FSEvents metadata touches (`ctime`/`xattr` without content change) triggered repeated Vite `tsconfig.json` cache clears, `vite.config.ts` server restarts, and transient `HTTP 500` errors mid-session, while blocking `readFileSync()` in `pitchpleaseDevPlugin` stalled Vite if `piano.bin` had evicted blocks. Switched dev file watching to Chokidar polling (`usePolling: true, interval: 1000`) with build/test/prototype ignores and converted `pitchpleaseDevPlugin` to non-blocking `node:fs/promises` reads with dev caching.
- **AudioWorklet & disconnect lifecycle hazards (`src/input/recorder.ts`, `src/input/microphone.ts`, `src/audio/index.ts`):** Cached `"piano-lab-pcm-recorder"` registration per `AudioContext` via `WeakMap` (preventing `NotSupportedError` on repeated recordings), scoped `LocalAudioRecorder` nodes and cleanup to `CaptureNodeHandle` ownership per `startGeneration` so stale delayed `addModule` resolves/rejections cannot disconnect a newer session, added `"stop"` shutdown inside the worklet, capped live recordings at `120 s` (`DEFAULT_MAX_RECORDING_SECONDS`), handled `MediaStreamTrack` `"ended"` disconnections gracefully, guaranteed single-teardown `stopDetectorOnce` on superseded PitchPlease starts, and guarded closed `AudioContext` teardown.
- **Real-time render pressure, unbounded logs/timelines & async races (`src/ui/useInstruments.tsx`, `src/ui/AcousticDiagnostics.tsx`, `src/input/replayEngine.ts`):** Throttled UI telemetry state updates (`~80 ms` in `useInstruments`, `~100–120 ms` / `50 ms` canvas in `AcousticDiagnostics`) while keeping `onFrame`/`onPolyphonicFrame` gating synchronous, fixed initial `useInstruments` engine/mode alignment on Diagnostics mount, preserved partial live recordings, diagnostic entries, and guided benchmark recordings + expected events on unmount into `diagnosticsSessionStore`, capped live recorded entries (`4000`) and replay timelines (`DEFAULT_MAX_TIMELINE_ENTRIES = 4000` via `downsampleDiagnosticTimeline`), added `AbortSignal` cancellation + 40 ms cooperative yielding during multi-engine replay, and eliminated stale guided-benchmark closures and double-stop races.
- **Error recovery & recording preservation (`src/ui/ErrorBoundary.tsx`, `src/input/diagnosticsSessionStore.ts`, `src/main.tsx`, `src/App.tsx`, `src/i18n/index.ts`):** Added app- and section-level React Error Boundaries surfacing exact diagnostics, view/home/reload recovery actions, and one-click WAV download from `diagnosticsSessionStore` when recoverable audio exists, plus non-string guarding in `translate()`.
- **Stability regression suites (`tests/acousticStability.test.ts`, `tests/e2e/stability.spec.ts`):** Verified repeated worklet start/stop caching & 120 s cap enforcement, two-`AudioContext` delayed `addModule` race isolation (resolve & reject), `AudioWorklet` init failure fallbacks, rapid DSP↔PitchPlease switching, unexpected mic track `"ended"` disconnect preserving partial recordings, partial live and guided recording recovery & export across unmount/navigation, 500-frame sustain stability, 10–14 s WAV bounded replay + `AbortSignal` cancellation, page switches mid-recording and mid-replay, and `ErrorBoundary` recovery rendering.

### Pipeline root causes fixed & verified

- **Sustained single key advancing multiple target groups:** Separated physical note tracking (`PolyphonicNoteTracker` monotonic `attackId` in `src/input/polyphonicDsp.ts`) from exercise progression (`SimultaneousChordGate.advanceGroup()` in `src/practice/chordFeedback.ts`, `src/ui/Practice.tsx`, `src/ui/Chords.tsx`). Removed `clearPolyphonicDetections(true)` tracker resets on group transitions and switched `Practice.tsx`/`Chords.tsx` to synchronous `useInstruments` per-frame callbacks (`onPolyphonicFrame`) so 11.6 ms PitchPlease frames are never dropped. Regression tests verify a continuous sustained C4 cannot complete 4 repeated C4 targets under DSP, PitchPlease, AttackGate, or Lesson 01 browser E2E, while 4 genuinely separated attacks pass (`tests/acousticReliability.test.ts`, `tests/e2e/diagnostics.spec.ts`).
- **Metronome blocking erasing sustain history:** Reduced `PianoAudio` default metronome mute window from `150 ms` to configurable `55 ms` (plus `0 ms` headphone mode in `src/audio/index.ts` and `src/ui/MicCalibrationPanel.tsx`), and updated `MicrophoneInput` (`src/input/microphone.ts`) so `"metronome"` pauses onset detection without resetting `PolyphonicNoteTracker` or `AttackGate` (while `"playback"` still resets trackers cleanly).
- **Decaying tail dilution, false releases & soft-note RMS rejections:** Separated consumed/previous-note sustained tails (`sustainedTailMidis`) from newly struck extras (`freshExtraMidis`) in `SimultaneousChordGate`, computed `targetAvgConfidence` on matched targets only, added `minReleaseMs` alongside `minReleaseFrames`, added configurable PitchPlease RMS gating + high-confidence bypass, and moved all thresholds into persistent `pianolab:recognition-config:v1` settings (`src/input/recognitionConfig.ts`).
- **Acoustic Diagnostics & Guided Real-Piano Benchmark (`src/ui/AcousticDiagnostics.tsx`, `src/input/recorder.ts`, `src/input/guidedBenchmark.ts`, `src/input/replayEngine.ts`):** Added live signal/RMS/clipping waveform scope, raw predictions, onset/release events, exact rejection reasons, selected vs active engine status pills, live threshold controls, 7 guided real-piano test protocols (`sustained-single`, `repeated-notes`, `scales-asc-desc`, `dynamics-p-mf-f`, `simultaneous-chords`, `background-silence`, `sustain-pedal`), consent-gated local WAV/JSON/CSV recording & export, and reproducible multi-engine replay across Monophonic YIN, DSP Polyphonic, and dev-only PitchPlease.

---

## Piano Academy V1 milestone — 2026-12-03

Final verification: 2026-12-03. Dependency install: **`npm ci` PASS** (`added 51 packages, found 0 vulnerabilities`). Production build: **PASS** with lazy-loaded VexFlow code splitting (`dist/index.html` 0.42 kB, `dist/assets/index-DycZlPmu.css` 28K, initial `dist/assets/index-CGKIjWQ0.js` **571K**, async `dist/assets/vexflow-Dj39SHgN.js` **1.3M**; **0** `.bin` files emitted in `dist/`). Vitest: **90/90 passed** across 7 files (`tests/academy.test.ts` 21/21, `tests/adapters.test.ts` 10/10, + all 59 existing tests). Playwright: **42/42 passed** (21 desktop Chrome, 21 iPhone-sized Chromium). **Physical acoustic piano + Mac microphone hardware, hardware Web MIDI keyboards, and physical iPhone Safari remain untested.**

### Summary of Academy V1 coverage verified

- **Standard musical notation (`src/notation/model.ts`, `src/ui/StaffNotation.tsx`):** Verified treble/bass/grand-staff clef inference, key-signature sharp/flat VexFlow mapping, cross-bar sustained note ties (`tieToNext` / `tieFromPrev`), overlapping same-hand duration clamping without bar tick overflow, dotted durations and rest decomposition, lazy-loaded VexFlow 5 SVG engraving (`[data-testid="staff-notation-svg"]`) with `StaveTie` rendering, chronological repeated-note playback highlighting, and clean desktop/mobile viewport fit across `combined`, `staff`, and `keyboard` Practice views.
- **First-class simultaneous note groups & practice modes (`src/practice/groups.ts`, `src/ui/Practice.tsx`):** Verified `NoteGroup` simultaneous onset grouping, MIDI `onHeld`-before-`onNote` ordering and simultaneous held-chord acceptance vs extra/wrong rejections, mixed single-note + chord execution under experimental polyphonic mic mode without stalling, anti-skip group/loop/partial-hand/incomplete-phrase safeguards, simultaneous two-hand demonstration playback (`playbackEvents(..., false)`), Wait mode never awarding rhythm mastery (`rhythmAccuracy === null`), shared metronome clock + count-in onset-timestamp Rhythm mode separating `pitchAccuracy` from `rhythmAccuracy`, arpeggio separation from simultaneous chord mastery, Listen-and-Repeat phrase chunking, and slow-tempo scaling (`%60`–`%100`).
- **Curriculum, chord theory & repertoire (`src/academy/`, `src/curriculum/repertoire.ts`, `src/ui/ChordBuilder.tsx`):** Verified preservation of all 12 prototype technique lessons, 17 prototype songs, and 8 prototype chord lessons; 12 Academy modules (Modules 1–6 active with 30 interactive lessons, Modules 7–12 explicitly `"planned"` with 0 placeholder lessons and non-completable UI); unguided chord builder without pre-highlighted answer keys (flagging `assisted` if revealed); multi-step `aggregateStepAssessments()` gating & preserving earliest/weakest step evidence; and all 12 Academy repertoire pieces with `Original (Piano Lab)` or `Public Domain` licenses and provenance.
- **Placement, adaptive skills, persistence & i18n (`src/academy/adaptive.ts`, `src/persistence/index.ts`, `src/i18n/academy.en.json`):** Verified 8-item optional placement scoring (capped baseline <= 45% without real practice), weighted 8-skill mastery separation (`self` < assisted/arpeggio & experimental acoustic < `screen` < unassisted `midi`; `rhythm` only updated when `rhythmAccuracy !== null`), spaced-repetition daily recommendations, backward-compatible `pianolab:progress:v1` backups (including `stepResults`), and complete Turkish/English dictionary coverage + E2E reload persistence and mobile layout (`scrollWidth <= innerWidth`).

---

## Experimental Polyphonic Acoustic Recognition milestone (Issue #2) — 2026-12-03

Final verification: 2026-12-03. Production build: **PASS** (`dist/assets/index-Be_hK5KK.js` 389.23 kB / 120.38 kB gzip; **0** `.bin` model weights or PitchPlease chunks emitted in `dist/`, and the PitchPlease selector is hidden in production builds via `import.meta.env.DEV`). Vitest: **67/67 passed** across 6 files. Playwright: **30/30 passed** (15 desktop Chrome, 15 iPhone-sized Chromium). Benchmarks: **PASS** (`npm run benchmark:polyphony` -> `docs/POLYPHONIC-BENCHMARK.json`).
Monophonic `yin-harmonic` remains the default detector; built-in DSP (`dsp-harmonic-salience`) is the default opt-in experimental polyphonic engine, with optional local PitchPlease `3.1.0` (`pitchplease-piano`) excluded from public production builds until redistribution rights are clarified. **Physical acoustic piano + Mac microphone hardware and real iPhone Safari remain untested.**

### Reproducible Head-to-Head Benchmark (`npm run benchmark:polyphony` -> `docs/POLYPHONIC-BENCHMARK.json`)

Evaluated across identical fixtures under equivalent onset-tracking (`PolyphonicNoteTracker`) and shared simultaneous chord acceptance rules (`DEFAULT_CHORD_GATE_OPTIONS` in `SimultaneousChordGate`: `>= 2` hold frames, `>= 45 ms` hold duration, `onsetSpreadMs <= 220 ms`, freshness relative to exercise transitions). `offlineDetectionLatency` measures window+hop+gate stabilization only and excludes hardware microphone/OS audio driver latency. Per-frame `Compute p50/p95` is measured only for streaming frame detectors; batch `pitchplease-piano` reports `n/a (batch)` alongside measured `Mean ms/frame` and `CPU % RT`.

| Source | Detector | Note P / R / F1 | Oct Err | Exact Chord Acc | Chord F1 | False Chord Acc | CPU % RT | Mean ms/frame | Compute p50/p95 (ms) | Offline Latency p50/p95 (ms) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Synthetic (8 recs, 98 notes, 32 chords, 4 neg tests) | `monophonic` | 28.9% / 11.2% / 0.161 | 48.6% | 25.0% (8/32) | 0.244 | 0/4 (0%) | 2.19% | 0.667 | 0.834 / 1.068 | 95.3 / 110.3 |
| Synthetic (8 recs, 98 notes, 32 chords, 4 neg tests) | `experimental-polyphonic` (DSP) | **68.8% / 96.9% / 0.805** | 0.0% | **87.5% (28/32)** | **0.884** | **0/4 (0%)** | **2.85%** | **0.868** | **0.968 / 1.724** | 65.3 / 115.3 |
| Synthetic (8 recs, 98 notes, 32 chords, 4 neg tests) | `pitchplease-piano` | 45.2% / 100.0% / 0.623 | 0.0% | 46.9% (15/32) | 0.470 | **0/4 (0%)** | 29.00% | 3.368 | `n/a (batch)` | **47.3 / 86.7** |
| SoundFont (TimGM6mb, 4 recs, 47 notes, 14 chords, 4 neg tests) | `monophonic` | 30.0% / 12.8% / 0.179 | 42.1% | 28.6% (4/14) | 0.308 | 0/4 (0%) | 1.92% | 0.582 | 0.834 / 1.227 | 120.3 / 140.3 |
| SoundFont (TimGM6mb, 4 recs, 47 notes, 14 chords, 4 neg tests) | `experimental-polyphonic` (DSP) | **75.8% / 100.0% / 0.862** | 0.0% | 92.9% (13/14) | 0.923 | **0/4 (0%)** | **1.97%** | **0.598** | **0.849 / 1.197** | 105.3 / 142.3 |
| SoundFont (TimGM6mb, 4 recs, 47 notes, 14 chords, 4 neg tests) | `pitchplease-piano` | 67.1% / 100.0% / 0.803 | 0.0% | **100.0% (14/14)** | **1.000** | **0/4 (0%)** | 27.05% | 3.143 | `n/a (batch)` | **74.0 / 84.0** |
| Real physical piano WAVs | — | **0 recordings** | — | **UNTESTED** | — | — | — | — | — | — |

### Improvements & Regression Coverage Verified

- **DSP range & polyphony (`src/input/polyphonicDsp.ts`):** Expanded from MIDI `24–96` / `maxPolyphony = 4` to full 88-key `21–108` (`A0..C8`) / `maxPolyphony = 6`, fixed sub-octave fundamental guard (`p1 >= 0.025 * globalPeak`), lowered residual energy floor (`1.5%`), and suppressed global-RMS re-attack false triggers when a new voice enters (`PolyphonicNoteTracker`).
- **Simultaneous chord gate (`src/practice/chordFeedback.ts`, `src/ui/Chords.tsx`):** Replaced single-frame chord matches with `SimultaneousChordGate` (`DEFAULT_CHORD_GATE_OPTIONS`), requiring multi-frame holds (`>= 2` frames / `>= 45 ms`), `onsetSpreadMs <= 220 ms`, and fresh onsets after exercise/step transitions.
- **Live AudioWorklet lifecycle & onset parity (`src/input/microphone.ts`):** Kept `dsp-harmonic-salience` as default experimental engine; optional PitchPlease receives `MicrophoneInput`'s stream without taking ownership, feeds `PolyphonicNoteTracker` directly per `onNotes` callback (~11.6 ms cadence) with live RMS telemetry, cancels safely when stopped mid-async init, ignores stale callbacks, and gates out ambient calibration and speaker playback.
- **Regression tests (`tests/polyphony.test.ts`, `tests/adapters.test.ts`, `tests/e2e/polyphony.spec.ts`):** Covered A0/C8 bounds, 5-note voicings, incorrect chords (`Cm` vs `C`), extra notes (`C+E+F+G`), wrong-octave chords, slow overlapping arpeggios, repeated chord re-attacks, stale transition tails, offline PitchPlease `analyze()`, batch benchmark metric invariants (`null` percentiles + finite mean ms/frame), live PitchPlease stream ownership / async cleanup / stale-callback suppression / async-init temporary-DSP preservation / direct onset feeding, `PianoAudio` pending-decode same-note retriggering & early-release damping, AudioWorklet-unavailable DSP fallback, and E2E transition/locale/zero-remote-request checks.

### Status against Issue #2 acceptance gates & remaining hardware validation

- **Note F1 >= 0.85 on labeled real-piano chord set:** **UNTESTED** (`0` labeled real-piano recordings supplied; offline TimGM6mb SoundFont achieved `0.862` Note F1 / `92.9%` exact chords with default DSP and `0.803` Note F1 / `100.0%` exact chords with optional `pitchplease-piano`).
- **p95 latency < 200 ms on target hardware:** Offline detection p95 is `142.3 ms` (DSP) and `84.0 ms` (`pitchplease-piano`) on SoundFont fixtures; end-to-end physical Mac microphone + OS audio driver latency remains **UNTESTED**.
- **Physical hardware checks required before merging out of experimental status:** Collect consented real-piano WAV recordings on target Mac hardware (`benchmarks/recordings/polyphonic/`) across registers, soft/medium/loud dynamics, sustain tails, and room noise, plus manual Chrome/macOS and iPhone Safari HTTPS testing ([MANUAL-TESTS.md](MANUAL-TESTS.md)).

---

## Acoustic Piano Recognition & Realistic Playback milestone — 2026-12-02

Final verification: 2026-12-02. Production build: **PASS**. Vitest: **49/49 passed** across 5 files. Playwright: **28/28 passed** (14 desktop Chrome, 14 iPhone-sized Chromium). Acoustic benchmark: **PASS** (`npm run benchmark`).
No experimental polyphonic detector is enabled by default. **Physical acoustic piano + Mac microphone hardware remains untested.**

### Summary of changes verified

- **Calibration & persistence (`src/input/calibration.ts`):** Input device selection, robust median/p75 ambient noise measurement, adaptive threshold calculation, clipping and input quality classification (`silent`, `too-quiet`, `good`, `clipping`, `noisy`, `blocked`), A4 tuning reference clamping (`415–466 Hz`), and strict versioned local storage at `pianolab:mic-calibration:v1`. Calibration strictly collects RMS only (`calibrateAmbient()`) and never advances exercises.
- **Single-note DSP (`src/input/pitch.ts`):** Full-rate FFT-accelerated `yin-harmonic` (default) and `mpm` detectors alongside `yin-legacy` for side-by-side comparison. Spectral isolated-peak harmonic disambiguation resolves weak-fundamental bass octave-up errors while guarding against short-lag (C8) and leakage-induced octave-down errors.
- **Onset/release & interference (`src/input/microphone.ts`, `src/audio/index.ts`):** 4096-sample analysis window (~85.3 ms at 48 kHz) at 30 ms hop, decay-valley tracking for repeated notes over sustain tails, adaptive release thresholds, 600 ms clipping hold, and separate playback/live-voice vs metronome blocking (`getBlockReason()`) that resets gate/spectrum state on unblock.
- **Realistic key press/release, sustain & Free Play (`src/audio/index.ts`, `src/input/midi.ts`, `src/ui/Piano.tsx`, `src/ui/useInstruments.tsx`, `src/ui/FreePlay.tsx`):** `noteOn()`/`noteOff()` with natural sample decay while held and register-aware damping on release, simultaneous multi-key support, pointer-down/pointer-up touch & mouse support, spacebar & MIDI CC64 sustain pedal, MIDI velocity scaling (no simulated computer-keyboard velocity), early-release handling before async sample decode completes, blur/visibility/page-switch stuck-note protection, and a dedicated bilingual Free Play mode.
- **Polyphonic research & interface (`src/input/polyphony.ts`, `docs/POLYPHONIC-RESEARCH.md`):** Modular `PitchDetector` interface with `MonophonicPitchDetector` as default and an unvalidated `ExperimentalPolyphonicDetector` scaffold strictly marked `experimental: true` and `verified: false`.
- **Benchmark corrections (`src/input/benchmark.ts`, `scripts/benchmark-acoustic.mjs`):** Strictly causal two-pass matching (`onsetToleranceBeforeMs = 0`, exact-pitch pass before wrong-pitch pass), distinct `onsetPitchAccuracy`, `eventPrecision`, `eventRecall`, and `spuriousFalsePositives`, explicit `offlineDetectionLatency` naming, and both matched-frame (4096/30ms) and production-pipeline (8192/65ms vs 4096/30ms) suites.

### Reproducible Acoustic Benchmark (`npm run benchmark` -> `docs/ACOUSTIC-BENCHMARK.json`)

Evaluated across offline suites kept strictly separate, plus a local WAV recording directory (`benchmarks/recordings/`, currently **0** real-piano WAV recordings):

#### 1. Matched-frame algorithm comparison (identical 4096-sample window, 30 ms hop)

| Source | Algorithm | Onset Acc | Event Prec | Event Recall | Octave Err | Missed | Dupes | Spurious FP | Compute p50/p95 (ms) | Offline Latency p50/p95 (ms) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Synthetic (26 notes) | `yin-legacy` | 96.0% | 96.0% | 92.3% | 0.0% | 1 | 0 | 0 | 0.247 / 0.319 | 85.333 / 115.333 |
| Synthetic (26 notes) | `mpm` | 100.0% | 100.0% | 73.1% | 0.0% | 7 | 0 | 0 | 0.537 / 0.769 | 85.333 / 109.333 |
| Synthetic (26 notes) | `yin-harmonic` | 100.0% | 100.0% | 96.2% | 0.0% | 1 | 0 | 0 | 0.857 / 1.138 | 85.333 / 115.333 |
| SoundFont (24 notes) | `yin-legacy` | 91.7% | 75.9% | 91.7% | 4.2% | 0 | 0 | 5 | 2.449 / 2.610 | 142.143 / 226.282 |
| SoundFont (24 notes) | `mpm` | 86.4% | 73.1% | 79.2% | 4.5% | 2 | 0 | 4 | 0.506 / 0.554 | 131.043 / 266.882 |
| SoundFont (24 notes) | `yin-harmonic` | 95.8% | 79.3% | 95.8% | 0.0% | 0 | 0 | 5 | 0.504 / 0.905 | 137.574 / 216.692 |

#### 2. Production-pipeline comparison (legacy 8192/65ms vs new 4096/30ms)

| Source | Pipeline | Onset Acc | Event Prec | Event Recall | Octave Err | Missed | Dupes | Spurious FP | Compute p50/p95 (ms) | Offline Latency p50/p95 (ms) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Synthetic (26 notes) | `yin-legacy` (8192/65ms) | 96.0% | 96.0% | 92.3% | 0.0% | 1 | 0 | 0 | 0.684 / 0.741 | 145.667 / 179.917 |
| Synthetic (26 notes) | `yin-harmonic` (4096/30ms) | 100.0% | 100.0% | 96.2% | 0.0% | 1 | 0 | 0 | 0.828 / 0.949 | 85.333 / 115.333 |
| SoundFont (24 notes) | `yin-legacy` (8192/65ms) | 90.0% | 75.0% | 75.0% | 5.0% | 4 | 1 | 3 | 5.557 / 5.831 | 238.866 / 364.856 |
| SoundFont (24 notes) | `yin-harmonic` (4096/30ms) | 95.8% | 79.3% | 95.8% | 0.0% | 0 | 0 | 5 | 0.504 / 0.924 | 137.574 / 216.692 |

#### 3. Real acoustic piano WAV recordings

- **0 recordings evaluated.** No physical piano WAV recordings were supplied or committed. Never extrapolate synthetic or SoundFont metrics to live room acoustics or real microphone hardware.

### Limitations, assumptions, and unresolved issues

- **Overlapping sustain tails:** In `sf-overlapping-tails` (where notes overlap for ~700 ms at 600 ms spacing), all monophonic estimators produce wrong-pitch/spurious detections during multi-note overlap because simultaneous notes violate monophony.
- **Very quiet bass below threshold:** Notes whose RMS falls below `thresholdRms` (default `0.007`) are intentionally gated as silence/ambient noise; quiet rooms should run ambient noise calibration to lower the threshold when appropriate.
- **Offline detection latency vs real microphone latency:** `offlineDetectionLatency` in `ACOUSTIC-BENCHMARK.json` measures only analysis window + hop + gate stabilization from labeled WAV onset; real microphone + OS audio driver + `AnalyserNode` buffer latency adds on top in live hardware use and remains unmeasured.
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
