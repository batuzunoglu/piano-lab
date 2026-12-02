import { test, expect } from "@playwright/test";

test("English covers learning and practice, survives reload, and keeps progress across language changes", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("lang", "tr");
  await page
    .getByRole("combobox", { name: "Dil / Language" })
    .selectOption("en");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(
    page.getByRole("heading", { name: "Let’s make some music today." }),
  ).toBeVisible();
  await page.getByRole("button", { name: /Learning path/ }).click();
  await page.locator(".lesson-row").first().click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    /posture/i,
  );
  await expect(page.getByTestId("target-note")).toHaveText("C4");
  await page.getByRole("button", { name: "C4", exact: true }).click();
  await expect(page.locator("progress")).toHaveAttribute("value", "1");
  await page
    .getByRole("combobox", { name: "Dil / Language" })
    .selectOption("tr");
  await expect(page.locator("progress")).toHaveAttribute("value", "1");
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    /oturuş/i,
  );
  await page
    .getByRole("combobox", { name: "Dil / Language" })
    .selectOption("en");
  await page.getByRole("button", { name: "C4", exact: true }).click();
  await page.getByRole("button", { name: "C4", exact: true }).click();
  await page.getByRole("button", { name: "C4", exact: true }).click();
  await expect(page.locator(".feedback")).toContainText("saved");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await page.getByRole("button", { name: /My progress/ }).click();
  await expect(page.locator(".history")).toContainText(/posture/i);
  await expect(page.locator(".history")).toContainText("Screen");
});

test("English song search, chords and errors are localized on desktop and mobile", async ({
  page,
}) => {
  await page.goto("/");
  await page
    .getByRole("combobox", { name: "Dil / Language" })
    .selectOption("en");
  await page.getByRole("button", { name: /Song library/ }).click();
  await page.getByRole("searchbox", { name: "Search songs" }).fill("Ode");
  await expect(page.locator(".song-card")).toHaveCount(1);
  await page.locator(".song-card").click();
  await expect(
    page.getByRole("combobox", { name: "Hand selection" }),
  ).toBeVisible();
  await page.getByRole("button", { name: /Chord workshop/ }).click();
  await page.locator(".lesson-card").first().click();
  await expect(page.getByLabel("Chord type")).toBeVisible();
  await expect(page.locator(".feedback")).toContainText("chord");
  await expect(page.locator("body")).not.toContainText("Parmak");
  await page.getByRole("button", { name: /My progress/ }).click();
  await page
    .getByLabel("Restore backup", { exact: true })
    .setInputFiles({
      name: "bad.json",
      mimeType: "application/json",
      buffer: Buffer.from("{}"),
    });
  await expect(page.locator(".notice")).toContainText(
    "Could not restore backup: Invalid or unsupported backup version.",
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});
