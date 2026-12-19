export const modeLabels = {
  read_only: "Tylko odczyt",
  manual: "Ręczny",
  auto: "Automatyczny",
};
export type Mode = keyof typeof modeLabels;
export type Profile = {
  mode?: Mode;
  auto_update?: boolean;
  groups: string[];
  include?: string[];
  exclude?: string[];
  local_files?: string[];
  files?: Record<string, string>;
};
export type Platform = "arch" | "debian" | "ubuntu";
export type Profiles = {
  mappings?: Record<string, Partial<Record<Platform, string>>>;
  groups: Record<string, string[]>;
  devices: Record<string, Profile>;
};
export const connectionLabels = {never:"Bez raportu", online:"Online", offline:"Offline"};
export const results = {
  queued:"Oczekuje na agenta", running:"W toku", ok:"Zakończono",
  expired:"Wygasło bez odbioru", timeout:"Przekroczono czas wykonania",
  access_changed:"Zmieniono dostęp", apply_failed:"Błąd stosowania zmian",
  plan_failed:"Błąd pobierania lub walidacji planu", inventory_failed:"Błąd odczytu pakietów",
  files_failed:"Błąd plików", report_failed:"Błąd przesyłania raportu",
};
export type Operation = {
  id: number;
  device: string | null;
  actor: string;
  action: string;
  requested_at: string;
  started_at: string | null;
  finished_at: string | null;
  result: keyof typeof results;
};
export type Device = {
  platform?: Platform | null;
  connection: keyof typeof connectionLabels;
  operation: Operation | null;
  name: string;
  paired: boolean;
  flatpak_status?: "blocked" | "not_verified" | "failed" | null;
  agent_version?: string | null;
  update_status?: keyof typeof updateLabels | null;
  reported_mode?: Mode | null;
  system?: {
    hostname?: string;
    os: string;
    kernel: string;
    installed_kernel?: string;
    pending_updates?: number;
    vulnerable_packages?: number;
    kind: "desktop" | "laptop" | "unknown";
    packages: number | null;
  } | null;
  last_seen: number | null;
  projected?: boolean;
  maintenance?: { starts: number; ends: number } | { device: string; public_key: string } | null;
  missing: string[];
  revision: number | null;
};
export type Fleet = {
  server_version: string;
  rollout_key?: string | null;
  user: string;
  admin: boolean;
  operations: Operation[];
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
const nativeName = /^[a-zA-Z0-9_@+][a-zA-Z0-9_@+.-]*$/;
function archName(name: string) {
  return nativeName.test(name.startsWith("aur:") ? name.slice(4) : name);
}
export function aptName(name: string) {
  return !/^(aur|flatpak|apt):/.test(name) &&
    /^[a-z0-9][a-z0-9+.-]+(:(amd64|i386|armhf|arm64|armel|ppc64el|s390x|riscv64|mipsel|mips64el))?$/.test(name);
}
function packages(values: unknown) {
  if (!strings(values)) return false;
  for (const value of values) {
    const valid = value.startsWith("flatpak:")
      ? /^flatpak:[a-zA-Z0-9_][a-zA-Z0-9_-]*(\.[a-zA-Z0-9_][a-zA-Z0-9_-]*){2,}$/.test(
          value,
        )
      : archName(value) || aptName(value);
    if (!valid)
      throw Error(
        `Nieprawidłowy pakiet „${value}”. Użyj git, aur:nazwa lub flatpak:org.app.Example.`,
      );
  }
  return true;
}
export function validate(data: unknown): Profiles {
  if (
    !record(data) ||
    !record(data.groups) ||
    !record(data.devices) ||
    Object.keys(data).some((k) => !["groups", "devices", "mappings"].includes(k))
  )
    throw Error("Oczekiwano obiektu z polami groups i devices.");
  if ("mappings" in data) {
    if (!record(data.mappings)) throw Error("Pole mappings musi być obiektem.");
    for (const [key, targets] of Object.entries(data.mappings)) {
      if (!nativeName.test(key) || !record(targets) || !Object.keys(targets).length)
        throw Error(`mappings: podaj prostą nazwę pakietu i obiekt platform zamiast „${key}”.`);
      for (const [platform, target] of Object.entries(targets)) {
        if (typeof target !== "string" || !(platform === "arch" ? archName(target)
          : (platform === "debian" || platform === "ubuntu") && aptName(target)))
          throw Error(`mappings.${key}.${platform}: nieprawidłowa platforma lub nazwa pakietu.`);
      }
    }
  }
  for (const [name, list] of Object.entries(data.groups))
    if (!name.trim() || !packages(list))
      throw Error(`Grupa „${name}” wymaga nazwy i listy pakietów.`);
  for (const [name, d] of Object.entries(data.devices)) {
    if (!/^[A-Za-z0-9_-]+$/.test(name) || !record(d) || !strings(d.groups))
      throw Error(
        `Nieprawidłowe urządzenie „${name}”. Sprawdź identyfikator i listę grup w devices.`,
      );
    for (const key of Object.keys(d))
      if (!["groups", "include", "exclude", "files", "mode", "auto_update", "local_files"].includes(key))
        throw Error(`${name}: nieznane pole ${key}.`);
    if ("local_files" in d && (!strings(d.local_files) || d.local_files.some(
      (id) => !/^[A-Za-z0-9_-]+$/.test(id) || (record(d.files) && Object.hasOwn(d.files, id)),
    ))) throw Error(`${name}: local_files wymaga identyfikatorów bez ścieżek i bez powtórzeń w files.`);
    if ("mode" in d && (typeof d.mode !== "string" || !Object.hasOwn(modeLabels, d.mode)))
      throw Error(`${name}: pole mode musi mieć wartość read_only, manual lub auto.`);
    if ("auto_update" in d && typeof d.auto_update !== "boolean")
      throw Error(`${name}: pole auto_update musi mieć wartość true lub false.`);
    for (const group of d.groups)
      if (!Object.hasOwn(data.groups, group))
        throw Error(`${name}: nieznana grupa “${group}”.`);
    for (const key of ["include", "exclude"])
      if (key in d && !packages(d[key]))
        throw Error(`${name}: ${key} musi być listą nazw pakietów.`);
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
        `${name}: w polu files przypisz identyfikatorom (litery, cyfry, _ lub -) tekst do 64 KiB bez znaków NUL.`,
      );
  }
  return data as Profiles;
}
function normalizeNative(name: string, platform?: Platform | null) {
  return platform && platform !== "arch" && aptName(name) ? name.replace(/:amd64$/, "") : name;
}
export function resolvePackage(profiles: Profiles, pkg: string, platform?: Platform | null) {
  if (pkg.startsWith("flatpak:")) return pkg;
  const target = platform ?? "arch";
  const alias = normalizeNative(pkg, target);
  const name = normalizeNative(profiles.mappings?.[alias]?.[target] ?? alias, target);
  return (target === "arch" ? archName(name) : aptName(name)) ? name : null;
}
function desired(profiles: Profiles, name: string, platform?: Platform | null) {
  const profile = profiles.devices[name];
  const excluded = new Set(profile.exclude?.map((pkg) => normalizeNative(pkg, platform)));
  const sources = new Map<string, Set<string>>();
  function add(raw: string, group?: string) {
    if (excluded.has(normalizeNative(raw, platform))) return;
    const pkg = resolvePackage(profiles, raw, platform);
    if (!pkg || excluded.has(pkg)) return;
    if (!sources.has(pkg)) sources.set(pkg, new Set());
    if (group) sources.get(pkg)!.add(group);
  }
  for (const group of profile.groups)
    for (const pkg of profiles.groups[group]) add(pkg, group);
  for (const pkg of profile.include ?? []) add(pkg);
  return sources;
}
export function managed(profiles: Profiles, name: string, platform?: Platform | null) {
  return new Set(desired(profiles, name, platform).keys());
}
export function current(device: Device, revision: number) {
  return device.paired && (device.revision === revision || device.projected === true);
}
export type PackageState = "present" | "missing" | "unknown" | "outside";
export function compare(
  profiles: Profiles,
  devices: Device[],
  revision: number,
) {
  const sources = new Map<string, Set<string>>();
  const reports = devices.map((device) => {
    const wanted = desired(profiles, device.name, device.platform);
    for (const [pkg, groups] of wanted) {
      if (!sources.has(pkg)) sources.set(pkg, new Set());
      for (const group of groups) sources.get(pkg)!.add(group);
    }
    return {
      wanted,
      missing: new Set(device.missing),
      fresh: current(device, revision),
    };
  });
  return [...sources]
    .map(([name, groups]) => ({
      name,
      groups: [...groups],
      states: reports.map(({ wanted, missing, fresh }): PackageState => {
        if (!wanted.has(name)) return "outside";
        if (!fresh) return "unknown";
        return missing.has(name) ? "missing" : "present";
      }),
    }))
    .sort(
      (a, b) =>
        Number(b.states.includes("missing")) -
          Number(a.states.includes("missing")) || a.name.localeCompare(b.name),
    );
}
const updateLabels = {
  updated: "zaktualizowano",
  failed: "aktualizacja nie powiodła się",
  blocked: "niezgodny protokół — stosowanie zmian zablokowane",
  waiting: "oczekuje na aktualizację",
  current: "agent aktualny",
};

