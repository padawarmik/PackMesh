//! Problems reported by agents: a summary line and the end of the installer output.
use super::*;
use std::collections::BTreeMap;

const PER_REPORT: usize = 20;
const PER_DEVICE: i64 = 100;
const SUMMARY: usize = 300;
const DETAILS: usize = 8192;

/// Terminal output as plain text: no escape sequences, overwritten progress or credentials in URLs.
fn plain(line: &str) -> String {
    let line = line.trim_end();
    let line = line.rsplit('\r').next().unwrap_or_default();
    let mut text = String::new();
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            match chars.next() {
                // Parameters end with the first letter or another final byte.
                Some('[') => {
                    chars.by_ref().find(|c| ('@'..='~').contains(c));
                }
                // Window titles and links end with BEL or ESC \.
                Some(']') => {
                    if chars.by_ref().find(|c| matches!(c, '\u{7}' | '\u{1b}')) == Some('\u{1b}') {
                        chars.next_if_eq(&'\\');
                    }
                }
                // Character sets: ESC, intermediate bytes, one final byte.
                Some(' '..='/') => {
                    chars.by_ref().find(|c| !(' '..='/').contains(c));
                }
                _ => {}
            }
        } else if c == '\t' || !c.is_control() {
            text.push(c);
        }
    }
    let mut safe = String::new();
    let mut rest = text.as_str();
    while let Some((before, after)) = rest.split_once("://") {
        safe.push_str(before);
        safe.push_str("://");
        let host = after
            .find(|c: char| c.is_whitespace() || "/?#\"'<>".contains(c))
            .unwrap_or(after.len());
        rest = match after[..host].rfind('@') {
            Some(at) => {
                safe.push_str("[REDACTED]");
                &after[at..]
            }
            None => after,
        };
    }
    safe + rest
}

fn clean(problem: &str) -> Option<(String, String)> {
    let mut lines = problem
        .split('\n')
        .map(plain)
        .filter(|line| !line.trim().is_empty());
    let summary = lines.next()?.trim().chars().take(SUMMARY).collect();
    let details = lines.collect::<Vec<_>>().join("\n");
    // The end says why it failed.
    let mut start = details.len().saturating_sub(DETAILS);
    while !details.is_char_boundary(start) {
        start += 1;
    }
    Some((summary, details[start..].into()))
}

/// Call in the transaction that accepts the report or failure. Unusual text is
/// cleaned, never rejected: it must not cost the rest of the report.
pub(super) async fn record(conn: &mut PgConnection, device: &str, problems: &[String]) -> Api<()> {
    let rows: BTreeMap<_, _> = problems
        .iter()
        .take(PER_REPORT)
        .filter_map(|p| clean(p))
        .collect();
    if rows.is_empty() {
        return Ok(());
    }
    let (summaries, details): (Vec<_>, Vec<_>) = rows.into_iter().unzip();
    sqlx::query(
        "INSERT INTO agent_problems(device,summary,details)
         SELECT $1, summary, details FROM unnest($2::text[],$3::text[]) AS p(summary,details)
         ON CONFLICT(device,summary) DO UPDATE
         SET details=excluded.details, last_at=now(), count=agent_problems.count+1",
    )
    .bind(device)
    .bind(summaries)
    .bind(details)
    .execute(&mut *conn)
    .await
    .map_err(|e| db(e))?;
    sqlx::query(
        "DELETE FROM agent_problems WHERE device=$1 AND summary IN
         (SELECT summary FROM agent_problems WHERE device=$1 ORDER BY last_at DESC, summary OFFSET $2)",
    )
    .bind(device)
    .bind(PER_DEVICE)
    .execute(conn)
    .await
    .map_err(|e| db(e))?;
    Ok(())
}

/// Installer output can name local paths and accounts, so viewers do not get it.
pub(super) async fn list(
    State(f): State<Fleet>,
    axum::Extension(user): axum::Extension<oidc::User>,
    Path(name): Path<String>,
) -> Api<Json<Value>> {
    if !user.admin {
        return Err(Status::FORBIDDEN);
    }
    // A problem is current until a report arrives without it.
    let text: String = sqlx::query_scalar(
        "SELECT coalesce(json_agg(json_build_object('summary',summary,'details',details,'count',count,
            'first_at',extract(epoch FROM first_at),'last_at',extract(epoch FROM last_at),
            'current',a.token_hash IS NOT NULL AND (a.last_seen IS NULL OR last_at >= a.last_seen)) ORDER BY last_at DESC, summary),'[]')::text
         FROM agent_problems p LEFT JOIN device_access a ON a.name=p.device WHERE p.device=$1",
    )
    .bind(name)
    .fetch_one(&f.pool)
    .await
    .map_err(|e| db(e))?;
    Ok(Json(serde_json::from_str(&text).map_err(|e| stored(e))?))
}

#[test]
fn problems_are_stored_as_plain_text() {
    let (summary, details) = clean(
        "\n choco:app: exit code 0x1 \r\n\u{1b}[31mred\u{1b}[0m\u{0}\n 1%\r 50%\r100%\r\n\n\
         GET https://user:p@ss@host.example/a?b=c@d and http://plain.example/x@y",
    )
    .unwrap();
    assert_eq!(summary, "choco:app: exit code 0x1");
    assert_eq!(
        details,
        "red\n100%\nGET https://[REDACTED]@host.example/a?b=c@d and http://plain.example/x@y"
    );
    assert_eq!(clean(" \n\u{7}\n"), None);
    assert_eq!(
        plain("a\u{1b}]0;title\u{7}b\u{1b}]8;;x\u{1b}\\c\u{1b}(Bd\u{1b}[1;31me"),
        "abcde"
    );
    let (summary, details) = clean(&format!(
        "{}\nstart{}end",
        "ż".repeat(400),
        "ż".repeat(9000)
    ))
    .unwrap();
    assert_eq!(summary.chars().count(), SUMMARY);
    assert!(details.len() <= DETAILS && details.ends_with("żend"));
}
