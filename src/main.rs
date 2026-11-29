mod anti_ban;
mod config;
mod db;
mod error;
mod gowa;
mod models;
mod routes;
mod worker;

use config::AppConfig;
use gowa::GowaClient;
use std::net::SocketAddr;
use tokio::net::TcpListener;
use tracing::info;
use tracing_subscriber::{EnvFilter, fmt};
use worker::AppState;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    load_env();

    fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new("al_blaster=info,tower_http=info")),
        )
        .init();

    let config = AppConfig::from_env();
    let pool = db::init_pool(&config).await?;
    let gowa = GowaClient::new();
    let state = AppState::new(pool, gowa);

    tokio::spawn(worker::run_dispatcher(state.clone()));

    let app = routes::build_router(state);
    let addr: SocketAddr = format!("{}:{}", config.host, config.port).parse()?;
    let listener = TcpListener::bind(addr).await?;
    info!("al-blaster listening on http://{addr}");

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await?;

    Ok(())
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sig) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            sig.recv().await;
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
    info!("Shutting down al-blaster gracefully");
}

fn load_env() {
    if dotenvy::dotenv().is_ok() {
        return;
    }

    if let Ok(exe_path) = std::env::current_exe()
        && let Some(exe_dir) = exe_path.parent()
    {
        let env_near_exe = exe_dir.join(".env");
        if env_near_exe.is_file() {
            let _ = dotenvy::from_path(env_near_exe);
        }
    }
}
