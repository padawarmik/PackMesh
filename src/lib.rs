use serde::Deserialize;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct MaintenanceWindow {
    pub starts: u64,
    pub ends: u64,
}
#[derive(Deserialize, serde::Serialize)]
#[serde(untagged, deny_unknown_fields)]
pub enum MaintenancePolicy {
    Local(MaintenanceWindow),
    Central { device: String, public_key: String },
}

impl MaintenancePolicy {
    pub fn valid(&self) -> bool {
        match self {
            Self::Local(w) => w.valid(),
            Self::Central { device, public_key } => {
                valid_device(device)
                    && public_key.len() == 64
                    && public_key.bytes().all(|b| b.is_ascii_hexdigit())
            }
        }
    }
}

pub fn rollout_message(device: &str, id: i64, starts: u64, ends: u64) -> Vec<u8> {
    format!("packmesh:system-upgrade:v1:{device}:{id}:{starts}:{ends}").into_bytes()
}

impl MaintenanceWindow {
    pub fn valid(&self) -> bool {
        self.starts < self.ends && self.ends <= 253_402_300_799
    }
}

#[derive(Default, Deserialize, serde::Serialize, PartialEq)]
pub struct PollStamp {
    pub revision: i64,
    pub server_version: String,
    pub update_generation: i32,
}

#[derive(Clone, Debug, Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct Removal {
    pub name: String,
    pub source: String,
    pub version: String,
}

#[derive(Deserialize, serde::Serialize)]
pub struct PollReply {
    pub operation_id: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub removal: Option<Removal>,
    #[serde(flatten)]
    pub stamp: PollStamp,
}

