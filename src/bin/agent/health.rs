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

fn updates(status: i32, text: &str) -> Option<BTreeMap<String, (&str, &str)>> {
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
            || result.insert(name.to_owned(), (old, new)).is_some()
        {
            return None;
        }
    }
    Some(result)
}

// arch-audit filters JSON groups to affected installed packages. Its text
// formats instead merge severity and fixed versions across unrelated CVEs.
#[derive(serde::Deserialize)]
struct AuditGroup<'a> {
    #[serde(borrow)]
    packages: Vec<&'a str>,
    #[serde(default)]
    issues: Vec<&'a str>,
    severity: Option<&'a str>,
    fixed: Option<&'a str>,
}

fn valid_cve(id: &str) -> bool {
    let Some((year, number)) = id.strip_prefix("CVE-").and_then(|s| s.split_once('-')) else {
        return false;
    };
    year.len() == 4
        && (4..=16).contains(&number.len())
        && year
            .bytes()
            .chain(number.bytes())
            .all(|b| b.is_ascii_digit())
}

type Findings<'a> = BTreeMap<&'a str, BTreeSet<(&'a str, &'a str, Option<&'a str>)>>;

fn findings(text: &str) -> Option<Findings<'_>> {
    let groups: Vec<AuditGroup> = serde_json::from_str(text).ok()?;
    let mut result = Findings::new();
    for group in groups {
        let severity = group
            .severity
            .filter(|s| matches!(*s, "Critical" | "High" | "Medium" | "Low"))
            .unwrap_or("Unknown");
        let fixed = group
            .fixed
            .filter(|s| !s.is_empty() && s.len() <= 256 && s.bytes().all(|b| b.is_ascii_graphic()));
        for name in group.packages {
            let entries = result.entry(name).or_default();
            for &cve in &group.issues {
                if valid_cve(cve) {
                    entries.insert((cve, severity, fixed));
                }
            }
        }
    }
    Some(result)
}

