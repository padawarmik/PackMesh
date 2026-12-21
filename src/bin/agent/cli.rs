use super::{Client, Result, StatusCode, files::Dir, origin, remote, token_name, valid_device};
use std::{
    collections::BTreeMap,
    io::{self, IsTerminal, Write},
    process::Command,
};

const URL: &str = "PACKMESH_URL";
const DEVICE: &str = "PACKMESH_DEVICE";
const SYSTEM: &str = "PACKMESH_REPORT_SYSTEM";
const HEALTH: &str = "PACKMESH_REPORT_HEALTH";
const TIMER: &str = "packmesh-agent.timer";

// Only edit plain EnvironmentFile assignments. Never source the file or display unknown values.
#[derive(Default)]
struct Settings {
    base: String,
    device: String,
    system: bool,
    health: bool,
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
        cfg.health = values.get(HEALTH) == Some(&"1");
        Ok(cfg)
    }

    fn render(&self) -> String {
        format!(
            "{}{URL}={}\n{DEVICE}={}\n{SYSTEM}={}\n{HEALTH}={}\n",
            self.extra,
            self.base,
            self.device,
            u8::from(self.system),
            u8::from(self.health)
        )
    }

    async fn check(&self, client: &Client, dir: &Dir) -> std::result::Result<(), &'static str> {
        if self.device.is_empty() {
            return Err("Brak konfiguracji");
        }
        let Ok(token) = dir.token(&token_name(&self.base, &self.device)) else {
            return Err("Brak bezpiecznego pliku parowania");
        };
        // Unlike /plan and /claim, /packages never reserves work or offers an update.
        Err(
            match client
                .get(format!("{}/v1/devices/{}/packages", self.base, self.device))
                .header(
                    "X-PackMesh-Platform",
                    super::platform().map_err(|_| "Nieznany system")?.as_str(),
                )
                .bearer_auth(token)
                .send()
                .await
            {
                Ok(r) => match r.status() {
                    StatusCode::OK if super::response::<super::Packages>(r).await.is_ok() => {
                        return Ok(());
                    }
                    StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
                        "Odmowa dostępu · sprawdź parowanie"
                    }
                    StatusCode::NOT_FOUND => "Nie znaleziono urządzenia",
                    _ => "Nieprawidłowa odpowiedź serwera",
                },
                Err(e) if e.is_timeout() => "Przekroczono czas połączenia",
                Err(_) => "Błąd połączenia · sprawdź sieć i TLS",
            },
        )
    }

    async fn status(&self, client: &Client, dir: &Dir) -> &'static str {
        self.check(client, dir)
            .await
            .err()
            .unwrap_or("Połączono · dostęp potwierdzony")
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
) -> Result<(bool, bool)> {
    let system = std::env::var(SYSTEM).as_deref() != Ok("0");
    let health = std::env::var(HEALTH);
    if let Some(text) = saved {
        let cfg = Settings::parse(Some(text))
            .map_err(|_| "unsupported agent.env; check settings before provisioning")?;
        if cfg.base != base || cfg.device != device {
            return Err("agent.env already targets a different server or device".into());
        }
        // The installer does not source agent.env. Never override an explicit opt-out.
        return Ok((
            system && cfg.system,
            cfg.health && health.as_deref() != Ok("0"),
        ));
    }
    Ok((system, health.as_deref() == Ok("1")))
}

pub(super) fn enable_timer() -> Result<()> {
    let run = |args: &[&str]| {
        Command::new("systemctl")
            .arg("--user")
            .args(args)
            .arg(TIMER)
            .output()
    };
    if !run(&["enable", "--now"])?.status.success() {
        return Err("could not enable and start packmesh-agent.timer".into());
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
    match Command::new("systemctl")
        .args(["--user", "is-active", TIMER])
        .output()
    {
        Ok(out) => match out.stdout.trim_ascii() {
            b"active" => "aktywny",
            b"inactive" => "nieaktywny",
            b"failed" => "błąd",
            _ => "niedostępny",
        },
        Err(_) => "niedostępny",
    }
}

pub async fn session(client: &Client) -> Result<()> {
    use std::os::unix::fs::MetadataExt;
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
    let mut status = cfg.status(client, &dir).await;
    let mut notice = "";
    loop {
        let yes = |v| if v { "tak" } else { "nie" };
        print!(
            "\x1b[2J\x1b[H\x1b[1;36mPackMesh  {}  /  Agent\x1b[0m\n\n",
            env!("CARGO_PKG_VERSION")
        );
        println!(
            "  Platforma    {}\n  Połączenie   {status}\n  Timer        {}",
            super::platform()?.as_str(),
            timer()
        );
        println!("  Serwer       {}\n  Urządzenie   {}", cfg.base, cfg.device);
        println!("\n  [1] Serwer i urządzenie / parowanie");
        if !cfg.device.is_empty() {
            println!(
                "  [2] Raport systemu       {}\n  [3] Stan aktualizacji    {}",
                yes(cfg.system),
                yes(cfg.system && cfg.health)
            );
            println!("  [4] Włącz timer   [5] Wyłącz timer\n  [6] Zaufaj serwerowi aktualizacji");
        }
        println!("\n  [r] Odśwież   [q] Wyjdź\n\n{notice}");
        let choice = ask("Wybór ›")?;
        notice = "";
        match choice.as_str() {
            "q" | "Q" => return Ok(()),
            "r" | "R" => {}
            "1" => {
                let url = ask("Adres HTTPS (Enter anuluje):")?;
                if url.is_empty() {
                    continue;
                }
                let Ok(base) = origin(&url) else {
                    notice = "Nieprawidłowy adres serwera.";
                    continue;
                };
                let device = ask("Identyfikator urządzenia:")?;
                if !valid_device(&device) {
                    notice = "Nieprawidłowy identyfikator.";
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
                    println!("{reason}");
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
                        notice = "Parowanie nie powiodło się. Sprawdź adres i kod.";
                        continue;
                    }
                }
                cfg.base = candidate.base;
                cfg.device = candidate.device;
            }
            _ if cfg.device.is_empty() => continue,
            "2" => {
                if !confirm(
                    "Zmienić raport systemu i wyłączyć kontrolę aktualizacji? Lista pakietów jest zawsze wysyłana.",
                )? {
                    continue;
                }
                cfg.system = !cfg.system;
                cfg.health = false;
            }
            "3" => {
                if !cfg.system {
                    notice = "Najpierw włącz raport systemu.";
                    continue;
                }
                if !confirm(
                    "Zmienić kontrolę aktualizacji? Po włączeniu agent wykonuje dodatkowe zapytania sieciowe.",
                )? {
                    continue;
                }
                cfg.health = !cfg.health;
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
                let ok = Command::new("systemctl")
                    .args([
                        "--user",
                        if enable { "enable" } else { "disable" },
                        "--now",
                        TIMER,
                    ])
                    .status()
                    .is_ok_and(|s| s.success());
                notice = if ok {
                    "Zmieniono ustawienie timera."
                } else {
                    "Nie udało się zmienić timera."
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
                    "Potwierdzono klucz serwera."
                } else {
                    "Nie zmieniono zaufania. Sprawdź HTTPS, parowanie i lokalne zasady."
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
            notice = "Zapisano. Zmiany obowiązują od następnego uruchomienia usługi.";
        }
        saved = dir.settings()?;
        cfg = Settings::parse(saved.as_deref())?;
        status = cfg.status(client, &dir).await;
    }
}