pub type Packages = BTreeSet<String>;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    #[default]
    ReadOnly,
    Manual,
    Auto,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Profiles {
    #[serde(default)]
    mappings: BTreeMap<String, BTreeMap<Platform, String>>,
    groups: BTreeMap<String, Packages>,
    devices: BTreeMap<String, Device>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Device {
    #[serde(default)]
    auto_update: bool,
    #[serde(default)]
    mode: Mode,
    groups: BTreeSet<String>,
    #[serde(default)]
    include: Packages,
    #[serde(default)]
    exclude: Packages,
    #[serde(default)]
    files: BTreeMap<String, String>,
    #[serde(default)]
    local_files: BTreeSet<String>,
}

mod platform;
pub use platform::{Platform, valid_apt_name};
mod protected;
pub use protected::protected_package;

impl Profiles {
    pub fn parse(json: &str) -> Result<Self, String> {
        let profiles: Self = serde_json::from_str(json).map_err(|e| e.to_string())?;
        for (name, device) in &profiles.devices {
            if !valid_device(name) {
                return Err(format!("invalid device: {name:?}"));
            }
            for group in &device.groups {
                if !profiles.groups.contains_key(group) {
                    return Err(format!("unknown group {group:?} for {name}"));
                }
            }
            if device
                .local_files
                .iter()
                .any(|id| !valid_device(id) || device.files.contains_key(id))
            {
                return Err(format!("invalid local file ID for {name}"));
            }
            for (id, text) in &device.files {
                if !valid_device(id) || text.len() > 65536 || text.contains('\0') {
                    return Err(format!("invalid file for {name}"));
                }
            }
            check_packages(&device.include)?;
            check_packages(&device.exclude)?;
        }
        for packages in profiles.groups.values() {
            check_packages(packages)?;
        }
        for (alias, targets) in &profiles.mappings {
            if alias.contains(':')
                || targets.is_empty()
                || targets
                    .iter()
                    .any(|(os, name)| name.starts_with("flatpak:") || !os.supports(name))
            {
                return Err(format!("invalid mapping for {alias:?}"));
            }
            check_packages(
                &std::iter::once(alias)
                    .chain(targets.values())
                    .cloned()
                    .collect(),
            )?;
        }
        Ok(profiles)
    }

    pub fn devices(&self) -> impl Iterator<Item = &str> {
        self.devices.keys().map(String::as_str)
    }

    pub fn auto_update(&self, name: &str) -> bool {
        self.devices.get(name).is_some_and(|d| d.auto_update)
    }

    pub fn flatpak_auto(&self, name: &str) -> bool {
        self.devices.get(name).is_some_and(|d| {
            d.mode == Mode::Auto && !d.groups.contains("server") && !d.exclude.contains("flatpak")
        })
    }

    pub fn mode(&self, name: &str) -> Option<Mode> {
        self.devices.get(name).map(|d| d.mode)
    }

    pub fn local_files(&self, name: &str) -> Option<&BTreeSet<String>> {
        self.devices.get(name).map(|d| &d.local_files)
    }

    pub fn files(&self, name: &str) -> Option<&BTreeMap<String, String>> {
        self.devices.get(name).map(|d| &d.files)
    }

    pub fn desired(&self, name: &str) -> Option<Packages> {
        self.desired_for(name, Platform::Arch)
    }
    pub fn desired_for(&self, name: &str, platform: Platform) -> Option<Packages> {
        let device = self.devices.get(name)?;
        let mut packages = device.include.clone();
        for group in &device.groups {
            packages.extend(self.groups.get(group)?.iter().cloned());
        }
        let normalize = |name: String| {
            if platform.is_apt()
                && valid_apt_name(&name)
                && let Some(base) = name.strip_suffix(":amd64")
            {
                return base.to_owned();
            }
            name
        };
        let excluded: Packages = device
            .exclude
            .iter()
            .cloned()
            .map(normalize)
            .map(|p| package_key(&p))
            .collect();
        let mut seen = Packages::new();
        Some(
            packages
                .into_iter()
                .map(normalize)
                .filter(|alias| !excluded.contains(&package_key(alias)))
                .map(|alias| {
                    self.mappings
                        .get(&alias)
                        .and_then(|targets| targets.get(&platform))
                        .cloned()
                        .unwrap_or(alias)
                })
                .map(normalize)
                .filter(|name| platform.supports(name))
                .filter(|name| {
                    let key = package_key(name);
                    !excluded.contains(&key) && seen.insert(key)
                })
                .collect(),
        )
    }
}
// Normalize only source-qualified Windows IDs, never aliases or Linux names.
fn package_key(name: &str) -> String {
    if name.starts_with("winget:") || name.starts_with("choco:") {
        name.to_ascii_lowercase()
    } else {
        name.to_owned()
    }
}

pub fn missing_packages(desired: &Packages, installed: &Packages) -> Packages {
    // Match the Windows agent: an exact ID from any Windows source suffices.
    let windows_id = |name: &String| {
        let (source, id) = name.split_once(':')?;
        matches!(source, "winget" | "choco" | "registry").then(|| id.to_ascii_lowercase())
    };
    let ids: Packages = installed.iter().filter_map(windows_id).collect();
    desired
        .difference(installed)
        .filter(|p| !windows_id(p).is_some_and(|id| ids.contains(&id)))
        .filter(|p| {
            !p.strip_prefix("aur:")
                .is_some_and(|n| installed.contains(n))
        })
        .cloned()
        .collect()
}

pub fn valid_device(name: &str) -> bool {
    !name.is_empty()
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
}

pub fn check_packages(names: &Packages) -> Result<(), String> {
    for package in names {
        if let Some(app) = package.strip_prefix("flatpak:") {
            if app.split('.').count() < 3
                || !app
                    .split('.')
                    .all(|part| valid_device(part) && !part.starts_with('-'))
            {
                return Err(format!("invalid Flatpak ID: {app:?}"));
            }
            continue;
        }
        if valid_apt_name(package) || Platform::Windows.supports(package) {
            continue;
        }
        let name = package.strip_prefix("aur:").unwrap_or(package);
        if name.is_empty()
            || name.starts_with(['-', '.'])
            || !name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"@._+-".contains(&b))
        {
            return Err(format!("invalid package: {name:?}"));
        }
    }
    Ok(())
}

pub fn valid_hostname(host: &str) -> bool {
    !host.is_empty()
        && host.len() <= 64
        && host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".-_".contains(&b))
}
