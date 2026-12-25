use super::{Client, Result, StatusCode, files::Dir, origin, remote, token_name, valid_device};
use std::{
    collections::BTreeMap,
    io::{self, IsTerminal, Write},
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
    process::Command,
};

const URL: &str = "PACKMESH_URL";
const DEVICE: &str = "PACKMESH_DEVICE";
const SYSTEM: &str = "PACKMESH_REPORT_SYSTEM";
const HEALTH: &str = "PACKMESH_REPORT_HEALTH";
const TIMER: &str = "packmesh-agent.timer";

#[derive(Clone, Copy, serde::Serialize)]
#[serde(rename_all = "snake_case")]
enum Problem {
    Unconfigured,
    Unpaired,
    Denied,
    NotFound,
    Server,
    Timeout,
    Network,
    System,
}

impl Problem {
    fn label(self) -> &'static str {
        match self {
            Self::Unconfigured => "Brak konfiguracji",
            Self::Unpaired => "Brak bezpiecznego pliku parowania",
            Self::Denied => "Odmowa dostępu · sprawdź parowanie",
            Self::NotFound => "Nie znaleziono urządzenia",
            Self::Server => "Nieprawidłowa odpowiedź serwera",
            Self::Timeout => "Przekroczono czas połączenia",
            Self::Network => "Błąd połączenia · sprawdź sieć i TLS",
            Self::System => "Nieznany system",
        }
    }
}

// Only edit plain EnvironmentFile assignments. Never source the file or display unknown values.
#[derive(Default)]
struct Settings {
    base: String,
    device: String,
    system: bool,
    /// None follows the dashboard. A saved value always wins.
    health: Option<bool>,
    extra: String,
}

impl Settings {
    fn parse(text: Option<&str>) -> Result<Self> {
        let mut cfg = Self {
            system: true,
            ..Self::default()
        };
        let Some(text) = text else { return Ok(cfg) };
        let mut values = BTreeMap::new();
        let invalid = "Nieobsługiwany format agent.env. Sprawdź plik ręcznie.";
        for line in text.lines() {
            let line_trimmed = line.trim();
            if !line_trimmed.is_empty() && !line_trimmed.starts_with(['#', ';']) {
                let (key, value) = line.split_once('=').ok_or(invalid)?;
                if key.is_empty()
                    || !key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
                    || value.contains(['\'', '"', '\\'])
                    || value.trim() != value
                {
                    return Err(invalid.into());
                }
                if matches!(key, URL | DEVICE | SYSTEM | HEALTH) {
                    if values.insert(key, value).is_some() {
                        return Err(invalid.into());
                    }
                    continue;
                }
            }
            cfg.extra.push_str(line);
            cfg.extra.push('\n');
        }
        cfg.base = origin(values.get(URL).ok_or(invalid)?)?;
        cfg.device = values.get(DEVICE).ok_or(invalid)?.to_string();
        if !valid_device(&cfg.device) {
            return Err(invalid.into());
        }
        cfg.system = values.get(SYSTEM) != Some(&"0");
        cfg.health = values.get(HEALTH).map(|v| *v == "1");
        Ok(cfg)
    }

    fn render(&self) -> String {
        let mut text = format!(
            "{}{URL}={}\n{DEVICE}={}\n{SYSTEM}={}\n",
            self.extra,
            self.base,
            self.device,
            u8::from(self.system)
        );
        if let Some(health) = self.health {
            text += &format!("{HEALTH}={}\n", u8::from(health));
        }
        text
    }

    fn set_system(&mut self, on: bool) {
        self.system = on;
        // Drop a local opt-in with the report it needs, but keep an opt-out.
        if !on && self.health == Some(true) {
            self.health = None;
        }
    }

    /// Whether checks run, given the setting published in the dashboard.
    fn checks(&self, panel: bool) -> bool {
        self.system && self.health.unwrap_or(panel)
    }

