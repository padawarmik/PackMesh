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
        let dir = std::env::temp_dir().join(format!("pm-{:016x}", getrandom::u64().unwrap()));
        fs::create_dir(&dir).unwrap();
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).unwrap();
        Self(dir)
    }

    fn agent(&self, args: &[&str]) -> Output {
        self.agent_with_system(args, None)
    }

    fn agent_with_system(&self, args: &[&str], setting: Option<&str>) -> Output {
        self.report(args, setting, None)
    }

    fn report(&self, args: &[&str], setting: Option<&str>, inventory: Option<&str>) -> Output {
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_packmesh-agent"));
        cmd.env_remove("PACKMESH_REPORT_INVENTORY");
        if let Some(value) = inventory {
            cmd.env("PACKMESH_REPORT_INVENTORY", value);
        }
        cmd.env_remove("PACKMESH_REPORT_SYSTEM");
        if let Some(value) = setting {
            cmd.env("PACKMESH_REPORT_SYSTEM", value);
        }
        let mut child = cmd
            .env("PACKMESH_TEST_PLATFORM", "arch")
            .env_remove("DATABASE_URL")
            .env("PACKMESH_INSTALL_SOCKET", self.0.join("sock"))
            .env(
                "PACKMESH_CHECK_PROGRAM",
                env!("CARGO_BIN_EXE_packmesh-agent"),
            )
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
async fn pair_refuses_to_enroll_while_config_is_locked() {
    let url = server(router()).await;
    tokio::task::spawn_blocking(move || {
        let home = Home::new();
        let path = home.0.join(".config/packmesh");
        fs::create_dir_all(&path).unwrap();
        let dir = fs::File::open(&path).unwrap();
        dir.try_lock().unwrap();
        let out = home.agent(&["pair", &url, "pc"]);
        assert!(!out.status.success());
        assert!(String::from_utf8_lossy(&out.stderr).contains("another sync is active"));
        assert!(fs::read_dir(path).unwrap().next().is_none());
    })
    .await
    .unwrap();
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
                format!("#!/bin/sh\ncase \"$*\" in -Q) printf 'git 1\\nok 1\\nprivate-package 1\\n'; exit 0;; -Qmq|-Qdq) exit 1;; *application,version) echo org.app.Here; exit 0;; esac\n[ \"$*\" = '{args}' ] || exit 1\necho {name} >> \"$HOME/calls\"\nprintf '%s\\n' {output}\n"),
            )
            .unwrap();
            fs::set_permissions(script, fs::Permissions::from_mode(0o700)).unwrap();
        }
        assert!(home.agent(&["pair", &url, "pc"]).status.success());
        let out = home.agent(&["sync", &url, "pc"]);
        assert!(out.status.success(), "{out:?}");
        assert_eq!(fs::read_to_string(home.0.join("calls")).unwrap(), "pacman\nflatpak\n");
        let mut report = recv.try_recv().unwrap();
        let items = report.as_object_mut().unwrap().remove("inventory").unwrap();
        assert_eq!(items.as_array().unwrap().len(), 4);
        assert_eq!(items[2]["name"], "private-package");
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
            json!({"revision":17,"update_status":"blocked","agent_version":env!("CARGO_PKG_VERSION"),"mode":"read_only","missing":["aur:need","flatpak:org.app.Missing","vim"]})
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

async fn empty_plan() -> (String, std::sync::mpsc::Receiver<Value>) {
    reporting_plan(json!({"revision": 1, "packages": [], "files": {}})).await
}

async fn reporting_plan(plan: Value) -> (String, std::sync::mpsc::Receiver<Value>) {
    use axum::{http::StatusCode, routing::get};
    let (send, recv) = std::sync::mpsc::channel();
    let app = router()
        .route(
            "/v1/devices/pc/plan",
            get(move || async move { Json(plan) }),
        )
        .route(
            "/v1/devices/pc/report",
            post(move |Json(body): Json<Value>| async move {
                send.send(body).unwrap();
                StatusCode::NO_CONTENT
            })
            .layer(axum::extract::DefaultBodyLimit::max(8 * 1024 * 1024)),
        );
    (server(app).await, recv)
}

#[tokio::test]
async fn apt_agent_rejects_legacy_or_wrong_family_before_installing() {
    for platform in ["arch", "ubuntu"] {
        let mut plan =
            json!({"protocol":1,"revision":1,"packages":["git"],"files":{},"mode":"auto"});
        if platform != "arch" {
            plan["platform"] = json!(platform);
        }
        let (url, recv) = reporting_plan(plan).await;
        tokio::task::spawn_blocking(move || {
            let home = Home::new();
            assert!(home.agent(&["pair", &url, "pc"]).status.success());
            let out = Command::new(env!("CARGO_BIN_EXE_packmesh-agent"))
                .env_clear()
                .env("PACKMESH_TEST_PLATFORM", "debian")
                .env("HOME", &home.0)
                .env("PATH", &home.0)
                .args(["sync", &url, "pc"])
                .output()
                .unwrap();
            assert!(
                !out.status.success()
                    && String::from_utf8_lossy(&out.stderr)
                        .contains("incompatible package platform")
            );
            assert!(recv.try_recv().is_err());
        })
        .await
        .unwrap();
    }
}

