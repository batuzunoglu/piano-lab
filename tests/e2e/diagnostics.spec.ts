import { test, expect } from "@playwright/test";

function makePcm16WavBuffer(midis: number[], sr = 48000, sec = 2.4): Buffer {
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

  const partials = [1.0, 0.55, 0.3, 0.16];
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    // Matches `sustained-single` scenario leadInMs (1000ms) cleanly
    const inNote = t >= 1.05 && t <= 2.2 ? Math.exp(-(t - 1.05) / 0.8) : 0;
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

test("sustained single C4 microphone signal cannot complete four repeated C4 target notes in Practice", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, "enumerateDevices", {
      value: async () => [
        { kind: "audioinput", deviceId: "mic-1", label: "Mock Piano Mic" },
      ],
    });
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      value: async () => ({ getTracks: () => [{ stop: () => {} }] }),
    });

    class SustainedC4AudioContext {
      state = "running";
      sampleRate = 48000;
      currentTime = 0;
      destination = {};
      async resume() {}
      async close() {}
      createAnalyser() {
        return {
          fftSize: 4096,
          getFloatTimeDomainData(buf: Float32Array) {
            const f0 = 261.6256; // Continuous sustained C4
            const partials = [1.0, 0.58, 0.32, 0.18];
            buf.fill(0);
            for (let i = 0; i < buf.length; i++) {
              const t = i / 48000;
              for (let k = 1; k <= partials.length; k++) {
                buf[i] +=
                  0.16 * partials[k - 1] * Math.sin(2 * Math.PI * k * f0 * t);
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
      SustainedC4AudioContext;
  });

  await page.goto("/");
  await page.getByRole("button", { name: "Çalışmaya başla" }).click();
  await expect(
    page.getByRole("heading", { name: "01 · Orta Do ve oturuş" }),
  ).toBeVisible();

  await page.getByRole("button", { name: /Mikrofon ayarları/ }).click();
  await page
    .getByLabel("Deneysel akustik akor algılama (beta)")
    .check();
  await page.getByRole("button", { name: /Mikrofonu aç/ }).click();

  // First C4 accepts cleanly once
  await expect(page.locator("progress")).toHaveAttribute("value", "1", {
    timeout: 5000,
  });

  // Even after 750ms of continuous sustained C4 ringing, progress MUST NOT advance to 2, 3, or 4
  await page.waitForTimeout(750);
  await expect(page.locator("progress")).toHaveAttribute("value", "1");
  await expect(
    page.getByText("Çalışma kaydedildi", { exact: false }),
  ).toHaveCount(0);
});

test("Acoustic Diagnostics displays live telemetry, consent-gated export, multi-engine WAV replay, i18n, and responsive layout", async ({
  page,
}) => {
  const remote: string[] = [];
  page.on("request", (r) => {
    if (
      !r.url().startsWith("http://127.0.0.1") &&
      !r.url().startsWith("data:")
    ) {
      remote.push(r.url());
    }
  });

  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, "enumerateDevices", {
      value: async () => [
        { kind: "audioinput", deviceId: "mic-diag", label: "Diag Mic" },
      ],
    });
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      value: async () => ({ getTracks: () => [{ stop: () => {} }] }),
    });

    class DiagMockAudioContext {
      state = "running";
      sampleRate = 48000;
      currentTime = 0;
      destination = {};
      async resume() {}
      async close() {}
      createAnalyser() {
        return {
          fftSize: 4096,
          getFloatTimeDomainData(buf: Float32Array) {
            const f0 = 261.6256; // C4
            const partials = [1.0, 0.5, 0.25];
            buf.fill(0);
            for (let i = 0; i < buf.length; i++) {
              const t = i / 48000;
              for (let k = 1; k <= partials.length; k++) {
                buf[i] +=
                  0.16 * partials[k - 1] * Math.sin(2 * Math.PI * k * f0 * t);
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
      DiagMockAudioContext;
  });

  await page.goto("/");
  await page.getByRole("button", { name: /Akustik tanılama/ }).click();
  await expect(page.getByTestId("diagnostics-page")).toBeVisible();

  await expect(page.getByTestId("diag-selected-engine")).toContainText(
    "DSP Çoklu Nota",
  );

  // Switch briefly to monophonic YIN then back to DSP and start mic
  await page.getByLabel("Tanılama motoru").selectOption("monophonic-yin");
  await expect(page.getByTestId("diag-selected-engine")).toContainText(
    "Monofonik YIN",
  );
  await page.getByLabel("Tanılama motoru").selectOption("dsp-harmonic-salience");

  await page.getByRole("button", { name: /Mikrofonu aç/ }).click();
  await expect(page.getByTestId("diag-active-engine")).toContainText(
    "DSP Çoklu Nota",
  );
  await expect(page.getByTestId("diag-raw-predictions")).toContainText("Do4", {
    timeout: 5000,
  });
  await expect(page.getByTestId("diag-expected")).toContainText("1/4");

  // Sustain guard stays at 1/4 in diagnostics as well
  await page.waitForTimeout(500);
  await expect(page.getByTestId("diag-expected")).toContainText("1/4");

  // Consent-gated local recording & CSV export
  await expect(
    page.getByRole("button", { name: /Ham mikrofon kaydı başlat/ }),
  ).toBeDisabled();
  await page.getByTestId("diag-consent").check();
  await page
    .getByRole("button", { name: /Ham mikrofon kaydı başlat/ })
    .click();
  await page.waitForTimeout(250);
  await page.getByRole("button", { name: /Kaydı durdur/ }).click();

  const csvDownloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Tanılama CSV" }).click();
  const csvDownload = await csvDownloadPromise;
  expect(csvDownload.suggestedFilename()).toMatch(/\.csv$/);

  const wavDownloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "WAV dışa aktar" }).click();
  const wavDownload = await wavDownloadPromise;
  expect(wavDownload.suggestedFilename()).toMatch(/\.wav$/);

  // Switch to Guided Real-Piano Benchmark & Multi-Engine Replay tab
  await page
    .getByRole("tab", { name: /Gerçek piyano testi/ })
    .click();
  await page.getByLabel("Rehberli piyano testi").selectOption("sustained-single");

  const wavBuf = makePcm16WavBuffer([60], 48000, 2.3);
  await page.getByLabel("WAV dosyası içe aktar").setInputFiles({
    name: "real-piano-test.wav",
    mimeType: "audio/wav",
    buffer: wavBuf,
  });

  const replayTable = page.getByTestId("diag-replay-table");
  await expect(replayTable).toBeVisible({ timeout: 10000 });
  await expect(replayTable).toContainText("Monofonik YIN", { timeout: 10000 });
  await expect(replayTable).toContainText("DSP Çoklu Nota", { timeout: 10000 });
  await expect(
    page.getByRole("button", { name: /Aynı kaydı tüm motorlarda tekrar oynat/ }),
  ).toBeVisible({ timeout: 25000 });
  await expect(replayTable).toContainText("✓ Geçti", { timeout: 10000 });

  // Verify English localization + mobile layout overflow check
  await page.getByLabel("Dil / Language").selectOption("en");
  await expect(
    page.getByRole("heading", { name: "Acoustic diagnostics lab." }),
  ).toBeVisible();
  await expect(replayTable).toContainText("Passed");

  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  expect(remote).toEqual([]);
});