export function agentReport({ agent_version, update_status, platform }: Pick<Device, "agent_version" | "update_status" | "platform">) {
  const version = agent_version?.replace(/^v/, "");
  const label = `Agent ${version ? `v${version}` : "(brak wersji)"}`;
  if (isApt(platform) && !update_status) return `${label}: aktualizuj ręcznie`;
  const match = version?.match(/^0\.(\d+)\.(\d+)(-.*)?(?:\+.*)?$/);
  const [, minor, patch, prerelease] = match ?? [];
  const legacy = match && (Number(minor) < 7 ||
    (minor === "7" && (patch === "0" || (patch === "1" && prerelease))));
  const result = update_status && Object.hasOwn(updateLabels, update_status)
    ? updateLabels[update_status]
    : legacy
      ? "ta wersja nie obsługuje automatycznych aktualizacji. Zaktualizuj agenta ręcznie do wersji co najmniej 0.7.1."
      : "brak wyniku aktualizacji";
  return `${label}: ${result}`;
}

export const flatpakStatus = {
  blocked: "Flatpak: automatyczna instalacja wyłączona dla grupy server, wykluczenia flatpak lub starszego serwera.",
  not_verified: "Flatpak: brakujące aplikacje nie są dostępne w stabilnym katalogu Flathub Verified dla tej architektury. Wymagają ręcznego zatwierdzenia.",
  failed: "Flatpak: instalacja nie powiodła się. Sprawdź dziennik usługi packmesh-agent na urządzeniu.",
};
export function isApt(platform?: Platform | null) {
  return platform === "debian" || platform === "ubuntu";
}
export function upgradeLabel(platform?: Platform | null) {
  return isApt(platform) ? `${platform === "debian" ? "Debian" : "Ubuntu"} · APT` : "Arch Linux · pacman -Syu";
}
export const aptScope =
  "Agent może instalować brakujące pakiety z repozytoriów APT skonfigurowanych na urządzeniu oraz stabilne aplikacje Flathub Verified dla użytkownika. Grupa server lub wykluczenie flatpak blokuje automatyzację Flatpak. Pliki wymagają ręcznego zatwierdzenia. Pełne aktualizacje systemu planuje się oddzielnie.";
