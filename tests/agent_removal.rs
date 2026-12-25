use axum::{
    Json, Router,
    http::StatusCode,
    routing::{get, post},
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    os::unix::fs::PermissionsExt,
    process::Command,
};

#[tokio::test]
async fn removal_owns_the_poll_and_reports_the_new_inventory() {
    for case in [
        "flatpak",
        "revision-mismatch",
        "native",
        "unchanged",
        "manual",
        "read_only",
        "future",
        "legacy",
        "no-id",
    ] {
        poll(case).await;
    }
}

async fn poll(case: &'static str) {
    let (claims, claim_rx) = std::sync::mpsc::channel();
    let (reports, report_rx) = std::sync::mpsc::channel();
    let (failures, failure_rx) = std::sync::mpsc::channel();
    let native = matches!(case, "native" | "unchanged");
    let target = if native {
        json!({"source":"foreign","name":"tool","version":"1"})
    } else {
        json!({"source":"flatpak","name":"org.app.Example","version":"1"})
    };
    let claim_revision = if case == "revision-mismatch" { 1 } else { 2 };
    let reply = json!({"operation_id":(case!="no-id").then_some(42),"revision":claim_revision,"server_version":"","update_generation":0,"removal":target});
    let protocol = match case {
        "future" => Some(2),
        "legacy" => None,
        _ => Some(1),
    };
    let mode = match case {
        "manual" | "read_only" => case,
        _ => "auto",
    };
    let plan = json!({"revision":2,"protocol":protocol,"mode":mode,"rollouts":true,"auto_update":true,"server_version":"999.0.0","packages":["git"],"files":{}});
    let app = Router::new()
        .route(
            "/v1/devices/pc/claim",
            post(move |Json(body): Json<Value>| async move {
                claims.send(body).unwrap();
                Json(reply)
            }),
        )
        .route(
            "/v1/devices/pc/plan",
            get(move || async move { Json(plan) }),
        )
        .route(
            "/v1/devices/pc/failure",
            post(move |Json(body): Json<Value>| async move {
                failures.send(body).unwrap();
                StatusCode::NO_CONTENT
            }),
        )
        .route(
            "/v1/devices/pc/report",
            post(move |Json(body): Json<Value>| async move {
                reports.send(body).unwrap();
                StatusCode::NO_CONTENT
            }),
        );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let home = tempfile::tempdir().unwrap();
    let root = home.path();
    for (name, script) in [
        (
            "pacman",
            r#"case $1 in
-Q) echo 'base 1'; if test -f "$HOME/tool"; then echo 'tool 1'; fi;;
-Qq) echo base;;
-Qmq) if test -f "$HOME/tool"; then echo tool; else exit 1; fi;;
-Qdq) exit 1;; *) exit 2;; esac"#,
        ),
        (
            "flatpak",
            r#"case "$*" in
'list --user --app --columns=application,version') if test -f "$HOME/app"; then printf 'org.app.Example\t1\n'; fi;;
'list --user --app --columns=ref,version') printf 'app/org.app.Example/x86_64/stable\t1\n';;
'uninstall --user --noninteractive --no-related -- app/org.app.Example/x86_64/stable') /bin/rm "$HOME/app";;
*) exit 2;; esac"#,
        ),
    ] {
        let path = root.join(name);
        fs::write(&path, format!("#!/bin/sh\n{script}\n")).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
    }
    let marker = root.join(if native { "tool" } else { "app" });
    fs::write(&marker, "").unwrap();
    let socket = root.join("sock");
    let installer = if native {
        let listener = tokio::net::UnixListener::bind(&socket).unwrap();
        let tool = marker.clone();
        Some(tokio::spawn(async move {
            let mut client = listener.accept().await.unwrap().0.into_std().unwrap();
            client.set_nonblocking(false).unwrap();
            let mut data = Vec::new();
            client.read_to_end(&mut data).unwrap();
            if case == "native" {
                fs::remove_file(tool).unwrap();
            }
            client.write_all(b"OK\n").unwrap();
            serde_json::from_slice::<Value>(&data).unwrap()
        }))
    } else {
        None
    };
    let config = root.join(".config/packmesh");
    fs::create_dir_all(&config).unwrap();
    let token = config.join(format!("{:x}.token", Sha256::digest(format!("{url}/pc"))));
    fs::write(&token, "fixture").unwrap();
    fs::set_permissions(token, fs::Permissions::from_mode(0o600)).unwrap();
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_packmesh-agent"));
    cmd.env_clear()
        .env("HOME", root)
        .env("PATH", root)
        .env("PACKMESH_TEST_PLATFORM", "arch")
        .env("PACKMESH_INSTALL_SOCKET", socket)
        .env("PACKMESH_REPORT_SYSTEM", "0")
        .args(["poll", &url, "pc"]);
    let out = tokio::task::spawn_blocking(move || cmd.output().unwrap())
        .await
        .unwrap();
    assert_eq!(
        claim_rx.try_recv().unwrap()["removal"],
        true,
        "{case}: {out:?}"
    );
    let removed = matches!(case, "flatpak" | "native");
    assert_eq!(marker.exists(), !removed, "{case}: {out:?}");
    assert_eq!(
        out.status.success(),
        removed || case == "no-id",
        "{case}: {out:?}"
    );
    if case == "revision-mismatch" {
        assert_eq!(
            failure_rx.try_recv().unwrap(),
            json!({"operation_id":42,"reason":"plan_failed","problems":["profile changed after removal claim"]})
        );
    }
    if matches!(case, "no-id" | "revision-mismatch") {
        assert!(report_rx.try_recv().is_err());
        return;
    }
    if let Some(task) = installer {
        assert_eq!(
            tokio::time::timeout(std::time::Duration::from_secs(2), task)
                .await
                .unwrap()
                .unwrap(),
            json!({"removal":target})
        );
    }
    let body = report_rx.try_recv().unwrap();
    assert_eq!(body["operation_id"], 42);
    assert_eq!(body["apply_failed"], !removed);
    assert_eq!(body["missing"], json!(["git"]));
    assert_eq!(
        body["inventory"].as_array().unwrap().len(),
        if removed { 1 } else { 2 }
    );
    assert_eq!(body["inventory"][0]["name"], "base");
    assert!(body.get("update_status").is_none());
}
