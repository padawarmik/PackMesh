use super::*;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Removal {
    pub source: String,
    pub name: String,
    pub version: String,
}

impl Inventory {
    // Dashboard hint only. The service independently authorizes every request.
    pub(super) fn mark_removable(&mut self, bytes: &[u8]) {
        #[derive(Deserialize)]
        struct LocalPolicy {
            removals: BTreeSet<String>,
        }
        let Ok(policy) = serde_json::from_slice::<LocalPolicy>(
            bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes),
        ) else {
            return;
        };
        for item in self.items.values_mut() {
            let key = format!("{}:{}", item.source, item.name);
            let id = item.name.to_ascii_lowercase();
            item.removable = policy.removals.contains(&key)
                && target(&key).is_ok()
                && !id.starts_with("packmesh")
                && !id.starts_with("chocolatey")
                && !matches!(id.as_str(), "microsoft.desktopappinstaller" | "winget")
                && !item.version.eq_ignore_ascii_case("unknown")
                && item
                    .version
                    .as_bytes()
                    .first()
                    .is_some_and(u8::is_ascii_alphanumeric)
                && item
                    .version
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"._+-".contains(&c));
        }
    }
}

impl Removal {
    pub(super) fn execute(
        &self,
        plan: &Plan,
        inventory: &mut Inventory,
        mut scan: impl FnMut() -> Result<Inventory>,
        mut request: impl FnMut(Target, bool) -> Result<bool>,
    ) -> Result<bool> {
        let key = (self.source.as_str(), self.name.to_ascii_lowercase());
        let desired = plan.packages.iter().any(|pkg| {
            pkg.split_once(':')
                .is_some_and(|(_, id)| id.eq_ignore_ascii_case(&self.name))
        });
        if desired
            || !inventory.items.get(&key).is_some_and(|item| {
                item.removable && item.name == self.name && item.version == self.version
            })
        {
            return Ok(false);
        }
        let package = format!("{}:{}", self.source, self.name);
        let mut t = target(&package)?;
        t.removal_version = Some(&self.version);
        let attempt = request(t, false);
        *inventory = scan()?;
        Ok(matches!(attempt, Ok(true))
            && inventory.scanned.contains(self.source.as_str())
            && !inventory.items.contains_key(&key))
    }
}
