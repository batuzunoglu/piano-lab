import { test, expect } from "@playwright/test";

test("microphone calibration persistence, mocked ambient calibration, telemetry, and i18n", async ({
  page,
}) => {
  const remote: string[] = [];
  page.on("request", (r) => {
    if (
      !r.url().startsWith("http://127.0.0.1:5173") &&
      !r.url().startsWith("data:")
    ) {
      remote.push(r.url());
    }
  });

  await page.addInitScript(() => {
    const modeRef = { mode: "ambient" as "ambient" | "note" };
    (window as unknown as { __setMockMicMode: (m: "ambient" | "note") => void }).__setMockMicMode = (
      m,
    ) => {
      modeRef.mode = m;
    };

    Object.defineProperty(navigator.mediaDevices, "enumerateDevices", {
      value: async () => [
        {
          kind: "audioinput",
          deviceId: "builtin-mic",
          label: "MacBook Pro Microphone",
        },
        {
          kind: "audioinput",
          deviceId: "usb-piano-mic",
          label: "USB Piano Mic",
        },
      ],
    });

    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      value: async () => ({
        getTracks: () => [{ stop: () => {} }],
      }),
    });

    class MockAudioContext {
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
            if (modeRef.mode === "ambient") {
              for (let i = 0; i < buf.length; i++) buf[i] = 0.002;
            } else {
              for (let i = 0; i < buf.length; i++) {
                buf[i] = 0.22 * Math.sin((2 * Math.PI * 440 * i) / 48000);
              }
            }
          },
        };
      }
      createMediaStreamSource() {
        return { connect: () => {}, disconnect: () => {} };
      }
      createOscillator() {
        return {
          frequency: { value: 0 },
          connect: () => {},
          start: () => {},
          stop: () => {},
          onended: null,
        };
      }
      createGain() {
        return {
          connect: () => {},
          gain: {
            setValueAtTime: () => {},
            exponentialRampToValueAtTime: () => {},
          },
        };
      }
    }
    (window as unknown as { AudioContext: unknown }).AudioContext =
      MockAudioContext;
  });

  await page.goto("/");
  await page.getByRole("button", { name: "Çalışmaya başla" }).click();

  await page.getByRole("button", { name: /Mikrofon ayarları/ }).click();
  await expect(
    page.getByRole("region", { name: "Mikrofon kalibrasyonu ve ayarları" }),
  ).toBeVisible();

  await page.getByLabel("Mikrofon cihazı").selectOption("usb-piano-mic");
  await page.getByLabel("A4 akort referansı", { exact: true }).fill("444");
  await page.getByRole("button", { name: "Ortam gürültüsünü ölç" }).click();
  await expect(page.getByText("Sessiz ortam")).toBeVisible({ timeout: 5000 });

  await page.reload();
  await page.getByRole("button", { name: "Çalışmaya başla" }).click();
  await page.getByRole("button", { name: /Mikrofon ayarları/ }).click();
  await expect(page.getByLabel("Mikrofon cihazı")).toHaveValue("usb-piano-mic");
  await expect(page.getByLabel("A4 akort referansı", { exact: true })).toHaveValue(
    "444",
  );

  // Reset to 440 Hz and test live note detection telemetry
  await page.getByRole("button", { name: "440 Hz" }).click();
  await page.evaluate(() =>
    (
      window as unknown as { __setMockMicMode: (m: "ambient" | "note") => void }
    ).__setMockMicMode("note"),
  );
  await page.getByRole("button", { name: /Mikrofonu aç/ }).click();

  await expect(
    page.locator(".practice-metrics>div").nth(1).locator("strong"),
  ).toHaveText("La4", { timeout: 5000 });
  await expect(page.locator(".mic-telemetry")).toContainText("Akortlu");
  await expect(page.getByTestId("input-quality-pill")).toHaveText("İyi sinyal");

  // Switch to English and check calibration UI + telemetry + mobile overflow
  await page.getByLabel("Dil / Language").selectOption("en");
  await expect(
    page.getByRole("region", { name: "Microphone calibration and settings" }),
  ).toBeVisible();
  await expect(
    page.locator(".practice-metrics>div").nth(1).locator("strong"),
  ).toHaveText("A4");
  await expect(page.locator(".mic-telemetry")).toContainText("In tune");
  await expect(page.getByTestId("input-quality-pill")).toHaveText(
    "Good signal",
  );

  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  expect(remote).toEqual([]);
});
