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
      <p>{t(
        "Nieudane instalacje i inne błędy agenta z końcówką wyniku instalatora. Wymaga agenta 0.18.0 lub nowszego. Agent, który nie może połączyć się z serwerem, nic tu nie wyśle.",
        "Failed installs and other agent errors, with the end of the installer output. Requires agent 0.18.0 or later. An agent that cannot reach the server cannot send anything here.",
      )}</p>
      {error && <p role="alert">{error}</p>}
      {!rows && !error && <p role="status">{t("Wczytywanie…", "Loading…")}</p>}
      {rows?.length === 0 && <p>{t("Agent nie zgłosił problemów.", "The agent has not reported any problems.")}</p>}
      {rows?.map(row => (
        <div className="group change problem" key={row.summary}>
          <strong>{row.summary}</strong>{" "}
          <span className={`pill ${row.current ? "amber" : "muted"}`}>
            {row.current ? t("Aktualny", "Current") : t("Nie powtórzył się w ostatnim raporcie", "Not in the latest report")}
          </span>
          <br />
          <small className="muted">
            {t("Ostatnio", "Last")}: {ago(row.last_at)}
            {row.count > 1 && ` · ${t("Wystąpienia", "Occurrences")}: ${row.count} · ${t("Pierwszy raz", "First")}: ${ago(row.first_at)}`}
          </small>
          {row.details && (
            <details>
              <summary>{t("Szczegóły", "Details")}</summary>
              <pre tabIndex={0}>{row.details}</pre>
            </details>
          )}
        </div>
      ))}
    </section>
  );
}
