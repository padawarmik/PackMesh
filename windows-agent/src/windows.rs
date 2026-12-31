use super::*;
use std::{
    env, fs,
    io::{self, IsTerminal, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Foundation::{CloseHandle, LocalFree},
    Security::{
        Cryptography::*, GetTokenInformation, TOKEN_ELEVATION, TOKEN_QUERY, TokenElevation,
    },
    System::Threading::{GetCurrentProcess, OpenProcessToken},
};
use winreg::{RegKey, enums::*};

pub(super) fn dpapi(bytes: &[u8], protect: bool) -> Result<Vec<u8>> {
    let input = CRYPT_INTEGER_BLOB {
        cbData: bytes.len().try_into()?,
        pbData: bytes.as_ptr().cast_mut(),
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: null_mut(),
    };
    // SAFETY: the input lives through the call. On success DPAPI owns a
    // LocalAlloc buffer until we copy and free it. Never use machine scope.
    unsafe {
        let ok = if protect {
            CryptProtectData(
                &input,
                null(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &input,
                null_mut(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        };
        if ok == 0 {
            return Err(io::Error::last_os_error().into());
        }
        ensure!(!output.pbData.is_null(), "empty DPAPI result");
        let result = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        LocalFree(output.pbData.cast());
        Ok(result)
    }
}

pub(super) fn standard_user() -> Result<()> {
    let mut token = null_mut();
    let mut elevation = TOKEN_ELEVATION { TokenIsElevated: 0 };
    let mut len = 0;
    // SAFETY: use a query-only handle, provide the matching output buffer
    // and close the handle even if the elevation query fails.
    unsafe {
        ensure!(
            OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) != 0,
            "cannot open process token"
        );
        let ok = GetTokenInformation(
            token,
            TokenElevation,
            (&raw mut elevation).cast(),
            size_of::<TOKEN_ELEVATION>() as u32,
            &mut len,
        );
        CloseHandle(token);
        ensure!(
            ok != 0 && elevation.TokenIsElevated == 0,
            "run PackMesh as a non-elevated user"
        );
    }
    Ok(())
}
fn directory(key: &str) -> Result<PathBuf> {
    let dir = PathBuf::from(env::var_os(key).context("missing Windows directory")?);
    ensure!(dir.is_absolute(), "invalid Windows directory");
    Ok(dir)
}
pub(super) struct Store {
    dir: PathBuf,
    _lock: fs::File,
}
impl Store {
    pub fn open() -> Result<Self> {
        let dir = directory("LOCALAPPDATA")?.join("PackMesh");
        fs::create_dir_all(&dir)?;
        let lock = fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(dir.join("agent.lock"))?;
        lock.try_lock()
            .context("another PackMesh operation is running")?;
        Ok(Self { dir, _lock: lock })
    }
    pub fn save(&self, c: &Credential) -> Result<()> {
        let blob = dpapi(&serde_json::to_vec(c)?, true)?;
        let mut file = tempfile::NamedTempFile::new_in(&self.dir)?;
        file.write_all(&blob)?;
        file.as_file().sync_all()?;
        file.persist(self.dir.join("credential.dpapi"))?;
        Ok(())
    }
    pub fn load(&self) -> Result<Credential> {
        load(&self.dir)
    }
    /// Asks the sources again only after some hours, or after an upgrade.
    fn updates(&self) -> upgrades::Listing {
        let path = self.dir.join("updates.json");
        let saved = fs::read(&path)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<upgrades::Listing>(&bytes).ok())
            .filter(|list| list.fresh(now()));
        saved.unwrap_or_else(|| {
            let (list, problems) = outdated();
            for problem in problems {
                eprintln!("{problem}");
            }
            let _ = serde_json::to_vec(&list).map(|bytes| fs::write(path, bytes));
            list
        })
    }
    /// An update closes the icon, and otherwise it returns only at the next sign-in.
    fn show_updated_tray(&self) {
        let marker = self.dir.join("tray");
        if !fs::read_to_string(&marker).is_ok_and(|v| v == VERSION)
            && fs::write(marker, VERSION).is_ok()
        {
            show_tray();
        }
    }
}
// Optional: a missing desktop app must not fail pairing or a sync.
fn show_tray() {
    let _ = env::current_exe()
        .map_err(Into::into)
        .and_then(|exe| command(&exe.with_file_name("packmesh-gui.exe")))
        .and_then(|mut cmd| Ok(cmd.arg("--tray-auto").spawn()?));
}
fn load(dir: &Path) -> Result<Credential> {
    let blob = fs::read(dir.join("credential.dpapi")).context("not paired")?;
    Ok(serde_json::from_slice(&dpapi(&blob, false)?)?)
}

// Read-only JSON for the desktop app. Takes no lock, reserves no work and never prints the token.
pub(super) fn status() -> Result<()> {
    let dir = directory("LOCALAPPDATA")?.join("PackMesh");
    let (credential, problem) = match load(&dir) {
        Ok(c) => {
            let problem = match device_request(
                client()?.get(format!("{}/v1/devices/{}/packages", c.base, c.device)),
                &c.token,
            )
            .send()
            {
                Ok(r) => match r.status() {
                    StatusCode::OK => None,
                    StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => Some("denied"),
                    StatusCode::NOT_FOUND => Some("not_found"),
                    _ => Some("server"),
                },
                Err(e) if e.is_timeout() => Some("timeout"),
                Err(_) => Some("network"),
            };
            (Some(c), problem)
        }
        Err(_) if !dir.join("credential.dpapi").try_exists()? => (None, Some("unconfigured")),
        Err(_) => (None, Some("unpaired")),
    };
    #[derive(Default, Deserialize)]
    struct Task {
        enabled: bool,
        ran: Option<u64>,
        ok: Option<bool>,
    }
    let task: Task = security::powershell(include_str!("task.ps1"))
        .ok()
        .and_then(|out| serde_json::from_slice(&out).ok())
        .unwrap_or_default();
    println!(
        "{}",
        json!({
            "version": VERSION,
            "platform": "windows",
            "server": credential.as_ref().map_or("", |c| c.base.as_str()),
            "device": credential.as_ref().map_or("", |c| c.device.as_str()),
            "problem": problem,
            "polling": task.enabled,
            "configurable": false,
            "report_system": env::var("PACKMESH_REPORT_SYSTEM").as_deref() != Ok("0"),
            "report_health": true,
            "missing_tools": [],
            "last_run_ok": task.ok,
            "last_run": task.ran,
        })
    );
    Ok(())
}
fn registry(scan: &mut Inventory) -> Result<()> {
    const KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall";
    for hive in [HKEY_LOCAL_MACHINE, HKEY_CURRENT_USER] {
        for view in [KEY_WOW64_32KEY, KEY_WOW64_64KEY] {
            let root = match RegKey::predef(hive).open_subkey_with_flags(KEY, KEY_READ | view) {
                Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
                result => result?,
            };
            for id in root.enum_keys() {
                let key = root.open_subkey_with_flags(id?, KEY_READ | view)?;
                let value = |name: &str| -> io::Result<String> {
                    match key.get_value(name) {
                        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(String::new()),
                        result => result,
                    }
                };
                let name = value("DisplayName")?;
                if !name.trim().is_empty() {
                    scan.add("registry", &name, &value("DisplayVersion")?)?;
                }
            }
        }
    }
    Ok(())
}

pub(super) fn command(exe: &Path) -> Result<Command> {
    ensure!(
        exe.is_absolute() && exe.extension().is_some_and(|ext| ext == "exe"),
        "invalid executable path"
    );
    use std::os::windows::process::CommandExt;
    use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;
    let mut cmd = Command::new(exe);
    cmd.creation_flags(CREATE_NO_WINDOW)
        .current_dir(exe.parent().context("missing directory")?)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::null());
    Ok(cmd)
}
fn manager(source: &str) -> Result<PathBuf> {
    match source {
        "winget" => Ok(directory("LOCALAPPDATA")?.join(r"Microsoft\WindowsApps\winget.exe")),
        "choco" => {
            let root = if env::var_os("ChocolateyInstall").is_some() {
                directory("ChocolateyInstall")?
            } else {
                directory("ProgramData")?.join("chocolatey")
            };
            Ok(root.join(r"bin\choco.exe"))
        }
        _ => bail!("unknown manager"),
    }
}
fn query(exe: &Path, args: &[&str]) -> Result<String> {
    let output = command(exe)?.args(args).stdout(Stdio::piped()).output()?;
    ensure!(output.status.success(), "package query failed");
    Ok(String::from_utf8(output.stdout)?)
}
pub(super) fn scan() -> Result<Inventory> {
    let mut inventory = Inventory::default();
    registry(&mut inventory).context("registry inventory failed")?;
    let winget = manager("winget")?;
    if winget.try_exists()? {
        let temp = tempfile::tempdir()?;
        let export = temp.path().join("inventory.json");
        let status = command(&winget)?
            .args([
                "export",
                "--source",
                "winget",
                "--include-versions",
                "--accept-source-agreements",
                "--disable-interactivity",
                "--output",
            ])
            .arg(&export)
            .status()?;
        ensure!(status.success(), "WinGet export failed");
        inventory.winget(&fs::read(export)?)?;
    }
    let choco = manager("choco")?;
    if choco.try_exists()? {
        // v1's bare list queries remote repositories instead of installed packages.
        let version = query(&choco, &["--version"])?;
        ensure!(version.trim().starts_with("2."), "Chocolatey 2.x required");
        inventory.choco(&query(&choco, &["list", "--limit-output", "--no-color"])?)?;
    }
    Ok(inventory)
}
/// A slow or unavailable source must not hold up the report.
fn listing(exe: &Path, args: &[&str], accepted: &[u32]) -> Result<String> {
    use std::io::Seek;
    // A file, not a pipe, which could fill up while waiting.
    let mut output = tempfile::tempfile()?;
    let mut child = command(exe)?
        .args(args)
        .stdout(output.try_clone()?)
        .spawn()?;
    let status = security::wait(&mut child, Duration::from_secs(120))?;
    let code = status.code().unwrap_or(-1) as u32;
    ensure!(
        status.success() || accepted.contains(&code),
        "update query failed: exit code 0x{code:08X}"
    );
    output.rewind()?;
    let mut bytes = Vec::new();
    output.take(4 * 1024 * 1024).read_to_end(&mut bytes)?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}
fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |time| time.as_secs())
}
/// One unavailable source does not hide the other. Also returns what went wrong.
fn outdated() -> (upgrades::Listing, Vec<String>) {
    let mut problems = Vec::new();
    let mut ask = |source: &str, args: &[&str], accepted: &[u32]| {
        manager(source)
            .and_then(|exe| match exe.try_exists()? {
                true => listing(&exe, args, accepted),
                false => Ok(String::new()),
            })
            .map_err(|e| problems.push(format!("Cannot list {source} updates: {e:#}")))
            .ok()
    };
    let winget = [
        "upgrade",
        "--source",
        "winget",
        "--accept-source-agreements",
        "--disable-interactivity",
    ];
    // Both codes mean that there is nothing to update.
    let winget = ask("winget", &winget, &[0x8A150014, 0x8A15002B]);
    let choco = [
        "outdated",
        "--limit-output",
        "--no-color",
        "--ignore-unfound",
    ];
    // 2 means that there are updates, if enhanced exit codes are on.
    let choco = ask("choco", &choco, &[2]);
    let at = now();
    (upgrades::Listing { at, winget, choco }, problems)
}
pub(super) fn install(t: Target, confirm: bool) -> Result<bool> {
    if confirm {
        eprint!("Install {}:{}? [y/N] ", t.source, t.id);
        io::stderr().flush()?;
        let mut reply = String::new();
        io::stdin().read_line(&mut reply)?;
        if !reply.trim().eq_ignore_ascii_case("y") {
            return Ok(false);
        }
    }
    send(&t.line())?;
    Ok(true)
}
// The service checks the release signature and refuses versions that are not newer.
fn update(version: &str) -> Result<()> {
    send(&format!("update {version}\n"))
}
fn send(line: &str) -> Result<()> {
    send_to(PIPE_PATH, line)
}
fn send_to(path: &str, line: &str) -> Result<()> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_io()
        .enable_time()
        .build()?;
    runtime.block_on(async {
        use std::os::windows::{fs::OpenOptionsExt, io::IntoRawHandle};
        use tokio::net::windows::named_pipe::NamedPipeClient;
        // Never retry a request that might already have reached the installer, or run it
        // locally. Opening sends nothing, so it can wait until the service has closed the
        // previous connection.
        let started = std::time::Instant::now();
        let handle = loop {
            let result = fs::OpenOptions::new()
                .access_mode(PIPE_ACCESS)
                .share_mode(0)
                .security_qos_flags(PIPE_QOS)
                .custom_flags(FILE_FLAG_OVERLAPPED)
                .open(path);
            match result {
                Err(e)
                    if e.raw_os_error() == Some(ERROR_PIPE_BUSY as i32)
                        && started.elapsed() < Duration::from_secs(5) =>
                {
                    std::thread::sleep(Duration::from_millis(20))
                }
                result => break result?,
            }
        };
        // SAFETY: this is an overlapped named-pipe client handle; ownership
        // transfers exactly once, inside the active Tokio I/O runtime.
        let pipe = unsafe { NamedPipeClient::from_raw_handle(handle.into_raw_handle())? };
        exchange(pipe, line, Duration::from_secs(900)).await
    })
}
use windows_sys::Win32::{
    Foundation::{ERROR_PIPE_BUSY, GENERIC_READ},
    Storage::FileSystem::{
        FILE_FLAG_OVERLAPPED, FILE_WRITE_DATA, SECURITY_IDENTIFICATION, SECURITY_SQOS_PRESENT,
    },
};
pub(super) const PIPE_PATH: &str = r"\\.\pipe\PackMeshInstaller";
// GENERIC_WRITE includes FILE_CREATE_PIPE_INSTANCE; do not request it.
pub(super) const PIPE_ACCESS: u32 = GENERIC_READ | FILE_WRITE_DATA;
pub(super) const PIPE_QOS: u32 = SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION;
use reqwest::{
    StatusCode,
    blocking::{Client, RequestBuilder},
};
use std::{io::Read, time::Duration};
pub(super) fn client() -> Result<Client> {
    Ok(Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(60))
        .build()?)
}
pub(super) fn device_request(req: RequestBuilder, token: &str) -> RequestBuilder {
    req.bearer_auth(token)
        .header("X-PackMesh-Platform", "windows")
}
fn response<T: serde::de::DeserializeOwned>(req: RequestBuilder) -> Result<T> {
    const LIMIT: u64 = 4 * 1024 * 1024;
    let r = req.send()?;
    ensure!(
        r.status() == StatusCode::OK,
        "unexpected server status: {}",
        r.status()
    );
    let mut bytes = Vec::new();
    r.take(LIMIT + 1).read_to_end(&mut bytes)?;
    ensure!(bytes.len() <= LIMIT as usize, "server response too large");
    serde_json::from_slice(&bytes).map_err(|_| anyhow::anyhow!("invalid server response"))
}
#[derive(Deserialize)]
struct Poll {
    operation_id: Option<i64>,
    removal: Option<Removal>,
    #[serde(flatten)]
    stamp: Stamp,
}
#[derive(Deserialize)]
struct Pair {
    token: String,
}

