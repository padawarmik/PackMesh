//! Application configs fetched from devices. Publishing one is a normal profile change.
use super::*;
use packmesh::{ConfigFiles, check_config, valid_device};
use std::collections::BTreeMap;

const PER_DEVICE: i64 = 20;

/// Text from an agent, shown in the dashboard.
fn short(text: &str) -> String {
    (text.chars().filter(|c| !c.is_control()))
        .take(300)
        .collect()
}

#[derive(Clone, Copy, Deserialize, serde::Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Action {
    /// Send the files of the device for review.
    Fetch,
    /// Replace local changes with the published files.
    Replace,
}
#[derive(Deserialize)]
pub(super) struct Request {
    action: Action,
}

/// Ask a device to act at its next poll. Only in Auto, where an administrator can already
/// run code: elsewhere this would be a new way to read or change files.
pub(super) async fn request(
    State(f): State<Fleet>,
    axum::Extension(user): axum::Extension<oidc::User>,
    Path((name, app)): Path<(String, String)>,
    Json(r): Json<Request>,
) -> Api<Status> {
    if !valid_device(&app) || app == "packmesh" {
        return Err(INVALID);
    }
    let mut tx = f.pool.begin().await.map_err(|e| db(e))?;
    // The mode must not change before the request is stored.
    sqlx::query("SELECT pg_advisory_xact_lock_shared('profile_revisions'::regclass::bigint)")
        .execute(&mut *tx)
        .await
        .map_err(|e| db(e))?;
    let profiles =
        Profiles::parse(&current(&mut tx).await?.1.to_string()).map_err(|e| stored(e))?;
    if profiles.mode(&name) != Some(Mode::Auto)
        || (r.action == Action::Replace && !profiles.configs(&name).contains_key(app.as_str()))
    {
        return Err(Status::CONFLICT);
    }
    let result = sqlx::query(
        "UPDATE device_access SET config_requests = config_requests || jsonb_build_object($2::text, $3::jsonb)
         WHERE name=$1 AND token_hash IS NOT NULL AND platform <> 'windows'
         AND (SELECT count(*) FROM jsonb_object_keys(config_requests - $2::text)) < $4",
    )
    .bind(&name)
    .bind(&app)
    .bind(json!({"action":r.action}).to_string())
    .bind(PER_DEVICE)
    .execute(&mut *tx)
    .await
    .map_err(|e| db(e))?;
    // A running sync may already have its plan, so the request would wait for the next one.
    let queued = sqlx::query(
        "INSERT INTO operations(device,actor,action,result) VALUES($1,$2,'sync','queued')
         ON CONFLICT(device) WHERE finished_at IS NULL DO UPDATE SET device=excluded.device
         WHERE operations.result='queued' AND operations.removal IS NULL",
    )
    .bind(&name)
    .bind(&user.subject)
    .execute(&mut *tx)
    .await
    .map_err(|e| db(e))?;
    if result.rows_affected() == 0 || queued.rows_affected() == 0 {
        return Err(Status::CONFLICT);
    }
    let action = match r.action {
        Action::Fetch => "fetch config",
        Action::Replace => "replace config",
    };
    operations::record(
        &mut tx,
        &user.subject,
        &format!("{action} #{app}"),
        Some(&name),
    )
    .await?;
    tx.commit().await.map_err(|e| db(e))?;
    f.changed();
    Ok(Status::NO_CONTENT)
}

/// Requests for the plan. One that failed waits for the administrator.
pub(super) async fn requests(pool: &PgPool, name: &str) -> Api<Value> {
    let text: String = sqlx::query_scalar(
        "SELECT coalesce(jsonb_object_agg(app, request->'action'), '{}')::text
         FROM device_access, jsonb_each(config_requests) r(app, request)
         WHERE name=$1 AND NOT request ? 'error'",
    )
    .bind(name)
    .fetch_one(pool)
    .await
    .map_err(|e| db(e))?;
    serde_json::from_str(&text).map_err(|e| stored(e))
}

/// Call in the transaction that accepts the report. An empty text means done.
pub(super) async fn handled(
    conn: &mut PgConnection,
    name: &str,
    results: &BTreeMap<String, String>,
) -> Api<()> {
    let results: BTreeMap<_, _> = results.iter().map(|(app, e)| (app, short(e))).collect();
    sqlx::query(
        "UPDATE device_access SET config_requests = (
            SELECT coalesce(jsonb_object_agg(app, CASE WHEN $2::jsonb ? app
                THEN request || jsonb_build_object('error', $2::jsonb->app) ELSE request END), '{}')
            FROM jsonb_each(config_requests) r(app, request) WHERE coalesce($2::jsonb->>app, 'waiting') <> '')
         WHERE name=$1",
    )
    .bind(name)
    .bind(json!(results).to_string())
    .execute(conn)
    .await
    .map_err(|e| db(e))?;
    Ok(())
}

