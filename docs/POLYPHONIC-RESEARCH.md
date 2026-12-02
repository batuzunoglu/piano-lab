# Polyphonic Acoustic Piano Recognition — Research, PitchPlease Evaluation & Decision

**Status:** Two opt-in experimental polyphonic engines are implemented (`pitchplease-piano` preferred default in experimental chord mode, with zero-dependency `dsp-harmonic-salience` as selectable low-CPU option and automatic runtime fallback). Monophonic `yin-harmonic` remains the default detector for all standard lessons and pieces. **Physical acoustic piano + Mac microphone and real iPhone Safari hardware remain untested (`0` real-piano WAVs).**

---

## 1. Problem Constraints in Piano Lab

- **Local-first & zero backend:** Microphone audio must never leave the device. All DSP or inference must run inside Chrome on macOS and Safari on iOS.
- **Offline operation:** Models and weights must bundle locally with no paid APIs or external runtime fetches.
- **Low latency for practice:** Interactive wait-mode feedback targets <120 ms algorithmic detection latency.
- **Chord safety:** Must never auto-complete chords from a single glitchy frame, lingering sustain tails from prior steps, or slow sequential arpeggios.
- **Licensing:** Must remain compatible with local-first open distribution and clearly document any third-party weight provenance gaps.

---

## 2. Candidate Approaches Compared

| Approach | Accuracy Potential (Piano Chords) | Compute & Memory | Offline Latency | Added Dependency / Asset Footprint | Offline Support | License Notes |
| --- | --- | --- | --- | --- | --- | --- |
| **1. Built-in Harmonic Salience DSP (`dsp-harmonic-salience`)** | High Note F1 on clean TimGM6mb (`0.862`), good chord accuracy (`92.9%` SF, `87.5%` synth), struggles slightly more on dense 6-note octave collisions | Very low (`~2.0–2.7%` real-time CPU, `<1.5 ms` p95/hop) | 65–142 ms | **0 KB** external (`src/input/polyphonicDsp.ts`) | Native | 100% original code |
| **2. PitchPlease v3.1.0 `piano` (`pitchplease-piano`)** | Highest SoundFont exact chord accuracy (**100%**, `14/14`) & extreme registers (`A0..C8` / 6-note voicings), extra onset bursts lower Note Precision (`67.1%` SF -> `0.803` Note F1) | Moderate (`~27.4–27.8%` real-time CPU in Node; upstream reports 12–20% in Chrome AudioWorklet SIMD, 57% in WebKit WASM) | **47–87 ms** (23 ms lookahead + 11.6 ms hop) | `+32.96 KB` pkg JS (`41.45 kB` lazy chunk) + `643.4 KB` local assets (`worklet.js`, WASM, `piano.bin`) | Local via `assetBaseUrl` (`./pitchplease/`) | `package.json` & `README.md` declare **MIT**; upstream GitHub repo lacks a root `LICENSE` file and `engine/vendor.json` cites MAESTRO-trained weights (`weights-bp8LR1`) with no separate weight-license file |
| **3. Template-Based NMF** | Moderate (timbre-dependent unless calibrated per piano) | Low–Moderate | 60–120 ms | ~50–300 KB | Native | TimGM6mb GPL-2 boundary if derived from repo samples |
| **4. Generic `onnxruntime-web` AMT (Basic Pitch / Onsets & Frames)** | Moderate–High | High (~10–25 ms/hop WASM/WebGPU) | 150–350 ms | ~5–15 MB WASM + weights | Bundles locally | Apache-2.0 / MIT |

---

## 3. PitchPlease (`@markusstrasser/pitchplease@3.1.0`) Audit

