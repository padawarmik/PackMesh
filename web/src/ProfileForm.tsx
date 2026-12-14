import type { Profiles } from "./profiles";

type Props = {
  panel: { kind: "group" | "device"; name?: string } | { kind: "json" };
  profiles: Profiles;
  publish: (draft: () => Profiles) => void;
};
const hint = (
  <p>
    Separate packages with spaces or new lines. Use <code>git</code>,{" "}
    <code>aur:name</code> or <code>flatpak:app.id</code>.
  </p>
);
export function ProfileForm({ panel, profiles, publish }: Props) {
  const name = "name" in panel ? panel.name : undefined;
  const device =
    panel.kind === "device" && name ? profiles.devices[name] : undefined;
  function save(data: FormData): Profiles {
    const text = (key: string) => String(data.get(key) ?? "");
    const packages = (key: string) => [
      ...new Set(
        text(key)
          .split(/[\s,]+/)
          .filter(Boolean),
      ),
    ];
    if (panel.kind === "json") return JSON.parse(text("json"));
    const id = name ?? text("id").trim();
    const field = panel.kind === "device" ? "devices" : "groups";
    if (!name && Object.hasOwn(profiles[field], id))
      throw Error(`“${id}” already exists.`);
    if (panel.kind === "group")
      return {
        ...profiles,
        groups: { ...profiles.groups, [id]: packages("packages") },
      };
    const updated = {
      ...device,
      groups: data.getAll("groups").map(String),
      include: packages("include"),
      exclude: packages("exclude"),
    };
    return { ...profiles, devices: { ...profiles.devices, [id]: updated } };
  }
  function remove() {
    if (!name || panel.kind === "json") return;
    const next = structuredClone(profiles);
    if (panel.kind === "device") {
      if (
        !confirm(
          `Remove ${name} and its profile files? This also revokes device access.`,
        )
      )
        return;
      delete next.devices[name];
    } else {
      if (!confirm(`Remove ${name} from every device and delete the group?`))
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
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        if (
          panel.kind !== "json" ||
          confirm(
            "Publish these profiles, replacing all current groups, devices and files?",
          )
        )
          publish(() => save(data));
      }}
    >
      {panel.kind === "json" ? (
        <>
          <h2 id="title">JSON editor</h2>
          <p>
            Edit the entire profile set. Device <code>files</code> map logical
            IDs to text, e.g. <code>{'{"files":{"shell":"alias ll=ls"}}'}</code>
            . Do not include secrets.
          </p>
          <textarea
            name="json"
            aria-label="Profiles JSON"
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
              <h2 id="title">Add {panel.kind}</h2>
              <label>
                {panel.kind === "device" ? "Device ID" : "Group name"}
                <input
                  name="id"
                  required
                  pattern={
                    panel.kind === "device" ? "[A-Za-z0-9_\\-]+" : undefined
                  }
                  title={
                    panel.kind === "device"
                      ? "Letters, digits, hyphens and underscores"
                      : undefined
                  }
                />
              </label>
            </>
          )}
          {panel.kind === "group" ? (
            <>
              {name && <h2 id="title">Edit {name}</h2>}
              {hint}
              <label>
                Packages
                <textarea
                  name="packages"
                  rows={6}
                  defaultValue={name ? profiles.groups[name].join("\n") : ""}
                />
              </label>
            </>
          ) : (
            <>
              <strong>Groups</strong>
              <div className="row choices">
                {Object.keys(profiles.groups).map((g) => (
                  <label key={g}>
                    <input
                      type="checkbox"
                      name="groups"
                      value={g}
                      defaultChecked={device?.groups.includes(g)}
                    />
                    {g}
                  </label>
                ))}
                {Object.keys(profiles.groups).length === 0 &&
                  "No groups configured"}
              </div>
              {hint}
              <label>
                Include
                <textarea
                  name="include"
                  defaultValue={device?.include?.join("\n")}
                />
              </label>
              <label>
                Exclude (takes priority)
                <textarea
                  name="exclude"
                  defaultValue={device?.exclude?.join("\n")}
                />
              </label>
              {device?.files && (
                <p>
                  Files: {Object.keys(device.files).join(", ") || "None"}. Use
                  the JSON editor to change files.
                </p>
              )}
            </>
          )}
        </>
      )}
      <div className="row actions">
        {name && (
          <button type="button" className="danger" onClick={remove}>
            Remove {panel.kind}
          </button>
        )}
        <button className="primary">Publish</button>
      </div>
    </form>
  );
}