#[derive(Deserialize)]
pub(super) struct Proposal {
    /// Absent before agent 0.27.0.
    revision: Option<i64>,
    files: ConfigFiles,
    /// Files the agent left out, with the reason.
    #[serde(default)]
    skipped: Vec<String>,
}

/// Store requested files from a device for review.
pub(super) async fn propose(
    State(f): State<Fleet>,
    h: HeaderMap,
    Path((name, app)): Path<(String, String)>,
    Json(p): Json<Proposal>,
) -> Api<Status> {
    check_config(&app, &p.files).map_err(|_| INVALID)?;
    let skipped: Vec<_> = p.skipped.iter().take(50).map(|s| short(s)).collect();
    let mut tx = f.pool.begin().await.map_err(|e| db(e))?;
    // Files read before a publication would bring back older contents. The agent tries again.
    sqlx::query("SELECT pg_advisory_xact_lock_shared('profile_revisions'::regclass::bigint)")
        .execute(&mut *tx)
        .await
        .map_err(|e| db(e))?;
    let result = sqlx::query(
        "UPDATE device_access SET config_drafts = config_drafts || jsonb_build_object($3::text,
            jsonb_build_object('files', $4::jsonb, 'skipped', $5::jsonb, 'at', extract(epoch FROM now())))
         WHERE name=$1 AND token_hash=$2 AND config_requests->$3->>'action'='fetch'
         AND (SELECT count(*) FROM jsonb_object_keys(config_drafts - $3::text)) < $6
         AND coalesce($7 = (SELECT max(revision) FROM profile_revisions), true)",
    )
    .bind(&name)
    .bind(bearer(&h)?.as_slice())
    .bind(&app)
    .bind(json!(p.files).to_string())
    .bind(json!(skipped).to_string())
    .bind(PER_DEVICE)
    .bind(p.revision)
    .execute(&mut *tx)
    .await
    .map_err(|e| db(e))?;
    tx.commit().await.map_err(|e| db(e))?;
    if result.rows_affected() == 0 {
        // Say nothing about the device to an unknown token.
        authorized(&f, &h, &name).await?;
        return Err(Status::CONFLICT);
    }
    f.changed();
    Ok(Status::NO_CONTENT)
}

#[derive(Deserialize)]
pub(super) struct Changes {
    revision: i64,
    files: ConfigFiles,
}

/// Publish local changes of a device, if its config allows that. Only files that an
/// administrator has already published: a new one can hold a secret.
pub(super) async fn publish_changes(
    State(f): State<Fleet>,
    h: HeaderMap,
    Path((name, app)): Path<(String, String)>,
    Json(change): Json<Changes>,
) -> Api<Json<i64>> {
    let (revision, profiles, _) = authorized(&f, &h, &name).await?;
    check_config(&app, &change.files).map_err(|_| INVALID)?;
    if change.revision != revision || !profiles.config_sources(&name).contains(&app.as_str()) {
        return Err(Status::CONFLICT);
    }
    let published = profiles.config(&app).ok_or(Status::CONFLICT)?;
    if !change.files.keys().all(|path| published.contains_key(path)) {
        return Err(INVALID);
    }
    // A new revision cancels waiting uninstalls, so a saved file must not cause one.
    let removing: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM operations WHERE finished_at IS NULL AND removal IS NOT NULL)",
    )
    .fetch_one(&f.pool)
    .await
    .map_err(|e| db(e))?;
    if removing {
        return Err(Status::LOCKED);
    }
    let Json(mut value) = super::revision(State(f.clone()), Path(revision)).await?;
    for (path, text) in &change.files {
        value["configs"][&app]["files"][path] = json!(text);
    }
    let actor = format!("agent {name}");
    let merge = Merge {
        name: &name,
        app: &app,
        old: json!(published).to_string(),
        new: json!(change.files).to_string(),
    };
    // Refused if anything was published since, including another mode.
    let revision = publish_from(&f.pool, Some(revision), &actor, value, Some(merge)).await?;
    f.changed();
    Ok(Json(revision))
}

