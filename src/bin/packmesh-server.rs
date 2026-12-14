use axum::{
    Json, Router,
    extract::{Path, State},
    http::StatusCode,
    routing::get,
};
use packmesh::{Packages, Profiles};
use std::{env, error::Error, fs, sync::Arc};
use tokio::net::TcpListener;

async fn desired(
    State(profiles): State<Arc<Profiles>>,
    Path(device): Path<String>,
) -> Result<Json<Packages>, StatusCode> {
    profiles
        .desired(&device)
        .map(Json)
        .ok_or(StatusCode::NOT_FOUND)
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), Box<dyn Error>> {
    let args: Vec<_> = env::args().skip(1).collect();
    let [file, port] = args.as_slice() else {
        return Err("usage: packmesh-server PROFILES PORT".into());
    };
    let profiles = Profiles::parse(&fs::read_to_string(file)?)?;
    let app = Router::new()
        .route("/v1/devices/{device}/packages", get(desired))
        .with_state(Arc::new(profiles));
    let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port.parse::<u16>()?)).await?;
    println!("{}", listener.local_addr()?);
    axum::serve(listener, app).await?;
    Ok(())
}
