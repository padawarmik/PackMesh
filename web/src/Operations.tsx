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
  };
  return `${names[verb] ?? verb}${id ? ` #${id}` : ""}`;
}
const time = (value: string) => new Date(value).toLocaleString(locale(), { dateStyle: "short", timeStyle: "medium" });

export function Operations({ operations }: { operations: Operation[] }) {
  return (
    <section className="box">
      <div className="boxhead"><h2>{t("Ostatnie operacje", "Recent operations")}</h2></div>
      {!operations.length && <p className="empty">{t("Brak operacji.", "No operations.")}</p>}
      {operations.map(op => {
        const tone = op.result === "ok" ? "mint" : op.result === "queued" || op.result === "running" ? "muted" : "danger";
        return (
          <div key={op.id} className="operation">
            <span className={`dot ${tone}`} />
            <div>
              <strong>{action(op.action)}</strong>
              <small>{op.device ?? t("Flota", "Fleet")} · {op.actor} · #{op.id}</small>
            </div>
            <span className={`pill ${tone}`}>{results[op.result]}</span>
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
