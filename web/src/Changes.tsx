import { useEffect, useState } from "react";
import { t, locale } from "./i18n.ts";
import type { api } from "./api";
import type { Change } from "./inventory";
import { sources } from "./Inventory";

const PAGE = 100;
type Props = { name: string; seen: number | null; load: ReturnType<typeof api>["changes"] };

export function Changes({ name, seen, load }: Props) {
  const [rows, setRows] = useState<Change[]>();
  // An object, so that requesting the same page again after a failure reruns the effect.
  const [cursor, setCursor] = useState<{ before: number }>();
  const [more, setMore] = useState(false);
  const [error, setError] = useState("");
  // A new report starts again from the latest page.
  useEffect(() => setCursor(undefined), [name, seen]);
  useEffect(() => {
    let active = true;
    load(name, cursor?.before).then(page => {
      if (!active) return;
      setRows(old => cursor === undefined ? page : [...(old ?? []), ...page]);
      setMore(page.length === PAGE);
      setError("");
    }, e => { if (active) setError(String(e)); });
    return () => { active = false; };
  }, [name, seen, load, cursor]);
  return (
    <section>
      <p>{t("changes.differencesBetweenConsecutiveReportsIncluding")}</p>
      {error && <p role="alert">{error}</p>}
      {!rows && !error && <p role="status">{t("common.loading")}</p>}
      {rows?.length === 0 && <p>{t("changes.noChangesRecorded")}</p>}
      {rows?.map(row => (
        <div className="group change" key={row.id}>
          <strong>
            {row.old === null ? t("changes.installed")
              : row.new === null ? t("changes.removed") : t("changes.versionChanged")}
          </strong>{" "}
          <code>{row.name}</code>
          <div>{[row.old, row.new].filter(v => v !== null).map(v => v || "—").join(" → ")}</div>
          <small className="muted">{new Date(row.at).toLocaleString(locale())} · {sources()[row.source]}</small>
        </div>
      ))}
      {more && rows && (
        <button className="link" onClick={() => setCursor({ before: rows.at(-1)!.id })}>{t("common.showOlder")}</button>
      )}
    </section>
  );
}
