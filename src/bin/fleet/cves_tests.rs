use super::*;

#[test]
fn versions_follow_dpkg() {
    for (a, b) in [
        ("1.0~rc1-1", "1.0-1"),
        ("1.0-1", "1.0-1+deb13u1"),
        ("1.0-1+b1", "1.0-1+deb13u1"),
        ("1.9-1", "1.10-1"),
        ("9.9-9", "1:0.1-1"),
        ("1.0-1~deb12u1", "1.0-1"),
        ("6.8.0-35.35", "6.8.0-100.100"),
        ("1.0-1ubuntu1", "1.0-1ubuntu1.1"),
        ("1.0", "1.0-1"),
        ("1.0a", "1.0+"),
        ("2.4.5+dfsg1-1", "2.4.5+dfsg1-1ubuntu0.1~esm1"),
    ] {
        assert_eq!(compare(a, b), Ordering::Less, "{a} {b}");
        assert_eq!(compare(b, a), Ordering::Greater, "{b} {a}");
    }
    for (a, b) in [("1.0-1", "0:1.0-1"), ("1.01", "1.1"), ("1.0-0", "1.0")] {
        assert_eq!(compare(a, b), Ordering::Equal, "{a} {b}");
    }
}

#[test]
fn only_known_original_releases_are_checked() {
    let debian = |os| release(Platform::Debian, os);
    let ubuntu = |os| release(Platform::Ubuntu, os);
    assert_eq!(debian("Debian GNU/Linux 13 (trixie)"), Some("trixie"));
    assert_eq!(debian("Debian GNU/Linux forky/sid"), Some("forky"));
    assert_eq!(debian("Debian GNU/Linux 9 (stretch)"), None);
    assert_eq!(debian("LMDE 7 (trixie)"), None);
    assert_eq!(ubuntu("Ubuntu 24.04.3 LTS"), Some("noble"));
    assert_eq!(ubuntu("Ubuntu 23.04"), None);
    assert_eq!(ubuntu("Linux Mint 22"), None);
    assert_eq!(release(Platform::Arch, "Arch Linux"), None);
}

const TRACKER: &str = r#"{"openssl":{
    "CVE-2026-0001":{"description":"a","releases":{
        "trixie":{"status":"resolved","urgency":"not yet assigned","fixed_version":"3.5.1-1+deb13u2","repositories":{}},
        "bookworm":{"status":"open","urgency":"high"}}},
    "CVE-2026-0002":{"releases":{"trixie":{"status":"open","urgency":"medium"}}},
    "CVE-2026-0003":{"releases":{"trixie":{"status":"open","urgency":"unimportant"}}},
    "CVE-2026-0004":{"releases":{"trixie":{"status":"resolved","urgency":"low","fixed_version":"0"}}},
    "CVE-2026-0005":{"releases":{"trixie":{"status":"undetermined","urgency":"low"}}},
    "TEMP-0000000-ABCDEF":{"releases":{"trixie":{"status":"open","urgency":"low"}}}},
  "linux":{"CVE-2026-0006":{"releases":{"trixie":{"status":"resolved","urgency":"low","fixed_version":"6.12.9-2"}}}}}"#;

fn package(name: &str, version: &str, origin: Option<(&str, &str)>) -> InstalledPackage {
    let mut row = json!({"name":name,"version":version,"source":"apt","dependency":false});
    if let Some((name, version)) = origin {
        row["origin"] = json!({"name":name,"version":version});
    }
    serde_json::from_value(row).unwrap()
}

#[test]
fn debian_packages_match_by_source_and_share_details() {
    let mut feeds = debian(TRACKER.as_bytes(), &["trixie", "bookworm"]).unwrap();
    assert_eq!(feeds["bookworm"]["openssl"].len(), 1);
    let flaws = feeds.remove("trixie").unwrap();
    assert_eq!(flaws["openssl"].len(), 2);
    let kernel = Some(("linux-signed-amd64", "6.12.9+1"));
    let mut items = [
        package(
            "libssl3t64",
            "3.5.1-1+deb13u1",
            Some(("openssl", "3.5.1-1+deb13u1")),
        ),
        package("openssl", "3.5.1-1+deb13u1", None),
        package("linux-image-6.12.9-amd64", "6.12.9-1", kernel),
        package("linux-base", "4.12", None),
        package("linux-libc-dev", "6.12.8-1", Some(("linux", "6.12.8-1"))),
    ];
    assert_eq!(annotate(&mut items, &flaws), Some(3));
    assert_eq!(items[0].vulnerable, Some(true));
    assert!(items[0].advisories.is_none(), "details are listed once");
    assert_eq!(
        json!(items[1])["advisories"],
        json!([
            {"cve":"CVE-2026-0001","severity":"Unknown","fixed":"3.5.1-1+deb13u2"},
            {"cve":"CVE-2026-0002","severity":"Medium"}
        ])
    );
    assert_eq!(json!(items[2])["advisories"][0]["fixed"], "6.12.9-2");
    assert!(items[3].vulnerable.is_none());
    assert!(items[4].vulnerable.is_none(), "headers are not a kernel");
    assert!(debian(&TRACKER.as_bytes()[..400], &["trixie"]).is_err());
}

