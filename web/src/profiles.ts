import { t } from "./i18n.ts";

export const modeLabels = {
  get read_only() { return t("profiles.readOnly"); },
  get manual() { return t("profiles.manual"); },
  get auto() { return t("profiles.automatic"); },
};
export type Mode = keyof typeof modeLabels;
export type Profile = {
  mode?: Mode;
  /** Ignored: agents always update. Older saved profiles may contain it. */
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
  get mon() { return t("profiles.mon"); },
  get tue() { return t("profiles.tue"); },
  get wed() { return t("profiles.wed"); },
  get thu() { return t("profiles.thu"); },
  get fri() { return t("profiles.fri"); },
  get sat() { return t("profiles.sat"); },
  get sun() { return t("profiles.sun"); },
};
export type GroupWindow = { timezone: string; days: string[]; start: string; end: string };
/** Files of ~/.config/APP by relative path, for its groups and devices. */
export type AppConfig = { files: Record<string, string>; groups?: string[]; devices?: string[]; source?: string };
export type ConfigAction = "fetch" | "replace";
export type Profiles = {
  configs?: Record<string, AppConfig>;
  maintenance?: Record<string, GroupWindow>;
  // Groups that turn on update and vulnerability checks.
  security_checks?: string[];
  mappings?: Record<string, Partial<Record<Platform, string>>>;
  groups: Record<string, string[]>;
  devices: Record<string, Profile>;
};
export const connectionLabels = {
  get never() { return t("profiles.noReport"); },
  get online() { return t("profiles.online"); },
  get offline() { return t("profiles.offline"); },
};
export const results = {
  get queued() { return t("profiles.waitingForAgent"); },
  get running() { return t("common.inProgress"); },
  get ok() { return t("common.completed"); },
  get expired() { return t("profiles.expiredBeforePickup"); },
  get timeout() { return t("profiles.executionTimedOut"); },
  get access_changed() { return t("profiles.accessChanged"); },
  get apply_failed() { return t("profiles.failedToApplyChanges"); },
  get plan_failed() { return t("profiles.failedToFetchOrValidate"); },
  get inventory_failed() { return t("profiles.failedToReadPackages"); },
  get files_failed() { return t("profiles.fileError"); },
  get report_failed() { return t("profiles.failedToSendReport"); },
  // Canary states, recorded by servers before 0.21.1. They always have a finish time.
  get selected() { return t("profiles.selectedWaitingForAgent"); },
  get offered() { return t("profiles.awaitingConfirmation"); },
  get confirmed() { return t("profiles.confirmed"); },
  get failed() { return t("profiles.failed"); },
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
  removal?: { name: string } | null;
  // Packages to uninstall after this one. Absent before server 0.22.0.
  removal_next?: { name: string }[] | null;
  // Names that failed earlier in the same request.
  removal_failed?: string[] | null;
};
/** The last uninstall, while it is current or for a day if something was left installed. */
export function shownUninstall({ operation, uninstall }: Pick<Device, "operation" | "uninstall">, now = Date.now()) {
  const op = operation?.action === "remove" ? operation : uninstall;
  if (!op || op === operation || !op.finished_at) return op ?? undefined;
  const incomplete = op.result !== "ok" || !!op.removal_failed?.length || !!op.removal_next?.length;
  return incomplete && now - Date.parse(op.finished_at) < 86400_000 ? op : undefined;
}
export type Device = {
  platform?: Platform | null;
  connection: keyof typeof connectionLabels;
  operation: Operation | null;
  /** The latest uninstall. Absent before server 0.22.0. */
  uninstall?: Operation | null;
  name: string;
  paired: boolean;
  removal_supported?: boolean;
  // Windows only: local permission to install packages.
  installs?: { panel_winget: boolean; blocked: string[] } | null;
  /** State of each assigned config. Absent before agent 0.26.0. */
  configs?: Record<string, "ok" | "pending" | "conflict" | "failed"> | null;
  /** Configs fetched from this device, waiting for review. */
  drafts?: string[];
  config_requests?: Record<string, { action: ConfigAction; error?: string }>;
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
  /** Problems from the last attempt to sync. Absent before server 0.18.0. */
  problems?: number;
  unmanaged?: number | null;
  // Absent without group windows; null when the groups share no window.
  next_window?: [starts: number, ends: number] | null;
  revision: number | null;
};
export type Fleet = {
  // Matches the id of the change notification this state already includes.
  change?: number;
  server_version: string;
  /** The server has an ntfy topic. Absent before server 0.19.0. */
  notifications?: boolean;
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
        t("profiles.invalidPackageUseGitAur", { value }),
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
    Object.keys(data).some((k) => !["groups", "devices", "mappings", "maintenance", "security_checks", "configs"].includes(k))
  )
    throw Error(t("profiles.expectedAnObjectWithGroups"));
  if ("mappings" in data) {
    if (!record(data.mappings)) throw Error(t("profiles.theMappingsFieldMustBe"));
    for (const [key, targets] of Object.entries(data.mappings)) {
      if (!nativeName.test(key) || !record(targets) || !Object.keys(targets).length)
        throw Error(t("profiles.mappingsProvideASimplePackage", { key }));
      for (const [platform, target] of Object.entries(targets)) {
        if (typeof target !== "string" || !(platform === "arch" ? archName(target)
          : platform === "windows" ? windowsName(target)
          : (platform === "debian" || platform === "ubuntu") && aptName(target)))
          throw Error(t("profiles.mappingsInvalidPlatformOrPackage", { key, platform }));
      }
    }
  }
  for (const [name, list] of Object.entries(data.groups))
    if (!name.trim() || !packages(list))
      throw Error(t("profiles.groupRequiresANameAnd", { name }));
  if ("maintenance" in data) {
    if (!record(data.maintenance)) throw Error(t("profiles.theMaintenanceFieldMustBe"));
    for (const [group, w] of Object.entries(data.maintenance))
      if (!Object.hasOwn(data.groups, group) || !groupWindow(w))
        throw Error(t("profiles.maintenanceProvideAnExistingGroup", { group }));
  }
  if ("security_checks" in data) {
    const { groups } = data;
    if (!strings(data.security_checks) || data.security_checks.some(group => !Object.hasOwn(groups, group)))
      throw Error(t("profiles.theSecurityChecksFieldMust"));
  }
  for (const [name, d] of Object.entries(data.devices)) {
    if (!/^[A-Za-z0-9_-]+$/.test(name) || !record(d) || !strings(d.groups))
      throw Error(
        t("profiles.invalidDeviceCheckTheId", { name }),
      );
    for (const key of Object.keys(d))
      if (!["groups", "include", "exclude", "files", "mode", "auto_update", "security_checks", "local_files"].includes(key))
        throw Error(t("profiles.unknownField", { name, key }));
    if ("local_files" in d && (!strings(d.local_files) || d.local_files.some(
      (id) => !/^[A-Za-z0-9_-]+$/.test(id) || (record(d.files) && Object.hasOwn(d.files, id)),
    ))) throw Error(t("profiles.localFilesRequiresIdsWithout", { name }));
    if ("mode" in d && (typeof d.mode !== "string" || !Object.hasOwn(modeLabels, d.mode)))
      throw Error(t("profiles.modeMustBeReadOnly", { name }));
    if ("auto_update" in d && typeof d.auto_update !== "boolean")
      throw Error(t("profiles.autoUpdateMustBeTrue", { name }));
    if ("security_checks" in d && typeof d.security_checks !== "boolean")
      throw Error(t("profiles.securityChecksMustBeTrue", { name }));
    for (const group of d.groups)
      if (!Object.hasOwn(data.groups, group))
        throw Error(t("profiles.unknownDeviceGroup", { name, group }));
    for (const key of ["include", "exclude"])
      if (key in d && !packages(d[key]))
        throw Error(t("profiles.mustBeAListOf", { name, key }));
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
        t("profiles.inFilesMapIdsLetters", { name }),
      );
  }
  if ("configs" in data) {
    if (!record(data.configs)) throw Error(t("profiles.configsMustBeAnObject"));
    for (const [app, config] of Object.entries(data.configs))
      if (!validConfig(app, config, data.groups, data.devices)) throw Error(t("profiles.invalidConfig", { app }));
  }
  return data as Profiles;
}
/** The same rules as check_config in src/lib.rs. */
function validConfig(app: string, config: unknown, groups: object, devices: object) {
  if (!/^[A-Za-z0-9_-]+$/.test(app) || app === "packmesh" || !record(config) || !record(config.files)) return false;
  const size = (text: string) => new TextEncoder().encode(text).length;
  const files = Object.entries(config.files);
  const targets = (value: unknown, known: object) =>
    value === undefined || (strings(value) && value.every(id => Object.hasOwn(known, id)));
  return Object.keys(config).every(key => ["files", "groups", "devices", "source"].includes(key)) &&
    (config.source === undefined || (typeof config.source === "string" && Object.hasOwn(devices, config.source))) &&
    targets(config.groups, groups) && targets(config.devices, devices) &&
    files.length > 0 && files.length <= 64 &&
    files.every(([path, text]) => typeof text === "string" && !text.includes("\0") && size(text) <= 65536 &&
      size(path) <= 200 && !/[\\\p{Cc}]/u.test(path) && !path.split("/").some(p => ["", ".", ".."].includes(p)) &&
      path.split("/").at(-1) !== "local.conf" &&
      // A file cannot also be a directory.
      !files.some(([other]) => path.startsWith(`${other}/`))) &&
    files.reduce((sum, [, text]) => sum + size(text as string), 0) <= 512 * 1024;
}
export function setConfig(profiles: Profiles, app: string, config?: AppConfig): Profiles {
  const { configs, ...rest } = profiles;
  const { [app]: _, ...others } = configs ?? {};
  if (config) others[app] = config;
  // Omit an empty field: servers before 0.26.0 reject it.
  return Object.keys(others).length ? { ...rest, configs: others } : rest;
}
/** Configs must not name a deleted group or device. */
function dropTarget(profiles: Profiles, kind: "groups" | "devices", id: string) {
  for (const config of Object.values(profiles.configs ?? {})) {
    if (config[kind]) config[kind] = config[kind].filter(name => name !== id);
    if (kind === "devices" && config.source === id) delete config.source;
  }
}
export function removeDevice(profiles: Profiles, id: string): Profiles {
  const next = structuredClone(profiles);
  delete next.devices[id];
  dropTarget(next, "devices", id);
  return next;
}
export function assignedConfigs(profiles: Profiles, name: string) {
  const groups = profiles.devices[name]?.groups ?? [];
  return Object.entries(profiles.configs ?? {}).filter(([, config]) =>
    config.devices?.includes(name) || config.groups?.some(group => groups.includes(group)));
}
export function syncsConfigs(d: Pick<Device, "platform" | "agent_version">) {
  return d.platform !== "windows" && atLeast(d.agent_version, 0, 26, 0);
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
  get updated() { return t("profiles.updated"); },
  get failed() { return t("profiles.updateFailed"); },
  get blocked() { return t("profiles.incompatibleProtocolChangesBlocked"); },
  get waiting() { return t("profiles.waitingForUpdate"); },
  get current() { return t("profiles.agentIsUpToDate"); },
};

