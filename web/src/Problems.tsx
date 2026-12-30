import { useEffect, useState } from "react";
import { t } from "./i18n.ts";
import type { api, Problem } from "./api";
import { ago } from "./Devices";

/** `changed` gets a new value whenever the device reports or fails to. */
export function Problems({ name, changed, load }: {
  name: string; changed: unknown; load: ReturnType<typeof api>["problems"];
}) {
  const [rows, setRows] = useState<Problem[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    load(name).then(list => {
      if (!active) return;
      setRows(list);
      setError("");
    }, e => { if (active) setError(String(e)); });
    return () => { active = false; };
  }, [name, changed, load]);
  return (
    <section>
      <p>{t("problems.failedInstallsAndOtherAgent")}</p>
      {error && <p role="alert">{error}</p>}
      {!rows && !error && <p role="status">{t("common.loading")}</p>}
      {rows?.length === 0 && <p>{t("problems.theAgentHasNotReported")}</p>}
      {rows?.map(row => (
        <div className="group change problem" key={row.summary}>
          <strong>{row.summary}</strong>{" "}
          <span className={`pill ${row.current ? "amber" : "muted"}`}>
            {row.current ? t("problems.current") : t("problems.notInTheLatestReport")}
          </span>
          <br />
          <small className="muted">
            {t("problems.last")}: {ago(row.last_at)}
            {row.count > 1 && ` · ${t("problems.occurrences")}: ${row.count} · ${t("problems.first")}: ${ago(row.first_at)}`}
          </small>
          {row.details && (
            <details>
              <summary>{t("problems.details")}</summary>
              <pre tabIndex={0}>{row.details}</pre>
            </details>
          )}
        </div>
      ))}
    </section>
  );
}
