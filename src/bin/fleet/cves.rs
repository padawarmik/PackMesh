//! Known vulnerabilities of Debian and Ubuntu packages. The server downloads the public data of
//! both distributions and compares it with the reported source packages, so no inventory
//! leaves the server. The data stays in memory only.
use super::*;
use std::cmp::Ordering;
use std::collections::{BTreeMap, HashMap};
use std::io::{BufRead, BufReader, Read};
use std::sync::RwLock;
use std::time::{Duration, Instant};

const REFRESH: Duration = Duration::from_secs(12 * 3600);
const RETRY: Duration = Duration::from_secs(15 * 60);
/// Older data would hide new vulnerabilities, so the result becomes unknown instead.
const EXPIRES: Duration = Duration::from_secs(7 * 86400);
const MAX_DOWNLOAD: usize = 64 * 1024 * 1024;
const MAX_UNPACKED: u64 = 2 * 1024 * 1024 * 1024;
const MAX_LINE: u64 = 1024 * 1024;
/// Limits for one report. Real systems stay far below the first one.
const MAX_COMPARED: usize = 1_000_000;
const MAX_ADVISORIES: usize = 30_000;

const DEBIAN: &[&str] = &["bookworm", "trixie", "forky"];
const UBUNTU: &[(&str, &str)] = &[
    ("20.04", "focal"),
    ("22.04", "jammy"),
    ("24.04", "noble"),
    ("25.10", "questing"),
    ("26.04", "resolute"),
    ("26.10", "stonking"),
];

#[derive(Debug, PartialEq)]
pub(super) struct Flaw {
    /// Shared, because one vulnerability can affect dozens of kernels.
    cve: Arc<str>,
    severity: &'static str,
    fixed: Option<Box<str>>,
}
/// Vulnerabilities by source package.
pub(super) type Flaws = HashMap<String, Vec<Flaw>>;

#[derive(Default)]
pub(super) struct Cves(RwLock<HashMap<&'static str, (Instant, Arc<Flaws>)>>);

impl Cves {
    pub(super) fn get(&self, platform: Platform, os: &str) -> Option<Arc<Flaws>> {
        let release = release(platform, os)?;
        let feeds = self.0.read().ok()?;
        let (loaded, flaws) = feeds.get(release)?;
        (loaded.elapsed() < EXPIRES).then(|| flaws.clone())
    }
}

/// Derivatives have other packages under the same names, so only the originals count.
fn release(platform: Platform, os: &str) -> Option<&'static str> {
    match platform {
        Platform::Debian if os.starts_with("Debian ") => DEBIAN
            .iter()
            // Testing calls itself "forky/sid" until its release.
            .find(|name| os.contains(**name))
            .copied(),
        Platform::Ubuntu => {
            let version = os.strip_prefix("Ubuntu ")?;
            UBUNTU
                .iter()
                .find(|(number, _)| version.starts_with(number))
                .map(|(_, name)| *name)
        }
        _ => None,
    }
}

/// The order of Debian versions, as in `dpkg --compare-versions`.
fn compare(a: &str, b: &str) -> Ordering {
    fn split(version: &str) -> (u64, &str, &str) {
        let (epoch, rest) = version.split_once(':').unwrap_or(("0", version));
        let (upstream, revision) = rest.rsplit_once('-').unwrap_or((rest, ""));
        (epoch.parse().unwrap_or(0), upstream, revision)
    }
    fn order(byte: Option<&u8>) -> i32 {
        match byte {
            Some(b'~') => -1,
            None => 0,
            Some(c) if c.is_ascii_digit() => 0,
            Some(c) if c.is_ascii_alphabetic() => i32::from(*c),
            Some(c) => i32::from(*c) + 256,
        }
    }
    fn number(text: &mut &[u8]) -> (usize, Vec<u8>) {
        let end = text
            .iter()
            .position(|c| !c.is_ascii_digit())
            .unwrap_or(text.len());
        let digits: Vec<u8> = text[..end]
            .iter()
            .copied()
            .skip_while(|c| *c == b'0')
            .collect();
        *text = &text[end..];
        (digits.len(), digits)
    }
    fn part(a: &str, b: &str) -> Ordering {
        let (mut a, mut b) = (a.as_bytes(), b.as_bytes());
        while !a.is_empty() || !b.is_empty() {
            let text = |s: &[u8]| s.first().is_some_and(|c| !c.is_ascii_digit());
            while text(a) || text(b) {
                let result = order(a.first()).cmp(&order(b.first()));
                if result.is_ne() {
                    return result;
                }
                a = a.get(1..).unwrap_or_default();
                b = b.get(1..).unwrap_or_default();
            }
            let result = number(&mut a).cmp(&number(&mut b));
            if result.is_ne() {
                return result;
            }
        }
        Ordering::Equal
    }
    let (a, b) = (split(a), split(b));
    a.0.cmp(&b.0)
        .then_with(|| part(a.1, b.1))
        .then_with(|| part(a.2, b.2))
}