    /// Confirm access and return whether the dashboard turns on health checks.
    async fn check(&self, client: &Client, dir: &Dir) -> std::result::Result<bool, Problem> {
        if self.device.is_empty() {
            return Err(Problem::Unconfigured);
        }
        let Ok(token) = dir.token(&token_name(&self.base, &self.device)) else {
            return Err(Problem::Unpaired);
        };
        // Unlike /plan and /claim, /packages never reserves work or offers an update.
        Err(
            match client
                .get(format!("{}/v1/devices/{}/packages", self.base, self.device))
                .header(
                    "X-PackMesh-Platform",
                    super::platform().map_err(|_| Problem::System)?.as_str(),
                )
                .bearer_auth(token)
                .send()
                .await
            {
                Ok(r) => match r.status() {
                    StatusCode::OK => {
                        // Servers before 0.13.1 send no header.
                        let panel = r
                            .headers()
                            .get(packmesh::SECURITY_CHECKS_HEADER)
                            .is_some_and(|v| v == "1");
                        if super::response::<super::Packages>(r).await.is_ok() {
                            return Ok(panel);
                        }
                        Problem::Server
                    }
                    StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => Problem::Denied,
                    StatusCode::NOT_FOUND => Problem::NotFound,
                    _ => Problem::Server,
                },
                Err(e) if e.is_timeout() => Problem::Timeout,
                Err(_) => Problem::Network,
            },
        )
    }

    async fn status(&self, client: &Client, dir: &Dir) -> (&'static str, bool, bool) {
        match self.check(client, dir).await {
            Ok(panel) => ("Połączono · dostęp potwierdzony", true, panel),
            Err(problem) => (problem.label(), false, false),
        }
    }
}

fn ask(prompt: &str) -> Result<String> {
    print!("{prompt} ");
    io::stdout().flush()?;
    let mut line = String::new();
    if io::stdin().read_line(&mut line)? == 0 {
        return Err("Koniec sesji".into());
    }
    Ok(line.trim().to_owned())
}
fn confirm(prompt: &str) -> Result<bool> {
    Ok(ask(&format!("{prompt} [t/N]"))?.eq_ignore_ascii_case("t"))
}
pub(super) fn report_options(
    saved: Option<&str>,
    base: &str,
    device: &str,
) -> Result<(bool, Option<bool>)> {
    let system = std::env::var(SYSTEM).as_deref() != Ok("0");
    let health = std::env::var_os(HEALTH).map(|v| v == "1");
    if let Some(text) = saved {
        let cfg = Settings::parse(Some(text))
            .map_err(|_| "unsupported agent.env; check settings before provisioning")?;
        if cfg.base != base || cfg.device != device {
            return Err("agent.env already targets a different server or device".into());
        }
        // The installer does not source agent.env. Never override an explicit opt-out.
        return Ok((
            system && cfg.system,
            if health == Some(false) {
                health
            } else {
                cfg.health
            },
        ));
    }
    Ok((system, health))
}

fn uid() -> io::Result<u32> {
    Ok(std::fs::metadata("/proc/self")?.uid())
}

/// The runtime directory to use instead of `current`, which `su` keeps from the
/// previous user. None leaves the environment alone.
fn runtime_dir(current: Option<&Path>, own: PathBuf, uid: u32) -> Option<PathBuf> {
    let owned = |p: &Path| std::fs::metadata(p).is_ok_and(|m| m.uid() == uid);
    (!current.is_some_and(owned) && owned(&own)).then_some(own)
}

fn systemctl() -> Command {
    user_manager("systemctl")
}

fn user_manager(program: &str) -> Command {
    let mut cmd = Command::new(program);
    cmd.arg("--user");
    let current = std::env::var_os("XDG_RUNTIME_DIR").map(PathBuf::from);
    if let Ok(uid) = uid()
        && let Some(dir) = runtime_dir(current.as_deref(), format!("/run/user/{uid}").into(), uid)
    {
        cmd.env(
            "DBUS_SESSION_BUS_ADDRESS",
            format!("unix:path={}/bus", dir.display()),
        )
        .env("XDG_RUNTIME_DIR", dir);
    }
    cmd
}