/// Upgrades every package if the server has scheduled it for now. Returns the problems, or
/// None if nothing was scheduled.
fn upgrade_all(
    post: &impl Fn(&str) -> RequestBuilder,
    started: std::time::Instant,
) -> Result<Option<Vec<String>>> {
    let Some(job) = response::<Option<upgrades::Job>>(post("rollouts/claim"))? else {
        return Ok(None);
    };
    let work = || -> Result<Vec<String>> {
        let inventory = json!(scan()?.items.values().collect::<Vec<_>>());
        let time_left = || may_start_package(started.elapsed()) && now() < job.ends;
        let (list, mut problems) = outdated();
        let updates = upgrades::updates(&list, &inventory);
        problems.extend(upgrades::run(&updates, time_left, |u| send(&u.line())));
        Ok(problems)
    };
    let mut problems = work().unwrap_or_else(|e| vec![format!("Package upgrade failed: {e:#}")]);
    // An upgraded driver or VPN can interrupt the network. The server accepts a result once.
    let result = json!({"success":problems.is_empty()});
    let mut attempt = 1;
    let error = loop {
        let request = post(&format!("rollouts/{}", job.id)).timeout(Duration::from_secs(20));
        match request.json(&result).send() {
            Ok(r) if r.status() == StatusCode::NO_CONTENT => return Ok(Some(problems)),
            // An earlier attempt arrived, but its answer did not.
            Ok(r) if r.status() == StatusCode::CONFLICT && attempt > 1 => {
                return Ok(Some(problems));
            }
            // The server or its proxy may be restarting.
            Ok(r) if r.status().is_server_error() && attempt < 4 => {
                eprintln!("Cannot send the upgrade result: {}", r.status())
            }
            Ok(r) => break r.status().to_string(),
            Err(e) if attempt == 4 => break e.to_string(),
            Err(e) => eprintln!("Cannot send the upgrade result: {e}"),
        }
        attempt += 1;
        std::thread::sleep(Duration::from_secs(10));
    };
    problems.push(format!("Upgrade result not delivered: {error}"));
    Ok(Some(problems))
}

