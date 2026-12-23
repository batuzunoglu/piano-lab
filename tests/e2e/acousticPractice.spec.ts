import { expect, test } from "@playwright/test";
import { installNativeWebAudioMicFixture } from "./helpers/nativeAudioStream";

async function selectSongFromLibrary(
  page: import("@playwright/test").Page,
  searchQuery: string,
  headingRegex: RegExp,
  filterValue = "all",
) {
  await page.getByRole("button", { name: "Şarkı kütüphanesi" }).click();
  if (filterValue !== "all") {
    await page.getByLabel("Şarkı filtresi").selectOption(filterValue);
  }
  await page.getByRole("searchbox", { name: "Şarkı ara" }).fill(searchQuery);
  await page
    .locator(".song-card")
    .filter({ has: page.locator("h3", { hasText: headingRegex }) })
    .click();
  await expect(page.getByTestId("staff-notation-svg")).toBeVisible({
    timeout: 15000,
  });
}

async function openSong(
  page: import("@playwright/test").Page,
  searchQuery: string,
  headingRegex: RegExp,
  filterValue = "all",
) {
  await page.goto("/");
  await selectSongFromLibrary(page, searchQuery, headingRegex, filterValue);
}

test("persists requested mode and engine across Diagnostics, Ode, and reload while preserving fallback reasons", async ({
  page,
}) => {
  await installNativeWebAudioMicFixture(page, { rejectPitchPleaseWorklet: true });
  await page.goto("/");

  // Start in Diagnostics and select experimental PitchPlease engine
  await page.getByRole("button", { name: /Akustik tanılama/ }).click();
  await expect(page.getByTestId("diagnostics-page")).toBeVisible();
  await page.getByLabel("Tanılama motoru").selectOption("pitchplease-piano");
  await expect(page.getByTestId("diag-selected-engine")).toContainText(
    "PitchPlease",
  );

  // Open Ode from Song Library -> experimental mode & requested engine MUST carry over
  await selectSongFromLibrary(page, "Ode", /^Ode to Joy$/);

  await page.getByRole("button", { name: /Mikrofon ayarları/ }).click();
  await expect(
    page.getByLabel("Deneysel akustik akor algılama (beta)"),
  ).toBeChecked();
  await expect(page.getByLabel("Çoklu nota motoru")).toHaveValue(
    "pitchplease-piano",
  );

  // Reload page -> preference survives reload
  await page.reload();
  await selectSongFromLibrary(page, "Ode", /^Ode to Joy$/);
  await page.getByRole("button", { name: /Mikrofon ayarları/ }).click();
  await expect(
    page.getByLabel("Deneysel akustik akor algılama (beta)"),
  ).toBeChecked();
  await expect(page.getByLabel("Çoklu nota motoru")).toHaveValue(
    "pitchplease-piano",
  );

  // Starting mic with injected worklet error falls back to DSP while keeping requested engine & visible fallback reason
  await page.getByRole("button", { name: /Mikrofonu aç/ }).click();
  await expect(
    page.getByRole("button", { name: /Mikrofonu kapat/ }),
  ).toBeVisible();
  await expect(page.getByTestId("engine-fallback-reason")).toBeVisible({
    timeout: 5000,
  });
  await expect(page.getByTestId("engine-status-pill")).toContainText("DSP");
  await expect(page.getByLabel("Çoklu nota motoru")).toHaveValue(
    "pitchplease-piano",
  );
});

