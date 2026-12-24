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
  if (!d.paired) return t("Niesparowane", "Unpaired");
  if (d.revision === null) return t("Brak raportu", "No report");
  if (d.connection === "offline") return t("Brak aktualnych danych", "No current data");
  if (!current(d, rev)) return t("Nieaktualny raport", "Outdated report");
  return d.missing.length ? t("Braki", "Missing packages") : t("Bez braków", "No missing packages");
}
const short = (seconds: number) =>
  new Date(seconds * 1000).toLocaleString(locale(), { dateStyle: "short", timeStyle: "short" });
export function seen(d: Device) {
  return d.last_seen === null ? t("Nigdy", "Never") : short(d.last_seen);
}
function relative(d: Device) {
  return d.last_seen === null ? t("Brak kontaktu", "No contact") : ago(d.last_seen);
}
export function ago(seconds: number) {
  const minutes = Math.floor((Date.now() / 1000 - seconds) / 60);
  if (minutes < 0 || minutes >= 1440) return short(seconds);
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
  return !fresh(d, revision) ? "muted" : d.missing.length ? "amber" : "mint";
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

function ToolCheck({ device, mode, load, settings }: {
  device: Device; mode: Mode; load: InventoryLoader; settings?: () => void;
}) {
  const [report, setReport] = useState<Report | null>();
  useEffect(() => {
    let active = true;
    load(device.name).then(data => { if (active) setReport(data); }, () => { if (active) setReport(null); });
    return () => { active = false; };
  }, [device.name, load]);
  if (report === undefined) return <div>{t("Sprawdzam spis…", "Checking inventory…")}</div>;
  const missing = report && missingTools(device, report);
  if (!missing) return <div>{t("Nie udało się potwierdzić pakietów w spisie.", "Could not verify packages in inventory.")}</div>;
  if (!missing.length) return null;
  const names = missing.join(" ");
  return (
    <div>
      {t("W spisie brakuje pakietów do kontroli", "Check packages missing from inventory")}: <code>{missing.join(", ")}</code>.{" "}
      {mode === "auto"
        ? t("Dodaj je do profilu w ustawieniach, a agent je zainstaluje.", "Add them to the profile in the settings and the agent will install them.")
        : <>
          {t(`Tryb „${modeLabels[mode]}” nie pozwala panelowi ich zainstalować. Uruchom na urządzeniu:`,
            `The dashboard cannot install them in “${modeLabels[mode]}” mode. Run on the device:`)}
          <code className="apply-command">{isApt(device.platform) ? `sudo apt install ${names}` : `sudo pacman -S --needed ${names}`}</code>
        </>}
      {settings && <button className="link" onClick={settings}>{t("Otwórz ustawienia", "Open settings")}</button>}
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
  const outdated = outdatedAgentNote(d, profile.auto_update, fleet.server_version);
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
        <h2>{t("Stan agenta", "Agent status")} <span className={`pill ${agent.tone}`}>{agent.label}</span></h2>
        {agent.notes.map(note => <p key={note}>{note}</p>)}
        {agent.checkTools && <ToolCheck key={`${d.name}:${d.last_seen}`} device={d} mode={profile.mode ?? "read_only"} load={load} settings={settings} />}
        {awaitingMode
          ? <p>{t("Agent potwierdzi tryb w następnym raporcie, zwykle w ciągu 15 minut. Pierwszy raport po instalacji go nie zawiera.",
            "The agent confirms the mode in its next report, usually within 15 minutes. The first report after installation does not include it.")}</p>
          : d.paired && !d.reported_mode && d.last_seen !== null && !d.agent_version && <p className="amber">{legacyWarning()}</p>}
        <p className={d.update_status === "blocked" || d.update_status === "failed" ? "amber" : ""}>{agentReport(d)}</p>
        {outdated && <p className="amber">{outdated}</p>}
        <dl>
          <div><dt>{t("Ostatni raport", "Last report")}</dt><dd>{d.revision === null ? t("Brak raportu", "No report") : t(`Rewizja #${d.revision}`, `Revision #${d.revision}`)}</dd></div>
          <div><dt>{t("Tryb w profilu", "Profile mode")}</dt><dd>{modeLabels[profile.mode ?? "read_only"]}</dd></div>
          <div><dt>{t("Tryb zgłoszony", "Reported mode")}</dt><dd>{d.reported_mode ? modeLabels[d.reported_mode] : awaitingMode ? t("Oczekuje na raport", "Awaiting report") : t("Brak potwierdzenia", "Not confirmed")}</dd></div>
        </dl>
        {d.paired && <a href="#security">{t("Zobacz raporty bezpieczeństwa", "View security reports")} <ArrowRight /></a>}
      </section>
      <section className="box pad">
        <h2>{t("Pakiety", "Packages")} {empty && fresh(d, fleet.revision)
          ? <span className="pill muted">{t("Pusty profil", "Empty profile")}</span>
          : <span className={`pill ${tone(d, fleet.revision)}`}>{status(d, fleet.revision)}</span>}</h2>
        {(isApt(d.platform) || d.platform === "windows") && <p>{upgradeLabel(d.platform)}</p>}
        {empty && (
          <p>
            {t("Profil nie zawiera pakietów dla tego systemu. Przypisz grupę lub dodaj pakiety.",
              "The profile has no packages for this system. Assign a group or add packages.")}{" "}
            {settings && <button className="link" onClick={settings}>{t("Uzupełnij profil", "Set up the profile")}</button>}
          </p>
        )}
        {d.projected && (
          <p>
            {t(`Według ostatniego spisu · profil #${fleet.revision} bez potwierdzenia agenta`,
              `Based on the last inventory · profile #${fleet.revision} not confirmed by the agent`)}
          </p>
        )}
        {!!d.missing.length && (
          <>
            <p>{!fresh(d, fleet.revision)
              ? t("Braki w starym raporcie", "Missing in the previous report")
              : t("Brakujące", "Missing")}:</p>
            <div className="chips">{d.missing.map(pkg => <code key={pkg} className="amber">{pkg}</code>)}</div>
          </>
        )}
        {!!d.unmanaged && (
          <p>{t("Zainstalowane jawnie poza profilem", "Explicitly installed outside the profile")}: {d.unmanaged}</p>
        )}
        {d.installs && (
          <p>{t("Pakiety WinGet z panelu:", "WinGet packages from the dashboard:")}{" "}
            {d.installs.panel_winget ? t("dozwolone na tym komputerze", "allowed on this computer") : t("bez zgody na tym komputerze", "not allowed on this computer")}.</p>
        )}
        {!!blocked.length && (
          <p className="amber">
            {t("Komputer nie zainstaluje:", "This computer will not install:")} <code>{blocked.join(", ")}</code>.{" "}
            {blocked.some(pkg => pkg.startsWith("winget:")) && t(
              "W aplikacji PackMesh na tym komputerze włącz „Pozwól panelowi instalować pakiety WinGet”.",
              "In the PackMesh app on this computer, turn on “Let the dashboard install WinGet packages”.",
            )}{" "}
            {blocked.some(pkg => pkg.startsWith("choco:")) && t(
              "Pakiety Chocolatey administrator dodaje do pliku policy.json.",
              "An administrator adds Chocolatey packages to policy.json.",
            )}
          </p>
        )}
        {d.flatpak_status && <p className="amber">{flatpakStatus[d.flatpak_status]}</p>}
        {!fleet.admin && <Groups groups={profile.groups} />}
      </section>
      {system && (
        <section className="box pad">
          <h2>{t("System i pakiety", "System and packages")} {reboot && <span className="pill amber">{t("Wymagany restart", "Restart required")}</span>}</h2>
          <dl>
            <div><dt>System</dt><dd>{system.os}</dd></div>
            <div><dt>Kernel</dt><dd>{system.kernel}</dd></div>
            {reboot && <div><dt>{t("Zainstalowany kernel", "Installed kernel")}</dt><dd>{system.installed_kernel}</dd></div>}
            <div><dt>{t("Zainstalowane", "Installed")}</dt><dd>{system.packages ?? "—"}</dd></div>
            <div><dt>{t("Aktualizacje", "Updates")}{isApt(d.platform) && " APT"}</dt><dd>{system.pending_updates ?? "—"}</dd></div>
            {vendorPatches(d) ? (
              <div><dt>{t("Poprawki bezpieczeństwa", "Security patches")}</dt><dd>{system.security?.status === "partial" ? system.security.patches.length : "—"}</dd></div>
            ) : (
              <div><dt>{t("Pakiety z podatnościami", "Vulnerable packages")}</dt><dd>{system.vulnerable_packages ?? "—"}</dd></div>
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
    ? t(`Poprawki bezpieczeństwa: ${count}`, `Security patches: ${count}`)
    : t(`Podatne pakiety: ${count}`, `Vulnerable packages: ${count}`);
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
  if (fresh(d, revision) && d.missing.length)
    found.push({ text: t(`Brakujące pakiety: ${d.missing.length}`, `Missing packages: ${d.missing.length}`), tone: "amber", href });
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
        <h2>{t("Do zrobienia", "Needs action")}</h2>
        {list.length > limit && (
          <button className="link" onClick={showAll}>{t("Pokaż wszystkie", "Show all")} ({list.length})</button>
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
              <span className="amber"> · {t("stary agent", "outdated agent")}</span>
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
              ? t(`Brakujące: ${missing} z ${wanted.size}`, `Missing: ${missing} of ${wanted.size}`)
              : wanted.size
                ? t(`Bez braków · ${wanted.size}/${wanted.size}`, `No missing packages · ${wanted.size}/${wanted.size}`)
                : t("Pusty profil", "Empty profile")
            : status(d, revision)}
        </span>
        {!wanted.size && <small>{t("Przypisz grupę lub pakiety", "Assign a group or packages")}</small>}
        {known && !!wanted.size && (
          <progress className={tone(d, revision)} aria-hidden="true" max={wanted.size} value={wanted.size - missing} />
        )}
        {d.revision !== null && (d.projected || !known) && (
          <small>
            {source(d)} #{d.revision}
          </small>
        )}
        {!!d.unmanaged && <small>{t("Poza profilem", "Outside profile")}: {d.unmanaged}</small>}
      </span>
      <span className="upkeep">
        {d.system?.pending_updates == null && risk === null && <small>{t("Brak danych", "No data")}</small>}
        {d.system?.pending_updates != null && <span>{t("Dostępne", "Available")}: {d.system.pending_updates}</span>}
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
        <h2>{t("Ostatnie raporty", "Recent reports")}</h2>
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
                {d.projected && t("Według ostatniego spisu · ", "Based on the last inventory · ")}
                {known && d.missing.length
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
  device: first,
  fleet,
  edit,
}: {
  device: Device;
  fleet: Fleet;
  edit: (d: Device) => void;
}) {
  const filters = [t("Różnice", "Differences"), t("Braki", "Missing packages"), t("Wszystkie", "All")];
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
            aria-label={t("Szukaj pakietu", "Search packages")}
            placeholder={t("Szukaj pakietu", "Search packages")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      </div>
      <section className="box">
        <div className="boxhead">
          {second ? (
            <label className="flex">
              <h2>{t("Porównaj z", "Compare with")}</h2>
              <select value={second.name} onChange={(e) => setPeer(e.target.value)}>
                {others.map((d) => <option key={d.name}>{d.name}</option>)}
              </select>
            </label>
          ) : <h2>{t("Pakiety w profilu", "Profile packages")}</h2>}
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