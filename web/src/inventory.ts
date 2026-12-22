import { t } from "./i18n.ts";
import { aptName, type Fleet, managed, packageKey, resolvePackage, windowsName, type Device, type Profiles } from "./profiles.ts";
export type Installed = {
  name: string;
  version: string;
  source: "apt" | "pacman" | "foreign" | "flatpak" | "winget" | "choco" | "registry";
  dependency: boolean;
  removable?: boolean;
  update?: string;
  vulnerable?: boolean;
  advisories?: { cve: string; severity: string; fixed?: string | null }[];
};
export type Report = {
  last_seen: number | null;
  inventory: Installed[] | null;
  unmanaged?: string[];
};
export type Change = {
  id: number; at: string; source: Installed["source"]; name: string; old: string | null; new: string | null;
};
// Mirrors src/protected.rs. The server and the device installer enforce it.
export const protectedNames = [
  "base", "base-files", "base-passwd", "filesystem", "glibc", "libc6", "bash", "sh",
  "dash", "coreutils", "util-linux", "systemd", "init", "dbus", "sudo", "doas",
  "polkit", "pam", "shadow", "passwd", "pacman", "apt", "dpkg", "flatpak",
  "grub", "mkinitcpio", "dracut", "networkmanager", "network-manager", "openssh", "openssh-server", "ca-certificates",
  "linux", "packmesh",
];
export const protectedPrefixes = ["packmesh-", "linux-", "systemd-", "grub-", "initramfs-", "libpam-"];
export const protectedSuffixes = ["-keyring"];
function protectedPackage(name: string) {
  const base = name.split(":")[0];
  return protectedNames.includes(base) || protectedPrefixes.some(p => base.startsWith(p)) ||
    protectedSuffixes.some(s => base.endsWith(s));
}

