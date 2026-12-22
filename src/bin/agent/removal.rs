use super::{Packages, Result, installer, inventory};
use installer::apt_install::command;
use packmesh::Removal;
use serde_json::Value;
use std::process::{Command, Stdio};

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Request {
    removal: Removal,
}

fn validate_native(r: &Removal, apt: bool) -> Result<()> {
    let name = &r.name;
    if name.len() > 255
        || r.version.is_empty()
        || r.version.len() > 256
        || !r.version.bytes().all(|b| b.is_ascii_graphic())
    {
        return Err("invalid removal target".into());
    }
    match r.source.as_str() {
        "apt" if apt && packmesh::valid_apt_name(name) => (),
        "pacman" | "foreign" if !apt && !name.contains(':') => {
            packmesh::check_packages(&Packages::from([name.clone()]))?
        }
        _ => return Err("invalid native removal source or name".into()),
    }
    let base = name.split(':').next().unwrap_or_default();
    if matches!(
        base,
        "base"
            | "base-files"
            | "base-passwd"
            | "filesystem"
            | "glibc"
            | "libc6"
            | "bash"
            | "sh"
            | "dash"
            | "coreutils"
            | "util-linux"
            | "systemd"
            | "init"
            | "dbus"
            | "sudo"
            | "doas"
            | "polkit"
            | "pam"
            | "shadow"
            | "passwd"
            | "pacman"
            | "apt"
            | "dpkg"
            | "flatpak"
            | "grub"
            | "mkinitcpio"
            | "dracut"
            | "networkmanager"
            | "network-manager"
            | "openssh"
            | "openssh-server"
            | "ca-certificates"
            | "linux"
            | "packmesh"
    ) || [
        "packmesh-",
        "linux-",
        "systemd-",
        "grub-",
        "initramfs-",
        "libpam-",
    ]
    .iter()
    .any(|prefix| base.starts_with(prefix))
        || base.ends_with("-keyring")
    {
        return Err("protected system package".into());
    }
    Ok(())
}

fn same_package(r: &Removal, row: &Value) -> bool {
    row["name"] == r.name && (row["source"] == "flatpak") == (r.source == "flatpak")
}

pub(super) fn present(r: &Removal, rows: &Value) -> bool {
    rows.as_array()
        .is_none_or(|rows| rows.iter().any(|row| same_package(r, row)))
}

fn eligible(r: &Removal, apt: bool, desired: &Packages, rows: &Value) -> Result<()> {
    let key = if r.source == "flatpak" {
        let key = format!("flatpak:{}", r.name);
        packmesh::check_packages(&Packages::from([key.clone()]))?;
        key
    } else {
        validate_native(r, apt)?;
        r.name.clone()
    };
    if desired.contains(&key)
        || desired.contains(&format!("aur:{key}"))
        || (apt && desired.contains(&format!("{key}:amd64")))
    {
        return Err("cannot remove a desired package".into());
    }
    let mut matches = rows
        .as_array()
        .ok_or("invalid inventory")?
        .iter()
        .filter(|row| same_package(r, row));
    let row = matches.next().ok_or("removal target missing")?;
    if matches.next().is_some()
        || row["source"] != r.source
        || row["version"] != r.version
        || r.version.trim().is_empty()
        || row["dependency"] != false
    {
        return Err("stale or ineligible removal target".into());
    }
    Ok(())
}

pub(super) fn execute(r: &Removal, apt: bool, desired: &Packages, rows: &Value) -> Result<()> {
    eligible(r, apt, desired, rows)?;
    if r.source != "flatpak" {
        return installer::transaction(&serde_json::to_vec(&Request { removal: r.clone() })?);
    }
    let refs = inventory::query(
        "flatpak",
        &["list", "--user", "--app", "--columns=ref,version"],
    )?
    .ok_or("flatpak unavailable")?;
    let target = flatpak_ref(r, &refs)?;
    if !Command::new("flatpak")
        .args([
            "uninstall",
            "--user",
            "--noninteractive",
            "--no-related",
            "--",
            &target,
        ])
        .stdin(Stdio::null())
        .status()?
        .success()
    {
        return Err("user Flatpak removal failed".into());
    }
    Ok(())
}