const OVAL: &str = r#"<oval_definitions>
    <definition id="oval:com.ubuntu.noble:def:1" class="vulnerability" version="1">
        <title>CVE-2026-0001 on Ubuntu 24.04 LTS (noble) - critical</title>
        <description>curl source package in noble, might be affected and may need fixing.
          <severity>Critical</severity>
          <criterion test_ref="t" comment="curl source package in noble, is affected and has been fixed (note: '8.5.0-2ubuntu10.9')." />
          <criterion test_ref="t" comment="curl source package in esm-apps/noble, might be affected and may need fixing." />
          <criterion test_ref="t" comment="Is kernel 'linux' running?" />
          <criterion test_ref="t" comment="'linux-hwe-6.11' kernel in noble was vulnerable but has been fixed (note: '6.11.0-20.20')." />
    </definition>
    <definition id="oval:com.ubuntu.noble:def:2" class="vulnerability" version="1">
        <title>CVE-2026-0002 on Ubuntu 24.04 LTS (noble) - negligible</title>
          <severity>Negligible</severity>
          <criterion test_ref="t" comment="curl source package in noble, might be affected and may need fixing." />
          <criterion test_ref="t" comment="vim source package in noble, is something new." />
    </definition>
</oval_definitions>
"#;

#[test]
fn ubuntu_lists_fixed_and_open_vulnerabilities_with_priorities() {
    let flaws = ubuntu(OVAL.as_bytes()).unwrap();
    assert!(
        !flaws.contains_key("vim"),
        "an unknown state is not a vulnerability"
    );
    let signed = Some(("linux-signed-hwe-6.11", "6.11.0-19.19"));
    let check = |version: &str| {
        let mut items = [
            package("curl", version, None),
            package("linux-image-6.11.0-19-generic", "6.11.0-19.19", signed),
        ];
        assert_eq!(annotate(&mut items, &flaws), Some(2));
        assert_eq!(json!(items[1])["advisories"][0]["severity"], "Critical");
        json!(items[0])["advisories"].clone()
    };
    let low = json!({"cve":"CVE-2026-0002","severity":"Low"});
    assert_eq!(
        check("8.5.0-2ubuntu10.8"),
        json!([{"cve":"CVE-2026-0001","severity":"Critical","fixed":"8.5.0-2ubuntu10.9"}, low])
    );
    // The archive has the fix, so the open entry for Ubuntu Pro does not count.
    assert_eq!(check("8.5.0-2ubuntu10.9"), json!([low]));
    assert!(ubuntu(&OVAL.as_bytes()[..OVAL.len() - 30]).is_err());
}

#[test]
fn a_kernel_without_a_fix_is_vulnerable() {
    // CVE-2026-0001 only asks whether 'linux' runs, and has a fix for 'linux-hwe-6.11'.
    let flaws = ubuntu(OVAL.as_bytes()).unwrap();
    assert_eq!(flaws["linux"].len(), 1);
    assert_eq!(flaws["linux"][0].fixed, None);
    assert_eq!(flaws["linux-hwe-6.11"].len(), 1);
    let signed = Some(("linux-signed", "6.8.0-1.1"));
    let mut items = [package("linux-image-6.8.0-1-generic", "6.8.0-1.1", signed)];
    assert_eq!(annotate(&mut items, &flaws), Some(1));
}

fn flaw(cve: &str, fixed: Option<&str>) -> Flaw {
    Flaw {
        cve: cve.into(),
        severity: "Low",
        fixed: fixed.map(Box::from),
    }
}

#[test]
fn a_fix_for_ubuntu_pro_counts_only_for_its_builds() {
    let archive = "10.1.61-0ubuntu1~24.04.2";
    let both = [
        flaw("CVE-2026-0001", Some("10.1.16-1ubuntu0.1~esm2")),
        flaw("CVE-2026-0001", Some(archive)),
    ];
    assert!(open(&both, "10.1.16-1ubuntu0.1~esm2").is_empty());
    assert!(open(&both, archive).is_empty());
    for version in ["10.1.16-1", "10.1.16-1ubuntu0.1~esm1", "10.1.16-1ubuntu1"] {
        let found = open(&both, version);
        assert_eq!(found.len(), 1, "{version}");
        assert_eq!(found[0].fixed.as_deref(), Some(archive));
    }
    // The feed can repeat an entry. Without a fix in the archive any newer version is fine.
    let repeated = || flaw("CVE-2026-0002", Some("1.9.0-2ubuntu0.1~esm2"));
    let only_esm = [repeated(), repeated(), repeated()];
    assert!(open(&only_esm, "1.9.1-1").is_empty());
    assert_eq!(open(&only_esm, "1.9.0-2").len(), 1);
}

