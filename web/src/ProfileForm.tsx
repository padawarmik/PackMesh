import { t } from "./i18n.ts";
import { PackageSearch } from "./Catalog";
import { PackageTable } from "./PackageTable";
import { ask } from "./Confirm";
import { ChangeSummary } from "./ChangeSummary";
import type { api } from "./api";
import { useEffect, useRef, useState } from "react";
import { checkPackages } from "./agent-status";
import { useUnsaved } from "./unsaved";
import {
  initialGroups, managed, type Device,
  deviceFromForm,
  updateGuide, updatesItself,
  bulkEdit, checksEnabled, dayLabels, followsChecks, formPackages, removeDevice, removeGroup, setGroup,
  applyCommand,
  autoScope, aptScope, isApt, windowsScope,
  availableTemplates,
  modeLabels,
  type GroupWindow,
  type Mode,
  type Profile,
  type Profiles,
} from "./profiles";

type Props = {
  search: ReturnType<typeof api>["catalog"];
  panel: { kind: "group" | "device"; name?: string } | { kind: "json" };
  profiles: Profiles;
  report?: Device;
  /** Every device, to show what a change does to each. */
  reports?: Device[];
  publish: (draft: () => Profiles) => void;
  /** The form is disabled. The preview is read once it is enabled. */
  busy?: boolean;
};
const modeHints = {
  get read_only() { return t("profileForm.reportsOnly"); },
  get manual() { return t("profileForm.changesFromTheTerminal"); },
  get auto() { return t("profileForm.unattendedChanges"); },
};
function PackageHint() {
  return (
    <p>
      {t("profileForm.separateWithSpacesOrNewlines")} <code>git</code>, <code>{t("profileForm.aurExample")}</code>{" "}
      <code>flatpak:org.app.Example</code>, <code>winget:Vendor.App</code> {t("profileForm.or")} <code>choco:id</code>.
    </p>
  );
}
function DeviceChecks({ device, profiles, name, report, mode, plan, changed }: {
  device?: Profile; profiles: Profiles; name?: string; report?: Device; mode: Mode; plan: string[];
  changed: () => void;
}) {
  const on = !!name && Object.hasOwn(profiles.devices, name) && checksEnabled(profiles, name);
  const tools = on && report ? checkPackages(report).filter(pkg => !plan.includes(pkg)) : [];
  const saved = device?.security_checks;
  return (
    <>
      <h3>{t("profileForm.securityChecks")}</h3>
      <label>
        {t("profileForm.updateAndVulnerabilityChecks")}
        <select name="security_checks" defaultValue={saved === undefined ? "" : saved ? "on" : "off"}>
          <option value="">{t("profileForm.followGroups")}</option>
          <option value="on">{t("profileForm.on")}</option>
          <option value="off">{t("profileForm.off")}</option>
        </select>
      </label>
      <p>
        {device && <><strong>{on ? t("profileForm.afterPublishingOn") : t("profileForm.afterPublishingOff")}</strong>{" "}</>}
        {t("profileForm.checksOnlyReadDataAnd")}
      </p>
      {on && report?.system?.security?.status === "disabled_locally" && (
        <p className="amber">{t("profileForm.checksAreTurnedOffLocally")}</p>
      )}
      {on && report?.agent_version && !followsChecks(report.agent_version) && (
        <p className="amber">{t("profileForm.thisSettingTakesEffectOnce")}</p>
      )}
      {!!tools.length && (
        <div>
          <p>
            {t("profileForm.theChecksNeedThesePackages")} <code>{tools.join(", ")}</code>.{" "}
            {mode === "auto"
              ? t("profileForm.onceTheyAreInThe")
              : t("profileForm.inThisModeInstallThe")}
          </p>
          <button type="button" className="outline" onClick={(e) => {
            const form = e.currentTarget.form!;
            const area = form.elements.namedItem("include") as HTMLTextAreaElement;
            area.value = [...new Set([...formPackages(new FormData(form), "include"), ...tools])].join("\n");
            changed();
          }}>{t("profileForm.addToProfile")}</button>
        </div>
      )}
    </>
  );
}
function GroupMaintenance({ window }: { window?: GroupWindow }) {
  const zone = window?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  return (
    <fieldset>
      <strong>{t("profileForm.fullSystemUpgradeWindow")}</strong>
      <p>{t("profileForm.withNoDaysSelectedThe")}</p>
      <div className="row choices">
        {Object.entries(dayLabels).map(([day, label]) => (
          <label key={day}>
            <input type="checkbox" name="days" value={day} defaultChecked={window?.days.includes(day)} />
            {label}
          </label>
        ))}
      </div>
      <div className="row">
        <label>{t("common.from")}<input type="time" name="start" required defaultValue={window?.start ?? "02:00"} /></label>
        <label>{t("common.to")}<input type="time" name="end" required defaultValue={window?.end ?? "04:00"} /></label>
        <label className="grow">
          {t("profileForm.timeZone")}
          <select name="timezone" defaultValue={zone}>
            {[...new Set([zone, "UTC", ...Intl.supportedValuesOf("timeZone")])].map(id => <option key={id}>{id}</option>)}
          </select>
        </label>
      </div>
    </fieldset>
  );
}
export function ProfileForm({ panel, profiles, report,
  reports = [], publish, search, busy }: Props) {
  const windows = report?.platform === "windows";
  const apt = isApt(report?.platform);
  const name = "name" in panel ? panel.name : undefined;
  const device =
    panel.kind === "device" && name ? profiles.devices[name] : undefined;
  const [id, setId] = useState(name ?? "");
  const [mode, setMode] = useState<Mode>(device?.mode ?? "read_only");
  const command = applyCommand(window.location.origin, id.trim(), windows);
  const templates = availableTemplates(profiles.groups);
  const groups = device && name ? initialGroups(profiles, name, report) : [];
  const [packages, setPackages] = useState(panel.kind === "group" && name ? profiles.groups[name] : []);
  const [preview, setPreview] = useState<Profiles>();
  const form = useRef<HTMLFormElement>(null);
  useUnsaved(form);
  function update() {
    // While publishing, the disabled controls are missing from the form data.
    if (!form.current || form.current.closest("fieldset:disabled")) return;
    try {
      setPreview(save(new FormData(form.current)));
    } catch {
      setPreview(undefined);
    }
  }
  // Search results change the form without a change event, so read it after they render.
  const updateLater = () => void setTimeout(update);
  useEffect(update, [busy]);
  const draft = (device && preview) || (device && name ? { ...profiles, devices: { [name]: { ...device, groups } } } : profiles);
  const plan = device && name ? [...managed(draft, name, report?.platform)].sort() : [];
  function save(data: FormData): Profiles {
    const text = (key: string) => String(data.get(key) ?? "");
    if (panel.kind === "json") {
      try {
        return JSON.parse(text("json"));
      } catch {
        throw Error(t("profileForm.invalidJsonSyntax"));
      }
    }
    const id = name ?? text("id").trim();
    const field = panel.kind === "device" ? "devices" : "groups";
    if (!name && Object.hasOwn(profiles[field], id))
      throw Error(t("profileForm.alreadyExists", { id }));
    if (panel.kind === "group") return setGroup(profiles, id, data);
    const updated = deviceFromForm(data, device);
    return { ...profiles, devices: { ...profiles.devices, [id]: updated } };
  }
  async function remove() {
    if (!name || panel.kind === "json") return;
    if (panel.kind === "device") {
      if (
        !await ask(
          t("profileForm.deleteAndItsProfileFiles", { name }),
          t("profileForm.delete"),
          true,
        )
      )
        return;
      publish(() => removeDevice(profiles, name));
    } else {
      if (
        !await ask(t("profileForm.removeTheGroupFromAll", { name }), t("profileForm.delete"), true)
      )
        return;
      publish(() => removeGroup(profiles, name));
    }
  }
  return (
    <form
      autoComplete="off"
      ref={form}
      onChange={updateLater}
      onClick={updateLater}
      onSubmit={async (e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        if (
          panel.kind !== "json" ||
          await ask(
            t("profileForm.publishProfilesAndReplaceAll"),
            t("profileForm.replaceAndPublish"),
            true,
          )
        )
          publish(() => save(data));
      }}
    >
      {panel.kind === "json" ? (
        <>
          <h2 id="title">{t("common.jsonEditor")}</h2>
          <p>
            {t("profileForm.youAreEditingAllProfiles")} <code>files</code>{" "}
            {t("profileForm.fieldMapsIdsToText")}{" "}
            <code>{'{"files":{"shell":"alias ll=ls"}}'}</code>.{" "}
            {t("profileForm.doNotEnterSensitiveData")} <code>local_files</code>{" "}
            {t("profileForm.provideOnlyAListOf")} <code>{'["prefs"]'}</code>.{" "}
            {t("profileForm.theContentsStayOnThe")}
          </p>
          <details>
            <summary>{t("profileForm.packageNameMappingsArchDebian")}</summary>
            <p>{t("profileForm.alongside")} <code>groups</code> {t("profileForm.and")} <code>devices</code> {t("profileForm.addForExample")}</p>
            <pre>{'"mappings": {\n  "firefox": { "debian": "firefox-esr", "ubuntu": "firefox", "windows": "winget:Mozilla.Firefox" }\n}'}</pre>
            <p>{t("profileForm.useANameWithoutA")}{" "}
              <code>arch</code> {t("profileForm.youCanAlsoUse")} <code>{t("profileForm.aurExample")}</code>.
              {t("profileForm.forAptEnterALowercase")} <code>libc6:i386</code>, {t("profileForm.without")} <code>apt:</code>.</p>
            <p>{t("profileForm.mappingsApplyOnceToGroups")}</p>
          </details>
          <textarea
            name="json"
            aria-label={t("profileForm.profilesInJson")}
            className="json"
            spellCheck={false}
            defaultValue={JSON.stringify(profiles, null, 2)}
            required
          />
        </>
      ) : (
        <>
          {!name && (
            <>
              <h2 id="title">
                {panel.kind === "device" ? t("common.addDevice") : t("common.addGroup")}
              </h2>
              {panel.kind === "group" && Object.keys(templates).length > 0 && (
                <label>
                  {t("profileForm.groupTemplate")}
                  <select
                    name="template"
                    defaultValue=""
                    onChange={async (event) => {
                      const select = event.currentTarget;
                      const { form, value } = select;
                      if (!form) return;
                      const id = form.elements.namedItem(
                        "id",
                      ) as HTMLInputElement;
                      if (
                        (id.value || packages.length) &&
                        !await ask(t("profileForm.replaceTheNameAndPackages"), t("profileForm.replace"))
                      ) {
                        select.value = "";
                        return;
                      }
                      id.value = value;
                      setPackages(templates[value] ?? []);
                    }}
                  >
                    <option value="">{t("profileForm.emptyGroup")}</option>
                    {Object.keys(templates).map((id) => (
                      <option key={id}>{id}</option>
                    ))}
                  </select>
                </label>
              )}
              <label>
                {panel.kind === "device"
                  ? t("profileForm.deviceId")
                  : t("common.groupName")}
                <input
                  name="id"
                  onChange={(e) => setId(e.target.value)}
                  required
                  pattern={
                    panel.kind === "device" ? "[A-Za-z0-9_\\-]+" : undefined
                  }
                  title={
                    panel.kind === "device"
                      ? t("profileForm.latinLettersDigitsHyphensAnd")
                      : undefined
                  }
                />
              </label>
            </>
          )}

          {panel.kind === "group" ? (
            <>
              {name && <h2 id="title">{t("profileForm.edit")} {name}</h2>}
              <PackageTable group={name} profiles={profiles} packages={packages} setPackages={setPackages} search={search} changed={updateLater} />
              <label>
                <input type="checkbox" name="security_checks" defaultChecked={!!name && !!profiles.security_checks?.includes(name)} />
                {t("profileForm.securityChecksOnDevicesIn")}
              </label>
              <p>{t("profileForm.checksLinuxDevicesForUpdates")}</p>
              <GroupMaintenance window={name ? profiles.maintenance?.[name] : undefined} />
            </>
          ) : (
            <>
              <h3>{t("profileForm.operatingMode")}</h3>
              <div className="modes" role="radiogroup" aria-label={t("profileForm.operatingMode")}>
                {Object.entries(modeLabels).map(([id, label]) => (
                  <label key={id}>
                    <input
                      type="radio"
                      name="mode"
                      value={id}
                      checked={mode === id}
                      onChange={() => setMode(id as Mode)}
                    />
                    <span>
                      <strong>{label}</strong>
                      <small>{modeHints[id as Mode]}</small>
                    </span>
                  </label>
                ))}
              </div>
              {mode === "read_only" && (
                <p>{t("profileForm.theAgentOnlyReportsPackage")}</p>
              )}
              {mode === "auto" && <p>{windows ? windowsScope() : apt ? aptScope() : autoScope()}</p>}
              {mode === "manual" &&
                (command ? (
                  <>
                    <p>
                      {t("profileForm.afterPublishingTheProfileRun")}{" "}
                      <strong>{id.trim()}</strong> {windows ? t("profileForm.asTheUserWhoPaired") : <>{t("profileForm.asTheUserWhoPairedWithout")} <code>sudo</code>:</>}
                    </p>
                    <code className="apply-command">{command}</code>
                    <p>
                      {t("profileForm.type")} <code>{windows ? "y" : "yes"}</code>{t("profileForm.toApproveOneChangePress")}
                    </p>
                  </>
                ) : (
                  <p>{t("profileForm.enterADeviceIdTo")}</p>
                ))}
              <h3>{t("profileForm.agentUpdates")}</h3>
              <p>
                {t("profileForm.thePackmeshAgentAlwaysUpdates")}
              </p>
              {windows && <p>{t("profileForm.requiresAgent0131")}</p>}
              {apt && !updatesItself(report?.platform, report?.agent_version) && <p className="amber">{t("profileForm.requiresAgent0160")}</p>}
              <details>
                <summary>{t("profileForm.howDoAgentUpdatesWork")}</summary>
                <p>{updateGuide()}</p>
              </details>
              <h3>{t("common.assignedGroups")}</h3>
              {device && !device.groups.length && groups.length > 0 && (
                <p>{t("profileForm.matchedFromTheReport")} {groups.join(", ")}. {t("profileForm.checkTheSelectionBeforePublishing")}</p>
              )}
              <div className="row choices">
                {Object.keys(profiles.groups).map((g) => (
                  <label key={g}>
                    <input
                      type="checkbox"
                      name="groups"
                      value={g}
                      defaultChecked={groups.includes(g)}
                    />
                    {g}
                  </label>
                ))}
                {Object.keys(profiles.groups).length === 0 && t("profileForm.noGroups")}
              </div>
              {!windows && <DeviceChecks device={device} profiles={draft} name={name} report={report} mode={mode} plan={plan}
                changed={updateLater} />}
              <h3>{t("profileForm.packagesForThisDevice")}</h3>
              {apt && <p>{t("profileForm.enterAptNamesWithoutA")} <code>libc6:i386</code>.
                {t("profileForm.setNamesForOtherSystems")}</p>}
              {windows ? <p>
                {t("profileForm.enter")} <code>winget:Vendor.App</code> {t("profileForm.or")} <code>choco:id</code>. {t("profileForm.windowsSkipsLinuxPackagesWithout")}
              </p> : <PackageHint />}
              <PackageSearch key={report?.platform} platform={report?.platform} search={search} add={(id, form) => {
                const area = form.elements.namedItem("include") as HTMLTextAreaElement;
                area.value = [...new Set([...formPackages(new FormData(form), "include"), id])].join("\n");
              }} />
              <div className="extra-packages">
                <label>
                  {t("profileForm.additionalPackages")}
                  <textarea
                    name="include"
                    defaultValue={device?.include?.join("\n")}
                  />
                </label>
                <label>
                  {t("profileForm.exclusionsTakePrecedence")}
                  <textarea
                    name="exclude"
                    defaultValue={device?.exclude?.join("\n")}
                  />
                </label>
              </div>
              {device && <div className="plan">
                <p>{t("profileForm.packagePlan")} ({plan.length})</p>
                <div className="chips">{plan.length ? plan.map(pkg => <code key={pkg}>{pkg}</code>) : <small>{t("profileForm.none")}</small>}</div>
              </div>}
              {device?.local_files?.length ? <p>{t("profileForm.localFiles")} {device.local_files.join(", ")}</p> : null}
              {device?.files && Object.keys(device.files).length > 0 && (
                <p>
                  {t("profileForm.files")} {Object.keys(device.files).join(", ") || t("profileForm.none")}. {t("profileForm.editFilesInTheJson")}
                </p>
              )}
            </>
          )}
        </>
      )}
      <ChangeSummary title={t("profileForm.afterPublishing")} before={profiles} after={preview} reports={reports} />
      <div className="row actions">
        {name && (
          <button type="button" className="danger" onClick={remove}>
            {panel.kind === "device" ? t("profileForm.deleteDevice") : t("profileForm.deleteGroup")}
          </button>
        )}
        <button className="primary">{t("common.publish")}</button>
      </div>
    </form>
  );
}

