import { Fragment, useEffect, useState } from "react";
import { X } from "lucide-react";
import { PackageSearch } from "./Catalog";
import type { api } from "./api";
import { t } from "./i18n.ts";
import { mappable, resolvePackage, setMapping, type Platform, type Profiles } from "./profiles";
import "./PackageTable.css";

const platforms = { arch: "Arch", debian: "Debian", ubuntu: "Ubuntu", windows: "Windows" };
const examples = { arch: "openssh", debian: "openssh-client", ubuntu: "openssh-client", windows: "winget:Vendor.App" };
type Search = ReturnType<typeof api>["catalog"];
type Mappings = Profiles["mappings"];
const resolve = (mappings: Mappings, pkg: string, platform: Platform) =>
  resolvePackage({ groups: {}, devices: {}, mappings }, pkg, platform);

function Target({ pkg, platform, mappings, others, save, close, search }: {
  pkg: string; platform: Platform; mappings: Mappings; others: string[];
  save: (next: Mappings) => void; close: () => void; search: Search;
}) {
  const [value, setValue] = useState(mappings?.[pkg]?.[platform] ?? "");
  const [error, setError] = useState(false);
  function apply(target: string) {
    if (target && !resolve({ [pkg]: { [platform]: target } }, pkg, platform)) return setError(true);
    save(setMapping(mappings, pkg, platform, target));
  }
  return (
    <div className="package-target">
      <label>
        {t("packageTable.nameOfOn", { name: pkg, platform: platforms[platform] })}
        <input
          value={value}
          autoFocus
          placeholder={examples[platform]}
          onChange={e => { setValue(e.target.value); setError(false); }}
          onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); apply(value.trim()); } }}
        />
      </label>
      {error && <p role="alert">{t("packageTable.invalidNameForThisSystem")}</p>}
      <p>
        {platform === "windows"
          ? t("packageTable.leaveEmptyToSkipThis")
          : t("packageTable.leaveEmptyToUseThe", { name: pkg })}
        {!!others.length && <> {t("packageTable.thisAlsoAffectsTheGroups")} {others.join(", ")}.</>}
      </p>
      <PackageSearch search={search} platform={platform} initial={pkg} native add={apply} />
      <div className="row">
        <button type="button" onClick={close}>{t("common.cancel")}</button>
        <button type="button" className="outline" onClick={() => apply(value.trim())}>{t("packageTable.apply")}</button>
      </div>
    </div>
  );
}

/** Packages of one group with their name on every platform. Submits hidden form fields. */
export function PackageTable({ group, profiles, packages, setPackages, search, changed }: {
  group?: string; profiles: Profiles; packages: string[]; setPackages: (next: string[]) => void; search: Search;
  /** Called after the hidden fields contain a new value. */
  changed?: () => void;
}) {
  const [mappings, setMappings] = useState(profiles.mappings);
  useEffect(() => changed?.(), [packages, mappings]);
  const [editing, setEditing] = useState<{ pkg: string; platform: Platform }>();
  const [text, setText] = useState("");
  function add(names: string) {
    setPackages([...new Set([...packages, ...names.split(/[\s,]+/).filter(Boolean)])]);
  }
  function addTyped() {
    add(text);
    setText("");
  }
  return (
    <div className="package-table">
      <input type="hidden" name="packages" value={packages.join("\n")} />
      <input type="hidden" name="mappings" value={JSON.stringify(mappings ?? {})} />
      {!!packages.length && (
        <table>
          <thead>
            <tr>
              <th>{t("common.package")}</th>
              {Object.values(platforms).map(label => <th key={label}>{label}</th>)}
              <th />
            </tr>
          </thead>
          <tbody>
            {packages.map(pkg => (
              <Fragment key={pkg}>
                <tr>
                  <th scope="row"><code>{pkg}</code></th>
                  {(Object.keys(platforms) as Platform[]).map(platform => {
                    const name = resolve(mappings, pkg, platform);
                    const active = editing?.pkg === pkg && editing.platform === platform;
                    return (
                      <td key={platform} data-label={platforms[platform]}>
                        {mappable(pkg) ? (
                          <button
                            type="button"
                            className={name ? "link" : "link amber"}
                            aria-expanded={active}
                            aria-label={`${pkg}, ${platforms[platform]}: ${name ?? t("packageTable.skipped")}`}
                            onClick={() => setEditing(active ? undefined : { pkg, platform })}
                          >
                            {name ?? t("packageTable.skipped")}
                          </button>
                        ) : name ? <span>{name}</span> : <span className="muted">—</span>}
                      </td>
                    );
                  })}
                  <td>
                    <button
                      type="button"
                      className="package-remove"
                      aria-label={t("packageTable.removeFromTheGroup", { name: pkg })}
                      onClick={() => {
                        setPackages(packages.filter(other => other !== pkg));
                        if (editing?.pkg === pkg) setEditing(undefined);
                      }}
                    ><X /></button>
                  </td>
                </tr>
                {editing?.pkg === pkg && (
                  <tr className="package-editor">
                    <td colSpan={6}>
                      <Target
                        key={editing.platform}
                        {...editing}
                        mappings={mappings}
                        others={Object.keys(profiles.groups).filter(id => id !== group && profiles.groups[id].includes(pkg))}
                        save={next => { setMappings(next); setEditing(undefined); }}
                        close={() => setEditing(undefined)}
                        search={search}
                      />
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      )}
      <p>{t("packageTable.clickANameInA")}</p>
      <label>
        {t("packageTable.addPackages")}
        <textarea
          name="new_packages"
          rows={2}
          value={text}
          placeholder="git firefox flatpak:org.app.Example"
          onChange={e => setText(e.target.value)}
          onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); addTyped(); } }}
        />
      </label>
      <button type="button" className="outline" disabled={!text.trim()} onClick={addTyped}>{t("packageTable.addToTable")}</button>
      <PackageSearch search={search} add={add} />
    </div>
  );
}
