use super::*;
use std::collections::BTreeMap;

type Intervals = Vec<(i64, i64)>;

/// Reject names PostgreSQL cannot resolve before they reach a published profile.
pub(super) async fn check_timezones(conn: &mut PgConnection, profiles: &Profiles) -> Api<()> {
    if profiles.maintenance().is_empty() {
        return Ok(());
    }
    let known: bool = sqlx::query_scalar(
        "SELECT NOT EXISTS (SELECT value->>'timezone' FROM jsonb_each($1::jsonb)
         EXCEPT SELECT name FROM pg_timezone_names)",
    )
    .bind(json!(profiles.maintenance()).to_string())
    .fetch_one(conn)
    .await
    .map_err(|e| db(e))?;
    if known { Ok(()) } else { Err(INVALID) }
}

/// Occurrences of every group window that overlap `from..to`, as Unix seconds.
/// PostgreSQL applies time zone rules, so windows follow daylight saving time.
pub(super) async fn occurrences(
    conn: &mut PgConnection,
    profiles: &Profiles,
    from: i64,
    to: i64,
) -> Api<BTreeMap<String, Intervals>> {
    let mut groups: BTreeMap<String, Intervals> = BTreeMap::new();
    if profiles.maintenance().is_empty() {
        return Ok(groups);
    }
    let rows: Vec<(String, i64, i64)> = sqlx::query_as(
        "SELECT g.key, extract(epoch FROM w.starts)::bigint, extract(epoch FROM w.ends)::bigint
         FROM jsonb_each($1::jsonb) AS g
         CROSS JOIN LATERAL jsonb_to_record(g.value)
             AS p(timezone text, days text[], start time, \"end\" time)
         CROSS JOIN LATERAL generate_series(
             date_trunc('day', to_timestamp($2::bigint) AT TIME ZONE p.timezone) - interval '1 day',
             date_trunc('day', to_timestamp($3::bigint) AT TIME ZONE p.timezone),
             interval '1 day') AS day
         CROSS JOIN LATERAL (SELECT
             (day + p.start) AT TIME ZONE p.timezone AS starts,
             (day + p.\"end\" + CASE WHEN p.\"end\" < p.start THEN interval '1 day' ELSE interval '0' END)
                 AT TIME ZONE p.timezone AS ends) AS w
         WHERE to_char(day, 'dy') = ANY(p.days) AND w.starts < w.ends
           AND w.starts < to_timestamp($3::bigint) AND w.ends > to_timestamp($2::bigint)
         ORDER BY w.starts",
    )
    .bind(json!(profiles.maintenance()).to_string())
    .bind(from)
    .bind(to)
    .fetch_all(conn)
    .await
    .map_err(|e| db(e))?;
    for (group, starts, ends) in rows {
        groups.entry(group).or_default().push((starts, ends));
    }
    Ok(groups)
}

/// Times when all of the device's groups allow upgrades. None means unrestricted.
pub(super) fn allowed(
    profiles: &Profiles,
    name: &str,
    occurrences: &BTreeMap<String, Intervals>,
) -> Option<Intervals> {
    profiles
        .maintenance_groups(name)
        .into_iter()
        .map(|group| occurrences.get(group).cloned().unwrap_or_default())
        .reduce(|a, b| {
            a.iter()
                .flat_map(|x| b.iter().map(|y| (x.0.max(y.0), x.1.min(y.1))))
                .filter(|(starts, ends)| starts < ends)
                .collect()
        })
}

pub(super) async fn now(conn: &mut PgConnection) -> Api<i64> {
    sqlx::query_scalar("SELECT floor(extract(epoch FROM clock_timestamp()))::bigint")
        .fetch_one(conn)
        .await
        .map_err(|e| db(e))
}

/// When the device's open window closes. None means it is closed now.
pub(super) async fn closes(
    conn: &mut PgConnection,
    profiles: &Profiles,
    name: &str,
) -> Api<Option<i64>> {
    let now = now(conn).await?;
    let windows = occurrences(conn, profiles, now, now + 1).await?;
    Ok(match allowed(profiles, name, &windows) {
        None => Some(i64::MAX),
        Some(open) => open.first().map(|(_, ends)| *ends),
    })
}
