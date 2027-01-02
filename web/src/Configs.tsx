import { FileCog, Layers, MonitorSmartphone, Upload } from "lucide-react";
import { useRef, useState } from "react";
import type { ConfigDraft } from "./api";
import { ask } from "./Confirm";
import { ChangeSummary } from "./ChangeSummary";
import { ago } from "./Devices";
import { t } from "./i18n.ts";
import { lineDiff } from "./line-diff.ts";
import { useUnsaved } from "./unsaved";
import { assignedConfigs, setConfig, syncsConfigs, type ConfigAction, type Device, type Fleet, type Profiles } from "./profiles";

export type ConfigPanel = { kind: "config"; app?: string; proposal?: ConfigDraft & { device: string } };

const states = {
  get ok() { return t("configs.synced"); },
  get pending() { return t("configs.pending"); },
  get conflict() { return t("configs.conflict"); },
  get failed() { return t("configs.failed"); },
};

type Request = (device: string, app: string, action: ConfigAction) => void;

/** The same rule as on the server and in the agent: an administrator controls files only in Auto. */
function controllable(d: Device, profiles: Profiles) {
  return d.paired && syncsConfigs(d) && profiles.devices[d.name]?.mode === "auto";
}
const syncing = (d: Device) => !!d.operation && !d.operation.finished_at && d.operation.result !== "queued";

function DeviceState({ device: d, app, fleet, busy, request }: {
  device: Device; app: string; fleet: Fleet; busy: boolean; request: Request;
}) {
  const state = d.revision === fleet.revision ? d.configs?.[app] : undefined;
  const label = d.platform === "windows" ? t("configs.notOnWindows")
    : d.agent_version && !syncsConfigs(d) ? t("configs.requiresAgent")
    : state ? states[state] : t("configs.waiting");
  const disabled = busy || syncing(d) || !!d.config_requests?.[app];
  return (
    <>
      <div>
        <dt><a href={`#device/${encodeURIComponent(d.name)}`}>{d.name}</a></dt>
        <dd className={state === "conflict" || state === "failed" ? "amber" : ""}>{label}</dd>
      </div>
      {state === "conflict" && fleet.admin && (controllable(d, fleet.profiles)
        ? <div className="row config-conflict">
          <button className="outline" disabled={disabled} onClick={() => request(d.name, app, "fetch")}>{t("configs.fetchLocal")}</button>
          <button className="outline" disabled={disabled} onClick={async () => {
            if (await ask(t("configs.replaceQuestion", { app, device: d.name }), t("configs.replace"), true)) request(d.name, app, "replace");
          }}>{t("configs.replace")}</button>
        </div>
        : <small>{t("configs.autoOnly")}</small>)}
    </>
  );
}

function Fetch({ fleet, busy, request }: { fleet: Fleet; busy: boolean; request: Request }) {
  const sources = fleet.devices.filter(d => controllable(d, fleet.profiles));
  const [chosen, setChosen] = useState("");
  const [app, setApp] = useState("");
  // Never switch to another device on its own.
  const device = chosen ? sources.find(d => d.name === chosen) : undefined;
  return (
    <section className="box pad config-fetch">
      <h2>{t("configs.fetchTitle")}</h2>
      <p>{t("configs.fetchHelp")}</p>
      {sources.length ? (
        <form className="row" autoComplete="off" onSubmit={e => { e.preventDefault(); if (device) { request(device.name, app, "fetch"); setApp(""); } }}>
          <select aria-label={t("common.device")} required value={device?.name ?? ""} onChange={e => setChosen(e.target.value)}>
            <option value="">{t("configs.chooseDevice")}</option>
            {sources.map(d => <option key={d.name}>{d.name}</option>)}
          </select>
          <input className="grow" value={app} required pattern="[A-Za-z0-9_\-]+" placeholder="kitty"
            aria-label={t("configs.directory")} title={t("configs.directory")} onChange={e => setApp(e.target.value)} />
          <button className="primary" disabled={busy || (!!device && syncing(device))}>{t("configs.fetch")}</button>
        </form>
      ) : <p className="amber">{t("configs.noSource")}</p>}
      <small>{t("configs.autoOnly")}</small>
    </section>
  );
}