/// Whether the timer survives sign-out. None without systemd-logind.
fn linger() -> Option<bool> {
    let out = Command::new("loginctl")
        .args(["show-user", &uid().ok()?.to_string()])
        .args(["--property=Linger", "--value"])
        .output()
        .ok()?;
    // Fails for a user who is neither signed in nor lingering.
    Some(out.status.success() && out.stdout.trim_ascii() == b"yes")
}

/// Start the tray icon once after an installation or update. Otherwise it would
/// appear only at the next sign-in. The app itself respects the user's opt-out.
pub(super) fn show_tray(dir: &super::files::Dir) {
    const APP: &str = "/usr/bin/packmesh-gui";
    let version = env!("CARGO_PKG_VERSION");
    let desktop = || {
        systemctl()
            .args(["--quiet", "is-active", "graphical-session.target"])
            // `poll` prints JSON, so nothing else may write to its output.
            .stdout(std::process::Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
    };
    if dir.token("tray").is_ok_and(|v| v == version)
        || !std::path::Path::new(APP).exists()
        || !desktop()
        // Record first: a failing start must not repeat on every poll.
        || dir.replace("tray", version.as_bytes()).is_err()
    {
        return;
    }
    // A unit of its own, because systemd ends this service's processes with it.
    let _ = user_manager("systemd-run")
        .args(["--quiet", "--collect", APP, "--tray-auto"])
        .stdout(std::process::Stdio::null())
        .status();
}

pub(super) fn enable_timer() -> Result<()> {
    let run = |args: &[&str]| systemctl().args(args).arg(TIMER).output();
    if !run(&["enable", "--now"])?.status.success() {
        return Err("could not enable and start packmesh-agent.timer. \
            Sign in directly as this user or run packmesh-setup again"
            .into());
    }
    for (check, expected) in [("is-enabled", "enabled"), ("is-active", "active")] {
        let out = run(&[check])?;
        if !out.status.success() || out.stdout.trim_ascii() != expected.as_bytes() {
            return Err(format!("{TIMER} is not {expected}").into());
        }
    }
    Ok(())
}

fn timer() -> &'static str {
    match systemctl().args(["is-active", TIMER]).output() {
        Ok(out) => match out.stdout.trim_ascii() {
            b"active" => "aktywny",
            b"inactive" => "nieaktywny",
            b"failed" => "błąd",
            _ => "niedostępny",
        },
        Err(_) => "niedostępny",
    }
}

const GREEN: &str = "32";
const YELLOW: &str = "33";
const RED: &str = "31";
const DIM: &str = "2";
const TITLE: &str = "1;36";

fn paint(color: bool, style: &str, text: &str) -> String {
    if color && !text.is_empty() {
        format!("\x1b[{style}m{text}\x1b[0m")
    } else {
        text.to_owned()
    }
}

/// A titled frame. Each row is a label, a colour for its status dot and a value.
/// Every character used here is one column wide.
fn frame(color: bool, title: &str, rows: &[(String, Option<&str>, String)]) -> String {
    const INNER: usize = 68;
    const LABEL: usize = 24;
    let line = |text: &str| paint(color, DIM, text);
    let mut out = format!(
        "  {} {} {}\n",
        line("╭─"),
        paint(color, "1", title),
        line(&format!(
            "{}╮",
            "─".repeat(INNER - title.chars().count() - 3)
        ))
    );
    for (label, dot, value) in rows {
        let mark = match dot {
            Some(DIM) => "○",
            Some(_) => "●",
            None => " ",
        };
        // Long server addresses must not break the frame.
        let room = INNER - LABEL - 5;
        let mut text: String = value.chars().take(room).collect();
        if value.chars().count() > room {
            text.pop();
            text.push('…');
        }
        out += &format!(
            "  {}  {label:<LABEL$}{} {text:<room$} {}\n",
            line("│"),
            paint(color, dot.unwrap_or(DIM), mark),
            line("│")
        );
    }
    out + &format!("  {}\n", line(&format!("╰{}╯", "─".repeat(INNER))))
}