pub(super) fn run(action: Action, base: &str, device: &str) -> Result<()> {
    standard_user()?;
    if matches!(action, Action::Pair | Action::Provision | Action::Apply) {
        ensure!(
            io::stdin().is_terminal() && io::stderr().is_terminal(),
            "interactive console required"
        );
    }
    if action == Action::Check {
        // Without the lock: a sync that runs at the same time is not a fault of this version.
        let c = load(&directory("LOCALAPPDATA")?.join("PackMesh"))?;
        c.check(base, device)?;
        let url = format!("{base}/v1/devices/{device}/plan");
        let plan: Plan = response(device_request(client()?.get(url), &c.token))?;
        plan.policy(action)?;
        scan()?;
        return Ok(());
    }
    let store = Store::open()?;
    let client = client()?;
    if matches!(action, Action::Pair | Action::Provision) {
        let code = rpassword::prompt_password("Pairing code: ")?;
        ensure!(!code.trim().is_empty(), "empty pairing code");
        let pair: Pair = response(
            client
                .post(format!("{base}/v1/pair"))
                .json(&json!({"device":device,"code":code.trim()})),
        )?;
        let c = Credential {
            base: base.into(),
            device: device.into(),
            token: pair.token,
            since: Stamp::default(),
        };
        c.check(base, device)?;
        store.save(&c)?;
        eprintln!("Paired.");
        if action == Action::Pair {
            return Ok(());
        }
    }
    let mut c = store.load()?;
    c.check(base, device)?;
    let started = std::time::Instant::now();
    let endpoint = format!("{base}/v1/devices/{device}");
    let post = |path: &str| device_request(client.post(format!("{endpoint}/{path}")), &c.token);
    let mut operation = None;
    let mut removal = None;
    if action == Action::Poll {
        store.show_updated_tray();
        let poll: Poll = response(post("claim").json(
            &json!({"scheduled":true,"agent_version":VERSION,"since":c.since,"removal":true}),
        ))?;
        let Some(id) = poll.operation_id else {
            return Ok(());
        };
        operation = Some(id);
        removal = poll.removal.map(|r| (poll.stamp.revision, r));
        c.since = poll.stamp;
        if store.save(&c).is_err() {
            eprintln!("Cannot save poll cursor.");
        }
    }
    let mut reason = "plan_failed";
    // Only for a sync without a report. The report carries its own list.
    let mut problems = Vec::new();
    let result = (|| -> Result<bool> {
        let plan: Plan = response(device_request(
            client.get(format!("{endpoint}/plan")),
            &c.token,
        ))?;
        if matches!(action, Action::Sync | Action::Apply) && plan.operations {
            operation = Some(
                response::<Option<i64>>(
                    post("claim").json(&json!({"scheduled":false,"agent_version":VERSION})),
                )?
                .context("sync already running")?,
            );
        }
        ensure!(
            removal
                .as_ref()
                .is_none_or(|(rev, _)| *rev == plan.revision),
            "profile changed after removal claim"
        );
        let mut upgrade_problems = Vec::new();
        if plan.upgrades
            && action == Action::Poll
            && removal.is_none()
            && plan.policy(action)? == Policy::Automatic
        {
            match upgrade_all(&post, started) {
                Ok(None) => (),
                Ok(Some(list)) => {
                    // Outdated now, even if there is no time to ask again in this sync.
                    let _ = fs::remove_file(store.dir.join("updates.json"));
                    upgrade_problems = list;
                }
                Err(e) => upgrade_problems.push(format!("Package upgrade failed: {e:#}")),
            }
            problems.clone_from(&upgrade_problems);
        }
        let mut outcome = reconcile(
            &plan,
            action,
            operation,
            removal.as_ref().map(|(_, r)| r),
            || {
                reason = "inventory_failed";
                let mut inventory = scan()?;
                if plan.removals {
                    inventory.mark_removable();
                }
                Ok(inventory)
            },
            |t, confirm| {
                if !may_start_package(started.elapsed()) {
                    eprintln!("Left for the next sync: {}:{}", t.source, t.id);
                    return Ok(false);
                }
                install(t, confirm).inspect_err(|e| problems.push(t.problem(e)))
            },
        )?;
        if !upgrade_problems.is_empty() {
            outcome.failed = true;
            outcome.body["apply_failed"] = json!(true);
            if let Some(list) = outcome.body["problems"].as_array() {
                upgrade_problems.extend(list.iter().filter_map(|p| Some(p.as_str()?.to_owned())));
            }
            outcome.body["problems"] = json!(upgrade_problems);
        }
        // The queries can take minutes, which a long upgrade has already used up.
        let listing = may_start_package(started.elapsed()).then(|| store.updates());
        upgrades::attach(&mut outcome.body, listing.as_ref());
        // Last, so the updater only has to wait for this report. A failed package
        // must not block it, because the update may contain the fix.
        let failed = failed_update(Path::new(r"C:\Program Files\PackMesh\update-failed"));
        let mut problem = None;
        let status = plan.update_status(
            action,
            failed.as_ref().map(|(version, _)| version.as_str()),
            |version| {
                update(version).inspect_err(|e| {
                    problem = Some(format!("Agent update to {version} failed: {e:#}"));
                })
            },
        );
        if let Some(status) = status {
            outcome.body["update_status"] = json!(status);
            if status == "failed" {
                let problem = problem.unwrap_or_else(|| {
                    format!(
                        "Agent update to {} failed, so version {VERSION} stays for now. The next attempt is a day later.\n{}",
                        plan.server_version,
                        failed.map(|(_, reason)| reason).unwrap_or_default()
                    )
                });
                match outcome.body["problems"].as_array_mut() {
                    // First: the server keeps a limited number of problems per report.
                    Some(list) => list.insert(0, json!(problem)),
                    None => outcome.body["problems"] = json!([problem]),
                }
            }
        }
        security::attach(&mut outcome.body, &plan, security::query);
        println!("{}", outcome.body["missing"]);
        reason = "report_failed";
        let body = security::encode(outcome.body, 8 * 1024 * 1024)?;
        let response = post("report")
            .header("Content-Type", "application/json")
            .body(body)
            .send()?;
        let status = response.status();
        if status != StatusCode::NO_CONTENT {
            let code = response
                .headers()
                .get("X-PackMesh-Error")
                .and_then(|v| v.to_str().ok());
            bail!("report failed: {status}{}", report_hint(code));
        }
        if action == Action::Provision {
            eprintln!("Open PackMesh from the Start menu or its icon near the clock.");
            show_tray();
        }
        Ok(outcome.failed)
    })();
    if let (Err(error), Some(id)) = (&result, operation) {
        problems.insert(0, format!("{error:#}"));
        let _ = post("failure")
            .json(&json!({"operation_id":id,"reason":reason,"problems":problems}))
            .send();
    }
    ensure!(!result?, "package operation failed");
    Ok(())
}

