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

## Checks

```sh
cargo fmt --all --check
cargo clippy --workspace --locked --all-targets -- -D warnings
cargo test --workspace --locked
```

## Roadmap (not implemented)

1. Add PostgreSQL, profile revisions and authenticated device enrollment over HTTPS.
2. Package the server for Kubernetes and schedule agent pulls with systemd timers.
3. Surface status and approvals in a React dashboard. Keep privileged operations
   separate from the network-facing agent and recheck approved plans locally.
4. Extend inventory beyond Pacman and add opt-in configuration sync.
