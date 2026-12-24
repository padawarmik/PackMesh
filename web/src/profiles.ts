import { t } from "./i18n.ts";

export const modeLabels = {
  get read_only() { return t("Tylko odczyt", "Read only"); },
  get manual() { return t("Ręczny", "Manual"); },
  get auto() { return t("Automatyczny", "Automatic"); },
};
export type Mode = keyof typeof modeLabels;
export type Profile = {
  mode?: Mode;
  auto_update?: boolean;
  // Overrides the groups when set.
  security_checks?: boolean;
  groups: string[];
  include?: string[];
  exclude?: string[];
  local_files?: string[];
  files?: Record<string, string>;
};
export type Platform = "arch" | "debian" | "ubuntu" | "windows";
export const dayLabels = {
  get mon() { return t("pn", "Mon"); },
  get tue() { return t("wt", "Tue"); },
  get wed() { return t("śr", "Wed"); },
  get thu() { return t("cz", "Thu"); },
  get fri() { return t("pt", "Fri"); },
  get sat() { return t("sb", "Sat"); },
  get sun() { return t("nd", "Sun"); },
};
export type GroupWindow = { timezone: string; days: string[]; start: string; end: string };
export type Profiles = {
  maintenance?: Record<string, GroupWindow>;
  // Groups that turn on update and vulnerability checks.
  security_checks?: string[];
  mappings?: Record<string, Partial<Record<Platform, string>>>;
  groups: Record<string, string[]>;
  devices: Record<string, Profile>;
};
export const connectionLabels = {
  get never() { return t("Bez raportu", "No report"); },
  get online() { return t("Online", "Online"); },
  get offline() { return t("Offline", "Offline"); },
};
export const results = {
  get queued() { return t("Oczekuje na agenta", "Waiting for agent"); },
  get running() { return t("W toku", "In progress"); },
  get ok() { return t("Zakończono", "Completed"); },
  get expired() { return t("Wygasło bez odbioru", "Expired before pickup"); },
  get timeout() { return t("Przekroczono czas wykonania", "Execution timed out"); },
  get access_changed() { return t("Zmieniono dostęp", "Access changed"); },
  get apply_failed() { return t("Błąd stosowania zmian", "Failed to apply changes"); },
  get plan_failed() { return t("Błąd pobierania lub walidacji planu", "Failed to fetch or validate the plan"); },
  get inventory_failed() { return t("Błąd odczytu pakietów", "Failed to read packages"); },
  get files_failed() { return t("Błąd plików", "File error"); },
  get report_failed() { return t("Błąd przesyłania raportu", "Failed to send report"); },
  // Canary states. A canary is an audit record, so it always has a finish time.
  get selected() { return t("Wybrano, czeka na agenta", "Selected, waiting for agent"); },
  get offered() { return t("Czeka na potwierdzenie", "Awaiting confirmation"); },
  get confirmed() { return t("Potwierdzono", "Confirmed"); },
  get failed() { return t("Nie powiodło się", "Failed"); },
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
  canary_version?: string | null;
};
export type Device = {
  platform?: Platform | null;
  connection: keyof typeof connectionLabels;
  operation: Operation | null;
  name: string;
  paired: boolean;
  removal_supported?: boolean;
  // Windows only: local permission to install packages.
  installs?: { panel_winget: boolean; blocked: string[] } | null;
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
    security?: {
      source: "apt" | "windows_update" | "arch_audit";
      status: "partial" | "error" | "unsupported" | "disabled" | "disabled_locally";
      patches: { name: string; fixed?: string; severity?: string; cves?: string[] }[];
    };
    kind: "desktop" | "laptop" | "unknown";
    packages: number | null;
  } | null;
  last_seen: number | null;
  projected?: boolean;
  maintenance?: { starts: number; ends: number } | { device: string; public_key: string } | null;
  missing: string[];
  unmanaged?: number | null;
  // Absent without group windows; null when the groups share no window.
  next_window?: [starts: number, ends: number] | null;
  revision: number | null;
};
export type Fleet = {
  // Matches the id of the change notification this state already includes.
  change?: number;
  server_version: string;
  rollout_key?: string | null;
  user: string;
  // Display name from the identity provider, if it sends one.
  user_name?: string | null;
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
/** Only names without a source prefix can have per-platform equivalents. */
export function mappable(name: string) {
  return nativeName.test(name);
}
const nativeName = /^[a-zA-Z0-9_@+][a-zA-Z0-9_@+.-]*$/;
function archName(name: string) {
  return nativeName.test(name.startsWith("aur:") ? name.slice(4) : name);
}
export function aptName(name: string) {
  return !/^(aur|flatpak|apt|winget|choco|registry):/.test(name) &&
    /^[a-z0-9][a-z0-9+.-]+(:(amd64|i386|armhf|arm64|armel|ppc64el|s390x|riscv64|mipsel|mips64el))?$/.test(name);
}
export function windowsName(name: string) {
  const match = /^(winget|choco):([A-Za-z0-9._-]{1,255})$/.exec(name);
  if (!match) return false;
  const [, source, id] = match;
  return (source === "choco" ? id.length <= 100 && id.toLowerCase() !== "all" : id.includes(".")) &&
    id.split(".").every(part => /^[A-Za-z0-9]/.test(part));
}
export function packageKey(name: string) {
  return windowsName(name) ? name.toLowerCase() : name;
}
function packages(values: unknown) {
  if (!strings(values)) return false;
  for (const value of values) {
    const valid = value.startsWith("flatpak:")
      ? /^flatpak:[a-zA-Z0-9_][a-zA-Z0-9_-]*(\.[a-zA-Z0-9_][a-zA-Z0-9_-]*){2,}$/.test(
          value,
        )
      : archName(value) || aptName(value) || windowsName(value);
    if (!valid)
      throw Error(
        t(
          `Nieprawidłowy pakiet „${value}”. Użyj git, aur:nazwa, flatpak:org.app.Example, winget:Vendor.App lub choco:id.`,
          `Invalid package “${value}”. Use git, aur:name, flatpak:org.app.Example, winget:Vendor.App or choco:id.`,
        ),
      );
  }
  return true;
}
function groupWindow(value: unknown) {
  if (!record(value)) return false;
  const { timezone, days, start, end, ...rest } = value;
  const time = (s: unknown) => typeof s === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
  return !Object.keys(rest).length && typeof timezone === "string" && !!timezone &&
    strings(days) && !!days.length && days.every(day => Object.hasOwn(dayLabels, day)) &&
    time(start) && time(end) && start !== end;
}
export function validate(data: unknown): Profiles {
  if (
    !record(data) ||
    !record(data.groups) ||
    !record(data.devices) ||
    Object.keys(data).some((k) => !["groups", "devices", "mappings", "maintenance", "security_checks"].includes(k))
  )
    throw Error(t("Oczekiwano obiektu z polami groups i devices.", "Expected an object with groups and devices fields."));
  if ("mappings" in data) {
    if (!record(data.mappings)) throw Error(t("Pole mappings musi być obiektem.", "The mappings field must be an object."));
    for (const [key, targets] of Object.entries(data.mappings)) {
      if (!nativeName.test(key) || !record(targets) || !Object.keys(targets).length)
        throw Error(t(
          `mappings: podaj prostą nazwę pakietu i obiekt platform zamiast „${key}”.`,
          `mappings: provide a simple package name and a platform object instead of “${key}”.`,
        ));
      for (const [platform, target] of Object.entries(targets)) {
        if (typeof target !== "string" || !(platform === "arch" ? archName(target)
          : platform === "windows" ? windowsName(target)
          : (platform === "debian" || platform === "ubuntu") && aptName(target)))
          throw Error(t(
            `mappings.${key}.${platform}: nieprawidłowa platforma lub nazwa pakietu.`,
            `mappings.${key}.${platform}: invalid platform or package name.`,
          ));
      }
    }
  }
  for (const [name, list] of Object.entries(data.groups))
    if (!name.trim() || !packages(list))
      throw Error(t(`Grupa „${name}” wymaga nazwy i listy pakietów.`, `Group “${name}” requires a name and a package list.`));
  if ("maintenance" in data) {
    if (!record(data.maintenance)) throw Error(t("Pole maintenance musi być obiektem.", "The maintenance field must be an object."));
    for (const [group, w] of Object.entries(data.maintenance))
      if (!Object.hasOwn(data.groups, group) || !groupWindow(w))
        throw Error(t(
          `maintenance.${group}: podaj istniejącą grupę, strefę czasową, co najmniej jeden dzień (mon–sun) oraz różne godziny start i end (GG:MM).`,
          `maintenance.${group}: provide an existing group, a time zone, at least one day (mon–sun) and different start and end times (HH:MM).`,
        ));
  }
  if ("security_checks" in data) {
    const { groups } = data;
    if (!strings(data.security_checks) || data.security_checks.some(group => !Object.hasOwn(groups, group)))
      throw Error(t("Pole security_checks musi być listą istniejących grup.", "The security_checks field must be a list of existing groups."));
  }
  for (const [name, d] of Object.entries(data.devices)) {
    if (!/^[A-Za-z0-9_-]+$/.test(name) || !record(d) || !strings(d.groups))
      throw Error(
        t(
          `Nieprawidłowe urządzenie „${name}”. Sprawdź identyfikator i listę grup w devices.`,
          `Invalid device “${name}”. Check the ID and group list in devices.`,
        ),
      );
    for (const key of Object.keys(d))
      if (!["groups", "include", "exclude", "files", "mode", "auto_update", "security_checks", "local_files"].includes(key))
        throw Error(t(`${name}: nieznane pole ${key}.`, `${name}: unknown field ${key}.`));
    if ("local_files" in d && (!strings(d.local_files) || d.local_files.some(
      (id) => !/^[A-Za-z0-9_-]+$/.test(id) || (record(d.files) && Object.hasOwn(d.files, id)),
    ))) throw Error(t(
      `${name}: local_files wymaga identyfikatorów bez ścieżek i bez powtórzeń w files.`,
      `${name}: local_files requires IDs without paths and no duplicates in files.`,
    ));
    if ("mode" in d && (typeof d.mode !== "string" || !Object.hasOwn(modeLabels, d.mode)))
      throw Error(t(`${name}: pole mode musi mieć wartość read_only, manual lub auto.`, `${name}: mode must be read_only, manual or auto.`));
    if ("auto_update" in d && typeof d.auto_update !== "boolean")
      throw Error(t(`${name}: pole auto_update musi mieć wartość true lub false.`, `${name}: auto_update must be true or false.`));
    if ("security_checks" in d && typeof d.security_checks !== "boolean")
      throw Error(t(`${name}: pole security_checks musi mieć wartość true lub false.`, `${name}: security_checks must be true or false.`));
    for (const group of d.groups)
      if (!Object.hasOwn(data.groups, group))
        throw Error(t(`${name}: nieznana grupa “${group}”.`, `${name}: unknown group “${group}”.`));
    for (const key of ["include", "exclude"])
      if (key in d && !packages(d[key]))
        throw Error(t(`${name}: ${key} musi być listą nazw pakietów.`, `${name}: ${key} must be a list of package names.`));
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
        t(
          `${name}: w polu files przypisz identyfikatorom (litery, cyfry, _ lub -) tekst do 64 KiB bez znaków NUL.`,
          `${name}: in files, map IDs (letters, digits, _ or -) to text up to 64 KiB without NUL characters.`,
        ),
      );
  }
  return data as Profiles;
}
function normalizeNative(name: string, platform?: Platform | null) {
  return isApt(platform) && aptName(name) ? name.replace(/:amd64$/, "") : name;
}
export function resolvePackage(profiles: Profiles, pkg: string, platform?: Platform | null) {
  if (platform === "windows") {
    const name = profiles.mappings?.[pkg]?.windows ?? pkg;
    return windowsName(name) ? name : null;
  }
  if (windowsName(pkg)) return null;
  if (pkg.startsWith("flatpak:")) return pkg;
  const target = platform ?? "arch";
  const alias = normalizeNative(pkg, target);
  const name = normalizeNative(profiles.mappings?.[alias]?.[target] ?? alias, target);
  return (target === "arch" ? archName(name) : aptName(name)) ? name : null;
}
/** Set a package's name on one platform. An empty or unchanged name restores the default. */
export function setMapping(mappings: Profiles["mappings"], pkg: string, platform: Platform, target: string) {
  const { [pkg]: previous, ...rest } = mappings ?? {};
  const targets: Partial<Record<Platform, string>> = { ...previous };
  delete targets[platform];
  if (target && target !== pkg) targets[platform] = target;
  return Object.keys(targets).length ? { ...rest, [pkg]: targets } : rest;
}
/** Missing packages that the Windows device refuses to install. */
export function blockedInstalls(d: Device) {
  return d.installs?.blocked.filter(pkg => d.missing.includes(pkg)) ?? [];
}
type Sources = Map<string, { name: string; groups: Set<string> }>;
function sourceFor(sources: Sources, name: string) {
  const key = packageKey(name);
  if (!sources.has(key)) sources.set(key, { name, groups: new Set() });
  return sources.get(key)!;
}
function desired(profiles: Profiles, name: string, platform?: Platform | null) {
  const profile = profiles.devices[name];
  const excluded = new Set(profile.exclude?.map((pkg) => packageKey(normalizeNative(pkg, platform))));
  const sources: Sources = new Map();
  function add(raw: string, group?: string) {
    if (excluded.has(normalizeNative(raw, platform))) return;
    const pkg = resolvePackage(profiles, raw, platform);
    if (!pkg || excluded.has(packageKey(pkg))) return;
    const source = sourceFor(sources, pkg);
    if (group) source.groups.add(group);
  }
  for (const group of profile.groups)
    for (const pkg of profiles.groups[group]) add(pkg, group);
  for (const pkg of profile.include ?? []) add(pkg);
  return sources;
}
export function managed(profiles: Profiles, name: string, platform?: Platform | null) {
  return new Set([...desired(profiles, name, platform).values()].map(source => source.name));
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
  const sources: Sources = new Map();
  const reports = devices.map((device) => {
    const wanted = desired(profiles, device.name, device.platform);
    for (const { name, groups } of wanted.values()) {
      const source = sourceFor(sources, name);
      for (const group of groups) source.groups.add(group);
    }
    return {
      wanted,
      missing: new Set(device.missing.map(packageKey)),
      fresh: current(device, revision),
    };
  });
  return [...sources]
    .map(([key, { name, groups }]) => ({
      name,
      groups: [...groups],
      states: reports.map(({ wanted, missing, fresh }): PackageState => {
        if (!wanted.has(key)) return "outside";
        if (!fresh) return "unknown";
        return missing.has(key) ? "missing" : "present";
      }),
    }))
    .sort(
      (a, b) =>
        Number(b.states.includes("missing")) -
          Number(a.states.includes("missing")) || a.name.localeCompare(b.name),
    );
}
const updateLabels = {
  get updated() { return t("zaktualizowano", "updated"); },
  get failed() { return t("aktualizacja nie powiodła się", "update failed"); },
  get blocked() { return t("niezgodny protokół — stosowanie zmian zablokowane", "incompatible protocol — changes blocked"); },
  get waiting() { return t("oczekuje na aktualizację", "waiting for update"); },
  get current() { return t("agent aktualny", "agent is up to date"); },
};

