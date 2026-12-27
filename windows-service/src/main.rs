#![cfg_attr(not(windows), allow(dead_code))]

use std::{
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

// FILE_GENERIC_READ | FILE_WRITE_DATA; GENERIC_WRITE would include CREATE_PIPE_INSTANCE.
fn acl(sid: &str) -> String {
    format!("D:P(A;;GA;;;SY)(A;;0x12008b;;;{sid})")
}

const MAX_REQUEST: usize = 540;
/// The whole response must fit into the pipe buffer: the service never waits for a client.
const MAX_REPLY: usize = 16384;
const MAX_OUTPUT: usize = 8192;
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
/// Installed on demand, when a profile first needs a Chocolatey package. The setup from the
/// package accepts a directory prepared in advance; the MSI and install.ps1 refuse one.
const CHOCO_SETUP: &str = r"$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Set-ExecutionPolicy Bypass -Scope Process -Force
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
# An administrator's installation elsewhere must stay the only one.
$custom = [Environment]::GetEnvironmentVariable('ChocolateyInstall', 'Machine')
if ($custom -and $custom.TrimEnd('\') -ne 'C:\ProgramData\chocolatey') { exit 3 }
$stage = 'C:\Program Files\PackMesh\chocolatey'
if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
$null = New-Item -ItemType Directory -Path $stage
try {
    $file = $stage + '\chocolatey.zip'
    Invoke-WebRequest -UseBasicParsing -Uri 'https://github.com/chocolatey/choco/releases/download/2.8.0/chocolatey.2.8.0.nupkg' -OutFile $file
    if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne 'ee434a25ee80583a667647f117bd9d18dfce4aefbb3b17bf05f5a54a63641a93') { exit 2 }
    Expand-Archive -LiteralPath $file -DestinationPath $stage
    $ErrorActionPreference = 'Continue'
    & ($stage + '\tools\chocolateyInstall.ps1')
    $lib = New-Item -ItemType Directory -Force -Path 'C:\ProgramData\chocolatey\lib\chocolatey'
    Copy-Item -LiteralPath $file -Destination ($lib.FullName + '\chocolatey.nupkg')
} finally {
    Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
}
if (!(Test-Path -LiteralPath 'C:\ProgramData\chocolatey\bin\choco.exe')) { exit 4 }
exit 0";
const CHOCO: &str = r"C:\ProgramData\chocolatey\bin\choco.exe";
// Windows lets only the system change this directory. The suffix is Microsoft's publisher ID.
const APPS: &str = r"C:\Program Files\WindowsApps";
const PUBLISHER: &str = "_x64__8wekyb3d8bbwe";

/// The newest installed version of a Microsoft app package.
fn newest(names: impl Iterator<Item = String>, package: &str) -> Option<String> {
    names
        .filter_map(|name| {
            let version = name
                .strip_prefix(package)?
                .strip_prefix('_')?
                .strip_suffix(PUBLISHER)?
                .split('.')
                .map(|part| part.parse().ok())
                .collect::<Option<Vec<u32>>>()?;
            Some((version, name))
        })
        .max()
        .map(|(_, name)| name)
}

fn app(package: &str) -> Option<PathBuf> {
    let names = std::fs::read_dir(APPS)
        .ok()?
        .filter_map(|entry| entry.ok()?.file_name().into_string().ok());
    Some(Path::new(APPS).join(newest(names, package)?))
}

/// The user's `winget` alias does not exist for LocalSystem, so run the program itself.
fn winget() -> Command {
    let dir = app("Microsoft.DesktopAppInstaller").unwrap_or_else(|| APPS.into());
    let mut cmd = isolated(dir.join("winget.exe"));
    // Outside its app package WinGet does not find the libraries it depends on.
    let mut path = std::ffi::OsString::from(PATH);
    for library in [
        "Microsoft.VCLibs.140.00.UWPDesktop",
        "Microsoft.VCLibs.140.00",
    ] {
        if let Some(dir) = app(library) {
            path.push(";");
            path.push(dir);
        }
    }
    cmd.env("Path", path);
    cmd
}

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
const TEMP: &str = r"C:\Program Files\PackMesh\temp";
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
    upgrade: bool,
}

const PATH: &str = r"C:\Windows\System32;C:\Windows;C:\Windows\System32\Wbem;C:\Windows\System32\WindowsPowerShell\v1.0";

fn isolated(program: impl AsRef<std::ffi::OsStr>) -> Command {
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
        "PROCESSOR_ARCHITECTURE",
        "NUMBER_OF_PROCESSORS",
        "OS",
        "PUBLIC",
    ] {
        if let Some(value) = std::env::var_os(name) {
            cmd.env(name, value);
        }
    }
    cmd.env("Path", PATH);
    cmd.env("TEMP", TEMP).env("TMP", TEMP);
    cmd.env("ComSpec", r"C:\Windows\System32\cmd.exe");
    cmd.env("PSModulePath",r"C:\Windows\System32\WindowsPowerShell\v1.0\Modules;C:\Program Files\WindowsPowerShell\Modules");
    cmd
}