export const autoScope =
  "Agent może instalować brakujące pakiety z core i extra Arch Linux (instalator PackMesh i grupa wheel) oraz stabilne aplikacje Flathub Verified dla bieżącego użytkownika. Jeśli trzeba, zainstaluje też Flatpak. Grupa server lub wykluczenie flatpak blokuje tę automatyzację. AUR i pliki wymagają ręcznego zatwierdzenia. Pełne aktualizacje systemu wymagają osobnego harmonogramu i lokalnego okna serwisowego.";
export const legacyWarning =
  "Starsze agenty mogą nie obsługiwać trybów. Zaktualizuj je i sprawdź zgłoszony tryb.";

export const updateGuide =
  "Serwer wybiera jedno urządzenie testowe (canary). Reszta floty z włączoną opcją czeka na udaną synchronizację nowej wersji. Błąd urządzenia testowego wstrzymuje tę wersję.";

export function autoWarning({ devices }: Profiles, reports: Pick<Device, "name" | "platform">[] = []) {
  const apt = new Set(reports.filter(d => isApt(d.platform)).map(d => d.name));
  const names = Object.keys(devices).filter((name) => devices[name].mode === "auto");
  const updates = Object.keys(devices).filter((name) => devices[name].auto_update && !apt.has(name));
  const warnings = [];
  for (const [group, scope] of [
    [names.filter(n => !apt.has(n)), autoScope],
    [names.filter(n => apt.has(n)), aptScope],
  ] as const) {
    if (group.length) warnings.push(`Tryb automatyczny: ${group.join(", ")}\n\n${scope}\n${legacyWarning}`);
  }
  if (updates.length)
    warnings.push(`Automatyczne aktualizacje agenta: ${updates.join(", ")}\n${updateGuide}`);
  return warnings.length ? `${warnings.join("\n\n")}\n\nOpublikować profile?` : null;
}

