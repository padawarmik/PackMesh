use std::process::Command;

#[test]
fn cli_entry_point_requires_an_interactive_terminal() {
    let output = Command::new(env!("CARGO_BIN_EXE_packmesh-agent"))
        .output()
        .unwrap();
    assert!(!output.status.success());
    assert!(String::from_utf8_lossy(&output.stderr).contains("terminal"));
}

#[test]
fn desktop_commands_report_state_and_edit_only_known_settings() {
    use std::{fs, os::unix::fs::PermissionsExt, path::Path};
    let home = tempfile::tempdir().unwrap();
    let home = fs::canonicalize(home.path()).unwrap();
    let run = |args: &[&str]| {
        Command::new(env!("CARGO_BIN_EXE_packmesh-agent"))
            .args(args)
            .env("HOME", &home)
            .env("PACKMESH_TEST_PLATFORM", "arch")
            // Never reach the developer's own user manager.
            .env("PATH", "/nonexistent")
            .output()
            .unwrap()
    };
    let status = || -> serde_json::Value {
        let out = run(&["status"]);
        assert!(out.status.success(), "{:?}", out);
        serde_json::from_slice(&out.stdout).unwrap()
    };
    let fresh = status();
    assert_eq!(fresh["problem"], "unconfigured");
    assert!(!home.join(".config").exists(), "status must stay read-only");
    assert!(!run(&["configure", "health", "on"]).status.success());

    let dir = home.join(".config/packmesh");
    fs::create_dir_all(&dir).unwrap();
    for path in [home.join(".config"), dir.clone()] {
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
    }
    let env = dir.join("agent.env");
    let write = |path: &Path, text: &str| {
        fs::write(path, text).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o600)).unwrap();
    };
    write(
        &env,
        "# keep\nEXTRA=1\nPACKMESH_URL=http://127.0.0.1:9\nPACKMESH_DEVICE=lab\n",
    );
    let before = status();
    assert_eq!(before["problem"], "unpaired");
    assert_eq!(before["device"], "lab");
    assert_eq!(before["report_health"], false);
    assert_eq!(before["health_local"], serde_json::Value::Null);
    assert_eq!(before["polling"], false);

    assert_eq!(before["config_conflicts"], serde_json::json!([]));
    write(
        &dir.join("configs.json"),
        r#"{"kitty/a":"1","!kitty/a":"2","!kitty/b/c":"2","?nvim/a":"2:1"}"#,
    );
    assert_eq!(status()["config_conflicts"], serde_json::json!(["kitty"]));

    assert!(run(&["configure", "health", "on"]).status.success());
    assert_eq!(status()["report_health"], true);
    let text = fs::read_to_string(&env).unwrap();
    assert!(text.starts_with("# keep\nEXTRA=1\n") && text.contains("PACKMESH_REPORT_HEALTH=1"));

    // Three states: a local opt-out is saved, "panel" removes the local choice.
    assert!(run(&["configure", "health", "off"]).status.success());
    assert_eq!(status()["health_local"], false);
    for value in ["off", "on"] {
        // Turning the system report off and on must not erase the opt-out.
        assert!(run(&["configure", "system", value]).status.success());
        assert_eq!(status()["health_local"], false);
    }
    assert!(run(&["configure", "health", "panel"]).status.success());
    assert_eq!(status()["health_local"], serde_json::Value::Null);
    assert!(!fs::read_to_string(&env).unwrap().contains("REPORT_HEALTH"));

    assert!(run(&["configure", "health", "on"]).status.success());
    assert!(run(&["configure", "system", "off"]).status.success());
    assert_eq!(status()["report_health"], false);
    assert!(!run(&["configure", "health", "on"]).status.success());
    let text = fs::read_to_string(&env).unwrap();
    for args in [
        ["configure", "url", "on"],
        ["configure", "system", "yes"],
        ["configure", "system", "panel"],
        ["configure", "timer", "on"],
    ] {
        assert!(!run(&args).status.success());
    }
    assert_eq!(fs::read_to_string(&env).unwrap(), text);

    // A group-writable directory is unsafe, not a fresh install.
    fs::set_permissions(&dir, fs::Permissions::from_mode(0o770)).unwrap();
    assert!(!run(&["status"]).status.success());
}
