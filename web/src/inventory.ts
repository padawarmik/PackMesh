import type { Profiles } from "./profiles";
export type Installed = {
  name: string;
  version: string;
  source: "pacman" | "foreign" | "flatpak";
  dependency: boolean;
  update?: string;
  vulnerable?: boolean;
};
export type Report = {
  last_seen: number | null;
  inventory: Installed[] | null;
};
export function compareInstalled(
  first: Report["inventory"],
  second: Report["inventory"],
) {
  const index = (items: Report["inventory"]) =>
    new Map(items?.map((item) => [item.source === "flatpak" ? `flatpak:${item.name}` : item.name, item]));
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
function identifier({ name, source }: Installed, allowAur: boolean) {
  if (
    !name ||
    name.includes(":") ||
    !["pacman", "foreign", "flatpak"].includes(source)
  )
    throw Error("Nieprawidłowy pakiet w raporcie.");
  if (source === "foreign" && !allowAur)
    throw Error("Potwierdź użycie AUR dla pakietów obcych.");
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
) {
  const { name } = target;
  const ids = [...new Set(items.map((item) => identifier(item, allowAur)))];
  const draft = structuredClone(profiles);
  const isDevice = target.kind === "device";
  if (!name.trim()) throw Error("Podaj nazwę grupy.");
  const exists = Object.hasOwn(isDevice ? draft.devices : draft.groups, name);
  if (target.kind === "new" ? exists : !exists)
    throw Error(exists ? "Grupa już istnieje." : "Nieznany cel.");
  const previous = isDevice
    ? (draft.devices[name].include ?? [])
    : exists
      ? draft.groups[name]
      : [];
  const existing = new Set(previous);
  const added = ids.filter((id) => !existing.has(id));
  if (!added.length) throw Error("Brak nowych pakietów do dodania.");
  const affected = Object.keys(draft.devices).filter((id) =>
    isDevice ? id === name : draft.devices[id].groups.includes(name),
  );
  const exceptions = affected.flatMap((id) => {
    const excluded = new Set(draft.devices[id].exclude);
    return added
      .filter((pkg) => excluded.has(pkg))
      .map((pkg) => `${id}: ${pkg}`);
  });
  if (isDevice && exceptions.length)
    throw Error(
      `Wykluczenia: ${exceptions.join(", ")}. Zmień wybór lub edytuj profil.`,
    );
  const updated = [...previous, ...added];
  if (isDevice) draft.devices[name].include = updated;
  else draft.groups = { ...draft.groups, [name]: updated };
  return { draft, added, affected, exceptions };
}

export function explicitSelection(items: Installed[], peer?: Installed[]) {
  const key = (item: Installed) => identifier(item, true);
  const common = peer && new Set(peer.filter((p) => !p.dependency).map(key));
  return new Map(items
    .filter((p) => !p.dependency && (!common || common.has(key(p))))
    .map((p) => [p.source === "flatpak" ? key(p) : p.name, p]));
}
