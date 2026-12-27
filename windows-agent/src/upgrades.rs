//! Available WinGet and Chocolatey updates, and scheduled upgrades of all of them.
use super::{Result, Value, json};
use std::collections::BTreeMap;

/// Raw output of `winget upgrade` and `choco outdated --limit-output`.
pub(super) struct Listing {
    pub winget: String,
    pub choco: String,
}

#[derive(Debug, PartialEq)]
pub(super) struct Update {
    pub source: &'static str,
    pub id: String,
    pub version: String,
}
impl Update {
    pub fn line(&self) -> String {
        format!("upgrade {}:{}\n", self.source, self.id)
    }
}

/// The server's permission to upgrade now, until `ends`.
#[derive(serde::Deserialize)]
pub(super) struct Job {
    pub id: i64,
    pub ends: u64,
}

/// WinGet translates and truncates its table, so find each row by an ID from the inventory.
/// The available version is the last column.
pub(super) fn updates(listing: &Listing, inventory: &Value) -> Vec<Update> {
    let ids: BTreeMap<String, &str> = inventory
        .as_array()
        .into_iter()
        .flatten()
        .filter(|item| item["source"] == "winget")
        .filter_map(|item| item["name"].as_str())
        // It contains WinGet, which cannot replace itself. The Store updates it.
        .filter(|id| !id.eq_ignore_ascii_case("Microsoft.AppInstaller"))
        .map(|id| (id.to_ascii_lowercase(), id))
        .collect();
    let installed = |token: &str| -> Option<&str> {
        let token = token.to_ascii_lowercase();
        let Some(start) = token.strip_suffix('…') else {
            return ids.get(&token).copied();
        };
        let mut matches = ids.iter().filter(|(id, _)| id.starts_with(start));
        match (matches.next(), matches.next()) {
            (Some((_, id)), None) if !start.is_empty() => Some(id),
            _ => None,
        }
    };
    let mut found = BTreeMap::new();
    for line in listing.winget.lines() {
        // Progress is drawn on the same line, before the text.
        let line = line.trim_end().rsplit('\r').next().unwrap_or_default();
        let mut columns: Vec<&str> = line.split_whitespace().collect();
        if columns.last() == Some(&"winget") {
            columns.pop();
        }
        let Some((version, rest)) = columns.split_last() else {
            continue;
        };
        // Only the installed version, like `1.0` or `< 1.0`, stands between both. Other
        // lines can mention an ID too.
        let id = [2, 3]
            .into_iter()
            .filter_map(|back| rest.get(rest.len().checked_sub(back)?))
            .find_map(|token| installed(token));
        if let Some(id) = id {
            found.insert(("winget", id.to_owned()), version.to_string());
        }
    }
    for line in listing.choco.lines() {
        if let [id, _, version, pinned] = line.trim().split('|').collect::<Vec<_>>()[..]
            && pinned != "true"
        {
            found.insert(("choco", id.to_owned()), version.to_owned());
        }
    }
    found
        .into_iter()
        .filter(|(_, version)| {
            (1..=256).contains(&version.len()) && !version.contains(char::is_control)
        })
        .map(|((source, id), version)| Update {
            source,
            id,
            version,
        })
        .collect()
}

/// Shows the updates in the report. Without a listing their number stays unknown.
pub(super) fn attach(body: &mut Value, listing: Option<&Listing>) {
    let Some(listing) = listing else { return };
    let updates = updates(listing, &body["inventory"]);
    let mut count = 0;
    for item in body["inventory"].as_array_mut().into_iter().flatten() {
        let update = updates.iter().find(|u| {
            item["source"] == u.source
                && item["name"]
                    .as_str()
                    .is_some_and(|name| name.eq_ignore_ascii_case(&u.id))
        });
        if let Some(update) = update {
            item["update"] = json!(update.version);
            count += 1;
        }
    }
    if body.get("system").is_some() {
        body["system"]["pending_updates"] = json!(count);
    }
}

