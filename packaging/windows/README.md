# Windows x64 setup (0.10.0)

Use a Windows machine with Windows and Program Files on C:, a trusted machine-wide GnuPG installation, and a PackMesh 0.10.0 HTTPS server. Review [the service requirements](../../windows-service/README.md) first, including WinGet for the user and Microsoft.WinGet.Client for LocalSystem, or optional Chocolatey 2.x. Never disable UAC or change execution policy for this installer.

1. As the intended user, run `whoami /user` and note the local or domain user SID. Create and publish the device in the dashboard.
2. Obtain [setup.ps1](setup.ps1) from a trusted checkout of the matching release. Review it and keep the administrator's copy in an administrator-controlled directory. In elevated x64 Windows PowerShell, run the signed-binary installation once, substituting your actual values:

```powershell
.\setup.ps1 -Server https://fleet.example.org -Device laptop -UserSid 'S-1-5-21-1-2-3-1001'
```

The default policy permits no installs. To allow reviewed packages, append e.g. `-Packages 'winget:Git.Git','choco:vlc'`. This grants the selected account direct local permission to request these installs even outside PackMesh. Approval covers future package code and dependencies. Change `policy.json` as administrator and restart PackMeshInstaller to apply edits.

3. Generate a pairing code. In a **non-elevated** terminal as the selected user, run:

```powershell
.\setup.ps1 -Server https://fleet.example.org -Device laptop
```

Enter the code at the private prompt. The first report installs nothing. PackMeshPoll checks for work every minute while signed in. The server normally requests a full report every 15 minutes. Auto requests missing packages through the service. In Manual use `& 'C:\Program Files\PackMesh\packmesh-agent.exe' sync https://fleet.example.org laptop --apply` and type `y` to approve each installation. The service requests unattended installation; vendor behavior is not guaranteed. Check task history and dashboard reports for failures.

Setup refuses to overwrite an existing directory. To remove or recover an interrupted setup, revoke any pairing, unregister PackMeshPoll, stop and delete the PackMeshInstaller service if present, then remove the reviewed PackMesh directory as administrator. User DPAPI data is separate.