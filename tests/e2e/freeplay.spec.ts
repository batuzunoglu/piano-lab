import { test, expect } from "@playwright/test";

test("free play supports held keys, polyphony, spacebar sustain, blur cleanup, pointer release, MIDI CC64, and EN/TR", async ({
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
  await page.getByRole("button", { name: /Serbest çal/ }).click();
  await expect(
    page.getByRole("heading", { name: "Serbest piyano stüdyosu." }),
  ).toBeVisible();

  // Focus non-interactive heading so keyboard shortcuts are active
  await page.locator("h1").click();

  // Hold multiple keys simultaneously (C4 + E4 + G4)
  await page.keyboard.down("a");
  await page.keyboard.down("d");
  await page.keyboard.down("g");
  await expect(page.getByTestId("freeplay-held")).toHaveText("Do4 · Mi4 · Sol4");
  await expect(
    page.getByRole("button", { name: "Do4", exact: true }),
  ).toHaveClass(/pressed/);
  await expect(
    page.getByRole("button", { name: "Mi4", exact: true }),
  ).toHaveClass(/pressed/);
  await expect(
    page.getByRole("button", { name: "Sol4", exact: true }),
  ).toHaveClass(/pressed/);

  // Release one key, remaining two stay held
  await page.keyboard.up("d");
  await expect(page.getByTestId("freeplay-held")).toHaveText("Do4 · Sol4");

  // Spacebar activates sustain pedal while held, releases on keyup
  await page.keyboard.down(" ");
  await expect(page.getByTestId("freeplay-sustain-pill")).toHaveText(
    "Sustain pedalı: açık",
  );
  await page.keyboard.up(" ");
  await expect(page.getByTestId("freeplay-sustain-pill")).toHaveText(
    "Sustain pedalı: kapalı",
  );

  // Window blur clears stuck held keys & sustain
  await page.keyboard.down(" ");
  await expect(page.getByTestId("freeplay-sustain-pill")).toHaveText(
    "Sustain pedalı: açık",
  );
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await expect(page.getByTestId("freeplay-held")).toHaveText("—");
  await expect(page.getByTestId("freeplay-sustain-pill")).toHaveText(
    "Sustain pedalı: kapalı",
  );

  // Virtual piano pointerdown / pointerup behavior
  const c4Key = page.getByRole("button", { name: "Do4", exact: true });
  await c4Key.dispatchEvent("pointerdown", {
    pointerId: 1,
    pointerType: "mouse",
    button: 0,
  });
  await expect(page.getByTestId("freeplay-held")).toHaveText("Do4");
  await c4Key.dispatchEvent("pointerup", {
    pointerId: 1,
    pointerType: "mouse",
    button: 0,
  });
  await expect(page.getByTestId("freeplay-held")).toHaveText("—");

  // MIDI CC64 sustain and velocity note-on/off
  await page.getByRole("button", { name: "MIDI bağla", exact: true }).click();
  await page.evaluate(() =>
    (window as unknown as { sendMidi: (d: number[]) => void }).sendMidi([
      176, 64, 127,
    ]),
  );
  await expect(page.getByTestId("freeplay-sustain-pill")).toHaveText(
    "Sustain pedalı: açık",
  );
  await page.evaluate(() =>
    (window as unknown as { sendMidi: (d: number[]) => void }).sendMidi([
      144, 60, 45,
    ]),
  );
  await expect(page.getByTestId("freeplay-held")).toHaveText("Do4");
  await page.evaluate(() =>
    (window as unknown as { sendMidi: (d: number[]) => void }).sendMidi([
      128, 60, 0,
    ]),
  );
  await page.evaluate(() =>
    (window as unknown as { sendMidi: (d: number[]) => void }).sendMidi([
      176, 64, 0,
    ]),
  );
  await expect(page.getByTestId("freeplay-sustain-pill")).toHaveText(
    "Sustain pedalı: kapalı",
  );

  // Switch to English and check Free Play localization & mobile layout overflow
  await page.getByLabel("Dil / Language").selectOption("en");
  await expect(
    page.getByRole("heading", { name: "Free piano studio." }),
  ).toBeVisible();
  await expect(page.getByTestId("freeplay-sustain-pill")).toHaveText(
    "Sustain pedal: off",
  );

  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  expect(remote).toEqual([]);
});