export function agentReport({ agent_version, update_status, platform }: Pick<Device, "agent_version" | "update_status" | "platform">) {
  const version = agent_version?.replace(/^v/, "");
  const label = `Agent ${version ? `v${version}` : t("(brak wersji)", "(no version)")}`;
  const match = version?.match(/^0\.(\d+)\.(\d+)(-.*)?(?:\+.*)?$/);
  const [, minor, patch, prerelease] = match ?? [];
  const legacy = match && (Number(minor) < 7 ||
    (minor === "7" && (patch === "0" || (patch === "1" && prerelease))));
  if (!update_status && !updatesItself(platform, version))
    return `${label}: ${t(
      "ta wersja nie aktualizuje się sama. Uruchom raz polecenie instalacji z okna parowania.",
      "this version cannot update itself. Run the install command from the pairing dialog once.",
    )}`;
  const result = update_status && Object.hasOwn(updateLabels, update_status)
    ? updateLabels[update_status]
    : legacy
      ? t(
        "ta wersja nie obsługuje automatycznych aktualizacji. Zaktualizuj agenta ręcznie do wersji co najmniej 0.7.1.",
        "this version does not support automatic updates. Manually update the agent to version 0.7.1 or later.",
      )
      : t("brak wyniku aktualizacji", "no update result");
  return `${label}: ${result}`;
}