/// Signed kernels are built from a separate source package, but the data names the original.
fn unsigned(source: &str) -> Option<String> {
    let rest = source.strip_prefix("linux-signed")?;
    Some(format!(
        "linux{}",
        rest.strip_suffix("-amd64").unwrap_or(rest)
    ))
}

/// Built from the kernel source, but without the kernel. Compilers install linux-libc-dev, also
/// where another kernel runs, or none.
fn only_headers(name: &str) -> bool {
    let parts = [
        "-libc-dev",
        "-headers",
        "-tools",
        "-kbuild",
        "-perf",
        "-cpupower",
        "-doc",
        "-source",
    ];
    name == "bpftool"
        || (name.starts_with("linux-") && parts.iter().any(|part| name.contains(part)))
}

/// Marks vulnerable packages and returns their number. Packages built from the same source
/// share its vulnerabilities, so only one of them lists the details. The report comes from a
/// device, so the work and the result are limited: `None` means too many to compare.
pub(super) fn annotate(items: &mut [InstalledPackage], flaws: &Flaws) -> Option<u32> {
    let mut sources: BTreeMap<(String, String), Vec<usize>> = BTreeMap::new();
    for (i, item) in items.iter().enumerate() {
        if item.source != "apt" || only_headers(&item.name) {
            continue;
        }
        let name = item.name.split(':').next().unwrap_or_default();
        let (name, version) = match &item.origin {
            Some(origin) => match unsigned(&origin.name) {
                Some(kernel) => (kernel, &item.version),
                None => (origin.name.clone(), &origin.version),
            },
            None => (name.to_owned(), &item.version),
        };
        sources.entry((name, version.clone())).or_default().push(i);
    }
    let entries = |source: &String| flaws.get(source).map_or(0, Vec::len);
    if sources
        .keys()
        .map(|(source, _)| entries(source))
        .sum::<usize>()
        > MAX_COMPARED
    {
        return None;
    }
    let mut affected: Vec<_> = sources
        .into_iter()
        .map(|((source, version), packages)| {
            let found = open(flaws.get(&source).map_or(&[], Vec::as_slice), &version);
            (source, packages, found)
        })
        .filter(|(_, _, found)| !found.is_empty())
        .collect();
    // An abandoned kernel can have over ten thousand entries. It must not displace the rest.
    affected.sort_by_key(|(_, _, found)| found.len());
    let mut count = 0;
    let mut room = MAX_ADVISORIES;
    for (source, packages, found) in affected {
        count += packages.len() as u32;
        let main = packages
            .iter()
            .copied()
            .min_by_key(|i| (items[*i].name != source, items[*i].name.len(), *i));
        for i in packages {
            items[i].vulnerable = Some(true);
        }
        if let Some(i) = main
            && room > 0
        {
            let details = found.iter().take(room).map(|flaw| Advisory {
                cve: flaw.cve.to_string(),
                severity: flaw.severity.into(),
                fixed: flaw.fixed.as_deref().map(str::to_owned),
            });
            items[i].advisories = Some(details.collect());
            room = room.saturating_sub(found.len());
        }
    }
    Some(count)
}

