import { windowsInstall } from "./windows-install.ts";
import { language, languages, locale, restoreLanguage, setLanguage, t, type Language } from "./i18n.ts";
import { lazy, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { api, Conflict } from "./api";
import {
  results,
  shownUninstall,
  dashboardProfiles,
  validate,
  type Profiles,
  type Device,
  type Fleet,
} from "./profiles";
import { defaultFilters } from "./matrix";
import "./style.css";

import {
  ArrowLeft,
  Bell,
  Bot,
  ShieldCheck,
  LayoutDashboard,
  Grid3X3,
  Columns2,
  Ellipsis,
  Layers,
  Package,
  History,
  Download,
  Search,
  RefreshCw,
  LogOut,
  FileJson,
  FileCog,
  Plus,
  ListChecks,
  X,
} from "lucide-react";
import { Inspector } from "./Inspector";
import { ago, Attention, Comparison, Reports, DeviceMeta, DeviceSummary, needsAttention, status } from "./Devices";
import { Groups } from "./Groups";
import type { ConfigPanel } from "./Configs";
import { CopyCommand } from "./CopyCommand";
import { Lazy } from "./Lazy";
import { ask, ConfirmHost } from "./Confirm";
import { ChangeSummary } from "./ChangeSummary";
import { unsaved } from "./unsaved";

const BulkForm = lazy(async () => ({ default: (await import("./ProfileForm")).BulkForm }));
const ProfileForm = lazy(async () => ({ default: (await import("./ProfileForm")).ProfileForm }));
const FleetMatrix = lazy(() => import("./FleetMatrix"));
const Security = lazy(async () => ({ default: (await import("./Security")).Security }));
const Inventory = lazy(async () => ({ default: (await import("./Inventory")).Inventory }));
const CommonGroup = lazy(async () => ({ default: (await import("./GroupTools")).CommonGroup }));
const Changes = lazy(async () => ({ default: (await import("./Changes")).Changes }));
const Problems = lazy(async () => ({ default: (await import("./Problems")).Problems }));
const Notifications = lazy(async () => ({ default: (await import("./Notifications")).Notifications }));
const Packages = lazy(async () => ({ default: (await import("./Packages")).Packages }));
const Rollouts = lazy(async () => ({ default: (await import("./Rollouts")).Rollouts }));
const McpAccess = lazy(async () => ({ default: (await import("./McpAccess")).McpAccess }));
const Operations = lazy(async () => ({ default: (await import("./Operations")).Operations }));
const Configs = lazy(async () => ({ default: (await import("./Configs")).Configs }));
const ConfigForm = lazy(async () => ({ default: (await import("./Configs")).ConfigForm }));
const Revisions = lazy(async () => ({ default: (await import("./Revisions")).Revisions }));
const brand = (
  <div className="brand">
    <img src="/favicon.svg" alt="" />
    <span>PackMesh</span>
  </div>
);
type Panel =
  | { kind: "device" | "group"; name?: string }
  | { kind: "revision" | "conflict"; profiles: Profiles; id: number }
  | { kind: "code"; name: string; code: string }
  | { kind: "json" }
  | ConfigPanel
  | { kind: "mcp" }
  | { kind: "notifications" }
  | { kind: "bulk" };
function message(e: unknown) {
  return e instanceof Error
    ? e.message
    : t("main.requestFailed");
}

const discard = () => ask(t("main.discardQuestion"), t("main.discardChanges"), true);
/** In em, so that a larger default text size gets the layout of a narrower window. */
const PHONE = "(max-width: 53.75em)", NARROW = "(max-width: 68.75em)";
function useMedia(query: string) {
  const [list] = useState(() => window.matchMedia(query));
  return useSyncExternalStore(changed => {
    list.addEventListener("change", changed);
    return () => list.removeEventListener("change", changed);
  }, () => list.matches);
}

function App() {
  const phone = useMedia(PHONE);
  const [lang, change] = useState(language);
  useEffect(() => {
    document.documentElement.lang = locale().slice(0, 2);
    document.title =
      "PackMesh · " + t("main.adminDashboard");
  }, [lang]);
  const picker = (
    <select
      className="language"
      aria-label={t("main.language")}
      value={lang}
      onChange={async (e) => {
        try {
          await setLanguage(e.target.value as Language);
          change(language());
        } catch {
          // Files of the previous build disappear after a deployment.
          if (await ask(t("lazy.thisViewCouldNotBe"), t("lazy.reloadThePage"))) location.reload();
        }
      }}
    >
      {Object.entries(languages).map(([id, { name }]) => <option key={id} value={id}>{phone ? id.toUpperCase() : name}</option>)}
    </select>
  );
  const [view, setView] = useState<Fleet | "pending" | "login" | "error">(
    "pending",
  );
  const [error, setError] = useState("");
  const logout = () => setView("login");
  const [client] = useState(() => api(logout));
  useEffect(() => {
    client
      .state()
      .then(setView)
      .catch((e) => {
        setView((prev) => (prev === "login" ? prev : "error"));
        setError(message(e));
      });
  }, [client]);
  if (typeof view === "object")
    return (
      <Dashboard
        picker={picker}
        initial={view}
        client={client}
        logout={logout}
      />
    );
  return (
    <main className="login">
      <section className="box">
        {brand}
        {picker}
        <h1>{t("main.adminDashboard")}</h1>
        {view === "pending" ? (
          <p role="status">{t("main.checkingSession")}</p>
        ) : view === "error" ? (
          <>
            <p role="alert">{error}</p>
            <button className="outline" onClick={() => location.reload()}>
              {t("main.tryAgain")}
            </button>
          </>
        ) : (
          <a className="primary" href="/auth/login">
            {t("main.signInWithOidc")}
          </a>
        )}
      </section>
    </main>
  );
}
function WindowsCommand({ name }: { name: string }) {
  const command = windowsInstall(window.location.origin, name);
  return (
    <details>
      <summary>Windows x64 (PowerShell)</summary>
      <a href="https://github.com/padawarmik/PackMesh/tree/main/packaging/windows" target="_blank" rel="noreferrer">
        {t("main.prerequisitesPermissionsAndRePairing")}
      </a>
      {command ? (
        <>
          <p>{t("main.installsPackmeshOrUpdatesAn")}</p>
          <CopyCommand label={t("main.copyWindowsInstaller")} command={command} />
        </>
      ) : <p>{t("main.windowsRequiresASupportedHttps")}</p>}
    </details>
  );
}

function PairCommand({ name }: { name: string }) {
  const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
  const target = `${quote(window.location.origin)} ${quote(name)}`;
  return (
    <>
      <h3>{t("main.installOrRepairTheAgent")}</h3>
      <p>
        {t("main.pasteAsARegularUser")}
      </p>
      <CopyCommand
        label={t("main.copyInstallerCommand")}
        command={
          '(installer=$(mktemp) || exit 1; trap \'rm -f -- "$installer"\' EXIT; curl -fsSLo "$installer" --proto \'=https\' --proto-redir \'=https\' https://github.com/padawarmik/PackMesh/releases/latest/download/install.sh && bash "$installer" ' + target + ')'
        }
      />
      <p>
        {t("main.theAgentSendsAnInitial")}
      </p>
    </>
  );
}

function Modal({
  close,
  children,
  busy,
}: {
  close: () => void;
  children: ReactNode;
  busy: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const asking = useRef(false);
  async function leave() {
    // Repeated Escape closes a dialog even when the page prevents it, and sends both events.
    if (asking.current) return;
    asking.current = true;
    const left = !busy && (!unsaved(ref.current) || await discard());
    asking.current = false;
    if (left) close();
    else if (ref.current && !ref.current.open) ref.current.showModal();
  }
  return (
    <dialog
      ref={ref}
      aria-labelledby="title"
      onCancel={(e) => {
        e.preventDefault();
        void leave();
      }}
      onClose={e => { if (!e.currentTarget.open) void leave(); }}
    >
      <button
        className="close"
        disabled={busy}
        aria-label={t("main.close")}
        onClick={() => void leave()}
      >
        ×
      </button>
      {children}
    </dialog>
  );
}
/** Close on an outside click, on Escape, or once an item is chosen. */
function Menu({ label, active, children }: { label: string; active?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    function close(event: Event) {
      const menu = ref.current!;
      if (!menu.open) return;
      if (event instanceof KeyboardEvent) {
        if (event.key !== "Escape") return;
        menu.querySelector("summary")!.focus();
      } else if (menu.querySelector("summary")!.contains(event.target as Node)) return;
      menu.open = false;
    }
    document.addEventListener("click", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("click", close);
      document.removeEventListener("keydown", close);
    };
  }, []);
  return (
    <details className="menu" ref={ref}>
      <summary className={active ? "active" : undefined}><Ellipsis /> <span>{label}</span></summary>
      <div>{children}</div>
    </details>
  );
}
type Message = { text: string; role?: "status" | "alert"; className?: string; close?: () => void };
/** Results of actions. Fixed to the screen: the page can be scrolled, and its content must not move. */
function Messages({ list }: { list: Message[] }) {
  return (
    <div className="toasts">
      {list.map(({ text, role = "status", className = "", close }) => (
        <div className={`toast ${className}`} key={text}>
          <p role={role}>{text}</p>
          {close && <button aria-label={t("main.close")} onClick={close}><X /></button>}
        </div>
      ))}
    </div>
  );
}

/** Second hash segment: "#device/NAME/TAB" or "#security/NAME". */
function deviceName(hash: string) {
  try {
    return decodeURIComponent(hash.split("/")[1] ?? "");
  } catch {
    return undefined;
  }
}

/** Ticks on its own, so the rest of the dashboard does not render every minute. */
function Updated({ at }: { at: number }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => tick(n => n + 1), 30000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <div className="updated" title={new Date(at).toLocaleString(locale())}>
      {t("main.updated")} {ago(at / 1000)}
    </div>
  );
}

