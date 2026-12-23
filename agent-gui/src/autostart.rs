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

    pub fn enabled() -> bool {
        path().is_ok_and(|p| p.exists())
    }

    pub fn set(on: bool) -> io::Result<()> {
        let path = path()?;
        if !on {
            return fs::remove_file(path);
        }
        fs::create_dir_all(path.parent().unwrap())?;
        fs::write(
            path,
            "[Desktop Entry]\nType=Application\nName=PackMesh\nExec=/usr/bin/packmesh-gui --tray\nIcon=packmesh\nTryExec=/usr/bin/packmesh-gui\n",
        )
    }
}

#[cfg(windows)]
mod imp {
    use std::io;
    use winreg::{RegKey, enums::HKEY_CURRENT_USER};

    const NAME: &str = "PackMesh";

    fn key() -> io::Result<RegKey> {
        Ok(RegKey::predef(HKEY_CURRENT_USER)
            .create_subkey(r"Software\Microsoft\Windows\CurrentVersion\Run")?
            .0)
    }

    pub fn enabled() -> bool {
        key().is_ok_and(|k| k.get_raw_value(NAME).is_ok())
    }

    pub fn set(on: bool) -> io::Result<()> {
        if !on {
            return key()?.delete_value(NAME);
        }
        let exe = std::env::current_exe()?;
        key()?.set_value(NAME, &format!("\"{}\" --tray", exe.display()))
    }
}

pub use imp::{enabled, set};
