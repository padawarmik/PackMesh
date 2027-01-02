#[path = "agent/cli.rs"]
mod cli;
#[path = "agent/configs.rs"]
mod configs;
#[path = "agent/files.rs"]
mod files;
#[path = "agent/flatpak.rs"]
mod flatpak;
#[path = "agent/health.rs"]
mod health;
#[path = "agent/i18n.rs"]
mod i18n;
#[path = "agent/installer.rs"]
mod installer;
#[path = "agent/inventory.rs"]
mod inventory;
#[path = "agent/removal.rs"]
mod removal;
#[path = "agent/system.rs"]
mod system;
#[path = "agent/upgrade.rs"]
mod upgrade;
use packmesh::{Mode, Packages, Platform, check_packages, valid_device};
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
    rollout_key: Option<String>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Claim {
    Poll(packmesh::PollReply),
    Legacy(Option<i64>),
}

fn token_name(base: &str, device: &str) -> String {
    format!("{:x}.token", Sha256::digest(format!("{base}/{device}")))
}

async fn provision_token(
    client: &Client,
    dir: &files::Dir,
    key: &str,
    endpoint: &str,
) -> Result<Option<String>> {
    let Some(token) = dir.saved_token(key)? else {
        return Ok(None);
    };
    if token.is_empty() || !token.bytes().all(|b| b.is_ascii_graphic()) {
        return Err("invalid saved token".into());
    }
    let reply = client
        .get(format!("{endpoint}/packages"))
        .header("X-PackMesh-Platform", platform()?.as_str())
        .bearer_auth(&token)
        .send()
        .await?;
    if matches!(
        reply.status(),
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN
    ) {
        eprintln!("Server rejected the saved token. A new pairing code is required.");
        return Ok(None);
    }
    response::<Packages>(reply).await?;
    eprintln!("Existing pairing verified.");
    Ok(Some(token))
}