function Dashboard({
  picker,
  client,
  initial,
  logout,
}: {
  client: ReturnType<typeof api>;
  picker: ReactNode;
  initial: Fleet;
  logout: () => void;
}) {
  const pages = [
    ["overview", t("main.overview"), LayoutDashboard, t("main.devices")],
    ["matrix", t("matrix.nav"), Grid3X3, t("matrix.heading")],
    ["groups", t("common.groups"), Layers, t("main.packageGroups")],
    ["configs", t("configs.nav"), FileCog, t("configs.title")],
    ["packages", t("common.packages"), Package, t("main.installedPackages")],
    ["updates", t("common.updates"), Download],
    ["security", t("main.security"), ShieldCheck],
    ["history", t("main.history"), History],
  ] as const;
  const [fleet, setFleet] = useState(initial);
  const [hash, setHash] = useState(location.hash);
  const [matrix, setMatrix] = useState(defaultFilters);
  const current = pages.find(([id]) => hash.split("/")[0] === `#${id}`) ?? pages[0];
  const page = hash.startsWith("#device/") ? "device" : current[0];
  const from = window.history.state?.from;
  const device = page === "device" ? deviceName(hash) : undefined;
  const selected = fleet.devices.find((d) => d.name === device);
  const [panel, setPanel] = useState<Panel>(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const [removal, setRemoval] = useState<{ id: number; pkg: string }>();
  const [dismissed, setDismissed] = useState("");
  const [search, setSearch] = useState(""),
    [filter, setFilter] = useState("All");
  const lang = language();
  useEffect(() => {
    setFilter("All");
    setNotice("");
    setError("");
  }, [lang]);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 8000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  const { revision, devices, history, admin } = fleet;
  const user = fleet.user_name || fleet.user;
  const tabs = [
    ["status", t("main.status")],
    ["packages", t("common.packages")],
    ["changes", t("main.changes")],
    ...(admin ? [["problems", t("main.problems")] as const, ["settings", t("main.settings")] as const] : []),
  ] as const;
  const view = hash.split("/")[2];
  const tab = view === "compare" ? view : view === "updates" ? "packages" : tabs.find(([id]) => id === view)?.[0] ?? "status";
  function setTab(id: typeof tab) {
    if (!selected) return;
    setError("");
    const next = `#device/${encodeURIComponent(selected.name)}${id === "status" ? "" : `/${id}`}`;
    // Switching tabs keeps the history entry, so Back still leaves the device.
    window.history.replaceState(window.history.state, "", next);
    setHash(next);
  }
  const [deferred, setDeferred] = useState(false);
  const [stale, setStale] = useState(false);
  const [updated, setUpdated] = useState(Date.now);
  // The change already shown. The server announces the current one on every connection.
  const shown = useRef(initial.change);
  useEffect(() => {
    if (busy) return;
    let active = true;
    let loading = false;
    let pending = false;
    async function refreshLive() {
      if (!active || document.hidden) return;
      if (loading) {
        pending = true;
        return;
      }
      loading = true;
      try {
        const next = await client.state();
        if (!active) return;
        setStale(false);
        setUpdated(Date.now());
        // Keep the draft's base revision for optimistic concurrency checks.
        const hold = (!!panel || (!!selected && admin)) && next.revision !== revision;
        setDeferred(hold);
        shown.current = hold ? undefined : next.change;
        if (!hold) setFleet(next);
        else
          setFleet((old) => ({
            ...old,
            admin: next.admin,
            user: next.user,
            operations: next.operations,
            // Projected gaps belong to the incoming profile, not the open draft.
            devices: old.devices.map((d) => {
              const latest = next.devices.find((n) => n.name === d.name);
              if (!latest) return d;
              return latest.projected
                ? { ...d, operation: latest.operation, uninstall: latest.uninstall }
                : latest;
            }),
          }));
      } catch {
        // Refresh on reconnect even if nothing changed, to clear the warning.
        shown.current = undefined;
        if (active) setStale(true);
      } finally {
        loading = false;
        if (pending) {
          pending = false;
          void refreshLive();
        }
      }
    }
    const events = window.EventSource && new EventSource("/v1/admin/events");
    if (events) {
      events.onmessage = ({ lastEventId }) => {
        if (!lastEventId || lastEventId !== String(shown.current)) void refreshLive();
      };
      events.onerror = refreshLive;
    } else void refreshLive();
    document.addEventListener("visibilitychange", refreshLive);
    // Reconcile even if an intermediary buffers or drops the stream.
    const timer = window.setInterval(refreshLive, 60000);
    return () => {
      active = false;
      events?.close();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshLive);
    };
  }, [client, busy, panel, selected?.name, admin, revision]);
  const profiles = dashboardProfiles(revision, fleet.profiles);
  const operation = removal && (selected?.operation?.id === removal.id
    ? selected.operation
    : fleet.operations.find(op => op.id === removal.id));
  const uninstall = selected && shownUninstall(selected);
  const visible = devices.filter(
    (d) =>
      (filter === "All" ||
        (filter === "attention" ? needsAttention(d, revision)
          : filter === "online" ? d.connection === "online"
          : status(d, revision) === filter)) &&
      [d.name, ...profiles.devices[d.name].groups, ...d.missing].some((s) =>
        s.toLowerCase().includes(search.toLowerCase()),
      ),
  );
  function open(next?: Panel) {
    setRemoval(undefined);
    setPanel(next);
    setDeferred(false);
    setError("");
    setNotice("");
  }
  function reset() {
    setSearch("");
    setFilter("All");
  }
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  async function refresh() {
    const next = await client.state();
    shown.current = next.change;
    setFleet(next);
    setStale(false);
    setUpdated(Date.now());
  }
  async function finish(text: string) {
    open();
    setNotice(text);
    reset();
    try {
      await refresh();
    } catch {
      setError(
        t("main.changeSavedButTheData"),
      );
    }
  }
  function publish(getDraft: () => Profiles) {
    if (!admin) return;
    void run(async () => {
      const draft = validate(getDraft());
      try {
        const result = await client.publish(revision, draft);
        await finish(
          t("main.publishedRevision", { revision: result.revision }),
        );
      } catch (e) {
        if (!(e instanceof Conflict)) throw e;
        open({ kind: "conflict", profiles: draft, id: revision });
        await refresh();
      }
    });
  }
  const removed = removal && `${operation && operation.result !== "queued"
    ? `${t("main.uninstall")} · ${results[operation.result]}`
    : t("main.uninstallQueued")}: ${removal.pkg} · #${removal.id}`;
  const messages: Message[] = [];
  if (busy) messages.push({ text: t("main.processing"), className: "waiting" });
  if (error) messages.push({ text: error, role: "alert", close: () => setError("") });
  // A new result of the same uninstall is shown even if the previous one was closed.
  if (removed && removed !== dismissed) messages.push({ text: removed, close: () => setDismissed(removed),
    role: operation?.finished_at && operation.result !== "ok" ? "alert" : "status" });
  if (notice) messages.push({ text: notice, close: () => setNotice("") });
  const feedback = (
    <>
      <Messages list={messages} />
      {stale && (
        <p role="status">
          {t("main.refreshFailedRetryingShortly")}
        </p>
      )}
      {deferred && (
        <p role="status">
          {t("main.aNewerProfileWillAppear")}
        </p>
      )}
    </>
  );

  // The view on the screen. The address is already the next one when "hashchange" arrives.
  const shownHash = useRef(hash);
  shownHash.current = hash;
  useEffect(() => {
    // Every history entry knows its position, so a rejected step can be undone in the right direction.
    const at = () => window.history.state?.at as number | undefined;
    const stamp = (position: number, from?: string) =>
      window.history.replaceState({ from, ...window.history.state, at: position }, "");
    if (at() === undefined) stamp(0);
    let position = at()!;
    async function navigate() {
      if (window.location.hash === shownHash.current) return;
      if (unsaved() && !await discard()) {
        // The reader may have returned with the browser buttons while the question was open.
        if (window.location.hash !== shownHash.current) window.history.go(position - (at() ?? position + 1));
        return;
      }
      const next = window.location.hash;
      if (next === shownHash.current) return;
      // Keep the originating view on this history entry, including on reload.
      if (at() === undefined) stamp(position + 1, shownHash.current || "#overview");
      position = at()!;
      open();
      setHash(next);
      window.scrollTo(0, 0);
    }
    const changed = () => void navigate();
    window.addEventListener("hashchange", changed);
    return () => window.removeEventListener("hashchange", changed);
  }, []);
  function edit(d: Device) {
    if (!busy) location.hash = `device/${encodeURIComponent(d.name)}`;
  }
  // Devices are opened from the overview, so it stays marked on their pages.
  const section = page === "device" ? "overview" : page;
  const outdated = devices.filter(d => d.paired && d.system?.pending_updates).length;
  const proposals = devices.reduce((sum, d) => sum + (d.drafts?.length ?? 0), 0);
  const phone = useMedia(PHONE);
  const narrow = useMedia(NARROW);
  const tools = admin ? [
    ["mcp", t("common.aiAgentsMcp"), Bot],
    ["notifications", t("common.notificationsNtfy"), Bell],
    ["json", t("common.jsonEditor"), FileJson],
  ] as const : [];
  const extra = (id: string) => narrow && ["matrix", "groups", "configs", "history"].includes(id);
  const links = (shown: readonly (typeof pages)[number][]) => shown.map(([id, name, Icon]) => (
    <a
      key={name}
      href={`#${id}`}
      title={name}
      aria-label={name}
      aria-disabled={busy}
      aria-current={page === id ? "page" : section === id ? "true" : undefined}
      className={section === id ? "active" : ""}
      onClick={(e) => { if (busy) e.preventDefault(); }}
    >
      <Icon />
      <span>{name}</span>
      {id === "groups" && <b>{Object.keys(profiles.groups).length}</b>}
      {id === "configs" && admin && !!proposals && <b title={t("configs.proposals")}>{proposals}</b>}
      {id === "updates" && !!outdated && <b title={t("updates.devicesWithUpdates")}>{outdated}</b>}
    </a>
  ));
  return (
    <div className="shell">
      <header className="side">
        {brand}
        <nav aria-label={t("main.views")}>
          {links(pages.filter(([id]) => !extra(id)))}
          {narrow && <Menu label={t("main.more")} active={extra(section)}>
            {links(pages.filter(([id]) => extra(id)))}
            {phone && tools.map(([kind, label, Icon]) => (
              <button key={kind} disabled={busy} onClick={() => open({ kind })}><Icon /> {label}</button>
            ))}
          </Menu>}
        </nav>
        <div className="side-foot">
          <div className="account">
            <div className="identity" title={fleet.user}>
              <strong>{user}</strong>
              <small>{admin ? "Administrator" : t("main.viewer")}</small>
            </div>
            <button
              title={t("main.signOutUser", { user })}
              aria-label={t("main.signOut")}
              disabled={busy}
              onClick={() =>
                run(async () => {
                  await client.logout();
                  logout();
                })
              }
            >
              <LogOut />
            </button>
          </div>
          <div className="server-version">
            {t("main.serverV")}
            {fleet.server_version} · {t("common.revision")}
            {revision}
          </div>
          <Updated at={updated} />
          <div className="actionsBar">
            {picker}
            {!phone && tools.map(([kind, label, Icon]) => (
              <button key={kind} title={label} aria-label={label} disabled={busy} onClick={() => open({ kind })}><Icon /></button>
            ))}
            <button
              title={t("main.refresh")}
              aria-label={t("main.refresh")}
              disabled={busy}
              onClick={() => run(refresh)}
            >
              <RefreshCw />
            </button>
          </div>
        </div>
      </header>
      <main aria-busy={busy}>
        <div className="title">
          <div>
            {page === "device" && (
              <button
                className="device-back"
                disabled={busy}
                onClick={() => from ? window.history.back() : location.hash = "#overview"}
              >
                <ArrowLeft />
                {from?.startsWith("#security")
                  ? t("main.backToSecurity")
                  : from?.startsWith("#device/")
                    ? `${t("main.backTo")} ${deviceName(from)}`
                    : from?.startsWith("#packages")
                      ? t("main.backToPackages")
                      : from?.startsWith("#matrix") ? t("matrix.back") : from?.startsWith("#updates") ? t("updates.back") : t("main.backToOverview")}
              </button>
            )}
            <h1>{page === "device"
              ? selected?.name ?? t("common.deviceNotFound")
              : current[3] ?? current[1]}</h1>
            {selected && <DeviceMeta device={selected} />}
            {selected?.operation && selected.operation.action !== "remove" && (
              <p aria-live="polite" className={selected.operation.finished_at && selected.operation.result !== "ok" ? "amber" : ""}>
                {t("main.sync")}
                {selected.operation.id} · {results[selected.operation.result]}
              </p>
            )}
          </div>
          {page === "overview" && admin && (
            <div className="row">
              {!!devices.length && (
                <button
                  className="outline"
                  disabled={busy}
                  onClick={() => open({ kind: "bulk" })}
                >
                  <ListChecks /> {t("main.bulkEdit")}
                </button>
              )}
              <button
                className="primary"
                disabled={busy}
                onClick={() => open({ kind: "device" })}
              >
                <Plus /> {t("common.addDevice")}
              </button>
            </div>
          )}
          {selected && (
            <div className="row device-actions">
              {devices.length > 1 && (
                <button className="outline" aria-pressed={tab === "compare"} onClick={() => setTab(tab === "compare" ? "status" : "compare")}>
                  <Columns2 /> {t("main.compareProfile")}
                </button>
              )}
              {admin && (
                <>
                  <Menu label={t("main.more")}>
                  {selected.paired && (
                  <button
                    disabled={busy}
                    onClick={() =>
                      run(async () =>
                        open({
                          kind: "code",
                          name: selected.name,
                          ...(await client.pair(selected.name)),
                        }),
                      )
                    }
                  >
                    {t("main.generateCode")}
                  </button>
                  )}
                  <button
                    className="danger"
                    disabled={busy}
                    onClick={async () => {
                      if (
                        await ask(
                          t("main.revokeAccessForTheProfile", { name: selected.name }),
                          t("main.revokeAccess"),
                          true,
                        )
                      )
                        run(async () => {
                          await client.revoke(selected.name);
                          await finish(
                            t("main.accessRevokedFor", { name: selected.name }),
                          );
                        });
                    }}
                  >
                    {t("main.revokeAccess")}
                  </button>
                  </Menu>
                  {selected.paired && (
                    <button
                      className="primary"
                      disabled={
                        busy || !!selected.operation &&
                        !selected.operation.finished_at
                      }
                      onClick={() =>
                        run(async () => {
                          const id = await client.sync(selected.name);
                          setNotice(
                            t("main.syncNumber", { id }),
                          );
                        })
                      }
                    >
                      {t("main.syncNow")}
                    </button>
                  )}
                  {!selected.paired && (
                  <button
                    className="primary"
                    disabled={busy}
                    onClick={() =>
                      run(async () =>
                        open({
                          kind: "code",
                          name: selected.name,
                          ...(await client.pair(selected.name)),
                        }),
                      )
                    }
                  >
                    {t("main.generateCode")}
                  </button>
                  )}
                </>
              )}
            </div>
          )}
          {admin && page === "configs" && (
            <button className="outline" disabled={busy} onClick={() => open({ kind: "config" })}>
              <Plus /> {t("configs.add")}
            </button>
          )}
          {admin && page === "groups" && (
            <button
              className="primary"
              disabled={busy}
              onClick={() => open({ kind: "group" })}
            >
              <Plus />
              {t("common.addGroup")}
            </button>
          )}
        </div>
        {!panel && feedback}
        {page === "configs" && (
          <Lazy key="configs"><Configs fleet={{ ...fleet, profiles }} busy={busy} edit={app => open({ kind: "config", app })}
            review={(device, app) => run(async () => {
              const draft = (await client.configDrafts(device))[app];
              if (draft) open({ kind: "config", app, proposal: { ...draft, device } });
              else await refresh();
            })}
            request={(device, app, action) => run(async () => {
              try {
                await client.requestConfig(device, app, action);
              } catch (e) {
                throw e instanceof Conflict ? Error(t("configs.busy")) : e;
              } finally {
                await refresh();
              }
            })}
            cancel={(device, app) => run(async () => {
              await client.cancelConfigRequest(device, app);
              await refresh();
            })}
            reject={(device, app) => run(async () => {
              await client.rejectConfig(device, app);
              await refresh();
            })} /></Lazy>
        )}
        {selected && (
          <fieldset className="device-page" disabled={busy} key={selected.name}>
            <div className="tabs device-tabs">
              {tabs.map(([id, label]) => (
                <button
                  key={id}
                  aria-pressed={tab === id}
                  className={tab === id ? "on" : ""}
                  onClick={() => setTab(id)}
                >
                  {label}{id === "problems" && !!selected.problems && <> <span>{selected.problems}</span></>}
                </button>
              ))}
            </div>
            {!removal && uninstall && (
              <p role={uninstall.finished_at && (uninstall.result !== "ok" || uninstall.removal_failed?.length) ? "alert" : "status"}>
                {t("main.uninstallNumber")}{uninstall.id} · {results[uninstall.result]}
                {uninstall.removal && <>: {uninstall.removal.name}</>}
                {!!uninstall.removal_failed?.length && <><br />
                  {t("main.uninstallFailed")} {uninstall.removal_failed.join(", ")}</>}
                {!!uninstall.removal_next?.length && <><br />
                  {uninstall.finished_at ? t("main.uninstallNotStarted") : t("main.uninstallNext")}{" "}
                  {uninstall.removal_next.map(item => item.name).join(", ")}</>}
              </p>
            )}
            {(tab === "packages" || tab === "changes" || tab === "problems") && <div className="box pad"><Lazy key={tab}>
            {tab === "packages" && !selected.paired && (
              <p>{t("main.theListAppearsOnceThe")}</p>
            )}
            {tab === "packages" && selected.paired && (
              <Inventory
                key={view}
                updates={view === "updates"}
                name={selected.name}
                fleet={fleet}
                load={client.inventory}
                remove={busy || stale || deferred || (removal && !operation?.finished_at)
                  ? undefined
                  : (items, done) => run(async () => {
                      setRemoval(undefined);
                      const name = items.map(item => item.name).join(", ");
                      try {
                        if (items.length === 1) {
                          const id = await client.remove(selected.name, items[0]);
                          setRemoval({ id, pkg: name });
                        } else {
                          // Each package gets its own operation, shown from the live state.
                          await client.removeMany(selected.name, items);
                          done?.();
                          // The packages are queued even if this fails.
                          await refresh().catch(() => setError(t("main.changeSavedButTheData")));
                        }
                      } catch {
                        setError(t("main.failedToQueueUninstallRefresh", { name }));
                      }
                    })}
                publish={publish}
              />
            )}
            {tab === "changes" && (
              <Changes name={selected.name} seen={selected.last_seen} load={client.changes} />
            )}
            {tab === "problems" && (
              <Problems name={selected.name} load={client.problems}
                changed={`${selected.last_seen} ${selected.operation?.id} ${selected.operation?.result}`} />
            )}
            </Lazy></div>}
            {tab === "status" && <DeviceSummary device={selected} fleet={fleet} load={client.inventory}
              settings={admin ? () => setTab("settings") : undefined} />}
            {tab === "compare" && <Comparison device={selected} fleet={fleet} edit={edit} />}
            {/* Stays mounted, so switching tabs never discards a draft. */}
            {admin && (
              <section className="box pad device-form" hidden={tab !== "settings"}>
                <Lazy><ProfileForm
                  key={revision}
                  report={selected}
                  reports={devices}
                  busy={busy}
                  search={client.catalog}
                  panel={{ kind: "device", name: selected.name }}
                  profiles={profiles}
                  publish={publish}
                /></Lazy>
              </section>
            )}
          </fieldset>
        )}
        {page === "matrix" && <Lazy key="matrix">
          <FleetMatrix fleet={fleet} filters={matrix} setFilters={setMatrix}
            comparing={hash === "#matrix/compare"} switchView={compare => {
              const next = compare ? "#matrix/compare" : "#matrix";
              window.history.replaceState(window.history.state, "", next);
              setHash(next);
            }} />
        </Lazy>}
        {page === "security" && <Lazy key="security"><Security key={hash} device={deviceName(hash)} fleet={fleet} client={client} /></Lazy>}
        {page === "updates" && <Lazy key="updates"><Rollouts client={client} fleet={fleet} hash={hash} go={next => {
          window.history.replaceState(window.history.state, "", next);
          setHash(next);
        }} /></Lazy>}
        {page === "overview" && !!devices.length && (
          <div className="row controls">
            <div className="tabs" role="group" aria-label={t("main.quickFilter")}>
              {([
                ["All", t("common.all"), devices.length],
                ["attention", t("main.needAttention"), devices.filter((d) => needsAttention(d, revision)).length],
                ["online", t("main.online"), devices.filter((d) => d.connection === "online").length],
              ] as const).map(([id, label, count]) => (
                <button key={id} aria-pressed={filter === id} className={filter === id ? "on" : ""} onClick={() => setFilter(id)}>
                  {label} <span>{count}</span>
                </button>
              ))}
            </div>
            <div className="search">
              <Search />
              <input
                type="search"
                aria-label={t("main.searchDevices")}
                placeholder={t("main.deviceGroupOrMissingPackage")}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <select
              aria-label={t("main.deviceStatus")}
              value={["attention", "online"].includes(filter) ? "All" : filter}
              onChange={(e) => setFilter(e.target.value)}
            >
              <option value="All">
                {t("main.allStatuses")}
              </option>
              {[...new Set(devices.map((d) => status(d, revision)))].map(
                (s) => (
                  <option key={s}>{s}</option>
                ),
              )}
            </select>
          </div>
        )}
        {page === "overview" && filter === "All" && !search && (
          <Attention fleet={fleet} showAll={() => setFilter("attention")} />
        )}
        {page === "overview" && (
          !devices.length ? <section className="box empty">{t("common.noDevices")}</section>
          : !visible.length ? <button onClick={reset}>{t("main.noResultsClearFilters")}</button>
          : <Inspector fleet={fleet} devices={visible} busy={busy} search={search}
              edit={admin ? name => open({ kind: "device", name }) : undefined} />
        )}
        {page === "groups" && (
          <Groups profiles={profiles} admin={admin} busy={busy} edit={(name) => open({ kind: "group", name })} />
        )}
        {page === "groups" && admin && devices.filter(d => d.paired).length > 1 && (
          <Lazy key="common"><CommonGroup key={revision} fleet={fleet} load={client.inventory} publish={publish} /></Lazy>
        )}
        {page === "packages" && (
          <Lazy key="packages"><Packages find={client.packages} initial={deviceName(hash) ?? ""} devices={devices} /></Lazy>
        )}
        {page === "history" && (
          <Lazy key="history"><div className="history-grid">
            <Operations load={client.operations} devices={devices.map(d => d.name)} changed={fleet}
              actor={id => id === fleet.user ? user : id} />
            <Revisions
              revision={revision}
              history={history}
              busy={busy}
              open={id => run(async () => open({ kind: "revision", id, profiles: await client.revision(id) }))}
            />
            <Reports fleet={fleet} />
          </div></Lazy>
        )}
      </main>
      {panel && (
        <Modal
          key={panel.kind}
          busy={busy}
          close={() => open()}
        >
          <fieldset disabled={busy}><Lazy>
            {admin && panel.kind === "mcp" && <McpAccess client={client} />}
            {admin && panel.kind === "notifications" && <Notifications enabled={fleet.notifications} client={client} />}
            {admin && panel.kind === "config" && (
              <ConfigForm panel={panel} profiles={profiles} reports={devices} publish={publish} />
            )}
            {admin && panel.kind === "bulk" && (
              <BulkForm profiles={profiles} publish={publish} reports={devices} />
            )}
            {admin &&
              (panel.kind === "group" ||
                panel.kind === "device" ||
                panel.kind === "json") && (
                <div>
                  <ProfileForm
                    search={client.catalog}
                    panel={panel}
                    profiles={profiles}
                    publish={publish}
                    reports={devices}
                    busy={busy}
                  />
                </div>
              )}
            {admin && panel.kind === "code" && (
              <>
                <h2 id="title">
                  {t("main.pairing")} {panel.name}
                </h2>
                <WindowsCommand name={panel.name} />
                <strong>Linux</strong>
                <PairCommand name={panel.name} />
                <p>
                  {t("main.ifPromptedEnterTheCode")}
                </p>
                <pre className="code">{panel.code}</pre>
                <p>
                  {t("main.closeTheDialogToHide")}
                </p>
              </>
            )}
            {panel.kind === "conflict" && (
              <>
                <h2 id="title">{t("main.revisionConflict")}</h2>
                <p>
                  {t("main.changesWereNotPublishedFor")}
                  {panel.id}.
                  {t("main.someonePublishedAnotherChangeIn")}
                </p>
                {/* The same revision means that the current profiles have not loaded yet. */}
                {panel.id !== revision && <ChangeSummary title={t("main.yourDraftComparedWithThe")}
                  before={profiles} after={panel.profiles} reports={devices} />}
                <details>
                  <summary>{t("main.draftInJson")}</summary>
                  <pre>{JSON.stringify(panel.profiles, null, 2)}</pre>
                </details>
              </>
            )}
            {panel.kind === "revision" && (
              <>
                <h2 id="title">
                  {t("common.revision")}
                  {panel.id}
                </h2>
                {panel.id !== revision && (
                  <ChangeSummary title={t("main.afterRestoringThisRevision")}
                    before={profiles} after={panel.profiles} reports={devices} />
                )}
                <details>
                  <summary>{t("main.fullRevisionInJson")}</summary>
                  <pre>{JSON.stringify(panel.profiles, null, 2)}</pre>
                </details>
                {admin && panel.id !== revision && (
                  <button
                    className="primary"
                    onClick={async () => {
                      if (
                        await ask(
                          t("main.replaceAllProfilesAndFiles", { revision: panel.id }),
                          t("main.restore"),
                          true,
                        )
                      )
                        publish(() => panel.profiles);
                    }}
                  >
                    {t("main.restoreAsANewRevision")}
                  </button>
                )}
              </>
            )}
          </Lazy></fieldset>
          {feedback}
        </Modal>
      )}
    </div>
  );
}
await restoreLanguage();
createRoot(document.getElementById("root")!).render(<><App /><ConfirmHost /></>);