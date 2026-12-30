import { t, locale } from "./i18n.ts";
import { useEffect, useMemo, useState } from "react";
import { agentStatus, missingTools } from "./agent-status";
import type { Report } from "./inventory";
import {
  ArrowRight,
  Monitor,
  Laptop,
  MonitorSmartphone,
  ChevronRight,
  CircleCheck,
  CircleAlert,
  CircleHelp,
  TriangleAlert,
  Minus,
  Check,
  Package,
  Search,
} from "lucide-react";
import {
  agentReport,
  connectionLabels,
  compare,
  current,
  managed, packageKey,
  isApt,
  upgradeLabel,
  modeLabels,
  flatpakStatus,
  blockedInstalls,
  legacyWarning,
  outdatedAgent,
  outdatedAgentNote,
  type Device,
  type Fleet,
  type Mode,
  type PackageState,
} from "./profiles";

/** Whether the package state describes the device now, not when it was last online. */
function fresh(d: Device, revision: number) {
  return current(d, revision) && d.connection !== "offline";
}
export function status(d: Device, rev: number) {
  if (!d.paired) return t("devices.unpaired");
  if (d.revision === null) return t("devices.noReport");
  if (d.connection === "offline") return t("devices.noCurrentData");
  if (!current(d, rev)) return t("devices.outdatedReport");
  return d.missing.length ? t("devices.missingPackages") : t("devices.noMissingPackages");
}
const short = (seconds: number) =>
  new Date(seconds * 1000).toLocaleString(locale(), { dateStyle: "short", timeStyle: "short" });
export function seen(d: Device) {
  return d.last_seen === null ? t("devices.never") : short(d.last_seen);
}
function relative(d: Device) {
  return d.last_seen === null ? t("common.noContact") : ago(d.last_seen);
}
export function ago(seconds: number) {
  const minutes = Math.floor((Date.now() / 1000 - seconds) / 60);
  if (minutes < 0 || minutes >= 1440) return short(seconds);
  if (!minutes) return t("devices.justNow");
  return minutes < 60
    ? t("devices.minAgo", { count: minutes })
    : t("devices.hrAgo", { count: Math.floor(minutes / 60) });
}
export function DeviceIcon({ device }: { device: Device }) {
  const Icon =
    device.system?.kind === "laptop"
      ? Laptop
      : device.system?.kind === "desktop"
        ? Monitor
        : MonitorSmartphone;
  return <Icon />;
}
export function tone(d: Device, revision: number) {
  return !fresh(d, revision) ? "muted" : d.missing.length ? "amber" : "mint";
}
function source(d: Device) {
  return d.projected ? t("devices.basedOnTheLastInventory") : t("devices.report");
}
function Groups({ groups }: { groups: string[] }) {
  return (
    <span className="tags" aria-label={t("common.assignedGroups")}>
      {groups.length ? (
        groups.map((g) => <span key={g}>{g}</span>)
      ) : (
        <small>{t("devices.noGroups")}</small>
      )}
    </span>
  );
}
type InventoryLoader = (name: string) => Promise<Report>;

function ToolCheck({ device, mode, load, settings }: {
  device: Device; mode: Mode; load: InventoryLoader; settings?: () => void;
}) {
  const [report, setReport] = useState<Report | null>();
  useEffect(() => {
    let active = true;
    load(device.name).then(data => { if (active) setReport(data); }, () => { if (active) setReport(null); });
    return () => { active = false; };
  }, [device.name, load]);
  if (report === undefined) return <div>{t("devices.checkingInventory")}</div>;
  const missing = report && missingTools(device, report);
  if (!missing) return <div>{t("devices.couldNotVerifyPackagesIn")}</div>;
  if (!missing.length) return null;
  const names = missing.join(" ");
  return (
    <div>
      {t("devices.checkPackagesMissingFromInventory")}: <code>{missing.join(", ")}</code>.{" "}
      {mode === "auto"
        ? t("devices.addThemToTheProfile")
        : <>
          {t("devices.theDashboardCannotInstallThem", { mode: modeLabels[mode] })}
          <code className="apply-command">{isApt(device.platform) ? `sudo apt install ${names}` : `sudo pacman -S --needed ${names}`}</code>
        </>}
      {settings && <button className="link" onClick={settings}>{t("devices.openSettings")}</button>}
    </div>
  );
}

