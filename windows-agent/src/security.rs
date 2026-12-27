use super::{Plan, Result, Value, json};

#[cfg(any(windows, test))]
pub(super) fn wait(
    child: &mut std::process::Child,
    timeout: std::time::Duration,
) -> Result<std::process::ExitStatus> {
    let started = std::time::Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Ok(status),
            Ok(None) if started.elapsed() < timeout => {
                std::thread::sleep(std::time::Duration::from_millis(50))
            }
            _ => {
                child.kill()?;
                child.wait()?;
                anyhow::bail!("query timed out or could not be monitored");
            }
        }
    }
}

#[cfg(windows)]
pub(super) fn query() -> Result<Vec<u8>> {
    powershell(include_str!("pending.ps1"))
}

#[cfg(windows)]
pub(super) fn powershell(script: &str) -> Result<Vec<u8>> {
    use std::{
        io::{Read, Seek},
        os::windows::ffi::OsStringExt,
        path::PathBuf,
    };
    use windows_sys::Win32::System::SystemInformation::GetSystemDirectoryW;
    let mut buf = [0u16; 260];
    // Use the OS directory, not PATH or an inherited SystemRoot override.
    let len = unsafe { GetSystemDirectoryW(buf.as_mut_ptr(), buf.len() as u32) } as usize;
    anyhow::ensure!((1..buf.len()).contains(&len), "invalid system directory");
    let shell =
        PathBuf::from(std::ffi::OsString::from_wide(&buf[..len])).join(r"WindowsPowerShell\v1.0");
    // An anonymous file avoids blocking on a full stdout pipe while timing out.
    let mut output = tempfile::tempfile()?;
    let mut child = super::windows::command(&shell.join("powershell.exe"))?
        .env("PSModulePath", shell.join("Modules"))
        .args([
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            script,
        ])
        .stdout(output.try_clone()?)
        .spawn()?;
    let status = wait(&mut child, std::time::Duration::from_secs(30))?;
    anyhow::ensure!(status.success(), "WUA query failed");
    anyhow::ensure!(
        output.metadata()?.len() <= 4 * 1024 * 1024,
        "oversized WUA output"
    );
    output.rewind()?;
    let mut bytes = Vec::new();
    output.read_to_end(&mut bytes)?;
    Ok(bytes)
}

#[derive(serde::Deserialize)]
struct Update {
    title: String,
    kb: Vec<String>,
    severity: String,
    cves: Vec<String>,
}

fn valid_cve(id: &str) -> bool {
    let Some((year, number)) = id.strip_prefix("CVE-").and_then(|s| s.split_once('-')) else {
        return false;
    };
    year.len() == 4
        && (4..=16).contains(&number.len())
        && year
            .bytes()
            .chain(number.bytes())
            .all(|b| b.is_ascii_digit())
}

fn patch(update: Update) -> Option<Value> {
    let mut name = String::new();
    for id in &update.kb {
        let digits = id.strip_prefix("KB").unwrap_or(id);
        if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
            continue;
        }
        if name.len() + digits.len() + 2 + if name.is_empty() { 0 } else { 2 } > 256 {
            break;
        }
        if !name.is_empty() {
            name.push_str(", ");
        }
        name.push_str("KB");
        name.push_str(digits);
    }
    if name.is_empty() {
        name = update
            .title
            .trim()
            .chars()
            .filter(|c| !c.is_control())
            .take(256)
            .collect();
        name = name.trim().to_owned();
        if name.is_empty() {
            return None;
        }
    }
    let severity = match update.severity.as_str() {
        "Critical" => "Critical",
        "Important" | "High" => "High",
        "Moderate" | "Medium" => "Medium",
        "Low" => "Low",
        _ => "Unknown",
    };
    let mut cves = Vec::new();
    for id in update.cves {
        if valid_cve(&id) && !cves.contains(&id) {
            cves.push(id);
            if cves.len() == 128 {
                break;
            }
        }
    }
    Some(json!({"name":name,"severity":severity,"cves":cves}))
}

// Do not lose a mandatory inventory report to optional patch metadata.
pub(super) fn encode(mut body: Value, limit: usize) -> Result<Vec<u8>> {
    let mut bytes = serde_json::to_vec(&body)?;
    if bytes.len() > limit {
        if let Some(system) = body.get_mut("system").and_then(Value::as_object_mut) {
            system.remove("security");
        }
        if let Some(fields) = body.as_object_mut() {
            fields.remove("problems");
        }
        bytes = serde_json::to_vec(&body)?;
    }
    anyhow::ensure!(bytes.len() <= limit, "report exceeds size limit");
    Ok(bytes)
}

pub(super) fn attach(body: &mut Value, plan: &Plan, query: impl FnOnce() -> Result<Vec<u8>>) {
    if plan.security_reports != true || body.get("system").is_none() {
        return;
    }
    let (status, patches) =
        match query().and_then(|bytes| Ok(serde_json::from_slice::<Vec<Update>>(&bytes)?)) {
            Ok(rows) => (
                "partial",
                rows.into_iter()
                    .filter_map(patch)
                    .take(512)
                    .collect::<Vec<_>>(),
            ),
            Err(_) => ("error", vec![]),
        };
    body["system"]["security"] =
        json!({"source":"windows_update", "status":status,"patches":patches});
}