/** Whether the agent is older than the server. Unknown versions are not reported as old. */
export function outdatedAgent(version: string | null | undefined, server: string) {
  const parse = (v: string) => /^v?(\d+)\.(\d+)\.(\d+)/.exec(v)?.slice(1).map(Number);
  const agent = parse(version ?? "");
  const target = parse(server);
  if (!agent || !target) return false;
  const i = agent.findIndex((n, k) => n !== target[k]);
  return i >= 0 && agent[i] < target[i];
}

/** How an outdated agent gets updated, or null when it is current. */
export function outdatedAgentNote(d: Pick<Device, "agent_version" | "platform">, autoUpdate: boolean | undefined, server: string) {
  if (!outdatedAgent(d.agent_version, server)) return null;
  const note = t(`Agent jest starszy niż serwer (v${server}).`, `The agent is older than the server (v${server}).`);
  // agentReport already explains the one-time reinstall of these agents.
  if (!updatesItself(d.platform, d.agent_version)) return note;
  return `${note} ${autoUpdate
    ? t("Automatyczna aktualizacja agenta jest włączona.", "Automatic agent updates are on.")
    : t("Automatyczna aktualizacja agenta jest wyłączona. Włącz ją w ustawieniach urządzenia.",
      "Automatic agent updates are off. Turn them on in the device settings.")}`;
}

