use semver::Version;
use std::io::{self, Error};

fn stable(text: &str) -> io::Result<Version> {
    Version::parse(text)
        .ok()
        .filter(|v| v.pre.is_empty() && v.build.is_empty())
        .ok_or_else(|| Error::other("expected stable X.Y.Z"))
}

fn package_version(query: &str) -> io::Result<(&str, Version)> {
    let full = query
        .strip_prefix("packmesh-agent ")
        .and_then(|v| v.strip_suffix('\n'))
        .ok_or_else(|| Error::other("expected exactly one packmesh-agent"))?;
    let (version, _) = full
        .split_once('-')
        .filter(|(_, rel)| {
            rel.parse::<u32>()
                .is_ok_and(|n| n > 0 && n.to_string() == *rel)
        })
        .ok_or_else(|| Error::other("invalid package release"))?;
    Ok((full, stable(version)?))
}

fn upgrade<'a>(version: &str, installed: &'a str) -> io::Result<Option<&'a str>> {
    let (full, current) = package_version(installed)?;
    match stable(version)?.cmp(&current) {
        std::cmp::Ordering::Less => Err(Error::other("not an agent upgrade")),
        std::cmp::Ordering::Equal => Ok(None),
        std::cmp::Ordering::Greater => Ok(Some(full)),
    }
}
use std::{
    fs,
    path::Path,
    process::{Command, Stdio},
};
const PIN: &str = "1153E6C17239FDBD4D37627FF00879426E21ADC1";

fn command(path: &str) -> Command {
    let mut cmd = Command::new(path);
    cmd.env_clear()
        .env("PATH", "/usr/bin")
        .env("LC_ALL", "C")
        .current_dir("/")
        .stdin(Stdio::null());
    cmd
}

fn checked(cmd: &mut Command) -> io::Result<String> {
    let output = cmd.stderr(Stdio::inherit()).output()?;
    if !output.status.success() {
        return Err(Error::other(format!(
            "{:?} failed: {}",
            cmd.get_program(),
            output.status
        )));
    }
    String::from_utf8(output.stdout).map_err(Error::other)
}

fn gpg(home: &Path) -> Command {
    let mut cmd = command("/usr/bin/gpg");
    cmd.args([
        "--no-options",
        "--batch",
        "--no-auto-key-retrieve",
        "--homedir",
    ])
    .arg(home);
    cmd
}

fn verify(home: &Path, pin: &str, file: &Path) -> io::Result<()> {
    let status = checked(
        gpg(home)
            .args(["--status-fd=1", "--verify"])
            .arg(file.with_added_extension("sig"))
            .arg(file),
    )?;
    // VALIDSIG includes the signing subkey first and its primary key last.
    let mut signatures = status
        .lines()
        .filter_map(|s| s.strip_prefix("[GNUPG:] VALIDSIG "));
    if signatures
        .next()
        .and_then(|s| s.split_ascii_whitespace().nth(9))
        != Some(pin)
        || signatures.next().is_some()
        || !status.lines().any(|s| {
            s.starts_with("[GNUPG:] TRUST_FULLY ") || s.starts_with("[GNUPG:] TRUST_ULTIMATE ")
        })
        || status
            .lines()
            .filter(|s| s.starts_with("[GNUPG:] NEWSIG"))
            .count()
            != 1
    {
        return Err(Error::other("unexpected PackMesh signer"));
    }
    Ok(())
}
#[derive(serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Request<'a> {
    pub(super) update_agent: &'a str,
}

fn newer(version: &str) -> io::Result<()> {
    if stable(version)? <= stable(env!("CARGO_PKG_VERSION"))? {
        return Err(Error::other("not newer than running agent"));
    }
    Ok(())
}

pub fn update_agent(version: &str) -> io::Result<()> {
    use std::io::Read;
    newer(version)?;
    let payload = serde_json::to_vec(&Request {
        update_agent: version,
    })?;
    let mut socket = super::send(&payload, 900).map_err(|e| Error::other(e.to_string()))?;
    let mut reply = [0; 3];
    socket.read_exact(&mut reply)?;
    if &reply != b"OK\n" {
        return Err(Error::other("agent upgrade failed"));
    }
    Ok(())
}

struct Candidate<'a> {
    full: &'a str,
    file: &'a str,
    hash: &'a str,
}

fn candidate<'a>(version: &str, plan: &'a str) -> io::Result<Candidate<'a>> {
    let bad = || Error::other("unexpected PackMesh transaction");
    let mut fields = plan.split_ascii_whitespace();
    let [
        Some("packmesh-agent"),
        Some(full),
        Some("x86_64"),
        Some(file),
        Some(hash),
        None,
    ] = std::array::from_fn(|_| fields.next())
    else {
        return Err(bad());
    };
    let (_, target) = package_version(&format!("packmesh-agent {full}\n"))?;
    if target != stable(version)?
        || file != format!("packmesh-agent-{full}-x86_64.pkg.tar.zst")
        || hash.len() != 64
        || !hash.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err(bad());
    }
    Ok(Candidate { full, file, hash })
}
const OPTIONS: &str = "[options]
Architecture = x86_64
SigLevel = Required TrustedOnly
LocalFileSigLevel = Required TrustedOnly
";

