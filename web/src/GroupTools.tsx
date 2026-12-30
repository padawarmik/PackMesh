import { useEffect, useMemo, useState } from "react";
import { t } from "./i18n.ts";
import { unmanagedKeys, compareInstalled, type Installed, type Report } from "./inventory";
import { type Fleet, type Profiles } from "./profiles";
import { commonPackages, groupDraft, suggestGroups } from "./suggest";

type Publish = (draft: () => Profiles) => void;

/** Choose packages for one or more groups, review the result and publish it. */
function Picker({ groups, rest = [], assign, installed, fleet, publish }: {
  groups: Map<string, Installed[]>; rest?: Installed[]; assign: string[];
  installed: Map<string, Installed[]>; fleet: Fleet; publish: Publish;
}) {
  const [skipped, setSkipped] = useState(new Set<string>());
  const [assigned, setAssigned] = useState(false);
  const [aur, setAur] = useState(false);
  const [review, setReview] = useState<ReturnType<typeof groupDraft>>();
  const [error, setError] = useState("");
  // A reviewed draft holds the group names from before a rename.
  const titles = [...groups.keys()].join("\n");
  useEffect(() => setReview(undefined), [titles]);
  const id = (item: Installed) => `${item.source}:${item.name}`;
  const picks = new Map([...groups]
    .map(([name, items]) => [name, items.filter(item => !skipped.has(id(item)))] as const)
    .filter(([, items]) => items.length));
  const foreign = [...picks.values()].flat().filter(item => item.source === "foreign");
  function toggle(items: Installed[], on: boolean) {
    const next = new Set(skipped);
    for (const item of items) if (on) next.delete(id(item)); else next.add(id(item));
    setSkipped(next);
  }
  function preview() {
    try {
      setReview(groupDraft(fleet.profiles, picks, assigned ? assign : [], aur, fleet.devices, installed));
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : t("inventory.couldNotPrepareChanges"));
    }
  }
  if (review) return (
    <div className="destination">
      {review.added.map(([name, names]) => (
        <div key={name}>
          <strong>{t("common.group")}: {name}</strong>
          <pre>{names.join("\n")}</pre>
        </div>
      ))}
      {review.gains.length ? (
        <>
          <p className="amber">{t("groupTools.gains")}</p>
          <pre>{review.gains.map(([name, names]) => `${name}: ${names.join(", ")}`).join("\n")}</pre>
        </>
      ) : <p>{t("groupTools.noGains")}</p>}
      <div className="row">
        <button type="button" onClick={() => setReview(undefined)}>{t("inventory.back")}</button>
        <button type="button" className="primary" onClick={() => publish(() => review.draft)}>{t("common.publish")}</button>
      </div>
    </div>
  );
  return (
    <div className="destination" onChange={() => setError("")}>
      {[...groups].map(([name, items]) => (
        <fieldset className="picks" key={name}>
          <legend>
            <label>
              <input type="checkbox" checked={picks.has(name)} onChange={e => toggle(items, e.target.checked)} />
              <strong>{name}</strong>
            </label>
            {!Object.hasOwn(fleet.profiles.groups, name) && <small> · {t("inventory.newGroup")}</small>}
          </legend>
          {items.map(item => (
            <label key={id(item)}>
              <input type="checkbox" checked={!skipped.has(id(item))} onChange={e => toggle([item], e.target.checked)} />
              <code>{item.name}</code>
            </label>
          ))}
        </fieldset>
      ))}
      {!!rest.length && (
        <details>
          <summary>{t("groupTools.unsorted", { count: rest.length })}</summary>
          <p>{rest.map(item => item.name).join(", ")}</p>
        </details>
      )}
      <p>
        <label>
          <input type="checkbox" checked={assigned} onChange={e => setAssigned(e.target.checked)} />
          {t("groupTools.assignTo", { devices: assign.join(", ") })}
        </label>
      </p>
      {!!foreign.length && (
        <p className="amber">
          <label>
            <input type="checkbox" checked={aur} onChange={e => setAur(e.target.checked)} />
            {t("groupTools.useAur", { packages: foreign.map(item => item.name).join(", ") })}
          </label>
        </p>
      )}
      <button type="button" className="primary" disabled={!picks.size} onClick={preview}>{t("inventory.reviewChanges")}</button>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

/** Explicitly installed packages outside the device's profile, sorted into groups. */
export function outsideProfile(report: Report) {
  const keys = unmanagedKeys(report);
  return compareInstalled(report.inventory, null).filter(row => keys.has(row.key)).map(row => row.item);
}

export function GroupSplit({ name, report, fleet, publish }: {
  name: string; report: Report; fleet: Fleet; publish: Publish;
}) {
  const { groups, rest } = useMemo(() => suggestGroups(outsideProfile(report), fleet.profiles), [report, fleet.profiles]);
  return (
    <section>
      <p>{t("groupTools.splitHelp")}</p>
      <Picker groups={groups} rest={rest} assign={[name]} installed={new Map([[name, report.inventory ?? []]])}
        fleet={fleet} publish={publish} />
    </section>
  );
}

export function CommonGroup({ fleet, load, publish }: {
  fleet: Fleet; load: (name: string) => Promise<Report>; publish: Publish;
}) {
  const devices = fleet.devices.filter(d => d.paired).map(d => d.name);
  const [chosen, setChosen] = useState(devices);
  const [atLeast, setAtLeast] = useState(Math.min(2, devices.length));
  const [name, setName] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [found, setFound] = useState<Map<string, Installed[]>>();
  const items = useMemo(() => found && commonPackages([...found.values()], atLeast), [found, atLeast]);
  async function find() {
    setLoading(true);
    setError("");
    const results = await Promise.allSettled(chosen.map(load));
    const inventories = new Map<string, Installed[]>();
    const failed: string[] = [];
    results.forEach((result, i) => {
      // A device without a report must not look like one without packages.
      if (result.status === "fulfilled" && result.value.inventory) inventories.set(chosen[i], result.value.inventory);
      else failed.push(chosen[i]);
    });
    if (failed.length) setError(t("groupTools.loadFailed", { devices: failed.join(", ") }));
    setFound(failed.length ? undefined : inventories);
    setLoading(false);
  }
  return (
    <section className="box pad inventory">
      <h2>{t("groupTools.common")}</h2>
      <p>{t("groupTools.commonHelp")}</p>
      <div className="row">
        {devices.map(id => (
          <label key={id}>
            <input type="checkbox" checked={chosen.includes(id)} disabled={loading} onChange={e => {
              const next = devices.filter(d => d === id ? e.target.checked : chosen.includes(d));
              setChosen(next);
              setAtLeast(Math.max(1, Math.min(atLeast, next.length)));
              setFound(undefined);
            }} />
            {id}
          </label>
        ))}
      </div>
      <div className="row">
        <label>
          {t("groupTools.atLeast")}{" "}
          <select value={atLeast} onChange={e => setAtLeast(Number(e.target.value))}>
            {chosen.map((_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}
          </select>
        </label>
        <button type="button" className="outline" disabled={loading || !chosen.length} onClick={() => void find()}>
          {loading ? t("common.loading") : t("groupTools.find")}
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {items && !items.length && <p>{t("common.noResults")}</p>}
      {found && !!items?.length && (
        <>
          <label>
            {t("common.groupName")}{" "}
            <input value={name} onChange={e => setName(e.target.value)} />
          </label>
          <Picker key={`${[...found.keys()]} ${atLeast}`} groups={new Map([[name.trim(), items]])}
            assign={[...found.keys()]} installed={found} fleet={fleet} publish={publish} />
        </>
      )}
    </section>
  );
}
