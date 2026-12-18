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
const pages = [
  ["Przegląd", LayoutDashboard, "Urządzenia"],
  ["Porównanie", Columns2, "Porównanie pakietów"],
  ["Grupy", Layers, "Grupy pakietów"],
  ["Aktualizacje", Download, "Aktualizacje"],
  ["Historia", History, "Historia"],
] as const;
type Panel =
  | { kind: "device" | "group"; name?: string }
  | { kind: "revision" | "conflict"; profiles: Profiles; id: number }
  | { kind: "code"; name: string; code: string }
  | { kind: "json" }
  | { kind: "bulk" };
function message(e: unknown) {
  return e instanceof Error ? e.message : "Żądanie nie powiodło się.";
}

function App() {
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
    return <Dashboard initial={view} client={client} logout={logout} />;
  return (
    <main className="login">
      <section className="box">
        {brand}
        <h1>Panel administracyjny</h1>
        {view === "pending" ? (
          <p role="status">Sprawdzanie sesji…</p>
        ) : view === "error" ? (
          <>
            <p role="alert">{error}</p>
            <button className="outline" onClick={() => location.reload()}>
              Spróbuj ponownie
            </button>
          </>
        ) : (
          <a className="primary" href="/auth/login">
            Zaloguj przez OIDC
          </a>
        )}
      </section>
    </main>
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
        aria-label="Zamknij"
        onClick={close}
      >
        ×
      </button>
      {children}
    </dialog>
  );
}
function Dashboard({
  client,
  initial,
  logout,
}: {
  client: ReturnType<typeof api>;
  initial: Fleet;
  logout: () => void;
}) {
  const [fleet, setFleet] = useState(initial),
    [page, setPage] = useState(0);
  const [panel, setPanel] = useState<Panel>(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const [inventory, setInventory] = useState(false);
  const [search, setSearch] = useState(""),
    [filter, setFilter] = useState("All");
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
      setError("Zmiana zapisana, ale dane są nieaktualne. Odśwież widok.");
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
        await finish(`Opublikowano rewizję #${result.revision}.`);
      } catch (e) {
        if (!(e instanceof Conflict)) throw e;
        open({ kind: "conflict", profiles: draft, id: revision });
        await refresh();
      }
    });
  }
  const feedback = (
    <>
      {busy && <p role="status">Przetwarzanie…</p>}
      {error && <p role="alert">{error}</p>}
      {stale && (
        <p role="status">Nie udało się odświeżyć danych. Ponowię próbę.</p>
      )}
      {deferred && (
        <p role="status">
          Nowsza wersja profilu pojawi się po zamknięciu okna. Twoje zmiany nie
          zostały nadpisane.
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
            Serwer v{fleet.server_version} · Rewizja #{revision}
          </div>
          <div className="identity" title={fleet.user}>
            {fleet.user} <small>{admin ? "Administrator" : "Obserwator"}</small>
          </div>
          <div className="flex actionsBar">
            {admin && (
              <button
                title="Edytor JSON"
                aria-label="Edytor JSON"
                disabled={busy}
                onClick={() => open({ kind: "json" })}
              >
                <FileJson />
              </button>
            )}
            <button
              title="Odśwież"
              aria-label="Odśwież"
              disabled={busy}
              onClick={() => run(refresh)}
            >
              <RefreshCw />
            </button>
            <button
              title={`Wyloguj: ${fleet.user}`}
              aria-label="Wyloguj"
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
        <nav aria-label="Widoki">{nav}</nav>
      </header>
      <main aria-busy={busy}>
        <div className="title">
          <div>
            <h1>{pages[page][2]}</h1>
            {page === 0 && (
              <p>
                Wszystkie: {devices.length} · Online:{" "}
                {devices.filter((d) => d.connection === "online").length}
              </p>
            )}
            {page === 1 && (
              <p>
                Tylko pakiety zarządzane. Stan nieznany oznacza brak aktualnych
                danych.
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
                  <ListChecks /> Zmień wiele
                </button>
              )}
              <button
                className="primary"
                disabled={busy}
                onClick={() => open({ kind: "device" })}
              >
                <Plus /> Dodaj urządzenie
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
              Dodaj grupę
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
                aria-label="Szukaj urządzenia"
                placeholder="Urządzenie, grupa lub brakujący pakiet"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <select
              aria-label="Stan urządzenia"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            >
              <option value="All">Wszystkie stany</option>
              {[...new Set(devices.map((d) => status(d, revision)))].map(
                (s) => (
                  <option key={s}>{s}</option>
                ),
              )}
            </select>
          </div>
        )}
        {page < 2 && !devices.length && (
          <section className="box empty">Brak urządzeń.</section>
        )}
        {page === 0 && !!devices.length && (
          <div className="cards box">
            <div className="columns" aria-hidden="true">
              <span>Urządzenie</span>
              <span>Połączenie</span>
              <span>Tryb i grupy</span>
              <span>Pakiety w profilu</span>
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
              <button onClick={reset}>Brak wyników. Wyczyść filtry</button>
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
                  <code>{packages.join(" · ") || "Brak pakietów"}</code>
                </div>
                <span className="muted">
                  Urządzenia:{" "}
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
                    Edytuj
                  </button>
                )}
              </div>
            ))}
            {!Object.keys(profiles.groups).length && (
              <p className="empty">Brak grup.</p>
            )}
          </section>
        )}
        {page === 4 && (
          <>
            <Reports fleet={fleet} />
            <section className="box">
              <div className="boxhead">
                <h2>Ostatnie operacje</h2>
              </div>
              {!fleet.operations.length && (
                <p className="empty">Brak operacji.</p>
              )}
              {fleet.operations.map((op) => (
                <div key={op.id} className="group">
                  <strong>
                    #{op.id} · {op.device ?? "Flota"} · {op.action} ·{" "}
                    {results[op.result]}
                  </strong>
                  <div>
                    {op.actor} ·{" "}
                    {new Date(op.requested_at).toLocaleString("pl-PL")}
                    {op.started_at &&
                      ` · Start: ${new Date(op.started_at).toLocaleString("pl-PL")}`}
                    {op.finished_at &&
                      ` · Koniec: ${new Date(op.finished_at).toLocaleString("pl-PL")}`}
                  </div>
                </div>
              ))}
            </section>
            <section className="box">
              <div className="boxhead">
                <h2>Rewizje profili</h2>
              </div>
              {revision === 0 ? (
                <p className="empty">Brak opublikowanych rewizji.</p>
              ) : (
                [...new Set([revision, ...history])]
                  .sort((a, b) => b - a)
                  .map((id) => (
                    <div key={id} className="row group">
                      <strong className="grow">Rewizja #{id}</strong>
                      {id === revision && <span>Aktualna</span>}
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
                        Zobacz #{id}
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
                  {["Profil", "Zainstalowane pakiety"].map((label, i) => (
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
                  <p>Najpierw sparuj urządzenie w zakładce Profil.</p>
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
                      Synchronizacja #{selected.operation.id} ·{" "}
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
                              setNotice(`Synchronizacja #${id}.`);
                            })
                          }
                        >
                          Synchronizuj teraz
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
                        Wygeneruj kod
                      </button>
                      <button
                        className="danger"
                        onClick={() => {
                          if (
                            confirm(
                              `Cofnąć dostęp dla ${selected.name}? Profil pozostanie.`,
                            )
                          )
                            run(async () => {
                              await client.revoke(selected.name);
                              await finish(
                                `Cofnięto dostęp dla ${selected.name}.`,
                              );
                            });
                        }}
                      >
                        Cofnij dostęp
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
                <h2 id="title">Parowanie: {panel.name}</h2>
                <p>Nowa maszyna: sparuj i wyślij pierwszy raport z nazwą hosta, bez instalowania pakietów.</p>
                <code className="apply-command">packmesh-agent provision {window.location.origin} {panel.name}</code>
                <p>Odśwież widok, sprawdź dopasowane grupy i plan. Wybierz tryb ręczny i opublikuj profil.</p>
                <p>
                  Wpisz jednorazowy kod na urządzeniu w ciągu 10 minut. Użycie
                  kodu unieważni poprzedni token urządzenia.
                </p>
                <pre className="code">{panel.code}</pre>
                <p>Zamknij okno, aby ukryć kod. Po sparowaniu odśwież widok.</p>
              </>
            )}
            {panel.kind === "conflict" && (
              <>
                <h2 id="title">Konflikt rewizji</h2>
                <p>
                  Nie opublikowano zmian opartych na rewizji #{panel.id}.
                  Skopiuj projekt i porównaj go z aktualnymi profilami przed
                  ponowną próbą.
                </p>
                <pre>{JSON.stringify(panel.profiles, null, 2)}</pre>
              </>
            )}
            {panel.kind === "revision" && (
              <>
                <h2 id="title">Rewizja #{panel.id}</h2>
                <pre>{JSON.stringify(panel.profiles, null, 2)}</pre>
                {admin && panel.id !== revision && (
                  <button
                    className="primary"
                    onClick={() => {
                      if (
                        confirm(
                          `Zastąpić wszystkie profile i pliki rewizją #${panel.id}? Pominięte urządzenia stracą dostęp.`,
                        )
                      )
                        publish(() => panel.profiles);
                    }}
                  >
                    Przywróć jako nową rewizję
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
