use super::*;
use axum::{Extension, extract::Query};

pub(super) const INTERVAL: i32 = 900;

pub(super) async fn record(
    conn: &mut PgConnection,
    actor: &str,
    action: &str,
    device: Option<&str>,
) -> Api<()> {
    sqlx::query(
        "INSERT INTO operations(actor,action,device,finished_at,result) VALUES($1,$2,$3,now(),'ok')",
    )
        .bind(actor).bind(action).bind(device).execute(conn).await.map_err(|e| db(e))?;
    Ok(())
}

async fn expire(pool: &PgPool) -> Api<bool> {
    let rows = sqlx::query(
        "UPDATE operations SET finished_at=now(),
         result=CASE WHEN started_at IS NULL THEN 'expired' ELSE 'timeout' END
        WHERE finished_at IS NULL AND (started_at < now()-interval '1 hour' OR
             (started_at IS NULL AND requested_at < now()-interval '5 minutes'))",
    )
    .execute(pool)
    .await
    .map_err(|e| db(e))?;
    Ok(rows.rows_affected() > 0)
}

pub(super) async fn sweep(f: Fleet) {
    loop {
        match expire(&f.pool).await {
            Ok(true) => {
                f.changed();
            }
            Err(_) => eprintln!("could not expire sync requests"),
            _ => {}
        }
        tokio::time::sleep(std::time::Duration::from_secs(5)).await;
    }
}

pub(super) async fn enqueue(
    State(f): State<Fleet>,
    Path(name): Path<String>,
    Extension(user): Extension<oidc::User>,
) -> Api<Json<i64>> {
    let mut tx = f.pool.begin().await.map_err(|e| db(e))?;
    sqlx::query(
        "SELECT name FROM device_access WHERE name=$1 AND token_hash IS NOT NULL FOR UPDATE",
    )
    .bind(&name)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| db(e))?
    .ok_or(Status::NOT_FOUND)?;
    let id=sqlx::query_scalar(
        "INSERT INTO operations(device,actor,action,result) VALUES($1,$2,'sync','queued')
        ON CONFLICT(device) WHERE finished_at IS NULL DO UPDATE SET device=excluded.device WHERE operations.removal IS NULL RETURNING id",
    )
        .bind(name).bind(user.subject).fetch_optional(&mut *tx).await.map_err(|e| db(e))?.ok_or(Status::CONFLICT)?;
    tx.commit().await.map_err(|e| db(e))?;
    f.changed();
    Ok(Json(id))
}

pub(super) async fn remove(
    State(f): State<Fleet>,
    Path(name): Path<String>,
    Extension(user): Extension<oidc::User>,
    Json(target): Json<packmesh::Removal>,
) -> Api<Json<i64>> {
    queue_removals(&f, &name, &user, &[target]).await
}

const MAX_REMOVALS: usize = 50;

pub(super) async fn remove_many(
    State(f): State<Fleet>,
    Path(name): Path<String>,
    Extension(user): Extension<oidc::User>,
    Json(targets): Json<Vec<packmesh::Removal>>,
) -> Api<Json<i64>> {
    let distinct: std::collections::BTreeSet<_> =
        targets.iter().map(|t| (&t.source, &t.name)).collect();
    if targets.is_empty() || targets.len() > MAX_REMOVALS || distinct.len() != targets.len() {
        return Err(INVALID);
    }
    queue_removals(&f, &name, &user, &targets).await
}

/// Queue the first package. The others follow one by one in `finish`, because an agent
/// accepts a single package that matches its latest report.
async fn queue_removals(
    f: &Fleet,
    name: &str,
    user: &oidc::User,
    targets: &[packmesh::Removal],
) -> Api<Json<i64>> {
    let (first, rest) = targets.split_first().ok_or(INVALID)?;
    let mut tx = f.pool.begin().await.map_err(|e| db(e))?;
    let (revision, data) = current(&mut tx).await?;
    let profiles = Profiles::parse(&data.to_string()).map_err(|e| stored(e))?;
    for target in targets {
        check_removal(&mut tx, &profiles, revision, name, target).await?;
    }
    let id = sqlx::query_scalar(
        "INSERT INTO operations(device,actor,action,result,removal,removal_revision,removal_next)
         VALUES($1,$2,'remove','queued',$3::jsonb,$4,$5::jsonb) ON CONFLICT DO NOTHING RETURNING id",
    )
    .bind(name)
    .bind(&user.subject)
    .bind(json!(first).to_string())
    .bind(revision)
    .bind((!rest.is_empty()).then(|| json!(rest).to_string()))
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| db(e))?
    .ok_or(Status::CONFLICT)?;
    tx.commit().await.map_err(|e| db(e))?;
    f.changed();
    Ok(Json(id))
}

