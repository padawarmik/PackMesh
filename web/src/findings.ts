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
