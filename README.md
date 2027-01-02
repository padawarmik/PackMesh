# PackMesh

Manage Linux and Windows package groups and opt-in Linux text files across machines. The Rust
server stores profile revisions in PostgreSQL. Agents pull their own plans
and report missing packages. Each sync also reports installed packages. No inbound client ports
or remote shell commands are needed.

## Quick Start

Choose [Windows](#windows-x64) or [Linux](#linux). Publish the device and generate a pairing code in the dashboard.

### Windows x64

The command installs PackMesh or updates an existing MSI installation. First review [Windows prerequisites](packaging/windows/).
Use a migrated HTTPS server. Windows verifies the MSI with .NET; no GnuPG is needed. Run in **non-elevated x64 Windows PowerShell**
as the target user. Replace `https://fleet.example.org` and `laptop` throughout, or copy the
prefilled command from the pairing dialog. Approve UAC for the service and scheduled task,
then enter the code privately in the original terminal. Check the first report in the dashboard.
The command checks the pinned installer SHA-256 before execution. See the manual setup for
pairing an existing installation.

```powershell
& { $ErrorActionPreference='Stop'; $id=[Security.Principal.WindowsIdentity]::GetCurrent(); if ([Security.Principal.WindowsPrincipal]::new($id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Use a non-elevated terminal' }; $p=Start-Process 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe' -Verb RunAs -Wait -PassThru -ArgumentList ('-NoProfile -Command "$ErrorActionPreference=''Stop''; $file=Join-Path ''C:\Program Files'' ([guid]::NewGuid().ToString() + ''.ps1''); try { Invoke-WebRequest -UseBasicParsing ''https://github.com/padawarmik/PackMesh/releases/download/v0.27.0/install.ps1'' -OutFile $file; if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne ''44a81c779713fd19fcb3bbf604c76df1e4cd5b2f1c856c1917a2346143c61e24'') { throw ''Invalid installer hash'' }; & $file -Server ''https://fleet.example.org'' -Device ''laptop'' -UserSid ' + $id.User.Value + ' } finally { Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue }"'); if ($p.ExitCode -ne 0) { throw 'Machine setup failed' }; & 'C:\Program Files\PackMesh\packmesh-agent.exe' provision 'https://fleet.example.org' 'laptop'; if ($LASTEXITCODE) { throw 'Provisioning failed' } }
```

Windows targets use exact package manager IDs. For example, add this property
to the profile JSON and use `git` and `vlc` in shared groups:

```json
{
  "mappings": {
    "git": { "windows": "winget:Git.Git" },
    "vlc": { "windows": "choco:vlc" }
  }
}
```

Unmapped Linux packages are skipped on Windows. Registry display names are
inventory, not install commands. Check IDs before publishing: the same product
can have different names across sources. From 0.17.0 a device in Auto installs
these packages without any further approval on the computer. Only add trusted
software to profiles: Chocolatey packages can run scripts as SYSTEM. Silent installation depends on the vendor installer; it does not
turn off UAC. From 0.20.0 it can also [upgrade all WinGet and Chocolatey packages](docs/rollouts.md#windows-0200)
on request. PackMesh does not install Windows updates. From 0.13.1 the Windows
agent can [update itself](packaging/windows/README.md#agent-updates-0131). With system reporting enabled and a compatible server, the
agent reads the local Windows Update cache in offline mode. The Security tab
shows pending software security updates, KB numbers, severity and CVEs when
provided. This is not a scan of all WinGet, Chocolatey or registry entries.
The query times out after 30 seconds; stale or empty caches can miss updates.

### Linux

Install the agent on **Arch Linux, CachyOS, Debian or Ubuntu (x86_64)**.
For Debian-family hosts, migrate and upgrade the server to 0.9.0 or later first.
The `.deb` requires glibc 2.36 or newer (Debian 12+, Ubuntu 24.04+;
not Ubuntu 22.04). Install `curl`, `gnupg` and `sudo` before running the wizard.

You need a running [PackMesh server](#run-a-private-fleet) and a user session
with systemd. The [prebuilt agent](https://github.com/padawarmik/PackMesh/releases/latest)
requires neither Rust nor a local checkout.

After pairing, open **PackMesh** from the application menu (`packmesh-gui`) to
see what still needs configuration and to enable the optional tray icon.
On servers let the wizard keep the timer running after sign-out; without it
[reports stop](docs/agent.md#servers-and-su) when the session ends.

**Local permissions:** the installer socket allows `wheel` members on Arch
(core/extra) or `sudo` members on Debian/Ubuntu (configured APT sources) to
install missing packages and remove eligible native packages even without pairing. Only deploy where those groups
and repositories are trusted. The timer
itself runs without privilege escalation; Auto does not use sudo.

### Install and pair with one command

In the dashboard, publish the device, generate a code and click **Copy installer command**.
Paste it into a terminal as your regular user. The command includes the HTTPS server and
exact device ID, never the code. Enter the code privately if prompted. The installer
sends a first inventory report, saves missing settings and enables and checks the user
timer. Subsequent polls follow the published profile, including Auto. Start with a
read-only profile if you only want inventory.

The [installer](packaging/install.sh) verifies the signed native package. It does not
run a system upgrade. On Arch it installs only the agent, with a PackMesh-specific
keyring in `/etc/packmesh/gnupg`, without adding a repository, modifying global
Pacman trust or refreshing sync databases. Missing dependencies stop installation.
On Debian/Ubuntu, review the APT transaction including any required dependencies.

Without the dashboard command, the same installer prompts for the URL and ID:

```sh
(installer=$(mktemp) || exit 1; trap 'rm -f -- "$installer"' EXIT; curl -fsSLo "$installer" --proto '=https' --proto-redir '=https' https://github.com/padawarmik/PackMesh/releases/latest/download/install.sh && bash "$installer")
```

For signed Pacman and APT repositories on GitHub Pages, see the [repository guide](packaging/repos/).
Rerun the same command to repair a missing `agent.env` or disabled timer. A valid
pairing is reused. Existing settings for a different server or device are not overwritten.
The steps below are an **alternative manual Arch installation**, not required by the script.

### 1. Trust the package signing key once

Run this in a fresh directory. The commands check the public key fingerprint
before adding it to Pacman. Stop if any command fails.

```sh
fingerprint=1153E6C17239FDBD4D37627FF00879426E21ADC1
curl -fsSLo packmesh-signing-key.asc https://github.com/padawarmik/PackMesh/releases/latest/download/packmesh-signing-key.asc &&
  test "$(gpg --show-keys --with-colons packmesh-signing-key.asc | awk -F: '$1=="fpr" {print $10}')" = "$fingerprint" &&
  sudo pacman-key --add packmesh-signing-key.asc &&
  sudo pacman-key --lsign-key "$fingerprint"
```

### 2. Install the package

To opt into updates with your normal system upgrades, append this block once to
`/etc/pacman.conf`:

```ini
[packmesh]
SigLevel = Required TrustedOnly
Server = https://github.com/padawarmik/PackMesh/releases/latest/download
```

Install `packmesh-agent` during your next regular full upgrade. Alternatively, skip
the repository and download the latest `.pkg.tar.zst` and adjacent `.sig` into a
fresh directory. Verify them and install the single package there:

```sh
sudo pacman -U ./packmesh-agent-*-x86_64.pkg.tar.zst
```

### 3. Pair and check the first report

Choose PL or EN on the sign-in screen or dashboard. The browser remembers your choice.
Agents always update themselves. Existing
profiles retain their settings. After manual installation, run the wizard below.
If you already ran the dashboard installer, skip the wizard and check the timer.

In the dashboard, assign groups to your device, publish the profile and generate
a one-time code (valid for 10 minutes). Run the wizard **without sudo** and enter
the HTTPS server URL, exact device ID and code when prompted.

```sh
packmesh-setup
systemctl --user status packmesh-agent.timer
journalctl --user -u packmesh-agent.service -n 20 --no-pager
```

With 0.8.0+ and server signing enabled, interactive HTTPS pairing also offers
[central system upgrades](docs/rollouts.md). Compare the public key in
**Aktualizacje** and approve once with sudo. For a paired device, run
`packmesh-agent trust-rollouts https://mesh.example.org laptop` with your own
server and device ID as the paired user. No new code is needed.

Run `packmesh-agent` **without arguments** in a terminal as the paired user
(0.9.0+) to check access, change the server or device, edit reports and control
the user timer. Opening the menu does not start a sync or install anything.

In 0.4.0 upgrade the server first. The timer polls every 30 seconds for a sync
request and reports every 15 minutes. Admins can choose **Synchronizuj teraz**
on a paired device. Repeated clicks reuse the pending operation. Uncollected
requests expire after five minutes, and runs time out after an hour. Check
**Historia** for the actor, device, timing and outcome. A device is offline only
when its last report is older than two intervals; no report is a separate state.
See [deployment](docs/deployment.md) for Pocket ID roles and internal metrics.
Devices default to read-only. Publish `manual` or `auto`
in the dashboard to allow interactive changes or automatic native package installs.
**Before upgrading to 0.3.2** review existing Auto profiles: user-scoped stable
Flathub Verified apps and the Flatpak tool may now install at the next sync.
The `server` group or a `flatpak` exclusion blocks automatic Flatpak setup and apps.
See [device modes](docs/agent.md#device-modes-030) for privileges and rollout.
Full system upgrades use [signed dashboard schedules or local maintenance windows](docs/rollouts.md).

**Debian/Ubuntu:** agents update themselves from 0.16.0. Rerun the installer once
to move from an older version. To remove, revoke access, disable the user
timer as below and use `sudo apt remove packmesh-agent`.

**Arch update:** rerun the installer, or use your normal system upgrade if you opted into the repository. **Remove:** revoke the device in
the dashboard, then run the following. Private files in `~/.config/packmesh/`
remain on disk. Remove the `[packmesh]` block if you no longer want the repository.

```sh
systemctl --user disable --now packmesh-agent.timer
sudo pacman -R packmesh-agent
```

## Shared package names (0.9.0+)

Edit a group in the dashboard to see its packages with their name on Arch, Debian,
Ubuntu and Windows (0.14.0+). Click a name to change it or search the catalogs.
Names are shared by all groups. Windows skips a package until you set its exact
WinGet or Chocolatey ID, for example `winget:Git.Git` for `git`.

The same mappings are available in the profile JSON and also apply to `include`.
For example, assign `common` to a Debian laptop and an Arch desktop:

```json
{
  "groups": {"common": ["firefox", "ssh", "docker", "git"]},
  "mappings": {
    "firefox": {"debian": "firefox-esr", "ubuntu": "firefox"},
    "ssh": {"arch": "openssh", "debian": "openssh-client", "ubuntu": "openssh-client"},
    "docker": {"debian": "docker.io", "ubuntu": "docker.io"}
  },
  "devices": {
    "laptop": {"groups": ["common"], "exclude": ["docker.io"]},
    "desktop": {"groups": ["common"]}
  }
}
```

The agent reports its family from `ID` and `ID_LIKE` in `os-release`, even
with system details disabled. Ubuntu derivatives use `ubuntu`; other Debian
derivatives use `debian`. Older agents default to `arch`. Resolution is one
pass: unspecified targets retain their original name if valid for that family.
Exclude either the alias or the resolved name. `aur:` entries are Arch-only,
foreign architecture suffixes such as `:i386` are APT-only, and `flatpak:` IDs
are shared. Mappings are explicit, not a built-in translation catalog. Verify
names against your repositories; Ubuntu's Firefox package may install a Snap.

## Installed packages

Requires server and agent 0.2.0 or newer. Run the server migrations and
upgrade the server before upgrading agents. Every sync automatically reports
all Pacman or dpkg packages (including dependencies and foreign packages) and user
Flatpak apps to server admins and viewers, even for already paired devices. No configuration
or re-pairing is needed. A failed scan or oversized report leaves the last
successful snapshot unchanged. Re-pairing or revoking the device clears it.

Open the device's installed packages in the dashboard to search by name,
filter dependencies, or compare versions against a second device. Pacman
foreign packages may be local builds, not necessarily AUR. Flatpaks are
user applications, not system installations. Selections add package **names**
to a group or device profile, not version pins. Review and publish the profile;
the target follows its published [device mode](docs/agent.md).
Import selects explicitly installed packages from the whole report, regardless
of filters. Review the selection before adding it to the device profile. Comparing
two inventories shows missing and extra packages relative to the second device,
version differences, and a suggested group of explicit packages with matching
sources. With **Differences only** on, select **Ignore version differences** to
hide packages that differ only by version. Foreign packages require confirmation
before mapping them to AUR.
Use the device list to change mode or attach/detach a group in one revision.

From 0.22.0 **Sort into groups** proposes groups for explicit packages outside the
profile. Your own groups come first, then a built-in list of common names; packages
without a match are listed separately. The `server` group is only proposed to devices
already in it, because it also changes Flatpak and alerts. **Shared group** on the groups page collects
packages installed explicitly on a chosen number of devices. Both show the
effect on each device before you publish. Devices in Auto install new packages.

For an online device in **Auto**, the bin beside an eligible installed
package queues a real uninstall after one confirmation.
Only administrators can request it. The agent runs it on the next scheduled
poll; an unclaimed request expires after five minutes. Check the operation result
and refreshed inventory. This does not edit the profile. Desired packages and
protected targets are excluded, and so are dependencies on Arch. From agent 0.21.0,
Debian and Ubuntu can also remove packages that APT marks as automatically
installed. A disabled bin shows the reason. See
[Linux safeguards](docs/agent.md#removal-from-the-dashboard) and
[uninstalling on Windows](packaging/windows/README.md#uninstalling-0210).
Registry-only entries are never removal targets.

The number of available updates on a device page opens their list. **Packages**
lists them for all devices with **Updates only**.
Run the server migration and upgrade the server, agent and installer first.

In the group editor, search Arch Linux, Flathub, AUR, Debian, Ubuntu, WinGet
or Chocolatey. Device editors show sources for the reported platform. Arch,
groups and devices with no reported platform default to Arch Linux and Flathub
together. Debian and Ubuntu default to their own APT catalog, and Windows to
WinGet. APT searches cover Debian stable and Ubuntu 24.04 LTS. WinGet search
uses the third-party winstall index (`api.winstall.app`), not the local Windows
catalog. The server sends the query to the selected source or pair over HTTPS,
without inventory or device details. Selecting a result only edits the draft.
Flathub's Verified label is informational; the agent checks eligibility independently.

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
| `PACKMESH_PUBLIC_URL` | Dashboard HTTPS origin, e.g. `https://fleet.example.org`, without a trailing slash. |
| `PACKMESH_OIDC_ISSUER` | HTTPS issuer URL for OpenID Connect discovery. |
| `PACKMESH_OIDC_CLIENT_ID` | Confidential web client ID. |
| `PACKMESH_OIDC_CLIENT_SECRET` | Client secret for `client_secret_basic`. |
| `PACKMESH_OIDC_ADMIN_SUBJECTS` | Comma-separated list of exact `sub` values from this issuer for this client. No wildcards. |
| `PACKMESH_OIDC_ADMIN_GROUP`, `PACKMESH_OIDC_VIEWER_GROUP` | Set both instead of the subject list for Pocket ID group roles. |
| `PACKMESH_METRICS_PORT` | Internal metrics listener, default `9090`. Do not expose through the dashboard proxy. |
| `PACKMESH_WEB_DIR` | Optional directory containing only the built frontend. Omit for API only. |
| `PACKMESH_BIND` | Optional IP address, defaults to `127.0.0.1`. |

All database commands require `DATABASE_URL`. `serve` also requires the public
URL, OIDC client settings and one access policy, even without the frontend. Register the exact
redirect URI `https://fleet.example.org/auth/callback` (substitute your origin).
Enable authorization code flow with S256 PKCE, `openid` and `profile` scopes and RS256-signed
ID tokens. See [provider setup](docs/deployment.md#configure-openid-connect).

Use a dedicated database. Run migrations with schema privileges. The runtime
role needs read/insert on `profile_revisions`, sequence usage (including `rollout_id`), read/insert/update on `operations` and `rollout_targets`, read/insert on `package_changes` and read/write/delete on `device_access` and `mcp_tokens`. Do not run as a DB superuser.

```sh
target/debug/packmesh-server migrate
# Optional example fleet. Skip to start with ten unassigned groups in the dashboard.
target/debug/packmesh-server publish profiles.example.json
PACKMESH_WEB_DIR=web/dist target/debug/packmesh-server serve 8080
```

Terminate HTTPS at a trusted proxy and open `PACKMESH_PUBLIC_URL` to sign in.
Never expose the HTTP listener on an untrusted network. For local development
only, HTTP requires **both** URLs to use `http://127.0.0.1:PORT` with explicit
ports and the server bound to loopback. Register the matching callback, e.g.
`http://127.0.0.1:8080/auth/callback`. OIDC is still required. `GET /healthz`
is public and checks database schema access.

The dashboard can still compare managed packages for older agents.
Agents can also report OS, kernel, machine kind
and the installed native package count. Set `PACKMESH_REPORT_SYSTEM=0` on the
agent to omit that summary. Device pairing is independent of admin sign-in.

1. Assign groups to a device and publish. Changes take effect on its next pull.
2. Issue a pairing code. Transfer it privately to the agent. A code lasts 10
   minutes. A newer code supersedes it. Redeeming a code once replaces the
   device token. Only hashes are stored in the database.
3. Follow the [agent guide](docs/agent.md) to pair, preview and schedule sync.
   Only enable Auto for trusted servers: it also writes assigned
   [application configs](docs/agent.md#application-configs-0260) without asking. Other files always require local approval.
4. Revoke a device to invalidate its token and pending code. Removing a device
   from the profile also revokes access, even if an old revision is restored.

See [deployment](docs/deployment.md) for the container, Helm and Argo CD.

The server can send [notifications through ntfy](docs/notifications.md) (0.19.0+)
when a device stops reporting or keeps failing.

AI agents can read and configure the fleet over MCP (0.15.0+). See the
[MCP guide](docs/mcp.md) for tokens, tools and limits.

## Profiles and history

The dashboard shows the running server version separately from the profile
revision. Agent versions appear after the first report from a 0.3.1+ agent.
In Manual mode, copy the complete sync command shown in the device profile and
run it locally as the paired user after publishing.

When upgrading to 0.3.1, the migration appends one revision if starter groups
are missing. Existing groups, history and device assignments are preserved.
No starter group is assigned automatically. New dashboards include the current,
larger set of starter groups in the first draft. Existing fleets keep their groups
unchanged; missing ones are offered as templates when you add a group. Deleted
groups stay deleted unless recreated.

### Packages outside the profile

The device list counts explicitly installed packages that the profile does not
mention. Open **Zainstalowane pakiety** and select **Tylko poza profilem** to list
them. The count uses the last inventory and updates as soon as a profile is
published. Dependencies, Windows registry entries, protected system packages
and package managers are left out. Nothing is removed automatically, and
"outside the profile" does not mean prohibited.

### Package history

**Historia pakietów** on a device page lists installs, removals and version
changes between consecutive reports, including changes made outside PackMesh.
Dates are report times. History starts with the first report after the server
upgrade; earlier changes cannot be recovered. Pairing a device again starts a
new baseline. Entries are kept without a time limit, also for removed devices.

### Group maintenance windows

Set weekly windows for full system upgrades in the group editor or in JSON:

```json
"maintenance": {
  "production": { "timezone": "Europe/Warsaw", "days": ["sun"], "start": "02:00", "end": "04:00" }
}
```

See [how windows affect rollouts](docs/rollouts.md#group-maintenance-windows).
Servers without this feature cannot read a profile with `maintenance`. Clear
all group windows and publish before rolling the server back.

### Security checks (0.13.1+)

Turn on update and vulnerability checks for a group or a single device in the
dashboard, or in JSON:

```json
"security_checks": ["production"],
"devices": { "lab": { "groups": ["production"], "security_checks": false } }
```

A device value overrides its groups. A choice saved on the device overrides the
dashboard. Agents before 0.13.1 ignore the setting. See
[what the checks do](docs/agent.md#security-checks-from-the-dashboard-0131).
Servers before 0.13.1 cannot read a profile with `security_checks`. Clear it in
all groups and devices and publish before rolling the server back.

For new machines, see [provisioning and group matching](docs/agent.md#provision-a-new-machine).
Publish [application configs](docs/agent.md#application-configs-0260), such as
`~/.config/kitty`, for groups or devices (0.26.0+). Servers before 0.26.0 cannot read a
profile with `configs`. Delete all configs and publish before a server rollback.
Before a rollback to 0.26, turn off automatic publishing in every config.

Use [local-only dotfiles](docs/agent.md#local-only-dotfiles) to keep file contents out of revision history.

Devices inherit the union of their groups. `include` adds individual packages;
`exclude` wins over both groups and includes. Profile reconciliation never removes local extras.
Use bare Pacman or APT names, `aur:paru` or `flatpak:org.videolan.VLC`. Pacman and AUR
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

## Translations

Texts live in one JSON file per language: Polish, English, German, Italian and
French. They are in `web/src/locales/` (dashboard), `agent-gui/locales/` (desktop
app) and `src/bin/agent/locales/` (terminal menu of the Linux agent). Choose the
dashboard language in the side panel. The desktop app and the menu follow the
system language and fall back to English; `PACKMESH_LANG=de` overrides it.

To add a language, translate all three files and list them in `web/src/i18n.ts`,
`agent-gui/src/i18n.rs` and `src/bin/agent/i18n.rs`. Tests check for missing texts.

## Checks

```sh
cargo fmt --all --check
cargo clippy --workspace --locked --all-targets -- -D warnings
cargo test --workspace --locked
# On Linux with Docker, OpenSSL, Python 3 (standard library), Node.js 24 and curl:
cargo build --locked --bins
bash tests/postgres.sh
cargo test --locked --manifest-path model/Cargo.toml # model of the operation lifecycle
npm --prefix web ci
npm --prefix web test
npm --prefix web run build
helm lint --strict deploy/helm/packmesh
helm template packmesh deploy/helm/packmesh
```