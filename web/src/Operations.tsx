import { t, locale } from "./i18n.ts";
import { useEffect, useRef, useState } from "react";
import type { api, OperationFilter } from "./api";
import { results, type Operation } from "./profiles";

function action(raw: string) {
  const [verb, id] = raw.split(" #");
  const names: Record<string, string> = {
    sync: t("Synchronizacja na żądanie", "Requested sync"),
    scheduled: t("Synchronizacja z harmonogramu", "Scheduled sync"),
    cli: t("Synchronizacja z terminala", "Terminal sync"),
    remove: t("Odinstalowanie pakietu", "Package uninstall"),
    publish: t("Publikacja profili", "Profiles published"),
    rollout: t("Aktualizacja systemu", "System upgrade"),
    pair: t("Parowanie", "Pairing"),
    revoke: t("Cofnięcie dostępu", "Access revoked"),
    "issue code": t("Kod parowania", "Pairing code"),
    "issue token": t("Token agenta AI", "AI agent token"),
    "revoke token": t("Unieważnienie tokenu agenta AI", "AI agent token revoked"),
    "agent canary": t("Próbna aktualizacja agenta", "Agent canary update"),
  };
  return `${names[verb] ?? verb}${id ? ` #${id}` : ""}`;
}
function tone(result: Operation["result"]) {
  if (result === "ok" || result === "confirmed") return "mint";
  return ["queued", "running", "selected", "offered"].includes(result) ? "muted" : "danger";
}
const time = (value: string) => new Date(value).toLocaleString(locale(), { dateStyle: "short", timeStyle: "medium" });

const PAGE = 50;

/** Put a refreshed first page in front of older pages that are already loaded. */
export function mergePage(page: Operation[], loaded: Operation[]) {
  const last = page.at(-1);
  // Without an overlap there may be unseen rows in between, so start over.
  if (page.length < PAGE || !last || !loaded.some(op => op.id >= last.id)) return page;
  return [...page, ...loaded.filter(op => op.id < last.id)];
}

export function OperationList({ operations, actor = id => id }: {
  operations: Operation[]; actor?: (id: string) => string;
}) {
  return operations.map(op => {
    const color = tone(op.result);
    return (
      <div key={op.id} className="operation">
        <span className={`dot ${color}`} />
        <div>
          <strong>{action(op.action)}{op.canary_version && ` ${op.canary_version}`}</strong>
          <small>{op.device ?? t("Flota", "Fleet")} · {actor(op.actor)} · #{op.id}</small>
        </div>
        <span className={`pill ${color}`}>{results[op.result] ?? op.result}</span>
        <time title={[
          op.started_at && `Start: ${time(op.started_at)}`,
          op.finished_at && `${t("Koniec", "End")}: ${time(op.finished_at)}`,
        ].filter(Boolean).join(" · ")}>{time(op.requested_at)}</time>
      </div>
    );
  });
}

/** `changed` is any value that gets a new identity whenever the fleet is refreshed. */
export function Operations({ load, devices, changed, actor }: {
  load: ReturnType<typeof api>["operations"]; devices: string[]; changed: unknown;
  actor: (id: string) => string;
}) {
  const [filter, setFilter] = useState<OperationFilter>({});
  const [list, setList] = useState<{ rows: Operation[]; more: boolean }>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  // Identifies the current filter, so a late response for another one is dropped.
  const latest = useRef(filter);
  latest.current = filter;
  useEffect(() => {
    let active = true;
    load(filter).then(page => {
      if (!active) return;
      setList(old => {
        const rows = mergePage(page, old?.rows ?? []);
        return { rows, more: old && rows.length > page.length ? old.more : page.length === PAGE };
      });
      setError("");
    }, e => { if (active) setError(String(e)); });
    return () => { active = false; };
  }, [load, filter, changed]);
  function change(next: OperationFilter) {
    setList(undefined);
    setError("");
    setFilter({ ...filter, ...next });
  }
  async function older(before: number) {
    setLoading(true);
    try {
      const page = await load(filter, before);
      if (latest.current !== filter) return;
      setList(old => old && {
        rows: [...old.rows, ...page.filter(op => op.id < old.rows.at(-1)!.id)],
        more: page.length === PAGE,
      });
      setError("");
    } catch (e) {
      if (latest.current === filter) setError(String(e));
    } finally {
      setLoading(false);
    }
  }
  const select = (label: string, key: "device" | "kind" | "status", options: [string, string][]) => (
    <select aria-label={label} value={filter[key] ?? ""} onChange={e => change({ [key]: e.target.value })}>
      <option value="">{label}: {t("wszystkie", "all")}</option>
      {options.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
    </select>
  );
  return (
    <section className="box">
      <div className="boxhead"><h2>{t("Operacje", "Operations")}</h2></div>
      <div className="row operation-filters">
        {select(t("Urządzenie", "Device"), "device", devices.map(name => [name, name]))}
        {select(t("Rodzaj", "Type"), "kind", [
          ["sync", t("Synchronizacje", "Syncs")],
          ["profiles", t("Publikacje profili", "Profile publications")],
          ["rollouts", t("Aktualizacje systemu", "System upgrades")],
          ["packages", t("Odinstalowania", "Uninstalls")],
          ["agent", t("Próby aktualizacji agenta", "Agent canaries")],
          ["access", t("Parowanie i dostęp", "Pairing and access")],
        ])}
        {select(t("Wynik", "Result"), "status", [
          ["failed", t("Nieudane", "Failed")],
          ["active", t("W toku", "In progress")],
          ["ok", t("Udane", "Succeeded")],
        ])}
        <label className="flex">
          <input type="checkbox" checked={!!filter.routine} onChange={e => change({ routine: e.target.checked })} />
          {t("Pokaż udane synchronizacje z harmonogramu", "Show successful scheduled syncs")}
        </label>
      </div>
      {error && <p role="alert">{error}</p>}
      {!list && !error && <p role="status">{t("Wczytywanie…", "Loading…")}</p>}
      {list?.rows.length === 0 && <p className="empty">{t("Brak operacji.", "No operations.")}</p>}
      {list && <OperationList operations={list.rows} actor={actor} />}
      {list?.more && (
        <button className="link" disabled={loading} onClick={() => void older(list.rows.at(-1)!.id)}>{t("Pokaż starsze", "Show older")}</button>
      )}
    </section>
  );
}