### API & Offline Browser Integration
- **Zero transitive dependencies:** Confirmed in `package.json` (`added 1 package` on install).
- **API surface (`pitchplease.d.ts`):**
  - Live mode: `create({ model: 'piano', assetBaseUrl, onNotes, onError })`, starting on an existing `MediaStream` via `detector.start(stream)` so Piano Lab's selected `deviceId`, ambient calibration isolation, RMS/clipping telemetry, and speaker-playback blocking stay unified.
  - Offline benchmark mode: `analyze(samples, sampleRate, { model: 'piano' })` works natively in Node v22.14.0 without Web Audio or network access.
- **Fully offline Vite bundling (`vite.config.ts`):**
  - Rather than allowing default CDN/relative fetches or breaking Vite `optimizeDeps` `import.meta.url` resolution, `optimizeDeps.exclude` skips pre-bundling `@markusstrasser/pitchplease`, `assetBaseUrl` points to `./pitchplease/`, and `pitchpleaseAssetsPlugin` serves/copies only the 4 required files (`engine/worklet.js`: 48,396 B, `engine/incport.wasm`: 18,860 B, `engine/incport-relaxed.wasm`: 18,382 B, `models/piano.bin`: 557,768 B; total **643,406 B**). Zero external network requests occur at runtime.

### Licensing & Provenance Findings
- `node_modules/@markusstrasser/pitchplease/package.json` (`"license": "MIT"`) and `README.md` state **MIT** licensing.
- Upstream GitHub metadata (`markusstrasser/pitchplease`, queried 2026-12-02) returns `"license": null` because the repository does not contain a root `LICENSE` file.
- `engine/vendor.json` documents that `models/piano.bin` (revision `28bf7933b9c5`) is a streaming Basic-Pitch-style CQT+CNN head vendored from `pitchtest/web/weights-bp8LR1` and fine-tuned on MAESTRO piano excerpts (`pianoF1: 0.729`, `latencyMs: 40`), with no separate weight-license or dataset-attribution file included. Downstream redistribution should preserve MIT attribution and track upstream license clarification.

---

## 4. Head-to-Head Benchmark Comparison (`npm run benchmark:polyphony` -> `docs/POLYPHONIC-BENCHMARK.json`)

Both polyphonic detectors (plus the `monophonic` baseline) were evaluated under **identical recordings and equivalent acceptance rules**: RMS silence gating, `PolyphonicNoteTracker` onset-time tracking (ignoring global-RMS spikes caused by new voices joining an arpeggio), and `SimultaneousChordGate` (`>= 2` hold frames, `onsetSpreadMs <= 220 ms`, freshness relative to exercise transitions).

| Source | Detector | Note P / R / F1 | Oct Err | Exact Chord Acc | Chord F1 | False Chord Acc | CPU % RT | Compute p50/p95 (ms) | Offline Latency p50/p95 (ms) | Extra Offline Footprint |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Synthetic (8 recs, 98 notes, 32 chords, 4 neg tests) | `monophonic` | 28.9% / 11.2% / 0.161 | 48.6% | 25.0% (8/32) | 0.244 | 0/4 (0%) | 2.22% | 0.856 / 1.050 | 95.3 / 110.3 | 0 KB |
| Synthetic (8 recs, 98 notes, 32 chords, 4 neg tests) | `experimental-polyphonic` (DSP) | **68.8% / 96.9% / 0.805** | 0.0% | **87.5% (28/32)** | **0.884** | **0/4 (0%)** | **2.72%** | **0.983 / 1.512** | 65.3 / 115.3 | **0 KB** |
| Synthetic (8 recs, 98 notes, 32 chords, 4 neg tests) | `pitchplease-piano` | 45.2% / 100.0% / 0.623 | 0.0% | 75.0% (24/32) | 0.760 | **0/4 (0%)** | 27.75% | 3.208 / 3.465 | **47.3 / 86.7** | +41.45 KB chunk + 643.4 KB assets |
| TimGM6mb SoundFont (4 recs, 47 notes, 14 chords, 4 neg tests) | `monophonic` | 30.0% / 12.8% / 0.179 | 42.1% | 28.6% (4/14) | 0.308 | 0/4 (0%) | 1.80% | 0.841 / 1.151 | 120.3 / 140.3 | 0 KB |
| TimGM6mb SoundFont (4 recs, 47 notes, 14 chords, 4 neg tests) | `experimental-polyphonic` (DSP) | **75.8% / 100.0% / 0.862** | 0.0% | 92.9% (13/14) | 0.923 | **0/4 (0%)** | **2.04%** | **0.885 / 1.237** | 105.3 / 142.3 | **0 KB** |
| TimGM6mb SoundFont (4 recs, 47 notes, 14 chords, 4 neg tests) | `pitchplease-piano` | 67.1% / 100.0% / 0.803 | 0.0% | **100.0% (14/14)** | **1.000** | **0/4 (0%)** | 27.44% | 3.134 / 3.372 | **74.0 / 84.0** | +41.45 KB chunk + 643.4 KB assets |
| Real physical piano WAVs | — | **0 recordings** | — | **UNTESTED** | — | — | — | — | — | — |