fn download(version: &str, name: &str, dest: &Path, limit: u64) -> Command {
    let mut cmd = command("/usr/bin/curl");
    cmd.args([
        "--disable",
        "--fail",
        "--silent",
        "--show-error",
        "--location",
        "--proto",
        "=https",
        "--proto-redir",
        "=https",
        "--max-time",
        "150",
        "--max-filesize",
    ])
    .arg(limit.to_string())
    .arg("--output")
    .arg(dest)
    .arg("--")
    .arg(format!(
        "https://github.com/padawarmik/PackMesh/releases/download/v{version}/{name}"
    ));
    cmd
}

fn private_dir(parent: &Path) -> io::Result<tempfile::TempDir> {
    use std::os::unix::fs::PermissionsExt;
    tempfile::Builder::new()
        .permissions(fs::Permissions::from_mode(0o700))
        .tempdir_in(parent)
}

fn agent_keyring(etc: &Path) -> io::Result<std::path::PathBuf> {
    let scoped = etc.join("packmesh/gnupg");
    if scoped.try_exists()? {
        Ok(scoped)
    } else {
        // Existing repository installs enrolled the key with pacman-key.
        Ok(etc.join("pacman.d/gnupg"))
    }
}

pub(super) fn install(version: &str) -> io::Result<()> {
    // Socket activation can start the replacement binary for an older caller.
    stable(version)?;
    // Never use TMPDIR, user configuration, or the user's package cache.
    let work = private_dir(Path::new("/run"))?;
    let system = System {
        root: Path::new("/"),
        home: &agent_keyring(Path::new("/etc"))?,
        db: Path::new("/var/lib/pacman"),
        pin: PIN,
    };
    system.install(version, work.path(), |name, dest, limit| {
        checked(&mut download(version, name, dest, limit)).map(|_| ())
    })
}

struct System<'a> {
    root: &'a Path,
    home: &'a Path,
    db: &'a Path,
    pin: &'a str,
}

impl System<'_> {
    fn pacman(&self, config: &Path, db: &Path) -> Command {
        let mut cmd = command(super::PACMAN);
        cmd.arg("--config")
            .arg(config)
            .arg("--root")
            .arg(self.root)
            .arg("--dbpath")
            .arg(db)
            .arg("--gpgdir")
            .arg(self.home)
            .arg("--cachedir")
            .arg(config.parent().expect("private config directory"));
        cmd
    }

    fn install(
        &self,
        version: &str,
        work: &Path,
        fetch: impl Fn(&str, &Path, u64) -> io::Result<()>,
    ) -> io::Result<()> {
        use sha2::{Digest, Sha256};
        let config = work.join("local.conf");
        let hooks = work.join("hooks");
        fs::create_dir(&hooks)?;
        fs::write(
            &config,
            format!(
                "{OPTIONS}HookDir = {}\nHookDir = {}\n",
                self.root.join("etc/pacman.d/hooks").display(),
                hooks.display()
            ),
        )?;
        let local = || self.pacman(&config, self.db);
        let query = || checked(local().args(["-Q", "packmesh-agent"]));
        let installed = query()?;
        let Some(old) = upgrade(version, &installed)? else {
            return Ok(()); // The preceding full upgrade already installed the target.
        };

        // Stage a fresh signed sync DB. Only the read-only plan sees a repository;
        // never refresh host sync data or resolve missing deps during installation.
        let db = work.join("db");
        let sync = db.join("sync");
        fs::create_dir_all(&sync)?;
        std::os::unix::fs::symlink(self.db.join("local"), db.join("local"))?;
        let signed = |dir: &Path, name: &str, limit| {
            let path = dir.join(name);
            fetch(name, &path, limit)?;
            fetch(
                &format!("{name}.sig"),
                &path.with_added_extension("sig"),
                65536,
            )?;
            verify(self.home, self.pin, &path)
        };
        signed(&sync, "packmesh.db", 4 << 20)?;
        let repo = work.join("sync.conf");
        fs::write(
            &repo,
            format!("{OPTIONS}[packmesh]\nSigLevel = Required TrustedOnly\n"),
        )?;
        let plan = checked(self.pacman(&repo, &db).args([
            "-Sp",
            "--print-format",
            "%n %v %a %f %h",
            "--",
            "packmesh/packmesh-agent",
        ]))?;
        let target = candidate(version, &plan)?;
        signed(work, target.file, 64 << 20)?;
        let package = work.join(target.file);
        let mut digest = Sha256::new();
        io::copy(&mut fs::File::open(&package)?, &mut digest)?;
        let expected = format!("packmesh-agent {}\n", target.full);
        if format!("{:x}", digest.finalize()) != target.hash
            || checked(local().args(["-Qp", "--"]).arg(&package))? != expected
        {
            return Err(Error::other("package does not match signed repository"));
        }

        // -U alone permits downgrades. Check the validated old version again
        // inside libalpm's transaction lock, including concurrent uninstall.
        fs::write(
            hooks.join("00-packmesh-version.hook"),
            format!(
                "[Trigger]
Operation = Install
Operation = Upgrade
Type = Package
Target = packmesh-agent
[Action]
When = PreTransaction
Exec = /usr/bin/test -d /var/lib/pacman/local/packmesh-agent-{old}
AbortOnFail
"
            ),
        )?;
        checked(local().args(["-U", "--noconfirm", "--"]).arg(package))?;
        if query()? != expected {
            return Err(Error::other("agent upgrade not confirmed"));
        }
        Ok(())
    }
}

#[cfg(test)]
#[path = "agent_update_tests.rs"]
mod tests;
