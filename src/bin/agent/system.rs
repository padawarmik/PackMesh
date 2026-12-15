use serde_json::{Value, json};
use std::fs;

pub(super) fn summary(packages: Option<usize>) -> Value {
    let release = fs::read_to_string("/etc/os-release")
        .or_else(|_| fs::read_to_string("/usr/lib/os-release"))
        .unwrap_or_default();
    let kernel = fs::read_to_string("/proc/sys/kernel/osrelease").unwrap_or_default();
    let chassis = fs::read_to_string("/sys/class/dmi/id/chassis_type").unwrap_or_default();
    json!({
        "os": os_name(&release),
        "kernel": fact(kernel.trim_end_matches('\n')),
        "kind": kind(chassis.trim()),
        "packages": packages,
    })
}

fn fact(value: &str) -> &str {
    if value.trim().is_empty() || value.len() > 100 || value.contains(char::is_control) {
        "unknown"
    } else {
        value.trim()
    }
}

fn os_name(release: &str) -> &str {
    let Some(name) = release.lines().find_map(|line| line.strip_prefix("NAME=")) else {
        return "unknown";
    };
    for quote in ['"', '\''] {
        if let Some(rest) = name.strip_prefix(quote) {
            return fact(rest.strip_suffix(quote).unwrap_or_default());
        }
    }
    fact(name)
}

fn kind(chassis: &str) -> &'static str {
    // SMBIOS type 3 chassis codes; don't guess based on battery presence.
    match chassis.parse::<u8>() {
        Ok(3..=7 | 13 | 15 | 16 | 35 | 36) => "desktop",
        Ok(8..=10 | 14 | 31 | 32) => "laptop",
        _ => "unknown",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_release_name_is_reported() {
        assert_eq!(
            os_name("PRETTY_NAME=Other\nNAME=\"Arch Linux\"\nVERSION=1"),
            "Arch Linux"
        );
        assert_eq!(os_name("NAME='Test OS'"), "Test OS");
        assert_eq!(os_name("NAME=Test"), "Test");
        assert_eq!(os_name("PRETTY_NAME=Other"), "unknown");
        assert_eq!(os_name("NAME=\"unfinished"), "unknown");
    }

    #[test]
    fn reject_empty_control_and_oversized_facts() {
        for value in ["", "  ", "x\ty", "x\u{85}", &"é".repeat(51)] {
            assert_eq!(fact(value), "unknown");
        }
        assert_eq!(fact(&"é".repeat(50)).len(), 100);
    }

    #[test]
    fn classify_only_recognized_chassis() {
        assert_eq!(kind("3"), "desktop");
        assert_eq!(kind("10"), "laptop");
        for code in ["", "17", "30", "invalid"] {
            assert_eq!(kind(code), "unknown");
        }
    }
}