async fn remote(client: &Client, args: &[String]) -> Result<()> {
    let [action, url, device, flags @ ..] = args else {
        return Err(USAGE.into());
    };
    if !valid_device(device) || !(flags.is_empty() || action == "sync" && flags == ["--apply"]) {
        return Err(USAGE.into());
    }
    let base = origin(url)?;
    let key = token_name(&base, device);
    let provision = action == "provision";
    let dir = if action == "pair" || provision {
        files::Dir::config(true)?
    } else {
        files::Dir::config(false).map_err(|_| "not paired or unsafe config directory")?
    };
    if action == "poll" {
        dir.lock_for_poll().await?;
    } else if action != "trust-rollouts" && action != "check" {
        dir.lock()?;
    }
    let saved = if provision { dir.settings()? } else { None };
    let (report_system, report_health) = cli::report_options(saved.as_deref(), &base, device)?;
    let endpoint = format!("{base}/v1/devices/{device}");
    let existing = if provision {
        provision_token(client, &dir, &key, &endpoint).await?
    } else {
        None
    };
    let token = if let Some(token) = existing {
        token
    } else if action == "pair" || provision {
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
        dir.replace(&key, pair.token.as_bytes())?;
        if base.starts_with("https://")
            && let Some(pin) = pair.rollout_key
            && let Err(error) = upgrade::offer_enrollment(&base, device, &pin)
        {
            eprintln!("Paired. {error}. To retry: packmesh-agent trust-rollouts {base} {device}");
        }
        if !provision {
            return Ok(());
        }
        eprintln!("Paired.");
        pair.token
    } else {
        dir.token(&key)?
    };
    if provision {
        eprintln!("Running a preview only.");
    }
    if action == "trust-rollouts" {
        if !base.starts_with("https://") {
            return Err("HTTPS required".into());
        }
        let pin: Option<String> = response(
            client
                .get(format!("{base}/v1/devices/{device}/rollout-key"))
                .bearer_auth(&token)
                .send()
                .await?,
        )
        .await?;
        upgrade::offer_enrollment(
            &base,
            device,
            &pin.ok_or("server signing is not configured")?,
        )?;
        eprintln!("Central upgrade trust verified. Wait for the next report.");
        return Ok(());
    }
    if action == "check" {
        return check(client, &endpoint, &token).await;
    }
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
    let claim = |scheduled: bool, since: Option<&packmesh::PollStamp>| {
        let mut body =
            json!({"scheduled":scheduled,"agent_version":env!("CARGO_PKG_VERSION"),"since":since});
        if scheduled {
            body["removal"] = json!(true);
        }
        client
            .post(format!("{endpoint}/claim"))
            .bearer_auth(&token)
            .json(&body)
    };
    let mut operation = None;
    let mut removal = None;
    if action == "poll" {
        cli::show_tray(&dir);
        let cursor = format!("{key}.poll");
        let since: packmesh::PollStamp = dir
            .token(&cursor)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        operation = match response::<Claim>(claim(true, Some(&since)).send().await?).await? {
            Claim::Legacy(id) => id,
            Claim::Poll(reply) => {
                removal = reply.removal.map(|target| (reply.stamp.revision, target));
                // A removal does not attempt the normal profile or update.
                // Record attempts before fetching the plan, not on idle polls or
                // manual syncs (their plan predates the claim). Never infer success.
                if removal.is_none() && reply.operation_id.is_some() && reply.stamp != since {
                    if dir
                        .replace(&cursor, &serde_json::to_vec(&reply.stamp)?)
                        .is_err()
                    {
                        eprintln!("cannot persist poll stamp");
                    }
                    let jitter = getrandom::u64().unwrap_or_default() % 3001;
                    tokio::time::sleep(Duration::from_millis(jitter)).await;
                }
                reply.operation_id
            }
        };
        if operation.is_none() {
            return Ok(());
        }
    }
    let mut run = Run {
        id: operation,
        report_system,
        report_health,
        provision,
        failure: "plan_failed",
        ..Default::default()
    };
    let outcome: Result<()> = async {
        let plan: Plan = response(
            client
                .get(format!("{endpoint}/plan"))
                .header("X-PackMesh-Platform", platform()?.as_str())
                .bearer_auth(&token)
                .send()
                .await?,
        )
        .await?;
        if action == "sync" && plan.operations {
            run.id = Some(
                response::<Option<i64>>(claim(false, None).send().await?)
                    .await?
                    .ok_or("sync already running")?,
            );
        }
        if let Some((revision, target)) = removal {
            if revision != plan.revision {
                return Err("profile changed after removal claim".into());
            }
            run.removal = Some(target);
        }
        sync(client, &endpoint, &token, &dir, plan, apply, &mut run).await
    }
    .await;
    if !run.reported
        && let Some(id) = run.id
    {
        // History gets a fixed reason. Only administrators can read the problems.
        if let Err(error) = &outcome {
            run.problems.insert(0, error.to_string());
        }
        let _ = client
            .post(format!("{endpoint}/failure"))
            .bearer_auth(&token)
            .json(&json!({"operation_id":id,"reason":if run.apply_failed {"apply_failed"} else {run.failure},"problems":run.problems}))
            .send()
            .await;
    }
    if provision && outcome.is_ok() {
        eprintln!("Server accepted the first inventory report.");
        if dir.settings()? != saved {
            return Err("agent.env changed during provisioning; check settings and retry".into());
        }
        if saved.is_none() {
            dir.create_settings(
                format!("PACKMESH_URL={base}\nPACKMESH_DEVICE={device}\n").as_bytes(),
            )?;
        }
        cli::enable_timer()?;
        eprintln!("User timer packmesh-agent.timer is enabled and active.");
    }
    outcome
}

#[derive(Default)]
struct Run {
    report_system: bool,
    /// Local choice. None follows the published profile.
    report_health: Option<bool>,
    provision: bool,
    id: Option<i64>,
    removal: Option<packmesh::Removal>,
    apply_failed: bool,
    reported: bool,
    failure: &'static str,
    /// A summary line each, then optional output.
    problems: Vec<String>,
}