---

## 5. DSP Improvements & Decision

### Fixed DSP & Chord-Acceptance Limitations
1. **Full 88-key MIDI range (`21–108`):** Expanded `detectPolyphonicFrame` from `24–96` to `21–108` (`A0 = 27.5 Hz` through `C8 = 4186 Hz`) with `nyquist = sampleRate * 0.48`, sub-octave fundamental floor guards (`p1 >= 0.025 * globalPeak`), and Hann main-lobe neighbor filtering in the sub-36 bass register.
2. **Higher default polyphony (`maxPolyphony = 6`):** Increased default voices from `4` to `6`, lowered residual spectral energy cutoff from squared-magnitude `5%` to `1.5%`, and allowed genuine doubled octaves/12ths when residual higher-harmonic support confirms an independent note.
3. **Multi-frame & Simultaneous-Onset Chord Acceptance (`SimultaneousChordGate`):** Replaced single-frame exact matches in `Chords.tsx` with `SimultaneousChordGate`, requiring `>= 2` consecutive matching frames held for `>= 50 ms`, zero extra/missing notes, and all note `onsetMs` within `220 ms` (`arpeggio-spread` rejection).
4. **Arpeggio / Sustain-Tail / Stale-Transition Protection:** Fixed `PolyphonicNoteTracker` so global RMS increases caused by a newly entering voice do not overwrite earlier voices' `onsetMs`, and wired exercise/step transitions in `Chords.tsx` to update `SimultaneousChordGate.reset(performance.now())` without wiping active ring timestamps (`stale-notes` rejection).

### Selection Rationale & Safari/iOS Feasibility
- **Preferred experimental polyphonic engine (`pitchplease-piano`):** Achieves **100% (`14/14`) exact chord accuracy** on TimGM6mb SoundFont fixtures, lowest offline latency (**74 / 84 ms** p50/p95 SoundFont), stronger noisy-dynamics resilience (`0.649` vs `0.536` DSP), and better 6-note / extreme-register coverage (`5/6` vs `3/6`), with **0/4** false chord acceptances.
- **Preserved fallback (`dsp-harmonic-salience`):** Achieves **higher overall Note F1** (`0.862` vs `0.803` SoundFont; `0.805` vs `0.623` synthetic) due to fewer spurious attack onsets, runs at **`~2.0–2.7%` CPU** (~12× lighter than `pitchplease-piano`), requires **0 KB** external weights/worklets, and avoids WebKit/Safari AudioWorklet WASM overhead (`57%` reported by PitchPlease on desktop Safari M3 Pro). Therefore, `MicrophoneInput` exposes both engines in settings when experimental mode is active and automatically falls back to `dsp-harmonic-salience` whenever `AudioWorklet`/WASM/model loading is unavailable.
- **Default practice safety:** Monophonic `yin-harmonic` remains the default detector for all lessons and songs; `experimental-polyphonic` remains opt-in (`verified: false`) until real physical piano WAV recordings are collected and measured.