export function Configs({ fleet, busy, edit, review, reject, request, cancel }: {
  fleet: Fleet; busy: boolean; edit: (app: string) => void; request: Request;
  review: (device: string, app: string) => void; reject: (device: string, app: string) => void;
  cancel: (device: string, app: string) => void;
}) {
  const { profiles, devices, admin } = fleet;
  const configs = Object.entries(profiles.configs ?? {});
  const drafts = devices.flatMap(d => (d.drafts ?? []).map(app => ({ device: d.name, app })));
  const requests = devices.flatMap(d => Object.entries(d.config_requests ?? {}).map(([app, r]) => ({ device: d.name, app, ...r })));
  return (
    <>
      {admin && <Fetch fleet={fleet} busy={busy} request={request} />}
      {admin && !!(drafts.length + requests.length) && (
        <section className="box pad config-proposals">
          <h2>{t("configs.proposals")}</h2>
          {requests.map(({ device, app, action, error }) => (
            <div className="row token" key={`request/${device}/${app}`}>
              <div className="grow">
                <strong>{app}</strong><small>{device}</small>
                <small className={error ? "amber" : ""}>
                  {error ? `${t("configs.requestFailed")}: ${error}` : action === "fetch" ? t("configs.fetching") : t("configs.replacing")}
                </small>
              </div>
              <button className="outline" disabled={busy} onClick={() => cancel(device, app)}>{error ? t("main.close") : t("common.cancel")}</button>
            </div>
          ))}
          {drafts.map(({ device, app }) => (
            <div className="row token" key={`${device}/${app}`}>
              <div className="grow"><strong>{app}</strong><small>{device}</small></div>
              <button className="danger" disabled={busy} onClick={async () => {
                if (await ask(t("configs.rejectQuestion", { app, device }), t("configs.reject"), true)) reject(device, app);
              }}>{t("configs.reject")}</button>
              <button className="primary" disabled={busy} onClick={() => review(device, app)}>{t("configs.review")}</button>
            </div>
          ))}
        </section>
      )}
      {!configs.length && <section className="box empty">{t("configs.none")}</section>}
      <div className="group-grid">
        {configs.map(([app, config]) => {
          const assigned = devices.filter(d => assignedConfigs(profiles, d.name).some(([id]) => id === app));
          return (
            <section className="box pad group-card" key={app}>
              <div className="spread">
                <h2><FileCog /> {app}</h2>
                {admin && <button className="outline" disabled={busy} onClick={() => edit(app)}>{t("groups.edit")}</button>}
              </div>
              <div className="chips">{Object.keys(config.files).map(path => <code key={path}>{path}</code>)}</div>
              <footer>
                {!!config.groups?.length && <span><Layers /> {config.groups.join(", ")}</span>}
                {!!config.devices?.length && <span><MonitorSmartphone /> {config.devices.join(", ")}</span>}
                {config.source && <span><Upload /> {t("configs.publishedBy", { device: config.source })}</span>}
                {!assigned.length && <span>{t("groups.notAssignedToAnyDevice")}</span>}
              </footer>
              {!!assigned.length && <dl>{assigned.map(d =>
                <DeviceState key={d.name} device={d} app={app} fleet={fleet} busy={busy} request={request} />)}</dl>}
            </section>
          );
        })}
      </div>
    </>
  );
}

function Diff({ before, after }: { before: string; after: string }) {
  return (
    <pre className="diff" tabIndex={0}>
      {lineDiff(before, after).map((line, i) => "skipped" in line
        ? <span key={i} className="muted">{t("configs.unchangedLines", { count: line.skipped })}</span>
        : <span key={i} className={line.sign === "+" ? "added" : line.sign === "-" ? "removed" : undefined}>{line.sign} {line.text}</span>)}
    </pre>
  );
}

function Targets({ label, names, chosen, change }: {
  label: string; names: string[]; chosen: string[]; change: (names: string[]) => void;
}) {
  return (
    <>
      <h3>{label}</h3>
      <div className="row choices">
        {names.map(name => (
          <label key={name}>
            <input type="checkbox" name={label} value={name} checked={chosen.includes(name)}
              onChange={e => change(names.filter(id => id === name ? e.target.checked : chosen.includes(id)))} />
            {name}
          </label>
        ))}
        {!names.length && t("profileForm.none")}
      </div>
    </>
  );
}

