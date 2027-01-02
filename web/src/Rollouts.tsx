import { useEffect, useRef, useState } from "react";
import { Search } from "lucide-react";
import {
  Conflict, rolloutBlock, rolloutPlan, type api, type Rollout,
} from "./api";
import { DeviceIcon, reveal } from "./Devices";
import { sources, useReport } from "./Inventory";
import { connectionLabels, upgradeLabel, modeLabels, type Device, type Fleet } from "./profiles";
import { t, locale } from "./i18n.ts";
import { CopyCommand } from "./CopyCommand";
import { ask } from "./Confirm";
import "./Inspector.css";
import "./Rollouts.css";

type Client = ReturnType<typeof api>;
const clock = () => Math.floor(Date.now() / 1000);
const date = (seconds: number) => new Date(seconds * 1000).toLocaleString(locale());
const range = ({ starts, ends }: { starts: number; ends: number }) =>
  `${date(starts)} – ${date(ends)}`;
type Period = { starts: number; ends: number };
const active = (job?: Rollout) => job?.status === "pending" || job?.status === "running";

/** Most updates first. An unknown number is not zero, so those devices come before current ones. */
export function byUpdates(devices: Device[]) {
  const count = (d: Device) => d.paired ? d.system?.pending_updates ?? 0.5 : -1;
  return [...devices].sort((a, b) => count(b) - count(a) || a.name.localeCompare(b.name));
}

/** Same fields as a group window, for a single day. An end before the start falls on the next day. */
export function schedulePeriod(day: string, start: string, end: string) {
  const starts = new Date(`${day}T${start}`);
  const ends = new Date(`${day}T${end}`);
  // Compare the entered times: a clock change can make a same-day period look reversed.
  if (end <= start) ends.setDate(ends.getDate() + 1);
  return { starts: starts.getTime() / 1000, ends: ends.getTime() / 1000 };
}

/** The next time every selected device's groups allow an upgrade. Undefined without such a limit. */
export function groupWindow(devices: Device[], selected: string[]) {
  const windows = devices.flatMap(d => selected.includes(d.name) && d.next_window ? [d.next_window] : []);
  if (!windows.length) return;
  const starts = Math.max(...windows.map(w => w[0]));
  const ends = Math.min(...windows.map(w => w[1]));
  return starts < ends ? { starts, ends } : undefined;
}

const DAYS = 30;
function ScheduleForm({ disabled, submit }: {
  disabled: boolean; submit: (period: { starts: number; ends: number }) => void;
}) {
  const days = Array.from({ length: DAYS }, (_, i) => {
    const day = new Date();
    day.setHours(12, 0, 0, 0);
    day.setDate(day.getDate() + i);
    const pad = (n: number) => String(n).padStart(2, "0");
    return {
      id: `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`,
      label: day.toLocaleDateString(locale(), { weekday: "long", day: "2-digit", month: "2-digit", year: "numeric" }),
    };
  });
  const [day, setDay] = useState(days[1].id);
  const [start, setStart] = useState("02:00");
  const [end, setEnd] = useState("04:00");
  const period = schedulePeriod(day, start, end);
  return (
    <form onSubmit={e => { e.preventDefault(); submit(period); }}>
      <div className="row">
        <label>{t("rollouts.day")}
          <select value={day} onChange={e => setDay(e.target.value)}>
            {/* A page left open past midnight keeps the chosen day visible. */}
            {!days.some(d => d.id === day) && <option>{day}</option>}
            {days.map(d => <option key={d.id} value={d.id}>{d.label}</option>)}
          </select>
        </label>
        <label>{t("common.from")}<input type="time" required value={start} onChange={e => setStart(e.target.value)} /></label>
        <label>{t("common.to")}<input type="time" required value={end} onChange={e => setEnd(e.target.value)} /></label>
        <button className="outline" disabled={disabled}>{t("rollouts.scheduleUpgrade")}</button>
      </div>
      {start && end && <p>{t("rollouts.scheduledFor")} <strong>{range(period)}</strong> ({Intl.DateTimeFormat().resolvedOptions().timeZone})</p>}
    </form>
  );
}

