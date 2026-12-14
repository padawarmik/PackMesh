# PackMesh

PackMesh previews missing Linux packages for each device. This first Rust slice
is **read-only**: it never installs, removes or upgrades packages. Run as a
regular user. The agent does not upload the inventory.

## Try it locally

Use current stable Rust with Cargo. Start the server in one terminal:

```sh
cargo run --locked --bin packmesh-server -- profiles.example.json 8080
```

In another terminal, try a fixture (no Arch installation required):

```sh
cargo run --locked --bin packmesh-agent -- 127.0.0.1:8080 laptop tests/installed.txt
# ["firefox","mpv"]
cargo run --locked --bin packmesh-agent -- 127.0.0.1:8080 desktop tests/installed.txt
# ["firefox","lutris","rustup","steam","vlc"]
```

On Arch or CachyOS, omit the last argument to query `pacman -Qq` instead.
The optional file uses the same format: one installed package name per line.
Each invocation pulls the latest served profile once. Output is a sorted JSON
array; `[]` means nothing is missing. Errors return a nonzero exit code.
Comparison is by exact name, not versions, virtual provides or package origin.

## Profiles

Edit a copy of `profiles.example.json` and restart the server with that file.
Each device inherits the union of its groups. `include` adds individual packages;
`exclude` wins over both groups and includes. Local extras are left alone.
Device IDs use ASCII letters, digits, hyphens and underscores. An unknown group
prevents startup; an unknown device returns HTTP 404.

`GET /v1/devices/{device}/packages` returns the resolved list. HTTP is limited
to loopback and has no authentication. Use only on trusted development machines;
do not expose the port or store secrets in profiles. For a second computer,
forward the port with SSH (`ssh -N -L 127.0.0.1:18080:127.0.0.1:8080 user@server`)
and point its agent at `127.0.0.1:18080`.

## PostgreSQL mode

Inject `DATABASE_URL` into the server or admin process environment through your
secret manager. Supply a complete PostgreSQL URL with a database name and
percent-encoded credentials. Use `sslmode=verify-full` with a trusted CA for
remote databases. Do not pass credentials as arguments or put them in profiles.
There is no automatic `.env` loading. Neither the file demo nor the agent needs
this variable.

```sh
cargo build --locked --bin packmesh-server
target/debug/packmesh-server migrate
target/debug/packmesh-server publish profiles.example.json
target/debug/packmesh-server serve 8080
```

Run `migrate` with schema privileges before serving. `serve` needs only read
access to `profile_revisions`. Keep the HTTP port private as in file mode.

To add, edit or remove devices, update the complete profile document and run
`publish` again. It validates the document, inserts one JSONB snapshot and prints
its revision number. The highest committed revision wins; coordinate edits to
avoid overwriting someone else's changes. Requests see new revisions without a
restart. An empty table returns 404; database query failures return 503.
There are no HTTP write endpoints.

To restore revision 1 without deleting history:

```sh
target/debug/packmesh-server export 1 > restored.json &&
  target/debug/packmesh-server publish restored.json
```

## Checks

```sh
cargo fmt --all --check
cargo clippy --workspace --locked --all-targets -- -D warnings
cargo test --workspace --locked
# Linux with Docker, OpenSSL, jq and curl; uses a temporary PostgreSQL container
bash tests/postgres.sh
```

## Roadmap (not implemented)

1. Add authenticated device enrollment over HTTPS.
2. Package the server for Kubernetes and schedule agent pulls with systemd timers.
3. Surface status and approvals in a React dashboard. Keep privileged operations
   separate from the network-facing agent and recheck approved plans locally.
4. Extend inventory beyond Pacman and add opt-in configuration sync.