impl Request<'_> {
    fn command(&self) -> Command {
        match self.package {
            Package::Winget(id) => {
                if let Some(version) = self.removal_version {
                    let mut cmd = powershell(&format!("{IMPORT}{REMOVE}"));
                    cmd.env("PACKMESH_ID", id).env("PACKMESH_VERSION", version);
                    return cmd;
                }
                let mut cmd = winget();
                if self.upgrade {
                    // Keeps the installed scope. LocalSystem sees only system-wide programs.
                    cmd.arg("upgrade");
                } else {
                    cmd.args(["install", "--scope", "machine"]);
                }
                cmd.args(["--id", id, "--exact", "--source", "winget"])
                    .args(["--silent", "--disable-interactivity"])
                    .args(["--accept-package-agreements", "--accept-source-agreements"]);
                cmd
            }
            Package::Choco(id) => {
                let mut cmd = isolated(CHOCO);
                cmd.env("ChocolateyInstall", r"C:\ProgramData\chocolatey");
                if let Some(version) = self.removal_version {
                    cmd.args(["uninstall", id])
                        .arg(format!("--version={version}"))
                        .arg("--yes");
                } else {
                    cmd.args([
                        if self.upgrade { "upgrade" } else { "install" },
                        id,
                        "--yes",
                        "--no-progress",
                        "--require-checksums",
                        "--source=https://community.chocolatey.org/api/v2/",
                    ]);
                    if self.upgrade {
                        cmd.arg("--fail-on-not-installed");
                    }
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

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Policy {
    sid: String,
    #[serde(default)]
    removals: Vec<String>,
    /// Ignored since 0.17.0: installs need no local permission. Older files still contain these.
    #[serde(default, rename = "packages")]
    _packages: serde::de::IgnoredAny,
    #[serde(default, rename = "panel_winget")]
    _panel_winget: serde::de::IgnoredAny,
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
        if !policy.removals.iter().all(|package| valid_package(package)) {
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
                upgrade: false,
            });
        }
        let upgrade = request.strip_prefix("upgrade ");
        let (key, removal_version, allowed) = if let Some(key) = upgrade {
            // Installed IDs such as Microsoft.VCRedist.2015+.x64 contain a plus sign.
            let plus = key.starts_with("winget:") && valid_package(&key.replace('+', "_"));
            (key, None, plus || valid_package(key))
        } else if let Some(args) = request.strip_prefix("remove ") {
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
            (key, Some(version), self.removals.iter().any(|s| s == key))
        } else {
            (request, None, valid_package(request))
        };
        if !allowed {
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
            upgrade: upgrade.is_some(),
        })
    }
}
#[cfg(windows)]
mod service;
#[cfg(windows)]
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    if !args.is_empty() {
        return Err("packmesh-installer runs as a Windows service and takes no arguments".into());
    }
    Ok(service::dispatch()?)
}

fn reply(
    reader: &mut impl std::io::Read,
    policy: &Policy,
    expired: impl Fn() -> bool,
    execute: impl FnOnce(Request<'_>) -> Result<(), String>,
) -> Vec<u8> {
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
            if expired() {
                break;
            }
            return match policy.authorize(&buf[..used]).map(execute) {
                Some(Ok(())) => b"OK\n".into(),
                Some(Err(reason)) => refusal(&reason),
                None => refusal("not a valid request, or not allowed on this computer"),
            };
        }
    }
    refusal("incomplete request")
}

