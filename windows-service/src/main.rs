#![cfg_attr(not(windows), allow(dead_code))]

use std::process::{Command, Stdio};

// FILE_GENERIC_READ | FILE_WRITE_DATA; GENERIC_WRITE would include CREATE_PIPE_INSTANCE.
fn acl(sid: &str) -> String {
    format!("D:P(A;;GA;;;SY)(A;;0x12008b;;;{sid})")
}

const MAX_REQUEST: usize = 540;
const IMPORT: &str = r"$ErrorActionPreference = 'Stop'
$PSModuleAutoLoadingPreference = 'None'
$root = 'C:\Program Files\WindowsPowerShell\Modules\Microsoft.WinGet.Client'
$manifest = $root + '\Microsoft.WinGet.Client.psd1'
$best = [version]'0.0'
foreach ($dir in [IO.Directory]::GetDirectories($root)) {
    $v = $null
    if ([version]::TryParse([IO.Path]::GetFileName($dir), [ref]$v) -and $v -gt $best) {
        $best = $v
        $manifest = $dir + '\Microsoft.WinGet.Client.psd1'
    }
}
Import-Module -Name $manifest -ErrorAction Stop
";
const INSTALL: &str = r"$r = Microsoft.WinGet.Client\Install-WinGetPackage -Id $env:PACKMESH_ID -MatchOption Equals -Source winget -Scope Machine -Mode Silent -AcceptPackageAgreements -AcceptSourceAgreements -Confirm:$false
if ($r.Status -ne 'Ok' -or $r.Id -cne $env:PACKMESH_ID) { exit 1 }
exit 0";

// Get/Uninstall have no -Scope. WinGet maps installed Machine metadata to System.
// Fail closed if the module no longer exposes the underlying catalog object.
const REMOVE: &str = r"$items = @(Microsoft.WinGet.Client\Get-WinGetPackage -Id $env:PACKMESH_ID -MatchOption Equals -Source winget -AcceptSourceAgreements)
if ($items.Count -ne 1) { exit 1 }
$pkg = $items[0]
if ($pkg.Id -cne $env:PACKMESH_ID -or $pkg.Source -cne 'winget' -or $pkg.InstalledVersion -cne $env:PACKMESH_VERSION) { exit 1 }
$property = $pkg.GetType().BaseType.GetProperty('CatalogPackageCOM', [Reflection.BindingFlags]'Instance,NonPublic')
$installed = $property.GetValue($pkg).InstalledVersion
if ($installed.GetMetadata('InstalledScope') -cne 'System') { exit 1 }
$r = Microsoft.WinGet.Client\Uninstall-WinGetPackage -PSCatalogPackage $pkg -Mode Silent -Confirm:$false
if ($r.Status -ne 'Ok' -or $r.Id -cne $env:PACKMESH_ID) { exit 1 }
exit 0";

// The installer script and the service share one signing key and one verified update path.
const SETUP: &str = include_str!("../../packaging/windows/setup.ps1");
const ROOT: &str = r"C:\Program Files\PackMesh";
const PREPARE: &str = "Save-Release $root $version";
const UPDATE: &str = "Update-Release $root (Get-Pin) $version";
const RESUME: &str = "Resume-Polling $root";

fn setup_script(action: &str) -> String {
    let start = SETUP.find("function ").expect("setup functions");
    let end = SETUP
        .find("# End of shared functions.")
        .expect("setup marker");
    format!(
        "$ErrorActionPreference = 'Stop'\n$ProgressPreference = 'SilentlyContinue'\n{}\n$root = '{ROOT}'\n$version = 'v' + $env:PACKMESH_VERSION\n{action}\nexit 0",
        &SETUP[start..end]
    )
}

fn newer(version: &str) -> bool {
    let parse = |v: &str| -> Option<[u32; 3]> {
        v.split('.')
            .map(|part| part.parse().ok().filter(|n: &u32| n.to_string() == part))
            .collect::<Option<Vec<_>>>()?
            .try_into()
            .ok()
    };
    parse(version).is_some_and(|v| Some(v) > parse(env!("CARGO_PKG_VERSION")))
}