async fn check_removal(
    conn: &mut PgConnection,
    profiles: &Profiles,
    revision: i64,
    name: &str,
    target: &packmesh::Removal,
) -> Api<()> {
    if profiles.mode(name) != Some(Mode::Auto) || target.version.is_empty() {
        return Err(Status::CONFLICT);
    }
    let (platform, agent, explicit): (String, Option<String>, bool) = sqlx::query_as(
        "SELECT platform, agent_version, inventory @> jsonb_build_array($3::jsonb || '{\"dependency\":false}'::jsonb)
         FROM device_access WHERE name=$1 AND token_hash IS NOT NULL
         AND removal_supported AND reported_mode='auto' AND revision=$2
         AND last_seen >= now()-interval '30 minutes'
         AND inventory @> jsonb_build_array($3::jsonb || CASE WHEN platform='windows'
             THEN '{\"removable\":true}'::jsonb ELSE '{}'::jsonb END) FOR UPDATE",
    )
    .bind(name)
    .bind(revision)
    .bind(json!(target).to_string())
    .fetch_optional(conn)
    .await
    .map_err(|e| db(e))?
    .ok_or(Status::CONFLICT)?;
    // Older agents refuse packages that APT marks as automatically installed.
    let automatic = target.source == "apt"
        && agent
            .and_then(|v| semver::Version::parse(&v).ok())
            .is_some_and(|v| v >= semver::Version::new(0, 21, 0));
    if !explicit && !automatic {
        return Err(Status::CONFLICT);
    }
    let platform = serde_json::from_value(json!(platform)).map_err(|e| stored(e))?;
    let wanted = profiles
        .desired_for(name, platform)
        .ok_or(Status::CONFLICT)?;
    let allowed = match target.source.as_str() {
        "winget" | "choco" if platform == Platform::Windows => {
            let id = target.name.to_ascii_lowercase();
            platform.supports(&format!("{}:{id}", target.source))
                && !id.starts_with("packmesh")
                && !id.starts_with("chocolatey")
                && !matches!(
                    id.as_str(),
                    "microsoft.desktopappinstaller" | "microsoft.appinstaller" | "winget"
                )
                && !target.version.eq_ignore_ascii_case("unknown")
                && target.version.as_bytes()[0].is_ascii_alphanumeric()
                && target
                    .version
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"._+-".contains(&c))
                && !wanted.iter().any(|pkg| {
                    pkg.split_once(':')
                        .is_some_and(|(_, name)| name.eq_ignore_ascii_case(&id))
                })
        }
        "flatpak" => !wanted.contains(&format!("flatpak:{}", target.name)),
        "apt" | "pacman" | "foreign" => {
            !wanted.contains(&target.name)
                && !wanted.contains(&format!("aur:{}", target.name))
                && !packmesh::protected_package(&target.name)
        }
        _ => false,
    };
    if !allowed {
        return Err(Status::CONFLICT);
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Sync,
    Packages,
    Profiles,
    Rollouts,
    Access,
    Agent,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Outcome {
    Active,
    Ok,
    Failed,
}

#[derive(Deserialize)]
pub(super) struct Filter {
    before: Option<i64>,
    device: Option<String>,
    kind: Option<Kind>,
    status: Option<Outcome>,
    /// Include successful scheduled syncs, which otherwise bury everything else.
    #[serde(default)]
    routine: bool,
}

pub(super) async fn list(State(f): State<Fleet>, Query(q): Query<Filter>) -> Api<Json<Value>> {
    // Some actions carry a number, as in "publish #7".
    let actions: Option<&[&str]> = q.kind.map(|kind| match kind {
        Kind::Sync => &["sync", "scheduled", "cli"][..],
        Kind::Packages => &["remove"],
        Kind::Profiles => &["publish"],
        Kind::Rollouts => &["rollout"],
        Kind::Access => &[
            "pair",
            "revoke",
            "issue code",
            "issue token",
            "revoke token",
        ],
        // Only in history: servers before 0.21.1 updated one device first.
        Kind::Agent => &["agent canary"],
    });
    const ACTIVE: &[&str] = &["queued", "running", "selected", "offered"];
    const DONE: &[&str] = &["ok", "confirmed"];
    let results: Option<Vec<&str>> = q.status.as_ref().map(|status| match status {
        Outcome::Active => ACTIVE.to_vec(),
        Outcome::Ok => DONE.to_vec(),
        Outcome::Failed => [ACTIVE, DONE].concat(),
    });
    // A failure is any result outside the known active and successful ones.
    let negate = matches!(q.status, Some(Outcome::Failed));
    let text: String = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(o ORDER BY id DESC),'[]')::text FROM (
            SELECT * FROM operations WHERE id < $1
            AND ($2::text IS NULL OR device=$2)
            AND ($3::text[] IS NULL OR split_part(action,' #',1)=ANY($3))
            AND ($4::text[] IS NULL OR (result=ANY($4)) <> $5)
            AND ($6 OR action<>'scheduled' OR result<>'ok')
            ORDER BY id DESC LIMIT 50) o",
    )
    .bind(q.before.unwrap_or(i64::MAX))
    .bind(q.device)
    .bind(actions)
    .bind(results)
    .bind(negate)
    .bind(q.routine)
    .fetch_one(&f.pool)
    .await
    .map_err(|e| db(e))?;
    Ok(Json(serde_json::from_str(&text).map_err(|e| stored(e))?))
}

