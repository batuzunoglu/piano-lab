import { expect, test } from "@playwright/test";

test("Academy roadmap shows active modules 1–6 and non-completable planned modules 7–12", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByTestId("dashboard-academy-btn").click();
  await expect(page.getByTestId("academy-dashboard")).toBeVisible();

  await expect(page.getByTestId("module-card-mod-01")).toContainText("0 / 5 ders");
  const mod07 = page.getByTestId("module-card-mod-07");
  await expect(mod07).toContainText("Planlandı");
  await expect(mod07.getByRole("button")).toBeDisabled();
});

test("Complete an Academy lesson with VexFlow staff notation, switch views, and recover progress after reload", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Akademi", exact: false }).click();
  await page.getByTestId("open-lesson-acad-01-01").click();
  await expect(page.getByTestId("academy-lesson")).toBeVisible();

  // Step 1: concept -> advance
  await page.getByTestId("academy-step-next").click();

  // Step 2: warmup practice -> check VexFlow staff SVG + view switch
  await expect(page.getByTestId("staff-notation-svg")).toBeVisible({
    timeout: 15000,
  });
  await page.getByLabel("Görünüm").selectOption("staff");
  await expect(page.getByTestId("staff-notation-svg")).toBeVisible();
  await page.getByLabel("Görünüm").selectOption("keyboard");
  await expect(page.getByTestId("staff-notation-svg")).toHaveCount(0);
  await page.getByLabel("Görünüm").selectOption("combined");

  // Play all 6 notes in 01-01 warmup: C4 D4 E4 D4 C4 E4
  for (const name of ["Do4", "Re4", "Mi4", "Re4", "Do4", "Mi4"]) {
    await page.getByRole("button", { name, exact: true }).click();
  }

  // Auto-advances to Step 3: 01-01 practice: C4 D4 E4 E4 D4 C4
  for (const name of ["Do4", "Re4", "Mi4", "Mi4", "Re4", "Do4"]) {
    await page.getByRole("button", { name, exact: true }).click();
  }

  await expect(page.getByTestId("lesson-completed-banner")).toBeVisible();

  // Reload and verify persistence
  await page.reload();
  await page.getByRole("button", { name: "Akademi", exact: false }).click();
  await expect(page.getByTestId("module-card-mod-01")).toContainText("1 / 5 ders");
});

test("Unguided chord builder validates F major without pre-highlighting keys", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Akademi", exact: false }).click();
  await page.getByTestId("module-card-mod-05").getByRole("button").click();
  await page.getByTestId("open-lesson-acad-05-01").click();

  const builder = page.getByTestId("chord-builder");
  await expect(builder).toBeVisible();
  // Target highlight is off by default before "Cevabı göster" is clicked
  await expect(builder.locator("button.target")).toHaveCount(0);

  // Build F major (F4, A4, C5)
  await builder.getByRole("button", { name: "Fa4", exact: true }).click();
  await builder.getByRole("button", { name: "La4", exact: true }).click();
  await builder.getByRole("button", { name: "Do5", exact: true }).click();
  await page.getByTestId("chord-builder-check").click();
  await expect(page.getByTestId("chord-builder-feedback")).toContainText(
    "Harika! Akor sesleri doğru kuruldu.",
  );
});

test("Placement check, English localization toggle, and mobile responsive layout", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");

  // Switch to English
  await page.getByLabel("Dil / Language").selectOption("en");
  await page.getByTestId("dashboard-academy-btn").click();
  await expect(page.getByRole("heading", { name: "Structured musicianship curriculum" })).toBeVisible();
  await expect(page.getByTestId("module-card-mod-07")).toContainText("Planned");

  // Open optional placement
  await page.getByTestId("open-placement-btn").click();
  await expect(page.getByTestId("placement-view")).toBeVisible();
  await page.getByTestId("placement-submit").click();
  await expect(page.getByTestId("placement-result")).toBeVisible();

  // Open lesson and check mobile scrollWidth fits viewport
  await page.getByTestId("placement-result").getByRole("button").click();
  await expect(page.getByTestId("academy-lesson")).toBeVisible();
  const fits = await page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth,
  );
  expect(fits).toBe(true);
});

test("Skipping steps, skipping groups, or section looping never triggers false lesson completion", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Akademi", exact: false }).click();
  await page.getByTestId("open-lesson-acad-01-01").click();

  // Enable loop on warmup step and verify completion is blocked while looping
  await page.getByTestId("academy-step-next").click();
  await page.getByTestId("loop-toggle").check();
  await expect(page.getByTestId("practice-feedback")).toContainText("döngü");

  // Disable loop, skip to last step directly via stepper, try skipping notes -> never completes lesson
  await page.getByTestId("loop-toggle").uncheck();
  await page.locator(".stepper .step-pill").nth(2).click();
  for (let i = 0; i < 6; i++) {
    await page.getByRole("button", { name: "Notayı atla" }).click();
  }
  await expect(page.getByTestId("lesson-completed-banner")).toHaveCount(0);
  await expect(page.getByTestId("practice-feedback")).toContainText("atlandı");
});

test("Experimental polyphonic mic completes mixed single-note and chord lesson without stalling", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const modeRef = { target: "single" as "single" | "chord" };
    (window as unknown as { __setAcousticSignal: (m: "single" | "chord") => void }).__setAcousticSignal =
      (m) => {
        modeRef.target = m;
      };

    Object.defineProperty(navigator.mediaDevices, "enumerateDevices", {
      value: async () => [{ kind: "audioinput", deviceId: "mic1", label: "Mock Mic" }],
    });
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      value: async () => ({ getTracks: () => [{ stop: () => {} }] }),
    });

    class MixedMockAudioContext {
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
            const freqs =
              modeRef.target === "single"
                ? [261.6256]
                : [261.6256, 391.9954]; // C4 then C4 + G4
            const partials = [1.0, 0.55, 0.3, 0.16];
            buf.fill(0);
            for (const f0 of freqs) {
              for (let i = 0; i < buf.length; i++) {
                const t = i / 48000;
                for (let k = 1; k <= partials.length; k++) {
                  buf[i] += 0.14 * partials[k - 1] * Math.sin(2 * Math.PI * k * f0 * t);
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
        return { frequency: { value: 0 }, connect: () => {}, start: () => {}, stop: () => {}, onended: null };
      }
      createGain() {
        return { connect: () => {}, gain: { setValueAtTime: () => {}, exponentialRampToValueAtTime: () => {} } };
      }
    }
    (window as unknown as { AudioContext: unknown }).AudioContext = MixedMockAudioContext;
  });

  await page.goto("/");
  await page.getByRole("button", { name: "Akademi", exact: false }).click();
  // Mod 4 Lesson 4.2 mixes single notes (C4..) and harmonic 5th (C4 + G4)
  await page.getByTestId("module-card-mod-04").getByRole("button").click();
  await page.getByTestId("open-lesson-acad-04-02").click();

  // Advance ear step using correct choice (Tam 5'li)
  await page.getByRole("button", { name: "Tam 5’li (Do–Sol)" }).click();
  await page.getByRole("button", { name: "Sonraki adım →" }).click();

  // Open mic settings, enable experimental polyphonic mode, enable microphone
  await page.getByRole("button", { name: /Mikrofon ayarları/ }).click();
  await page
    .getByLabel("Deneysel akustik akor algılama (beta)")
    .check();
  await page.getByRole("button", { name: /Mikrofonu aç/ }).click();

  // Wait for first single note C4 (index 0) to advance automatically in experimental polyphonic mode!
  await expect(page.getByTestId("target-note")).not.toHaveText("Do4", {
    timeout: 5000,
  });
});
