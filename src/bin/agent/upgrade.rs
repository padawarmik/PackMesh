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
    #[serde(skip_serializing_if = "Option::is_none")]
    signature: Option<String>,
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
            .header("X-PackMesh-Signed-Rollout", "1")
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
        .json(result.as_ref().map_or(&failure, |(outcome, _)| outcome))
        .send()
        .await?
        .status();
    if status != reqwest::StatusCode::NO_CONTENT {
        return Err("upgrade report rejected".into());
    }
    let (outcome, reason) = result?;
    if !outcome.success {
        return Err(reason
            .unwrap_or("system upgrade failed; check installer journal".into())
            .into());
    }
    Ok(())
}

fn now() -> Result<u64> {
    Ok(SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs())
}
/// The outcome, and the reason if the upgrade failed after it had started.
fn run(job: &Job) -> Result<(Outcome, Option<String>)> {
    if !(job.starts..job.ends).contains(&now()?) {
        return Err("outside maintenance window".into());
    }
    let mut reply = Vec::new();
    installer::send(&serde_json::to_vec(job)?, 7200)?
        .take(65536)
        .read_to_end(&mut reply)?;
    answer(&String::from_utf8_lossy(&reply))
}

fn answer(reply: &str) -> Result<(Outcome, Option<String>)> {
    match reply.split_once(installer::FAILED) {
        Some(("", reason)) => Err(reason.into()),
        Some((outcome, reason)) => Ok((serde_json::from_str(outcome)?, Some(reason.into()))),
        None => Ok((serde_json::from_str(reply)?, None)),
    }
}

// The socket is accessible to wheel. Never let a caller expand the local window.
use packmesh::{MaintenancePolicy as Policy, MaintenanceWindow as Window};

fn read_window(path: &std::path::Path) -> Result<Policy> {
    let data = fs::read(path)?;
    if data.iter().find(|b| !b.is_ascii_whitespace()) != Some(&b'{') {
        return Err("invalid maintenance policy".into());
    }
    let window: Policy = serde_json::from_slice(&data)?;
    if !window.valid() {
        return Err("invalid maintenance window".into());
    }
    Ok(window)
}

fn authorize_central(
    job: &Job,
    device: &str,
    pin: &str,
    state: &std::path::Path,
    time: u64,
) -> Result<Window> {
    use ed25519_dalek::{Signature, VerifyingKey};
    if job.id <= 0 || !(job.starts..job.ends).contains(&time) || job.ends - job.starts > 86400 {
        return Err("invalid central window".into());
    }
    let mut bytes = [0; 32];
    hex::decode_to_slice(pin, &mut bytes)?;
    let key = VerifyingKey::from_bytes(&bytes)?;
    let signature = Signature::from_slice(&hex::decode(
        job.signature.as_ref().ok_or("unsigned upgrade")?,
    )?)?;
    key.verify_strict(
        &packmesh::rollout_message(device, job.id, job.starts, job.ends),
        &signature,
    )?;
    // Reserve before snapshotting. Duplicate deliveries must never start a second transaction.
    fs::create_dir_all(state)?;
    fs::File::create_new(state.join(format!("{}-{}", hex::encode(bytes), job.id)))?.sync_all()?;
    fs::File::open(state)?.sync_all()?;
    Ok(Window {
        starts: job.starts,
        ends: job.ends,
    })
}

const POLICY: &str = "/etc/packmesh/maintenance.json";

fn check_pin(device: &str, pin: &str) -> Result<()> {
    let mut bytes = [0; 32];
    hex::decode_to_slice(pin, &mut bytes)?;
    if !packmesh::valid_device(device) || ed25519_dalek::VerifyingKey::from_bytes(&bytes)?.is_weak()
    {
        return Err("invalid rollout identity".into());
    }
    Ok(())
}

fn pin_policy(path: &std::path::Path, device: &str, pin: &str) -> Result<()> {
    use std::os::unix::fs::PermissionsExt;
    check_pin(device, pin)?;
    let dir = path.parent().ok_or("missing policy directory")?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    serde_json::to_writer(
        &mut tmp,
        &Policy::Central {
            device: device.into(),
            public_key: pin.into(),
        },
    )?;
    tmp.as_file()
        .set_permissions(fs::Permissions::from_mode(0o644))?;
    tmp.as_file().sync_all()?;
    tmp.persist_noclobber(path)?;
    fs::File::open(dir)?.sync_all()?;
    Ok(())
}

// Only the explicitly elevated CLI can enroll. Never accept pins on the wheel socket.
pub fn enroll(device: &str, pin: &str) -> Result<()> {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};
    if fs::metadata("/proc/self")?.uid() != 0 {
        return Err("root required".into());
    }
    let path = std::path::Path::new(POLICY);
    let dir = path.parent().unwrap();
    if !dir.try_exists()? {
        fs::create_dir(dir)?;
        fs::set_permissions(dir, fs::Permissions::from_mode(0o755))?;
    }
    let meta = fs::symlink_metadata(dir)?;
    if !meta.is_dir() || meta.uid() != 0 || meta.mode() & 0o022 != 0 {
        return Err("unsafe policy directory".into());
    }
    pin_policy(path, device, pin)
}

