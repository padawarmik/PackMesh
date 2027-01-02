use packmesh::{Mode, Profiles};

#[test]
fn mode_defaults_to_read_only_and_is_device_specific() {
    let input = r#"{"groups":{},"devices":{
        "old":{"groups":[]},"pc":{"groups":[],"mode":"manual"},
        "lab":{"groups":[],"mode":"auto"},"view":{"groups":[],"mode":"read_only"}
    }}"#;
    let profiles = Profiles::parse(input).unwrap();
    assert_eq!(profiles.mode("old"), Some(Mode::ReadOnly));
    assert_eq!(profiles.mode("view"), Some(Mode::ReadOnly));
    assert_eq!(profiles.mode("pc"), Some(Mode::Manual));
    assert_eq!(profiles.mode("lab"), Some(Mode::Auto));
    assert_eq!(profiles.mode("unknown"), None);
    assert!(Profiles::parse(&input.replace("manual", "automatic")).is_err());
}

#[test]
fn laptop_exceptions_do_not_change_desktop() {
    let profiles = Profiles::parse(include_str!("../profiles.example.json")).unwrap();
    let laptop = profiles.desired("laptop").unwrap();
    assert_eq!(
        laptop.into_iter().collect::<Vec<_>>(),
        ["firefox", "git", "mpv"]
    );
    let desktop = profiles.desired("desktop").unwrap();
    assert!(desktop.contains("steam") && desktop.contains("rustup"));
    assert!(profiles.desired("unknown").is_none());
}
#[test]
fn reject_unknown_groups_before_serving_any_device() {
    assert!(Profiles::parse(r#"{"groups":{},"devices":{"pc":{"groups":["typo"]}}}"#).is_err());
}

#[test]
fn reject_invalid_device_and_package_names() {
    assert!(Profiles::parse(r#"{"groups":{},"devices":{"../pc":{"groups":[]}}}"#).is_err());
    assert!(Profiles::parse(r#"{"groups":{"base":["--help"]},"devices":{}}"#).is_err());
}

#[test]
fn providers_and_opt_in_files_are_validated() {
    let input = r#"{"groups":{"apps":["aur:paru","flatpak:org.videolan.VLC"]},"devices":{"pc":{"groups":["apps"],"files":{"editor":"set number"}}}}"#;
    assert!(Profiles::parse(input).is_ok());
    for bad in [
        "aur:--help",
        "apt:vim",
        "aur:../bin",
        "flatpak:--help",
        "flatpak:invalid",
    ] {
        assert!(Profiles::parse(&input.replace("aur:paru", bad)).is_err());
    }
    assert!(Profiles::parse(&input.replace("editor", "../editor")).is_err());
}
#[test]
fn server_membership_and_exclusion_override_flatpak_auto() {
    let profiles = Profiles::parse(
        r#"{"groups":{"server":[],"desktop":[]},"devices":{
        "pc":{"groups":["desktop"],"mode":"auto"},
        "mixed":{"groups":["desktop","server"],"mode":"auto"},
        "excluded":{"groups":[],"mode":"auto","exclude":["flatpak"]},
        "manual":{"groups":[],"mode":"manual"}
    }}"#,
    )
    .unwrap();
    assert!(profiles.flatpak_auto("pc"));
    for id in ["mixed", "excluded", "manual", "unknown"] {
        assert!(!profiles.flatpak_auto(id));
    }
}
#[test]
fn old_agent_update_setting_is_accepted_and_ignored() {
    let input = r#"{"groups":{},"devices":{
        "old":{"groups":[],"mode":"auto"},"pc":{"groups":[],"auto_update":false}
    }}"#;
    let profiles = Profiles::parse(input).unwrap();
    assert!(profiles.contains("pc"));
    assert_eq!(profiles.mode("pc"), Some(Mode::ReadOnly));
    assert!(profiles.contains("old"));
    assert!(!profiles.contains("absent"));
    assert!(Profiles::parse(&input.replace("false", "1")).is_err());
}

#[test]
fn local_files_are_ids_only_and_never_overlap_inline_files() {
    let input = r#"{"groups":{},"devices":{"pc":{"groups":[],"local_files":["prefs"],"files":{"editor":"set number"}}}}"#;
    assert!(
        Profiles::parse(input)
            .unwrap()
            .local_files("pc")
            .unwrap()
            .contains("prefs")
    );
    for bad in ["../prefs", "editor", "a=b", ""] {
        assert!(Profiles::parse(&input.replace("prefs", bad)).is_err());
    }
    assert!(Profiles::parse(&input.replace(r#"["prefs"]"#, r#"{"prefs":"text"}"#)).is_err());
}

#[test]
fn unmanaged_lists_only_explicit_packages_outside_the_profile() {
    let set = |names: &[&str]| names.iter().map(|n| n.to_string()).collect();
    let desired = set(&[
        "git",
        "aur:paru",
        "flatpak:org.example.App",
        "winget:Git.Git",
    ]);
    let explicit = set(&[
        "git",
        "paru",
        "htop",
        "linux",
        "flatpak:org.example.App",
        "flatpak:org.example.Other",
        "choco:git.git",
        "choco:vlc",
        "winget:PackMesh.Agent",
    ]);
    assert_eq!(
        packmesh::unmanaged_packages(&desired, &explicit),
        set(&["choco:vlc", "flatpak:org.example.Other", "htop"])
    );
}

#[test]
fn group_maintenance_is_validated_and_follows_membership() {
    let input = r#"{"groups":{"prod":[],"lab":[]},
        "maintenance":{"prod":{"timezone":"Europe/Warsaw","days":["sun"],"start":"02:00","end":"04:00"}},
        "devices":{"a":{"groups":["prod","lab"]},"b":{"groups":["lab"]}}}"#;
    let profiles = Profiles::parse(input).unwrap();
    assert_eq!(profiles.maintenance_groups("a"), ["prod"]);
    assert!(profiles.maintenance_groups("b").is_empty());
    assert!(profiles.maintenance_groups("unknown").is_empty());
    for (from, to) in [
        (r#""maintenance":{"prod""#, r#""maintenance":{"typo""#),
        (r#"["sun"]"#, "[]"),
        (r#"["sun"]"#, r#"["Sunday"]"#),
        ("02:00", "2:00"),
        ("02:00", "24:00"),
        ("02:00", "02:60"),
        ("02:00", "04:00"),
        ("Europe/Warsaw", ""),
        (r#""start""#, r#""begin""#),
    ] {
        assert!(input.contains(from));
        assert!(Profiles::parse(&input.replace(from, to)).is_err(), "{to}");
    }
}

#[test]
fn security_checks_follow_groups_unless_the_device_decides() {
    let input = r#"{"groups":{"prod":[],"lab":[]},"security_checks":["prod"],
        "devices":{"a":{"groups":["prod","lab"]},"b":{"groups":["lab"]},
        "off":{"groups":["prod"],"security_checks":false},"on":{"groups":[],"security_checks":true}}}"#;
    let profiles = Profiles::parse(input).unwrap();
    for (name, expected) in [
        ("a", true),
        ("b", false),
        ("off", false),
        ("on", true),
        ("unknown", false),
    ] {
        assert_eq!(profiles.security_checks(name), expected, "{name}");
    }
    assert!(Profiles::parse(&input.replace(r#"["prod"],"#, r#"["typo"],"#)).is_err());
    assert!(Profiles::parse(&input.replace(":true", ":1")).is_err());
}

#[test]
fn configs_reach_assigned_devices_and_stay_in_their_directory() {
    let parse = |app: &str, path: &str, target: &str| {
        Profiles::parse(&format!(
            r#"{{"groups":{{"desk":[],"lab":[]}},"devices":{{"a":{{"groups":["desk"]}},"b":{{"groups":[]}},"c":{{"groups":["lab"]}}}},
            "configs":{{"{app}":{{"files":{{"{path}":"x"}},"groups":["desk"],"devices":["{target}"]}}}}}}"#
        ))
    };
    let profiles = parse("kitty", "themes/dark.conf", "b").unwrap();
    for (name, assigned) in [("a", true), ("b", true), ("c", false), ("unknown", false)] {
        assert_eq!(profiles.configs(name).contains_key("kitty"), assigned);
    }
    for (app, path, target) in [
        ("kitty", "a", "unknown"),
        ("packmesh", "a", "b"),
        ("..", "a", "b"),
        ("kitty", "../a", "b"),
        ("kitty", "/a", "b"),
        ("kitty", "a//b", "b"),
        ("kitty", "themes/local.conf", "b"),
        ("kitty", r#"a":"x","a/b"#, "b"),
    ] {
        assert!(parse(app, path, target).is_err(), "{app} {path} {target}");
    }
}
