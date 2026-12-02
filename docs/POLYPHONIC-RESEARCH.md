# Polyphonic Acoustic Piano Recognition — Research & Architecture Options

**Status:** Experimental zero-dependency DSP baseline (`src/input/polyphonicDsp.ts`) implemented behind an opt-in UI mode (`Mikrofon · deneysel akorlar` / `Experimental acoustic chord detection (beta)`). Monophonic `yin-harmonic` remains the default. **Physical acoustic piano chord recognition remains unverified until benchmarked on labeled real-piano recordings.**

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

## 4. Measured DSP Baseline & Decision on `onnxruntime-web`

Using identical `4096`-sample / `30 ms` hop framing (`npm run benchmark:polyphony` -> `docs/POLYPHONIC-BENCHMARK.json`), the zero-dependency iterative harmonic salience + smooth-envelope spectral subtraction detector (`ExperimentalPolyphonicDetector`) achieved:

- **TimGM6mb SoundFont suite (14 chords, 34 notes):** Note P/R/F1 = **91.2% / 91.2% / 0.912**, Octave Error Rate = **0.0%**, Chord Exact Matches = **11/14 (0.846 F1)**, Compute p50/p95 = **0.009 / 0.962 ms**, Offline Latency p50/p95 = **115.3 / 160.3 ms** (vs monophonic `yin-harmonic` baseline: 0.127 note F1, 58.3% octave errors, 2/14 chords).
- **Synthetic polyphonic suite (26 chords, 70 notes):** Note P/R/F1 = **72.5% / 94.3% / 0.820**, Octave Error Rate = **0.0%**, Chord Exact Matches = **23/26 (0.891 F1)**, Compute p50/p95 = **0.855 / 1.375 ms**, Offline Latency p50/p95 = **55.3 / 115.3 ms** (vs monophonic baseline: 0.123 note F1, 53.6% octave errors, 4/26 chords).
- **Real physical piano WAV recordings:** **0 evaluated** (`UNTESTED`).

### Decision & Safari/iOS Feasibility Assessment
- **Decision (No ONNX dependency added):** Because the zero-dependency DSP baseline already meets the offline SoundFont target (`0.912` note F1 and `160.3 ms` p95 offline latency at `< 1.4 ms` p95 CPU per hop with **0 KB** extra model weights), adding `onnxruntime-web` (~3–6 MB WASM + 1–15 MB quantized model weights) is deferred unless labeled real-piano recordings reveal failure modes (e.g., dense damper-pedal rooms) that DSP cannot resolve.
- **Safari / iOS feasibility:** The pure TypeScript FFT + spectral subtraction detector uses <200 KB of working Float32/Float64 buffers, requires no SharedArrayBuffer/COOP/COEP WASM threads, and stays ~1 ms per hop on desktop Apple Silicon. Real iPhone Safari audio-worklet/mic latency, thermal throttling, and sample-rate resampling (`44.1` vs `48` kHz) still require physical iPhone testing under HTTPS (see `docs/MANUAL-TESTS.md`).
