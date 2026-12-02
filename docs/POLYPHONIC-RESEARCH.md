# Polyphonic Acoustic Piano Recognition — Research & Architecture Options

**Status:** Research & modular interface (`src/input/polyphony.ts`) complete. No experimental polyphonic detector is enabled by default in Piano Lab. Simultaneous acoustic chord recognition remains unsupported until benchmarked on labeled real-piano recordings across registers, dynamics, and rooms.

---

## 1. Problem Constraints in Piano Lab

- **Local-first & zero backend:** Microphone audio must never leave the device. All DSP or inference must run inside Chrome on macOS and Safari on iOS.
- **Offline operation:** Models and weights must bundle locally (or cache offline in a future PWA) with no paid APIs or remote downloads at runtime.
- **Low latency for practice:** Interactive wait-mode feedback targets <120 ms note-to-UI latency.
- **Acoustic piano challenges:** Strong 2nd/3rd harmonics, stretched tuning (inharmonicity $B$), overlapping damper-pedal tails, dynamic range (pp to ff), and room reflections.
- **Licensing:** Must remain compatible with local-first distribution and avoid restrictive/paid licenses.

---

## 2. Candidate Approaches Compared

| Approach | Accuracy Potential (Piano Chords) | Compute & Memory | Latency | Added Dependency / Model Size | Offline Support | License Notes |
| --- | --- | --- | --- | --- | --- | --- |
| **1. Harmonic Salience / CQT Multi-Pitch (DSP)** | Low–Moderate (60–75% on clean triads; struggles with octave overlap e.g. C3+C4 and pedal tails) | Very low (JS / WASM, <5% CPU on 1 core) | 40–90 ms (1–2 frames) | 0 KB external (pure TS/WASM) | Native | 100% own code / MIT |
| **2. Non-Negative Matrix Factorization (NMF)** | Moderate (70–82% when dictionary matches the piano; drops on unfamiliar pianos/rooms) | Low–Moderate (matrix updates over 88 templates; fast in WASM/SIMD) | 60–120 ms | ~50–300 KB (optional pretrained 88-key spectral templates) | Native | Pure TS/WASM; if seeded from TimGM6mb templates, watch GPL-2 derivative boundaries |
| **3. Lightweight AMT — Basic Pitch (Spotify)** | Moderate–High on general instruments, Moderate on dense piano voicings (~75–85% note F1) | Moderate (CNN over CQT; ~10–25 ms/hop in WASM/WebGPU) | 150–350 ms (requires context frames) | ~1–2 MB quantized ONNX/TFJS weights + runtime (~2–8 MB) | Bundles locally | Apache-2.0 |
| **4. Piano-Specific AMT (Onsets & Frames Lite / High-Res Piano Transcription)** | High (85–95% frame/note F1 on MAESTRO acoustic pianos) | High (CRNN / Conv + BiGRU; full models too heavy for mobile Safari real-time, pruned/quantized ONNX viable on Apple Silicon) | 200–500 ms (lookahead/RNN context; causal variants ~120 ms) | 5–30 MB quantized ONNX + ONNX Runtime Web WASM (~3–6 MB) | Bundles locally (large initial asset) | MIT (ByteDance High-Res) / Apache-2.0 (Magenta O&F) |

---

## 3. Deep Dive by Method

### A. Harmonic Salience & Spectral Subtraction (Klapuri-style Iterative Cancellation)
- **How it works:** Compute a Constant-Q Transform (CQT) or high-resolution zero-padded STFT (e.g., 4096–8192 samples at 48 kHz, log-frequency bins spaced at 10–20 cents). Sum weighted harmonic salience across partials $f_k = k f_0 \sqrt{1 + B k^2}$, pick the strongest fundamental, subtract its estimated harmonic envelope from the spectrum, and repeat until residual energy drops below noise floor.
- **Strengths:** Zero external weights, tiny footprint, easy to run in an `AudioWorklet`, deterministic behavior, and low latency (~60–90 ms).
- **Weaknesses:** Weak on *octave collisions* (if C3 and C4 are played together, C4's partials are a subset of C3's even harmonics) and *fifth collisions* (C3 + G4). Requires careful onset detection so sustained tails don't look like newly struck chord tones.

### B. Semi-Supervised / Template-Based NMF
- **How it works:** Factorize the magnitude spectrogram $V \approx W H$ where $W \in \mathbb{R}^{F \times 88}$ holds spectral bases for keys A0–C8 and $H \in \mathbb{R}^{88 \times T}$ represents key activations over time. With fixed/lightly-adapted $W$ (e.g. 2–3 bases per key for attack vs sustain), solving $H$ via multiplicative updates or projected gradient takes only a few matrix multiplications per frame.
- **Strengths:** Explicitly models additive spectra of simultaneous keys; naturally separates overlapping sustain tails from new attacks when paired with temporal activation deltas $\Delta H_+$.
- **Weaknesses:** Piano timbre varies across uprights, grands, and microphone frequency responses. Fixed $W$ from one piano degrades on another unless $W$ is adapted per instrument during calibration.

### C. Lightweight Automatic Music Transcription (AMT) in Browser (`onnxruntime-web`)
- **How it works:** Run a causal or short-window quantized ONNX model (e.g., pruned Onsets & Frames or Basic Pitch) inside a Web Worker fed by an `AudioWorklet` ring buffer. Outputs per-frame pitch posteriors + dedicated **onset** probabilities for all 88 keys.
- **Strengths:** Dedicated onset heads solve the hardest failure mode of DSP methods: distinguishing a newly struck key from an already-ringing pedal/sustain note, and resolving octave dyads (C3+C4) using attack transients and learned piano acoustics.
- **Weaknesses:**
  - `onnxruntime-web` + WASM binaries + model weights add ~5–15 MB to the offline bundle.
  - Causal (low-latency) variants trade away some accuracy compared to bidirectional RNN offline models.
  - Mobile Safari WASM memory limits and iOS thermal throttling must be verified on real hardware.

---

## 4. Recommended Path for Piano Lab

1. **Current Milestone (Completed):** Establish the modular `PitchDetector` interface (`src/input/polyphony.ts`) returning `NoteDetectionFrame` with explicit `experimental: boolean` and `verified: boolean` flags, keeping `MonophonicPitchDetector` as the sole default.
2. **Next Experimental Step (Benchmark-Gated):**
   - Collect a labeled multi-piano acoustic dataset of isolated notes, intervals (2-note dyads), and 3–4 note triads under `benchmarks/recordings/`.
   - Prototype **causal ONNX piano onset+frame transcription** (MIT/Apache-2.0) in a Web Worker using `onnxruntime-web` WASM (no network fetch) AND compare it head-to-head against a lightweight **CQT/NMF onset-gated DSP baseline** in the reproducible benchmark harness.
   - Only expose an opt-in *"Experimental Acoustic Chords"* toggle in UI once real-piano benchmark F1 and median latency meet clear acceptance thresholds (e.g., triad note F1 $\ge 0.85$ and p95 latency $< 200\text{ ms}$), and still distinguish experimental acoustic chord guesses from MIDI verification in completion records.
