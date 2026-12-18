mod fleet;
use axum::{
    Json, Router,
    extract::{Path, State},
    http::StatusCode,
    routing::get,
};
use packmesh::{Packages, Profiles};
use sqlx::{PgPool, postgres::PgPoolOptions};
use std::{env, error::Error, fs, sync::Arc};
use tokio::net::TcpListener;

type Result<T> = std::result::Result<T, Box<dyn Error>>;

async fn database() -> Result<PgPool> {
    let url = env::var("DATABASE_URL").map_err(|_| "DATABASE_URL is required")?;
    if !(url.starts_with("postgresql://") || url.starts_with("postgres://")) {
        return Err("invalid DATABASE_URL".into());
    }
    let pool = PgPoolOptions::new()
        .max_connections(5)
        .connect(&url)
        .await
        .map_err(|_| "cannot connect using DATABASE_URL")?;
    Ok(pool)
}

async fn file_preview(profiles: Profiles, port: u16) -> Result<()> {
    async fn desired(
        State(profiles): State<Arc<Profiles>>,
        h: axum::http::HeaderMap,
        Path(name): Path<String>,
    ) -> std::result::Result<Json<Packages>, StatusCode> {
        profiles
            .desired_for(&name, fleet::requested_platform(&h)?)
            .map(Json)
            .ok_or(StatusCode::NOT_FOUND)
    }
    let app = Router::new()
        .route("/v1/devices/{device}/packages", get(desired))
        .with_state(Arc::new(profiles));
    listen(app, std::net::Ipv4Addr::LOCALHOST.into(), port).await
}

async fn listen(app: Router, bind: std::net::IpAddr, port: u16) -> Result<()> {
    let listener = TcpListener::bind((bind, port)).await?;
    println!("{}", listener.local_addr()?);
    axum::serve(listener, app).await?;
    Ok(())
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<()> {
    let args: Vec<_> = env::args().skip(1).collect();
    const USAGE: &str =
        "usage: packmesh-server migrate | publish FILE | export REVISION | serve PORT | FILE PORT";
    match args.as_slice() {
        [cmd] if cmd == "migrate" => {
            sqlx::migrate!()
                .run(&database().await?)
                .await
                .map_err(|_| "migration failed")?;
        }
        [cmd, file] if cmd == "publish" => {
            let json = fs::read_to_string(file)?;
            let revision = fleet::publish(
                &database().await?,
                None,
                "cli",
                serde_json::from_str(&json)?,
            )
            .await
            .map_err(|s| format!("publish failed: {s}"))?;
            println!("{revision}");
        }
        [cmd, revision] if cmd == "export" => {
            let json: String = sqlx::query_scalar(
                "SELECT profiles::text FROM profile_revisions WHERE revision = $1",
            )
            .bind(revision.parse::<i64>()?)
            .fetch_optional(&database().await?)
            .await
            .map_err(|_| "export failed")?
            .ok_or("revision not found")?;
            println!("{json}");
        }
        [cmd, port] if cmd == "serve" => fleet::serve(database().await?, port.parse()?).await?,
        [file, port] => {
            file_preview(Profiles::parse(&fs::read_to_string(file)?)?, port.parse()?).await?
        }
        _ => return Err(USAGE.into()),
    }
    Ok(())
}
