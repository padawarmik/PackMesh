use super::*;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Schedule {
    starts: i64,
    ends: i64,
    devices: Vec<String>,
}

/// Older Windows agents ignore scheduled upgrades and would block their wave.
fn supported(platform: Option<&str>, agent: Option<&str>) -> bool {
    platform != Some("windows")
        || agent
            .and_then(|v| semver::Version::parse(v).ok())
            .is_some_and(|v| v >= semver::Version::new(0, 20, 0))
}

// Serialize dispatch with outcomes and profile changes, including across replicas.
async fn locked(f: &Fleet) -> Api<sqlx::Transaction<'_, sqlx::Postgres>> {
    let mut tx = f.pool.begin().await.map_err(|e| db(e))?;
    sqlx::query("SELECT pg_advisory_xact_lock('profile_revisions'::regclass::bigint)")
        .execute(&mut *tx)
        .await
        .map_err(|e| db(e))?;
    Ok(tx)
}

pub(super) async fn schedule(
    State(f): State<Fleet>,
    axum::Extension(user): axum::Extension<oidc::User>,
    Json(s): Json<Schedule>,
) -> Api<Json<Value>> {
    let mut tx = locked(&f).await?;
    let profiles =
        Profiles::parse(&current(&mut tx).await?.1.to_string()).map_err(|e| stored(e))?;
    let mut seen = std::collections::HashSet::new();
    if s.devices.is_empty()
        || s.devices.len() > 256
        || s.devices
            .iter()
            .any(|n| !seen.insert(n) || profiles.mode(n) != Some(Mode::Auto))
        || s.starts < 0
        || s.ends <= s.starts
        || s.ends - s.starts > 86400
    {
        return Err(INVALID);
    }
    let now = maintenance::now(&mut tx).await?;
    if s.ends <= now {
        return Err(INVALID);
    }
    // Reject jobs that would only expire because a group window never opens.
    let windows = maintenance::occurrences(&mut tx, &profiles, s.starts.max(now), s.ends).await?;
    if s.devices.iter().any(|name| {
        maintenance::allowed(&profiles, name, &windows).is_some_and(|open| open.is_empty())
    }) {
        return Err(Status::PRECONDITION_FAILED);
    }
    let busy: bool = sqlx::query_scalar("SELECT EXISTS (
        SELECT rollout FROM rollout_targets WHERE ends > extract(epoch FROM clock_timestamp())
        GROUP BY rollout HAVING bool_or(state='running') OR (bool_or(state='pending') AND NOT bool_or(state='failed')))")
        .fetch_one(&mut *tx).await.map_err(|e| db(e))?;
    if busy {
        return Err(Status::CONFLICT);
    }
    let agents: Vec<(Option<String>, Option<String>)> =
        sqlx::query_as("SELECT platform, agent_version FROM device_access WHERE name = ANY($1)")
            .bind(&s.devices)
            .fetch_all(&mut *tx)
            .await
            .map_err(|e| db(e))?;
    if !agents
        .iter()
        .all(|(platform, agent)| supported(platform.as_deref(), agent.as_deref()))
    {
        return Err(INVALID);
    }
    let id: i64 = sqlx::query_scalar("SELECT nextval('rollout_id')")
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| db(e))?;
    let rows = sqlx::query(
        "INSERT INTO rollout_targets (rollout,starts,ends,wave,name,enrollment)
        SELECT $1,$2,$3,CASE WHEN pos=1 THEN 1 WHEN pos<=4 THEN 2 ELSE 3 END,d.name,d.token_hash
        FROM unnest($4::text[]) WITH ORDINALITY AS t(name,pos) JOIN device_access d USING(name)
        WHERE token_hash IS NOT NULL",
    )
    .bind(id)
    .bind(s.starts)
    .bind(s.ends)
    .bind(&s.devices)
    .execute(&mut *tx)
    .await
    .map_err(|e| db(e))?;
    if rows.rows_affected() != s.devices.len() as u64 {
        return Err(INVALID);
    }
    operations::record(&mut tx, &user.subject, &format!("rollout #{id}"), None).await?;
    tx.commit().await.map_err(|e| db(e))?;
    f.changed();
    Ok(Json(json!({"id":id})))
}

pub(super) async fn list(State(f): State<Fleet>) -> Api<Json<Value>> {
    // As in report(), a failure skips pending targets but not already running ones.
    let rows: Vec<(i64, i64, i64, i64, bool)> = sqlx::query_as(
        "SELECT rollout, starts, ends, count(*),
            ends <= extract(epoch FROM statement_timestamp()) OR NOT (
                bool_or(state='running') OR (bool_or(state='pending') AND NOT bool_or(state='failed'))
            )
         FROM rollout_targets GROUP BY rollout, starts, ends ORDER BY rollout DESC LIMIT 20",
    )
    .fetch_all(&f.pool)
    .await
    .map_err(|e| db(e))?;
    Ok(Json(Value::Array(
        rows.into_iter()
            .map(|(id, starts, ends, count, done)| {
                json!({"id":id,"starts":starts,"ends":ends,"count":count,"final":done})
            })
            .collect(),
    )))
}

