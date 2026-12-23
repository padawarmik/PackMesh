use std::sync::OnceLock;

fn polish() -> bool {
    static POLISH: OnceLock<bool> = OnceLock::new();
    *POLISH.get_or_init(|| {
        #[cfg(windows)]
        {
            const LANG_POLISH: u16 = 0x15;
            // SAFETY: no arguments and no failure mode.
            let id = unsafe { windows_sys::Win32::Globalization::GetUserDefaultUILanguage() };
            id & 0x3ff == LANG_POLISH
        }
        #[cfg(not(windows))]
        {
            ["LC_ALL", "LC_MESSAGES", "LANG"]
                .iter()
                .find_map(|k| std::env::var(k).ok().filter(|v| !v.is_empty()))
                .is_some_and(|v| v.starts_with("pl"))
        }
    })
}

pub fn t(pl: &'static str, en: &'static str) -> &'static str {
    if polish() { pl } else { en }
}
