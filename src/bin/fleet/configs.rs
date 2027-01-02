//! Application configs proposed by devices. Publishing one is a normal profile change.
use super::*;
use packmesh::{ConfigFiles, check_config};

const PER_DEVICE: i64 = 20;

/// Store files from a device for review. Returns false if they are already published.
pub(super) async fn propose(
    State(f): State<Fleet>,
    h: HeaderMap,
    Path((name, app)): Path<(String, String)>,
    Json(files): Json<ConfigFiles>,
) -> Api<Json<bool>> {
    let (_, profiles, _) = authorized(&f, &h, &name).await?;
    check_config(&app, &files).map_err(|_| INVALID)?;
    let waiting = profiles.config(&app) != Some(&files);
    let result = sqlx::query(
        "UPDATE device_access SET config_drafts = config_drafts - $3::text ||
            CASE WHEN $4 THEN jsonb_build_object($3::text, jsonb_build_object(
                'files', $5::jsonb, 'at', extract(epoch FROM now()))) ELSE '{}' END
         WHERE name=$1 AND token_hash=$2
         AND (SELECT count(*) FROM jsonb_object_keys(config_drafts - $3::text)) < $6",
    )
    .bind(&name)
    .bind(bearer(&h)?.as_slice())
    .bind(&app)
    .bind(waiting)
    .bind(json!(files).to_string())
    .bind(PER_DEVICE)
    .execute(&f.pool)
    .await
    .map_err(|e| db(e))?;
    if result.rows_affected() == 0 {
        return Err(Status::CONFLICT);
    }
    f.changed();
    Ok(Json(waiting))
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

/// Call in the transaction that publishes the profiles.
pub(super) async fn drop_published(conn: &mut PgConnection, profiles: &str) -> Api<()> {
    sqlx::query(
        "UPDATE device_access SET config_drafts = (
            SELECT coalesce(jsonb_object_agg(app, draft), '{}') FROM jsonb_each(config_drafts) d(app, draft)
            WHERE draft->'files' IS DISTINCT FROM $1::jsonb->'configs'->app->'files')
         WHERE config_drafts <> '{}'",
    )
    .bind(profiles)
    .execute(conn)
    .await
    .map_err(|e| db(e))?;
    Ok(())
}

/// A report covers only assigned configs and known states.
pub(super) fn valid_report(
    report: &std::collections::BTreeMap<String, String>,
    profiles: &Profiles,
    name: &str,
) -> bool {
    let assigned = profiles.configs(name);
    report.iter().all(|(app, state)| {
        assigned.contains_key(app.as_str())
            && matches!(state.as_str(), "ok" | "pending" | "conflict" | "failed")
    })
}
