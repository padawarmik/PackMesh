# System upgrade rollouts

Full upgrades are separate from routine missing-package installs. Migrate the
server first (including `0012_rollouts.sql`), grant the runtime role SELECT,
INSERT and UPDATE on `rollout_targets` and USAGE on `rollout_id`, and upgrade
the agents. Older agents ignore this feature and will block their wave.

## Host approval

Only enable on machines where **all enabled system repositories**, Pacman
hooks and the local wheel group are trusted for full root transactions. Review
Arch news and pending manual interventions before scheduling. The existing
installer socket is accessible to wheel: during a local window, a wheel member
can also request a full upgrade directly, outside fleet coordination. No remote
commands, repository paths or Pacman arguments are configurable.

A host administrator must provision `/etc/packmesh/maintenance.json` under a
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

## Scheduling and reviewing

Open **Aktualizacje**. Select paired Auto devices in the desired order. Choose
**Aktualizuj teraz** or schedule a common subwindow in browser local time.
Review the waves and confirm. Use the recent history selector to revisit one of
the last 20 rollouts. A scheduled poll wakes an eligible target once without
waiting for its regular inventory interval; it does not bypass local approval.

Agents from 0.7.2 report readable local windows. Provision the root-owned file
once through host configuration management (readable by the agent), then manage
individual schedules centrally inside that approved period. A missing, invalid
or unreadable file and older agents cannot establish eligibility in the GUI.
The report is advisory; the privileged installer still checks the current file.
Do not extend local approval indefinitely: it also applies to wheel members.

One rollout at a time, at most 256 distinct
devices and 24 hours. Allow several timer periods plus upgrade time.

Only non-interactive Auto syncs claim work. The first device must succeed before
the next three can start; all three must succeed before the rest. A failure
skips all unclaimed devices, including peers in that wave. Already running
transactions can finish. Re-pairing never transfers a pending claim. Lost
acknowledgements are not retried. When the window ends, outstanding devices
show `expired` (outcome unknown, not proof of failure); check their journals
before scheduling again. Success means Pacman exited successfully, not that
the host rebooted or passed a health check.

Admin API (same OIDC session, Origin and `X-PackMesh: 1` as profile edits):
`POST /v1/admin/rollouts` takes `starts`, `ends` and ordered `devices` and
returns `id`. `GET /v1/admin/rollouts/{id}` returns the window and `waves`,
with final flags, device statuses and snapshot numbers when reported.
