# System upgrade rollouts

Full upgrades are separate from routine missing-package installs. Migrate the
server first (including `0012_rollouts.sql`), grant the runtime role SELECT,
INSERT and UPDATE on `rollout_targets` and USAGE on `rollout_id`, and upgrade
the agents. Older Linux agents ignore this feature and their job expires. The
server refuses Windows agents older than 0.20.0.

## Central scheduling (0.8.0+)

Use **Aktualizacje** to run a full upgrade at the next poll or choose a future
interval. The computer can still be updated independently with `sudo pacman -Syu`.
A schedule is a one-off job, not a recurring upgrade. Auto alone is not consent.

1. Configure a dedicated Ed25519 seed on all server replicas via
   `PACKMESH_ROLLOUT_SIGNING_KEY` (32 random bytes, hex encoded, generated
   once in your secret manager). Helm reads the optional key of the same name
   from `existingSecret`. Never reuse a release key or share seeds across fleets.
   If unset, local windows still work. Restart replicas after changing the secret.
2. Run `packmesh-setup`, `pair` or `provision` interactively over HTTPS. For
   existing devices use `packmesh-agent trust-rollouts https://mesh.example.org laptop`
   as the paired user with the original URL and device ID. This uses the existing
   device credential, not a new pairing code. Verify the public key against
   **Aktualizacje → Jak włączyć zarządzanie centralne?** or the server operator.
   Approve only if you trust the administrators, repositories and system hooks.
   The packaged agent uses sudo once to create `/etc/packmesh/maintenance.json`
   with the device ID and public key. The private key never leaves the server.
   Declining, missing sudo or noninteractive pairing leaves pairing intact.
   Existing local windows and other pins are never replaced: have a host admin
   review and move the old policy aside before explicitly enrolling again.
   Keep the file and directory root-owned, writable only by root, readable by
   the agent and free of symlinks. Polls never grant or rotate trust.
3. Select Auto, wait for a fresh report and use the controls below.
   Only signed jobs for the pinned device and time interval are accepted in
   central mode. The installer records used job IDs under
   `/var/lib/packmesh/rollouts` before taking a snapshot. Preserve this
   directory across restarts. A failed attempt requires a new job. Do not reuse
   device IDs or clone a pin onto another host. Revoke trust by removing the
   file; rotate trust by replacing the pin. Already started upgrades continue.
   An issued signature remains valid until its deadline or first use, even
   after server-side unpairing. Remove the pin locally before re-enrollment.

## Group maintenance windows

A group can limit when its devices start full upgrades, e.g. production on
Sundays 02:00-04:00. Windows recur weekly in the chosen time zone and follow
daylight saving time. A window entirely within the hour skipped in spring does
not open that day. An end before the start falls on the next day. A device in
several groups with windows needs all of them open at once.

Windows only restrict rollouts; they never start one. The rollout interval must
overlap a window of every selected device, otherwise the server rejects it. The
agent gets the job only while the window is open, and the job's deadline (signed
in central mode) is shortened to the end of the window. The installer checks it
before starting the package manager, but a transaction already running is not
interrupted. Changing a window affects devices that have not
claimed their job yet. Missing-package installs are not restricted. No agent
upgrade is needed.

## Local approval (alternative)

Only enable on machines where **all enabled system repositories**, Pacman
hooks and the local wheel group are trusted for full root transactions. Review
Arch news and pending manual interventions before scheduling. The existing
installer socket is accessible to wheel: during a local window, a wheel member
can also request a full upgrade directly, outside fleet coordination. No remote
commands, repository paths or Pacman arguments are configurable.

For local scheduling, a host administrator must provision `/etc/packmesh/maintenance.json` under a
root-owned directory, both writable only by root. Use integer UTC Unix seconds,
start inclusive and end exclusive, for example:

```json
{"starts": 1893456000, "ends": 1893463200}
```

