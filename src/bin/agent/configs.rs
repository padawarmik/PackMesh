//! Application configs: the files of `~/.config/APP` published in the dashboard.
use super::{
    Client, Result, StatusCode, approve,
    files::{Dir, checked_open, private_file},
    response, valid_device,
};
use packmesh::{ConfigFiles, LOCAL_CONFIG, MAX_CONFIG_FILE, check_config};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::Write as _,
    os::unix::fs::MetadataExt,
};

/// Hash of each file as last synced, by `APP/PATH`. A file with another hash was changed
/// here. `!APP/PATH` is the changed content of the last reported conflict, which an
/// administrator can give up. `?APP/PATH` is a change sent for publishing without an answer.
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

fn sent(text: &str, revision: i64) -> String {
    format!("{}:{revision}", hash(text))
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

/// A change sent without an answer was published if the server has it now.
fn settle(state: &mut State, app: &str, files: &ConfigFiles) {
    for (path, text) in files {
        let (key, hash) = (format!("{app}/{path}"), hash(text));
        let marker = format!("?{key}");
        if state
            .get(&marker)
            .is_some_and(|sent| sent.split(':').next() == Some(&hash))
        {
            state.remove(&marker);
            state.insert(key, hash);
        }
    }
}

/// The published text is still the last synced one, so only this device changed the file. Not
/// if the change was sent before and something was published since: it may have been restored.
fn only_here(state: &State, key: &str, text: &str, local: &str, revision: i64) -> bool {
    let unanswered = (state.get(&format!("?{key}")))
        .and_then(|sent| sent.split_once(':'))
        .is_some_and(|(old, at)| old == hash(local) && at != revision.to_string());
    // An editor can leave a file empty for a moment.
    !unanswered && !local.trim().is_empty() && state.get(key) == Some(&hash(text))
}

/// Changes that wait for publishing.
const LATER: &str = "later";

fn sync_app(
    own: &Dir,
    (state, seen): (&mut State, &mut State),
    app: &str,
    files: &ConfigFiles,
    write: Write,
    // The revision of the plan if this device publishes its changes.
    publishes: Option<i64>,
    problems: &mut Vec<String>,
) -> Result<&'static str> {
    check_config(app, files)?;
    settle(state, app, files);
    let root = own.child("..", false)?;
    let mut changes = Vec::new();
    let mut conflicts = Vec::new();
    let mut later = false;
    for (path, text) in files {
        let key = format!("{app}/{path}");
        let old = match locate(&root, &key, false)? {
            Some((dir, name)) => read(&dir, name).map_err(|e| format!("{path}: {e}"))?,
            None => None,
        };
        if old.as_ref() == Some(text) {
            state.remove(&format!("?{key}"));
            state.insert(key, hash(text));
            continue;
        }
        if let Some(local) = old.as_deref()
            && state.get(&key) != Some(&hash(local))
        {
            if publishes.is_some_and(|revision| only_here(state, &key, text, local, revision)) {
                later = true;
            } else {
                seen.insert(format!("!{key}"), hash(local));
                conflicts.push(path.as_str());
            }
        }
        changes.push((key, text, old));
    }
    if changes.is_empty() {
        return Ok("ok");
    }
    let blocked = !conflicts.is_empty();
    let unfinished = match (blocked, later) {
        (true, _) => "conflict",
        (false, true) => LATER,
        _ => "pending",
    };
    if write == Write::Never || (unfinished == LATER && write == Write::Always) {
        return Ok(unfinished);
    }
    // All or nothing: the files of one application can depend on each other.
    if blocked && write == Write::Always {
        problems.push(format!(
            "Config {app} was not synced: this device has other contents. Choose the version to keep in the dashboard, under Configs\n{}",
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
        seen.remove(&format!("!{key}"));
        state.remove(&format!("?{key}"));
        state.insert(key, hash(text));
    }
    if skipped {
        return Ok(unfinished);
    }
    Ok("ok")
}

/// Files changed only here since the last sync. None if one was changed on both sides: an
/// administrator has to decide.
fn local_changes(
    root: &Dir,
    state: &State,
    app: &str,
    files: &ConfigFiles,
    revision: i64,
) -> Result<Option<ConfigFiles>> {
    check_config(app, files)?;
    let mut changes = ConfigFiles::new();
    for (path, text) in files {
        let key = format!("{app}/{path}");
        let local = match locate(root, &key, false)? {
            Some((dir, name)) => read(&dir, name)?,
            None => None,
        };
        // Not here yet, or deleted: the sync writes it.
        let Some(local) = local else { continue };
        if local == *text {
            continue;
        }
        if only_here(state, &key, text, &local, revision) {
            changes.insert(path.clone(), local);
        } else if state.get(&key) != Some(&hash(&local)) {
            return Ok(None);
        }
    }
    Ok(Some(changes))
}

/// Publish local changes of configs that allow it, and continue the sync with the new revision.
/// One failure does not stop the others.
pub async fn publish(
    client: &Client,
    endpoint: &str,
    token: &str,
    own: &Dir,
    sources: &BTreeSet<String>,
    (revision, configs): (&mut i64, &mut BTreeMap<String, ConfigFiles>),
    problems: &mut Vec<String>,
) {
    for app in sources {
        let Some(files) = configs.get_mut(app) else {
            continue;
        };
        match publish_app(client, endpoint, token, own, app, (revision, files)).await {
            Ok(true) => {}
            // A publication of the others would make the unanswered one look like a conflict.
            Ok(false) => break,
            Err(e) => problems.push(format!("Local changes of {app} were not published: {e}")),
        }
    }
}

/// False if this should be tried again later.
async fn publish_app(
    client: &Client,
    endpoint: &str,
    token: &str,
    own: &Dir,
    app: &str,
    (revision, files): (&mut i64, &mut ConfigFiles),
) -> Result<bool> {
    let mut saved: State = own.mapping(STATE)?;
    settle(&mut saved, app, files);
    let changes = match local_changes(&own.child("..", false)?, &saved, app, files, *revision)? {
        Some(changes) if !changes.is_empty() => changes,
        _ => return Ok(true),
    };
    // The answer can get lost after the server has published.
    let mut state = saved.clone();
    for (path, text) in &changes {
        state.insert(format!("?{app}/{path}"), sent(text, *revision));
    }
    own.replace(STATE, &serde_json::to_vec(&state)?)?;
    let answer = client
        .post(format!("{endpoint}/configs/{app}/publish"))
        .header("X-PackMesh-Platform", super::platform()?.as_str())
        .bearer_auth(token)
        .json(&json!({"revision":*revision,"files":changes}))
        .send()
        .await;
    let answer = match answer {
        Ok(answer) if !answer.status().is_server_error() => answer,
        _ => return Ok(false),
    };
    let status = answer.status();
    if status.is_client_error() {
        own.replace(STATE, &serde_json::to_vec(&saved)?)?;
        // An uninstall is waiting, or another device was faster.
        if matches!(status, StatusCode::LOCKED | StatusCode::CONFLICT) {
            return Ok(false);
        }
    }
    let old = format!(":{revision}");
    *revision = response(answer).await?;
    // The server was still at the old revision, so nothing else sent at it was published.
    for (key, sent) in &mut state {
        if key.starts_with('?')
            && let Some(hash) = sent.strip_suffix(&old)
        {
            *sent = format!("{hash}:{revision}");
        }
    }
    eprintln!("Config {app}: published local changes");
    for (path, text) in changes {
        state.remove(&format!("?{app}/{path}"));
        state.insert(format!("{app}/{path}"), hash(&text));
        files.insert(path, text);
    }
    own.replace(STATE, &serde_json::to_vec(&state)?)?;
    Ok(true)
}

/// Returns the state of each config for the report, and the conflicts to `remember` once the
/// server has it. One failure does not stop the others.
pub fn sync(
    own: &Dir,
    configs: &BTreeMap<String, ConfigFiles>,
    write: Write,
    (revision, sources): (i64, &BTreeSet<String>),
    problems: &mut Vec<String>,
) -> Result<(BTreeMap<String, &'static str>, State)> {
    let saved = own.mapping(STATE)?;
    let mut state = saved.clone();
    let mut seen = State::new();
    let mut report = BTreeMap::new();
    for (app, files) in configs {
        let publishes = sources.contains(app).then_some(revision);
        let states = (&mut state, &mut seen);
        let result = sync_app(own, states, app, files, write, publishes, problems);
        let status = result.unwrap_or_else(|e| {
            problems.push(format!("Config {app} was not synced: {e}"));
            // A known conflict is still there.
            let known = format!("!{app}/");
            let known = saved.iter().filter(|(key, _)| key.starts_with(&known));
            seen.extend(known.map(|(key, hash)| (key.clone(), hash.clone())));
            "failed"
        });
        eprintln!("Config {app}: {status}");
        if status != LATER {
            report.insert(app.clone(), status);
        }
    }
    if state != saved {
        own.replace(STATE, &serde_json::to_vec(&state)?)?;
    }
    Ok((report, seen))
}

/// Applications with a conflict that waits for an administrator.
fn waiting(state: &State) -> BTreeSet<String> {
    (state.keys())
        .filter_map(|key| Some(key.strip_prefix('!')?.split_once('/')?.0.into()))
        .collect()
}

pub fn conflicts(own: &Dir) -> Result<BTreeSet<String>> {
    Ok(waiting(&own.mapping(STATE)?))
}

/// An administrator can give up only what a report has shown. Returns applications that had no
/// conflict before.
pub fn remember(own: &Dir, seen: State) -> Result<Vec<String>> {
    let saved = own.mapping(STATE)?;
    let new = waiting(&seen)
        .difference(&waiting(&saved))
        .cloned()
        .collect();
    let mut state = saved.clone();
    state.retain(|key, _| !key.starts_with('!'));
    state.extend(seen);
    if state != saved {
        own.replace(STATE, &serde_json::to_vec(&state)?)?;
    }
    Ok(new)
}

/// Stop reading a directory that is too large to be a config.
const MAX_SKIPPED: usize = 1000;
fn too_many(files: &ConfigFiles, skipped: &[String]) -> bool {
    files.len() > 64 || skipped.len() > MAX_SKIPPED
}

/// Files that cannot be shared are listed in `skipped` with the reason.
fn collect(
    dir: &Dir,
    prefix: &str,
    files: &mut ConfigFiles,
    skipped: &mut Vec<String>,
) -> Result<()> {
    let mut entries = fs::read_dir(dir.path())?.collect::<std::io::Result<Vec<_>>>()?;
    entries.sort_by_key(|e| e.file_name());
    for entry in entries {
        if too_many(files, skipped) {
            break;
        }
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
                .and_then(|child| collect(&child, &format!("{path}/"), files, skipped)),
            Some(s) => read(dir, s).map(|text| {
                files.extend(text.map(|text| (path.clone(), text)));
            }),
        };
        if let Err(reason) = result {
            skipped.push(format!("{path}: {reason}"));
        }
    }
    Ok(())
}

/// Send the files of this device for review in the dashboard.
async fn propose(
    client: &Client,
    endpoint: &str,
    token: &str,
    own: &Dir,
    app: &str,
    (revision, published): (i64, Option<&ConfigFiles>),
) -> Result<()> {
    let (mut files, mut skipped) = (ConfigFiles::new(), Vec::new());
    let dir = (own.child("..", false)?.child(app, false))
        .map_err(|e| format!("cannot read ~/.config/{app}: {e}"))?;
    collect(&dir, "", &mut files, &mut skipped)?;
    if too_many(&files, &skipped) {
        return Err(format!("~/.config/{app} has too many files").into());
    }
    if files.is_empty() {
        skipped.truncate(3);
        return Err(format!(
            "no files to share in ~/.config/{app}. {}",
            skipped.join("; ")
        )
        .into());
    }
    // Only real changes: a conflict in another file can keep this one older than published.
    let state: State = own.mapping(STATE)?;
    for (path, text) in published.into_iter().flatten() {
        if let Some(local) = files.get_mut(path)
            && state.get(&format!("{app}/{path}")) == Some(&hash(local))
        {
            local.clone_from(text);
        }
    }
    check_config(app, &files)?;
    let status = client
        .post(format!("{endpoint}/configs/{app}"))
        .bearer_auth(token)
        .json(&json!({"revision":revision,"files":files,"skipped":skipped}))
        .send()
        .await?
        .status();
    if status != StatusCode::NO_CONTENT {
        return Err(format!("sending {app} failed: {status}").into());
    }
    Ok(())
}

/// Give up the local changes, but only those in the last accepted report: later ones are a conflict again.
fn accept(own: &Dir, app: &str) -> Result<()> {
    let seen = format!("!{app}/");
    let (given_up, mut state): (State, State) =
        (own.mapping(STATE)?.into_iter()).partition(|(key, _)| key.starts_with(&seen));
    state.extend((given_up.into_iter()).map(|(key, hash)| (key[1..].into(), hash)));
    own.replace(STATE, &serde_json::to_vec(&state)?)
}

/// Requests from the dashboard. Returns an error text for each, empty if it is done.
pub async fn requests(
    client: &Client,
    endpoint: &str,
    token: &str,
    own: &Dir,
    requests: &BTreeMap<String, String>,
    (revision, published): (i64, Option<&BTreeMap<String, ConfigFiles>>),
) -> BTreeMap<String, String> {
    let mut report = BTreeMap::new();
    for (app, action) in requests {
        let result = match action.as_str() {
            _ if !valid_device(app) || app == "packmesh" => Err("invalid config name".into()),
            "fetch" => {
                let published = published.and_then(|configs| configs.get(app));
                propose(client, endpoint, token, own, app, (revision, published)).await
            }
            "replace" => accept(own, app),
            _ => Err("not supported by this agent version".into()),
        };
        report.insert(
            app.clone(),
            result.err().map(|e| e.to_string()).unwrap_or_default(),
        );
    }
    report
}