fn powershell(script: &str) -> Command {
    let mut cmd = isolated(r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe");
    cmd.args([
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        script,
    ]);
    cmd
}

#[derive(Debug, PartialEq)]
struct Request<'a> {
    package: Package<'a>,
    removal_version: Option<&'a str>,
}

fn isolated(program: &str) -> Command {
    let mut cmd = Command::new(program);
    // Only the SCM's LocalSystem profile, not an interactive user's environment.
    cmd.env_clear()
        .current_dir(r"C:\Windows\System32")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    for name in [
        "SystemRoot",
        "SystemDrive",
        "windir",
        "ProgramFiles",
        "ProgramFiles(x86)",
        "ProgramW6432",
        "ProgramData",
        "ALLUSERSPROFILE",
        "CommonProgramFiles",
        "CommonProgramFiles(x86)",
        "CommonProgramW6432",
        "COMPUTERNAME",
        "USERNAME",
        "USERDOMAIN",
        "USERPROFILE",
        "APPDATA",
        "LOCALAPPDATA",
        "TEMP",
        "TMP",
        "PROCESSOR_ARCHITECTURE",
        "NUMBER_OF_PROCESSORS",
        "OS",
        "PUBLIC",
    ] {
        if let Some(value) = std::env::var_os(name) {
            cmd.env(name, value);
        }
    }
    cmd.env("Path",r"C:\Windows\System32;C:\Windows;C:\Windows\System32\Wbem;C:\Windows\System32\WindowsPowerShell\v1.0");
    cmd.env("ComSpec", r"C:\Windows\System32\cmd.exe");
    cmd.env("PSModulePath",r"C:\Windows\System32\WindowsPowerShell\v1.0\Modules;C:\Program Files\WindowsPowerShell\Modules");
    cmd
}

impl Request<'_> {
    fn command(&self) -> Command {
        match self.package {
            Package::Winget(id) => {
                let action = if self.removal_version.is_some() {
                    REMOVE
                } else {
                    INSTALL
                };
                let mut cmd = powershell(&format!("{IMPORT}{action}"));
                cmd.env("PACKMESH_ID", id);
                if let Some(version) = self.removal_version {
                    cmd.env("PACKMESH_VERSION", version);
                }
                cmd
            }
            Package::Choco(id) => {
                let mut cmd = isolated(r"C:\ProgramData\chocolatey\bin\choco.exe");
                cmd.env("ChocolateyInstall", r"C:\ProgramData\chocolatey");
                if let Some(version) = self.removal_version {
                    cmd.args(["uninstall", id])
                        .arg(format!("--version={version}"))
                        .arg("--yes");
                } else {
                    cmd.args([
                        "install",
                        id,
                        "--yes",
                        "--no-progress",
                        "--require-checksums",
                        "--source=https://community.chocolatey.org/api/v2/",
                    ]);
                }
                cmd
            }
            Package::Agent(version) => {
                let mut cmd = powershell(&setup_script(PREPARE));
                cmd.env("PACKMESH_VERSION", version);
                cmd
            }
        }
    }
}
#[cfg(not(windows))]
fn main() {
    eprintln!("Windows SCM required");
    std::process::exit(1);
}

