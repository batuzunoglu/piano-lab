import { useSyncExternalStore } from "react";
import content from "./content.en.json";
import ui from "./ui.en.json";
import academy from "./academy.en.json";
export type Locale = "tr" | "en";
export const localeKey = "pianolab:locale:v1";
export function readLocale(storage?: Pick<Storage, "getItem">): Locale {
  try {
    return (storage ?? localStorage).getItem(localeKey) === "en" ? "en" : "tr";
  } catch {
    return "tr";
  }
}
let locale: Locale = readLocale();
const listeners = new Set<() => void>();
export const getLocale = () => locale;
export function setLocale(next: Locale) {
  if (next !== "tr" && next !== "en") return;
  locale = next;
  try {
    localStorage.setItem(localeKey, next);
  } catch {
    /* Still usable in memory. */
  }
  if (typeof document !== "undefined") document.documentElement.lang = next;
  listeners.forEach((fn) => fn());
}
export function useLocale() {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    getLocale,
    () => "tr" as Locale,
  );
}
const dictionary: Record<string, string> = { ...content, ...ui, ...academy };
const trimmedDictionary = Object.fromEntries(
  Object.entries(dictionary).map(([key, value]) => [key.trim(), value.trim()]),
);
export function translate(
  source: string,
  language: Locale,
  ...values: (string | number)[]
): string {
  if (typeof source !== "string") return "";
  let text = source;
  if (language === "en") {
    text =
      dictionary[source] ??
      source.replace(
        /\S[\s\S]*\S|\S/,
        (core) => trimmedDictionary[core] ?? core,
      );
    if (text === source && source.startsWith("Yedek yüklenemedi: "))
      text =
        translate("Yedek yüklenemedi: ", language) +
        translate(source.slice("Yedek yüklenemedi: ".length), language);
    if (text === source && /^MIDI · \d+ nota$/.test(source))
      text = source.replace(/^(MIDI · \d+) nota$/, "$1 notes");
    // Adapter status includes a dynamic device count; keep adapter state locale-neutral.
    if (text === source && /^\d+ MIDI girişi bağlı$/.test(source))
      text = source.replace(
        /^(\d+) MIDI girişi bağlı$/,
        "$1 MIDI inputs connected",
      );
    if (text === source && /^\{?/.test(source)) {
      const m = /^(\d+)\s+\/\s+(\d+) yanıt$/.exec(source);
      if (m) text = `${m[1]} / ${m[2]} answered`;
    }
  }
  return text.replace(/\{(\d+)\}/g, (match, index) =>
    values[Number(index)] === undefined ? match : String(values[Number(index)]),
  );
}
export const t = (source: string, ...values: (string | number)[]) =>
  translate(source, locale, ...values);
export const messages = {
  tr: {
    dashboard: "Stüdyom",
    academy: "Akademi",
    learn: "Öğrenme yolu",
    songs: "Şarkı kütüphanesi",
    chords: "Akor atölyesi",
    freeplay: "Serbest çal",
    diagnostics: "Akustik tanılama",
    settings: "İlerlemem",
    practice: "Çalışma",
    academyLesson: "Akademi Dersi",
    placement: "Seviye Belirleme",
  },
  en: {
    dashboard: "My studio",
    academy: "Academy",
    learn: "Learning path",
    songs: "Song library",
    chords: "Chord workshop",
    freeplay: "Free play",
    diagnostics: "Acoustic diagnostics",
    settings: "My progress",
    practice: "Practice",
    academyLesson: "Academy Lesson",
    placement: "Placement",
  },
};

export const pieceName = (piece: { id: string; name: string }) =>
  piece.id.startsWith("midi-") ? piece.name : t(piece.name);