/// Vulnerabilities of this version, each once. Those with a fix come first, then the most
/// severe, so that a limit cuts off the least useful ones.
fn open<'a>(flaws: &'a [Flaw], version: &str) -> Vec<&'a Flaw> {
    let mut entries: BTreeMap<&str, Vec<&Flaw>> = BTreeMap::new();
    for flaw in flaws {
        entries.entry(&flaw.cve).or_default().push(flaw);
    }
    let esm = |version: &str| version.contains("esm");
    let mut found: Vec<_> = entries
        .into_values()
        .filter_map(|same| {
            // The archive and Ubuntu Pro (ESM) have separate entries. One with a fix says
            // more, and with two fixes the one for ESM applies only to an ESM build.
            let fixes: Vec<_> = same
                .iter()
                .filter_map(|flaw| Some((*flaw, flaw.fixed.as_deref()?)))
                .collect();
            let archive = fixes.iter().find(|(_, fixed)| !esm(fixed));
            let closed = fixes.iter().any(|(_, fixed)| {
                compare(version, fixed).is_ge()
                    && (archive.is_none() || !esm(fixed) || esm(version))
            });
            if closed {
                return None;
            }
            Some(archive.or(fixes.first()).map_or(same[0], |(flaw, _)| *flaw))
        })
        .collect();
    let levels = ["Critical", "High", "Medium", "Low"];
    found.sort_by_key(|flaw| {
        let level = levels.iter().position(|level| *level == flaw.severity);
        (flaw.fixed.is_none(), level.unwrap_or(levels.len()))
    });
    found
}

#[derive(Deserialize)]
struct Tracked {
    #[serde(default)]
    releases: HashMap<String, Outcome>,
}
#[derive(Deserialize)]
struct Outcome {
    status: String,
    #[serde(default)]
    urgency: String,
    fixed_version: Option<String>,
}

/// Keeps one source package at a time in memory: the whole document has over 100 MB.
struct Tracker<'a>(&'a mut HashMap<&'static str, Flaws>);
impl<'de> serde::de::Visitor<'de> for Tracker<'_> {
    type Value = ();
    fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str("source packages")
    }
    fn visit_map<A: serde::de::MapAccess<'de>>(self, mut map: A) -> Result<(), A::Error> {
        while let Some((source, tracked)) = map.next_entry::<String, HashMap<String, Tracked>>()? {
            for (cve, entry) in tracked {
                if !valid_cve(&cve) {
                    continue;
                }
                let cve: Arc<str> = cve.into();
                for (release, state) in entry.releases {
                    let Some(flaws) = self.0.get_mut(&*release) else {
                        continue;
                    };
                    let fixed = match (&*state.status, state.fixed_version) {
                        // Debian does not treat these as security problems.
                        _ if state.urgency == "unimportant" => continue,
                        ("open", _) => None,
                        // "0" means that this release never was vulnerable.
                        ("resolved", Some(version)) if version != "0" && valid_fix(&version) => {
                            Some(version.into())
                        }
                        _ => continue,
                    };
                    let severity = match &*state.urgency {
                        "high" => "High",
                        "medium" => "Medium",
                        "low" => "Low",
                        _ => "Unknown",
                    };
                    flaws.entry(source.clone()).or_default().push(Flaw {
                        cve: cve.clone(),
                        severity,
                        fixed,
                    });
                }
            }
        }
        Ok(())
    }
}

fn debian(
    input: impl Read,
    releases: &[&'static str],
) -> crate::Result<HashMap<&'static str, Flaws>> {
    use serde::Deserializer;
    let mut feeds = releases.iter().map(|r| (*r, Flaws::new())).collect();
    let mut json = serde_json::Deserializer::from_reader(BufReader::new(input));
    json.deserialize_map(Tracker(&mut feeds))?;
    json.end()?;
    Ok(feeds)
}