#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct Policy {
    sid: String,
    packages: Vec<String>,
    #[serde(default)]
    removals: Vec<String>,
    /// Permits installing any WinGet package. Never covers Chocolatey or removals.
    #[serde(default)]
    panel_winget: bool,
}
fn valid_package(package: &str) -> bool {
    let Some((source, id)) = package.split_once(':') else {
        return false;
    };
    id.len() <= 255
        && id.split('.').all(|part| {
            part.as_bytes()
                .first()
                .is_some_and(u8::is_ascii_alphanumeric)
                && part
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
        })
        && match source {
            "winget" => id.contains('.'),
            "choco" => id.len() <= 100 && !id.eq_ignore_ascii_case("all"),
            _ => false,
        }
}
#[derive(Debug, PartialEq)]
enum Package<'a> {
    Winget(&'a str),
    Choco(&'a str),
    /// A newer signed PackMesh release. Needs no entry in the package policy.
    Agent(&'a str),
}
impl Policy {
    fn parse(bytes: &[u8]) -> Option<Self> {
        let policy: Self =
            serde_json::from_slice(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes)).ok()?;
        let suffix = policy
            .sid
            .strip_prefix("S-1-5-21-")
            .or_else(|| policy.sid.strip_prefix("S-1-12-1-"))?;
        if suffix.split('-').count() != 4
            || !suffix
                .split('-')
                .all(|part| part.parse::<u32>().is_ok_and(|n| n.to_string() == part))
        {
            return None;
        }
        if !policy
            .packages
            .iter()
            .chain(&policy.removals)
            .all(|package| valid_package(package))
        {
            return None;
        }
        for package in &policy.removals {
            let (_, id) = package.split_once(':')?;
            let lower = id.to_ascii_lowercase();
            if lower.starts_with("packmesh")
                || lower.starts_with("chocolatey")
                || matches!(
                    lower.as_str(),
                    "microsoft.desktopappinstaller" | "winget" | "unknown" | "all"
                )
            {
                return None;
            }
        }
        Some(policy)
    }
    fn authorize<'a>(&self, line: &'a [u8]) -> Option<Request<'a>> {
        if line.len() > MAX_REQUEST {
            return None;
        }
        let request = std::str::from_utf8(line).ok()?.strip_suffix('\n')?;
        if let Some(version) = request.strip_prefix("update ") {
            return newer(version).then_some(Request {
                package: Package::Agent(version),
                removal_version: None,
            });
        }
        let (key, removal_version, allowed) = if let Some(args) = request.strip_prefix("remove ") {
            let (key, version) = args.split_once(' ')?;
            if version.len() > 256
                || !version.as_bytes().first()?.is_ascii_alphanumeric()
                || !version
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._+-".contains(&b))
                || version.eq_ignore_ascii_case("unknown")
                || version.eq_ignore_ascii_case("all")
            {
                return None;
            }
            (key, Some(version), &self.removals)
        } else {
            (request, None, &self.packages)
        };
        let from_panel = self.panel_winget
            && removal_version.is_none()
            && key.starts_with("winget:")
            && valid_package(key);
        if !from_panel && !allowed.iter().any(|s| s == key) {
            return None;
        }
        let (source, id) = key.split_once(':')?;
        let package = match source {
            "winget" => Package::Winget(id),
            "choco" => Package::Choco(id),
            _ => return None,
        };
        Some(Request {
            package,
            removal_version,
        })
    }
}
#[cfg(windows)]
mod service;
#[cfg(windows)]
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    match args.iter().map(String::as_str).collect::<Vec<_>>()[..] {
        [] => service::dispatch()?,
        ["panel-winget", state @ ("on" | "off")] => service::set_panel_winget(state == "on")?,
        _ => return Err("usage: packmesh-installer panel-winget on|off".into()),
    }
    Ok(())
}

fn reply(
    reader: &mut impl std::io::Read,
    policy: &Policy,
    expired: impl Fn() -> bool,
    execute: impl FnOnce(Request<'_>) -> bool,
) -> &'static [u8] {
    let mut buf = [0; MAX_REQUEST];
    let mut used = 0;
    while used < buf.len() && !expired() {
        let n = match reader.read(&mut buf[used..]) {
            Ok(0) => break,
            Ok(n) => n,
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(std::time::Duration::from_millis(20));
                continue;
            }
            Err(_) => break,
        };
        used += n;
        if buf[..used].contains(&b'\n') {
            if !expired() && policy.authorize(&buf[..used]).is_some_and(execute) {
                return b"OK\n";
            }
            break;
        }
    }
    b"ERROR\n"
}

fn trusted_writer(sid: &str) -> bool {
    matches!(
        sid,
        "S-1-5-18"
            | "S-1-5-32-544"
            | "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464"
    )
}
fn can_modify(mask: u32) -> bool {
    // Allow read/execute, read attributes/EA/control, synchronize, generic read/execute only.
    mask & !0xa01200a9 != 0
}

