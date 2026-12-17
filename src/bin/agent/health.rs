use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    process::Command,
};

// Only compare the same kernel flavour. A second boot option is not a pending reboot.
fn installed(running: &str, releases: &[String]) -> Option<String> {
    if releases.iter().any(|r| r == running) {
        return Some(running.to_owned());
    }
    let flavour = |s: &str| {
        s.trim_start_matches(|c: char| c.is_ascii_digit() || c == '.' || c == '-')
            .trim_end_matches(|c: char| c.is_ascii_digit() || c == '-')
            .to_owned()
    };
    let target = flavour(running);
    let mut candidates = releases
        .iter()
        .filter(|r| !target.is_empty() && flavour(r) == target);
    let release = candidates.next()?;
    candidates.next().is_none().then(|| release.clone())
}

fn updates(status: i32, text: &str) -> Option<BTreeMap<&str, (&str, &str)>> {
    if status == 2 && text.is_empty() {
        return Some(BTreeMap::new());
    }
    if status != 0 || text.is_empty() {
        return None;
    }
    let mut result = BTreeMap::new();
    for line in text.lines() {
        let fields: Vec<_> = line.split_whitespace().collect();
        let [name, old, "->", new] = fields[..] else {
            return None;
        };
        if new.len() > 256
            || new.contains(char::is_control)
            || result.insert(name, (old, new)).is_some()
        {
            return None;
        }
    }
    Some(result)
}

fn annotate(
    system: &mut Value,
    rows: &mut [Value],
    pending: Option<BTreeMap<&str, (&str, &str)>>,
    audit: Option<&str>,
) {
    let vulnerable: Option<BTreeSet<_>> = audit.map(|text| text.lines().collect());
    let mut update_count = 0;
    let mut vulnerable_count = 0;
    for row in rows {
        if row["source"] == "flatpak" {
            continue;
        }
        let name = row["name"].as_str().unwrap();
        let affected = vulnerable.as_ref().is_some_and(|set| set.contains(name));
        if let Some((old, new)) = pending.as_ref().and_then(|map| map.get(name))
            && row["version"] == *old
        {
            row["update"] = json!(new);
            update_count += 1;
        }
        if affected {
            row["vulnerable"] = json!(true);
            vulnerable_count += 1;
        }
    }
    if pending.is_some() {
        system["pending_updates"] = json!(update_count);
    }
    if vulnerable.is_some() {
        system["vulnerable_packages"] = json!(vulnerable_count);
    }
}

pub(super) fn collect(report: &mut Value) {
    let system = &mut report["system"];
    let releases: Vec<_> = fs::read_dir("/usr/lib/modules")
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.path().join("vmlinuz").is_file() && e.path().join("pkgbase").is_file())
        .filter_map(|e| e.file_name().into_string().ok())
        .collect();
    if let Some(release) = installed(system["kernel"].as_str().unwrap(), &releases) {
        system["installed_kernel"] = json!(release);
    }
    let result = check_updates();
    let pending = result
        .as_ref()
        .and_then(|out| updates(out.status.code()?, std::str::from_utf8(&out.stdout).ok()?));
    let audit = Command::new("timeout")
        .args(["-k", "5", "20", "arch-audit", "-qq", "--color", "never"])
        .output()
        .ok()
        .filter(|out| out.status.success())
        .and_then(|out| String::from_utf8(out.stdout).ok());
    let mut rows = report["inventory"].take();
    annotate(
        &mut report["system"],
        rows.as_array_mut().unwrap(),
        pending,
        audit.as_deref(),
    );
    report["inventory"] = rows;
}
fn check_updates() -> Option<std::process::Output> {
    use std::os::unix::fs::DirBuilderExt;
    let mut random = [0; 16];
    getrandom::fill(&mut random).ok()?;
    let db = std::env::temp_dir().join(format!("packmesh-{:032x}", u128::from_ne_bytes(random)));
    fs::DirBuilder::new().mode(0o700).create(&db).ok()?;
    let result = Command::new("timeout")
        .args(["-k", "5", "60", "checkupdates", "--nocolor"])
        .env("CHECKUPDATES_DB", &db)
        .env("LC_ALL", "C")
        .output();
    let _ = fs::remove_dir_all(db);
    result.ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn same_flavour_only() {
        let kernels = ["6.9-arch1-2".into(), "6.8-1-lts".into()];
        assert_eq!(installed("6.8-1-lts", &kernels), Some(kernels[1].clone()));
        assert_eq!(installed("6.8-arch2-1", &kernels), Some(kernels[0].clone()));
        assert_eq!(installed("6.8-1-zen", &kernels), None);
        assert_eq!(
            installed("6.8-1-lts", &["6.9-1-lts".into(), "6.10-1-lts".into()]),
            None
        );
    }
    #[test]
    fn errors_are_not_zero_and_findings_are_unique() {
        assert!(updates(1, "").is_none());
        assert!(updates(0, "broken").is_none());
        assert!(updates(2, "").unwrap().is_empty());
        let mut rows = [
            json!({"source":"pacman","name":"git","version":"1"}),
            json!({"source":"flatpak","name":"git"}),
        ];
        let mut system = json!({});
        annotate(
            &mut system,
            &mut rows,
            updates(0, "git 1 -> 2\n"),
            Some("git\ngit\n"),
        );
        assert_eq!(system, json!({"pending_updates":1,"vulnerable_packages":1}));
        assert_eq!(rows[0]["update"], "2");
        assert_eq!(rows[0]["vulnerable"], true);
        assert!(rows[1]["vulnerable"].is_null());
    }
}
