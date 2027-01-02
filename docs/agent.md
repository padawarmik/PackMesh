# PackMesh agent (Linux)

## Desktop app (0.13.0+)

Open **PackMesh** from the application menu or run `packmesh-gui`. The window
shows what still needs configuration: pairing, server access, the timer, the
last run, reporting settings and missing check tools. It can pair a new device,
switch the timer and reports, and send a report. *Sync now* never installs or
removes packages. Missing tools are shown as a command to run yourself.

The tray icon is on by default (0.17.0+). It appears within a minute of pairing or an
update and at every sign-in; turn it off under *Settings*. Its dot is green
when nothing needs attention, amber for missing configuration and red for
problems. The status is checked every two minutes with the same read-only
request as the interactive terminal. GNOME needs an AppIndicator extension.

The app only runs the installed agent and never reads its token. The same
commands work in scripts, as the regular user:

```sh
packmesh-agent status
packmesh-agent configure system|health|timer on|off
packmesh-agent configure health panel   # follow the dashboard (0.13.1+)
```

`status` prints JSON without credentials. The app needs a graphical session with
OpenGL (Direct3D 12 on Windows, also without a GPU); servers need no extra packages.

## Interactive terminal (0.9.0+)

Run `packmesh-agent` without arguments as the regular user. Enter a menu number
and press Enter. Use `r` to refresh and `q` to quit. From 0.21.2 the menu follows
the system language (Polish, German, Italian, French, otherwise English). The connection check reads
only the device package endpoint, not the plan or work queue. Timer status is
separate. No package changes or reports are triggered by opening the menu.

- **1** selects a server and device. Confirm existing access or enter a new
  pairing code. Previous credentials and system upgrade trust are not removed.
  Review the old enrollment when switching servers. A running timer picks up
  the new settings at its next invocation.
- **2–3** control system metadata and optional network health checks. The full
  package inventory is always reported. Health checks need the system report.
  For **3**, `y` turns checks on, `n` off, and `p` follows the dashboard. The
  menu shows the key for yes in other languages, for example `t` in Polish.
- **4–5** enable/start or disable/stop the systemd user timer. Enabling it
  allows scheduled actions under the published profile. Stopping the timer does
  not interrupt work already in progress.
- **6** requests optional central upgrade trust with separate confirmation.
- **7** (0.13.2+) keeps the timer running after you sign out, see below.

Set `NO_COLOR=1` for output without colors.

### Servers and `su`

systemd stops user timers when the user signs out. On a server keep them running
with `sudo loginctl enable-linger USER`; `packmesh-setup` offers this since
0.13.2. A shell opened with `su` has no systemd session of its own. The agent
then uses `/run/user/UID` if it exists, which lingering also guarantees. For
your own `systemctl --user` calls sign in directly, or first run
`export XDG_RUNTIME_DIR=/run/user/$(id -u)`.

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

## Profile changes and polling (0.7.2+)

When a profile changes, the dashboard immediately recomputes package gaps from
the last available inventory. This estimate does not change the reported mode,
revision, timestamp or the actual packages. A new full report supersedes it.
An idle poll advertises the running version. A version change triggers an early
full sync; the claim alone cannot refresh the GUI version.

With 0.7.3 on both ends, scheduled claims include `since`: the global profile
revision, server version and update generation from the last granted poll.
A change starts a full sync on the next timer tick with 0–3 seconds of jitter.
This includes unrelated profile edits. The generation reflects updater readiness.
The first update may need a second tick after the agent reports updater support.
No poll can authorize an update by itself.

The agent atomically stores this non-secret stamp beside its credential before
fetching the plan. A failed early scan falls back to the regular retry interval;
missing or unreadable state triggers a fresh scan. Keep the directory writable
to avoid repeated scans. Older clients and servers retain the original claim
response and periodic behavior. Deploy the server first; no migration is needed.

## Debian and Ubuntu (0.9.0+)

