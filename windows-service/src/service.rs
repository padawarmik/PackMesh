use super::{
    acl, powershell, refusal, reply, setup_script, succeeded, tail, Package, Policy, Request,
    CHOCO, CHOCO_SETUP, MAX_REPLY, MAX_REQUEST, RESUME, ROOT, TEMP, UPDATE,
};
use std::{
    ffi::OsString,
    fs::File,
    io::{self, Read, Write},
    mem::size_of_val,
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    path::Path,
    process::{Child, Command},
    ptr::null_mut,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    thread::sleep,
    time::{Duration, Instant},
};
use windows_service::{
    define_windows_service,
    service::{
        ServiceControl, ServiceControlAccept, ServiceExitCode, ServiceState, ServiceStatus,
        ServiceType,
    },
    service_control_handler::{self, ServiceControlHandlerResult},
    service_dispatcher,
};
use windows_sys::{
    core::w,
    Win32::{
        Foundation::{
            LocalFree, ERROR_ALREADY_EXISTS, ERROR_NO_DATA, ERROR_PIPE_CONNECTED,
            ERROR_PIPE_LISTENING, INVALID_HANDLE_VALUE,
        },
        Security::{
            Authorization::{
                ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
            },
            GetTokenInformation, IsWellKnownSid, TokenUser, WinLocalSystemSid, SECURITY_ATTRIBUTES,
            TOKEN_QUERY, TOKEN_USER,
        },
        Storage::FileSystem::{
            CreateDirectoryW, FILE_FLAG_FIRST_PIPE_INSTANCE, PIPE_ACCESS_DUPLEX,
        },
        System::{
            Pipes::*,
            Threading::{GetCurrentProcess, OpenProcessToken},
        },
    },
};

const NAME: &str = "PackMeshInstaller";
static STOP: AtomicBool = AtomicBool::new(false);
// The updater replaces this executable, so it must outlive the service.
static UPDATER: Mutex<Option<Child>> = Mutex::new(None);
fn stopping() -> bool {
    STOP.load(Ordering::Relaxed)
}

define_windows_service!(entry, run);
pub fn dispatch() -> windows_service::Result<()> {
    service_dispatcher::start(NAME, entry)
}
fn run(_: Vec<OsString>) {
    let Ok(status) = service_control_handler::register(NAME, |event| {
        match event {
            ServiceControl::Stop | ServiceControl::Shutdown => STOP.store(true, Ordering::Relaxed),
            ServiceControl::Interrogate => (),
            _ => return ServiceControlHandlerResult::NotImplemented,
        }
        ServiceControlHandlerResult::NoError
    }) else {
        return;
    };
    let report = |state, code| {
        status.set_service_status(ServiceStatus {
            service_type: ServiceType::OWN_PROCESS,
            current_state: state,
            controls_accepted: if state == ServiceState::Running {
                ServiceControlAccept::STOP | ServiceControlAccept::SHUTDOWN
            } else {
                ServiceControlAccept::empty()
            },
            exit_code: ServiceExitCode::Win32(code),
            checkpoint: 0,
            wait_hint: Duration::ZERO,
            process_id: None,
        })
    };
    let result = (|| -> io::Result<()> {
        let policy = load()?;
        let mut pipe = create(&policy.sid)?;
        // Before the updater continues: it can create this directory again at once.
        let interrupted = Path::new(ROOT).join("update").exists();
        report(ServiceState::Running, 0).map_err(io::Error::other)?;
        // Interrupted installers leave files behind.
        let _ = std::fs::remove_dir_all(TEMP);
        let _ = prepare_temp();
        // A reboot can interrupt the updater while it holds polling disabled.
        if interrupted {
            let _ = powershell(&setup_script(RESUME)).spawn();
        }
        serve(&mut pipe, &policy.sid)
    })();
    let _ = report(
        ServiceState::Stopped,
        match result {
            Ok(()) => 0,
            Err(e) => e.raw_os_error().unwrap_or(1) as u32,
        },
    );
}

fn load() -> io::Result<Policy> {
    // The token buffer is pointer-aligned and includes space for the trailing SID.
    unsafe {
        let mut raw = null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut raw) == 0 {
            return Err(io::Error::last_os_error());
        }
        let token = OwnedHandle::from_raw_handle(raw);
        let mut buf = [0usize; 64];
        let mut len = 0;
        if GetTokenInformation(
            token.as_raw_handle(),
            TokenUser,
            buf.as_mut_ptr().cast(),
            size_of_val(&buf) as u32,
            &mut len,
        ) == 0
        {
            return Err(io::Error::last_os_error());
        }
        let user = &*buf.as_ptr().cast::<TOKEN_USER>();
        if IsWellKnownSid(user.User.Sid, WinLocalSystemSid) == 0 {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
    }
    read_policy()
}

