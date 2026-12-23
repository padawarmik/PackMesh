# PackMeshInstaller

Standalone x64 Windows service (`packmesh-installer.exe`, SCM name `PackMeshInstaller`, own process, **LocalSystem**). Build with `cargo build --release --locked` in this directory on Windows. The executable has no console installation mode; its only command is `panel-winget on|off`. Register its quoted absolute path under `C:\Program Files` with SCM; no arguments are needed.

## Local approval

An administrator must provision `policy.json` **next to the executable** on each machine. Example (replace the sample SID and approve only reviewed packages):

```json
{"sid":"S-1-5-21-123456789-234567890-345678901-1001","packages":["winget:Vendor.App","choco:git.install"],"removals":["winget:Vendor.App","choco:vlc"]}
```

Use the intended account's `whoami /user` SID, never a group SID. Local/domain (`S-1-5-21-…`) and Entra (`S-1-12-1-…`) account formats are supported. The service validates SID syntax, not directory object type. UTF-8, optional BOM, maximum 64 KiB. Unknown fields or a missing or invalid policy prevent startup. The service reads the policy for every request, so changes and revocation apply at once. Restart it after changing `sid`.

`panel_winget` (0.14.0+, default `false`) permits installing **any** valid ID from the `winget` source, for any process running as the approved SID. It never covers Chocolatey or removals. An administrator sets it with `packmesh-installer.exe panel-winget on|off`, which keeps the other fields and the file owner. Versions before 0.14.0 refuse to start with this field.

`packages` is required and grants installation only. `removals` is independent and defaults to `[]`: existing policies cannot authorize removal. List the exact source and ID in both arrays to permit both actions. A removal grant lets **any process running as the approved SID** request removal of that ID at any matching installed version. The service does not verify a dashboard click. Removal policy rejects IDs beginning with `PackMesh` or `Chocolatey`, and the IDs `Microsoft.DesktopAppInstaller`, `winget`, `Unknown` and `all`, regardless of case.

Keep the service directory, executable, policy, their ancestors and the entire package-manager installation trees protected against non-admin changes. The service checks ownership and ACLs on the service directory and policy and, before Chocolatey execution, on `C:\ProgramData\chocolatey`, `bin` and `bin\choco.exe`. These objects must be owned by SYSTEM, BUILTIN\Administrators or TrustedInstaller, not a personal administrator account. Only these principals may have write/delete/control grants. Reparse points or unsupported effective ACE types on checked objects fail closed. These checks do not replace securing the complete trees and SCM configuration during provisioning.

## Protocol and trust boundary

`\\.\pipe\PackMeshInstaller` is local only, single instance, one UTF-8 request per connection. SYSTEM has full access; the specified SID gets `GENERIC_READ | FILE_WRITE_DATA` (not generic write). Requests are case-sensitive, with single ASCII spaces and one final LF (`\n`), never CRLF. Maximum 540 bytes including LF. No flags, shell strings or source overrides.

* Install: `winget:Vendor.App\n` or `choco:git.install\n` (unchanged, no version).
* Remove: `remove winget:Vendor.App 1.2.3\n` or `remove choco:vlc 1.0\n`. The installed version must match `[A-Za-z0-9][A-Za-z0-9._+-]{0,255}` and cannot be `Unknown` or `all` in any case.

* Update PackMesh: `update 0.13.2\n`. Needs no policy entry, so any process running as the approved SID can request it. Only a newer stable version with a valid release signature is installed. `OK` means the signed MSI is staged and the updater has started. See [agent updates](../packaging/windows/README.md#agent-updates-0131).

Read `OK\n` or `ERROR\n` and close. A busy service may refuse connection. The request deadline is 5 seconds; the package manager has 14 minutes. The service allows 2 seconds to drain the reply. A timeout or disconnect does **not** guarantee rollback; stopping the direct child cannot reliably stop independent installers or OS deployment jobs. Recheck inventory before retrying.

* Install a trusted, current `Microsoft.WinGet.Client` for all users under `C:\Program Files\WindowsPowerShell\Modules`, with WinGet provisioned for SYSTEM. The service uses Windows PowerShell without profiles, an absolute module manifest (highest numeric version), exact ID, `winget` source, machine scope and silent mode. Approving a package authorizes acceptance of package and source agreements. Administrators must maintain the trusted `winget` source for SYSTEM.
* Provision machine-wide Chocolatey at `C:\ProgramData\chocolatey\bin\choco.exe` before enabling any Chocolatey ID. Only the HTTPS community feed is requested, with checksums required, unattended as SYSTEM. Chocolatey has no universal machine-scope or reboot-suppression switch. Approve only packages whose scripts and dependencies are known to install silently machine-wide without rebooting.

WinGet removal requires one exact `Get-WinGetPackage` result with matching ID, source and installed version. Neither Get nor Uninstall accepts `-Scope`. The service reads the [underlying catalog object](https://github.com/microsoft/winget-cli/blob/3cd30920bb9b603bf350f92ec8578a9be9d68543/src/PowerShell/Microsoft.WinGet.Client.Engine/PSObjects/PSCatalogPackage.cs) and requires [machine scope (`System`)](https://github.com/microsoft/winget-cli/blob/3cd30920bb9b603bf350f92ec8578a9be9d68543/src/Microsoft.Management.Deployment/PackageVersionInfo.cpp) before passing that same object to `Uninstall-WinGetPackage -PSCatalogPackage` in silent mode. Missing metadata or an incompatible module blocks removal. This check and uninstall are not atomic. Chocolatey receives `uninstall ID --version=VERSION --yes`, without dependency or all-version switches.

Neither path requests a reboot. IDs are approvals for upstream code, including future versions and dependencies, not hash pins or a sandbox. Third-party installers and uninstallers can disregard scope, silence or reboot conventions. Do not approve packages when that risk is unacceptable.
