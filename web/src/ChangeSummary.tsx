import { draftChanges } from "./draft.ts";
import { t } from "./i18n.ts";
import { validate, type Device, type Profiles } from "./profiles";

const SHOWN = 12;
function Packages({ sign, list }: { sign: string; list: string[] }) {
  return (
    <span className="chips">
      {list.slice(0, SHOWN).map(pkg => <code key={pkg}>{sign}{pkg}</code>)}
      {list.length > SHOWN && <small title={list.slice(SHOWN).join(", ")}>{t(`i ${list.length - SHOWN} więcej`, `and ${list.length - SHOWN} more`)}</small>}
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
      {!devices.length && <p>{t("Żadne urządzenie się nie zmieni.", "No device changes.")}</p>}
      <ul>
        {devices.map(d => (
          <li key={d.name}>
            <strong>{d.name}</strong>
            {d.state === "new" && <> · {t("nowe urządzenie", "new device")}</>}
            {d.state === "deleted" && <span className="danger"> · {t("zostanie usunięte i straci dostęp", "will be deleted and lose access")}</span>}
            {!!d.notes.length && <> · {d.notes.join(" · ")}</>}
            {d.unknown && (
              <div><small className="amber">{t(
                "System nieznany przed pierwszym raportem. Pakiety pokazano jak dla Archa.",
                "The system is unknown until the first report. Packages are shown as for Arch.",
              )}</small></div>
            )}
            {!!d.installs.length && (
              <div>
                <Packages sign="+" list={d.installs} />{" "}
                <small className="amber">{t("zainstaluje się samo, jeśli brakuje", "installs on its own if missing")}</small>
              </div>
            )}
            {!!d.added.length && (
              <div>
                <Packages sign="+" list={d.added} />{" "}
                <small>{t("bez automatycznej instalacji", "not installed automatically")}</small>
              </div>
            )}
            {!!d.waiting.length && (
              <div>
                <Packages sign="+" list={d.waiting} />{" "}
                <small className="amber">{t("brakuje już teraz, też się zainstaluje", "already missing, will be installed too")}</small>
              </div>
            )}
            {!!d.dropped.length && (
              <div>
                <Packages sign="−" list={d.dropped} />{" "}
                <small>{t("zniknie z profilu, zostanie na urządzeniu", "leaves the profile, stays on the device")}</small>
              </div>
            )}
          </li>
        ))}
      </ul>
      {!!groups.length && <p>{t("Grupy:", "Groups:")} {groups.map(g => `${g.name} (${g.notes.join(", ")})`).join(", ")}</p>}
      {mappings && <p>{t("Zmienią się nazwy pakietów dla poszczególnych systemów.", "Package names for individual systems change.")}</p>}
    </section>
  );
}