async fn sync(
    client: &Client,
    endpoint: &str,
    token: &str,
    dir: &files::Dir,
    mut plan: Plan,
    apply: bool,
    run: &mut Run,
) -> Result<()> {
    let provision = run.provision;
    check_packages(&plan.packages)?;
    if plan.platform != platform()?
        || plan
            .packages
            .iter()
            .any(|name| !plan.platform.supports(name))
    {
        return Err("incompatible package platform in plan; check the server version".into());
    }
    for (id, text) in &plan.files {
        if !valid_device(id) || text.len() > 65536 || text.contains('\0') {
            return Err("invalid file in plan".into());
        }
    }
    if plan.protocol != Some(1) {
        if apply {
            return Err("unsupported server protocol: apply disabled".into());
        }
        plan.mode = Mode::ReadOnly;
    }
    if plan
        .local_files
        .iter()
        .any(|id| !valid_device(id) || plan.files.contains_key(id))
    {
        return Err("invalid local file ID in plan".into());
    }
    if apply && plan.mode == Mode::ReadOnly {
        return Err("device is read-only".into());
    }
    let automatic = !provision && !apply && plan.mode == Mode::Auto;
    if run.removal.is_none() && automatic && plan.rollouts {
        run.failure = "apply_failed";
        upgrade::poll(client, endpoint, token).await?;
    }
    run.failure = "inventory_failed";
    let mut scan = scan_packages(&plan.packages, None)?;
    if apply || provision {
        eprintln!(
            "Revision {}: missing {}; profile files {:?}; local files {:?}",
            plan.revision,
            serde_json::to_string(&scan.missing)?,
            plan.files.keys().collect::<Vec<_>>(),
            plan.local_files
        );
    }
    let mut flatpak_status = None;
    let mut requested = Packages::new();
    let mut result = if let Some(target) = &run.removal {
        if automatic && run.id.is_some_and(|id| id > 0) {
            let rows = inventory::read(plan.platform.is_apt(), Some(target))?;
            removal::execute(target, plan.platform.is_apt(), &plan.packages, &rows)
        } else {
            Err("removal requires a scheduled Auto operation".into())
        }
    } else if automatic {
        // The server policy also applies when a group lists the native tool directly.
        let mut native_targets = scan.missing.clone();
        if !plan.flatpak_auto {
            native_targets.remove("flatpak");
        }
        let native = installer::request(&native_targets);
        let apps = flatpak::sync(&scan.missing, plan.flatpak_auto, scan.flatpak_absent);
        flatpak_status = match &apps {
            Ok(status) => *status,
            Err(_) => Some("failed"),
        };
        for error in [native.as_ref().err(), apps.as_ref().err()]
            .into_iter()
            .flatten()
        {
            run.problems.push(error.to_string());
        }
        if native.is_ok() {
            requested = native_targets;
        }
        native.and(apps.map(|_| ()))
    } else {
        Ok(())
    };
    run.apply_failed = result.is_err();
    if apply && run.removal.is_none() {
        for package in &scan.missing {
            let mut cmd = if plan.platform.is_apt() && !package.starts_with("flatpak:") {
                installer::apt_manual(package)?
            } else {
                install(package)
            };
            if approve(&format!("Install {package} using {cmd:?}?"))? {
                run.apply_failed = true;
                if !cmd.status()?.success() {
                    return Err(format!("install failed: {package}").into());
                }
                run.apply_failed = false;
            }
        }
    }
    if run.removal.is_none()
        && let Err(e) = dir.sync_files(&plan.files, &plan.local_files, apply)
    {
        run.failure = "files_failed";
        run.apply_failed |= apply;
        return Err(e);
    }
    let write = match run.removal {
        None if apply => configs::Write::Ask,
        None if automatic => configs::Write::Always,
        _ => configs::Write::Never,
    };
    // An administrator can already run code in this mode, but must not read files in the others.
    let handled = if write == configs::Write::Always {
        configs::requests(
            client,
            endpoint,
            token,
            dir,
            &plan.config_requests,
            (plan.revision, plan.configs.as_ref()),
        )
        .await
    } else {
        Default::default()
    };
    if write == configs::Write::Always
        && let Some(list) = &mut plan.configs
    {
        configs::publish(
            client,
            endpoint,
            token,
            dir,
            &plan.config_sources,
            (&mut plan.revision, list),
            &mut run.problems,
        )
        .await;
    }
    let synced = match &plan.configs {
        Some(list) if !list.is_empty() => Some(
            // Packages and the report do not depend on configs.
            configs::sync(
                dir,
                list,
                write,
                (plan.revision, &plan.config_sources),
                &mut run.problems,
            )
            .unwrap_or_else(|e| {
                run.problems.push(format!("Configs were not synced: {e}"));
                let failed = list.keys().map(|app| (app.clone(), "failed")).collect();
                (failed, Default::default())
            }),
        ),
        _ => None,
    };
    if apply || automatic {
        scan = scan_packages(&plan.packages, None)?;
        // The service skips names that no repository offers and still succeeds.
        for name in installer::supported(&requested, plan.platform.is_apt()) {
            if scan.missing.contains(name) {
                run.problems.push(format!(
                    "{name} was not installed: the package repositories of this device do not offer it under this name"
                ));
            }
        }
    }
    let rows = inventory::read(plan.platform.is_apt(), run.removal.as_ref())?;
    if let Some(target) = &run.removal
        && result.is_ok()
        && removal::present(target, &rows)
    {
        result = Err("package still present after removal".into());
        run.apply_failed = true;
    }
    if let (Some(target), Err(error)) = (&run.removal, &result) {
        run.problems
            .push(format!("Removal of {} failed: {error}", target.name));
    }
    println!("{}", serde_json::to_string(&scan.missing)?);
    let mut report = json!({"agent_version":env!("CARGO_PKG_VERSION"),"revision":plan.revision,"missing":scan.missing});
    if let Some(id) = run.id {
        report["operation_id"] = json!(id);
        report["apply_failed"] = json!(run.apply_failed);
    }
    if plan.protocol == Some(1)
        && let Ok(window) = upgrade::local_window()
        && (plan.central_rollouts || matches!(window, packmesh::MaintenancePolicy::Local(_)))
    {
        report["maintenance"] = json!(window);
    }
    if let Some((configs, _)) = &synced {
        report["configs"] = json!(configs);
    }
    if !handled.is_empty() {
        report["config_requests"] = json!(handled);
    }
    if let Some(status) = flatpak_status {
        report["flatpak_status"] = json!(status);
    }
    if result.is_ok() && !provision {
        report["mode"] = json!(plan.mode);
    }
    if run.report_system {
        // Flatpak-only and empty plans may not have scanned native packages.
        let count = scan
            .native_count
            .or_else(|| native_packages().ok().map(|p| p.len()));
        report["system"] = system::summary(count);
        if provision
            && let Ok(host) = fs::read_to_string("/proc/sys/kernel/hostname")
            && packmesh::valid_hostname(host.trim())
        {
            report["system"]["hostname"] = json!(host.trim());
        }
    }
    report["inventory"] = rows;
    // Older servers reject unknown fields.
    if !plan.package_sources
        && let Some(items) = report["inventory"].as_array_mut()
    {
        for fields in items.iter_mut().filter_map(|item| item.as_object_mut()) {
            fields.remove("origin");
        }
    }
    if report["system"].is_object() {
        let extended = plan.protocol == Some(1) && plan.security_reports;
        let apt = plan.platform.is_apt();
        let requested = plan.protocol == Some(1) && plan.security_checks;
        let checks = run.report_health.unwrap_or(requested);
        if checks {
            if apt {
                health::apt(&mut report, extended);
            } else {
                health::collect(&mut report);
                if !extended {
                    strip_security_details(&mut report);
                }
            }
        }
        if extended
            && report["system"]["security"].is_null()
            && report["system"]["vulnerable_packages"].is_null()
        {
            report["system"]["security"] = json!({
                "source": if apt { "apt" } else { "arch_audit" },
                "status": match (checks, requested) {
                    (true, _) => "error",
                    // Only servers that request checks know this status.
                    (false, true) => "disabled_locally",
                    (false, false) => "disabled",
                },
                "patches": []
            });
        }
    }
    // A replacement is not confirmed until the new binary reports.
    if run.removal.is_none()
        && !provision
        && let Some(status) = plan.update_status(apply, |version| {
            installer::update_agent(version, || check_update(endpoint)).inspect_err(|error| {
                // First: the server keeps a limited number of problems per report.
                run.problems
                    .insert(0, format!("Agent update to {version} failed: {error}"));
            })
        })
    {
        report["update_status"] = json!(status);
    }
    if !run.problems.is_empty() {
        report["problems"] = json!(run.problems);
    }
    run.failure = "report_failed";
    const MAX_REPORT_BYTES: usize = 8 * 1024 * 1024;
    let body = report_body(report, MAX_REPORT_BYTES)?;
    let status = client
        .post(format!("{endpoint}/report"))
        .header("X-PackMesh-Platform", platform()?.as_str())
        .bearer_auth(token)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .body(body)
        .send()
        .await?
        .status();
    if status != StatusCode::NO_CONTENT {
        return Err(format!("report failed: {status}").into());
    }
    run.reported = true;
    // Only in Auto can the dashboard resolve a conflict.
    let seen = match synced {
        Some((_, seen)) if plan.mode == Mode::Auto => seen,
        _ => Default::default(),
    };
    match configs::remember(dir, seen) {
        Ok(new) if !new.is_empty() => cli::notify_conflict(&new),
        Ok(_) => {}
        Err(e) => eprintln!("cannot save reported conflicts: {e}"),
    }
    result
}

