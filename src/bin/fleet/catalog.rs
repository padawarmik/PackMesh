use super::{Api, INVALID, Json, Packages, Status, Value, json};
use axum::extract::Query;
use futures_util::{StreamExt, stream};
use reqwest::{Client, RequestBuilder};
use std::time::Duration;

#[derive(serde::Deserialize)]
pub(super) struct Search {
    q: String,
    source: Option<String>,
}

async fn body(request: RequestBuilder) -> Option<Vec<u8>> {
    let mut response = request.send().await.ok()?.error_for_status().ok()?;
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if body.len() + chunk.len() > 4 * 1024 * 1024 {
            return None;
        }
        body.extend_from_slice(&chunk);
    }
    Some(body)
}

async fn read(request: RequestBuilder) -> Option<Value> {
    serde_json::from_slice(&body(request).await?).ok()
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

fn row(prefix: &str, name: &str, source: &str, version: &str) -> Option<Value> {
    if name.contains(':') || version.is_empty() || version.contains(char::is_control) {
        return None;
    }
    let id = format!("{prefix}{name}");
    packmesh::check_packages(&Packages::from([id.clone()])).ok()?;
    Some(json!({"id":id,"source":source,"version":version}))
}

fn aur_rows(data: &Value) -> Option<Vec<Value>> {
    if data["type"] != "search" {
        return None;
    }
    Some(
        data["results"]
            .as_array()?
            .iter()
            .filter_map(|pkg| {
                row(
                    "aur:",
                    pkg["Name"].as_str()?,
                    "AUR",
                    pkg["Version"].as_str()?,
                )
            })
            .collect(),
    )
}

fn winget_rows(data: &Value) -> Option<Vec<Value>> {
    Some(
        data["data"]
            .as_array()?
            .iter()
            .filter_map(|pkg| {
                row(
                    "winget:",
                    pkg["_id"].as_str()?,
                    "WinGet",
                    pkg["latestVersion"].as_str()?,
                )
            })
            .collect(),
    )
}

// Both package sites use the Debian packages search template. The first
// version line may have a security marker or a Debian epoch before the colon.
fn apt_rows(html: &str, source: &str) -> Option<Vec<Value>> {
    if html.contains("id=\"psearchnoresult\"") {
        return Some(vec![]);
    }
    let rows: Vec<_> = html
        .split("<h3>Package ")
        .skip(1)
        .filter_map(|section| {
            let (name, details) = section.split_once("</h3>")?;
            if !packmesh::valid_apt_name(name) {
                return None;
            }
            let (_, versions) = details.split_once("<br>")?;
            let version = versions.split_whitespace().next()?.trim_end_matches(':');
            if !version
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b".+~:-".contains(&b))
            {
                return None;
            }
            row("", name, source, version)
        })
        .collect();
    (!rows.is_empty()).then_some(rows)
}

fn choco_rows(xml: &str) -> Option<Vec<Value>> {
    if !xml.contains("<feed ") || !xml.contains("</feed>") {
        return None;
    }
    let rows: Vec<_> = xml
        .split("<entry>")
        .skip(1)
        .filter_map(|entry| {
            let (entry, _) = entry.split_once("</entry>")?;
            let name = entry
                .split_once("<title type=\"text\">")?
                .1
                .split_once("</title>")?
                .0;
            let version = entry
                .split_once("<d:Version>")?
                .1
                .split_once("</d:Version>")?
                .0;
            row("choco:", name, "Chocolatey", version)
        })
        .collect();
    (!rows.is_empty() || !xml.contains("<entry")).then_some(rows)
}

async fn extra(client: &Client, key: &str, q: &str) -> Option<Vec<Value>> {
    let mut rows = match key {
        "aur" => {
            let request = client.get("https://aur.archlinux.org/rpc/").query(&[
                ("v", "5"),
                ("type", "search"),
                ("by", "name"),
                ("arg", q),
            ]);
            aur_rows(&read(request).await?)?
        }
        "winget" => {
            let request = client
                .get("https://api.winstall.app/apps/search")
                .query(&[("q", q), ("limit", "25")]);
            winget_rows(&read(request).await?)?
        }
        "debian" | "ubuntu" => {
            let (url, suite, label) = if key == "debian" {
                (
                    "https://packages.debian.org/search",
                    "stable",
                    "Debian stable",
                )
            } else {
                (
                    "https://packages.ubuntu.com/search",
                    "noble",
                    "Ubuntu 24.04 LTS",
                )
            };
            let request = client.get(url).header("Accept-Language", "en").query(&[
                ("keywords", q),
                ("suite", suite),
                ("searchon", "names"),
            ]);
            apt_rows(std::str::from_utf8(&body(request).await?).ok()?, label)?
        }
        "choco" => {
            let term = format!("'{}'", q.replace('\'', "''"));
            let request = client
                .get("https://community.chocolatey.org/api/v2/Search()")
                .query(&[
                    ("searchTerm", term.as_str()),
                    ("targetFramework", "''"),
                    ("includePrerelease", "false"),
                    ("$filter", "IsLatestVersion"),
                    ("$top", "25"),
                ]);
            choco_rows(std::str::from_utf8(&body(request).await?).ok()?)?
        }
        _ => return None,
    };
    rows.sort_by_key(|r| {
        !r["id"]
            .as_str()
            .unwrap_or_default()
            .rsplit(':')
            .next()
            .is_some_and(|id| id.eq_ignore_ascii_case(q))
    });
    rows.truncate(25);
    Some(rows)
}