export function DeviceSummary({
  device: d,
  fleet,
  load,
  settings,
}: {
  device: Device;
  fleet: Fleet;
  load: InventoryLoader;
  settings?: () => void;
}) {
  const profile = fleet.profiles.devices[d.name];
  const empty = !managed(fleet.profiles, d.name, d.platform).size;
  const outdated = outdatedAgentNote(d, fleet.server_version);
  // After a failed sync the mode is missing for a different reason, shown with the sync result.
  const awaitingMode = d.paired && !d.reported_mode && (d.last_seen === null || !!d.agent_version) &&
    (!d.operation?.finished_at || d.operation.result === "ok");
  const system = d.system;
  const agent = agentStatus(d, fleet.revision);
  const blocked = blockedInstalls(d);
  const reboot = system?.installed_kernel && system.kernel !== system.installed_kernel;
  return (
    <div className="device-summary">
      <section className="box pad agent-status">
        <h2>{t("common.agentStatus")} <span className={`pill ${agent.tone}`}>{agent.label}</span></h2>
        {agent.notes.map(note => <p key={note}>{note}</p>)}
        {agent.checkTools && <ToolCheck key={`${d.name}:${d.last_seen}`} device={d} mode={profile.mode ?? "read_only"} load={load} settings={settings} />}
        {awaitingMode
          ? <p>{t("devices.theAgentConfirmsTheMode")}</p>
          : d.paired && !d.reported_mode && d.last_seen !== null && !d.agent_version && <p className="amber">{legacyWarning()}</p>}
        <p className={d.update_status === "blocked" || d.update_status === "failed" ? "amber" : ""}>{agentReport(d)}</p>
        {!!d.problems && fleet.admin && (
          <p className="amber">
            {t("devices.problemsDuringTheLastSync", { count: d.problems })}{" "}
            <a href={`#device/${encodeURIComponent(d.name)}/problems`}>{t("devices.viewDetails")}</a>
          </p>
        )}
        {outdated && <p className="amber">{outdated}</p>}
        <dl>
          <div><dt>{t("devices.lastReport")}</dt><dd>{d.revision === null ? t("devices.noReport") : t("devices.revision", { revision: d.revision })}</dd></div>
          <div><dt>{t("devices.profileMode")}</dt><dd>{modeLabels[profile.mode ?? "read_only"]}</dd></div>
          <div><dt>{t("devices.reportedMode")}</dt><dd>{d.reported_mode ? modeLabels[d.reported_mode] : awaitingMode ? t("devices.awaitingReport") : t("devices.notConfirmed")}</dd></div>
        </dl>
        {d.paired && <a href="#security">{t("devices.viewSecurityReports")} <ArrowRight /></a>}
      </section>
      <section className="box pad">
        <h2>{t("common.packages")} {empty && fresh(d, fleet.revision)
          ? <span className="pill muted">{t("devices.emptyProfile")}</span>
          : <span className={`pill ${tone(d, fleet.revision)}`}>{status(d, fleet.revision)}</span>}</h2>
        {(isApt(d.platform) || d.platform === "windows") && <p>{upgradeLabel(d.platform)}</p>}
        {empty && (
          <p>
            {t("devices.theProfileHasNoPackages")}{" "}
            {settings && <button className="link" onClick={settings}>{t("devices.setUpTheProfile")}</button>}
          </p>
        )}
        {d.projected && (
          <p>
            {t("devices.basedOnTheLastInventoryUnconfirmed", { revision: fleet.revision })}
          </p>
        )}
        {!!d.missing.length && (
          <>
            <p>{!fresh(d, fleet.revision)
              ? t("devices.missingInThePreviousReport")
              : t("devices.missing")}:</p>
            <div className="chips">{d.missing.map(pkg => <code key={pkg} className="amber">{pkg}</code>)}</div>
          </>
        )}
        {!!d.unmanaged && (
          <p>{t("devices.explicitlyInstalledOutsideTheProfile")}: {d.unmanaged}</p>
        )}
        {!!blocked.length && (
          <p className="amber">
            {t("devices.thisComputerWillNotInstall")} <code>{blocked.join(", ")}</code>.{" "}
            {t("devices.fromVersion0170")}
          </p>
        )}
        {d.flatpak_status && <p className="amber">{flatpakStatus[d.flatpak_status]}</p>}
        {!fleet.admin && <Groups groups={profile.groups} />}
      </section>
      {system && (
        <section className="box pad">
          <h2>{t("devices.systemAndPackages")} {reboot && <span className="pill amber">{t("devices.restartRequired")}</span>}</h2>
          <dl>
            <div><dt>System</dt><dd>{system.os}</dd></div>
            <div><dt>Kernel</dt><dd>{system.kernel}</dd></div>
            {reboot && <div><dt>{t("devices.installedKernel")}</dt><dd>{system.installed_kernel}</dd></div>}
            <div><dt>{t("devices.installed")}</dt><dd>{system.packages ?? "—"}</dd></div>
            <div><dt>{t("common.updates")}{isApt(d.platform) && " APT"}</dt><dd>{system.pending_updates
              ? <a href={`#device/${encodeURIComponent(d.name)}/updates`}>{system.pending_updates}</a>
              : system.pending_updates ?? "—"}</dd></div>
            {vendorPatches(d) && (
              <div><dt>{t("devices.securityPatches")}</dt><dd>{system.security?.status === "partial" ? system.security.patches.length : "—"}</dd></div>
            )}
            {d.platform !== "windows" && (
              <div><dt>{t("devices.vulnerablePackages")}</dt><dd>{system.vulnerable_packages ?? "—"}</dd></div>
            )}
          </dl>
        </section>
      )}
    </div>
  );
}
const vendorPatches = (d: Device) => isApt(d.platform) || d.platform === "windows";
/** Known security findings, or null when the device has no scan result. */
function risks(d: Device) {
  if (!d.paired || !d.system) return null;
  if (vendorPatches(d)) return d.system.security?.status === "partial" ? d.system.security.patches.length : null;
  return d.system.vulnerable_packages ?? null;
}
/** Vendors report patches, Arch reports packages. Neither is a number of CVEs. */
function riskLabel(d: Device, count: number) {
  return vendorPatches(d)
    ? t("devices.securityPatchesCount", { count })
    : t("devices.vulnerablePackagesCount", { count });
}
/** What needs action on a device, most serious first, with a link to where it is handled. */
export function issues(d: Device, revision: number) {
  const id = encodeURIComponent(d.name);
  const found: { text: string; tone: string; href: string }[] = [];
  const risk = risks(d);
  if (risk) found.push({ text: riskLabel(d, risk), tone: "danger", href: `#security/${id}` });
  const agent = agentStatus(d, revision);
  const href = `#device/${id}`;
  if (agent.tone !== "mint") {
    const offline = d.paired && d.connection === "offline";
    found.push({ text: offline ? `${agent.label} · ${relative(d)}` : agent.label, tone: agent.tone,
      href: !offline && d.system?.security?.status === "disabled" ? `${href}/settings` : href });
  }
  if (d.problems)
    found.push({ text: t("devices.agentProblems", { count: d.problems }), tone: "amber", href: `${href}/problems` });
  if (fresh(d, revision) && d.missing.length)
    found.push({ text: t("devices.missingPackagesCount", { count: d.missing.length }), tone: "amber", href });
  else if (agent.tone === "mint" && tone(d, revision) !== "mint")
    found.push({ text: status(d, revision), tone: "muted", href });
  return found;
}
export function needsAttention(d: Device, revision: number) {
  return issues(d, revision).length > 0;
}
export function Attention({ fleet, showAll }: { fleet: Fleet; showAll: () => void }) {
  const limit = 5;
  const rank = ["danger", "amber", "muted"];
  const list = fleet.devices
    .map(d => ({ name: d.name, found: issues(d, fleet.revision) }))
    .filter(d => d.found.length)
    .sort((a, b) => rank.indexOf(a.found[0].tone) - rank.indexOf(b.found[0].tone));
  if (!list.length) return null;
  return (
    <section className="box attention">
      <div className="boxhead">
        <h2>{t("devices.needsAction")}</h2>
        {list.length > limit && (
          <button className="link" onClick={showAll}>{t("devices.showAll")} ({list.length})</button>
        )}
      </div>
      <ul>
        {list.slice(0, limit).map(({ name, found }) => (
          <li key={name}>
            <strong>{name}</strong>
            <span>
              {found.map(issue => <a key={issue.text} className={`pill ${issue.tone}`} href={issue.href}>{issue.text}</a>)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
export function DeviceMeta({ device: d }: { device: Device }) {
  return (
    <p className="device-meta">
      <span><span className={"dot " + (d.connection === "online" ? "mint" : "muted")} />{connectionLabels[d.connection]}</span>
      <span title={seen(d)}>{relative(d)}</span>
      {d.system?.os && <span><DeviceIcon device={d} /> {d.system.os}</span>}
    </p>
  );
}
export function Card({
  device: d,
  fleet,
  busy,
}: {
  device: Device;
  fleet: Fleet;
  busy: boolean;
}) {
  const { revision, profiles } = fleet;
  const profile = profiles.devices[d.name];
  const wanted = managed(profiles, d.name, d.platform);
  const known = fresh(d, revision);
  const reportedMissing = new Set(d.missing.map(packageKey));
  const missing = [...wanted].filter(name => reportedMissing.has(packageKey(name))).length;
  const color = known && !wanted.size ? "muted" : tone(d, revision);
  const Badge = !known ? CircleHelp : !wanted.size ? Minus : missing ? CircleAlert : CircleCheck;
  const agent = agentStatus(d, revision);
  const risk = risks(d);
  return (
    <a className="card" href={`#device/${encodeURIComponent(d.name)}`} aria-disabled={busy}
      onClick={(e) => { if (busy) e.preventDefault(); }}>
      <span className="device">
        <span className="glyph">
          <DeviceIcon device={d} />
          <span className={"dot " + (d.connection === "online" ? "mint" : "muted")} />
        </span>
        <span>
          <strong>{d.name}</strong>
          <small>
            {d.system?.os || (vendorPatches(d) ? upgradeLabel(d.platform) : "—")}
            {d.agent_version && ` · v${d.agent_version.replace(/^v/, "")}`}
            {outdatedAgent(d.agent_version, fleet.server_version) && (
              <span className="amber"> · {t("devices.outdatedAgent")}</span>
            )}
          </small>
        </span>
      </span>
      <span className="connection" title={seen(d)}>
        <span className={`pill ${agent.tone}`}>{agent.label}</span>
        <small>{connectionLabels[d.connection]} · {relative(d)}</small>
      </span>
      <span className="assignment">
        <span>{modeLabels[profile.mode ?? "read_only"]}</span>
        <Groups groups={profile.groups} />
      </span>
      <span className="compliance">
        <span className={"flex " + color}>
          <Badge />
          {known
            ? missing
              ? t("devices.missingOf", { count: missing, total: wanted.size })
              : wanted.size
                ? t("devices.noMissingPackagesCount", { total: wanted.size })
                : t("devices.emptyProfile")
            : status(d, revision)}
        </span>
        {!wanted.size && <small>{t("devices.assignAGroupOrPackages")}</small>}
        {known && !!wanted.size && (
          <progress className={tone(d, revision)} aria-hidden="true" max={wanted.size} value={wanted.size - missing} />
        )}
        {d.revision !== null && (d.projected || !known) && (
          <small>
            {source(d)} #{d.revision}
          </small>
        )}
        {!!d.unmanaged && <small>{t("devices.outsideProfile")}: {d.unmanaged}</small>}
      </span>
      <span className="upkeep">
        {d.system?.pending_updates == null && risk === null && <small>{t("common.noData")}</small>}
        {d.system?.pending_updates != null && <span>{t("devices.available")}: {d.system.pending_updates}</span>}
        {risk !== null && (
          <small className={risk ? "danger" : ""}>
            {riskLabel(d, risk)}
          </small>
        )}
      </span>
      <ChevronRight className="muted" />
    </a>
  );
}
export function Reports({ fleet }: { fleet: Fleet }) {
  const reports = fleet.devices
    .filter((d) => d.last_seen !== null)
    .sort((a, b) => b.last_seen! - a.last_seen!);
  return (
    <section className="box">
      <div className="boxhead">
        <h2>{t("devices.recentReports")}</h2>
      </div>
      <div className="events">
        {reports.map((d) => {
          const known = fresh(d, fleet.revision);
          const Icon = !known
            ? CircleHelp
            : d.missing.length
              ? TriangleAlert
              : CircleCheck;
          return (
            <div key={d.name} className="event">
              <span className={tone(d, fleet.revision)}>
                <Icon />
              </span>
              <div>
                <strong>{d.name}</strong> ·{" "}
                {d.projected && t("devices.basedOnTheLastInventoryPrefix")}
                {known && d.missing.length
                  ? t("devices.missingList", { packages: d.missing.join(", ") })
                  : status(d, fleet.revision)}
                {d.revision !== null && t("devices.reportRevision", { revision: d.revision })}
                <br />
                {agentReport(d)}
              </div>
              <time title={seen(d)}>{seen(d)}</time>
            </div>
          );
        })}
        {!reports.length && <p>{t("devices.noReports")}</p>}
      </div>
    </section>
  );
}
function Cell({ state }: { state: PackageState }) {
  const states = {
    present: [t("devices.present"), "mint", Check],
    missing: [t("common.missing"), "amber", CircleAlert],
    outside: [t("devices.outsideProfile"), "muted", Minus],
    unknown: [t("common.unknown"), "muted", CircleHelp],
  } as const;
  const [label, color, Icon] = states[state];
  return (
    <span role="cell" className={color}>
      <Icon />
      {label}
    </span>
  );
}
export function Comparison({
  device: first,
  fleet,
  edit,
}: {
  device: Device;
  fleet: Fleet;
  edit: (d: Device) => void;
}) {
  const filters = [t("devices.differences"), t("devices.missingPackages"), t("common.all")];
  const { devices, revision, profiles } = fleet;
  const [peer, setPeer] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState(0);
  const others = devices.filter((d) => d.name !== first.name);
  const second = others.find((d) => d.name === peer) ?? others[0];
  const selected = useMemo(
    () => (second ? [first, second] : [first]),
    [first, second],
  );
  const rows = useMemo(
    () => compare(profiles, selected, revision),
    [profiles, selected, revision],
  );
  const subsets = [
    rows.filter(
      (r) =>
        r.states.includes("missing") ||
        r.states.includes("unknown") ||
        r.states[0] !== r.states.at(-1),
    ),
    rows.filter((r) => r.states.includes("missing")),
    rows,
  ];
  const data = subsets[filter].filter((r) =>
    r.name.toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <>
      <div className="row controls">
        <div className="search">
          <Search />
          <input
            type="search"
            aria-label={t("common.searchPackages")}
            placeholder={t("common.searchPackages")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      </div>
      <section className="box">
        <div className="boxhead">
          {second ? (
            <label className="flex">
              <h2>{t("common.compareWith")}</h2>
              <select value={second.name} onChange={(e) => setPeer(e.target.value)}>
                {others.map((d) => <option key={d.name}>{d.name}</option>)}
              </select>
            </label>
          ) : <h2>{t("common.profilePackages")}</h2>}
          <div className="tabs">
            {filters.map((label, i) => (
              <button
                key={label}
                aria-pressed={i === filter}
                className={i === filter ? "on" : ""}
                onClick={() => setFilter(i)}
              >
                {label}
                <span>{subsets[i].length}</span>
              </button>
            ))}
          </div>
        </div>
        {selected.map((d) =>
          d.projected || !fresh(d, revision) ? (
            <p key={d.name} className="basis">
              {d.name} · {d.projected && fresh(d, revision) ? source(d) : status(d, revision)}
              {d.revision !== null && ` #${d.revision}`}
            </p>
          ) : null,
        )}
        <div
          className={"table" + (!second ? " single" : "")}
          role="table"
          aria-label={t("devices.packageStatus")}
        >
          <div role="row" className="tr thead">
            <span role="columnheader">{t("common.package")}</span>
            {selected.map((d) => (
              <span role="columnheader" key={d.name}>
                <DeviceIcon device={d} />
                {d.name}
              </span>
            ))}
            <span role="columnheader">{t("common.group")}</span>
          </div>
          {data.map((row) => (
            <div role="row" className="tr" key={row.name}>
              <code role="rowheader">
                <Package />
                {row.name}
              </code>
              {row.states.map((state, i) => (
                <Cell key={i} state={state} />
              ))}
              <span role="cell" className="muted">
                {row.groups.join(", ") || t("devices.individual")}
              </span>
            </div>
          ))}
        </div>
        {!data.length && (
          <div className="empty">
            {query
              ? t("devices.noPackagesFound")
              : !rows.length
                ? t("devices.noPackagesInProfiles")
                : filter === 1
                  ? t("devices.noMissingPackagesDetected")
                  : t("devices.noDifferences")}
          </div>
        )}
        <div className="under spread">
          <span className="muted">
            {t("devices.resultsOf", { count: data.length, total: subsets[filter].length })}
          </span>
          <button className="link" onClick={() => edit(second ?? first)}>
            {t("devices.profile")} {(second ?? first).name}
            <ArrowRight />
          </button>
        </div>
      </section>
    </>
  );
}