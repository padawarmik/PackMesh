import { t, locale } from "./i18n.ts";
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
    "agent canary": t("Próbna aktualizacja agenta", "Agent canary update"),
  };
  return `${names[verb] ?? verb}${id ? ` #${id}` : ""}`;
}
function tone(result: Operation["result"]) {
  if (result === "ok" || result === "confirmed") return "mint";
  return ["queued", "running", "selected", "offered"].includes(result) ? "muted" : "danger";
}
const time = (value: string) => new Date(value).toLocaleString(locale(), { dateStyle: "short", timeStyle: "medium" });

export function Operations({ operations }: { operations: Operation[] }) {
  return (
    <section className="box">
      <div className="boxhead"><h2>{t("Ostatnie operacje", "Recent operations")}</h2></div>
      {!operations.length && <p className="empty">{t("Brak operacji.", "No operations.")}</p>}
      {operations.map(op => {
        const color = tone(op.result);
        return (
          <div key={op.id} className="operation">
            <span className={`dot ${color}`} />
            <div>
              <strong>{action(op.action)}{op.canary_version && ` ${op.canary_version}`}</strong>
              <small>{op.device ?? t("Flota", "Fleet")} · {op.actor} · #{op.id}</small>
            </div>
            <span className={`pill ${color}`}>{results[op.result] ?? op.result}</span>
            <time title={[
              op.started_at && `Start: ${time(op.started_at)}`,
              op.finished_at && `${t("Koniec", "End")}: ${time(op.finished_at)}`,
            ].filter(Boolean).join(" · ")}>{time(op.requested_at)}</time>
          </div>
        );
      })}
    </section>
  );
}
