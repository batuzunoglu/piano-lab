import { expect, test } from "@playwright/test";

test("Ode to Joy synchronizes simultaneous C3+E4, sustained accompaniment, repeated-note attacks, and two-hand fingering via MIDI", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const input = {
      onmidimessage: null as null | ((e: { data: Uint8Array }) => void),
    };
    Object.defineProperty(navigator, "requestMIDIAccess", {
      value: async () => ({
        inputs: new Map([["test", input]]),
        onstatechange: null,
      }),
    });
    (window as unknown as { sendMidi: (data: number[]) => void }).sendMidi = (
      data,
    ) => input.onmidimessage?.({ data: Uint8Array.from(data) });
  });

  await page.goto("/");
  await page.getByRole("button", { name: "Şarkı kütüphanesi" }).click();
  await page.getByRole("searchbox", { name: "Şarkı ara" }).fill("Ode");
  await page.getByRole("button", { name: /Ode to Joy/ }).click();

  await expect(page.getByTestId("target-note")).toHaveText("Do3 + Mi4");
  await expect(page.getByTestId("staff-notation-svg")).toBeVisible({
    timeout: 15000,
  });

  // Both C3 (48) and E4 (64) keys are highlighted as targets
  await expect(page.getByRole("button", { name: "Do3", exact: true })).toHaveClass(
    /\btarget\b/,
  );
  await expect(page.getByRole("button", { name: "Mi4", exact: true })).toHaveClass(
    /\btarget\b/,
  );

  // Separate left-hand and right-hand fingering instructions with note+octave, finger number, finger name, and Press action
  const leftGuide = page.getByTestId("finger-guide-L");
  const rightGuide = page.getByTestId("finger-guide-R");
  await expect(leftGuide).toContainText("SOL EL");
  await expect(leftGuide).toContainText("Do3");
  await expect(leftGuide).toContainText("Parmak 5");
  await expect(leftGuide).toContainText("Serçe parmak");
  await expect(leftGuide).toContainText("Bas");

  await expect(rightGuide).toContainText("SAĞ EL");
  await expect(rightGuide).toContainText("Mi4");
  await expect(rightGuide).toContainText("Parmak 3");
  await expect(rightGuide).toContainText("Orta parmak");
  await expect(rightGuide).toContainText("Bas");

  // Falling notes C3 (data-note=48) and E4 (data-note=64) sit at identical bottom Y at the strike line, with C3 taller (4 beats vs 1 beat)
  const c3Bar = page.locator('.falling-note[data-group="0"][data-note="48"]');
  const e4Bar = page.locator('.falling-note[data-group="0"][data-note="64"]');
  await expect(c3Bar).toHaveClass(/\bis-current\b/);
  await expect(e4Bar).toHaveClass(/\bis-current\b/);
  await expect
    .poll(async () => {
      const b1 = await c3Bar.boundingBox();
      const b2 = await e4Bar.boundingBox();
      if (!b1 || !b2) return 999;
      return Math.abs(b1.y + b1.height - (b2.y + b2.height));
    })
    .toBeLessThan(2);

  const boxC3 = (await c3Bar.boundingBox())!;
  const boxE4 = (await e4Bar.boundingBox())!;
  expect(boxC3.height).toBeGreaterThan(boxE4.height * 2);

  // Connect MIDI and send partial C3 -> matched Do3, missing Mi4, does NOT advance
  await page.getByRole("button", { name: "MIDI bağla", exact: true }).click();
  const send = (data: number[]) =>
    page.evaluate(
      (d) =>
        (window as unknown as { sendMidi: (x: number[]) => void }).sendMidi(d),
      data,
    );

  await send([144, 48, 100]);
  await expect(page.getByTestId("target-note")).toHaveText("Do3 + Mi4");
  await expect(page.getByTestId("status-matched")).toContainText("Do3");
  await expect(page.getByTestId("status-missing")).toContainText("Mi4");

  // Add simultaneous E4 -> advances EXACTLY ONE group to Group 1 (Mi4), while Do3 remains sustained
  await send([144, 64, 100]);
  await expect(page.getByTestId("target-note")).toHaveText("Mi4");
  await expect(page.locator("progress")).toHaveAttribute("value", "1");
  await expect(page.getByTestId("status-sustained")).toContainText("Do3");
  await expect(page.getByRole("button", { name: "Do3", exact: true })).toHaveClass(
    /\bsustained\b/,
  );
  await expect(c3Bar).toHaveClass(/\bis-sustained\b/);
  await expect(leftGuide).toContainText("Tut");
  await expect(rightGuide).toContainText("Bırak ve bas");

  // Wrong note Fa4 while Do3 stays sustained shows in status-wrong without advancing
  await send([128, 64, 0]);
  await send([144, 65, 100]);
  await expect(page.getByTestId("target-note")).toHaveText("Mi4");
  await expect(page.getByTestId("status-wrong")).toContainText("Fa4");
  await send([128, 65, 0]);

  // Fresh Mi4 attack while keeping Do3 held advances cleanly to Group 2 (Fa4)
  await send([144, 64, 100]);
  await expect(page.getByTestId("target-note")).toHaveText("Fa4");
  await expect(page.locator("progress")).toHaveAttribute("value", "2");
  await expect(page.getByTestId("status-sustained")).toContainText("Do3");

  // Complete Group 2 (Fa4) and Group 3 (Sol4), keeping Sol4 held across transition into Group 4 (Sol3 + Sol4)
  await send([128, 64, 0]);
  await send([144, 65, 100]);
  await expect(page.getByTestId("target-note")).toHaveText("Sol4");
  await send([128, 65, 0]);
  await send([128, 48, 0]);
  await send([144, 67, 100]);
  await expect(page.getByTestId("target-note")).toHaveText("Sol3 + Sol4");
  await expect(leftGuide).toContainText("Bırak");

  // Pressing Sol3 while Sol4 is STILL held from Group 3 must NOT satisfy repeated Sol4
  await send([144, 55, 100]);
  await expect(page.getByTestId("target-note")).toHaveText("Sol3 + Sol4");
  await expect(page.getByTestId("practice-feedback")).toContainText("bırakıp");

  // Release Sol4 and press Sol4 freshly -> advances Group 4 cleanly
  await send([128, 67, 0]);
  await send([144, 67, 100]);
  await expect(page.getByTestId("target-note")).toHaveText("Fa4");
  await expect(page.locator("progress")).toHaveAttribute("value", "5");
});

