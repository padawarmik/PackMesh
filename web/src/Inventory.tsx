import { t, locale } from "./i18n.ts";
import { useEffect, useMemo, useState } from "react";
import { Search, X } from "lucide-react";
import { ask } from "./Confirm";
import { validate, type Fleet, type Profiles } from "./profiles";
import {
  compareInstalled,
  removalBlock,
  unmanagedKeys,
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
  remove?: (item: Installed) => void;
  publish: (draft: () => Profiles) => void;
  /** Start with the packages that have an update. */
  updates?: boolean;
};
export const sources = () => ({
  winget: "WinGet",
  choco: "Chocolatey",
  registry: t("Rejestr Windows · tylko odczyt", "Windows registry · read only"),
  apt: "APT · Debian / Ubuntu",
  pacman: "Pacman",
  foreign: t("Obce (AUR lub lokalne)", "Foreign (AUR or local)"),
  flatpak: t("Flatpak użytkownika", "User Flatpak"),
});

function useReport(name: string, load: Props["load"], revision: number, seen?: number | null) {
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
  }, [name, load, revision, seen]);
  return result?.name === name ? result : undefined;
}
function Summary({ name, report }: { name: string; report: Report }) {
  return (
    <p>
      <strong>{name}</strong> ·{" "}
      {report.inventory === null
        ? t("Brak danych", "No data")
        : t(`Pakiety: ${report.inventory.length}`, `Packages: ${report.inventory.length}`)}{" "}
      · {t("Ostatni kontakt:", "Last seen:")}{" "}
      {report.last_seen === null
        ? t("nigdy", "never")
        : new Date(report.last_seen * 1000).toLocaleString(locale())}
      {report.inventory === null && (
        <>
          <br />
          {t(
            "Sprawdź, czy agent ma wersję 0.2.0 lub nowszą i czy ostatnia synchronizacja się powiodła.",
            "Check that the agent is version 0.2.0 or later and that the last sync succeeded.",
          )}
        </>
      )}
    </p>
  );
}
function Version({ item, report }: { item?: Installed; report: Report }) {
  return item ? (
    <span>
      <code>{item.version || "—"}</code>
      {item.update && <small>{t("Aktualizacja:", "Update:")} {item.update}</small>}
      {item.vulnerable && <small className="amber">{t("Znana podatność", "Known vulnerability")}</small>}
      <small>{sources()[item.source]} · {item.dependency ? t("Zależność", "Dependency") : t("Jawnie", "Explicit")}</small>
    </span>
  ) : report.inventory === null ? (
    <span className="muted">{t("Brak danych", "No data")}</span>
  ) : (
    <span className="amber">{t("Brak", "Missing")}</span>
  );
}
export function Inventory(props: Props) {
  const { name, load, fleet } = props;
  const [peer, setPeer] = useState("");
  const seen = (id: string) => fleet.devices.find((d) => d.name === id)?.last_seen;
  const first = useReport(name, load, fleet.revision, seen(name)),
    second = useReport(peer, load, fleet.revision, seen(peer));
  const others = fleet.devices.filter((d) => d.name !== name && d.paired);
  return (
    <section className="inventory">
      {!!others.length && (
        <label className="row">
          {t("Porównaj z", "Compare with")}{" "}
          <select
            aria-label={t("Porównaj z", "Compare with")}
            value={peer}
            onChange={(e) => setPeer(e.target.value)}
          >
            <option value="">{t("Bez porównania", "No comparison")}</option>
            {others.map((d) => (
              <option key={d.name}>{d.name}</option>
            ))}
          </select>
        </label>
      )}
      {peer &&
        (!second ? (
          <p role="status">{t("Pobieranie porównania…", "Loading comparison…")}</p>
        ) : (
          !second.report && (
            <p role="alert">{t("Nie udało się pobrać raportu dla", "Could not load the report for")} {peer}.</p>
          )
        ))}
      {!first ? (
        <p role="status">{t("Pobieranie raportu…", "Loading report…")}</p>
      ) : !first.report ? (
        <p role="alert">{t("Nie udało się pobrać raportu. Otwórz kartę ponownie.", "Could not load the report. Reopen the tab.")}</p>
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
  remove,
  updates = false,
  peer,
  first,
  second,
}: Props & { peer: string; first: Report; second?: Report }) {
  const [query, setQuery] = useState("");
  const [source, setSource] = useState("");
  const [reason, setReason] = useState("");
  const [diff, setDiff] = useState(false);
  const [outside, setOutside] = useState(false);
  const [pending, setPending] = useState(updates);
  const updatable = useMemo(() => first.inventory?.filter(item => item.update).length ?? 0, [first]);
  const unmanaged = useMemo(() => unmanagedKeys(first), [first]);
  const [limit, setLimit] = useState(100);
  const [selection, setSelection] = useState(new Map<string, Installed>());
  const [preset, setPreset] = useState("");
  const common = useMemo(() => first.inventory && second?.inventory
    ? explicitSelection(first.inventory, second.inventory) : null, [first, second]);
  const rows = useMemo(
    () => compareInstalled(first.inventory, second?.inventory ?? null),
    [first, second],
  );
  const block = removalBlock(fleet, name, first.last_seen);
  const needle = query.trim().toLowerCase();
  const comparable =
    !!second && second.inventory !== null && first.inventory !== null;
  const hits = rows.filter(
    row => matchesFilter(row, source, reason) &&
      row.item.name.toLowerCase().includes(needle) &&
      (!outside || unmanaged.has(row.key)) &&
      (!pending || !!row.left?.update) &&
      (!comparable || !diff || row.difference !== "same"),
  );
  return (
    <>
      <Summary name={name} report={first} />
      {second && <Summary name={peer} report={second} />}
      <div className="row">
        {!!first.inventory?.some((item) => !item.dependency && item.source !== "registry") && (
          <button onClick={() => {
            setPreset(`device:${name}`);
            setSelection(explicitSelection(first.inventory!));
          }}>{t("Importuj wszystkie jawne do profilu", "Import all explicitly installed packages into the profile")}</button>
        )}
        {!!common?.size && (
          <button onClick={() => { setPreset("new"); setSelection(common); }}>
            {t("Zaproponuj grupę ze wspólnych jawnych", "Suggest a group of shared explicitly installed packages")} ({common.size})
          </button>
        )}
      </div>
      {!rows.length ? (
        first.inventory?.length === 0 && <p>{t("Lista pakietów jest pusta.", "The package list is empty.")}</p>
      ) : (
        <>
          <div className="row" onChange={() => setLimit(100)}>
            <div className="search grow">
              <Search />
              <input
                type="search"
                aria-label={t("Szukaj w raporcie", "Search report")}
                placeholder={t("Szukaj pakietu", "Search packages")}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <select
              aria-label={t("Źródło", "Source")}
              value={source}
              onChange={(e) => setSource(e.target.value)}
            >
              <option value="">{t("Wszystkie źródła", "All sources")}</option>
              {Object.entries(sources()).map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
            <select
              aria-label={t("Rodzaj instalacji", "Installation type")}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            >
              <option value="">{t("Wszystkie rodzaje", "All types")}</option>
              <option value="direct">{t("Instalowane jawnie", "Explicitly installed")}</option>
              <option value="dependency">{t("Zależności", "Dependencies")}</option>
            </select>
            {(pending || !!updatable) && (
              <label>
                <input
                  type="checkbox"
                  checked={pending}
                  onChange={(e) => setPending(e.target.checked)}
                />{" "}
                {t("Tylko do aktualizacji", "Updates only")} ({updatable})
              </label>
            )}
            {(outside || !!unmanaged.size) && (
              <label>
                <input
                  type="checkbox"
                  checked={outside}
                  onChange={(e) => setOutside(e.target.checked)}
                />{" "}
                {t("Tylko poza profilem", "Outside the profile only")} ({unmanaged.size})
              </label>
            )}
            {comparable && (
              <label>
                <input
                  type="checkbox"
                  checked={diff}
                  onChange={(e) => setDiff(e.target.checked)}
                />{" "}
                {t("Tylko różnice", "Differences only")}
              </label>
            )}
          </div>
          <p>
            {t(
              `Wyniki: ${hits.length} z ${rows.length} · Wybierasz pakiety z urządzenia ${name}.`,
              `Results: ${hits.length} of ${rows.length} · Selecting packages from ${name}.`,
            )}
          </p>
          {fleet.admin && block.all && <p>{t("Odinstalowanie niedostępne:", "Uninstalling unavailable:")} {block.all}</p>}
          <div
            className="installed-list"
            key={JSON.stringify([source, reason, query, diff, outside, pending])}
          >
            <div className="installed-row muted">
              <span>{t("Pakiet i źródło", "Package and source")}</span>
              <span>{second ? name : t("Wersja", "Version")}</span>
              {second && <span>{peer}</span>}
            </div>
            {hits
              .slice(0, limit)
              .map(({ key, item, left, right, difference }) => (
                <div className="installed-row" key={key}>
                  <label className="flex">
                    <input
                      type="checkbox"
                      disabled={!left || left.source === "registry" || !fleet.admin}
                      checked={selection.has(key)}
                      aria-label={t(`Wybierz ${item.name}`, `Select ${item.name}`)}
                      onChange={(e) => {
                        const next = new Map(selection);
                        if (e.target.checked && left) next.set(key, left);
                        else next.delete(key);
                        setSelection(next);
                      }}
                    />
                    <span>
                      <code>{item.name}</code>
                      {comparable && !left && <small>{t("Brakujący na", "Missing on")} {name}</small>}
                      {comparable && !right && <small>{t("Dodatkowy na", "Extra on")} {name}</small>}
                      {difference === "source" && <small>{t("Różne źródła", "Different sources")}</small>}
                      {difference === "version" && (
                        <small className="amber">{t("Różne wersje", "Different versions")}</small>
                      )}
                    </span>
                  </label>
                  <div className="row">
                    <Version item={left} report={first} />
                    {fleet.admin && !block.all && left && (
                      <button
                        type="button"
                        className="danger"
                        aria-label={t(`Odinstaluj ${left.name}`, `Uninstall ${left.name}`)}
                        title={block.item(left) ?? (remove ? t(`Odinstaluj ${left.name} z ${name}`, `Uninstall ${left.name} from ${name}`)
                          : t("Poczekaj na koniec operacji lub odświeżenie danych.", "Wait until the operation ends or the data is refreshed."))}
                        disabled={!remove || !!block.item(left)}
                        onClick={async () => {
                          if (!left.dependency || await ask(t(
                            `${left.name} zainstalowano automatycznie, razem z innym pakietem. Odinstalować? Jeśli inny pakiet go wymaga, system odmówi.`,
                            `${left.name} was installed automatically with another package. Uninstall it? The system refuses if another package needs it.`,
                          ), t("Odinstaluj", "Uninstall"))) remove?.(left);
                        }}
                      >
                        <X size={16} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                  {second && <Version item={right} report={second} />}
                </div>
              ))}
            {!hits.length && <p>{t("Brak wyników.", "No results.")}</p>}
            {hits.length > limit && (
              <button className="link" onClick={() => setLimit(limit + 100)}>
                {t("Pokaż więcej", "Show more")}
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
  const changes = review?.changes ?? [];
  function preview() {
    try {
      if (!target) throw Error(t("Wybierz cel.", "Select a destination."));
      const result = stage(profiles, destination, items, allowAur, fleet.devices);
      validate(result.draft);
      setReview(result);
      setError("");
    } catch (e) {
      setError(
        e instanceof Error ? e.message : t("Nie udało się przygotować zmian.", "Could not prepare changes."),
      );
    }
  }
  return (
    <div className="destination">
      <div className="row">
        <strong className="grow">{t("Wybrano:", "Selected:")} {items.length}</strong>
        <button className="link" onClick={clear}>
          {t("Wyczyść wybór", "Clear selection")}
        </button>
      </div>
      {review ? (
        <>
          <strong>
            {destination.kind === "device"
              ? t("Dodatkowe pakiety urządzenia", "Additional device packages")
              : destination.kind === "new"
                ? t("Nowa grupa", "New group")
                : t("Grupa", "Group")}
            : {destination.name}
          </strong>
          <p>
            {t("Do dodania:", "To add:")} {review.added.length} · {t("Rewizja bazowa", "Base revision")} #{fleet.revision}
          </p>
          <pre>{review.added.join("\n")}</pre>
          <p>
            {t("Urządzenia:", "Devices:")}{" "}
            {review.affected.join(", ") ||
              t("brak — przypisz grupę w profilu urządzenia", "none — assign the group in a device profile")}
            .
          </p>
          {!!changes.length && <details open>
            <summary>{t("Mapowania i pominięcia według platformy", "Mappings and skipped packages by platform")}</summary>
            <pre>{changes.join("\n")}</pre>
          </details>}
          {!!review.exceptions.length && (
            <p className="amber">
              {t("Wykluczenia zachowują pierwszeństwo:", "Exclusions still take precedence:")}{" "}
              {review.exceptions.join(", ")}
            </p>
          )}
          <p>
            {t(
              "Po publikacji agent zastosuje tryb urządzenia. Tryb automatyczny może instalować aplikacje z Flathub Verified dla użytkownika. Wersje nie są przypinane.",
              "After publication, the agent follows the device mode. Automatic mode can install verified Flathub apps for the user. Versions are not pinned.",
            )}
          </p>
          <div className="row">
            <button onClick={() => setReview(undefined)}>{t("Wróć", "Back")}</button>
            <button
              className="primary"
              onClick={() => publish(() => review.draft)}
            >
              {t("Opublikuj", "Publish")}
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="row" onChange={() => setError("")}>
            <select
              aria-label={t("Dodaj do", "Add to")}
              value={target}
              onChange={(e) => setTarget(e.target.value)}
            >
              <option value="">{t("Dodaj do…", "Add to…")}</option>
              <option value="new">{t("Nowa grupa", "New group")}</option>
              <optgroup label={t("Grupy", "Groups")}>
                {Object.keys(profiles.groups).map((id) => (
                  <option key={id} value={`group:${id}`}>
                    {id}
                  </option>
                ))}
              </optgroup>
              <optgroup label={t("Urządzenia · dodatkowe pakiety", "Devices · additional packages")}>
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
                aria-label={t("Nazwa grupy", "Group name")}
                placeholder={t("Nazwa grupy", "Group name")}
                value={group}
                onChange={(e) => setGroup(e.target.value)}
              />
            )}
            {!!foreign.length && (
              <label className="amber">
                {t(
                  "Pakiety obce mogą pochodzić z AUR lub być lokalne. Nie sprawdzono ich dostępności w AUR:",
                  "Foreign packages may be from the AUR or installed locally. Their availability in the AUR has not been checked:",
                )}{" "}
                {foreign.map((item) => item.name).join(", ")}.<br />
                <input
                  type="checkbox"
                  aria-label={t("Użyj prefiksu aur:", "Use the aur: prefix")}
                  checked={allowAur}
                  onChange={(e) => setAllowAur(e.target.checked)}
                />{" "}
                {t("Użyj prefiksu", "Use the prefix")} <code>aur:</code> {t("dla tych pakietów", "for these packages")}
              </label>
            )}
            <button className="primary" onClick={preview}>
              {t("Sprawdź zmiany", "Review changes")}
            </button>
          </div>
          {error && <p role="alert">{error}</p>}
        </>
      )}
    </div>
  );
}
