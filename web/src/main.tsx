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
import { Inventory } from "./Inventory";
import { Rollouts } from "./Rollouts";
import "./style.css";

import {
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
function PairCommand({ name }: { name: string }) {
  const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
  const command = `packmesh-agent provision ${quote(window.location.origin)} ${quote(name)}`;
  return (
    <>
      <h3>{t("Zainstaluj i sparuj", "Install and pair")}</h3>
      <p>
        {t(
          "Uruchom jako zwykły użytkownik. Na Arch i CachyOS instalator aktualizuje też cały system. Sprawdź zmiany przed zatwierdzeniem.",
          "Run as a regular user. On Arch and CachyOS the installer also upgrades the entire system. Review changes before confirming.",
        )}
      </p>
      <CopyCommand
        label={t("Kopiuj instalator", "Copy installer command")}
        command={
          '(installer=$(mktemp) || exit 1; trap \'rm -f -- "$installer"\' EXIT; curl -fsSLo "$installer" --proto \'=https\' --proto-redir \'=https\' https://github.com/padawarmik/PackMesh/releases/latest/download/install.sh && bash "$installer")'
        }
      />
      <p>
        {t(
          "W kreatorze wpisz adres HTTPS serwera i ID urządzenia:",
          "In the wizard, enter the HTTPS server URL and device ID:",
        )}{" "}
        <code>{window.location.origin}</code> · <code>{name}</code>.{" "}
        {t(
          "Jeśli konfiguracja już istnieje, instalator pominie kreator.",
          "The installer skips the wizard if a configuration already exists.",
        )}
      </p>
      <h3>{t("Tylko sparuj", "Pair only")}</h3>
      <p>
        {t(
          "Na urządzeniu z zainstalowanym agentem wklej polecenie bez sudo. Agent sparuje urządzenie i wyśle pierwszy raport z nazwą hosta, bez instalowania pakietów.",
          "On the device with the agent installed, paste this command without sudo. It pairs the device and sends the first report with the hostname without installing packages.",
        )}
      </p>
      <CopyCommand
        command={command}
        label={t("Kopiuj polecenie", "Copy command")}
      />
    </>
  );
}

function Modal({
  close,
  children,
  busy,
  dismissOnBackdrop,
}: {
  dismissOnBackdrop: boolean;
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
      closedby={dismissOnBackdrop && !busy ? "any" : "closerequest"}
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
    [t("Przegląd", "Overview"), LayoutDashboard, t("Urządzenia", "Devices")],
    [
      t("Porównanie", "Compare"),
      Columns2,
      t("Porównanie pakietów", "Package comparison"),
    ],
    [t("Grupy", "Groups"), Layers, t("Grupy pakietów", "Package groups")],
    [t("Aktualizacje", "Updates"), Download, t("Aktualizacje", "Updates")],
    [t("Historia", "History"), History, t("Historia", "History")],
  ] as const;
  const [fleet, setFleet] = useState(initial),
    [page, setPage] = useState(0);
  const [panel, setPanel] = useState<Panel>(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const [inventory, setInventory] = useState(false);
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
        const hold = !!panel && next.revision !== revision;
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
  }, [client, busy, panel, revision]);
  const profiles = dashboardProfiles(revision, fleet.profiles);
  const selected =
    panel?.kind === "device"
      ? devices.find((d) => d.name === panel.name)
      : undefined;
  const visible = devices.filter(
    (d) =>
      (filter === "All" || status(d, revision) === filter) &&
      [d.name, ...profiles.devices[d.name].groups, ...d.missing].some((s) =>
        s.toLowerCase().includes(search.toLowerCase()),
      ),
  );
  function open(next?: Panel) {
    setInventory(false);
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
            "Nowsza wersja profilu pojawi się po zamknięciu okna. Twoje zmiany nie zostały nadpisane.",
            "A newer profile will appear when you close this dialog. Your changes have not been overwritten.",
          )}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
    </>
  );

  function go(index: number) {
    open();
    setPage(index);
    window.scrollTo(0, 0);
  }
  function edit(d: Device) {
    if (!busy) open({ kind: "device", name: d.name });
  }
  const nav = pages.map(([name, Icon], index) => (
    <button
      disabled={busy}
      key={name}
      title={name}
      aria-label={name}
      aria-current={page === index ? "page" : undefined}
      className={page === index ? "active" : ""}
      onClick={() => go(index)}
    >
      <Icon />
      <span>{name}</span>
      {index === 2 && <b>{Object.keys(profiles.groups).length}</b>}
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
            <h1>{pages[page][2]}</h1>
            {page === 0 && (
              <p>
                {t("Wszystkie:", "Total:")} {devices.length} · Online:{" "}
                {devices.filter((d) => d.connection === "online").length}
              </p>
            )}
            {page === 1 && (
              <p>
                {t(
                  "Tylko pakiety zarządzane. Stan nieznany oznacza brak aktualnych danych.",
                  "Managed packages only. Unknown means there is no current data.",
                )}
              </p>
            )}
          </div>
          {page === 0 && admin && (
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
          {admin && page === 2 && (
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
        {page === 3 && <Rollouts client={client} fleet={fleet} />}
        {page === 0 && !!devices.length && (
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
        {page < 2 && !devices.length && (
          <section className="box empty">
            {t("Brak urządzeń.", "No devices.")}
          </section>
        )}
        {page === 0 && !!devices.length && (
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
        {page === 1 && !!devices.length && (
          <Comparison fleet={fleet} edit={edit} />
        )}
        {page === 2 && (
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
        {page === 4 && (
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
          dismissOnBackdrop={!!selected}
          close={() => open()}
        >
          <fieldset disabled={busy}>
            {selected && (
              <>
                <h2 id="title">{selected.name}</h2>
                <div className="tabs device-tabs">
                  {[
                    t("Profil", "Profile"),
                    t("Zainstalowane pakiety", "Installed packages"),
                  ].map((label, i) => (
                    <button
                      key={label}
                      aria-pressed={inventory === !!i}
                      className={inventory === !!i ? "on" : ""}
                      onClick={() => {
                        setError("");
                        setInventory(!!i);
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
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
                    publish={publish}
                  />
                )}
                <div hidden={inventory}>
                  <DeviceSummary device={selected} fleet={fleet} />
                  {selected.operation && (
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
                </div>
              </>
            )}
            {admin && panel.kind === "bulk" && (
              <BulkForm profiles={profiles} publish={publish} />
            )}
            {admin &&
              (panel.kind === "group" ||
                panel.kind === "device" ||
                panel.kind === "json") && (
                <div hidden={inventory}>
                  <ProfileForm
                    report={selected}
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
                <details>
                  <summary>Windows (PowerShell)</summary>
                  <a href="https://github.com/padawarmik/PackMesh/releases/latest/download/install.ps1">install.ps1</a>{" · "}
                  <a href="https://github.com/padawarmik/PackMesh/tree/main/packaging/windows" target="_blank" rel="noreferrer">
                    {t("Instalacja i uprawnienia", "Installation and permissions")}
                  </a>
                  {window.location.protocol === "https:" ? (
                    <>
                      <p>{t("Po instalacji uruchom jako zwykły użytkownik w katalogu skryptu:", "After installation, run as a standard user from the script directory:")}</p>
                      <code className="apply-command">{`.\\install.ps1 -Server '${window.location.origin}' -Device '${panel.name.replaceAll("'", "''")}'`}</code>
                    </>
                  ) : <p>{t("Windows wymaga HTTPS.", "Windows requires HTTPS.")}</p>}
                </details>
                <strong>Linux</strong>
                <PairCommand name={panel.name} />
                <p>
                  {t(
                    "Wpisz kod w terminalu w ciągu 10 minut. Użycie kodu unieważni poprzedni token urządzenia.",
                    "Enter the code in the terminal within 10 minutes. Using it invalidates the previous device token.",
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
