use super::{Packages, Result, check_packages, env, inventory};
use std::{
    io::{self, BufRead, BufReader, Read, Write},
    net::Shutdown,
    os::{fd::AsFd, unix::net::UnixStream},
    process::{Command, Stdio},
    time::Duration,
};

#[path = "agent_update.rs"]
mod agent_update;
pub use agent_update::update_agent;

#[path = "apt_install.rs"]
pub(super) mod apt_install;
pub use apt_install::apt_manual;
pub(crate) use apt_install::apt_upgrade;

const CONFIG: &str = "/usr/share/packmesh/pacman.conf";
const PACMAN: &str = "/usr/bin/pacman";
const LIMIT: usize = 65536;

pub(super) fn send(payload: &[u8], timeout: u64) -> Result<UnixStream> {
    let socket = open(payload, timeout)?;
    socket.shutdown(Shutdown::Write)?;
    Ok(socket)
}

/// Leaves the connection open for another message. The payload must end with a line feed.
fn open(payload: &[u8], timeout: u64) -> Result<UnixStream> {
    let path = env::var_os("PACKMESH_INSTALL_SOCKET")
        .unwrap_or_else(|| "/run/packmesh-install.sock".into());
    let mut socket =
        UnixStream::connect(path).map_err(|e| format!("PackMesh installer unavailable: {e}"))?;
    socket.set_write_timeout(Some(Duration::from_secs(10)))?;
    socket.set_read_timeout(Some(Duration::from_secs(timeout)))?;
    socket.write_all(payload)?;
    Ok(socket)
}

pub fn request(missing: &Packages) -> Result<()> {
    let apt = super::platform()?.is_apt();
    let packages = supported(missing, apt);
    if packages.is_empty() {
        return Ok(());
    }
    let payload = serde_json::to_vec(&packages)?;
    if payload.len() > LIMIT {
        return Err("installer request too large".into());
    }
    transaction(&payload)
}

pub(super) fn transaction(payload: &[u8]) -> Result<()> {
    reply(send(payload, 900)?)
}

/// Whether the service of the installed version answers.
pub fn check() -> Result<()> {
    reply(send(&serde_json::to_vec(&Check { check: true })?, 30)?)
}

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Check {
    check: bool,
}

fn reply(mut socket: impl Read) -> Result<()> {
    let mut start = [0; 3];
    // Never wait for a second time limit: the report must reach the server in time.
    socket
        .read_exact(&mut start)
        .map_err(|e| format!("no answer from the PackMesh installer; check its journal\n{e}"))?;
    if &start == b"OK\n" {
        return Ok(());
    }
    let mut rest = Vec::new();
    // The service sends the rest at once. Keep what arrived if it stops.
    let _ = socket.take(LIMIT as u64).read_to_end(&mut rest);
    let text = [&start[..], &rest].concat();
    Err(match String::from_utf8_lossy(&text).strip_prefix(FAILED) {
        Some(reason) => reason.to_owned(),
        None => "unexpected answer from the PackMesh installer; check its journal".into(),
    }
    .into())
}

/// Sent instead of, or after, the usual answer and followed by the reason.
pub(super) const FAILED: &str = "ERROR\n";

/// The journal of this service instance holds the output of the package manager.
fn failure(error: &str) -> String {
    let command = || apt_install::command("/usr/bin/journalctl");
    let output = env::var("INVOCATION_ID").ok().and_then(|id| {
        let _ = command().arg("--sync").status();
        command()
            .args(["--quiet", "--no-pager", "--output=cat", "--lines=80"])
            .arg(format!("_SYSTEMD_INVOCATION_ID={id}"))
            .output()
            .ok()
    });
    let output = output.map_or(String::new(), |o| {
        String::from_utf8_lossy(&o.stdout).into_owned()
    });
    format!("{FAILED}{error}\n{output}")
}

/// Packages that the local service can install. Others need the user.
pub fn supported(missing: &Packages, apt: bool) -> Vec<&String> {
    missing.iter().filter(|name| native(name, apt)).collect()
}

fn native(name: &str, apt: bool) -> bool {
    if apt {
        packmesh::valid_apt_name(name)
    } else {
        !name.contains(':')
    }
}

fn parse(data: &[u8], apt: bool) -> Result<Packages> {
    if data.len() > LIMIT {
        return Err("oversized request".into());
    }
    let names: Packages = serde_json::from_slice(data)?;
    if names.is_empty()
        || names
            .iter()
            .any(|name| !native(name, apt) || name.len() > 255)
    {
        return Err("expected native package names".into());
    }
    check_packages(&names)?;
    Ok(names)
}

fn targets(requested: &Packages, installed: &Packages, repos: &Packages) -> Vec<String> {
    let mut result = Vec::new();
    for line in repos {
        let mut fields = line.split_whitespace();
        if let (Some(repo @ ("core" | "extra")), Some(name)) = (fields.next(), fields.next())
            && requested.contains(name)
            && !installed.contains(name)
        {
            result.push(format!("{repo}/{name}"));
        }
    }
    result
}