/// Everything a sync needs, without changes on the device or the server. The previous version
/// runs this right after an update, so keep the command and its meaning.
async fn check(client: &Client, endpoint: &str, token: &str) -> Result<()> {
    let plan: Plan = response(
        client
            .get(format!("{endpoint}/plan"))
            .header("X-PackMesh-Platform", platform()?.as_str())
            .bearer_auth(token)
            .send()
            .await?,
    )
    .await?;
    check_packages(&plan.packages)?;
    scan_packages(&plan.packages, None)?;
    inventory::read(plan.platform.is_apt(), None)?;
    installer::check()
}

/// Test the version that was just installed. This process is still the previous one.
fn check_update(endpoint: &str) -> Result<()> {
    let (base, device) = endpoint
        .split_once("/v1/devices/")
        .ok_or("invalid endpoint")?;
    // The package owns this path. The running binary has no path any more.
    let program = env::var("PACKMESH_CHECK_PROGRAM");
    let program = program.as_deref().unwrap_or("/usr/bin/packmesh-agent");
    let mut attempt = 1;
    loop {
        let output = inventory::bounded("120", program)
            .args(["check", base, device])
            .stdin(std::process::Stdio::null())
            .output()?;
        if output.status.success() {
            return Ok(());
        }
        if attempt == 3 {
            let reason = String::from_utf8_lossy(&output.stderr);
            return Err(format!("{}\n{}", output.status, reason.trim_end()).into());
        }
        // The server may just be restarting.
        std::thread::sleep(Duration::from_secs(20 * attempt));
        attempt += 1;
    }
}

