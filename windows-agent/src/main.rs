// Non-Windows builds expose only help and version; tests exercise the portable core.
#![cfg_attr(not(any(windows, test)), allow(dead_code))]

mod removal;
mod security;
#[cfg(test)]
mod tests;
#[cfg_attr(not(windows), allow(dead_code))]
mod upgrades;
use anyhow::{Context, Result, bail, ensure};
use removal::Removal;

#[derive(Clone, Copy)]
struct Target<'a> {
    source: &'a str,
    id: &'a str,
    removal_version: Option<&'a str>,
}
impl Target<'_> {
    fn line(self) -> String {
        match self.removal_version {
            Some(v) => format!("remove {}:{} {v}\n", self.source, self.id),
            None => format!("{}:{}\n", self.source, self.id),
        }
    }
    fn problem(self, error: &anyhow::Error) -> String {
        let action = match self.removal_version {
            Some(_) => "Removal",
            None => "Installation",
        };
        format!("{action} of {}:{} failed: {error:#}", self.source, self.id)
    }
}

fn target(package: &str) -> Result<Target<'_>> {
    let (source, id) = package
        .split_once(':')
        .context("expected a Windows package ID")?;
    ensure!(
        id.len() <= 255
            && id.split('.').all(|part| !part.is_empty()
                && part.as_bytes()[0].is_ascii_alphanumeric()
                && part
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"-_".contains(&c))),
        "invalid package ID"
    );
    match source {
        "winget" if id.contains('.') => (),
        "choco" if !id.eq_ignore_ascii_case("all") && id.len() <= 100 => (),
        _ => bail!("unsupported Windows package target"),
    }
    Ok(Target {
        source,
        id,
        removal_version: None,
    })
}
// Each connection carries exactly one validated ID, never a command line.
async fn exchange(
    mut pipe: impl tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
    line: &str,
    timeout: std::time::Duration,
) -> Result<()> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    tokio::time::timeout(timeout, async {
        pipe.write_all(line.as_bytes()).await?;
        pipe.flush().await?;
        let mut reply = [0; 4];
        let mut used = 0;
        while used < 3 {
            let n = pipe.read(&mut reply[used..]).await?;
            ensure!(n != 0, "installer closed the pipe");
            used += n;
            if !b"OK\n".starts_with(&reply[..used]) {
                let mut text = reply[..used].to_vec();
                let mut chunk = [0; 1024];
                // The service ends the reason with a zero byte. Older ones send none and disconnect.
                while !text.contains(&0) && text.len() < 65536 {
                    match pipe.read(&mut chunk).await {
                        Ok(n @ 1..) => text.extend_from_slice(&chunk[..n]),
                        _ => break,
                    }
                }
                let text = String::from_utf8_lossy(&text);
                let reason = text.strip_prefix("ERROR\n").unwrap_or_default();
                match reason.trim_end_matches('\0') {
                    "" => bail!("installer refused the request"),
                    reason => bail!("{}", reason.to_owned()),
                }
            }
        }
        Ok(())
    })
    .await
    .context("installer timeout")?
}

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Serialize)]
struct Item {
    source: &'static str,
    name: String,
    version: String,
    dependency: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    removable: bool,
}
#[derive(Default)]
struct Inventory {
    items: BTreeMap<(&'static str, String), Item>,
    scanned: BTreeSet<&'static str>,
}

impl Inventory {
    fn add(&mut self, source: &'static str, name: &str, version: &str) -> Result<()> {
        let name = name.trim();
        let version = version.trim();
        ensure!(
            !name.is_empty()
                && name.len() <= 255
                && !name.contains(char::is_control)
                && version.len() <= 256
                && !version.contains(char::is_control),
            "invalid inventory entry"
        );
        let item = self
            .items
            .entry((source, name.to_ascii_lowercase()))
            .or_insert_with(|| Item {
                source,
                name: name.into(),
                version: String::new(),
                dependency: false,
                removable: false,
            });
        if !version.is_empty() && !item.version.split(", ").any(|v| v == version) {
            if !item.version.is_empty() {
                item.version.push_str(", ");
            }
            item.version.push_str(version);
        }
        ensure!(
            item.version.len() <= 256 && self.items.len() <= 25000,
            "inventory exceeds limits"
        );
        Ok(())
    }
    fn has(&self, t: Target) -> bool {
        // Never guess a product from a substring, vendor suffix or version.
        ["winget", "choco", "registry"].into_iter().any(|source| {
            self.items
                .contains_key(&(source, t.id.to_ascii_lowercase()))
        })
    }
    fn choco(&mut self, text: &str) -> Result<()> {
        for line in text.lines() {
            let (id, version) = line
                .split_once('|')
                .context("invalid Chocolatey inventory")?;
            ensure!(
                !version.contains('|') && !version.trim().is_empty(),
                "invalid Chocolatey version"
            );
            self.add("choco", id, version)?;
        }
        self.scanned.insert("choco");
        Ok(())
    }
    fn winget(&mut self, bytes: &[u8]) -> Result<()> {
        #[derive(Deserialize)]
        #[serde(rename_all = "PascalCase")]
        struct Export {
            sources: Vec<Source>,
        }
        #[derive(Deserialize)]
        #[serde(rename_all = "PascalCase")]
        struct Source {
            packages: Vec<Package>,
        }
        #[derive(Deserialize)]
        #[serde(rename_all = "PascalCase")]
        struct Package {
            package_identifier: String,
            #[serde(default)]
            version: String,
        }
        let data: Export =
            serde_json::from_slice(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes))?;
        for s in data.sources {
            for package in s.packages {
                self.add("winget", &package.package_identifier, &package.version)?;
            }
        }
        self.scanned.insert("winget");
        Ok(())
    }
}
const USAGE: &str =
    "packmesh-agent pair|provision|poll|sync <https://server> <device> [--apply (sync only)]";
