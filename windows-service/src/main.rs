#![cfg_attr(not(windows), allow(dead_code))]

use std::process::{Command, Stdio};

// FILE_GENERIC_READ | FILE_WRITE_DATA; GENERIC_WRITE would include CREATE_PIPE_INSTANCE.
fn acl(sid: &str) -> String {
    format!("D:P(A;;GA;;;SY)(A;;0x12008b;;;{sid})")
}

const INSTALL: &str = r"$ErrorActionPreference = 'Stop'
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
$r = Microsoft.WinGet.Client\Install-WinGetPackage -Id $env:PACKMESH_ID -MatchOption Equals -Source winget -Scope Machine -Mode Silent -AcceptPackageAgreements -AcceptSourceAgreements -Confirm:$false
if ($r.Status -ne 'Ok' -or $r.Id -cne $env:PACKMESH_ID) { exit 1 }
exit 0";

impl Package<'_> {
    fn command(&self) -> Command {
        let mut cmd = match self {
            Self::Winget(_) => {
                Command::new(r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe")
            }
            Self::Choco(_) => Command::new(r"C:\ProgramData\chocolatey\bin\choco.exe"),
        };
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
        match self {
            Self::Winget(id) => {
                cmd.env("PACKMESH_ID", id).args([
                    "-NoLogo",
                    "-NoProfile",
                    "-NonInteractive",
                    "-Command",
                    INSTALL,
                ]);
            }
            Self::Choco(id) => {
                cmd.env("ChocolateyInstall", r"C:\ProgramData\chocolatey")
                    .args([
                        "install",
                        id,
                        "--yes",
                        "--no-progress",
                        "--require-checksums",
                        "--source=https://community.chocolatey.org/api/v2/",
                    ]);
            }
        }
        cmd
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
    packages: Vec<String>,
}
#[derive(Debug, PartialEq)]
enum Package<'a> {
    Winget(&'a str),
    Choco(&'a str),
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
        for package in &policy.packages {
            let (source, id) = package.split_once(':')?;
            if id.len() > 255
                || !id.split('.').all(|part| {
                    part.as_bytes()
                        .first()
                        .is_some_and(u8::is_ascii_alphanumeric)
                        && part
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
                })
            {
                return None;
            }
            match source {
                "winget" if id.contains('.') => (),
                "choco" if id.len() <= 100 && !id.eq_ignore_ascii_case("all") => (),
                _ => return None,
            }
        }
        Some(policy)
    }
    fn authorize<'a>(&self, line: &'a [u8]) -> Option<Package<'a>> {
        if line.len() > 264 {
            return None;
        }
        let request = std::str::from_utf8(line).ok()?.strip_suffix('\n')?;
        if !self.packages.iter().any(|s| s == request) {
            return None;
        }
        let (source, id) = request.split_once(':')?;
        match source {
            "winget" => Some(Package::Winget(id)),
            "choco" => Some(Package::Choco(id)),
            _ => None,
        }
    }
}
#[cfg(windows)]
mod service;
#[cfg(windows)]
fn main() -> windows_service::Result<()> {
    service::dispatch()
}

fn reply(
    reader: &mut impl std::io::Read,
    policy: &Policy,
    expired: impl Fn() -> bool,
    install: impl FnOnce(Package<'_>) -> bool,
) -> &'static [u8] {
    let mut buf = [0; 264];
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
            if !expired() && policy.authorize(&buf[..used]).is_some_and(install) {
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
        let winget = Package::Winget("Vendor.App").command();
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
        let choco = Package::Choco("git.install").command();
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
    fn exact_authorization() {
        let policy = Policy::parse(
            br#"{"sid":"S-1-5-21-1-2-3-1001","packages":["winget:Vendor.App","choco:app"]}"#,
        )
        .unwrap();
        assert_eq!(
            policy.authorize(b"winget:Vendor.App\n"),
            Some(Package::Winget("Vendor.App"))
        );
        assert_eq!(
            policy.authorize(b"choco:app\n"),
            Some(Package::Choco("app"))
        );
        for bad in [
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
