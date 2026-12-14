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
