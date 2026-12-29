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
      <div className="boxhead"><h2>{t("revisions.profileRevisions")}</h2></div>
      {revision === 0 && <p className="empty">{t("revisions.noPublishedRevisions")}</p>}
      {revision > 0 && revisionRows([revision, ...history]).map(({ id, skipped }) => (
        <Fragment key={id}>
          <div className="row group">
            <strong className="grow">{t("common.revision")}{id}</strong>
            {id === revision && <span className="pill mint">{t("revisions.current")}</span>}
            <button disabled={busy} onClick={() => open(id)}>{t("revisions.view")}{id}</button>
          </div>
          {skipped && (
            <p className="group">
              {skipped[0] === skipped[1] ? `#${skipped[0]}` : `#${skipped[0]}–#${skipped[1]}`}:{" "}
              {t("revisions.noSuchRevisionsInThe")}
            </p>
          )}
        </Fragment>
      ))}
      {history.length >= LIMIT && (
        <p className="group">{t("revisions.theListShowsTheLatest", { count: LIMIT })}</p>
      )}
    </section>
  );
}
