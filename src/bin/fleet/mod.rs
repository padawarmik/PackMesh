mod catalog;
mod changes;
mod configs;
mod cves;
mod maintenance;
mod mcp;
mod notify;
mod oidc;
mod operations;
mod problems;
mod rollouts;
mod updates;
use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderMap, StatusCode as Status, header},
    response::{IntoResponse, Sse, sse::Event},
    routing::{delete, get, post, put},
};
use packmesh::{Mode, Packages, Platform, Profiles};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{PgConnection, PgPool};
use std::sync::Arc;
use std::{
    env,
    net::{IpAddr, Ipv4Addr},
};
use tower_http::{
    services::{ServeDir, ServeFile},
    set_header::{SetResponseHeader, SetResponseHeaderLayer},
};

type Api<T> = Result<T, Status>;
const DB: Status = Status::SERVICE_UNAVAILABLE;
const INVALID: Status = Status::BAD_REQUEST;
const DENIED: Status = Status::UNAUTHORIZED;

// Error text can quote connection settings or row values, so log only its kind.
fn describe(error: &sqlx::Error) -> String {
    match error {
        sqlx::Error::Database(e) => {
            format!("SQLSTATE {}", e.code().as_deref().unwrap_or("unknown"))
        }
        sqlx::Error::Io(e) => format!("I/O error: {:?}", e.kind()),
        sqlx::Error::Tls(_) => "TLS error".into(),
        sqlx::Error::PoolTimedOut => "timed out waiting for a connection".into(),
        sqlx::Error::PoolClosed => "connection pool closed".into(),
        _ => "unexpected driver error".into(),
    }
}
// Call through a closure: passing the function itself would lose the caller location.
#[track_caller]
fn db(error: sqlx::Error) -> Status {
    let at = std::panic::Location::caller();
    eprintln!("database error at {at}: {}", describe(&error));
    DB
}
#[track_caller]
fn stored<E>(_: E) -> Status {
    let at = std::panic::Location::caller();
    eprintln!("invalid stored data at {at}");
    DB
}

#[derive(Clone)]
struct Fleet {
    rollout_key: Option<Arc<ed25519_dalek::SigningKey>>,
    pool: PgPool,
    auth: Arc<oidc::Auth>,
    ntfy: Option<Arc<notify::Ntfy>>,
    cves: Arc<cves::Cves>,
    /// Number of the latest change. Clients skip notifications they already have.
    changes: tokio::sync::watch::Sender<u64>,
}

impl Fleet {
    /// Call after committing, so a reader of the new number also sees the data.
    fn changed(&self) {
        self.changes.send_modify(|n| *n += 1);
    }
    fn rollout_public_key(&self) -> Option<String> {
        self.rollout_key
            .as_ref()
            .map(|key| hex::encode(key.verifying_key().as_bytes()))
    }
}

fn digest(text: &str) -> [u8; 32] {
    Sha256::digest(text.as_bytes()).into()
}
fn bearer(headers: &HeaderMap) -> Api<[u8; 32]> {
    let token = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .ok_or(DENIED)?;
    Ok(digest(token))
}
fn secret() -> Api<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|_| Status::INTERNAL_SERVER_ERROR)?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}
async fn current(conn: &mut PgConnection) -> Api<(i64, Value)> {
    let row: Option<(i64, String)> = sqlx::query_as(
        "SELECT revision,profiles::text FROM profile_revisions ORDER BY revision DESC LIMIT 1",
    )
    .fetch_optional(conn)
    .await
    .map_err(|e| db(e))?;
    match row {
        None => Ok((0, json!({"groups":{},"devices":{}}))),
        Some((revision, text)) => Ok((
            revision,
            serde_json::from_str(&text).map_err(|e| stored(e))?,
        )),
    }
}

pub async fn publish(pool: &PgPool, expected: Option<i64>, actor: &str, value: Value) -> Api<i64> {
    publish_from(pool, expected, actor, value, None).await
}

async fn publish_from(
    pool: &PgPool,
    expected: Option<i64>,
    actor: &str,
    value: Value,
    merge: Option<configs::Merge<'_>>,
) -> Api<i64> {
    let text = value.to_string();
    if text.len() > 1024 * 1024 {
        return Err(Status::PAYLOAD_TOO_LARGE);
    }
    // Serde also accepts positional arrays for structs; the dashboard requires objects.
    let devices = value
        .get("devices")
        .and_then(Value::as_object)
        .ok_or(INVALID)?;
    let windows = value.get("maintenance").and_then(Value::as_object);
    let configs = value.get("configs").and_then(Value::as_object);
    if !devices
        .values()
        .chain(windows.into_iter().flat_map(|w| w.values()))
        .chain(configs.into_iter().flat_map(|c| c.values()))
        .all(Value::is_object)
    {
        return Err(INVALID);
    }
    let profiles = Profiles::parse(&text).map_err(|_| INVALID)?;
    let names: Vec<_> = profiles.devices().collect();
    let mut tx = pool.begin().await.map_err(|e| db(e))?;
    // Serialize the revision check and revoke removed devices before exposing the new snapshot.
    sqlx::query("SELECT pg_advisory_xact_lock('profile_revisions'::regclass::bigint)")
        .execute(&mut *tx)
        .await
        .map_err(|e| db(e))?;
    maintenance::check_timezones(&mut tx, &profiles).await?;
    if let Some(revision) = expected
        && current(&mut tx).await?.0 != revision
    {
        return Err(Status::CONFLICT);
    }
    if let Some(merge) = merge {
        merge.drafts(&mut tx).await?;
    }
    configs::published(&mut tx, &text, &profiles).await?;
    let revision = sqlx::query_scalar(
        "INSERT INTO profile_revisions (profiles) VALUES ($1::jsonb) RETURNING revision",
    )
    .bind(text)
    .fetch_one(&mut *tx)
    .await
    .map_err(|e| db(e))?;
    sqlx::query("DELETE FROM device_access WHERE NOT (name = ANY($1))")
        .bind(names)
        .execute(&mut *tx)
        .await
        .map_err(|e| db(e))?;
    operations::record(&mut tx, actor, &format!("publish #{revision}"), None).await?;
    tx.commit().await.map_err(|e| db(e))?;
    Ok(revision)
}

