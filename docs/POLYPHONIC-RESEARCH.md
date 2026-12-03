# Polyphonic Acoustic Piano Recognition — Research, PitchPlease Evaluation & Decision

**Status:** Built-in zero-dependency DSP (`dsp-harmonic-salience`, `src/input/polyphonicDsp.ts`) is the **default** opt-in experimental polyphonic engine until labeled real acoustic piano recordings establish a clear winner. `@markusstrasser/pitchplease@3.1.0` (`pitchplease-piano`) is kept strictly **optional** for local development/benchmarking, and its `.bin` model weights are excluded from public production `dist/` builds until upstream redistribution rights are clarified. Monophonic `yin-harmonic` remains the sole default for all standard lessons and pieces. **Physical acoustic piano + Mac microphone and real iPhone Safari hardware remain untested (`0` real-piano WAVs).**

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
| **1. Built-in Harmonic Salience DSP (`dsp-harmonic-salience`, default experimental)** | Highest overall Note F1 on synthetic (`0.805`) and TimGM6mb SoundFont (`0.862`), `87.5%` synth / `92.9%` SoundFont exact chords | Very low (`~2.0–2.9%` real-time CPU, `0.60–0.87 ms` mean / `<1.7 ms` p95 per hop) | 65–142 ms | **0 KB** external (`src/input/polyphonicDsp.ts`) | Native | 100% original code |
| **2. PitchPlease `3.1.0` `piano` (`pitchplease-piano`, optional local)** | `100%` (`14/14`) SoundFont exact chords & strong on 6-note/noisy textures, lower Note F1 (`0.803` SF, `0.623` synth) and `46.9%` synth chord accuracy with 45 ms hold gate due to onset transients | Moderate (`~27.1–29.0%` real-time CPU in Node, `3.1–3.4 ms` mean/frame; upstream reports 57% in WebKit AudioWorklet WASM) | **47–87 ms** (23 ms lookahead + 11.6 ms hop) | `+32.96 KB` pkg JS + `643.4 KB` external assets (**excluded from `dist/`**)| Local dev only (`/pitchplease/`) until redistribution rights clarified | `package.json` & `README.md` declare **MIT**; upstream GitHub repo lacks a root `LICENSE` file and `engine/vendor.json` cites MAESTRO-trained weights (`weights-bp8LR1`) with no separate weight-license file |
| **3. Template-Based NMF** | Moderate (timbre-dependent unless calibrated per piano) | Low–Moderate | 60–120 ms | ~50–300 KB | Native | TimGM6mb GPL-2 boundary if derived from repo samples |
| **4. Generic `onnxruntime-web` AMT (Basic Pitch / Onsets & Frames)** | Moderate–High | High (~10–25 ms/hop WASM/WebGPU) | 150–350 ms | ~5–15 MB WASM + weights | Bundles locally | Apache-2.0 / MIT |

---

## 3. PitchPlease (`@markusstrasser/pitchplease@3.1.0`, exact pin) Audit

### API & Production Weight Exclusion
- **Pinned dependency, zero transitive deps:** Pinned to exact `"3.1.0"` in `package.json` (`added 1 package`).
- **API surface (`pitchplease.d.ts`):**
  - Live mode: loaded conditionally via `import(/* @vite-ignore */ "./pitchplease/pitchplease.js")` only when the user opts into `pitchplease-piano`; passes `MicrophoneInput`'s existing `MediaStream` via `detector.start(stream)` (`ownStream = false`, so switching engines or falling back stops the AudioWorklet without closing the mic tracks, while `MicrophoneInput.stop()` tears down both). PitchPlease's `onNotes` callbacks feed `PolyphonicNoteTracker` directly (~11.6 ms cadence) using live `AnalyserNode` RMS/clipping telemetry, matching offline tracker timing and ignoring stale callbacks after async cancellation, ambient calibration, or playback blocking.
  - Offline benchmark mode: `analyze(samples, sampleRate, { model: 'piano' })` runs natively in Node v22.14.0 without Web Audio or network access.
