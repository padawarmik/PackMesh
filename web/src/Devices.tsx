import { useMemo, useState } from "react";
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
  managed,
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
  if (!d.paired) return "Niesparowane";
  if (d.revision === null) return "Brak raportu";
  if (!current(d, rev)) return "Nieaktualny raport";
  return d.missing.length ? "Braki" : "Bez braków";
}
export function seen(d: Device) {
  return d.last_seen === null
    ? "Nigdy"
    : new Date(d.last_seen * 1000).toLocaleString("pl-PL", {
        dateStyle: "short",
        timeStyle: "short",
      });
}
function relative(d: Device) {
  if (d.last_seen === null) return "Brak kontaktu";
  const minutes = Math.floor((Date.now() / 1000 - d.last_seen) / 60);
  if (minutes < 0 || minutes >= 1440) return seen(d);
  if (!minutes) return "Przed chwilą";
  return minutes < 60
    ? `${minutes} min temu`
    : `${Math.floor(minutes / 60)} godz. temu`;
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
  return d.projected ? "Według ostatniego spisu" : "Raport";
}
function Groups({ groups }: { groups: string[] }) {
  return (
    <span className="tags" aria-label="Przypisane grupy">
      {groups.length ? (
        groups.map((g) => <span key={g}>{g}</span>)
      ) : (
        <small>Bez grup</small>
      )}
    </span>
  );
}
export function DeviceSummary({
  device: d,
  fleet,
}: {
  device: Device;
  fleet: Fleet;
}) {
  const profile = fleet.profiles.devices[d.name];
  const system = d.system;
  return (
    <>
      <div className="summary">
        <div>
          <small>Połączenie</small>
          {connectionLabels[d.connection]} · {seen(d)}
        </div>
        <div>
          <small>Ostatni raport</small>
          {d.revision === null ? "Brak raportu" : `Rewizja #${d.revision}`}
        </div>
        <div>
          <small>Tryb w profilu</small>
          {modeLabels[profile.mode ?? "read_only"]}
        </div>
        <div>
          <small>Tryb zgłoszony</small>
          {d.reported_mode ? modeLabels[d.reported_mode] : "Brak potwierdzenia"}
        </div>
      </div>
      {d.paired && !d.reported_mode && <p className="amber">{legacyWarning}</p>}
      <div className="package-state">
        <strong className={tone(d, fleet.revision)}>
          Pakiety · {isApt(d.platform) && `${upgradeLabel(d.platform)} · `}{status(d, fleet.revision)}
        </strong>
        {d.projected && (
          <div>
            Według ostatniego spisu · profil #{fleet.revision} bez potwierdzenia
            agenta
          </div>
        )}
        {!!d.missing.length && (
          <div>
            {!current(d, fleet.revision)
              ? "Braki w starym raporcie"
              : "Brakujące"}
            : <code>{d.missing.join(", ")}</code>
          </div>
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
          <summary>{system.os} · System i pakiety</summary>
          <div className="summary">
            <div>
              <small>Kernel</small>
              {system.kernel}
            </div>
            <div>
              <small>Zainstalowany kernel</small>
              {system.installed_kernel || "—"}
            </div>
            <div>
              <small>Pakiety</small>
              {system.packages ?? "—"}
            </div>
            <div>
              <small>Aktualizacje{isApt(d.platform) && " APT"}</small>
              {system.pending_updates ?? "—"}
            </div>
            <div>
              <small>Pakiety z podatnościami</small>
              {system.vulnerable_packages ?? "—"}
            </div>
          </div>
        </details>
      )}
      {system?.installed_kernel &&
        system.kernel !== system.installed_kernel && (
          <p className="amber">Wymagany restart</p>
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
  const missing = new Set(d.missing.filter((name) => wanted.has(name))).size;
  const Badge = !fresh ? CircleHelp : missing ? CircleAlert : CircleCheck;
  return (
    <button className="card" disabled={busy} onClick={onClick}>
      <span className="device">
        <span className="glyph">
          <DeviceIcon device={d} />
        </span>
        <span>
          <strong>{d.name}</strong>
          <small>
            {d.system?.os || (isApt(d.platform) ? upgradeLabel(d.platform) : "—")}
            {d.agent_version && ` · v${d.agent_version.replace(/^v/, "")}`}
          </small>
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
              ? `Brakujące: ${missing} z ${wanted.size}`
              : wanted.size
                ? `Bez braków · ${wanted.size}/${wanted.size}`
                : "Pusty profil"
            : status(d, revision)}
        </span>
        {d.revision !== null && (
          <small>
            {source(d)} #{d.revision}
          </small>
        )}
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
        <h2>Ostatnie raporty</h2>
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
                {d.projected && "Według ostatniego spisu · "}
                {fresh && d.missing.length
                  ? `brakuje: ${d.missing.join(", ")}`
                  : status(d, fleet.revision)}
                {d.revision !== null && ` · Raport #${d.revision}`}
                <br />
                {agentReport(d)}
              </div>
              <time title={seen(d)}>{seen(d)}</time>
            </div>
          );
        })}
        {!reports.length && <p>Brak raportów.</p>}
      </div>
    </section>
  );
}
const states = {
  present: ["Jest", "mint", Check],
  missing: ["Brak", "amber", CircleAlert],
  outside: ["Poza profilem", "muted", Minus],
  unknown: ["Nieznany", "muted", CircleHelp],
} as const;
function Cell({ state }: { state: PackageState }) {
  const [label, color, Icon] = states[state];
  return (
    <span role="cell" className={color}>
      <Icon />
      {label}
    </span>
  );
}
const filters = ["Różnice", "Braki", "Wszystkie"];
export function Comparison({
  fleet,
  edit,
}: {
  fleet: Fleet;
  edit: (d: Device) => void;
}) {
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
            aria-label="Szukaj pakietu"
            placeholder="Szukaj pakietu"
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
                aria-label={`Urządzenie ${i + 1}`}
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
            {!second ? "Pakiety w profilu" : `${first.name} ↔ ${second.name}`}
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
          aria-label="Stan pakietów"
        >
          <div role="row" className="tr thead">
            <span role="columnheader">Pakiet</span>
            {selected.map((d) => (
              <span role="columnheader" key={d.name}>
                <DeviceIcon device={d} />
                {d.name}
              </span>
            ))}
            <span role="columnheader">Grupa</span>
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
                {row.groups.join(", ") || "Indywidualnie"}
              </span>
            </div>
          ))}
        </div>
        {!data.length && (
          <div className="empty">
            {query
              ? "Nie znaleziono pakietów"
              : !rows.length
                ? "Brak pakietów w profilach"
                : filter === 1
                  ? "Nie wykryto braków"
                  : "Brak różnic"}
          </div>
        )}
        <div className="under spread">
          <span className="muted">
            Wyniki: {data.length} z {subsets[filter].length}
          </span>
          <button className="link" onClick={() => edit(second ?? first)}>
            Profil {(second ?? first).name}
            <ArrowRight />
          </button>
        </div>
      </section>
    </>
  );
}