test("Fingering visibility setting applies across all views; hand, loop, listen-repeat, playback, and imported MIDI work accurately", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Şarkı kütüphanesi" }).click();
  await page.getByRole("searchbox", { name: "Şarkı ara" }).fill("Ode");
  await page.getByRole("button", { name: /Ode to Joy/ }).click();

  // Verify fingering toggle hides finger numbers in combined, keyboard, and staff views
  await expect(page.locator(".key-finger").first()).toBeVisible();
  await expect(page.locator(".falling-note b").first()).toBeVisible();
  await page.getByLabel("Parmak numaraları").uncheck();

  await expect(page.locator(".key-finger")).toHaveCount(0);
  await expect(page.locator(".falling-note b")).toHaveCount(0);
  await expect(page.getByTestId("fingers-hidden-note")).toBeVisible();
  await expect(page.getByTestId("finger-guide")).not.toContainText("Parmak 5");

  await page.getByLabel("Görünüm").selectOption("keyboard");
  await expect(page.locator(".key-finger")).toHaveCount(0);
  await expect(page.locator(".falling-note b")).toHaveCount(0);

  await page.getByLabel("Görünüm").selectOption("staff");
  await expect(page.locator(".key-finger")).toHaveCount(0);

  await page.getByLabel("Parmak numaraları").check();
  await expect(page.locator(".key-finger").first()).toBeVisible();
  await page.getByLabel("Görünüm").selectOption("combined");

  // Switch R / L / all hands
  await page.getByLabel("El seçimi").selectOption("R");
  await expect(page.getByTestId("target-note")).toHaveText("Mi4");
  await expect(page.getByTestId("finger-guide-L")).toHaveCount(0);
  await expect(page.getByTestId("finger-guide-R")).toBeVisible();

  await page.getByLabel("El seçimi").selectOption("L");
  await expect(page.getByTestId("target-note")).toHaveText("Do3");
  await expect(page.getByTestId("finger-guide-R")).toHaveCount(0);
  await expect(page.getByTestId("finger-guide-L")).toBeVisible();

  await page.getByLabel("El seçimi").selectOption("all");
  await expect(page.getByTestId("target-note")).toHaveText("Do3 + Mi4");

  // Loop mode (bars 2..2) and Listen-and-repeat mode Phrase 2 stay synchronized
  await page.getByTestId("loop-toggle").check();
  await page.getByLabel("Başlangıç ölçüsü").fill("2");
  await page.getByLabel("Bitiş ölçüsü").fill("2");
  await expect(page.getByTestId("target-note")).toHaveText("Sol3 + Sol4");
  await page.getByTestId("loop-toggle").uncheck();

  await page.getByLabel("Çalışma biçimi").selectOption("listen-repeat");
  await page.getByRole("button", { name: "Sonraki cümle →" }).click();
  await expect(page.getByTestId("target-note")).toHaveText("Do3 + Do4");

  // Playback starts and stops cleanly
  await page.getByRole("button", { name: "Dinle / izle" }).click();
  await expect(
    page.getByRole("button", { name: "Durdur", exact: false }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Durdur", exact: false }).click();

  // Imported MIDI never displays authoritative finger numbers
  await page.getByRole("button", { name: "Şarkı kütüphanesi" }).click();
  const track = [0, 144, 60, 90, 96, 128, 60, 0, 0, 255, 47, 0];
  const bytes = Buffer.from([
    77, 84, 104, 100, 0, 0, 0, 6, 0, 0, 0, 1, 0, 96,
    77, 84, 114, 107, 0, 0, 0, track.length, ...track,
  ]);
  await page.getByLabel("MIDI içe aktar").setInputFiles({
    name: "Unreviewed.mid",
    mimeType: "audio/midi",
    buffer: bytes,
  });
  await expect(page.getByTestId("imported-midi-finger-note")).toBeVisible();
  await expect(page.locator(".key-finger")).toHaveCount(0);
  await expect(page.locator(".falling-note b")).toHaveCount(0);
  await expect(page.getByLabel("Parmak numaraları")).toBeDisabled();
});

test("Experimental polyphonic mic + arpeggio fallback advances multi-note Ode to Joy group and localizes to English cleanly", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const modeRef = { target: "c3" as "c3" | "e4" };
    (window as unknown as { __setNote: (m: "c3" | "e4") => void }).__setNote = (
      m,
    ) => {
      modeRef.target = m;
    };
    Object.defineProperty(navigator.mediaDevices, "enumerateDevices", {
      value: async () => [{ kind: "audioinput", deviceId: "mic1", label: "Mock Mic" }],
    });
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      value: async () => ({ getTracks: () => [{ stop: () => {} }] }),
    });
    class TwoNoteMockAudioContext {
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
            const f0 = modeRef.target === "c3" ? 130.8128 : 329.6276;
            const partials = [1.0, 0.55, 0.3, 0.16];
            buf.fill(0);
            for (let i = 0; i < buf.length; i++) {
              const t = i / 48000;
              for (let k = 1; k <= partials.length; k++) {
                buf[i] += 0.15 * partials[k - 1] * Math.sin(2 * Math.PI * k * f0 * t);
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
    (window as unknown as { AudioContext: unknown }).AudioContext =
      TwoNoteMockAudioContext;
  });

  await page.goto("/");
  await page.getByLabel("Dil / Language").selectOption("en");
  await page.getByRole("button", { name: /Song library/ }).click();
  await page.getByRole("searchbox", { name: "Search songs" }).fill("Ode");
  await page.getByRole("button", { name: /Ode to Joy/ }).click();

  await expect(page.getByTestId("target-note")).toHaveText("C3 + E4");
  await expect(page.getByTestId("finger-guide-L")).toContainText("LEFT HAND");
  await expect(page.getByTestId("finger-guide-L")).toContainText("Little finger");
  await expect(page.getByTestId("finger-guide-R")).toContainText("RIGHT HAND");
  await expect(page.getByTestId("finger-guide-R")).toContainText("Middle finger");
  await expect(page.getByTestId("practice-note-status")).not.toContainText("Parmak");

  // Layout fits mobile or desktop viewport cleanly
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);

  // Enable experimental polyphonic mic + arpeggio fallback together -> no deadlock!
  await page.getByLabel("Play chord notes one at a time (arpeggio fallback)").check();
  await page.getByRole("button", { name: /Microphone settings/ }).click();
  await page
    .getByLabel("Experimental acoustic chord detection (beta)")
    .check();
  await page.getByRole("button", { name: /Enable microphone/ }).click();

  // Wait for C3 partial match, then switch signal to E4 -> Group 0 advances to E4!
  await expect(page.getByTestId("status-matched")).toContainText("C3", {
    timeout: 5000,
  });
  await page.evaluate(() =>
    (window as unknown as { __setNote: (m: "c3" | "e4") => void }).__setNote(
      "e4",
    ),
  );
  await expect(page.getByTestId("target-note")).toHaveText("E4", {
    timeout: 5000,
  });
});
