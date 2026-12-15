use axum::{Json, Router, routing::post};
use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    os::unix::fs::PermissionsExt,
    path::PathBuf,
    process::{Command, Output, Stdio},
};

struct Home(PathBuf);
impl Home {
    fn new() -> Self {
        let dir =
            std::env::temp_dir().join(format!("packmesh-test-{:032x}", getrandom::u64().unwrap()));
        fs::create_dir(&dir).unwrap();
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).unwrap();
        Self(dir)
    }

    fn agent(&self, args: &[&str]) -> Output {
        self.agent_with_system(args, None)
    }

    fn agent_with_system(&self, args: &[&str], setting: Option<&str>) -> Output {
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_packmesh-agent"));
        cmd.env_remove("PACKMESH_REPORT_SYSTEM");
        if let Some(value) = setting {
            cmd.env("PACKMESH_REPORT_SYSTEM", value);
        }
        let mut child = cmd
            .env_remove("DATABASE_URL")
            .env("HOME", &self.0)
            .env("PATH", &self.0)
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let _ = child.stdin.take().unwrap().write_all(b"secret-code\n");
        let result = child.wait_with_output().unwrap();
        for stream in [&result.stdout, &result.stderr] {
            let text = String::from_utf8_lossy(stream);
            assert!(!text.contains("secret-code") && !text.contains("private-token"));
        }
        result
    }
}
impl Drop for Home {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

async fn server(app: Router) -> String {
    let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", socket.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(socket, app).await.unwrap() });
    url
}

fn router() -> Router {
    Router::new().route(
        "/v1/pair",
        post(|Json(body): Json<Value>| async move {
            assert_eq!(body, json!({"device":"pc","code":"secret-code"}));
            Json(json!({"token":"private-token"}))
        }),
    )
}

#[tokio::test]
async fn pair_privately_and_scope_credentials() {
    let url = server(router()).await;
    tokio::task::spawn_blocking(move || {
        let home = Home::new();
        let out = home.agent(&["pair", &url, "pc"]);
        assert!(out.status.success(), "{out:?}");
        let path = fs::read_dir(home.0.join(".config/packmesh"))
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), "private-token");
        for (origin, device) in [(url.as_str(), "other"), ("http://127.0.0.1:1", "pc")] {
            let result = home.agent(&["sync", origin, device]);
            assert!(String::from_utf8_lossy(&result.stderr).contains("not paired"));
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn dry_run_reports_missing_and_summary_without_installing() {
    use axum::{
        http::{HeaderMap, StatusCode},
        routing::get,
    };
    let (send, recv) = std::sync::mpsc::channel();
    let app = router()
        .route(
            "/v1/devices/pc/plan",
            get(|headers: HeaderMap| async move {
                assert_eq!(headers["authorization"], "Bearer private-token");
                Json(json!({
                    "revision": 17,
                    "packages": ["git","vim","aur:ok","aur:need",
                                 "flatpak:org.app.Here","flatpak:org.app.Missing"],
                    "files": {"editor":"private-content"}
                }))
            }),
        )
        .route(
            "/v1/devices/pc/report",
            post(
                move |headers: HeaderMap, Json(body): Json<Value>| async move {
                    assert_eq!(headers["authorization"], "Bearer private-token");
                    send.send(body).unwrap();
                    StatusCode::NO_CONTENT
                },
            ),
        );
    let url = server(app).await;
    tokio::task::spawn_blocking(move || {
        let home = Home::new();
        for (name, args, output) in [
            ("pacman", "-Qq", "git ok private-package"),
            (
                "flatpak",
                "list --user --app --columns=application",
                "org.app.Here",
            ),
        ] {
            let script = home.0.join(name);
            fs::write(
                &script,
                format!("#!/bin/sh\n[ \"$*\" = '{args}' ] || exit 1\necho {name} >> \"$HOME/calls\"\nprintf '%s\\n' {output}\n"),
            )
            .unwrap();
            fs::set_permissions(script, fs::Permissions::from_mode(0o700)).unwrap();
        }
        assert!(home.agent(&["pair", &url, "pc"]).status.success());
        let out = home.agent(&["sync", &url, "pc"]);
        assert!(out.status.success(), "{out:?}");
        assert_eq!(fs::read_to_string(home.0.join("calls")).unwrap(), "pacman\nflatpak\n");
        let mut report = recv.try_recv().unwrap();
        let system = report.as_object_mut().unwrap().remove("system").expect("system summary");
        assert_eq!(system.as_object().unwrap().len(), 4);
        assert_eq!(system["packages"], 3);
        assert!(matches!(system["kind"].as_str(), Some("desktop" | "laptop" | "unknown")));
        for field in ["os", "kernel"] {
            let value = system[field].as_str().unwrap();
            assert!((1..=100).contains(&value.len()) && !value.contains(char::is_control));
        }
        assert_eq!(
            report,
            json!({"revision":17,"missing":["aur:need","flatpak:org.app.Missing","vim"]})
        );
        assert!(!format!("{out:?}").contains("private-content"));
        assert!(
            !home
                .agent(&["sync", &url, "pc", "--apply"])
                .status
                .success()
        );
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn optional_inventory_is_best_effort_and_skipped_on_opt_out() {
    use axum::{http::StatusCode, routing::get};
    let (send, recv) = std::sync::mpsc::channel();
    let app = router()
        .route(
            "/v1/devices/pc/plan",
            get(|| async { Json(json!({"revision": 1, "packages": [], "files": {}})) }),
        )
        .route(
            "/v1/devices/pc/report",
            post(move |Json(body): Json<Value>| async move {
                send.send(body).unwrap();
                StatusCode::NO_CONTENT
            }),
        );
    let url = server(app).await;
    tokio::task::spawn_blocking(move || {
        let home = Home::new();
        assert!(home.agent(&["pair", &url, "pc"]).status.success());
        let args = ["sync", &url, "pc"];
        assert!(home.agent(&args).status.success());
        let report = recv.try_recv().unwrap();
        assert_eq!(report["system"].get("packages"), Some(&Value::Null));
        let script = home.0.join("pacman");
        fs::write(
            &script,
            "#!/bin/sh\necho called >> \"$HOME/calls\"\necho private\n",
        )
        .unwrap();
        fs::set_permissions(script, fs::Permissions::from_mode(0o700)).unwrap();
        assert!(home.agent_with_system(&args, Some("0")).status.success());
        assert_eq!(recv.try_recv().unwrap(), json!({"revision":1,"missing":[]}));
        assert!(!home.0.join("calls").exists());
        assert!(home.agent(&args).status.success());
        assert_eq!(recv.try_recv().unwrap()["system"]["packages"], 1);
        assert_eq!(
            fs::read_to_string(home.0.join("calls")).unwrap(),
            "called\n"
        );
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn apply_only_approved_items_and_back_up_mapped_files() {
    use axum::{http::StatusCode, routing::get};
    let app = router()
        .route(
            "/v1/devices/pc/plan",
            get(|| async {
                Json(json!({
                    "revision": 9,
                    "packages": ["git","aur:one","flatpak:org.app.Two"],
                    "files": {"editor":"new","ignored":"secret"}
                }))
            }),
        )
        .route(
            "/v1/devices/pc/report",
            post(|| async { StatusCode::NO_CONTENT }),
        );
    let url = server(app).await;
    tokio::task::spawn_blocking(move || exercise_apply(url))
        .await
        .unwrap();
}

fn exercise_apply(url: String) {
    use std::os::unix::fs::MetadataExt;
    let home = Home::new();
    assert!(home.agent(&["pair", &url, "pc"]).status.success());
    let config = home.0.join(".config");
    let target = config.join("editor.conf");
    fs::write(&target, "old").unwrap();
    fs::write(
        config.join("packmesh/files.json"),
        r#"{"editor":"editor.conf"}"#,
    )
    .unwrap();
    for path in [&target, &config.join("packmesh/files.json")] {
        fs::set_permissions(path, fs::Permissions::from_mode(0o600)).unwrap();
    }
    for name in ["sudo", "pacman", "paru", "flatpak"] {
        let path = home.0.join(name);
        let stub = r#"#!/bin/sh
case $1 in -Qq|list) exit 0;; esac
echo "${0##*/} $*" >> "$HOME/log"
"#;
        fs::write(&path, stub).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
    }
    let apply = || {
        let mut child = Command::new("/usr/bin/script")
            .env("SHELL", "/bin/sh")
            .env_remove("DATABASE_URL")
            .env("PATH", &home.0)
            .env("HOME", &home.0)
            .env("AGENT", env!("CARGO_BIN_EXE_packmesh-agent"))
            .env("URL", &url)
            .args([
                "-qec",
                r#"exec "$AGENT" sync "$URL" pc --apply"#,
                "/dev/null",
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(b"yes\nno\nyes\nyes\n")
            .unwrap();
        child.wait_with_output().unwrap()
    };
    let result = apply();
    if fs::metadata("/proc/self").unwrap().uid() == 0 {
        assert!(!result.status.success());
        return;
    }
    assert!(result.status.success(), "{result:?}");
    assert_eq!(
        fs::read_to_string(home.0.join("log")).unwrap(),
        "paru -S --aur --needed -- one\nsudo pacman -S --needed -- git\n"
    );
    assert_eq!(fs::read_to_string(&target).unwrap(), "new");
    assert!(fs::read_dir(&config).unwrap().flatten().any(|e| {
        e.file_name()
            .to_string_lossy()
            .starts_with("editor.conf.bak-")
            && fs::read_to_string(e.path()).unwrap() == "old"
    }));
    fs::remove_file(&target).unwrap();
    let outside = home.0.join("other");
    fs::write(&outside, "safe").unwrap();
    std::os::unix::fs::symlink(&outside, &target).unwrap();
    assert!(!apply().status.success());
    assert_eq!(fs::read_to_string(outside).unwrap(), "safe");
}

#[tokio::test]
async fn reject_unsafe_origins_redirects_and_writable_config() {
    use axum::response::Redirect;
    let url = server(
        Router::new()
            .route("/v1/pair", post(|| async { Redirect::temporary("/other") }))
            .route(
                "/other",
                post(|| async { Json(json!({"token":"private-token"})) }),
            ),
    )
    .await;
    tokio::task::spawn_blocking(move || {
        let home = Home::new();
        let out = home.agent(&["pair", &url, "pc"]);
        assert!(String::from_utf8_lossy(&out.stderr).contains("307"));
        for origin in [
            "http://example.org",
            "https://user@example.org",
            "https://example.org/path",
        ] {
            let out = home.agent(&["pair", origin, "pc"]);
            assert!(String::from_utf8_lossy(&out.stderr).contains("expected HTTPS origin"));
        }
        fs::set_permissions(
            home.0.join(".config/packmesh"),
            fs::Permissions::from_mode(0o777),
        )
        .unwrap();
        let out = home.agent(&["pair", &url, "pc"]);
        assert!(String::from_utf8_lossy(&out.stderr).contains("unsafe permissions"));
    })
    .await
    .unwrap();
}