export const flatpakStatus = {
  get blocked() { return t(
    "Flatpak: automatyczna instalacja wyłączona dla grupy server, wykluczenia flatpak lub starszego serwera.",
    "Flatpak: automatic installation is disabled for the server group, a flatpak exclusion or an older server.",
  ); },
  get not_verified() { return t(
    "Flatpak: brakujące aplikacje nie są dostępne w stabilnym katalogu Flathub Verified dla tej architektury. Wymagają ręcznego zatwierdzenia.",
    "Flatpak: the missing apps are not available in the stable Flathub Verified catalog for this architecture. They require manual approval.",
  ); },
  get failed() { return t(
    "Flatpak: instalacja nie powiodła się. Sprawdź dziennik usługi packmesh-agent na urządzeniu.",
    "Flatpak: installation failed. Check the packmesh-agent service log on the device.",
  ); },
};
export function isApt(platform?: Platform | null) {
  return platform === "debian" || platform === "ubuntu";
}
export function upgradeLabel(platform?: Platform | null) {
  if (platform === "windows") return "Windows";
  return isApt(platform) ? `${platform === "debian" ? "Debian" : "Ubuntu"} · APT` : "Arch Linux · pacman -Syu";
}
/** Windows and APT agents gained updates later than Arch. Older ones need one manual install. */
export function updatesItself(platform?: Platform | null, version?: string | null) {
  if (platform === "windows") return atLeast(version, 0, 13, 1);
  return !isApt(platform) || atLeast(version, 0, 16, 0);
}
export function windowsScope() {
  return t(
    "Windows: tryb automatyczny dotyczy tylko pakietów WinGet i Chocolatey. Komputer musi na nie zezwolić w aplikacji PackMesh lub lokalnej polityce. Wpisy rejestru służą wyłącznie do odczytu.",
    "Windows: automatic mode applies only to WinGet and Chocolatey packages. The computer must allow them in the PackMesh app or its local policy. Registry entries are read only.",
  );
}
export function aptScope() {
  return t(
    "Agent może instalować brakujące pakiety z repozytoriów APT skonfigurowanych na urządzeniu oraz stabilne aplikacje Flathub Verified dla użytkownika. Grupa server lub wykluczenie flatpak blokuje automatyzację Flatpak. Pliki wymagają ręcznego zatwierdzenia. Pełne aktualizacje systemu planuje się oddzielnie.",
    "The agent can install missing packages from APT repositories configured on the device and stable Flathub Verified apps for the user. The server group or a flatpak exclusion blocks Flatpak automation. Files require manual approval. Full system upgrades are scheduled separately.",
  );
}
export function autoScope() {
  return t(
    "Agent może instalować brakujące pakiety z core i extra Arch Linux (instalator PackMesh i grupa wheel) oraz stabilne aplikacje Flathub Verified dla bieżącego użytkownika. Jeśli trzeba, zainstaluje też Flatpak. Grupa server lub wykluczenie flatpak blokuje tę automatyzację. AUR i pliki wymagają ręcznego zatwierdzenia. Pełne aktualizacje systemu wymagają osobnego harmonogramu i lokalnego okna serwisowego.",
    "The agent can install missing packages from the Arch Linux core and extra repositories (PackMesh installer and wheel group) and stable Flathub Verified apps for the current user. It also installs Flatpak if needed. The server group or a flatpak exclusion blocks this automation. AUR packages and files require manual approval. Full system upgrades require a separate schedule and a local maintenance window.",
  );
}
export function legacyWarning() {
  return t(
    "Starsze agenty mogą nie obsługiwać trybów. Zaktualizuj je i sprawdź zgłoszony tryb.",
    "Older agents may not support modes. Update them and check the reported mode.",
  );
}