export function ConfigForm({ panel, profiles, reports, publish }: {
  panel: ConfigPanel; profiles: Profiles; reports: Device[]; publish: (draft: () => Profiles) => void;
}) {
  const { proposal } = panel;
  const saved = panel.app ? profiles.configs?.[panel.app] : undefined;
  const published = saved?.files ?? {};
  const [app, setApp] = useState(panel.app ?? "");
  const [files, setFiles] = useState(proposal?.files ?? published);
  const [groups, setGroups] = useState(saved?.groups ?? []);
  const [devices, setDevices] = useState(saved ? saved.devices ?? [] : proposal ? [proposal.device] : []);
  const [chosenSource, setSource] = useState(saved?.source ?? "");
  const sources = Object.entries(profiles.devices).filter(([name, d]) => d.mode === "auto" &&
    (devices.includes(name) || d.groups.some(group => groups.includes(group))) &&
    reports.find(r => r.name === name)?.platform !== "windows").map(([name]) => name);
  const source = sources.includes(chosenSource) ? chosenSource : "";
  const [path, setPath] = useState("");
  const form = useRef<HTMLFormElement>(null);
  useUnsaved(form);
  const draft = () => {
    if (!panel.app && Object.hasOwn(profiles.configs ?? {}, app)) throw Error(t("profileForm.alreadyExists", { id: app }));
    return setConfig(profiles, app, { files, groups, devices, ...(source && { source }) });
  };
  let preview: Profiles | undefined;
  try {
    preview = draft();
  } catch {
    // Publishing reports the exact problem.
  }
  const initial = proposal?.files ?? published;
  const paths = [...new Set([...Object.keys(published), ...Object.keys(files)])].sort();
  function addFile() {
    const name = path.trim();
    if (name && !Object.hasOwn(files, name)) setFiles({ ...files, [name]: "" });
    setPath("");
  }
  return (
    <form ref={form} autoComplete="off" onSubmit={e => { e.preventDefault(); publish(draft); }}>
      <h2 id="title">{panel.app ? `${t("configs.config")} ${panel.app}` : t("configs.add")}</h2>
      {proposal && <p>{t("configs.proposedBy", { device: proposal.device })} {ago(proposal.at)}.</p>}
      {!!proposal?.skipped?.length && (
        <details>
          <summary>{t("configs.skipped", { count: proposal.skipped.length })}</summary>
          <pre>{proposal.skipped.join("\n")}</pre>
        </details>
      )}
      {!panel.app && (
        <label>
          {t("configs.directory")}
          <input name="app" value={app} required pattern="[A-Za-z0-9_\-]+" placeholder="kitty" onChange={e => setApp(e.target.value)} />
        </label>
      )}
      <p className="amber">{t("configs.warning")}</p>
      <h3>{t("configs.files")}</h3>
      {paths.map(name => {
        const text = files[name] as string | undefined;
        return (
          <details key={name} className="config-file" open={initial[name] !== published[name] || !Object.hasOwn(published, name) || undefined}>
            <summary><code>{name}</code>{text === undefined && <span className="danger"> · {t("configs.removed")}</span>}</summary>
            {text !== published[name] && <Diff before={published[name] ?? ""} after={text ?? ""} />}
            {text === undefined
              ? <button type="button" onClick={() => setFiles({ ...files, [name]: published[name] })}>{t("main.restore")}</button>
              : <>
                <textarea className="config-text" name={`file:${name}`} aria-label={name} spellCheck={false} value={text}
                  onChange={e => setFiles({ ...files, [name]: e.target.value })} />
                <button type="button" className="danger" onClick={() => {
                  const { [name]: _, ...rest } = files;
                  setFiles(rest);
                }}>{t("configs.removeFile")}</button>
              </>}
          </details>
        );
      })}
      <div className="row">
        <input className="grow" value={path} aria-label={t("configs.newFile")} placeholder={t("configs.newFile")}
          onChange={e => setPath(e.target.value)}
          onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); addFile(); } }} />
        <button type="button" className="outline" disabled={!path.trim()} onClick={addFile}>{t("configs.addFile")}</button>
      </div>
      <p>{t("configs.localConf")}</p>
      <Targets label={t("common.groups")} names={Object.keys(profiles.groups)} chosen={groups} change={setGroups} />
      <Targets label={t("main.devices")} names={Object.keys(profiles.devices)} chosen={devices} change={setDevices} />
      <label>
        {t("configs.source")}
        <select name="source" value={source} onChange={e => setSource(e.target.value)}>
          <option value="">{t("configs.sourceOff")}</option>
          {sources.map(name => <option key={name}>{name}</option>)}
        </select>
      </label>
      <p className={source ? "amber" : ""}>{source ? t("configs.sourceWarning", { device: source }) : t("configs.sourceHelp")}</p>
      <ChangeSummary title={t("profileForm.afterPublishing")} before={profiles} after={preview} reports={reports} />
      <div className="row actions">
        {saved && panel.app && (
          <button type="button" className="danger" onClick={async () => {
            if (await ask(t("configs.deleteQuestion", { app }), t("profileForm.delete"), true)) publish(() => setConfig(profiles, app));
          }}>{t("configs.delete")}</button>
        )}
        <button className="primary">{t("common.publish")}</button>
      </div>
    </form>
  );
}
