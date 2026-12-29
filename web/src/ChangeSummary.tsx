import { draftChanges } from "./draft.ts";
import { t } from "./i18n.ts";
import { validate, type Device, type Profiles } from "./profiles";

const SHOWN = 12;
function Packages({ sign, list }: { sign: string; list: string[] }) {
  return (
    <span className="chips">
      {list.slice(0, SHOWN).map(pkg => <code key={pkg}>{sign}{pkg}</code>)}
      {list.length > SHOWN && <small title={list.slice(SHOWN).join(", ")}>{t("changeSummary.andMore", { count: list.length - SHOWN })}</small>}
    </span>
  );
}

/** Shows the effect of a draft on each device, without asking anything. */
export function ChangeSummary({ title, before, after, reports }: {
  title: string; before: Profiles; after?: Profiles; reports: Device[];
}) {
  let changes;
  try {
    changes = after && draftChanges(before, validate(structuredClone(after)), reports);
  } catch {
    // Publishing reports the exact problem.
  }
  if (!changes) return null;
  const { devices, groups, mappings } = changes;
  return (
    <section className="change-summary" aria-label={title}>
      <h3>{title}</h3>
      {!devices.length && <p>{t("changeSummary.noDeviceChanges")}</p>}
      <ul>
        {devices.map(d => (
          <li key={d.name}>
            <strong>{d.name}</strong>
            {d.state === "new" && <> · {t("changeSummary.newDevice")}</>}
            {d.state === "deleted" && <span className="danger"> · {t("changeSummary.willBeDeletedAndLose")}</span>}
            {!!d.notes.length && <> · {d.notes.join(" · ")}</>}
            {d.unknown && (
              <div><small className="amber">{t("changeSummary.theSystemIsUnknownUntil")}</small></div>
            )}
            {!!d.installs.length && (
              <div>
                <Packages sign="+" list={d.installs} />{" "}
                <small className="amber">{t("changeSummary.installsOnItsOwnIf")}</small>
              </div>
            )}
            {!!d.added.length && (
              <div>
                <Packages sign="+" list={d.added} />{" "}
                <small>{t("changeSummary.notInstalledAutomatically")}</small>
              </div>
            )}
            {!!d.waiting.length && (
              <div>
                <Packages sign="+" list={d.waiting} />{" "}
                <small className="amber">{t("changeSummary.alreadyMissingWillBeInstalled")}</small>
              </div>
            )}
            {!!d.dropped.length && (
              <div>
                <Packages sign="−" list={d.dropped} />{" "}
                <small>{t("changeSummary.leavesTheProfileStaysOn")}</small>
              </div>
            )}
          </li>
        ))}
      </ul>
      {!!groups.length && <p>{t("changeSummary.groups")} {groups.map(g => `${g.name} (${g.notes.join(", ")})`).join(", ")}</p>}
      {mappings && <p>{t("changeSummary.packageNamesForIndividualSystems")}</p>}
    </section>
  );
}