/** "@" cannot start a device name, so a view never hides a device. */
const MANY = "#updates/@many", HISTORY = "#updates/@history";

export function Rollouts({ client, fleet, hash = "#updates", go = () => {} }: {
  client: Client; fleet: Fleet; hash?: string; go?: (hash: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [jobs, setJobs] = useState<Rollout[]>();
  const [changed, setChanged] = useState(0);
  const [now, setNow] = useState(clock);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(clock()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  // The server announces every change of a job, which refreshes the fleet.
  useEffect(() => {
    let current = true;
    client.rollouts().then(rows => {
      if (!current) return;
      setJobs(rows);
      setLoadError("");
    }, e => { if (current) setLoadError(String(e)); });
    return () => { current = false; };
  }, [client, fleet, changed]);
  const latest = new Map<string, Rollout>();
  for (const job of jobs ?? []) if (!latest.has(job.device)) latest.set(job.device, job);
  const block = (d: Device) => active(latest.get(d.name))
    ? t("rollouts.anotherUpgradeIsInProgress") : rolloutBlock(d, fleet.profiles, now, fleet.rollout_key);

  async function run(work: () => Promise<unknown>, conflict: string) {
    setError("");
    setBusy(true);
    try {
      await work();
      return true;
    } catch (e) {
      setError(e instanceof Conflict ? conflict : e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setBusy(false);
      setChanged(n => n + 1);
    }
  }
  async function submit(devices: string[], period?: Period) {
    setError("");
    try {
      const plan = rolloutPlan(fleet, devices, clock(), period);
      const names = devices.map(name => `${name} · ${upgradeLabel(fleet.devices.find(d => d.name === name)?.platform)}`);
      if (!await ask([
        t("rollouts.fullSystemUpgrade"), range(plan), ...names, t("rollouts.theInstallerWillCheckPermissions"),
      ].join("\n"), period ? t("rollouts.schedule") : t("rollouts.upgradeNow"))) return false;
      if (clock() >= plan.ends || (period && clock() > plan.starts))
        throw Error(t("rollouts.theScheduledTimeHasPassed"));
      return await run(() => client.schedule(plan), t("rollouts.anotherUpgradeIsInProgress"));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    }
  }
  async function cancel(job: Rollout) {
    if (await ask(`${t("updates.job", { id: job.id })} · ${job.device}\n${range(job)}`, t("updates.cancel"), true))
      await run(() => client.cancelRollout(job), t("updates.tooLate"));
  }
  const view = hash === HISTORY ? HISTORY : hash === MANY && fleet.admin ? MANY : "#updates";
  const actions = { fleet, now, busy, block, submit, cancel: fleet.admin ? cancel : undefined };
  return (
    <div className="updates-page">
      <div className="tabs">
        {([["#updates", t("main.devices")], ...(fleet.admin ? [[MANY, t("updates.many")] as const] : []), [HISTORY, t("main.history")]] as const)
          .map(([id, label]) => (
            <button key={id} aria-pressed={view === id} className={view === id ? "on" : ""}
              onClick={() => { setError(""); go(id); }}>{label}</button>
          ))}
      </div>
      {(error || loadError) && <p role="alert">{error || loadError}</p>}
      {!fleet.devices.length ? <p>{t("common.noDevices")}</p>
        : view === HISTORY ? <History jobs={jobs} busy={busy} cancel={actions.cancel} />
        : view === MANY ? <Many {...actions} />
        : <ByDevice {...actions} client={client} latest={latest} hash={hash} go={next => { setError(""); go(next); }} />}
    </div>
  );
}

type Actions = {
  fleet: Fleet; now: number; busy: boolean;
  block: (d: Device) => string | undefined;
  submit: (devices: string[], period?: Period) => Promise<boolean>;
  cancel?: (job: Rollout) => void;
};

function Schedule({ fleet, now, devices, disabled, submit }: {
  fleet: Fleet; now: number; devices: string[]; disabled: boolean; submit: (period: Period) => void;
}) {
  const next = groupWindow(fleet.devices, devices);
  return (
    <details>
      <summary>{t("rollouts.scheduleUpgrade")}</summary>
      <p>{t("rollouts.thisIsAOneTime")}</p>
      {next && next.starts > now && <button type="button" className="outline" disabled={disabled} onClick={() => submit(next)}>
        {t("rollouts.scheduleInTheNextGroup")} {range(next)}
      </button>}
      <ScheduleForm disabled={disabled} submit={submit} />
    </details>
  );
}

function Status({ job }: { job: Rollout }) {
  const [label, tone] = {
    pending: [t("rollouts.pending"), "amber"], running: [t("common.inProgress"), "amber"],
    failed: [t("rollouts.failed"), "danger"], success: [t("rollouts.succeeded"), "mint"],
    expired: [t("rollouts.windowExpired"), "amber"], canceled: [t("updates.canceled"), "muted"],
  }[job.status];
  return <span className={`pill ${tone}`}>{label}</span>;
}

function Updates({ device }: { device: Device }) {
  const count = device.system?.pending_updates;
  return count == null ? <span className="muted">{t("common.noData")}</span>
    : <strong className={count ? "amber" : "mint"}>{count}</strong>;
}

function ByDevice({ fleet, now, busy, block, submit, cancel, client, latest, hash, go }: Actions & {
  client: Client; latest: Map<string, Rollout>; hash: string; go: (hash: string) => void;
}) {
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const devices = byUpdates(fleet.devices);
  // The order changes with every report. The device shown first must not change with it.
  const [first] = useState(devices[0].name);
  const details = useRef<HTMLElement>(null);
  const device = devices.find(d => `#updates/${d.name}` === hash) ?? devices.find(d => d.name === first) ?? devices[0];
  const policy = device.maintenance;
  const trusted = !!policy && "public_key" in policy && policy.public_key.toLowerCase() === fleet.rollout_key?.toLowerCase();
  const job = latest.get(device.name);
  const reason = block(device);
  const mode = fleet.profiles.devices[device.name]?.mode;
  const link = `#device/${encodeURIComponent(device.name)}`;
  return (
    <div className="inspector">
      <div>
        {devices.length > 5 && <div className="search">
          <Search /><input type="search" aria-label={t("updates.findDevice")} placeholder={t("updates.findDevice")}
            value={query} onChange={e => setQuery(e.target.value)} />
        </div>}
        <div className="inspector-list">
          {devices.filter(d => d.name.toLowerCase().includes(needle)).map(d => (
            <div className="inspector-row updates-row" key={d.name}>
              <button className="device" aria-pressed={d === device} onClick={() => { go(`#updates/${d.name}`); reveal(details.current); }}>
                <span className="glyph"><DeviceIcon device={d} />
                  <span className={"dot " + (d.connection === "online" ? "mint" : "muted")} /></span>
                <span className="grow"><strong>{d.name}</strong><small>{d.system?.os || connectionLabels[d.connection]}</small></span>
                {active(latest.get(d.name)) ? <Status job={latest.get(d.name)!} /> : <Updates device={d} />}
              </button>
            </div>
          ))}
        </div>
      </div>
      <section ref={details} className="box inspector-detail" aria-labelledby="updated-device">
        <div className="spread">
          <div>
            <h2 id="updated-device">{device.name}</h2>
            <small>{device.system?.os || device.platform || "—"} · {connectionLabels[device.connection]} · <a href={link}>{t("devices.viewDetails")}</a></small>
          </div>
          {fleet.admin && <button className="primary" disabled={busy || !!reason} onClick={() => void submit([device.name])}>
            {t("updates.all")}</button>}
        </div>
        {fleet.admin && reason && !active(job) && <p className="amber">{reason}
          {device.paired && mode !== "auto" && <> · <a href={`${link}/settings`}>{t("main.settings")}</a></>}</p>}
        {job && <div className="updates-job">
          <Status job={job} />
          <span>{t("updates.job", { id: job.id })} · {range(job)}{job.snapshot != null && ` · Snapper #${job.snapshot}`}</span>
          {job.status === "pending" && cancel && <button className="outline" disabled={busy} onClick={() => cancel(job)}>{t("updates.cancel")}</button>}
          {job.status === "pending" && device.connection !== "online" && <small>{t("updates.waitsForDevice")}</small>}
          {job.status === "failed" && fleet.admin && <a href={`${link}/problems`}>{t("main.problems")}</a>}
        </div>}
        {device.platform === "windows" && <p>{t("rollouts.windowsAllWingetAndChocolatey")}</p>}
        {fleet.admin && !reason && <Schedule key={device.name} fleet={fleet} now={now} devices={[device.name]} disabled={busy}
          submit={period => void submit([device.name], period)} />}
        {fleet.admin && device.paired && device.platform !== "windows" && !trusted && <Enable device={device} fleet={fleet} />}
        <Pending key={`list ${device.name}`} device={device} fleet={fleet} client={client} />
      </section>
    </div>
  );
}

/** The packages with an available update, from the latest report. */
function Pending({ device, fleet, client }: { device: Device; fleet: Fleet; client: Client }) {
  const [query, setQuery] = useState("");
  const [source, setSource] = useState<keyof ReturnType<typeof sources> | "">("");
  const [vulnerable, setVulnerable] = useState(false);
  const result = useReport(device.paired ? device.name : "", client?.inventory, fleet.revision, device.last_seen);
  if (!device.paired) return null;
  if (!result) return <p role="status">{t("common.loading")}</p>;
  if (!result.report) return <p role="alert">{t("inventory.couldNotLoadTheReportReopen")}</p>;
  const all = result.report.inventory?.filter(item => item.update) ?? [];
  if (!all.length) return <p>{device.system?.pending_updates === 0 ? t("updates.none") : t("updates.unknown")}</p>;
  const labels = sources();
  // A chosen source stays listed after its last update, or the filter could not be reset.
  const found = [...new Set([...all.map(item => item.source), ...(source ? [source] : [])])];
  const needle = query.trim().toLowerCase();
  const rows = all.filter(item => item.name.toLowerCase().includes(needle) &&
    (!source || item.source === source) && (!vulnerable || item.vulnerable));
  return (
    <>
      <div className="row updates-filters">
        <div className="search grow"><Search /><input type="search" aria-label={t("common.searchPackages")}
          placeholder={t("common.searchPackages")} value={query} onChange={e => setQuery(e.target.value)} /></div>
        {(source || found.length > 1) && <select aria-label={t("inventory.source")} value={source} onChange={e => setSource(e.target.value as typeof source)}>
          <option value="">{t("inventory.allSources")}</option>
          {found.map(id => <option key={id} value={id}>{labels[id]}</option>)}
        </select>}
        {(vulnerable || all.some(item => item.vulnerable)) && <label className="flex">
          <input type="checkbox" checked={vulnerable} onChange={e => setVulnerable(e.target.checked)} />{t("updates.vulnerableOnly")}</label>}
      </div>
      <ul className="updates-list">
        {rows.map(item => (
          <li key={`${item.source}:${item.name}`}>
            <span><code>{item.name}</code><small>{labels[item.source]}</small></span>
            <span><code>{item.version || "—"} → <b>{item.update}</b></code>
              {item.vulnerable && <small className="danger">{t("packages.knownVulnerability")}</small>}</span>
          </li>
        ))}
        {!rows.length && <li>{t("common.noResults")}</li>}
      </ul>
    </>
  );
}

function Enable({ device, fleet }: { device: Device; fleet: Fleet }) {
  return (
    <details>
      <summary>{t("rollouts.howDoIEnableCentral")}</summary>
      {fleet.rollout_key ? <>
        <p>{t("rollouts.onAPairedDeviceRun")}</p>
        <CopyCommand command={`packmesh-agent trust-rollouts ${window.location.origin} ${device.name}`}
          label={t("rollouts.copyFor", { name: device.name })} />
        <p>{t("rollouts.duringPairingTheAgentDownloads")}</p>
        <CopyCommand command={fleet.rollout_key} label={t("rollouts.copyKey")} />
        <p>{t("rollouts.afterConfirmingEnableAutoMode")}</p>
      </> : <p>{t("rollouts.anAdministratorMustConfigurePackmesh")}</p>}
    </details>
  );
}

function Many({ fleet, now, busy, block, submit }: Actions) {
  const [selected, setSelected] = useState<string[]>([]);
  const send = async (period?: Period) => { if (await submit(selected, period)) setSelected([]); };
  // A selected device stays in the main list even if it becomes blocked.
  const isBlocked = (d: Device) => !selected.includes(d.name) && !!block(d);
  const devices = byUpdates(fleet.devices);
  const ready = devices.filter(d => !isBlocked(d));
  const blocked = devices.filter(isBlocked);
  const reasons = new Map<string, number>();
  for (const d of blocked) reasons.set(block(d)!, (reasons.get(block(d)!) ?? 0) + 1);
  const target = (d: Device) => {
    const checked = selected.includes(d.name);
    const reason = block(d);
    const mode = fleet.profiles.devices[d.name]?.mode;
    const w = d.maintenance;
    return (
      <label className="rollout-target" key={d.name}>
        <input type="checkbox" checked={checked} disabled={!!reason && !checked}
          onChange={e => setSelected(e.target.checked ? [...selected, d.name] : selected.filter(n => n !== d.name))} />
        <span><strong>{d.name}</strong> · {upgradeLabel(d.platform)} · {mode ? modeLabels[mode] : t("rollouts.noModeSet")}</span>
        <span>
          <span>{t("rollouts.toUpdate")} <Updates device={d} /></span>
          {reason && <small className="amber">{reason}</small>}
          {w && !("public_key" in w) && <small>{w.ends <= now ? t("rollouts.past") : w.starts > now ? t("rollouts.upcoming") : t("rollouts.active")} · {range(w)}</small>}
          {d.next_window && <small>{t("rollouts.groupWindow")}: {range({ starts: d.next_window[0], ends: d.next_window[1] })}</small>}
        </span>
      </label>
    );
  };
  const none = busy || !selected.length;
  return (
    <section className="box pad">
      <p>{t("updates.independent")}</p>
      <fieldset disabled={busy}>
        {ready.map(target)}
        {!!blocked.length && <details open={!ready.length}>
          <summary>{t("rollouts.unavailableNow")} ({blocked.length})
            <small> · {[...reasons].map(([reason, count]) => reasons.size > 1 ? `${reason} (${count})` : reason).join(" · ")}</small>
          </summary>
          {blocked.map(target)}
        </details>}
      </fieldset>
      <div className="row updates-actions">
        <button type="button" className="primary" disabled={none} onClick={() => void send()}>
          {t("updates.selected", { count: selected.length })}</button>
        {!!selected.length && <button type="button" className="outline" onClick={() => setSelected([])}>{t("common.clearSelection")}</button>}
      </div>
      <p>{t("rollouts.nowMeansTheUpgradeStarts")}</p>
      <Schedule fleet={fleet} now={now} devices={selected} disabled={none} submit={period => void send(period)} />
    </section>
  );
}

function History({ jobs, busy, cancel }: { jobs?: Rollout[]; busy: boolean; cancel?: (job: Rollout) => void }) {
  return (
    <section className="box">
      <div className="boxhead"><h2>{t("rollouts.recentUpgrades")}</h2></div>
      {!jobs && <p className="pad">{t("common.loading")}</p>}
      {jobs?.length === 0 && <p className="empty">{t("rollouts.noRollouts")}</p>}
      {/* Active jobs first: a schedule for next week can be older than fifty others. */}
      {jobs && [...jobs.filter(active), ...jobs.filter(job => !active(job)).slice(0, 50)].map(job => (
        <div className="updates-job" key={`${job.id} ${job.device}`}>
          <Status job={job} />
          <span><strong>{job.device}</strong> · {t("updates.job", { id: job.id })}
            <small>{range(job)}{job.snapshot != null && ` · Snapper #${job.snapshot}`}</small></span>
          {job.status === "pending" && cancel && <button className="outline" disabled={busy} onClick={() => cancel(job)}>{t("updates.cancel")}</button>}
        </div>
      ))}
    </section>
  );
}