// One connection per systemd instance. Never trust the user agent's inventory,
// repository selection, environment or command arguments in the system service.
pub fn serve() -> Result<()> {
    let mut socket = UnixStream::from(io::stdin().as_fd().try_clone_to_owned()?);
    let result = handle(&mut socket);
    if let Err(error) = &result {
        let _ = socket.write_all(failure(&error.to_string()).as_bytes());
    }
    result
}

fn handle(socket: &mut UnixStream) -> Result<()> {
    socket.set_read_timeout(Some(Duration::from_secs(5)))?;
    let mut data = Vec::new();
    // Requests are one line of JSON. The end of the line or of the stream completes them.
    BufReader::new(Read::by_ref(socket).take((LIMIT + 1) as u64)).read_until(b'\n', &mut data)?;
    let apt = packmesh::Platform::detect()?.is_apt();
    if data.first() == Some(&b'{') && data.len() <= LIMIT {
        if let Ok(request) = serde_json::from_slice::<super::removal::Request>(&data) {
            super::removal::serve(request, apt)?;
            socket.write_all(b"OK\n")?;
            return Ok(());
        }
        if let Ok(request) = serde_json::from_slice::<agent_update::Request>(&data) {
            agent_update::serve(socket, request.check, |confirm| {
                agent_update::install(request.update_agent, apt, confirm)
            })?;
            return Ok(());
        }
        if serde_json::from_slice::<Check>(&data).is_ok() {
            socket.write_all(b"OK\n")?;
            return Ok(());
        }
        return super::upgrade::serve(&data, socket);
    }
    let requested = parse(&data, apt)?;
    if apt {
        apt_install::automatic(&requested)?;
    } else {
        pacman_install(&requested)?;
    }
    socket.write_all(b"OK\n")?;
    Ok(())
}

fn pacman_install(requested: &Packages) -> Result<()> {
    let installed = inventory(PACMAN, &["-Qq", "--config", CONFIG])?;
    let repos = inventory(PACMAN, &["-Sl", "--config", CONFIG, "core", "extra"])?;
    let names = targets(requested, &installed, &repos);
    if !names.is_empty()
        && !Command::new(PACMAN)
            .args(["-S", "--config", CONFIG, "--needed", "--noconfirm", "--"])
            .args(names)
            .stdin(Stdio::null())
            .status()?
            .success()
    {
        return Err("automatic Pacman transaction failed".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn apt_request_accepts_only_literal_native_names() {
        let data = br#"["libc6:i386","libc++","libx.1"]"#;
        assert_eq!(parse(data, true).unwrap().len(), 3);
        assert!(parse(data, false).is_err());
        for name in [
            "--config",
            "foo=1",
            "foo/bar",
            "foo:any",
            "foo:linux-any",
            "foo*",
            "foo|bar",
            "foo),?true",
            "~nfoo",
            "aur:foo",
            "flatpak:org.app.Example",
            "foo (>= 1)",
        ] {
            assert!(
                parse(&serde_json::to_vec(&[name]).unwrap(), true).is_err(),
                "{name}"
            );
        }
    }

    #[test]
    fn answers_carry_the_reason_and_silence_ends_after_one_timeout() {
        let answer = |text: &[u8]| {
            let (client, mut service) = UnixStream::pair().unwrap();
            service.write_all(text).unwrap();
            drop(service);
            reply(client).map_err(|e| e.to_string())
        };
        assert_eq!(answer(b"OK\n"), Ok(()));
        assert_eq!(answer(b"ERROR\nfailed\nlog"), Err("failed\nlog".into()));
        assert!(answer(b"").unwrap_err().starts_with("no answer"));
        assert!(answer(b"other").unwrap_err().starts_with("unexpected"));

        let (client, _silent) = UnixStream::pair().unwrap();
        let timeout = Duration::from_millis(400);
        client.set_read_timeout(Some(timeout)).unwrap();
        let start = std::time::Instant::now();
        assert!(reply(client).is_err());
        assert!(start.elapsed() < timeout * 2);
    }

    #[test]
    fn rejects_non_native_and_malformed_requests() {
        for input in [
            "[]",
            r#"["git","--config"]"#,
            r#"["aur:foo"]"#,
            r#"["flatpak:org.app.Example"]"#,
            r#"["extra/git"]"#,
            r#"["foo bar"]"#,
            "{}",
        ] {
            assert!(parse(input.as_bytes(), false).is_err(), "{input}");
        }
        assert!(parse(&vec![b' '; LIMIT + 1], false).is_err());
    }

    #[test]
    fn exact_official_missing_names_only() {
        let requested = parse(br#"["vim","git","third","virtual","git"]"#, false).unwrap();
        let installed = Packages::from(["vim".into()]);
        let repos = Packages::from([
            "core vim 1".into(),
            "extra git 2".into(),
            "custom third 3".into(),
            "extra virtual-provider 1".into(),
        ]);
        assert_eq!(targets(&requested, &installed, &repos), ["extra/git"]);
    }
}
