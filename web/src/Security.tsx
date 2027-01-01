import { Fragment, useEffect, useState } from "react";
import { ChevronDown, ChevronRight, Download, TriangleAlert } from "lucide-react";
import type { api } from "./api";
import type { Fleet } from "./profiles";
import { findings, groupRows, levels, toCsv, type Row } from "./findings";
import { t } from "./i18n";
import "./Security.css";

function deviceLink(name: string) {
  return <a key={name} href={`#device/${encodeURIComponent(name)}`}>{name}</a>;
}

function download(rows: Row[]) {
  // The byte order mark lets Excel recognize UTF-8.
  const url = URL.createObjectURL(new Blob(["\ufeff", toCsv(rows)], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `packmesh-security-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function Security({ fleet, client, device = "" }: { fleet: Fleet; client: ReturnType<typeof api>; device?: string }) {
  const [query, setQuery] = useState(device);
  const [level, setLevel] = useState("");
  const [result, setResult] = useState<Awaited<ReturnType<typeof findings>>>();
  const [retry, setRetry] = useState(0);
  // Groups switched from their default state.
  const [toggled, setToggled] = useState<string[]>([]);
  const [showMinor, setShowMinor] = useState(false);
  const labels = [t("security.critical"), t("security.high"), t("security.medium"), t("security.low"), t("common.unknown")];
  const statuses = {
    partial: t("security.partialCoverage"),
    disabled: t("security.scanningDisabled"),
    disabled_locally: t("security.scanningTurnedOffOnThe"),
    unsupported: t("security.scanningUnsupported"),
    error: t("security.scanFailed"),
    absent: t("security.noSecurityReport"),
    clean: t("security.noVulnerabilitiesDetected"),
    affected: t("security.vulnerabilitiesDetected"),
  };
  const coverage = fleet.devices.map(({ name, paired, system, platform }) => {
    const report = paired ? system?.security : undefined;
    const count = paired ? system?.vulnerable_packages : undefined;
    // The server scans Debian and Ubuntu itself, whatever the agent's own check of patches says.
    const status: keyof typeof statuses = count != null ? count ? "affected" : "clean" : report?.status ?? "absent";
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
  const trackers: Record<string, [source: string, url: string]> = {
    debian: ["Debian", "https://security-tracker.debian.org/tracker/"],
    ubuntu: ["Ubuntu", "https://ubuntu.com/security/"],
  };
  const tracker = (device: string) => trackers[fleet.devices.find(d => d.name === device)?.platform ?? ""]
    ?? ["Arch", "https://security.archlinux.org/"];
  const cves = new Set(rows.flatMap(r => r.cve ? [r.cve] : []));
  for (const patch of patches) for (const id of patch.cves ?? []) cves.add(id);
  const needle = query.trim().toLowerCase();
  const all: Row[] = [
    ...rows.map(r => ({ severity: r.severity, name: r.name, device: r.device, fixed: r.fixed,
      cves: r.cve ? [r.cve] : [], tracked: true, source: tracker(r.device)[0], version: r.version })),
    ...patches.map(p => ({ severity: p.severity, name: p.name, device: p.device, fixed: p.fixed,
      cves: p.cves ?? [], tracked: false, source: p.source })),
  ].sort((a, b) => levels.indexOf(a.severity) - levels.indexOf(b.severity));
  const visible = all.filter(r => (!level || r.severity === level) &&
    [r.name, r.device, r.source, ...r.cves].some(value => value.toLowerCase().includes(needle)));
  const groups = groupRows(visible);
  // Fold minor findings only while there is something more important to show.
  const minor = level || groups.every(g => g.minor) ? [] : groups.filter(g => g.minor);
  const shown = showMinor ? groups : groups.filter(g => !minor.includes(g));
  // A search for a CVE must not leave its match hidden inside a group.
  const isOpen = (key: string, rows: Row[]) =>
    toggled.includes(key) !== (!!needle && rows.some(r => r.cves.some(id => id.toLowerCase().includes(needle))));
  const fix = (r: Row) => r.fixed ? <code>{r.fixed}</code> : <span className="muted">{!r.tracked
    ? t("security.availableInWindowsUpdate")
    : r.cves.length ? t("security.noFixInTheTracker") : t("security.unknown")}</span>;
  const pill = (name: string) => <span className="pill" data-level={name}>{labels[levels.indexOf(name)]}</span>;
  const cve = (r: Row) => !r.cves.length ? "—" : r.tracked
    ? <a href={tracker(r.device)[1] + encodeURIComponent(r.cves[0])} target="_blank" rel="noreferrer">{r.cves[0]}</a>
    : r.cves.join(", ");
  const columns = [t("security.severity"), "CVE", t("security.packagePatch"), t("common.device"), t("security.fixedVersion")];
  const search = t("security.searchCveKbPackageOr");
  const severity = t("security.severity");
  return <section className="security-page">
    <div className="security-stats">
      <div><small>{t("security.devicesWithScanResults")}</small><strong>{scanned.length} / {fleet.devices.length}</strong></div>
      <div><small>{t("security.devicesWithVulnerabilities")}</small><strong>{targets.length}</strong></div>
      <div><small>{t("security.vulnerablePackages")}</small><strong>{vulnerable}</strong></div>
      <div><small>{t("security.pendingAptAndWindowsPatches")}</small><strong>{patches.length}</strong></div>
      <div><small>{t("security.distinctCves")}</small><strong>{result ? cves.size : "…"}</strong></div>
    </div>
    {!!unscanned.length && <div className="box flex security-warning">
      <TriangleAlert className="amber" />
      <strong>{t("security.notBeingChecked")}</strong>
      {unscanned.map(d => <a key={d.name} href={`#device/${encodeURIComponent(d.name)}`}>{d.name} · {statuses[d.status]}</a>)}
    </div>}
    {!!result?.unavailable.length && <div role="alert" className="flex">
      {t("security.detailsUnavailableOrReportChanged")}
      {result.unavailable.map(deviceLink)}
      <button className="outline" onClick={() => setRetry(n => n + 1)}>{t("security.retry")}</button>
    </div>}
    <div className="box">
      <div className="boxhead">
        <h2>{t("security.vulnerabilitiesAndPatches")}</h2>
        <input type="search" aria-label={search} placeholder={search} value={query} onChange={e => { setQuery(e.target.value); setToggled([]); }} />
        <select aria-label={severity} value={level} onChange={e => setLevel(e.target.value)}>
          <option value="">{t("security.allLevels")}</option>
          {levels.map((s, i) => <option key={s} value={s}>{labels[i]}</option>)}
        </select>
        <button className="outline" disabled={!result || !visible.length} onClick={() => download(visible)}>
          <Download /> {t("security.exportCsv")}
        </button>
      </div>
      {!!visible.length && <div className="security-table"><table>
        <thead><tr>{columns.map(name => <th key={name} scope="col">{name}</th>)}</tr></thead>
        <tbody>{shown.map(g => {
          const single = g.rows.length === 1;
          const open = !single && isOpen(g.key, g.rows);
          const fixes = g.rows.filter(r => r.fixed).length;
          const versions = [...new Set(g.rows.flatMap(r => r.version ?? []))];
          return <Fragment key={g.key}>
            {!single && <tr className="security-group">
              <td data-label={columns[0]}>{pill(g.severity)}</td>
              <td data-label={columns[1]}><span>{g.cves === 1 ? cve(g.rows.find(r => r.cves.length)!) : `${g.cves} CVE`}</span></td>
              <td data-label={columns[2]}><span>
                <button className="link" aria-expanded={open}
                  onClick={() => setToggled(toggled.includes(g.key) ? toggled.filter(k => k !== g.key) : [...toggled, g.key])}>
                  {open ? <ChevronDown /> : <ChevronRight />}<strong>{g.name}</strong>
                </button>
                <small>{[g.source, versions.length === 1 && versions[0]].filter(Boolean).join(" · ")}</small>
              </span></td>
              <td data-label={columns[3]}><span>{g.devices.map((name, i) => <Fragment key={name}>{i > 0 && ", "}{deviceLink(name)}</Fragment>)}</span></td>
              <td data-label={columns[4]}>{fixes || !g.rows.every(r => r.tracked && r.cves.length)
                ? <span className="muted">{t("security.withAVersionOf", { count: fixes, total: g.rows.length })}</span>
                : fix(g.rows[0])}</td>
            </tr>}
            {(single || open) && g.rows.slice(0, 500).map((r, i) => <tr key={i} className={single ? undefined : "security-detail"}>
              <td data-label={columns[0]}>{pill(r.severity)}</td>
              <td data-label={columns[1]}><span>{cve(r)}</span></td>
              <td data-label={columns[2]}><span><strong>{r.name}</strong><small>{[r.source, r.version].filter(Boolean).join(" · ")}</small></span></td>
              <td data-label={columns[3]}>{deviceLink(r.device)}</td>
              <td data-label={columns[4]}>{fix(r)}</td>
            </tr>)}
            {open && g.rows.length > 500 && <tr className="security-detail"><td colSpan={5}>
              {t("security.showing500OfTheCsv", { total: g.rows.length })}
            </td></tr>}
          </Fragment>;
        })}</tbody>
      </table></div>}
      {!!minor.length && <button className="link security-minor" aria-expanded={showMinor} onClick={() => setShowMinor(!showMinor)}>
        {showMinor ? <ChevronDown /> : <ChevronRight />}
        {t("security.lowOrUnknownSeverityPackages", { count: minor.length })}
      </button>}
      {!result ? <p role="status">{t("security.loadingReports")}</p> : !visible.length &&
        <p role="status">{targets.length || patches.length ? t("security.noMatchingDetails") :
          !scanned.length ? t("security.noScanResults") : t("security.noIssuesReportedWithinThe")}</p>}
    </div>
    <details className="box security-coverage">
      <summary>{t("security.coverage")} · {scanned.length} / {fleet.devices.length}</summary>
      {Object.entries(statuses).map(([key, label]) => {
        const group = coverage.filter(d => d.status === key);
        return group.length > 0 && <div className="flex" key={key}>
          <strong className={key === "affected" || key === "error" ? "amber" : ""}>{label}</strong>
          {group.map(d => <a key={d.name} href={`#device/${encodeURIComponent(d.name)}`}>{d.name} · {d.platform ?? "—"}</a>)}
        </div>;
      })}
      <small>{t("security.onDebianAndUbuntuThe")}</small>
    </details>
    <small>{t("security.sourcesArchSecurityTrackerDebian")}</small>
  </section>;
}
