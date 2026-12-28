import { windowsInstall } from "./windows-install.ts";
import { language, locale, setLanguage, t } from "./i18n.ts";
import { lazy, useEffect, useRef, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { api, Conflict } from "./api";
import {
  results,
  dashboardProfiles,
  validate,
  type Profiles,
  type Device,
  type Fleet,
} from "./profiles";
import "./style.css";

import {
  ArrowLeft,
  Bell,
  Bot,
  ShieldCheck,
  LayoutDashboard,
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
  Plus,
  ListChecks,
} from "lucide-react";
import { ago, Attention, Card, Comparison, Reports, DeviceMeta, DeviceSummary, needsAttention, status } from "./Devices";
import { Groups } from "./Groups";
import { CopyCommand } from "./CopyCommand";
import { Lazy } from "./Lazy";
import { ask, ConfirmHost } from "./Confirm";
import { ChangeSummary } from "./ChangeSummary";

const BulkForm = lazy(async () => ({ default: (await import("./ProfileForm")).BulkForm }));
const ProfileForm = lazy(async () => ({ default: (await import("./ProfileForm")).ProfileForm }));
const Security = lazy(async () => ({ default: (await import("./Security")).Security }));
const Inventory = lazy(async () => ({ default: (await import("./Inventory")).Inventory }));
const Changes = lazy(async () => ({ default: (await import("./Changes")).Changes }));
const Problems = lazy(async () => ({ default: (await import("./Problems")).Problems }));
const Notifications = lazy(async () => ({ default: (await import("./Notifications")).Notifications }));
const Packages = lazy(async () => ({ default: (await import("./Packages")).Packages }));
const Rollouts = lazy(async () => ({ default: (await import("./Rollouts")).Rollouts }));
const McpAccess = lazy(async () => ({ default: (await import("./McpAccess")).McpAccess }));
const Operations = lazy(async () => ({ default: (await import("./Operations")).Operations }));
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
  | { kind: "mcp" }
  | { kind: "notifications" }
  | { kind: "bulk" };
function message(e: unknown) {
  return e instanceof Error
    ? e.message
    : t("Żądanie nie powiodło się.", "Request failed.");
}

function App() {
  const [lang, change] = useState(language);
  useEffect(() => {
    document.documentElement.lang = lang;
    document.title =
      "PackMesh · " + t("Panel administracyjny", "Admin dashboard");
  }, [lang]);
  const picker = (
    <select
      className="language"
      aria-label={t("Język", "Language")}
      value={lang}
      onChange={(e) => {
        setLanguage(e.target.value === "en" ? "en" : "pl");
        change(language());
      }}
    >
      <option value="pl">PL</option>
      <option value="en">EN</option>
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
        <h1>{t("Panel administracyjny", "Admin dashboard")}</h1>
        {view === "pending" ? (
          <p role="status">{t("Sprawdzanie sesji…", "Checking session…")}</p>
        ) : view === "error" ? (
          <>
            <p role="alert">{error}</p>
            <button className="outline" onClick={() => location.reload()}>
              {t("Spróbuj ponownie", "Try again")}
            </button>
          </>
        ) : (
          <a className="primary" href="/auth/login">
            {t("Zaloguj przez OIDC", "Sign in with OIDC")}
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
        {t("Wymagania, uprawnienia i ponowne parowanie", "Prerequisites, permissions and re-pairing")}
      </a>
      {command ? (
        <>
          <p>{t(
            "Instaluje PackMesh albo aktualizuje istniejącą instalację. Uruchom w Windows PowerShell x64 jako zwykły użytkownik. Zatwierdź UAC dla usługi i zadania w tle. Wpisz kod w pierwszym oknie. W trybie automatycznym urządzenie samo instaluje pakiety z profilu.",
            "Installs PackMesh or updates an existing installation. Run in x64 Windows PowerShell as a standard user. Approve UAC for the service and background task. Enter the code in the original window. In automatic mode the device installs the packages in its profile on its own.",
          )}</p>
          <CopyCommand label={t("Kopiuj instalator Windows", "Copy Windows installer")} command={command} />
        </>
      ) : <p>{t("Windows wymaga zgodnego adresu HTTPS i identyfikatora urządzenia.", "Windows requires a supported HTTPS origin and device ID.")}</p>}
    </details>
  );
}

function PairCommand({ name }: { name: string }) {
  const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
  const target = `${quote(window.location.origin)} ${quote(name)}`;
  return (
    <>
      <h3>{t("Zainstaluj lub napraw agenta", "Install or repair the agent")}</h3>
      <p>
        {t(
          "Wklej polecenie jako zwykły użytkownik. Instalator zna serwer i urządzenie. Jeśli poprosi o kod, wpisz go w terminalu. Nie aktualizuje całego systemu.",
          "Paste as a regular user. The installer knows the server and device. Enter the code in the terminal if prompted. It does not upgrade the whole system.",
        )}
      </p>
      <CopyCommand
        label={t("Kopiuj instalator", "Copy installer command")}
        command={
          '(installer=$(mktemp) || exit 1; trap \'rm -f -- "$installer"\' EXIT; curl -fsSLo "$installer" --proto \'=https\' --proto-redir \'=https\' https://github.com/padawarmik/PackMesh/releases/latest/download/install.sh && bash "$installer" ' + target + ')'
        }
      />
      <p>
        {t(
          "Agent wyśle pierwszy raport i włączy synchronizację w tle zgodnie z opublikowanym profilem. W trybie Auto może instalować pakiety.",
          "The agent sends an initial report and enables background sync using the published profile. Auto mode can install packages.",
        )}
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
  return (
    <dialog
      ref={ref}
      aria-labelledby="title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <button
        className="close"
        disabled={busy}
        aria-label={t("Zamknij", "Close")}
        onClick={close}
      >
        ×
      </button>
      {children}
    </dialog>
  );
}
/** Close on an outside click, on Escape, or once an item is chosen. */
function Menu({ label, children }: { label: string; children: ReactNode }) {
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
      <summary><Ellipsis /> {label}</summary>
      <div>{children}</div>
    </details>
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
      {t("Zaktualizowano:", "Updated:")} {ago(at / 1000)}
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
    ["overview", t("Przegląd", "Overview"), LayoutDashboard, t("Urządzenia", "Devices")],
    ["groups", t("Grupy", "Groups"), Layers, t("Grupy pakietów", "Package groups")],
    ["packages", t("Pakiety", "Packages"), Package, t("Zainstalowane pakiety", "Installed packages")],
    ["updates", t("Aktualizacje", "Updates"), Download],
    ["security", t("Bezpieczeństwo", "Security"), ShieldCheck],
    ["history", t("Historia", "History"), History],
  ] as const;
  const [fleet, setFleet] = useState(initial);
  const [hash, setHash] = useState(location.hash);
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
  const [search, setSearch] = useState(""),
    [filter, setFilter] = useState("All");
  const lang = language();
  useEffect(() => {
    setFilter("All");
    setNotice("");
    setError("");
  }, [lang]);
  const { revision, devices, history, admin } = fleet;
  const user = fleet.user_name || fleet.user;
  const tabs = [
    ["status", t("Stan", "Status")],
    ["packages", t("Pakiety", "Packages")],
    ["changes", t("Zmiany", "Changes")],
    ...(admin ? [["problems", t("Problemy", "Problems")] as const, ["settings", t("Ustawienia", "Settings")] as const] : []),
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
                ? { ...d, operation: latest.operation }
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
        t(
          "Zmiana zapisana, ale dane są nieaktualne. Odśwież widok.",
          "Change saved, but the data is stale. Refresh the page.",
        ),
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
          t(
            `Opublikowano rewizję #${result.revision}.`,
            `Published revision #${result.revision}.`,
          ),
        );
      } catch (e) {
        if (!(e instanceof Conflict)) throw e;
        open({ kind: "conflict", profiles: draft, id: revision });
        await refresh();
      }
    });
  }
  const feedback = (
    <>
      {busy && <p role="status">{t("Przetwarzanie…", "Processing…")}</p>}
      {error && <p role="alert">{error}</p>}
      {stale && (
        <p role="status">
          {t(
            "Nie udało się odświeżyć danych. Ponowię próbę.",
            "Refresh failed. Retrying shortly.",
          )}
        </p>
      )}
      {deferred && (
        <p role="status">
          {t(
            "Nowsza wersja profilu pojawi się po wyjściu z edytora. Twoje zmiany nie zostały nadpisane.",
            "A newer profile will appear when you leave the editor. Your changes have not been overwritten.",
          )}
        </p>
      )}
      {removal && (
        <p role={operation?.finished_at && operation.result !== "ok" ? "alert" : "status"}>
          {operation && operation.result !== "queued"
            ? `${t("Odinstalowanie", "Uninstall")} · ${results[operation.result]}`
            : t("Zlecono odinstalowanie", "Uninstall queued")}
          {": "}{removal.pkg} · #{removal.id}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
    </>
  );

  useEffect(() => {
    function navigate(event: HashChangeEvent) {
      const next = new URL(event.newURL).hash;
      if (next.startsWith("#device/") && !window.history.state) {
        // Keep the originating view on this history entry, including on reload.
        const from = new URL(event.oldURL).hash || "#overview";
        window.history.replaceState({ from }, "");
      }
      open();
      setHash(next);
      window.scrollTo(0, 0);
    }
    window.addEventListener("hashchange", navigate);
    return () => window.removeEventListener("hashchange", navigate);
  }, []);
  function edit(d: Device) {
    if (!busy) location.hash = `device/${encodeURIComponent(d.name)}`;
  }
  // Devices are opened from the overview, so it stays marked on their pages.
  const section = page === "device" ? "overview" : page;
  const nav = pages.map(([id, name, Icon]) => (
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
    </a>
  ));
  return (
    <div className="shell">
      <header className="side">
        {brand}
        <nav aria-label={t("Widoki", "Views")}>{nav}</nav>
        <div className="side-foot">
          <div className="account">
            <div className="identity" title={fleet.user}>
              <strong>{user}</strong>
              <small>{admin ? "Administrator" : t("Obserwator", "Viewer")}</small>
            </div>
            <button
              title={t(`Wyloguj: ${user}`, `Sign out: ${user}`)}
              aria-label={t("Wyloguj", "Sign out")}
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
            {t("Serwer v", "Server v")}
            {fleet.server_version} · {t("Rewizja #", "Revision #")}
            {revision}
          </div>
          <Updated at={updated} />
          <div className="actionsBar">
            {picker}
            {admin && (
              <button
                title={t("Agenci AI (MCP)", "AI agents (MCP)")}
                aria-label={t("Agenci AI (MCP)", "AI agents (MCP)")}
                disabled={busy}
                onClick={() => open({ kind: "mcp" })}
              >
                <Bot />
              </button>
            )}
            {admin && (
              <button
                title={t("Powiadomienia (ntfy)", "Notifications (ntfy)")}
                aria-label={t("Powiadomienia (ntfy)", "Notifications (ntfy)")}
                disabled={busy}
                onClick={() => open({ kind: "notifications" })}
              >
                <Bell />
              </button>
            )}
            {admin && (
              <button
                title={t("Edytor JSON", "JSON editor")}
                aria-label={t("Edytor JSON", "JSON editor")}
                disabled={busy}
                onClick={() => open({ kind: "json" })}
              >
                <FileJson />
              </button>
            )}
            <button
              title={t("Odśwież", "Refresh")}
              aria-label={t("Odśwież", "Refresh")}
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
                onClick={() => from ? window.history.back() : location.replace("#overview")}
              >
                <ArrowLeft />
                {from?.startsWith("#security")
                  ? t("Wróć do bezpieczeństwa", "Back to security")
                  : from?.startsWith("#device/")
                    ? `${t("Wróć do", "Back to")} ${deviceName(from)}`
                    : from?.startsWith("#packages")
                      ? t("Wróć do pakietów", "Back to packages")
                      : t("Wróć do przeglądu", "Back to overview")}
              </button>
            )}
            <h1>{page === "device"
              ? selected?.name ?? t("Nie znaleziono urządzenia", "Device not found")
              : current[3] ?? current[1]}</h1>
            {selected && <DeviceMeta device={selected} />}
            {selected?.operation && selected.operation.action !== "remove" && (
              <p aria-live="polite" className={selected.operation.finished_at && selected.operation.result !== "ok" ? "amber" : ""}>
                {t("Synchronizacja #", "Sync #")}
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
                  <ListChecks /> {t("Zmień wiele", "Bulk edit")}
                </button>
              )}
              <button
                className="primary"
                disabled={busy}
                onClick={() => open({ kind: "device" })}
              >
                <Plus /> {t("Dodaj urządzenie", "Add device")}
              </button>
            </div>
          )}
          {selected && (
            <div className="row device-actions">
              {devices.length > 1 && (
                <button className="outline" aria-pressed={tab === "compare"} onClick={() => setTab(tab === "compare" ? "status" : "compare")}>
                  <Columns2 /> {t("Porównaj profil", "Compare profile")}
                </button>
              )}
              {admin && (
                <>
                  <Menu label={t("Więcej", "More")}>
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
                    {t("Wygeneruj kod", "Generate code")}
                  </button>
                  )}
                  <button
                    className="danger"
                    disabled={busy}
                    onClick={async () => {
                      if (
                        await ask(
                          t(
                            `Cofnąć dostęp dla ${selected.name}? Profil pozostanie.`,
                            `Revoke access for ${selected.name}? The profile will be kept.`,
                          ),
                          t("Cofnij dostęp", "Revoke access"),
                        )
                      )
                        run(async () => {
                          await client.revoke(selected.name);
                          await finish(
                            t(
                              `Cofnięto dostęp dla ${selected.name}.`,
                              `Access revoked for ${selected.name}.`,
                            ),
                          );
                        });
                    }}
                  >
                    {t("Cofnij dostęp", "Revoke access")}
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
                            t(`Synchronizacja #${id}.`, `Sync #${id}.`),
                          );
                        })
                      }
                    >
                      {t("Synchronizuj teraz", "Sync now")}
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
                    {t("Wygeneruj kod", "Generate code")}
                  </button>
                  )}
                </>
              )}
            </div>
          )}
          {admin && page === "groups" && (
            <button
              className="primary"
              disabled={busy}
              onClick={() => open({ kind: "group" })}
            >
              <Plus />
              {t("Dodaj grupę", "Add group")}
            </button>
          )}
        </div>
        {!panel && feedback}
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
            {!removal && selected.operation?.action === "remove" && (
              <p role={selected.operation.finished_at && selected.operation.result !== "ok" ? "alert" : "status"}>
                {t("Odinstalowanie #", "Uninstall #")}{selected.operation.id} · {results[selected.operation.result]}
              </p>
            )}
            {(tab === "packages" || tab === "changes" || tab === "problems") && <div className="box pad"><Lazy key={tab}>
            {tab === "packages" && !selected.paired && (
              <p>{t("Lista pojawi się po sparowaniu urządzenia.", "The list appears once the device is paired.")}</p>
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
                  : item => run(async () => {
                      setRemoval(undefined);
                      try {
                        const id = await client.remove(selected.name, item);
                        setRemoval({ id, pkg: item.name });
                      } catch {
                        setError(t(
                          `Nie udało się zlecić odinstalowania: ${item.name}. Odśwież raport.`,
                          `Failed to queue uninstall: ${item.name}. Refresh the report.`,
                        ));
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
        {page === "security" && <Lazy key="security"><Security key={hash} device={deviceName(hash)} fleet={fleet} client={client} /></Lazy>}
        {page === "updates" && <Lazy key="updates"><Rollouts client={client} fleet={fleet} /></Lazy>}
        {page === "overview" && filter === "All" && !search && (
          <Attention fleet={fleet} showAll={() => setFilter("attention")} />
        )}
        {page === "overview" && !!devices.length && (
          <div className="row controls">
            <div className="tabs" role="group" aria-label={t("Szybki filtr", "Quick filter")}>
              {([
                ["All", t("Wszystkie", "All"), devices.length],
                ["attention", t("Wymagają uwagi", "Need attention"), devices.filter((d) => needsAttention(d, revision)).length],
                ["online", "Online", devices.filter((d) => d.connection === "online").length],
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
                aria-label={t("Szukaj urządzenia", "Search devices")}
                placeholder={t(
                  "Urządzenie, grupa lub brakujący pakiet",
                  "Device, group or missing package",
                )}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <select
              aria-label={t("Stan urządzenia", "Device status")}
              value={["attention", "online"].includes(filter) ? "All" : filter}
              onChange={(e) => setFilter(e.target.value)}
            >
              <option value="All">
                {t("Wszystkie stany", "All statuses")}
              </option>
              {[...new Set(devices.map((d) => status(d, revision)))].map(
                (s) => (
                  <option key={s}>{s}</option>
                ),
              )}
            </select>
          </div>
        )}
        {page === "overview" && !devices.length && (
          <section className="box empty">
            {t("Brak urządzeń.", "No devices.")}
          </section>
        )}
        {page === "overview" && !!devices.length && (
          <div className="cards box">
            <div className="columns" aria-hidden="true">
              <span>{t("Urządzenie", "Device")}</span>
              <span>{t("Stan agenta", "Agent status")}</span>
              <span>{t("Tryb i grupy", "Mode and groups")}</span>
              <span>{t("Pakiety w profilu", "Profile packages")}</span>
              <span>{t("Aktualizacje", "Updates")}</span>
            </div>
            {visible.map((d) => (
              <Card
                key={d.name}
                device={d}
                fleet={fleet}
                busy={busy}
              />
            ))}
            {!visible.length && (
              <button onClick={reset}>
                {t("Brak wyników. Wyczyść filtry", "No results. Clear filters")}
              </button>
            )}
          </div>
        )}
        {page === "groups" && (
          <Groups profiles={profiles} admin={admin} busy={busy} edit={(name) => open({ kind: "group", name })} />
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
                  {t("Parowanie:", "Pairing:")} {panel.name}
                </h2>
                <WindowsCommand name={panel.name} />
                <strong>Linux</strong>
                <PairCommand name={panel.name} />
                <p>
                  {t(
                    "Jeśli pojawi się prośba o kod, wpisz go w ciągu 10 minut. Użycie kodu unieważni poprzedni token urządzenia.",
                    "If prompted, enter the code within 10 minutes. Using it invalidates the previous device token.",
                  )}
                </p>
                <pre className="code">{panel.code}</pre>
                <p>
                  {t(
                    "Zamknij okno, aby ukryć kod. Po sparowaniu odśwież widok.",
                    "Close the dialog to hide the code. Refresh after pairing.",
                  )}
                </p>
              </>
            )}
            {panel.kind === "conflict" && (
              <>
                <h2 id="title">{t("Konflikt rewizji", "Revision conflict")}</h2>
                <p>
                  {t(
                    "Nie opublikowano zmian opartych na rewizji #",
                    "Changes were not published for revision #",
                  )}
                  {panel.id}.
                  {t(
                    "Ktoś w tym czasie opublikował inną zmianę. Wprowadź swoje zmiany ponownie w aktualnych profilach.",
                    "Someone published another change in the meantime. Make your changes again in the current profiles.",
                  )}
                </p>
                {/* The same revision means that the current profiles have not loaded yet. */}
                {panel.id !== revision && <ChangeSummary title={t("Twój projekt względem aktualnych profili", "Your draft compared with the current profiles")}
                  before={profiles} after={panel.profiles} reports={devices} />}
                <details>
                  <summary>{t("Projekt w JSON", "Draft in JSON")}</summary>
                  <pre>{JSON.stringify(panel.profiles, null, 2)}</pre>
                </details>
              </>
            )}
            {panel.kind === "revision" && (
              <>
                <h2 id="title">
                  {t("Rewizja #", "Revision #")}
                  {panel.id}
                </h2>
                {panel.id !== revision && (
                  <ChangeSummary title={t("Po przywróceniu tej rewizji", "After restoring this revision")}
                    before={profiles} after={panel.profiles} reports={devices} />
                )}
                <details>
                  <summary>{t("Cała rewizja w JSON", "Full revision in JSON")}</summary>
                  <pre>{JSON.stringify(panel.profiles, null, 2)}</pre>
                </details>
                {admin && panel.id !== revision && (
                  <button
                    className="primary"
                    onClick={async () => {
                      if (
                        await ask(
                          t(
                            `Zastąpić wszystkie profile i pliki rewizją #${panel.id}? Pominięte urządzenia stracą dostęp.`,
                            `Replace all profiles and files with revision #${panel.id}? Omitted devices will lose access.`,
                          ),
                          t("Przywróć", "Restore"),
                        )
                      )
                        publish(() => panel.profiles);
                    }}
                  >
                    {t(
                      "Przywróć jako nową rewizję",
                      "Restore as a new revision",
                    )}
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
createRoot(document.getElementById("root")!).render(<><App /><ConfirmHost /></>);