#[derive(Deserialize)]
struct Edit {
    revision: i64,
    profiles: Value,
}
async fn save(
    State(f): State<Fleet>,
    axum::Extension(user): axum::Extension<oidc::User>,
    Json(change): Json<Edit>,
) -> Api<Json<Value>> {
    let revision = publish(
        &f.pool,
        Some(change.revision),
        &user.subject,
        change.profiles,
    )
    .await?;
    f.changed();
    Ok(Json(json!({"revision":revision})))
}
async fn revision(State(f): State<Fleet>, Path(id): Path<i64>) -> Api<Json<Value>> {
    let text: String =
        sqlx::query_scalar("SELECT profiles::text FROM profile_revisions WHERE revision=$1")
            .bind(id)
            .fetch_optional(&f.pool)
            .await
            .map_err(|e| db(e))?
            .ok_or(Status::NOT_FOUND)?;
    Ok(Json(serde_json::from_str(&text).map_err(|e| stored(e))?))
}
async fn events(
    State(f): State<Fleet>,
    axum::Extension(key): axum::Extension<[u8; 32]>,
) -> impl IntoResponse {
    let mut rx = f.changes.subscribe();
    // Subscribe before reconciling so reconnects cannot miss a concurrent write.
    rx.mark_changed();
    let stream = futures_util::stream::unfold((rx, f.auth), move |(mut rx, auth)| async move {
        let event =
            match tokio::time::timeout(std::time::Duration::from_secs(10), rx.changed()).await {
                Ok(Ok(())) => {
                    let change = *rx.borrow_and_update();
                    Event::default().data("changed").id(change.to_string())
                }
                Ok(Err(_)) => return None,
                Err(_) => Event::default().comment("keep-alive"),
            };
        auth.session(&key).ok()?;
        Some((Ok::<_, std::convert::Infallible>(event), (rx, auth)))
    });
    (
        [("x-accel-buffering", "no"), ("cache-control", "no-store")],
        Sse::new(stream),
    )
}

async fn state(
    State(f): State<Fleet>,
    axum::Extension(user): axum::Extension<oidc::User>,
) -> Api<Json<Value>> {
    // Read before the snapshot: a later change then has a higher number.
    let change = *f.changes.borrow();
    let mut tx = f.pool.begin().await.map_err(|e| db(e))?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        .execute(&mut *tx)
        .await
        .map_err(|e| db(e))?;
    let (revision, profiles) = current(&mut tx).await?;
    let history: Vec<i64> = sqlx::query_scalar(
        "SELECT revision FROM profile_revisions ORDER BY revision DESC LIMIT 100",
    )
    .fetch_all(&mut *tx)
    .await
    .map_err(|e| db(e))?;
    let operations:String=sqlx::query_scalar("SELECT coalesce(jsonb_agg(o ORDER BY id DESC),'[]')::text FROM (SELECT * FROM operations ORDER BY id DESC LIMIT 100) o")
        .fetch_one(&mut *tx).await.map_err(|e| db(e))?;
    let operations: Value = serde_json::from_str(&operations).map_err(|e| stored(e))?;
    type Row = (String, Option<Vec<String>>, Option<Vec<String>>);
    let devices:Vec<Row>=sqlx::query_as("SELECT json_build_object('name', d.name, 'paired', a.token_hash IS NOT NULL,
        'connection', CASE WHEN a.last_seen IS NULL THEN 'never' WHEN a.last_seen < now()-make_interval(secs=>2*$2::int) THEN 'offline' ELSE 'online' END,
        'removal_supported', coalesce(a.removal_supported,false),
        'problems', (SELECT count(*) FROM agent_problems p WHERE p.device=d.name AND a.token_hash IS NOT NULL AND (a.last_seen IS NULL OR p.last_at >= a.last_seen)),
        'operation', (SELECT to_json(o) FROM operations o WHERE device=d.name AND action IN ('sync','scheduled','cli','remove') ORDER BY id DESC LIMIT 1),
        'uninstall', (SELECT to_json(o) FROM operations o WHERE device=d.name AND action='remove' ORDER BY id DESC LIMIT 1),
        'configs', a.configs, 'drafts', ARRAY(SELECT jsonb_object_keys(a.config_drafts)), 'config_requests', coalesce(a.config_requests,'{}'), 'platform', a.platform, 'maintenance', a.maintenance, 'update_status', a.update_status, 'flatpak_status', a.flatpak_status, 'installs', a.installs, 'agent_version', a.agent_version, 'reported_mode', a.reported_mode, 'system', a.system_info, 'last_seen', extract(epoch from a.last_seen), 'revision', a.revision, 'missing', coalesce(a.missing,'{}'))::text,
        CASE WHEN a.token_hash IS NOT NULL AND a.revision <> $3 AND a.inventory IS NOT NULL THEN
          ARRAY(SELECT CASE WHEN item->>'source' IN ('flatpak','winget','choco','registry') THEN (item->>'source') || ':' ELSE '' END || (item->>'name')
                FROM jsonb_array_elements(a.inventory) item) END,
        CASE WHEN a.inventory IS NOT NULL THEN
          ARRAY(SELECT CASE WHEN item->>'source' IN ('flatpak','winget','choco','registry') THEN (item->>'source') || ':' ELSE '' END || (item->>'name')
                FROM jsonb_array_elements(a.inventory) item WHERE item->>'dependency'='false' AND item->>'source'<>'registry') END
        FROM jsonb_object_keys($1::jsonb->'devices') AS d(name) LEFT JOIN device_access a USING(name) ORDER BY d.name")
        .bind(profiles.to_string()).bind(operations::INTERVAL).bind(revision).fetch_all(&mut *tx).await.map_err(|e| db(e))?;
    let desired = Profiles::parse(&profiles.to_string()).map_err(|e| stored(e))?;
    let now = maintenance::now(&mut tx).await?;
    // A daylight saving change can skip one weekly occurrence, so look past two weeks.
    let windows = maintenance::occurrences(&mut tx, &desired, now, now + 15 * 86400).await?;
    tx.commit().await.map_err(|e| db(e))?;
    // Reconcile desired packages with the last inventory, never acknowledging
    // a new revision or mode on behalf of an agent.
    let mut summaries = Vec::with_capacity(devices.len());
    for (row, inventory, explicit) in devices {
        let mut device: Value = serde_json::from_str(&row).map_err(|e| stored(e))?;
        let name = device["name"].as_str().ok_or(DB)?.to_owned();
        // Error texts can name local files, like the problems of an agent.
        if !user.admin {
            device["config_requests"] = json!({});
        }
        let packages = desired
            .desired_for(
                &name,
                serde_json::from_value::<Option<Platform>>(device["platform"].clone())
                    .map_err(|e| stored(e))?
                    .unwrap_or_default(),
            )
            .ok_or(DB)?;
        device["unmanaged"] = json!(explicit.map(|items| {
            packmesh::unmanaged_packages(&packages, &items.into_iter().collect()).len()
        }));
        if let Some(open) = maintenance::allowed(&desired, &name, &windows) {
            device["next_window"] = json!(open.first());
        }
        if let Some(items) = inventory {
            device["missing"] = json!(packmesh::missing_packages(
                &packages,
                &items.into_iter().collect()
            ));
            device["projected"] = json!(true);
        }
        summaries.push(device);
    }
    Ok(Json(
        json!({"server_version":env!("CARGO_PKG_VERSION"),"change":change,"revision":revision,"profiles":profiles,"devices":summaries,"history":history,"operations":operations,"user":user.subject,"user_name":user.name,"admin":user.admin,"notifications":f.ntfy.is_some(),"rollout_key":f.rollout_public_key()}),
    ))
}

