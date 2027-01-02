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

/// Whether the published profile turns on security checks, sent with `/packages`.
pub const SECURITY_CHECKS_HEADER: &str = "x-packmesh-security-checks";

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
    #[serde(default)]
    maintenance: BTreeMap<String, GroupWindow>,
    /// Groups that turn on update and vulnerability checks for their devices.
    #[serde(default)]
    security_checks: BTreeSet<String>,
    #[serde(default)]
    configs: BTreeMap<String, AppConfig>,
    devices: BTreeMap<String, Device>,
}

/// Text by path relative to `~/.config/APP`.
pub type ConfigFiles = BTreeMap<String, String>;

/// Configuration of one application for its groups and devices.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AppConfig {
    files: ConfigFiles,
    #[serde(default)]
    groups: BTreeSet<String>,
    #[serde(default)]
    devices: BTreeSet<String>,
    /// Local changes of this device are published without review.
    source: Option<String>,
}

pub const MAX_CONFIG_FILE: usize = 64 * 1024;
/// Never synced, so a shared file can include settings of one device.
pub const LOCAL_CONFIG: &str = "local.conf";

/// Both sides check this: the paths come from another device or the dashboard.
pub fn check_config(app: &str, files: &ConfigFiles) -> Result<(), String> {
    if !valid_device(app) || app == "packmesh" {
        return Err(format!("invalid config name: {app:?}"));
    }
    if files.is_empty() || files.len() > 64 {
        return Err(format!("config {app}: expected 1 to 64 files"));
    }
    if files.values().map(String::len).sum::<usize>() > 512 * 1024 {
        return Err(format!("config {app}: larger than 512 KiB"));
    }
    for (path, text) in files {
        if path.len() > 200
            || path.contains('\\')
            || path.contains(char::is_control)
            || path.split('/').any(|p| matches!(p, "" | "." | ".."))
            || path.rsplit('/').next() == Some(LOCAL_CONFIG)
            // A file cannot also be a directory.
            || path.match_indices('/').any(|(i, _)| files.contains_key(&path[..i]))
        {
            return Err(format!("config {app}: invalid path {path:?}"));
        }
        if text.len() > MAX_CONFIG_FILE || text.contains('\0') {
            return Err(format!("config {app}: {path:?} is not text up to 64 KiB"));
        }
    }
    Ok(())
}

/// Weekly window for full system upgrades, in local time of its time zone.
/// An end before the start falls on the next day.
#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct GroupWindow {
    timezone: String,
    days: BTreeSet<String>,
    start: String,
    end: String,
}

impl GroupWindow {
    // The server checks time zone names against its database before publishing.
    fn valid(&self) -> bool {
        let time = |s: &str| {
            s.len() == 5
                && s.split_once(':').is_some_and(|(h, m)| {
                    let number = |s: &str, limit| {
                        s.len() == 2
                            && s.bytes().all(|b| b.is_ascii_digit())
                            && s.parse::<u8>().is_ok_and(|n| n < limit)
                    };
                    number(h, 24) && number(m, 60)
                })
        };
        !self.timezone.is_empty()
            && !self.days.is_empty()
            && self.days.iter().all(|day| {
                matches!(
                    day.as_str(),
                    "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun"
                )
            })
            && time(&self.start)
            && time(&self.end)
            && self.start != self.end
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Device {
    /// Ignored: agents always update. Kept so that older saved profiles stay valid.
    #[serde(default, rename = "auto_update")]
    _auto_update: bool,
    /// Overrides the groups when set.
    security_checks: Option<bool>,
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
        for (group, window) in &profiles.maintenance {
            if !profiles.groups.contains_key(group) || !window.valid() {
                return Err(format!("invalid maintenance for {group:?}"));
            }
        }
        for group in &profiles.security_checks {
            if !profiles.groups.contains_key(group) {
                return Err(format!("unknown group {group:?} in security_checks"));
            }
        }
        for (app, config) in &profiles.configs {
            check_config(app, &config.files)?;
            if let Some(name) = (config.groups.iter())
                .find(|group| !profiles.groups.contains_key(*group))
                .or_else(|| {
                    (config.devices.iter().chain(&config.source))
                        .find(|name| !profiles.contains(name))
                })
            {
                return Err(format!("config {app}: unknown group or device {name:?}"));
            }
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

    pub fn maintenance(&self) -> &BTreeMap<String, GroupWindow> {
        &self.maintenance
    }

    /// Assigned groups that restrict when the device may be upgraded.
    pub fn maintenance_groups(&self, name: &str) -> Vec<&str> {
        self.devices
            .get(name)
            .into_iter()
            .flat_map(|d| &d.groups)
            .filter(|group| self.maintenance.contains_key(*group))
            .map(String::as_str)
            .collect()
    }

    pub fn contains(&self, name: &str) -> bool {
        self.devices.contains_key(name)
    }

    pub fn config(&self, app: &str) -> Option<&ConfigFiles> {
        self.configs.get(app).map(|config| &config.files)
    }

    /// Configs assigned to the device, directly or through a group.
    pub fn configs(&self, name: &str) -> BTreeMap<&str, &ConfigFiles> {
        let groups = self.devices.get(name).map(|d| &d.groups);
        self.configs
            .iter()
            .filter(|(_, config)| {
                config.devices.contains(name)
                    || groups.is_some_and(|groups| !groups.is_disjoint(&config.groups))
            })
            .map(|(app, config)| (app.as_str(), &config.files))
            .collect()
    }

    /// Assigned configs that the device may publish. Only in Auto, like other access to files.
    pub fn config_sources(&self, name: &str) -> Vec<&str> {
        if self.mode(name) != Some(Mode::Auto) {
            return Vec::new();
        }
        (self.configs(name).into_keys())
            .filter(|app| self.configs[*app].source.as_deref() == Some(name))
            .collect()
    }

    pub fn security_checks(&self, name: &str) -> bool {
        self.devices.get(name).is_some_and(|d| {
            d.security_checks
                .unwrap_or_else(|| !d.groups.is_disjoint(&self.security_checks))
        })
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

// Match the Windows agent: an exact ID from any Windows source suffices.
fn windows_id(name: &str) -> Option<String> {
    let (source, id) = name.split_once(':')?;
    matches!(source, "winget" | "choco" | "registry").then(|| id.to_ascii_lowercase())
}

/// Explicitly installed packages the profile does not mention. Protected system
/// packages and Windows package managers are expected on every host.
pub fn unmanaged_packages(desired: &Packages, explicit: &Packages) -> Packages {
    let ids: Packages = desired.iter().filter_map(|p| windows_id(p)).collect();
    explicit
        .iter()
        .filter(|name| match windows_id(name) {
            Some(id) => {
                !ids.contains(&id)
                    && !id.starts_with("packmesh")
                    && !id.starts_with("chocolatey")
                    && !matches!(id.as_str(), "microsoft.desktopappinstaller" | "winget")
            }
            None => {
                !desired.contains(*name)
                    && !desired.contains(&format!("aur:{name}"))
                    && (name.starts_with("flatpak:") || !protected_package(name))
            }
        })
        .cloned()
        .collect()
}

pub fn missing_packages(desired: &Packages, installed: &Packages) -> Packages {
    let ids: Packages = installed.iter().filter_map(|p| windows_id(p)).collect();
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
