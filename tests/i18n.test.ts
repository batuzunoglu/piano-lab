import { afterEach, expect, it } from "vitest";
import {
  translate,
  readLocale,
  localeKey,
  setLocale,
  getLocale,
  pieceName,
} from "../src/i18n";
import { label } from "../src/theory";
import catalogue from "../src/curriculum/catalogue.json";
import content from "../src/i18n/content.en.json";
afterEach(() => setLocale("tr"));
it("defaults to Turkish for missing, invalid or inaccessible preference storage", () => {
  expect(readLocale({ getItem: () => null })).toBe("tr");
  expect(readLocale({ getItem: () => "fr" })).toBe("tr");
  expect(
    readLocale({
      getItem: () => {
        throw Error("blocked");
      },
    }),
  ).toBe("tr");
  expect(
    readLocale({ getItem: (key) => (key === localeKey ? "en" : null) }),
  ).toBe("en");
});
it("translates complete messages with placeholders and preserves Turkish wording", () => {
  expect(translate("Parmak {0}", "en", 3)).toBe("Finger 3");
  expect(translate("Parmak {0}", "tr", 3)).toBe("Parmak 3");
  expect(translate(" Hedef tuş. ", "en")).toBe(" Target key. ");
  expect(translate("2 MIDI girişi bağlı", "en")).toBe(
    "2 MIDI inputs connected",
  );
  expect(
    translate(
      "Yedek yüklenemedi: Geçersiz veya desteklenmeyen yedek sürümü.",
      "en",
    ),
  ).not.toMatch(/Yedek|Geçersiz/);
});
it("switches note names without altering user-imported titles or canonical content", () => {
  const original = JSON.stringify(catalogue);
  setLocale("en");
  expect(getLocale()).toBe("en");
  expect(label(60)).toBe("C4");
  expect(label(61)).toBe("C♯4");
  expect(pieceName(catalogue.lessons[0])).toContain("posture");
  expect(pieceName({ id: "midi-user", name: "Majör" })).toBe("Majör");
  setLocale("tr");
  expect(label(60)).toBe("Do4");
  expect(JSON.stringify(catalogue)).toBe(original);
});
it("provides English for every curriculum teaching field and chord quality", () => {
  const fields = new Set([
    "name",
    "desc",
    "guide",
    "tip",
    "level",
    "title",
    "text",
    "label",
  ]);
  const translated = content as Record<string, string>;
  function visit(value: unknown) {
    if (!value || typeof value !== "object") return;
    for (const [key, item] of Object.entries(value)) {
      if (fields.has(key) && typeof item === "string") {
        expect(
          translated[item],
          "Missing curriculum translation: " + item,
        ).toBeTruthy();
        expect(translate(item, "en")).toBe(translated[item]);
      } else visit(item);
    }
  }
  visit(catalogue);
});
