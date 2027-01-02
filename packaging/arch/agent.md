# PackMesh agent (Linux)

## Interactive terminal (0.9.0+)

Run `packmesh-agent` without arguments as the regular user. Enter a menu number
and press Enter. Use `r` to refresh and `q` to quit. The connection check reads
only the device package endpoint, not the plan or work queue. Timer status is
separate. No package changes or reports are triggered by opening the menu.

- **1** selects a server and device. Confirm existing access or enter a new
  pairing code. Previous credentials and system upgrade trust are not removed.
  Review the old enrollment when switching servers. A running timer picks up
  the new settings at its next invocation.
- **2–3** control system metadata and optional network health checks. The full
  package inventory is always reported. Changing system reporting resets health
  checks to off.
- **4–5** enable/start or disable/stop the systemd user timer. Enabling it
  allows scheduled actions under the published profile. Stopping the timer does
  not interrupt work already in progress.
- **6** requests optional central upgrade trust with separate confirmation.

Settings use `~/.config/packmesh/agent.env`. The editor understands plain
`KEY=value` lines as written by the wizard, not shell scripts, quoted strings
or multiline assignments. Confirm with `t`; Enter declines. The dashboard
remains authoritative for groups, packages and device mode.

## Non-interactive commands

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

## Device modes (0.3.0+)

Upgrade the server and agent package before publishing a mode in the dashboard.
The next sync uses the published mode without re-pairing or editing agent settings.
The last reported mode is an acknowledgement, not proof that all packages are present.
Old agents ignore modes and can still accept a local `--apply`.

