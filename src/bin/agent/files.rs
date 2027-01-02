use super::Result;
use std::{
    collections::{BTreeMap, BTreeSet},
    env,
    fs::{self, DirBuilder, File, OpenOptions},
    io::Write,
    os::{
        fd::AsRawFd,
        unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt},
    },
    path::{Path, PathBuf},
};

// Pin each directory while traversing. Never reopen an unchecked ancestor.
pub struct Dir(File);
impl Dir {
    pub(super) fn child(&self, name: &str, create: bool) -> Result<Self> {
        let path = self.path().join(name);
        if create && !path.try_exists()? {
            DirBuilder::new().mode(0o700).create(&path)?;
        }
        Ok(Self(checked_open(&path, true)?))
    }

    pub(super) fn path(&self) -> PathBuf {
        PathBuf::from(format!("/proc/self/fd/{}", self.0.as_raw_fd()))
    }

    pub fn config(create: bool) -> Result<Self> {
        let home = PathBuf::from(env::var_os("HOME").ok_or("HOME required")?);
        if !home.is_absolute() || fs::canonicalize(&home)? != home {
            return Err("expected absolute non-symlink HOME".into());
        }
        Self(checked_open(&home, true)?)
            .child(".config", create)?
            .child("packmesh", create)
    }

    pub fn lock(&self) -> Result<()> {
        self.0
            .try_lock()
            .map_err(|_| "another sync is active".into())
    }

    // `enable --now` can start the first poll before provision finishes checking the timer.
    pub async fn lock_for_poll(&self) -> Result<()> {
        use std::{fs::TryLockError, time::Duration};
        for _ in 0..50 {
            match self.0.try_lock() {
                Ok(()) => return Ok(()),
                Err(TryLockError::WouldBlock) => {
                    tokio::time::sleep(Duration::from_millis(100)).await
                }
                Err(TryLockError::Error(err)) => return Err(err.into()),
            }
        }
        self.lock()
    }

    pub fn settings(&self) -> Result<Option<String>> {
        let path = self.path().join("agent.env");
        match fs::symlink_metadata(&path) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            _ => Ok(Some(std::io::read_to_string(checked_open(&path, false)?)?)),
        }
    }

    pub fn saved_token(&self, key: &str) -> Result<Option<String>> {
        match fs::symlink_metadata(self.path().join(key)) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            _ => self.token(key).map(Some),
        }
    }

    pub fn token(&self, key: &str) -> Result<String> {
        let f = checked_open(&self.path().join(key), false)
            .map_err(|_| "not paired or unsafe token file")?;
        if f.metadata()?.mode() & 0o777 != 0o600 {
            return Err("expected token mode 0600".into());
        }
        Ok(std::io::read_to_string(f)?)
    }

    pub fn replace(&self, key: &str, data: &[u8]) -> Result<()> {
        self.replace_with_mode(key, data, 0o600)
    }

    pub fn replace_with_mode(&self, key: &str, data: &[u8], mode: u32) -> Result<()> {
        let temp = self.path().join(format!(
            ".tmp-{:016x}",
            getrandom::u64().map_err(|_| "randomness unavailable")?
        ));
        let mut f = private_file(&temp)?;
        let result = f
            .write_all(data)
            .and_then(|_| f.set_permissions(fs::Permissions::from_mode(mode)))
            .and_then(|_| f.sync_all())
            .and_then(|_| fs::rename(&temp, self.path().join(key)));
        if result.is_err() {
            let _ = fs::remove_file(temp);
        }
        result?;
        Ok(())
    }

    pub fn create_settings(&self, data: &[u8]) -> Result<()> {
        let mut file = tempfile::NamedTempFile::new_in(self.path())?;
        file.write_all(data)?;
        file.as_file().sync_all()?;
        file.persist_noclobber(self.path().join("agent.env"))?;
        Ok(())
    }
}

pub(super) fn private_file(path: &Path) -> Result<File> {
    Ok(OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)?)
}

pub(super) fn checked_open(path: &Path, dir: bool) -> Result<File> {
    let expected = fs::symlink_metadata(path)?;
    let valid = if dir {
        expected.is_dir()
    } else {
        expected.is_file() && expected.nlink() == 1
    };
    if !valid {
        return Err("unsafe file or directory".into());
    }
    if expected.mode() & 0o022 != 0 || expected.uid() != fs::metadata("/proc/self")?.uid() {
        return Err("unsafe permissions or owner".into());
    }
    let f = File::open(path)?;
    let actual = f.metadata()?;
    if (expected.dev(), expected.ino()) != (actual.dev(), actual.ino()) {
        return Err("path changed".into());
    }
    Ok(f)
}

impl Dir {
    pub(super) fn mapping(&self, filename: &str) -> Result<BTreeMap<String, String>> {
        let path = self.path().join(filename);
        match fs::symlink_metadata(&path) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(BTreeMap::new()),
            _ => Ok(serde_json::from_reader(checked_open(&path, false)?)?),
        }
    }

    pub fn sync_files(
        &self,
        files: &BTreeMap<String, String>,
        local: &BTreeSet<String>,
        apply: bool,
    ) -> Result<()> {
        let mut remote_map = BTreeMap::new();
        let mut local_map = BTreeMap::new();
        if !files.is_empty() {
            remote_map = self.mapping("files.json")?;
        }
        if !local.is_empty() {
            local_map = self.mapping("dotfiles.json")?;
        }
        for id in files.keys().chain(local) {
            let is_local = local.contains(id);
            let allowed = if is_local { &local_map } else { &remote_map };
            let Some(relative) = allowed.get(id) else {
                eprintln!("File {id}: not enabled");
                continue;
            };
            let source;
            let text = if is_local {
                let dir = self.child("dotfiles", false)?;
                let f = checked_open(&dir.path().join(id), false)?;
                if f.metadata()?.mode() & 0o777 != 0o600 || f.metadata()?.len() > 65536 {
                    return Err("expected a private dotfile up to 64 KiB".into());
                }
                source = std::io::read_to_string(f)?;
                &source
            } else {
                &files[id]
            };
            let mut parts = relative.split('/').collect::<Vec<_>>();
            if parts.first() == Some(&"packmesh")
                || parts
                    .iter()
                    .any(|p| p.is_empty() || matches!(*p, "." | ".."))
            {
                return Err("unsafe local mapping".into());
            }
            let name = parts.pop().unwrap();
            let mut dir = self.child("..", false)?;
            for part in parts {
                dir = dir.child(part, false)?;
            }
            let target = dir.path().join(name);
            let read = || -> Result<String> {
                let f = checked_open(&target, false)?;
                if f.metadata()?.len() > 65536 {
                    return Err("local file too large".into());
                }
                Ok(std::io::read_to_string(f)?)
            };
            let old = read()?;
            if old == *text {
                continue;
            }
            eprintln!("File {id}: change ~/.config/{relative:?}");
            if !apply {
                continue;
            }
            let prompt = if is_local {
                format!("Replace with local ~/.config/packmesh/dotfiles/{id}?")
            } else {
                format!("Replace with {text:?}?")
            };
            if !super::approve(&prompt)? {
                continue;
            }
            if read()? != old {
                return Err("file changed during approval".into());
            }
            let backup = format!(
                "{name}.bak-{:016x}",
                getrandom::u64().map_err(|_| "randomness unavailable")?
            );
            let mut f = private_file(&dir.path().join(&backup))?;
            f.write_all(old.as_bytes())?;
            f.sync_all()?;
            dir.0.sync_all()?;
            eprintln!("Backup: {backup:?}");
            dir.replace(name, text.as_bytes())?;
        }
        Ok(())
    }
}
