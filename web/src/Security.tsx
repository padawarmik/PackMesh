import { useEffect, useState } from "react";
import type { api } from "./api";
import type { Fleet } from "./profiles";
import { findings, levels } from "./findings";
import { t } from "./i18n";
import "./Security.css";

function deviceLink(name: string) {
  return <a key={name} href={`#device/${encodeURIComponent(name)}`}>{name}</a>;
}

export function Security({ fleet, client }: { fleet: Fleet; client: ReturnType<typeof api> }) {
  const [query, setQuery] = useState("");
  const [level, setLevel] = useState("");
  const [result, setResult] = useState<Awaited<ReturnType<typeof findings>>>();
  const [retry, setRetry] = useState(0);
  const labels = [t("Krytyczny", "Critical"), t("Wysoki", "High"), t("Średni", "Medium"), t("Niski", "Low"), t("Nieznany", "Unknown")];
  const statuses = {
    partial: t("Niepełne pokrycie", "Partial coverage"),
    disabled: t("Skanowanie wyłączone", "Scanning disabled"),
    unsupported: t("Skanowanie nieobsługiwane", "Scanning unsupported"),
    error: t("Błąd skanowania", "Scan failed"),
    absent: t("Brak raportu bezpieczeństwa", "No security report"),
    clean: t("Nie wykryto podatności", "No vulnerabilities detected"),
    affected: t("Wykryto podatności", "Vulnerabilities detected"),
  };
  const coverage = fleet.devices.map(({ name, paired, system, platform }) => {
    const report = paired ? system?.security : undefined;
    const count = paired ? system?.vulnerable_packages : undefined;
    const status = report?.status ?? (count == null ? "absent" : count ? "affected" : "clean");
    return { name, platform, status, patches: report?.patches ?? [] };
  });
  const scanned = coverage.filter(d => ["partial", "clean", "affected"].includes(d.status));
  const patches = scanned.flatMap(d => d.patches.map(p => ({ ...p, device: d.name,
    source: d.platform === "windows" ? "Windows Update" : d.platform === "ubuntu" ? "Ubuntu APT" : "Debian APT",
    severity: p.severity ?? "Unknown" })));
  const targets = fleet.devices.flatMap(({ name, last_seen, system, paired }) => {
    const count = system?.vulnerable_packages;
    return paired && count ? [{ name, last_seen, count }] : [];
  });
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
  const visible = rows.filter(r => (!level || r.severity === level) &&
    [r.name, r.cve, r.device].some(value => value?.toLowerCase().includes(needle)));
  const updates = patches.filter(p => (!level || p.severity === level) &&
    [p.name, p.device, p.source, ...(p.cves ?? [])].some(v => v.toLowerCase().includes(needle)));
  const search = t("Szukaj CVE, KB, pakietu lub urządzenia", "Search CVE, KB, package or device");
  const severity = t("Poziom zagrożenia", "Severity");
  return <section className="security-page">
    <div className="security-stats">
      <div><small>{t("Urządzenia z wynikiem skanu", "Devices with scan results")}</small><strong>{scanned.length} / {fleet.devices.length}</strong></div>
      <div><small>{t("Urządzenia z podatnościami Arch", "Devices with Arch vulnerabilities")}</small><strong>{targets.length}</strong></div>
      <div><small>{t("Oczekujące poprawki bezpieczeństwa", "Pending security patches")}</small><strong>{patches.length}</strong></div>
      <div><small>{t("Rozpoznane CVE", "Identified CVEs")}</small><strong>{result ? cves.size : "…"}</strong></div>
    </div>
    <div className="box security-coverage">
      <h2>{t("Zakres kontroli", "Coverage")}</h2>
      {Object.entries(statuses).map(([key, label]) => {
        const group = coverage.filter(d => d.status === key);
        return group.length > 0 && <div className="flex" key={key}>
          <strong className={key === "affected" || key === "error" ? "amber" : ""}>{label}</strong>
          {group.map(d => <a key={d.name} href={`#device/${encodeURIComponent(d.name)}`}>{d.name} · {d.platform ?? "—"}</a>)}
        </div>;
      })}
      <small>{t("APT i Windows Update pokazują tylko poprawki z lokalnych danych. Brak poprawek nie oznacza braku podatności. Kontrola nie obejmuje Flatpak ani aplikacji spoza Windows Update.", "APT and Windows Update only show locally cached patches. No patches does not mean no vulnerabilities. Flatpaks and apps outside Windows Update are not covered.")}</small>
    </div>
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
      {!!updates.length && <div className="security-table"><table>
        <caption>{t("Oczekujące poprawki bezpieczeństwa", "Pending security patches")}</caption>
        <thead><tr><th>{severity}</th><th>CVE</th><th>{t("Pakiet / poprawka", "Package / patch")}</th><th>{t("Urządzenie", "Device")}</th><th>{t("Wersja docelowa", "Target version")}</th></tr></thead>
        <tbody>{updates.map((p, i) => <tr key={i}>
          <td><span className="pill" data-level={p.severity}>{labels[levels.indexOf(p.severity)]}</span></td>
          <td>{p.cves?.join(", ") || "—"}</td>
          <td><span>{p.name}</span><br/><small>{p.source}</small></td>
          <td>{deviceLink(p.device)}</td><td><code>{p.fixed ?? "—"}</code></td>
        </tr>)}</tbody>
      </table></div>}
      {!result ? <p role="status">{t("Pobieranie raportów…", "Loading reports…")}</p> : visible.length ?
        <div className="security-table"><table>
          <caption>{t("Podatności pakietów Arch", "Arch package vulnerabilities")}</caption>
          <thead><tr><th>{severity}</th><th>CVE</th><th>{t("Pakiet", "Package")}</th><th>{t("Urządzenie", "Device")}</th><th>{t("Wersja z poprawką", "Fixed version")}</th></tr></thead>
          <tbody>{visible.map((r, i) => <tr key={i}>
            <td><span className="pill" data-level={r.severity}>{labels[levels.indexOf(r.severity)]}</span></td>
            <td>{r.cve ? <a href={`https://security.archlinux.org/${encodeURIComponent(r.cve)}`} target="_blank" rel="noreferrer">{r.cve}</a> : t("Brak ID", "No ID")}</td>
            <td>{r.name} <code>{r.version}</code></td><td>{deviceLink(r.device)}</td>
            <td>{r.fixed ? <code>{r.fixed}</code> : t("Brak danych", "Unknown")}</td>
          </tr>)}</tbody>
        </table></div> : !updates.length && <p role="status">{targets.length || patches.length ? t("Brak pasujących szczegółów.", "No matching details.") :
          !scanned.length ? t("Brak wyników skanowania.", "No scan results.") : t("Brak zgłoszonych problemów w sprawdzonym zakresie.", "No issues reported within the checked scope.")}</p>}
    </div>
    <small>{t("Źródła: Arch Security Tracker, APT i Windows Update · ostatnie raporty agentów.", "Sources: Arch Security Tracker, APT and Windows Update · latest agent reports.")}</small>
  </section>;
}