struct Screen<'a> {
    platform: &'a str,
    cfg: &'a Settings,
    status: &'a str,
    connected: bool,
    panel: bool,
    timer: &'a str,
    linger: Option<bool>,
    notice: std::result::Result<&'a str, &'a str>,
}

impl Screen<'_> {
    fn render(&self, color: bool) -> String {
        let cfg = self.cfg;
        let row = |label: &str, dot, value: &str| (label.to_owned(), dot, value.to_owned());
        let state = |on| Some(if on { GREEN } else { RED });
        let mut rows = vec![
            row("Połączenie", state(self.connected), self.status),
            row("Timer", state(self.timer == "aktywny"), self.timer),
        ];
        if let Some(on) = self.linger {
            rows.push(row(
                "Po wylogowaniu",
                Some(if on { GREEN } else { YELLOW }),
                if on {
                    "działa dalej"
                } else {
                    "zatrzymuje się"
                },
            ));
        }
        rows.push(row("Platforma", None, self.platform));
        if !cfg.device.is_empty() {
            rows.push(row("Serwer", None, &cfg.base));
            rows.push(row("Urządzenie", None, &cfg.device));
        }
        let mut out = format!(
            "\n  {} {}\n\n",
            paint(color, TITLE, "PackMesh Agent"),
            paint(color, DIM, env!("CARGO_PKG_VERSION"))
        );
        out += &frame(color, "Stan", &rows);

        let choice = |on| Some(if on { GREEN } else { DIM });
        let yes = |on| if on { "tak" } else { "nie" };
        let mut rows = vec![row("[1] Serwer i parowanie", None, "")];
        if !cfg.device.is_empty() {
            let checks = cfg.checks(self.panel);
            let source = if cfg.health.is_none() {
                "ustawienie z panelu"
            } else {
                "ustawienie lokalne"
            };
            rows.extend([
                row("[2] Raport systemu", choice(cfg.system), yes(cfg.system)),
                row(
                    "[3] Stan aktualizacji",
                    choice(checks),
                    &format!("{} · {source}", yes(checks)),
                ),
                row("[4] Włącz timer", None, ""),
                row("[5] Wyłącz timer", None, ""),
                row(
                    "[6] Zaufaj serwerowi",
                    None,
                    "centralne aktualizacje systemu",
                ),
            ]);
        }
        if let Some(on) = self.linger {
            rows.push(row("[7] Po wylogowaniu", choice(on), yes(on)));
        }
        out += &frame(color, "Ustawienia", &rows);
        out += &format!("\n  {}\n\n", paint(color, DIM, "[r] Odśwież   [q] Wyjdź"));
        match self.notice {
            Ok("") => {}
            Ok(text) => out += &format!("  {}\n\n", paint(color, GREEN, &format!("✓ {text}"))),
            Err(text) => out += &format!("  {}\n\n", paint(color, YELLOW, &format!("! {text}"))),
        }
        out
    }
}