/// Canonical's OVAL file has one element per line. The comment of each criterion names the
/// source package and the version with the fix. A kernel without a fix has only the test
/// whether it is running.
fn ubuntu(input: impl Read) -> crate::Result<Flaws> {
    fn between<'a>(line: &'a str, start: &str, end: &str) -> Option<&'a str> {
        let rest = &line[line.find(start)? + start.len()..];
        Some(&rest[..rest.find(end)?])
    }
    let mut flaws = Flaws::new();
    let mut cve: Option<Arc<str>> = None;
    let mut severity = "Unknown";
    // Kernels named in this definition, and whether it has their fix.
    let mut kernels: HashMap<String, bool> = HashMap::new();
    let mut complete = false;
    let mut input = BufReader::with_capacity(1 << 16, input);
    let mut bytes = Vec::new();
    loop {
        bytes.clear();
        let read = input
            .by_ref()
            .take(MAX_LINE)
            .read_until(b'\n', &mut bytes)?;
        if read == 0 {
            break;
        }
        if read as u64 == MAX_LINE {
            return Err("line too long".into());
        }
        let line = String::from_utf8_lossy(&bytes);
        let line = line.trim();
        if line.starts_with("<definition ") {
            cve = None;
            severity = "Unknown";
            kernels.clear();
        } else if line == "</definition>" {
            let open = kernels.drain().filter(|(_, fixed)| !fixed);
            for (source, _) in open {
                if let Some(cve) = &cve {
                    flaws.entry(source).or_default().push(Flaw {
                        cve: cve.clone(),
                        severity,
                        fixed: None,
                    });
                }
            }
        } else if let Some(title) = line.strip_prefix("<title>") {
            cve = title
                .split(' ')
                .next()
                .filter(|id| valid_cve(id))
                .map(Arc::from);
        } else if let Some(level) = between(line, "<severity>", "<") {
            severity = match level {
                "Critical" => "Critical",
                "High" => "High",
                "Medium" => "Medium",
                "Low" | "Negligible" => "Low",
                _ => "Unknown",
            };
        } else if let Some(kernel) = between(line, "comment=\"Is kernel '", "' running?") {
            kernels.entry(kernel.to_owned()).or_default();
        } else if line.starts_with("<criterion ")
            && let Some(cve) = &cve
            && let Some(comment) = between(line, "comment=\"", "\"")
            && let Some(source) = comment
                .split_once(" source package in ")
                .map(|(name, _)| name)
                .or_else(|| between(comment, "'", "' kernel in "))
        {
            if comment.starts_with('\'') {
                kernels.insert(source.to_owned(), true);
            }
            let fixed: Option<Box<str>> =
                between(comment, "has been fixed (note: '", "'").map(Box::from);
            // Never turn a fix of an unknown form into a vulnerability without one.
            if fixed.as_deref().is_some_and(|v| !valid_fix(v))
                || (fixed.is_none() && !comment.contains("may need fixing"))
            {
                continue;
            }
            flaws.entry(source.to_owned()).or_default().push(Flaw {
                cve: cve.clone(),
                severity,
                fixed,
            });
        } else if line == "</oval_definitions>" {
            complete = true;
        }
    }
    if !complete {
        return Err("incomplete OVAL file".into());
    }
    Ok(flaws)
}

struct Source {
    http: reqwest::Client,
    /// Tests only.
    base: Option<String>,
}
impl Source {
    async fn get(&self, url: &str, name: &str) -> crate::Result<(Vec<u8>, bool)> {
        let url = match &self.base {
            Some(base) => format!("{base}/{name}"),
            None => url.to_owned(),
        };
        let mut reply = self
            .http
            .get(url)
            .header(header::ACCEPT_ENCODING, "gzip")
            .send()
            .await?
            .error_for_status()?;
        let gzip = reply
            .headers()
            .get(header::CONTENT_ENCODING)
            .is_some_and(|v| v == "gzip");
        let mut body = Vec::new();
        while let Some(chunk) = reply.chunk().await? {
            if body.len() + chunk.len() > MAX_DOWNLOAD {
                return Err("download too large".into());
            }
            body.extend_from_slice(&chunk);
        }
        Ok((body, gzip))
    }

    async fn debian(
        &self,
        releases: Vec<&'static str>,
    ) -> crate::Result<HashMap<&'static str, Flaws>> {
        let url = "https://security-tracker.debian.org/tracker/data/json";
        let (body, gzip) = self.get(url, "debian").await?;
        parse(move || {
            let raw: Box<dyn Read> = if gzip {
                Box::new(flate2::read::MultiGzDecoder::new(&*body))
            } else {
                Box::new(&*body)
            };
            debian(raw.take(MAX_UNPACKED), &releases)
        })
        .await
    }

    async fn ubuntu(&self, release: &'static str) -> crate::Result<HashMap<&'static str, Flaws>> {
        let url = format!(
            "https://security-metadata.canonical.com/oval/com.ubuntu.{release}.cve.oval.xml.bz2"
        );
        let (body, _) = self.get(&url, release).await?;
        parse(move || {
            let raw = bzip2::read::MultiBzDecoder::new(&*body);
            Ok(HashMap::from([(release, ubuntu(raw.take(MAX_UNPACKED))?)]))
        })
        .await
    }
}

