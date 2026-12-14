use serde::Deserialize;
use std::collections::{BTreeMap, BTreeSet};

pub type Packages = BTreeSet<String>;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Profiles {
    groups: BTreeMap<String, Packages>,
    devices: BTreeMap<String, Device>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Device {
    groups: BTreeSet<String>,
    #[serde(default)]
    include: Packages,
    #[serde(default)]
    exclude: Packages,
}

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
            check_packages(&device.include)?;
            check_packages(&device.exclude)?;
        }
        for packages in profiles.groups.values() {
            check_packages(packages)?;
        }
        Ok(profiles)
    }

    pub fn desired(&self, name: &str) -> Option<Packages> {
        let device = self.devices.get(name)?;
        let mut packages = device.include.clone();
        for group in &device.groups {
            packages.extend(self.groups.get(group)?.iter().cloned());
        }
        packages.retain(|p| !device.exclude.contains(p));
        Some(packages)
    }
}
pub fn valid_device(name: &str) -> bool {
    !name.is_empty()
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
}

pub fn check_packages(names: &Packages) -> Result<(), String> {
    for name in names {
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