export function updateGuide() {
  return t(
    "Serwer wybiera jedno urządzenie testowe (canary), osobno dla Arch, Debiana z Ubuntu i Windows. Reszta floty z włączoną opcją czeka na udaną synchronizację nowej wersji. Błąd urządzenia testowego wstrzymuje tę wersję.",
    "The server selects one test device (canary), separately for Arch, Debian with Ubuntu, and Windows. Other devices with this option enabled wait for the canary to sync successfully on the new version. A canary failure pauses rollout of that version.",
  );
}

export function autoWarning({ devices }: Profiles, reports: Pick<Device, "name" | "platform" | "agent_version" | "last_seen">[] = []) {
  const platforms = new Map(reports.map(d => [d.name, d.platform]));
  const arch = (name: string) => (platforms.get(name) ?? "arch") === "arch";
  const names = Object.keys(devices).filter((name) => devices[name].mode === "auto");
  const updates = Object.keys(devices).filter((name) => devices[name].auto_update);
  // An agent that sent a report without its version predates operating modes.
  const legacy = new Set(reports.filter(d => d.last_seen != null && !d.agent_version).map(d => d.name));
  const warnings = [];
  for (const [group, scope] of [
    [names.filter(arch), autoScope()],
    [names.filter(n => isApt(platforms.get(n))), aptScope()],
    [names.filter(n => platforms.get(n) === "windows"), windowsScope()],
  ] as const) {
    if (group.length) warnings.push(`${t("Tryb automatyczny", "Automatic mode")}: ${group.join(", ")}\n\n${scope}${group.some(n => legacy.has(n)) ? `\n${legacyWarning()}` : ""}`);
  }
  if (updates.length)
    warnings.push(`${t("Automatyczne aktualizacje agenta", "Automatic agent updates")}: ${updates.join(", ")}\n${updateGuide()}`);
  return warnings.length ? `${warnings.join("\n\n")}\n\n${t("Opublikować profile?", "Publish profiles?")}` : null;
}

