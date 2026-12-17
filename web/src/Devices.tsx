import { useMemo, useState } from "react";
import {
  ArrowRight,
  Monitor,
  Laptop,
  MonitorSmartphone,
  ChevronRight,
  RefreshCw,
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
  modeLabels,
  type Device,
  type Fleet,
  type PackageState,
} from "./profiles";

export function status(d: Device, rev: number) {
  if (!d.paired) return "Niesparowane";
  if (d.revision === null) return "Brak raportu";
  if (d.revision !== rev) return "Nieaktualny raport";
  return d.missing.length ? "Braki" : "Zgodny z profilem";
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
const waves = Array.from({ length: 17 }, (_, r) => {
  const points = [];
  for (let x = 0; x <= 84; x += 1.5) {
    const y =
      21 +
      r * 1.95 +
      5 * Math.sin(0.11 * x + 0.15 * r) -
      12 * Math.exp(-(((x - 54 + r * 0.85) / 12) ** 2)) +
      2 * Math.cos(0.27 * x + 0.06 * r);
    points.push(`${x + 10},${y.toFixed(1)}`);
  }
  return (
    <polyline key={r} points={points.join(" ")} opacity={0.95 - r * 0.042} />
  );
});
function Artwork({ device }: { device: Device }) {
  const kind = device.system?.kind;
  if (!kind || kind === "unknown")
    return <MonitorSmartphone className="art unknown" />;
  const laptop = kind === "laptop";
  return (
    <svg className="art" viewBox="0 0 104 73" fill="none" aria-hidden="true">
      <rect
        x="8"
        y="4"
        width="88"
        height="55"
        rx="5"
        fill="#0a1417"
        stroke="#8694a6"
        strokeWidth="1.8"
      />
      <g stroke={laptop ? "#91bdf5" : "#69dfbb"} strokeWidth=".95">
        {waves}
      </g>
      {laptop ? (
        <>
          <path d="M8 58h88l7 5-4 3H5l-4-3z" stroke="#a0adbf" fill="#39404d" />
          <path d="M42 60h20" stroke="#b9c5d8" strokeWidth="2" />
        </>
      ) : (
        <path
          d="M45 59l-1 9h-8v2h32v-2h-8l-1-9"
          fill="#414a54"
          stroke="#8a98ab"
        />
      )}
    </svg>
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
  const wanted = managed(profiles, d.name);
  const fresh = current(d, revision);
  const missing = new Set(d.missing.filter((name) => wanted.has(name))).size;
  const Badge = !fresh ? CircleHelp : missing ? CircleAlert : CircleCheck;
  return (
    <button className="card" disabled={busy} onClick={onClick}>
      <span className="device">
        <Artwork device={d} />
        <span>
          <strong className="name">{d.name}</strong>
          <span
            className={"pill " + (!fresh ? "muted" : missing ? "warn" : "ok")}
          >
            <Badge />
            {fresh && missing ? `Brakujące: ${missing}` : status(d, revision)}
          </span>
        </span>
        <span className="muted">
          <ChevronRight />
        </span>
      </span>
      <span>
        {connectionLabels[d.connection]} · Tryb: {modeLabels[profiles.devices[d.name].mode ?? "read_only"]}
      </span>
      <small>{agentReport(d)}</small>
      <span className="spec">
        <span>
          <small>System</small>
          <strong>{d.system?.os || "—"}</strong>
        </span>
        <span>
          <small>Kernel</small>
          <strong>{d.system?.kernel || "—"}</strong>
          {d.system?.installed_kernel && (
            <small>
              Zainstalowany: {d.system.installed_kernel}
              {d.system.kernel !== d.system.installed_kernel && " · Wymagany restart"}
            </small>
          )}
        </span>
        <span>
          <small>W profilu</small>
          <strong>
            {fresh ? wanted.size - missing : "?"} / {wanted.size}
          </strong>
        </span>
      </span>
      {(d.system?.pending_updates != null || d.system?.vulnerable_packages != null) && (
        <small>
          Aktualizacje: {d.system.pending_updates ?? "—"} · Pakiety z podatnościami: {d.system.vulnerable_packages ?? "—"}
        </small>
      )}
      <span className="foot" title={seen(d)}>
        <RefreshCw />
        {relative(d)}
        <span>
          {d.system?.packages == null
            ? "Pakiety: —"
            : `Pakiety: ${d.system.packages}`}
        </span>
      </span>
    </button>
  );
}
export function Reports({ fleet, more }: { fleet: Fleet; more?: () => void }) {
  const reports = fleet.devices
    .filter((d) => d.last_seen !== null)
    .sort((a, b) => b.last_seen! - a.last_seen!);
  return (
    <section className="box">
      <div className="boxhead">
        <h2>Ostatnie raporty</h2>
        {more && (
          <button className="link" onClick={more}>
            Cała historia <ArrowRight />
          </button>
        )}
      </div>
      <div className="events">
        {(more ? reports.slice(0, 3) : reports).map((d) => {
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
                {d.name}:{" "}
                {fresh && d.missing.length
                  ? `brakuje: ${d.missing.join(", ")}`
                  : status(d, fleet.revision)}
                {d.revision !== null && ` · #${d.revision}`}
                <br />{agentReport(d)}
              </div>
              <time title={seen(d)}>{more ? relative(d) : seen(d)}</time>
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
  full,
  expand,
  edit,
}: {
  fleet: Fleet;
  full: boolean;
  expand: () => void;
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
  const hits = subsets[filter].filter(
    (r) => !full || r.name.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const data = full ? hits : hits.slice(0, 5);
  return (
    <>
      {full && (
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
      )}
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
            {!second
              ? "Pakiety w profilu"
              : full
                ? `${first.name} ↔ ${second.name}`
                : "Różnice między urządzeniami"}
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
            {full && query
              ? "Nie znaleziono pakietów"
              : !rows.length
                ? "Brak pakietów w profilach"
                : filter === 1
                  ? "Brak zgłoszonych braków"
                  : "Brak różnic"}
          </div>
        )}
        <div className="under spread">
          <span className="muted">
            {data.length} z {hits.length} · Tylko pakiety zarządzane
          </span>
          {!full && hits.length > data.length ? (
            <button className="link" onClick={expand}>
              Pokaż wszystkie <ArrowRight />
            </button>
          ) : (
            <button className="link" onClick={() => edit(second ?? first)}>
              Profil {(second ?? first).name}
              <ArrowRight />
            </button>
          )}
        </div>
      </section>
    </>
  );
}
