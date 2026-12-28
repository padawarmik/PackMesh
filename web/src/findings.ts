import type { Report } from "./inventory";

export const levels = ["Critical", "High", "Medium", "Low", "Unknown"];
export type Target = { name: string; last_seen: number | null; count: number };
type Finding = {
  device: string; name: string; version: string;
  severity: string; cve?: string; fixed?: string | null;
};

export async function findings(targets: Target[], inventory: (name: string) => Promise<Report>, signal?: AbortSignal) {
  const rows: Finding[] = [];
  const unavailable: string[] = [];
  // Limit concurrent full inventories and retain only flagged packages.
  const queue = targets.values();
  async function load() {
    for (const { name: device, last_seen, count } of queue) {
      if (signal?.aborted) return;
      try {
        const report = await inventory(device);
        const flagged = report.inventory?.filter(item => item.vulnerable);
        if (report.last_seen !== last_seen || flagged?.length !== count) {
          unavailable.push(device);
          continue;
        }
        for (const { name, version, advisories } of flagged) {
          if (!advisories?.length) rows.push({ device, name, version, severity: "Unknown" });
          else for (const { cve, severity, fixed } of advisories)
            rows.push({ device, name, version, cve, severity, fixed });
        }
      } catch {
        unavailable.push(device);
      }
    }
  }
  await Promise.all(Array.from({ length: 3 }, load));
  rows.sort((a, b) => levels.indexOf(a.severity) - levels.indexOf(b.severity) ||
    (a.cve ?? "").localeCompare(b.cve ?? "") || a.name.localeCompare(b.name) || a.device.localeCompare(b.device));
  return { rows, unavailable };
}

/** One line of the security table: a tracked CVE or a pending vendor patch. */
export type Row = {
  severity: string; name: string; device: string; fixed?: string | null;
  cves: string[]; tracked: boolean; source: string; version?: string;
};
export type Group = {
  key: string; name: string; source: string; severity: string;
  rows: Row[]; cves: number; devices: string[]; minor: boolean;
};

/** Group rows by package, most severe first. Rows keep their order within a group. */
export function groupRows(rows: Row[]): Group[] {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const key = JSON.stringify([row.source, row.name]);
    const rowsOfPackage = groups.get(key);
    if (rowsOfPackage) rowsOfPackage.push(row);
    else groups.set(key, [row]);
  }
  const rank = (severity: string) => levels.indexOf(severity);
  return [...groups].map(([key, items]) => {
    const severity = levels[items.reduce((best, r) => Math.min(best, rank(r.severity)), levels.length - 1)];
    return {
      key, name: items[0].name, source: items[0].source, severity, rows: items,
      cves: new Set(items.flatMap(r => r.cves)).size,
      devices: [...new Set(items.map(r => r.device))],
      // A pending vendor patch or a published fix can be acted on, whatever its level.
      minor: rank(severity) >= rank("Low") && items.every(r => r.tracked && !r.fixed),
    };
  }).sort((a, b) => rank(a.severity) - rank(b.severity) || b.cves - a.cves || a.name.localeCompare(b.name));
}

export function toCsv(rows: Row[]) {
  const cell = (value = "") => {
    // Names come from devices. Do not let a spreadsheet run them as formulas.
    const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
    return `"${text.replaceAll('"', '""')}"`;
  };
  return [
    ["severity", "cve", "package", "source", "installed_version", "device", "fixed_version"],
    ...rows.map(r => [r.severity, r.cves.join(" "), r.name, r.source, r.version, r.device, r.fixed ?? ""]),
  ].map(line => line.map(cell).join(",")).join("\r\n") + "\r\n";
}
