use super::{BTreeSet, Deserialize, Target, Value, json};

/// Local install permissions. Only a hint: the service authorizes every request itself.
#[derive(Deserialize)]
pub(super) struct Approval {
    packages: BTreeSet<String>,
    #[serde(default)]
    pub panel_winget: bool,
}

impl Approval {
    pub(super) fn parse(bytes: &[u8]) -> Option<Self> {
        serde_json::from_slice(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes)).ok()
    }

    pub(super) fn allows(&self, t: Target) -> bool {
        (self.panel_winget && t.source == "winget")
            || self.packages.contains(&format!("{}:{}", t.source, t.id))
    }

    /// Tells the dashboard which missing packages this device will not install.
    pub(super) fn attach(&self, body: &mut Value) {
        let blocked: Vec<_> = body["missing"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|name| {
                name.as_str()
                    .and_then(|name| super::target(name).ok())
                    .is_some_and(|t| !self.allows(t))
            })
            .cloned()
            .collect();
        body["installs"] = json!({"panel_winget":self.panel_winget,"blocked":blocked});
    }
}
