use super::{Api, INVALID, Json, Packages, Status, Value, json};
use axum::extract::Query;
use futures_util::{StreamExt, stream};
use reqwest::{Client, RequestBuilder};
use std::time::Duration;

#[derive(serde::Deserialize)]
pub(super) struct Search {
    q: String,
}

async fn read(request: RequestBuilder) -> Option<Value> {
    let mut response = request.send().await.ok()?.error_for_status().ok()?;
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if body.len() + chunk.len() > 4 * 1024 * 1024 {
            return None;
        }
        body.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&body).ok()
}

fn arch_rows(data: &Value, query: &str) -> Option<Vec<Value>> {
    let mut rows: Vec<_> = data["results"]
        .as_array()?
        .iter()
        .filter_map(|pkg| {
            let name = pkg["pkgname"].as_str()?;
            if name.contains(':')
                || packmesh::check_packages(&Packages::from([name.into()])).is_err()
            {
                return None;
            }
            let repo = pkg["repo"].as_str()?;
            let epoch = pkg["epoch"].as_u64().unwrap_or_default();
            let prefix = if epoch == 0 {
                String::new()
            } else {
                format!("{epoch}:")
            };
            let version = format!(
                "{prefix}{}-{}",
                pkg["pkgver"].as_str()?,
                pkg["pkgrel"].as_str()?
            );
            Some(json!({"id":name,"source":repo,"version":version}))
        })
        .collect();
    rows.sort_by_key(|row| {
        !row["id"]
            .as_str()
            .unwrap_or_default()
            .eq_ignore_ascii_case(query)
    });
    rows.truncate(25);
    Some(rows)
}

async fn flathub(client: &Client, query: &str) -> Option<Vec<Value>> {
    let data = read(
        client
            .post("https://flathub.org/api/v2/search")
            .json(&json!({"query":query,"limit":5})),
    )
    .await?;
    let apps = data["hits"].as_array()?.iter().take(5).filter_map(|hit| {
        let app = hit["app_id"].as_str()?;
        let id = format!("flatpak:{app}");
        packmesh::check_packages(&Packages::from([id.clone()])).ok()?;
        Some(async move {
            let details = read(client.get(format!("https://flathub.org/api/v2/appstream/{app}"))).await;
            let version = details.as_ref().and_then(|d| d["releases"][0]["version"].as_str());
            json!({"id":id,"source":"Flathub","version":version,"verified":hit["verification_verified"].as_bool()})
        })
    }).collect::<Vec<_>>();
    Some(stream::iter(apps).buffered(5).collect().await)
}

pub(super) async fn search(Query(input): Query<Search>) -> Api<Json<Value>> {
    let q = input.q.trim();
    if !(2..=100).contains(&q.len()) || q.contains(char::is_control) {
        return Err(INVALID);
    }
    let client = Client::builder()
        .timeout(Duration::from_secs(8))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| Status::INTERNAL_SERVER_ERROR)?;
    let (arch, apps) = tokio::join!(
        read(
            client
                .get("https://archlinux.org/api/v1/packages/search/")
                .query(&[("q", q)])
        ),
        flathub(&client, q)
    );
    Ok(Json(
        json!({"arch":arch.and_then(|data|arch_rows(&data,q)),"flathub":apps}),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn arch_versions_and_identifiers() {
        let data = json!({"results":[{"pkgname":"tool-git","repo":"extra","pkgver":"2","pkgrel":"1"},{"pkgname":"tool","repo":"core","epoch":1,"pkgver":"3","pkgrel":"2"},{"pkgname":"aur:bad","repo":"core","pkgver":"1","pkgrel":"1"}]});
        let rows = arch_rows(&data, "tool").unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(
            rows[0],
            json!({"id":"tool","version":"1:3-2","source":"core"})
        );
        assert_eq!(rows[1]["version"], "2-1");
    }
    #[tokio::test]
    #[ignore = "requires public catalog access"]
    async fn live_catalog() {
        let Json(data) = search(Query(Search {
            q: "firefox".into(),
        }))
        .await
        .unwrap();
        for (source, id) in [
            ("arch", "firefox"),
            ("flathub", "flatpak:org.mozilla.firefox"),
        ] {
            let row = data[source]
                .as_array()
                .expect(source)
                .iter()
                .find(|r| r["id"] == id)
                .expect(id);
            println!("{row}");
            assert!(row["version"].is_string());
            if source == "flathub" {
                assert_eq!(row["verified"], true);
            }
        }
    }
}