fn strip_security_details(report: &mut serde_json::Value) {
    if let Some(system) = report.get_mut("system").and_then(|s| s.as_object_mut()) {
        system.remove("security");
    }
    if let Some(items) = report["inventory"].as_array_mut() {
        for item in items {
            if let Some(fields) = item.as_object_mut() {
                fields.remove("advisories");
            }
        }
    }
}

fn report_body(mut report: serde_json::Value, limit: usize) -> Result<Vec<u8>> {
    let mut body = serde_json::to_vec(&report)?;
    if body.len() > limit {
        strip_security_details(&mut report);
        report
            .as_object_mut()
            .map(|fields| fields.remove("problems"));
        body.clear();
        serde_json::to_writer(&mut body, &report)?;
    }
    if body.len() > limit {
        return Err("inventory report too large (maximum 8 MiB)".into());
    }
    Ok(body)
}

#[cfg(test)]
mod report_tests {
    use super::*;

    fn check_boundary(base: serde_json::Value, extended: serde_json::Value) {
        let required = serde_json::to_vec(&base).unwrap();
        let full = serde_json::to_vec(&extended).unwrap();
        assert_eq!(report_body(extended.clone(), full.len()).unwrap(), full);
        assert!(report_body(extended.clone(), required.len() - 1).is_err());
        assert_eq!(report_body(extended, required.len()).unwrap(), required);
    }