- `read_only` (default, including old plans) blocks even interactive `--apply`.
- `manual` previews scheduled syncs. Run `sync ... --apply` to approve changes.
- `auto` lets the server initiate installations on ordinary syncs, including the
  first sync after pairing. Trust the server and its admins accordingly. Only exact
  missing Arch core/extra names, their dependencies and eligible Flatpaks (below)
  are installed. No automatic AUR installs. Assigned
  [application configs](#application-configs-0260) are written without asking. Explicit `--apply`
  remains interactive for all changes. Changing modes does not cancel a running transaction.

### Separately scheduled system upgrades

Auto alone does not refresh databases or upgrade the system. An administrator
can schedule full upgrades for paired Auto devices. Manual system upgrades
remain independent. Protect `/etc/packmesh/maintenance.json` and its directory
as root. Choose one policy:

- Central (0.8.0+): interactive HTTPS pairing offers to pin the server key.
  For an existing pairing run `packmesh-agent trust-rollouts https://mesh.example.org laptop`
  with your URL and ID. Verify the key in **Aktualizacje** and approve with sudo
  to let administrators schedule full upgrades. Existing policies are preserved.
  Declining does not undo pairing. Never copy a private key.
- Local: specify a window in the file (integer Unix seconds
`starts` inclusive and `ends` exclusive; protect this file and directory as root).
During this window wheel members can directly request `pacman -Syu --noconfirm`
with `/etc/pacman.conf`, including all enabled system repositories and hooks.
The installer takes a snapshot first when Snapper has a root configuration.
Review `docs/rollouts.md` in the repository before enabling this capability.

### Automatic Flatpaks (0.3.2+)

Review existing Auto profiles before upgrading. With a matching server and agent,
missing `flatpak:` entries can now trigger unattended installation on the next sync.
Membership in `server` overrides other groups. Excluding the native `flatpak`
package also disables this automation. Older servers never opt agents in.

When needed, the agent requests the native Flatpak tool through the existing
installer. App installation runs as the paired user, never via that installer.
The agent adds a separate user remote `packmesh-verified` limited to Flathub's
`verified` subset. Only exact stable app references for the host architecture
qualify. Verification concerns publisher identity, not an audit of app permissions.
Runtime dependencies can require substantial disk space. Apps are not launched,
updated or removed. Unavailable or unverified apps stay in the missing list;
the dashboard shows a reason. Interactive approval still uses the normal `flathub` remote.

### Native installer

The Arch package starts `packmesh-install.socket` during installation or upgrade
and on boot. The user timer retains `NoNewPrivileges=yes`. Auto needs no sudo,
new pairing or local mode switch for existing `wheel` users. Manual `--apply`
still prompts locally. No sudoers or group membership changes are made.

**Local trust boundary:** every member of `wheel` can directly request installs
through this socket, even without pairing. Only install this package on systems
where that group is trusted for this capability. Non-members can still report
inventory but cannot request automatic installs. A separate root service checks
names and installed state against local Pacman data, ignores unavailable targets
and uses `/usr/share/packmesh/pacman.conf` for signed core/extra packages and
dependencies. Package hooks can execute as root. No URLs, switches or commands
are accepted. Requests are limited to 64 KiB. If the installer fails, the agent
reports remaining gaps without confirming Auto and exits with an error.
Keep repository databases current through normal full system upgrades. A standalone
source binary without the packaged system service cannot perform Auto installs.

`sync` previews by default. It prints a JSON list of missing packages and reports
the plan revision and missing names. By default, both preview and apply also send a
`system` summary: OS name (`NAME` from os-release), kernel release, chassis type
(`desktop`, `laptop` or `unknown` from DMI), and the installed Pacman package count
(including AUR packages, excluding Flatpaks). Unavailable facts are `unknown` or
`null` for the count. `PACKMESH_REPORT_SYSTEM=0` disables only this summary.
File contents are uploaded only when an administrator
fetches an [application config](#application-configs-0260) from a device in Auto.

Every sync (preview, scheduled or apply) sends server admins and viewers the complete installed
package list, including packages outside the plan. Already paired devices need no
configuration change. The snapshot includes names, versions (empty if unknown),
sources and dependency flags. `pacman -Q`, `-Qmq` and `-Qdq` distinguish native
from foreign packages (possibly AUR or local) and identify dependencies. Flatpak
covers user apps only, not system installations or runtimes.

A missing package manager is skipped. If neither is available, a query fails,
or validation fails, sync fails without replacing the last successful report.
Limits: 25,000 entries, unique names per ecosystem, names up to 255 bytes,
versions up to 256 bytes without controls and 8 MiB for the complete JSON report.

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

## Application configs (0.26.0+)

Share the configuration of an application, for example kitty, between Linux devices.
A config is a directory in `~/.config` and the text files in it.

Everything is done by an administrator in the dashboard, under **Configs**:

1. Choose a device that has the configuration, enter the directory name (`kitty`) and
   select **Fetch**. The agent sends the text files at its next poll, usually within a
   minute. Skipped are `local.conf`, hidden and backup files, symlinks and files that
   are not UTF-8 or exceed 64 KiB; the review lists them.
2. Review the differences, choose groups or devices and publish. Until then no other
   device receives the files. You can also enter files by hand.

Fetching and replacing work only on devices in Auto, where an administrator can already
run code. On other devices the dashboard cannot read or replace local files.

What an assigned device does depends on its mode:

- **Auto** writes the files during the next sync, without local approval.
- **Manual** asks for each file in `sync ... --apply`.
- **Read only** reports the state and changes nothing.

Auto never overwrites other contents. If a file already differs when the config is
first assigned, or was changed later, no file of that application is written and the
dashboard shows **Changed locally**. Then choose one:

- **Fetch the local version** to review and publish it,
- **Replace with published** to give up the contents of the last reported conflict. If they
  changed since, it stays a conflict.

**Automatic publishing (0.27.0+), off by default.** Turn it on in the form of a config.
Then the next sync of any assigned device in Auto, at most about 15 minutes later,
publishes changes saved in the published files, and the other devices in Auto write them.

- Changes of different files on two devices are merged. If the same file changed in two
  places, nothing is overwritten and an administrator chooses the version as above.
- New files still have to be fetched and reviewed, because they can hold secrets.
- Empty files are not published. During an uninstall on any device, publishing waits.
- A new device never publishes its own version first: it has to match once.
- History lists these publications as `agent DEVICE`.
- Whoever controls one of the devices can run code on the others in Auto.
- Do not use it for applications that rewrite their own files: each change is a revision.

**Conflicts on the device (0.27.0+).** In Auto, a new conflict shows one desktop notification
(needs `notify-send` from libnotify). Until it is resolved, the tray icon has a red badge
with an exclamation mark, and *Open dashboard* leads to the configs.

Replaced files are kept in `~/.config/packmesh/backups`. Removing a file or a config in
the dashboard leaves it on the devices. New files have mode 0600, replaced ones
keep their permissions. Files and
directories that other users can write to are refused (`chmod go-w` them first).

`local.conf` is never synced. Use it for settings of one device, such as the font size.
In `kitty.conf` add `include local.conf`. Running applications may need a reload: press
`ctrl+shift+f5` in kitty.

**Trust:** a configuration can start programs. An administrator of the dashboard can
therefore run code as the paired user, and read text files in `~/.config`, on every
device in Auto mode. Contents are stored
as plain text, stay in the revision history and are visible to viewers. Do not publish
passwords or tokens. Limits: 64 files and 512 KiB per config, and 1 MiB for all profiles.

## Packaged installation

Run `packmesh-setup` as your regular user after installing the package. Enter the HTTPS origin, exact device ID and one-time code. The wizard verifies or creates the pairing, reports inventory and enables and checks the bundled user timer. Rerun it to repair missing settings or a disabled timer. Subsequent polls follow the published mode. Do not copy separate units from the source checkout. To disable the timer run `systemctl --user disable --now packmesh-agent.timer`.

## Manual installation from source only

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

Starting with 0.4.0 the timer polls the server every 30 seconds. It only scans
when the last report is at least 15 minutes old, there is no report, or an admin
requests a sync. Upgrade the server first. Reload the user manager and restart
the timer after upgrading existing units. A request expires after five minutes
if not collected. Polls never enable `--apply`; only Auto installs unattended.
Stop with `systemctl --user disable --now packmesh-agent.timer`.

## Optional Arch package health

Upgrade the server first. Turn on security checks in the dashboard (0.13.1+)
or set `PACKMESH_REPORT_HEALTH=1` in the agent environment. A local `0` wins
over the dashboard
and leave system reporting enabled. This adds external requests on each sync:

- `checkupdates --nocolor` (pacman-contrib and fakeroot) refreshes a private,
  disposable `CHECKUPDATES_DB`, not the system sync database. It never installs
  packages. Only updates matching the inventory's installed version are shown.
- `arch-audit -qq` checks the Arch Security Tracker. Findings count distinct
  installed package names, not CVEs. Coverage depends on the tracker; do not
  treat no matches as a security guarantee for derivatives or foreign packages.
- Installed kernel images are matched by release, then by a unique matching
  flavour in `/usr/lib/modules`. A mismatch suggests a reboot. Ambiguous or
  missing images give no recommendation. Flatpaks are not checked.

The inventory shows available versions and flagged packages. Missing tools,
timeouts or failed queries omit the corresponding count rather than reporting
zero. Health is off by default to avoid unrequested network traffic.