Use the [unified installer](../packaging/install.sh) and the same user timer.
Upgrade the database and server first. APT agents reject a plan that does not
confirm their platform. See [profile mappings](../README.md#shared-package-names-090).
Use bare names for native packages and `name:architecture` for foreign ones.
`dpkg-query` provides installed versions and `apt-mark showauto` identifies
dependencies. User Flatpak apps remain separate. Optional health checks use
cached APT metadata, not a privileged refresh or the Arch Security Tracker.

With system reporting and health checks on, a server advertising
`security_reports` enables the optional `python3-apt` check. The Security tab
lists matching upgrades whose selected candidate comes from a trusted
Debian-Security or Ubuntu security archive. It does not infer CVEs from version
strings. Stale lists, superseded security builds, third-party packages and
Flatpaks are not reliably covered. Missing Python bindings are reported as
unsupported, not as zero outstanding patches. Both APT and Windows Update
report partial coverage, limited to 512 patches per device and up to 128 CVE
identifiers per patch. Upgrade the server first; older agents may not report
security information.

The installer socket is for the local `sudo` group, not `wheel`. Trust all
configured APT repositories and hooks before enabling Auto. Manual installation
uses sudo after confirmation. The agent does not manage Snap inventory, add
PPAs, or request a distribution release upgrade. Rerun the installer to fetch
and verify the signed `.deb`, or let the agent update itself as described below.

## Agent updates and protocol compatibility (0.7.1+)

Deploy the database migration and server first. Bootstrap existing agents once
through a normal full system upgrade to 0.7.1 or later. No re-pairing is needed.
Debian and Ubuntu agents update themselves from 0.16.0. Install that version once
by running the install command again.
From server 0.16.0, agent updates are always on and cannot be turned off. An
`auto_update` value in an older profile is accepted and ignored. Updates replace
the agent itself even in Read Only; they do not authorize
other package installs or override the system maintenance window for full upgrades.

Only protocol 1 permits changes. Missing or unsupported protocols force preview
and inventory reporting where the old endpoints are compatible, block `--apply`,
and disable all automatic installs, including system upgrades and agent updates.
Compatibility is independent of release ordering. A newer agent never downgrades.

Ordinary syncs (not interactive `--apply`) target the server's exact stable
release. From server 0.21.1 every device updates independently at its next check
after a server update; older servers updated one device of each kind first.

From 0.25.0 an update that does not work is undone. The first protected update is
therefore the one from 0.25.0 to a later version. Before the installation the
installer also downloads and verifies the package of the installed version; without it
the update does not start. Then the old agent, still running, starts the new one
with `packmesh-agent check SERVER DEVICE`. That command must fetch the plan, read the
installed packages and get an answer from the new installer service. It changes
nothing. After three failed attempts within a few minutes, a failed package script, or if the old agent
disappears before it confirms the result, the installer puts the previous package
back. The reason is in the **Problems** tab, and that version is tried again after a
day. To retry at once, delete `/var/lib/packmesh/update-failed` as root. A power loss
during the test leaves the new version in place. Windows has its own test, see
[Windows agent updates](../packaging/windows/README.md#agent-updates-0131).
`updated` means the installer finished; the running process still reports its old
version until the next sync. On failure other devices proceed, and a Linux device
tries again at each full sync. Check the user service journal,
installer socket permissions (wheel, or sudo on APT systems), release artifacts and signing key on failure.
Missing dependencies require a normal full system upgrade, not `pacman -Sy`.
On Debian and Ubuntu, the installer downloads the release `.deb`, checks its
signature against the pinned key and its version, and stops if APT would change
any other package.
A normal `pacman -Syu` can also upgrade the agent independently of the server.

The socket is a local trust boundary: any wheel (or sudo) member can directly request a newer signed agent
from an existing stable release, regardless of pairing or dashboard policy.
The installer checks both signatures against the pinned primary key and local
trust, then installs only the verified local package without sync repositories.
The bootstrap uses `/etc/packmesh/gnupg`; older repository installations continue
to use the system Pacman keyring when the dedicated keyring is absent.

## Provision a new machine

Upgrade the server and dashboard first. Use the dashboard installer for a new machine or repair. With the Linux package already installed (0.10.1+), use the same provisioning step directly:

1. Publish an empty read-only device and issue a pairing code. On the machine run
   `packmesh-agent provision https://mesh.example.org laptop` with the device ID.
   Enter the code privately. This pairs and previews **without installing**, even
   in Auto. It reports inventory and, unless `PACKMESH_REPORT_SYSTEM=0`, system
   facts including the hostname. Ordinary syncs replace that report without
   hostname. After a successful preview, the agent creates missing settings and
   enables and checks the user timer. Later polls follow the published mode.
   If setup fails after pairing, retry the same command: it verifies the saved
   credential and preserves matching settings. A conflicting target stops setup.
2. Refresh and open the device before the next sync. For paired devices with no
   assigned groups, the editor automatically checks existing groups named
   `distro-arch-linux`, `hardware-laptop`, `host-work-1`, etc. Exact values come
   from OS NAME, chassis and hostname, lowercased with whitespace replaced by
   hyphens. Unknown values never match. These are self-reported hints, not access
   controls. Review or uncheck them, add other groups and inspect the resulting
   package plan. Existing assignments are never silently changed.
3. Choose Manual and publish. Run `packmesh-agent sync https://mesh.example.org laptop --apply`.
   Review the fetched revision, missing packages and file IDs before approving
   individual changes.

## Device modes (0.3.0+)

Upgrade the server and agent package before publishing a mode in the dashboard.
The next sync uses the published mode without re-pairing or editing agent settings.
The last reported mode is an acknowledgement, not proof that all packages are present.
Old agents ignore modes and can still accept a local `--apply`.

- `read_only` (default, including old plans) blocks even interactive `--apply`.
- `manual` previews scheduled syncs. Run `sync ... --apply` to approve changes.
- `auto` lets the server initiate installations on ordinary syncs, including the
  first sync after pairing. Trust the server and its admins accordingly. Only exact
  missing Arch core/extra or APT packages, their dependencies and eligible Flatpaks (below)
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

### Removal from the dashboard

An admin can queue one exact package from the last successful inventory in Auto.
Only scheduled polls advertising removal support can claim it. A changed profile
revision or newer inventory before claim invalidates the request. The agent
checks the current plan, source and version locally, and on Arch also that the
package was installed explicitly. It
skips normal installs, rollouts and agent updates during this operation.
The system installer rechecks native targets before a non-recursive Pacman
removal (including foreign packages) or `dpkg --remove` on amd64 Debian/Ubuntu.
APT marks many ordinary programs from the system installer as automatically installed;
from 0.21.0 they can be removed too. dpkg refuses a package that another installed one
depends on, and the agent refuses held, essential, required and important ones.
User Flatpaks require an unambiguous app ref. No dependency cleanup or purge is
requested. Package hooks can still run. Success requires a fresh inventory
without the package. There is no automatic retry after a failed removal.

From server 0.22.0 an admin can select up to 50 packages and uninstall them together.
The server checks all of them first, then queues one operation at a time: the next
starts after the previous one has finished, usually within a minute. A failed package
does not stop the others and stays listed on the device page for a day. A published profile change, a timeout or revoked access does;
the device page then names the packages that were not started. Agents need no update.

### Native installer

The Arch package starts `packmesh-install.socket` during installation or upgrade
and on boot. The user timer retains `NoNewPrivileges=yes`. Auto needs no sudo,
new pairing or local mode switch for existing `wheel` users. Manual `--apply`
still prompts locally. No sudoers or group membership changes are made.

**Local trust boundary:** every member of `wheel` (or `sudo` on APT systems)
can directly request installs and eligible native removals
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
(`desktop`, `laptop` or `unknown` from DMI), and the installed native package count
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

### Local-only dotfiles

Use `"local_files":["prefs"]` on a device for settings that must never travel
through the server. Only IDs are stored in the profile and plan. Do not reuse
an ID in `files`, which still contains plaintext. On each machine stage the
trusted UTF-8 source at `~/.config/packmesh/dotfiles/prefs` (0600, up to 64 KiB)
and map it separately in `~/.config/packmesh/dotfiles.json`, for example
`{"prefs":"myapp/prefs.conf"}`. Use an existing target under `~/.config`;
do not map it in `files.json`. Keep the staging directory private. Supply or
refresh the source locally (for example via your own secret manager). The agent
never uploads it or prints its contents. Inspect it locally before confirming
the replacement with `sync ... --apply`. The same backup and path checks apply.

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

## Problems in the dashboard (0.18.0+)

When an install, removal, file, system or agent update fails, or a sync cannot
finish, the agent sends the reason with the end of the installer output, up to
8 KiB per problem. Administrators see it in the **Problems** tab of the device;
viewers see only the number of current problems. A repeated problem is one entry
with a count, and it stays current until a report arrives without it. The server
keeps the latest 100 per device and clears them when the device is paired again.

Before storing, the server removes terminal codes and credentials in URLs. Other
output of package scripts is kept as it is. An agent that cannot reach the server
or is not paired cannot send anything: check its journal as shown below.

## Optional user timer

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

Starting with 0.4.0 the timer polls the server every 30 seconds. The regular scan
interval is 15 minutes. First reports, admin requests, eligible rollouts and the
changes described above can trigger earlier scans. Upgrade the server first. Reload the user manager and restart
the timer after upgrading existing units. A request expires after five minutes
if not collected. Polls never enable `--apply`; only Auto installs unattended.
Stop with `systemctl --user disable --now packmesh-agent.timer`.

## Security checks from the dashboard (0.13.1+)

Upgrade the server first, then the agents. Administrators can turn on checks for
a group or a device; the agent applies the setting on its next sync. The checks
only read data. On Arch they contact external services on every sync.

The local setting in `agent.env` takes precedence:

- no `PACKMESH_REPORT_HEALTH` line: follow the dashboard,
- `PACKMESH_REPORT_HEALTH=1`: always on,
- `PACKMESH_REPORT_HEALTH=0`: always off. If the dashboard requests checks, it
  shows that they are turned off on the device.

Before 0.13.1 the terminal menu saved `0` whenever checks were not enabled, so
such a device keeps them off after the upgrade. Run
`packmesh-agent configure health panel` once to hand control to the dashboard.
`PACKMESH_REPORT_SYSTEM=0` also prevents the checks. Windows always checks for
patches and ignores this setting.

The check tools are not installed by this setting. The device form can add them
to the profile; only Auto installs them unattended.

## Vulnerabilities on Debian and Ubuntu (0.21.0+)

With security checks on, the agent also reports the source package of each APT
package. The server downloads public data and compares the versions itself, so the
package list does not leave the server:

- Debian 12 to 14: `https://security-tracker.debian.org/tracker/data/json`
- Ubuntu 20.04, 22.04, 24.04, 25.10, 26.04 and 26.10:
  `https://security-metadata.canonical.com/oval/`

Allow outgoing HTTPS from the server to both hosts. It downloads only the releases
in use, every 12 hours, and keeps them in memory. After a failure it tries again in
15 minutes and uses the previous data for up to 7 days. Results change with the next
report of a device, also after the server restarts.

- The list includes vulnerabilities without a fix, so an up-to-date system still has
  some. The dashboard folds packages with a low or unknown severity and no fix.
- Severity on Ubuntu is Canonical's priority, not the CVSS score. Debian rates almost
  no vulnerabilities, so most of them are `Unknown`. Those that Debian marks as
  unimportant are left out.
- Packages built from one source share its vulnerabilities. All of them are marked,
  and one lists the CVEs. A report can hold 30,000 of them. With several old kernel
  series the least important ones are left out: first those without a fix, then the
  less severe.
- Some fixes for Ubuntu need Ubuntu Pro. Every installed kernel is checked, not only
  the running one. An old kernel series without support can have thousands of CVEs.
  Kernel headers and tools are not counted, because they do not contain the kernel.
- Derivatives, other releases and packages from other repositories have no reliable
  data. A package from another repository can match a source of the same name.

## Optional Arch package health

Turn on checks in the dashboard or set `PACKMESH_REPORT_HEALTH=1` in the agent
environment, and leave system reporting enabled. This adds external requests on
each sync:

- `checkupdates --nocolor` (pacman-contrib and fakeroot) refreshes a private,
  disposable `CHECKUPDATES_DB`, not the system sync database. It never installs
  packages. Only updates matching the inventory's installed version are shown.
- `arch-audit --json` checks the Arch Security Tracker. Each affected Pacman
  or foreign package keeps `vulnerable: true`; `system.vulnerable_packages`
  counts distinct installed packages, not CVEs. The optional `advisories` array
  contains entries such as `{"cve":"CVE-2025-1234","severity":"High","fixed":"1:2-1"}`.
  Severity (`Critical`, `High`, `Medium`, `Low` or `Unknown`) and the fixed
  version come from the same Arch advisory as the CVE, not from other findings
  for the package or from `checkupdates`. Missing severity becomes `Unknown`;
  a missing or null `fixed` means no fix version was reported. Older agents and
  findings without usable CVEs can omit the array. Coverage depends on the
  tracker; no matches are not a security guarantee for derivatives or foreign
  packages.
- Installed kernel images are matched by release, then by a unique matching
  flavour in `/usr/lib/modules`. A mismatch suggests a reboot. Ambiguous or
  missing images give no recommendation. Flatpaks are not checked.

The inventory shows available versions and flagged packages. Missing tools,
timeouts or failed queries omit the corresponding count rather than reporting
zero. Health is off by default to avoid unrequested network traffic.

The existing internal `/metrics` listener (default port 9090) exports both
counts. It has no application authentication:
restrict access to Prometheus and never publish this port via the HTTP route.
`packmesh_device_pending_updates` and `packmesh_device_vulnerable_packages`
are gauges labelled only by device. They describe the last report, not current
connectivity. Unavailable checks have no sample. Example rules (not installed)
are in `deploy/prometheus/package-health.yml`; run `promtool test rules
package-health.test.yml` in that directory. Review durations before rollout.
