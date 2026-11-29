pub mod api;

use crate::db;
use crate::error::AppError;
use crate::worker::AppState;
use axum::{
    Router,
    extract::{Query, Request, State},
    http::{StatusCode, Uri, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{delete, get, patch, post},
};
use rust_embed::Embed;
use serde::Deserialize;
use tower_http::cors::{Any, CorsLayer};

#[derive(Embed)]
#[folder = "web/dist"]
struct WebAssets;

#[derive(Deserialize)]
struct ApiKeyQuery {
    api_key: Option<String>,
}

/// Build the full Axum application router with API endpoints, auth middleware, CORS, and embedded SPA.
pub fn build_router(state: AppState) -> Router {
    let protected_api = Router::new()
        .route("/events", get(api::events_stream))
        .route("/stats", get(api::get_stats))
        .route("/settings", get(api::get_settings).put(api::update_settings))
        .route("/settings/test-gowa", post(api::test_gowa_connection))
        .route("/devices", get(api::list_devices))
        .route("/devices/sync", post(api::sync_devices))
        .route("/devices/{id}", patch(api::update_device))
        .route("/messages", get(api::list_messages).post(api::enqueue_message))
        .route("/messages/bulk", post(api::bulk_enqueue))
        .route("/messages/{id}", delete(api::delete_message))
        .route("/messages/{id}/retry", post(api::retry_message))
        .route("/messages/{id}/cancel", post(api::cancel_message))
        .route("/queue/pause", post(api::pause_queue))
        .route("/queue/resume", post(api::resume_queue))
        .route("/queue/retry-failed", post(api::retry_all_failed))
        .route("/queue/finished", delete(api::clear_finished_messages))
        .route("/campaigns", get(api::list_campaigns).post(api::create_campaign))
        .route("/campaigns/{id}", delete(api::delete_campaign))
        .route("/campaigns/{id}/pause", post(api::pause_campaign))
        .route("/campaigns/{id}/resume", post(api::resume_campaign))
        .route("/campaigns/{id}/cancel", post(api::cancel_campaign))
        .route("/logs", get(api::list_logs))
        .layer(middleware::from_fn_with_state(state.clone(), require_api_key));

    let public_api = Router::new()
        .route("/health", get(api::health))
        .route("/auth/status", get(api::auth_status))
        .route("/webhooks/gowa", post(api::gowa_webhook));

    let api_router = Router::new().merge(public_api).merge(protected_api);

    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods(Any)
        .allow_headers(Any);

    Router::new()
        .nest("/api", api_router)
        .fallback(serve_spa)
        .layer(cors)
        .with_state(state)
}

async fn require_api_key(
    State(state): State<AppState>,
    Query(q): Query<ApiKeyQuery>,
    req: Request,
    next: Next,
) -> Result<Response, AppError> {
    let settings = db::get_settings(&state.pool).await?;
    if settings.api_key.is_empty() {
        return Ok(next.run(req).await);
    }

    let header_ok = api::header_matches_api_key(req.headers(), &settings.api_key);
    let query_ok = q
        .api_key
        .as_deref()
        .is_some_and(|k| api::constant_time_eq(k.trim(), &settings.api_key));

    if header_ok || query_ok {
        return Ok(next.run(req).await);
    }

    Err(AppError::Unauthorized(
        "API Key diperlukan pada header X-API-Key atau Authorization: Bearer".to_string(),
    ))
}

async fn serve_spa(uri: Uri) -> Response {
    let raw_path = uri.path().trim_start_matches('/');

    // Avoid hijacking unknown `/api/...` paths with HTML fallback
    if raw_path.starts_with("api/") || raw_path == "api" {
        return (
            StatusCode::NOT_FOUND,
            axum::Json(serde_json::json!({
                "error": { "code": "NOT_FOUND", "message": "Endpoint API tidak ditemukan" }
            })),
        )
            .into_response();
    }

    let target = if raw_path.is_empty() {
        "index.html"
    } else {
        raw_path
    };

    if let Some(file) = WebAssets::get(target) {
        return asset_response(target, file.data.into_owned());
    }

    // SPA client-side route fallback -> serve index.html
    match WebAssets::get("index.html") {
        Some(index) => asset_response("index.html", index.data.into_owned()),
        None => (
            StatusCode::SERVICE_UNAVAILABLE,
            "Frontend belum dibuild (web/dist/index.html tidak ditemukan)",
        )
            .into_response(),
    }
}

fn asset_response(path: &str, bytes: Vec<u8>) -> Response {
    let mime = mime_guess::from_path(path).first_or_octet_stream();
    let cache_control = if path.starts_with("assets/") {
        "public, max-age=31536000, immutable"
    } else {
        "no-cache"
    };

    (
        [
            (header::CONTENT_TYPE, mime.as_ref().to_string()),
            (header::CACHE_CONTROL, cache_control.to_string()),
        ],
        bytes,
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::AppConfig;
    use crate::gowa::GowaClient;
    use axum::body::Body;
    use axum::http::Method;
    use serde_json::{Value, json};
    use tower::ServiceExt;

    async fn test_app() -> (Router, AppState) {
        let cfg = AppConfig {
            host: "127.0.0.1".to_string(),
            port: 0,
            database_url: "sqlite::memory:".to_string(),
            initial_api_key: String::new(),
            initial_gowa_base_url: "http://localhost:3000".to_string(),
            initial_gowa_username: String::new(),
            initial_gowa_password: String::new(),
            initial_gowa_default_device_id: String::new(),
            initial_webhook_secret: String::new(),
        };
        let pool = db::init_pool(&cfg).await.expect("in-memory db init");
        let state = AppState::new(pool, GowaClient::new());
        let router = build_router(state.clone());
        (router, state)
    }

    async fn json_req(
        app: &Router,
        method: Method,
        uri: &str,
        body: Option<Value>,
        api_key: Option<&str>,
    ) -> (StatusCode, Value) {
        let mut builder = Request::builder().method(method).uri(uri);
        if let Some(k) = api_key {
            builder = builder.header("x-api-key", k);
        }
        let req = match body {
            Some(v) => builder
                .header("content-type", "application/json")
                .body(Body::from(v.to_string()))
                .unwrap(),
            None => builder.body(Body::empty()).unwrap(),
        };

        let resp = app.clone().oneshot(req).await.unwrap();
        let status = resp.status();
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
            .await
            .unwrap();
        let val = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        (status, val)
    }

    #[tokio::test]
    async fn health_and_queue_flow_works() {
        let (app, _state) = test_app().await;

        let (st, health) = json_req(&app, Method::GET, "/api/health", None, None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(health["ok"], true);

        // Enqueue single message with idempotency_key
        let payload = json!({
            "phone": "0812-3456-7890",
            "message": "{Halo|Hai} {{name}}",
            "variables": { "name": "Andi" },
            "priority": 10,
            "idempotency_key": "otp-123"
        });
        let (st, m1) = json_req(&app, Method::POST, "/api/messages", Some(payload.clone()), None).await;
        assert_eq!(st, StatusCode::CREATED);
        assert_eq!(m1["recipient"], "6281234567890");
        assert_eq!(m1["priority"], 10);

        // Duplicate idempotency_key returns same record with 200 OK
        let (st, m2) = json_req(&app, Method::POST, "/api/messages", Some(payload), None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(m1["id"], m2["id"]);

        // Bulk campaign enqueue rejects malformed phone while accepting valid ones
        let bulk = json!({
            "campaign_name": "Promo Akhir Bulan",
            "template_text": "Halo {{name}}",
            "recipients": [
                { "phone": "+62 811 222 333", "variables": { "name": "Siti" } },
                { "phone": "12", "variables": { "name": "Invalid" } }
            ]
        });
        let (st, res) = json_req(&app, Method::POST, "/api/messages/bulk", Some(bulk), None).await;
        assert_eq!(st, StatusCode::CREATED);
        assert_eq!(res["enqueued"], 1);
        assert_eq!(res["rejected"].as_array().unwrap().len(), 1);
        assert_eq!(res["campaign"]["auto_failover"], false);
    }

    #[tokio::test]
    async fn api_resolves_sender_by_phone_and_persists_auto_failover() {
        let (app, state) = test_app().await;
        let now = chrono::Utc::now().to_rfc3339();
        sqlx::query(
            "INSERT INTO devices (id, label, phone_number, jid, gowa_state, created_at, updated_at) VALUES ('wa-slot-2', 'Marketing 2', '628222000333', '628222000333:1@s.whatsapp.net', 'logged_in', ?, ?)",
        )
        .bind(&now)
        .bind(&now)
        .execute(&state.pool)
        .await
        .unwrap();

        let (st, msg) = json_req(
            &app,
            Method::POST,
            "/api/messages",
            Some(json!({
                "phone": "081234567890",
                "message": "Tes pengirim nomor",
                "device_id": "08222000333",
                "auto_failover": true
            })),
            None,
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);
        assert_eq!(msg["requested_device_id"], "wa-slot-2");
        assert_eq!(msg["auto_failover"], true);
    }

    #[tokio::test]
    async fn api_key_protection_and_webhook_timelock_work() {
        let (app, state) = test_app().await;

        // Enable API key via settings
        let (st, _) = json_req(
            &app,
            Method::PUT,
            "/api/settings",
            Some(json!({ "api_key": "secret-token-99" })),
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK);

        // Unauthenticated /api/stats must fail with 401
        let (st, _) = json_req(&app, Method::GET, "/api/stats", None, None).await;
        assert_eq!(st, StatusCode::UNAUTHORIZED);

        // Authenticated /api/stats succeeds
        let (st, _) = json_req(
            &app,
            Method::GET,
            "/api/stats",
            None,
            Some("secret-token-99"),
        )
        .await;
        assert_eq!(st, StatusCode::OK);

        // Seed a device and trigger GoWA timelock webhook
        let now = chrono::Utc::now().to_rfc3339();
        sqlx::query(
            "INSERT INTO devices (id, label, gowa_state, created_at, updated_at) VALUES ('dev-1', 'WA Utama', 'logged_in', ?, ?)",
        )
        .bind(&now)
        .bind(&now)
        .execute(&state.pool)
        .await
        .unwrap();

        let (st, wh) = json_req(
            &app,
            Method::POST,
            "/api/webhooks/gowa",
            Some(json!({ "event": "device.reachout_timelock", "device_id": "dev-1" })),
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(wh["received"], true);

        let dev: crate::models::Device =
            sqlx::query_as("SELECT * FROM devices WHERE id = 'dev-1'")
                .fetch_one(&state.pool)
                .await
                .unwrap();
        assert!(dev.timelock_until.is_some());
    }
}
