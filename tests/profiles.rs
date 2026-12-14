use packmesh::Profiles;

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
