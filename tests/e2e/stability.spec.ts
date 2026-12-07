import { expect, test } from "@playwright/test";

function makePcm16WavBuffer(midis: number[], sr = 48000, sec = 10): Buffer {
  const n = Math.round(sr * sec);
  const dataSize = n * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(dataSize, 40);

  const partials = [1.0, 0.55, 0.28];
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const inNote = t >= 1.0 && t <= sec - 0.5 ? Math.exp(-(t - 1.0) / 2.2) : 0;
    let sample = 0;
    if (inNote > 0) {
      for (const m of midis) {
        const f0 = 440 * 2 ** ((m - 69) / 12);
        for (let k = 1; k <= partials.length; k++) {
          sample +=
            0.14 *
            partials[k - 1] *
            inNote *
            Math.sin(2 * Math.PI * k * f0 * t);
        }
      }
    }
    const clamped = Math.max(-1, Math.min(1, sample));
    buf.writeInt16LE(
      clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767),
      44 + i * 2,
    );
  }
  return buf;
}

const INSTALL_CONTROLLED_MIC_MOCK = () => {
  const trackListeners = new Map<string, Set<() => void>>();
  const mockTrack = {
    readyState: "live",
    addEventListener(type: string, cb: () => void) {
      if (!trackListeners.has(type)) trackListeners.set(type, new Set());
      trackListeners.get(type)!.add(cb);
    },
    removeEventListener(type: string, cb: () => void) {
      trackListeners.get(type)?.delete(cb);
    },
    stop() {
      this.readyState = "ended";
    },
  };
  (window as unknown as { __triggerMicDisconnect: () => void }).__triggerMicDisconnect =
    () => {
      mockTrack.readyState = "ended";
      for (const cb of [...(trackListeners.get("ended") ?? [])]) {
        cb();
      }
    };

  Object.defineProperty(navigator.mediaDevices, "enumerateDevices", {
    value: async () => [
      { kind: "audioinput", deviceId: "mic-stab", label: "Stability Mock Mic" },
    ],
  });
  Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
    value: async () => ({
      getAudioTracks: () => [mockTrack],
      getTracks: () => [mockTrack],
    }),
  });

  class StabilityAudioContext {
    state = "running";
    sampleRate = 48000;
    currentTime = 0;
    destination = {};
    async resume() {}
    async close() {
      this.state = "closed";
    }
    createGain() {
      return {
        gain: {
          value: 1,
          setValueAtTime: () => {},
          exponentialRampToValueAtTime: () => {},
          cancelScheduledValues: () => {},
        },
        connect: () => {},
        disconnect: () => {},
      };
    }
    createOscillator() {
      return {
        frequency: { value: 1000 },
        connect: () => {},
        start: () => {},
        stop: () => {},
        onended: null as (() => void) | null,
      };
    }
    createAnalyser() {
      return {
        fftSize: 4096,
        getFloatTimeDomainData(buf: Float32Array) {
          const f0 = 261.6256;
          const partials = [1.0, 0.52, 0.26];
          buf.fill(0);
          for (let i = 0; i < buf.length; i++) {
            const t = i / 48000;
            for (let k = 1; k <= partials.length; k++) {
              buf[i] +=
                0.15 * partials[k - 1] * Math.sin(2 * Math.PI * k * f0 * t);
            }
          }
        },
      };
    }
    createMediaStreamSource() {
      return { connect: () => {}, disconnect: () => {} };
    }
  }
  (window as unknown as { AudioContext: unknown }).AudioContext =
    StabilityAudioContext;
};

test("survives long-running session, rapid DSP/PitchPlease switching, repeated recordings, long WAV replay, and navigation without blank screen", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.stack ?? err.message));

  await page.addInitScript(INSTALL_CONTROLLED_MIC_MOCK);
  await page.goto("/");

  await page.getByRole("button", { name: /Akustik tanılama/ }).click();
  await expect(page.getByTestId("diagnostics-page")).toBeVisible();
  await page.getByRole("button", { name: /Mikrofonu aç/ }).click();

  // Rapid engine toggles across YIN, DSP, and PitchPlease
  const engineSel = page.getByLabel("Tanılama motoru");
  for (const eng of [
    "pitchplease-piano",
    "monophonic-yin",
    "dsp-harmonic-salience",
    "pitchplease-piano",
    "dsp-harmonic-salience",
  ]) {
    await engineSel.selectOption(eng);
    await page.waitForTimeout(200);
  }

  // Sustain session for >2s and verify responsive DOM & bounded log table
  await page.waitForTimeout(2200);
  const rowCount = await page.locator(".diag-table tbody tr").count();
  expect(rowCount).toBeLessThanOrEqual(40);
  expect(await page.evaluate(() => document.getElementById("root")!.innerHTML.length)).toBeGreaterThan(200);

  // Repeated start/stop live recordings
  await page.getByTestId("diag-consent").check();
  for (let i = 0; i < 3; i++) {
    await page.getByRole("button", { name: /Ham mikrofon kaydı başlat/ }).click();
    await page.waitForTimeout(250);
    await page.getByRole("button", { name: /Kaydı durdur/ }).click();
  }
  await expect(page.getByText(/Kaydedilen süre:/)).toBeVisible();

  // Navigate away mid-recording and return
  await page.getByRole("button", { name: /Ham mikrofon kaydı başlat/ }).click();
  await page.waitForTimeout(150);
  await page.getByRole("button", { name: /Akademi/ }).first().click();
  await expect(page.getByTestId("academy-dashboard")).toBeVisible();
  await page.getByRole("button", { name: /Öğrenme yolu/ }).first().click();
  await page.getByRole("button", { name: /Akustik tanılama/ }).click();
  await expect(page.getByTestId("diagnostics-page")).toBeVisible();

  // Long 10-second WAV replay, then navigate away mid-replay and return cleanly
  await page.getByRole("tab", { name: /Gerçek piyano testi/ }).click();
  const longWav = makePcm16WavBuffer([60, 64, 67], 48000, 10);
  await page.getByLabel("WAV dosyası içe aktar").setInputFiles({
    name: "long-10s-test.wav",
    mimeType: "audio/wav",
    buffer: longWav,
  });
  await expect(page.getByTestId("diag-replay-table")).toBeVisible({
    timeout: 15000,
  });
  await expect(
    page.getByRole("button", { name: /Aynı kaydı tüm motorlarda tekrar oynat/ }),
  ).toBeVisible({ timeout: 35000 });

  // Trigger another replay and navigate away immediately to verify clean abort
  await page
    .getByRole("button", { name: /Aynı kaydı tüm motorlarda tekrar oynat/ })
    .click();
  await page.getByRole("button", { name: /Stüdyom/ }).first().click();
  await expect(page.getByRole("button", { name: "Çalışmaya başla" })).toBeVisible();

  expect(pageErrors).toEqual([]);
});

