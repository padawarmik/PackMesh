//! Push notifications through ntfy. Each check compares what is wrong now with what was
//! already sent, so an outage of ntfy or a restart neither loses nor repeats a message.
use super::*;
use reqwest::Url;
use std::collections::{BTreeMap, BTreeSet};
use std::time::{Duration, Instant};

const MAX_ITEMS: usize = 10;
/// ntfy turns messages over 4096 bytes into attachments.
const MAX_MESSAGE: usize = 3500;

pub(super) struct Ntfy {
    server: Url,
    topic: String,
    token: Option<String>,
    dashboard: String,
    interval: Duration,
    http: reqwest::Client,
}

/// Kind, device and item, as stored.
type Alert = (String, String, String);

struct Failure {
    reason: String,
    /// Only this message is at fault, so others may still get through.
    message: bool,
}

fn setting(name: &str) -> Option<String> {
    env::var(name).ok().filter(|value| !value.trim().is_empty())
}

/// The topic can work like a password, so errors never quote the URL.
fn target(url: &str) -> Option<(Url, String)> {
    let mut server = Url::parse(url.trim()).ok()?;
    let topic = server.path().strip_prefix('/')?.to_owned();
    if !matches!(server.scheme(), "http" | "https")
        || !server.username().is_empty()
        || server.password().is_some()
        || server.query().is_some()
        || server.fragment().is_some()
        || !(1..=64).contains(&topic.len())
        || !topic
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_".contains(&c))
    {
        return None;
    }
    server.set_path("/");
    Some((server, topic))
}

impl Ntfy {
    pub(super) fn load() -> crate::Result<Option<Self>> {
        let Some(url) = setting("PACKMESH_NTFY_URL") else {
            return Ok(None);
        };
        let (server, topic) = target(&url).ok_or(
            "invalid PACKMESH_NTFY_URL: expected a server and a topic, like https://ntfy.sh/topic",
        )?;
        // For tests only. It also shortens the quiet period after a start.
        let interval = match setting("PACKMESH_NTFY_TEST_INTERVAL") {
            Some(value) => value
                .parse()
                .ok()
                .filter(|seconds| (1..=3600).contains(seconds))
                .ok_or("invalid PACKMESH_NTFY_TEST_INTERVAL: expected 1 to 3600 seconds")?,
            None => 60,
        };
        Ok(Some(Self {
            server,
            topic,
            token: setting("PACKMESH_NTFY_TOKEN").map(|token| token.trim().into()),
            dashboard: setting("PACKMESH_PUBLIC_URL").unwrap_or_default(),
            interval: Duration::from_secs(interval),
            http: reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(10))
                .build()?,
        }))
    }

    async fn send(&self, message: &Message) -> Result<(), Failure> {
        let mut request = self.http.post(self.server.clone()).json(&json!({
            "topic": self.topic,
            "title": message.title,
            "message": message.text,
            "priority": message.priority,
            "tags": [message.tag],
            "click": format!("{}/{}", self.dashboard, message.page),
        }));
        if let Some(token) = &self.token {
            request = request.bearer_auth(token);
        }
        let status = match request.send().await {
            Ok(reply) => reply.status(),
            Err(e) => {
                return Err(Failure {
                    reason: e.without_url().to_string(),
                    message: false,
                });
            }
        };
        // Redirects are not followed, so they also mean that nothing was sent.
        if status.is_success() {
            return Ok(());
        }
        Err(Failure {
            reason: format!("ntfy answered {status}"),
            message: matches!(status, Status::BAD_REQUEST | Status::PAYLOAD_TOO_LARGE),
        })
    }
}

#[derive(Debug, PartialEq)]
struct Message {
    title: String,
    text: String,
    priority: u8,
    tag: &'static str,
    page: String,
}

fn list(items: &[&str]) -> String {
    let mut text = items
        .iter()
        .take(MAX_ITEMS)
        .map(|item| item.chars().take(200).collect())
        .collect::<Vec<String>>()
        .join("\n");
    let mut end = text.len().min(MAX_MESSAGE);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    text.truncate(end);
    if items.len() > MAX_ITEMS {
        text += &format!("\n+{} more", items.len() - MAX_ITEMS);
    }
    text
}

fn raised(kind: &str, device: &str, items: &[&str]) -> Message {
    let page = format!("#device/{device}");
    let (title, text, priority, page) = match kind {
        "offline" => (
            format!("{device} stopped reporting"),
            "No report within the expected time. The device may be off, or its agent may not work."
                .into(),
            3,
            page,
        ),
        "problem" => (
            format!("{device}: agent problems"),
            list(items),
            3,
            page + "/problems",
        ),
        "missing" => (
            format!("{device}: packages still missing"),
            list(items),
            3,
            page,
        ),
        "critical" => (
            format!("{device}: critical vulnerabilities"),
            list(items),
            4,
            format!("#security/{device}"),
        ),
        _ => (
            format!("System upgrade failed on {device}"),
            format!(
                "Rollout #{}. Devices that have not started are skipped.",
                items.join(", #")
            ),
            4,
            page,
        ),
    };
    Message {
        title,
        text,
        priority,
        tag: "warning",
        page,
    }
}

