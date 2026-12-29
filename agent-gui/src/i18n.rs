//! Texts live in `locales/*.json`, one file per language.
use std::{collections::BTreeMap, sync::OnceLock};

type Texts = BTreeMap<String, String>;

/// `pl-fun` is never detected, only chosen with `PACKMESH_LANG`.
const LOCALES: [(&str, &str); 6] = [
    ("en", include_str!("../locales/en.json")),
    ("pl", include_str!("../locales/pl.json")),
    ("de", include_str!("../locales/de.json")),
    ("it", include_str!("../locales/it.json")),
    ("fr", include_str!("../locales/fr.json")),
    ("pl-fun", include_str!("../locales/pl-fun.json")),
];

fn system() -> String {
    #[cfg(windows)]
    {
        // SAFETY: no arguments and no failure mode.
        let id = unsafe { windows_sys::Win32::Globalization::GetUserDefaultUILanguage() };
        // The low 10 bits are the primary language.
        match id & 0x3ff {
            0x15 => "pl",
            0x07 => "de",
            0x10 => "it",
            0x0c => "fr",
            _ => "en",
        }
        .into()
    }
    #[cfg(not(windows))]
    ["LC_ALL", "LC_MESSAGES", "LANG"]
        .iter()
        .find_map(|k| std::env::var(k).ok().filter(|v| !v.is_empty()))
        .unwrap_or_default()
}

/// Texts for an exact name or a system locale such as `de_AT.UTF-8`.
fn pick(name: &str) -> &'static str {
    let find = |name: &str| LOCALES.iter().find(|(id, _)| *id == name);
    let primary = name.split(['_', '-', '.', '@']).next().unwrap_or_default();
    find(name)
        .or_else(|| find(primary))
        .unwrap_or(&LOCALES[0])
        .1
}

pub fn t(key: &'static str) -> &'static str {
    static TEXTS: OnceLock<Texts> = OnceLock::new();
    let texts = TEXTS.get_or_init(|| {
        let name = std::env::var("PACKMESH_LANG")
            .ok()
            .filter(|v| !v.is_empty());
        serde_json::from_str(pick(&name.unwrap_or_else(system))).unwrap_or_default()
    });
    texts.get(key).map_or(key, String::as_str)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;

    #[test]
    fn system_locales_select_a_language() {
        for (name, id) in [
            ("de_AT.UTF-8", "de"),
            ("pl", "pl"),
            ("pl-fun", "pl-fun"),
            ("C.UTF-8", "en"),
            ("es_ES", "en"),
            ("", "en"),
        ] {
            let texts = LOCALES.iter().find(|(l, _)| *l == id).unwrap().1;
            assert_eq!(pick(name), texts, "{name}");
        }
    }

    #[test]
    fn every_locale_has_exactly_the_texts_used_in_the_code() {
        let code = [
            include_str!("agent.rs"),
            include_str!("main.rs"),
            include_str!("model.rs"),
            include_str!("tray.rs"),
        ]
        .concat();
        // Skip names that only end with a t, such as `format(`.
        let used: BTreeSet<_> = code
            .match_indices("t(\"")
            .filter(|(at, _)| !code[..*at].ends_with(|c: char| c.is_alphanumeric() || c == '_'))
            .map(|(at, start)| code[at + start.len()..].split('"').next().unwrap())
            .collect();
        for (id, json) in LOCALES {
            let texts: Texts = serde_json::from_str(json).unwrap();
            let keys: BTreeSet<_> = texts.keys().map(String::as_str).collect();
            assert_eq!(keys, used, "{id}");
            for (key, text) in &texts {
                assert!(!text.trim().is_empty(), "{id}: {key}");
                let counts = ["minutesAgo", "hoursAgo", "daysAgo"].contains(&key.as_str());
                assert_eq!(text.contains("{n}"), counts, "{id}: {key}");
            }
        }
    }
}