fn annotate(
    system: &mut Value,
    rows: &mut [Value],
    pending: Option<BTreeMap<String, (&str, &str)>>,
    audit: Option<&str>,
) {
    let vulnerable = audit.and_then(findings);
    let mut update_count = 0;
    let mut vulnerable_count = 0;
    for row in rows {
        if row["source"] == "flatpak" {
            continue;
        }
        let name = row["name"].as_str().unwrap();
        let affected = vulnerable.as_ref().and_then(|map| map.get(name));
        if let Some((old, new)) = pending.as_ref().and_then(|map| map.get(name))
            && row["version"] == *old
        {
            row["update"] = json!(new);
            update_count += 1;
        }
        if let Some(entries) = affected {
            row["vulnerable"] = json!(true);
            if !entries.is_empty() {
                row["advisories"] = Value::Array(entries.iter().map(|(cve,severity,fixed)| {
                    json!({"cve":cve,"severity":severity,"fixed":fixed})
                }).collect());
            }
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

fn apt_updates<'a>(native: &str, text: &'a str) -> Option<BTreeMap<String, (&'a str, &'a str)>> {
    let mut lines = text.lines();
    if lines.next()? != "Listing..." {
        return None;
    }
    let mut pending = BTreeMap::new();
    for line in lines {
        let (package, rest) = line.split_once('/')?;
        let (candidate, old) = rest.strip_suffix(']')?.split_once(" [upgradable from: ")?;
        let fields: Vec<_> = candidate.split_whitespace().collect();
        let [_, new, arch] = fields[..] else {
            return None;
        };
        let name = super::inventory::apt_name(native, package, arch)?;
        if [old, new]
            .iter()
            .any(|v| v.is_empty() || v.len() > 256 || !v.bytes().all(|b| b.is_ascii_graphic()))
            || pending.insert(name, (old, new)).is_some()
        {
            return None;
        }
    }
    Some(pending)
}

// Only the selected upgrade itself can establish a security origin. A newer
// regular update may supersede a security build; this is not a CVE audit.
const APT_SECURITY: &str = r#"
import json, sys
try:
    import apt
except ModuleNotFoundError:
    sys.exit(77)

def security(o):
    return o.trusted and (
        (o.origin == 'Debian' and o.label == 'Debian-Security') or
        (o.origin == 'Ubuntu' and o.label == 'Ubuntu' and o.archive.endswith('-security')))

rows = []
for pkg in apt.Cache(memonly=True):
    if not pkg.is_upgradable:
        continue
    candidate = pkg.candidate
    if any(security(o) for o in candidate.origins):
        rows.append([pkg.shortname, candidate.architecture, pkg.installed.version, candidate.version])
        if len(rows) == 512:
            break
print(json.dumps(rows))
"#;

fn apt_security(native: &str, inventory: &[Value], code: i32, stdout: &[u8]) -> Value {
    match code {
        77 | 127 => return json!({"source":"apt","status":"unsupported","patches":[]}),
        0 => (),
        _ => return apt_security_error(),
    }
    let Ok(rows) = serde_json::from_slice::<Vec<[String; 4]>>(stdout) else {
        return apt_security_error();
    };
    let installed: BTreeMap<_, _> = inventory
        .iter()
        .filter(|row| row["source"] == "apt")
        .filter_map(|row| Some((row["name"].as_str()?, row["version"].as_str()?)))
        .collect();
    let mut patches = Vec::new();
    for [package, arch, old, fixed] in rows.into_iter().take(512) {
        let Some(name) = super::inventory::apt_name(native, &package, &arch) else {
            return apt_security_error();
        };
        if name.len() > 256
            || fixed.is_empty()
            || fixed.len() > 256
            || !fixed.bytes().all(|b| b.is_ascii_graphic())
        {
            return apt_security_error();
        }
        if installed.get(name.as_str()).copied() == Some(old.as_str()) {
            patches.push(json!({"name":name,"fixed":fixed}));
        }
    }
    json!({"source":"apt","status":"partial","patches":patches})
}

fn apt_security_error() -> Value {
    json!({"source":"apt","status":"error","patches":[]})
}

fn report_apt_security(
    report: &mut Value,
    enabled: bool,
    probe: impl FnOnce(&[Value]) -> Option<Value>,
) {
    if enabled {
        report["system"]["security"] = report["inventory"]
            .as_array()
            .and_then(|rows| probe(rows))
            .unwrap_or_else(apt_security_error);
    }
}

pub(super) fn apt(report: &mut Value, security_reports: bool) {
    // Use existing lists only. Disable on-disk cache generation even when run as root.
    let native = super::inventory::native_arch();
    report_apt_security(report, security_reports, |inventory| {
        let arch = native.as_ref().ok()?;
        let output = super::inventory::bounded("60", "/usr/bin/python3")
            .args(["-IB", "-c", APT_SECURITY])
            .env_remove("APT_CONFIG")
            .output()
            .ok()?;
        Some(apt_security(
            arch,
            inventory,
            output.status.code()?,
            &output.stdout,
        ))
    });
    let Ok(native) = native else {
        return;
    };
    let Ok(output) = Command::new("timeout")
        .args([
            "-k",
            "5",
            "60",
            "apt",
            "-o",
            "Dir::Cache::pkgcache=",
            "-o",
            "Dir::Cache::srcpkgcache=",
            "list",
            "--upgradable",
        ])
        .env("LC_ALL", "C")
        .output()
    else {
        return;
    };
    if !output.status.success() {
        return;
    }
    let pending = std::str::from_utf8(&output.stdout)
        .ok()
        .and_then(|text| apt_updates(&native, text));
    let mut rows = report["inventory"].take();
    if let Some(items) = rows.as_array_mut() {
        annotate(&mut report["system"], items, pending, None);
    }
    report["inventory"] = rows;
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
        .args(["-k", "5", "20", "arch-audit", "--json"])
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
    fn apt_security_only_trusted_vendor_candidates() {
        // Never import the host's apt bindings or open a real package cache.
        let fixtures = r#"
import sys
from types import SimpleNamespace as Obj
def pkg(name, vendor, label, suite, trusted=True, upgrade=True):
    origin = Obj(origin=vendor, label=label, archive=suite, trusted=trusted)
    candidate = Obj(version='2', origins=[origin], architecture='i386')
    return Obj(shortname=name, installed=Obj(version='1'), candidate=candidate, is_upgradable=upgrade)
packages = [pkg('libc6', 'Debian', 'Debian-Security', 'stable-security'),
            pkg('bash', 'Ubuntu', 'Ubuntu', 'noble-security'),
            pkg('regular', 'Ubuntu', 'Ubuntu', 'noble-updates'),
            pkg('third', 'PPA', 'Debian-Security', 'stable-security'),
            pkg('untrusted', 'Ubuntu', 'Ubuntu', 'noble-security', False),
            pkg('current', 'Debian', 'Debian-Security', 'stable-security', upgrade=False)]
sys.modules['apt'] = Obj(Cache=lambda memonly: packages if memonly else sys.exit(1))
"#;
        let output = Command::new("/usr/bin/python3")
            .args(["-IB", "-c", &format!("{fixtures}\n{APT_SECURITY}")])
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert_eq!(
            serde_json::from_slice::<Value>(&output.stdout).unwrap(),
            json!([["libc6", "i386", "1", "2"], ["bash", "i386", "1", "2"]])
        );
    }
    #[test]
    fn apt_security_is_bounded_and_matches_inventory() {
        let rows: Vec<_> = (0..513)
            .map(|i| json!([format!("lib{i}"), "i386", "1", "2"]))
            .collect();
        let inventory: Vec<_> = (0..513)
            .map(|i| json!({"source":"apt","name":format!("lib{i}:i386"),"version":"1"}))
            .collect();
        let check = |code, text: &str| apt_security("amd64", &inventory, code, text.as_bytes());
        let report = check(0, &json!(rows).to_string());
        assert_eq!(report["status"], "partial");
        assert_eq!(report["source"], "apt");
        assert_eq!(report["patches"].as_array().unwrap().len(), 512);
        assert_eq!(
            report["patches"][0],
            json!({"name":"lib0:i386","fixed":"2"})
        );
        for text in [
            "[]",
            r#"[["lib0","amd64","1","2"],["lib1","i386","0","2"]]"#,
        ] {
            assert_eq!(
                check(0, text),
                json!({"source":"apt","status":"partial","patches":[]})
            );
        }
        for text in [
            "",
            "broken",
            r#"[["lib0","i386","1","bad version"]]"#,
            &json!([["lib0", "i386", "1", "a".repeat(257)]]).to_string(),
        ] {
            assert_eq!(check(0, text)["status"], "error");
        }
        assert_eq!(check(124, "[]")["status"], "error");
        assert_eq!(check(77, "")["status"], "unsupported");
    }

    #[test]
    fn apt_security_is_opt_in_and_failure_does_not_claim_zero() {
        let mut report = json!({"system":{},"inventory":[]});
        report_apt_security(&mut report, false, |_| panic!("unexpected probe"));
        assert_eq!(report["system"], json!({}));
        report_apt_security(&mut report, true, |_| None);
        assert_eq!(
            report["system"]["security"],
            json!({"source":"apt","status":"error","patches":[]})
        );
    }

    #[test]
    fn cached_apt_updates_require_matching_version_and_architecture() {
        let text = "Listing...\nlibc6/stable,stable-security 2.37 i386 [upgradable from: 2.36]\n\
                    bash/stable 5.2 amd64 [upgradable from: 5.1]\n\
                    tzdata/stable 1:2025a all [upgradable from: 1:2024a]\n";
        let mut rows = [
            json!({"source":"apt","name":"libc6:i386","version":"2.36"}),
            json!({"source":"apt","name":"libc6","version":"2.36"}),
            json!({"source":"apt","name":"bash","version":"5.0"}),
            json!({"source":"apt","name":"tzdata","version":"1:2024a"}),
        ];
        let mut system = json!({});
        annotate(&mut system, &mut rows, apt_updates("amd64", text), None);
        assert_eq!(system, json!({"pending_updates":2}));
        assert_eq!(rows[0]["update"], "2.37");
        assert!(rows[1]["update"].is_null());
        assert!(rows[2]["update"].is_null());
        assert_eq!(rows[3]["update"], "1:2025a");
        assert!(apt_updates("amd64", "Listing...\n").unwrap().is_empty());
        for bad in ["", "Listing...\nbad", &format!("{text}{text}")] {
            assert!(apt_updates("amd64", bad).is_none());
        }
    }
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
    fn audit_distinguishes_unavailable_clean_and_incomplete_findings() {
        let check = |audit| {
            let mut rows = [json!({"source":"foreign","name":"git"})];
            let mut system = json!({});
            annotate(&mut system, &mut rows, None, audit);
            (system, rows[0].clone())
        };
        for audit in [None, Some(""), Some("[{}]"), Some("broken")] {
            assert_eq!(check(audit).0, json!({}));
        }
        assert_eq!(check(Some("[]")).0, json!({"vulnerable_packages":0}));
        let (system, row) = check(Some(r#"[{"packages":["git"],"issues":["not-a-cve"]}]"#));
        assert_eq!(system, json!({"vulnerable_packages":1}));
        assert_eq!(row["vulnerable"], true);
        assert!(row.get("advisories").is_none());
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
            Some(
                r#"[
                {"packages":["git"],"issues":["CVE-2025-1234","CVE-2025-1234"],"severity":"High","fixed":"1:2-1"},
                {"packages":["git","other"],"issues":["CVE-2025-54321"],"fixed":null}
            ]"#,
            ),
        );
        assert_eq!(system, json!({"pending_updates":1,"vulnerable_packages":1}));
        assert_eq!(rows[0]["update"], "2");
        assert_eq!(rows[0]["vulnerable"], true);
        assert_eq!(
            rows[0]["advisories"],
            json!([
                {"cve":"CVE-2025-1234","severity":"High","fixed":"1:2-1"},
                {"cve":"CVE-2025-54321","severity":"Unknown","fixed":null}
            ])
        );
        assert!(rows[1]["vulnerable"].is_null());
        assert!(rows[1]["advisories"].is_null());
    }
}
