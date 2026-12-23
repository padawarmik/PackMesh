import { Clock, Layers, MonitorSmartphone, ShieldCheck } from "lucide-react";
import { t } from "./i18n.ts";
import { dayLabels, type Profiles } from "./profiles";

export function Groups({ profiles, admin, busy, edit }: {
  profiles: Profiles; admin: boolean; busy: boolean; edit: (name: string) => void;
}) {
  const groups = Object.entries(profiles.groups);
  if (!groups.length) return <section className="box empty">{t("Brak grup.", "No groups.")}</section>;
  return (
    <div className="group-grid">
      {groups.map(([name, packages]) => {
        const members = Object.keys(profiles.devices).filter(id => profiles.devices[id].groups.includes(name));
        const w = profiles.maintenance?.[name];
        return (
          <section className="box pad group-card" key={name}>
            <div className="spread">
              <h2><Layers /> {name}</h2>
              {admin && (
                <button className="outline" disabled={busy} onClick={() => edit(name)}>{t("Edytuj", "Edit")}</button>
              )}
            </div>
            <div className="chips">
              {packages.map(pkg => <code key={pkg}>{pkg}</code>)}
              {!packages.length && <small>{t("Brak pakietów", "No packages")}</small>}
            </div>
            <footer>
              <span title={members.join(", ")}>
                <MonitorSmartphone /> {members.length ? members.join(", ") : t("Nieprzypisana do urządzeń", "Not assigned to any device")}
              </span>
              {w && (
                <span title={w.timezone}>
                  <Clock /> {w.days.map(d => dayLabels[d as keyof typeof dayLabels]).join(", ")} {w.start}–{w.end}
                </span>
              )}
              {profiles.security_checks?.includes(name) && (
                <span><ShieldCheck /> {t("Kontrola bezpieczeństwa włączona", "Security checks on")}</span>
              )}
            </footer>
          </section>
        );
      })}
    </div>
  );
}
