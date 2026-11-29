mod anti_ban;
mod auth;
mod config;
mod db;
mod error;
mod models;
mod routes;
mod wa_gateway;
mod webhook;
mod worker;

use config::AppConfig;
use std::net::SocketAddr;
use std::sync::Arc;
use tokio::net::TcpListener;
use tracing::info;
use tracing_subscriber::{EnvFilter, fmt};
use wa_gateway::NativeWaGateway;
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
    let wake = Arc::new(tokio::sync::Notify::new());
    let (events_tx, _) = tokio::sync::broadcast::channel(256);
    let native_gw = Arc::new(NativeWaGateway::new(
        pool.clone(),
        config.sessions_dir.clone(),
        config.wa_device_name.clone(),
        Arc::clone(&wake),
        events_tx.clone(),
    ));
    let state = AppState::with_parts(pool, native_gw.clone(), wake, events_tx);

    let bootstrap_gw = Arc::clone(&native_gw);
    let bootstrap_handle = tokio::spawn(async move {
        bootstrap_gw.bootstrap_existing_sessions().await;
    });
    let dispatcher_handle = tokio::spawn(worker::run_dispatcher(state.clone()));

    let app = routes::build_router(state.clone());
    let addr: SocketAddr = format!("{}:{}", config.host, config.port).parse()?;
    let listener = TcpListener::bind(addr).await?;
    info!("al-blaster pure-Rust WhatsApp gateway listening on http://{addr}");

    let shutdown_started = Arc::new(tokio::sync::Notify::new());
    let notify_shutdown = Arc::clone(&shutdown_started);
    let shutdown_state = state.clone();

    let server = std::future::IntoFuture::into_future(
        axum::serve(listener, app).with_graceful_shutdown(async move {
            wait_for_os_signal().await;
            info!("Shutting down al-blaster gracefully");
            shutdown_state.trigger_shutdown();
            notify_shutdown.notify_waiters();

            tokio::spawn(async {
                wait_for_os_signal().await;
                tracing::warn!("Sinyal penghentian kedua diterima, keluar paksa...");
                std::process::exit(130);
            });
        }),
    );

    tokio::pin!(server);
    let server_res = tokio::select! {
        res = &mut server => Some(res),
        _ = async {
            shutdown_started.notified().await;
            tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        } => {
            tracing::warn!("HTTP server drain melebihi batas 2 dtk, melanjutkan penutupan...");
            None
        }
    };
    if let Some(res) = server_res {
        res?;
    }

    bootstrap_handle.abort();
    let _ = tokio::time::timeout(std::time::Duration::from_secs(1), dispatcher_handle).await;
    state.wa.shutdown_all().await;
    let _ = tokio::time::timeout(std::time::Duration::from_secs(2), state.pool.close()).await;
    info!("al-blaster stopped cleanly");

    Ok(())
}

async fn wait_for_os_signal() {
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
