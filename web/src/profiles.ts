export type Profile = {
  groups: string[];
  include?: string[];
  exclude?: string[];
  files?: Record<string, string>;
};
export type Profiles = {
  groups: Record<string, string[]>;
  devices: Record<string, Profile>;
};
export type Device = {
  name: string;
  paired: boolean;
  last_seen: number | null;
  missing: string[];
  revision: number | null;
};
export type Fleet = {
  revision: number;
  profiles: Profiles;
  devices: Device[];
  history: number[];
};
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function strings(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.every((x) => typeof x === "string" && x.trim())
  );
}
function packages(values: unknown) {
  if (!strings(values)) return false;
  for (const value of values) {
    const valid = value.startsWith("flatpak:")
      ? /^flatpak:[a-zA-Z0-9_][a-zA-Z0-9_-]*(\.[a-zA-Z0-9_][a-zA-Z0-9_-]*){2,}$/.test(
          value,
        )
      : /^(aur:)?[a-zA-Z0-9_@+][a-zA-Z0-9_@+.-]*$/.test(value);
    if (!valid)
      throw Error(
        `Invalid package “${value}”. Use git, aur:name or flatpak:org.app.Example.`,
      );
  }
  return true;
}
export function validate(data: unknown): Profiles {
  if (
    !record(data) ||
    !record(data.groups) ||
    !record(data.devices) ||
    Object.keys(data).some((k) => !["groups", "devices"].includes(k))
  )
    throw Error("Expected an object with groups and devices maps only.");
  for (const [name, list] of Object.entries(data.groups))
    if (!name.trim() || !packages(list))
      throw Error(
        `Group “${name}” needs a name and a list of package strings.`,
      );
  for (const [name, d] of Object.entries(data.devices)) {
    if (!/^[A-Za-z0-9_-]+$/.test(name) || !record(d) || !strings(d.groups))
      throw Error(`Invalid device “${name}”. Check its ID and groups list.`);
    for (const key of Object.keys(d))
      if (!["groups", "include", "exclude", "files"].includes(key))
        throw Error(`${name}: unknown field ${key}.`);
    for (const group of d.groups)
      if (!Object.hasOwn(data.groups, group))
        throw Error(`${name}: unknown group “${group}”.`);
    for (const key of ["include", "exclude"])
      if (key in d && !packages(d[key]))
        throw Error(`${name}: ${key} must be a list of package strings.`);
    if (
      "files" in d &&
      (!record(d.files) ||
        Object.entries(d.files).some(
          ([id, text]) =>
            !/^[A-Za-z0-9_-]+$/.test(id) ||
            typeof text !== "string" ||
            text.includes("\0") ||
            new TextEncoder().encode(text).length > 65536,
        ))
    )
      throw Error(
        `${name}: files must map IDs (letters, digits, _ or -) to text up to 64 KiB without null characters.`,
      );
  }
  return data as Profiles;
}