/// Older agents stop at the first line. The zero byte marks the end for newer ones.
fn refusal(reason: &str) -> Vec<u8> {
    let mut reply = format!("ERROR\n{}", reason.replace('\0', ""));
    let mut end = reply.len().min(MAX_REPLY - 1);
    while !reply.is_char_boundary(end) {
        end -= 1;
    }
    reply.truncate(end);
    reply.push('\0');
    reply.into()
}

/// The end of a program's output, without blank lines and overwritten progress.
fn tail(output: &[u8]) -> String {
    let text = String::from_utf8_lossy(output);
    let lines: Vec<_> = text
        .split('\n')
        .filter_map(|line| line.trim_end().rsplit('\r').next())
        .filter(|line| !line.trim().is_empty())
        .collect();
    let text = lines.join("\n");
    let mut start = text.len().saturating_sub(MAX_OUTPUT);
    while !text.is_char_boundary(start) {
        start += 1;
    }
    if start == 0 {
        return text;
    }
    // Half a line could hide the start of a URL whose password the server must remove.
    text[start..]
        .split_once('\n')
        .map_or(String::new(), |(_, rest)| rest.into())
}

/// Installers report a needed or started restart with codes of their own.
fn succeeded(code: i32) -> bool {
    matches!(code as u32, 0 | 1641 | 3010 | 0x8A15_0109 | 0x8A15_010B)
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
            upgrade: false,
        }
        .command();
        assert!(winget.get_program().to_str().unwrap().starts_with(APPS));
        assert_eq!(
            winget.get_args().collect::<Vec<_>>(),
            [
                "install",
                "--scope",
                "machine",
                "--id",
                "Vendor.App",
                "--exact",
                "--source",
                "winget",
                "--silent",
                "--disable-interactivity",
                "--accept-package-agreements",
                "--accept-source-agreements"
            ]
        );
        let names = [
            "Microsoft.DesktopAppInstaller_1.9.25200.0_x64__8wekyb3d8bbwe",
            "Microsoft.DesktopAppInstaller_1.30.320.0_x64__8wekyb3d8bbwe",
            "Microsoft.DesktopAppInstaller_2.0.0.0_neutral_~_8wekyb3d8bbwe",
            "Microsoft.DesktopAppInstaller_9.0.0.0_x64__evil",
            "Microsoft.DesktopAppInstallerX_9.0.0.0_x64__8wekyb3d8bbwe",
        ];
        assert_eq!(
            newest(
                names.iter().map(ToString::to_string),
                "Microsoft.DesktopAppInstaller"
            )
            .as_deref(),
            Some(names[1])
        );
        let choco = Request {
            package: Package::Choco("git.install"),
            removal_version: None,
            upgrade: false,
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
                &serde_json::to_vec(&serde_json::json!({"sid":sid,"removals":[s]})).unwrap(),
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
        let policy = parse(valid, "choco:a").unwrap();
        assert!(policy.authorize(format!("{max}\n").as_bytes()).is_some());
        assert!(policy.authorize(format!("{max}x\n").as_bytes()).is_none());
    }

    #[test]
    fn exchange_contract() {
        let policy =
            Policy::parse(br#"{"sid":"S-1-5-21-1-2-3-1001","packages":["choco:app"]}"#).unwrap();
        let run = |mut data: &[u8], ok: bool| {
            reply(
                &mut data,
                &policy,
                || false,
                |_| ok.then_some(()).ok_or("exit code 1\nżółw".into()),
            )
        };
        assert_eq!(run(b"choco:app\n", true), b"OK\n");
        for bad in [b"choco:app".as_slice(), b"choco:all\n", &[b'x'; 265]] {
            let reply = run(bad, true);
            assert!(reply.starts_with(b"ERROR\n") && reply.ends_with(b"\0"));
        }
        assert_eq!(
            run(b"choco:app\n", false),
            "ERROR\nexit code 1\nżółw\0".as_bytes()
        );
        let long = refusal(&"ż".repeat(MAX_REPLY));
        assert!(long.len() <= MAX_REPLY && std::str::from_utf8(&long).is_ok());
        let mut chunks = std::io::Read::chain(b"choco:".as_slice(), b"app\n".as_slice());
        assert_eq!(reply(&mut chunks, &policy, || false, |_| Ok(())), b"OK\n");
        assert!(reply(
            &mut b"choco:app\n".as_slice(),
            &policy,
            || true,
            |_| panic!()
        )
        .starts_with(b"ERROR\n"));
    }
    #[test]
    fn upgrades_accept_installed_ids_only() {
        let policy = Policy::parse(br#"{"sid":"S-1-5-21-1-2-3-1001"}"#).unwrap();
        let args = |line: &str| -> Vec<String> {
            let request = policy.authorize(line.as_bytes()).unwrap();
            assert!(request.upgrade && request.removal_version.is_none());
            let cmd = request.command();
            cmd.get_args().map(|a| a.to_str().unwrap().into()).collect()
        };
        let winget = args("upgrade winget:Microsoft.VCRedist.2015+.x64\n");
        assert_eq!(
            winget[..3],
            ["upgrade", "--id", "Microsoft.VCRedist.2015+.x64"]
        );
        let choco = args("upgrade choco:git\n");
        assert_eq!(choco[..2], ["upgrade", "git"]);
        assert_eq!(choco.last().unwrap(), "--fail-on-not-installed");
        for bad in [
            "upgrade choco:all\n",
            "upgrade choco:--help\n",
            "upgrade winget:App\n",
            "upgrade winget:+A.B\n",
            "upgrade choco:a+\n",
            "upgrade winget:A.B --force\n",
            "upgrade  winget:A.B\n",
            "upgrade A.B\n",
            "winget:A.B+\n",
        ] {
            assert!(policy.authorize(bad.as_bytes()).is_none(), "{bad}");
        }
    }
    #[test]
    fn a_required_restart_is_a_success() {
        for code in [0, 3010, 1641, 0x8A150109_u32 as i32, 0x8A15010B_u32 as i32] {
            assert!(succeeded(code));
        }
        for code in [1, -1, 0x8A15010A_u32 as i32, 0x8A15002B_u32 as i32] {
            assert!(!succeeded(code));
        }
    }
    #[test]
    fn output_keeps_the_end_without_progress() {
        assert_eq!(
            tail(b" 1%\r 99%\r100%\r\n\r\n  \nfailed\r\n"),
            "100%\nfailed"
        );
        let long = tail(format!("{}cut\nżend\n", "ż".repeat(MAX_OUTPUT)).as_bytes());
        assert_eq!(long, "żend", "a cut line is left out");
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
                |req| {
                    assert_eq!(req.removal_version, Some(version.as_str()));
                    Ok(())
                }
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
            let reply = reply(&mut bad.as_bytes(), &policy, || false, |_| panic!());
            assert!(reply.starts_with(b"ERROR\n"), "{bad}");
        }
        assert!(policy.authorize(b"remove choco:vlc \xff\n").is_none());
    }
    #[test]
    fn installs_need_a_valid_id_but_no_local_permission() {
        // Files written by earlier versions stay valid, whatever they allowed.
        for old in [
            "",
            r#","packages":[]"#,
            r#","packages":["choco:app"],"panel_winget":false"#,
        ] {
            let policy =
                Policy::parse(format!(r#"{{"sid":"S-1-5-21-1-2-3-1001"{old}}}"#).as_bytes())
                    .unwrap();
            for good in ["winget:Git.Git\n", "choco:vlc\n"] {
                assert!(policy.authorize(good.as_bytes()).is_some(), "{good}");
            }
            for bad in [
                "remove winget:Git.Git 1.0\n",
                "winget:Git\n",
                "winget:Git.Git;exit\n",
                "winget:--help.x\n",
                "winget:Git.Git --override\n",
                "choco:all\n",
                "choco:--source\n",
                "msstore:Git.Git\n",
            ] {
                assert!(policy.authorize(bad.as_bytes()).is_none(), "{bad}");
            }
        }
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
                removal_version: None,
                upgrade: false,
            })
        );
        assert_eq!(
            policy.authorize(b"choco:app\n"),
            Some(Request {
                package: Package::Choco("app"),
                removal_version: None,
                upgrade: false,
            })
        );
        for bad in [
            "remove winget:Vendor.App 1.0\n",
            "remove choco:app 1\n",
            "choco:app",
            "choco:app\r\n",
            "choco:app\nchoco:app\n",
        ] {
            assert_eq!(policy.authorize(bad.as_bytes()), None);
        }
        assert_eq!(policy.authorize(b"choco:\xff\n"), None);
    }
}
