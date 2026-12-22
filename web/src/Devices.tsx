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
  Layers,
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
  legacyWarning,
  type Device,
  type Fleet,
  type PackageState,
} from "./profiles";

export function status(d: Device, rev: number) {
  if (!d.paired) return t("Niesparowane", "Unpaired");
  if (d.revision === null) return t("Brak raportu", "No report");
  if (!current(d, rev)) return t("Nieaktualny raport", "Outdated report");
  return d.missing.length ? t("Braki", "Missing packages") : t("Bez braków", "No missing packages");
}
export function seen(d: Device) {
  return d.last_seen === null
    ? t("Nigdy", "Never")
    : new Date(d.last_seen * 1000).toLocaleString(locale(), {
        dateStyle: "short",
        timeStyle: "short",
      });
}
function relative(d: Device) {
  if (d.last_seen === null) return t("Brak kontaktu", "No contact");
  const minutes = Math.floor((Date.now() / 1000 - d.last_seen) / 60);
  if (minutes < 0 || minutes >= 1440) return seen(d);
  if (!minutes) return t("Przed chwilą", "Just now");
  return minutes < 60
    ? t(`${minutes} min temu`, `${minutes} min ago`)
    : t(`${Math.floor(minutes / 60)} godz. temu`, `${Math.floor(minutes / 60)} hr ago`);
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
  return !current(d, revision) ? "muted" : d.missing.length ? "amber" : "mint";
}
function source(d: Device) {
  return d.projected ? t("Według ostatniego spisu", "Based on the last inventory") : t("Raport", "Report");
}
function Groups({ groups }: { groups: string[] }) {
  return (
    <span className="tags" aria-label={t("Przypisane grupy", "Assigned groups")}>
      {groups.length ? (
        groups.map((g) => <span key={g}>{g}</span>)
      ) : (
        <small>{t("Bez grup", "No groups")}</small>
      )}
    </span>
  );
}
type InventoryLoader = (name: string) => Promise<Report>;

function ToolCheck({ device, load }: { device: Device; load: InventoryLoader }) {
  const [report, setReport] = useState<Report | null>();
  useEffect(() => {
    let active = true;
    load(device.name).then(data => { if (active) setReport(data); }, () => { if (active) setReport(null); });
    return () => { active = false; };
  }, [device.name, load]);
  if (report === undefined) return <div>{t("Sprawdzam spis…", "Checking inventory…")}</div>;
  const missing = report && missingTools(device, report);
  if (!missing) return <div>{t("Nie udało się potwierdzić pakietów w spisie.", "Could not verify packages in inventory.")}</div>;
  return missing.length ? <div>{t("W spisie brakuje pakietów do kontroli", "Check packages missing from inventory")}: <code>{missing.join(", ")}</code></div> : null;
}