#[derive(Deserialize)]
pub(super) struct Poll {
    scheduled: bool,
    #[serde(default)]
    removal: bool,
    agent_version: Option<String>,
    since: Option<packmesh::PollStamp>,
}

pub(super) async fn claim(
    State(f): State<Fleet>,
    Path(name): Path<String>,
    h: HeaderMap,
    Json(p): Json<Poll>,
) -> Api<Json<Value>> {
    let mut tx = f.pool.begin().await.map_err(|e| db(e))?;
    if p.agent_version.as_ref().is_some_and(|v| {
        v.is_empty()
            || v.len() > 64
            || !v
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b".-+".contains(&c))
    }) {
        return Err(INVALID);
    }
    let (due, changed, revision, generation): (bool, bool, i64, i32) = sqlx::query_as(
        "SELECT coalesce(greatest(last_seen,last_attempt) <= now()-make_interval(secs=>$3::int),true),
                $4::text IS NOT NULL AND agent_version IS DISTINCT FROM $4
                AND (attempted_version IS DISTINCT FROM $4 OR coalesce(last_seen > version_attempt_at,false)),
                coalesce((SELECT max(revision) FROM profile_revisions),0),
                (update_status IS NOT NULL)::int
         FROM device_access WHERE name=$1 AND token_hash=$2 FOR UPDATE",
    )
    .bind(&name)
    .bind(bearer(&h)?.as_slice())
    .bind(INTERVAL)
    .bind(p.agent_version.as_deref())
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| db(e))?
    .ok_or(DENIED)?;
    // The generation wakes a new agent once its first waiting report makes it eligible.
    let stamp = packmesh::PollStamp {
        revision,
        server_version: updates::TARGET.into(),
        update_generation: generation,
    };
    let refresh = p.since.as_ref().is_some_and(|last| last != &stamp);
    let capable = p.scheduled && p.since.is_some() && p.removal;
    let capability_changed = p.scheduled
        && sqlx::query(
            "UPDATE device_access SET removal_supported=$2 WHERE name=$1 AND removal_supported<>$2",
        )
        .bind(&name)
        .bind(capable)
        .execute(&mut *tx)
        .await
        .map_err(|e| db(e))?
        .rows_affected()
            > 0;
    let claimed: Option<(i64, Option<String>)> = sqlx::query_as(
        "UPDATE operations SET result='running',started_at=now()
         WHERE device=$1 AND $2 AND result='queued' AND requested_at >= now()-interval '5 minutes'
         AND (removal IS NULL OR ($3 AND removal_revision=$4 AND EXISTS (
           SELECT FROM device_access WHERE name=$1 AND last_seen <= operations.requested_at)))
         RETURNING id,removal::text",
    )
    .bind(&name)
    .bind(p.scheduled)
    .bind(capable)
    .bind(revision)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| db(e))?;
    let (mut id, removal) = claimed.unzip();
    let removal = removal
        .flatten()
        .map(|s| serde_json::from_str(&s))
        .transpose()
        .map_err(|e| stored(e))?;
    // A rollout must not wait for the full inventory interval. Wake once per
    // eligible target; the actual claim still rechecks mode, window and wave.
    let mut wake: Option<i64> = if p.scheduled && id.is_none() && !due && !changed {
        sqlx::query_scalar(
            "SELECT rollout FROM rollout_targets t WHERE t.name=$1 AND t.enrollment=$2
            AND NOT t.wake_sent AND t.state='pending' AND t.starts<=extract(epoch FROM now())
            AND t.ends>extract(epoch FROM now()) AND NOT EXISTS (
              SELECT FROM rollout_targets other WHERE other.rollout=t.rollout AND
              (other.state='failed' OR (other.wave<t.wave AND other.state<>'success')))",
        )
        .bind(&name)
        .bind(bearer(&h)?.as_slice())
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| db(e))?
    } else {
        None
    };
    // Keep the one-time wake-up until every group window is open.
    if wake.is_some() {
        let profiles =
            Profiles::parse(&current(&mut tx).await?.1.to_string()).map_err(|e| stored(e))?;
        if maintenance::closes(&mut tx, &profiles, &name)
            .await?
            .is_none()
        {
            wake = None;
        }
    }
    let early = id.is_none() && p.scheduled && !due && (changed || refresh || wake.is_some());
    if id.is_none() && (due || early || !p.scheduled) {
        id = sqlx::query_scalar(
            "INSERT INTO operations(device,actor,action,result,started_at)
         VALUES($1,'agent',$2,'running',now()) ON CONFLICT DO NOTHING RETURNING id",
        )
        .bind(&name)
        .bind(if p.scheduled { "scheduled" } else { "cli" })
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| db(e))?;
    }
    // A failed early scan must neither repeat on every poll nor delay the normal retry.
    if id.is_some() {
        if let Some(rollout) = wake {
            sqlx::query("UPDATE rollout_targets SET wake_sent=true WHERE rollout=$1 AND name=$2")
                .bind(rollout)
                .bind(&name)
                .execute(&mut *tx)
                .await
                .map_err(|e| db(e))?;
        }
        sqlx::query(
            "UPDATE device_access SET attempted_version=$2, version_attempt_at=now(),
             last_attempt=CASE WHEN $3 THEN last_attempt ELSE now() END WHERE name=$1",
        )
        .bind(&name)
        .bind(p.agent_version.as_deref())
        .bind(early)
        .execute(&mut *tx)
        .await
        .map_err(|e| db(e))?;
    }
    tx.commit().await.map_err(|e| db(e))?;
    if id.is_some() || capability_changed {
        f.changed();
    }
    // Older agents expect a bare number or null.
    Ok(Json(if p.since.is_some() {
        json!(packmesh::PollReply {
            operation_id: id,
            removal,
            stamp
        })
    } else {
        json!(id)
    }))
}

