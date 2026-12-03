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
  await expect(page.getByTestId("staff-notation-svg")).toBeVisible();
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
