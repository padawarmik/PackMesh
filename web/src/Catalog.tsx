import { t } from "./i18n.ts";
import { useState } from "react";
import type { api, Catalog, CatalogSource } from "./api";
import type { Platform } from "./profiles";

type Choice = CatalogSource | "";
const labels = {
  "": "Arch Linux + Flathub", arch: "Pacman · Arch Linux", flathub: "Flathub",
  aur: "AUR", debian: "APT · Debian", ubuntu: "APT · Ubuntu", winget: "WinGet", choco: "Chocolatey",
};
const choices: Record<Platform | "all", Choice[]> = {
  arch: ["", "arch", "flathub", "aur"],
  debian: ["debian", "flathub"],
  ubuntu: ["ubuntu", "flathub"],
  windows: ["winget", "choco"],
  all: ["", "arch", "flathub", "aur", "debian", "ubuntu", "winget", "choco"],
};

export function PackageSearch({ search, add, platform, initial = "", native = false }: {
  search: ReturnType<typeof api>["catalog"];
  add: (id: string, form: HTMLFormElement) => void;
  platform?: Platform | null;
  initial?: string;
  // Only names that can stand in for a package on this platform. Flatpak IDs cannot.
  native?: boolean;
}) {
  const options = choices[platform ?? "all"].filter(key => !native || (key && key !== "flathub"));
  const [choice, setChoice] = useState<Choice>(options[0]);
  const sources: CatalogSource[] = choice ? [choice] : ["flathub", "arch"];
  const [query, setQuery] = useState(initial);
  const [results, setResults] = useState<Catalog>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  async function run() {
    if (pending || query.trim().length < 2) return;
    setPending(true);
    setError(false);
    setResults(undefined);
    try {
      setResults(await search(query.trim(), choice || undefined));
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }
  return <details open={native}>
    <summary>{choice ? t(`Szukaj w ${labels[choice]}`, `Search ${labels[choice]}`) : t("Szukaj w Arch Linux i Flathub", "Search Arch Linux and Flathub")}</summary>
    <label>{t("Źródło pakietów", "Package source")}
      <select value={choice} disabled={pending} onChange={(e) => {
        setChoice(e.target.value as Choice);
        setResults(undefined);
        setError(false);
      }}>
        {options.map(key => <option key={key} value={key}>{labels[key]}</option>)}
      </select>
    </label>
    <p>{choice ? t("Zapytanie trafi tylko do wybranego katalogu.", "Only the selected catalog will receive your query.") : t("Zapytanie trafi do obu katalogów.", "Both catalogs will receive your query.")} {native ? t("Kliknij wynik, aby go użyć.", "Click a result to use it.") : t("Kliknij wynik, aby dodać pakiet do formularza.", "Click a result to add the package to the form.")}</p>
    <div className="row">
      <input type="search" aria-label={t("Nazwa pakietu", "Package name")} value={query} disabled={pending} maxLength={100}
        onChange={(e) => { setQuery(e.target.value); setResults(undefined); setError(false); }}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void run(); } }} />
      <button type="button" disabled={pending || query.trim().length < 2} onClick={run}>{pending ? t("Szukam…", "Searching…") : t("Szukaj", "Search")}</button>
    </div>
    {error && <p role="alert">{t("Wyszukiwanie nie powiodło się.", "Search failed.")}</p>}
    {results && sources.map((source) => {
      const rows = results[source];
      return <div key={source}>
        <strong>{labels[source]}</strong>
        {!rows ? <p>{t("Katalog niedostępny.", "Catalog unavailable.")}</p> : !rows.length ? <p>{t("Brak wyników.", "No results.")}</p> : rows.map((pkg) => (
          <div key={`${pkg.source}:${pkg.id}`}>
            <button type="button" className="link" onClick={(e) => {
              add(pkg.id, e.currentTarget.form!);
            }}>+ {pkg.id}</button> {pkg.source} · {pkg.version || t("brak wersji", "no version")}
            {source === "flathub" && (pkg.verified === true ? " · Verified" : pkg.verified === false ? t(" · Bez weryfikacji", " · Unverified") : t(" · Weryfikacja nieznana", " · Verification unknown"))}
          </div>
        ))}
      </div>;
    })}
  </details>;
}