pub(super) async fn report(State(f): State<Fleet>, Path(id): Path<i64>) -> Api<Json<Value>> {
    let text: String = sqlx::query_scalar(
        "WITH results AS (
        SELECT starts,ends,wave,name,snapshot, CASE
        WHEN state='pending' AND bool_or(state='failed') OVER () THEN 'skipped'
        WHEN state IN ('pending','running') AND ends<=extract(epoch FROM statement_timestamp()) THEN 'expired'
        ELSE state END AS outcome FROM rollout_targets WHERE rollout=$1
    ), waves AS (
        SELECT starts,ends,wave,bool_and(outcome NOT IN ('pending','running')) AS final,
        json_agg(json_build_object('device',name,'status',outcome,'snapshot',snapshot) ORDER BY name) AS devices
        FROM results GROUP BY starts,ends,wave
    ) SELECT json_build_object('id',$1,'starts',starts,'ends',ends,'final',bool_and(final),
        'waves',json_agg(json_build_object('wave',wave,'final',final,'devices',devices) ORDER BY wave))::text
        FROM waves GROUP BY starts,ends",
    )
        .bind(id).fetch_optional(&f.pool).await.map_err(|e| db(e))?.ok_or(Status::NOT_FOUND)?;
    Ok(Json(serde_json::from_str(&text).map_err(|e| stored(e))?))
}

pub(super) async fn claim(
    State(f): State<Fleet>,
    h: HeaderMap,
    Path(name): Path<String>,
) -> Api<Json<Value>> {
    let hash = bearer(&h)?;
    let mut tx = locked(&f).await?;
    let platform: Option<String> = sqlx::query_scalar(
        "SELECT platform FROM device_access WHERE name=$1 AND token_hash=$2 FOR SHARE",
    )
    .bind(&name)
    .bind(hash.as_slice())
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| db(e))?
    .ok_or(DENIED)?;
    let windows = requested_platform(&h)? == Platform::Windows;
    // Windows asks at every sync, also before its first report after pairing.
    if windows && platform.is_none() {
        return Ok(Json(Value::Null));
    }
    if windows != (platform.as_deref() == Some("windows")) {
        return Err(DENIED);
    }
    let profiles =
        Profiles::parse(&current(&mut tx).await?.1.to_string()).map_err(|e| stored(e))?;
    if profiles.mode(&name) != Some(Mode::Auto) {
        return Err(DENIED);
    }
    let Some(closes) = maintenance::closes(&mut tx, &profiles, &name).await? else {
        return Ok(Json(Value::Null));
    };
    let job: Option<(i64,i64,i64)> = sqlx::query_as(
        "UPDATE rollout_targets t SET state='running'
        FROM device_access d WHERE d.name=$1 AND d.token_hash=$2 AND t.name=d.name AND t.enrollment=d.token_hash
        AND t.state='pending' AND t.starts<=extract(epoch FROM statement_timestamp())
        AND t.ends>extract(epoch FROM statement_timestamp()) AND NOT EXISTS (
          SELECT FROM rollout_targets other WHERE other.rollout=t.rollout AND
          (other.state='failed' OR (other.wave<t.wave AND other.state<>'success')))
        RETURNING t.rollout,t.starts,t.ends",
    )
        .bind(&name).bind(hash.as_slice()).fetch_optional(&mut *tx).await.map_err(|e| db(e))?;
    tx.commit().await.map_err(|e| db(e))?;
    Ok(Json(
        job.map(|(id, starts, ends)| {
            // The installer enforces this deadline, so it must not outlive the group window.
            let ends = ends.min(closes);
            let mut job = json!({"id":id,"starts":starts,"ends":ends});
            if h.contains_key("x-packmesh-signed-rollout")
                && let Some(key) = &f.rollout_key
            {
                use ed25519_dalek::Signer;
                let message = packmesh::rollout_message(&name, id, starts as u64, ends as u64);
                job["signature"] = json!(hex::encode(key.sign(&message).to_bytes()));
            }
            job
        })
        .unwrap_or(Value::Null),
    ))
}

#[derive(Deserialize)]
pub(super) struct Outcome {
    success: bool,
    snapshot: Option<i64>,
}

pub(super) async fn finish(
    State(f): State<Fleet>,
    h: HeaderMap,
    Path((name, id)): Path<(String, i64)>,
    Json(result): Json<Outcome>,
) -> Api<Status> {
    let hash = bearer(&h)?;
    let windows = requested_platform(&h)? == Platform::Windows;
    let mut tx = locked(&f).await?;
    let rows = sqlx::query(
        "UPDATE rollout_targets t SET state=$4,snapshot=$5 FROM device_access d
        WHERE d.name=$1 AND d.token_hash=$2 AND t.name=d.name AND t.enrollment=d.token_hash
        AND (d.platform IS NOT DISTINCT FROM 'windows')=$6 AND t.rollout=$3 AND t.state='running' AND t.ends>extract(epoch FROM statement_timestamp())",
    )
        .bind(name).bind(hash.as_slice()).bind(id).bind(if result.success {"success"} else {"failed"}).bind(result.snapshot).bind(windows)
        .execute(&mut *tx).await.map_err(|e| db(e))?;
    if rows.rows_affected() != 1 {
        return Err(Status::CONFLICT);
    }
    tx.commit().await.map_err(|e| db(e))?;
    Ok(Status::NO_CONTENT)
}

#[test]
fn windows_needs_an_agent_that_upgrades_packages() {
    for (platform, agent, expected) in [
        (Some("arch"), None, true),
        (None, None, true),
        (Some("windows"), None, false),
        (Some("windows"), Some("0.19.1"), false),
        (Some("windows"), Some("0.20.0"), true),
        (Some("windows"), Some("1.0.0"), true),
        (Some("windows"), Some("x"), false),
    ] {
        assert_eq!(
            supported(platform, agent),
            expected,
            "{platform:?} {agent:?}"
        );
    }
}
