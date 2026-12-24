//! Per-user "start the tray icon at sign-in" switch.
#[cfg(target_os = "linux")]
mod imp {
    use std::{fs, io, path::PathBuf};

    fn path() -> io::Result<PathBuf> {
        let config = std::env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .or_else(|| std::env::home_dir().map(|h| h.join(".config")))
            .ok_or(io::ErrorKind::NotFound)?;
        Ok(config.join("autostart/packmesh-tray.desktop"))
    }

    /// The package starts the icon for everyone. A user file with the same name
    /// replaces that entry, so only an opt-out is stored.
    pub fn enabled() -> bool {
        path()
            .and_then(fs::read_to_string)
            .map_or(true, |entry| shown(&entry))
    }

    fn shown(entry: &str) -> bool {
        !entry.lines().any(|line| line.trim() == "Hidden=true")
    }

    pub fn set(on: bool) -> io::Result<()> {
        let path = path()?;
        if on {
            return match fs::remove_file(path) {
                Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
                _ => Ok(()),
            };
        }
        fs::create_dir_all(path.parent().unwrap())?;
        fs::write(path, OFF)
    }

    const OFF: &str = "[Desktop Entry]\nType=Application\nName=PackMesh\nHidden=true\n";

    #[test]
    fn only_an_opt_out_hides_the_icon() {
        assert!(!shown(OFF));
        // Versions before 0.17.0 stored an opt-in here.
        assert!(shown(
            "[Desktop Entry]\nType=Application\nExec=/usr/bin/packmesh-gui --tray\n"
        ));
    }
}

#[cfg(windows)]
mod imp {
    use std::io;
    use winreg::{RegKey, enums::HKEY_CURRENT_USER};

    const PREFERENCES: &str = r"Software\PackMesh";
    const OFF: &str = "TrayOff";

    /// The MSI starts the icon for everyone, so only an opt-out is stored.
    pub fn enabled() -> bool {
        RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey(PREFERENCES)
            .and_then(|key| key.get_value::<u32, _>(OFF))
            .map_or(true, |off| off == 0)
    }

    pub fn set(on: bool) -> io::Result<()> {
        let user = RegKey::predef(HKEY_CURRENT_USER);
        let (key, _) = user.create_subkey(PREFERENCES)?;
        key.set_value(OFF, &u32::from(!on))?;
        // Versions before 0.13.2 stored an opt-in here instead.
        let (run, _) = user.create_subkey(r"Software\Microsoft\Windows\CurrentVersion\Run")?;
        match run.delete_value("PackMesh") {
            Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        }
    }

    #[test]
    fn the_icon_is_on_until_the_user_opts_out() {
        // Changes the current user's registry, so only on disposable CI machines.
        if std::env::var_os("CI").is_none() {
            return;
        }
        assert!(enabled());
        set(false).unwrap();
        assert!(!enabled());
        set(true).unwrap();
        assert!(enabled());
    }
}

pub use imp::{enabled, set};