pub(super) async fn search(Query(input): Query<Search>) -> Api<Json<Value>> {
    let q = input.q.trim();
    if !(2..=100).contains(&q.len()) || q.contains(char::is_control) {
        return Err(INVALID);
    }
    let client = Client::builder()
        .user_agent(concat!("PackMesh/", env!("CARGO_PKG_VERSION")))
        .timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| Status::INTERNAL_SERVER_ERROR)?;
    let arch = async {
        read(
            client
                .get("https://archlinux.org/api/v1/packages/search/")
                .query(&[("q", q)]),
        )
        .await
        .and_then(|data| arch_rows(&data, q))
    };
    let apps = flathub(&client, q);
    let result = match input.source.as_deref() {
        None => {
            let (arch, flathub) = tokio::join!(arch, apps);
            json!({"arch":arch,"flathub":flathub})
        }
        Some("arch") => json!({"arch":arch.await}),
        Some("flathub") => json!({"flathub":apps.await}),
        Some(key @ ("aur" | "winget" | "choco" | "debian" | "ubuntu")) => {
            json!({(key):extra(&client,key,q).await})
        }
        _ => return Err(INVALID),
    };
    Ok(Json(result))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn rejects_unknown_catalog_source() {
        let input: Search =
            serde_json::from_value(json!({"q":"curl","source":"https://example.com"})).unwrap();
        assert_eq!(search(Query(input)).await.unwrap_err(), INVALID);
    }
    #[test]
    fn catalog_json_packages_are_source_qualified() {
        let data = json!({"type":"search","results":[{"Name":"yay","Version":"12.5-1"},{"Name":"bad:name","Version":"2"}]});
        assert_eq!(
            aur_rows(&data).unwrap(),
            [json!({"id":"aur:yay","version":"12.5-1","source":"AUR"})]
        );
        assert!(aur_rows(&json!({"type":"error","results":[]})).is_none());
        let data = json!({"data":[{"_id":"Mozilla.Firefox","latestVersion":"162.0.2"},{"_id":"-bad","latestVersion":"1"}]});
        assert_eq!(
            winget_rows(&data).unwrap(),
            [json!({"id":"winget:Mozilla.Firefox","version":"162.0.2","source":"WinGet"})]
        );
    }
    #[test]
    fn catalog_apt_keeps_epoch_and_bare_names() {
        let html = r#"<h3>Package curl</h3><ul><li><br>1:8.14.1-2+deb13u7: amd64 arm64</li></ul>
            <h3>Package vim</h3><ul><li><br>2:9.1-2 [<strong>security</strong>]: amd64<br>9.0: arm64</li></ul>
            <h3>Package aur:yay</h3><br>2: amd64"#;
        let rows = apt_rows(html, "Debian stable").unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(
            rows[0],
            json!({"id":"curl","version":"1:8.14.1-2+deb13u7","source":"Debian stable"})
        );
        assert_eq!(rows[1]["version"], "2:9.1-2");
        assert!(apt_rows("<html>challenge</html>", "Ubuntu").is_none());
        assert_eq!(
            apt_rows(r#"<p id="psearchnoresult">Sorry</p>"#, "Ubuntu"),
            Some(vec![])
        );
    }
    #[test]
    fn catalog_chocolatey_uses_atom_id_not_display_title() {
        let xml = r#"<feed xmlns="http://www.w3.org/2005/Atom"><entry><title type="text">Firefox</title><m:properties><d:Version>162.0.2</d:Version><d:Title>Mozilla Firefox</d:Title></m:properties></entry><entry><title type="text">all</title><d:Version>1</d:Version></entry></feed>"#;
        assert_eq!(
            choco_rows(xml).unwrap(),
            [json!({"id":"choco:Firefox","source":"Chocolatey","version":"162.0.2"})]
        );
        assert!(choco_rows("<html></html>").is_none());
    }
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
    async fn live_single_sources() {
        let checks = [
            ("aur", "yay", "aur:yay"),
            ("debian", "curl", "curl"),
            ("ubuntu", "curl", "curl"),
            ("winget", "firefox", "winget:Mozilla.Firefox"),
            ("choco", "firefox", "choco:Firefox"),
        ];
        stream::iter(checks)
            .for_each_concurrent(5, |(key, query, id)| async move {
                let input = serde_json::from_value(json!({"q":query,"source":key})).unwrap();
                let Json(data) = search(Query(input)).await.unwrap();
                assert_eq!(data.as_object().unwrap().len(), 1);
                let rows = data[key].as_array().expect(key);
                let row = rows.iter().find(|r| r["id"] == id).expect(id);
                println!("{row}");
                assert!(row["version"].is_string());
                assert!(row["source"].is_string());
            })
            .await;
    }
    #[tokio::test]
    #[ignore = "requires public catalog access"]
    async fn live_catalog() {
        let Json(data) = search(Query(Search {
            q: "firefox".into(),
            source: None,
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
