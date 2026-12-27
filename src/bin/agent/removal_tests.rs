use super::*;
use serde_json::json;

fn target(source: &str, name: &str) -> Removal {
    Removal {
        source: source.into(),
        name: name.into(),
        version: "1".into(),
    }
}

#[test]
fn exact_explicit_native_only() {
    let mut r = target("foreign", "tool");
    let rows = json!([{"source":"foreign","name":"tool","version":"1","dependency":false}]);
    assert!(eligible(&r, false, &Packages::new(), &rows).is_ok());
    for desired in ["tool", "aur:tool"] {
        assert!(eligible(&r, false, &Packages::from([desired.into()]), &rows).is_err());
    }
    for (field, value) in [
        ("version", json!("2")),
        ("source", json!("pacman")),
        ("dependency", json!(true)),
        ("dependency", Value::Null),
    ] {
        let mut changed = rows.clone();
        changed[0][field] = value;
        assert!(eligible(&r, false, &Packages::new(), &changed).is_err());
    }
    assert!(eligible(&r, true, &Packages::new(), &rows).is_err());
    for name in [
        "--help",
        "aur:tool",
        "tool/other",
        "pacman",
        "packmesh-agent",
        "linux-lts",
        "glibc",
        "systemd",
        "sudo",
    ] {
        r.name = name.into();
        assert!(validate_native(&r, false).is_err(), "{name}");
    }
}

#[test]
fn only_apt_may_remove_automatically_installed_packages() {
    for (source, apt, dependency, expected) in [
        ("apt", true, json!(true), true),
        ("apt", true, json!(false), true),
        ("apt", true, Value::Null, false),
        ("pacman", false, json!(true), false),
        ("flatpak", true, json!(true), false),
    ] {
        let r = target(
            source,
            if source == "flatpak" {
                "org.app.Test"
            } else {
                "tool"
            },
        );
        let rows = json!([{"source":source,"name":r.name,"version":"1","dependency":dependency}]);
        let result = eligible(&r, apt, &Packages::new(), &rows);
        assert_eq!(result.is_ok(), expected, "{source} {dependency}");
    }
}

#[test]
fn dpkg_requires_an_exact_healthy_nonessential_package() {
    let r = target("apt", "tool");
    let row = "install ok installed\ttool\tamd64\t1\tno\tno\toptional\n";
    assert_eq!(apt_target(&r, row).unwrap(), "tool:amd64");
    for (from, to) in [
        ("install ok", "hold ok"),
        ("amd64", "i386"),
        ("no\tno", "yes\tno"),
        ("no\tno", "no\tyes"),
        ("optional", "required"),
        ("optional", "important"),
        ("1", "2"),
    ] {
        assert!(apt_target(&r, &row.replace(from, to)).is_err(), "{to}");
    }
    assert!(apt_target(&r, &row.repeat(2)).is_err());
    // The same library for another architecture does not matter, whatever its state.
    let i386 = row.replace("amd64", "i386");
    let both = format!("{}{row}", i386.replace("install ok", "hold ok"));
    assert_eq!(apt_target(&r, &both).unwrap(), "tool:amd64");
    let foreign = target("apt", "tool:i386");
    assert_eq!(apt_target(&foreign, &i386).unwrap(), "tool:i386");
}

#[test]
fn never_guess_a_flatpak_branch_or_architecture() {
    let r = target("flatpak", "org.app.Test");
    let row = "org.app.Test/x86_64/stable\t1\n";
    assert_eq!(
        flatpak_ref(&r, row).unwrap(),
        "app/org.app.Test/x86_64/stable"
    );
    for rows in [
        row.repeat(2),
        row.replace("Test", "Testing"),
        row.replace("stable", "*"),
        row.replace('1', "2"),
        row.replace("x86_64/", ""),
    ] {
        assert!(flatpak_ref(&r, &rows).is_err());
    }
}