    #[test]
    fn apt_security_is_optional_at_the_report_limit() {
        let base = json!({"system":{"pending_updates":1},"inventory":[{"name":"curl"}]});
        let mut extended = base.clone();
        extended["system"]["security"] = json!({"source":"apt","status":"ok","patches":[]});
        check_boundary(base, extended);
    }

    #[test]
    fn arch_advisories_are_optional_but_vulnerability_flags_are_not() {
        let base = json!({"system":{"vulnerable_packages":1},"inventory":[
            {"name":"curl","vulnerable":true}, {"name":"git"}
        ]});
        let mut extended = base.clone();
        extended["inventory"][0]["advisories"] = json!([{"cve":"CVE-2025-1234"}]);
        check_boundary(base, extended);
    }

    #[test]
    fn oversized_mandatory_inventory_is_rejected_without_system_summary() {
        let report = json!({"inventory":[{"name":"curl"}]});
        let size = serde_json::to_vec(&report).unwrap().len();
        assert!(report_body(report, size - 1).is_err());
    }
}

#[derive(Deserialize)]
struct Plan {
    #[serde(default)]
    security_reports: bool,
    #[serde(default)]
    security_checks: bool,
    /// Source packages let the server look up vulnerabilities.
    #[serde(default)]
    package_sources: bool,
    #[serde(default)]
    platform: Platform,
    protocol: Option<u64>,
    server_version: Option<String>,
    auto_update: Option<bool>,
    #[serde(default)]
    rollouts: bool,
    #[serde(default)]
    central_rollouts: bool,
    #[serde(default)]
    operations: bool,
    #[serde(default)]
    flatpak_auto: bool,
    #[serde(default)]
    mode: Mode,
    revision: i64,
    packages: Packages,
    #[serde(default)]
    local_files: std::collections::BTreeSet<String>,
    files: std::collections::BTreeMap<String, String>,
    /// Absent before server 0.26.0.
    configs: Option<std::collections::BTreeMap<String, packmesh::ConfigFiles>>,
    #[serde(default)]
    config_sources: std::collections::BTreeSet<String>,
    #[serde(default)]
    config_requests: std::collections::BTreeMap<String, String>,
}

impl Plan {
    fn update_status(
        &self,
        apply: bool,
        install: impl FnOnce(&str) -> io::Result<()>,
    ) -> Option<&'static str> {
        if self.protocol != Some(1) {
            return Some("blocked");
        }
        if apply {
            return None;
        }
        let authorized = self.auto_update?;
        let version = self.server_version.as_deref().unwrap_or_default();
        let Ok(target) = semver::Version::parse(version) else {
            return Some("failed");
        };
        if !target.pre.is_empty() || !target.build.is_empty() {
            return Some("failed");
        }
        if target <= semver::Version::parse(env!("CARGO_PKG_VERSION")).expect("Cargo version") {
            return Some("current");
        }
        if !authorized {
            return Some("waiting");
        }
        Some(if install(version).is_ok() {
            "updated"
        } else {
            "failed"
        })
    }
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

fn platform() -> io::Result<Platform> {
    // Integration tests run isolated package-manager fixtures on different CI hosts.
    #[cfg(debug_assertions)]
    match env::var("PACKMESH_TEST_PLATFORM").as_deref() {
        Ok("arch") => return Ok(Platform::Arch),
        Ok("debian") => return Ok(Platform::Debian),
        Ok("ubuntu") => return Ok(Platform::Ubuntu),
        _ => (),
    }
    Platform::detect()
}

