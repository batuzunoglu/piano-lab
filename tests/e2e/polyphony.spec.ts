import { test, expect } from "@playwright/test";

test("experimental acoustic chord detection is opt-in, shows explainable feedback, handles mode switches and permission failure, and works in EN/TR", async ({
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
    const modeRef = { denyMic: false };
    (window as unknown as { __setDenyMic: (v: boolean) => void }).__setDenyMic = (
      v,
    ) => {
      modeRef.denyMic = v;
    };

    Object.defineProperty(navigator.mediaDevices, "enumerateDevices", {
      value: async () => [
        {
          kind: "audioinput",
          deviceId: "mock-mic",
          label: "Mock Acoustic Mic",
        },
      ],
    });

    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      value: async () => {
        if (modeRef.denyMic) {
          throw new DOMException("Denied", "NotAllowedError");
        }
        return { getTracks: () => [{ stop: () => {} }] };
      },
    });

    class TriadMockAudioContext {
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
            const freqs = [261.6256, 329.6276, 391.9954]; // C4 + E4 + G4
            const partials = [1.0, 0.6, 0.35, 0.18, 0.1];
            buf.fill(0);
            for (const f0 of freqs) {
              for (let i = 0; i < buf.length; i++) {
                const t = i / 48000;
                for (let k = 1; k <= partials.length; k++) {
                  buf[i] +=
                    0.12 * partials[k - 1] * Math.sin(2 * Math.PI * k * f0 * t);
                }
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
      TriadMockAudioContext;
  });

  await page.goto("/");
  await page.getByRole("button", { name: "Akor atölyesi" }).click();
  await page.getByRole("button", { name: /01.*Majör üçlüler/ }).click();

  // Default input method remains arpeggio (monophonic)
  await expect(page.getByLabel("Giriş yöntemi")).toHaveValue("arp");
  await expect(page.getByTestId("poly-chord-feedback")).toHaveCount(0);

  // Switch to experimental acoustic chords
  await page.getByLabel("Giriş yöntemi").selectOption("acoustic-poly");
  await expect(page.getByTestId("poly-chord-feedback")).toBeVisible();
  await expect(
    page.getByText("Deneysel · doğrulanmamış tahmin"),
  ).toBeVisible();

  // Enable microphone inside experimental chord feedback and verify C major triad detection
  await page
    .getByTestId("poly-chord-feedback")
    .getByRole("button", { name: /Mikrofonu aç/ })
    .click();

  await expect(page.getByTestId("poly-chord-feedback")).toContainText(
    "Do4 · Mi4 · Sol4",
    { timeout: 5000 },
  );
  // Default experimental engine is built-in DSP
  await expect(page.getByTestId("poly-chord-feedback")).toContainText(
    "Motor: Yerleşik DSP",
  );
  await expect(page.getByTestId("poly-chord-feedback")).toContainText(
    "Algılanan akor: C",
  );
  await expect(page.getByText("✓ Akor tamamlandı")).toBeVisible();

  // Advancing to step 2 (F major) while C major continues ringing must NOT falsely accept
  await page.getByRole("button", { name: "Sonraki akor →" }).click();
  await expect(page.getByText("✓ Akor tamamlandı")).toHaveCount(0);
  await expect(page.getByTestId("poly-chord-feedback")).toContainText("Fazla:");

  // Verify mic settings default to DSP and clean fallback while preserving the requested selection
  await page.getByRole("button", { name: /Mikrofon ayarları/ }).click();
  const engineSelect = page.getByLabel("Çoklu nota motoru");
  await expect(engineSelect).toHaveValue("dsp-harmonic-salience");
  await engineSelect.selectOption("pitchplease-piano");
  await expect(engineSelect).toHaveValue("pitchplease-piano");
  await expect(page.getByTestId("engine-status-pill")).toContainText(
    "Yerleşik DSP",
  );
  await expect(page.getByTestId("engine-fallback-reason")).toBeVisible();
  await expect(page.getByTestId("poly-chord-feedback")).toContainText(
    "Motor: Yerleşik DSP",
  );

  // Switch to English and check explainable UI & mobile overflow
  await page.getByLabel("Dil / Language").selectOption("en");
  await expect(
    page.getByText("Experimental · unverified estimate"),
  ).toBeVisible();
  await expect(page.getByTestId("poly-chord-feedback")).toContainText(
    "Engine: Built-in DSP",
  );
  await expect(page.getByTestId("poly-chord-feedback")).toContainText(
    "Detected chord: C",
  );

  // Graceful mode switch back to arpeggio hides experimental chord panel
  await page.getByRole("button", { name: "Switch to arpeggio mode" }).click();
  await expect(page.getByTestId("poly-chord-feedback")).toHaveCount(0);

  // Permission denial shows recoverable error without crashing
  await page.getByRole("button", { name: /Disable microphone/ }).click();
  await page.evaluate(() =>
    (window as unknown as { __setDenyMic: (v: boolean) => void }).__setDenyMic(
      true,
    ),
  );
  await page.getByRole("button", { name: /Enable microphone/ }).click();
  await expect(page.getByText(/Microphone permission was not granted/)).toBeVisible();

  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  expect(remote).toEqual([]);
});