/// Only for conditions whose end is news. The others simply disappear.
fn cleared(kind: &str, device: &str) -> Option<Message> {
    let (title, text) = match kind {
        "offline" => (
            format!("{device} reports again"),
            "The device is back online.",
        ),
        "problem" => (
            format!("{device}: problems resolved"),
            "The latest report has no recurring problems.",
        ),
        _ => return None,
    };
    Some(Message {
        title,
        text: text.into(),
        priority: 2,
        tag: "white_check_mark",
        page: format!("#device/{device}"),
    })
}

/// Items by kind and device that are in `these` but not in `those`.
fn difference<'a>(
    these: &'a BTreeSet<Alert>,
    those: &'a BTreeSet<Alert>,
) -> BTreeMap<(&'a str, &'a str), Vec<&'a str>> {
    let mut groups = BTreeMap::<_, Vec<_>>::new();
    for (kind, device, item) in these.difference(those) {
        groups
            .entry((kind.as_str(), device.as_str()))
            .or_default()
            .push(item.as_str());
    }
    groups
}

/// Everything that is wrong now. A problem counts from its second occurrence: one failed
/// download is not worth a message. Only servers are expected to run all the time;
/// other computers may simply be off. After a failed security scan the vulnerabilities
/// already sent stay active: nothing is known. The same applies to Debian and Ubuntu while
/// the server has no vulnerability data, for example just after it starts. The source package
/// names a vulnerability there: the binary package with the details can change.
/// They have many critical vulnerabilities without a fix, which nobody can act on yet.
/// A package is missing for a day between two reports, so time spent switched off alone
/// does not count. Only Auto mode installs packages without anybody at the device. The mode
/// comes from the profile, because agents do not report it after a failed installation.
async fn active(pool: &PgPool) -> sqlx::Result<BTreeSet<Alert>> {
    let rows: Vec<Alert> = sqlx::query_as(
        "WITH paired AS (SELECT * FROM device_access WHERE token_hash IS NOT NULL),
         devices AS (
            SELECT d.key AS name, d.value AS profile FROM (SELECT profiles FROM profile_revisions ORDER BY revision DESC LIMIT 1) p,
                jsonb_each(p.profiles->'devices') d)
         SELECT 'offline', name, '' FROM paired
            WHERE last_seen < now() - interval '1 hour' AND name IN (SELECT name FROM devices WHERE profile->'groups' ? 'server')
         UNION SELECT 'problem', p.device, p.summary FROM agent_problems p JOIN paired a ON a.name=p.device
            WHERE p.count > 1 AND (a.last_seen IS NULL OR p.last_at >= a.last_seen)
         UNION SELECT 'missing', a.name, m.key FROM paired a, jsonb_each_text(a.missing_since) m
            WHERE a.name IN (SELECT name FROM devices WHERE profile->>'mode'='auto') AND extract(epoch FROM a.last_seen) - m.value::float8 >= 86400
         UNION SELECT 'critical', a.name, concat(v->>'cve', ' (', regexp_replace(regexp_replace(
                coalesce(item->'origin'->>'name', item->>'name'), '(:|-amd64$).*', ''), '^linux-signed', 'linux'), ')')
            FROM paired a,
            jsonb_array_elements(CASE jsonb_typeof(a.inventory) WHEN 'array' THEN a.inventory ELSE '[]' END) item,
            jsonb_array_elements(CASE jsonb_typeof(item->'advisories') WHEN 'array' THEN item->'advisories' ELSE '[]' END) v
            WHERE v->>'severity'='Critical' AND (item->>'source'<>'apt' OR v->>'fixed' IS NOT NULL)
         UNION SELECT 'critical', a.name, v->>'name' FROM paired a,
            jsonb_array_elements(CASE jsonb_typeof(a.system_info->'security'->'patches')
                WHEN 'array' THEN a.system_info->'security'->'patches' ELSE '[]' END) v
            WHERE v->>'severity'='Critical'
         UNION SELECT 'critical', n.device, n.item FROM notifications n JOIN paired a ON a.name=n.device
            WHERE n.kind='critical' AND a.system_info->>'vulnerable_packages' IS NULL
                AND coalesce(a.system_info->'security'->>'status','error')
                    NOT IN ('disabled','disabled_locally')
                AND (a.platform IN ('debian','ubuntu')
                    OR coalesce(a.system_info->'security'->>'status','error')
                        NOT IN ('partial','unsupported'))
         UNION SELECT 'rollout', name, rollout::text FROM rollout_targets
            WHERE state='failed' AND ends > extract(epoch FROM now())-86400",
    )
    .fetch_all(pool)
    .await?;
    Ok(rows.into_iter().collect())
}

