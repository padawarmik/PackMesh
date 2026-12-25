import { t } from "./i18n.ts";
import { PackageSearch } from "./Catalog";
import { PackageTable } from "./PackageTable";
import { ask } from "./Confirm";
import { ChangeSummary } from "./ChangeSummary";
import type { api } from "./api";
import { useEffect, useRef, useState } from "react";
import { checkPackages } from "./agent-status";
import {
  initialGroups, managed, type Device,
  deviceFromForm,
  updateGuide, updatesItself,
  bulkEdit, checksEnabled, dayLabels, followsChecks, formPackages, removeGroup, setGroup,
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
  get read_only() { return t("Tylko raporty", "Reports only"); },
  get manual() { return t("Zmiany z terminala", "Changes from the terminal"); },
  get auto() { return t("Zmiany bez pytania", "Unattended changes"); },
};
function PackageHint() {
  return (
    <p>
      {t("Oddziel spacją lub nowym wierszem:", "Separate with spaces or newlines:")} <code>git</code>, <code>aur:nazwa</code>{" "}
      <code>flatpak:org.app.Example</code>, <code>winget:Vendor.App</code> {t("lub", "or")} <code>choco:id</code>.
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
      <h3>{t("Kontrola bezpieczeństwa", "Security checks")}</h3>
      <label>
        {t("Sprawdzanie aktualizacji i podatności", "Update and vulnerability checks")}
        <select name="security_checks" defaultValue={saved === undefined ? "" : saved ? "on" : "off"}>
          <option value="">{t("Według grup", "Follow groups")}</option>
          <option value="on">{t("Włączone", "On")}</option>
          <option value="off">{t("Wyłączone", "Off")}</option>
        </select>
      </label>
      <p>
        {device && <><strong>{on ? t("Po publikacji: włączone.", "After publishing: on.") : t("Po publikacji: wyłączone.", "After publishing: off.")}</strong>{" "}</>}
        {t(
          "Agent tylko odczytuje dane i niczego nie instaluje w ramach kontroli. Na Arch łączy się przy każdej synchronizacji z repozytoriami i Arch Security Tracker. Wybór zapisany na urządzeniu ma pierwszeństwo.",
          "Checks only read data and install nothing. On Arch they contact the repositories and the Arch Security Tracker on every sync. A choice saved on the device takes precedence.",
        )}
      </p>
      {on && report?.system?.security?.status === "disabled_locally" && (
        <p className="amber">{t("Na tym urządzeniu kontrolę wyłączono lokalnie. Szczegóły są w zakładce Stan.", "Checks are turned off locally on this device. See the Status tab.")}</p>
      )}
      {on && report?.agent_version && !followsChecks(report.agent_version) && (
        <p className="amber">{t("To ustawienie zadziała po aktualizacji agenta do wersji 0.13.1 lub nowszej.", "This setting takes effect once the agent is updated to 0.13.1 or later.")}</p>
      )}
      {!!tools.length && (
        <div>
          <p>
            {t("Kontrola wymaga pakietów:", "The checks need these packages:")} <code>{tools.join(", ")}</code>.{" "}
            {mode === "auto"
              ? t("Po dodaniu do profilu agent doinstaluje brakujące.", "Once they are in the profile, the agent installs the missing ones.")
              : t("W tym trybie brakujące zainstaluj na urządzeniu.", "In this mode, install the missing ones on the device.")}
          </p>
          <button type="button" className="outline" onClick={(e) => {
            const form = e.currentTarget.form!;
            const area = form.elements.namedItem("include") as HTMLTextAreaElement;
            area.value = [...new Set([...formPackages(new FormData(form), "include"), ...tools])].join("\n");
            changed();
          }}>{t("Dodaj do profilu", "Add to profile")}</button>
        </div>
      )}
    </>
  );
}
function GroupMaintenance({ window }: { window?: GroupWindow }) {
  const zone = window?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  return (
    <fieldset>
      <strong>{t("Okno pełnych aktualizacji systemu", "Full system upgrade window")}</strong>
      <p>{t(
        "Bez wybranych dni grupa nie ogranicza terminów. Koniec wcześniejszy niż początek oznacza następny dzień. Urządzenie w kilku grupach z oknami aktualizuje się tylko w ich wspólnym czasie. Okno niczego nie uruchamia samo: aktualizację zlecasz w zakładce Aktualizacje.",
        "With no days selected, the group does not restrict upgrades. An end before the start falls on the next day. A device in several groups with windows upgrades only when all of them are open. A window does not start anything by itself: schedule upgrades under Updates.",
      )}</p>
      <div className="row choices">
        {Object.entries(dayLabels).map(([day, label]) => (
          <label key={day}>
            <input type="checkbox" name="days" value={day} defaultChecked={window?.days.includes(day)} />
            {label}
          </label>
        ))}
      </div>
      <div className="row">
        <label>{t("Od", "From")}<input type="time" name="start" required defaultValue={window?.start ?? "02:00"} /></label>
        <label>{t("Do", "To")}<input type="time" name="end" required defaultValue={window?.end ?? "04:00"} /></label>
        <label className="grow">
          {t("Strefa czasowa", "Time zone")}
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
        throw Error(t("Nieprawidłowa składnia JSON.", "Invalid JSON syntax."));
      }
    }
    const id = name ?? text("id").trim();
    const field = panel.kind === "device" ? "devices" : "groups";
    if (!name && Object.hasOwn(profiles[field], id))
      throw Error(t(`„${id}” już istnieje.`, `“${id}” already exists.`));
    if (panel.kind === "group") return setGroup(profiles, id, data);
    const updated = deviceFromForm(data, device);
    return { ...profiles, devices: { ...profiles.devices, [id]: updated } };
  }
  async function remove() {
    if (!name || panel.kind === "json") return;
    if (panel.kind === "device") {
      if (
        !await ask(
          t(`Usunąć ${name} wraz z plikami profilu? Urządzenie straci dostęp.`, `Delete ${name} and its profile files? The device will lose access.`),
          t("Usuń", "Delete"),
        )
      )
        return;
      const next = structuredClone(profiles);
      delete next.devices[name];
      publish(() => next);
    } else {
      if (
        !await ask(t(`Odłączyć grupę ${name} od wszystkich urządzeń i ją usunąć?`, `Remove the group ${name} from all devices and delete it?`), t("Usuń", "Delete"))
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
            t(
              "Opublikować profile i zastąpić wszystkie grupy, urządzenia oraz pliki? Pominięte urządzenia stracą dostęp.",
              "Publish profiles and replace all groups, devices and files? Omitted devices will lose access.",
            ),
            t("Zastąp i opublikuj", "Replace and publish"),
          )
        )
          publish(() => save(data));
      }}
    >
      {panel.kind === "json" ? (
        <>
          <h2 id="title">{t("Edytor JSON", "JSON editor")}</h2>
          <p>
            {t("Edytujesz wszystkie profile. Pole", "You are editing all profiles. The device’s")} <code>files</code>{" "}
            {t("urządzenia przypisuje identyfikatorom tekst, np.", "field maps IDs to text, for example")}{" "}
            <code>{'{"files":{"shell":"alias ll=ls"}}'}</code>.{" "}
            {t("Nie wpisuj poufnych danych. W", "Do not enter sensitive data. In")} <code>local_files</code>{" "}
            {t("podaj tylko listę identyfikatorów, np.", "provide only a list of IDs, for example")} <code>{'["prefs"]'}</code>.{" "}
            {t("Treść pozostaje na urządzeniu.", "The contents stay on the device.")}
          </p>
          <details>
            <summary>{t("Mapowanie nazw pakietów · Arch, Debian, Ubuntu i Windows", "Package name mappings · Arch, Debian, Ubuntu and Windows")}</summary>
            <p>{t("Obok", "Alongside")} <code>groups</code> {t("i", "and")} <code>devices</code> {t("dodaj np.:", "add, for example:")}</p>
            <pre>{'"mappings": {\n  "firefox": { "debian": "firefox-esr", "ubuntu": "firefox", "windows": "winget:Mozilla.Firefox" }\n}'}</pre>
            <p>{t(
              "Klucz to nazwa bez prefiksu. Podaj co najmniej jedną platformę. Dla",
              "Use a name without a prefix as the key. Specify at least one platform. For",
            )}{" "}
              <code>arch</code> {t("możesz użyć też", "you can also use")} <code>aur:nazwa</code>.
              {t("Dla APT wpisz nazwę małymi literami, np.", "For APT, enter a lowercase name, for example")} <code>libc6:i386</code>, {t("bez", "without")} <code>apt:</code>.</p>
            <p>{t(
              "Mapowanie działa raz dla grup i pakietów dodatkowych. Windows uwzględnia po mapowaniu tylko winget:Vendor.App lub choco:id. Linux pomija te pakiety. Wykluczenia dotyczą obu nazw. APT pomija AUR i nieprawidłowe nazwy, Arch pomija nazwy z architekturą. Flatpak nie podlega mapowaniu. Dostępność w APT nie jest sprawdzana.",
              "Mappings apply once to groups and additional packages. After mapping, Windows accepts only winget:Vendor.App or choco:id. Linux skips these packages. Exclusions apply to both names. APT skips AUR packages and invalid names. Arch skips names with architecture suffixes. Flatpak packages are not mapped. APT availability is not checked.",
            )}</p>
          </details>
          <textarea
            name="json"
            aria-label={t("Profile JSON", "Profiles in JSON")}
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
                {panel.kind === "device" ? t("Dodaj urządzenie", "Add device") : t("Dodaj grupę", "Add group")}
              </h2>
              {panel.kind === "group" && Object.keys(templates).length > 0 && (
                <label>
                  {t("Szablon grupy", "Group template")}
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
                        !await ask(t("Zastąpić wpisaną nazwę i pakiety?", "Replace the name and packages you entered?"), t("Zastąp", "Replace"))
                      ) {
                        select.value = "";
                        return;
                      }
                      id.value = value;
                      setPackages(templates[value] ?? []);
                    }}
                  >
                    <option value="">{t("Pusta grupa", "Empty group")}</option>
                    {Object.keys(templates).map((id) => (
                      <option key={id}>{id}</option>
                    ))}
                  </select>
                </label>
              )}
              <label>
                {panel.kind === "device"
                  ? t("Identyfikator urządzenia", "Device ID")
                  : t("Nazwa grupy", "Group name")}
                <input
                  name="id"
                  onChange={(e) => setId(e.target.value)}
                  required
                  pattern={
                    panel.kind === "device" ? "[A-Za-z0-9_\\-]+" : undefined
                  }
                  title={
                    panel.kind === "device"
                      ? t("Litery łacińskie, cyfry, myślniki i podkreślenia", "Latin letters, digits, hyphens and underscores")
                      : undefined
                  }
                />
              </label>
            </>
          )}

          {panel.kind === "group" ? (
            <>
              {name && <h2 id="title">{t("Edytuj:", "Edit:")} {name}</h2>}
              <PackageTable group={name} profiles={profiles} packages={packages} setPackages={setPackages} search={search} changed={updateLater} />
              <label>
                <input type="checkbox" name="security_checks" defaultChecked={!!name && !!profiles.security_checks?.includes(name)} />
                {t("Kontrola bezpieczeństwa na urządzeniach tej grupy", "Security checks on devices in this group")}
              </label>
              <p>{t(
                "Sprawdza aktualizacje i podatności na Linuksie, niczego nie instalując. Na Arch korzysta z sieci. Ustawienie urządzenia ma pierwszeństwo. Windows sprawdza poprawki zawsze.",
                "Checks Linux devices for updates and vulnerabilities without installing anything. Uses the network on Arch. A device setting takes precedence. Windows always checks for patches.",
              )}</p>
              <GroupMaintenance window={name ? profiles.maintenance?.[name] : undefined} />
            </>
          ) : (
            <>
              <h3>{t("Tryb pracy", "Operating mode")}</h3>
              <div className="modes" role="radiogroup" aria-label={t("Tryb pracy", "Operating mode")}>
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
                <p>{t("Agent tylko raportuje stan pakietów i plików.", "The agent only reports package and file status.")}</p>
              )}
              {mode === "auto" && <p>{windows ? windowsScope() : apt ? aptScope() : autoScope()}</p>}
              {mode === "manual" &&
                (command ? (
                  <>
                    <p>
                      {t("Po opublikowaniu profilu uruchom na urządzeniu", "After publishing the profile, run this command on")}{" "}
                      <strong>{id.trim()}</strong> {windows ? t("jako użytkownik, który sparował agenta:", "as the user who paired the agent:") : <>{t(
                        "jako użytkownik, który sparował agenta, bez",
                        "as the user who paired the agent, without",
                      )} <code>sudo</code>:</>}
                    </p>
                    <code className="apply-command">{command}</code>
                    <p>
                      {t("Wpisz", "Type")} <code>{windows ? "y" : "yes"}</code>{t(", aby zatwierdzić pojedynczą zmianę. Enter ją pominie.", " to approve one change. Press Enter to skip it.")}
                    </p>
                  </>
                ) : (
                  <p>{t("Wpisz identyfikator urządzenia, aby zobaczyć polecenie.", "Enter a device ID to see the command.")}</p>
                ))}
              <h3>{t("Aktualizacje agenta", "Agent updates")}</h3>
              <p>
                {t(
                  "Agent PackMesh zawsze aktualizuje się sam, także w trybie „Tylko odczyt”. Nie zmienia to uprawnień do instalacji pakietów.",
                  "The PackMesh agent always updates itself, also in read-only mode. This does not change package installation permissions.",
                )}
              </p>
              {windows && <p>{t(
                "Wymaga agenta 0.13.1 lub nowszego. Aktualizacja zamyka okno i ikonę PackMesh. Od wersji 0.17.0 ikona wraca sama po synchronizacji.",
                "Requires agent 0.13.1 or later. An update closes the PackMesh window and tray icon. From version 0.17.0, the icon returns after the next sync.",
              )}</p>}
              {apt && !updatesItself(report?.platform, report?.agent_version) && <p className="amber">{t(
                "Wymaga agenta 0.16.0 lub nowszego. Tę wersję zainstaluj raz ręcznie: uruchom ponownie polecenie instalacji.",
                "Requires agent 0.16.0 or later. Install that version manually once: run the install command again.",
              )}</p>}
              <details>
                <summary>{t("Jak przebiega aktualizacja agenta?", "How do agent updates work?")}</summary>
                <p>{updateGuide()}</p>
              </details>
              <h3>{t("Przypisane grupy", "Assigned groups")}</h3>
              {device && !device.groups.length && groups.length > 0 && (
                <p>{t("Dopasowano z raportu:", "Matched from the report:")} {groups.join(", ")}. {t("Sprawdź wybór przed publikacją.", "Check the selection before publishing.")}</p>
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
                {Object.keys(profiles.groups).length === 0 && t("Brak grup", "No groups")}
              </div>
              {!windows && <DeviceChecks device={device} profiles={draft} name={name} report={report} mode={mode} plan={plan}
                changed={updateLater} />}
              <h3>{t("Pakiety tego urządzenia", "Packages for this device")}</h3>
              {apt && <p>{t("Wpisz nazwy APT bez prefiksu, np.", "Enter APT names without a prefix, for example")} <code>libc6:i386</code>.
                {t(
                  " Nazwy dla innych systemów ustawisz w tabeli grupy.",
                  " Set names for other systems in the group table.",
                )}</p>}
              {windows ? <p>
                {t("Wpisz", "Enter")} <code>winget:Vendor.App</code> {t("lub", "or")} <code>choco:id</code>. {t(
                  "Windows pomija pakiety linuksowe bez odpowiednika. Odpowiedniki ustawisz w tabeli grupy.",
                  "Windows skips Linux packages without an equivalent. Set equivalents in the group table.",
                )}
              </p> : <PackageHint />}
              <PackageSearch key={report?.platform} platform={report?.platform} search={search} add={(id, form) => {
                const area = form.elements.namedItem("include") as HTMLTextAreaElement;
                area.value = [...new Set([...formPackages(new FormData(form), "include"), id])].join("\n");
              }} />
              <div className="extra-packages">
                <label>
                  {t("Dodatkowe pakiety", "Additional packages")}
                  <textarea
                    name="include"
                    defaultValue={device?.include?.join("\n")}
                  />
                </label>
                <label>
                  {t("Wykluczenia (mają pierwszeństwo)", "Exclusions (take precedence)")}
                  <textarea
                    name="exclude"
                    defaultValue={device?.exclude?.join("\n")}
                  />
                </label>
              </div>
              {device && <div className="plan">
                <p>{t("Plan pakietów", "Package plan")} ({plan.length})</p>
                <div className="chips">{plan.length ? plan.map(pkg => <code key={pkg}>{pkg}</code>) : <small>{t("brak", "none")}</small>}</div>
              </div>}
              {device?.local_files?.length ? <p>{t("Lokalne pliki:", "Local files:")} {device.local_files.join(", ")}</p> : null}
              {device?.files && Object.keys(device.files).length > 0 && (
                <p>
                  {t("Pliki:", "Files:")} {Object.keys(device.files).join(", ") || t("brak", "none")}. {t("Pliki zmienisz w edytorze JSON.", "Edit files in the JSON editor.")}
                </p>
              )}
            </>
          )}
        </>
      )}
      <ChangeSummary title={t("Po publikacji", "After publishing")} before={profiles} after={preview} reports={reports} />
      <div className="row actions">
        {name && (
          <button type="button" className="danger" onClick={remove}>
            {panel.kind === "device" ? t("Usuń urządzenie", "Delete device") : t("Usuń grupę", "Delete group")}
          </button>
        )}
        <button className="primary">{t("Opublikuj", "Publish")}</button>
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
      <h2 id="title">{t("Zmień wiele urządzeń", "Edit multiple devices")}</h2>
      <div className="row choices">
        {Object.keys(profiles.devices).map((id) => (
          <label key={id}>
            <input type="checkbox" name="devices" value={id} /> {id}
          </label>
        ))}
      </div>
      <label>
        {t("Tryb pracy", "Operating mode")}
        <select name="mode">
          <option value="">{t("Bez zmian", "No change")}</option>
          {Object.entries(modeLabels).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <p>{t("Tryb automatyczny instaluje brakujące pakiety bez pytania.", "Automatic mode installs missing packages without asking.")}</p>
      <label>
        {t("Grupa do dodania lub odłączenia", "Group to add or remove")}
        <select name="group">
          <option value="">{t("Bez zmian", "No change")}</option>
          {Object.keys(profiles.groups).map((id) => (
            <option key={id} value={id}>
              {id}
            </option>
          ))}
        </select>
      </label>
      <label>
        <input type="checkbox" name="remove" /> {t("Odłącz zamiast dodawać", "Remove instead of adding")}
      </label>
      <ChangeSummary title={t("Po publikacji", "After publishing")} before={profiles} after={preview} reports={reports} />
      <button className="primary">{t("Opublikuj", "Publish")}</button>
    </form>
  );
}