#[derive(PartialEq, Eq, Clone, Copy)]
enum Action {
    Pair,
    Provision,
    Sync,
    Apply,
    Poll,
    /// Everything a sync needs, without changes. Called by the updater of the previous
    /// version, so keep the command and its meaning.
    Check,
}
fn action(command: &str, flags: &[String]) -> Result<Action> {
    match (command, flags) {
        ("pair", []) => Ok(Action::Pair),
        ("provision", []) => Ok(Action::Provision),
        ("sync", []) => Ok(Action::Sync),
        ("sync", [flag]) if flag == "--apply" => Ok(Action::Apply),
        ("poll", []) => Ok(Action::Poll),
        ("check", []) => Ok(Action::Check),
        _ => bail!(USAGE),
    }
}
fn validate(base: &str, device: &str) -> Result<String> {
    ensure!(
        !device.is_empty()
            && device
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"-_".contains(&c)),
        "invalid device ID"
    );
    let url = reqwest::Url::parse(base).map_err(|_| anyhow::anyhow!("invalid server origin"))?;
    ensure!(
        url.scheme() == "https"
            && url.host().is_some()
            && url.username().is_empty()
            && url.password().is_none()
            && url.path() == "/"
            && url.query().is_none()
            && url.fragment().is_none(),
        "expected HTTPS origin"
    );
    Ok(url.origin().ascii_serialization())
}
#[derive(Deserialize, Serialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
enum Mode {
    #[default]
    ReadOnly,
    Manual,
    Auto,
}
#[derive(Deserialize)]
struct Plan {
    platform: String,
    protocol: Option<u64>,
    revision: i64,
    #[serde(default)]
    mode: Mode,
    #[serde(default)]
    operations: bool,
    #[serde(default)]
    removals: bool,
    #[serde(default)]
    security_reports: Value,
    auto_update: Option<bool>,
    #[serde(default)]
    server_version: String,
    #[cfg_attr(not(windows), allow(dead_code))]
    /// Scheduled upgrades of all packages. `rollouts` means Linux ones and blocks the plan.
    #[serde(default)]
    upgrades: bool,
    #[serde(default)]
    rollouts: bool,
    #[serde(default)]
    central_rollouts: bool,
    #[serde(default)]
    flatpak_auto: bool,
    packages: BTreeSet<String>,
    #[serde(default)]
    files: BTreeMap<String, String>,
    #[serde(default)]
    local_files: BTreeSet<String>,
}
#[derive(Debug, PartialEq, Eq, Copy, Clone)]
enum Policy {
    Preview,
    Blocked,
    Confirm,
    Automatic,
}
/// The version that failed to install or did not work, and the reason if it is known. The
/// cause can be temporary, so it counts for a day only.
#[cfg_attr(not(windows), allow(dead_code))]
fn failed_update(path: &std::path::Path) -> Option<(String, String)> {
    let modified = std::fs::metadata(path).ok()?.modified().ok()?;
    // A modification time in the future counts as recent.
    if modified.elapsed().is_ok_and(|age| age.as_secs() >= 86400) {
        return None;
    }
    let text = std::fs::read_to_string(path).ok()?;
    let (version, reason) = text.split_once('\n').unwrap_or((&text, ""));
    Some((version.trim().into(), reason.trim().into()))
}
impl Plan {
    fn policy(&self, action: Action) -> Result<Policy> {
        ensure!(self.platform == "windows", "wrong platform");
        for package in &self.packages {
            target(package)?;
        }
        if self.protocol != Some(1)
            || self.rollouts
            || self.central_rollouts
            || self.flatpak_auto
            || !self.files.is_empty()
            || !self.local_files.is_empty()
        {
            ensure!(
                action != Action::Apply,
                "unsupported protocol or plan actions"
            );
            eprintln!("Unsupported protocol or plan actions; inventory only.");
            return Ok(Policy::Blocked);
        }
        match action {
            Action::Apply if self.mode == Mode::ReadOnly => bail!("device is read-only"),
            Action::Apply => Ok(Policy::Confirm),
            Action::Sync | Action::Poll if self.mode == Mode::Auto => Ok(Policy::Automatic),
            _ => Ok(Policy::Preview),
        }
    }