async fn check(pool: &PgPool, ntfy: &Ntfy, settled: bool) -> sqlx::Result<()> {
    let known: BTreeSet<Alert> = sqlx::query_as("SELECT kind, device, item FROM notifications")
        .fetch_all(pool)
        .await?
        .into_iter()
        .collect();
    let active = active(pool).await?;
    // A condition can also end because access was revoked, the device was paired again or its
    // groups changed. Only a device that really reported gets a recovery message.
    let reporting: Vec<String> = sqlx::query_scalar(
        "SELECT name FROM device_access WHERE token_hash IS NOT NULL AND last_seen >= now()-interval '1 hour'",
    )
    .fetch_all(pool)
    .await?;
    for ((kind, device), items) in difference(&active, &known) {
        // After an outage of this server every device looks silent. Let them report first.
        if kind == "offline" && !settled {
            continue;
        }
        if let Err(e) = ntfy.send(&raised(kind, device, &items)).await {
            eprintln!("could not send a notification: {}", e.reason);
            if e.message {
                continue;
            }
            return Ok(());
        }
        sqlx::query(
            "INSERT INTO notifications(kind,device,item) SELECT $1,$2,unnest($3::text[]) ON CONFLICT DO NOTHING",
        )
        .bind(kind)
        .bind(device)
        .bind(&items)
        .execute(pool)
        .await?;
    }
    for ((kind, device), items) in difference(&known, &active) {
        let remains = active.iter().any(|(k, d, _)| k == kind && d == device);
        if !remains
            && reporting.iter().any(|name| name == device)
            && let Some(message) = cleared(kind, device)
            && let Err(e) = ntfy.send(&message).await
        {
            eprintln!("could not send a notification: {}", e.reason);
            if e.message {
                continue;
            }
            return Ok(());
        }
        sqlx::query("DELETE FROM notifications WHERE kind=$1 AND device=$2 AND item=ANY($3)")
            .bind(kind)
            .bind(device)
            .bind(&items)
            .execute(pool)
            .await?;
    }
    Ok(())
}

pub(super) async fn run(pool: PgPool, ntfy: Arc<Ntfy>) {
    let start = Instant::now();
    loop {
        // Half an hour, twice the time between reports.
        let settled = start.elapsed() >= ntfy.interval * 30;
        if let Err(e) = check(&pool, &ntfy, settled).await {
            db(e);
        }
        tokio::time::sleep(ntfy.interval).await;
    }
}

pub(super) async fn test(
    State(f): State<Fleet>,
    axum::Extension(user): axum::Extension<oidc::User>,
) -> Api<Status> {
    let ntfy = f.ntfy.as_ref().ok_or(Status::NOT_FOUND)?;
    let message = Message {
        title: "PackMesh test".into(),
        text: format!(
            "Notifications work. Sent by {}.",
            user.name.as_deref().unwrap_or(&user.subject)
        ),
        priority: 3,
        tag: "bell",
        page: String::new(),
    };
    ntfy.send(&message).await.map_err(|e| {
        eprintln!("could not send a test notification: {}", e.reason);
        Status::BAD_GATEWAY
    })?;
    Ok(Status::NO_CONTENT)
}

#[test]
fn targets_need_a_server_and_one_topic() {
    let (server, topic) = target("https://ntfy.example:8443/pack_mesh-1\n").unwrap();
    assert_eq!(
        (server.as_str(), topic.as_str()),
        ("https://ntfy.example:8443/", "pack_mesh-1")
    );
    assert!(target("http://ntfy-main.ntfy:8080/packmesh").is_some());
    for bad in [
        "",
        "ntfy.sh/topic",
        "https://ntfy.sh",
        "https://ntfy.sh/",
        "https://ntfy.sh/a/b",
        "https://ntfy.sh/a%20b",
        "https://ntfy.sh/topic?auth=x",
        "https://user:password@ntfy.sh/topic",
        "ftp://ntfy.sh/topic",
    ] {
        assert!(target(bad).is_none(), "{bad}");
    }
}

#[test]
fn messages_group_new_items_and_stay_small() {
    let set = |rows: &[(&str, &str, &str)]| -> BTreeSet<Alert> {
        rows.iter()
            .map(|(k, d, i)| (k.to_string(), d.to_string(), i.to_string()))
            .collect()
    };
    let known = set(&[("problem", "a", "old"), ("offline", "b", "")]);
    let now = set(&[
        ("problem", "a", "old"),
        ("problem", "a", "x"),
        ("problem", "a", "y"),
    ]);
    assert_eq!(
        difference(&now, &known),
        BTreeMap::from([(("problem", "a"), vec!["x", "y"])])
    );
    assert_eq!(
        difference(&known, &now),
        BTreeMap::from([(("offline", "b"), vec![""])])
    );
    let long = "ż".repeat(300);
    let text = raised("problem", "a", &[long.as_str(); 12]).text;
    assert!(text.len() <= MAX_MESSAGE + 20 && text.ends_with("\n+2 more"));
    assert!(cleared("critical", "a").is_none());
}