test("canceled playback unblocks microphone promptly and guards explicit mono mode on Ode", async ({
  page,
}) => {
  await installNativeWebAudioMicFixture(page);
  await openSong(page, "Ode", /^Ode to Joy$/);

  // 1. Fresh visit to two-hand simultaneous Ode defaults to experimental polyphonic DSP (no silent mono deadlock!)
  await page.getByRole("button", { name: /Mikrofonu aç/ }).click();
  await expect(
    page.getByRole("button", { name: /Mikrofonu kapat/ }),
  ).toBeVisible();
  await expect(page.getByTestId("engine-status-pill")).toContainText("DSP");
  await expect(page.getByTestId("mono-chord-guard")).toHaveCount(0);

  // 2. Explicitly switch to mono -> guard appears immediately and mono cannot fake-match or advance
  await page.getByRole("button", { name: /Mikrofon ayarları/ }).click();
  await page.getByLabel("Deneysel akustik akor algılama (beta)").uncheck();
  await expect(page.getByTestId("mono-chord-guard")).toBeVisible();
  await expect(page.getByTestId("practice-feedback")).toContainText(
    "Tek nota mikrofonu",
  );
  await expect(page.getByTestId("status-matched")).toContainText("—");
  await expect(page.locator("progress")).toHaveAttribute("value", "0");

  // 3. Start full Ode demo (~25s schedule), stop early, then recover via guard button and play C3+E4
  await page.getByRole("button", { name: /Dinle \/ izle/ }).click();
  await page.waitForTimeout(250);
  await page.getByRole("button", { name: /Durdur/ }).click();

  await page
    .getByTestId("mono-chord-guard")
    .getByRole("button", { name: "Deneysel çoklu notayı aç" })
    .click();
  await expect(page.getByTestId("mono-chord-guard")).toHaveCount(0);

  await page.waitForTimeout(260);
  await page.evaluate(async () => {
    const api = (
      window as unknown as {
        __pianoLabNativeAudio: {
          playSequence: (segs: unknown[]) => Promise<void>;
        };
      }
    ).__pianoLabNativeAudio;
    await api.playSequence([
      {
        startMs: 0,
        durationMs: 700,
        notes: [
          { midi: 48, amplitude: 0.11 },
          { midi: 64, amplitude: 0.11 },
        ],
      },
    ]);
  });

  await expect(page.locator("progress")).toHaveAttribute("value", "1", {
    timeout: 5000,
  });
  await expect(page.getByTestId("target-note")).toHaveText("Mi4");
});

test("native Web Audio completes Ode opening (C3+E4, held C3 + E4 -> F4 -> G4), Academy rep-11, and rejects genuine wrong extra", async ({
  page,
}) => {
  await installNativeWebAudioMicFixture(page);
  await openSong(page, "Ode", /^Ode to Joy$/);

  // Enable experimental DSP beta and open mic
  await page.getByRole("button", { name: /Mikrofon ayarları/ }).click();
  await page.getByLabel("Deneysel akustik akor algılama (beta)").check();
  await page.getByRole("button", { name: /Mikrofonu aç/ }).click();
  await expect(
    page.getByRole("button", { name: /Mikrofonu kapat/ }),
  ).toBeVisible();
  await expect(page.getByTestId("engine-status-pill")).toContainText("DSP");

  // 1. First stream a genuine wrong extra chord C3 + E4 + F#4 (48, 64, 66) -> must NOT accept group 0
  await page.evaluate(async () => {
    const api = (
      window as unknown as {
        __pianoLabNativeAudio: {
          playSequence: (segs: unknown[]) => Promise<void>;
        };
      }
    ).__pianoLabNativeAudio;
    await api.playSequence([
      {
        startMs: 0,
        durationMs: 450,
        notes: [
          { midi: 48, amplitude: 0.11 },
          { midi: 64, amplitude: 0.11 },
          { midi: 66, amplitude: 0.11 },
        ],
      },
    ]);
  });
  await expect(page.getByTestId("status-wrong")).toContainText("Fa♯4", {
    timeout: 5000,
  });
  await expect(page.locator("progress")).toHaveAttribute("value", "0");

  // Wait for release gap so tracker clears before clean phrase
  await page.waitForTimeout(350);

  // 2. Play opening C3+E4 -> held C3 + restruck E4 -> held C3 + F4 -> held C3 + G4 through native Web Audio
  await page.evaluate(async () => {
    const api = (
      window as unknown as {
        __pianoLabNativeAudio: {
          playSequence: (segs: unknown[]) => Promise<void>;
        };
      }
    ).__pianoLabNativeAudio;
    await api.playSequence([
      {
        startMs: 0,
        durationMs: 2600,
        notes: [{ midi: 48, amplitude: 0.1 }], // Sustained C3 across measure
      },
      {
        startMs: 0,
        durationMs: 420,
        notes: [{ midi: 64, amplitude: 0.1 }], // Group 0: E4
      },
      {
        startMs: 700,
        durationMs: 420,
        notes: [{ midi: 64, amplitude: 0.11 }], // Group 1: repeated E4
      },
      {
        startMs: 1400,
        durationMs: 420,
        notes: [{ midi: 65, amplitude: 0.11 }], // Group 2: F4
      },
      {
        startMs: 2100,
        durationMs: 450,
        notes: [{ midi: 67, amplitude: 0.11 }], // Group 3: G4
      },
    ]);
  });

  // Assert group 0..2 advance at minimum cleanly (no phantom A#2 block!)
  await expect
    .poll(
      async () => Number(await page.locator("progress").getAttribute("value")),
      { timeout: 7000 },
    )
    .toBeGreaterThanOrEqual(3);

  // 3. Switch to Academy rep-11 (C3 + G3 + E4 opening) and verify acceptance via native Web Audio
  await openSong(page, "Beethoven", /^Beethoven — Ode to Joy/, "academy");
  await expect(page.getByTestId("target-note")).toHaveText(
    "Do3 + Sol3 + Mi4",
  );
  await page.getByRole("button", { name: /Mikrofonu aç/ }).click();
  await expect(
    page.getByRole("button", { name: /Mikrofonu kapat/ }),
  ).toBeVisible();
  await page.evaluate(async () => {
    const api = (
      window as unknown as {
        __pianoLabNativeAudio: {
          playSequence: (segs: unknown[]) => Promise<void>;
        };
      }
    ).__pianoLabNativeAudio;
    await api.playSequence([
      {
        startMs: 0,
        durationMs: 700,
        notes: [
          { midi: 48, amplitude: 0.1 },
          { midi: 55, amplitude: 0.1 },
          { midi: 64, amplitude: 0.11 },
        ],
      },
    ]);
  });
  await expect(page.locator("progress")).toHaveAttribute("value", "1", {
    timeout: 5000,
  });
});

