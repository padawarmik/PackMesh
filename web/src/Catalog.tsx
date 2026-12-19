import { t } from "./i18n.ts";
import { useState } from "react";
import type { Catalog } from "./api";

export function PackageSearch({ search, field }: {
  search: (q: string) => Promise<Catalog>;
  field: "packages" | "include";
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Catalog>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  async function run() {
    if (pending || query.trim().length < 2) return;
    setPending(true);
    setError(false);
    setResults(undefined);
    try {
      setResults(await search(query.trim()));
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }
  return <details>
    <summary>{t("Szukaj w Arch Linux i Flathub", "Search Arch Linux and Flathub")}</summary>
    <p>{t("Zapytanie zostanie wysłane do obu katalogów. Kliknij wynik, aby dodać pakiet do formularza.", "Your query will be sent to both catalogs. Click a result to add the package to the form.")}</p>
    <div className="row">
      <input type="search" aria-label={t("Nazwa pakietu", "Package name")} value={query} disabled={pending} maxLength={100}
        onChange={(e) => { setQuery(e.target.value); setResults(undefined); }}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void run(); } }} />
      <button type="button" disabled={pending || query.trim().length < 2} onClick={run}>{pending ? t("Szukam…", "Searching…") : t("Szukaj", "Search")}</button>
    </div>
    {error && <p role="alert">{t("Wyszukiwanie nie powiodło się.", "Search failed.")}</p>}
    {results && (["flathub", "arch"] as const).map((source) => {
      const rows = results[source];
      return <div key={source}>
        <strong>{source === "arch" ? "Pacman · Arch Linux" : "Flathub"}</strong>
        {!rows ? <p>{t("Katalog niedostępny.", "Catalog unavailable.")}</p> : !rows.length ? <p>{t("Brak wyników.", "No results.")}</p> : rows.map((pkg) => (
          <div key={`${pkg.source}:${pkg.id}`}>
            <button type="button" className="link" onClick={(e) => {
              const area = e.currentTarget.form?.elements.namedItem(field) as HTMLTextAreaElement;
              const ids = new Set(area.value.split(/[\s,]+/).filter(Boolean));
              area.value = [...ids.add(pkg.id)].join("\n");
            }}>+ {pkg.id}</button> {pkg.source} · {pkg.version || t("brak wersji", "no version")}
            {source === "flathub" && (pkg.verified === true ? " · Verified" : pkg.verified === false ? t(" · Bez weryfikacji", " · Unverified") : t(" · Weryfikacja nieznana", " · Verification unknown"))}
          </div>
        ))}
      </div>;
    })}
  </details>;
}
