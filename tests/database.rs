use std::process::Command;

#[test]
fn postgres_requires_env_and_never_echoes_a_bad_url() {
    for value in [None, Some(""), Some("not-a-url-marker")] {
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_packmesh-server"));
        cmd.args(["serve", "0"]).env_remove("DATABASE_URL");
        if let Some(url) = value {
            cmd.env("DATABASE_URL", url);
        }
        let output = cmd.output().unwrap();
        assert!(!output.status.success());
        let error = String::from_utf8_lossy(&output.stderr);
        assert!(error.contains("DATABASE_URL"));
        assert!(!error.contains("not-a-url-marker"));
    }
}
