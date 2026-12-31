use super::*;

#[test]
fn security_never_displaces_inventory() {
    let mut body = json!({"inventory":["test"],"system":{"os":"Windows"}});
    let legacy = serde_json::to_vec(&body).unwrap();
    body["system"]["security"] = security_report(json!([]));
    assert_eq!(
        security::encode(body.clone(), legacy.len()).unwrap(),
        legacy
    );
    assert!(security::encode(body, 4).is_err());
}

#[cfg(unix)]
#[test]
fn security_timeout_terminates_query() {
    let mut child = std::process::Command::new("/bin/sleep")
        .arg("30")
        .spawn()
        .unwrap();
    assert!(security::wait(&mut child, std::time::Duration::from_millis(10)).is_err());
    assert!(child.try_wait().unwrap().is_some());
}

#[test]
fn security_query_is_offline_and_read_only() {
    let script = include_str!("pending.ps1");
    assert!(script.find(".Online = $false").unwrap() < script.find(".Search(").unwrap());
    for key in [
        "IsInstalled=0",
        "0fa1201d-4330-4fa8-8ae9-b877473b6441",
        "KBArticleIDs",
        "CveIDs",
        "MsrcSeverity",
    ] {
        assert!(script.contains(key));
    }
    for forbidden in [
        "CreateUpdateDownloader",
        "CreateUpdateInstaller",
        "Invoke-WebRequest",
        "Start-Process",
    ] {
        assert!(!script.contains(forbidden));
    }
}

#[test]
fn security_bounds() {
    let ids = (1000..1140)
        .map(|id| format!("CVE-2025-{id}"))
        .collect::<Vec<_>>();
    let row = json!({"kb":[],"title":"x","severity":"other","cves":[]});
    let mut rows = vec![row; 514];
    rows[0]["title"] = json!("\n");
    rows[1]["title"] = json!("ą".repeat(300));
    rows[1]["cves"] = json!(ids);
    let report = security_report(json!(rows));
    let patches = report["patches"].as_array().unwrap();
    assert_eq!(patches.len(), 512);
    assert_eq!(patches[0]["cves"].as_array().unwrap().len(), 128);
    assert_eq!(patches[0]["severity"], "Unknown");
    assert_eq!(patches[0]["name"], "ą".repeat(256));
}

fn security_report(raw: Value) -> Value {
    let mut p = plan("read_only");
    p.security_reports = json!(true);
    let mut body = json!({"system":{}});
    security::attach(&mut body, &p, || Ok(serde_json::to_vec(&raw)?));
    body["system"]["security"].take()
}

#[test]
fn security_only_uses_wua_metadata() {
    assert_eq!(security_report(json!([]))["status"], "partial");
    assert_eq!(security_report(json!({}))["status"], "error");
    let report = security_report(json!([
        {"title":"Update","kb":["1234567","KB7654321"],"severity":"Important", "cves":["CVE-2025-12345","CVE-2025-12345","CVE-2025-123","CVE-202X-1234","CVE-2024-1234!"]},
        {"title":"CVE-2024-9999","kb":[],"severity":"Moderate","cves":[]}
    ]));
    assert_eq!(
        report,
        json!({"source":"windows_update","status":"partial","patches":[
            {"name":"KB1234567, KB7654321","severity":"High","cves":["CVE-2025-12345"]},
            {"name":"CVE-2024-9999","severity":"Medium","cves":[]}
        ]})
    );
}

#[test]
fn security_requires_explicit_capability_and_system_reporting() {
    let mut raw = json!({"platform":"windows","revision":4,"packages":[]});
    for flag in [
        None,
        Some(json!(false)),
        Some(json!("true")),
        Some(json!(true)),
    ] {
        if let Some(value) = flag {
            raw["security_reports"] = value;
        }
        let plan: Plan = serde_json::from_value(raw.clone()).unwrap();
        let mut body = json!({"inventory":[]});
        security::attach(&mut body, &plan, || panic!("system disabled"));
        assert!(body.get("system").is_none());
        body["system"] = json!({"os":"Windows"});
        let enabled = raw["security_reports"] == true;
        security::attach(&mut body, &plan, || {
            assert!(enabled);
            bail!("timeout")
        });
        if enabled {
            assert_eq!(
                body["system"]["security"],
                json!({"source":"windows_update","status":"error","patches":[]})
            );
        } else {
            assert!(body["system"].get("security").is_none());
        }
    }
}