// Only the first completion can update the snapshot or contribute a failure.
pub(super) async fn finish(
    conn: &mut PgConnection,
    name: &str,
    id: i64,
    result: &str,
) -> Api<bool> {
    let changed = sqlx::query(
        "UPDATE operations SET result=$3,finished_at=now()
         WHERE device=$1 AND id=$2 AND result='running'
         AND (removal IS NULL OR $3 <> 'ok' OR EXISTS (
           SELECT FROM device_access a WHERE a.name=$1 AND a.inventory IS NOT NULL
             AND a.reported_mode='auto' AND a.revision=removal_revision
             AND NOT EXISTS (SELECT FROM jsonb_array_elements(a.inventory) item
               WHERE CASE WHEN removal->>'source' IN ('winget','choco') THEN
                 item->>'source'=removal->>'source' AND lower(item->>'name')=lower(removal->>'name')
               ELSE item->>'name'=removal->>'name'
                 AND (item->>'source'='flatpak')=(removal->>'source'='flatpak') END)))",
    )
    .bind(name)
    .bind(id)
    .bind(result)
    .execute(&mut *conn)
    .await
    .map_err(|e| db(e))?;
    if changed.rows_affected() == 1 {
        // One failure does not stop the others. A newer profile does: it may want them.
        sqlx::query(
            "INSERT INTO operations(device,actor,action,result,removal,removal_revision,removal_next,removal_failed)
             SELECT device,actor,action,'queued',removal_next->0,removal_revision,nullif(removal_next - 0,'[]'),
                CASE WHEN result='ok' THEN removal_failed
                     ELSE coalesce(removal_failed,'[]') || jsonb_build_array(removal->'name') END
             FROM operations WHERE id=$1 AND removal_next IS NOT NULL
             AND removal_revision=(SELECT max(revision) FROM profile_revisions)
             ON CONFLICT DO NOTHING",
        )
        .bind(id)
        .execute(conn)
        .await
        .map_err(|e| db(e))?;
        return Ok(true);
    }
    sqlx::query(
        "SELECT id FROM operations
         WHERE device=$1 AND id=$2 AND result=$3 AND finished_at IS NOT NULL",
    )
    .bind(name)
    .bind(id)
    .bind(result)
    .fetch_optional(conn)
    .await
    .map_err(|e| db(e))?
    .ok_or(Status::CONFLICT)?;
    Ok(false)
}

