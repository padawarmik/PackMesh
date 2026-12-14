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