#[tokio::test]
async fn oversized_inventory_never_sends_an_incomplete_report() {
    let (url, recv) = empty_plan().await;
    tokio::task::spawn_blocking(move || {
        let home = Home::new();
        assert!(home.agent(&["pair", &url, "pc"]).status.success());
        let script = home.0.join("pacman");
        // Valid rows fit in 8 MiB as pacman output but not as JSON objects.
        fs::write(
            &script,
            r#"#!/bin/sh
[ "$1" = -Q ] || exit 0
i=0
while [ "$i" -lt 25000 ]; do
    printf 'pkg%0150d %0150d\n' "$i" 1
    i=$((i+1))
done
"#,
        )
        .unwrap();
        fs::set_permissions(script, fs::Permissions::from_mode(0o700)).unwrap();
        let out = home.agent(&["sync", &url, "pc"]);
        assert!(!out.status.success());
        assert!(String::from_utf8_lossy(&out.stderr).contains("too large"));
        assert!(recv.try_recv().is_err());
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn every_sync_includes_full_inventory() {
    let (url, recv) = empty_plan().await;
    tokio::task::spawn_blocking(move || {
        let home = Home::new();
        assert!(home.agent(&["pair", &url, "pc"]).status.success());
        let args = ["sync", &url, "pc"];
        let sync = |setting| {
            let out = home.report(&args, Some("0"), setting);
            assert!(out.status.success(), "{out:?}");
            assert!(!format!("{out:?}").contains("private"));
            recv.try_recv().unwrap()
        };
        let stub = |name, script| {
            let path = home.0.join(name);
            fs::write(&path, format!("#!/bin/sh\necho called >> \"$HOME/calls\"\n{script}\n")).unwrap();
            fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
        };
        stub("pacman", r#"case "$*" in
-Q) printf 'git 2:1-1\nprivate 3\n';;
-Qmq) echo private;;
-Qdq) echo git;;
*) exit 2;;
esac"#);
        let mut expected = json!({"revision":1,"update_status":"blocked","agent_version":env!("CARGO_PKG_VERSION"),"mode":"read_only","missing":[],"inventory":[
            {"name":"git","version":"2:1-1","source":"pacman","dependency":true},
            {"name":"private","version":"3","source":"foreign","dependency":false}
        ]});
        for setting in [None, Some("0"), Some("1")] {
            assert_eq!(sync(setting), expected);
        }
        stub("flatpak", r#"[ "$*" = 'list --user --app --columns=application,version' ] || exit 2
printf 'org.app.Here\t1.0 beta\norg.app.Unknown\t\n'"#);
        expected["inventory"].as_array_mut().unwrap().extend([
            json!({"name":"org.app.Here","version":"1.0 beta","source":"flatpak","dependency":false}),
            json!({"name":"org.app.Unknown","version":"","source":"flatpak","dependency":false}),
        ]);
        assert_eq!(sync(Some("1")), expected);
        stub("flatpak", "printf 'org.app.Here\\tprivate\\tgarbage\\n'");
        assert!(!home.agent(&args).status.success());
        assert!(recv.try_recv().is_err());
        fs::remove_file(home.0.join("flatpak")).unwrap();
        stub("pacman", "case $1 in -Q) echo 'private 1';; *) exit 1;; esac");
        assert_eq!(sync(Some("1"))["inventory"][0], json!({"name":"private","version":"1","source":"pacman","dependency":false}));
        stub("pacman", "echo 'private 1'; exit 2");
        assert!(!home.agent(&args).status.success());
        assert!(recv.try_recv().is_err());
    }).await.unwrap();
}

#[tokio::test]
async fn unavailable_inventory_never_sends_an_incomplete_report() {
    let (url, recv) = empty_plan().await;
    tokio::task::spawn_blocking(move || {
        let home = Home::new();
        assert!(home.agent(&["pair", &url, "pc"]).status.success());
        assert!(!home.agent(&["sync", &url, "pc"]).status.success());
        assert!(recv.try_recv().is_err());
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn apply_only_approved_items_and_back_up_mapped_files() {
    use axum::{http::StatusCode, routing::get};
    for mode in ["read_only", "manual", "legacy"] {
        let app = router()
            .route(
                "/v1/devices/pc/plan",
                get(move || async move {
                    Json(json!({
                        "revision": 9, "protocol":if mode=="legacy" {0} else {1}, "mode":if mode=="legacy" {"manual"} else {mode},
                        "packages": ["git","aur:one","flatpak:org.app.Two"],
                        "files": {"editor":"new","ignored":"secret"}, "local_files":["prefs"]
                    }))
                }),
            )
            .route(
                "/v1/devices/pc/report",
                post(|| async { StatusCode::NO_CONTENT }),
            );
        let url = server(app).await;
        tokio::task::spawn_blocking(move || exercise_apply(url, mode))
            .await
            .unwrap();
    }
}
fn exercise_apply(url: String, mode: &str) {
    use std::os::unix::fs::MetadataExt;
    let home = Home::new();
    assert!(home.agent(&["pair", &url, "pc"]).status.success());
    let config = home.0.join(".config");
    let target = config.join("editor.conf");
    let prefs = config.join("prefs.conf");
    fs::write(&prefs, "original").unwrap();
    fs::create_dir(config.join("packmesh/dotfiles")).unwrap();
    let source = config.join("packmesh/dotfiles/prefs");
    fs::write(&source, "local-only-content").unwrap();
    fs::set_permissions(&source, fs::Permissions::from_mode(0o600)).unwrap();
    fs::write(
        config.join("packmesh/dotfiles.json"),
        r#"{"prefs":"prefs.conf"}"#,
    )
    .unwrap();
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
case $1 in -Qq|-Q|-Qmq|-Qdq|list) exit 0;; esac
echo "${0##*/} $*" >> "$HOME/log"
"#;
        fs::write(&path, stub).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
    }
    let apply = || {
        let mut child = Command::new("/usr/bin/script")
            .env("SHELL", "/bin/sh")
            .env_remove("PACKMESH_REPORT_INVENTORY")
            .env("PACKMESH_TEST_PLATFORM", "arch")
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
            .write_all(b"yes\nno\nyes\nyes\nyes\n")
            .unwrap();
        child.wait_with_output().unwrap()
    };
    let result = apply();
    assert!(!String::from_utf8_lossy(&result.stdout).contains("local-only-content"));
    if fs::metadata("/proc/self").unwrap().uid() == 0 {
        assert!(!result.status.success());
        return;
    }
    if mode != "manual" {
        assert!(!result.status.success());
        assert!(!home.0.join("log").exists());
        assert_eq!(fs::read_to_string(target).unwrap(), "old");
        assert_eq!(fs::read_to_string(prefs).unwrap(), "original");
        return;
    }
    assert!(result.status.success(), "{result:?}");
    assert_eq!(
        fs::read_to_string(home.0.join("log")).unwrap(),
        "paru -S --aur --needed -- one\nsudo pacman -S --needed -- git\n"
    );
    assert_eq!(fs::read_to_string(&target).unwrap(), "new");
    assert_eq!(fs::read_to_string(&prefs).unwrap(), "local-only-content");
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
async fn legacy_fixture_is_validated_and_never_reported() {
    let url = server(Router::new().route(
        "/v1/devices/pc/packages",
        axum::routing::get(|| async { Json(json!(["git", "aur:other"])) }),
    ))
    .await;
    tokio::task::spawn_blocking(move || {
        let home = Home::new();
        let fixture = home.0.join("installed");
        let preview = |content| {
            fs::write(&fixture, content).unwrap();
            home.report(
                &[
                    url.strip_prefix("http://").unwrap(),
                    "pc",
                    fixture.to_str().unwrap(),
                ],
                None,
                Some("1"),
            )
        };
        let out = preview("git\nother\n");
        assert!(out.status.success());
        assert_eq!(out.stdout, b"[]\n");
        let bad = preview("git\nprivate/invalid\n");
        assert!(!bad.status.success());
        assert!(bad.stdout.is_empty());
        assert!(!String::from_utf8_lossy(&bad.stderr).contains("private"));
    })
    .await
    .unwrap();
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

#[tokio::test]
async fn first_poll_waits_for_provision_to_release_config() {
    use std::{sync::mpsc, time::Duration};
    let (send, claims) = mpsc::channel();
    let url = server(router().route(
        "/v1/devices/pc/claim",
        post(move || async move {
            send.send(()).unwrap();
            Json(Value::Null)
        }),
    ))
    .await;
    tokio::task::spawn_blocking(move || {
        let home = Home::new();
        assert!(home.agent(&["pair", &url, "pc"]).status.success());
        let dir = fs::File::open(home.0.join(".config/packmesh")).unwrap();
        dir.try_lock().unwrap();
        let poll = std::thread::spawn(move || home.agent(&["poll", &url, "pc"]));
        assert_eq!(
            claims.recv_timeout(Duration::from_millis(500)),
            Err(mpsc::RecvTimeoutError::Timeout)
        );
        drop(dir);
        let out = poll.join().unwrap();
        assert!(out.status.success(), "{out:?}");
        claims.try_recv().unwrap();
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn poll_identifies_running_version_even_when_idle() {
    let (send, recv) = std::sync::mpsc::channel();
    let app = router().route(
        "/v1/devices/pc/claim",
        post(move |Json(body): Json<Value>| async move {
            send.send(body).unwrap();
            Json(Value::Null)
        }),
    );
    let url = server(app).await;
    tokio::task::spawn_blocking(move || {
        let home = Home::new();
        assert!(home.agent(&["pair", &url, "pc"]).status.success());
        assert!(home.agent(&["poll", &url, "pc"]).status.success());
        let claim = recv.try_recv().unwrap();
        assert_eq!(claim["scheduled"], true);
        assert_eq!(claim["agent_version"], env!("CARGO_PKG_VERSION"));
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn scheduled_modes_only_auto_request_native_packages() {
    use axum::{http::StatusCode, routing::get};
    use std::{io::Read, os::unix::net::UnixListener};
    for mode in ["read_only", "manual", "auto", "invalid", "future", "legacy"] {
        let (send, recv) = std::sync::mpsc::channel();
        let app = router()
            .route("/v1/devices/pc/claim", post(|| async { Json(42) }))
            .route(
                "/v1/devices/pc/plan",
                get(move || async move {
                    Json(json!({"revision": 2, "protocol":match mode {"future"=>json!(2),"legacy"=>Value::Null,_=>json!(1)}, "mode":if matches!(mode,"future"|"legacy") {"auto"} else {mode},
                    "packages":["git","aur:one","flatpak:org.app.Two"], "files":{"editor":"new"}}))
                }),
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
            for (name, script) in [
                (
                    "pacman",
                    r#"case $1 in
                -Qq) if test -f "$HOME/log"; then echo git; fi;;
                -Q) if test -f "$HOME/log"; then echo 'git 1'; fi;;
                -Qmq|-Qdq) exit 1;; *) exit 2;; esac"#,
                ),
                ("flatpak", "test \"$1\" = list"),
                ("sudo", "echo called > \"$HOME/sudo-called\"; exit 1"),
            ] {
                let path = home.0.join(name);
                fs::write(&path, format!("#!/bin/sh\n{script}\n")).unwrap();
                fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
            }
            let log = home.0.join("log");
            let socket = UnixListener::bind(home.0.join("sock")).unwrap();
            let marker = log.clone();
            let listener = (mode == "auto").then(|| {
                std::thread::spawn(move || {
                    let (mut client, _) = socket.accept().unwrap();
                    let mut request = String::new();
                    client.read_to_string(&mut request).unwrap();
                    assert_eq!(request, r#"["git"]"#);
                    fs::write(marker, "installed").unwrap();
                    client.write_all(b"OK\n").unwrap();
                    let (mut client, _) = socket.accept().unwrap();
                    client.read_to_string(&mut request).unwrap();
                    client.write_all(b"OK\n").unwrap();
                })
            });
            assert!(home.agent(&["pair", &url, "pc"]).status.success());
            let out = home.agent(&["poll", &url, "pc"]);
            if mode == "invalid" {
                assert!(!out.status.success() && !log.exists() && recv.try_recv().is_err());
                return;
            }
            assert!(out.status.success(), "{out:?}");
            let report = recv.try_recv().unwrap();
            if matches!(mode, "future" | "legacy") {
                assert_eq!(report["update_status"], "blocked");
                assert_eq!(report["mode"], "read_only");
                assert!(!log.exists());
                return;
            }
            assert_eq!(report["mode"], mode);
            assert_eq!(report["operation_id"], 42);
            assert_eq!(report["apply_failed"], false);
            if mode == "auto" {
                assert_eq!(report["missing"], json!(["aur:one", "flatpak:org.app.Two"]));
                assert!(report.get("problems").is_none());
                fs::remove_file(&log).unwrap();
                // The service succeeds even if no repository has the package.
                assert!(home.agent(&["poll", &url, "pc"]).status.success());
                listener.unwrap().join().unwrap();
                let skipped = recv.try_recv().unwrap();
                let problems = skipped["problems"].as_array().unwrap();
                assert_eq!(problems.len(), 1);
                assert!(
                    problems[0]
                        .as_str()
                        .unwrap()
                        .starts_with("git was not installed")
                );
                assert!(!home.agent(&["poll", &url, "pc"]).status.success());
                let failed = recv.try_recv().unwrap();
                assert!(failed.get("mode").is_none());
                assert_eq!(failed["apply_failed"], true);
                assert!(
                    failed["problems"][0]
                        .as_str()
                        .unwrap()
                        .contains("installer unavailable")
                );
                assert!(
                    failed["missing"]
                        .as_array()
                        .unwrap()
                        .contains(&json!("git"))
                );
            } else {
                assert!(!log.exists());
            }
            assert!(!home.0.join("sudo-called").exists());
        })
        .await
        .unwrap();
    }
}

#[tokio::test]
async fn automatic_flatpaks_require_verified_exact_stable_refs_and_an_eligible_plan() {
    use axum::{http::StatusCode, routing::get};
    for scenario in [
        "desktop",
        "server",
        "wrong_remote",
        "bootstrap",
        "unrestricted",
        "manual",
        "read_only",
        "absent",
    ] {
        let (send, recv) = std::sync::mpsc::channel();
        let app = router()
            .route(
                "/v1/devices/pc/plan",
                get(move || async move {
                    let mode = match scenario {
                        "manual" | "read_only" => scenario,
                        _ => "auto",
                    };
                    let mut packages = vec!["flatpak:org.app.Safe", "flatpak:org.app.Other"];
                    if scenario == "server" {
                        packages.push("flatpak");
                    }
                    Json(
                        json!({"revision": 1, "protocol":1, "mode":mode, "flatpak_auto":scenario!="server",
                        "packages":packages, "files":{}}),
                    )
                }),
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
            exercise_flatpak_scenario(scenario, url, recv);
        })
        .await
        .unwrap();
    }
}

fn exercise_flatpak_scenario(scenario: &str, url: String, recv: std::sync::mpsc::Receiver<Value>) {
    let home = Home::new();
    let stub = |name, body: &str| {
        let path = home.0.join(name);
        fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
    };
    stub("pacman", "case $1 in -Q|-Qq) exit 0;; *) exit 1;; esac");
    let mut bootstrap = None;
    if scenario != "absent" {
        let body = r#"case $1 in
list) if test -f "$HOME/install"; then echo org.app.Safe; fi;;
remote-add) echo called > "$HOME/add";;
remotes) printf 'packmesh-verified\thttps://dl.flathub.org/repo/\tverified\n';;
remote-ls) printf 'app/org.app.Safe/x86_64/stable\napp/org.app.Other/x86_64/beta\napp/org.app.OtherPlus/x86_64/stable\n';;
install) echo "$*" >> "$HOME/install";;
*) exit 42;; esac"#;
        let script = match scenario {
            "wrong_remote" => body.replace("dl.flathub.org", "example.org"),
            "unrestricted" => body.replace(r"\tverified", r"\t-"),
            _ => body.to_owned(),
        };
        if scenario == "bootstrap" {
            use std::{io::Read, os::unix::net::UnixListener};
            stub("pending", &script);
            let listener = UnixListener::bind(home.0.join("sock")).unwrap();
            let dir = home.0.clone();
            bootstrap = Some(std::thread::spawn(move || {
                let (mut client, _) = listener.accept().unwrap();
                let mut req = String::new();
                client.read_to_string(&mut req).unwrap();
                assert_eq!(req, r#"["flatpak"]"#);
                fs::rename(dir.join("pending"), dir.join("flatpak")).unwrap();
                client.write_all(b"OK\n").unwrap();
            }));
        } else {
            stub("flatpak", &script);
        }
    }
    assert!(home.agent(&["pair", &url, "pc"]).status.success());
    let out = home.agent(&["sync", &url, "pc"]);
    let report = recv
        .try_recv()
        .expect("sync must report even when Flatpak is unavailable");
    let log = home.0.join("install");
    if matches!(scenario, "desktop" | "bootstrap") {
        if let Some(worker) = bootstrap {
            worker.join().unwrap();
        }
        assert!(out.status.success(), "{out:?}");
        assert_eq!(
            fs::read_to_string(log).unwrap(),
            "install --user --app --noninteractive --assumeyes packmesh-verified app/org.app.Safe/x86_64/stable\n"
        );
        assert_eq!(report["missing"], json!(["flatpak:org.app.Other"]));
        assert_eq!(report["flatpak_status"], "not_verified");
    } else {
        assert!(!log.exists());
        if scenario == "server" {
            assert!(out.status.success(), "{out:?}");
            assert_eq!(report["flatpak_status"], "blocked");
        }
        if matches!(scenario, "server" | "manual" | "read_only") {
            assert!(!home.0.join("add").exists());
        }
        if matches!(scenario, "wrong_remote" | "unrestricted" | "absent") {
            assert!(!out.status.success());
            assert_eq!(report["flatpak_status"], "failed");
            assert_eq!(report["problems"].as_array().unwrap().len(), 1);
        }
    }
}
#[tokio::test]
async fn read_only_self_update_reports_running_version_until_next_sync() {
    use std::{
        io::{BufRead, BufReader, Read},
        os::unix::net::UnixListener,
    };
    let (url, recv) = reporting_plan(json!({"revision":1,"packages":[],"files":{},"protocol":1,
        "mode":"read_only","auto_update":true,"server_version":"99.10.0"}))
    .await;
    tokio::task::spawn_blocking(move || {
        let home = Home::new();
        let path = home.0.join("pacman");
        fs::write(&path, "#!/bin/sh\nexit 0\n").unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
        assert!(home.agent(&["pair", &url, "pc"]).status.success());
        let socket = UnixListener::bind(home.0.join("sock")).unwrap();
        let listener = std::thread::spawn(move || {
            let line = |stream: &std::os::unix::net::UnixStream| {
                let mut line = String::new();
                BufReader::new(stream).read_line(&mut line).unwrap();
                line
            };
            let update = "{\"update_agent\":\"99.10.0\",\"check\":true}\n";
            let (mut client, _) = socket.accept().unwrap();
            assert_eq!(line(&client), update);
            client.write_all(b"OK\n").unwrap();
            // The installed agent fetches the plan, reads the packages and asks the new service.
            let (mut check, _) = socket.accept().unwrap();
            let mut request = String::new();
            check.read_to_string(&mut request).unwrap();
            assert_eq!(request, r#"{"check":true}"#);
            check.write_all(b"OK\n").unwrap();
            assert_eq!(line(&client), "KEEP\n");
            client.write_all(b"OK\n").unwrap();
            let (mut client, _) = socket.accept().unwrap();
            assert_eq!(line(&client), update);
            client
                .write_all(b"ERROR\nbad signature\ngpg output")
                .unwrap();
        });
        for status in ["updated", "failed"] {
            let out = home.agent(&["sync", &url, "pc"]);
            assert!(out.status.success(), "{out:?}");
            let report = recv.try_recv().unwrap();
            assert_eq!(report["mode"], "read_only");
            assert_eq!(report["update_status"], status);
            let problem = "Agent update to 99.10.0 failed: bad signature\ngpg output";
            assert_eq!(
                report["problems"],
                if status == "failed" {
                    json!([problem])
                } else {
                    json!(null)
                }
            );
            assert_eq!(report["agent_version"], env!("CARGO_PKG_VERSION"));
        }
        listener.join().unwrap();
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn provision_only_replaces_rejected_credentials_and_requires_report_ack() {
    use axum::{
        http::{HeaderMap, StatusCode},
        routing::get,
    };
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    };
    for status in [
        StatusCode::SERVICE_UNAVAILABLE,
        StatusCode::NOT_FOUND,
        StatusCode::OK,
        StatusCode::UNAUTHORIZED,
        StatusCode::FORBIDDEN,
    ] {
        let pairs = Arc::new(AtomicUsize::new(0));
        let count = pairs.clone();
        let (send, reports) = std::sync::mpsc::channel();
        let app = Router::new()
            .route(
                "/v1/pair",
                post(move || async move {
                    let n = count.fetch_add(1, Ordering::SeqCst);
                    Json(json!({"token":format!("private-token-{n}")}))
                }),
            )
            .route(
                "/v1/devices/pc/packages",
                get(move |headers: HeaderMap| async move {
                    assert_eq!(headers["authorization"], "Bearer private-token-0");
                    (status, "not JSON")
                }),
            )
            .route(
                "/v1/devices/pc/plan",
                get(|| async {
                    Json(json!({"revision": 1,"protocol":1,"packages":[],"files":{}}))
                }),
            )
            .route(
                "/v1/devices/pc/report",
                post(move |headers: HeaderMap| async move {
                    send.send(headers["authorization"].clone()).unwrap();
                    StatusCode::CONFLICT
                }),
            );
        let url = server(app).await;
        tokio::task::spawn_blocking(move || {
            let home = Home::new();
            for (name, script) in [
                ("pacman", "exit 0"),
                ("systemctl", "echo called > $HOME/calls"),
            ] {
                let path = home.0.join(name);
                fs::write(&path, format!("#!/bin/sh\n{script}\n")).unwrap();
                fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
            }
            assert!(home.agent(&["pair", &url, "pc"]).status.success());
            let out = home.agent(&["provision", &url, "pc"]);
            assert!(!out.status.success());
            if matches!(status, StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN) {
                assert_eq!(pairs.load(Ordering::SeqCst), 2);
                assert_eq!(reports.try_recv().unwrap(), "Bearer private-token-1");
                assert!(String::from_utf8_lossy(&out.stderr).contains("report failed"));
            } else {
                assert_eq!(pairs.load(Ordering::SeqCst), 1);
                assert!(reports.try_recv().is_err());
            }
            assert!(!home.0.join(".config/packmesh/agent.env").exists());
            assert!(!home.0.join("calls").exists());
        })
        .await
        .unwrap();
    }
}

#[tokio::test]
async fn provision_rejects_conflicting_or_unsafe_settings_before_pairing() {
    let (send, recv) = std::sync::mpsc::channel();
    let url = server(Router::new().fallback(move || async move {
        send.send(()).unwrap();
        axum::http::StatusCode::BAD_REQUEST
    }))
    .await;
    tokio::task::spawn_blocking(move || {
        let home = Home::new();
        let dir = home.0.join(".config/packmesh");
        fs::create_dir_all(&dir).unwrap();
        let env = dir.join("agent.env");
        for (base, device) in [(&url[..], "other"), ("https://example.org", "pc")] {
            let saved = format!("PACKMESH_URL={base}\nPACKMESH_DEVICE={device}\n");
            fs::write(&env, &saved).unwrap();
            assert!(!home.agent(&["provision", &url, "pc"]).status.success());
            assert_eq!(fs::read_to_string(&env).unwrap(), saved);
            assert!(recv.try_recv().is_err());
        }
        fs::remove_file(&env).unwrap();
        std::os::unix::fs::symlink(home.0.join("missing"), &env).unwrap();
        assert!(!home.agent(&["provision", &url, "pc"]).status.success());
        assert!(recv.try_recv().is_err());
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn provision_pairs_and_previews_even_auto_without_installing() {
    use axum::{
        http::{HeaderMap, StatusCode},
        routing::get,
    };
    let (send, recv) = std::sync::mpsc::channel();
    let (pairs, paired) = std::sync::mpsc::channel();
    let (checks, checked) = std::sync::mpsc::channel();
    let app = Router::new()
        .route("/v1/pair", post(move || async move {
            pairs.send(()).unwrap();
            Json(json!({"token":"private-token"}))
        }))
        .route("/v1/devices/pc/packages", get(move |headers: HeaderMap| async move {
            assert_eq!(headers["authorization"], "Bearer private-token");
            checks.send(()).unwrap();
            Json(json!(["git"]))
        }))
        .route(
            "/v1/devices/pc/plan",
            get(|| async {
                Json(json!({"revision": 7, "protocol":1, "rollouts":true, "auto_update":true, "server_version":"0.9.0", "mode":"auto", "packages":["git"], "files":{}}))
            }),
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
        let path = home.0.join("pacman");
        fs::write(
            &path,
            "#!/bin/sh\ncase $1 in -Qq|-Q|-Qmq|-Qdq) exit 0;; *) exit 2;; esac\n",
        )
        .unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
        let ctl = home.0.join("systemctl");
        fs::write(&ctl, r#"#!/bin/sh
echo "$*" >> "$HOME/calls"
case "$2" in
    enable) exit 0;;
    is-enabled) echo enabled;;
    is-active) echo active;;
    *) exit 1;;
esac
"#).unwrap();
        fs::set_permissions(ctl, fs::Permissions::from_mode(0o700)).unwrap();
        let settings = home.0.join(".config/packmesh/agent.env");
        let custom = format!("# preserved\nPACKMESH_URL={url}\nPACKMESH_DEVICE=pc\nOTHER=keep\nPACKMESH_REPORT_SYSTEM=0\n");
        for retry in [false, true] {
            if retry {
                fs::write(&settings, &custom).unwrap();
            }
            let out = home.agent(&["provision", &url, "pc"]);
            assert!(out.status.success(), "{out:?}");
            assert!(!String::from_utf8_lossy(&out.stderr).contains("--apply"));
            assert!(String::from_utf8_lossy(&out.stderr).contains("Revision 7: missing [\"git\"]"));
            let report = recv.try_recv().unwrap();
            assert_eq!(fs::metadata(&settings).unwrap().permissions().mode() & 0o777, 0o600);
            let saved = fs::read_to_string(&settings).unwrap();
            if retry {
                assert_eq!(saved, custom);
                assert!(paired.try_recv().is_err());
                checked.try_recv().unwrap();
            } else {
                paired.try_recv().unwrap();
            }
            assert!(saved.contains(&format!("PACKMESH_URL={url}\nPACKMESH_DEVICE=pc\n")));
            assert!(!saved.contains("private-token") && !saved.contains("secret-code"));
            assert_eq!(fs::read_to_string(home.0.join("calls")).unwrap(),
                "--user enable --now packmesh-agent.timer\n--user is-enabled packmesh-agent.timer\n--user is-active packmesh-agent.timer\n");
            fs::remove_file(home.0.join("calls")).unwrap();
            assert_eq!(report["missing"], json!(["git"]));
            assert!(report.get("update_status").is_none());
            assert!(report.get("mode").is_none());
            if !retry {
                assert_eq!(
                    report["system"]["hostname"],
                    fs::read_to_string("/proc/sys/kernel/hostname")
                        .unwrap()
                        .trim()
                );
            } else {
                assert!(report.get("system").is_none());
            }
        }
        fs::write(&settings, custom.replace("REPORT_SYSTEM=0", "REPORT_HEALTH=0")).unwrap();
        let timeout = home.0.join("timeout");
        fs::write(&timeout, "#!/bin/sh\necho called > $HOME/health\n").unwrap();
        fs::set_permissions(timeout, fs::Permissions::from_mode(0o700)).unwrap();
        let out = Command::new(env!("CARGO_BIN_EXE_packmesh-agent"))
            .env_clear().env("HOME", &home.0).env("PATH", &home.0)
            .env("PACKMESH_TEST_PLATFORM", "arch").env("PACKMESH_REPORT_HEALTH", "1")
            .args(["provision", &url, "pc"]).output().unwrap();
        assert!(out.status.success(), "{out:?}");
        assert!(recv.try_recv().unwrap()["system"].is_object());
        assert!(!home.0.join("health").exists());

        let ctl = home.0.join("systemctl");
        let saved = fs::read(&settings).unwrap();
        for script in ["exit 1", "echo disabled", "case $2 in is-enabled) echo enabled;; *) echo inactive;; esac"] {
            fs::write(&ctl, format!("#!/bin/sh\n{script}\n")).unwrap();
            let out = home.agent(&["provision", &url, "pc"]);
            assert!(!out.status.success());
            let stderr = String::from_utf8_lossy(&out.stderr);
            assert!(stderr.contains("Server accepted") && stderr.contains("packmesh-agent.timer"));
            assert!(!stderr.contains("enabled and active"));
            assert_eq!(fs::read(&settings).unwrap(), saved);
            assert!(paired.try_recv().is_err());
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn security_checks_follow_the_plan_unless_the_device_decides() {
    // (dashboard setting, local choice, checks run, reported status)
    let cases = [
        (None, None, false, "disabled"),
        (Some(false), None, false, "disabled"),
        (Some(true), None, true, ""),
        (Some(true), Some("0"), false, "disabled_locally"),
        (Some(false), Some("0"), false, "disabled"),
        (Some(false), Some("1"), true, ""),
        // A server without the setting must never receive the new status.
        (None, Some("0"), false, "disabled"),
    ];
    for (panel, local, runs, status) in cases {
        let mut plan =
            json!({"protocol":1,"revision":1,"packages":[],"files":{},"security_reports":true});
        if let Some(on) = panel {
            plan["security_checks"] = json!(on);
        }
        let (url, recv) = reporting_plan(plan).await;
        tokio::task::spawn_blocking(move || {
            let home = Home::new();
            assert!(home.agent(&["pair", &url, "pc"]).status.success());
            for (name, script) in [
                ("pacman", "[ \"$1\" = -Q ] && echo 'git 1-1'; exit 0"),
                ("timeout", "shift 3; exec \"$HOME/$@\""),
                ("checkupdates", "exit 2"),
                ("arch-audit", "echo '[]'"),
            ] {
                let path = home.0.join(name);
                fs::write(&path, format!("#!/bin/sh\n{script}\n")).unwrap();
                fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
            }
            let mut cmd = Command::new(env!("CARGO_BIN_EXE_packmesh-agent"));
            cmd.env_clear()
                .env("PACKMESH_TEST_PLATFORM", "arch")
                .env("HOME", &home.0)
                .env("PATH", &home.0)
                .env("TMPDIR", &home.0);
            if let Some(value) = local {
                cmd.env("PACKMESH_REPORT_HEALTH", value);
            }
            let out = cmd.args(["sync", &url, "pc"]).output().unwrap();
            assert!(out.status.success(), "{out:?}");
            let system = recv.try_recv().unwrap()["system"].take();
            let case = format!("{panel:?} {local:?}: {system}");
            if runs {
                assert_eq!(system["vulnerable_packages"], 0, "{case}");
                assert!(system.get("security").is_none(), "{case}");
            } else {
                assert!(system.get("vulnerable_packages").is_none(), "{case}");
                assert_eq!(system["security"]["status"], status, "{case}");
            }
        })
        .await
        .unwrap();
    }
}

#[tokio::test]
async fn auto_syncs_configs_but_never_overwrites_local_changes() {
    use axum::{http::StatusCode, routing::get};
    use std::sync::{Arc, Mutex};
    let plan = Arc::new(Mutex::new(Value::Null));
    let served = plan.clone();
    let refuse = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let refused = refuse.clone();
    let (send, recv) = std::sync::mpsc::channel();
    let (push, pushed) = std::sync::mpsc::channel();
    let app = router()
        .route(
            "/v1/devices/pc/plan",
            get(move || async move { Json(served.lock().unwrap().clone()) }),
        )
        .route(
            "/v1/devices/pc/report",
            post(move |Json(body): Json<Value>| async move {
                if refused.load(std::sync::atomic::Ordering::SeqCst) {
                    return StatusCode::CONFLICT;
                }
                send.send(body).unwrap();
                StatusCode::NO_CONTENT
            }),
        )
        .route(
            "/v1/devices/pc/configs/kitty",
            post(move |Json(body): Json<Value>| async move {
                push.send(body).unwrap();
                StatusCode::NO_CONTENT
            }),
        );
    let url = server(app).await;
    tokio::task::spawn_blocking(move || {
        let home = Home::new();
        assert!(home.agent(&["pair", &url, "pc"]).status.success());
        let stub = home.0.join("pacman");
        fs::write(&stub, "#!/bin/sh\n[ \"$1\" = -Q ] || exit 1\necho 'git 1'\n").unwrap();
        fs::set_permissions(stub, fs::Permissions::from_mode(0o700)).unwrap();
        let config = home.0.join(".config");
        let kitty = config.join("kitty/kitty.conf");
        let theme = config.join("kitty/themes/dark.conf");
        let request = |mode: &str, configs: Value, requests: Value| {
            *plan.lock().unwrap() = json!({"protocol":1,"revision":1,"packages":[],"files":{},"mode":mode,"configs":configs,"config_requests":requests});
            let out = home.agent(&["sync", &url, "pc"]);
            assert!(out.status.success(), "{out:?}");
            recv.try_recv().unwrap()
        };
        let sync = |mode: &str, configs: Value| request(mode, configs, json!({}));
        let configs =
            |main: &str, theme: &str| json!({"kitty":{"kitty.conf":main,"themes/dark.conf":theme}});
        let text = |path: &std::path::Path| fs::read_to_string(path).unwrap();

        for mode in ["read_only", "manual"] {
            assert_eq!(sync(mode, configs("one", "t1"))["configs"]["kitty"], "pending");
            assert!(!config.join("kitty").exists());
        }
        assert_eq!(sync("auto", configs("one", "t1"))["configs"]["kitty"], "ok");
        assert_eq!((text(&kitty), text(&theme)), ("one".into(), "t1".into()));
        assert_eq!(sync("auto", configs("two", "t1"))["configs"]["kitty"], "ok");
        assert_eq!(text(&kitty), "two");

        let replace = json!({"kitty":"replace"});
        fs::set_permissions(&theme, fs::Permissions::from_mode(0o755)).unwrap();

        // One changed file keeps the whole application as it is.
        fs::write(&kitty, "mine").unwrap();
        let report = sync("auto", configs("three", "t3"));
        assert_eq!(report["configs"]["kitty"], "conflict");
        assert!(report["problems"][0].as_str().unwrap().contains("kitty.conf"));
        assert_eq!((text(&kitty), text(&theme)), ("mine".into(), "t1".into()));

        // Agreeing covers only the contents of the reported conflict, even if the report
        // about newer ones is lost and the request repeated.
        fs::write(&kitty, "newer").unwrap();
        refuse.store(true, std::sync::atomic::Ordering::SeqCst);
        plan.lock().unwrap()["config_requests"] = replace.clone();
        assert!(!home.agent(&["sync", &url, "pc"]).status.success());
        refuse.store(false, std::sync::atomic::Ordering::SeqCst);
        let report = request("auto", configs("three", "t3"), replace.clone());
        assert_eq!(report["configs"]["kitty"], "conflict");
        assert_eq!(text(&kitty), "newer");
        // Only Auto gives an administrator access to files.
        let report = request("manual", configs("three", "t3"), json!({"kitty":"fetch"}));
        assert!(report["config_requests"].is_null() && pushed.try_recv().is_err());
        // Another mode forgets the conflict, so it has to be reported again.
        sync("auto", configs("three", "t3"));
        let report = request("auto", configs("three", "t3"), replace);
        assert_eq!(report["configs"]["kitty"], "ok");
        assert_eq!(report["config_requests"], json!({"kitty":""}));
        assert_eq!((text(&kitty), text(&theme)), ("three".into(), "t3".into()));
        let backups: Vec<_> = fs::read_dir(config.join("packmesh/backups"))
            .unwrap()
            .map(|e| text(&e.unwrap().path()))
            .collect();
        assert!(backups.contains(&"newer".to_string()), "{backups:?}");
        let mode = |path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
        assert_eq!((mode(&kitty), mode(&theme)), (0o600, 0o755));
        fs::write(&kitty, "mine again").unwrap();
        assert_eq!(sync("auto", configs("four", "t3"))["configs"]["kitty"], "conflict");

        // A damaged state file must not stop the report.
        let state = config.join("packmesh/configs.json");
        let saved = fs::read(&state).unwrap();
        fs::write(&state, "{").unwrap();
        assert_eq!(
            sync("auto", configs("four", "t3"))["configs"]["kitty"],
            "failed"
        );
        fs::write(&state, saved).unwrap();

        // Nothing outside the directory of the application can be written.
        let outside = home.0.join("outside");
        fs::create_dir(&outside).unwrap();
        std::os::unix::fs::symlink(&outside, config.join("linked")).unwrap();
        let report = sync(
            "auto",
            json!({"nvim":{"../escape":"x"},"packmesh":{"agent.env":"x"},"linked":{"a":"x"},"good":{"a":"x"}}),
        );
        assert_eq!(
            report["configs"],
            json!({"nvim":"failed","packmesh":"failed","linked":"failed","good":"ok"})
        );
        assert!(!config.join("escape").exists() && !config.join("packmesh/agent.env").exists());
        assert!(fs::read_dir(&outside).unwrap().next().is_none());

        fs::write(config.join("kitty/local.conf"), "font_size 9").unwrap();
        fs::write(config.join("kitty/kitty.conf.bak"), "old").unwrap();
        fs::write(config.join("kitty/icon.png"), [0xff, 0xfe]).unwrap();
        let report = request(
            "auto",
            json!({}),
            json!({"kitty":"fetch","absent":"fetch","packmesh":"fetch"}),
        );
        let sent = pushed.try_recv().unwrap();
        assert_eq!(
            sent["files"],
            json!({"kitty.conf":"mine again","themes/dark.conf":"t3"})
        );
        let skipped = sent["skipped"].to_string();
        assert!(["icon.png", "local.conf", "kitty.conf.bak"].iter().all(|f| skipped.contains(f)));
        assert_eq!(report["config_requests"]["kitty"], "");
        for app in ["absent", "packmesh"] {
            assert_ne!(report["config_requests"][app], "", "{app}");
        }
    })
    .await
    .unwrap();
}
