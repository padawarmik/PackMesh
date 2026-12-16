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
    <summary>Szukaj w Arch Linux i Flathub</summary>
    <p>Zapytanie zostanie wysłane do obu katalogów. Kliknij wynik, aby dodać pakiet do formularza.</p>
    <div className="row">
      <input type="search" aria-label="Nazwa pakietu" value={query} disabled={pending} maxLength={100}
        onChange={(e) => { setQuery(e.target.value); setResults(undefined); }}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void run(); } }} />
      <button type="button" disabled={pending || query.trim().length < 2} onClick={run}>{pending ? "Szukam…" : "Szukaj"}</button>
    </div>
    {error && <p role="alert">Wyszukiwanie nie powiodło się.</p>}
    {results && (["flathub", "arch"] as const).map((source) => {
      const rows = results[source];
      return <div key={source}>
        <strong>{source === "arch" ? "Pacman · Arch Linux" : "Flathub"}</strong>
        {!rows ? <p>Katalog niedostępny.</p> : !rows.length ? <p>Brak wyników.</p> : rows.map((pkg) => (
          <div key={`${pkg.source}:${pkg.id}`}>
            <button type="button" className="link" onClick={(e) => {
              const area = e.currentTarget.form?.elements.namedItem(field) as HTMLTextAreaElement;
              const ids = new Set(area.value.split(/[\s,]+/).filter(Boolean));
              area.value = [...ids.add(pkg.id)].join("\n");
            }}>+ {pkg.id}</button> {pkg.source} · {pkg.version || "brak wersji"}
            {source === "flathub" && (pkg.verified === true ? " · Verified" : pkg.verified === false ? " · Bez weryfikacji" : " · Weryfikacja nieznana")}
          </div>
        ))}
      </div>;
    })}
  </details>;
}
