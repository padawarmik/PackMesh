use super::{Result, installer, response};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{Read, Write},
    process::{Command, Stdio},
    time::{SystemTime, UNIX_EPOCH},
};

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Job {
    id: i64,
    starts: u64,
    ends: u64,
}

#[derive(Deserialize, Serialize)]
struct Outcome {
    success: bool,
    snapshot: Option<i64>,
}

pub async fn poll(client: &reqwest::Client, endpoint: &str, token: &str) -> Result<()> {
    let claim: Option<Job> = response(
        client
            .post(format!("{endpoint}/rollouts/claim"))
            .bearer_auth(token)
            .send()
            .await?,
    )
    .await?;
    let Some(job) = claim else { return Ok(()) };
    let result = run(&job);
    let failure = Outcome {
        success: false,
        snapshot: None,
    };
    let status = client
        .post(format!("{endpoint}/rollouts/{}", job.id))
        .bearer_auth(token)
        .json(result.as_ref().unwrap_or(&failure))
        .send()
        .await?
        .status();
    if status != reqwest::StatusCode::NO_CONTENT {
        return Err("upgrade report rejected".into());
    }
    if !result?.success {
        return Err("system upgrade failed; check installer journal".into());
    }
    Ok(())
}

fn now() -> Result<u64> {
    Ok(SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs())
}
fn run(job: &Job) -> Result<Outcome> {
    if !(job.starts..job.ends).contains(&now()?) {
        return Err("outside maintenance window".into());
    }
    let socket = installer::send(&serde_json::to_vec(job)?, 7200)?;
    Ok(serde_json::from_reader(socket.take(1024))?)
}

// The socket is accessible to wheel. Never let a caller expand the local window.
use packmesh::MaintenanceWindow as Window;

fn read_window(path: &std::path::Path) -> Result<Window> {
    let window: Window = serde_json::from_slice(&fs::read(path)?)?;
    if !window.valid() {
        return Err("invalid maintenance window".into());
    }
    Ok(window)
}

pub fn local_window() -> Result<Window> {
    read_window(std::path::Path::new("/etc/packmesh/maintenance.json"))
}

fn transaction(
    job: Job,
    local: Window,
    mut clock: impl FnMut() -> Result<u64>,
    snapshot: impl FnOnce() -> Result<Option<i64>>,
    upgrade: impl FnOnce() -> Result<bool>,
) -> Result<Outcome> {
    let allowed = job.starts.max(local.starts)..job.ends.min(local.ends);
    if !allowed.contains(&clock()?) {
        return Err("outside maintenance window".into());
    }
    let snapshot = snapshot()?;
    let success = allowed.contains(&clock()?) && upgrade()?;
    Ok(Outcome { success, snapshot })
}

fn snapshot() -> Result<Option<i64>> {
    const SNAPPER: &str = "/usr/bin/snapper";
    if !fs::exists(SNAPPER)? || !fs::exists("/etc/snapper/configs/root")? {
        return Ok(None);
    }
    let output = Command::new(SNAPPER)
        .args([
            "-c",
            "root",
            "create",
            "--type",
            "single",
            "--print-number",
            "--description",
            "PackMesh pre-upgrade",
            "--cleanup-algorithm",
            "number",
        ])
        .stdin(Stdio::null())
        .output()?;
    if !output.status.success() {
        return Err("Snapper snapshot failed".into());
    }
    let id = std::str::from_utf8(&output.stdout)?.trim().parse::<i64>()?;
    if id <= 0 {
        return Err("invalid snapshot number".into());
    }
    Ok(Some(id))
}

fn pacman() -> Command {
    let mut cmd = Command::new("/usr/bin/pacman");
    cmd.args(["-Syu", "--config", "/etc/pacman.conf", "--noconfirm"])
        .stdin(Stdio::null());
    cmd
}

pub fn serve(data: &[u8], mut socket: impl Write) -> Result<()> {
    let job: Job = serde_json::from_slice(data)?;
    let local = local_window()?;
    let result = transaction(job, local, now, snapshot, || {
        Ok(pacman().status()?.success())
    })?;
    socket.write_all(&serde_json::to_vec(&result)?)?;
    if !result.success {
        return Err("system upgrade failed or window closed".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn report_only_a_valid_local_window() {
        let file = tempfile::NamedTempFile::new().unwrap();
        for (start, end, valid) in [(1, 2, true), (4, 2, false), (1, 1, false)] {
            fs::write(file.path(), format!(r#"{{"starts":{start},"ends":{end}}}"#)).unwrap();
            assert_eq!(read_window(file.path()).is_ok(), valid);
        }
    }
    fn job() -> Job {
        Job {
            id: 1,
            starts: 10,
            ends: 30,
        }
    }
    fn local() -> Window {
        Window {
            starts: 20,
            ends: 40,
        }
    }
    #[test]
    fn requires_both_windows_even_after_snapshot() {
        for time in [9, 10, 19, 30, 40] {
            assert!(transaction(job(), local(), || Ok(time), || panic!(), || panic!()).is_err());
        }
        let mut times = [20, 30].into_iter();
        let result = transaction(
            job(),
            local(),
            || Ok(times.next().unwrap()),
            || Ok(Some(7)),
            || panic!(),
        )
        .unwrap();
        assert!(!result.success);
        assert_eq!(result.snapshot, Some(7));
        assert!(
            transaction(
                job(),
                local(),
                || Ok(20),
                || Err("snapper".into()),
                || panic!()
            )
            .is_err()
        );
    }
    #[test]
    fn full_upgrade_only_with_fixed_system_config() {
        assert_eq!(pacman().get_program(), "/usr/bin/pacman");
        assert_eq!(
            pacman().get_args().collect::<Vec<_>>(),
            ["-Syu", "--config", "/etc/pacman.conf", "--noconfirm"]
        );
        assert!(serde_json::from_str::<Job>(r#"{"id":1,"starts":0,"ends":30,"args":[]}"#).is_err());
        for snapshot in [Some(7), None] {
            for ok in [true, false] {
                let result =
                    transaction(job(), local(), || Ok(20), || Ok(snapshot), || Ok(ok)).unwrap();
                assert_eq!((result.snapshot, result.success), (snapshot, ok));
            }
        }
    }
}
