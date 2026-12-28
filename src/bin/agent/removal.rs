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
    if packmesh::protected_package(name) {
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
        || !row["dependency"].is_boolean()
        // APT marks ordinary programs from the system installer as dependencies. dpkg still
        // refuses to remove a package that another one needs.
        || (row["dependency"] == true && r.source != "apt")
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

fn apt_target(r: &Removal, status: &str) -> Result<String> {
    // A library can be installed for several architectures, with one row for each.
    let mut rows = status
        .lines()
        .map(|row| row.split('\t').collect::<Vec<_>>())
        .filter(|fields| {
            matches!(fields[..], [_, name, arch, ..]
                if inventory::apt_name("amd64", name, arch).as_ref() == Some(&r.name))
        });
    let (Some(fields), None) = (rows.next(), rows.next()) else {
        return Err("dpkg does not list exactly one such package".into());
    };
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
        return Err(
            "the package is held, or the system marks it as essential, required or important"
                .into(),
        );
    };
    if version != r.version {
        return Err("stale dpkg package".into());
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
        let row = query(
            "/usr/bin/dpkg-query",
            &[
                "-W",
                "-f=${Status}\t${Package}\t${Architecture}\t${Version}\t${Essential}\t${Protected}\t${Priority}\n",
                "--",
                &r.name,
            ],
        )?;
        let target = apt_target(&r, &row)?;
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
