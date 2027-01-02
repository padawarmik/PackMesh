# Windows x64 setup (0.27.0)

Use a Windows machine with Windows and Program Files on C:, and a PackMesh 0.27.0 HTTPS server. Review [the service requirements](../../windows-service/README.md) first, including WinGet (App Installer). Never disable UAC or change execution policy for this installer.

1. As the intended user, run `whoami /user` and note the local or domain user SID. Create and publish the device in the dashboard.
2. Obtain `install.ps1` from release `v0.27.0` and compare it to [setup.ps1](setup.ps1) from a trusted checkout of that tag. The script is the trust anchor: do not pipe a download into PowerShell. Review it and keep the administrator's copy in an administrator-controlled directory. In elevated x64 Windows PowerShell, run the MSI installation once, substituting your actual values:

```powershell
.\install.ps1 -Server https://fleet.example.org -Device laptop -UserSid 'S-1-5-21-1-2-3-1001'
```

Setup uses .NET to verify the MSI before running Windows Installer. No GnuPG is required. The installer pins the RSA-3072 public modulus (exponent 65537). GitHub Actions signs the ASCII string `vX.Y.Z:<lowercase MSI SHA-256>` without a newline using RSA PKCS#1 v1.5 with SHA-256 and the `WINDOWS_SIGNING_KEY` PEM secret. The `.rsa` file is a raw signature, not Authenticode. Only exit 0 continues to policy, service and limited user task setup. Running the MSI alone skips verification and configuration.

No packages are installed during setup. See [package installs](#package-installs-0170) for what the dashboard can install later.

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

## Package installs (0.17.0+)

A device in Auto installs the WinGet and Chocolatey packages of its profile
without a local list, consent or UAC prompt. The service runs `winget.exe` from
App Installer as SYSTEM, so App Installer must be present; Windows 11 includes
it. Chocolatey is installed when a profile first needs it. A
package that fails does not stop the others. After 25 minutes the remaining
packages wait for the next sync. WinGet packages need an installer
for the whole computer; ones that offer only a per-user installer fail. The
service writes the reason for each refusal or failure to
`C:\Program Files\PackMesh\installer.log` and, from 0.18.0, reports it with the end
of the installer output to the **Problems** tab of the device. For the Chocolatey setup, exit code 2
means a wrong checksum, 3 an existing installation in another directory, which
PackMesh does not use, and 4 an incomplete installation.

**Security:** dashboard administrators, and **any process running as the paired
account**, can install any package from these two sources with system rights.
Pair only accounts and servers you trust with that. Older versions required
`packages` or `panel_winget` in `policy.json`; both are now ignored.

## Uninstalling (0.21.0+)

In Auto, an admin can click × beside a WinGet or Chocolatey package that is outside
the profile. No local list is needed; `removals` in `policy.json` is now ignored.
PackMesh, App Installer and Chocolatey itself are excluded. The service uninstalls
only the version from the last report. Programs installed for one user, and
programs that neither manager installed, cannot be removed here.

**Security:** **any process running as the paired account** can uninstall any other
WinGet or Chocolatey package installed for the whole computer. WinGet and Chocolatey
reports do not reliably identify dependencies. Different manager IDs may refer to
the same product. An uninstaller may close a running program.

## Agent updates (0.13.1+)

From server 0.16.0, the agent always updates itself, in every mode and without an entry in `policy.json`. Polling must be active. From server 0.21.1, each device updates independently of the others.

The agent asks PackMeshInstaller for the server's version. The service accepts only newer stable versions, downloads that release's MSI from GitHub into the protected installation directory and checks its RSA signature against the built-in key. A separate SYSTEM process then disables PackMeshPoll, waits for the running sync, stops the service, closes the PackMesh app, installs the MSI and restores the service and task. Policy, pairing and task settings stay. The tray icon returns with the first sync of the new version. Failed packages do not block agent updates.

If installation fails, Windows Installer rolls back and the old version keeps running.

From 0.25.0 the updater, which still belongs to the old version, also tests the new one: the agent must start with the right version number, the service must run, and `packmesh-agent check` must fetch the plan and read the packages as the paired user. It tries that three times, with pauses of up to 40 seconds and at most five minutes per attempt. If the test fails, it installs the previous MSI again, downloaded and verified before the update. While the user is signed out, only the first two tests run. The first protected update is the one **from** 0.25.0.

After either failure the version and the reason are in `update-failed`, and the reason is in the **Problems** tab. The agent retries that version after a day, or at once after an administrator deletes the file. If a reboot interrupts the update, the service restores polling at startup.

Versions before 0.13.1 cannot update themselves. Run the install command from the pairing dialog once, with a new pairing code. It updates the installation, keeps `policy.json` and the task, and pairs again.

## Maintenance

Elevated setup updates an existing MSI installation of the same user, server and device. It refuses pre-MSI and incomplete installations. Do not delete the directory to force an upgrade. For a legacy installation, plan a supervised migration: save the reviewed policy and task settings, unregister the task, stop and delete the service, and move the old directory to protected backup storage before repeating machine setup. Keep the same SID, device and server. Existing per-user DPAPI pairing is separate; do not pair again if still valid.

For a manual MSI upgrade, disable and stop PackMeshPoll, close the agent and the PackMesh app, including its tray icon, and stop PackMeshInstaller. Back up policy and retain the prior verified MSI. Use a protected administrator directory and independently verify the new detached MSI signature against the pinned fingerprint before installing. The MSI owns only the four binaries, the Start menu shortcut and the tray autostart entry. From 0.25.0 an older MSI also installs over a newer one, because the updater needs that to restore the previous version; the service and setup still accept newer versions only. Other installed versions are removed inside the install transaction; never reuse a release version for changed binaries. Check the result, handle required reboots, verify ACLs, policy and versions, then start the service and re-enable polling. Do not resume work after a failed upgrade until the installed state has been checked.

For removal or interrupted initial setup, unregister the task and stop/delete the service if present, uninstall PackMesh Agent via Installed Apps if registered, then remove the reviewed residual directory as administrator. Revoke pairing when retiring the device.

## Release and tests

From the repository root on Ubuntu 24.04 with `wixl` and `msitools` installed, put matching x64 Windows release builds `packmesh-agent.exe`, `packmesh-installer.exe`, `packmesh-poll.exe` and `packmesh-gui.exe` in a clean relative directory, e.g. `release`:

```bash
bash packaging/windows/build-msi.sh release
bash packaging/windows/msi-test.sh
pwsh -NoProfile -File packaging/windows/setup-test.ps1
```

The build checks `msiextract` output byte for byte before replacing `release/packmesh-agent-x64.msi`. Publish that file, its detached `.rsa` signature, its optional offline GPG signature `packmesh-agent-x64.msi.sig`, `packmesh-signing-key.asc` and an unchanged copy of `setup.ps1` named `install.ps1`. On version bumps change the WiX Version, script tag, dashboard URL, SHA-256 pin, README command and version assertions together; preserve UpgradeCode and component GUIDs. Every build gets a new Product Id: Windows Installer refuses an upgrade that reuses the installed one.

The MSI test uses fixtures and inspects the generated tables. The PowerShell test uses an ephemeral key and a stand-in for msiexec; bad/missing signature diagnostics are expected. Before release, test on a disposable Windows VM: reject a modified MSI, check protected ownership and user read/execute only, verify service and limited polling, pair without elevation, and exercise upgrade, downgrade rejection and removal with an existing policy. CI upgrades a real installation with `update-test.ps1`, including a failed and an interrupted update. Then `access-test.ps1` checks the service from other accounts.
