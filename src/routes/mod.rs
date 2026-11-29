pub mod api;

use crate::db;
use crate::error::AppError;
use crate::worker::AppState;
use axum::{
    Router,
    extract::{Query, Request, State},
    http::{HeaderMap, StatusCode, Uri, header},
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

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum AuthRole {
    Master,
    DeviceScoped(String),
}

#[derive(Clone, Debug)]
pub struct AuthContext {
    pub role: AuthRole,
}

pub fn require_master(auth: &AuthContext) -> Result<(), AppError> {
    match &auth.role {
        AuthRole::Master => Ok(()),
        AuthRole::DeviceScoped(_) => Err(AppError::Forbidden(
            "Endpoint ini memerlukan Master API Key (bukan Device API Key)".to_string(),
        )),
    }
}

pub fn extract_candidate_api_key(headers: &HeaderMap, query_key: Option<&str>) -> Option<String> {
    if let Some(val) = headers.get("x-api-key").and_then(|v| v.to_str().ok()) {
        let trimmed = val.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    if let Some(auth) = headers.get("authorization").and_then(|v| v.to_str().ok()) {
        if let Some(bearer) = auth
            .strip_prefix("Bearer ")
            .or_else(|| auth.strip_prefix("bearer "))
        {
            let trimmed = bearer.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    query_key
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

/// Build the full Axum application router with API endpoints, auth middleware, CORS, and embedded SPA.
pub fn build_router(state: AppState) -> Router {
    let protected_api = Router::new()
        .route("/events", get(api::events_stream))
        .route("/stats", get(api::get_stats))
        .route("/settings", get(api::get_settings).put(api::update_settings))
        .route("/devices", get(api::list_devices).post(api::create_device))
        .route("/devices/sync", post(api::sync_devices))
        .route(
            "/devices/{id}",
            patch(api::update_device).delete(api::delete_device),
        )
        .route("/devices/{id}/connect", post(api::connect_device))
        .route("/devices/{id}/disconnect", post(api::disconnect_device))
        .route("/devices/{id}/logout", post(api::logout_device))
        .route("/devices/{id}/pair-code", post(api::pair_code_device))
        .route("/devices/{id}/pairing", get(api::get_device_pairing))
        .route("/devices/{id}/test-webhook", post(api::test_device_webhook))
        .route("/inbound", get(api::list_inbound))
        .route("/inbound/{id}/retry-webhook", post(api::retry_inbound_webhook))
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
        .route("/setup", get(api::get_setup))
        .route("/setup/complete", post(api::complete_setup));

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
    mut req: Request,
    next: Next,
) -> Result<Response, AppError> {
    let settings = db::get_settings(&state.pool).await?;
    let candidate = extract_candidate_api_key(req.headers(), q.api_key.as_deref());

    if let Some(ref key) = candidate {
        if !settings.api_key.is_empty() && api::constant_time_eq(key, &settings.api_key) {
            req.extensions_mut().insert(AuthContext {
                role: AuthRole::Master,
            });
            return Ok(next.run(req).await);
        }

        let devices = db::list_devices(&state.pool).await?;
        for dev in devices {
            if !dev.device_api_key.is_empty() && api::constant_time_eq(key, &dev.device_api_key) {
                req.extensions_mut().insert(AuthContext {
                    role: AuthRole::DeviceScoped(dev.id),
                });
                return Ok(next.run(req).await);
            }
        }
    }

    if settings.api_key.is_empty() && candidate.is_none() {
        req.extensions_mut().insert(AuthContext {
            role: AuthRole::Master,
        });
        return Ok(next.run(req).await);
    }

    Err(AppError::Unauthorized(
        "API Key tidak valid atau diperlukan pada header X-API-Key / Authorization: Bearer"
            .to_string(),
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
    use crate::models::PairingSnapshot;
    use crate::wa_gateway::{DeviceRuntimeSnapshot, WaGateway, WaSendError, WaSendSuccess};
    use async_trait::async_trait;
    use axum::body::Body;
    use axum::http::Method;
    use serde_json::{Value, json};
    use std::collections::HashMap;
    use std::path::PathBuf;
    use std::sync::Arc;
    use tokio::sync::Mutex;
    use tower::ServiceExt;

    #[derive(Clone, Default)]
    struct TestWaGateway {
        pairing: Arc<Mutex<HashMap<String, PairingSnapshot>>>,
    }

    #[async_trait]
    impl WaGateway for TestWaGateway {
        async fn check_number(&self, _device_id: &str, _phone: &str) -> Result<bool, WaSendError> {
            Ok(true)
        }

        async fn send_typing(&self, _device_id: &str, _recipient: &str, _composing: bool) {}

        async fn send_message(
            &self,
            _device_id: &str,
            _recipient: &str,
            _message_type: &str,
            _text: &str,
            _media_url: &str,
        ) -> Result<WaSendSuccess, WaSendError> {
            Ok(WaSendSuccess {
                message_id: Some("WA-TEST-1".to_string()),
            })
        }

        async fn list_runtime_states(&self) -> HashMap<String, DeviceRuntimeSnapshot> {
            HashMap::new()
        }

        async fn start_session(
            &self,
            device_id: &str,
            phone_for_pair_code: Option<String>,
        ) -> Result<(), String> {
            let now = chrono::Utc::now().to_rfc3339();
            self.pairing.lock().await.insert(
                device_id.to_string(),
                PairingSnapshot {
                    device_id: device_id.to_string(),
                    status: if phone_for_pair_code.is_some() {
                        "pair_code_ready".to_string()
                    } else {
                        "qr_ready".to_string()
                    },
                    qr_code: Some("mock-qr".to_string()),
                    qr_svg: Some("<svg></svg>".to_string()),
                    pair_code: phone_for_pair_code.map(|_| "1234-5678".to_string()),
                    expires_at: None,
                    error: None,
                    updated_at: now,
                },
            );
            Ok(())
        }

        async fn request_pair_code(
            &self,
            device_id: &str,
            _phone: &str,
            _custom_code: Option<String>,
        ) -> Result<String, String> {
            let code = "9876-5432".to_string();
            let now = chrono::Utc::now().to_rfc3339();
            self.pairing.lock().await.insert(
                device_id.to_string(),
                PairingSnapshot {
                    device_id: device_id.to_string(),
                    status: "pair_code_ready".to_string(),
                    qr_code: None,
                    qr_svg: None,
                    pair_code: Some(code.clone()),
                    expires_at: None,
                    error: None,
                    updated_at: now,
                },
            );
            Ok(code)
        }

        async fn disconnect_session(&self, _device_id: &str) -> Result<(), String> {
            Ok(())
        }

        async fn logout_session(&self, _device_id: &str) -> Result<(), String> {
            Ok(())
        }

        async fn delete_session(&self, device_id: &str) -> Result<(), String> {
            self.pairing.lock().await.remove(device_id);
            Ok(())
        }

        async fn get_pairing_state(&self, device_id: &str) -> Option<PairingSnapshot> {
            self.pairing.lock().await.get(device_id).cloned()
        }

        async fn shutdown_all(&self) {}
    }

    async fn test_app() -> (Router, AppState) {
        let cfg = AppConfig {
            host: "127.0.0.1".to_string(),
            port: 0,
            database_url: "sqlite::memory:".to_string(),
            sessions_dir: PathBuf::from("/tmp/al-blaster-test-sessions"),
            wa_device_name: "al-blaster".to_string(),
            initial_api_key: String::new(),
            initial_default_device_id: String::new(),
        };
        let pool = db::init_pool(&cfg).await.expect("in-memory db init");
        let state = AppState::new(pool, Arc::new(TestWaGateway::default()));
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
    async fn api_key_protection_and_native_device_endpoints_work() {
        let (app, _state) = test_app().await;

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

        // Health reports pure-rust mode
        let (st, health) = json_req(&app, Method::GET, "/api/health", None, None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(health["mode"], "pure-rust");

        // Create native WhatsApp device, inspect pairing, request pair code, and delete
        let (st, dev) = json_req(
            &app,
            Method::POST,
            "/api/devices",
            Some(json!({ "id": "dev-1", "label": "WA Utama" })),
            Some("secret-token-99"),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);
        assert_eq!(dev["id"], "dev-1");
        assert_eq!(dev["gowa_state"], "connecting");

        let (st, pairing) = json_req(
            &app,
            Method::GET,
            "/api/devices/dev-1/pairing",
            None,
            Some("secret-token-99"),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(pairing["status"], "qr_ready");

        let (st, pair_res) = json_req(
            &app,
            Method::POST,
            "/api/devices/dev-1/pair-code",
            Some(json!({ "phone_number": "081234567890" })),
            Some("secret-token-99"),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(pair_res["pairing_code"], "9876-5432");

        let (st, del_res) = json_req(
            &app,
            Method::DELETE,
            "/api/devices/dev-1",
            None,
            Some("secret-token-99"),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(del_res["deleted"], true);
    }

    #[tokio::test]
    async fn first_setup_and_device_scoped_api_key_work() {
        let (app, _state) = test_app().await;

        // Before setup completes, /api/auth/status & /api/setup show setup_completed = false
        let (st, auth0) = json_req(&app, Method::GET, "/api/auth/status", None, None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(auth0["setup_completed"], false);

        let (st, setup_res) = json_req(
            &app,
            Method::POST,
            "/api/setup/complete",
            Some(json!({
                "wa_device_name": "Gateway Kantor",
                "default_country_code": "62",
                "timezone": "Asia/Jakarta",
                "api_key": "master-key-001",
                "delay_min_ms": 2000,
                "delay_max_ms": 5000
            })),
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(setup_res["setup_completed"], true);
        assert_eq!(setup_res["wa_device_name"], "Gateway Kantor");

        // Setup cannot be re-run publicly after completion
        let (st, _) = json_req(
            &app,
            Method::POST,
            "/api/setup/complete",
            Some(json!({ "api_key": "hijack" })),
            None,
        )
        .await;
        assert_eq!(st, StatusCode::CONFLICT);

        // Create two devices, giving dev-1 a dedicated Device API Key & webhook settings
        let (st, _) = json_req(
            &app,
            Method::POST,
            "/api/devices",
            Some(json!({
                "id": "dev-1",
                "label": "WA CS",
                "auto_connect": false,
                "device_api_key": "dev-only-token-1",
                "webhook_enabled": true,
                "webhook_url": "https://example.invalid/hook",
                "webhook_api_key": "out-api-key-1",
                "webhook_secret": "hmac-secret-1"
            })),
            Some("master-key-001"),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);

        let (st, _) = json_req(
            &app,
            Method::POST,
            "/api/devices",
            Some(json!({
                "id": "dev-2",
                "label": "WA Marketing",
                "auto_connect": false
            })),
            Some("master-key-001"),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);

        // Device-scoped key identifies as "device" and cannot read /api/settings
        let (st, auth_dev) =
            json_req(&app, Method::GET, "/api/auth/status", None, Some("dev-only-token-1")).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(auth_dev["authorized"], true);
        assert_eq!(auth_dev["access_scope"], "device");
        assert_eq!(auth_dev["scoped_device_id"], "dev-1");

        let (st, _) =
            json_req(&app, Method::GET, "/api/settings", None, Some("dev-only-token-1")).await;
        assert_eq!(st, StatusCode::FORBIDDEN);

        // Device-scoped key cannot send using dev-2
        let (st, _) = json_req(
            &app,
            Method::POST,
            "/api/messages",
            Some(json!({
                "phone": "081234567890",
                "message": "Tes silang",
                "device_id": "dev-2"
            })),
            Some("dev-only-token-1"),
        )
        .await;
        assert_eq!(st, StatusCode::FORBIDDEN);

        // Device-scoped key automatically pins messages to dev-1 and disables auto_failover
        let (st, enq) = json_req(
            &app,
            Method::POST,
            "/api/messages",
            Some(json!({
                "phone": "081234567890",
                "message": "Halo dari token device",
                "auto_failover": true
            })),
            Some("dev-only-token-1"),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);
        assert_eq!(enq["requested_device_id"], "dev-1");
        assert_eq!(enq["auto_failover"], false);
    }
}
