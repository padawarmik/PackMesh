import { useEffect, useMemo, useState } from "react";
import { Search } from "lucide-react";
import { validate, type Fleet, type Profiles } from "./profiles";
import {
  compareInstalled,
  matchesFilter,
  explicitSelection,
  stage,
  type Report,
  type Installed,
  type Target,
} from "./inventory";

type Props = {
  name: string;
  fleet: Fleet;
  load: (name: string) => Promise<Report>;
  publish: (draft: () => Profiles) => void;
};
const sources = {
  apt: "APT · Debian / Ubuntu",
  pacman: "Pacman",
  foreign: "Obce (AUR lub lokalne)",
  flatpak: "Flatpak użytkownika",
};

function useReport(name: string, load: Props["load"], seen?: number | null) {
  const [result, setResult] = useState<{ name: string; report?: Report }>();
  useEffect(() => {
    if (!name) return;
    let active = true;
    load(name).then(
      (report) => {
        if (active) setResult({ name, report });
      },
      () => {
        if (active) setResult({ name });
      },
    );
    return () => {
      active = false;
    };
  }, [name, load, seen]);
  return result?.name === name ? result : undefined;
}
function Summary({ name, report }: { name: string; report: Report }) {
  return (
    <p>
      <strong>{name}</strong> ·{" "}
      {report.inventory === null
        ? "Brak danych"
        : `Pakiety: ${report.inventory.length}`}{" "}
      · Ostatni kontakt:{" "}
      {report.last_seen === null
        ? "nigdy"
        : new Date(report.last_seen * 1000).toLocaleString("pl-PL")}
      {report.inventory === null && (
        <>
          <br />
          Sprawdź, czy agent ma wersję 0.2.0 lub nowszą i czy ostatnia synchronizacja się powiodła.
        </>
      )}
    </p>
  );
}
function Version({ item, report }: { item?: Installed; report: Report }) {
  return item ? (
    <span>
      <code>{item.version || "—"}</code>
      {item.update && <small>Aktualizacja: {item.update}</small>}
      {item.vulnerable && <small className="amber">Znana podatność</small>}
      <small>{sources[item.source]} · {item.dependency ? "Zależność" : "Jawnie"}</small>
    </span>
  ) : report.inventory === null ? (
    <span className="muted">Brak danych</span>
  ) : (
    <span className="amber">Brak</span>
  );
}
export function Inventory(props: Props) {
  const { name, load, fleet } = props;
  const [peer, setPeer] = useState("");
  const seen = (id: string) => fleet.devices.find((d) => d.name === id)?.last_seen;
  const first = useReport(name, load, seen(name)),
    second = useReport(peer, load, seen(peer));
  const others = fleet.devices.filter((d) => d.name !== name && d.paired);
  return (
    <section className="inventory">
      {!!others.length && (
        <label className="row">
          Porównaj z{" "}
          <select
            aria-label="Porównaj z"
            value={peer}
            onChange={(e) => setPeer(e.target.value)}
          >
            <option value="">Bez porównania</option>
            {others.map((d) => (
              <option key={d.name}>{d.name}</option>
            ))}
          </select>
        </label>
      )}
      {peer &&
        (!second ? (
          <p role="status">Pobieranie porównania…</p>
        ) : (
          !second.report && (
            <p role="alert">Nie udało się pobrać raportu dla {peer}.</p>
          )
        ))}
      {!first ? (
        <p role="status">Pobieranie raportu…</p>
      ) : !first.report ? (
        <p role="alert">Nie udało się pobrać raportu. Otwórz kartę ponownie.</p>
      ) : (
        <Packages
          {...props}
          peer={peer}
          first={first.report}
          second={second?.report}
        />
      )}
    </section>
  );
}
function Packages({
  name,
  fleet,
  publish,
  peer,
  first,
  second,
}: Props & { peer: string; first: Report; second?: Report }) {
  const [query, setQuery] = useState("");
  const [source, setSource] = useState("");
  const [reason, setReason] = useState("");
  const [diff, setDiff] = useState(false);
  const [limit, setLimit] = useState(100);
  const [selection, setSelection] = useState(new Map<string, Installed>());
  const [preset, setPreset] = useState("");
  const common = useMemo(() => first.inventory && second?.inventory
    ? explicitSelection(first.inventory, second.inventory) : null, [first, second]);
  const rows = useMemo(
    () => compareInstalled(first.inventory, second?.inventory ?? null),
    [first, second],
  );
  const needle = query.trim().toLowerCase();
  const comparable =
    !!second && second.inventory !== null && first.inventory !== null;
  const hits = rows.filter(
    row => matchesFilter(row, source, reason) &&
      row.item.name.toLowerCase().includes(needle) &&
      (!comparable || !diff || row.difference !== "same"),
  );
  return (
    <>
      <Summary name={name} report={first} />
      {second && <Summary name={peer} report={second} />}
      <div className="row">
        {!!first.inventory?.some((item) => !item.dependency) && (
          <button onClick={() => {
            setPreset(`device:${name}`);
            setSelection(explicitSelection(first.inventory!));
          }}>Importuj wszystkie jawne do profilu</button>
        )}
        {!!common?.size && (
          <button onClick={() => { setPreset("new"); setSelection(common); }}>
            Zaproponuj grupę ze wspólnych jawnych ({common.size})
          </button>
        )}
      </div>
      {!rows.length ? (
        first.inventory?.length === 0 && <p>Lista pakietów jest pusta.</p>
      ) : (
        <>
          <div className="row" onChange={() => setLimit(100)}>
            <div className="search grow">
              <Search />
              <input
                type="search"
                aria-label="Szukaj w raporcie"
                placeholder="Szukaj pakietu"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <select
              aria-label="Źródło"
              value={source}
              onChange={(e) => setSource(e.target.value)}
            >
              <option value="">Wszystkie źródła</option>
              {Object.entries(sources).map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
            <select
              aria-label="Rodzaj instalacji"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            >
              <option value="">Wszystkie rodzaje</option>
              <option value="direct">Instalowane jawnie</option>
              <option value="dependency">Zależności</option>
            </select>
            {comparable && (
              <label>
                <input
                  type="checkbox"
                  checked={diff}
                  onChange={(e) => setDiff(e.target.checked)}
                />{" "}
                Tylko różnice
              </label>
            )}
          </div>
          <p>
            Wyniki: {hits.length} z {rows.length} · Wybierasz pakiety z
            urządzenia {name}.
          </p>
          <div
            className="installed-list"
            key={JSON.stringify([source, reason, query, diff])}
          >
            <div className="installed-row muted">
              <span>Pakiet i źródło</span>
              <span>{second ? name : "Wersja"}</span>
              {second && <span>{peer}</span>}
            </div>
            {hits
              .slice(0, limit)
              .map(({ key, item, left, right, difference }) => (
                <div className="installed-row" key={key}>
                  <label className="flex">
                    <input
                      type="checkbox"
                      disabled={!left || !fleet.admin}
                      checked={selection.has(key)}
                      aria-label={`Wybierz ${item.name}`}
                      onChange={(e) => {
                        const next = new Map(selection);
                        if (e.target.checked && left) next.set(key, left);
                        else next.delete(key);
                        setSelection(next);
                      }}
                    />
                    <span>
                      <code>{item.name}</code>
                      {comparable && !left && <small>Brakujący na {name}</small>}
                      {comparable && !right && <small>Dodatkowy na {name}</small>}
                      {difference === "source" && <small>Różne źródła</small>}
                      {difference === "version" && (
                        <small className="amber">Różne wersje</small>
                      )}
                    </span>
                  </label>
                  <Version item={left} report={first} />
                  {second && <Version item={right} report={second} />}
                </div>
              ))}
            {!hits.length && <p>Brak wyników.</p>}
            {hits.length > limit && (
              <button className="link" onClick={() => setLimit(limit + 100)}>
                Pokaż więcej
              </button>
            )}
          </div>
          {fleet.admin && !!selection.size && (
            <Destination
              initialTarget={preset}
              key={JSON.stringify([preset, ...selection.keys()])}
              items={[...selection.values()]}
              clear={() => { setPreset(""); setSelection(new Map()); }}
              fleet={fleet}
              name={name}
              publish={publish}
            />
          )}
        </>
      )}
    </>
  );
}
function Destination({
  name,
  fleet,
  publish,
  items,
  clear,
  initialTarget,
}: Pick<Props, "name" | "fleet" | "publish"> & {
  initialTarget: string;
  items: Installed[];
  clear: () => void;
}) {
  const [target, setTarget] = useState(initialTarget);
  const [group, setGroup] = useState("");
  const [allowAur, setAllowAur] = useState(false);
  const [review, setReview] = useState<ReturnType<typeof stage>>();
  const [error, setError] = useState("");
  const { profiles } = fleet;
  const foreign = items.filter((item) => item.source === "foreign");
  const destination: Target =
    target === "new"
      ? { kind: "new", name: group.trim() }
      : target.startsWith("group:")
        ? { kind: "group", name: target.slice(6) }
        : { kind: "device", name: target.slice(7) };
  function preview() {
    try {
      if (!target) throw Error("Wybierz cel.");
      const result = stage(profiles, destination, items, allowAur, fleet.devices);
      validate(result.draft);
      setReview(result);
      setError("");
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Nie udało się przygotować zmian.",
      );
    }
  }
  return (
    <div className="destination">
      <div className="row">
        <strong className="grow">Wybrano: {items.length}</strong>
        <button className="link" onClick={clear}>
          Wyczyść wybór
        </button>
      </div>
      {review ? (
        <>
          <strong>
            {destination.kind === "device"
              ? "Dodatkowe pakiety urządzenia"
              : destination.kind === "new"
                ? "Nowa grupa"
                : "Grupa"}
            : {destination.name}
          </strong>
          <p>
            Do dodania: {review.added.length} · Rewizja bazowa #{fleet.revision}
          </p>
          <pre>{review.added.join("\n")}</pre>
          <p>
            Urządzenia:{" "}
            {review.affected.join(", ") ||
              "brak — przypisz grupę w profilu urządzenia"}
            .
          </p>
          {!!review.changes.length && <details open>
            <summary>Mapowania i pominięcia według platformy</summary>
            <pre>{review.changes.join("\n")}</pre>
          </details>}
          {!!review.exceptions.length && (
            <p className="amber">
              Wykluczenia zachowują pierwszeństwo:{" "}
              {review.exceptions.join(", ")}
            </p>
          )}
          <p>
            Po publikacji agent zastosuje tryb urządzenia. Tryb automatyczny
            może instalować aplikacje z Flathub Verified dla użytkownika.
            Wersje nie są przypinane.
          </p>
          <div className="row">
            <button onClick={() => setReview(undefined)}>Wróć</button>
            <button
              className="primary"
              onClick={() => publish(() => review.draft)}
            >
              Opublikuj
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="row" onChange={() => setError("")}>
            <select
              aria-label="Dodaj do"
              value={target}
              onChange={(e) => setTarget(e.target.value)}
            >
              <option value="">Dodaj do…</option>
              <option value="new">Nowa grupa</option>
              <optgroup label="Grupy">
                {Object.keys(profiles.groups).map((id) => (
                  <option key={id} value={`group:${id}`}>
                    {id}
                  </option>
                ))}
              </optgroup>
              <optgroup label="Urządzenia · dodatkowe pakiety">
                {Object.keys(profiles.devices)
                  .filter((id) => id !== name || initialTarget === `device:${name}`)
                  .map((id) => (
                    <option key={id} value={`device:${id}`}>
                      {id}
                    </option>
                  ))}
              </optgroup>
            </select>
            {target === "new" && (
              <input
                aria-label="Nazwa grupy"
                placeholder="Nazwa grupy"
                value={group}
                onChange={(e) => setGroup(e.target.value)}
              />
            )}
            {!!foreign.length && (
              <label className="amber">
                Pakiety obce mogą pochodzić z AUR lub być lokalne. Nie
                sprawdzono ich dostępności w AUR:{" "}
                {foreign.map((item) => item.name).join(", ")}.<br />
                <input
                  type="checkbox"
                  aria-label="Użyj prefiksu aur:"
                  checked={allowAur}
                  onChange={(e) => setAllowAur(e.target.checked)}
                />{" "}
                Użyj prefiksu <code>aur:</code> dla tych pakietów
              </label>
            )}
            <button className="primary" onClick={preview}>
              Sprawdź zmiany
            </button>
          </div>
          {error && <p role="alert">{error}</p>}
        </>
      )}
    </div>
  );
}
