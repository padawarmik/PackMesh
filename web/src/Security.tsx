import { useEffect, useState } from "react";
import { TriangleAlert } from "lucide-react";
import type { api } from "./api";
import type { Fleet } from "./profiles";
import { findings, levels } from "./findings";
import { t } from "./i18n";
import "./Security.css";

function deviceLink(name: string) {
  return <a key={name} href={`#device/${encodeURIComponent(name)}`}>{name}</a>;
}

export function Security({ fleet, client, device = "" }: { fleet: Fleet; client: ReturnType<typeof api>; device?: string }) {
  const [query, setQuery] = useState(device);
  const [level, setLevel] = useState("");
  const [result, setResult] = useState<Awaited<ReturnType<typeof findings>>>();
  const [retry, setRetry] = useState(0);
  const labels = [t("Krytyczny", "Critical"), t("Wysoki", "High"), t("Średni", "Medium"), t("Niski", "Low"), t("Nieznany", "Unknown")];
  const statuses = {
    partial: t("Niepełne pokrycie", "Partial coverage"),
    disabled: t("Skanowanie wyłączone", "Scanning disabled"),
    disabled_locally: t("Skanowanie wyłączone na urządzeniu", "Scanning turned off on the device"),
    unsupported: t("Skanowanie nieobsługiwane", "Scanning unsupported"),
    error: t("Błąd skanowania", "Scan failed"),
    absent: t("Brak raportu bezpieczeństwa", "No security report"),
    clean: t("Nie wykryto podatności", "No vulnerabilities detected"),
    affected: t("Wykryto podatności", "Vulnerabilities detected"),
  };
  const coverage = fleet.devices.map(({ name, paired, system, platform }) => {
    const report = paired ? system?.security : undefined;
    const count = paired ? system?.vulnerable_packages : undefined;
    const status: keyof typeof statuses = report?.status ?? (count == null ? "absent" : count ? "affected" : "clean");
    return { name, platform, status, patches: report?.patches ?? [] };
  });
  const scanned = coverage.filter(d => ["partial", "clean", "affected"].includes(d.status));
  const unscanned = coverage.filter(d => !scanned.includes(d));
  const patches = scanned.flatMap(d => d.patches.map(p => ({ ...p, device: d.name,
    source: d.platform === "windows" ? "Windows Update" : d.platform === "ubuntu" ? "Ubuntu APT" : "Debian APT",
    severity: p.severity ?? "Unknown" })));
  const targets = fleet.devices.flatMap(({ name, last_seen, system, paired }) => {
    const count = system?.vulnerable_packages;
    return paired && count ? [{ name, last_seen, count }] : [];
  });
  const vulnerable = targets.reduce((sum, d) => sum + d.count, 0);
  // Unrelated fleet events must not trigger another inventory download.
  const snapshot = JSON.stringify(targets);
  useEffect(() => {
    const controller = new AbortController();
    setResult(undefined);
    findings(JSON.parse(snapshot), client.inventory, controller.signal).then(data => {
      if (!controller.signal.aborted) setResult(data);
    });
    return () => controller.abort();
  }, [client, snapshot, retry]);

  const rows = result?.rows ?? [];
  const cves = new Set(rows.flatMap(r => r.cve ? [r.cve] : []));
  for (const patch of patches) for (const id of patch.cves ?? []) cves.add(id);
  const needle = query.trim().toLowerCase();
  const all = [
    ...rows.map(r => ({ severity: r.severity, name: r.name, device: r.device, fixed: r.fixed,
      cves: r.cve ? [r.cve] : [], tracked: true, source: `Arch · ${r.version}` })),
    ...patches.map(p => ({ severity: p.severity, name: p.name, device: p.device, fixed: p.fixed,
      cves: p.cves ?? [], tracked: false, source: p.source })),
  ].sort((a, b) => levels.indexOf(a.severity) - levels.indexOf(b.severity));
  const visible = all.filter(r => (!level || r.severity === level) &&
    [r.name, r.device, r.source, ...r.cves].some(value => value.toLowerCase().includes(needle)));
  const columns = [t("Poziom zagrożenia", "Severity"), "CVE", t("Pakiet / poprawka", "Package / patch"), t("Urządzenie", "Device"), t("Wersja z poprawką", "Fixed version")];
  const search = t("Szukaj CVE, KB, pakietu lub urządzenia", "Search CVE, KB, package or device");
  const severity = t("Poziom zagrożenia", "Severity");
  return <section className="security-page">
    <div className="security-stats">
      <div><small>{t("Urządzenia z wynikiem skanu", "Devices with scan results")}</small><strong>{scanned.length} / {fleet.devices.length}</strong></div>
      <div><small>{t("Urządzenia z podatnościami Arch", "Devices with Arch vulnerabilities")}</small><strong>{targets.length}</strong></div>
      <div><small>{t("Podatne pakiety Arch", "Vulnerable Arch packages")}</small><strong>{vulnerable}</strong></div>
      <div><small>{t("Oczekujące poprawki APT i Windows", "Pending APT and Windows patches")}</small><strong>{patches.length}</strong></div>
      <div><small>{t("Różne CVE", "Distinct CVEs")}</small><strong>{result ? cves.size : "…"}</strong></div>
    </div>
    {!!unscanned.length && <div className="box flex security-warning">
      <TriangleAlert className="amber" />
      <strong>{t("Bez kontroli bezpieczeństwa:", "Not being checked:")}</strong>
      {unscanned.map(d => <a key={d.name} href={`#device/${encodeURIComponent(d.name)}`}>{d.name} · {statuses[d.status]}</a>)}
    </div>}
    {!!result?.unavailable.length && <div role="alert" className="flex">
      {t("Szczegóły niedostępne lub raport uległ zmianie:", "Details unavailable or report changed:")}
      {result.unavailable.map(deviceLink)}
      <button className="outline" onClick={() => setRetry(n => n + 1)}>{t("Ponów", "Retry")}</button>
    </div>}
    <div className="box">
      <div className="boxhead">
        <h2>{t("Podatności i poprawki", "Vulnerabilities and patches")}</h2>
        <input type="search" aria-label={search} placeholder={search} value={query} onChange={e => setQuery(e.target.value)} />
        <select aria-label={severity} value={level} onChange={e => setLevel(e.target.value)}>
          <option value="">{t("Wszystkie poziomy", "All levels")}</option>
          {levels.map((s, i) => <option key={s} value={s}>{labels[i]}</option>)}
        </select>
      </div>
      {!!visible.length && <div className="security-table"><table>
        <thead><tr>{columns.map(name => <th key={name}>{name}</th>)}</tr></thead>
        <tbody>{visible.map((r, i) => <tr key={i}>
          <td data-label={columns[0]}><span className="pill" data-level={r.severity}>{labels[levels.indexOf(r.severity)]}</span></td>
          <td data-label={columns[1]}><span>{!r.cves.length ? "—" : r.tracked
            ? <a href={`https://security.archlinux.org/${encodeURIComponent(r.cves[0])}`} target="_blank" rel="noreferrer">{r.cves[0]}</a>
            : r.cves.join(", ")}</span></td>
          <td data-label={columns[2]}><span><strong>{r.name}</strong><small>{r.source}</small></span></td>
          <td data-label={columns[3]}>{deviceLink(r.device)}</td>
          <td data-label={columns[4]}>{r.fixed ? <code>{r.fixed}</code> : <span className="muted">{!r.tracked
            ? t("Dostępna w Windows Update", "Available in Windows Update")
            : r.cves.length ? t("Brak poprawki w trackerze", "No fix in the tracker") : t("Brak danych", "Unknown")}</span>}</td>
        </tr>)}</tbody>
      </table></div>}
      {!result ? <p role="status">{t("Pobieranie raportów…", "Loading reports…")}</p> : !visible.length &&
        <p role="status">{targets.length || patches.length ? t("Brak pasujących szczegółów.", "No matching details.") :
          !scanned.length ? t("Brak wyników skanowania.", "No scan results.") : t("Brak zgłoszonych problemów w sprawdzonym zakresie.", "No issues reported within the checked scope.")}</p>}
    </div>
    <details className="box security-coverage">
      <summary>{t("Zakres kontroli", "Coverage")} · {scanned.length} / {fleet.devices.length}</summary>
      {Object.entries(statuses).map(([key, label]) => {
        const group = coverage.filter(d => d.status === key);
        return group.length > 0 && <div className="flex" key={key}>
          <strong className={key === "affected" || key === "error" ? "amber" : ""}>{label}</strong>
          {group.map(d => <a key={d.name} href={`#device/${encodeURIComponent(d.name)}`}>{d.name} · {d.platform ?? "—"}</a>)}
        </div>;
      })}
      <small>{t("APT i Windows Update pokazują tylko poprawki z lokalnych danych. Brak poprawek nie oznacza braku podatności. Kontrola nie obejmuje Flatpak ani aplikacji spoza Windows Update.", "APT and Windows Update only show locally cached patches. No patches does not mean no vulnerabilities. Flatpaks and apps outside Windows Update are not covered.")}</small>
    </details>
    <small>{t("Źródła: Arch Security Tracker, APT i Windows Update · ostatnie raporty agentów.", "Sources: Arch Security Tracker, APT and Windows Update · latest agent reports.")}</small>
  </section>;
}
