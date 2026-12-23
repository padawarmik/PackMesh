import { Fragment } from "react";
import { t } from "./i18n.ts";

const LIMIT = 100; // The server sends this many of the newest revisions.

/** Newest first, with the skipped numbers between neighbours. */
export function revisionRows(ids: number[]) {
  const sorted = [...new Set(ids)].sort((a, b) => b - a);
  return sorted.map((id, i) => {
    const next = sorted[i + 1];
    return { id, skipped: next !== undefined && id - next > 1 ? [next + 1, id - 1] as const : undefined };
  });
}

export function Revisions({ revision, history, busy, open }: {
  revision: number; history: number[]; busy: boolean; open: (id: number) => void;
}) {
  return (
    <section className="box">
      <div className="boxhead"><h2>{t("Rewizje profili", "Profile revisions")}</h2></div>
      {revision === 0 && <p className="empty">{t("Brak opublikowanych rewizji.", "No published revisions.")}</p>}
      {revision > 0 && revisionRows([revision, ...history]).map(({ id, skipped }) => (
        <Fragment key={id}>
          <div className="row group">
            <strong className="grow">{t("Rewizja #", "Revision #")}{id}</strong>
            {id === revision && <span className="pill mint">{t("Aktualna", "Current")}</span>}
            <button disabled={busy} onClick={() => open(id)}>{t("Zobacz #", "View #")}{id}</button>
          </div>
          {skipped && (
            <p className="group">
              {skipped[0] === skipped[1] ? `#${skipped[0]}` : `#${skipped[0]}–#${skipped[1]}`}:{" "}
              {t("brak takich rewizji w bazie. Baza może pominąć numery, na przykład po awaryjnym restarcie.",
                "no such revisions in the database. It can skip numbers, for example after a crash.")}
            </p>
          )}
        </Fragment>
      ))}
      {history.length >= LIMIT && (
        <p className="group">{t(`Lista pokazuje ${LIMIT} najnowszych rewizji.`, `The list shows the latest ${LIMIT} revisions.`)}</p>
      )}
    </section>
  );
}