fn read_policy() -> io::Result<Policy> {
    let exe = std::env::current_exe()?.canonicalize()?;
    let dir = exe.parent().ok_or(io::ErrorKind::InvalidInput)?;
    if !dir.starts_with(std::fs::canonicalize(r"C:\Program Files")?) {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    protected(dir)?;
    let path = dir.join("policy.json");
    protected(&path)?;
    let path = path.canonicalize()?;
    if path.parent() != Some(dir) {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let mut bytes = Vec::new();
    File::open(&path)?.take(65537).read_to_end(&mut bytes)?;
    if bytes.len() > 65536 {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(Policy::parse(&bytes).ok_or(io::ErrorKind::InvalidData)?)
}

// Reject reparse points, untrusted owners and even conditional/unrecognized
// grants. Check parents first so a client cannot swap a validated child.
fn protected(path: &std::path::Path) -> io::Result<()> {
    use std::os::windows::{ffi::OsStrExt, fs::MetadataExt};
    use windows_sys::Win32::Security::{
        Authorization::{ConvertSidToStringSidA, GetNamedSecurityInfoW, SE_FILE_OBJECT},
        GetAce, ACCESS_ALLOWED_ACE, ACE_HEADER, DACL_SECURITY_INFORMATION, INHERIT_ONLY_ACE,
        OWNER_SECURITY_INFORMATION, PSID,
    };
    unsafe fn trusted(sid: PSID) -> bool {
        let mut text = null_mut();
        if sid.is_null() || ConvertSidToStringSidA(sid, &mut text) == 0 {
            return false;
        }
        let ok = std::ffi::CStr::from_ptr(text.cast())
            .to_str()
            .is_ok_and(super::trusted_writer);
        LocalFree(text.cast());
        ok
    }
    if path.symlink_metadata()?.file_attributes() & 0x400 != 0 {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let name: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    // The OS owns and validates ACE layout; SID pointers borrow the returned descriptor.
    unsafe {
        let (mut owner, mut dacl, mut sd) = (null_mut(), null_mut(), null_mut());
        let err = GetNamedSecurityInfoW(
            name.as_ptr(),
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
            &mut owner,
            null_mut(),
            &mut dacl,
            null_mut(),
            &mut sd,
        );
        if err != 0 {
            return Err(io::Error::from_raw_os_error(err as i32));
        }
        let ok = trusted(owner)
            && !dacl.is_null()
            && (0..(*dacl).AceCount).all(|i| {
                let mut raw = null_mut();
                if GetAce(dacl, i.into(), &mut raw) == 0 {
                    return false;
                }
                let header = &*raw.cast::<ACE_HEADER>();
                if header.AceFlags & INHERIT_ONLY_ACE as u8 != 0 {
                    return true;
                }
                match header.AceType {
                    0 => {
                        let ace = &*raw.cast::<ACCESS_ALLOWED_ACE>();
                        !super::can_modify(ace.Mask)
                            || trusted(std::ptr::addr_of!(ace.SidStart).cast_mut().cast())
                    }
                    1 => true, // ACCESS_DENIED_ACE
                    _ => false,
                }
            });
        LocalFree(sd);
        if ok {
            Ok(())
        } else {
            Err(io::ErrorKind::PermissionDenied.into())
        }
    }
}

struct Pipe(File);
fn create(sid: &str) -> io::Result<Pipe> {
    let sddl: Vec<u16> = acl(sid).encode_utf16().chain([0]).collect();
    // CreateNamedPipe copies the descriptor; release the LocalAlloc allocation even on error.
    unsafe {
        let mut descriptor = null_mut();
        if ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl.as_ptr(),
            SDDL_REVISION_1,
            &mut descriptor,
            null_mut(),
        ) == 0
        {
            return Err(io::Error::last_os_error());
        }
        let attributes = SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: descriptor,
            bInheritHandle: 0,
        };
        let raw = CreateNamedPipeW(
            w!(r"\\.\pipe\PackMeshInstaller"),
            PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE,
            PIPE_REJECT_REMOTE_CLIENTS | PIPE_NOWAIT | PIPE_TYPE_BYTE,
            1,
            MAX_REPLY as u32,
            MAX_REQUEST as u32,
            1000,
            &attributes,
        );
        let result = if raw == INVALID_HANDLE_VALUE {
            Err(io::Error::last_os_error())
        } else {
            Ok(Pipe(File::from_raw_handle(raw)))
        };
        LocalFree(descriptor);
        result
    }
}
impl Read for Pipe {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        match self.0.read(buf) {
            Err(e) if e.raw_os_error() == Some(ERROR_NO_DATA as i32) => {
                Err(io::ErrorKind::WouldBlock.into())
            }
            Err(e) => {
                note(&format!("cannot read the request: {e}"));
                Err(e)
            }
            Ok(0) => {
                // Right after the connection an empty read can also mean "nothing yet".
                let pipe = self.0.as_raw_handle();
                // SAFETY: the handle is valid and every output pointer may be null.
                let open = unsafe {
                    PeekNamedPipe(pipe, null_mut(), 0, null_mut(), null_mut(), null_mut())
                } != 0;
                if open {
                    return Err(io::ErrorKind::WouldBlock.into());
                }
                note("the client closed the connection");
                Ok(0)
            }
            other => other,
        }
    }
}

// Keep one handle for the entire SCM lifetime. With NOWAIT, a nonzero
// ConnectNamedPipe result means listening, not that a client has arrived.
fn serve(pipe: &mut Pipe, sid: &str) -> io::Result<()> {
    let h = pipe.0.as_raw_handle();
    while !stopping() {
        if unsafe { ConnectNamedPipe(h, null_mut()) } == 0 {
            let e = io::Error::last_os_error();
            match e.raw_os_error().map(|n| n as u32) {
                Some(ERROR_PIPE_CONNECTED) => {
                    let start = Instant::now();
                    // Read per request, so a permission change or revocation applies at
                    // once. Only the account that may open this pipe can be served.
                    let response = match load() {
                        Ok(policy) if policy.sid == sid => {
                            let mut accepted = false;
                            let response = reply(
                                pipe,
                                &policy,
                                || stopping() || start.elapsed() >= Duration::from_secs(5),
                                |request| {
                                    accepted = true;
                                    execute(request)
                                },
                            );
                            if !accepted {
                                note(&format!(
                                    "request refused after {} ms: invalid, not allowed or incomplete",
                                    start.elapsed().as_millis()
                                ));
                            }
                            response
                        }
                        Ok(_) => {
                            note("policy.json now names another account; restart the service");
                            refusal("policy.json now names another account; restart the service")
                        }
                        Err(e) => {
                            let reason = format!("policy.json: {e}");
                            note(&reason);
                            refusal(&reason)
                        }
                    };
                    // No blocking FlushFileBuffers: allow the reader to drain and close.
                    if pipe.0.write(&response).is_ok_and(|n| n == response.len()) {
                        let sent = Instant::now();
                        while !stopping()
                            && sent.elapsed() < Duration::from_secs(2)
                            && unsafe {
                                PeekNamedPipe(h, null_mut(), 0, null_mut(), null_mut(), null_mut())
                            } != 0
                        {
                            sleep(Duration::from_millis(10));
                        }
                    }
                }
                Some(ERROR_NO_DATA) => (),
                Some(ERROR_PIPE_LISTENING) => {
                    sleep(Duration::from_millis(30));
                    continue;
                }
                _ => return Err(e),
            }
            if unsafe { DisconnectNamedPipe(h) } == 0 {
                return Err(io::Error::last_os_error());
            }
        }
    }
    Ok(())
}
/// Kept on the device as well, for problems that never reach the server.
fn note(text: &str) {
    let path = Path::new(ROOT).join("installer.log");
    if std::fs::metadata(&path).is_ok_and(|m| m.len() > 256 * 1024) {
        let _ = std::fs::rename(&path, Path::new(ROOT).join("installer.old.log"));
    }
    let time = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |t| t.as_secs());
    let _ = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .and_then(|mut file| writeln!(file, "{time} {text}"));
}
fn execute(request: Request<'_>) -> Result<(), String> {
    let verb = match request.removal_version {
        Some(_) => "remove ",
        None if request.upgrade => "upgrade ",
        None => "",
    };
    let name = match request.package {
        Package::Winget(id) => format!("{verb}winget:{id}"),
        Package::Choco(id) => format!("{verb}choco:{id}"),
        Package::Agent(version) => format!("update {version}"),
    };
    let result = run_request(request);
    match &result {
        Ok(()) => note(&format!("{name}: OK")),
        Err(e) => note(&format!("{name}: {e}")),
    }
    result.map_err(|e| e.to_string())
}
/// Any user may write to C:\Windows\Temp, where installers unpack and start programs.
fn prepare_temp() -> io::Result<()> {
    checked(Path::new(ROOT))?;
    match std::fs::create_dir(TEMP) {
        Err(e) if e.kind() != io::ErrorKind::AlreadyExists => Err(e),
        _ => checked(Path::new(TEMP)),
    }
}
fn run_request(request: Request<'_>) -> io::Result<()> {
    if stopping() {
        return Err(io::Error::other("service is stopping"));
    }
    let start = Instant::now();
    prepare_temp()?;
    if matches!(request.package, Package::Choco(_)) {
        let root = Path::new(r"C:\ProgramData\chocolatey");
        if request.removal_version.is_none() && !request.upgrade && !Path::new(CHOCO).exists() {
            // Its setup runs scripts from this directory as SYSTEM.
            claim_chocolatey()?;
            protected_tree(root)?;
            if let Err(e) = finish(powershell(CHOCO_SETUP), start) {
                // Only succeeds when empty. Other Chocolatey installers refuse an existing one.
                let _ = std::fs::remove_dir(root);
                return Err(io::Error::other(format!("Chocolatey setup: {e}")));
            }
        }
        checked(root)?;
        for path in ["choco.exe", "bin", r"bin\choco.exe", "lib"] {
            checked(&root.join(path))?;
        }
        protected_tree(&root.join("helpers"))?;
    }
    if let Package::Agent(version) = request.package {
        let mut updater = UPDATER
            .lock()
            .map_err(|_| io::Error::other("updater state is unavailable"))?;
        checked(Path::new(ROOT))?;
        if updater
            .as_mut()
            .is_some_and(|child| !matches!(child.try_wait(), Ok(Some(_))))
        {
            return Err(io::Error::other("an update is already running"));
        }
        finish(request.command(), start)?;
        *updater = None;
        *updater = Some(
            powershell(&setup_script(UPDATE))
                .env("PACKMESH_VERSION", version)
                .spawn()?,
        );
        return Ok(());
    }
    finish(request.command(), start)
}
/// Any user may create folders in C:\ProgramData. Create this one with its final
/// permissions, so nobody can put files in it before Chocolatey is installed.
fn claim_chocolatey() -> io::Result<()> {
    // SAFETY: the descriptor stays allocated until CreateDirectoryW has copied it.
    unsafe {
        let mut descriptor = null_mut();
        if ConvertStringSecurityDescriptorToSecurityDescriptorW(
            w!("O:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;0x1200a9;;;BU)"),
            SDDL_REVISION_1,
            &mut descriptor,
            null_mut(),
        ) == 0
        {
            return Err(io::Error::last_os_error());
        }
        let attributes = SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: descriptor,
            bInheritHandle: 0,
        };
        let created = CreateDirectoryW(w!(r"C:\ProgramData\chocolatey"), &attributes);
        let error = io::Error::last_os_error();
        LocalFree(descriptor);
        // The caller checks a directory that was already there.
        if created == 0 && error.raw_os_error() != Some(ERROR_ALREADY_EXISTS as i32) {
            return Err(error);
        }
    }
    Ok(())
}
/// Name the object, or the reason in the log would not help.
fn checked(path: &Path) -> io::Result<()> {
    protected(path).map_err(|e| io::Error::new(e.kind(), format!("{}: {e}", path.display())))
}
fn protected_tree(path: &Path) -> io::Result<()> {
    checked(path)?;
    // Chocolatey lets users append to its log files, and nothing runs them.
    if path.is_dir() && path != Path::new(r"C:\ProgramData\chocolatey\logs") {
        for entry in std::fs::read_dir(path)? {
            protected_tree(&entry?.path())?;
        }
    }
    Ok(())
}
// The client waits for one time limit, also when Chocolatey is installed first.
fn finish(mut cmd: Command, start: Instant) -> io::Result<()> {
    // A file, not a pipe: programs started by an installer can outlive it and hold the handle.
    // One request runs at a time, and only administrators can write here.
    let path = Path::new(TEMP).join("output.log");
    File::create(&path)?;
    // Append: a program left by an earlier request would otherwise write at its old position.
    let output = File::options().append(true).open(&path)?;
    cmd.stdout(output.try_clone()?).stderr(output);
    let failed = |reason: String| {
        let output = std::fs::read(&path).unwrap_or_default();
        io::Error::other(format!("{reason}\n{}", tail(&output)))
    };
    let mut child = cmd.spawn().map_err(|e| {
        let program = Path::new(cmd.get_program()).display();
        io::Error::new(e.kind(), format!("{program}: {e}"))
    })?;
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.code().is_some_and(succeeded) => return Ok(()),
            Ok(Some(status)) => {
                let code = status.code().unwrap_or(-1);
                return Err(failed(format!("exit code 0x{code:08X}")));
            }
            Ok(None) if !stopping() && start.elapsed() < Duration::from_secs(840) => {
                sleep(Duration::from_millis(200))
            }
            _ => {
                let _ = child.kill();
                return Err(failed("time limit reached or service stopped".into()));
            }
        }
    }
}
