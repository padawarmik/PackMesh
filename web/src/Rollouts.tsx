import { useEffect, useState } from "react";
import {
  Conflict, rolloutBlock, rolloutPlan, type api, type Rollout, type RolloutSummary,
} from "./api";
import { upgradeLabel, modeLabels, type Fleet } from "./profiles";
import "./Rollouts.css";

type Client = ReturnType<typeof api>;
const clock = () => Math.floor(Date.now() / 1000);
const date = (seconds: number) => new Date(seconds * 1000).toLocaleString("pl-PL");
const range = ({ starts, ends }: { starts: number; ends: number }) =>
  `${date(starts)} – ${date(ends)}`;
const wave = (index: number) => index === 0 ? 1 : index < 4 ? 2 : 3;
const statuses: Record<string, string> = {
  pending: "Oczekuje", running: "W toku", failed: "Błąd", success: "Sukces",
  skipped: "Pominięto", expired: "Okno wygasło",
};

export function Rollouts({ client, fleet }: { client: Client; fleet: Fleet }) {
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
        `${i + 1}. ${name} · ${upgradeLabel(fleet.devices.find(d => d.name === name)?.platform)} · fala ${wave(i)}`);
      if (!window.confirm([
        "Pełna aktualizacja systemu", range(plan), ...order,
        "Instalator sprawdzi uprawnienia i termin. Potwierdzasz zlecenie?",
      ].join("\n"))) return;
      if (clock() >= plan.ends || (period && clock() > plan.starts))
        throw Error("Termin minął. Wybierz nowe okno.");
      setBusy(true);
      const { id } = await client.schedule(plan);
      setCreated(id);
      setSelected([]);
    } catch (e) {
      setError(e instanceof Conflict ? "Inna aktualizacja jest w toku lub zaplanowana." : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rollout-page">
      {fleet.admin && <section className="box">
        <h2>Pełna aktualizacja systemu</h2>
        <p>Wybierz urządzenia w kolejności aktualizacji. Najpierw ruszy jedno, potem trzy,
          następnie pozostałe. Błąd zatrzyma kolejne uruchomienia.</p>
        <p>W trybie centralnym termin ustalasz tutaj. Urządzenia z lokalnym oknem można
          aktualizować tylko w jego granicach.</p>
        <details>
          <summary>Jak włączyć zarządzanie centralne?</summary>
          {fleet.rollout_key ? <>
            <p>Podczas parowania agent pobierze klucz publiczny. Porównaj go z poniższym
              i potwierdź zgodę na pełne aktualizacje systemu przez administratorów serwera.</p>
            <code className="apply-command">{fleet.rollout_key}</code>
            <p>Na już sparowanym urządzeniu uruchom poniższe polecenie jako zwykły użytkownik.
              Agent 0.8.0 lub nowszy poprosi o sudo. Nie zastąpi istniejącego klucza ani lokalnego okna.</p>
            {fleet.devices.filter(d => d.paired).map(d => (
              <code className="apply-command" key={d.name}>packmesh-agent trust-rollouts {window.location.origin} {d.name}</code>
            ))}
            <p>Po zatwierdzeniu włącz tryb Auto i poczekaj na kolejny raport agenta.</p>
          </> : <p>Administrator musi skonfigurować na serwerze PACKMESH_ROLLOUT_SIGNING_KEY.</p>}
        </details>
        <fieldset disabled={busy}>
          <legend>Urządzenia i sposób planowania</legend>
          {!fleet.devices.length && <p>Brak urządzeń.</p>}
          {fleet.devices.map((d) => {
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
                <span><strong>{d.name}</strong> · {upgradeLabel(d.platform)} · {mode ? modeLabels[mode] : "Brak trybu"}
                  {index >= 0 && <b className="mint"> · #{index + 1} · fala {wave(index)}</b>}
                </span>
                <span>
                  {block && <strong className="amber">{block}</strong>}
                  {w && ("public_key" in w ? <small>Termin z panelu</small> : <small>{w.ends <= now ? "Minione" : w.starts > now ? "Przyszłe" : "Aktywne"} · {range(w)}</small>)}
                </span>
              </label>
            );
          })}
          {!!selected.length && <div className="row">
            <strong>Kolejność: {selected.join(" → ")}</strong>
            <button type="button" className="outline" onClick={() => { setSelected([]); setError(""); }}>
              Wyczyść wybór
            </button>
          </div>}
          <p>„Teraz” oznacza start przy najbliższym odpytaniu przez agenta, jeśli pozwala na to konfiguracja urządzenia.
            Zlecenie wygaśnie przy pierwszym zamknięciu okna lub po 24 godzinach.</p>
          <button type="button" className="primary" disabled={!selected.length} onClick={() => void submit()}>
            Aktualizuj teraz
          </button>
          <h3>Zaplanuj centralnie</h3>
          <p>Wybierz okres do 24 godzin. Uwzględnij lokalne ograniczenia wybranych urządzeń. Daty w czasie lokalnym przeglądarki.</p>
          <form className="row" onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            void submit({
              starts: Date.parse(String(data.get("starts"))) / 1000,
              ends: Date.parse(String(data.get("ends"))) / 1000,
            });
          }}>
            <label>Od<input name="starts" type="datetime-local" required /></label>
            <label>Do<input name="ends" type="datetime-local" required /></label>
            <button className="outline" disabled={!selected.length}>Zaplanuj aktualizację</button>
          </form>
        </fieldset>
        {error && <p role="alert">{error}</p>}
        {created && <p role="status">Przyjęto zlecenie #{created}.</p>}
      </section>}
      <History key={created} client={client} />
    </div>
  );
}

function History({ client }: { client: Client }) {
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
      <div className="row">
        <h2>Ostatnie aktualizacje</h2>
        <button className="outline" onClick={() => setRefresh(n => n + 1)}>Odśwież historię</button>
      </div>
      {error && <p role="alert">{error}</p>}
      {!history && !error && <p>Wczytywanie…</p>}
      {history?.length === 0 && <p>Brak zleceń.</p>}
      {id && <select aria-label="Wybierz aktualizację" value={id} onChange={e => setSelected(Number(e.target.value))}>
        {history?.map(row => <option key={row.id} value={row.id}>
          #{row.id} · {date(row.starts)} · urządzeń: {row.count} · {row.final ? "Zakończono" : "Zaplanowano / w toku"}
        </option>)}
      </select>}
      {report && report.id === id && <>
        <h3>#{report.id} · {report.final ? "Raport końcowy" : "Zaplanowano / w toku"}</h3>
        <p>{range(report)}</p>
        {report.waves.map(w => <div key={w.wave}>
          <strong>Fala {w.wave} · {w.final ? "zakończona" : "otwarta"}</strong>
          <ul>{w.devices.map(d => <li key={d.device}>
            {d.device}: {statuses[d.status] ?? d.status}
            {d.snapshot != null && ` · Snapper #${d.snapshot}`}
          </li>)}</ul>
        </div>)}
      </>}
    </section>
  );
}
