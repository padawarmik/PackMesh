import { windowsInstall } from "./windows-install.ts";
import { language, setLanguage, t, locale } from "./i18n.ts";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { api, Conflict } from "./api";
import {
  results,
  autoWarning,
  dashboardProfiles,
  validate,
  type Profiles,
  type Device,
  type Fleet,
} from "./profiles";
import { BulkForm, ProfileForm } from "./ProfileForm";
import { Security } from "./Security";
import { Inventory } from "./Inventory";
import { Changes } from "./Changes";
import { Rollouts } from "./Rollouts";
import "./style.css";

import {
  ArrowLeft,
  ShieldCheck,
  LayoutDashboard,
  Columns2,
  Layers,
  History,
  Download,
  Search,
  RefreshCw,
  LogOut,
  FileJson,
  Plus,
  ListChecks,
} from "lucide-react";
import { Card, Comparison, Reports, DeviceSummary, status } from "./Devices";
const brand = (
  <div className="brand">
    <svg
      viewBox="0 0 32 34"
      fill="none"
      stroke="#78e7c2"
      strokeWidth="2.5"
      strokeLinejoin="round"
    >
      <path d="M16 2 29 9.5 16 17 3 9.5Z M3 9.5V24l13 7.5L29 24V9.5M16 17v14.5M9.5 6l13 7.5v7.4L16 25l-6.5-4v-7.5L22.5 6" />
    </svg>
    <span>PackMesh</span>
  </div>
);
type Panel =
  | { kind: "device" | "group"; name?: string }
  | { kind: "revision" | "conflict"; profiles: Profiles; id: number }
  | { kind: "code"; name: string; code: string }
  | { kind: "json" }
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
        {picker}
        {brand}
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
function CopyCommand({ command, label }: { command: string; label: string }) {
  const [copied, setCopied] = useState<boolean>();
  async function copy() {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }
  return (
    <>
      <code className="apply-command">{command}</code>
      <button className="outline" onClick={copy}>
        {copied ? t("Skopiowano", "Copied") : label}
      </button>
      {copied === false && (
        <p role="status">
          {t(
            "Zaznacz i skopiuj polecenie ręcznie.",
            "Select and copy the command manually.",
          )}
        </p>
      )}
    </>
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
            "Tylko nowa instalacja. Uruchom w Windows PowerShell x64 jako zwykły użytkownik. Zatwierdź UAC dla usługi i zadania w tle. Wpisz kod w pierwszym oknie. Domyślnie usługa nie może instalować pakietów.",
            "Fresh installs only. Run in x64 Windows PowerShell as a standard user. Approve UAC for the service and background task. Enter the code in the original window. Package installs are disabled by default.",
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
function deviceName(hash: string) {
  try {
    return decodeURIComponent(hash.slice("#device/".length));
  } catch {
    return undefined;
  }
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
    ["compare", t("Porównanie", "Compare"), Columns2, t("Porównanie pakietów", "Package comparison")],
    ["groups", t("Grupy", "Groups"), Layers, t("Grupy pakietów", "Package groups")],
    ["updates", t("Aktualizacje", "Updates"), Download],
    ["security", t("Bezpieczeństwo", "Security"), ShieldCheck],
    ["history", t("Historia", "History"), History],
  ] as const;
  const [fleet, setFleet] = useState(initial);
  const [hash, setHash] = useState(location.hash);
  const current = pages.find(([id]) => hash === `#${id}`) ?? pages[0];
  const page = hash.startsWith("#device/") ? "device" : current[0];
  const from = window.history.state?.from;
  const device = page === "device" ? deviceName(hash) : undefined;
  const selected = fleet.devices.find((d) => d.name === device);
  const [panel, setPanel] = useState<Panel>(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const [tab, setTab] = useState<"profile" | "inventory" | "changes">("profile");
  const inventory = tab === "inventory";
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
  const [deferred, setDeferred] = useState(false);
  const [stale, setStale] = useState(false);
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
        // Keep the draft's base revision for optimistic concurrency checks.
        const hold = (!!panel || (!!selected && admin)) && next.revision !== revision;
        setDeferred(hold);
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
      events.onmessage = refreshLive;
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
      (filter === "All" || status(d, revision) === filter) &&
      [d.name, ...profiles.devices[d.name].groups, ...d.missing].some((s) =>
        s.toLowerCase().includes(search.toLowerCase()),
      ),
  );
  function open(next?: Panel) {
    setTab("profile");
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
    setFleet(await client.state());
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
      const warning = autoWarning(draft, fleet.devices);
      if (warning && !confirm(warning)) return;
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
  const nav = pages.map(([id, name, Icon]) => (
    <button
      disabled={busy}
      key={name}
      title={name}
      aria-label={name}
      aria-current={page === id ? "page" : undefined}
      className={page === id ? "active" : ""}
      onClick={() => { location.hash = id; }}
    >
      <Icon />
      <span>{name}</span>
      {id === "groups" && <b>{Object.keys(profiles.groups).length}</b>}
    </button>
  ));
  return (
    <div className="shell">
      <header className="mast">
        <div className="bar">
          {brand}
          <div className="server-version">
            {t("Serwer v", "Server v")}
            {fleet.server_version} · {t("Rewizja #", "Revision #")}
            {revision}
          </div>
          <div className="identity" title={fleet.user}>
            {fleet.user}{" "}
            <small>{admin ? "Administrator" : t("Obserwator", "Viewer")}</small>
          </div>
          <div className="flex actionsBar">
            {picker}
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
            <button
              title={t(`Wyloguj: ${fleet.user}`, `Sign out: ${fleet.user}`)}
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
        </div>
        <nav aria-label={t("Widoki", "Views")}>{nav}</nav>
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
                {from === "#security"
                  ? t("Wróć do bezpieczeństwa", "Back to security")
                  : from === "#compare"
                    ? t("Wróć do porównania", "Back to comparison")
                    : t("Wróć do przeglądu", "Back to overview")}
              </button>
            )}
            <h1>{page === "device"
              ? selected?.name ?? t("Nie znaleziono urządzenia", "Device not found")
              : current[3] ?? current[1]}</h1>
            {page === "overview" && (
              <p>
                {t("Wszystkie:", "Total:")} {devices.length} · Online:{" "}
                {devices.filter((d) => d.connection === "online").length}
              </p>
            )}
            {page === "compare" && (
              <p>
                {t(
                  "Tylko pakiety zarządzane. Stan nieznany oznacza brak aktualnych danych.",
                  "Managed packages only. Unknown means there is no current data.",
                )}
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
          <fieldset className="device-page box" disabled={busy} key={selected.name}>
            <div className="tabs device-tabs">
              {([
                ["profile", t("Profil", "Profile")],
                ["inventory", t("Zainstalowane pakiety", "Installed packages")],
                ["changes", t("Historia pakietów", "Package history")],
              ] as const).map(([id, label]) => (
                <button
                  key={id}
                  aria-pressed={tab === id}
                  className={tab === id ? "on" : ""}
                  onClick={() => {
                    setError("");
                    setTab(id);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
            {!removal && selected.operation?.action === "remove" && (
              <p role={selected.operation.finished_at && selected.operation.result !== "ok" ? "alert" : "status"}>
                {t("Odinstalowanie #", "Uninstall #")}{selected.operation.id} · {results[selected.operation.result]}
              </p>
            )}
            {inventory && !selected.paired && (
              <p>
                {t(
                  "Najpierw sparuj urządzenie w zakładce Profil.",
                  "Pair the device in the Profile tab first.",
                )}
              </p>
            )}
            {inventory && selected.paired && (
              <Inventory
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
            <div hidden={tab !== "profile"}>
              <DeviceSummary device={selected} fleet={fleet} />
              {selected.operation && selected.operation.action !== "remove" && (
                <p role="status">
                  {t("Synchronizacja #", "Sync #")}
                  {selected.operation.id} ·{" "}
                  {results[selected.operation.result]}
                </p>
              )}
              {admin && (
                <div className="row">
                  {selected.paired && (
                    <button
                      className="outline"
                      disabled={
                        !!selected.operation &&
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
                  <button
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
                  <button
                    className="danger"
                    onClick={() => {
                      if (
                        confirm(
                          t(
                            `Cofnąć dostęp dla ${selected.name}? Profil pozostanie.`,
                            `Revoke access for ${selected.name}? The profile will be kept.`,
                          ),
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
                </div>
              )}
              {admin && <hr />}
              {admin && (
                <ProfileForm
                  key={revision}
                  report={selected}
                  search={client.catalog}
                  panel={{ kind: "device", name: selected.name }}
                  profiles={profiles}
                  publish={publish}
                />
              )}
            </div>
          </fieldset>
        )}
        {page === "security" && <Security fleet={fleet} client={client} />}
        {page === "updates" && <Rollouts client={client} fleet={fleet} />}
        {page === "overview" && !!devices.length && (
          <div className="row controls">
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
              value={filter}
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
        {(page === "overview" || page === "compare") && !devices.length && (
          <section className="box empty">
            {t("Brak urządzeń.", "No devices.")}
          </section>
        )}
        {page === "overview" && !!devices.length && (
          <div className="cards box">
            <div className="columns" aria-hidden="true">
              <span>{t("Urządzenie", "Device")}</span>
              <span>{t("Połączenie", "Connection")}</span>
              <span>{t("Tryb i grupy", "Mode and groups")}</span>
              <span>{t("Pakiety w profilu", "Profile packages")}</span>
            </div>
            {visible.map((d) => (
              <Card
                key={d.name}
                device={d}
                fleet={fleet}
                busy={busy}
                onClick={() => edit(d)}
              />
            ))}
            {!visible.length && (
              <button onClick={reset}>
                {t("Brak wyników. Wyczyść filtry", "No results. Clear filters")}
              </button>
            )}
          </div>
        )}
        {page === "compare" && !!devices.length && (
          <Comparison fleet={fleet} edit={edit} />
        )}
        {page === "groups" && (
          <section className="box">
            {Object.entries(profiles.groups).map(([name, packages]) => (
              <div className="spread group" key={name}>
                <div className="grow">
                  <b>{name}</b>
                  <code>
                    {packages.join(" · ") || t("Brak pakietów", "No packages")}
                  </code>
                </div>
                <span className="muted">
                  {t("Urządzenia:", "Devices:")}{" "}
                  {
                    devices.filter((d) =>
                      profiles.devices[d.name].groups.includes(name),
                    ).length
                  }
                </span>
                {admin && (
                  <button
                    className="outline"
                    disabled={busy}
                    onClick={() => open({ kind: "group", name })}
                  >
                    {t("Edytuj", "Edit")}
                  </button>
                )}
              </div>
            ))}
            {!Object.keys(profiles.groups).length && (
              <p className="empty">{t("Brak grup.", "No groups.")}</p>
            )}
          </section>
        )}
        {page === "history" && (
          <>
            <Reports fleet={fleet} />
            <section className="box">
              <div className="boxhead">
                <h2>{t("Ostatnie operacje", "Recent operations")}</h2>
              </div>
              {!fleet.operations.length && (
                <p className="empty">{t("Brak operacji.", "No operations.")}</p>
              )}
              {fleet.operations.map((op) => (
                <div key={op.id} className="group">
                  <strong>
                    #{op.id} · {op.device ?? t("Flota", "Fleet")} · {op.action}{" "}
                    · {results[op.result]}
                  </strong>
                  <div>
                    {op.actor} ·{" "}
                    {new Date(op.requested_at).toLocaleString(locale())}
                    {op.started_at &&
                      ` · Start: ${new Date(op.started_at).toLocaleString(locale())}`}
                    {op.finished_at &&
                      ` · ${t("Koniec", "End")}: ${new Date(op.finished_at).toLocaleString(locale())}`}
                  </div>
                </div>
              ))}
            </section>
            <section className="box">
              <div className="boxhead">
                <h2>{t("Rewizje profili", "Profile revisions")}</h2>
              </div>
              {revision === 0 ? (
                <p className="empty">
                  {t("Brak opublikowanych rewizji.", "No published revisions.")}
                </p>
              ) : (
                [...new Set([revision, ...history])]
                  .sort((a, b) => b - a)
                  .map((id) => (
                    <div key={id} className="row group">
                      <strong className="grow">
                        {t("Rewizja #", "Revision #")}
                        {id}
                      </strong>
                      {id === revision && (
                        <span>{t("Aktualna", "Current")}</span>
                      )}
                      <button
                        disabled={busy}
                        onClick={() =>
                          run(async () =>
                            open({
                              kind: "revision",
                              id,
                              profiles: await client.revision(id),
                            }),
                          )
                        }
                      >
                        {t("Zobacz #", "View #")}
                        {id}
                      </button>
                    </div>
                  ))
              )}
            </section>
          </>
        )}
      </main>
      {panel && (
        <Modal
          key={panel.kind}
          busy={busy}
          close={() => open()}
        >
          <fieldset disabled={busy}>
            {admin && panel.kind === "bulk" && (
              <BulkForm profiles={profiles} publish={publish} />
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
                    "Skopiuj projekt i porównaj go z aktualnymi profilami przed ponowną próbą.",
                    "Copy your draft and compare it with current profiles before trying again.",
                  )}
                </p>
                <pre>{JSON.stringify(panel.profiles, null, 2)}</pre>
              </>
            )}
            {panel.kind === "revision" && (
              <>
                <h2 id="title">
                  {t("Rewizja #", "Revision #")}
                  {panel.id}
                </h2>
                <pre>{JSON.stringify(panel.profiles, null, 2)}</pre>
                {admin && panel.id !== revision && (
                  <button
                    className="primary"
                    onClick={() => {
                      if (
                        confirm(
                          t(
                            `Zastąpić wszystkie profile i pliki rewizją #${panel.id}? Pominięte urządzenia stracą dostęp.`,
                            `Replace all profiles and files with revision #${panel.id}? Omitted devices will lose access.`,
                          ),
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
          </fieldset>
          {feedback}
        </Modal>
      )}
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);