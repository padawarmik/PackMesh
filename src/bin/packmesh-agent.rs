#[path = "agent/files.rs"]
mod files;
#[path = "agent/inventory.rs"]
mod inventory;
#[path = "agent/system.rs"]
mod system;
use packmesh::{Mode, Packages, check_packages, valid_device};
use reqwest::{Client, StatusCode, Url};
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{
    env, fs,
    io::{self, IsTerminal},
    net::{IpAddr, SocketAddr},
    process::Command,
    time::Duration,
};
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

fn origin(input: &str) -> Result<String> {
    let url = Url::parse(input).map_err(|_| "invalid server URL")?;
    let host = url.host_str().unwrap_or_default().trim_matches(['[', ']']);
    let local = host == "localhost" || host.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback());
    if !(url.scheme() == "https" || url.scheme() == "http" && local)
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("expected HTTPS origin (HTTP only on loopback)".into());
    }
    Ok(url.origin().ascii_serialization())
}

fn code() -> Result<String> {
    let terminal = io::stdin().is_terminal();
    let echo = |mode| -> Result<()> {
        if !Command::new("/usr/bin/stty").arg(mode).status()?.success() {
            return Err("cannot set terminal echo".into());
        }
        Ok(())
    };
    if terminal {
        echo("-echo")?;
        eprint!("Pairing code: ");
    }
    let mut input = String::new();
    let read = io::stdin().read_line(&mut input);
    if terminal {
        echo("echo")?;
        eprintln!();
    }
    read?;
    if input.trim().is_empty() {
        return Err("empty pairing code".into());
    }
    Ok(input.trim().to_owned())
}

async fn response<T: serde::de::DeserializeOwned>(mut r: reqwest::Response) -> Result<T> {
    if r.status() != StatusCode::OK {
        return Err(format!("unexpected status: {}", r.status()).into());
    }
    let mut data = Vec::new();
    while let Some(chunk) = r.chunk().await? {
        if data.len() + chunk.len() > 4 * 1024 * 1024 {
            return Err("response too large".into());
        }
        data.extend_from_slice(&chunk);
    }
    Ok(serde_json::from_slice(&data).map_err(|_| "invalid server response")?)
}

#[derive(Deserialize)]
struct Credential {
    token: String,
}

async fn remote(client: &Client, args: &[String]) -> Result<()> {
    let [action, url, device, flags @ ..] = args else {
        return Err(USAGE.into());
    };
    if !valid_device(device) || !(flags.is_empty() || action == "sync" && flags == ["--apply"]) {
        return Err(USAGE.into());
    }
    let base = origin(url)?;
    let key = format!("{:x}.token", Sha256::digest(format!("{base}/{device}")));
    if action == "pair" {
        let dir = files::Dir::config(true)?;
        let pair: Credential = response(
            client
                .post(format!("{base}/v1/pair"))
                .json(&json!({"device":device,"code":code()?}))
                .send()
                .await?,
        )
        .await?;
        if pair.token.is_empty() || !pair.token.bytes().all(|b| b.is_ascii_graphic()) {
            return Err("invalid token".into());
        }
        return dir.replace(&key, pair.token.as_bytes());
    }
    let dir = files::Dir::config(false).map_err(|_| "not paired or unsafe config directory")?;
    let token = dir.token(&key)?;
    let apply = !flags.is_empty();
    if apply {
        use std::os::unix::fs::MetadataExt;
        if fs::metadata("/proc/self")?.uid() == 0 {
            return Err("refusing --apply as root".into());
        }
        if !io::stdin().is_terminal() || !io::stderr().is_terminal() {
            return Err("apply requires an interactive terminal".into());
        }
    }
    let endpoint = format!("{base}/v1/devices/{device}");
    let plan: Plan = response(
        client
            .get(format!("{endpoint}/plan"))
            .bearer_auth(&token)
            .send()
            .await?,
    )
    .await?;
    check_packages(&plan.packages)?;
    for (id, text) in &plan.files {
        if !valid_device(id) || text.len() > 65536 || text.contains('\0') {
            return Err("invalid file in plan".into());
        }
    }
    if apply && plan.mode == Mode::ReadOnly {
        return Err("device is read-only".into());
    }
    let mut scan = scan_packages(&plan.packages, None)?;
    let automatic = !apply && plan.mode == Mode::Auto;
    let result = if automatic {
        auto_install(&scan.missing)
    } else {
        Ok(())
    };
    if apply {
        for package in &scan.missing {
            let mut cmd = install(package);
            if approve(&format!("Install {package} using {cmd:?}?"))? && !cmd.status()?.success() {
                return Err(format!("install failed: {package}").into());
            }
        }
    }
    dir.sync_files(&plan.files, apply)?;
    if apply || automatic {
        scan = scan_packages(&plan.packages, None)?;
    }
    println!("{}", serde_json::to_string(&scan.missing)?);
    let mut report = json!({"revision":plan.revision,"missing":scan.missing});
    if result.is_ok() {
        report["mode"] = json!(plan.mode);
    }
    if env::var("PACKMESH_REPORT_SYSTEM").as_deref() != Ok("0") {
        // Flatpak-only and empty plans don't require Pacman for comparison.
        let count = scan.pacman_count.or_else(|| pacman().ok().map(|p| p.len()));
        report["system"] = system::summary(count);
    }
    report["inventory"] = inventory::collect()?;
    const MAX_REPORT_BYTES: usize = 8 * 1024 * 1024;
    let body = serde_json::to_vec(&report)?;
    if body.len() > MAX_REPORT_BYTES {
        return Err("inventory report too large (maximum 8 MiB)".into());
    }
    let status = client
        .post(format!("{endpoint}/report"))
        .bearer_auth(&token)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .body(body)
        .send()
        .await?
        .status();
    if status != StatusCode::NO_CONTENT {
        return Err(format!("report failed: {status}").into());
    }
    result
}

