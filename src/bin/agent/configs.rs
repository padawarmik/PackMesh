//! Application configs: the files of `~/.config/APP` published in the dashboard.
use super::{
    Client, Result, approve, cli,
    files::{Dir, checked_open, private_file},
    response, token_name,
};
use packmesh::{ConfigFiles, LOCAL_CONFIG, MAX_CONFIG_FILE, check_config};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, fs, io::Write as _, os::unix::fs::MetadataExt};

/// Hash of each file as last synced, by `APP/PATH`. A file with another hash was changed
/// here. `!APP/PATH` is the changed content of the last conflict, which `accept` can give up.
const STATE: &str = "configs.json";
type State = BTreeMap<String, String>;

#[derive(Clone, Copy, PartialEq)]
pub enum Write {
    Never,
    Ask,
    Always,
}

fn hash(text: &str) -> String {
    format!("{:x}", Sha256::digest(text))
}

/// None if the file does not exist.
fn read(dir: &Dir, name: &str) -> Result<Option<String>> {
    let path = dir.path().join(name);
    if fs::symlink_metadata(&path).is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound) {
        return Ok(None);
    }
    let file = checked_open(&path, false)?;
    if file.metadata()?.len() > MAX_CONFIG_FILE as u64 {
        return Err("larger than 64 KiB".into());
    }
    Ok(Some(std::io::read_to_string(file)?))
}

/// The directory of a file and its name there. None if the directory does not exist.
fn locate<'a>(root: &Dir, key: &'a str, create: bool) -> Result<Option<(Dir, &'a str)>> {
    let mut dir = root.child(".", false)?;
    let mut parts = key.split('/').peekable();
    while let Some(part) = parts.next() {
        if parts.peek().is_none() {
            return Ok(Some((dir, part)));
        }
        let missing = fs::symlink_metadata(dir.path().join(part))
            .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound);
        if missing && !create {
            return Ok(None);
        }
        dir = dir.child(part, create)?;
    }
    Ok(None)
}

fn back_up(own: &Dir, key: &str, text: &str) -> Result<()> {
    let random = getrandom::u64().map_err(|_| "randomness unavailable")?;
    let dir = own.child("backups", true)?;
    let name = format!("{}.{random:016x}", key.replace('/', "%"));
    let mut file = private_file(&dir.path().join(&name))?;
    file.write_all(text.as_bytes())?;
    file.sync_all()?;
    eprintln!("Backup: ~/.config/packmesh/backups/{name}");
    Ok(())
}

fn sync_app(
    own: &Dir,
    state: &mut State,
    app: &str,
    files: &ConfigFiles,
    write: Write,
    problems: &mut Vec<String>,
) -> Result<&'static str> {
    check_config(app, files)?;
    let root = own.child("..", false)?;
    let seen = format!("!{app}/");
    state.retain(|key, _| !key.starts_with(&seen));
    let mut changes = Vec::new();
    let mut conflicts = Vec::new();
    for (path, text) in files {
        let key = format!("{app}/{path}");
        let old = match locate(&root, &key, false)? {
            Some((dir, name)) => read(&dir, name).map_err(|e| format!("{path}: {e}"))?,
            None => None,
        };
        if old.as_ref() == Some(text) {
            state.insert(key, hash(text));
            continue;
        }
        if let Some(local) = old.as_deref().map(hash)
            && state.get(&key) != Some(&local)
        {
            state.insert(format!("!{key}"), local);
            conflicts.push(path.as_str());
        }
        changes.push((key, text, old));
    }
    if changes.is_empty() {
        return Ok("ok");
    }
    let blocked = !conflicts.is_empty();
    let unfinished = if blocked { "conflict" } else { "pending" };
    if write == Write::Never {
        return Ok(unfinished);
    }
    // All or nothing: the files of one application can depend on each other.
    if blocked && write == Write::Always {
        problems.push(format!(
            "Config {app} was not synced: this device has other contents\n{}\nTo publish them, run: packmesh-agent config push {app}\nTo replace them, run: packmesh-agent config accept {app}",
            conflicts.join("\n")
        ));
        return Ok("conflict");
    }
    let mut skipped = false;
    for (key, text, old) in changes {
        if write == Write::Ask && !approve(&format!("Write ~/.config/{key:?} with {text:?}?"))? {
            skipped = true;
            continue;
        }
        let (dir, name) = locate(&root, &key, true)?.ok_or("invalid path")?;
        if read(&dir, name)? != old {
            return Err(format!("{key} changed during the sync").into());
        }
        let mut mode = 0o600;
        if let Some(old) = old {
            back_up(own, &key, &old)?;
            // Scripts must stay executable.
            mode = fs::symlink_metadata(dir.path().join(name))?.mode() & 0o755;
        }
        dir.replace_with_mode(name, text.as_bytes(), mode)?;
        state.remove(&format!("!{key}"));
        state.insert(key, hash(text));
    }
    if skipped {
        return Ok(unfinished);
    }
    Ok("ok")
}