#[cfg(test)]
mod tests {
    #[test]
    fn protected_objects() {
        assert!(trusted_writer("S-1-5-18"));
        assert!(trusted_writer("S-1-5-32-544"));
        assert!(!trusted_writer("S-1-5-21-1-2-3-1000"));
        assert!(!trusted_writer("S-1-1-0"));
        assert!(!can_modify(0x1200a9)); // read + execute
        for right in [
            2, 4, 0x10, 0x40, 0x100, 0x10000, 0x40000, 0x80000, 0x10000000, 0x40000000,
        ] {
            assert!(can_modify(right));
        }
    }
    use super::*;
    #[test]
    fn constrained_launch() {
        let winget = Request {
            package: Package::Winget("Vendor.App"),
            removal_version: None,
        }
        .command();
        assert_eq!(
            winget.get_program(),
            r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe"
        );
        let script = winget.get_args().last().unwrap().to_str().unwrap();
        for flag in [
            "-Scope Machine",
            "-Mode Silent",
            "-Source winget",
            "-MatchOption Equals",
            "-Id $env:PACKMESH_ID",
        ] {
            assert!(script.contains(flag));
        }
        assert!(!script.contains("Vendor.App"));
        let choco = Request {
            package: Package::Choco("git.install"),
            removal_version: None,
        }
        .command();
        assert_eq!(
            choco.get_program(),
            r"C:\ProgramData\chocolatey\bin\choco.exe"
        );
        assert_eq!(
            choco.get_args().collect::<Vec<_>>(),
            [
                "install",
                "git.install",
                "--yes",
                "--no-progress",
                "--require-checksums",
                "--source=https://community.chocolatey.org/api/v2/"
            ]
        );
        assert_eq!(
            acl("S-1-5-21-1-2-3-1001"),
            "D:P(A;;GA;;;SY)(A;;0x12008b;;;S-1-5-21-1-2-3-1001)"
        );
    }
    #[test]
    fn reject_unsafe_policy() {
        let valid = "S-1-5-21-1-2-3-1001";
        let parse = |sid: &str, s: &str| {
            Policy::parse(
                &serde_json::to_vec(&serde_json::json!({"sid":sid,"packages":[s]})).unwrap(),
            )
        };
        for bad in [
            "choco:ALL",
            "choco:--help",
            "winget:App",
            "winget:A..B",
            "winget:V.App'",
            "winget:V.App;exit",
            "choco:a\nb",
            "choco:a b",
            "choco:..\\cmd",
            "cmd:run",
        ] {
            assert!(parse(valid, bad).is_none(), "{bad}");
        }
        for bad in [
            "WD",
            "S-1-1-0",
            "S-1-5-21-1-2-3-1)(A;;GA;;;WD",
            "S-1-5-21-1-2-3-4294967296",
        ] {
            assert!(parse(bad, "choco:a").is_none());
        }
        let max = format!("winget:A.{}", "x".repeat(253));
        assert!(parse(valid, &max)
            .unwrap()
            .authorize(format!("{max}\n").as_bytes())
            .is_some());
        assert!(parse(valid, &format!("{max}x")).is_none());
    }

