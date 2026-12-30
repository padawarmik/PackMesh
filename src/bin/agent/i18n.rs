//! Texts of the interactive menu, in `locales/*.json`, one file per language.
//! Commands meant for scripts keep their English output.
use std::{collections::BTreeMap, sync::OnceLock};

type Texts = BTreeMap<String, String>;

const LOCALES: [(&str, &str); 5] = [
    ("en", include_str!("locales/en.json")),
    ("pl", include_str!("locales/pl.json")),
    ("de", include_str!("locales/de.json")),
    ("it", include_str!("locales/it.json")),
    ("fr", include_str!("locales/fr.json")),
];

/// Texts for a system locale such as `de_AT.UTF-8`, English by default.
fn pick(name: &str) -> &'static str {
    let primary = name.split(['_', '-', '.', '@']).next().unwrap_or_default();
    let found = LOCALES.iter().find(|(id, _)| *id == primary);
    found.unwrap_or(&LOCALES[0]).1
}

pub fn t(key: &'static str) -> &'static str {
    static TEXTS: OnceLock<Texts> = OnceLock::new();
    let texts = TEXTS.get_or_init(|| {
        let name = ["PACKMESH_LANG", "LC_ALL", "LC_MESSAGES", "LANG"]
            .iter()
            .find_map(|k| std::env::var(k).ok().filter(|v| !v.is_empty()));
        serde_json::from_str(pick(&name.unwrap_or_default())).unwrap_or_default()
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
            ("C.UTF-8", "en"),
            ("", "en"),
        ] {
            let texts = LOCALES.iter().find(|(l, _)| *l == id).unwrap().1;
            assert_eq!(pick(name), texts, "{name}");
        }
    }

    #[test]
    fn every_locale_has_the_used_texts_and_fits_the_menu() {
        let code = include_str!("cli.rs");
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
                // Widths of the two columns in `frame`. Longer labels would break it.
                let room = match key {
                    k if k.starts_with("label") => 24,
                    k if k.starts_with("value") || k.starts_with("problem") => 39,
                    _ => continue,
                };
                assert!(text.chars().count() <= room, "{id}: {key}");
            }
            let checks = format!("{} · {}", texts["valueYes"], texts["valueFromDashboard"]);
            assert!(checks.chars().count() <= 39, "{id}: {checks}");
            // `n` and `p` are the other answers in the menu.
            let yes = &texts["yesKey"];
            assert!(
                yes.len() == 1 && !["n", "p"].contains(&yes.as_str()),
                "{id}"
            );
            for key in ["[n]", "[p]", &format!("[{yes}]")] {
                assert!(texts["askChecks"].contains(key), "{id}: {key}");
            }
        }
    }
}
