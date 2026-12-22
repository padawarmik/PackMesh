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
fn allow_agent_update(apt: bool) -> io::Result<()> {
    if apt {
        return Err(io::Error::other(
            "Arch agent updates are unavailable on APT systems",
        ));
    }
    Ok(())
}

pub fn update_agent(version: &str) -> io::Result<()> {
    allow_agent_update(super::platform()?.is_apt())?;
    agent_update::update_agent(version)
}

#[path = "apt_install.rs"]
pub(super) mod apt_install;
pub use apt_install::apt_manual;
pub(crate) use apt_install::apt_upgrade;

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
    let apt = super::platform()?.is_apt();
    let packages: Vec<_> = missing.iter().filter(|name| native(name, apt)).collect();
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
    let mut socket = send(payload, 900)?;
    let mut reply = [0; 3];
    if socket.read_exact(&mut reply).is_err() || &reply != b"OK\n" {
        return Err("automatic transaction failed; check the PackMesh installer journal".into());
    }
    Ok(())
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
    socket.set_read_timeout(Some(Duration::from_secs(5)))?;
    let mut data = Vec::new();
    Read::by_ref(&mut socket)
        .take((LIMIT + 1) as u64)
        .read_to_end(&mut data)?;
    let apt = packmesh::Platform::detect()?.is_apt();
    if data.first() == Some(&b'{') && data.len() <= LIMIT {
        if let Ok(request) = serde_json::from_slice::<super::removal::Request>(&data) {
            super::removal::serve(request, apt)?;
            socket.write_all(b"OK\n")?;
            return Ok(());
        }
        if let Ok(request) = serde_json::from_slice::<agent_update::Request>(&data) {
            allow_agent_update(apt)?;
            agent_update::install(request.update_agent)?;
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
        assert!(allow_agent_update(true).is_err());
        assert!(allow_agent_update(false).is_ok());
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
