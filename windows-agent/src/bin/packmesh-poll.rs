#![cfg_attr(windows, windows_subsystem = "windows")]

// Task Scheduler otherwise opens a console for every periodic sync.
#[cfg(windows)]
fn main() -> std::io::Result<std::process::ExitCode> {
    use std::{
        os::windows::process::CommandExt,
        process::{Command, ExitCode},
    };
    use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;
    let exe = std::env::current_exe()?.with_file_name("packmesh-agent.exe");
    let mut args = std::env::args_os().skip(1).peekable();
    // The updater of the previous version tests this one with `check`.
    let action = args
        .next_if(|arg| arg == "check")
        .unwrap_or_else(|| "poll".into());
    let status = Command::new(exe)
        .creation_flags(CREATE_NO_WINDOW)
        .arg(action)
        .args(args)
        .status()?;
    Ok(if status.success() {
        ExitCode::SUCCESS
    } else {
        ExitCode::FAILURE
    })
}

#[cfg(not(windows))]
fn main() {
    panic!("Windows only")
}
