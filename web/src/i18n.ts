import pl from "./locales/pl.json" with { type: "json" };

export type Key = keyof typeof pl;
type Texts = Record<Key, string>;
type Entry = { name: string; locale: string; load: () => Promise<{ default: Texts }> };
/** To add a language, translate one file in locales/ and list it here. Only Polish is part of the main script. */
export const languages = {
  pl: { name: "Polski", locale: "pl-PL", load: async () => ({ default: pl }) },
  en: { name: "English", locale: "en-GB", load: () => import("./locales/en.json", { with: { type: "json" } }) },
  de: { name: "Deutsch", locale: "de-DE", load: () => import("./locales/de.json", { with: { type: "json" } }) },
  it: { name: "Italiano", locale: "it-IT", load: () => import("./locales/it.json", { with: { type: "json" } }) },
  fr: { name: "Français", locale: "fr-FR", load: () => import("./locales/fr.json", { with: { type: "json" } }) },
} satisfies Record<string, Entry>;
export type Language = keyof typeof languages;

const key = "packmesh.language";
let current: Language = "pl";
let texts: Texts = pl;

/** Call before the first render. Stays Polish if storage is disabled or the file cannot be loaded. */
export async function restoreLanguage() {
  try {
    const saved = window.localStorage.getItem(key);
    if (saved && Object.hasOwn(languages, saved)) await setLanguage(saved as Language);
  } catch {
    // Keep the default.
  }
}

export const language = () => current;
export const locale = () => languages[current].locale;
/** Text in the current language, with {name} placeholders filled from params. */
export function t(key: Key, params: Record<string, string | number | null | undefined> = {}) {
  return texts[key].replace(/\{(\w+)\}/g, (_, name) => String(params[name]));
}

export async function setLanguage(next: Language) {
  texts = (await languages[next].load()).default;
  current = next;
  try {
    if (typeof window !== "undefined") window.localStorage.setItem(key, next);
  } catch {
    // Switching languages still works until the page is closed.
  }
}
