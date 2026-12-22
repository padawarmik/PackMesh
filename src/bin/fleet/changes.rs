use super::*;
use axum::extract::Query;

/// Record how a new inventory differs from the stored one. Call before replacing
/// it, in the same transaction. A missing inventory on either side is unknown,
/// not empty, so it produces no changes.
pub(super) async fn record(
    conn: &mut PgConnection,
    name: &str,
    token: &[u8],
    inventory: Option<&str>,
) -> Api<()> {
    let Some(inventory) = inventory else {
        return Ok(());
    };
    // Lock first: concurrent reports must not compare against the same snapshot.
    let previous: Option<Option<String>> = sqlx::query_scalar(
        "SELECT inventory::text FROM device_access WHERE name=$1 AND token_hash=$2 FOR UPDATE",
    )
    .bind(name)
    .bind(token)
    .fetch_optional(&mut *conn)
    .await
    .map_err(|e| db(e))?;
    let Some(previous) = previous.flatten() else {
        return Ok(());
    };
    // Pacman and foreign packages share a namespace; the other sources have their own.
    sqlx::query(
        "WITH items AS (
            SELECT side, item->>'source' AS source, item->>'name' AS name, item->>'version' AS version,
                CASE WHEN item->>'source' = 'flatpak' THEN 'flatpak:' || (item->>'name')
                     WHEN item->>'source' IN ('winget','choco','registry')
                     THEN (item->>'source') || ':' || lower(item->>'name')
                     ELSE item->>'name' END AS key
            FROM (VALUES ('old', $2::jsonb), ('new', $3::jsonb)) AS snapshots(side, inventory),
                jsonb_array_elements(inventory) AS item
        )
        INSERT INTO package_changes(device, source, name, old_version, new_version)
        SELECT $1, coalesce(n.source, o.source), coalesce(n.name, o.name), o.version, n.version
        FROM (SELECT * FROM items WHERE side='old') o
        FULL JOIN (SELECT * FROM items WHERE side='new') n USING (key)
        WHERE o.version IS DISTINCT FROM n.version
        ORDER BY key",
    )
    .bind(name)
    .bind(previous)
    .bind(inventory)
    .execute(conn)
    .await
    .map_err(|e| db(e))?;
    Ok(())
}

#[derive(Deserialize)]
pub(super) struct Page {
    before: Option<i64>,
}

pub(super) async fn list(
    State(f): State<Fleet>,
    Path(name): Path<String>,
    Query(page): Query<Page>,
) -> Api<Json<Value>> {
    let text: String = sqlx::query_scalar(
        "SELECT coalesce(json_agg(json_build_object('id',id,'at',reported_at,'source',source,
            'name',name,'old',old_version,'new',new_version) ORDER BY id DESC),'[]')::text
         FROM (SELECT * FROM package_changes WHERE device=$1 AND id < $2 ORDER BY id DESC LIMIT 100) c",
    )
    .bind(name)
    .bind(page.before.unwrap_or(i64::MAX))
    .fetch_one(&f.pool)
    .await
    .map_err(|e| db(e))?;
    Ok(Json(serde_json::from_str(&text).map_err(|e| stored(e))?))
}
