use std::process::Command;

#[test]
fn cli_entry_point_requires_an_interactive_terminal() {
    let output = Command::new(env!("CARGO_BIN_EXE_packmesh-agent"))
        .output()
        .unwrap();
    assert!(!output.status.success());
    assert!(String::from_utf8_lossy(&output.stderr).contains("terminal"));
}