async fn issue(
    State(f): State<Fleet>,
    axum::Extension(user): axum::Extension<oidc::User>,
    Path(name): Path<String>,
) -> Api<Json<Value>> {
    let mut tx = f.pool.begin().await.map_err(|e| db(e))?;
    sqlx::query("SELECT pg_advisory_xact_lock_shared('profile_revisions'::regclass::bigint)")
        .execute(&mut *tx)
        .await
        .map_err(|e| db(e))?;
    if current(&mut tx).await?.1["devices"].get(&name).is_none() {
        return Err(Status::NOT_FOUND);
    }
    let code = secret()?;
    sqlx::query("INSERT INTO device_access (name,code_hash,expires_at) VALUES ($1,$2,now()+interval '10 minutes')
        ON CONFLICT(name) DO UPDATE SET code_hash=EXCLUDED.code_hash, expires_at=EXCLUDED.expires_at")
        .bind(&name).bind(digest(&code).as_slice()).execute(&mut *tx).await.map_err(|e| db(e))?;
    operations::record(&mut tx, &user.subject, "issue code", Some(&name)).await?;
    tx.commit().await.map_err(|e| db(e))?;
    f.changed();
    Ok(Json(json!({"code":code})))
}
async fn revoke(
    State(f): State<Fleet>,
    axum::Extension(user): axum::Extension<oidc::User>,
    Path(name): Path<String>,
) -> Api<Status> {
    let mut tx = f.pool.begin().await.map_err(|e| db(e))?;
    sqlx::query("DELETE FROM device_access WHERE name=$1")
        .bind(&name)
        .execute(&mut *tx)
        .await
        .map_err(|e| db(e))?;
    operations::record(&mut tx, &user.subject, "revoke", Some(&name)).await?;
    tx.commit().await.map_err(|e| db(e))?;
    f.changed();
    Ok(Status::NO_CONTENT)
}
#[derive(Deserialize)]
struct Pair {
    device: String,
    code: String,
}
async fn pair(State(f): State<Fleet>, Json(p): Json<Pair>) -> Api<Json<Value>> {
    let mut tx = f.pool.begin().await.map_err(|e| db(e))?;
    let token = secret()?;
    let result=sqlx::query("UPDATE device_access SET code_hash=NULL,expires_at=NULL,token_hash=$3,removal_supported=false,last_attempt=NULL,last_seen=NULL,platform=NULL,revision=NULL,system_info=NULL,inventory=NULL,attempted_version=NULL,version_attempt_at=NULL,maintenance=NULL,update_status=NULL,flatpak_status=NULL,installs=NULL,configs=NULL,config_drafts='{}',config_requests='{}',agent_version=NULL,reported_mode=NULL,missing='{}',missing_since='{}'
        WHERE name=$1 AND code_hash=$2 AND expires_at>now()")
        .bind(&p.device).bind(digest(&p.code).as_slice()).bind(digest(&token).as_slice()).execute(&mut *tx).await.map_err(|e| db(e))?;
    if result.rows_affected() != 1 {
        return Err(DENIED);
    }
    // Earlier problems belong to the previous installation, or another computer.
    sqlx::query("DELETE FROM agent_problems WHERE device=$1")
        .bind(&p.device)
        .execute(&mut *tx)
        .await
        .map_err(|e| db(e))?;
    operations::record(&mut tx, "agent", "pair", Some(&p.device)).await?;
    tx.commit().await.map_err(|e| db(e))?;
    f.changed();
    Ok(Json(
        json!({"token":token, "rollout_key":f.rollout_public_key()}),
    ))
}

async fn device_rollout_key(
    State(f): State<Fleet>,
    h: HeaderMap,
    Path(name): Path<String>,
) -> Api<Json<Option<String>>> {
    authorized(&f, &h, &name).await?;
    Ok(Json(f.rollout_public_key()))
}

pub(super) fn requested_platform(h: &HeaderMap) -> Api<Platform> {
    match h.get("x-packmesh-platform").map(|v| v.as_bytes()) {
        None | Some(b"arch") => Ok(Platform::Arch),
        Some(b"debian") => Ok(Platform::Debian),
        Some(b"ubuntu") => Ok(Platform::Ubuntu),
        Some(b"windows") => Ok(Platform::Windows),
        _ => Err(INVALID),
    }
}

async fn authorized(f: &Fleet, h: &HeaderMap, name: &str) -> Api<(i64, Profiles, Packages)> {
    let hash = bearer(h)?;
    // Check access and take the snapshot in one statement, including during removal and re-enrollment.
    let (revision,text):(i64,String)=sqlx::query_as("SELECT revision,profiles::text FROM profile_revisions
        WHERE EXISTS(SELECT 1 FROM device_access WHERE name=$1 AND token_hash=$2) ORDER BY revision DESC LIMIT 1")
        .bind(name).bind(hash.as_slice()).fetch_optional(&f.pool).await.map_err(|e| db(e))?.ok_or(DENIED)?;
    let profiles = Profiles::parse(&text).map_err(|e| stored(e))?;
    let packages = profiles
        .desired_for(name, requested_platform(h)?)
        .ok_or(Status::NOT_FOUND)?;
    Ok((revision, profiles, packages))
}
async fn plan(State(f): State<Fleet>, h: HeaderMap, Path(name): Path<String>) -> Api<Json<Value>> {
    let (revision, profiles, packages) = authorized(&f, &h, &name).await?;
    let platform = requested_platform(&h)?;
    let linux = platform != Platform::Windows;
    let auto_update = updates::offer(&f.pool, &name, &bearer(&h)?).await?;
    let configs = linux.then(|| profiles.configs(&name));
    let config_sources = if linux {
        profiles.config_sources(&name)
    } else {
        Vec::new()
    };
    let config_requests = if linux && profiles.mode(&name) == Some(Mode::Auto) {
        configs::requests(&f.pool, &name).await?
    } else {
        json!({})
    };
    Ok(Json(
        json!({"platform":platform,"protocol":1,"security_reports":true,"server_version":updates::TARGET,"auto_update":auto_update,"security_checks":profiles.security_checks(&name),"package_sources":platform.is_apt(),"revision":revision,"operations":true,"removals":true,"rollouts":linux,"central_rollouts":linux,"upgrades":!linux,"packages":packages,"mode":profiles.mode(&name),"flatpak_auto":linux && profiles.flatpak_auto(&name),"files":profiles.files(&name),"local_files":profiles.local_files(&name),"configs":configs,"config_sources":config_sources,"config_requests":config_requests}),
    ))
}
async fn packages_for_device(
    State(f): State<Fleet>,
    h: HeaderMap,
    Path(name): Path<String>,
) -> Api<([(&'static str, &'static str); 1], Json<Packages>)> {
    let (_, profiles, packages) = authorized(&f, &h, &name).await?;
    // Lets the agent show the effective setting without fetching a plan.
    let checks = if profiles.security_checks(&name) {
        "1"
    } else {
        "0"
    };
    Ok(([(packmesh::SECURITY_CHECKS_HEADER, checks)], Json(packages)))
}
#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct SystemInfo {
    #[serde(skip_serializing_if = "Option::is_none")]
    hostname: Option<String>,
    os: String,
    kernel: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    installed_kernel: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pending_updates: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    vulnerable_packages: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    security: Option<SecurityReport>,
    kind: String,
    packages: Option<u32>,
}
impl SystemInfo {
    fn valid(&self) -> bool {
        matches!(self.kind.as_str(), "desktop" | "laptop" | "unknown")
            && self.pending_updates.is_none_or(|n| n <= 25_000)
            && self.vulnerable_packages.is_none_or(|n| n <= 25_000)
            && self
                .hostname
                .as_deref()
                .is_none_or(packmesh::valid_hostname)
            && [&self.os, &self.kernel]
                .into_iter()
                .chain(self.installed_kernel.as_ref())
                .all(|s| s.len() <= 100 && !s.chars().any(char::is_control))
    }
}
#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct InstalledPackage {
    name: String,
    version: String,
    source: String,
    dependency: bool,
    /// The source package and its version, unless both equal the installed ones.
    #[serde(skip_serializing_if = "Option::is_none")]
    origin: Option<Origin>,
    #[serde(skip_serializing_if = "Option::is_none")]
    removable: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    update: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    vulnerable: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    advisories: Option<Vec<Advisory>>,
}

#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct Origin {
    name: String,
    version: String,
}

