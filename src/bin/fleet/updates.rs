use super::*;
use semver::Version;

pub(super) const TARGET: &str = env!("CARGO_PKG_VERSION");

/// Whether this device should install the server's version. Devices update independently.
/// `update_status` shows that the agent supports updates; a legacy version string alone
/// must not strand the fleet on an agent that cannot act on the offer.
pub(super) async fn offer(pool: &PgPool, name: &str, token: &[u8]) -> Api<bool> {
    let target = Version::parse(TARGET).map_err(|_| DB)?;
    let version: Option<String> = sqlx::query_scalar(
        "SELECT agent_version FROM device_access WHERE name=$1 AND token_hash=$2
         AND agent_version IS NOT NULL AND update_status IS NOT NULL",
    )
    .bind(name)
    .bind(token)
    .fetch_optional(pool)
    .await
    .map_err(|e| db(e))?;
    Ok(version
        .and_then(|v| Version::parse(&v).ok())
        .is_some_and(|v| v.cmp_precedence(&target).is_lt()))
}