pub async fn session(client: &Client) -> Result<()> {
    if !io::stdin().is_terminal() || !io::stdout().is_terminal() || !io::stderr().is_terminal() {
        return Err(super::USAGE.into());
    }
    if std::fs::metadata("/proc/self")?.uid() == 0 {
        return Err("Uruchom bez sudo".into());
    }
    let dir = Dir::config(true)?;
    let mut saved = dir.settings()?;
    let mut cfg = Settings::parse(saved.as_deref())?;
    println!("Sprawdzam połączenie z serwerem…");
    let (mut status, mut connected, mut panel) = cfg.status(client, &dir).await;
    let mut notice = Ok("");
    let color = std::env::var_os("NO_COLOR").is_none_or(|v| v.is_empty())
        && std::env::var_os("TERM").is_none_or(|v| v != "dumb");
    loop {
        let screen = Screen {
            platform: super::platform()?.as_str(),
            cfg: &cfg,
            status,
            connected,
            panel,
            timer: timer(),
            linger: linger(),
            notice,
        };
        print!("\x1b[2J\x1b[H{}", screen.render(color));
        let choice = ask("Wybór ›")?;
        notice = Ok("");
        match choice.as_str() {
            "q" | "Q" => return Ok(()),
            "r" | "R" => {}
            "1" => {
                let url = ask("Adres HTTPS (Enter anuluje):")?;
                if url.is_empty() {
                    continue;
                }
                let Ok(base) = origin(&url) else {
                    notice = Err("Nieprawidłowy adres serwera.");
                    continue;
                };
                let device = ask("Identyfikator urządzenia:")?;
                if !valid_device(&device) {
                    notice = Err("Nieprawidłowy identyfikator.");
                    continue;
                }
                println!(
                    "{base} / {device}\nTimer będzie raportować pełną listę pakietów. Tryb Auto może instalować pakiety."
                );
                if !confirm("Użyć tej konfiguracji?")? {
                    continue;
                }
                let candidate = Settings {
                    base,
                    device,
                    ..Settings::default()
                };
                if let Err(reason) = candidate.check(client, &dir).await {
                    println!("{}", reason.label());
                    if !confirm("Nie potwierdzono dostępu. Sparować kodem z panelu?")? {
                        continue;
                    }
                    if remote(
                        client,
                        &[
                            "pair".into(),
                            candidate.base.clone(),
                            candidate.device.clone(),
                        ],
                    )
                    .await
                    .is_err()
                    {
                        notice = Err("Parowanie nie powiodło się. Sprawdź adres i kod.");
                        continue;
                    }
                }
                cfg.base = candidate.base;
                cfg.device = candidate.device;
            }
            _ if cfg.device.is_empty() && choice != "7" => continue,
            "2" => {
                if !confirm(
                    "Zmienić raport systemu? Bez niego kontrola aktualizacji nie działa. Lista pakietów jest zawsze wysyłana.",
                )? {
                    continue;
                }
                cfg.set_system(!cfg.system);
            }
            "3" => {
                if !cfg.system {
                    notice = Err("Najpierw włącz raport systemu.");
                    continue;
                }
                println!(
                    "Po włączeniu agent może wykonywać dodatkowe zapytania sieciowe. Wybór lokalny ma pierwszeństwo przed panelem."
                );
                cfg.health =
                    match ask("[t] włącz  [n] wyłącz  [p] według panelu  (Enter anuluje):")?
                        .as_str()
                    {
                        "t" | "T" => Some(true),
                        "n" | "N" => Some(false),
                        "p" | "P" => None,
                        _ => continue,
                    };
            }
            "4" | "5" => {
                let enable = choice == "4";
                if !confirm(if enable {
                    "Włączyć automatyczne raportowanie i działania zgodne z profilem?"
                } else {
                    "Wyłączyć timer? Trwająca operacja nie zostanie przerwana."
                })? {
                    continue;
                }
                let writer = Dir::config(false)?;
                writer.lock()?;
                if writer.settings()? != saved {
                    return Err("Konfiguracja uległa zmianie. Odśwież panel.".into());
                }
                let ok = systemctl()
                    .args([if enable { "enable" } else { "disable" }, "--now", TIMER])
                    .status()
                    .is_ok_and(|s| s.success());
                notice = if ok {
                    Ok("Zmieniono ustawienie timera.")
                } else {
                    Err("Nie udało się zmienić timera.")
                };
                continue;
            }
            "6" => {
                notice = if remote(
                    client,
                    &[
                        "trust-rollouts".into(),
                        cfg.base.clone(),
                        cfg.device.clone(),
                    ],
                )
                .await
                .is_ok()
                {
                    Ok("Potwierdzono klucz serwera.")
                } else {
                    Err("Nie zmieniono zaufania. Sprawdź HTTPS, parowanie i lokalne zasady.")
                };
                continue;
            }
            "7" => {
                let Some(on) = linger() else { continue };
                if !confirm(if on {
                    "Zatrzymywać timer po wylogowaniu?"
                } else {
                    "Raportować także po wylogowaniu? Zalecane na serwerach."
                })? {
                    continue;
                }
                let ok = Command::new("loginctl")
                    .arg(if on {
                        "disable-linger"
                    } else {
                        "enable-linger"
                    })
                    .arg(uid()?.to_string())
                    .status()
                    .is_ok_and(|s| s.success());
                notice = if ok {
                    Ok("Zmieniono działanie po wylogowaniu.")
                } else {
                    Err("Nie udało się zmienić działania po wylogowaniu.")
                };
                continue;
            }
            _ => continue,
        }
        if matches!(choice.as_str(), "1" | "2" | "3") {
            let writer = Dir::config(false)?;
            writer.lock()?;
            if writer.settings()? != saved {
                return Err("Plik zmienił się w trakcie sesji. Uruchom panel ponownie.".into());
            }
            writer.replace("agent.env", cfg.render().as_bytes())?;
            notice = Ok("Zapisano. Zmiany obowiązują od następnego uruchomienia usługi.");
        }
        saved = dir.settings()?;
        cfg = Settings::parse(saved.as_deref())?;
        (status, connected, panel) = cfg.status(client, &dir).await;
    }
}

