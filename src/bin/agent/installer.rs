use super::{Packages, Result, check_packages, env, inventory};
use std::{
    io::{self, Read, Write},
    net::Shutdown,
    os::{fd::AsFd, unix::net::UnixStream},
    process::{Command, Stdio},
    time::Duration,
};

#[path = "agent_update.rs"]
mod agent_update;
pub use agent_update::update_agent;

const CONFIG: &str = "/usr/share/packmesh/pacman.conf";
const PACMAN: &str = "/usr/bin/pacman";
const LIMIT: usize = 65536;

pub(super) fn send(payload: &[u8], timeout: u64) -> Result<UnixStream> {
    let path = env::var_os("PACKMESH_INSTALL_SOCKET")
        .unwrap_or_else(|| "/run/packmesh-install.sock".into());
    let mut socket =
        UnixStream::connect(path).map_err(|e| format!("PackMesh installer unavailable: {e}"))?;
    socket.set_write_timeout(Some(Duration::from_secs(10)))?;
    socket.set_read_timeout(Some(Duration::from_secs(timeout)))?;
    socket.write_all(payload)?;
    socket.shutdown(Shutdown::Write)?;
    Ok(socket)
}

pub fn request(missing: &Packages) -> Result<()> {
    let packages: Vec<_> = missing.iter().filter(|name| !name.contains(':')).collect();
    if packages.is_empty() {
        return Ok(());
    }
    let payload = serde_json::to_vec(&packages)?;
    if payload.len() > LIMIT {
        return Err("installer request too large".into());
    }
    let mut socket = send(&payload, 900)?;
    let mut reply = [0; 3];
    if socket.read_exact(&mut reply).is_err() || &reply != b"OK\n" {
        return Err("automatic installation failed; check the PackMesh installer journal".into());
    }
    Ok(())
}

fn parse(data: &[u8]) -> Result<Packages> {
    if data.len() > LIMIT {
        return Err("oversized request".into());
    }
    let names: Packages = serde_json::from_slice(data)?;
    if names.is_empty()
        || names
            .iter()
            .any(|name| name.contains(':') || name.len() > 255)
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
    socket.set_read_timeout(Some(Duration::from_secs(5)))?;
    let mut data = Vec::new();
    Read::by_ref(&mut socket)
        .take((LIMIT + 1) as u64)
        .read_to_end(&mut data)?;
    if data.first() == Some(&b'{') && data.len() <= LIMIT {
        if let Ok(request) = serde_json::from_slice::<agent_update::Request>(&data) {
            agent_update::install(request.update_agent)?;
            socket.write_all(b"OK\n")?;
            return Ok(());
        }
        return super::upgrade::serve(&data, socket);
    }
    let requested = parse(&data)?;
    let installed = inventory(PACMAN, &["-Qq", "--config", CONFIG])?;
    let repos = inventory(PACMAN, &["-Sl", "--config", CONFIG, "core", "extra"])?;
    let names = targets(&requested, &installed, &repos);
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
    socket.write_all(b"OK\n")?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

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
            assert!(parse(input.as_bytes()).is_err(), "{input}");
        }
        assert!(parse(&vec![b' '; LIMIT + 1]).is_err());
    }

    #[test]
    fn exact_official_missing_names_only() {
        let requested = parse(br#"["vim","git","third","virtual","git"]"#).unwrap();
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
