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

enum Source {
    File(Profiles),
    Database(PgPool),
}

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

async fn desired(
    State(source): State<Arc<Source>>,
    Path(device): Path<String>,
) -> std::result::Result<Json<Packages>, StatusCode> {
    let packages = match source.as_ref() {
        Source::File(profiles) => profiles.desired(&device),
        Source::Database(pool) => {
            let json: String = sqlx::query_scalar(
                "SELECT profiles::text FROM profile_revisions ORDER BY revision DESC LIMIT 1",
            )
            .fetch_optional(pool)
            .await
            .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
            .ok_or(StatusCode::NOT_FOUND)?;
            Profiles::parse(&json)
                .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
                .desired(&device)
        }
    };
    packages.map(Json).ok_or(StatusCode::NOT_FOUND)
}

async fn serve(source: Source, port: u16) -> Result<()> {
    let app = Router::new()
        .route("/v1/devices/{device}/packages", get(desired))
        .with_state(Arc::new(source));
    let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port)).await?;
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
            Profiles::parse(&json)?;
            let revision: i64 = sqlx::query_scalar(
                "INSERT INTO profile_revisions (profiles) VALUES ($1::jsonb) RETURNING revision",
            )
            .bind(json)
            .fetch_one(&database().await?)
            .await
            .map_err(|_| "publish failed; check migrations and permissions")?;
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
        [cmd, port] if cmd == "serve" => {
            serve(Source::Database(database().await?), port.parse()?).await?
        }
        [file, port] => {
            serve(
                Source::File(Profiles::parse(&fs::read_to_string(file)?)?),
                port.parse()?,
            )
            .await?
        }
        _ => return Err(USAGE.into()),
    }
    Ok(())
}
