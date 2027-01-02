import { useRef, useState } from "react";
import { ArrowUpRight, Check, CircleHelp, Minus, Package, Pencil } from "lucide-react";
import { Card, DeviceIcon, reveal, riskLabel, risks, seen, status } from "./Devices";
import { agentStatus } from "./agent-status";
import { t } from "./i18n";
import { devicePackages } from "./matrix";
import { connectionLabels, modeLabels, outdatedAgent, type Device, type Fleet } from "./profiles";
import "./Inspector.css";

export function Inspector({ fleet, devices, busy, search, edit }: {
  fleet: Fleet;
  devices: Device[];
  busy: boolean;
  search: string;
  edit?: (name: string) => void;
}) {
  const [name, select] = useState<string>();
  const details = useRef<HTMLElement>(null);
  const device = devices.find(d => d.name === name) ?? devices[0];
  const profile = fleet.profiles.devices[device.name];
  const agent = agentStatus(device, fleet.revision);
  const risk = risks(device);
  const packages = [...devicePackages(fleet, device)].map(([pkg, state]) =>
    [pkg, device.connection === "offline" ? "unknown" : state] as const);
  const missing = packages.filter(([, state]) => state === "missing").map(([pkg]) => pkg);
  const known = packages.length > 0 && !packages.some(([, state]) => state === "unknown");
  const installed = packages.length - missing.length;
  const query = search.trim().toLowerCase();
  const matches = (pkg: string) => !!query && pkg.toLowerCase().includes(query);
  packages.sort(([a, x], [b, y]) => Number(matches(b)) - Number(matches(a)) || Number(y === "missing") - Number(x === "missing"));
  return (
    <div className="inspector">
      <div className="inspector-list">
        {devices.map(d => <Card key={d.name} device={d} fleet={fleet} busy={busy}
          selected={d.name === device.name} select={() => { select(d.name); reveal(details.current); }} />)}
      </div>
      <section ref={details} className="box inspector-detail" aria-labelledby="inspected-device">
        <div className="spread">
          <a className="device" href={`#device/${encodeURIComponent(device.name)}`} aria-disabled={busy}
            onClick={e => { if (busy) e.preventDefault(); }} title={t("devices.viewDetails")}>
            <span className="glyph"><DeviceIcon device={device} /></span>
            <div>
              <h2 id="inspected-device">{device.name} <ArrowUpRight /></h2>
              <small>{device.system?.os || device.platform} · {connectionLabels[device.connection]}</small>
            </div>
          </a>
          {edit && <button className="primary" disabled={busy} onClick={() => edit(device.name)}>
            <Pencil /> {t("inspector.changeGroups")}
          </button>}
        </div>
        <div className="inspector-summary">
          {known && <div className="inspector-ring">
            <svg viewBox="0 0 80 80" aria-hidden="true">
              <circle cx="40" cy="40" r="37" pathLength="100" strokeDasharray={`${100 * installed / packages.length} 100`} />
            </svg>
            <strong>{installed}/{packages.length}</strong>
          </div>}
          <div>
            <strong>{!packages.length ? t("devices.emptyProfile") : missing.length
              ? `${t("common.missing")}: ${missing.slice(0, 3).join(", ")}${missing.length > 3 ? ` +${missing.length - 3}` : ""}`
              : status(device, fleet.revision)}</strong>
            <small>{profile.groups.join(" · ") || t("devices.noGroups")} · {modeLabels[profile.mode ?? "read_only"]}</small>
            <small>{device.projected && `${t("devices.basedOnTheLastInventory")} · `}{seen(device)}</small>
          </div>
        </div>
        <div className="row inspector-agent">
          <span className={`pill ${agent.tone}`}>{agent.label}</span>
          {device.agent_version && <small>v{device.agent_version.replace(/^v/, "")}</small>}
          {outdatedAgent(device.agent_version, fleet.server_version) && <small className="amber">{t("devices.outdatedAgent")}</small>}
        </div>
        <p className="inspector-facts">
          {!!risk && <a className="danger" href={`#security/${encodeURIComponent(device.name)}`}>{riskLabel(device, risk)}</a>}
          {edit && !!device.problems && <a className="amber" href={`#device/${encodeURIComponent(device.name)}/problems`}>{t("devices.agentProblems", { count: device.problems })}</a>}
          {!!device.system?.pending_updates && <a href={`#updates/${device.name}`}>{t("rollouts.toUpdate")} {device.system.pending_updates}</a>}
          {!!device.unmanaged && <a href={`#device/${encodeURIComponent(device.name)}/packages`}>{t("devices.outsideProfile")}: {device.unmanaged}</a>}
        </p>
        <h3>{t("common.profilePackages")}</h3>
        {!packages.length && <p>{t("devices.assignAGroupOrPackages")}</p>}
        <ul className="inspector-packages" key={device.name}>
          {packages.map(([pkg, state]) => (
            <li key={pkg} className={matches(pkg) ? "match" : ""}>
              <code><Package />{pkg}</code>
              {state === "unknown" ? <span className="muted"><CircleHelp />{t("common.unknown")}</span>
                : state === "missing" ? <span className="amber"><Minus />{t("common.missing")}</span>
                : <span className="mint"><Check />{t("devices.installed")}</span>}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