// Optional tools behind the health checks. Paths match what the checks execute.
fn missing_tools(apt: bool, exists: impl Fn(&str) -> bool) -> Vec<&'static str> {
    let tools: &[(&str, &str)] = if apt {
        &[(
            "/usr/lib/python3/dist-packages/apt/__init__.py",
            "python3-apt",
        )]
    } else {
        &[
            ("/usr/bin/checkupdates", "pacman-contrib"),
            ("/usr/bin/fakeroot", "fakeroot"),
            ("/usr/bin/arch-audit", "arch-audit"),
        ]
    };
    tools
        .iter()
        .filter(|(path, _)| !exists(path))
        .map(|(_, package)| *package)
        .collect()
}

// Result and Unix time of the last finished service run, or None if it never ran.
fn last_run(text: &str) -> Option<(bool, u64)> {
    let field = |key: &str| text.lines().find_map(|l| l.strip_prefix(key));
    let at = field("ExecMainExitTimestamp=@")?.parse().ok()?;
    Some((field("Result=")? == "success", at))
}

/// Machine-readable state for the desktop app. Read-only and never prints the token.
pub async fn status_json(client: &Client) -> Result<()> {
    let platform = super::platform()?;
    let (cfg, access) = match Dir::config(false) {
        Ok(dir) => {
            let cfg = Settings::parse(dir.settings()?.as_deref())?;
            let access = cfg.check(client, &dir).await;
            (cfg, access)
        }
        // A missing directory is a fresh install; unsafe permissions must stay an error.
        Err(e) => {
            let home = std::env::var_os("HOME").ok_or("HOME required")?;
            if Path::new(&home).join(".config/packmesh").try_exists()? {
                return Err(e);
            }
            (Settings::parse(None)?, Err(Problem::Unconfigured))
        }
    };
    let query = |args: &[&str]| {
        systemctl()
            .args(args)
            .output()
            .map(|out| String::from_utf8_lossy(&out.stdout).trim().to_owned())
            .unwrap_or_default()
    };
    let run = last_run(&query(&[
        "show",
        "packmesh-agent.service",
        "--timestamp=unix",
        "--property=Result,ExecMainExitTimestamp",
    ]));
    println!(
        "{}",
        serde_json::json!({
            "version": env!("CARGO_PKG_VERSION"),
            "platform": platform.as_str(),
            "server": cfg.base,
            "device": cfg.device,
            "problem": access.err(),
            "polling": query(&["is-active", TIMER]) == "active",
            "configurable": true,
            "report_system": cfg.system,
            "report_health": cfg.checks(access.unwrap_or(false)),
            "health_local": cfg.health,
            "missing_tools": missing_tools(platform.is_apt(), |p| Path::new(p).exists()),
            "last_run_ok": run.map(|r| r.0),
            "last_run": run.map(|r| r.1),
        })
    );
    Ok(())
}

