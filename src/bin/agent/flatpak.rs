use super::{Packages, Result, installer, inventory::bounded};
use std::process::Stdio;

const REMOTE: &str = "packmesh-verified";
const SOURCE: &str = "https://dl.flathub.org/repo/flathub.flatpakrepo";

fn run(args: &[&str]) -> Result<String> {
    // Downloads may be slow; metadata queries should not be.
    let limit = if args[0] == "install" { "3600" } else { "120" };
    let output = bounded(limit, "flatpak")
        .env("LC_ALL", "C")
        .args(args)
        .stdin(Stdio::null())
        .output()?;
    if !output.status.success() {
        let error = String::from_utf8_lossy(&output.stderr);
        return Err(format!("flatpak {} failed: {}\n{error}", args[0], output.status).into());
    }
    Ok(String::from_utf8(output.stdout)?)
}

pub fn sync(missing: &Packages, allowed: bool, absent: bool) -> Result<Option<&'static str>> {
    let apps: Packages = missing
        .iter()
        .filter_map(|s| s.strip_prefix("flatpak:").map(str::to_owned))
        .collect();
    if !allowed && missing.contains("flatpak") {
        return Ok(Some("blocked"));
    }
    if apps.is_empty() {
        return Ok(None);
    }
    if !allowed {
        return Ok(Some("blocked"));
    }
    if absent && !missing.contains("flatpak") {
        installer::request(&Packages::from(["flatpak".into()]))?;
    }
    // Never repurpose the user's normal Flathub remote or fall back to it.
    run(&[
        "remote-add",
        "--user",
        "--if-not-exists",
        "--subset=verified",
        "--from",
        REMOTE,
        SOURCE,
    ])?;
    let remotes = run(&["remotes", "--user", "--columns=name,url,subset,options"])?;
    if !remotes
        .lines()
        .any(|line| line.trim_end() == "packmesh-verified\thttps://dl.flathub.org/repo/\tverified")
    {
        return Err("untrusted Flatpak remote or verified subset unavailable".into());
    }
    let refs = run(&["remote-ls", "--user", "--app", "--columns=ref", REMOTE])?;
    let mut remaining = apps;
    for reference in refs.lines() {
        let parts: Vec<_> = reference.split('/').collect();
        if let ["app", id, arch, "stable"] = parts.as_slice()
            && *arch == std::env::consts::ARCH
            && remaining.remove(*id)
        {
            run(&[
                "install",
                "--user",
                "--app",
                "--noninteractive",
                "--assumeyes",
                REMOTE,
                reference,
            ])?;
        }
    }
    Ok((!remaining.is_empty()).then_some("not_verified"))
}