test("survives AudioWorklet init failures and unexpected microphone disconnect cleanly", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.stack ?? err.message));

  await page.addInitScript(INSTALL_CONTROLLED_MIC_MOCK);
  await page.addInitScript(() => {
    const FakeAudioWorkletNode = function () {
      throw new DOMException("Worklet init failed", "AbortError");
    };
    (window as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode =
      FakeAudioWorkletNode;
  });

  await page.goto("/");
  await page.getByRole("button", { name: /Akustik tanılama/ }).click();
  await page.getByLabel("Tanılama motoru").selectOption("pitchplease-piano");
  await page.getByRole("button", { name: /Mikrofonu aç/ }).click();

  // Recording works cleanly via Analyser/ScriptProcessor fallback even when AudioWorklet throws
  await page.getByTestId("diag-consent").check();
  await page.getByRole("button", { name: /Ham mikrofon kaydı başlat/ }).click();
  await page.waitForTimeout(250);

  // Trigger unexpected mic disconnection mid-recording
  await page.evaluate(() => {
    (window as unknown as { __triggerMicDisconnect: () => void }).__triggerMicDisconnect();
  });

  await expect(page.getByTestId("diag-status")).toContainText(
    /bağlantısı kesildi/i,
    { timeout: 5000 },
  );
  await expect(page.getByText(/Kaydedilen süre:/)).toBeVisible();
  expect(pageErrors).toEqual([]);
});

test("preserves partial live and guided benchmark recordings across navigation and allows export on return", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.stack ?? err.message));

  await page.addInitScript(INSTALL_CONTROLLED_MIC_MOCK);
  await page.goto("/");

  // 1. Live recording -> navigate away mid-recording -> return & export WAV + JSON
  await page.getByRole("button", { name: /Akustik tanılama/ }).click();
  await expect(page.getByTestId("diagnostics-page")).toBeVisible();
  await page.getByRole("button", { name: /Mikrofonu aç/ }).click();
  await page.waitForTimeout(250);

  await page.getByTestId("diag-consent").check();
  await page.getByRole("button", { name: /Ham mikrofon kaydı başlat/ }).click();
  await page.waitForTimeout(350);

  await page.getByRole("button", { name: /Akademi/ }).first().click();
  await expect(page.getByTestId("academy-dashboard")).toBeVisible();

  await page.getByRole("button", { name: /Akustik tanılama/ }).click();
  await expect(page.getByTestId("diagnostics-page")).toBeVisible();
  await expect(
    page.getByText(/Kaydedilen süre:\s*[1-9]\d*\s*ms/),
  ).toBeVisible();

  await page.getByTestId("diag-consent").check();
  const liveWavPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "WAV dışa aktar" }).click();
  expect((await liveWavPromise).suggestedFilename()).toMatch(/\.wav$/);

  const liveJsonPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Tanılama JSON" }).click();
  expect((await liveJsonPromise).suggestedFilename()).toMatch(/\.json$/);

  // 2. Guided benchmark recording -> navigate away mid-recording -> return, export WAV & replay
  await page.getByRole("tab", { name: /Gerçek piyano testi/ }).click();
  await page.getByLabel("Rehberli piyano testi").selectOption("sustained-single");
  await page.getByTestId("bench-consent").check();
  await page.getByRole("button", { name: /Rehberli testi kaydet/ }).click();
  await page.waitForTimeout(350);

  await page.getByRole("button", { name: /Stüdyom/ }).first().click();
  await expect(
    page.getByRole("button", { name: "Çalışmaya başla" }),
  ).toBeVisible();

  await page.getByRole("button", { name: /Akustik tanılama/ }).click();
  await page.getByRole("tab", { name: /Gerçek piyano testi/ }).click();
  await expect(
    page.getByText(/Motor karşılaştırma sonuçları\s*·\s*Uzayan tek notalar/),
  ).toBeVisible();

  await page.getByTestId("bench-consent").check();
  const benchWavPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "WAV indir" }).click();
  expect((await benchWavPromise).suggestedFilename()).toMatch(/\.wav$/);

  await page
    .getByRole("button", { name: /Aynı kaydı tüm motorlarda tekrar oynat/ })
    .click();
  await expect(page.getByTestId("diag-replay-table")).toBeVisible({
    timeout: 15000,
  });
  await expect(page.getByTestId("diag-replay-table")).toContainText(
    "Monofonik YIN",
    { timeout: 15000 },
  );
  await expect(page.getByTestId("diag-replay-table")).toContainText(
    "DSP Çoklu Nota",
    { timeout: 15000 },
  );

  expect(pageErrors).toEqual([]);
});
