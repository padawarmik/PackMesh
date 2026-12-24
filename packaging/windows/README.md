# Windows x64 setup (0.15.0)

Use a Windows machine with Windows and Program Files on C:, and a PackMesh 0.15.0 HTTPS server. Review [the service requirements](../../windows-service/README.md) first, including WinGet for the user and Microsoft.WinGet.Client for LocalSystem, or optional Chocolatey 2.x. Never disable UAC or change execution policy for this installer.

1. As the intended user, run `whoami /user` and note the local or domain user SID. Create and publish the device in the dashboard.
2. Obtain `install.ps1` from release `v0.15.0` and compare it to [setup.ps1](setup.ps1) from a trusted checkout of that tag. The script is the trust anchor: do not pipe a download into PowerShell. Review it and keep the administrator's copy in an administrator-controlled directory. In elevated x64 Windows PowerShell, run the MSI installation once, substituting your actual values:

```powershell
.\install.ps1 -Server https://fleet.example.org -Device laptop -UserSid 'S-1-5-21-1-2-3-1001'
```

Setup uses .NET to verify the MSI before running Windows Installer. No GnuPG is required. The installer pins the RSA-3072 public modulus (exponent 65537). GitHub Actions signs the ASCII string `vX.Y.Z:<lowercase MSI SHA-256>` without a newline using RSA PKCS#1 v1.5 with SHA-256 and the `WINDOWS_SIGNING_KEY` PEM secret. The `.rsa` file is a raw signature, not Authenticode. Only exit 0 continues to policy, service and limited user task setup. Running the MSI alone skips verification and configuration.

