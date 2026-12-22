use std::{
    io::{BufRead, BufReader},
    process::{Child, Command, Stdio},
};

struct Server(Child);
impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[test]
fn preview_only_missing_packages_and_fail_on_unknown_device() {
    let mut server = Server(
        Command::new(env!("CARGO_BIN_EXE_packmesh-server"))
            .args(["profiles.example.json", "0"])
            .stdout(Stdio::piped())
            .spawn()
            .unwrap(),
    );
    let address = BufReader::new(server.0.stdout.take().unwrap())
        .lines()
        .next()
        .unwrap()
        .unwrap();
    let preview = |device: &str| {
        Command::new(env!("CARGO_BIN_EXE_packmesh-agent"))
            .args([&address, device, "tests/installed.txt"])
            .output()
            .unwrap()
    };
    let result = preview("laptop");
    assert!(result.status.success(), "{:?}", result);
    assert_eq!(
        String::from_utf8(result.stdout).unwrap(),
        "[\"firefox\",\"mpv\"]\n"
    );
    let missing = preview("unknown");
    assert!(!missing.status.success());
    assert!(String::from_utf8_lossy(&missing.stderr).contains("404"));
    assert!(!preview("../desktop").status.success());
}

#[test]
fn sigterm_is_a_clean_exit() {
    let mut server = Server(
        Command::new(env!("CARGO_BIN_EXE_packmesh-server"))
            .args(["profiles.example.json", "0"])
            .stdout(Stdio::piped())
            .spawn()
            .unwrap(),
    );
    let mut address = String::new();
    BufReader::new(server.0.stdout.take().unwrap())
        .read_line(&mut address)
        .unwrap();
    // An idle client must not delay the exit either.
    let _client = std::net::TcpStream::connect(address.trim()).unwrap();
    let pid = server.0.id().to_string();
    assert!(
        Command::new("kill")
            .args(["-TERM", &pid])
            .status()
            .unwrap()
            .success()
    );
    // Without a handler the process is killed by the signal and has no exit code.
    assert_eq!(server.0.wait().unwrap().code(), Some(0));
}