export function BulkForm({
  profiles,
  publish,
  reports = [],
}: Pick<Props, "profiles" | "publish" | "reports">) {
  const [preview, setPreview] = useState<Profiles>();
  const form = useRef<HTMLFormElement>(null);
  useUnsaved(form);
  const edit = (form: HTMLFormElement) => {
    const data = new FormData(form);
    return bulkEdit(
      profiles,
      data.getAll("devices").map(String),
      data.get("mode") as Mode | "",
      String(data.get("group")),
      data.has("remove"),
    );
  };
  return (
    <form
      ref={form}
      onChange={event => {
        try {
          setPreview(edit(event.currentTarget));
        } catch {
          setPreview(undefined);
        }
      }}
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        publish(() => edit(form));
      }}
    >
      <h2 id="title">{t("profileForm.editMultipleDevices")}</h2>
      <div className="row choices">
        {Object.keys(profiles.devices).map((id) => (
          <label key={id}>
            <input type="checkbox" name="devices" value={id} /> {id}
          </label>
        ))}
      </div>
      <label>
        {t("profileForm.operatingMode")}
        <select name="mode">
          <option value="">{t("profileForm.noChange")}</option>
          {Object.entries(modeLabels).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <p>{t("profileForm.automaticModeInstallsMissingPackages")}</p>
      <label>
        {t("profileForm.groupToAddOrRemove")}
        <select name="group">
          <option value="">{t("profileForm.noChange")}</option>
          {Object.keys(profiles.groups).map((id) => (
            <option key={id} value={id}>
              {id}
            </option>
          ))}
        </select>
      </label>
      <label>
        <input type="checkbox" name="remove" /> {t("profileForm.removeInsteadOfAdding")}
      </label>
      <ChangeSummary title={t("profileForm.afterPublishing")} before={profiles} after={preview} reports={reports} />
      <button className="primary">{t("common.publish")}</button>
    </form>
  );
}