The default policy permits no installs. To allow reviewed packages, append e.g. `-Packages 'winget:Git.Git','choco:vlc'`. This grants the selected account direct local permission to request these installs even outside PackMesh. Approval covers future package code and dependencies. Change `policy.json` as administrator; the service reads it for every request (0.14.0+). To manage WinGet packages only in the dashboard, see [below](#managing-winget-packages-from-the-dashboard-0140).

3. Generate a pairing code. In a **non-elevated** terminal as the selected user, run:

```powershell
.\install.ps1 -Server https://fleet.example.org -Device laptop
```

Enter the code at the private prompt. The first report installs nothing. PackMeshPoll checks for work every minute while signed in. The server normally requests a full report every 15 minutes. Auto requests missing packages through the service. In Manual use `& 'C:\Program Files\PackMesh\packmesh-agent.exe' sync https://fleet.example.org laptop --apply` and type `y` to approve each installation. The service requests unattended installation; vendor behavior is not guaranteed. Check task history and dashboard reports for failures.

## Desktop app (0.13.0+)

Open **PackMesh** from the Start menu to see pairing, server access, the state of
the PackMeshPoll task and its last result. *Sync now* sends a report and installs
nothing. The tray icon appears after pairing and at every sign-in (0.13.2+); turn it off
under *Settings*. Windows 11 puts new icons in the overflow menu: click `^` next
to the clock and drag PackMesh to the taskbar to keep it visible. Double-click
the icon to open the app. Accounts that never paired get no icon. Pairing and task changes stay in the
setup script and Task Scheduler.

## Managing WinGet packages from the dashboard (0.14.0+)

By default the computer installs only packages listed in `policy.json`. To skip
that list for WinGet, open **PackMesh** on the computer, turn on *Let the
dashboard install WinGet packages* and approve the administrator prompt. Without
the app, run in an elevated terminal (`off` revokes it at once):

```powershell
& 'C:\Program Files\PackMesh\packmesh-installer.exe' panel-winget on
```

This is off by default and cannot be turned on remotely. It lets dashboard
administrators, and **any process running as the paired account**, install any
package from the WinGet source with system rights. It does not cover Chocolatey,
whose packages still need an entry in `packages`, or removals. The device mode
still applies: only Auto installs without asking.

The device page shows whether consent is given and which missing packages the
computer refuses. A refused package no longer stops the remaining ones.

## Allowing one-click removals

Upgrade the server, Windows service and agent before opting in. As an administrator,
add a separate `removals` array to `C:\Program Files\PackMesh\policy.json`, for
example `"removals":["winget:Vendor.App","choco:vlc"]`. Preserve the existing
`sid` and `packages`, file owner and ACLs. Use the exact casing in the inventory.
An omitted or empty list permits no removals.
This grants the configured account direct local permission to request these
uninstalls even outside the dashboard. Review vendor scripts and dependencies
before approval. WinGet and Chocolatey reports do not reliably identify dependencies.

After the next Auto inventory report, an admin can click × once for an approved
package outside the profile. Polling must be active. A changed version, ambiguous
inventory, a service denial or a failed verification prevents success. No registry
uninstall strings are executed. Different manager IDs may refer to the same product.

## Agent updates (0.13.1+)

Turn on "Automatically update the PackMesh agent" for the device in the dashboard. It works in every mode and needs no entry in `policy.json`. Polling must be active. Windows devices have their own canary: one device updates first and the others wait for its successful report.

The agent asks PackMeshInstaller for the server's version. The service accepts only newer stable versions, downloads that release's MSI from GitHub into the protected installation directory and checks its RSA signature against the built-in key. A separate SYSTEM process then disables PackMeshPoll, waits for the running sync, stops the service, closes the PackMesh app, installs the MSI and restores the service and task. Policy, pairing and task settings stay. The tray icon returns at the next sign-in.

If installation fails, Windows Installer rolls back, the old version keeps running and the version is written to `update-failed`. The agent does not retry that version. After fixing the cause, delete the file as an administrator or rerun setup. If a reboot interrupts the update, the service restores polling at startup.

Versions before 0.13.1 cannot update themselves. Run the install command from the pairing dialog once, with a new pairing code. It updates the installation, keeps `policy.json` and the task, and pairs again.

## Maintenance

Elevated setup updates an existing MSI installation of the same user, server and device. It refuses pre-MSI and incomplete installations. Do not delete the directory to force an upgrade. For a legacy installation, plan a supervised migration: save the reviewed policy and task settings, unregister the task, stop and delete the service, and move the old directory to protected backup storage before repeating machine setup. Keep the same SID, device and server. Existing per-user DPAPI pairing is separate; do not pair again if still valid.

For a manual MSI upgrade, disable and stop PackMeshPoll, close the agent and the PackMesh app, including its tray icon, and stop PackMeshInstaller. Back up policy and retain the prior verified MSI. Use a protected administrator directory and independently verify the new detached MSI signature against the pinned fingerprint before installing. The MSI owns only the four binaries, the Start menu shortcut and the tray autostart entry. Major upgrades reject downgrades and remove older MSI versions inside the install transaction; never reuse a release version for changed binaries. Check the result, handle required reboots, verify ACLs, policy and versions, then start the service and re-enable polling. Do not resume work after a failed upgrade until the installed state has been checked.

For removal or interrupted initial setup, unregister the task and stop/delete the service if present, uninstall PackMesh Agent via Installed Apps if registered, then remove the reviewed residual directory as administrator. Revoke pairing when retiring the device.

## Release and tests

From the repository root on Ubuntu 24.04 with `wixl` and `msitools` installed, put matching x64 Windows release builds `packmesh-agent.exe`, `packmesh-installer.exe`, `packmesh-poll.exe` and `packmesh-gui.exe` in a clean relative directory, e.g. `release`:

```bash
bash packaging/windows/build-msi.sh release
bash packaging/windows/msi-test.sh
pwsh -NoProfile -File packaging/windows/setup-test.ps1
```

The build checks `msiextract` output byte for byte before replacing `release/packmesh-agent-x64.msi`. Publish that file, its detached `.rsa` signature, its optional offline GPG signature `packmesh-agent-x64.msi.sig`, `packmesh-signing-key.asc` and an unchanged copy of `setup.ps1` named `install.ps1`. On version bumps change the WiX Product Id and Version, script tag, dashboard URL, SHA-256 pin, README command and version assertions together; preserve UpgradeCode and component GUIDs.

The MSI test uses fixtures and inspects the generated tables. The PowerShell test uses an ephemeral key and a stand-in for msiexec; bad/missing signature diagnostics are expected. Before release, test on a disposable Windows VM: reject a modified MSI, check protected ownership and user read/execute only, verify service and limited polling, pair without elevation, and exercise upgrade, downgrade rejection and removal with an existing policy. CI upgrades a real installation with `update-test.ps1`, including a failed and an interrupted update.
