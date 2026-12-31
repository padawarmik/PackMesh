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
    io::{Read, Write},
    os::unix::net::UnixStream,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, Instant},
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
    /// The caller tests the new version and then sends KEEP or RESTORE.
    #[serde(default)]
    pub(super) check: bool,
}
const KEEP: &[u8] = b"KEEP\n";
/// Followed by the reason on the same line.
const RESTORE: &str = "RESTORE ";
const MAX_ANSWER: usize = 2048;

fn newer(version: &str) -> io::Result<()> {
    if stable(version)? <= stable(env!("CARGO_PKG_VERSION"))? {
        return Err(Error::other("not newer than running agent"));
    }
    Ok(())
}

/// Install `version` and keep it only if `check` succeeds. This process and the installer
/// are still the old version, so a broken new one cannot prevent its own removal.
pub fn update_agent(version: &str, check: impl FnOnce() -> super::Result<()>) -> io::Result<()> {
    newer(version)?;
    let mut payload = serde_json::to_vec(&Request {
        update_agent: version,
        check: true,
    })?;
    payload.push(b'\n');
    super::open(&payload, 900)
        .and_then(|socket| exchange(socket, check))
        .map_err(|e| Error::other(e.to_string()))
}

fn exchange(
    mut socket: UnixStream,
    check: impl FnOnce() -> super::Result<()>,
) -> super::Result<()> {
    super::reply(&socket)?;
    let Err(problem) = check() else {
        socket.write_all(KEEP)?;
        return super::reply(&socket);
    };
    let reason: String = problem.to_string().replace('\n', " ");
    let mut end = reason.len().min(MAX_ANSWER - RESTORE.len() - 1);
    while !reason.is_char_boundary(end) {
        end -= 1;
    }
    socket.write_all(format!("{RESTORE}{}\n", &reason[..end]).as_bytes())?;
    let result = super::reply(&socket).err().map(|e| e.to_string());
    Err(format!(
        "the new version did not work: {problem}\n{}",
        result.unwrap_or_default()
    )
    .into())
}

/// Runs `install` and answers the caller, who tests the new version if `check` is set.
pub(super) fn serve(
    socket: &mut UnixStream,
    check: bool,
    install: impl FnOnce(&mut dyn FnMut() -> Verdict) -> io::Result<()>,
) -> io::Result<()> {
    let mut asked = false;
    install(&mut || {
        asked = true;
        // Agents before 0.25.0 do not test the new version.
        if check {
            confirmed(socket)
        } else {
            Verdict::Keep
        }
    })?;
    if check && !asked {
        // A system upgrade already installed this version. The caller still tests it and
        // reports the result, but there is nothing to restore.
        confirmed(socket);
    }
    socket.write_all(b"OK\n")
}

/// Anything but a clear yes restores the old version, also when the caller disappears.
pub(super) fn confirmed(socket: &mut UnixStream) -> Verdict {
    // Three attempts of the caller, see `check_update`. A total limit, however slowly it writes.
    let deadline = Instant::now() + Duration::from_secs(600);
    let mut answer = Vec::new();
    let mut sent = socket.write_all(b"OK\n").is_ok();
    while sent && answer.len() < MAX_ANSWER && !answer.ends_with(b"\n") {
        let left = deadline.saturating_duration_since(Instant::now());
        let mut byte = [0];
        sent = !left.is_zero()
            && socket.set_read_timeout(Some(left)).is_ok()
            && matches!(socket.read(&mut byte), Ok(1));
        if sent {
            answer.push(byte[0]);
        }
    }
    if answer == KEEP {
        return Verdict::Keep;
    }
    match String::from_utf8_lossy(&answer)
        .strip_suffix('\n')
        .and_then(|line| line.strip_prefix(RESTORE))
    {
        Some(reason) => Verdict::Broken(reason.into()),
        None => Verdict::Unknown,
    }
}

#[derive(PartialEq, Debug)]
pub(super) enum Verdict {
    Keep,
    /// Do not try this version again for a day. With the reason.
    Broken(String),
    /// The test did not finish, for example because the user signed out.
    Unknown,
}

const FAILED: &str = "/var/lib/packmesh/update-failed";
const PAUSE: Duration = Duration::from_secs(24 * 3600);