#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct Advisory {
    cve: String,
    severity: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    fixed: Option<String>,
}

fn valid_cve(id: &str) -> bool {
    let Some((year, number)) = id.strip_prefix("CVE-").and_then(|s| s.split_once('-')) else {
        return false;
    };
    year.len() == 4
        && (4..=16).contains(&number.len())
        && year
            .bytes()
            .chain(number.bytes())
            .all(|b| b.is_ascii_digit())
}

fn valid_severity(s: &str) -> bool {
    matches!(s, "Critical" | "High" | "Medium" | "Low" | "Unknown")
}

fn valid_fix(s: &str) -> bool {
    !s.is_empty() && s.len() <= 256 && s.bytes().all(|b| b.is_ascii_graphic())
}

impl Advisory {
    fn valid(&self) -> bool {
        valid_cve(&self.cve)
            && valid_severity(&self.severity)
            && self.fixed.as_deref().is_none_or(valid_fix)
    }
}

#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct SecurityReport {
    source: String,
    status: String,
    patches: Vec<SecurityPatch>,
}

#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct SecurityPatch {
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    fixed: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    severity: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    cves: Vec<String>,
}

impl SecurityReport {
    fn valid(&self, platform: Platform) -> bool {
        let expected = match platform {
            Platform::Windows => "windows_update",
            Platform::Debian | Platform::Ubuntu => "apt",
            Platform::Arch => "arch_audit",
        };
        self.source == expected
            && match self.status.as_str() {
                "partial" => platform != Platform::Arch && self.patches.len() <= 512,
                "disabled" | "unsupported" | "error" => self.patches.is_empty(),
                "disabled_locally" => platform != Platform::Windows && self.patches.is_empty(),
                _ => false,
            }
            && self.patches.iter().all(|p| {
                !p.name.trim().is_empty()
                    && p.name.chars().count() <= 256
                    && !p.name.chars().any(char::is_control)
                    && p.fixed.as_deref().is_none_or(valid_fix)
                    && p.severity.as_deref().is_none_or(valid_severity)
                    && p.cves.len() <= 128
                    && p.cves.iter().all(|id| valid_cve(id))
            })
    }
}

