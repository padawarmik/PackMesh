import pl from "./locales/pl.json" with { type: "json" };
import en from "./locales/en.json" with { type: "json" };
import de from "./locales/de.json" with { type: "json" };
import it from "./locales/it.json" with { type: "json" };
import fr from "./locales/fr.json" with { type: "json" };
import plFun from "./locales/pl-fun.json" with { type: "json" };

export type Key = keyof typeof pl;
type Entry = { name: string; locale: string; texts: Record<Key, string> };
/** To add a language, translate one file in locales/ and list it here. */
export const languages = {
  pl: { name: "Polski", locale: "pl-PL", texts: pl },
  en: { name: "English", locale: "en-GB", texts: en },
  de: { name: "Deutsch", locale: "de-DE", texts: de },
  it: { name: "Italiano", locale: "it-IT", texts: it },
  fr: { name: "Français", locale: "fr-FR", texts: fr },
  "pl-fun": { name: "Polski (na luzie)", locale: "pl-PL", texts: plFun },
} satisfies Record<string, Entry>;
export type Language = keyof typeof languages;

const key = "packmesh.language";
let current: Language = "pl";
try {
  const saved = typeof window === "undefined" ? null : window.localStorage.getItem(key);
  if (saved && Object.hasOwn(languages, saved)) current = saved as Language;
} catch {
  // Storage may be disabled; keep the in-memory preference.
}

export const language = () => current;
export const locale = () => languages[current].locale;
/** Text in the current language, with {name} placeholders filled from params. */
export function t(key: Key, params: Record<string, string | number | null | undefined> = {}) {
  const text: string = languages[current].texts[key];
  return text.replace(/\{(\w+)\}/g, (_, name) => String(params[name]));
}

export function setLanguage(next: Language) {
  current = next;
  try {
    if (typeof window !== "undefined") window.localStorage.setItem(key, next);
  } catch {
    // Switching languages still works until the page is closed.
  }
}
