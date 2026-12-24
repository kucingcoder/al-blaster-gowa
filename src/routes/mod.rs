pub mod api;

use crate::auth;
use crate::db;
use crate::error::AppError;
use crate::models::ApiKeyRecord;
use crate::worker::AppState;
use axum::{
    Router,
    extract::{Query, Request, State},
    http::{HeaderMap, StatusCode, Uri, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{delete, get, patch, post, put},
};
use chrono::{DateTime, Utc};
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
    WebAdmin,
    MasterApi,
    ScopedApi(Vec<String>),
}

#[derive(Clone, Debug)]
pub struct AuthContext {
    pub role: AuthRole,
}

pub fn require_web_admin(auth: &AuthContext) -> Result<(), AppError> {
    match &auth.role {
        AuthRole::WebAdmin => Ok(()),
        AuthRole::MasterApi | AuthRole::ScopedApi(_) => Err(AppError::Forbidden(
            "This endpoint can only be accessed after logging into the Web Dashboard".to_string(),
        )),
    }
}

pub fn require_full_access(auth: &AuthContext) -> Result<(), AppError> {
    match &auth.role {
        AuthRole::WebAdmin | AuthRole::MasterApi => Ok(()),
        AuthRole::ScopedApi(_) => Err(AppError::Forbidden(
            "This endpoint requires a full-access (master) API Key or Web Dashboard login".to_string(),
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
        .route("/auth/password", put(api::change_password))
        .route("/keys", get(api::list_api_keys).post(api::create_api_key))
        .route(
            "/keys/{id}",
            patch(api::update_api_key).delete(api::delete_api_key),
        )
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
        .route("/messages", get(api::list_messages).post(api::enqueue_message))
        .route("/messages/bulk", post(api::bulk_enqueue))
        .route("/messages/{id}", delete(api::delete_message))
        .route("/messages/{id}/retry", post(api::retry_message))
        .route("/messages/{id}/cancel", post(api::cancel_message))
        .route(
            "/scheduled-messages",
            get(api::list_scheduled_messages).post(api::create_scheduled_message),
        )
        .route(
            "/scheduled-messages/{id}",
            get(api::get_scheduled_message)
                .patch(api::update_scheduled_message)
                .delete(api::delete_scheduled_message),
        )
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
        .route("/system/update", get(api::check_system_update))
        .layer(middleware::from_fn_with_state(state.clone(), require_auth));

    let public_api = Router::new()
        .route("/health", get(api::health))
        .route("/auth/status", get(api::auth_status))
        .route("/auth/login", post(api::login))
        .route("/auth/logout", post(api::logout))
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

pub async fn has_valid_web_session(pool: &sqlx::SqlitePool, headers: &HeaderMap) -> Result<bool, AppError> {
    let Some(raw_token) = auth::extract_session_cookie(headers) else {
        return Ok(false);
    };
    let token_hash = auth::sha256_hex(&raw_token);
    let expires_at: Option<String> = sqlx::query_scalar(
        "SELECT expires_at FROM web_sessions WHERE token_hash = ?",
    )
    .bind(&token_hash)
    .fetch_optional(pool)
    .await?;
    let Some(exp) = expires_at else {
        return Ok(false);
    };
    Ok(DateTime::parse_from_rfc3339(&exp)
        .map(|dt| dt > Utc::now())
        .unwrap_or(false))
}

async fn require_auth(
    State(state): State<AppState>,
    Query(q): Query<ApiKeyQuery>,
    mut req: Request,
    next: Next,
) -> Result<Response, AppError> {
    if has_valid_web_session(&state.pool, req.headers()).await? {
        req.extensions_mut().insert(AuthContext {
            role: AuthRole::WebAdmin,
        });
        return Ok(next.run(req).await);
    }

    let settings = db::get_settings(&state.pool).await?;
    let candidate = extract_candidate_api_key(req.headers(), q.api_key.as_deref());

    if let Some(ref key) = candidate {
        let key_hash = auth::sha256_hex(key);
        if let Some(rec) = sqlx::query_as::<_, ApiKeyRecord>(
            "SELECT * FROM api_keys WHERE key_hash = ?",
        )
        .bind(&key_hash)
        .fetch_optional(&state.pool)
        .await?
        {
            if !rec.enabled {
                return Err(AppError::Unauthorized(
                    "API Key is disabled".to_string(),
                ));
            }
            let now = Utc::now().to_rfc3339();
            let _ = sqlx::query("UPDATE api_keys SET last_used_at = ? WHERE id = ?")
                .bind(&now)
                .bind(&rec.id)
                .execute(&state.pool)
                .await;

            let role = if rec.role == "master" {
                AuthRole::MasterApi
            } else {
                let ids = serde_json::from_str::<Vec<String>>(&rec.allowed_device_ids_json)
                    .unwrap_or_default();
                AuthRole::ScopedApi(ids)
            };
            req.extensions_mut().insert(AuthContext { role });
            return Ok(next.run(req).await);
        }

        // Legacy fallback for existing upgraded installs before creating entries in `api_keys`.
        if !settings.api_key.is_empty() && auth::constant_time_eq(key, &settings.api_key) {
            req.extensions_mut().insert(AuthContext {
                role: AuthRole::MasterApi,
            });
            return Ok(next.run(req).await);
        }

        let devices = db::list_devices(&state.pool).await?;
        for dev in devices {
            if !dev.device_api_key.is_empty() && auth::constant_time_eq(key, &dev.device_api_key) {
                req.extensions_mut().insert(AuthContext {
                    role: AuthRole::ScopedApi(vec![dev.id]),
                });
                return Ok(next.run(req).await);
            }
        }
    }

    // Legacy upgraded installations that already completed setup before password auth existed
    // remain accessible in Web UI until the admin sets a password in Settings.
    let has_cookie = auth::extract_session_cookie(req.headers()).is_some();
    if candidate.is_none()
        && !has_cookie
        && settings.setup_completed
        && settings.admin_password_hash.is_empty()
    {
        req.extensions_mut().insert(AuthContext {
            role: AuthRole::WebAdmin,
        });
        return Ok(next.run(req).await);
    }

    Err(AppError::Unauthorized(
        "Authentication required: log in to the Web Dashboard with your password or pass an API Key in X-API-Key / Authorization: Bearer"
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
                "error": { "code": "NOT_FOUND", "message": "API endpoint not found" }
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
            "Frontend has not been built yet (web/dist/index.html not found)",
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

    async fn req_full(
        app: &Router,
        method: Method,
        uri: &str,
        body: Option<Value>,
        api_key: Option<&str>,
        cookie: Option<&str>,
    ) -> (StatusCode, HeaderMap, Value) {
        let mut builder = Request::builder().method(method).uri(uri);
        if let Some(k) = api_key {
            builder = builder.header("x-api-key", k);
        }
        if let Some(c) = cookie {
            builder = builder.header(header::COOKIE, c);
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
        let resp_headers = resp.headers().clone();
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
            .await
            .unwrap();
        let val = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        (status, resp_headers, val)
    }

    async fn json_req(
        app: &Router,
        method: Method,
        uri: &str,
        body: Option<Value>,
        api_key: Option<&str>,
    ) -> (StatusCode, Value) {
        let (st, _, val) = req_full(app, method, uri, body, api_key, None).await;
        (st, val)
    }

    fn extract_cookie_pair(headers: &HeaderMap) -> Option<String> {
        headers
            .get_all(header::SET_COOKIE)
            .iter()
            .filter_map(|v| v.to_str().ok())
            .find_map(|raw| raw.split(';').next().map(|pair| pair.trim().to_string()))
    }

    async fn setup_with_password_cookie(app: &Router, password: &str) -> String {
        let (st, hdrs, _) = req_full(
            app,
            Method::POST,
            "/api/setup/complete",
            Some(json!({
                "admin_password": password,
                "wa_device_name": "Gateway Test",
                "default_country_code": "62",
                "timezone": "Asia/Jakarta"
            })),
            None,
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        extract_cookie_pair(&hdrs).expect("setup issues session cookie")
    }

    #[tokio::test]
    async fn health_and_queue_flow_works() {
        let (app, state) = test_app().await;

        let (st, health) = json_req(&app, Method::GET, "/api/health", None, None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(health["ok"], true);

        // Before setup completes, protected API routes reject unauthenticated calls
        let (st, _) = json_req(&app, Method::GET, "/api/stats", None, None).await;
        assert_eq!(st, StatusCode::UNAUTHORIZED);

        let cookie = setup_with_password_cookie(&app, "secret123").await;

        // /api/inbound endpoint is removed (no incoming message storage)
        let (st, _, _) = req_full(&app, Method::GET, "/api/inbound", None, None, Some(&cookie)).await;
        assert_eq!(st, StatusCode::NOT_FOUND);

        // Enqueue single message with idempotency_key
        let payload = json!({
            "phone": "0812-3456-7890",
            "message": "{Halo|Hai} {{name}}",
            "variables": { "name": "Andi" },
            "priority": 10,
            "idempotency_key": "otp-123"
        });
        let (st, _, m1) = req_full(
            &app,
            Method::POST,
            "/api/messages",
            Some(payload.clone()),
            None,
            Some(&cookie),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);
        assert_eq!(m1["recipient"], "6281234567890");
        assert_eq!(m1["priority"], 10);
        // Zero-retention API serialization must omit message contents
        assert!(m1.get("template_text").is_none());
        assert!(m1.get("rendered_text").is_none());

        // Duplicate idempotency_key returns same record with 200 OK
        let (st, _, m2) = req_full(
            &app,
            Method::POST,
            "/api/messages",
            Some(payload),
            None,
            Some(&cookie),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(m1["id"], m2["id"]);

        // Cancelling a queued item deletes it immediately without retaining cancelled message text
        let msg_id = m1["id"].as_i64().unwrap();
        let (st, _, _) = req_full(
            &app,
            Method::POST,
            &format!("/api/messages/{msg_id}/cancel"),
            None,
            None,
            Some(&cookie),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let stored_cancelled: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM messages WHERE id = ?")
            .bind(msg_id)
            .fetch_one(&state.pool)
            .await
            .unwrap();
        assert_eq!(stored_cancelled, 0);

        // Bulk campaign enqueue rejects malformed phone while storing zero template_text on campaigns
        let bulk = json!({
            "campaign_name": "Promo Akhir Bulan",
            "template_text": "Halo {{name}}",
            "recipients": [
                { "phone": "+62 811 222 333", "variables": { "name": "Siti" } },
                { "phone": "12", "variables": { "name": "Invalid" } }
            ]
        });
        let (st, _, res) = req_full(
            &app,
            Method::POST,
            "/api/messages/bulk",
            Some(bulk),
            None,
            Some(&cookie),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);
        assert_eq!(res["enqueued"], 1);
        assert_eq!(res["rejected"].as_array().unwrap().len(), 1);
        assert_eq!(res["campaign"]["auto_failover"], false);

        let camp_tpl: String = sqlx::query_scalar("SELECT template_text FROM campaigns LIMIT 1")
            .fetch_one(&state.pool)
            .await
            .unwrap();
        assert_eq!(camp_tpl, "");
    }

    #[tokio::test]
    async fn api_resolves_sender_by_phone_and_persists_auto_failover() {
        let (app, state) = test_app().await;
        let cookie = setup_with_password_cookie(&app, "secret123").await;
        let now = chrono::Utc::now().to_rfc3339();
        sqlx::query(
            "INSERT INTO devices (id, label, phone_number, jid, gowa_state, created_at, updated_at) VALUES ('wa-slot-2', 'Marketing 2', '628222000333', '628222000333:1@s.whatsapp.net', 'logged_in', ?, ?)",
        )
        .bind(&now)
        .bind(&now)
        .execute(&state.pool)
        .await
        .unwrap();

        let (st, _, msg) = req_full(
            &app,
            Method::POST,
            "/api/messages",
            Some(json!({
                "phone": "081234567890",
                "message": "Test sender number",
                "device_id": "08222000333",
                "auto_failover": true
            })),
            None,
            Some(&cookie),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);
        assert_eq!(msg["requested_device_id"], "wa-slot-2");
        assert_eq!(msg["auto_failover"], true);
    }

    #[tokio::test]
    async fn password_login_and_multi_api_keys_separation_work() {
        let (app, _state) = test_app().await;

        // Before setup completes: auth status shows setup_completed = false
        let (st, auth0) = json_req(&app, Method::GET, "/api/auth/status", None, None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(auth0["setup_completed"], false);
        assert_eq!(auth0["authenticated"], false);

        // Short password (< 6 chars) must be rejected
        let (st, _) = json_req(
            &app,
            Method::POST,
            "/api/setup/complete",
            Some(json!({ "admin_password": "123" })),
            None,
        )
        .await;
        assert_eq!(st, StatusCode::BAD_REQUEST);

        // Complete setup with dashboard password + optional initial API key
        let (st, setup_hdrs, setup_res) = req_full(
            &app,
            Method::POST,
            "/api/setup/complete",
            Some(json!({
                "admin_password": "DashPassword!99",
                "wa_device_name": "Gateway Kantor",
                "default_country_code": "62",
                "timezone": "Asia/Jakarta",
                "initial_api_key_name": "Backend Utama"
            })),
            None,
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(setup_res["setup_completed"], true);
        assert_eq!(setup_res["has_admin_password"], true);
        let initial_raw_key = setup_res["initial_api_key"]["raw_key"]
            .as_str()
            .expect("initial raw api key returned once")
            .to_string();
        assert!(initial_raw_key.starts_with("alb_"));
        let setup_cookie = extract_cookie_pair(&setup_hdrs).expect("cookie set on setup");

        // Setup cannot be re-run publicly after completion
        let (st, _) = json_req(
            &app,
            Method::POST,
            "/api/setup/complete",
            Some(json!({ "admin_password": "hijack999" })),
            None,
        )
        .await;
        assert_eq!(st, StatusCode::CONFLICT);

        // Critical guarantee: sending an API Key to dashboard auth/login MUST NOT grant web login!
        let (st, _) = json_req(
            &app,
            Method::POST,
            "/api/auth/login",
            Some(json!({ "password": initial_raw_key })),
            None,
        )
        .await;
        assert_eq!(st, StatusCode::UNAUTHORIZED);

        // auth_status ignores X-API-Key headers and checks only web session cookies
        let (st, status_with_key_only) = json_req(
            &app,
            Method::GET,
            "/api/auth/status",
            None,
            Some(&initial_raw_key),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(status_with_key_only["authenticated"], false);

        // Logout invalidates the setup cookie, then login with password restores session
        let (st, logout_hdrs, _) = req_full(
            &app,
            Method::POST,
            "/api/auth/logout",
            None,
            None,
            Some(&setup_cookie),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let cleared = extract_cookie_pair(&logout_hdrs).unwrap();
        assert!(cleared.ends_with('='));

        let (st, _, _) = req_full(
            &app,
            Method::GET,
            "/api/stats",
            None,
            None,
            Some(&setup_cookie),
        )
        .await;
        assert_eq!(st, StatusCode::UNAUTHORIZED);

        let (st, login_hdrs, _) = req_full(
            &app,
            Method::POST,
            "/api/auth/login",
            Some(json!({ "password": "DashPassword!99" })),
            None,
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let admin_cookie = extract_cookie_pair(&login_hdrs).expect("fresh login cookie");

        let (st, _, status_logged_in) = req_full(
            &app,
            Method::GET,
            "/api/auth/status",
            None,
            None,
            Some(&admin_cookie),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(status_logged_in["authenticated"], true);

        // Create 3 WA devices as logged-in admin
        for (id, label) in [
            ("dev-1", "WA CS 1"),
            ("dev-2", "WA Marketing"),
            ("dev-3", "WA Finance"),
        ] {
            let (st, _, _) = req_full(
                &app,
                Method::POST,
                "/api/devices",
                Some(json!({ "id": id, "label": label, "auto_connect": false })),
                None,
                Some(&admin_cookie),
            )
            .await;
            assert_eq!(st, StatusCode::CREATED);
        }

        // Create two additional scoped API keys while initial master key also remains active
        let (st, _, scoped_single) = req_full(
            &app,
            Method::POST,
            "/api/keys",
            Some(json!({
                "name": "Toko CS",
                "role": "scoped",
                "allowed_device_ids": ["dev-1"]
            })),
            None,
            Some(&admin_cookie),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);
        let key_single_id = scoped_single["key"]["id"].as_str().unwrap().to_string();
        let key_single_raw = scoped_single["raw_key"].as_str().unwrap().to_string();

        let (st, _, scoped_multi) = req_full(
            &app,
            Method::POST,
            "/api/keys",
            Some(json!({
                "name": "CRM CS + Marketing",
                "role": "scoped",
                "allowed_device_ids": ["dev-1", "dev-2"]
            })),
            None,
            Some(&admin_cookie),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);
        let key_multi_raw = scoped_multi["raw_key"].as_str().unwrap().to_string();

        // API keys (even master) CANNOT manage dashboard keys or change dashboard password
        let (st, _) = json_req(&app, Method::GET, "/api/keys", None, Some(&initial_raw_key)).await;
        assert_eq!(st, StatusCode::FORBIDDEN);
        let (st, _) = json_req(
            &app,
            Method::PUT,
            "/api/auth/password",
            Some(json!({ "current_password": "DashPassword!99", "new_password": "NewPass123" })),
            Some(&initial_raw_key),
        )
        .await;
        assert_eq!(st, StatusCode::FORBIDDEN);

        // Master API key works on device pairing & gateway endpoints
        let (st, pairing) = json_req(
            &app,
            Method::GET,
            "/api/devices/dev-1/pairing",
            None,
            Some(&initial_raw_key),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(pairing["status"], "idle");

        // Single-device scoped key rejects cross-device send and /api/settings
        let (st, _) = json_req(&app, Method::GET, "/api/settings", None, Some(&key_single_raw)).await;
        assert_eq!(st, StatusCode::FORBIDDEN);

        let (st, _) = json_req(
            &app,
            Method::POST,
            "/api/messages",
            Some(json!({ "phone": "081234567890", "message": "Silang", "device_id": "dev-2" })),
            Some(&key_single_raw),
        )
        .await;
        assert_eq!(st, StatusCode::FORBIDDEN);

        let (st, m_dev1) = json_req(
            &app,
            Method::POST,
            "/api/messages",
            Some(json!({
                "phone": "081234567890",
                "message": "Hello from CS key",
                "auto_failover": true
            })),
            Some(&key_single_raw),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);
        assert_eq!(m_dev1["requested_device_id"], "dev-1");
        assert_eq!(m_dev1["auto_failover"], false);

        // Multi-device scoped key works for dev-2, rejects dev-3, lists only dev-1 & dev-2
        let (st, m_dev2) = json_req(
            &app,
            Method::POST,
            "/api/messages",
            Some(json!({ "phone": "081234567891", "message": "Halo promo", "device_id": "dev-2" })),
            Some(&key_multi_raw),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);
        assert_eq!(m_dev2["requested_device_id"], "dev-2");

        let (st, _) = json_req(
            &app,
            Method::POST,
            "/api/messages",
            Some(json!({ "phone": "081234567892", "message": "Finance", "device_id": "dev-3" })),
            Some(&key_multi_raw),
        )
        .await;
        assert_eq!(st, StatusCode::FORBIDDEN);

        let (st, devs_for_multi) =
            json_req(&app, Method::GET, "/api/devices", None, Some(&key_multi_raw)).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(devs_for_multi.as_array().unwrap().len(), 2);

        // Disabling an API key immediately yields 401
        let (st, _, updated_k) = req_full(
            &app,
            Method::PATCH,
            &format!("/api/keys/{key_single_id}"),
            Some(json!({ "enabled": false })),
            None,
            Some(&admin_cookie),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(updated_k["enabled"], false);

        let (st, _) = json_req(&app, Method::GET, "/api/devices", None, Some(&key_single_raw)).await;
        assert_eq!(st, StatusCode::UNAUTHORIZED);

        // Change dashboard password as WebAdmin and verify old password fails while new password logs in
        let (st, _, _) = req_full(
            &app,
            Method::PUT,
            "/api/auth/password",
            Some(json!({
                "current_password": "DashPassword!99",
                "new_password": "NewDashPassword!42"
            })),
            None,
            Some(&admin_cookie),
        )
        .await;
        assert_eq!(st, StatusCode::OK);

        let (st, _) = json_req(
            &app,
            Method::POST,
            "/api/auth/login",
            Some(json!({ "password": "DashPassword!99" })),
            None,
        )
        .await;
        assert_eq!(st, StatusCode::UNAUTHORIZED);

        let (st, _, _) = req_full(
            &app,
            Method::POST,
            "/api/auth/login",
            Some(json!({ "password": "NewDashPassword!42" })),
            None,
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
    }

    #[tokio::test]
    async fn server_side_datatable_pagination_and_filters_work() {
        let (app, state) = test_app().await;
        let cookie = setup_with_password_cookie(&app, "secret123").await;

        for (id, label) in [("dev-a", "Alpha"), ("dev-b", "Beta")] {
            let (st, _, _) = req_full(
                &app,
                Method::POST,
                "/api/devices",
                Some(json!({ "id": id, "label": label, "auto_connect": false })),
                None,
                Some(&cookie),
            )
            .await;
            assert_eq!(st, StatusCode::CREATED);
        }

        for (phone, dev, prio) in [
            ("628111000001", "dev-a", 0),
            ("628111000002", "dev-a", 10),
            ("628111000003", "dev-b", 10),
        ] {
            let (st, _, _) = req_full(
                &app,
                Method::POST,
                "/api/messages",
                Some(json!({
                    "phone": phone,
                    "message": "Ping",
                    "device_id": dev,
                    "priority": prio
                })),
                None,
                Some(&cookie),
            )
            .await;
            assert_eq!(st, StatusCode::CREATED);
        }

        let (st, _, msg_page) = req_full(
            &app,
            Method::GET,
            "/api/messages?priority=10&sort_by=recipient&sort_dir=asc&limit=1&offset=1",
            None,
            None,
            Some(&cookie),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(msg_page["total"], 2);
        assert_eq!(msg_page["items"].as_array().unwrap().len(), 1);
        assert_eq!(msg_page["items"][0]["recipient"], "628111000003");

        let (st, _, dev_filtered) = req_full(
            &app,
            Method::GET,
            "/api/messages?device_id=dev-a",
            None,
            None,
            Some(&cookie),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(dev_filtered["total"], 2);

        state
            .log_activity("warn", "worker", Some("dev-a"), "Cooldown triggered", None)
            .await;
        state
            .log_activity("error", "webhook", Some("dev-b"), "Webhook timeout", None)
            .await;

        let (st, _, log_page) = req_full(
            &app,
            Method::GET,
            "/api/logs?paginated=true&level=warn&category=worker&search=Cooldown&limit=10&offset=0",
            None,
            None,
            Some(&cookie),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(log_page["total"], 1);
        assert_eq!(log_page["items"][0]["device_id"], "dev-a");

        for cname in ["Campaign Alpha", "Campaign Beta"] {
            let (st, _, _) = req_full(
                &app,
                Method::POST,
                "/api/messages/bulk",
                Some(json!({
                    "campaign_name": cname,
                    "template_text": "Hi {{name}}",
                    "recipients": [{ "phone": "628111000009", "variables": { "name": "Test" } }]
                })),
                None,
                Some(&cookie),
            )
            .await;
            assert_eq!(st, StatusCode::CREATED);
        }

        let (st, _, camp_page) = req_full(
            &app,
            Method::GET,
            "/api/campaigns?paginated=true&search=Beta&limit=10&offset=0",
            None,
            None,
            Some(&cookie),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(camp_page["total"], 1);
        assert_eq!(camp_page["items"][0]["name"], "Campaign Beta");

        for (kname, krole, devs) in [
            ("Key One", "scoped", json!(["dev-a"])),
            ("Key Two", "master", json!([])),
        ] {
            let (st, _, _) = req_full(
                &app,
                Method::POST,
                "/api/keys",
                Some(json!({ "name": kname, "role": krole, "allowed_device_ids": devs })),
                None,
                Some(&cookie),
            )
            .await;
            assert_eq!(st, StatusCode::CREATED);
        }

        let (st, _, key_page) = req_full(
            &app,
            Method::GET,
            "/api/keys?paginated=true&role=master&enabled=true&search=Two&limit=10&offset=0",
            None,
            None,
            Some(&cookie),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(key_page["total"], 1);
        assert_eq!(key_page["items"][0]["name"], "Key Two");
    }

    #[tokio::test]
    async fn scheduled_messages_crud_and_scope_work() {
        let (app, state) = test_app().await;
        let cookie = setup_with_password_cookie(&app, "secret123").await;

        for (id, label) in [("dev-1", "WA 1"), ("dev-2", "WA 2")] {
            let (st, _, _) = req_full(
                &app,
                Method::POST,
                "/api/devices",
                Some(json!({ "id": id, "label": label, "auto_connect": false })),
                None,
                Some(&cookie),
            )
            .await;
            assert_eq!(st, StatusCode::CREATED);
        }

        // Create scoped key limited to dev-1
        let (st, _, key_res) = req_full(
            &app,
            Method::POST,
            "/api/keys",
            Some(json!({ "name": "Scoped 1", "role": "scoped", "allowed_device_ids": ["dev-1"] })),
            None,
            Some(&cookie),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);
        let scoped_key = key_res["raw_key"].as_str().unwrap().to_string();

        // Missing/invalid scheduled_at rejected
        let (st, _, _) = req_full(
            &app,
            Method::POST,
            "/api/scheduled-messages",
            Some(json!({
                "phone": "081234567890",
                "message": "Halo",
                "scheduled_at": "not-a-timestamp"
            })),
            None,
            Some(&cookie),
        )
        .await;
        assert_eq!(st, StatusCode::BAD_REQUEST);

        let future1 = (chrono::Utc::now() + chrono::Duration::hours(2)).to_rfc3339();
        let future2 = (chrono::Utc::now() + chrono::Duration::hours(5)).to_rfc3339();

        // Create scheduled message on dev-1 (queue table must stay empty!)
        let (st, _, created) = req_full(
            &app,
            Method::POST,
            "/api/scheduled-messages",
            Some(json!({
                "phone": "0812-3456-7890",
                "message": "Halo {{name}}, jadwal awal",
                "variables": { "name": "Budi" },
                "device_id": "dev-1",
                "scheduled_at": future1
            })),
            None,
            Some(&cookie),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);
        let sched_id = created["id"].as_i64().unwrap();
        assert_eq!(created["recipient"], "6281234567890");
        assert_eq!(created["message"], "Halo {{name}}, jadwal awal");

        let queue_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM messages")
            .fetch_one(&state.pool)
            .await
            .unwrap();
        assert_eq!(queue_count, 0);

        // Create one on dev-2 to verify scoped API isolation
        let (st, _, other) = req_full(
            &app,
            Method::POST,
            "/api/scheduled-messages",
            Some(json!({
                "phone": "081200001111",
                "message": "Pesan dev-2",
                "device_id": "dev-2",
                "scheduled_at": future1
            })),
            None,
            Some(&cookie),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);
        let other_id = other["id"].as_i64().unwrap();

        // Scoped key sees only dev-1 item and cannot read/edit/delete dev-2 item
        let (st, list_scoped) = json_req(
            &app,
            Method::GET,
            "/api/scheduled-messages",
            None,
            Some(&scoped_key),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(list_scoped["total"], 1);
        assert_eq!(list_scoped["items"][0]["id"], sched_id);

        let (st, _) = json_req(
            &app,
            Method::GET,
            &format!("/api/scheduled-messages/{other_id}"),
            None,
            Some(&scoped_key),
        )
        .await;
        assert_eq!(st, StatusCode::FORBIDDEN);

        // Edit scheduled message via API
        let (st, updated) = json_req(
            &app,
            Method::PATCH,
            &format!("/api/scheduled-messages/{sched_id}"),
            Some(json!({
                "phone": "081399998888",
                "message": "Halo {{name}}, jadwal diubah",
                "priority": 5,
                "scheduled_at": future2
            })),
            Some(&scoped_key),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(updated["recipient"], "6281399998888");
        assert_eq!(updated["message"], "Halo {{name}}, jadwal diubah");
        assert_eq!(updated["priority"], 5);

        // Delete scheduled message via API -> subsequent GET returns 404
        let (st, _) = json_req(
            &app,
            Method::DELETE,
            &format!("/api/scheduled-messages/{sched_id}"),
            None,
            Some(&scoped_key),
        )
        .await;
        assert_eq!(st, StatusCode::NO_CONTENT);

        let (st, _, _) = req_full(
            &app,
            Method::GET,
            &format!("/api/scheduled-messages/{sched_id}"),
            None,
            None,
            Some(&cookie),
        )
        .await;
        assert_eq!(st, StatusCode::NOT_FOUND);
    }
}