fn valid_inventory(items: &[InstalledPackage], platform: Platform) -> bool {
    if items.len() > 25_000 {
        return false;
    }
    let mut names = Packages::new();
    let mut registry = Packages::new();
    let mut winget = Packages::new();
    for item in items {
        if item
            .update
            .as_ref()
            .is_some_and(|s| s.is_empty() || s.len() > 256 || s.contains(char::is_control))
            || (item.source == "flatpak" && (item.update.is_some() || item.vulnerable.is_some()))
            || item.advisories.as_ref().is_some_and(|entries| {
                !matches!(item.source.as_str(), "pacman" | "foreign")
                    || item.vulnerable != Some(true)
                    || !entries.iter().all(Advisory::valid)
            })
            || item.origin.as_ref().is_some_and(|origin| {
                item.source != "apt"
                    || !packmesh::valid_apt_name(&origin.name)
                    || !valid_fix(&origin.version)
            })
            || (item.removable.is_some() && !matches!(item.source.as_str(), "winget" | "choco"))
            || item.name.len() > 255
            || (!matches!(item.source.as_str(), "apt" | "registry") && item.name.contains(':'))
            || item.version.len() > 256
            || item.version.chars().any(char::is_control)
        {
            return false;
        }
        // Foreign packages share Pacman's namespace, not Flatpak's.
        let name = match item.source.as_str() {
            "pacman" | "foreign" if platform == Platform::Arch => item.name.clone(),
            "apt" if platform.is_apt() && packmesh::valid_apt_name(&item.name) => item.name.clone(),
            "flatpak" if platform != Platform::Windows => format!("flatpak:{}", item.name),
            // Exported IDs such as Microsoft.VCRedist.2015+.x64 are not install targets.
            "winget" if platform == Platform::Windows => {
                if !item.name.contains('.')
                    || !item.name.split('.').all(|part| {
                        part.as_bytes()
                            .first()
                            .is_some_and(u8::is_ascii_alphanumeric)
                            && part
                                .bytes()
                                .all(|b| b.is_ascii_alphanumeric() || b"_-+".contains(&b))
                    })
                    || !winget.insert(item.name.to_ascii_lowercase())
                {
                    return false;
                }
                continue;
            }
            "choco" if platform == Platform::Windows => {
                format!("{}:{}", item.source, item.name.to_ascii_lowercase())
            }
            // Registry display names are inventory only, not installation IDs.
            "registry" if platform == Platform::Windows => {
                if item.name.trim().is_empty()
                    || item.name.contains(char::is_control)
                    || !registry.insert(item.name.to_ascii_lowercase())
                {
                    return false;
                }
                continue;
            }
            _ => return false,
        };
        if !names.insert(name) {
            return false;
        }
    }
    packmesh::check_packages(&names).is_ok()
}

#[test]
fn inventory_advisories_round_trip_only_for_affected_arch_packages() {
    let mut row = serde_json::json!({"name":"git","version":"1","source":"pacman","dependency":false,"vulnerable":true});
    let round_trip = |row: &Value| {
        let item: InstalledPackage = serde_json::from_value(row.clone()).ok()?;
        valid_inventory(std::slice::from_ref(&item), Platform::Arch)
            .then(|| serde_json::to_value(item).unwrap())
    };
    assert_eq!(round_trip(&row).as_ref(), Some(&row));
    row["advisories"] = serde_json::json!([
        {"cve":"CVE-2025-1234","severity":"High","fixed":"1:2-1"},
        {"cve":"CVE-2025-54321","severity":"Unknown"}
    ]);
    assert_eq!(round_trip(&row).as_ref(), Some(&row));
    row["advisories"][1]["fixed"] = Value::Null;
    assert!(round_trip(&row).is_some());
    for (field, bad) in [
        ("severity", "Urgent"),
        ("cve", "CVE-2025-123"),
        ("cve", "CVE-202X-1234"),
        ("fixed", "2\n"),
        ("fixed", ""),
        ("fixed", &"x".repeat(257)),
        ("url", "bad"),
    ] {
        let mut invalid = row.clone();
        invalid["advisories"][0][field] = Value::from(bad);
        assert!(round_trip(&invalid).is_none(), "{field}: {bad:?}");
    }
    row["vulnerable"] = Value::Bool(false);
    assert!(round_trip(&row).is_none());
    row.as_object_mut().unwrap().remove("vulnerable");
    row["source"] = Value::from("flatpak");
    row["name"] = Value::from("org.example.App");
    assert!(round_trip(&row).is_none());
}

