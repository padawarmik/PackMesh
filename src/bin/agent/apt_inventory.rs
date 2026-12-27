use super::{MAX_ENTRIES, Packages, Result, query};
use serde_json::{Value, json};
use std::collections::BTreeMap;

struct Package {
    version: String,
    /// Name and version of the source package.
    origin: (String, String),
}
type Installed = BTreeMap<String, Package>;

pub(crate) fn native_arch() -> Result<String> {
    let output = query("dpkg", &["--print-architecture"])?.ok_or("dpkg unavailable")?;
    let arch = output.strip_suffix('\n').unwrap_or(&output);
    if arch != "amd64" {
        return Err("APT support requires amd64".into());
    }
    Ok(arch.to_owned())
}

fn valid_arch(arch: &str) -> bool {
    !arch.is_empty()
        && arch
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

pub(crate) fn apt_name(native: &str, name: &str, arch: &str) -> Option<String> {
    if name.contains(':') || !valid_arch(arch) {
        return None;
    }
    let key = if arch == native || arch == "all" {
        name.to_owned()
    } else {
        format!("{name}:{arch}")
    };
    packmesh::valid_apt_name(&key).then_some(key)
}

fn parse(native: &str, text: &str) -> Result<Installed> {
    let mut installed = Installed::new();
    for line in text.split_terminator('\n') {
        let fields: Vec<_> = line.split('\t').collect();
        let [status, name, arch, version, source, source_version] = fields[..] else {
            return Err("invalid dpkg row".into());
        };
        let state = status.split(' ').collect::<Vec<_>>();
        match state[..] {
            [
                "unknown" | "install" | "hold" | "deinstall" | "purge",
                "ok" | "reinstreq",
                "installed",
            ] => (),
            [
                _,
                _,
                "not-installed" | "config-files" | "half-installed" | "unpacked"
                | "half-configured" | "triggers-awaited" | "triggers-pending",
            ] => continue,
            _ => return Err("invalid dpkg status".into()),
        }
        let key = apt_name(native, name, arch).ok_or("invalid dpkg package")?;
        if version.is_empty()
            || version.len() > 256
            || !version.bytes().all(|b| b.is_ascii_graphic())
            || installed.len() >= MAX_ENTRIES
            || installed
                .insert(
                    key,
                    Package {
                        version: version.to_owned(),
                        origin: (source.to_owned(), source_version.to_owned()),
                    },
                )
                .is_some()
        {
            return Err("invalid dpkg inventory".into());
        }
    }
    if installed.is_empty() {
        return Err("empty dpkg inventory".into());
    }
    Ok(installed)
}

fn installed(native: &str) -> Result<Installed> {
    let text = query(
        "dpkg-query",
        &[
            "-W",
            "-f=${Status}\t${Package}\t${Architecture}\t${Version}\t${source:Package}\t${source:Version}\n",
        ],
    )?
    .ok_or("dpkg-query unavailable")?;
    parse(native, &text)
}

pub(crate) fn apt_names() -> Result<Packages> {
    Ok(installed(&native_arch()?)?.into_keys().collect())
}

pub(crate) fn apt(apps: &str) -> Result<Value> {
    let native = native_arch()?;
    let packages = installed(&native)?;
    let auto = query(
        "apt-mark",
        &[
            "-o",
            "Dir::Cache::pkgcache=",
            "-o",
            "Dir::Cache::srcpkgcache=",
            "showauto",
        ],
    )?
    .ok_or("apt-mark unavailable")?;
    snapshot(packages, &native, &auto, apps)
}

fn snapshot(packages: Installed, native: &str, auto: &str, apps: &str) -> Result<Value> {
    let mut dependencies = Packages::new();
    for line in auto.split_terminator('\n') {
        let (name, arch) = line.split_once(':').unwrap_or((line, native));
        let key = apt_name(native, name, arch).ok_or("invalid apt-mark package")?;
        if !packages.contains_key(&key) || !dependencies.insert(key) {
            return Err("inconsistent apt-mark inventory".into());
        }
    }
    let Value::Array(flatpaks) = super::snapshot("", Packages::new(), Packages::new(), apps)?
    else {
        unreachable!()
    };
    if packages.len() + flatpaks.len() > MAX_ENTRIES {
        return Err("inventory too large".into());
    }
    let mut rows: Vec<_> = packages
        .into_iter()
        .map(|(name, package)| {
            let dependency = dependencies.contains(&name);
            let (source, version) = package.origin;
            let same = name.split(':').next() == Some(&*source) && version == package.version;
            let mut row = json!({"source":"apt", "name":name, "version":package.version, "dependency":dependency});
            if !same
                && packmesh::valid_apt_name(&source)
                && (1..=256).contains(&version.len())
                && version.bytes().all(|b| b.is_ascii_graphic())
            {
                row["origin"] = json!({"name":source,"version":version});
            }
            row
        })
        .collect();
    rows.extend(flatpaks);
    Ok(Value::Array(rows))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn rejects_partial_or_inconsistent_inventory() {
        let good = "install ok installed\tbash\tamd64\t5.2\tbash\t5.2\n";
        for bad in [
            "",
            "broken",
            "invalid invalid installed\tbash\tamd64\t5.2\tbash\t5.2",
            "install ok installed\tbash\tamd64\t5.2",
            "install ok installed\tbash\tamd64\t\tbash\t5.2",
            &format!("{good}{good}"),
        ] {
            assert!(parse("amd64", bad).is_err(), "{bad:?}");
        }
        for auto in ["bash\nbash:amd64", "absent", "bash:i386"] {
            assert!(snapshot(parse("amd64", good).unwrap(), "amd64", auto, "").is_err());
        }
    }

    #[test]
    fn installed_includes_holds_and_distinguishes_architectures() {
        let text = "install ok installed\tlibc6\tamd64\t2.36\tglibc\t2.36\n\
                    hold ok installed\tlibc6\ti386\t2.35\tglibc\t2.35\n\
                    install ok installed\ttzdata\tall\t1:2024a-1\ttzdata\t1:2024a-1\n\
                    deinstall ok config-files\tremoved\tall\t1\tremoved\t1\n\
                    install ok unpacked\tpartial\tamd64\t1\tpartial\t1\n";
        let installed = parse("amd64", text).unwrap();
        assert_eq!(
            installed.keys().cloned().collect::<Vec<_>>(),
            ["libc6", "libc6:i386", "tzdata"]
        );
        let rows = snapshot(
            installed,
            "amd64",
            "libc6:i386\ntzdata\n",
            "org.app.Test\t2",
        )
        .unwrap();
        assert_eq!(
            rows,
            json!([
                {"source":"apt","name":"libc6","version":"2.36","dependency":false,"origin":{"name":"glibc","version":"2.36"}},
                {"source":"apt","name":"libc6:i386","version":"2.35","dependency":true,"origin":{"name":"glibc","version":"2.35"}},
                {"source":"apt","name":"tzdata","version":"1:2024a-1","dependency":true},
                {"source":"flatpak","name":"org.app.Test","version":"2","dependency":false}
            ])
        );
    }
}
