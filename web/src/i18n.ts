export type Language = "pl" | "en";
const key = "packmesh.language";
let current: Language = "pl";
try {
  if (typeof window !== "undefined" && window.localStorage.getItem(key) === "en")
    current = "en";
} catch {
  // Storage may be disabled; keep the in-memory preference.
}

export const language = () => current;
export const t = (pl: string, en: string) => current === "en" ? en : pl;
export const locale = () => t("pl-PL", "en-GB");

export function setLanguage(next: Language) {
  current = next;
  try {
    if (typeof window !== "undefined") window.localStorage.setItem(key, next);
  } catch {
    // Switching languages still works until the page is closed.
  }
}