test("Wait mode aligns immediately, Skip distinguishes skipped notes, and looped poly practice triggers 0 VexFlow SVG redraws", async ({
  page,
}) => {
  await installNativeWebAudioMicFixture(page);
  await openSong(page, "Ode", /^Ode to Joy$/);

  // Enable loop measures 1-2 and experimental poly mic (silent stream)
  await page.getByTestId("loop-toggle").check();
  await page.getByRole("button", { name: /Mikrofon ayarları/ }).click();
  await page.getByLabel("Deneysel akustik akor algılama (beta)").check();
  await page.getByRole("button", { name: /Mikrofonu aç/ }).click();
  await expect(page.getByTestId("staff-notation-svg")).toBeVisible();

  // Attach MutationObserver on .staff-scroll to count full SVG replacements
  await page.evaluate(() => {
    const host = document.querySelector(".staff-scroll");
    (window as unknown as { __svgReplacements: number }).__svgReplacements = 0;
    if (host) {
      const obs = new MutationObserver((mutations) => {
        for (const m of mutations) {
          if (m.addedNodes.length > 0 || m.removedNodes.length > 0) {
            (
              window as unknown as { __svgReplacements: number }
            ).__svgReplacements += 1;
          }
        }
      });
      obs.observe(host, { childList: true });
    }
  });

  // Skip group 0 -> group 1 aligns immediately at strike line, status-skipped shows 1, staff marks group 0 as skipped
  await page.getByRole("button", { name: "Notayı atla" }).click();
  await expect(page.getByTestId("target-note")).toHaveText("Mi4");
  await expect(page.getByTestId("status-skipped")).toContainText("1");
  await expect(
    page.locator('.falling-note[data-group="1"]'),
  ).toHaveClass(/\bis-current\b/);
  await expect(
    page.locator('.vf-stavenote[data-group-index="0"]').first(),
  ).toHaveAttribute("data-status", "skipped");

  // Play group 1 (E4) on screen keyboard -> advances to group 2, shows visible last-accepted-badge, cursor snaps to beat 2
  await page.getByRole("button", { name: "Mi4", exact: true }).click();
  await expect(page.getByTestId("target-note")).toHaveText("Fa4");
  await expect(page.getByTestId("last-accepted-badge")).toContainText("Mi4");
  await expect(page.locator(".falling-roll")).toHaveAttribute(
    "data-cursor",
    /^2\.000$/,
  );

  // Confirm 0 full SVG childList replacements across idle frames, loop, skip, and acceptance!
  await page.waitForTimeout(700);
  const svgReplacements = await page.evaluate(
    () =>
      (window as unknown as { __svgReplacements: number }).__svgReplacements,
  );
  expect(svgReplacements).toBe(0);
});

