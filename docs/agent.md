# PackMesh agent (Linux)

Run as your regular user. The agent needs no database credentials or admin token.
Use an HTTPS origin without a path, credentials or query. HTTP is for loopback only.
The agent uses native trust roots, bypasses proxies and never follows redirects.

```sh
packmesh-agent pair https://mesh.example.org laptop
packmesh-agent sync https://mesh.example.org laptop
packmesh-agent sync https://mesh.example.org laptop --apply
```

Enter the device’s one-time code at the hidden prompt (or supply one line on stdin).
Do not put it in command arguments or unit files. Pairing stores a 0600 token under
`~/.config/packmesh/`, named by a hash of the origin and device. Re-pair with a fresh
code after revocation. Keep this directory private; do not sync it between machines.

`sync` previews by default. It prints a JSON list of missing packages and reports
the plan revision and missing names. By default, both preview and apply also send a
`system` summary: OS name (`NAME` from os-release), kernel release, chassis type
(`desktop`, `laptop` or `unknown` from DMI), and the installed Pacman package count
(including AUR packages, excluding Flatpaks). By default no installed package list is uploaded.
File contents are never uploaded. Unavailable facts are `unknown` or `null` for the count.
An inventory failure stops the report only if that inventory is needed for the plan.

To omit `system` and skip metadata collection, run
`PACKMESH_REPORT_SYSTEM=0 packmesh-agent sync https://mesh.example.org laptop`
or add `PACKMESH_REPORT_SYSTEM=0` to the timer’s `agent.env` below.

To share **all installed packages**, including those outside the plan, explicitly run:

```sh
PACKMESH_REPORT_INVENTORY=1 packmesh-agent sync https://mesh.example.org laptop
```

Only the exact value `1` enables this for preview or apply. This setting is independent
of `PACKMESH_REPORT_SYSTEM`. Add it to `agent.env` only if you want the timer to
share inventory too. **Each accepted report without `inventory` clears the previous
snapshot**, including a later sync that omits the setting.

The snapshot includes raw package names, versions (empty if unknown), source and
whether Pacman installed each package as a dependency. `pacman -Q`, `-Qmq` and
`-Qdq` distinguish native (`pacman`) from `foreign` packages (possibly AUR or local)
and identify dependencies. User Flatpak apps (`flatpak list --user --app
--columns=application,version`) are marked `flatpak`, never dependencies. System
Flatpaks and runtimes are excluded. A missing tool is skipped. If neither is available,
a query fails, or the snapshot is invalid, the agent omits it and still sends the
normal report if plan comparison succeeded. Limits: 25,000 entries, unique names
per ecosystem, names up to 255 bytes and versions up to 256 bytes without controls.
If the complete JSON report exceeds the server’s 8 MiB limit, the agent omits the
entire inventory and sends the rest of the report. It never sends a partial snapshot.

The legacy loopback preview still works without pairing or reporting:
`packmesh-agent 127.0.0.1:PORT laptop tests/installed.txt` (omit the file for live inventory).

`--apply` requires a non-root interactive terminal. Only typing `yes` approves the
individual prompt. Review each package manager’s transaction, dependencies and any
AUR build scripts. Install commands run directly, not through a shell:

| Plan name | Inventory | Install |
| --- | --- | --- |
| `git` | `pacman -Qq` | `sudo pacman -S --needed -- git` |
| `aur:paru` | `pacman -Qq` by bare name | `paru -S --aur --needed -- paru` |
| `flatpak:org.videolan.VLC` | user Flatpak apps | `flatpak install --user --app flathub org.videolan.VLC` |

Install the relevant tools and configure user Flathub first. No removals or forced
upgrades. A successful apply rechecks inventory before reporting; failures stop the
run and do not roll back earlier approvals.

## Optional files

No file is enabled by default. Create `~/.config/packmesh/files.json` locally, e.g.:

```json
{"editor":"nvim/init.vim"}
```

This maps `editor` to an **existing** `~/.config/nvim/init.vim` for all paired
origins. Only allow trusted, non-secret settings; config files may execute code.
Remote keys are IDs, never paths. Absolute paths, traversal, the `packmesh` subtree,
symlinks and hard-linked files are rejected. Use user-owned paths without group or
other write access, and UTF-8 files up to 64 KiB. Review the escaped proposed text
before approving. The agent saves a private sibling `NAME.bak-RANDOM` before atomic
replacement (0600). To undo, move that backup back over the target.

## Optional user timer (preview and report only)

Install the binary at `~/.local/bin/packmesh-agent` and pair first. Create
`~/.config/packmesh/agent.env` containing:

```ini
PACKMESH_URL=https://mesh.example.org
PACKMESH_DEVICE=laptop
```

```sh
mkdir -p ~/.config/systemd/user
cp deploy/systemd/packmesh-agent.{service,timer} ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now packmesh-agent.timer
journalctl --user -u packmesh-agent.service
```

The timer checks hourly with jitter. Stop with `systemctl --user disable --now packmesh-agent.timer`.