export function formPackages(data: FormData, key: string) {
  return [...new Set(String(data.get(key) ?? "").split(/[\s,]+/).filter(Boolean))];
}

function withWindow(profiles: Profiles, group: string, window?: GroupWindow): Profiles {
  const { maintenance, ...rest } = profiles;
  const { [group]: _, ...windows } = maintenance ?? {};
  if (window) windows[group] = window;
  // Omit an empty field: servers without group windows reject it.
  return Object.keys(windows).length ? { ...rest, maintenance: windows } : rest;
}

function withChecks(profiles: Profiles, group: string, on: boolean): Profiles {
  const { security_checks, ...rest } = profiles;
  const groups = (security_checks ?? []).filter(id => id !== group);
  if (on) groups.push(group);
  // Omit an empty field: servers before 0.13.1 reject it.
  return groups.length ? { ...rest, security_checks: groups } : rest;
}

/** Whether the published profile turns on checks. The device may still opt out locally. */
export function checksEnabled(profiles: Profiles, name: string) {
  const device = profiles.devices[name];
  return device.security_checks ?? device.groups.some(group => !!profiles.security_checks?.includes(group));
}

/** Older agents ignore the dashboard setting. */
export function followsChecks(version?: string | null) {
  return atLeast(version, 0, 13, 1);
}