/// Why this version is refused now. The cause can be temporary, so not forever.
fn paused(file: &Path, version: &str) -> Option<String> {
    let modified = fs::metadata(file).ok()?.modified().ok()?;
    // A modification time in the future counts as recent.
    if modified.elapsed().is_ok_and(|age| age >= PAUSE) {
        return None;
    }
    let text = fs::read_to_string(file).ok()?;
    let (failed, reason) = text.split_once('\n')?;
    (failed == version).then(|| reason.into())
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

pub(super) fn install(
    version: &str,
    apt: bool,
    confirm: impl FnOnce() -> Verdict,
) -> io::Result<()> {
    // Socket activation can start the replacement binary for an older caller.
    stable(version)?;
    let failed = Path::new(FAILED);
    if let Some(reason) = paused(failed, version) {
        return Err(Error::other(format!(
            "this version did not work here; the next attempt is a day after the last one\n{reason}"
        )));
    }
    // Never use TMPDIR, user configuration, or the user's package cache.
    let work = private_dir(Path::new("/run"))?;
    let fetch = |version: &str, name: &str, dest: &Path, limit| {
        checked(&mut download(version, name, dest, limit)).map(|_| ())
    };
    let confirm = |problem: Option<&Error>| {
        let verdict = match problem {
            Some(e) => Verdict::Broken(e.to_string()),
            None => confirm(),
        };
        if let Verdict::Broken(reason) = &verdict {
            // Before the restore: it can fail too, and must not start a loop.
            let saved = fs::create_dir_all(failed.parent().expect("absolute path"))
                .and_then(|()| fs::write(failed, format!("{version}\n{reason}")));
            if let Err(e) = saved {
                eprintln!("cannot remember the failed version: {e}");
            }
        }
        verdict == Verdict::Keep
    };
    if apt {
        upgrade_deb(version, work.path(), PIN, fetch, confirm)
    } else {
        let system = System {
            root: Path::new("/"),
            home: &agent_keyring(Path::new("/etc"))?,
            db: Path::new("/var/lib/pacman"),
            pin: PIN,
        };
        system.install(version, work.path(), fetch, confirm)
    }
}

fn restored(installed: &str, problem: Option<Error>) -> Error {
    let problem = problem.map_or(String::new(), |e| format!("{e}\n"));
    Error::other(format!("{problem}{} was restored", installed.trim_end()))
}

/// Only this transaction may be undone, not a newer version from a system upgrade.
fn replaced(current: &str) -> Error {
    Error::other(format!("found another version: {}", current.trim_end()))
}

/// Replace only packmesh-agent, with a newer release signed by the pinned key. Unless
/// `confirm` accepts it, put the old one back. It gets the error if the package was
/// replaced but the transaction failed.
fn upgrade_deb(
    version: &str,
    work: &Path,
    pin: &str,
    fetch: impl Fn(&str, &str, &Path, u64) -> io::Result<()>,
    confirm: impl FnOnce(Option<&Error>) -> bool,
) -> io::Result<()> {
    use super::apt_install::apt_get;
    let query = || {
        checked(command("/usr/bin/dpkg-query").args([
            "--show",
            "--showformat=${Package} ${Version}\\n",
            "packmesh-agent",
        ]))
    };
    let installed = query()?;
    if upgrade(version, &installed)?.is_none() {
        return Ok(());
    }
    // APT hosts keep no PackMesh keyring. The pin decides which key counts,
    // so the key itself can come from the release.
    let home = work.join("gnupg");
    {
        use std::os::unix::fs::DirBuilderExt;
        fs::DirBuilder::new().mode(0o700).create(&home)?;
    }
    let key = work.join("packmesh-signing-key.asc");
    fetch(version, "packmesh-signing-key.asc", &key, 65536)?;
    checked(gpg(&home).arg("--import").arg(&key))?;
    let trust = work.join("trust");
    fs::write(&trust, format!("{pin}:6:\n"))?;
    checked(gpg(&home).arg("--import-ownertrust").arg(&trust))?;
    let release = |query: &str| -> io::Result<PathBuf> {
        let (full, version) = package_version(query)?;
        let name = format!("packmesh-agent_{full}_amd64.deb");
        let version = version.to_string();
        let package = work.join(&name);
        fetch(&version, &name, &package, 64 << 20)?;
        fetch(
            &version,
            &format!("{name}.sig"),
            &package.with_added_extension("sig"),
            65536,
        )?;
        verify(&home, pin, &package)?;
        // The signature does not cover the file name, so an older release could pose as this one.
        let metadata = checked(
            command("/usr/bin/dpkg-deb")
                .args([
                    "--show",
                    "--showformat=${Package} ${Version} ${Architecture}\\n",
                ])
                .arg(&package),
        )?;
        if metadata != format!("packmesh-agent {full} amd64\n") {
            return Err(Error::other("package does not match the requested release"));
        }
        Ok(package)
    };
    let expected = format!("packmesh-agent {version}-1\n");
    let package = release(&expected)?;
    // Without the old package there is no way back, so do not start.
    let previous = release(&installed)?;
    let transaction = |package: &Path, options: &[&str]| {
        let mut cmd = apt_get(false);
        // On Ubuntu, needrestart would restart this very service: its binary was just replaced.
        cmd.env("NEEDRESTART_SUSPEND", "1").args(options);
        // Unattended upgrades can hold the lock for a while.
        cmd.args([
            "-o",
            "DPkg::Lock::Timeout=300",
            "--no-install-recommends",
            "install",
            "--",
        ])
        .arg(package);
        checked(&mut cmd)
    };
    // This permission covers the agent only, never new dependencies.
    only_agent(&transaction(&package, &["--simulate"])?)?;
    // A maintainer script can fail after the files were replaced.
    let problem = transaction(&package, &[]).err();
    if query()? != expected {
        return Err(problem.unwrap_or_else(|| Error::other("agent upgrade not confirmed")));
    }
    if confirm(problem.as_ref()) {
        return Ok(());
    }
    let current = query()?;
    if current != expected {
        return Err(replaced(&current));
    }
    only_agent(&transaction(
        &previous,
        &["--allow-downgrades", "--simulate"],
    )?)?;
    transaction(&previous, &["--allow-downgrades"])?;
    if query()? != installed {
        return Err(Error::other("could not restore the previous agent"));
    }
    Err(restored(&installed, problem))
}

fn only_agent(simulation: &str) -> io::Result<()> {
    let mut actions = simulation
        .lines()
        .filter(|line| line.starts_with("Inst ") || line.starts_with("Remv "));
    if !actions
        .next()
        .is_some_and(|line| line.starts_with("Inst packmesh-agent "))
        || actions.next().is_some()
    {
        return Err(Error::other(
            "agent upgrade would change other packages; upgrade the system first",
        ));
    }
    Ok(())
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
        fetch: impl Fn(&str, &str, &Path, u64) -> io::Result<()>,
        confirm: impl FnOnce(Option<&Error>) -> bool,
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
        let signed = |version: &str, dir: &Path, name: &str, limit| {
            let path = dir.join(name);
            fetch(version, name, &path, limit)?;
            fetch(
                version,
                &format!("{name}.sig"),
                &path.with_added_extension("sig"),
                65536,
            )?;
            verify(self.home, self.pin, &path)
        };
        signed(version, &sync, "packmesh.db", 4 << 20)?;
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
        signed(version, work, target.file, 64 << 20)?;
        let package = work.join(target.file);
        let mut digest = Sha256::new();
        io::copy(&mut fs::File::open(&package)?, &mut digest)?;
        let expected = format!("packmesh-agent {}\n", target.full);
        if format!("{:x}", digest.finalize()) != target.hash
            || checked(local().args(["-Qp", "--"]).arg(&package))? != expected
        {
            return Err(Error::other("package does not match signed repository"));
        }

        // Without the old package there is no way back, so do not start.
        let (_, current) = package_version(&installed)?;
        let name = format!("packmesh-agent-{old}-x86_64.pkg.tar.zst");
        signed(&current.to_string(), work, &name, 64 << 20)?;
        let previous = work.join(name);
        if checked(local().args(["-Qp", "--"]).arg(&previous))? != installed {
            return Err(Error::other("previous package does not match its release"));
        }

        // -U alone permits downgrades. Check the validated old version again
        // inside libalpm's transaction lock, including concurrent uninstall.
        let only_from = |full: &str| {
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
Exec = /usr/bin/test -d /var/lib/pacman/local/packmesh-agent-{full}
AbortOnFail
"
                ),
            )
        };
        let replace =
            |package: &Path| checked(local().args(["-U", "--noconfirm", "--"]).arg(package));
        only_from(old)?;
        let problem = replace(&package).err();
        if query()? != expected {
            return Err(problem.unwrap_or_else(|| Error::other("agent upgrade not confirmed")));
        }
        if confirm(problem.as_ref()) {
            return Ok(());
        }
        only_from(target.full)?;
        // Pacman does not wait for its lock, and nobody else can restore the old version later.
        let deadline = Instant::now() + Duration::from_secs(600);
        let mut attempts = 0;
        loop {
            let current = query()?;
            if current != expected {
                return Err(replaced(&current));
            }
            let Err(e) = replace(&previous) else { break };
            // It may have replaced the package before the error.
            if query()? == installed {
                break;
            }
            // The lock can disappear just before this check, so one failure without it proves
            // nothing. Only consecutive ones count.
            let locked = self.db.join("db.lck").exists();
            attempts = if locked { 0 } else { attempts + 1 };
            if attempts >= 5 || Instant::now() >= deadline {
                return Err(e);
            }
            std::thread::sleep(Duration::from_secs(2));
        }
        if query()? != installed {
            return Err(Error::other("could not restore the previous agent"));
        }
        Err(restored(&installed, problem))
    }
}

#[cfg(test)]
#[path = "agent_update_tests.rs"]
mod tests;