// Keep potentially large, private snapshots out of the fleet overview.
async fn inventory(State(f): State<Fleet>, Path(name): Path<String>) -> Api<Json<Value>> {
    let (text, platform, explicit, profiles): (String, Option<String>, Option<Vec<String>>, String) =
        sqlx::query_as(
            "SELECT json_build_object('inventory', inventory, 'last_seen', extract(epoch from last_seen))::text, platform,
            CASE WHEN inventory IS NOT NULL THEN
              ARRAY(SELECT CASE WHEN item->>'source' IN ('flatpak','winget','choco','registry') THEN (item->>'source') || ':' ELSE '' END || (item->>'name')
                    FROM jsonb_array_elements(inventory) item WHERE item->>'dependency'='false' AND item->>'source'<>'registry') END,
            (SELECT profiles::text FROM profile_revisions ORDER BY revision DESC LIMIT 1)
         FROM device_access WHERE name=$1 AND token_hash IS NOT NULL",
        )
        .bind(&name)
        .fetch_optional(&f.pool)
        .await
        .map_err(|e| db(e))?
        .ok_or(Status::NOT_FOUND)?;
    let mut report: Value = serde_json::from_str(&text).map_err(|e| stored(e))?;
    if let Some(items) = explicit {
        let platform: Option<Platform> =
            serde_json::from_value(json!(platform)).map_err(|e| stored(e))?;
        let desired = Profiles::parse(&profiles)
            .map_err(|e| stored(e))?
            .desired_for(&name, platform.unwrap_or_default())
            .ok_or(Status::NOT_FOUND)?;
        report["unmanaged"] = json!(packmesh::unmanaged_packages(
            &desired,
            &items.into_iter().collect()
        ));
    }
    Ok(Json(report))
}

/// What a Windows device lets the dashboard install.
#[derive(Deserialize, serde::Serialize)]
struct LocalInstalls {
    panel_winget: bool,
    /// Missing packages without local approval.
    blocked: Packages,
}
#[derive(Deserialize)]
struct Report {
    operation_id: Option<i64>,
    #[serde(default)]
    apply_failed: bool,
    maintenance: Option<packmesh::MaintenancePolicy>,
    update_status: Option<String>,
    flatpak_status: Option<String>,
    installs: Option<LocalInstalls>,
    configs: Option<std::collections::BTreeMap<String, String>>,
    #[serde(default)]
    config_requests: std::collections::BTreeMap<String, String>,
    agent_version: Option<String>,
    mode: Option<Mode>,
    inventory: Option<Vec<InstalledPackage>>,
    system: Option<SystemInfo>,
    revision: i64,
    missing: Packages,
    #[serde(default)]
    problems: Vec<String>,
}
async fn report(
    State(f): State<Fleet>,
    h: HeaderMap,
    Path(name): Path<String>,
    Json(mut r): Json<Report>,
) -> axum::response::Result<Status> {
    let (revision, profiles, packages) = authorized(&f, &h, &name).await?;
    if revision != r.revision {
        return Err(Status::CONFLICT.into());
    }
    let platform = requested_platform(&h)?;
    if r.inventory
        .as_deref()
        .is_some_and(|items| !valid_inventory(items, platform))
    {
        return Err((INVALID, [("X-PackMesh-Error", "invalid-inventory")]).into());
    }
    let missing_count = r.missing.len();
    let missing = if platform == Platform::Windows {
        if r.maintenance.is_some() || r.flatpak_status.is_some() {
            return Err((INVALID, [("X-PackMesh-Error", "invalid-report")]).into());
        }
        // Accept case-insensitive IDs but store the spelling from the published plan.
        let requested: Packages = r.missing.iter().map(|id| id.to_ascii_lowercase()).collect();
        packages
            .iter()
            .filter(|id| requested.contains(&id.to_ascii_lowercase()))
            .cloned()
            .collect::<Packages>()
    } else {
        r.missing
    };
    if r.maintenance.as_ref().is_some_and(|window| !window.valid())
        || (r.apply_failed && r.operation_id.is_none())
        || !matches!(
            r.flatpak_status.as_deref(),
            None | Some("blocked" | "not_verified" | "failed")
        )
        || !matches!(
            r.update_status.as_deref(),
            None | Some("updated" | "failed" | "blocked" | "waiting" | "current")
        )
        || r.agent_version.as_ref().is_some_and(|v| {
            v.is_empty()
                || v.len() > 64
                || !v
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b".-+".contains(&c))
        })
        || (r.mode.is_some() && r.mode != profiles.mode(&name))
        || r.installs
            .as_ref()
            .is_some_and(|i| platform != Platform::Windows || !i.blocked.is_subset(&missing))
        || r.configs
            .as_ref()
            .is_some_and(|report| !configs::valid_report(report, &profiles, &name))
        || missing.len() != missing_count
        || !missing.is_subset(&packages)
        || r.system.as_ref().is_some_and(|s| !s.valid())
        || r.system
            .as_ref()
            .and_then(|s| s.security.as_ref())
            .is_some_and(|security| !security.valid(platform))
    {
        return Err((INVALID, [("X-PackMesh-Error", "invalid-report")]).into());
    }
    // Older agents do not report source packages, which would hide vulnerabilities.
    let sources = r
        .agent_version
        .as_deref()
        .and_then(|v| semver::Version::parse(v).ok())
        .is_some_and(|v| v >= semver::Version::new(0, 21, 0));
    if sources
        && let (Some(system), Some(items)) = (&mut r.system, &mut r.inventory)
        && system
            .security
            .as_ref()
            .is_none_or(|report| !report.status.starts_with("disabled"))
        && let Some(flaws) = f.cves.get(platform, &system.os)
    {
        let mut list = std::mem::take(items);
        (system.vulnerable_packages, *items) = tokio::task::spawn_blocking(move || {
            let count = cves::annotate(&mut list, &flaws);
            (count, list)
        })
        .await
        .map_err(|_| Status::INTERNAL_SERVER_ERROR)?;
    }
    let inventory = r
        .inventory
        .map(|items| serde_json::to_string(&items))
        .transpose()
        .map_err(|_| INVALID)?;
    let mut tx = f.pool.begin().await.map_err(|e| db(e))?;
    changes::record(&mut tx, &name, bearer(&h)?.as_slice(), inventory.as_deref()).await?;
    let result = sqlx::query(
        "UPDATE device_access SET revision=$3, missing=$4, system_info=$5::jsonb, inventory=$6::jsonb, reported_mode=$7, agent_version=$8, flatpak_status=$9, update_status=$10, maintenance=$11::jsonb, platform=$12, installs=$13::jsonb, configs=$15::jsonb, last_seen=now(),
        missing_since=(SELECT coalesce(jsonb_object_agg(p, coalesce(missing_since->p, to_jsonb(extract(epoch FROM now())))),'{}') FROM unnest(CASE WHEN $14 THEN $4::text[] ELSE '{}' END) p)
        WHERE name=$1 AND token_hash=$2 AND $3=(SELECT max(revision) FROM profile_revisions)",
    )
    .bind(&name)
    .bind(bearer(&h)?.as_slice())
    .bind(revision)
    .bind(Vec::from_iter(missing))
    .bind(r.system.map(|info| json!(info).to_string()))
    .bind(inventory)
    .bind(json!(r.mode).as_str())
    .bind(r.agent_version.as_deref())
    .bind(r.flatpak_status)
    .bind(r.update_status.as_deref())
    .bind(r.maintenance.map(|w| json!(w).to_string()))
    .bind(platform.as_str())
    .bind(r.installs.map(|i| json!(i).to_string()))
    .bind(profiles.mode(&name) == Some(Mode::Auto))
    .bind(r.configs.map(|c| json!(c).to_string()))
    .execute(&mut *tx)
    .await
    .map_err(|e| db(e))?;
    if result.rows_affected() == 0 {
        return Err(Status::CONFLICT.into());
    }
    if let Some(id) = r.operation_id
        && !operations::finish(
            &mut tx,
            &name,
            id,
            if r.apply_failed { "apply_failed" } else { "ok" },
        )
        .await?
    {
        return Ok(Status::NO_CONTENT); // Roll back a duplicate snapshot.
    }
    if !r.config_requests.is_empty() {
        configs::handled(&mut tx, &name, &r.config_requests).await?;
    }
    problems::record(&mut tx, &name, &r.problems).await?;
    tx.commit().await.map_err(|e| db(e))?;
    f.changed();
    Ok(Status::NO_CONTENT)
}
async fn health(State(f): State<Fleet>) -> Api<Status> {
    sqlx::query("SELECT device_access.platform, device_access.last_attempt, device_access.system_info, device_access.inventory, device_access.reported_mode, device_access.agent_version, device_access.flatpak_status, device_access.update_status, device_access.maintenance, device_access.attempted_version, device_access.version_attempt_at, device_access.removal_supported, device_access.installs, device_access.configs, device_access.config_drafts, device_access.config_requests, device_access.missing_since, rollout_targets.wake_sent, operations.canary_version, operations.removal, operations.removal_revision, operations.removal_next, operations.removal_failed, package_changes.new_version, mcp_tokens.scopes, agent_problems.last_at, notifications.sent_at FROM device_access, profile_revisions, operations, rollout_targets, package_changes, mcp_tokens, agent_problems, notifications LIMIT 0")
        .execute(&f.pool)
        .await
        .map_err(|e| db(e))?;
    Ok(Status::OK)
}