/// Change one local setting without a terminal: `configure system|health|timer on|off`.
/// `configure health panel` drops the local choice and follows the dashboard.
pub async fn configure(key: &str, value: &str) -> Result<()> {
    if std::fs::metadata("/proc/self")?.uid() == 0 {
        return Err("run without sudo".into());
    }
    let on = match value {
        "on" => true,
        "off" => false,
        "panel" if key == "health" => false,
        _ => return Err(super::USAGE.into()),
    };
    let dir = Dir::config(false).map_err(|_| "not configured or unsafe config directory")?;
    dir.lock_for_poll().await?;
    let saved = dir.settings()?.ok_or("not configured")?;
    let mut cfg = Settings::parse(Some(&saved))?;
    match key {
        "timer" if on => {
            // The first poll takes the same lock.
            drop(dir);
            return enable_timer();
        }
        "timer" => {
            let ok = systemctl()
                .args(["disable", "--now", TIMER])
                .output()?
                .status
                .success();
            return if ok {
                Ok(())
            } else {
                Err("could not disable packmesh-agent.timer".into())
            };
        }
        "system" => cfg.set_system(on),
        "health" if on && !cfg.system => return Err("enable system reporting first".into()),
        "health" => cfg.health = (value != "panel").then_some(on),
        _ => return Err(super::USAGE.into()),
    }
    dir.replace("agent.env", cfg.render().as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_stay_aligned_and_plain_without_color() {
        let cfg = Settings {
            base: format!("https://{}.example.org", "a".repeat(80)),
            device: "docker".into(),
            system: true,
            ..Settings::default()
        };
        let screen = Screen {
            platform: "ubuntu",
            cfg: &cfg,
            status: "Połączono · dostęp potwierdzony",
            connected: true,
            panel: false,
            timer: "nieaktywny",
            linger: Some(false),
            notice: Err("Nie udało się zmienić timera."),
        };
        let plain = screen.render(false);
        assert!(!plain.contains('\x1b'));
        let framed: Vec<_> = plain
            .lines()
            .filter(|l| l.trim_start().starts_with(['╭', '│', '╰']))
            .collect();
        assert_eq!(framed.len(), 6 + 7 + 4);
        assert!(framed.iter().all(|l| l.chars().count() == 72), "{plain}");
        assert!(plain.contains('…') && plain.contains("zatrzymuje się"));

        // Colours must not change the text.
        let mut colored = screen.render(true);
        while let Some(start) = colored.find('\x1b') {
            let end = start + colored[start..].find('m').unwrap();
            colored.replace_range(start..=end, "");
        }
        assert_eq!(colored, plain);
    }

    #[test]
    fn a_runtime_directory_kept_by_su_is_replaced() {
        let own = tempfile::tempdir().unwrap();
        let uid = uid().unwrap();
        let find = |current: Option<&str>, uid| {
            runtime_dir(current.map(Path::new), own.path().into(), uid)
        };
        assert_eq!(find(Some("/nonexistent"), uid).as_deref(), Some(own.path()));
        assert_eq!(find(None, uid).as_deref(), Some(own.path()));
        assert_eq!(find(own.path().to_str(), uid), None);
        // Another user's directory is never adopted.
        assert_eq!(find(None, uid + 1), None);
    }

    #[test]
    fn last_run_needs_a_finished_service() {
        assert_eq!(
            last_run("Result=success\nExecMainExitTimestamp=@17"),
            Some((true, 17))
        );
        assert_eq!(
            last_run("ExecMainExitTimestamp=@17\nResult=exit-code"),
            Some((false, 17))
        );
        assert_eq!(last_run("Result=success\nExecMainExitTimestamp="), None);
        assert_eq!(last_run(""), None);
    }

    #[test]
    fn missing_tools_are_named_by_package() {
        assert_eq!(
            missing_tools(false, |p| p == "/usr/bin/fakeroot"),
            ["pacman-contrib", "arch-audit"]
        );
        assert_eq!(missing_tools(true, |_| false), ["python3-apt"]);
        assert!(missing_tools(true, |_| true).is_empty());
    }
}
