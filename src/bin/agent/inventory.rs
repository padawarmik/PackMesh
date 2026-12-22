use super::{Packages, Result};
use serde_json::{Value, json};
use std::process::Command;

// A hung child would keep the oneshot service active and stop the timer from polling.
pub(super) fn bounded(seconds: &str, program: &str) -> Command {
    let mut cmd = Command::new("/usr/bin/timeout");
    cmd.args(["-k", "5", seconds, program]);
    cmd
}

pub(super) fn query(program: &str, args: &[&str]) -> Result<Option<String>> {
    let output = bounded("60", program).args(args).output()?;
    // timeout(1) reports a missing program as 127.
    if output.status.code() == Some(127) {
        return Ok(None);
    }
    // Pacman exits 1 when no packages match a query filter.
    let empty_filter = matches!(args, ["-Qmq" | "-Qdq"])
        && output.status.code() == Some(1)
        && output.stdout.is_empty()
        && output.stderr.is_empty();
    if !output.status.success() && !empty_filter {
        return Err("inventory query failed".into());
    }
    Ok(Some(String::from_utf8(output.stdout)?))
}

#[path = "apt_inventory.rs"]
mod apt_inventory;
pub(super) use apt_inventory::{apt_name, apt_names, native_arch};

fn subset(flag: &str) -> Result<Packages> {
    let names = query("pacman", &[flag])?.ok_or("pacman unavailable")?;
    let mut result = Packages::new();
    for name in names.split_terminator('\n') {
        if name.len() > 255 || !result.insert(name.to_owned()) || result.len() > MAX_ENTRIES {
            return Err("invalid pacman subset".into());
        }
    }
    Ok(result)
}

fn flatpak_apps() -> Result<Option<String>> {
    query(
        "flatpak",
        &["list", "--user", "--app", "--columns=application,version"],
    )
}

pub(super) fn read(apt: bool, removal: Option<&packmesh::Removal>) -> Result<Value> {
    let apps = flatpak_apps()?;
    if apps.is_none() && removal.is_some_and(|r| r.source == "flatpak") {
        return Err("cannot verify user Flatpak inventory".into());
    }
    if apt {
        return apt_inventory::apt(&apps.unwrap_or_default());
    }
    let packages = query("pacman", &["-Q"])?;
    if removal.is_some() && packages.as_deref().is_none_or(str::is_empty) {
        return Err("cannot verify pacman inventory".into());
    }
    if packages.is_none() && apps.is_none() {
        return Err("no package manager".into());
    }
    let (foreign, dependencies) = if packages.is_some() {
        (subset("-Qmq")?, subset("-Qdq")?)
    } else {
        Default::default()
    };
    snapshot(
        packages.as_deref().unwrap_or_default(),
        foreign,
        dependencies,
        apps.as_deref().unwrap_or_default(),
    )
}

const MAX_ENTRIES: usize = 25_000;

fn snapshot(
    packages: &str,
    mut foreign: Packages,
    mut dependencies: Packages,
    apps: &str,
) -> Result<Value> {
    let mut rows = Vec::new();
    let mut names = Packages::new();
    for (input, flatpak) in [(packages, false), (apps, true)] {
        for line in input.split_terminator('\n') {
            let (name, version) = if flatpak {
                line.split_once('\t').unwrap_or((line, ""))
            } else {
                line.split_once(' ').ok_or("invalid pacman output")?
            };
            if rows.len() >= MAX_ENTRIES
                || name.len() > 255
                || name.contains(':')
                || version.len() > 256
                || version.contains(char::is_control)
                || (!flatpak && version.contains(' '))
            {
                return Err("invalid inventory row".into());
            }
            let (key, source, dependency) = if flatpak {
                (format!("flatpak:{name}"), "flatpak", false)
            } else {
                let source = if foreign.remove(name) {
                    "foreign"
                } else {
                    "pacman"
                };
                (name.to_owned(), source, dependencies.remove(name))
            };
            if !names.insert(key) {
                return Err("duplicate inventory entry".into());
            }
            rows.push(
                json!({"name":name,"version":version,"source":source,"dependency":dependency}),
            );
        }
    }
    if !foreign.is_empty() || !dependencies.is_empty() {
        return Err("inconsistent pacman queries".into());
    }
    packmesh::check_packages(&names).map_err(|_| "invalid inventory name")?;
    Ok(Value::Array(rows))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hung_queries_end_and_missing_programs_are_absent() {
        let status = bounded("1", "sleep").arg("60").status().unwrap();
        assert_eq!(status.code(), Some(124));
        assert!(query("packmesh-no-such-program", &[]).unwrap().is_none());
    }

    #[test]
    fn invalid_rows_discard_the_snapshot() {
        let parse = |pkgs: &str, apps: &str| snapshot(pkgs, Packages::new(), Packages::new(), apps);
        for bad in [
            "aur:bad 1",
            "flatpak:org.app.Bad 2",
            "bad/name 2",
            "git 1\ngit 2",
            "git 1 extra",
            "git 2\r\n",
            &format!("{} 1", "a".repeat(256)),
            &format!("a {}", "é".repeat(129)),
        ] {
            assert!(parse(bad, "").is_err());
        }
        for bad in [
            "bad\t1",
            "org.app.Bad\t1\u{85}",
            "org.app.Bad\t1\norg.app.Bad\t2",
        ] {
            assert!(parse("git 1", bad).is_err());
        }
        assert!(
            snapshot(
                "git 1",
                Packages::from(["other".into()]),
                Packages::new(),
                ""
            )
            .is_err()
        );
        assert!(parse("org.app.Test 1", "org.app.Test\t2").is_ok());
        assert!(parse(&format!("{} {}", "a".repeat(255), "é".repeat(128)), "").is_ok());
    }

    #[test]
    fn limit_spans_both_ecosystems() {
        let packages: String = (0..25_000).map(|n| format!("p{n} 1\n")).collect();
        assert!(
            snapshot(
                &packages,
                Packages::new(),
                Packages::new(),
                "org.app.Test\t2"
            )
            .is_err()
        );
    }
}