/// Returns the state of each config for the report. One failure does not stop the others.
pub fn sync(
    own: &Dir,
    configs: &BTreeMap<String, ConfigFiles>,
    write: Write,
    problems: &mut Vec<String>,
) -> Result<BTreeMap<String, &'static str>> {
    let saved = own.mapping(STATE)?;
    let mut state = saved.clone();
    let mut report = BTreeMap::new();
    for (app, files) in configs {
        let result = sync_app(own, &mut state, app, files, write, problems);
        let status = result.unwrap_or_else(|e| {
            problems.push(format!("Config {app} was not synced: {e}"));
            "failed"
        });
        eprintln!("Config {app}: {status}");
        report.insert(app.clone(), status);
    }
    if state != saved {
        own.replace(STATE, &serde_json::to_vec(&state)?)?;
    }
    Ok(report)
}

fn collect(dir: &Dir, prefix: &str, files: &mut ConfigFiles) -> Result<()> {
    let mut entries = fs::read_dir(dir.path())?.collect::<std::io::Result<Vec<_>>>()?;
    entries.sort_by_key(|e| e.file_name());
    for entry in entries {
        let name = entry.file_name();
        let path = format!("{prefix}{}", name.to_string_lossy());
        let result = match name.to_str() {
            None => Err("unsupported name".into()),
            Some(LOCAL_CONFIG) => Err("stays on this device".into()),
            Some(s) if s.starts_with('.') || s.ends_with('~') || s.contains(".bak") => {
                Err("hidden or backup file".into())
            }
            Some(s) if entry.file_type()?.is_dir() => dir
                .child(s, false)
                .and_then(|child| collect(&child, &format!("{path}/"), files)),
            Some(s) => read(dir, s).map(|text| {
                files.extend(text.map(|text| (path.clone(), text)));
            }),
        };
        if let Err(reason) = result {
            eprintln!("Skipped {path}: {reason}");
        }
    }
    Ok(())
}

pub async fn command(client: &Client, action: &str, app: &str) -> Result<()> {
    let own = Dir::config(false).map_err(|_| "not paired or unsafe config directory")?;
    if action == "accept" {
        own.lock()?;
        let state: State = own.mapping(STATE)?;
        // Only what the last sync saw: later changes are a conflict again.
        let seen = format!("!{app}/");
        let (given_up, mut state): (State, State) = state
            .into_iter()
            .partition(|(key, _)| key.starts_with(&seen));
        if given_up.is_empty() {
            return Err(format!("the last sync found no local changes in {app}").into());
        }
        state.extend(
            given_up
                .into_iter()
                .map(|(key, hash)| (key[1..].into(), hash)),
        );
        own.replace(STATE, &serde_json::to_vec(&state)?)?;
        eprintln!("The next sync replaces the local files of {app} and keeps a backup.");
        return Ok(());
    }
    let (base, device) = cli::saved_target(&own)?;
    let mut files = ConfigFiles::new();
    let dir = (own.child("..", false)?.child(app, false))
        .map_err(|e| format!("cannot read ~/.config/{app}: {e}"))?;
    collect(&dir, "", &mut files)?;
    check_config(app, &files)?;
    let waiting: bool = response(
        client
            .post(format!("{base}/v1/devices/{device}/configs/{app}"))
            .bearer_auth(own.token(&token_name(&base, &device))?)
            .json(&files)
            .send()
            .await?,
    )
    .await?;
    for path in files.keys() {
        eprintln!("Sent {path}");
    }
    eprintln!(
        "{}",
        if waiting {
            "Review and publish it in the dashboard, under Configs."
        } else {
            "The same files are already published."
        }
    );
    Ok(())
}