/// Unpacking takes seconds, so it must not block other requests.
async fn parse(
    work: impl FnOnce() -> crate::Result<HashMap<&'static str, Flaws>> + Send + 'static,
) -> crate::Result<HashMap<&'static str, Flaws>> {
    let feeds = tokio::task::spawn_blocking(move || work().map_err(|e| e.to_string())).await??;
    if feeds.values().any(HashMap::is_empty) {
        return Err("no vulnerabilities in the data".into());
    }
    Ok(feeds)
}

/// Releases of paired devices whose security checks are on.
async fn wanted(pool: &PgPool) -> sqlx::Result<Vec<(Platform, &'static str)>> {
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT DISTINCT platform, system_info->>'os' FROM device_access
         WHERE token_hash IS NOT NULL AND platform IN ('debian','ubuntu') AND system_info->>'os' IS NOT NULL
            AND coalesce(system_info->'security'->>'status','') NOT LIKE 'disabled%'",
    )
    .fetch_all(pool)
    .await?;
    let mut found: Vec<_> = rows
        .iter()
        .filter_map(|(platform, os)| {
            let platform = serde_json::from_value(json!(platform)).ok()?;
            Some((platform, release(platform, os)?))
        })
        .collect();
    found.sort_by_key(|(_, release)| *release);
    found.dedup_by_key(|(_, release)| *release);
    Ok(found)
}

pub(super) async fn run(pool: PgPool, cves: Arc<Cves>) {
    // For tests only. It replaces both sites and shortens the pause between checks.
    let base = env::var("PACKMESH_CVE_TEST_URL").ok();
    let test = base.is_some();
    let http = match reqwest::Client::builder()
        .timeout(Duration::from_secs(300))
        .build()
    {
        Ok(http) => http,
        Err(e) => return eprintln!("vulnerability data is unavailable: {e}"),
    };
    let source = Source { http, base };
    let mut next: HashMap<&'static str, Instant> = HashMap::new();
    loop {
        let due: Vec<_> = match wanted(&pool).await {
            Ok(list) => list
                .into_iter()
                .filter(|(_, release)| next.get(release).is_none_or(|at| *at <= Instant::now()))
                .collect(),
            Err(e) => {
                eprintln!("cannot check vulnerability data: {}", describe(&e));
                Vec::new()
            }
        };
        let (debian, ubuntu): (Vec<_>, Vec<_>) = due
            .into_iter()
            .partition(|(platform, _)| *platform == Platform::Debian);
        // One Debian document covers every release.
        let mut jobs: Vec<Vec<&'static str>> = ubuntu.iter().map(|(_, r)| vec![*r]).collect();
        let debian: Vec<_> = debian.iter().map(|(_, r)| *r).collect();
        if !debian.is_empty() {
            jobs.insert(0, debian.clone());
        }
        for releases in jobs {
            let result = if releases == debian {
                source.debian(releases.clone()).await
            } else {
                source.ubuntu(releases[0]).await
            };
            let pause = match result {
                Ok(feeds) => {
                    if let Ok(mut loaded) = cves.0.write() {
                        for (release, flaws) in feeds {
                            loaded.insert(release, (Instant::now(), Arc::new(flaws)));
                        }
                    }
                    REFRESH
                }
                Err(e) => {
                    let names = releases.join(", ");
                    eprintln!("cannot load vulnerability data for {names}: {e}");
                    if test { Duration::ZERO } else { RETRY }
                }
            };
            for release in releases {
                next.insert(release, Instant::now() + pause);
            }
        }
        tokio::time::sleep(Duration::from_secs(if test { 1 } else { 60 })).await;
    }
}

#[cfg(test)]
#[path = "cves_tests.rs"]
mod tests;