pub fn offer_enrollment(base: &str, device: &str, pin: &str) -> Result<()> {
    use std::io::{self, IsTerminal};
    if !base.starts_with("https://") || !io::stdin().is_terminal() || !io::stderr().is_terminal() {
        return Err("central upgrades require interactive HTTPS enrollment".into());
    }
    check_pin(device, pin)?;
    match local_window() {
        Ok(Policy::Central {
            device: name,
            public_key,
        }) if name == device && public_key.eq_ignore_ascii_case(pin) => return Ok(()),
        _ if fs::symlink_metadata(POLICY).is_ok() => {
            return Err("existing maintenance policy preserved; review it locally".into());
        }
        _ => {}
    }
    eprintln!("Server: {base}  Device: {device}\nVerify the public key in the dashboard: {pin}");
    eprint!("Allow this server's administrators to schedule full system upgrades as root? [y/N] ");
    let mut answer = String::new();
    io::stdin().read_line(&mut answer)?;
    if !answer.trim().eq_ignore_ascii_case("y") {
        return Err("central upgrades not enabled".into());
    }
    if !Command::new("/usr/bin/sudo")
        .args(["--", "/usr/bin/packmesh-agent", "pin-rollouts", device, pin])
        .status()?
        .success()
    {
        return Err("could not install rollout trust".into());
    }
    match local_window()? {
        Policy::Central {
            device: name,
            public_key,
        } if name == device && public_key.eq_ignore_ascii_case(pin) => Ok(()),
        _ => Err("cannot verify rollout trust".into()),
    }
}

pub fn local_window() -> Result<Policy> {
    use std::os::unix::fs::MetadataExt;
    let path = std::path::Path::new(POLICY);
    for component in [path.parent().unwrap(), path] {
        let meta = fs::symlink_metadata(component)?;
        if meta.uid() != 0 || meta.mode() & 0o022 != 0 || meta.is_symlink() {
            return Err("untrusted maintenance policy".into());
        }
    }
    read_window(path)
}