export function removalFilter(fleet: Fleet, name: string, seen: Report["last_seen"]) {
  const device = fleet.devices.find(d => d.name === name);
  if (!fleet.admin || !device?.paired || device.removal_supported !== true ||
      device.revision !== fleet.revision || device.reported_mode !== "auto" ||
      device.connection !== "online" ||
      seen === null || seen !== device.last_seen ||
      (device.operation && !device.operation.finished_at) ||
      fleet.profiles.devices[name]?.mode !== "auto") return () => false;
  const desired = managed(fleet.profiles, name, device.platform);
  const windowsIds = device.platform === "windows"
    ? new Set([...desired].map(pkg => pkg.split(":")[1]?.toLowerCase())) : undefined;
  return (item: Installed) => {
    if (!item.version || item.dependency !== false) return false;
    if (windowsIds) {
      const id = item.name.toLowerCase();
      return item.removable === true && windowsName(`${item.source}:${item.name}`) &&
        !windowsIds.has(id) && !/^(?:packmesh|chocolatey|microsoft\.desktopappinstaller$|winget$)/.test(id) &&
        /^[A-Za-z0-9][A-Za-z0-9._+-]{0,255}$/.test(item.version) && item.version.toLowerCase() !== "unknown";
    }
    if (!["pacman", "foreign", "apt", "flatpak"].includes(item.source)) return false;
    if (protectedPackage(item.name)) return false;
    if (item.source === "flatpak") return !desired.has(`flatpak:${item.name}`);
    const native = item.name.replace(/:amd64$/, "");
    return !desired.has(native) && !desired.has(`aur:${native}`);
  };
}
// The server decides what is unmanaged; match its names to inventory rows.
export function unmanagedKeys(report: Report) {
  return new Set(report.unmanaged?.map(id => /^(winget|choco):/.test(id) ? id.toLowerCase() : id));
}
function inventoryKey({ source, name }: Installed) {
  if (source === "flatpak") return `flatpak:${name}`;
  if (source === "winget" || source === "choco" || source === "registry")
    return `${source}:${name.toLowerCase()}`;
  return name;
}
export function compareInstalled(
  first: Report["inventory"],
  second: Report["inventory"],
) {
  const index = (items: Report["inventory"]) =>
    new Map(items?.map((item) => [inventoryKey(item), item]));
  const a = index(first),
    b = index(second);
  return [...new Set([...a.keys(), ...b.keys()])]
    .map((key) => {
      const left = a.get(key),
        right = b.get(key);
      const difference =
        first === null || second === null
          ? "unknown"
          : !left || !right
            ? "absent"
            : left.version !== right.version
              ? "version"
              : left.source !== right.source
                ? "source"
                : left.dependency !== right.dependency
                  ? "dependency"
                  : "same";
      return { key, left, right, item: (left ?? right)!, difference };
    })
    .sort((a, b) => a.item.name.localeCompare(b.item.name));
}
export function matchesFilter(row: { left?: Installed; right?: Installed }, source: string, reason: string) {
  return [row.left, row.right].some(item => item &&
    (!source || source === item.source) &&
    (!reason || item.dependency === (reason === "dependency")));
}
function identifier({ name, source }: Installed, allowAur: boolean) {
  if (windowsName(`${source}:${name}`)) return `${source}:${name}`;
  if (source === "apt" && aptName(name)) return name;
  if (
    !name ||
    name.includes(":") ||
    !["pacman", "foreign", "flatpak"].includes(source)
  )
    throw Error(t("Nieprawidłowy pakiet w raporcie.", "Invalid package in the report."));
  if (source === "foreign" && !allowAur)
    throw Error(t("Potwierdź użycie AUR dla pakietów obcych.", "Confirm use of the AUR for foreign packages."));
  return source === "pacman"
    ? name
    : source === "foreign"
      ? `aur:${name}`
      : `flatpak:${name}`;
}
export type Target = { kind: "device" | "group" | "new"; name: string };
export function stage(
  profiles: Profiles,
  target: Target,
  items: Installed[],
  allowAur: boolean,
  devices: Pick<Device, "name" | "platform">[] = [],
) {
  const { name } = target;
  const ids = [...new Set(items.map((item) => identifier(item, allowAur)))];
  const draft = structuredClone(profiles);
  const isDevice = target.kind === "device";
  if (!name.trim()) throw Error(t("Podaj nazwę grupy.", "Enter a group name."));
  const exists = Object.hasOwn(isDevice ? draft.devices : draft.groups, name);
  if (target.kind === "new" ? exists : !exists)
    throw Error(exists ? t("Grupa już istnieje.", "The group already exists.") : t("Nieznany cel.", "Unknown destination."));
  const previous = isDevice
    ? (draft.devices[name].include ?? [])
    : exists
      ? draft.groups[name]
      : [];
  const existing = new Set(previous.map(packageKey));
  const added = ids.filter(id => {
    const key = packageKey(id);
    if (existing.has(key)) return false;
    existing.add(key);
    return true;
  });
  if (!added.length) throw Error(t("Brak nowych pakietów do dodania.", "No new packages to add."));
  const affected = Object.keys(draft.devices).filter((id) =>
    isDevice ? id === name : draft.devices[id].groups.includes(name),
  );
  const changes: { id: string; pkg: string; resolved: string | null }[] = [];
  const exceptions: string[] = [];
  const platforms = new Map(devices.map(d => [d.name, d.platform]));
  for (const id of affected) {
    const excluded = new Set(draft.devices[id].exclude?.map(packageKey));
    for (const pkg of added) {
      const resolved = resolvePackage(draft, pkg, platforms.get(id));
      if (excluded.has(packageKey(pkg))) exceptions.push(`${id}: ${pkg}`);
      else if (resolved && excluded.has(packageKey(resolved))) exceptions.push(`${id}: ${pkg} → ${resolved}`);
      else if (resolved !== pkg) changes.push({ id, pkg, resolved });
    }
  }
  if (isDevice && exceptions.length)
    throw Error(
      t(`Wykluczenia: ${exceptions.join(", ")}. Zmień wybór lub edytuj profil.`, `Exclusions: ${exceptions.join(", ")}. Change your selection or edit the profile.`),
    );
  const updated = [...previous, ...added];
  if (isDevice) draft.devices[name].include = updated;
  else draft.groups = { ...draft.groups, [name]: updated };
  return {
    draft, added, affected, exceptions,
    get changes() {
      return changes.map(({ id, pkg, resolved }) =>
        `${id}: ${pkg} → ${resolved ?? t("pominięto", "skipped")}`);
    },
  };
}

export function explicitSelection(items: Installed[], peer?: Installed[]) {
  const key = (item: Installed) => packageKey(identifier(item, true));
  const explicit = (item: Installed) => !item.dependency && item.source !== "registry";
  const common = peer && new Set(peer.filter(explicit).map(key));
  return new Map(items
    .filter(p => explicit(p) && (!common || common.has(key(p))))
    .map(p => [inventoryKey(p), p]));
}