export function agentReport({ agent_version, update_status, platform }: Pick<Device, "agent_version" | "update_status" | "platform">) {
  const version = agent_version?.replace(/^v/, "");
  const label = `Agent ${version ? `v${version}` : t("profiles.noVersion")}`;
  const match = version?.match(/^0\.(\d+)\.(\d+)(-.*)?(?:\+.*)?$/);
  const [, minor, patch, prerelease] = match ?? [];
  const legacy = match && (Number(minor) < 7 ||
    (minor === "7" && (patch === "0" || (patch === "1" && prerelease))));
  if (!update_status && !updatesItself(platform, version))
    return `${label}: ${t("profiles.thisVersionCannotUpdateItself")}`;
  const result = update_status && Object.hasOwn(updateLabels, update_status)
    ? updateLabels[update_status]
    : legacy
      ? t("profiles.thisVersionDoesNotSupport")
      : t("profiles.noUpdateResult");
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
export function outdatedAgentNote(d: Pick<Device, "agent_version" | "platform">, server: string) {
  if (!outdatedAgent(d.agent_version, server)) return null;
  const note = t("profiles.theAgentIsOlderThan", { version: server });
  // agentReport already explains the one-time reinstall of these agents.
  if (!updatesItself(d.platform, d.agent_version)) return note;
  return `${note} ${t("profiles.itWillUpdateAutomatically")}`;
}

export const flatpakStatus = {
  get blocked() { return t("profiles.flatpakAutomaticInstallationIsDisabled"); },
  get not_verified() { return t("profiles.flatpakTheMissingAppsAre"); },
  get failed() { return t("profiles.flatpakInstallationFailedSeeThe"); },
};
export function isApt(platform?: Platform | null) {
  return platform === "debian" || platform === "ubuntu";
}
export function upgradeLabel(platform?: Platform | null) {
  if (platform === "windows") return "Windows · WinGet, Chocolatey";
  return isApt(platform) ? `${platform === "debian" ? "Debian" : "Ubuntu"} · APT` : "Arch Linux · pacman -Syu";
}
/** Windows and APT agents gained updates later than Arch. Older ones need one manual install. */
export function updatesItself(platform?: Platform | null, version?: string | null) {
  if (platform === "windows") return atLeast(version, 0, 13, 1);
  return !isApt(platform) || atLeast(version, 0, 16, 0);
}
/** Scheduled package upgrades. Other platforms report their own permission instead. */
export const upgradesWindows = (version?: string | null) => atLeast(version, 0, 20, 0);
/** Uninstalls Windows packages without a local list, and APT packages marked as dependencies. */
export const removesAll = (version?: string | null) => atLeast(version, 0, 21, 0);
export function windowsScope() {
  return t("profiles.windowsAutomaticModeAppliesOnly");
}
export function aptScope() {
  return t("profiles.theAgentCanInstallMissing");
}
export function autoScope() {
  return t("profiles.theAgentCanInstallMissingFlatpak");
}
export function legacyWarning() {
  return t("profiles.olderAgentsMayNotSupport");
}

export function updateGuide() {
  return t("profiles.eachDeviceUpdatesItsAgent");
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
  dropTarget(next, "groups", id);
  for (const d of Object.values(next.devices)) d.groups = d.groups.filter((g) => g !== id);
  return next;
}

export function deviceFromForm(data: FormData, device?: Profile): Profile {
  const { security_checks: saved, auto_update: _, ...rest }: Partial<Profile> = device ?? {};
  // Windows forms have no such field, so an existing value is kept.
  const choice = data.get("security_checks");
  const checks = choice === null ? saved : choice === "" ? undefined : choice === "on";
  return {
    ...rest,
    ...(checks === undefined ? {} : { security_checks: checks }),
    mode: data.get("mode") as Mode,
    groups: data.getAll("groups").map(String),
    include: formPackages(data, "include"),
    exclude: formPackages(data, "exclude"),
  };
}

export function availableTemplates(groups: Profiles["groups"]) {
  const templates: Profiles["groups"] = {
    base: ["git", "curl", "vim", "less", "man-db", "bash-completion", "ripgrep", "unzip", "wget"],
    server: ["openssh", "rsync", "tmux", "htop", "btop", "ncdu", "smartmontools"],
    desktop: ["firefox", "thunar", "alacritty", "noto-fonts", "noto-fonts-cjk", "noto-fonts-emoji", "pavucontrol"],
    development: ["base-devel", "cmake", "python", "nodejs", "npm", "meld"],
    devops: [
      "ansible", "podman", "kubectl", "jq", "yq", "docker", "docker-compose",
      "helm", "k9s", "kubectx", "argocd", "talosctl", "terraform", "sops", "age",
    ],
    networking: ["iproute2", "bind", "traceroute", "mtr", "ethtool", "inetutils", "iperf3"],
    media: ["mpv", "ffmpeg", "imagemagick", "audacity", "vlc", "yt-dlp", "handbrake", "easyeffects"],
    gaming: ["lutris", "gamemode", "mangohud", "gamescope", "goverlay"],
    productivity: ["obsidian", "nextcloud-client", "element-desktop", "kdeconnect"],
    remote: ["remmina", "freerdp", "tigervnc"],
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
  if (!names.length || (!mode && !group)) throw Error(t("profiles.selectDevicesAndAChange"));
  if (group && !Object.hasOwn(profiles.groups, group)) throw Error(t("profiles.unknownGroup"));
  const draft = structuredClone(profiles);
  for (const name of names) {
    if (!Object.hasOwn(draft.devices, name)) throw Error(t("profiles.unknownDevice"));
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