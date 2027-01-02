import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronLeft, ChevronRight, Minus, Monitor, Search, X } from "lucide-react";
import { t } from "./i18n";
import { defaultFilters, matrixRows } from "./matrix";
import type { Fleet } from "./profiles";
import "./FleetMatrix.css";

const deviceUrl = (name: string) => `#device/${encodeURIComponent(name)}`;
const pageSize = () => window.innerWidth < 520 ? 2 : window.innerWidth < 800 ? 4 : window.innerWidth < 1160 ? 6 : 8;

type Filters = typeof defaultFilters;
export default function FleetMatrix({ fleet, filters, setFilters, comparing, switchView }: {
  fleet: Fleet;
  filters: Filters;
  setFilters: (next: Filters) => void;
  comparing: boolean;
  switchView: (compare: boolean) => void;
}) {
  const { group, names, query, onlyMissing, onlyGroup } = filters;
  const update = (patch: Partial<Filters>) => setFilters({ ...filters, start: 0, ...patch });
  const [size, setSize] = useState(pageSize);
  useEffect(() => {
    const resize = () => setSize(pageSize());
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  const members = useMemo(() => fleet.devices.filter(d => !group || fleet.profiles.devices[d.name].groups.includes(group)), [fleet, group]);
  const devices = useMemo(() => members.filter(d => !names.length || names.includes(d.name)), [members, names]);
  const rows = useMemo(() => matrixRows(fleet, devices), [fleet, devices]);
  const search = query.trim().toLowerCase();
  const visible = rows.filter(r => (!group || !onlyGroup || r.groups.includes(group)) &&
    (!onlyMissing || r.counts.missing) && r.name.toLowerCase().includes(search));
  const start = Math.floor(Math.min(filters.start, Math.max(0, devices.length - 1)) / size) * size;
  const columns = devices.slice(start, start + size);
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState<string[]>([]);
  const [find, setFind] = useState("");
  const [pkg, setPkg] = useState("");
  const states = rows.find(row => row.name === pkg)?.states;
  const affected = devices.filter((_, i) => states?.[i] === "missing");
  const labels = {
    present: t("matrix.present"), missing: t("matrix.missing"),
    unknown: t("security.unknown"), outside: t("common.notApplicable"),
  };
  const icons = { present: <Check />, missing: <Minus />, unknown: "?", outside: "—" };
  const choose = (selected: string[]) => {
    update({ names: selected, query: pkg || query });
    if (selected.length) switchView(true);
    dialog.current?.close();
  };
  return <section className="matrix">
    <div className="row controls">
      <select aria-label={t("common.group")} value={group} onChange={e => update({ group: e.target.value, names: [], onlyGroup: false })}>
        <option value="">{t("matrix.allGroups")}</option>
        {Object.keys(fleet.profiles.groups).sort().map(g => <option key={g} value={g}>{g}</option>)}
      </select>
      <button className="outline picker" onClick={() => {
        setPkg(""); setFind(""); setDraft(names); dialog.current?.showModal();
      }}><Monitor />{t("main.devices")} · {devices.length}</button>
      <div className="search"><Search /><input type="search" value={query} aria-label={t("common.searchPackages")}
        placeholder={t("common.searchPackages")} onChange={e => update({ query: e.target.value })} /></div>
      <button onClick={() => setFilters(defaultFilters)}><X />{t("matrix.clear")}</button>
    </div>
    <div className="row">
      <div className="tabs">
        {[t("matrix.summary"), t("matrix.compare")].map((label, i) => <button key={i}
          className={comparing === !!i ? "on" : ""} aria-pressed={comparing === !!i}
          onClick={() => switchView(!!i)}>{label}</button>)}
      </div>
      <strong>{t("common.packages")}: {visible.length} / {rows.length}</strong>
      {!!group && <label className="flex"><input type="checkbox" checked={onlyGroup} onChange={e => update({ onlyGroup: e.target.checked })} />
        {t("matrix.onlyGroup", { group })}</label>}
      <label className="flex"><input type="checkbox" checked={onlyMissing} onChange={e => update({ onlyMissing: e.target.checked })} />
        {t("matrix.onlyMissing")}</label>
    </div>
    {!!names.length && <div className="row matrix-chips">
      {names.slice(0, 6).map(name => <button key={name} onClick={() => update({ names: names.filter(n => n !== name) })}>{name}<X /></button>)}
      {names.length > 6 && <small>+{names.length - 6}</small>}
    </div>}
    {comparing ? <div className="spread matrix-legend">
      {!!devices.length && <div className="flex">
        <button className="outline" disabled={!start} aria-label={t("matrix.prev")} onClick={() => update({ start: start - size })}><ChevronLeft /></button>
        {start + 1}–{start + columns.length} / {devices.length}
        <button className="outline" disabled={start + size >= devices.length} aria-label={t("matrix.next")} onClick={() => update({ start: start + size })}><ChevronRight /></button>
      </div>}
      <div className="row">{(["present", "missing", "outside", "unknown"] as const).map(s =>
        <span key={s} className={s}>{icons[s]} {labels[s]}</span>)}</div>
    </div> : <p>{t("matrix.basis")}</p>}
    {!visible.length ? <div className="empty">{t("common.noResults")}</div> :
      <div className="box matrix-table" tabIndex={0}>
        <table aria-label={t("matrix.heading")}>
          <thead><tr><th scope="col">{t("common.package")}</th>
            {comparing ? columns.map(d => <th key={d.name} scope="col"><a href={deviceUrl(d.name)}>{d.name}</a></th>) :
              <><th className="distribution">{t("main.devices")}</th><th>{labels.present}</th><th aria-sort="descending">{labels.missing} ↓</th><th>{labels.unknown}</th><th>{labels.outside}</th></>}
          </tr></thead>
          <tbody>{visible.map(row => <tr key={row.name}>
            <th scope="row"><code>{row.name}</code><small>{row.groups.join(" · ")}</small></th>
            {comparing ? columns.map((d, i) => {
              const state = row.states[start + i];
              const label = `${d.name} · ${row.name}: ${labels[state]}`;
              return <td key={d.name}><a className={state} href={deviceUrl(d.name)} title={label} aria-label={label}>{icons[state]}</a></td>;
            }) : <>
              <td className="distribution">
                <svg viewBox={`0 0 ${devices.length} 1`} preserveAspectRatio="none" aria-hidden="true">
                  <rect width={devices.length} height="1" fill="var(--border)" />
                  <rect width={row.counts.present} height="1" fill="var(--mint)" />
                  <rect x={row.counts.present} width={row.counts.missing} height="1" fill="var(--amber)" />
                  <rect x={row.counts.present + row.counts.missing} width={row.counts.unknown} height="1" fill="var(--muted)" />
                </svg>
              </td>
              <td className="present">{row.counts.present}</td>
              <td>{row.counts.missing ? <button className="missing" aria-label={`${labels.missing}: ${row.name} · ${row.counts.missing}`}
                onClick={() => { setPkg(row.name); dialog.current?.showModal(); }}>{row.counts.missing}<ChevronRight /></button> : 0}</td>
              <td>{row.counts.unknown}</td><td>{row.counts.outside}</td>
            </>}
          </tr>)}</tbody>
        </table>
      </div>}
    <dialog ref={dialog} closedby="any" aria-labelledby="matrix-title">
      <button className="close" aria-label={t("main.close")} onClick={() => dialog.current?.close()}><X /></button>
      <h2 id="matrix-title">{pkg ? `${labels.missing}: ${pkg} · ${affected.length}` : t("matrix.pick")}</h2>
      {pkg ? <>
        {affected.map(d => <a className="spread" href={deviceUrl(d.name)} key={d.name}>{d.name}<ChevronRight /></a>)}
        <div className="actions row"><button className="primary" disabled={!affected.length} onClick={() => choose(affected.map(d => d.name))}>{t("matrix.compare")}</button></div>
      </> : <>
        <div className="search"><Search /><input type="search" aria-label={t("main.searchDevices")} placeholder={t("main.searchDevices")}
          value={find} onChange={e => setFind(e.target.value)} /></div>
        {members.filter(d => d.name.toLowerCase().includes(find.trim().toLowerCase())).map(d =>
          <label className="flex" key={d.name}><input type="checkbox" checked={draft.includes(d.name)} onChange={e =>
            setDraft(e.target.checked ? [...draft, d.name] : draft.filter(n => n !== d.name))} />{d.name}</label>)}
        <div className="actions row">
          <button onClick={() => choose([])}>{t("matrix.all")}</button>
          <button className="primary" disabled={!draft.length} onClick={() => choose(draft)}>{t("matrix.show")} · {draft.length}</button>
        </div>
      </>}
    </dialog>
  </section>;
}
