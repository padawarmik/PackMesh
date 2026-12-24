use super::*;
use semver::Version;

pub(super) const TARGET: &str = env!("CARGO_PKG_VERSION");

/// Platforms that install the same package.
fn family(platform: Platform) -> &'static str {
    match platform {
        Platform::Arch => "arch",
        Platform::Debian | Platform::Ubuntu => "apt",
        Platform::Windows => "windows",
    }
}

// A success on one package says nothing about the others, so each has its own canary.
pub(super) fn canary(platform: Platform) -> String {
    match family(platform) {
        "arch" => TARGET.into(),
        family => format!("{TARGET}/{family}"),
    }
}

// A waiting report advertises updater support; a legacy version string alone
// must not strand the fleet on an agent that cannot act on the offer.
pub(super) async fn offer(
    pool: &PgPool,
    profiles: &Profiles,
    revision: i64,
    name: &str,
    token: &[u8],
    platform: Platform,
) -> Api<Option<bool>> {
    if !profiles.auto_update(name) {
        return Ok(None);
    }
    let target = Version::parse(TARGET).map_err(|_| DB)?;
    let canary = canary(platform);
    let mut tx = pool.begin().await.map_err(|e| db(e))?;
    // Lock candidates against report/re-pair until the decision commits. Once
    // selected, only the requester's row is needed, even after a restart.
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT name, agent_version FROM device_access
         WHERE token_hash IS NOT NULL AND agent_version IS NOT NULL AND update_status IS NOT NULL
           AND CASE WHEN platform='windows' THEN 'windows'
                WHEN platform IN ('debian','ubuntu') THEN 'apt' ELSE 'arch' END=$5
           AND (name <> $1 OR token_hash=$2) AND $3=(SELECT max(revision) FROM profile_revisions)
           AND (name=$1 OR NOT EXISTS (SELECT FROM operations WHERE canary_version=$4))
         ORDER BY name COLLATE \"C\" FOR SHARE",
    )
    .bind(name)
    .bind(token)
    .bind(revision)
    .bind(&canary)
    .bind(family(platform))
    .fetch_all(&mut *tx)
    .await
    .map_err(|e| db(e))?;
    let mut eligible = rows.iter().filter(|(device, version)| {
        profiles.auto_update(device)
            && Version::parse(version).is_ok_and(|v| v.cmp_precedence(&target).is_lt())
    });
    let Some((first, _)) = eligible.next() else {
        return Ok(Some(false));
    };
    if first != name && !eligible.any(|(device, _)| device == name) {
        return Ok(Some(false));
    }
    sqlx::query(
        "INSERT INTO operations(actor,action,device,canary_version,result,finished_at)
         SELECT 'server','agent canary',$1,$2,'selected',now()
         WHERE NOT EXISTS (SELECT FROM operations WHERE canary_version=$2) ON CONFLICT DO NOTHING",
    )
    .bind(first)
    .bind(&canary)
    .execute(&mut *tx)
    .await
    .map_err(|e| db(e))?;
    sqlx::query(
        "UPDATE operations SET result='offered', started_at=now(), finished_at=now()
         WHERE canary_version=$1 AND device=$2 AND result='selected'",
    )
    .bind(&canary)
    .bind(name)
    .execute(&mut *tx)
    .await
    .map_err(|e| db(e))?;
    let approved = sqlx::query_scalar(
        "SELECT result='confirmed' OR (device=$2 AND result='offered')
         FROM operations WHERE canary_version=$1",
    )
    .bind(&canary)
    .bind(name)
    .fetch_one(&mut *tx)
    .await
    .map_err(|e| db(e))?;
    tx.commit().await.map_err(|e| db(e))?;
    Ok(Some(approved))
}

// Called inside the accepted report or failure transaction, never on a retry.
// 'updated' comes from the old process and does not establish a healthy restart.
pub(super) async fn observe(
    conn: &mut PgConnection,
    name: &str,
    platform: Platform,
    version: Option<&str>,
    status: Option<&str>,
    sync_failed: bool,
) -> Api<()> {
    let result = match status {
        _ if sync_failed => "failed",
        Some("failed" | "blocked") => "failed",
        _ if version == Some(TARGET) => "confirmed",
        _ => return Ok(()),
    };
    sqlx::query(
        "UPDATE operations SET result=$3, finished_at=now()
         WHERE canary_version=$1 AND device=$2 AND result='offered'",
    )
    .bind(canary(platform))
    .bind(name)
    .bind(result)
    .execute(conn)
    .await
    .map_err(|e| db(e))?;
    Ok(())
}