Without this file the installer refuses upgrades. Keep clocks synchronized and
cover the whole scheduled interval locally. The installer checks the intersection
before snapshotting and again before starting Pacman. When `/usr/bin/snapper`
and `/etc/snapper/configs/root` exist it takes a numbered single snapshot first;
creation errors stop the upgrade. Otherwise it proceeds without a snapshot.
It runs only `/usr/bin/pacman -Syu --config /etc/pacman.conf --noconfirm` for
this operation. No automatic reboot, rollback or transaction interruption.

## Debian and Ubuntu (0.9.0+)

The same local or signed windows apply to APT hosts. The privileged helper
refreshes APT metadata and rechecks authorization before `apt-get upgrade`.
It does not run `dist-upgrade`, remove packages or reboot. Held packages and
updates requiring dependency changes may remain pending. The local trust
boundary is the `sudo` group and all configured APT repositories and hooks,
rather than `wheel` and Pacman. Review pending manual steps before scheduling.

## Windows (0.20.0+)

A rollout upgrades every WinGet and Chocolatey package with an available update,
also packages that are not in a profile. It needs agent 0.20.0 and Auto mode, but
no signing key or local window: any process of the paired account may already
install packages from these sources. Group maintenance windows apply.

The packages are upgraded one after another. A failed one does not stop the
others, but the device then counts as failed. The
reasons are in the **Problems** tab. No new package starts after 25 minutes or
after the end of the window; schedule another upgrade for the rest. A package
that needs a restart counts as upgraded. PackMesh does not restart Windows, but an
installer may close a running program.

These are left out:

* programs installed only for one user, because the service runs as SYSTEM,
* packages pinned in WinGet or Chocolatey, and ones whose version WinGet cannot read,
* App Installer (`Microsoft.AppInstaller`), which contains WinGet itself,
* Windows Update.

The agent refreshes the list of updates every four hours and after an upgrade. The
number of available updates includes programs installed only for the paired
user, so it can stay above zero after a successful upgrade.

## Scheduling and reviewing

Open **Aktualizacje**. Pick a device to see its packages with an update, then choose
**Aktualizuj wszystkie** or schedule an interval in browser local time. **Wiele
urządzeń** does the same for several paired Auto devices. Any selected
local windows must cover that interval. Central devices need no local dates.
**Historia** shows active jobs and the last 50 finished ones. A scheduled poll wakes an eligible target once without
waiting for its regular inventory interval; it does not bypass local approval.

In local mode, agents from 0.7.2 report readable local windows. Provision the root-owned file
once through host configuration management (readable by the agent), then manage
individual schedules centrally inside that approved period. A missing, invalid
or unreadable file and older agents cannot establish eligibility in the GUI.
The report is advisory; the privileged installer still checks the current file.
Do not extend local approval indefinitely: it also applies to wheel members.

Every device gets its own job, so devices never wait for each other and a failure
on one does not stop the rest (0.25.0+; earlier servers upgraded in waves and ran one
rollout at a time). A device takes one job at a time. A request covers at most 256
distinct devices and 24 hours, and is rejected as a whole if one of them already has
a job. Allow several timer periods plus upgrade time. A bad package can reach all
devices at once: schedule the important ones for a later time.

Only non-interactive Auto syncs claim work. **Anuluj zlecenie** stops a job that no
agent has taken yet; a running transaction is never interrupted. Re-pairing never
transfers a pending claim. Lost acknowledgements are not retried. When the window ends, outstanding devices
show `expired` (outcome unknown, not proof of failure); check their journals
before scheduling again. Success means the package manager exited successfully, not that
the host rebooted or passed a health check.

Accepted schedules appear in the operation history as `rollout #ID` with the device
and the administrator's OIDC subject, canceled ones as `cancel rollout #ID`.

Admin API (same OIDC session, Origin and `X-PackMesh: 1` as profile edits):
`POST /v1/admin/rollouts` takes `starts`, `ends` and `devices` and returns one `id`
and `device` per job. `GET /v1/admin/rollouts` lists the latest jobs with their status
and snapshot number when reported. `DELETE /v1/admin/rollouts/{id}/{device}` cancels
a pending job.

Migration `0028_independent_upgrades.sql` cancels devices that an older rollout had
skipped after a failure. Others still waiting in an unfinished rollout become
independent and can start at the next poll.
