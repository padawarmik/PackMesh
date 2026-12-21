use packmesh::{Platform, Profiles, valid_apt_name};

#[test]
fn windows_projects_only_explicit_ids_and_preserves_spelling() {
    let data = r#"{"groups":{"g":["git","other","aur:paru","flatpak:org.app.Valid","browser","winget:Vendor.App","choco:git","winget:Other.Hidden"]},
        "devices":{"pc":{"groups":["g"],"exclude":["winget:other.hidden","other"]}},
        "mappings":{"browser":{"windows":"winget:Mozilla.Firefox"},"other":{"windows":"choco:hidden"}}}"#;
    let profiles = Profiles::parse(data).unwrap();
    let windows: Platform = serde_json::from_str(r#""windows""#).unwrap();
    assert!(!windows.is_apt());
    let desired = profiles.desired_for("pc", windows).unwrap();
    assert_eq!(
        desired.iter().map(String::as_str).collect::<Vec<_>>(),
        ["choco:git", "winget:Mozilla.Firefox", "winget:Vendor.App"]
    );
    let installed = ["winget:mozilla.FIREFOX".into(), "choco:GIT".into()].into();
    assert_eq!(
        packmesh::missing_packages(&desired, &installed),
        ["winget:Vendor.App".into()].into()
    );
    for os in [Platform::Arch, Platform::Debian, Platform::Ubuntu] {
        assert!(
            profiles
                .desired_for("pc", os)
                .unwrap()
                .is_disjoint(&desired)
        );
    }
    for bad in [
        "firefox",
        "winget:App",
        "winget:Microsoft.VCRedist.2015+.x64",
        "winget:..",
        "winget:Vendor..App",
        "choco:-x",
        "choco:ALL",
        "registry:app",
        "aur:firefox",
        "choco:foo bar",
    ] {
        assert!(
            Profiles::parse(&data.replace("winget:Mozilla.Firefox", bad)).is_err(),
            "{bad}"
        );
    }
    assert!(Profiles::parse(&data.replace("choco:git", "winget:amd64")).is_err());
}

#[test]
fn windows_matches_exact_inventory_ids_across_sources_only() {
    let desired = [
        "choco:git".into(),
        "winget:Vendor.App".into(),
        "choco:note".into(),
    ]
    .into();
    let installed = [
        "registry:GIT".into(),
        "choco:vendor.app".into(),
        "registry:Notepad++".into(),
        "note".into(),
    ]
    .into();
    assert_eq!(
        packmesh::missing_packages(&desired, &installed),
        ["choco:note".into()].into()
    );
}

#[test]
fn chocolatey_id_length_is_bounded() {
    assert!(!Platform::Windows.supports(&format!("choco:{}", "a".repeat(101))));
}

const DATA: &str = r#"{
    "groups":{"tools":["firefox","ssh","git","aur:paru","flatpak:org.app.Valid","libc6:i386"]},
    "mappings":{"firefox":{"debian":"firefox-esr","ubuntu":"firefox"},
        "firefox-esr":{"debian":"not-recursive"},
        "ssh":{"arch":"openssh","debian":"openssh-client","ubuntu":"openssh-client"},
        "extra":{"debian":"git"}},
    "devices":{"pc":{"groups":["tools"],"include":["extra"],"exclude":["openssh-client","extra"]}}
}"#;
#[test]
fn shared_profile_resolves_once_and_respects_both_exclusion_forms() {
    let profile = Profiles::parse(DATA).unwrap();
    let names = |os| {
        profile
            .desired_for("pc", os)
            .unwrap()
            .into_iter()
            .collect::<Vec<_>>()
    };
    assert_eq!(
        names(Platform::Arch),
        [
            "aur:paru",
            "firefox",
            "flatpak:org.app.Valid",
            "git",
            "openssh"
        ]
    );
    assert_eq!(
        names(Platform::Debian),
        ["firefox-esr", "flatpak:org.app.Valid", "git", "libc6:i386"]
    );
    assert_eq!(
        names(Platform::Ubuntu),
        ["firefox", "flatpak:org.app.Valid", "git", "libc6:i386"]
    );
    let hidden =
        Profiles::parse(&DATA.replace("\"openssh-client\",\"extra\"", "\"firefox\",\"extra\""))
            .unwrap();
    assert!(
        !hidden
            .desired_for("pc", Platform::Debian)
            .unwrap()
            .contains("firefox-esr")
    );
}
#[test]
fn validate_targets_and_package_names() {
    for invalid in [
        "apt:vim",
        "aur:paru",
        "flatpak:org.app.Valid",
        "--help",
        "a*",
        "x/unstable",
        "../tool",
        "foo=1",
        "X11",
        "a",
        "libc6:",
        "git:amd64:i386",
    ] {
        assert!(!valid_apt_name(invalid), "{invalid}");
        assert!(Profiles::parse(&DATA.replace("not-recursive", invalid)).is_err());
    }
    assert!(Profiles::parse(&DATA.replace("ubuntu", "other")).is_err());
    assert!(Profiles::parse(&DATA.replace("\"ssh\":{", "\"aur:ssh\":{")).is_err());
    assert!(Profiles::parse(&DATA.replace("\"openssh\"", "\"libc6:i386\"")).is_err());
    assert!(valid_apt_name("libstdc++6:amd64"));
}
#[test]
fn detects_family_without_executing_os_release() {
    for (input, platform) in [
        ("ID=debian", Platform::Debian),
        ("ID=ubuntu\nID_LIKE=debian", Platform::Ubuntu),
        ("ID=linuxmint\nID_LIKE=\"ubuntu debian\"", Platform::Ubuntu),
        ("ID=raspbian\nID_LIKE=debian", Platform::Debian),
        ("ID=cachyos\nID_LIKE=arch", Platform::Arch),
    ] {
        assert_eq!(Platform::from_release(input).unwrap(), platform);
    }
}
#[test]
fn native_apt_suffix_matches_inventory_and_exclusions() {
    let p=Profiles::parse(r#"{"groups":{"g":["base","libc6:i386","git:amd64","ssh"]},"devices":{"pc":{"groups":["g"],"exclude":["git","openssh-client:amd64"]}},"mappings":{"base":{"debian":"libc6:amd64"},"ssh":{"debian":"openssh-client"}}}"#).unwrap();
    assert_eq!(
        p.desired_for("pc", Platform::Debian)
            .unwrap()
            .into_iter()
            .collect::<Vec<_>>(),
        ["libc6", "libc6:i386"]
    );
}
#[test]
fn reject_unknown_platforms_before_privileged_actions() {
    for input in [
        "",
        "ID=fedora",
        "ID_LIKE=arch",
        "ID=\"arch",
        "ID=arch\nID=debian",
    ] {
        assert!(Platform::from_release(input).is_err());
    }
}
