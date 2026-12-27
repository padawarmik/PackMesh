import { useEffect, useState } from "react";
import {
  Conflict, rolloutBlock, rolloutPlan, type api, type Rollout, type RolloutSummary,
} from "./api";
import { upgradeLabel, modeLabels, type Device, type Fleet } from "./profiles";
import { t, locale } from "./i18n.ts";
import { CopyCommand } from "./CopyCommand";
import { ask } from "./Confirm";
import "./Rollouts.css";

type Client = ReturnType<typeof api>;
const clock = () => Math.floor(Date.now() / 1000);
const date = (seconds: number) => new Date(seconds * 1000).toLocaleString(locale());
const range = ({ starts, ends }: { starts: number; ends: number }) =>
  `${date(starts)} – ${date(ends)}`;
const wave = (index: number) => index === 0 ? 1 : index < 4 ? 2 : 3;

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
        <label>{t("Dzień", "Day")}
          <select value={day} onChange={e => setDay(e.target.value)}>
            {/* A page left open past midnight keeps the chosen day visible. */}
            {!days.some(d => d.id === day) && <option>{day}</option>}
            {days.map(d => <option key={d.id} value={d.id}>{d.label}</option>)}
          </select>
        </label>
        <label>{t("Od", "From")}<input type="time" required value={start} onChange={e => setStart(e.target.value)} /></label>
        <label>{t("Do", "To")}<input type="time" required value={end} onChange={e => setEnd(e.target.value)} /></label>
        <button className="outline" disabled={disabled}>{t("Zaplanuj aktualizację", "Schedule upgrade")}</button>
      </div>
      {start && end && <p>{t("Termin:", "Scheduled for:")} <strong>{range(period)}</strong> ({Intl.DateTimeFormat().resolvedOptions().timeZone})</p>}
    </form>
  );
}

