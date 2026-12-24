import { t } from "./i18n.ts";
import { managed, modeLabels, packageKey, type Device, type Platform, type Profile, type Profiles } from "./profiles.ts";

export type DeviceChange = {
  name: string;
  state?: "new" | "deleted";
  /** New in the plan and installed by the agent on its own if missing. */
  installs: string[];
  /** New in the plan, but the agent will not install it on its own. */
  added: string[];
  dropped: string[];
  /** Already missing packages that the agent will now start to install. */
  waiting: string[];
  /** The system decides which packages apply, and this device has not reported one. */
  unknown: boolean;
  notes: string[];
};

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

function without(list: string[], other: string[]) {
  const keys = new Set(other.map(packageKey));
  return list.filter(pkg => !keys.has(packageKey(pkg))).sort();
}

function checks(profiles: Profiles, device: Profile) {
  return device.security_checks ?? device.groups.some(g => profiles.security_checks?.includes(g));
}

/** Same rules as the agents: flatpak_auto in src/lib.rs and native in src/bin/agent/installer.rs. */
function automatic(device: Profile | undefined, pkg: string, platform?: Platform | null) {
  if (device?.mode !== "auto") return false;
  if (platform === "windows") return true;
  if (pkg === "flatpak" || pkg.startsWith("flatpak:"))
    return !device.groups.includes("server") && !device.exclude?.includes("flatpak");
  return !pkg.startsWith("aur:");
}

/** What publishing `after` changes for each device. Both documents must be valid. */
export function draftChanges(before: Profiles, after: Profiles, reports: Device[]) {
  const names = [...new Set([...Object.keys(before.devices), ...Object.keys(after.devices)])].sort();
  const devices = names.flatMap((name): DeviceChange[] => {
    const old = before.devices[name], next = after.devices[name];
    const report = reports.find(d => d.name === name);
    const platform = report?.platform;
    const plan = (p: Profiles) => p.devices[name] ? [...managed(p, name, platform)] : [];
    const was = plan(before), will = plan(after);
    const added = without(will, was);
    const notes: string[] = [];
    if (old && next) {
      const modes = [old, next].map(d => modeLabels[d.mode ?? "read_only"]);
      if (modes[0] !== modes[1]) notes.push(`${t("tryb", "mode")}: ${modes[0]} → ${modes[1]}`);
      if (checks(before, old) !== checks(after, next))
        notes.push(checks(after, next) ? t("kontrola bezpieczeństwa: włączona", "security checks: on") : t("kontrola bezpieczeństwa: wyłączona", "security checks: off"));
      const files = [...new Set([...Object.keys(old.files ?? {}), ...Object.keys(next.files ?? {})])]
        .filter(id => old.files?.[id] !== next.files?.[id]);
      if (files.length) notes.push(`${t("pliki", "files")}: ${files.join(", ")}`);
      if (!same(old.local_files, next.local_files)) notes.push(t("lista plików lokalnych", "local file list"));
    }
    const missing = new Set((report?.missing ?? []).map(packageKey));
    const waiting = without(will, added).filter(pkg =>
      missing.has(packageKey(pkg)) && automatic(next, pkg, platform) && !automatic(old, pkg, platform));
    const dropped = next ? without(was, will) : [];
    const state = !old ? "new" as const : !next ? "deleted" as const : undefined;
    if (!state && !added.length && !dropped.length && !waiting.length && !notes.length) return [];
    return [{
      name, state, dropped, waiting, notes, unknown: !!next && !platform,
      installs: added.filter(pkg => automatic(next, pkg, platform)),
      added: added.filter(pkg => !automatic(next, pkg, platform)),
    }];
  });
  const groups = [...new Set([...Object.keys(before.groups), ...Object.keys(after.groups)])].sort().flatMap(name => {
    const old = before.groups[name], next = after.groups[name];
    const notes = [];
    if (!old) notes.push(t("nowa", "new"));
    else if (!next) notes.push(t("usunięta", "deleted"));
    else if (!same([...old].sort(), [...next].sort())) notes.push(t("zmieniona lista pakietów", "changed package list"));
    if (!same(before.maintenance?.[name], after.maintenance?.[name])) notes.push(t("okno serwisowe", "maintenance window"));
    if (!!before.security_checks?.includes(name) !== !!after.security_checks?.includes(name)) notes.push(t("kontrola bezpieczeństwa", "security checks"));
    return notes.length ? [{ name, notes }] : [];
  });
  return { devices, groups, mappings: !same(before.mappings, after.mappings) };
}