export function formPackages(data: FormData, key: string) {
  return [...new Set(String(data.get(key) ?? "").split(/[\s,]+/).filter(Boolean))];
}

export function deviceFromForm(data: FormData, device?: Profile): Profile {
  return {
    ...device,
    mode: data.get("mode") as Mode,
    auto_update: data.has("auto_update"),
    groups: data.getAll("groups").map(String),
    include: formPackages(data, "include"),
    exclude: formPackages(data, "exclude"),
  };
}

export function availableTemplates(groups: Profiles["groups"]) {
  const templates: Profiles["groups"] = {
    base: ["git", "curl", "vim", "less", "man-db"],
    server: ["openssh", "rsync", "tmux", "htop"],
    desktop: ["firefox", "thunar", "alacritty", "noto-fonts"],
    development: ["base-devel", "cmake", "python", "nodejs", "npm"],
    devops: ["ansible", "podman", "kubectl", "jq"],
    networking: ["iproute2", "bind", "traceroute", "mtr"],
    media: ["mpv", "ffmpeg", "imagemagick", "audacity"],
    gaming: ["lutris", "gamemode", "mangohud", "gamescope"],
  };
  for (const name of Object.keys(groups)) delete templates[name];
  return templates;
}
export function dashboardProfiles(revision: number, profiles: Profiles): Profiles {
  // Existing fleets are seeded once by migration. Never resurrect deleted groups.
  if (revision !== 0) return profiles;
  return { ...profiles, groups: { ...availableTemplates(profiles.groups), ...profiles.groups } };
}

export function applyCommand(origin: string, name: string) {
  if (!/^[A-Za-z0-9_-]+$/.test(name)) return null;
  return `packmesh-agent sync ${origin} ${name} --apply`;
}

export function bulkEdit(profiles: Profiles, names: string[], mode: Mode | "", group: string, remove: boolean) {
  if (!names.length || (!mode && !group)) throw Error("Wybierz urządzenia i zmianę.");
  if (group && !Object.hasOwn(profiles.groups, group)) throw Error("Nieznana grupa.");
  const draft = structuredClone(profiles);
  for (const name of names) {
    if (!Object.hasOwn(draft.devices, name)) throw Error("Nieznane urządzenie.");
    const device = draft.devices[name];
    if (mode) device.mode = mode;
    if (group) device.groups = remove
      ? device.groups.filter((g) => g !== group)
      : [...new Set([...device.groups, group])];
  }
  return draft;
}

// Only seed an unassigned, paired device. Never overwrite an existing selection.
export function initialGroups(profiles: Profiles, name: string, report?: Device) {
  const profile = profiles.devices[name];
  if (profile.groups.length || !report?.paired || report.name !== name || !report.system)
    return profile.groups;
  const { os, kind, hostname } = report.system;
  const matches = new Set<string>();
  for (const [prefix, fact] of Object.entries({ distro: os, hardware: kind, host: hostname })) {
    const value = fact?.trim().toLowerCase().replace(/\s+/g, "-");
    if (value && value !== "unknown") matches.add(`${prefix}-${value}`);
  }
  return Object.keys(profiles.groups).filter((group) => matches.has(group));
}
