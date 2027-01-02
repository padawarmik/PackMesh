import { t, locale } from "./i18n.ts";
import { useEffect, useRef, useState } from "react";
import type { api, OperationFilter } from "./api";
import { results, type Operation } from "./profiles";

function action(raw: string) {
  const [verb, id] = raw.split(" #");
  const names: Record<string, string> = {
    sync: t("operations.requestedSync"),
    scheduled: t("operations.scheduledSync"),
    cli: t("operations.terminalSync"),
    remove: t("operations.packageUninstall"),
    publish: t("operations.profilesPublished"),
    rollout: t("operations.systemUpgrade"),
    "cancel rollout": t("operations.systemUpgradeCanceled"),
    pair: t("operations.pairing"),
    revoke: t("operations.accessRevoked"),
    "issue code": t("operations.pairingCode"),
    "issue token": t("operations.aiAgentToken"),
    "revoke token": t("operations.aiAgentTokenRevoked"),
    "fetch config": t("operations.configFetch"),
    "replace config": t("operations.configReplace"),
    "agent canary": t("operations.agentCanaryUpdate"),
  };
  return `${names[verb] ?? verb}${id ? ` #${id}` : ""}`;
}
function tone(result: Operation["result"]) {
  if (result === "ok" || result === "confirmed") return "mint";
  return ["queued", "running", "selected", "offered"].includes(result) ? "muted" : "danger";
}
const format = () => new Intl.DateTimeFormat(locale(), { dateStyle: "short", timeStyle: "medium" });
const time = (value: string) => format().format(new Date(value));

const PAGE = 50;

/** Put a refreshed first page in front of older pages that are already loaded. */
export function mergePage(page: Operation[], loaded: Operation[]) {
  const last = page.at(-1);
  // Without an overlap there may be unseen rows in between, so start over.
  if (page.length < PAGE || !last || !loaded.some(op => op.id >= last.id)) return page;
  return [...page, ...loaded.filter(op => op.id < last.id)];
}

/** Join a device's repeated failures, newest first. Rows of other devices may lie in between. */
export function joinFailures(operations: Operation[]) {
  const key = (op: Operation) => JSON.stringify([op.action, op.actor, op.result, op.removal?.name]);
  const groups: Operation[][] = [];
  const latest = new Map<string | null, Operation[]>();
  for (const op of operations) {
    const group = latest.get(op.device);
    if (group && tone(op.result) === "danger" && key(group[0]) === key(op)) group.push(op);
    else {
      groups.push([op]);
      latest.set(op.device, groups.at(-1)!);
    }
  }
  return groups;
}

export function OperationList({ operations, actor = id => id }: {
  operations: Operation[]; actor?: (id: string) => string;
}) {
  return joinFailures(operations).map(group => {
    const op = group[0], first = group.at(-1)!;
    const color = tone(op.result);
    return (
      <div key={op.id} className="operation">
        <span className={`dot ${color}`} />
        <div>
          <strong>{action(op.action)}{op.removal && `: ${op.removal.name}`}{op.canary_version && ` ${op.canary_version}`}</strong>
          <small>{op.device ?? t("operations.fleet")} · {actor(op.actor)} · {first !== op && `#${first.id}–`}#{op.id}</small>
        </div>
        <span className={`pill ${color}`}>{results[op.result] ?? op.result}{first !== op && ` × ${group.length}`}</span>
        <time className={first !== op ? "range" : undefined} title={[
          op.started_at && t("operations.startedAt", { time: time(op.started_at) }),
          op.finished_at && `${t("operations.end")}: ${time(op.finished_at)}`,
        ].filter(Boolean).join(" · ")}>{first === op ? time(op.requested_at)
          : format().formatRange(new Date(first.requested_at), new Date(op.requested_at))}</time>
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
      <option value="">{label}: {t("operations.all")}</option>
      {options.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
    </select>
  );
  return (
    <section className="box">
      <div className="boxhead"><h2>{t("operations.operations")}</h2></div>
      <div className="row operation-filters">
        {select(t("common.device"), "device", devices.map(name => [name, name]))}
        {select(t("operations.type"), "kind", [
          ["sync", t("operations.syncs")],
          ["profiles", t("operations.profilePublications")],
          ["rollouts", t("operations.systemUpgrades")],
          ["packages", t("operations.uninstalls")],
          ["agent", t("operations.agentCanaries")],
          ["access", t("operations.pairingAndAccess")],
        ])}
        {select(t("operations.result"), "status", [
          ["failed", t("operations.failed")],
          ["active", t("common.inProgress")],
          ["ok", t("operations.succeeded")],
        ])}
        <label className="flex">
          <input type="checkbox" checked={!!filter.routine} onChange={e => change({ routine: e.target.checked })} />
          {t("operations.showSuccessfulScheduledSyncs")}
        </label>
      </div>
      {error && <p role="alert">{error}</p>}
      {!list && !error && <p role="status">{t("common.loading")}</p>}
      {list?.rows.length === 0 && <p className="empty">{t("operations.noOperations")}</p>}
      {list && <OperationList operations={list.rows} actor={actor} />}
      {list?.more && (
        <button className="link" disabled={loading} onClick={() => void older(list.rows.at(-1)!.id)}>{t("common.showOlder")}</button>
      )}
    </section>
  );
}