#[derive(Deserialize)]
pub(super) struct Failure {
    operation_id: i64,
    reason: String,
    #[serde(default)]
    problems: Vec<String>,
}

pub(super) async fn fail(
    State(f): State<Fleet>,
    Path(name): Path<String>,
    h: HeaderMap,
    Json(r): Json<Failure>,
) -> Api<Status> {
    let mut tx = f.pool.begin().await.map_err(|e| db(e))?;
    sqlx::query("SELECT name FROM device_access WHERE name=$1 AND token_hash=$2 FOR UPDATE")
        .bind(&name)
        .bind(bearer(&h)?.as_slice())
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| db(e))?
        .ok_or(DENIED)?;
    if !matches!(
        r.reason.as_str(),
        "apply_failed" | "files_failed" | "plan_failed" | "inventory_failed" | "report_failed"
    ) {
        return Err(INVALID);
    }
    if finish(&mut tx, &name, r.operation_id, &r.reason).await? {
        problems::record(&mut tx, &name, &r.problems).await?;
    }
    tx.commit().await.map_err(|e| db(e))?;
    f.changed();
    Ok(Status::NO_CONTENT)
}

pub(super) async fn metrics(State(pool): State<PgPool>) -> Api<impl IntoResponse> {
    use std::fmt::Write;
    type MetricRow = (
        String,
        Option<i64>,
        i32,
        i64,
        String,
        String,
        Option<i64>,
        Option<i64>,
    );
    let rows: Vec<MetricRow> = sqlx::query_as(
        "SELECT name,floor(extract(epoch FROM last_seen))::bigint,cardinality(missing),
        (SELECT count(*) FROM operations WHERE device=name AND result='apply_failed'),
        coalesce(reported_mode,'unknown'),coalesce(agent_version,'unknown'),
        (system_info->>'pending_updates')::bigint, (system_info->>'vulnerable_packages')::bigint
        FROM device_access WHERE token_hash IS NOT NULL ORDER BY name",
    )
    .fetch_all(&pool)
    .await
    .map_err(|e| db(e))?;
    let mut text = String::new();
    for (metric, kind) in [
        ("last_report_timestamp_seconds", "gauge"),
        ("missing_packages", "gauge"),
        ("apply_failures_total", "counter"),
        ("sync_interval_seconds", "gauge"),
        ("pending_updates", "gauge"),
        ("vulnerable_packages", "gauge"),
        ("info", "gauge"),
    ] {
        writeln!(text, "# TYPE packmesh_device_{metric} {kind}").unwrap();
        for (device, last, missing, failures, mode, version, pending, vulnerable) in &rows {
            // Names, modes and versions are restricted to safe ASCII at ingestion.
            let mut labels = format!("device=\"{device}\"");
            let value = match metric {
                "last_report_timestamp_seconds" => match last {
                    Some(t) => *t,
                    None => continue,
                },
                "missing_packages" => i64::from(*missing),
                "apply_failures_total" => *failures,
                "sync_interval_seconds" => i64::from(INTERVAL),
                "pending_updates" => match pending {
                    Some(n) => *n,
                    None => continue,
                },
                "vulnerable_packages" => match vulnerable {
                    Some(n) => *n,
                    None => continue,
                },
                _ => {
                    write!(labels, ",mode=\"{mode}\",agent_version=\"{version}\"").unwrap();
                    1
                }
            };
            writeln!(text, "packmesh_device_{metric}{{{labels}}} {value}").unwrap();
        }
    }
    let groups: Vec<(String, String)> = sqlx::query_as(
        "SELECT name, jsonb_array_elements_text(p.profiles->'devices'->name->'groups') AS member
        FROM device_access, (SELECT profiles FROM profile_revisions ORDER BY revision DESC LIMIT 1) p
        WHERE token_hash IS NOT NULL ORDER BY name, member",
    )
    .fetch_all(&pool)
    .await
    .map_err(|e| db(e))?;
    writeln!(text, "# TYPE packmesh_device_group gauge").unwrap();
    for (device, group) in &groups {
        // Unlike device names, group names may contain any character.
        let group = group
            .replace('\\', "\\\\")
            .replace('"', "\\\"")
            .replace('\n', "\\n");
        writeln!(
            text,
            "packmesh_device_group{{device=\"{device}\",group=\"{group}\"}} 1"
        )
        .unwrap();
    }
    Ok((
        [(
            header::CONTENT_TYPE,
            "text/plain; version=0.0.4; charset=utf-8",
        )],
        text,
    ))
}