/// Run each request to completion, even if the client disconnects. Cancelling sqlx while it
/// starts a transaction returns the connection to the pool with that transaction still open.
async fn finish_request(
    request: axum::extract::Request,
    next: axum::middleware::Next,
) -> Api<axum::response::Response> {
    tokio::spawn(next.run(request))
        .await
        .map_err(|_| Status::INTERNAL_SERVER_ERROR)
}

pub async fn serve(pool: PgPool, port: u16) -> super::Result<()> {
    let bind: IpAddr = env::var("PACKMESH_BIND")
        .unwrap_or_else(|_| Ipv4Addr::LOCALHOST.to_string())
        .parse()?;
    let rollout_key = match env::var("PACKMESH_ROLLOUT_SIGNING_KEY") {
        Ok(value) => {
            let mut seed = [0; 32];
            hex::decode_to_slice(value, &mut seed)
                .map_err(|_| "invalid PACKMESH_ROLLOUT_SIGNING_KEY")?;
            Some(Arc::new(ed25519_dalek::SigningKey::from_bytes(&seed)))
        }
        Err(env::VarError::NotPresent) => None,
        Err(_) => return Err("invalid PACKMESH_ROLLOUT_SIGNING_KEY".into()),
    };
    let fleet = Fleet {
        rollout_key,
        pool,
        // Start from the clock, so numbers from before a restart are not reused.
        changes: tokio::sync::watch::channel(
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)?
                .as_millis() as u64,
        )
        .0,
        auth: Arc::new(oidc::Auth::load(bind)?),
        ntfy: notify::Ntfy::load()?.map(Arc::new),
        cves: Default::default(),
    };
    let metrics_port = env::var("PACKMESH_METRICS_PORT")
        .unwrap_or_else(|_| "9090".into())
        .parse()?;
    let metrics = Router::new()
        .route("/metrics", get(operations::metrics))
        .with_state(fleet.pool.clone());
    let listener = tokio::net::TcpListener::bind((bind, metrics_port)).await?;
    tokio::spawn(operations::sweep(fleet.clone()));
    tokio::spawn(cves::run(fleet.pool.clone(), fleet.cves.clone()));
    if let Some(ntfy) = &fleet.ntfy {
        tokio::spawn(notify::run(fleet.pool.clone(), ntfy.clone()));
    }
    let admin = Router::new()
        .route(
            "/v1/admin/rollouts",
            get(rollouts::list).post(rollouts::schedule),
        )
        .route("/v1/admin/rollouts/{id}/{name}", delete(rollouts::cancel))
        .route("/v1/admin/devices/{name}/sync", post(operations::enqueue))
        .route("/v1/admin/devices/{name}/remove", post(operations::remove))
        .route(
            "/v1/admin/devices/{name}/removals",
            post(operations::remove_many),
        )
        .route("/v1/admin/events", get(events))
        .route("/v1/admin/state", get(state))
        .route("/v1/admin/operations", get(operations::list))
        .route("/v1/admin/catalog", get(catalog::search))
        .route("/v1/admin/packages", get(changes::find))
        .route("/v1/admin/revisions/{id}", get(revision))
        .route("/v1/admin/profiles", put(save))
        .route("/v1/admin/devices/{name}/inventory", get(inventory))
        .route("/v1/admin/devices/{name}/changes", get(changes::list))
        .route("/v1/admin/devices/{name}/problems", get(problems::list))
        .route("/v1/admin/devices/{name}/configs", get(configs::drafts))
        .route(
            "/v1/admin/devices/{name}/configs/{app}",
            delete(configs::reject),
        )
        .route(
            "/v1/admin/devices/{name}/config-requests/{app}",
            post(configs::request).delete(configs::cancel),
        )
        .route("/v1/admin/devices/{name}/pair", post(issue))
        .route("/v1/admin/devices/{name}", delete(revoke))
        .route("/v1/admin/mcp-tokens", get(mcp::tokens).post(mcp::create))
        .route("/v1/admin/mcp-tokens/{id}", delete(mcp::revoke))
        .route("/v1/admin/notifications/test", post(notify::test))
        .route("/auth/logout", post(oidc::logout))
        .route_layer(axum::middleware::from_fn_with_state(
            fleet.clone(),
            oidc::require_session,
        ));
    let mut app = Router::new()
        .merge(admin)
        .route("/v1/devices/{name}/claim", post(operations::claim))
        .route("/v1/devices/{name}/failure", post(operations::fail))
        .route("/healthz", get(health))
        .route("/mcp", post(mcp::serve))
        .route("/auth/login", get(oidc::login))
        .route("/auth/callback", get(oidc::callback))
        .route("/v1/pair", post(pair))
        .route("/v1/devices/{name}/rollout-key", get(device_rollout_key))
        .route("/v1/devices/{name}/packages", get(packages_for_device))
        .route("/v1/devices/{name}/rollouts/claim", post(rollouts::claim))
        .route("/v1/devices/{name}/rollouts/{id}", post(rollouts::finish))
        .route("/v1/devices/{name}/plan", get(plan))
        .route("/v1/devices/{name}/configs/{app}", post(configs::propose))
        .route(
            "/v1/devices/{name}/configs/{app}/publish",
            post(configs::publish_changes),
        )
        .route(
            "/v1/devices/{name}/report",
            post(report).layer(axum::extract::DefaultBodyLimit::max(8 * 1024 * 1024)),
        )
        .with_state(fleet);
    if let Ok(root) = env::var("PACKMESH_WEB_DIR") {
        if !std::path::Path::new(&root).join("index.html").is_file() {
            return Err("invalid PACKMESH_WEB_DIR".into());
        }
        let root = std::path::Path::new(&root);
        let cached = |value| {
            move |res: &axum::http::Response<_>| {
                (res.status().is_success() || res.status() == Status::NOT_MODIFIED)
                    .then_some(header::HeaderValue::from_static(value))
            }
        };
        // Vite puts a content hash in these names, so a changed file gets a new URL.
        let assets = SetResponseHeader::overriding(
            ServeDir::new(root.join("assets")),
            header::CACHE_CONTROL,
            cached("public, max-age=31536000, immutable"),
        );
        let icon = SetResponseHeader::overriding(
            ServeFile::new(root.join("favicon.svg")),
            header::CACHE_CONTROL,
            cached("public, max-age=86400"),
        );
        app = app
            .nest_service("/assets", assets)
            .route_service("/favicon.svg", icon)
            .fallback_service(
                ServeDir::new(root).not_found_service(ServeFile::new(root.join("404.html"))),
            );
    }
    app = app.layer(SetResponseHeaderLayer::if_not_present(
        header::CACHE_CONTROL,
        header::HeaderValue::from_static("no-store"),
    ));
    for (name, value) in [
        (header::REFERRER_POLICY, "no-referrer"),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        // Browsers ignore this over plain HTTP, so local runs are unaffected.
        (header::STRICT_TRANSPORT_SECURITY, "max-age=31536000"),
        (
            header::HeaderName::from_static("permissions-policy"),
            "camera=(), microphone=(), geolocation=()",
        ),
        (
            header::CONTENT_SECURITY_POLICY,
            "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
        ),
    ] {
        app = app.layer(SetResponseHeaderLayer::overriding(
            name,
            header::HeaderValue::from_static(value),
        ));
    }
    app = app.layer(axum::middleware::from_fn(finish_request));
    tokio::select! {
        res=super::listen(app,bind,port)=>res,
        res=axum::serve(listener,metrics)=>Ok(res?),
    }
}

#[test]
fn hostname_is_optional_and_validated_before_storage() {
    let legacy = json!({"os":"Arch Linux","kind":"desktop","kernel":"linux","packages":1});
    let mut system: SystemInfo = serde_json::from_value(legacy.clone()).unwrap();
    assert!(system.valid());
    assert_eq!(json!(system), legacy);
    system.hostname = Some("work-1.example".into());
    assert!(system.valid());
    assert_eq!(json!(system)["hostname"], "work-1.example");
    for name in ["", "a/b", "line\nbreak", &"a".repeat(65)] {
        system.hostname = Some(name.into());
        assert!(!system.valid());
    }
}
#[test]
fn database_errors_are_logged_without_values() {
    let error = sqlx::Error::Io(std::io::Error::new(
        std::io::ErrorKind::ConnectionRefused,
        "postgres://user:secret@host",
    ));
    assert_eq!(describe(&error), "I/O error: ConnectionRefused");
    let error = sqlx::Error::Configuration("postgres://user:secret@host".into());
    assert_eq!(describe(&error), "unexpected driver error");
}