/// Upgrades one package after another and returns what went wrong. One failure does not
/// stop the others.
pub(super) fn run(
    updates: &[Update],
    mut time_left: impl FnMut() -> bool,
    mut request: impl FnMut(&Update) -> Result<()>,
) -> Vec<String> {
    let mut problems = Vec::new();
    for (i, update) in updates.iter().enumerate() {
        if !time_left() {
            let left: Vec<_> = updates[i..].iter().map(|u| u.id.as_str()).collect();
            problems.push(format!(
                "No time left to upgrade {} packages. Schedule another upgrade.\n{}",
                left.len(),
                left.join("\n")
            ));
            break;
        }
        let Err(e) = request(update) else { continue };
        let reason = format!("{e:#}");
        // The system account does not see programs installed only for this user.
        if update.source == "winget"
            && ["exit code 0x8A150014", "exit code 0x8A15002B"]
                .iter()
                .any(|code| reason.starts_with(code))
        {
            eprintln!("No system-wide update for {}", update.id);
            continue;
        }
        problems.push(format!(
            "Upgrade of {}:{} failed: {reason}",
            update.source, update.id
        ));
    }
    problems
}

#[test]
fn updates_are_found_in_translated_and_truncated_tables() {
    let inventory = json!([
        {"source":"winget","name":"Vendor.App"},
        {"source":"winget","name":"Microsoft.VCRedist.2015+.x64"},
        {"source":"winget","name":"Vendor.Very.Long.Identifier"},
        {"source":"winget","name":"Two.Same.A"},
        {"source":"winget","name":"Two.Same.B"},
        {"source":"winget","name":"Microsoft.AppInstaller"},
        {"source":"winget","name":"Current.App"},
        {"source":"registry","name":"Registry.App"}
    ]);
    let listing = Listing {
        winget: "\r   - \r   \\ \rNazwa            Identyfikator                Wersja   Dostępne\r
-----------------------------------------------------------------\r
Vendor.App 1.0   vendor.app                   1.0      1.2.3\r
Visual C++ (x64) Microsoft.VCRedist.2015+.x64 < 14.40  14.44.1\r
Długa nazwa pro… Vendor.Very.Long.Iden…       1.0      2.0 winget\r
Same             Two.Same.…                   1.0      2.0\r
App Installer    Microsoft.AppInstaller       1.0      2.0\r
Registry         Registry.App                 1.0      2.0\r
Current.App is up to date\r
4 dostępnych uaktualnień.\r
"
        .into(),
        choco: "git|2.40|2.50|false\r\npinned|1|2|true\r\nnoise\r\n".into(),
    };
    let found = updates(&listing, &inventory);
    let rows: Vec<_> = found
        .iter()
        .map(|u| (u.source, u.id.as_str(), u.version.as_str()))
        .collect();
    assert_eq!(
        rows,
        [
            ("choco", "git", "2.50"),
            ("winget", "Microsoft.VCRedist.2015+.x64", "14.44.1"),
            ("winget", "Vendor.App", "1.2.3"),
            ("winget", "Vendor.Very.Long.Identifier", "2.0"),
        ]
    );
    assert_eq!(found[0].line(), "upgrade choco:git\n");

    let mut body = json!({"inventory":inventory,"system":{"os":"Windows"}});
    let before = body.clone();
    attach(&mut body, None);
    assert_eq!(body, before, "an unknown state is not zero updates");
    attach(&mut body, Some(&listing));
    assert_eq!(body["system"]["pending_updates"], 3);
    assert_eq!(body["inventory"][0]["update"], "1.2.3");
    assert!(body["inventory"][6].get("update").is_none());
}

#[test]
fn one_failed_upgrade_does_not_stop_the_others() {
    let list: Vec<_> = ["A.A", "B.B", "C.C", "D.D", "E.E"]
        .map(|id| Update {
            source: "winget",
            id: id.into(),
            version: "2".into(),
        })
        .into();
    let mut asked = Vec::new();
    let mut slots = 4;
    let problems = run(
        &list,
        || {
            slots -= 1;
            slots >= 0
        },
        |u| {
            asked.push(u.id.clone());
            match u.id.as_str() {
                "A.A" => anyhow::bail!("exit code 0x8A150101\nin use"),
                "B.B" => anyhow::bail!("exit code 0x8A150014\nnot found"),
                _ => Ok(()),
            }
        },
    );
    assert_eq!(asked, ["A.A", "B.B", "C.C", "D.D"]);
    assert_eq!(
        problems,
        [
            "Upgrade of winget:A.A failed: exit code 0x8A150101\nin use",
            "No time left to upgrade 1 packages. Schedule another upgrade.\nE.E"
        ]
    );
}