/// Files that a device publishes, and the published ones before.
pub(super) struct Merge<'a> {
    name: &'a str,
    app: &'a str,
    old: String,
    new: String,
}

impl Merge<'_> {
    /// Files waiting for review must not bring back older contents. Keep real changes of other
    /// devices. Call in the transaction that publishes.
    pub(super) async fn drafts(&self, conn: &mut PgConnection) -> Api<()> {
        sqlx::query(
            "UPDATE device_access SET config_drafts = jsonb_set(config_drafts, ARRAY[$2::text,'files'],
                (config_drafts->$2->'files') || (SELECT coalesce(jsonb_object_agg(path, text), '{}')
                    FROM jsonb_each($3::jsonb) c(path, text)
                    WHERE name=$1 OR config_drafts->$2->'files'->path = $4::jsonb->path))
             WHERE config_drafts ? $2",
        )
        .bind(self.name)
        .bind(self.app)
        .bind(&self.new)
        .bind(&self.old)
        .execute(conn)
        .await
        .map_err(|e| db(e))?;
        Ok(())
    }
}

/// Unpublished files can hold anything a device sent, so viewers do not get them.
pub(super) async fn drafts(
    State(f): State<Fleet>,
    axum::Extension(user): axum::Extension<oidc::User>,
    Path(name): Path<String>,
) -> Api<Json<Value>> {
    if !user.admin {
        return Err(Status::FORBIDDEN);
    }
    let text: String =
        sqlx::query_scalar("SELECT config_drafts::text FROM device_access WHERE name=$1")
            .bind(name)
            .fetch_optional(&f.pool)
            .await
            .map_err(|e| db(e))?
            .ok_or(Status::NOT_FOUND)?;
    Ok(Json(serde_json::from_str(&text).map_err(|e| stored(e))?))
}

/// Drop the fetched files.
pub(super) async fn reject(
    State(f): State<Fleet>,
    Path((name, app)): Path<(String, String)>,
) -> Api<Status> {
    sqlx::query("UPDATE device_access SET config_drafts = config_drafts - $2::text WHERE name=$1")
        .bind(name)
        .bind(app)
        .execute(&f.pool)
        .await
        .map_err(|e| db(e))?;
    f.changed();
    Ok(Status::NO_CONTENT)
}

/// Drop a waiting or failed request.
pub(super) async fn cancel(
    State(f): State<Fleet>,
    Path((name, app)): Path<(String, String)>,
) -> Api<Status> {
    sqlx::query(
        "UPDATE device_access SET config_requests = config_requests - $2::text WHERE name=$1",
    )
    .bind(name)
    .bind(app)
    .execute(&f.pool)
    .await
    .map_err(|e| db(e))?;
    f.changed();
    Ok(Status::NO_CONTENT)
}

/// Call in the transaction that publishes the profiles. Drops published drafts, and requests
/// that the new profiles no longer allow: they must not run if the old setting returns.
pub(super) async fn published(conn: &mut PgConnection, text: &str, new: &Profiles) -> Api<()> {
    let auto: Vec<_> = (new.devices())
        .filter(|name| new.mode(name) == Some(Mode::Auto))
        .collect();
    let assigned: Vec<_> = (auto.iter())
        .flat_map(|name| (new.configs(name).into_keys()).map(move |app| format!("{name}/{app}")))
        .collect();
    sqlx::query(
        "UPDATE device_access SET config_drafts = (
            SELECT coalesce(jsonb_object_agg(app, draft), '{}') FROM jsonb_each(config_drafts) d(app, draft)
            WHERE draft->'files' IS DISTINCT FROM $1::jsonb->'configs'->app->'files'),
         config_requests = (
            SELECT coalesce(jsonb_object_agg(app, request), '{}') FROM jsonb_each(config_requests) r(app, request)
            WHERE name = ANY($2) AND (request->>'action' = 'fetch' OR name || '/' || app = ANY($3)))
         WHERE config_drafts <> '{}' OR config_requests <> '{}'",
    )
    .bind(text)
    .bind(auto)
    .bind(assigned)
    .execute(conn)
    .await
    .map_err(|e| db(e))?;
    Ok(())
}

/// A report covers only assigned configs and known states.
pub(super) fn valid_report(
    report: &BTreeMap<String, String>,
    profiles: &Profiles,
    name: &str,
) -> bool {
    let assigned = profiles.configs(name);
    report.iter().all(|(app, state)| {
        assigned.contains_key(app.as_str())
            && matches!(state.as_str(), "ok" | "pending" | "conflict" | "failed")
    })
}