export function Rollouts({ client, fleet }: { client: Client; fleet: Fleet }) {
  const title = t("Pełna aktualizacja systemu", "Full system upgrade");
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [created, setCreated] = useState<number>();
  const [now, setNow] = useState(clock);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(clock()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  async function submit(period?: { starts: number; ends: number }) {
    setError("");
    try {
      const plan = rolloutPlan(fleet, selected, clock(), period);
      const order = selected.map((name, i) =>
        `${i + 1}. ${name} · ${upgradeLabel(fleet.devices.find(d => d.name === name)?.platform)} · ${t("fala", "wave")} ${wave(i)}`);
      if (!await ask([
        title, range(plan), ...order,
        t("Instalator sprawdzi uprawnienia i termin. Potwierdzasz zlecenie?", "The installer will check permissions and timing. Confirm this rollout?"),
      ].join("\n"), t("Zaplanuj", "Schedule"))) return;
      if (clock() >= plan.ends || (period && clock() > plan.starts))
        throw Error(t("Termin minął. Wybierz nowe okno.", "The scheduled time has passed. Choose a new window."));
      setBusy(true);
      const { id } = await client.schedule(plan);
      setCreated(id);
      setSelected([]);
    } catch (e) {
      setError(e instanceof Conflict ? t("Inna aktualizacja jest w toku lub zaplanowana.", "Another upgrade is in progress or scheduled.") : String(e));
    } finally {
      setBusy(false);
    }
  }

  // A selected device stays in the main list even if it becomes blocked.
  const isBlocked = (d: Device) => !selected.includes(d.name) && !!rolloutBlock(d, fleet.profiles, now, fleet.rollout_key);
  const ready = fleet.devices.filter(d => !isBlocked(d));
  const blocked = fleet.devices.filter(isBlocked);
  const reasons = new Map<string, number>();
  for (const d of blocked) {
    const reason = rolloutBlock(d, fleet.profiles, now, fleet.rollout_key)!;
    reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  }
  const next = groupWindow(fleet.devices, selected);
  const target = (d: Device) => {
    const index = selected.indexOf(d.name);
    const block = rolloutBlock(d, fleet.profiles, now, fleet.rollout_key);
    const mode = fleet.profiles.devices[d.name]?.mode;
    const w = d.maintenance;
    return (
      <label className="rollout-target" key={d.name}>
        <input type="checkbox" checked={index >= 0} disabled={!!block && index < 0}
          onChange={(e) => {
            setError("");
            setSelected(e.target.checked ? [...selected, d.name] : selected.filter(n => n !== d.name));
          }} />
        <span><strong>{d.name}</strong> · {upgradeLabel(d.platform)} · {mode ? modeLabels[mode] : t("Brak trybu", "No mode set")}
          {index >= 0 && <b className="mint"> · #{index + 1} · {t("fala", "wave")} {wave(index)}</b>}
        </span>
        <span>
          {!!d.system?.pending_updates && <a href={`#device/${encodeURIComponent(d.name)}/updates`}>
            {t("Do aktualizacji:", "To update:")} {d.system.pending_updates}</a>}
          {block && <small className="amber">{block}</small>}
          {w && ("public_key" in w ? <small>{t("Termin z panelu", "Scheduled from the dashboard")}</small> : <small>{w.ends <= now ? t("Minione", "Past") : w.starts > now ? t("Przyszłe", "Upcoming") : t("Aktywne", "Active")} · {range(w)}</small>)}
          {d.next_window && <small>{t("Okno grup", "Group window")}: {range({ starts: d.next_window[0], ends: d.next_window[1] })}</small>}
        </span>
      </label>
    );
  };

  return (
    <div className="rollout-page">
      {fleet.admin && <section className="box">
        <h2>{title}</h2>
        <p>{t(
          "Wybierz urządzenia w kolejności aktualizacji. Najpierw ruszy jedno, potem trzy, następnie pozostałe. Błąd zatrzyma kolejne uruchomienia.",
          "Select devices in upgrade order. The first device upgrades alone, followed by the next three, then the rest. A failure stops further upgrades from starting.",
        )}</p>
        <p>{t(
          "W trybie centralnym termin ustalasz tutaj. Urządzenia z lokalnym oknem można aktualizować tylko w jego granicach.",
          "With central management, you set the schedule here. Devices with a local maintenance window can only be upgraded within that window.",
        )}</p>
        {fleet.devices.some(d => d.platform === "windows") && <p>{t(
          "Windows: aktualizowane są wszystkie pakiety WinGet i Chocolatey zainstalowane dla całego komputera, bez Windows Update. Instalator może zamknąć działający program.",
          "Windows: all WinGet and Chocolatey packages installed for the whole computer are upgraded, without Windows Update. An installer may close a running program.",
        )}</p>}
        <details>
          <summary>{t("Jak włączyć zarządzanie centralne?", "How do I enable central management?")}</summary>
          {fleet.rollout_key ? <>
            <p>{t(
              "Podczas parowania agent pobierze klucz publiczny. Porównaj go z poniższym i potwierdź zgodę na pełne aktualizacje systemu przez administratorów serwera.",
              "During pairing, the agent downloads the public key. Compare it with the key below and confirm that server administrators may perform full system upgrades.",
            )}</p>
            <CopyCommand command={fleet.rollout_key} label={t("Kopiuj klucz", "Copy key")} />
            <p>{t(
              "Na już sparowanym urządzeniu uruchom poniższe polecenie jako zwykły użytkownik. Agent 0.8.0 lub nowszy poprosi o sudo. Nie zastąpi istniejącego klucza ani lokalnego okna.",
              "On a paired device, run the command below as a regular user. Agent 0.8.0 or later will prompt for sudo. It will not replace an existing key or local maintenance window.",
            )}</p>
            {fleet.devices.filter(d => d.paired && d.platform !== "windows").map(d => (
              <CopyCommand key={d.name} command={`packmesh-agent trust-rollouts ${window.location.origin} ${d.name}`}
                label={t(`Kopiuj dla ${d.name}`, `Copy for ${d.name}`)} />
            ))}
            <p>{t("Po zatwierdzeniu włącz tryb Auto i poczekaj na kolejny raport agenta.", "After confirming, enable Auto mode and wait for the next agent report.")}</p>
          </> : <p>{t("Administrator musi skonfigurować na serwerze PACKMESH_ROLLOUT_SIGNING_KEY.", "An administrator must configure PACKMESH_ROLLOUT_SIGNING_KEY on the server.")}</p>}
        </details>
        <fieldset disabled={busy}>
          <legend>{t("Urządzenia i sposób planowania", "Devices and scheduling")}</legend>
          {!fleet.devices.length && <p>{t("Brak urządzeń.", "No devices.")}</p>}
          {ready.map(target)}
          {!!blocked.length && <details open={!ready.length}>
            <summary>{t("Niedostępne teraz", "Unavailable now")} ({blocked.length})
              <small> · {[...reasons].map(([reason, count]) => reasons.size > 1 ? `${reason} (${count})` : reason).join(" · ")}</small>
            </summary>
            {blocked.map(target)}
          </details>}
          {!!selected.length && <div className="row">
            <strong>{t("Kolejność:", "Order:")} {selected.join(" → ")}</strong>
            <button type="button" className="outline" onClick={() => { setSelected([]); setError(""); }}>
              {t("Wyczyść wybór", "Clear selection")}
            </button>
          </div>}
          <p>{t(
            "„Teraz” oznacza start przy najbliższym odpytaniu przez agenta, jeśli pozwala na to konfiguracja urządzenia. Zlecenie wygaśnie przy pierwszym zamknięciu okna lub po 24 godzinach.",
            "“Now” means the upgrade starts the next time the agent polls, if the device configuration allows it. The rollout expires when the first window closes or after 24 hours, whichever comes first.",
          )}</p>
          <button type="button" className="primary" disabled={!selected.length} onClick={() => void submit()}>
            {t("Aktualizuj teraz", "Upgrade now")}
          </button>
          <h3>{t("Zaplanuj centralnie", "Schedule centrally")}</h3>
          <p>{t(
            "To jednorazowe zlecenie na wybrany dzień. Okno grupy powtarza się co tydzień, ale tylko ogranicza terminy i niczego nie uruchamia.",
            "This is a one-time job for the chosen day. A group window repeats weekly, but it only limits when upgrades may run and starts nothing.",
          )}</p>
          {next && next.starts > now && <button type="button" className="outline" onClick={() => void submit(next)}>
            {t("Zaplanuj w najbliższym oknie grup:", "Schedule in the next group window:")} {range(next)}
          </button>}
          <ScheduleForm disabled={!selected.length} submit={period => void submit(period)} />
        </fieldset>
        {error && <p role="alert">{error}</p>}
        {created && <p role="status">{t("Przyjęto zlecenie", "Rollout accepted")} #{created}.</p>}
      </section>}
      <History key={created} client={client} />
    </div>
  );
}

function History({ client }: { client: Client }) {
  const statuses: Record<string, string> = {
    pending: t("Oczekuje", "Pending"), running: t("W toku", "In progress"),
    failed: t("Błąd", "Failed"), success: t("Sukces", "Succeeded"),
    skipped: t("Pominięto", "Skipped"), expired: t("Okno wygasło", "Window expired"),
  };
  const [history, setHistory] = useState<RolloutSummary[]>();
  const [selected, setSelected] = useState<number>();
  const [report, setReport] = useState<Rollout>();
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let active = true;
    setError("");
    client.rollouts().then(rows => {
      if (active) setHistory(rows);
    }).catch(e => { if (active) setError(String(e)); });
    return () => { active = false; };
  }, [client, refresh]);
  const id = history?.find(row => row.id === selected)?.id ?? history?.[0]?.id;
  useEffect(() => {
    if (!id) return;
    let active = true;
    setReport(undefined);
    setError("");
    client.rollout(id).then(result => {
      if (active) setReport(result);
    }).catch(e => { if (active) setError(String(e)); });
    return () => { active = false; };
  }, [client, id, refresh]);
  return (
    <section className="box">
      <div className="spread">
        <h2>{t("Ostatnie aktualizacje", "Recent upgrades")}</h2>
        <button className="outline" onClick={() => setRefresh(n => n + 1)}>{t("Odśwież historię", "Refresh history")}</button>
      </div>
      {error && <p role="alert">{error}</p>}
      {!history && !error && <p>{t("Wczytywanie…", "Loading…")}</p>}
      {history?.length === 0 && <p>{t("Brak zleceń.", "No rollouts.")}</p>}
      {id && <select aria-label={t("Wybierz aktualizację", "Select an upgrade")} value={id} onChange={e => setSelected(Number(e.target.value))}>
        {history?.map(row => <option key={row.id} value={row.id}>
          #{row.id} · {date(row.starts)} · {t("urządzeń:", "devices:")} {row.count} · {row.final ? t("Zakończono", "Completed") : t("Zaplanowano / w toku", "Scheduled / in progress")}
        </option>)}
      </select>}
      {report && report.id === id && <>
        <h3>#{report.id} · {report.final ? t("Raport końcowy", "Final report") : t("Zaplanowano / w toku", "Scheduled / in progress")}</h3>
        <p>{range(report)}</p>
        <ol className="waves">{report.waves.map(w => <li key={w.wave} className={w.final ? "done" : ""}>
          <strong>{t("Fala", "Wave")} {w.wave} · {w.final ? t("zakończona", "completed") : t("otwarta", "open")}</strong>
          <ul>{w.devices.map(d => <li key={d.device}>
            <span>{d.device}{d.snapshot != null && <small> · Snapper #{d.snapshot}</small>}</span>
            <span className={`pill ${d.status === "success" ? "mint" : d.status === "failed" ? "danger" : d.status === "expired" ? "amber" : "muted"}`}>{statuses[d.status] ?? d.status}</span>
          </li>)}</ul>
        </li>)}</ol>
      </>}
    </section>
  );
}