#[test]
fn fixable_and_severe_vulnerabilities_come_first() {
    let mut flaws = [
        flaw("CVE-2026-0001", None),
        flaw("CVE-2026-0002", None),
        flaw("CVE-2026-0003", Some("2")),
    ];
    flaws[1].severity = "Critical";
    let order: Vec<_> = open(&flaws, "1")
        .iter()
        .map(|f| f.cve.to_string())
        .collect();
    assert_eq!(order, ["CVE-2026-0003", "CVE-2026-0002", "CVE-2026-0001"]);
}

#[test]
fn one_report_cannot_multiply_the_data() {
    let list = |n: usize| {
        (0..n)
            .map(|i| flaw(&format!("CVE-2026-{i:05}"), None))
            .collect()
    };
    let flaws = Flaws::from([("linux".into(), list(10_000)), ("vim".into(), list(1))]);
    let report = |kernels: usize| -> Vec<_> {
        (0..kernels)
            .map(|i| package(&format!("k{i}"), "1", Some(("linux", &format!("0~{i}")))))
            .chain([package("vim", "1", None)])
            .collect()
    };
    let mut items = report(10);
    assert_eq!(annotate(&mut items, &flaws), Some(11));
    let listed = |items: &[InstalledPackage]| {
        let lists = items.iter().filter_map(|i| i.advisories.as_ref());
        lists.map(Vec::len).sum::<usize>()
    };
    assert_eq!(listed(&items), 30_000);
    assert!(
        items.last().unwrap().advisories.is_some(),
        "the smallest first"
    );
    let mut items = report(200);
    assert_eq!(annotate(&mut items, &flaws), None);
    assert_eq!(listed(&items), 0);
}

/// Downloads the real data as the server does and prints the memory use:
/// cargo test --release -- --ignored --nocapture real_download
#[tokio::test]
#[ignore]
async fn real_download() {
    let memory = || {
        let status = std::fs::read_to_string("/proc/self/status").unwrap();
        let lines = status
            .lines()
            .filter(|l| l.starts_with("VmHWM") || l.starts_with("VmRSS"));
        lines.collect::<Vec<_>>().join(" ")
    };
    let http = reqwest::Client::builder().timeout(Duration::from_secs(300));
    let source = Source {
        http: http.build().unwrap(),
        base: None,
    };
    let started = Instant::now();
    let debian = source.debian(DEBIAN.to_vec()).await.unwrap();
    println!("debian {:?} {}", started.elapsed(), memory());
    let mut held = vec![debian];
    for (_, release) in UBUNTU {
        let started = Instant::now();
        match source.ubuntu(release).await {
            Ok(flaws) => held.push(flaws),
            Err(e) => println!("{release}: {e}"),
        }
        println!("{release} {:?} {}", started.elapsed(), memory());
    }
}

/// Run with real files: CVE_DEBIAN=json CVE_UBUNTU=xml.bz2 CVE_PACKAGES=dir cargo test -- --ignored real_data
#[test]
#[ignore]
fn real_data() {
    let load = |file: &str| -> Vec<InstalledPackage> {
        let dir = env::var("CVE_PACKAGES").unwrap();
        let text = std::fs::read_to_string(format!("{dir}/{file}")).unwrap();
        text.lines()
            .filter_map(|line| line.strip_prefix("install ok installed\t"))
            .map(|line| {
                let f: Vec<_> = line.split('\t').collect();
                package(f[0], f[2], Some((f[3], f[4])))
            })
            .collect()
    };
    let show = |file: &str, flaws: &Flaws| {
        let mut items = load(file);
        let started = Instant::now();
        let count = annotate(&mut items, flaws).unwrap();
        println!(
            "== {file}: {count} of {} vulnerable, {:?}",
            items.len(),
            started.elapsed()
        );
        println!("report {} bytes", json!(items).to_string().len());
        for item in items.iter().filter(|i| i.advisories.is_some()) {
            let list = item.advisories.as_ref().unwrap();
            let fixed = list.iter().filter(|a| a.fixed.is_some()).count();
            let mut levels: BTreeMap<&str, usize> = BTreeMap::new();
            for a in list {
                *levels.entry(&a.severity).or_default() += 1;
            }
            println!(
                "{} {}: {} ({fixed} fixed) {levels:?}",
                item.name,
                item.version,
                list.len()
            );
        }
    };
    let started = Instant::now();
    let file = std::fs::File::open(env::var("CVE_DEBIAN").unwrap()).unwrap();
    let feeds = debian(file, &["trixie", "bookworm"]).unwrap();
    println!("debian {:?}", started.elapsed());
    show("pk-debian-13.txt", &feeds["trixie"]);
    show("pk-debian-12.txt", &feeds["bookworm"]);
    let started = Instant::now();
    let file = std::fs::File::open(env::var("CVE_UBUNTU").unwrap()).unwrap();
    let flaws = ubuntu(bzip2::read::MultiBzDecoder::new(file)).unwrap();
    println!("ubuntu {:?}, {} sources", started.elapsed(), flaws.len());
    show("pk-ubuntu-24.04.txt", &flaws);
}
