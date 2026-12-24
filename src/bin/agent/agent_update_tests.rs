use super::*;

#[test]
fn exact_stable_upgrade_only() {
    let installed = "packmesh-agent 1.9.9-2\n";
    assert_eq!(upgrade("1.10.0", installed).unwrap(), Some("1.9.9-2"));
    assert_eq!(upgrade("1.9.9", installed).unwrap(), None);
    for input in [
        "1.8.0",
        "1.10",
        "01.10.0",
        "1.10.0-1",
        "1.10.0+build",
        "v1.10.0",
        "1.10.0/../",
        "1.10.0\n",
        "--config",
    ] {
        assert!(upgrade(input, installed).is_err(), "{input}");
    }
    for bad in [
        "",
        "other 1.1.1-1\n",
        "packmesh-agent 1:1.0.0-1\n",
        "packmesh-agent 1.0.0-1\nExec = bad\n",
    ] {
        assert!(upgrade("1.10.0", bad).is_err());
    }
}
#[test]
#[ignore = "requires Arch GnuPG; uses only throwaway keys"]
fn real_signatures() {
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path();
    let key = test_key(home);
    let untrusted = private_dir(home).unwrap();
    let public = home.join("pub.asc");
    checked(
        gpg(home)
            .args(["--armor", "--output"])
            .arg(&public)
            .arg("--export"),
    )
    .unwrap();
    checked(gpg(untrusted.path()).arg("--import").arg(public)).unwrap();
    for name in ["packmesh.db", "packmesh-agent-1.10.0-1-x86_64.pkg.tar.zst"] {
        let file = home.join(name);
        fs::write(&file, name).unwrap();
        sign(home, &file);
        verify(home, &key, &file).unwrap();
        assert!(verify(home, PIN, &file).is_err());
        assert!(verify(untrusted.path(), &key, &file).is_err());
        fs::write(&file, "tampered").unwrap();
        assert!(verify(home, &key, &file).is_err());
    }
}

fn test_key(home: &Path) -> String {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(home, fs::Permissions::from_mode(0o700)).unwrap();
    checked(gpg(home).args([
        "--passphrase",
        "",
        "--quick-generate-key",
        "Disposable <test@example.invalid>",
        "ed25519",
        "sign",
        "1d",
    ]))
    .unwrap();
    let keys = checked(gpg(home).args(["--with-colons", "--list-keys"])).unwrap();
    keys.lines()
        .find(|line| line.starts_with("fpr:"))
        .unwrap()
        .split(':')
        .nth(9)
        .unwrap()
        .to_owned()
}

