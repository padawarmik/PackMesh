use super::*;
use axum::Extension;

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
        .bind(actor).bind(action).bind(device).execute(conn).await.map_err(|_|DB)?;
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
    .map_err(|_| DB)?;
    Ok(rows.rows_affected() > 0)
}

pub(super) async fn sweep(f: Fleet) {
    loop {
        match expire(&f.pool).await {
            Ok(true) => {
                f.changes.send_replace(());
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
    let mut tx = f.pool.begin().await.map_err(|_| DB)?;
    sqlx::query(
        "SELECT name FROM device_access WHERE name=$1 AND token_hash IS NOT NULL FOR UPDATE",
    )
    .bind(&name)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|_| DB)?
    .ok_or(Status::NOT_FOUND)?;
    let id=sqlx::query_scalar(
        "INSERT INTO operations(device,actor,action,result) VALUES($1,$2,'sync','queued')
        ON CONFLICT(device) WHERE finished_at IS NULL DO UPDATE SET device=excluded.device RETURNING id",
    )
        .bind(name).bind(user.subject).fetch_one(&mut *tx).await.map_err(|_|DB)?;
    tx.commit().await.map_err(|_| DB)?;
    f.changes.send_replace(());
    Ok(Json(id))
}

#[derive(Deserialize)]
pub(super) struct Poll {
    scheduled: bool,
    agent_version: Option<String>,
    since: Option<packmesh::PollStamp>,
}

pub(super) async fn claim(
    State(f): State<Fleet>,
    Path(name): Path<String>,
    h: HeaderMap,
    Json(p): Json<Poll>,
) -> Api<Json<Value>> {
    let mut tx = f.pool.begin().await.map_err(|_| DB)?;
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
                (update_status IS NOT NULL)::int + 2 * EXISTS(
                    SELECT FROM operations WHERE canary_version=$5 AND result='confirmed')::int
         FROM device_access WHERE name=$1 AND token_hash=$2 FOR UPDATE",
    )
    .bind(&name)
    .bind(bearer(&h)?.as_slice())
    .bind(INTERVAL)
    .bind(p.agent_version.as_deref())
    .bind(updates::TARGET)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|_| DB)?
    .ok_or(DENIED)?;
    // Bit 0 wakes a newly opted-in agent once its first waiting report makes
    // it eligible. Bit 1 releases waiting peers only after canary confirmation.
    let stamp = packmesh::PollStamp {
        revision,
        server_version: updates::TARGET.into(),
        update_generation: generation,
    };
    let refresh = p.since.as_ref().is_some_and(|last| last != &stamp);
    let mut id=sqlx::query_scalar(
        "UPDATE operations SET result='running',started_at=now()
         WHERE device=$1 AND $2 AND result='queued' AND requested_at >= now()-interval '5 minutes' RETURNING id",
    )
        .bind(&name).bind(p.scheduled).fetch_optional(&mut *tx).await.map_err(|_|DB)?;
    // A rollout must not wait for the full inventory interval. Wake once per
    // eligible target; the actual claim still rechecks mode, window and wave.
    let wake: Option<i64> = if p.scheduled
        && id.is_none()
        && !due
        && !changed
        && requested_platform(&h)? != Platform::Windows
    {
        sqlx::query_scalar(
            "SELECT rollout FROM rollout_targets t WHERE t.name=$1 AND t.enrollment=$2
            AND NOT EXISTS (SELECT FROM device_access WHERE name=$1 AND platform='windows')
            AND NOT t.wake_sent AND t.state='pending' AND t.starts<=extract(epoch FROM now())
            AND t.ends>extract(epoch FROM now()) AND NOT EXISTS (
              SELECT FROM rollout_targets other WHERE other.rollout=t.rollout AND
              (other.state='failed' OR (other.wave<t.wave AND other.state<>'success')))",
        )
        .bind(&name)
        .bind(bearer(&h)?.as_slice())
        .fetch_optional(&mut *tx)
        .await
        .map_err(|_| DB)?
    } else {
        None
    };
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
        .map_err(|_| DB)?;
    }
    // A failed early scan must neither repeat on every poll nor delay the normal retry.
    if id.is_some() {
        if let Some(rollout) = wake {
            sqlx::query("UPDATE rollout_targets SET wake_sent=true WHERE rollout=$1 AND name=$2")
                .bind(rollout)
                .bind(&name)
                .execute(&mut *tx)
                .await
                .map_err(|_| DB)?;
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
        .map_err(|_| DB)?;
    }
    tx.commit().await.map_err(|_| DB)?;
    if id.is_some() {
        f.changes.send_replace(());
    }
    // Older agents expect a bare number or null.
    Ok(Json(if p.since.is_some() {
        json!(packmesh::PollReply {
            operation_id: id,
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
         WHERE device=$1 AND id=$2 AND result='running'",
    )
    .bind(name)
    .bind(id)
    .bind(result)
    .execute(&mut *conn)
    .await
    .map_err(|_| DB)?;
    if changed.rows_affected() == 1 {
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
    .map_err(|_| DB)?
    .ok_or(Status::CONFLICT)?;
    Ok(false)
}

#[derive(Deserialize)]
pub(super) struct Failure {
    operation_id: i64,
    reason: String,
}

pub(super) async fn fail(
    State(f): State<Fleet>,
    Path(name): Path<String>,
    h: HeaderMap,
    Json(r): Json<Failure>,
) -> Api<Status> {
    let mut tx = f.pool.begin().await.map_err(|_| DB)?;
    sqlx::query("SELECT name FROM device_access WHERE name=$1 AND token_hash=$2 FOR UPDATE")
        .bind(&name)
        .bind(bearer(&h)?.as_slice())
        .fetch_optional(&mut *tx)
        .await
        .map_err(|_| DB)?
        .ok_or(DENIED)?;
    if !matches!(
        r.reason.as_str(),
        "apply_failed" | "files_failed" | "plan_failed" | "inventory_failed" | "report_failed"
    ) {
        return Err(INVALID);
    }
    if finish(&mut tx, &name, r.operation_id, &r.reason).await? {
        updates::observe(&mut tx, &name, None, None, true).await?;
    }
    tx.commit().await.map_err(|_| DB)?;
    f.changes.send_replace(());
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
    .map_err(|_| DB)?;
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
    Ok((
        [(
            header::CONTENT_TYPE,
            "text/plain; version=0.0.4; charset=utf-8",
        )],
        text,
    ))
}