export function DeviceSummary({
  device: d,
  fleet,
  load,
}: {
  device: Device;
  fleet: Fleet;
  load: InventoryLoader;
}) {
  const profile = fleet.profiles.devices[d.name];
  const system = d.system;
  const agent = agentStatus(d, fleet.revision);
  return (
    <>
      <div className="summary">
        <div>
          <small>{t("Połączenie", "Connection")}</small>
          {connectionLabels[d.connection]} · {seen(d)}
        </div>
        <div>
          <small>{t("Ostatni raport", "Last report")}</small>
          {d.revision === null ? t("Brak raportu", "No report") : t(`Rewizja #${d.revision}`, `Revision #${d.revision}`)}
        </div>
        <div>
          <small>{t("Tryb w profilu", "Profile mode")}</small>
          {modeLabels[profile.mode ?? "read_only"]}
        </div>
        <div>
          <small>{t("Tryb zgłoszony", "Reported mode")}</small>
          {d.reported_mode ? modeLabels[d.reported_mode] : t("Brak potwierdzenia", "Not confirmed")}
        </div>
      </div>
      <section className="package-state agent-status">
        <strong className={agent.tone}>{t("Stan agenta", "Agent status")} · {agent.label}</strong>
        {agent.notes.map(note => <div key={note}>{note}</div>)}
        {agent.checkTools && <ToolCheck key={`${d.name}:${d.last_seen}`} device={d} load={load} />}
        {d.paired && <a href="#security">{t("Zobacz raporty bezpieczeństwa", "View security reports")} →</a>}
      </section>
      {d.paired && !d.reported_mode && <p className="amber">{legacyWarning()}</p>}
      <div className="package-state">
        <strong className={tone(d, fleet.revision)}>
          {t("Pakiety", "Packages")} · {(isApt(d.platform) || d.platform === "windows") && `${upgradeLabel(d.platform)} · `}{status(d, fleet.revision)}
        </strong>
        {d.projected && (
          <div>
            {t(`Według ostatniego spisu · profil #${fleet.revision} bez potwierdzenia agenta`,
              `Based on the last inventory · profile #${fleet.revision} not confirmed by the agent`)}
          </div>
        )}
        {!!d.missing.length && (
          <div>
            {!current(d, fleet.revision)
              ? t("Braki w starym raporcie", "Missing in the previous report")
              : t("Brakujące", "Missing")}
            : <code>{d.missing.join(", ")}</code>
          </div>
        )}
        {!!d.unmanaged && (
          <div>{t("Zainstalowane jawnie poza profilem", "Explicitly installed outside the profile")}: {d.unmanaged}</div>
        )}
        {d.flatpak_status && <p>{flatpakStatus[d.flatpak_status]}</p>}
      </div>
      {!fleet.admin && <Groups groups={profile.groups} />}
      <p
        className={
          d.update_status === "blocked" || d.update_status === "failed"
            ? "amber"
            : ""
        }
      >
        {agentReport(d)}
      </p>
      {system && (
        <details>
          <summary>{system.os} · {t("System i pakiety", "System and packages")}</summary>
          <div className="summary">
            <div>
              <small>Kernel</small>
              {system.kernel}
            </div>
            <div>
              <small>{t("Zainstalowany kernel", "Installed kernel")}</small>
              {system.installed_kernel || "—"}
            </div>
            <div>
              <small>{t("Pakiety", "Packages")}</small>
              {system.packages ?? "—"}
            </div>
            <div>
              <small>{t("Aktualizacje", "Updates")}{isApt(d.platform) && " APT"}</small>
              {system.pending_updates ?? "—"}
            </div>
            {isApt(d.platform) || d.platform === "windows" ? (
              <div>
                <small>{t("Poprawki bezpieczeństwa", "Security patches")}</small>
                {system.security?.status === "partial" ? system.security.patches.length : "—"}
              </div>
            ) : (
              <div>
                <small>{t("Pakiety z podatnościami", "Vulnerable packages")}</small>
                {system.vulnerable_packages ?? "—"}
              </div>
            )}
          </div>
        </details>
      )}
      {system?.installed_kernel &&
        system.kernel !== system.installed_kernel && (
          <p className="amber">{t("Wymagany restart", "Restart required")}</p>
        )}
    </>
  );
}
export function Card({
  device: d,
  fleet,
  onClick,
  busy,
}: {
  device: Device;
  fleet: Fleet;
  onClick: () => void;
  busy: boolean;
}) {
  const { revision, profiles } = fleet;
  const profile = profiles.devices[d.name];
  const wanted = managed(profiles, d.name, d.platform);
  const fresh = current(d, revision);
  const reportedMissing = new Set(d.missing.map(packageKey));
  const missing = [...wanted].filter(name => reportedMissing.has(packageKey(name))).length;
  const Badge = !fresh ? CircleHelp : missing ? CircleAlert : CircleCheck;
  const agent = agentStatus(d, revision);
  return (
    <button className="card" disabled={busy} onClick={onClick}>
      <span className="device">
        <span className="glyph">
          <DeviceIcon device={d} />
        </span>
        <span>
          <strong>{d.name}</strong>
          <small>
            {d.system?.os || (isApt(d.platform) || d.platform === "windows" ? upgradeLabel(d.platform) : "—")}
            {d.agent_version && ` · v${d.agent_version.replace(/^v/, "")}`}
          </small>
          <small className={agent.tone}>Agent · {agent.label}</small>
        </span>
      </span>
      <span className="connection" title={seen(d)}>
        <span
          className={"dot " + (d.connection === "online" ? "mint" : "muted")}
        />{" "}
        {connectionLabels[d.connection]}
        <small>{relative(d)}</small>
      </span>
      <span className="assignment">
        <span>
          <Layers /> {modeLabels[profile.mode ?? "read_only"]}
        </span>
        <Groups groups={profile.groups} />
      </span>
      <span className="compliance">
        <span className={"flex " + tone(d, revision)}>
          <Badge />
          {fresh
            ? missing
              ? t(`Brakujące: ${missing} z ${wanted.size}`, `Missing: ${missing} of ${wanted.size}`)
              : wanted.size
                ? t(`Bez braków · ${wanted.size}/${wanted.size}`, `No missing packages · ${wanted.size}/${wanted.size}`)
                : t("Pusty profil", "Empty profile")
            : status(d, revision)}
        </span>
        {d.revision !== null && (
          <small>
            {source(d)} #{d.revision}
          </small>
        )}
        {!!d.unmanaged && <small>{t("Poza profilem", "Outside profile")}: {d.unmanaged}</small>}
      </span>
      <ChevronRight className="muted" />
    </button>
  );
}
export function Reports({ fleet }: { fleet: Fleet }) {
  const reports = fleet.devices
    .filter((d) => d.last_seen !== null)
    .sort((a, b) => b.last_seen! - a.last_seen!);
  return (
    <section className="box">
      <div className="boxhead">
        <h2>{t("Ostatnie raporty", "Recent reports")}</h2>
      </div>
      <div className="events">
        {reports.map((d) => {
          const fresh = current(d, fleet.revision);
          const Icon = !fresh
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
                {d.projected && t("Według ostatniego spisu · ", "Based on the last inventory · ")}
                {fresh && d.missing.length
                  ? t(`brakuje: ${d.missing.join(", ")}`, `missing: ${d.missing.join(", ")}`)
                  : status(d, fleet.revision)}
                {d.revision !== null && t(` · Raport #${d.revision}`, ` · Report #${d.revision}`)}
                <br />
                {agentReport(d)}
              </div>
              <time title={seen(d)}>{seen(d)}</time>
            </div>
          );
        })}
        {!reports.length && <p>{t("Brak raportów.", "No reports.")}</p>}
      </div>
    </section>
  );
}
function Cell({ state }: { state: PackageState }) {
  const states = {
    present: [t("Jest", "Present"), "mint", Check],
    missing: [t("Brak", "Missing"), "amber", CircleAlert],
    outside: [t("Poza profilem", "Outside profile"), "muted", Minus],
    unknown: [t("Nieznany", "Unknown"), "muted", CircleHelp],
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
  fleet,
  edit,
}: {
  fleet: Fleet;
  edit: (d: Device) => void;
}) {
  const filters = [t("Różnice", "Differences"), t("Braki", "Missing packages"), t("Wszystkie", "All")];
  const { devices, revision, profiles } = fleet;
  const [pair, setPair] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState(0);
  const first = devices.find((d) => d.name === pair[0]) ?? devices[0];
  const second =
    devices.find((d) => d.name === pair[1] && d !== first) ??
    devices.find((d) => d !== first);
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
            aria-label={t("Szukaj pakietu", "Search packages")}
            placeholder={t("Szukaj pakietu", "Search packages")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      </div>
      <section className="box">
        {devices.length > 2 && (
          <div className="row group">
            {selected.map((d, i) => (
              <select
                key={i}
                aria-label={t(`Urządzenie ${i + 1}`, `Device ${i + 1}`)}
                value={d.name}
                onChange={(e) =>
                  setPair(
                    selected.map((item, index) =>
                      index === i ? e.target.value : item.name,
                    ),
                  )
                }
              >
                {devices.map((item) => (
                  <option disabled={selected[1 - i] === item} key={item.name}>
                    {item.name}
                  </option>
                ))}
              </select>
            ))}
          </div>
        )}
        <div className="boxhead">
          <h2>
            {!second ? t("Pakiety w profilu", "Profile packages") : `${first.name} ↔ ${second.name}`}
          </h2>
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
          d.projected || !current(d, revision) ? (
            <p key={d.name} className="basis">
              {d.name} · {d.projected ? source(d) : status(d, revision)}
              {d.revision !== null && ` #${d.revision}`}
            </p>
          ) : null,
        )}
        <div
          className={"table" + (!second ? " single" : "")}
          role="table"
          aria-label={t("Stan pakietów", "Package status")}
        >
          <div role="row" className="tr thead">
            <span role="columnheader">{t("Pakiet", "Package")}</span>
            {selected.map((d) => (
              <span role="columnheader" key={d.name}>
                <DeviceIcon device={d} />
                {d.name}
              </span>
            ))}
            <span role="columnheader">{t("Grupa", "Group")}</span>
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
                {row.groups.join(", ") || t("Indywidualnie", "Individual")}
              </span>
            </div>
          ))}
        </div>
        {!data.length && (
          <div className="empty">
            {query
              ? t("Nie znaleziono pakietów", "No packages found")
              : !rows.length
                ? t("Brak pakietów w profilach", "No packages in profiles")
                : filter === 1
                  ? t("Nie wykryto braków", "No missing packages detected")
                  : t("Brak różnic", "No differences")}
          </div>
        )}
        <div className="under spread">
          <span className="muted">
            {t(`Wyniki: ${data.length} z ${subsets[filter].length}`, `Results: ${data.length} of ${subsets[filter].length}`)}
          </span>
          <button className="link" onClick={() => edit(second ?? first)}>
            {t("Profil", "Profile")} {(second ?? first).name}
            <ArrowRight />
          </button>
        </div>
      </section>
    </>
  );
}