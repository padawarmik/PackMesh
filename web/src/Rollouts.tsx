import { useState } from "react";
import { Conflict, type api, type Rollout } from "./api";
import type { Fleet } from "./profiles";

export function Rollouts({
  client,
  fleet,
}: {
  client: ReturnType<typeof api>;
  fleet: Fleet;
}) {
  const [id, setId] = useState("");
  const [report, setReport] = useState<Rollout>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const eligible = fleet.devices
    .filter((d) => d.paired && fleet.profiles.devices[d.name]?.mode === "auto")
    .map((d) => d.name);

  async function submit(data?: FormData) {
    setError("");
    setBusy(true);
    try {
      let number = Number(id);
      if (data) {
        const devices = String(data.get("devices"))
          .trim()
          .split(/[,\s]+/);
        const starts = Date.parse(String(data.get("starts"))) / 1000;
        const ends = Date.parse(String(data.get("ends"))) / 1000;
        if (
          devices.some((name) => !eligible.includes(name)) ||
          new Set(devices).size !== devices.length
        )
          throw Error("Wybierz sparowane urządzenia Auto bez powtórzeń.");
        if (!(
          ends > starts &&
          ends * 1000 > Date.now() &&
          ends - starts <= 86400
        ))
          throw Error("Wybierz okno do 24 godzin z końcem w przyszłości.");
        if (
          !window.confirm(
            `Pełna aktualizacja systemu (pacman -Syu)\n${[
              devices.slice(0, 1),
              devices.slice(1, 4),
              devices.slice(4),
            ]
              .filter((w) => w.length)
              .map((w, i) => `Fala ${i + 1}: ${w.join(", ")}`)
              .join("\n")}`,
          )
        )
          return;
        number = (await client.schedule({ starts, ends, devices })).id;
        setId(String(number));
      }
      setReport(undefined);
      setReport(await client.rollout(number));
    } catch (e) {
      setError(
        e instanceof Conflict
          ? "Inna aktualizacja jest w toku lub zaplanowana."
          : String(e),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="box controls rollouts">
      <summary>Aktualizacje systemu · 1 → 3 → reszta</summary>
      <p>
        Wymagane lokalne okno serwisowe. Błąd zatrzyma kolejne uruchomienia.
        Dostępne urządzenia Auto: {eligible.join(", ") || "brak"}.
      </p>
      <fieldset disabled={busy}>
        {!!eligible.length && (
          <form
            className="row controls"
            onSubmit={(e) => {
              e.preventDefault();
              void submit(new FormData(e.currentTarget));
            }}
          >
            <label>
              Kolejność urządzeń
              <input name="devices" placeholder="pc1, pc2, pc3" required />
            </label>
            <label>
              Od (czas lokalny){" "}
              <input name="starts" type="datetime-local" required />
            </label>
            <label>
              Do <input name="ends" type="datetime-local" required />
            </label>
            <button className="outline">Zaplanuj -Syu</button>
          </form>
        )}
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <label>
            Numer aktualizacji{" "}
            <input
              type="number"
              min="1"
              required
              value={id}
              onChange={(e) => {
                setId(e.target.value);
                setReport(undefined);
              }}
            />
          </label>
          <button className="outline">Pobierz raport</button>
        </form>
      </fieldset>
      {error && <p role="alert">{error}</p>}
      {report && (
        <>
          <h3>
            #{report.id} · {report.final ? "Raport końcowy" : "W toku"}
          </h3>
          <p>
            {new Date(report.starts * 1000).toLocaleString()} –{" "}
            {new Date(report.ends * 1000).toLocaleString()}
          </p>
          {report.waves.map((w) => (
            <div key={w.wave}>
              <strong>
                Fala {w.wave} · {w.final ? "zakończona" : "otwarta"}
              </strong>
              <ul>
                {w.devices.map((d) => (
                  <li key={d.device}>
                    {d.device}: {d.status}
                    {d.snapshot != null && ` · Snapper #${d.snapshot}`}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </>
      )}
    </details>
  );
}
