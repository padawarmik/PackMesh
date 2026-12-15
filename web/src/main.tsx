import { useEffect, useRef, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { api, Conflict } from "./api";
import { validate, type Profiles, type Device, type Fleet } from "./profiles";
import { ProfileForm } from "./ProfileForm";
import "./style.css";

const brand = (
  <strong className="brand">
    <svg width="30" height="32" viewBox="0 0 30 32" aria-hidden="true">
      <path fill="#132e34" d="M15 0 29 8 15 16 1 8Z M1 11 13.5 18V32L1 25Z" />
      <path fill="#08866e" d="M29 11 16.5 18V32L29 25Z" />
    </svg>
    PackMesh
  </strong>
);
const pages = ["Devices", "Groups", "History", "JSON editor"] as const;
type Panel =
  | { kind: "device" | "group"; name?: string }
  | { kind: "revision" | "conflict"; profiles: Profiles; id: number }
  | { kind: "code"; name: string; code: string }
  | { kind: "json" };
function message(e: unknown) {
  return e instanceof Error ? e.message : "Request failed.";
}
function App() {
  const [session, setSession] = useState<{
    client: ReturnType<typeof api>;
    initial: Fleet;
  }>();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  if (session)
    return <Dashboard {...session} logout={() => setSession(undefined)} />;
  return (
    <main className="login">
      <form
        autoComplete="off"
        onSubmit={async (e) => {
          e.preventDefault();
          const input = e.currentTarget.querySelector("input")!;
          const client = api(input.value.trim());
          input.value = "";
          setError("");
          setBusy(true);
          try {
            setSession({ client, initial: await client.state() });
          } catch (e) {
            setError(message(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        {brand}
        <h1>Fleet administration</h1>
        <p>
          Connect to <code>{location.host}</code>. Your token stays in memory
          until you sign out or reload.
        </p>
        <label>
          Admin token
          <input
            autoFocus
            disabled={busy}
            type="password"
            autoComplete="off"
            required
            pattern=".*\S.*"
          />
        </label>
        {error && <p role="alert">{error}</p>}
        <button disabled={busy} className="primary">
          {busy ? "Connecting…" : "Connect"}
        </button>
      </form>
    </main>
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
        aria-label="Close"
        onClick={close}
      >
        ×
      </button>
      {children}
    </dialog>
  );
}
function status(d: Device, rev: number) {
  if (!d.paired) return "Unpaired";
  if (d.revision === null) return "No report";
  if (d.revision !== rev) return "Outdated";
  return d.missing.length ? "Missing" : "In sync";
}
function seen(d: Device) {
  return d.last_seen === null
    ? "Never"
    : new Date(d.last_seen * 1000).toLocaleString("en", {
        month: "short",
        day: "numeric",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
      });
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
    [page, setPage] = useState<(typeof pages)[number]>("Devices");
  const [panel, setPanel] = useState<Panel>(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const [search, setSearch] = useState(""),
    [filter, setFilter] = useState("All");
  const { revision, devices, profiles, history } = fleet;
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
    setPanel(next);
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
        "The change succeeded but this view is stale. Refresh to reload.",
      );
    }
  }
  function publish(getDraft: () => Profiles) {
    void run(async () => {
      const draft = validate(getDraft());
      try {
        const result = await client.publish(revision, draft);
        await finish(`Published revision #${result.revision}.`);
      } catch (e) {
        if (!(e instanceof Conflict)) throw e;
        open({ kind: "conflict", profiles: draft, id: revision });
        await refresh();
      }
    });
  }
  const feedback = (
    <>
      {busy && <p role="status">Working…</p>}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </>
  );
  return (
    <>
      <header>
        <div className="wrap row">
          {brand}
          <span className="rev">Revision #{revision}</span>
          <button disabled={busy} onClick={() => run(refresh)}>
            Refresh
          </button>
          <button className="plain" disabled={busy} onClick={logout}>
            Sign out
          </button>
        </div>
        <nav className="wrap">
          {pages.map((item) => (
            <button
              key={item}
              disabled={busy}
              aria-current={page === item ? "page" : undefined}
              onClick={() => {
                open();
                if (item === "JSON editor") open({ kind: "json" });
                else setPage(item);
              }}
            >
              {item}
            </button>
          ))}
        </nav>
      </header>
      <main className="wrap" aria-busy={busy}>
        <div className="row heading">
          <h1>{page}</h1>
          {page !== "History" && (
            <button
              className="primary"
              disabled={busy}
              onClick={() =>
                open({ kind: page === "Devices" ? "device" : "group" })
              }
            >
              <span aria-hidden="true">＋ </span>Add{" "}
              {page === "Devices" ? "device" : "group"}
            </button>
          )}
        </div>
        {!panel && feedback}
        {page === "Devices" && (
          <>
            <div className="row tools">
              <input
                type="search"
                aria-label="Search devices"
                placeholder="Search devices, groups or packages"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <select
                aria-label="Sync status"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              >
                {[
                  "All",
                  "In sync",
                  "Missing",
                  "Outdated",
                  "No report",
                  "Unpaired",
                ].map((s) => (
                  <option key={s} value={s}>
                    {s === "All" ? "All statuses" : s} (
                    {s === "All"
                      ? devices.length
                      : devices.filter((d) => status(d, revision) === s).length}
                    )
                  </option>
                ))}
              </select>
            </div>
            <section>
              <div className="grid labels">
                <span>Device / Groups</span>
                <span>Status</span>
                <span>Report</span>
                <span>Missing</span>
                <span>Last seen</span>
              </div>
              {visible.map((d) => (
                <div className="grid entry" key={d.name}>
                  <div>
                    <strong>{d.name}</strong>
                    <small>
                      {profiles.devices[d.name].groups.join(", ") ||
                        "No groups"}
                    </small>
                  </div>
                  <div>
                    <span className="status" data-state={status(d, revision)}>
                      {status(d, revision)}
                    </span>
                  </div>
                  <code>{d.revision === null ? "—" : `#${d.revision}`}</code>
                  <span>
                    {d.revision === null ? "—" : `${d.missing.length} missing`}
                  </span>
                  <time>{seen(d)}</time>
                  <button
                    disabled={busy}
                    onClick={() => open({ kind: "device", name: d.name })}
                  >
                    Manage
                  </button>
                </div>
              ))}
              {!visible.length && (
                <p className="empty">
                  {devices.length ? (
                    <>
                      No matching devices.{" "}
                      <button onClick={reset}>Clear filters</button>
                    </>
                  ) : (
                    "Add a device to configure its profile and issue a pairing code."
                  )}
                </p>
              )}
            </section>
            <p>
              Reports reflect the last agent check-in. Package installation
              requires approval on the device.
            </p>
          </>
        )}
        {page === "Groups" && (
          <section>
            {Object.entries(profiles.groups).map(([name, packages]) => (
              <div className="row entry" key={name}>
                <div className="grow">
                  <strong>{name}</strong>
                  <small>{packages.join(" · ") || "No packages"}</small>
                </div>
                <span>
                  {
                    devices.filter((d) =>
                      profiles.devices[d.name].groups.includes(name),
                    ).length
                  }{" "}
                  devices
                </span>
                <button
                  disabled={busy}
                  onClick={() => open({ kind: "group", name })}
                >
                  Edit
                </button>
              </div>
            ))}
            {!Object.keys(profiles.groups).length && (
              <p className="empty">
                Add a group to share packages across devices.
              </p>
            )}
          </section>
        )}
        {page === "History" && (
          <>
            <p>
              Review earlier profiles or republish a snapshot as a new revision.
            </p>
            <section>
              {revision === 0 ? (
                <p className="empty">No revisions published yet.</p>
              ) : (
                [...new Set([revision, ...history])]
                  .sort((a, b) => b - a)
                  .map((id) => (
                    <div key={id} className="row entry">
                      <strong className="grow">Revision #{id}</strong>
                      {id === revision && <span>Current</span>}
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
                        View #{id}
                      </button>
                    </div>
                  ))
              )}
            </section>
          </>
        )}
      </main>
      {panel && (
        <Modal key={panel.kind} busy={busy} close={() => open()}>
          <fieldset disabled={busy}>
            {selected && (
              <>
                <h2 id="title">{selected.name}</h2>
                <p>
                  {status(selected, revision)} · Last seen: {seen(selected)}
                </p>
                <p>Status covers packages only. File changes are reviewed locally.</p>
                <strong>
                  Missing packages{" "}
                  {selected.revision !== null && `· #${selected.revision}`}
                </strong>
                <p>
                  <code>
                    {selected.missing.join(", ") ||
                      (selected.revision === null ? "No report" : "None")}
                  </code>
                </p>
                <div className="row">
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
                    Issue code
                  </button>
                  <button
                    className="danger"
                    onClick={() => {
                      if (
                        confirm(
                          `Revoke access for ${selected.name}? The profile will remain.`,
                        )
                      )
                        run(async () => {
                          await client.revoke(selected.name);
                          await finish(`Access revoked for ${selected.name}.`);
                        });
                    }}
                  >
                    Revoke access
                  </button>
                </div>
                <hr />
              </>
            )}
            {(panel.kind === "group" ||
              panel.kind === "device" ||
              panel.kind === "json") && (
              <ProfileForm
                panel={panel}
                profiles={profiles}
                publish={publish}
              />
            )}
            {panel.kind === "code" && (
              <>
                <h2 id="title">Pair {panel.name}</h2>
                <p>
                  Enter this one-time code on the device within 10 minutes.
                  Redeeming it invalidates the previous device token.
                </p>
                <pre className="code">{panel.code}</pre>
                <p>
                  Close this window to hide the code. Refresh after pairing to
                  see the new status.
                </p>
              </>
            )}
            {panel.kind === "conflict" && (
              <>
                <h2 id="title">Revision conflict</h2>
                <p>
                  Your draft was based on #{panel.id} and was not published.
                  Copy any edits you need below, then close and compare with the
                  current profiles before trying again.
                </p>
                <pre>{JSON.stringify(panel.profiles, null, 2)}</pre>
              </>
            )}
            {panel.kind === "revision" && (
              <>
                <h2 id="title">Revision #{panel.id}</h2>
                <pre>{JSON.stringify(panel.profiles, null, 2)}</pre>
                {panel.id !== revision && (
                  <button
                    className="primary"
                    onClick={() => {
                      if (
                        confirm(
                          `Replace all current profiles and files with revision #${panel.id}? Devices omitted from the snapshot lose access.`,
                        )
                      )
                        publish(() => panel.profiles);
                    }}
                  >
                    Restore as new revision
                  </button>
                )}
              </>
            )}
          </fieldset>
          {feedback}
        </Modal>
      )}
    </>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