test("correct targets + tentative ghost advance exactly one group while genuine wrong extras block and views stay synced", async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem(
      "pianolab:recognition-config:v1",
      JSON.stringify({ version: 1, dspMinConfidence: 0.76 }),
    );
  });
  await installNativeWebAudioMicFixture(page);
  await openSong(page, "Ode", /^Ode to Joy$/);

  await page.getByRole("button", { name: /Mikrofon ayarları/ }).click();
  await page.getByLabel("Deneysel akustik akor algılama (beta)").check();
  await page.getByRole("button", { name: /Mikrofonu aç/ }).click();
  await expect(
    page.getByRole("button", { name: /Mikrofonu kapat/ }),
  ).toBeVisible();
  await expect(page.getByTestId("engine-status-pill")).toContainText("DSP");

  // 1. Stream loud genuine wrong extra chord C3 + E4 + F#4 (0.13, 0.11, 0.11) -> MUST block progression
  await page.evaluate(async () => {
    const api = (
      window as unknown as {
        __pianoLabNativeAudio: {
          playSequence: (segs: unknown[]) => Promise<void>;
        };
      }
    ).__pianoLabNativeAudio;
    await api.playSequence([
      {
        startMs: 0,
        durationMs: 420,
        notes: [
          { midi: 48, amplitude: 0.13 },
          { midi: 64, amplitude: 0.11 },
          { midi: 66, amplitude: 0.11 },
        ],
      },
    ]);
  });
  await expect(page.getByTestId("status-wrong")).toContainText("Fa♯4", {
    timeout: 5000,
  });
  await expect(page.locator("progress")).toHaveAttribute("value", "0");

  // Release gap before playing targets + soft tentative F#4
  await page.waitForTimeout(350);
  await page.evaluate(() => {
    (
      window as unknown as { __pianoLabTrace?: { clear: () => void } }
    ).__pianoLabTrace?.clear();
  });

  // 2. Stream C3 (0..580 ms) + soft tentative F#4 (15..360 ms, 0.056 -> <0.76) so C3 keeps F#4 tentative
  // while E4 arrives at 110..580 ms (within 260 ms spread). Thus F#4 is ALWAYS stabilized in trackedActive before
  // C3+E4 can complete their hold, and stops before C3+E4 end so F#4 never peaks alone at head or tail.
  await page.evaluate(async () => {
    const api = (
      window as unknown as {
        __pianoLabNativeAudio: {
          playSequence: (segs: unknown[]) => Promise<void>;
        };
      }
    ).__pianoLabNativeAudio;
    await api.playSequence([
      {
        startMs: 0,
        durationMs: 580,
        notes: [{ midi: 48, amplitude: 0.13 }],
      },
      {
        startMs: 15,
        durationMs: 345,
        notes: [{ midi: 66, amplitude: 0.056 }],
      },
      {
        startMs: 110,
        durationMs: 470,
        notes: [{ midi: 64, amplitude: 0.11 }],
      },
    ]);
  });

  // Verify ALL acceptance & view cues together in a single atomic DOM snapshot polled at 25 ms
  // (avoids Playwright's default 500 ms backoff sleeping past the 480 ms lastAccepted flash and proves
  // that every view updates synchronously on acceptance of group 0):
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const progressVal =
            document.querySelector("progress")?.getAttribute("value") ?? null;
          const badge =
            document.querySelector('[data-testid="last-accepted-badge"]')
              ?.textContent ?? null;
          const rollFlash = Boolean(
            document.querySelector(
              '.falling-note[data-group="0"].is-accepted-flash',
            ),
          );
          const rollCurrent = Boolean(
            document.querySelector('.falling-note[data-group="1"].is-current'),
          );
          const rollCursor =
            document
              .querySelector(".falling-roll")
              ?.getAttribute("data-cursor") ?? null;
          const staff0 =
            document
              .querySelector('.vf-stavenote[data-group-index="0"]')
              ?.getAttribute("data-status") ?? null;
          const staff1 =
            document
              .querySelector('.vf-stavenote[data-group-index="1"]')
              ?.getAttribute("data-status") ?? null;
          const targetNote =
            document.querySelector('[data-testid="target-note"]')
              ?.textContent ?? null;
          const wrongText =
            document.querySelector('[data-testid="status-wrong"] strong')
              ?.textContent ?? null;
          const e4Target = Boolean(
            document
              .querySelector('button[aria-label="Mi4"]')
              ?.classList.contains("target"),
          );
          const c3Sustained = Boolean(
            document
              .querySelector('button[aria-label="Do3"]')
              ?.classList.contains("sustained"),
          );
          const wrongKeys =
            document.querySelectorAll(".piano .key.wrong").length;
          return {
            progressVal,
            hasBadge: Boolean(badge && badge.includes("Do3 · Mi4")),
            rollFlash,
            rollCurrent,
            rollCursor,
            staff0,
            staff1,
            targetNote,
            wrongText,
            e4Target,
            c3Sustained,
            wrongKeys,
          };
        }),
      { intervals: [25, 25, 25, 25], timeout: 5000 },
    )
    .toEqual({
      progressVal: "1",
      hasBadge: true,
      rollFlash: true,
      rollCurrent: true,
      rollCursor: "1.000",
      staff0: "accepted-flash",
      staff1: "active",
      targetNote: "Mi4",
      wrongText: "—",
      e4Target: true,
      c3Sustained: true,
      wrongKeys: 0,
    });

  // Once the 480 ms acceptance flash clears, staff group 0 settles to "accepted" while wrong keys & progress stay clean
  await expect(
    page.locator('.vf-stavenote[data-group-index="0"]').first(),
  ).toHaveAttribute("data-status", "accepted", { timeout: 2000 });
  await expect(page.locator(".piano .key.wrong")).toHaveCount(0);

  // Wait long enough for any accidental double-triggering if attackIds weren't consumed cleanly
  await page.waitForTimeout(350);
  await expect(page.locator("progress")).toHaveAttribute("value", "1");

  // Confirm trace explicitly captured an accepted frame containing tentativeExtraMidis: [66]
  const traceEntries = await page.evaluate(
    () =>
      (
        window as unknown as {
          __pianoLabTrace?: {
            getEntries: () => Array<{
              accepted: boolean;
              groupIndex: number | null;
              tentativeExtraMidis?: number[];
              renderedWrongMidis: number[];
            }>;
          };
        }
      ).__pianoLabTrace?.getEntries() ?? [],
  );
  const acceptedTrace = traceEntries.find(
    (entry) =>
      entry.accepted &&
      entry.groupIndex === 0 &&
      (entry.tentativeExtraMidis ?? []).includes(66),
  );
  expect(acceptedTrace).toBeDefined();
  expect(acceptedTrace?.renderedWrongMidis).toEqual([]);
});