function atLeast(version: string | null | undefined, ...wanted: number[]) {
  const actual = (version ?? "").replace(/^v/, "").split(/[.+-]/).map(Number);
  const i = wanted.findIndex((n, k) => actual[k] !== n);
  return i < 0 || actual[i] > wanted[i];
}

export function setGroup(profiles: Profiles, id: string, data: FormData): Profiles {
  const text = (key: string) => String(data.get(key) ?? "");
  const days = data.getAll("days").map(String);
  // Includes a name typed but not yet added to the table.
  const packages = [...new Set([...formPackages(data, "packages"), ...formPackages(data, "new_packages")])];
  const { mappings: saved, ...rest } = profiles;
  const mappings: Profiles["mappings"] = data.has("mappings") ? JSON.parse(text("mappings")) : saved;
  return withWindow(
    withChecks({
      ...rest,
      ...(mappings && Object.keys(mappings).length ? { mappings } : {}),
      groups: { ...profiles.groups, [id]: packages },
    }, id, data.has("security_checks")), id,
    days.length ? { timezone: text("timezone"), days, start: text("start"), end: text("end") } : undefined,
  );
}

export function removeGroup(profiles: Profiles, id: string): Profiles {
  const next = withChecks(withWindow(structuredClone(profiles), id), id, false);
  delete next.groups[id];
  for (const d of Object.values(next.devices)) d.groups = d.groups.filter((g) => g !== id);
  return next;
}

export function initialAutoUpdate(device?: Profile) {
  return device === undefined || device.auto_update === true;
}

export function deviceFromForm(data: FormData, device?: Profile): Profile {
  const { security_checks: saved, ...rest }: Partial<Profile> = device ?? {};
  // Windows forms have no such field, so an existing value is kept.
  const choice = data.get("security_checks");
  const checks = choice === null ? saved : choice === "" ? undefined : choice === "on";
  return {
    ...rest,
    ...(checks === undefined ? {} : { security_checks: checks }),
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

export function applyCommand(origin: string, name: string, windows = false) {
  if (!/^[A-Za-z0-9_-]+$/.test(name)) return null;
  if (windows) return `& 'C:\\Program Files\\PackMesh\\packmesh-agent.exe' sync '${origin.replaceAll("'", "''")}' '${name}' --apply`;
  return `packmesh-agent sync ${origin} ${name} --apply`;
}

export function bulkEdit(profiles: Profiles, names: string[], mode: Mode | "", group: string, remove: boolean) {
  if (!names.length || (!mode && !group)) throw Error(t("Wybierz urządzenia i zmianę.", "Select devices and a change."));
  if (group && !Object.hasOwn(profiles.groups, group)) throw Error(t("Nieznana grupa.", "Unknown group."));
  const draft = structuredClone(profiles);
  for (const name of names) {
    if (!Object.hasOwn(draft.devices, name)) throw Error(t("Nieznane urządzenie.", "Unknown device."));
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