- **Public production build exclusion (`vite.config.ts`):**
  - `vite.config.ts` excludes `@markusstrasser/pitchplease` from `optimizeDeps` and serves `/pitchplease/` **only in local dev (`configureServer`)**, omitting PitchPlease JS/WASM/`.bin` model weights from `dist/` so public builds redistribute **zero** unclarified model weights (`0` `.bin` files in `dist/`). If `AudioWorklet`/runtime assets are unavailable, `MicrophoneInput` automatically falls back to `dsp-harmonic-salience`.

### Licensing & Provenance Findings
- `node_modules/@markusstrasser/pitchplease/package.json` (`"license": "MIT"`) and `README.md` state **MIT** licensing.
- Upstream GitHub metadata (`markusstrasser/pitchplease`, queried 2026-12-02) returns `"license": null` because the repository does not contain a root `LICENSE` file.
- `engine/vendor.json` documents that `models/piano.bin` (revision `28bf7933b9c5`) is a streaming Basic-Pitch-style CQT+CNN head vendored from `pitchtest/web/weights-bp8LR1` and fine-tuned on MAESTRO piano excerpts (`pianoF1: 0.729`, `latencyMs: 40`), with no separate weight-license or dataset-attribution file included. Because of that redistribution ambiguity, `pitchplease` model weights are excluded from production `dist/` builds until clarified.

---

## 4. Head-to-Head Benchmark Comparison (`npm run benchmark:polyphony` -> `docs/POLYPHONIC-BENCHMARK.json`)

Both polyphonic detectors (plus the `monophonic` baseline) were evaluated under **identical recordings and equivalent acceptance rules**: RMS silence gating, `PolyphonicNoteTracker` onset-time tracking (ignoring global-RMS spikes caused by new voices joining an arpeggio), and `SimultaneousChordGate` (`>= 2` hold frames, `>= 45 ms` hold duration, `onsetSpreadMs <= 220 ms`, freshness relative to exercise transitions). Per-frame `Compute p50/p95` is reported only for frame-by-frame detectors (`monophonic`, DSP); because `pitchplease-piano` runs `analyze()` in batch, its per-frame percentiles are marked `n/a (batch)` alongside measured `Mean ms/frame` and `CPU % RT`.

| Source | Detector | Note P / R / F1 | Oct Err | Exact Chord Acc | Chord F1 | False Chord Acc | CPU % RT | Mean ms/frame | Compute p50/p95 (ms) | Offline Latency p50/p95 (ms) | Extra Production `dist/` Footprint |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Synthetic (8 recs, 98 notes, 32 chords, 4 neg tests) | `monophonic` | 28.9% / 11.2% / 0.161 | 48.6% | 25.0% (8/32) | 0.244 | 0/4 (0%) | 2.19% | 0.667 | 0.834 / 1.068 | 95.3 / 110.3 | 0 KB |
| Synthetic (8 recs, 98 notes, 32 chords, 4 neg tests) | `experimental-polyphonic` (DSP) | **68.8% / 96.9% / 0.805** | 0.0% | **87.5% (28/32)** | **0.884** | **0/4 (0%)** | **2.85%** | **0.868** | **0.968 / 1.724** | 65.3 / 115.3 | **0 KB** |
| Synthetic (8 recs, 98 notes, 32 chords, 4 neg tests) | `pitchplease-piano` | 45.2% / 100.0% / 0.623 | 0.0% | 46.9% (15/32) | 0.470 | **0/4 (0%)** | 29.00% | 3.368 | `n/a (batch)` | **47.3 / 86.7** | **0 KB** (excluded from `dist/`; `643.4 KB` dev assets) |
| TimGM6mb SoundFont (4 recs, 47 notes, 14 chords, 4 neg tests) | `monophonic` | 30.0% / 12.8% / 0.179 | 42.1% | 28.6% (4/14) | 0.308 | 0/4 (0%) | 1.92% | 0.582 | 0.834 / 1.227 | 120.3 / 140.3 | 0 KB |
| TimGM6mb SoundFont (4 recs, 47 notes, 14 chords, 4 neg tests) | `experimental-polyphonic` (DSP) | **75.8% / 100.0% / 0.862** | 0.0% | 92.9% (13/14) | 0.923 | **0/4 (0%)** | **1.97%** | **0.598** | **0.849 / 1.197** | 105.3 / 142.3 | **0 KB** |
| TimGM6mb SoundFont (4 recs, 47 notes, 14 chords, 4 neg tests) | `pitchplease-piano` | 67.1% / 100.0% / 0.803 | 0.0% | **100.0% (14/14)** | **1.000** | **0/4 (0%)** | 27.05% | 3.143 | `n/a (batch)` | **74.0 / 84.0** | **0 KB** (excluded from `dist/`; `643.4 KB` dev assets) |
| Real physical piano WAVs | — | **0 recordings** | — | **UNTESTED** | — | — | — | — | — | — | — |