/// The real output of WinGet on this computer, in case its table changes.
#[test]
fn real_update_table_is_understood() {
    if !manager("winget").unwrap().try_exists().unwrap() {
        return;
    }
    let inventory = json!(scan().unwrap().items.values().collect::<Vec<_>>());
    let (list, problems) = outdated();
    assert!(problems.is_empty(), "{problems:?}");
    println!("{list:?}");
    let updates = upgrades::updates(&list, &inventory);
    println!("{updates:?}");
    let winget = list.winget.unwrap();
    let table = winget.lines().any(|line| line.starts_with("-----"));
    assert_eq!(table, updates.iter().any(|u| u.source == "winget"));
}

/// The service has one pipe instance and closes a connection shortly after its answer.
#[test]
fn the_next_request_waits_for_the_previous_connection() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::windows::named_pipe::ServerOptions;
    const PATH: &str = r"\\.\pipe\PackMeshAgentTest";
    let (ready, wait) = std::sync::mpsc::channel();
    let server = std::thread::spawn(move || {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_io()
            .build()
            .unwrap();
        runtime.block_on(async {
            let mut pipe = ServerOptions::new()
                .first_pipe_instance(true)
                .max_instances(1)
                .create(PATH)
                .unwrap();
            ready.send(()).unwrap();
            for _ in 0..2 {
                pipe.connect().await.unwrap();
                let mut line = [0; 10];
                pipe.read_exact(&mut line).await.unwrap();
                pipe.write_all(b"OK\n").await.unwrap();
                std::thread::sleep(Duration::from_millis(300));
                pipe.disconnect().unwrap();
            }
        });
    });
    wait.recv().unwrap();
    for _ in 0..2 {
        send_to(PATH, "choco:git\n").unwrap();
    }
    server.join().unwrap();
}
