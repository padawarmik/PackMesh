import { compare, type Device, type Fleet, type PackageState } from "./profiles.ts";

export const defaultFilters = {
  group: "", names: [] as string[], query: "", onlyMissing: false, onlyGroup: false, start: 0,
};

export function matrixRows(fleet: Fleet, devices: Device[]) {
  // Reuse the profile comparison rules, including aliases, exclusions and projections.
  const reports = devices.map(d => d.last_seen == null ? { ...d, paired: false } : d);
  return compare(fleet.profiles, reports, fleet.revision).map(row => {
    const counts = { present: 0, missing: 0, unknown: 0, outside: 0 };
    for (const state of row.states) counts[state]++;
    return { ...row, counts };
  }).sort((a, b) => b.counts.missing - a.counts.missing);
}

export function devicePackages(fleet: Fleet, device: Device) {
  const packages = new Map<string, Exclude<PackageState, "outside">>();
  for (const { name, states } of matrixRows(fleet, [device])) {
    if (states[0] !== "outside") packages.set(name, states[0]);
  }
  return packages;
}