---

## 5. DSP Improvements & Decision

### Fixed DSP & Chord-Acceptance Limitations
1. **Full 88-key MIDI range (`21–108`):** Expanded `detectPolyphonicFrame` from `24–96` to `21–108` (`A0 = 27.5 Hz` through `C8 = 4186 Hz`) with `nyquist = sampleRate * 0.48`, sub-octave fundamental floor guards (`p1 >= 0.025 * globalPeak`), and Hann main-lobe neighbor filtering in the sub-36 bass register.
2. **Higher default polyphony (`maxPolyphony = 6`):** Increased default voices from `4` to `6`, lowered residual spectral energy cutoff from squared-magnitude `5%` to `1.5%`, and allowed genuine doubled octaves/12ths when residual higher-harmonic support confirms an independent note.
3. **Multi-frame & Simultaneous-Onset Chord Acceptance (`SimultaneousChordGate`):** Replaced single-frame exact matches in `Chords.tsx` with `SimultaneousChordGate`, requiring `>= 2` consecutive matching frames held for `>= 50 ms`, zero extra/missing notes, and all note `onsetMs` within `220 ms` (`arpeggio-spread` rejection).
4. **Arpeggio / Sustain-Tail / Stale-Transition Protection:** Fixed `PolyphonicNoteTracker` so global RMS increases caused by a newly entering voice do not overwrite earlier voices' `onsetMs`, and wired exercise/step transitions in `Chords.tsx` to update `SimultaneousChordGate.reset(performance.now())` without wiping active ring timestamps (`stale-notes` rejection).

### Selection Rationale & Remaining Hardware Requirements
- **Default experimental polyphonic engine (`dsp-harmonic-salience`):** Leads on overall Note F1 (**`0.862`** vs `0.803` SoundFont; **`0.805`** vs `0.623` synthetic) and synthetic chord accuracy (**`87.5%`** vs `46.9%`), uses **`~2.0–2.9%` CPU** (~14× lighter than `pitchplease-piano`), adds **0 KB** external weights or AudioWorklet binaries, avoids WebKit/Safari AudioWorklet WASM CPU bottlenecks, and requires no upstream weight-redistribution clarification.
- **Optional local alternative (`pitchplease-piano`):** Achieves **`100%` (`14/14`) exact chord accuracy** on TimGM6mb SoundFont fixtures and lower offline latency (**`74/84 ms`**), so users can opt into it in local dev / locally supplied `./pitchplease/` setups via `Mikrofon ayarları`, with automatic fallback back to `dsp-harmonic-salience` if unavailable.
- **Default practice & hardware requirements:** Monophonic `yin-harmonic` remains the default detector for standard lessons and songs. Before promoting either polyphonic detector beyond experimental status, real hardware validation is still required on physical acoustic pianos + Mac microphones (labeled WAV corpus across soft/medium/loud dynamics, sustain pedal, and room noise), real hardware end-to-end latency, and actual iPhone Safari HTTPS execution (see `docs/MANUAL-TESTS.md`).