fn native_packages() -> Result<Packages> {
    if platform()?.is_apt() {
        return inventory::apt_names();
    }
    inventory("pacman", &["-Qq"])
}

struct Scan {
    flatpak_absent: bool,
    missing: Packages,
    native_count: Option<usize>,
}

fn scan_packages(desired: &Packages, file: Option<&String>) -> Result<Scan> {
    let mut flatpak_absent = false;
    let mut native_count = None;
    let mut installed = Packages::new();
    if let Some(path) = file {
        installed.extend(fs::read_to_string(path)?.lines().map(str::to_owned));
        check_packages(&installed).map_err(|_| "invalid inventory fixture")?;
    } else {
        if desired.iter().any(|p| !p.starts_with("flatpak:")) {
            installed = native_packages()?;
            native_count = Some(installed.len());
        }
        if desired.iter().any(|p| p.starts_with("flatpak:")) {
            let apps = inventory::query(
                "flatpak",
                &["list", "--user", "--app", "--columns=application"],
            )?;
            flatpak_absent = apps.is_none();
            installed.extend(
                apps.unwrap_or_default()
                    .lines()
                    .map(|app| format!("flatpak:{app}")),
            );
        }
    }
    let missing = packmesh::missing_packages(desired, &installed);
    Ok(Scan {
        flatpak_absent,
        missing,
        native_count,
    })
}

const USAGE: &str = "usage: packmesh-agent (interactive terminal) | packmesh-agent IP:PORT DEVICE [INVENTORY] | pair URL DEVICE | provision URL DEVICE | trust-rollouts URL DEVICE | sync URL DEVICE [--apply] | poll URL DEVICE | status | configure system|health|timer on|off | configure health panel";
#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<()> {
    let args: Vec<_> = env::args().skip(1).collect();
    if let [action, device, pin] = args.as_slice()
        && action == "pin-rollouts"
    {
        return upgrade::enroll(device, pin);
    }
    if args == ["install-request"] {
        return installer::serve();
    }
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(10))
        .build()?;
    if args.is_empty() {
        return cli::session(&client).await;
    }
    if args == ["status"] {
        return cli::status_json(&client).await;
    }
    if let [action, key, value] = args.as_slice()
        && action == "configure"
    {
        return cli::configure(key, value).await;
    }
    if args.first().is_some_and(|s| {
        matches!(
            s.as_str(),
            "pair" | "provision" | "trust-rollouts" | "sync" | "poll" | "check"
        )
    }) {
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
            .header("X-PackMesh-Platform", platform()?.as_str())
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
#[cfg(test)]
mod update_tests {
    use super::*;

    #[test]
    fn only_a_newer_authorized_stable_target_reaches_the_installer() {
        let mut plan: Plan = serde_json::from_value(
            json!({"revision": 1,"packages":[],"files":{},"protocol":1,"server_version":"99.10.0"}),
        )
        .unwrap();
        let deny = |_: &str| -> io::Result<()> { panic!("unexpected update") };
        assert_eq!(plan.update_status(false, deny), None);
        plan.auto_update = Some(false);
        assert_eq!(plan.update_status(false, deny), Some("waiting"));
        plan.auto_update = Some(true);
        assert_eq!(plan.update_status(true, deny), None);
        assert_eq!(
            plan.update_status(false, |s| {
                assert_eq!(s, "99.10.0");
                Ok(())
            }),
            Some("updated")
        );
        assert_eq!(
            plan.update_status(false, |_| Err(io::Error::other("install failed"))),
            Some("failed")
        );
        for version in ["0.1.0", env!("CARGO_PKG_VERSION")] {
            plan.server_version = Some(version.into());
            assert_eq!(plan.update_status(false, deny), Some("current"));
        }
        for version in ["99.0.0-rc.1", "99.0.0+build", "99.0.0/extra", ""] {
            plan.server_version = Some(version.into());
            assert_eq!(plan.update_status(false, deny), Some("failed"));
        }
        plan.protocol = None;
        assert_eq!(plan.update_status(false, deny), Some("blocked"));
    }
}