    /// Independent of the package mode. `failed` is the version that last failed here:
    /// do not retry it at every sync, or a broken package would loop.
    fn update_status(
        &self,
        action: Action,
        failed: Option<&str>,
        request: impl FnOnce(&str) -> Result<()>,
    ) -> Option<&'static str> {
        let offered = self.auto_update?;
        let target = stable(&self.server_version);
        if target.is_none() || !matches!(self.policy(action), Ok(p) if p != Policy::Blocked) {
            return Some("blocked");
        }
        Some(if target <= stable(VERSION) {
            "current"
        } else if failed == Some(self.server_version.as_str()) {
            "failed"
        } else if !offered || action != Action::Poll {
            "waiting"
        } else if let Err(e) = request(&self.server_version) {
            eprintln!("Agent update failed: {e:#}");
            "failed"
        } else {
            "updated"
        })
    }
}
fn stable(version: &str) -> Option<[u32; 3]> {
    let parts: Vec<u32> = version
        .split('.')
        .map(|part| part.parse().ok().filter(|n: &u32| n.to_string() == part))
        .collect::<Option<_>>()?;
    parts.try_into().ok()
}
use serde_json::{Value, json};
const VERSION: &str = env!("CARGO_PKG_VERSION");
fn report_hint(code: Option<&str>) -> &'static str {
    match code {
        Some("invalid-inventory") => ": server rejected installed package inventory",
        Some("invalid-report") => ": server rejected report fields or missing packages",
        _ => "",
    }
}
/// The server closes an operation after an hour and then rejects its report.
/// The last package and the agent update after it may take 15 minutes each.
fn may_start_package(elapsed: std::time::Duration) -> bool {
    elapsed < std::time::Duration::from_secs(25 * 60)
}
struct Outcome {
    body: Value,
    failed: bool,
}