    #[test]
    fn exchange_contract() {
        let policy =
            Policy::parse(br#"{"sid":"S-1-5-21-1-2-3-1001","packages":["choco:app"]}"#).unwrap();
        let run = |mut data: &[u8], ok| reply(&mut data, &policy, || false, |_| ok);
        assert_eq!(run(b"choco:app\n", true), b"OK\n");
        for bad in [b"choco:app".as_slice(), b"choco:other\n", &[b'x'; 265]] {
            assert_eq!(run(bad, true), b"ERROR\n");
        }
        assert_eq!(run(b"choco:app\n", false), b"ERROR\n");
        let mut chunks = std::io::Read::chain(b"choco:".as_slice(), b"app\n".as_slice());
        assert_eq!(reply(&mut chunks, &policy, || false, |_| true), b"OK\n");
        assert_eq!(
            reply(
                &mut b"choco:app\n".as_slice(),
                &policy,
                || true,
                |_| panic!()
            ),
            b"ERROR\n"
        );
    }
    #[test]
    fn agent_update_accepts_only_newer_releases() {
        let policy =
            Policy::parse(br#"{"sid":"S-1-5-21-1-2-3-1001","packages":["choco:app"]}"#).unwrap();
        let request = policy.authorize(b"update 9999.0.10\n").unwrap();
        assert_eq!(request.package, Package::Agent("9999.0.10"));
        let cmd = request.command();
        let script = cmd.get_args().last().unwrap().to_str().unwrap();
        assert!(
            !script.contains("9999.0.10"),
            "the version is data, not code"
        );
        assert!(cmd
            .get_envs()
            .any(|(k, v)| k == "PACKMESH_VERSION" && v.unwrap() == "9999.0.10"));
        for bad in [
            env!("CARGO_PKG_VERSION"),
            "0.0.1",
            "9999.0",
            "9999.0.1.2",
            "9999.0.01",
            "9999.0.1-rc1",
            "v9999.0.1",
            "9999.0.1 ",
            "9999.0.1;exit",
            "../9999.0.1",
            "",
        ] {
            let line = format!("update {bad}\n");
            assert!(policy.authorize(line.as_bytes()).is_none(), "{bad}");
        }
    }
    #[test]
    fn update_scripts_contain_only_shared_functions() {
        for action in [PREPARE, UPDATE, RESUME] {
            let script = setup_script(action);
            for name in [
                "Get-Pin",
                "Confirm-Release",
                "Install-Release",
                "Save-Release",
                "Update-Release",
                "Resume-Polling",
            ] {
                assert!(script.contains(&format!("function {name}")), "{name}");
            }
            assert!(!script.contains("New-Service") && !script.contains("param(\n"));
            assert!(script.len() < 30_000, "Windows limits the command line");
        }
    }
    #[test]
    fn explicit_removal() {
        let policy = Policy::parse(br#"{"sid":"S-1-5-21-1-2-3-1001","packages":["choco:app"],"removals":["choco:vlc","winget:Vendor.App"]}"#).unwrap();
        assert!(policy.authorize(b"remove choco:app 1\n").is_none());
        assert!(policy.authorize(b"choco:vlc\n").is_none());
        let cmd = policy
            .authorize(b"remove choco:vlc 1.0\n")
            .unwrap()
            .command();
        assert_eq!(
            cmd.get_args().collect::<Vec<_>>(),
            ["uninstall", "vlc", "--version=1.0", "--yes"]
        );
        let cmd = policy
            .authorize(b"remove winget:Vendor.App 1.2.3\n")
            .unwrap()
            .command();
        let script = cmd.get_args().last().unwrap().to_str().unwrap();
        for check in [
            "Get-WinGetPackage -Id $env:PACKMESH_ID -MatchOption Equals -Source winget",
            "Count -ne 1",
            "InstalledVersion -cne $env:PACKMESH_VERSION",
            "GetMetadata('InstalledScope') -cne 'System'",
            "Uninstall-WinGetPackage -PSCatalogPackage $pkg -Mode Silent",
        ] {
            assert!(script.contains(check), "{check}");
        }
        assert!(!script.contains("Vendor.App") && !script.contains("1.2.3"));
        for (k, v) in [("PACKMESH_ID", "Vendor.App"), ("PACKMESH_VERSION", "1.2.3")] {
            assert!(cmd
                .get_envs()
                .any(|(key, value)| key == k && value.unwrap() == v));
        }
    }
    #[test]
    fn removal_protocol() {
        let max = format!("winget:A.{}", "x".repeat(253));
        let parse = |key: &str| {
            Policy::parse(&serde_json::to_vec(&serde_json::json!({"sid":"S-1-5-21-1-2-3-1001","packages":[],"removals":[key]})).unwrap())
        };
        for bad in [
            "choco:ALL",
            "choco:Unknown",
            "choco:Winget",
            "winget:pAcKmEsH.Agent",
            "choco:PackMeshInstaller",
            "winget:Microsoft.DesktopAppINSTALLER",
            "choco:CHOCOLATEY-core.extension",
            "winget:Chocolatey.Cli",
            "choco:--help",
            "choco:a b",
            "winget:A..B",
            "winget:Vendor.App 1",
            "cmd:app",
        ] {
            assert!(parse(bad).is_none(), "{bad}");
        }
        let policy = parse(&max).unwrap();
        let version = "1".repeat(256);
        let line = format!("remove {max} {version}\n");
        assert_eq!(
            reply(
                &mut line.as_bytes(),
                &policy,
                || false,
                |req| req.removal_version == Some(version.as_str())
            ),
            b"OK\n"
        );
        for invalid in [
            "",
            "uNkNoWn",
            "ALL",
            "-v",
            ".1",
            "_1",
            "+1",
            "1;exit",
            "1/2",
            "1\r",
            "1 2",
            "1\n2",
            "1é",
            &format!("{version}a"),
        ] {
            assert!(
                policy
                    .authorize(format!("remove {max} {invalid}\n").as_bytes())
                    .is_none(),
                "{invalid}"
            );
        }
        let policy = parse("choco:vlc").unwrap();
        assert!(policy
            .authorize(b"remove choco:vlc A1.0_rc-2+build\n")
            .is_some());
        for bad in [
            "remove choco:vlc 1",
            "remove choco:vlc\n",
            "remove choco:VLC 1\n",
            "Remove choco:vlc 1\n",
            "remove  choco:vlc 1\n",
            "remove choco:vlc  1\n",
            "remove choco:vlc 1\nchoco:vlc\n",
        ] {
            assert_eq!(
                reply(&mut bad.as_bytes(), &policy, || false, |_| panic!()),
                b"ERROR\n"
            );
        }
        assert!(policy.authorize(b"remove choco:vlc \xff\n").is_none());
    }
    #[test]
    fn panel_consent_covers_only_winget_installs() {
        let policy = |consent: &str| {
            Policy::parse(
                format!(r#"{{"sid":"S-1-5-21-1-2-3-1001","packages":["choco:app"]{consent}}}"#)
                    .as_bytes(),
            )
            .unwrap()
        };
        for off in ["", r#","panel_winget":false"#] {
            assert!(policy(off).authorize(b"winget:Git.Git\n").is_none());
        }
        let on = policy(r#","panel_winget":true"#);
        assert_eq!(
            on.authorize(b"winget:Git.Git\n").unwrap().package,
            Package::Winget("Git.Git")
        );
        assert!(on.authorize(b"choco:app\n").is_some());
        for bad in [
            "choco:other\n",
            "remove winget:Git.Git 1.0\n",
            "winget:Git\n",
            "winget:Git.Git;exit\n",
            "winget:--help.x\n",
            "winget:Git.Git --override\n",
            "msstore:Git.Git\n",
        ] {
            assert!(on.authorize(bad.as_bytes()).is_none(), "{bad}");
        }
        // Changing the consent keeps every other permission.
        let saved = Policy::parse(&serde_json::to_vec(&on).unwrap()).unwrap();
        assert!(saved.panel_winget && saved.packages == ["choco:app"] && saved.removals.is_empty());
    }
    #[test]
    fn exact_authorization() {
        let policy = Policy::parse(
            br#"{"sid":"S-1-5-21-1-2-3-1001","packages":["winget:Vendor.App","choco:app"]}"#,
        )
        .unwrap();
        assert_eq!(
            policy.authorize(b"winget:Vendor.App\n"),
            Some(Request {
                package: Package::Winget("Vendor.App"),
                removal_version: None
            })
        );
        assert_eq!(
            policy.authorize(b"choco:app\n"),
            Some(Request {
                package: Package::Choco("app"),
                removal_version: None
            })
        );
        for bad in [
            "remove winget:Vendor.App 1.0\n",
            "remove choco:app 1\n",
            "winget:Vendor.app\n",
            "choco:app",
            "choco:app\r\n",
            "choco:app\nchoco:app\n",
            "choco:other\n",
        ] {
            assert_eq!(policy.authorize(bad.as_bytes()), None);
        }
        assert_eq!(policy.authorize(b"choco:\xff\n"), None);
    }
}