fn sign(home: &Path, file: &Path) {
    checked(gpg(home).args(["--yes", "--detach-sign"]).arg(file)).unwrap();
}
#[test]
fn strict_socket_request() {
    assert_eq!(
        serde_json::from_slice::<Request>(br#"{"update_agent":"1.10.0"}"#)
            .unwrap()
            .update_agent,
        "1.10.0"
    );
    for input in [
        r#"{"update_agent":"1.10.0","url":"file:///tmp/x"}"#,
        r#"{"update_agent":"1.10.0","update_agent":"1.11.0"}"#,
        r#"{"update_agent":2}"#,
    ] {
        assert!(serde_json::from_str::<Request>(input).is_err());
    }
}

#[test]
fn only_one_exact_signed_database_result() {
    let good = format!(
        "packmesh-agent 1.10.0-2 x86_64 packmesh-agent-1.10.0-2-x86_64.pkg.tar.zst {}\n",
        "a".repeat(64)
    );
    let release = candidate("1.10.0", &good).unwrap();
    assert_eq!(release.file, "packmesh-agent-1.10.0-2-x86_64.pkg.tar.zst");
    for bad in [
        good.repeat(2),
        good.replace("1.10.0", "1.10.1"),
        good.replace("packmesh-agent-", "../packmesh-agent-"),
        good.replace("packmesh-agent", "other"),
        good.replace("-2", "-2.0"),
        good.replace("x86_64", "any"),
        good.replace("aaa", "zzz"),
    ] {
        assert!(candidate("1.10.0", &bad).is_err());
    }
}
#[test]
fn confined_commands() {
    use std::os::unix::fs::PermissionsExt;
    let tmp = private_dir(&std::env::temp_dir()).unwrap();
    assert_eq!(
        tmp.path().metadata().unwrap().permissions().mode() & 0o777,
        0o700
    );
    let cmd = download("1.10.0", "packmesh.db", Path::new("/run/tmp/file"), 50);
    assert_eq!(cmd.get_program(), "/usr/bin/curl");
    let args: Vec<_> = cmd.get_args().map(|s| s.to_str().unwrap()).collect();
    assert_eq!(args[0], "--disable");
    assert_eq!(
        args.last().unwrap(),
        &"https://github.com/padawarmik/PackMesh/releases/download/v1.10.0/packmesh.db"
    );
    assert!(args.windows(2).any(|p| p == ["--proto-redir", "=https"]));
    assert!(OPTIONS.contains("SigLevel = Required TrustedOnly\n"));
    assert!(OPTIONS.contains("LocalFileSigLevel = Required TrustedOnly\n"));
    assert_eq!(OPTIONS.matches('[').count(), 1);
    assert!(!OPTIONS.contains("Include"));
}

// Run the compiled test binary under `unshare -Ur` for a disposable uid 0.
#[test]
#[ignore = "requires Arch, repo-add and a user namespace"]
fn isolated_transaction() {
    let tmp = private_dir(&std::env::temp_dir()).unwrap();
    let root = tmp.path();
    let home = root.join("keys");
    let db = root.join("var/lib/pacman");
    let work = root.join("work");
    for dir in [&home, &db, &work] {
        fs::create_dir_all(dir).unwrap();
    }
    let key = test_key(&home);
    let system = System {
        root,
        home: &home,
        db: &db,
        pin: &key,
    };
    for path in [
        "usr/bin/test",
        "usr/lib/libc.so.6",
        "lib64/ld-linux-x86-64.so.2",
    ] {
        let dest = root.join(path);
        fs::create_dir_all(dest.parent().unwrap()).unwrap();
        fs::copy(Path::new("/").join(path), dest).unwrap();
    }
    let pkg = |version: &str| {
        fs::write(root.join(".PKGINFO"), format!("pkgname = packmesh-agent\npkgver = {version}-1\npkgdesc = test\narch = x86_64\nsize = 5\n")).unwrap();
        fs::write(root.join("payload"), version).unwrap();
        let file = root.join(format!("packmesh-agent-{version}-1-x86_64.pkg.tar.zst"));
        checked(
            command("/usr/bin/bsdtar")
                .current_dir(root)
                .arg("-caf")
                .arg(&file)
                .args([".PKGINFO", "payload"]),
        )
        .unwrap();
        fs::remove_file(root.join("payload")).unwrap();
        sign(&home, &file);
        file
    };
    let old = pkg("1.0.0");
    let new = pkg("1.10.0");
    let config = root.join("local.conf");
    fs::write(&config, OPTIONS).unwrap();
    checked(
        system
            .pacman(&config, &db)
            .args(["-U", "--noconfirm"])
            .arg(&old),
    )
    .unwrap();
    checked(
        command("/usr/bin/repo-add")
            .current_dir(root)
            .env("HOME", root)
            .env("GNUPGHOME", &home)
            .arg("packmesh.db.tar.gz")
            .arg(new),
    )
    .unwrap();
    sign(&home, &root.join("packmesh.db"));
    system
        .install("1.10.0", &work, |name, dest, _| {
            fs::copy(root.join(name), dest).map(|_| ())
        })
        .unwrap();
    assert_eq!(fs::read_to_string(root.join("payload")).unwrap(), "1.10.0");
    assert!(!db.join("sync/packmesh.db").exists());
    // A full system upgrade may have installed the target before self-update.
    let retry = private_dir(root).unwrap();
    system
        .install("1.10.0", retry.path(), |_, _, _| panic!("unexpected fetch"))
        .unwrap();
    // Replaying the previous transaction with a stale precondition must abort under lock.
    assert!(
        checked(
            system
                .pacman(&work.join("local.conf"), &db)
                .args(["-U", "--noconfirm"])
                .arg(&old)
        )
        .is_err()
    );
    assert_eq!(fs::read_to_string(root.join("payload")).unwrap(), "1.10.0");
}

#[test]
fn prefer_scoped_keyring_for_new_installs() {
    let root = tempfile::tempdir().unwrap();
    let etc = root.path();
    assert_eq!(agent_keyring(etc).unwrap(), etc.join("pacman.d/gnupg"));
    let scoped = etc.join("packmesh/gnupg");
    fs::create_dir_all(&scoped).unwrap();
    assert_eq!(agent_keyring(etc).unwrap(), scoped);
}

#[test]
fn deb_upgrade_may_only_touch_the_agent() {
    let agent = "Inst packmesh-agent [0.15.0-1] (0.16.0-1 local-deb [amd64])\n";
    let conf = "Conf packmesh-agent (0.16.0-1 local-deb [amd64])\n";
    only_agent(&format!("Reading package lists...\n{agent}{conf}")).unwrap();
    for bad in [
        String::new(),
        conf.into(),
        format!("Inst libnew (1 stable [amd64])\n{agent}"),
        format!("{agent}Remv other [1]\n"),
        agent.replace("agent ", "agent-extra "),
    ] {
        assert!(only_agent(&bad).is_err(), "{bad}");
    }
}

// Installs and removes a stub package. Run as root in a disposable Debian or Ubuntu container.
#[test]
#[ignore = "requires root on a disposable APT system"]
fn deb_transaction() {
    let tmp = private_dir(&std::env::temp_dir()).unwrap();
    let root = tmp.path();
    let home = root.join("keys");
    fs::create_dir(&home).unwrap();
    let key = test_key(&home);
    checked(
        gpg(&home)
            .args(["--armor", "--output"])
            .arg(root.join("packmesh-signing-key.asc"))
            .arg("--export"),
    )
    .unwrap();
    let build = |version: &str, name: &str, depends: &str| {
        let tree = root.join("tree");
        fs::create_dir_all(tree.join("DEBIAN")).unwrap();
        fs::write(
            tree.join("DEBIAN/control"),
            format!(
                "Package: packmesh-agent\nVersion: {version}-1\nArchitecture: amd64\nMaintainer: Test <test@example.invalid>\n{depends}Description: test\n"
            ),
        )
        .unwrap();
        let file = root.join(format!("packmesh-agent_{name}-1_amd64.deb"));
        checked(
            command("/usr/bin/dpkg-deb")
                .args(["--root-owner-group", "--build"])
                .arg(&tree)
                .arg(&file),
        )
        .unwrap();
        sign(&home, &file);
        file
    };
    let old = build("1.0.0", "1.0.0", "");
    build("1.10.0", "1.10.0", "");
    build("1.10.0", "1.11.0", "");
    build("1.12.0", "1.12.0", "Depends: packmesh-missing\n");
    let tampered = build("1.13.0", "1.13.0", "");
    let mut data = fs::read(&tampered).unwrap();
    *data.last_mut().unwrap() ^= 1;
    fs::write(&tampered, data).unwrap();
    checked(
        super::super::apt_install::command("/usr/bin/dpkg")
            .arg("--install")
            .arg(&old),
    )
    .unwrap();
    let run = |version: &str, pin: &str| {
        let work = private_dir(root).unwrap();
        upgrade_deb(version, work.path(), pin, |name, dest, _| {
            fs::copy(root.join(name), dest).map(|_| ())
        })
    };
    let installed = || {
        checked(command("/usr/bin/dpkg-query").args([
            "--show",
            "--showformat=${Version}",
            "packmesh-agent",
        ]))
        .unwrap()
    };
    assert!(run("1.10.0", PIN).is_err(), "other signing key");
    for bad in ["1.11.0", "1.12.0", "1.13.0", "0.9.0"] {
        assert!(run(bad, &key).is_err(), "{bad}");
    }
    assert_eq!(installed(), "1.0.0-1");
    run("1.10.0", &key).unwrap();
    assert_eq!(installed(), "1.10.0-1");
    run("1.10.0", &key).unwrap();
}