test("Issue #13: fresh-visit staggered & unequal-velocity chords advance, rejected detections never masquerade as accepted, and Frère Jacques advances", async ({
  page,
}) => {
  await installNativeWebAudioMicFixture(page);
  await openSong(page, "Ode", /^Ode to Joy$/);

  // Do NOT open Microphone settings — turn mic on directly on fresh visit
  await page.getByRole("button", { name: /Mikrofonu aç/ }).click();
  await expect(
    page.getByRole("button", { name: /Mikrofonu kapat/ }),
  ).toBeVisible();
  await expect(page.getByTestId("engine-status-pill")).toContainText("DSP");

  // 1. Slow sequential C3 -> E4 (420 ms apart) in strict mode MUST reject with truthful reason and 0 accepted keys
  await page.evaluate(async () => {
    const api = (
      window as unknown as {
        __pianoLabNativeAudio: {
          playSequence: (segs: unknown[]) => Promise<void>;
        };
      }
    ).__pianoLabNativeAudio;
    await api.playSequence([
      { startMs: 0, durationMs: 900, notes: [{ midi: 48, amplitude: 0.11 }] },
      { startMs: 420, durationMs: 650, notes: [{ midi: 64, amplitude: 0.11 }] },
    ]);
  });
  await expect(page.getByTestId("practice-feedback")).toHaveAttribute(
    "data-gate-reason",
    "arpeggio-spread",
    { timeout: 5000 },
  );
  await expect(page.getByTestId("practice-feedback")).toContainText("aralıklı");
  await expect(page.locator("progress")).toHaveAttribute("value", "0");
  await expect(page.locator(".piano .key.accepted")).toHaveCount(0);

  await page.waitForTimeout(350);

  // 2. Confident wrong extra (C3 + E4 + F#4) MUST NOT mark C3/E4 accepted; releasing clears stale wrong state
  await page.evaluate(async () => {
    const api = (
      window as unknown as {
        __pianoLabNativeAudio: {
          playSequence: (segs: unknown[]) => Promise<void>;
        };
      }
    ).__pianoLabNativeAudio;
    await api.playSequence([
      {
        startMs: 0,
        durationMs: 450,
        notes: [
          { midi: 48, amplitude: 0.11 },
          { midi: 64, amplitude: 0.11 },
          { midi: 66, amplitude: 0.11 },
        ],
      },
    ]);
  });
  await expect(page.getByTestId("status-wrong")).toContainText("Fa♯4", {
    timeout: 5000,
  });
  await expect(page.locator(".piano .key.accepted")).toHaveCount(0);
  await expect(page.locator("progress")).toHaveAttribute("value", "0");
  // Wait for silence -> wrong chip MUST clear cleanly (no stale sticky red error!)
  await expect(page.getByTestId("status-wrong")).toContainText("—", {
    timeout: 4000,
  });

  // 3. Staggered (70ms) + unequal-velocity (loud bass 0.13, soft E4 0.06) opening advances automatically
  await page.evaluate(async () => {
    const api = (
      window as unknown as {
        __pianoLabNativeAudio: {
          playSequence: (segs: unknown[]) => Promise<void>;
        };
      }
    ).__pianoLabNativeAudio;
    await api.playSequence([
      { startMs: 0, durationMs: 850, notes: [{ midi: 48, amplitude: 0.13 }] },
      { startMs: 70, durationMs: 780, notes: [{ midi: 64, amplitude: 0.06 }] },
    ]);
  });
  await expect(page.locator("progress")).toHaveAttribute("value", "1", {
    timeout: 5000,
  });
  await expect(page.getByTestId("target-note")).toHaveText("Mi4");

  // Confirm synchronized bounded trace exposes full diagnostic fields and exportJson()
  const exported = await page.evaluate(() => {
    const api = (
      window as unknown as {
        __pianoLabTrace?: {
          getEntries: () => Array<Record<string, unknown>>;
          exportJson: () => string;
        };
      }
    ).__pianoLabTrace;
    return api ? { entries: api.getEntries(), jsonLen: api.exportJson().length } : null;
  });
  expect(exported).not.toBeNull();
  expect(exported!.jsonLen).toBeGreaterThan(50);
  const acceptRow = exported!.entries.find(
    (e) => e.accepted === true && e.groupIndex === 0,
  );
  expect(acceptRow).toBeDefined();
  expect(acceptRow?.expectedGroupId).toBe(0);
  expect(acceptRow?.expectedMidis).toEqual([48, 64]);
  expect(acceptRow?.statePositionBefore).toBe(0);
  expect(acceptRow?.statePositionAfter).toBe(1);
  expect(acceptRow?.holdFrames).toBeGreaterThanOrEqual(2);
  expect(acceptRow?.holdElapsedMs).toBeGreaterThanOrEqual(30);

  // 4. Third simultaneous song: Frère Jacques (opening C3 + C4 octave)
  await openSong(page, "Frère", /^Frère Jacques$/);
  await expect(page.getByTestId("target-note")).toHaveText("Do3 + Do4");
  await page.getByRole("button", { name: /Mikrofonu aç/ }).click();
  await expect(
    page.getByRole("button", { name: /Mikrofonu kapat/ }),
  ).toBeVisible();
  await page.evaluate(async () => {
    const api = (
      window as unknown as {
        __pianoLabNativeAudio: {
          playSequence: (segs: unknown[]) => Promise<void>;
        };
      }
    ).__pianoLabNativeAudio;
    await api.playSequence([
      {
        startMs: 0,
        durationMs: 700,
        notes: [
          { midi: 48, amplitude: 0.11 },
          { midi: 60, amplitude: 0.11 },
        ],
      },
    ]);
  });
  await expect(page.locator("progress")).toHaveAttribute("value", "1", {
    timeout: 5000,
  });
});
