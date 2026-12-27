import { useEffect, useState } from "react";
import type { Found, FoundPackage } from "./api";
import { t } from "./i18n.ts";
import { sources } from "./Inventory";
import type { Device } from "./profiles";

/** Same package on several devices, in the order the server ranked it. */
export function byPackage(found: FoundPackage[]) {
  const groups = new Map<string, FoundPackage[]>();
  for (const item of found) {
    const key = `${item.source}:${item.name.toLowerCase()}`;
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return [...groups.values()];
}

export function Packages({ find, initial, devices }: {
  find: (q: string, updates?: boolean) => Promise<Found>; initial: string; devices: Device[];
}) {
  const [query, setQuery] = useState(initial);
  const [updates, setUpdates] = useState(false);
  const [found, setFound] = useState<Found>();
  const [error, setError] = useState("");
  const q = query.trim();
  const ready = q.length >= 2 || (updates && !q);
  // The menu link and edits of the address change only the hash.
  useEffect(() => {
    const read = () => {
      const [page, name = ""] = window.location.hash.split("/");
      if (page !== "#packages") return;
      try {
        setQuery(decodeURIComponent(name));
      } catch {
        setQuery("");
      }
    };
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);
  useEffect(() => {
    window.history.replaceState(window.history.state, "", `#packages${q ? `/${encodeURIComponent(q)}` : ""}`);
    setError("");
    setFound(undefined);
    if (!ready) return;
    let active = true;
    const timer = setTimeout(() => {
      find(q, updates).then(
        result => { if (active) setFound(result); },
        e => { if (active) setError(e instanceof Error ? e.message : t("Wyszukiwanie nie powiodło się.", "Search failed.")); },
      );
    }, 300);
    return () => { active = false; clearTimeout(timer); };
  }, [q, updates, ready, find]);
  const labels = sources();
  const reporting = devices.filter(d => d.last_seen !== null).length;
  return (
    <section className="box pad found-packages">
      <div className="row">
        <input type="search" autoFocus maxLength={100} aria-label={t("Nazwa pakietu", "Package name")}
          placeholder={t("Nazwa pakietu, np. openssl", "Package name, for example openssl")}
          value={query} onChange={e => setQuery(e.target.value)} />
        <label>
          <input type="checkbox" checked={updates} onChange={e => setUpdates(e.target.checked)} />{" "}
          {t("Tylko do aktualizacji", "Updates only")}
        </label>
      </div>
      <p>{t(`Przeszukuje ostatnie raporty urządzeń (${reporting} z ${devices.length}).`, `Searches the latest device reports (${reporting} of ${devices.length}).`)}</p>
      {error && <p role="alert">{error}</p>}
      {ready && !found && !error && <p role="status">{t("Szukam…", "Searching…")}</p>}
      {found && !found.packages.length && <p role="status">{updates ? t("Brak pakietów do aktualizacji w ostatnich raportach.", "No packages to update in the latest reports.") : t("Żadne urządzenie nie ma takiego pakietu.", "No device has such a package.")}</p>}
      {found && byPackage(found.packages).map(items => (
        <div className="found" key={`${items[0].source}:${items[0].name}`}>
          <h3>{items[0].name} <small>{labels[items[0].source as keyof typeof labels] ?? items[0].source}</small></h3>
          <ul>
            {items.map(p => (
              <li key={p.device}>
                <a href={`#device/${encodeURIComponent(p.device)}/packages`}>{p.device}</a>
                <code>{p.version || "—"}</code>
                {p.update && <span className="amber">{t("dostępna", "available")}: {p.update}</span>}
                {p.vulnerable && <span className="danger">{t("znana podatność", "known vulnerability")}</span>}
              </li>
            ))}
          </ul>
        </div>
      ))}
      {found?.more && <p>{t("To tylko początek wyników. Wpisz dokładniejszą nazwę.", "Only the first results are shown. Enter a more exact name.")}</p>}
    </section>
  );
}
