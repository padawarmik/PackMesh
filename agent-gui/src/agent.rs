//! Runs the installed agent. The app itself never reads the token or edits settings.
use crate::{i18n::t, model::Status};
use std::{
    io::Write,
    path::PathBuf,
    process::{Command, Stdio},
};

pub type Result<T> = std::result::Result<T, String>;

fn program() -> PathBuf {
    #[cfg(debug_assertions)]
    if let Some(path) = std::env::var_os("PACKMESH_TEST_AGENT") {
        return path.into();
    }
    let name = if cfg!(windows) {
        "packmesh-agent.exe"
    } else {
        "packmesh-agent"
    };
    std::env::current_exe()
        .unwrap_or_default()
        .with_file_name(name)
}

pub fn command(program: PathBuf) -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
    }
    cmd
}

fn run(args: &[&str], envs: &[(&str, &str)], input: Option<&str>) -> Result<Vec<u8>> {
    let missing = |_| {
        t(
            "Nie można uruchomić packmesh-agent.",
            "Cannot run packmesh-agent.",
        )
        .to_owned()
    };
    let mut child = command(program())
        .args(args)
        .envs(envs.iter().copied())
        .stdin(if input.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(missing)?;
    if let (Some(text), Some(mut stdin)) = (input, child.stdin.take()) {
        // The agent may reject the arguments before reading; its status tells.
        let _ = writeln!(stdin, "{text}");
    }
    let out = child.wait_with_output().map_err(missing)?;
    if out.status.success() {
        return Ok(out.stdout);
    }
    let text = String::from_utf8_lossy(&out.stderr);
    let line = text
        .lines()
        .rev()
        .find(|l| !l.trim().is_empty())
        .unwrap_or("");
    let line = line.trim_start_matches("Error: ").trim_matches('"');
    Err(line.chars().take(300).collect())
}

pub fn status() -> Result<Status> {
    let out = run(&["status"], &[], None)?;
    serde_json::from_slice(&out).map_err(|_| {
        t(
            "Zainstalowany agent jest za stary. Zaktualizuj pakiet.",
            "The installed agent is too old. Upgrade the package.",
        )
        .into()
    })
}

/// `value` is `on`, `off` or, for health checks, `panel`.
pub fn set(key: &str, value: &str) -> Result<()> {
    run(&["configure", key, value], &[], None).map(drop)
}

/// Ask Windows for administrator approval, then let the installer change its own policy.
pub fn set_panel_winget(on: bool) -> Result<()> {
    let state = if on { "on" } else { "off" };
    let _ = command(r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe".into())
        .args(["-NoLogo", "-NoProfile", "-NonInteractive", "-Command"])
        .arg(
            "Start-Process -FilePath $env:PACKMESH_INSTALLER \
             -ArgumentList 'panel-winget', $env:PACKMESH_STATE \
             -Verb RunAs -WindowStyle Hidden -Wait",
        )
        .env(
            "PACKMESH_INSTALLER",
            program().with_file_name("packmesh-installer.exe"),
        )
        .env("PACKMESH_STATE", state)
        .status();
    // The policy itself is the only reliable result: the prompt may be declined.
    if status()?.panel_winget == Some(on) {
        Ok(())
    } else {
        Err(t(
            "brak zgody administratora. Nic nie zmieniono.",
            "administrator approval was not given. Nothing changed.",
        )
        .into())
    }
}

/// Report now. Without `--apply` the agent installs and removes nothing.
pub fn sync(s: &Status) -> Result<()> {
    let flag = |on| if on { "1" } else { "0" };
    // Manual syncs take the report settings from the environment, as the service does.
    let mut envs = vec![("PACKMESH_REPORT_SYSTEM", flag(s.report_system))];
    // Without a local choice the agent follows the dashboard.
    if let Some(on) = s.health_local {
        envs.push(("PACKMESH_REPORT_HEALTH", flag(on)));
    }
    run(&["sync", &s.server, &s.device], &envs, None).map(drop)
}

/// Pair, send the first report and enable the timer. The code goes through stdin only.
pub fn pair(server: &str, device: &str, code: &str) -> Result<()> {
    run(&["provision", server, device], &[], Some(code))
        .map(drop)
        .map_err(|e| {
            if e.contains("401") {
                t(
                    "kod jest nieprawidłowy lub wygasł. Wygeneruj nowy w panelu.",
                    "the code is invalid or expired. Generate a new one in the dashboard.",
                )
                .into()
            } else {
                e
            }
        })
}