#[test]
fn report_diagnostics_only_display_known_reasons() {
    assert!(report_hint(Some("invalid-inventory")).contains("inventory"));
    assert!(report_hint(Some("invalid-report")).contains("fields"));
    assert_eq!(report_hint(Some("untrusted")), "");
    assert_eq!(report_hint(None), "");
}

#[test]
fn exact_silent_targets_only() {
    for input in [
        "winget:a",
        "choco:all",
        "winget:Vendor.App --force",
        "choco:-y",
        "choco:path/file",
        "choco:foo&bar",
        "winget:a..b",
        "git",
        "registry:git",
        "choco:a:b",
    ] {
        assert!(target(input).is_err(), "{input}");
    }
    assert!(target("winget:Vendor.App\nchoco:git").is_err());
}
#[test]
fn inventory_is_independent_of_plan_and_dedupes_exact_names() {
    let mut scan = Inventory::default();
    scan.winget(br#"{"Sources":[{"Packages":[{"PackageIdentifier":"Git.Git","Version":"2.4"},{"PackageIdentifier":"Other.App","Version":"1"}]}]}"#).unwrap();
    scan.choco("7zip|1.2\r\n").unwrap();
    scan.add("registry", "Notepad++ (x64)", "1").unwrap();
    scan.add("registry", "7Zip", "1.2").unwrap();
    scan.add("registry", "7Zip", "1.2").unwrap();
    scan.add("registry", "VLC", "3").unwrap();
    assert_eq!(scan.items.len(), 6);
    assert!(scan.has(target("winget:git.git").unwrap()));
    assert!(scan.has(target("choco:vlc").unwrap()));
    assert!(!scan.has(target("choco:note").unwrap()));
    assert!(scan.choco("error").is_err());
    assert!(scan.winget(b"{}").is_err());
    let wire = serde_json::to_value(scan.items.values().collect::<Vec<_>>()).unwrap();
    assert!(wire.as_array().unwrap().iter().any(|v|v==&serde_json::json!({"name":"Git.Git","version":"2.4","source":"winget","dependency":false})));
}
fn plan(mode: &str) -> Plan {
    serde_json::from_value(serde_json::json!({"mode":mode,"protocol":1,"platform":"windows","revision":4,"packages":["winget:Git.Git","choco:vlc"],"files":{},"local_files":[]})).unwrap()
}
#[test]
fn mode_and_protocol_gates() {
    for (mode, action, expected) in [
        ("auto", Action::Provision, Policy::Preview),
        ("auto", Action::Poll, Policy::Automatic),
        ("manual", Action::Poll, Policy::Preview),
        ("manual", Action::Apply, Policy::Confirm),
        ("read_only", Action::Sync, Policy::Preview),
    ] {
        assert_eq!(plan(mode).policy(action).unwrap(), expected);
    }
    assert!(plan("read_only").policy(Action::Apply).is_err());
    let mut p = plan("auto");
    for protocol in [None, Some(2)] {
        p.protocol = protocol;
        assert_eq!(p.policy(Action::Poll).unwrap(), Policy::Blocked);
        assert!(p.policy(Action::Apply).is_err());
    }
    p.protocol = Some(1);
    p.packages.insert("pacman".into());
    assert!(p.policy(Action::Poll).is_err());
    p.platform = "arch".into();
    p.packages.clear();
    assert!(p.policy(Action::Poll).is_err());
}
#[test]
fn no_secrets_in_arguments_or_urls() {
    for origin in [
        "http://localhost",
        "https://someone@host",
        "https://host/path",
        "https://host?key",
        "https://host/#foo",
    ] {
        assert!(validate(origin, "pc").is_err());
    }
    assert!(validate("https://example.org", "../pc").is_err());
    assert_eq!(
        validate("https://EXAMPLE.org/", "pc-1").unwrap(),
        "https://example.org"
    );
    assert!(action("pair", &["secret".into()]).is_err());
    assert!(action("poll", &["--apply".into()]).is_err());
    assert!(action("check", &[]).is_ok() && action("check", &["--apply".into()]).is_err());
}
#[test]
fn sync_rechecks_after_install_and_reports_remaining_gaps() {
    let mut p = plan("auto");
    p.packages.insert("choco:Git.Git".into());
    let mut calls = Vec::new();
    let mut scan_count = 0;
    let outcome = reconcile(
        &p,
        Action::Poll,
        Some(12),
        None,
        || {
            scan_count += 1;
            let mut scan = Inventory::default();
            if scan_count > 1 {
                scan.add("choco", "git.git", "2")?;
            }
            Ok(scan)
        },
        |t, confirm| {
            assert!(!confirm);
            calls.push(t.id.to_string());
            Ok(true)
        },
    )
    .unwrap();
    assert_eq!(calls, ["Git.Git", "vlc"]);
    assert!(outcome.failed);
    assert_eq!(outcome.body["missing"], serde_json::json!(["choco:vlc"]));
    assert_eq!(outcome.body["operation_id"], 12);
    assert_eq!(outcome.body["apply_failed"], true);
    assert_eq!(outcome.body["inventory"][0]["version"], "2");
    assert_eq!(outcome.body["agent_version"], env!("CARGO_PKG_VERSION"));
}
#[test]
fn manual_prompts_for_each_and_failed_scan_never_reports() {
    let mut count = 0;
    let p = plan("manual");
    let out = reconcile(
        &p,
        Action::Apply,
        None,
        None,
        || Ok(Inventory::default()),
        |_, confirm| {
            assert!(confirm);
            count += 1;
            Ok(false)
        },
    )
    .unwrap();
    assert_eq!(count, 2);
    assert_eq!(out.body["mode"], "manual");
    assert!(
        reconcile(
            &p,
            Action::Poll,
            None,
            None,
            || bail!("scan failed"),
            |_, _| panic!()
        )
        .is_err()
    );
    for (mode, action) in [
        ("auto", Action::Provision),
        ("manual", Action::Sync),
        ("read_only", Action::Poll),
    ] {
        let out = reconcile(
            &plan(mode),
            action,
            None,
            None,
            || Ok(Inventory::default()),
            |_, _| panic!(),
        )
        .unwrap();
        assert_eq!(out.body["missing"].as_array().unwrap().len(), 2);
    }
}
#[cfg(windows)]
#[test]
fn dpapi_round_trip_and_tamper() {
    let mut blob = windows::dpapi(b"private credential", true).unwrap();
    assert!(!blob.windows(18).any(|s| s == b"private credential"));
    assert_eq!(windows::dpapi(&blob, false).unwrap(), b"private credential");
    blob[0] ^= 1;
    assert!(windows::dpapi(&blob, false).is_err());
}
#[test]
fn credential_bound_to_paired_origin_and_device() {
    let c = Credential {
        base: "https://example.org".into(),
        device: "pc".into(),
        token: "ABC".into(),
        since: Stamp::default(),
    };
    assert!(c.check("https://example.org", "pc").is_ok());
    assert!(c.check("https://other.example.org", "pc").is_err());
    assert!(c.check("https://example.org", "other").is_err());
    assert!(!plan("auto").operations);
}
#[cfg(windows)]
#[test]
fn subprocess_uses_only_absolute_manager_executables() {
    assert!(windows::command(std::path::Path::new("choco.exe")).is_err());
    assert!(windows::command(std::path::Path::new(r"C:\bad.cmd")).is_err());
    assert!(windows::command(std::path::Path::new(r"C:\PackMesh\winget.exe")).is_ok());
}

#[test]
#[cfg(windows)]
fn inventory_process_has_no_console_window() {
    let powershell = std::path::PathBuf::from(std::env::var_os("SystemRoot").unwrap())
        .join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
    let status = windows::command(&powershell)
        .unwrap()
        .args(["-NoProfile", "-NonInteractive", "-Command", r#"Add-Type -Name ConsoleCheck -Namespace Test -MemberDefinition '[System.Runtime.InteropServices.DllImport("kernel32.dll")] public static extern System.IntPtr GetConsoleWindow();'; if ([Test.ConsoleCheck]::GetConsoleWindow() -ne [IntPtr]::Zero) { exit 1 }"#])
        .status()
        .unwrap();
    assert!(status.success());
}
#[test]
fn registry_does_not_create_new_id_prefixes() {
    let mut scan = Inventory::default();
    scan.add("registry", "Vendor: Title", "1").unwrap();
    assert_eq!(scan.items.values().next().unwrap().name, "Vendor: Title");
    assert!(!scan.has(target("choco:Title").unwrap()));
}
#[cfg(windows)]
#[test]
fn platform_and_token_on_device_requests() {
    let client = windows::client().unwrap();
    let request =
        windows::device_request(client.get("https://example.org/v1/devices/pc/plan"), "test")
            .build()
            .unwrap();
    assert_eq!(request.headers()["X-PackMesh-Platform"], "windows");
    assert_eq!(request.headers()["Authorization"], "Bearer test");
}
#[test]
fn agent_updates_need_an_offer_and_never_retry_a_failed_version() {
    let deny = |_: &str| -> Result<()> { panic!("unexpected update") };
    let mut p = plan("read_only"); // Independent of the package mode.
    p.server_version = "9999.0.0".into();
    assert_eq!(p.update_status(Action::Poll, None, deny), None);
    p.auto_update = Some(false);
    assert_eq!(p.update_status(Action::Poll, None, deny), Some("waiting"));
    p.auto_update = Some(true);
    assert_eq!(p.policy(Action::Poll).unwrap(), Policy::Preview);
    for action in [Action::Sync, Action::Apply, Action::Provision] {
        p.mode = Mode::Manual;
        assert_eq!(p.update_status(action, None, deny), Some("waiting"));
    }
    let mut asked = String::new();
    let status = p.update_status(Action::Poll, Some("9998.0.0"), |v| {
        asked = v.into();
        Ok(())
    });
    assert_eq!((status, asked.as_str()), (Some("updated"), "9999.0.0"));
    assert_eq!(
        p.update_status(Action::Poll, None, |_| bail!("refused")),
        Some("failed")
    );
    assert_eq!(
        p.update_status(Action::Poll, Some("9999.0.0"), deny),
        Some("failed")
    );
    for old in [VERSION, "0.0.1"] {
        p.server_version = old.into();
        assert_eq!(p.update_status(Action::Poll, None, deny), Some("current"));
    }
    for bad in [
        "",
        "1.2",
        "1.2.3.4",
        "1.02.3",
        "1.2.3-rc1",
        "v1.2.3",
        "1.2.3\n",
    ] {
        p.server_version = bad.into();
        assert_eq!(p.update_status(Action::Poll, None, deny), Some("blocked"));
    }
    p.server_version = "9999.0.0".into();
    p.protocol = Some(2);
    assert_eq!(p.update_status(Action::Poll, None, deny), Some("blocked"));
}
#[test]
fn unsupported_actions_cannot_reach_installers() {
    for (field, value) in [
        ("rollouts", json!(true)),
        ("central_rollouts", json!(true)),
        ("flatpak_auto", json!(true)),
        ("files", json!({"example":"some text"})),
        ("local_files", json!(["example"])),
        ("protocol", json!(2)),
    ] {
        let mut input = json!({"mode":"auto","platform":"windows","protocol":1,"revision":1,"packages":["choco:git"]});
        input[field] = value;
        let p: Plan = serde_json::from_value(input).unwrap();
        let result = reconcile(
            &p,
            Action::Poll,
            Some(3),
            None,
            || Ok(Inventory::default()),
            |_, _| panic!("unexpected installer for {field}"),
        )
        .unwrap();
        assert_eq!(result.body["missing"], json!(["choco:git"]));
        assert!(result.body.get("mode").is_none());
        assert!(p.policy(Action::Apply).is_err());
    }
}
#[test]
fn service_receives_one_exact_request_and_only_ok_succeeds() {
    use std::time::Duration;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .build()
        .unwrap()
        .block_on(async {
            for id in ["winget:Vendor.App", "choco:git.install"] {
                for response in ["OK\n", "ERR\n", "OK\r\n", "OK", "OK\nx", ""] {
                    let (client, mut server) = tokio::io::duplex(128);
                    server.write_all(response.as_bytes()).await.unwrap();
                    server.shutdown().await.unwrap();
                    let result =
                        exchange(client, &target(id).unwrap().line(), Duration::from_secs(1)).await;
                    assert_eq!(result.is_ok(), response == "OK\n", "{response:?}");
                    let mut sent = String::new();
                    server.read_to_string(&mut sent).await.unwrap();
                    assert_eq!(sent, format!("{id}\n"));
                }
            }
            let (client, mut server) = tokio::io::duplex(4096);
            let reason = format!("exit code 0x1\n{}end", "x".repeat(2000));
            server
                .write_all(format!("ERROR\n{reason}\0").as_bytes())
                .await
                .unwrap();
            // Still connected: only the zero byte marks the end.
            let error = exchange(client, "choco:git\n", Duration::from_secs(1)).await;
            assert_eq!(error.unwrap_err().to_string(), reason);
            let (client, _silent) = tokio::io::duplex(128);
            assert!(
                exchange(client, "choco:git\n", Duration::from_millis(10))
                    .await
                    .is_err()
            );
        });
}
#[test]
fn removal_requires_an_exact_version_and_a_fresh_scan() {
    let mut p = plan("auto");
    p.removals = true;
    p.operations = true;
    let mut r = Removal {
        source: "winget".into(),
        name: "Vendor.App".into(),
        version: "2.0".into(),
    };
    let scan = || {
        let mut inventory = Inventory::default();
        inventory.winget(
            br#"{"Sources":[{"Packages":[{"PackageIdentifier":"Vendor.App","Version":"2.0"}]}]}"#,
        )?;
        inventory.choco("tool|1.1")?;
        inventory.mark_removable();
        Ok(inventory)
    };
    let mut attempts = Vec::new();
    let mut scans = 0;
    let result = reconcile(
        &p,
        Action::Poll,
        Some(1),
        Some(&r),
        || {
            scans += 1;
            if scans == 1 {
                return scan();
            }
            let mut fresh = Inventory::default();
            fresh.winget(br#"{"Sources":[]}"#)?;
            Ok(fresh)
        },
        |t, confirm| {
            assert!(!confirm);
            attempts.push(t.line());
            Ok(true)
        },
    )
    .unwrap();
    assert_eq!(attempts, ["remove winget:Vendor.App 2.0\n"]);
    assert_eq!(result.body["apply_failed"], false);
    assert_eq!(scans, 2);
    for (action, id) in [
        (Action::Sync, Some(1)),
        (Action::Poll, None),
        (Action::Apply, Some(1)),
    ] {
        assert!(reconcile(&p, action, id, Some(&r), scan, |_, _| panic!()).is_err());
    }
    for mode in [Mode::Manual, Mode::ReadOnly] {
        p.mode = mode;
        assert!(reconcile(&p, Action::Poll, Some(1), Some(&r), scan, |_, _| panic!()).is_err());
    }
    p.mode = Mode::Auto;
    let failed = |p: &Plan, r: &Removal| {
        reconcile(p, Action::Poll, Some(1), Some(r), scan, |_, _| panic!())
            .unwrap()
            .failed
    };
    p.packages.insert("choco:vendor.app".into());
    assert!(failed(&p, &r));
    p.packages.clear();
    r.version = "2.1".into();
    assert!(failed(&p, &r));
    r = Removal {
        source: "choco".into(),
        name: "tool".into(),
        version: "1.1".into(),
    };
    let result = reconcile(&p, Action::Poll, Some(2), Some(&r), scan, |t, _| {
        assert_eq!(t.line(), "remove choco:tool 1.1\n");
        Ok(true)
    })
    .unwrap();
    assert!(result.failed, "unchanged inventory is not success");
    let mut protected = Inventory::default();
    protected.choco("chocolatey|2.8.0\ntool|1.1").unwrap();
    protected.mark_removable();
    let marked = |name: &str| protected.items[&("choco", name.to_owned())].removable;
    assert!(marked("tool") && !marked("chocolatey"));
    r.name = "chocolatey".into();
    r.version = "2.8.0".into();
    assert!(
        reconcile(
            &p,
            Action::Poll,
            Some(3),
            Some(&r),
            || Ok(std::mem::take(&mut protected)),
            |_, _| panic!()
        )
        .unwrap()
        .failed
    );
}

#[test]
fn service_denial_reports_failed_operation_without_fallback() {
    let mut attempts = 0;
    let result = reconcile(
        &plan("auto"),
        Action::Poll,
        Some(7),
        None,
        || Ok(Inventory::default()),
        |_, _| {
            attempts += 1;
            bail!("service unavailable")
        },
    )
    .unwrap();
    assert_eq!(attempts, 2, "each package is tried once");
    assert_eq!(result.body["apply_failed"], true);
    assert_eq!(result.body["operation_id"], 7);
    assert_eq!(result.body["missing"].as_array().unwrap().len(), 2);
    let problems = result.body["problems"].as_array().unwrap();
    assert_eq!(problems.len(), 2);
    assert!(
        problems[0]
            .as_str()
            .unwrap()
            .ends_with(" failed: service unavailable")
    );
}
#[cfg(windows)]
#[test]
fn pipe_access_is_minimal() {
    use windows_sys::Win32::Storage::FileSystem::*;
    assert_eq!(windows::PIPE_ACCESS & FILE_CREATE_PIPE_INSTANCE, 0);
    assert_eq!(
        windows::PIPE_ACCESS,
        windows_sys::Win32::Foundation::GENERIC_READ | FILE_WRITE_DATA
    );
    assert_eq!(
        windows::PIPE_QOS,
        SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION
    );
    assert_eq!(windows::PIPE_PATH, r"\\.\pipe\PackMeshInstaller");
}

#[test]
fn the_last_package_leaves_time_to_update_and_report() {
    let minutes = |n: u64| std::time::Duration::from_secs(n * 60);
    assert!(may_start_package(minutes(24)));
    // 15 minutes for the package, 15 for the update and 5 for the scan and report.
    assert!(!may_start_package(minutes(60 - 15 - 15 - 5)));
}
#[test]
fn a_failed_package_does_not_stop_the_others() {
    let mut requested = Vec::new();
    let installed = std::cell::Cell::new(false);
    let mut plan = plan("auto");
    plan.packages = ["choco:broken", "winget:Git.Git"].map(Into::into).into();
    let outcome = reconcile(
        &plan,
        Action::Poll,
        Some(1),
        None,
        || {
            let mut scan = Inventory::default();
            if installed.get() {
                scan.add("winget", "Git.Git", "2")?;
            }
            Ok(scan)
        },
        |t, _| {
            requested.push(t.line());
            ensure!(t.source == "winget", "refused");
            installed.set(true);
            Ok(true)
        },
    )
    .unwrap();
    assert_eq!(requested, ["choco:broken\n", "winget:Git.Git\n"]);
    assert!(outcome.failed);
    assert_eq!(outcome.body["missing"], json!(["choco:broken"]));
}

#[test]
fn a_failed_update_is_remembered_for_a_day() {
    let path = std::env::temp_dir().join(format!("packmesh-update-failed-{}", std::process::id()));
    let read = || failed_update(&path);
    assert_eq!(read(), None);
    std::fs::write(&path, "1.2.3\r\n").unwrap();
    assert_eq!(read(), Some(("1.2.3".into(), "".into())));
    std::fs::write(&path, "1.2.3\r\nThe service does not run: Stopped\r\n").unwrap();
    let reason = "The service does not run: Stopped";
    assert_eq!(read(), Some(("1.2.3".into(), reason.into())));
    let yesterday = std::time::SystemTime::now() - std::time::Duration::from_secs(86401);
    let file = std::fs::File::options().write(true).open(&path).unwrap();
    file.set_modified(yesterday).unwrap();
    drop(file);
    let expired = read();
    std::fs::remove_file(&path).unwrap();
    assert_eq!(expired, None);
}