fn reconcile(
    plan: &Plan,
    action: Action,
    operation: Option<i64>,
    removal: Option<&Removal>,
    mut scan: impl FnMut() -> Result<Inventory>,
    mut request: impl FnMut(Target, bool) -> Result<bool>,
) -> Result<Outcome> {
    let policy = plan.policy(action)?;
    let mut inventory = scan()?;
    let mut failed = false;
    let mut problems = Vec::new();
    if let Some(r) = removal {
        ensure!(
            action == Action::Poll
                && policy == Policy::Automatic
                && plan.operations
                && plan.removals
                && operation.is_some(),
            "unexpected removal"
        );
        failed = !r.execute(plan, &mut inventory, scan, |t, confirm| {
            request(t, confirm).inspect_err(|e| {
                problems.push(t.problem(e));
            })
        })?;
        if failed && problems.is_empty() {
            problems.push(format!(
                "Removal of {}:{} refused, or the package is still installed",
                r.source, r.name
            ));
        }
    } else if matches!(policy, Policy::Automatic | Policy::Confirm) {
        let mut considered = BTreeSet::new();
        for package in &plan.packages {
            let t = target(package)?;
            if inventory.has(t) || !considered.insert(t.id.to_ascii_lowercase()) {
                continue;
            }
            let attempt = request(t, policy == Policy::Confirm);
            if matches!(attempt, Ok(false)) {
                continue;
            }
            // Re-read even on failure: installers may leave partial changes.
            inventory = scan()?;
            let problem = match attempt {
                Err(e) => t.problem(&e),
                Ok(_) if inventory.has(t) => continue,
                Ok(_) => format!("{package} was installed but does not appear in the inventory"),
            };
            eprintln!("{problem}");
            problems.push(problem);
            failed = true;
        }
    }
    let mut missing = Vec::new();
    for package in &plan.packages {
        if !inventory.has(target(package)?) {
            missing.push(package);
        }
    }
    let mut body = json!({"revision":plan.revision,"agent_version":VERSION,"inventory":inventory.items.values().collect::<Vec<_>>(),"missing":missing});
    if let Some(id) = operation {
        body["operation_id"] = json!(id);
        body["apply_failed"] = json!(failed);
    }
    if !failed && action != Action::Provision && policy != Policy::Blocked {
        body["mode"] = json!(plan.mode);
    }
    if !problems.is_empty() {
        body["problems"] = json!(problems);
    }
    if std::env::var("PACKMESH_REPORT_SYSTEM").as_deref() != Ok("0") {
        body["system"] = json!({"os":"Windows","kernel":"Windows NT","kind":"unknown","packages":inventory.items.len()});
    }
    Ok(Outcome { body, failed })
}
#[derive(Deserialize, Serialize, Default)]
struct Stamp {
    revision: i64,
    server_version: String,
    update_generation: i32,
}
#[derive(Serialize, Deserialize)]
struct Credential {
    base: String,
    device: String,
    token: String,
    since: Stamp,
}
impl Credential {
    fn check(&self, base: &str, device: &str) -> Result<()> {
        ensure!(
            self.base == base && self.device == device,
            "not paired to this server and device"
        );
        ensure!(
            !self.token.is_empty() && self.token.bytes().all(|c| c.is_ascii_graphic()),
            "invalid credential"
        );
        Ok(())
    }
}
#[cfg(windows)]
mod windows;
fn main() -> Result<()> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    if args == ["--version"] {
        println!("packmesh-agent {VERSION}");
        return Ok(());
    }
    if args == ["--help"] {
        println!("{USAGE}");
        return Ok(());
    }
    #[cfg(windows)]
    if args == ["status"] {
        return windows::status();
    }
    let [cmd, url, device, flags @ ..] = args.as_slice() else {
        bail!(USAGE)
    };
    let action = action(cmd, flags)?;
    let base = validate(url, device)?;
    #[cfg(windows)]
    {
        windows::run(action, &base, device)
    }
    #[cfg(not(windows))]
    {
        let _ = (action, base);
        bail!("this agent requires Windows")
    }
}
