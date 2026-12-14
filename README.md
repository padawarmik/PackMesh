# PackMesh

Manage Linux package groups and opt-in text files across machines. The Rust
server stores profile revisions in PostgreSQL. Agents pull their own plans
and report missing packages, not full inventories. No inbound client ports
or remote shell commands are needed.

## Run a private fleet

Build with current stable Rust and Node.js 24:

```sh
cargo build --locked --bins
npm --prefix web ci
npm --prefix web run build
```

Inject these variables into the server process through your secret manager.
Do not commit credentials. There is no automatic `.env` loading.

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | Full PostgreSQL URL including database and percent-encoded credentials. Use `sslmode=verify-full` and a trusted CA for remote connections. |
| `PACKMESH_ADMIN_TOKEN` | Required by `serve`. Generate a random secret in a password manager (at least 32 printable non-space ASCII characters). |
| `PACKMESH_WEB_DIR` | Optional directory containing only the built frontend. Omit for API only. |
| `PACKMESH_BIND` | Optional IP address, defaults to `127.0.0.1`. |

Use a dedicated database. Run migrations with schema privileges. The runtime
role needs read/insert on `profile_revisions`, sequence usage and read/write/delete on `device_access`. Do not run as a DB superuser.

```sh
target/debug/packmesh-server migrate
# Optional first seed. Skip to start with an empty dashboard.
target/debug/packmesh-server publish profiles.example.json
PACKMESH_WEB_DIR=web/dist target/debug/packmesh-server serve 8080
```

Open `http://127.0.0.1:8080` and enter the admin token. For other machines,
terminate HTTPS at a trusted reverse proxy; **never expose the HTTP listener
on an untrusted network**. Do not log request bodies, authorization headers or
responses. Rotate the admin token by replacing the env value and restarting.
`GET /healthz` is public and checks database schema access.

1. Assign groups to a device and publish. Changes take effect on its next pull.
2. Issue a pairing code. Transfer it privately to the agent. A code lasts 10
   minutes. A newer code supersedes it. Redeeming a code once replaces the
   device token. Only hashes are stored in the database.
3. Follow the [agent guide](docs/agent.md) to pair, preview and schedule sync.
   Review changes locally. A timer must never approve installations or file writes.
4. Revoke a device to invalidate its token and pending code. Removing a device
   from the profile also revokes access, even if an old revision is restored.

See [deployment](docs/deployment.md) for the container, Helm and Argo CD.

## Profiles and history

Devices inherit the union of their groups. `include` adds individual packages;
`exclude` wins over both groups and includes. Local extras are never removed.
Use bare Pacman names, `aur:paru` or `flatpak:org.videolan.VLC`. Pacman and AUR
share the installed package database. Comparison is by name, not version.

```json
{
  "groups": {"base": ["git"], "gaming": ["steam", "lutris"]},
  "devices": {
    "desktop": {"groups": ["base", "gaming"]},
    "laptop": {"groups": ["base"], "include": ["mpv"], "files": {"editor": "set number\n"}}
  }
}
```

Device IDs and file IDs accept ASCII letters, digits, hyphens and underscores.
File IDs are not paths. Use local mappings for trusted files only. Profiles and
history contain **plaintext**: never store secrets, private keys or credentials.
Files are limited to 64 KiB each, compact profile JSON to 1 MiB. Treat
code-bearing configuration with the same scrutiny as software.

The dashboard checks the revision before saving and lists the latest 100 revisions.
CLI `publish` is an unconditional whole-document replacement. Coordinate CLI edits
with dashboard users. To restore revision 1 without deleting history:

```sh
target/debug/packmesh-server export 1 > restored.json &&
  target/debug/packmesh-server publish restored.json
```

## Offline demo without PostgreSQL

Run in two terminals. This compatibility mode is loopback-only, unauthenticated
and limited to a read-only package list. Do not tunnel or expose it.

```sh
target/debug/packmesh-server profiles.example.json 8080
target/debug/packmesh-agent 127.0.0.1:8080 laptop tests/installed.txt
# ["firefox","mpv"]
```

## Checks

```sh
cargo fmt --all --check
cargo clippy --workspace --locked --all-targets -- -D warnings
cargo test --workspace --locked
# After building both debug binaries, on Linux with Docker, OpenSSL, Python 3 and curl:
bash tests/postgres.sh
npm --prefix web ci
npm --prefix web run build
helm lint deploy/helm/packmesh
```
