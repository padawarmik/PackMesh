import { PackageSearch } from "./Catalog";
import type { Catalog } from "./api";
import { useState } from "react";
import {
  initialGroups, managed, type Device,
  deviceFromForm,
  formPackages,
  updateGuide,
  bulkEdit,
  applyCommand,
  autoScope, aptScope, isApt,
  availableTemplates,
  modeLabels,
  type Mode,
  type Profiles,
} from "./profiles";

type Props = {
  search: (q: string) => Promise<Catalog>;
  panel: { kind: "group" | "device"; name?: string } | { kind: "json" };
  profiles: Profiles;
  report?: Device;
  publish: (draft: () => Profiles) => void;
};
const hint = (
  <p>
    Oddziel spacją lub nowym wierszem: <code>git</code>, <code>aur:nazwa</code>{" "}
    lub <code>flatpak:org.app.Example</code>.
  </p>
);
export function ProfileForm({ panel, profiles, report, publish, search }: Props) {
  const apt = isApt(report?.platform);
  const name = "name" in panel ? panel.name : undefined;
  const device =
    panel.kind === "device" && name ? profiles.devices[name] : undefined;
  const [id, setId] = useState(name ?? "");
  const [mode, setMode] = useState<Mode>(device?.mode ?? "read_only");
  const command = applyCommand(window.location.origin, id.trim());
  const templates = availableTemplates(profiles.groups);
  const groups = device && name ? initialGroups(profiles, name, report) : [];
  const [preview, setPreview] = useState<Profiles>();
  const plan = device && name ? [...managed(preview ?? {
    ...profiles, devices: { [name]: { ...device, groups } },
  }, name, report?.platform)].sort() : [];
  function save(data: FormData): Profiles {
    const text = (key: string) => String(data.get(key) ?? "");
    if (panel.kind === "json") {
      try {
        return JSON.parse(text("json"));
      } catch {
        throw Error("Nieprawidłowa składnia JSON.");
      }
    }
    const id = name ?? text("id").trim();
    const field = panel.kind === "device" ? "devices" : "groups";
    if (!name && Object.hasOwn(profiles[field], id))
      throw Error(`„${id}” już istnieje.`);
    if (panel.kind === "group")
      return {
        ...profiles,
        groups: { ...profiles.groups, [id]: formPackages(data, "packages") },
      };
    const updated = deviceFromForm(data, device);
    return { ...profiles, devices: { ...profiles.devices, [id]: updated } };
  }
  function remove() {
    if (!name || panel.kind === "json") return;
    const next = structuredClone(profiles);
    if (panel.kind === "device") {
      if (
        !confirm(
          `Usunąć ${name} wraz z plikami profilu? Urządzenie straci dostęp.`,
        )
      )
        return;
      delete next.devices[name];
    } else {
      if (
        !confirm(`Odłączyć grupę ${name} od wszystkich urządzeń i ją usunąć?`)
      )
        return;
      delete next.groups[name];
      for (const d of Object.values(next.devices))
        d.groups = d.groups.filter((g) => g !== name);
    }
    publish(() => next);
  }
  return (
    <form
      autoComplete="off"
      onChange={(e) => {
        if (device && name) setPreview(save(new FormData(e.currentTarget)));
      }}
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        if (
          panel.kind !== "json" ||
          confirm(
            "Opublikować profile i zastąpić wszystkie grupy, urządzenia oraz pliki? Pominięte urządzenia stracą dostęp.",
          )
        )
          publish(() => save(data));
      }}
    >
      {panel.kind === "json" ? (
        <>
          <h2 id="title">Edytor JSON</h2>
          <p>
            Edytujesz wszystkie profile. Pole <code>files</code> urządzenia
            przypisuje identyfikatorom tekst, np.{" "}
            <code>{'{"files":{"shell":"alias ll=ls"}}'}</code>. Nie wpisuj
            poufnych danych.
            W <code>local_files</code> podaj tylko listę identyfikatorów, np. <code>{'["prefs"]'}</code>. Treść pozostaje na urządzeniu.
          </p>
          <details>
            <summary>Mapowanie nazw pakietów · Arch, Debian i Ubuntu</summary>
            <p>Obok <code>groups</code> i <code>devices</code> dodaj np.:</p>
            <pre>{'"mappings": {\n  "firefox": { "debian": "firefox-esr", "ubuntu": "firefox" }\n}'}</pre>
            <p>Klucz to nazwa bez prefiksu. Podaj co najmniej jedną platformę.
              Dla <code>arch</code> możesz użyć też <code>aur:nazwa</code>.
              Dla APT wpisz nazwę małymi literami, np. <code>libc6:i386</code>, bez <code>apt:</code>.</p>
            <p>Mapowanie działa raz dla grup i pakietów dodatkowych. Bez wpisu nazwa pozostaje bez zmian.
              Wykluczenia dotyczą obu nazw. APT pomija AUR i nieprawidłowe nazwy, Arch pomija nazwy z architekturą.
              Flatpak nie podlega mapowaniu. Dostępność w APT nie jest sprawdzana.</p>
          </details>
          <textarea
            name="json"
            aria-label="Profile JSON"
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
                Dodaj {panel.kind === "device" ? "urządzenie" : "grupę"}
              </h2>
              {panel.kind === "group" && Object.keys(templates).length > 0 && (
                <label>
                  Szablon grupy
                  <select
                    name="template"
                    defaultValue=""
                    onChange={(event) => {
                      const { form, value } = event.currentTarget;
                      if (!form) return;
                      const id = form.elements.namedItem(
                        "id",
                      ) as HTMLInputElement;
                      const packages = form.elements.namedItem(
                        "packages",
                      ) as HTMLTextAreaElement;
                      if (
                        (id.value || packages.value) &&
                        !confirm("Zastąpić wpisaną nazwę i pakiety?")
                      ) {
                        event.currentTarget.value = "";
                        return;
                      }
                      id.value = value;
                      packages.value = templates[value]?.join("\n") ?? "";
                    }}
                  >
                    <option value="">Pusta grupa</option>
                    {Object.keys(templates).map((id) => (
                      <option key={id}>{id}</option>
                    ))}
                  </select>
                </label>
              )}
              <label>
                {panel.kind === "device"
                  ? "Identyfikator urządzenia"
                  : "Nazwa grupy"}
                <input
                  name="id"
                  onChange={(e) => setId(e.target.value)}
                  required
                  pattern={
                    panel.kind === "device" ? "[A-Za-z0-9_\\-]+" : undefined
                  }
                  title={
                    panel.kind === "device"
                      ? "Litery łacińskie, cyfry, myślniki i podkreślenia"
                      : undefined
                  }
                />
              </label>
            </>
          )}

          {panel.kind === "group" ? (
            <>
              {name && <h2 id="title">Edytuj: {name}</h2>}
              <PackageSearch search={search} field="packages" />
              {hint}
              <label>
                Pakiety
                <textarea
                  name="packages"
                  rows={6}
                  defaultValue={name ? profiles.groups[name].join("\n") : ""}
                />
              </label>
            </>
          ) : (
            <>
              <label className="mode">
                Tryb pracy
                <select
                  name="mode"
                  value={mode}
                  onChange={(e) => setMode(e.target.value as Mode)}
                >
                  {Object.entries(modeLabels).map(([id, label]) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              {mode === "read_only" && (
                <p>Agent tylko raportuje stan pakietów i plików.</p>
              )}
              {mode === "auto" && <p>{apt ? aptScope : autoScope}</p>}
              {mode === "manual" &&
                (command ? (
                  <>
                    <p>
                      Po opublikowaniu profilu uruchom na urządzeniu{" "}
                      <strong>{id.trim()}</strong> jako użytkownik, który
                      sparował agenta, bez <code>sudo</code>:
                    </p>
                    <code className="apply-command">{command}</code>
                    <p>
                      Wpisz <code>yes</code>, aby zatwierdzić pojedynczą zmianę.
                      Enter ją pominie.
                    </p>
                  </>
                ) : (
                  <p>Wpisz identyfikator urządzenia, aby zobaczyć polecenie.</p>
                ))}
              {apt ? (
                <p>Na Debianie i Ubuntu agenta PackMesh aktualizuj ręcznie.</p>
              ) : <>
                <label>
                  <input
                    type="checkbox"
                    name="auto_update"
                    defaultChecked={device?.auto_update ?? false}
                  />
                  Automatycznie aktualizuj agenta PackMesh
                </label>
                <p>
                  Także w trybie „Tylko odczyt”. Nie zmienia uprawnień do
                  instalacji pakietów.
                </p>
                <details>
                  <summary>Jak przebiega aktualizacja agenta?</summary>
                  <p>{updateGuide}</p>
                </details>
              </>}
              <strong>Przypisane grupy</strong>
              {device && !device.groups.length && groups.length > 0 && (
                <p>Dopasowano z raportu: {groups.join(", ")}. Sprawdź wybór przed publikacją.</p>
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
                {Object.keys(profiles.groups).length === 0 && "Brak grup"}
              </div>
              {apt && <p>Wpisz nazwy APT bez prefiksu, np. <code>libc6:i386</code>.
                Katalog nie przeszukuje APT. Mapowania ustawisz w edytorze JSON.</p>}
              <PackageSearch search={search} field="include" />
              {hint}
              <div className="extra-packages">
                <label>
                  Dodatkowe pakiety
                  <textarea
                    name="include"
                    defaultValue={device?.include?.join("\n")}
                  />
                </label>
                <label>
                  Wykluczenia (mają pierwszeństwo)
                  <textarea
                    name="exclude"
                    defaultValue={device?.exclude?.join("\n")}
                  />
                </label>
              </div>
              {device && <p>Plan pakietów ({plan.length}): {plan.join(", ") || "brak"}</p>}
              {device?.local_files?.length ? <p>Lokalne pliki: {device.local_files.join(", ")}</p> : null}
              {device?.files && Object.keys(device.files).length > 0 && (
                <p>
                  Pliki: {Object.keys(device.files).join(", ") || "brak"}. Pliki
                  zmienisz w edytorze JSON.
                </p>
              )}
            </>
          )}
        </>
      )}
      <div className="row actions">
        {name && (
          <button type="button" className="danger" onClick={remove}>
            Usuń {panel.kind === "device" ? "urządzenie" : "grupę"}
          </button>
        )}
        <button className="primary">Opublikuj</button>
      </div>
    </form>
  );
}

export function BulkForm({
  profiles,
  publish,
}: Pick<Props, "profiles" | "publish">) {
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        publish(() =>
          bulkEdit(
            profiles,
            data.getAll("devices").map(String),
            data.get("mode") as Mode | "",
            String(data.get("group")),
            data.has("remove"),
          ),
        );
      }}
    >
      <h2 id="title">Zmień wiele urządzeń</h2>
      <div className="row choices">
        {Object.keys(profiles.devices).map((id) => (
          <label key={id}>
            <input type="checkbox" name="devices" value={id} /> {id}
          </label>
        ))}
      </div>
      <label>
        Tryb pracy
        <select name="mode">
          <option value="">Bez zmian</option>
          {Object.entries(modeLabels).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label>
        Grupa do dodania lub odłączenia
        <select name="group">
          <option value="">Bez zmian</option>
          {Object.keys(profiles.groups).map((id) => (
            <option key={id} value={id}>
              {id}
            </option>
          ))}
        </select>
      </label>
      <label>
        <input type="checkbox" name="remove" /> Odłącz zamiast dodawać
      </label>
      <button className="primary">Opublikuj</button>
    </form>
  );
}
