use super::Result;
use std::process::{Command, Stdio};

pub(crate) fn command(path: &str) -> Command {
    let mut cmd = Command::new(path);
    cmd.env_clear()
        .env("PATH", "/usr/sbin:/usr/bin:/sbin:/bin")
        .env("LC_ALL", "C")
        .current_dir("/")
        .stdin(Stdio::null());
    cmd
}

fn native_arch() -> Result<String> {
    let output = command("/usr/bin/dpkg")
        .arg("--print-architecture")
        .output()?;
    let arch = std::str::from_utf8(&output.stdout)?.trim();
    if !output.status.success() || !packmesh::valid_apt_name(&format!("dpkg:{arch}")) {
        return Err("invalid native architecture".into());
    }
    Ok(arch.into())
}

pub(crate) fn apt_upgrade() -> Vec<Command> {
    let mut refresh = apt_get(false);
    refresh.args(["--error-on=any", "update"]);
    let mut upgrade = apt_get(false);
    upgrade.arg("upgrade");
    vec![refresh, upgrade]
}

pub(super) fn apt_get(manual: bool) -> Command {
    let mut cmd = if manual {
        let mut sudo = command("/usr/bin/sudo");
        sudo.args(["--", "/usr/bin/apt-get"])
            .stdin(Stdio::inherit());
        sudo
    } else {
        let mut apt = command("/usr/bin/apt-get");
        apt.env("DEBIAN_FRONTEND", "noninteractive");
        apt
    };
    cmd.args([
        "--yes",
        "--no-remove",
        "--no-allow-downgrades",
        "--no-allow-change-held-packages",
        "--no-ignore-hold",
        "--no-allow-unauthenticated",
        "-o",
        "Acquire::AllowInsecureRepositories=false",
        "-o",
        "Acquire::AllowDowngradeToInsecureRepositories=false",
    ]);
    cmd
}

fn install<'a>(
    packages: impl IntoIterator<Item = &'a str>,
    native: &str,
    manual: bool,
) -> Result<Command> {
    let mut cmd = apt_get(manual);
    cmd.args(["--no-upgrade", "install", "--"]);
    for package in packages {
        if !packmesh::valid_apt_name(package) || package.len() > 255 {
            return Err("invalid APT package".into());
        }
        let (name, arch) = package.split_once(':').unwrap_or((package, native));
        // Bare apt-get operands can fall back to regexes or treat trailing +/- as actions.
        // Evaluate exact identity and state together under APT's transaction lock.
        cmd.arg(format!(
            "?and(?exact-name({name}),?architecture({arch}),?not(?installed),?not(?virtual))"
        ));
    }
    Ok(cmd)
}

pub fn apt_manual(package: &str) -> Result<Command> {
    install([package], &native_arch()?, true)
}

pub(super) fn automatic(packages: &super::Packages) -> Result<()> {
    let mut cmd = install(packages.iter().map(String::as_str), &native_arch()?, false)?;
    if !cmd.status()?.success() {
        return Err("automatic APT transaction failed".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exact_missing_targets_without_regex_or_suffix_actions() {
        let cmd = install(["libc++", "libx.1:i386", "foo-"], "amd64", false).unwrap();
        assert_eq!(cmd.get_program(), "/usr/bin/apt-get");
        let args = cmd.get_args().collect::<Vec<_>>();
        assert!(
            args.ends_with(&[
                "install".as_ref(),
                "--".as_ref(),
                "?and(?exact-name(libc++),?architecture(amd64),?not(?installed),?not(?virtual))"
                    .as_ref(),
                "?and(?exact-name(libx.1),?architecture(i386),?not(?installed),?not(?virtual))"
                    .as_ref(),
                "?and(?exact-name(foo-),?architecture(amd64),?not(?installed),?not(?virtual))"
                    .as_ref(),
            ])
        );
        for flag in [
            "--no-remove",
            "--no-upgrade",
            "--no-allow-downgrades",
            "--no-allow-change-held-packages",
            "--no-ignore-hold",
            "--no-allow-unauthenticated",
            "--yes",
        ] {
            assert!(args.iter().any(|arg| *arg == flag), "{flag}");
        }
        let manual = install(["git"], "amd64", true).unwrap();
        assert_eq!(manual.get_program(), "/usr/bin/sudo");
        assert_eq!(
            manual.get_args().take(2).collect::<Vec<_>>(),
            ["--", "/usr/bin/apt-get"]
        );
        assert!(
            manual
                .get_args()
                .skip(2)
                .eq(install(["git"], "amd64", false).unwrap().get_args())
        );
    }
}