fn flatpak_ref(r: &Removal, refs: &str) -> Result<String> {
    let mut target = None;
    for line in refs.lines() {
        let (reference, version) = line.split_once('\t').unwrap_or((line, ""));
        let reference = reference.strip_prefix("app/").unwrap_or(reference);
        let fields: Vec<_> = reference.split('/').collect();
        let [id, arch, branch] = fields[..] else {
            return Err("invalid Flatpak reference".into());
        };
        if id != r.name {
            continue;
        }
        if target.is_some()
            || version != r.version
            || !packmesh::valid_device(arch)
            || branch.is_empty()
            || branch.starts_with('.')
            || !branch
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        {
            return Err("ambiguous or stale Flatpak reference".into());
        }
        target = Some(format!("app/{reference}"));
    }
    target.ok_or_else(|| "missing user app reference".into())
}

fn query(path: &str, args: &[&str]) -> Result<String> {
    let output = command(path).args(args).output()?;
    if !output.status.success() || !output.stderr.is_empty() {
        return Err("installer could not verify removal target".into());
    }
    Ok(String::from_utf8(output.stdout)?)
}

fn apt_target(r: &Removal, status: &str, manual: &str) -> Result<String> {
    let fields: Vec<_> = status
        .strip_suffix('\n')
        .unwrap_or(status)
        .split('\t')
        .collect();
    let [
        "install ok installed",
        name,
        arch,
        version,
        "no",
        "no",
        "optional" | "extra" | "standard",
    ] = fields[..]
    else {
        return Err("protected, held or invalid dpkg package".into());
    };
    if inventory::apt_name("amd64", name, arch).as_ref() != Some(&r.name)
        || version != r.version
        || !manual
            .lines()
            .any(|line| line == r.name || line == format!("{name}:{arch}"))
    {
        return Err("stale or automatic dpkg package".into());
    }
    Ok(format!("{name}:{arch}"))
}

// The socket is a separate privilege boundary. Recheck against the system
// package database, not the agent's PATH, inventory, or choice of platform.
pub(super) fn serve(request: Request, apt: bool) -> Result<()> {
    let r = request.removal;
    validate_native(&r, apt)?;
    let status = if apt {
        if query("/usr/bin/dpkg", &["--print-architecture"])? != "amd64\n" {
            return Err("unsupported native architecture".into());
        }
        let manual = query(
            "/usr/bin/apt-mark",
            &[
                "-o",
                "Dir::Cache::pkgcache=",
                "-o",
                "Dir::Cache::srcpkgcache=",
                "showmanual",
            ],
        )?;
        let row = query(
            "/usr/bin/dpkg-query",
            &[
                "-W",
                "-f=${Status}\t${Package}\t${Architecture}\t${Version}\t${Essential}\t${Protected}\t${Priority}\n",
                "--",
                &r.name,
            ],
        )?;
        let target = apt_target(&r, &row, &manual)?;
        command("/usr/bin/dpkg")
            .args(["--remove", "--", &target])
            .status()?
    } else {
        // Use the host config for local source classification and HoldPkg.
        let filter = if r.source == "foreign" {
            "-Qem"
        } else {
            "-Qen"
        };
        let row = query("/usr/bin/pacman", &[filter, "--", &r.name])?;
        if row != format!("{} {}\n", r.name, r.version) {
            return Err("stale or automatic pacman package".into());
        }
        command("/usr/bin/pacman")
            .args(["-R", "--noconfirm", "--", &r.name])
            .status()?
    };
    if !status.success() {
        return Err("native removal failed".into());
    }
    Ok(())
}

#[cfg(test)]
#[path = "removal_tests.rs"]
mod tests;
