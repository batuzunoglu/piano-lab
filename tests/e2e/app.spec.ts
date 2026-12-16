import { test, expect } from "@playwright/test";
test("learn a lesson, recover progress, export and restore", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Çalışmaya başla" }).click();
  await expect(
    page.getByRole("heading", { name: "01 · Orta Do ve oturuş" }),
  ).toBeVisible();
  for (let i = 0; i < 4; i++)
    await page.getByRole("button", { name: "Do4", exact: true }).click();
  await expect(
    page.getByText("Çalışma kaydedildi.", { exact: false }),
  ).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "İlerlemem" }).click();
  await expect(page.getByText("Ekran kontrolü", { exact: true })).toBeVisible();
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Yedek dışa aktar" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("piano-lab-yedek.json");
  await page
    .getByLabel("Yedek geri yükle")
    .setInputFiles(await download.path());
  await expect(page.getByText("Yedek geri yüklendi.")).toBeVisible();
});
test("songs, search, hands, playback, metronome and mobile layout", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Şarkı kütüphanesi" }).click();
  await page.getByRole("searchbox", { name: "Şarkı ara" }).fill("Ode");
  await page.getByRole("button", { name: /Ode to Joy/ }).click();
  await page.getByLabel("El seçimi").selectOption("L");
  await expect(page.getByTestId("target-note")).toHaveText("Do3");
  await page.getByLabel("El seçimi").selectOption("all");
  await expect(page.getByTestId("target-note")).toHaveText("Do3 + Mi4");
  await page.getByRole("button", { name: "Dinle / izle" }).click();
  await expect(
    page.getByRole("button", { name: "Durdur", exact: false }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Durdur", exact: false }).click();
  await page.getByRole("button", { name: "Metronom: kapalı" }).click();
  await expect(
    page.getByRole("button", { name: "Metronom: açık" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Metronom: açık" }).click();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
test("complete a chord course quiz and keep self-check separate", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Akor atölyesi" }).click();
  await page.getByRole("button", { name: /01.*Majör üçlüler/ }).click();
  await page.getByLabel("Çalışma modu").selectOption("quiz");
  await expect(
    page.getByRole("button", { name: "Notaları göster" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Notaları göster" }).click();
  for (const [i, notes] of [
    ["Do4", "Mi4", "Sol4"],
    ["Fa4", "La4", "Do5"],
    ["Sol4", "Si4", "Re5"],
    ["Do4", "Mi4", "Sol4"],
  ].entries()) {
    for (const n of notes)
      await page.getByRole("button", { name: n, exact: true }).click();
    await page
      .getByRole("button", { name: i === 3 ? "Dersi bitir" : "Sonraki akor" })
      .click();
  }
  await expect(
    page.getByRole("button", { name: "Ders kaydedildi", exact: false }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "Akor atölyesi" }).click();
  await page.getByRole("button", { name: /Bir akor, birçok renk/ }).click();
  await page.getByLabel("Giriş yöntemi").selectOption("self");
  await page.getByRole("button", { name: "Çaldım · öz değerlendirme" }).click();
  await page.getByRole("button", { name: "İlerlemem" }).click();
  await expect(
    page.getByText("Öz değerlendirme", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Ekran kontrolü", { exact: true })).toBeVisible();
});
test("MIDI import and invalid backup are safe", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Şarkı kütüphanesi" }).click();
  const track = [0, 144, 60, 90, 96, 128, 60, 0, 0, 255, 47, 0];
  const bytes = Buffer.from([
    77,
    84,
    104,
    100,
    0,
    0,
    0,
    6,
    0,
    0,
    0,
    1,
    0,
    96,
    77,
    84,
    114,
    107,
    0,
    0,
    0,
    track.length,
    ...track,
  ]);
  await page.getByLabel("MIDI içe aktar").setInputFiles({
    name: "My tune.mid",
    mimeType: "audio/midi",
    buffer: bytes,
  });
  await expect(page.getByRole("heading", { name: "My tune" })).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Şarkı kütüphanesi" }).click();
  await page.getByRole("searchbox", { name: "Şarkı ara" }).fill("My tune");
  await expect(page.getByRole("button", { name: /My tune/ })).toBeVisible();
  await page.getByRole("button", { name: "İlerlemem" }).click();
  await page.getByLabel("Yedek geri yükle").setInputFiles({
    name: "broken.json",
    mimeType: "application/json",
    buffer: Buffer.from('{"version":99}'),
  });
  await expect(page.getByText(/Yedek yüklenemedi/)).toBeVisible();
});
test("keyboard, permission failure and no remote runtime requests", async ({
  page,
}) => {
  const remote: string[] = [];
  page.on("request", (r) => {
    if (
      !r.url().startsWith("http://127.0.0.1:5173") &&
      !r.url().startsWith("data:")
    )
      remote.push(r.url());
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      value: async () => {
        throw new DOMException("Denied", "NotAllowedError");
      },
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Çalışmaya başla" }).click();
  await page
    .getByRole("button", { name: "Mikrofonu aç", exact: false })
    .click();
  await expect(page.getByText(/Mikrofon izni alınamadı/)).toBeVisible();
  await page.locator("h1").click();
  for (let i = 0; i < 4; i++) await page.keyboard.press("a");
  await expect(
    page.getByText("Çalışma kaydedildi.", { exact: false }),
  ).toBeVisible();
  expect(remote).toEqual([]);
});
test("dashboard and mobile visual capture", async ({ page }, testInfo) => {
  await page.goto("/");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: `test-results/dashboard-${testInfo.project.name}.png`,
    fullPage: true,
  });
});
test("MIDI held extras survive retry and MIDI detection feedback updates", async ({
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
  await page.getByRole("button", { name: "Akor atölyesi" }).click();
  await page.getByRole("button", { name: /Bir akor, birçok renk/ }).click();
  await page.getByLabel("Giriş yöntemi").selectOption("block");
  await page.getByRole("button", { name: "MIDI bağla", exact: true }).click();
  await expect(page.getByText("1 MIDI girişi bağlı")).toBeVisible();
  const send = (data: number[]) =>
    page.evaluate(
      (data) =>
        (window as unknown as { sendMidi: (data: number[]) => void }).sendMidi(
          data,
        ),
      data,
    );
  await send([144, 65, 100]);
  await page.getByRole("button", { name: "Tekrar", exact: false }).click();
  for (const n of [60, 64, 67]) await send([144, n, 100]);
  await expect(
    page.getByText("✓ Akor tamamlandı", { exact: true }),
  ).toHaveCount(0);
  for (const n of [65, 60, 64, 67]) await send([128, n, 0]);
  for (const n of [60, 64, 67]) await send([144, n, 100]);
  await expect(
    page.getByText("✓ Akor tamamlandı", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Stüdyom" }).click();
  await page.getByRole("button", { name: "Çalışmaya başla" }).click();
  await page.getByRole("button", { name: "MIDI bağla", exact: true }).click();
  await send([144, 60, 100]);
  await expect(
    page.locator(".practice-metrics>div").nth(1).locator("strong"),
  ).toHaveText("Do4");
});
test("lesson and chord searches retain original lesson indices", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Öğrenme yolu" }).click();
  await page
    .getByRole("searchbox", { name: "Ders ara", exact: true })
    .fill("Sol el: 5");
  await page.getByRole("button", { name: /04.*Sol el: 5/ }).click();
  await expect(page.getByTestId("target-note")).toHaveText("Do3");
  await page.getByRole("button", { name: "Akor atölyesi" }).click();
  await page.getByRole("searchbox", { name: "Akor dersi ara" }).fill("Yedili");
  await page.getByRole("button", { name: /07.*Yedili/ }).click();
  await expect(
    page.getByRole("heading", { name: "Yedili akorlar" }),
  ).toBeVisible();
});
test("falling notes align with fixed keys, descend and wait; fingers remain visible", async ({
  page,
}, info) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Öğrenme yolu" }).click();
  await page.getByRole("button", { name: /02.*Sağ el: 5 parmak/ }).click();
  const key = page.getByRole("button", { name: "Do4", exact: true });
  const note = page.locator('.falling-note[data-index="0"]');
  await expect(note.locator("b")).toHaveText("1");
  await expect(key.locator(".key-finger")).toHaveText("1");
  const kb = await key.boundingBox();
  const nb = await note.boundingBox();
  expect(Math.abs(kb!.x + kb!.width / 2 - nb!.x - nb!.width / 2)).toBeLessThan(
    1,
  );
  await expect(page.locator(".roll-toolbar")).toContainText("Sıra sende", {
    timeout: 5000,
  });
  const pending = page.locator('.falling-note[data-index="1"]');
  const relativeY = async () =>
    pending.evaluate(
      (el) =>
        el.getBoundingClientRect().top -
        el.parentElement!.getBoundingClientRect().top,
    );
  const before = await relativeY();
  const countBefore = await page.locator(".piano .key").count();
  await key.click();
  await expect(page.getByTestId("target-note")).toHaveText("Re4");
  await expect.poll(relativeY).toBeGreaterThan(before + 20);
  const after = await key.boundingBox();
  expect(after!.x).toBeCloseTo(kb!.x, 1);
  expect(after!.width).toBeCloseTo(kb!.width, 1);
  expect(await page.locator(".piano .key").count()).toBe(countBefore);
  await expect(
    page
      .getByRole("button", { name: "Re4", exact: true })
      .locator(".key-finger"),
  ).toHaveText("2");
  await expect(page.locator(".roll-toolbar")).toContainText("Sıra sende");
  const cursor = await page
    .locator(".falling-roll")
    .getAttribute("data-cursor");
  await page.waitForTimeout(300);
  expect(await page.locator(".falling-roll").getAttribute("data-cursor")).toBe(
    cursor,
  );
  await page.getByRole("button", { name: "Dinle / izle" }).click();
  await expect(page.locator(".roll-toolbar")).toContainText("Tempo ile akış");
  await expect
    .poll(async () =>
      Number(await page.locator(".falling-roll").getAttribute("data-cursor")),
    )
    .toBeGreaterThan(1.1);
  await page.getByRole("button", { name: "Durdur", exact: false }).click();
  await expect(page.locator(".roll-toolbar")).toContainText("Sıra sende");
  await page
    .locator(".practice-instrument")
    .screenshot({
      path: `test-results/falling-notes-${info.project.name}.png`,
    });
});
test("reduced motion holds the roll still and exposes finger guidance", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await page.getByRole("button", { name: "Çalışmaya başla" }).click();
  await expect(
    page.getByRole("button", { name: "Do4", exact: true }),
  ).toHaveAccessibleDescription("Hedef tuş. Önerilen parmak: 1");
  await expect(page.locator(".roll-toolbar")).toContainText("Sıra sende");
  const note = page.locator('.falling-note[data-index="0"]');
  const transform = await note.evaluate((el) => getComputedStyle(el).transform);
  await page.waitForTimeout(200);
  expect(await note.evaluate((el) => getComputedStyle(el).transform)).toBe(
    transform,
  );
  await page.getByRole("button", { name: "Dinle / izle" }).click();
  await page.waitForTimeout(150);
  const during = await note.evaluate((el) => getComputedStyle(el).transform);
  await page.waitForTimeout(200);
  expect(await note.evaluate((el) => getComputedStyle(el).transform)).toBe(
    during,
  );
});
