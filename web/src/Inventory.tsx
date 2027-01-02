import { t, locale } from "./i18n.ts";
import { useEffect, useMemo, useState } from "react";
import { Search, Trash2 } from "lucide-react";
import { ask } from "./Confirm";
import { GroupSplit, outsideProfile } from "./GroupTools";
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
  remove?: (items: Installed[], done?: () => void) => void;
  publish: (draft: () => Profiles) => void;
  /** Start with the packages that have an update. */
  updates?: boolean;
};
export const sources = () => ({
  winget: "WinGet",
  choco: "Chocolatey",
  registry: t("inventory.windowsRegistryReadOnly"),
  apt: "APT · Debian / Ubuntu",
  pacman: "Pacman",
  foreign: t("inventory.foreignAurOrLocal"),
  flatpak: t("inventory.userFlatpak"),
});

export function useReport(name: string, load: Props["load"], revision: number, seen?: number | null) {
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
        ? t("common.noData")
        : t("inventory.packages", { count: report.inventory.length })}{" "}
      · {t("inventory.lastSeen")}{" "}
      {report.last_seen === null
        ? t("inventory.never")
        : new Date(report.last_seen * 1000).toLocaleString(locale())}
      {report.inventory === null && (
        <>
          <br />
          {t("inventory.checkThatTheAgentIs")}
        </>
      )}
    </p>
  );
}
function Version({ item, report }: { item?: Installed; report: Report }) {
  return item ? (
    <span>
      <code>{item.version || "—"}</code>
      {item.update && <small>{t("inventory.update")} {item.update}</small>}
      {item.vulnerable && <small className="amber">{t("inventory.knownVulnerability")}</small>}
      <small>{sources()[item.source]} · {item.dependency ? t("inventory.dependency") : t("inventory.explicit")}</small>
    </span>
  ) : report.inventory === null ? (
    <span className="muted">{t("common.noData")}</span>
  ) : (
    <span className="amber">{t("common.missing")}</span>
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
          {t("common.compareWith")}{" "}
          <select
            aria-label={t("common.compareWith")}
            value={peer}
            onChange={(e) => setPeer(e.target.value)}
          >
            <option value="">{t("inventory.noComparison")}</option>
            {others.map((d) => (
              <option key={d.name}>{d.name}</option>
            ))}
          </select>
        </label>
      )}
      {peer &&
        (!second ? (
          <p role="status">{t("inventory.loadingComparison")}</p>
        ) : (
          !second.report && (
            <p role="alert">{t("inventory.couldNotLoadTheReport")} {peer}.</p>
          )
        ))}
      {!first ? (
        <p role="status">{t("inventory.loadingReport")}</p>
      ) : !first.report ? (
        <p role="alert">{t("inventory.couldNotLoadTheReportReopen")}</p>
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
  const [ignoreVersions, setIgnoreVersions] = useState(false);
  const [outside, setOutside] = useState(false);
  const [pending, setPending] = useState(updates);
  const updatable = useMemo(() => first.inventory?.filter(item => item.update).length ?? 0, [first]);
  const unmanaged = useMemo(() => unmanagedKeys(first), [first]);
  const [limit, setLimit] = useState(100);
  const [selection, setSelection] = useState(new Map<string, Installed>());
  const [preset, setPreset] = useState("");
  const [splitting, setSplitting] = useState(false);
  const sortable = useMemo(() => outsideProfile(first).length, [first]);
  const common = useMemo(() => first.inventory && second?.inventory
    ? explicitSelection(first.inventory, second.inventory) : null, [first, second]);
  const rows = useMemo(
    () => compareInstalled(first.inventory, second?.inventory ?? null, diff && ignoreVersions),
    [first, second, diff, ignoreVersions],
  );
  const block = removalBlock(fleet, name, first.last_seen);
  // The latest versions: the server rejects a package that changed after it was selected.
  const removable = rows.flatMap(({ key, left }) => left && selection.has(key) && !block.item(left) ? [left] : []);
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
          }}>{t("inventory.importAllExplicitlyInstalledPackages")}</button>
        )}
        {!!common?.size && (
          <button onClick={() => { setPreset("new"); setSelection(common); }}>
            {t("inventory.suggestAGroupOfShared")} ({common.size})
          </button>
        )}
        {fleet.admin && !!sortable && (
          <button aria-expanded={splitting} onClick={() => setSplitting(!splitting)}>
            {t("groupTools.split", { count: sortable })}
          </button>
        )}
      </div>
      {splitting && !!sortable && <GroupSplit key={fleet.revision} name={name} report={first} fleet={fleet} publish={publish} />}
      {!rows.length ? (
        first.inventory?.length === 0 && <p>{t("inventory.thePackageListIsEmpty")}</p>
      ) : (
        <>
          <div className="row" onChange={() => setLimit(100)}>
            <div className="search grow">
              <Search />
              <input
                type="search"
                aria-label={t("inventory.searchReport")}
                placeholder={t("common.searchPackages")}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <select
              aria-label={t("inventory.source")}
              value={source}
              onChange={(e) => setSource(e.target.value)}
            >
              <option value="">{t("inventory.allSources")}</option>
              {Object.entries(sources()).map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
            <select
              aria-label={t("inventory.installationType")}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            >
              <option value="">{t("inventory.allTypes")}</option>
              <option value="direct">{t("inventory.explicitlyInstalled")}</option>
              <option value="dependency">{t("inventory.dependencies")}</option>
            </select>
            {(pending || !!updatable) && (
              <label>
                <input
                  type="checkbox"
                  checked={pending}
                  onChange={(e) => setPending(e.target.checked)}
                />{" "}
                {t("common.updatesOnly")} ({updatable})
              </label>
            )}
            {(outside || !!unmanaged.size) && (
              <label>
                <input
                  type="checkbox"
                  checked={outside}
                  onChange={(e) => setOutside(e.target.checked)}
                />{" "}
                {t("inventory.outsideTheProfileOnly")} ({unmanaged.size})
              </label>
            )}
            {comparable && (
              <label>
                <input
                  type="checkbox"
                  checked={diff}
                  onChange={(e) => setDiff(e.target.checked)}
                />{" "}
                {t("inventory.differencesOnly")}
              </label>
            )}
            {comparable && diff && (
              <label>
                <input
                  type="checkbox"
                  checked={ignoreVersions}
                  onChange={(e) => setIgnoreVersions(e.target.checked)}
                />{" "}
                {t("inventory.ignoreVersionDifferences")}
              </label>
            )}
          </div>
          <p>
            {t("inventory.resultsOfSelectingPackagesFrom", { count: hits.length, total: rows.length, device: name })}
          </p>
          {fleet.admin && block.all && <p>{t("inventory.uninstallingUnavailable")} {block.all}</p>}
          <div
            className="installed-list"
            key={JSON.stringify([source, reason, query, diff, ignoreVersions, outside, pending])}
          >
            <div className="installed-row muted">
              <span>{t("inventory.packageAndSource")}</span>
              <span>{second ? name : t("inventory.version")}</span>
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
                      aria-label={t("inventory.select", { name: item.name })}
                      onChange={(e) => {
                        const next = new Map(selection);
                        if (e.target.checked && left) next.set(key, left);
                        else next.delete(key);
                        setSelection(next);
                      }}
                    />
                    <span>
                      <code>{item.name}</code>
                      {comparable && !left && <small>{t("inventory.missingOn")} {name}</small>}
                      {comparable && !right && <small>{t("inventory.extraOn")} {name}</small>}
                      {difference === "source" && <small>{t("inventory.differentSources")}</small>}
                      {difference === "version" && (
                        <small className="amber">{t("inventory.differentVersions")}</small>
                      )}
                    </span>
                  </label>
                  <div className="row">
                    <Version item={left} report={first} />
                    {fleet.admin && !block.all && left && (
                      <button
                        type="button"
                        className="danger"
                        aria-label={t("inventory.uninstallPackage", { name: left.name })}
                        title={block.item(left) ?? (remove ? t("inventory.uninstallFrom", { name: left.name, device: name })
                          : t("inventory.waitUntilTheOperationEnds"))}
                        disabled={!remove || !!block.item(left)}
                        onClick={async () => {
                          const question = left.dependency
                            ? t("inventory.wasInstalledAutomaticallyWithAnother", { name: left.name })
                            : t("inventory.uninstallConfirm", { name: left.name, device: name });
                          if (await ask(question, t("inventory.uninstall"), true)) remove?.([left]);
                        }}
                      >
                        <Trash2 aria-hidden="true" />
                      </button>
                    )}
                  </div>
                  {second && <Version item={right} report={second} />}
                </div>
              ))}
            {!hits.length && <p>{t("common.noResults")}</p>}
            {hits.length > limit && (
              <button className="link" onClick={() => setLimit(limit + 100)}>
                {t("inventory.showMore")}
              </button>
            )}
          </div>
          {fleet.admin && removable.length > 1 && (
            <button type="button" className="danger" disabled={!remove || removable.length > 50}
              title={removable.length > 50 ? t("inventory.uninstallAtMost50") : undefined}
              onClick={async () => {
                const packages = removable.map(item => item.name).join(", ");
                if (await ask(t("inventory.uninstallSelectedConfirm", { packages, device: name }), t("inventory.uninstall"), true))
                  remove?.(removable, () => setSelection(new Map()));
              }}>
              {t("inventory.uninstallSelected", { count: removable.length, total: selection.size })}
            </button>
          )}
          {fleet.admin && !!selection.size && (
            <Destination
              initialTarget={preset}
              key={JSON.stringify([fleet.revision, preset, ...selection.keys()])}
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
      if (!target) throw Error(t("inventory.selectADestination"));
      const result = stage(profiles, destination, items, allowAur, fleet.devices);
      validate(result.draft);
      setReview(result);
      setError("");
    } catch (e) {
      setError(
        e instanceof Error ? e.message : t("inventory.couldNotPrepareChanges"),
      );
    }
  }
  return (
    <div className="destination">
      <div className="row">
        <strong className="grow">{t("inventory.selected")} {items.length}</strong>
        <button className="link" onClick={clear}>
          {t("common.clearSelection")}
        </button>
      </div>
      {review ? (
        <>
          <strong>
            {destination.kind === "device"
              ? t("inventory.additionalDevicePackages")
              : destination.kind === "new"
                ? t("inventory.newGroup")
                : t("common.group")}
            : {destination.name}
          </strong>
          <p>
            {t("inventory.toAdd")} {review.added.length} · {t("inventory.baseRevision")} #{fleet.revision}
          </p>
          <pre>{review.added.join("\n")}</pre>
          <p>
            {t("inventory.devices")}{" "}
            {review.affected.join(", ") ||
              t("inventory.noneAssignTheGroupIn")}
            .
          </p>
          {!!changes.length && <details open>
            <summary>{t("inventory.mappingsAndSkippedPackagesBy")}</summary>
            <pre>{changes.join("\n")}</pre>
          </details>}
          {!!review.exceptions.length && (
            <p className="amber">
              {t("inventory.exclusionsStillTakePrecedence")}{" "}
              {review.exceptions.join(", ")}
            </p>
          )}
          <p>
            {t("inventory.afterPublicationTheAgentFollows")}
          </p>
          <div className="row">
            <button onClick={() => setReview(undefined)}>{t("inventory.back")}</button>
            <button
              className="primary"
              onClick={() => publish(() => review.draft)}
            >
              {t("common.publish")}
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="row" onChange={() => setError("")}>
            <select
              aria-label={t("inventory.addTo")}
              value={target}
              onChange={(e) => setTarget(e.target.value)}
            >
              <option value="">{t("inventory.addToPlaceholder")}</option>
              <option value="new">{t("inventory.newGroup")}</option>
              <optgroup label={t("common.groups")}>
                {Object.keys(profiles.groups).map((id) => (
                  <option key={id} value={`group:${id}`}>
                    {id}
                  </option>
                ))}
              </optgroup>
              <optgroup label={t("inventory.devicesAdditionalPackages")}>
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
                aria-label={t("common.groupName")}
                placeholder={t("common.groupName")}
                value={group}
                onChange={(e) => setGroup(e.target.value)}
              />
            )}
            {!!foreign.length && (
              <label className="amber">
                {t("inventory.foreignPackagesMayBeFrom")}{" "}
                {foreign.map((item) => item.name).join(", ")}.<br />
                <input
                  type="checkbox"
                  aria-label={t("inventory.useTheAurPrefix")}
                  checked={allowAur}
                  onChange={(e) => setAllowAur(e.target.checked)}
                />{" "}
                {t("inventory.useThePrefix")} <code>aur:</code> {t("inventory.forThesePackages")}
              </label>
            )}
            <button className="primary" onClick={preview}>
              {t("inventory.reviewChanges")}
            </button>
          </div>
          {error && <p role="alert">{error}</p>}
        </>
      )}
    </div>
  );
}