fn transaction(
    job: Job,
    local: Window,
    mut clock: impl FnMut() -> Result<u64>,
    snapshot: impl FnOnce() -> Result<Option<i64>>,
    commands: Vec<Command>,
    mut execute: impl FnMut(&mut Command) -> Result<bool>,
) -> Result<Outcome> {
    let allowed = job.starts.max(local.starts)..job.ends.min(local.ends);
    if !allowed.contains(&clock()?) {
        return Err("outside maintenance window".into());
    }
    let snapshot = snapshot()?;
    for mut cmd in commands {
        if !allowed.contains(&clock()?) || !execute(&mut cmd)? {
            return Ok(Outcome {
                success: false,
                snapshot,
            });
        }
    }
    Ok(Outcome {
        success: true,
        snapshot,
    })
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

fn commands(apt: bool) -> Vec<Command> {
    if apt {
        installer::apt_upgrade()
    } else {
        vec![pacman()]
    }
}

fn pacman() -> Command {
    let mut cmd = Command::new("/usr/bin/pacman");
    cmd.args(["-Syu", "--config", "/etc/pacman.conf", "--noconfirm"])
        .stdin(Stdio::null());
    cmd
}

pub fn serve(data: &[u8], mut socket: impl Write) -> Result<()> {
    let job: Job = serde_json::from_slice(data)?;
    let local = match local_window()? {
        Policy::Local(w) => w,
        Policy::Central { device, public_key } => authorize_central(
            &job,
            &device,
            &public_key,
            std::path::Path::new("/var/lib/packmesh/rollouts"),
            now()?,
        )?,
    };
    let result = transaction(
        job,
        local,
        now,
        snapshot,
        commands(packmesh::Platform::detect()?.is_apt()),
        |cmd| Ok(cmd.status()?.success()),
    )?;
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
    fn upgrade_failures_keep_the_snapshot_and_the_reason() {
        let failed = r#"{"success":false,"snapshot":7}"#;
        let (outcome, reason) = answer(&format!("{failed}ERROR\nfailed\nconflict")).unwrap();
        assert_eq!((outcome.success, outcome.snapshot), (false, Some(7)));
        assert_eq!(reason.unwrap(), "failed\nconflict");
        assert!(answer(failed).unwrap().1.is_none());
        let refused = answer("ERROR\noutside maintenance window\n").err().unwrap();
        assert!(refused.to_string().starts_with("outside maintenance"));
        assert!(answer("").is_err());
    }
    #[test]
    fn report_only_a_valid_local_window() {
        let file = tempfile::NamedTempFile::new().unwrap();
        for (start, end, valid) in [(1, 2, true), (4, 2, false), (1, 1, false)] {
            fs::write(file.path(), format!(r#"{{"starts":{start},"ends":{end}}}"#)).unwrap();
            assert_eq!(read_window(file.path()).is_ok(), valid);
        }
    }
    #[test]
    fn enrollment_never_replaces_existing_trust() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("maintenance.json");
        let key = ed25519_dalek::SigningKey::from_bytes(&[3; 32]);
        let pin = hex::encode(key.verifying_key().as_bytes());
        assert!(pin_policy(&path, "pc", "broken").is_err());
        assert!(pin_policy(&path, "pc", &"00".repeat(32)).is_err());
        assert!(pin_policy(&path, "../pc", &pin).is_err());
        pin_policy(&path, "pc", &pin).unwrap();
        assert!(pin_policy(&path, "another", &pin).is_err());
        assert!(
            matches!(read_window(&path).unwrap(), Policy::Central {device,public_key} if device=="pc" && public_key==pin)
        );
        fs::write(&path, r#"{"starts":1,"ends":2}"#).unwrap();
        assert!(pin_policy(&path, "pc", &pin).is_err());
        assert!(matches!(read_window(&path).unwrap(), Policy::Local(_)));
        fs::remove_file(&path).unwrap();
        std::os::unix::fs::symlink("missing", &path).unwrap();
        assert!(pin_policy(&path, "pc", &pin).is_err());
        assert!(!dir.path().join("missing").exists());
    }
    #[test]
    fn rejects_ambiguous_policy() {
        let file = tempfile::NamedTempFile::new().unwrap();
        for data in [
            "[1,2]",
            r#"{"starts":1,"starts":3,"ends":4}"#,
            r#"{"starts":1,"ends":2,"device":"pc"}"#,
        ] {
            fs::write(file.path(), data).unwrap();
            assert!(read_window(file.path()).is_err());
        }
    }
    #[test]
    fn central_upgrade_is_bound_to_host_window_and_single_use() {
        use ed25519_dalek::{Signer, SigningKey};
        let dir = tempfile::tempdir().unwrap();
        let key = SigningKey::from_bytes(&[7; 32]);
        let pin = hex::encode(key.verifying_key().as_bytes());
        let mut j = job();
        let authorize = |j: &Job, device| authorize_central(j, device, &pin, dir.path(), 15);
        assert!(authorize(&j, "pc").is_err());
        j.signature = Some(hex::encode(
            key.sign(&packmesh::rollout_message("pc", 1, 10, 30))
                .to_bytes(),
        ));
        assert!(authorize(&j, "other").is_err());
        j.ends += 1;
        assert!(authorize(&j, "pc").is_err());
        j.ends -= 1;
        assert!(authorize_central(&j, "pc", &pin, dir.path(), 30).is_err());
        assert!(authorize(&j, "pc").is_ok());
        assert!(authorize(&j, "pc").is_err());
    }
    fn job() -> Job {
        Job {
            id: 1,
            signature: None,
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
            assert!(
                transaction(
                    job(),
                    local(),
                    || Ok(time),
                    || panic!(),
                    commands(false),
                    |_| panic!()
                )
                .is_err()
            );
        }
        let mut times = [20, 30].into_iter();
        let result = transaction(
            job(),
            local(),
            || Ok(times.next().unwrap()),
            || Ok(Some(7)),
            commands(false),
            |_| panic!(),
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
                commands(false),
                |_| panic!()
            )
            .is_err()
        );
    }
    #[test]
    fn apt_rechecks_window_after_refresh_and_keeps_snapshot() {
        for (end, refreshed, expected) in [(30, true, false), (29, false, false), (29, true, true)]
        {
            let mut times = [20, 21, end].into_iter();
            let mut actions = Vec::new();
            let result = transaction(
                job(),
                local(),
                || Ok(times.next().unwrap()),
                || Ok(Some(7)),
                commands(true),
                |cmd| {
                    assert_eq!(cmd.get_program(), "/usr/bin/apt-get");
                    let args = cmd.get_args().collect::<Vec<_>>();
                    assert!(args.iter().any(|a| *a == "--no-remove"));
                    let action = args.last().unwrap().to_str().unwrap();
                    if action == "update" {
                        assert!(args.iter().any(|a| *a == "--error-on=any"));
                    }
                    actions.push(action.to_owned());
                    Ok(refreshed)
                },
            )
            .unwrap();
            assert_eq!(result.snapshot, Some(7));
            assert_eq!(result.success, expected);
            if expected {
                assert_eq!(actions, ["update", "upgrade"]);
            } else {
                assert_eq!(actions, ["update"]);
            }
        }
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
                let result = transaction(
                    job(),
                    local(),
                    || Ok(20),
                    || Ok(snapshot),
                    commands(false),
                    |_| Ok(ok),
                )
                .unwrap();
                assert_eq!((result.snapshot, result.success), (snapshot, ok));
            }
        }
    }
}