fn auto_install(missing: &Packages) -> Result<()> {
    if !missing.iter().any(|name| !name.contains(':')) {
        return Ok(());
    }
    // Resolve exact names, not package groups, providers or third-party repos.
    let mut targets = Vec::new();
    for line in inventory("pacman", &["-Sl", "core", "extra"])? {
        let mut fields = line.split_whitespace();
        if let (Some(repo @ ("core" | "extra")), Some(name)) = (fields.next(), fields.next())
            && !name.contains(':')
            && missing.contains(name)
        {
            targets.push(format!("{repo}/{name}"));
        }
    }
    if !targets.is_empty()
        && !Command::new("sudo")
            .args([
                "-n",
                "/usr/bin/pacman",
                "-S",
                "--config",
                "/usr/share/packmesh/pacman.conf",
                "--needed",
                "--noconfirm",
                "--",
            ])
            .args(targets)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .status()?
            .success()
    {
        return Err(
            "automatic Pacman transaction failed; check sudo permissions and repository state"
                .into(),
        );
    }
    Ok(())
}

#[derive(Deserialize)]
struct Plan {
    #[serde(default)]
    mode: Mode,
    revision: i64,
    packages: Packages,
    files: std::collections::BTreeMap<String, String>,
}

fn inventory(program: &str, args: &[&str]) -> Result<Packages> {
    let output = Command::new(program)
        .args(args)
        .output()
        .map_err(|e| format!("cannot run {program}: {e}"))?;
    if !output.status.success() {
        return Err(format!("{program} inventory failed: {}", output.status).into());
    }
    Ok(String::from_utf8(output.stdout)?
        .lines()
        .map(str::to_owned)
        .collect())
}

fn pacman() -> Result<Packages> {
    inventory("pacman", &["-Qq"])
}

struct Scan {
    missing: Packages,
    pacman_count: Option<usize>,
}

fn scan_packages(desired: &Packages, file: Option<&String>) -> Result<Scan> {
    let mut pacman_count = None;
    let mut installed = Packages::new();
    if let Some(path) = file {
        installed.extend(fs::read_to_string(path)?.lines().map(str::to_owned));
        check_packages(&installed).map_err(|_| "invalid inventory fixture")?;
    } else {
        if desired.iter().any(|p| !p.starts_with("flatpak:")) {
            installed = pacman()?;
            pacman_count = Some(installed.len());
        }
        if desired.iter().any(|p| p.starts_with("flatpak:")) {
            installed.extend(
                inventory(
                    "flatpak",
                    &["list", "--user", "--app", "--columns=application"],
                )?
                .into_iter()
                .map(|app| format!("flatpak:{app}")),
            );
        }
    }
    let missing = desired
        .difference(&installed)
        .filter(|p| {
            !p.strip_prefix("aur:")
                .is_some_and(|n| installed.contains(n))
        })
        .cloned()
        .collect();
    Ok(Scan {
        missing,
        pacman_count,
    })
}

const USAGE: &str = "usage: packmesh-agent IP:PORT DEVICE [INVENTORY] | pair URL DEVICE | sync URL DEVICE [--apply]";
#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<()> {
    let args: Vec<_> = env::args().skip(1).collect();
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(10))
        .build()?;
    if args
        .first()
        .is_some_and(|s| matches!(s.as_str(), "pair" | "sync"))
    {
        return remote(&client, &args).await;
    }
    if !(2..=3).contains(&args.len()) {
        return Err(USAGE.into());
    }
    let address: SocketAddr = args[0].parse()?;
    let device = &args[1];
    if !address.ip().is_loopback() || !valid_device(device) {
        return Err("expected a loopback address and a valid device name".into());
    }
    let desired: Packages = response(
        client
            .get(format!("http://{address}/v1/devices/{device}/packages"))
            .send()
            .await?,
    )
    .await?;
    check_packages(&desired)?;
    println!(
        "{}",
        serde_json::to_string(&scan_packages(&desired, args.get(2))?.missing)?
    );
    Ok(())
}

fn approve(prompt: &str) -> Result<bool> {
    eprint!("{prompt} Type yes to approve [no]: ");
    let mut answer = String::new();
    io::stdin().read_line(&mut answer)?;
    Ok(answer.trim() == "yes")
}

fn install(package: &str) -> Command {
    let (bin, args): (&str, &[&str]) = if let Some(name) = package.strip_prefix("aur:") {
        ("paru", &["-S", "--aur", "--needed", "--", name])
    } else if let Some(app) = package.strip_prefix("flatpak:") {
        ("flatpak", &["install", "--user", "--app", "flathub", app])
    } else {
        ("sudo", &["pacman", "-S", "--needed", "--", package])
    };
    let mut cmd = Command::new(bin);
    cmd.args(args);
    cmd
}
