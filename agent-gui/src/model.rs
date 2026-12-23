//! Agent state and the advice derived from it. No I/O.
use crate::i18n::t;
use serde::Deserialize;

/// Output of `packmesh-agent status`.
#[derive(Clone, Default, Deserialize)]
#[serde(default)]
pub struct Status {
    pub version: String,
    pub platform: String,
    pub server: String,
    pub device: String,
    pub problem: Option<String>,
    pub polling: bool,
    pub configurable: bool,
    pub report_system: bool,
    /// Whether checks run, from the local choice or the dashboard.
    pub report_health: bool,
    /// Local choice. None follows the dashboard.
    pub health_local: Option<bool>,
    pub missing_tools: Vec<String>,
    /// Windows: whether the dashboard may install any WinGet package. None elsewhere.
    pub panel_winget: Option<bool>,
    pub last_run_ok: Option<bool>,
    pub last_run: Option<u64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Tone {
    Ok,
    Unknown,
    Warning,
    Error,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fix {
    Pair,
    Set(&'static str),
}

pub struct Issue {
    pub tone: Tone,
    pub title: &'static str,
    pub detail: &'static str,
    /// A command the user reviews and runs in a terminal.
    pub command: Option<String>,
    pub fix: Option<Fix>,
}

pub fn issues(s: &Status) -> Vec<Issue> {
    let mut list = Vec::new();
    let mut add = |tone, title, detail, command, fix| {
        list.push(Issue {
            tone,
            title,
            detail,
            command,
            fix,
        })
    };
    let windows = s.platform == "windows";
    if let Some(problem) = s.problem.as_deref() {
        let pair = s.configurable.then_some(Fix::Pair);
        let (title, detail, fix) = match problem {
            "unconfigured" | "unpaired" => (
                t("Sparuj urządzenie", "Pair this device"),
                if windows {
                    t(
                        "Wygeneruj kod w panelu i uruchom install.ps1 w zwykłym terminalu.",
                        "Generate a code in the dashboard and run install.ps1 in a regular terminal.",
                    )
                } else {
                    t(
                        "Wygeneruj kod w panelu, na stronie urządzenia, i wpisz go poniżej.",
                        "Generate a code on the device page in the dashboard and enter it below.",
                    )
                },
                pair,
            ),
            "denied" => (
                t(
                    "Serwer odrzucił urządzenie",
                    "The server rejected this device",
                ),
                t(
                    "Parowanie wygasło lub zostało cofnięte. Potrzebny jest nowy kod.",
                    "Pairing expired or was revoked. A new code is needed.",
                ),
                pair,
            ),
            "not_found" => (
                t(
                    "Nie ma tego urządzenia w panelu",
                    "Device not found in the dashboard",
                ),
                t(
                    "Dodaj je w panelu albo sprawdź identyfikator.",
                    "Add it in the dashboard or check its ID.",
                ),
                None,
            ),
            "timeout" | "network" => (
                t("Brak połączenia z serwerem", "Cannot reach the server"),
                t(
                    "Sprawdź sieć, VPN i adres serwera.",
                    "Check the network, VPN and server address.",
                ),
                None,
            ),
            _ => (
                t(
                    "Serwer odpowiada nieprawidłowo",
                    "Unexpected server response",
                ),
                t(
                    "Sprawdź stan serwera PackMesh.",
                    "Check the PackMesh server.",
                ),
                None,
            ),
        };
        add(Tone::Error, title, detail, None, fix);
        if matches!(problem, "unconfigured" | "unpaired") {
            return list;
        }
    }
    if !s.polling {
        add(
            Tone::Error,
            t(
                "Automatyczna synchronizacja jest wyłączona",
                "Background sync is off",
            ),
            if windows {
                t(
                    "Włącz zadanie PackMeshPoll w Harmonogramie zadań.",
                    "Enable the PackMeshPoll task in Task Scheduler.",
                )
            } else {
                t(
                    "Urządzenie nie wysyła raportów ani nie odbiera zmian.",
                    "The device sends no reports and receives no changes.",
                )
            },
            None,
            s.configurable.then_some(Fix::Set("timer")),
        );
    }
    // A broken connection already explains a failed run.
    if s.last_run_ok == Some(false) && s.problem.is_none() {
        add(
            Tone::Warning,
            t(
                "Ostatnia synchronizacja nie powiodła się",
                "The last sync failed",
            ),
            if windows {
                t(
                    "Sprawdź historię zadania PackMeshPoll i historię w panelu.",
                    "Check the PackMeshPoll task history and the dashboard history.",
                )
            } else {
                t("Sprawdź dziennik usługi:", "Check the service log:")
            },
            (!windows).then(|| "journalctl --user -u packmesh-agent.service -n 30".into()),
            None,
        );
    }
    if !s.report_system {
        add(
            Tone::Warning,
            t("Raport systemu jest wyłączony", "System report is off"),
            t(
                "Panel nie widzi systemu, kernela ani stanu bezpieczeństwa.",
                "The dashboard cannot see the OS, kernel or security state.",
            ),
            None,
            s.configurable.then_some(Fix::Set("system")),
        );
    } else if !s.report_health {
        add(
            Tone::Warning,
            t(
                "Kontrola bezpieczeństwa jest wyłączona",
                "Security checks are off",
            ),
            t(
                "Włącz ją, aby panel pokazywał aktualizacje i podatności. Na Arch korzysta z sieci.",
                "Turn them on to see updates and vulnerabilities in the dashboard. Uses the network on Arch.",
            ),
            None,
            s.configurable.then_some(Fix::Set("health")),
        );
    }
    // Package names come from the agent's fixed list, never from the server.
    if s.report_health && !s.missing_tools.is_empty() {
        let install = if s.platform == "arch" {
            "sudo pacman -S --needed"
        } else {
            "sudo apt install"
        };
        add(
            Tone::Warning,
            t(
                "Brakuje narzędzi do kontroli",
                "Security check tools are missing",
            ),
            t("Zainstaluj je w terminalu:", "Install them in a terminal:"),
            Some(format!("{install} {}", s.missing_tools.join(" "))),
            None,
        );
    }
    list
}

pub fn tone(status: Option<&Status>) -> Tone {
    status.map_or(Tone::Unknown, |s| {
        issues(s).iter().map(|i| i.tone).max().unwrap_or(Tone::Ok)
    })
}

pub fn summary(tone: Tone) -> &'static str {
    match tone {
        Tone::Ok => t("Wszystko działa", "Everything works"),
        Tone::Unknown => t("Sprawdzam…", "Checking…"),
        Tone::Warning => t("Wymaga konfiguracji", "Needs configuration"),
        Tone::Error => t("Wymaga uwagi", "Needs attention"),
    }
}

/// Dashboard page of this device.
pub fn dashboard(s: &Status) -> Option<String> {
    let web = s.server.starts_with("https://") || s.server.starts_with("http://");
    (web && !s.device.is_empty()).then(|| format!("{}/#device/{}", s.server, s.device))
}

pub fn ago(now: u64, then: u64) -> String {
    let secs = now.saturating_sub(then);
    match secs {
        0..60 => t("przed chwilą", "just now").into(),
        60..3600 => format!("{} min {}", secs / 60, t("temu", "ago")),
        3600..86400 => format!("{} {}", secs / 3600, t("godz. temu", "h ago")),
        _ => format!("{} {}", secs / 86400, t("dni temu", "days ago")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn healthy(platform: &str) -> Status {
        Status {
            platform: platform.into(),
            server: "https://mesh.example.org".into(),
            device: "lab".into(),
            polling: true,
            configurable: platform != "windows",
            report_system: true,
            report_health: true,
            last_run_ok: Some(true),
            ..Status::default()
        }
    }

    #[test]
    fn healthy_agents_have_nothing_to_do() {
        for platform in ["arch", "debian", "windows"] {
            assert!(issues(&healthy(platform)).is_empty());
            assert_eq!(tone(Some(&healthy(platform))), Tone::Ok);
        }
        assert_eq!(tone(None), Tone::Unknown);
    }

    #[test]
    fn unpaired_agents_only_ask_for_pairing() {
        for problem in ["unconfigured", "unpaired"] {
            let list = issues(&Status {
                problem: Some(problem.into()),
                configurable: true,
                ..Status::default()
            });
            assert_eq!(list.len(), 1);
            assert_eq!(list[0].fix, Some(Fix::Pair));
        }
    }

    #[test]
    fn disabled_checks_and_missing_tools_are_separate_steps() {
        let mut s = healthy("arch");
        s.missing_tools = vec!["arch-audit".into()];
        s.report_health = false;
        let list = issues(&s);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].fix, Some(Fix::Set("health")));
        s.report_health = true;
        let list = issues(&s);
        assert_eq!(
            list[0].command.as_deref(),
            Some("sudo pacman -S --needed arch-audit")
        );
        assert_eq!(tone(Some(&s)), Tone::Warning);
    }

    #[test]
    fn connection_errors_hide_the_failed_run_they_caused() {
        let mut s = healthy("arch");
        s.last_run_ok = Some(false);
        assert!(issues(&s)[0].command.is_some());
        s.problem = Some("network".into());
        assert_eq!(issues(&s).len(), 1);
        assert_eq!(tone(Some(&s)), Tone::Error);
    }

    #[test]
    fn windows_offers_no_fix_the_agent_cannot_apply() {
        let mut s = healthy("windows");
        s.polling = false;
        s.report_system = false;
        s.last_run_ok = Some(false);
        assert_eq!(issues(&s).len(), 3);
        assert!(
            issues(&s)
                .iter()
                .all(|i| i.fix.is_none() && i.command.is_none())
        );
    }

    #[test]
    fn dashboard_links_need_a_web_origin() {
        assert_eq!(
            dashboard(&healthy("arch")).as_deref(),
            Some("https://mesh.example.org/#device/lab")
        );
        let mut s = healthy("arch");
        s.server = "file:///etc/passwd".into();
        assert_eq!(dashboard(&s), None);
    }
}
