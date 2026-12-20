# PackMeshInstaller

Standalone x64 Windows service (`packmesh-installer.exe`, SCM name `PackMeshInstaller`, own process, **LocalSystem**). Build with `cargo build --release --locked` in this directory on Windows. The executable has no console installation mode. Register its quoted absolute path under `C:\Program Files` with SCM; no arguments are needed.

## Local approval

An administrator must provision `policy.json` **next to the executable** on each machine. Example (replace the sample SID and approve only reviewed packages):

```json
{"sid":"S-1-5-21-123456789-234567890-345678901-1001","packages":["winget:Vendor.App","choco:git.install"]}
```

Use the intended account's `whoami /user` SID, never a group SID. Local/domain (`S-1-5-21-…`) and Entra (`S-1-12-1-…`) account formats are supported. The service validates SID syntax, not directory object type. UTF-8, optional BOM, maximum 64 KiB. Only the two fields above are accepted. An empty array grants no packages. Missing or invalid policy prevents startup. Restart the service after any change, including revocation.

Keep the service directory, executable, policy, their ancestors and the entire package-manager installation trees protected against non-admin changes. The service checks ownership and ACLs on the service directory and policy and, before Chocolatey execution, on `C:\ProgramData\chocolatey`, `bin` and `bin\choco.exe`. These objects must be owned by SYSTEM, BUILTIN\Administrators or TrustedInstaller, not a personal administrator account. Only these principals may have write/delete/control grants. Reparse points or unsupported effective ACE types on checked objects fail closed. These checks do not replace securing the complete trees and SCM configuration during provisioning.

## Protocol and trust boundary

`\\.\pipe\PackMeshInstaller` is local only, single instance, one UTF-8 request per connection. SYSTEM has full access; the specified SID gets `GENERIC_READ | FILE_WRITE_DATA` (not generic write). Send one case-sensitive allowlisted `winget:Vendor.App` or `choco:id` followed by LF, at most 264 bytes including LF. Read `OK\n` or `ERROR\n` and close. No flags, versions, shell strings or source overrides. A busy service may refuse connection. The request deadline is 5 seconds; the package manager has 14 minutes. The service allows 2 seconds to drain the reply. A timeout or disconnect does **not** guarantee rollback; stopping the direct child cannot reliably stop independent installers or OS deployment jobs. Recheck inventory before retrying.

* Install a trusted, current `Microsoft.WinGet.Client` for all users under `C:\Program Files\WindowsPowerShell\Modules`, with WinGet provisioned for SYSTEM. The service uses Windows PowerShell without profiles, an absolute module manifest (highest numeric version), exact ID, `winget` source, machine scope and silent mode. Approving a package authorizes acceptance of package and source agreements. Administrators must maintain the trusted `winget` source for SYSTEM.
* Provision machine-wide Chocolatey at `C:\ProgramData\chocolatey\bin\choco.exe` before enabling any Chocolatey ID. Only the HTTPS community feed is requested, with checksums required, unattended as SYSTEM. Chocolatey has no universal machine-scope or reboot-suppression switch. Approve only packages whose scripts and dependencies are known to install silently machine-wide without rebooting.

Neither path requests a reboot. IDs are approvals for upstream code, including future versions and dependencies, not hash pins or a sandbox. Third-party installers can disregard scope, silence or reboot conventions. Do not approve packages when that risk is unacceptable.
