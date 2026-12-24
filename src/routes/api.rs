use crate::anti_ban::{check_active_hours, current_date_in_tz, normalize_recipient};
use crate::auth;
use crate::db;
use crate::error::{AppError, AppResult};
use crate::models::{
    ActivityLog, ApiKeyFilterQuery, ApiKeyPublic, ApiKeyRecord, BulkEnqueueRequest, Campaign,
    CampaignFilterQuery, ChangePasswordRequest, CompleteSetupRequest, CreateApiKeyRequest,
    CreateCampaignRequest, CreateDeviceRequest, DailyStatAggregate, DailyStatPoint,
    DashboardStats, Device, DevicePublic, EnqueueMessageRequest, LiveEvent, LogFilterQuery,
    LoginRequest, Message, MessageFilterQuery, PaginatedList, PairCodeRequest, PairingSnapshot,
    QueueCounts, ScheduledMessage, ScheduledMessageFilterQuery, ScheduledMessageRecord,
    CreateScheduledMessageRequest, UpdateScheduledMessageRequest, Settings, SettingsPublic,
    UpdateApiKeyRequest, UpdateDeviceRequest, UpdateSettingsRequest, UpdateStatus,
};
use crate::routes::{
    AuthContext, AuthRole, has_valid_web_session, require_full_access, require_web_admin,
};
use crate::worker::{AppState, CachedUpdateCheck, sync_devices_runtime};
use axum::{
    Extension, Json,
    extract::{Path, Query, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::sse::{Event, KeepAlive, Sse},
};
use chrono::{DateTime, Duration, SecondsFormat, Utc};
use futures::stream::Stream;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::QueryBuilder;
use std::collections::HashMap;
use std::convert::Infallible;
use tokio_stream::{StreamExt, wrappers::BroadcastStream};
use uuid::Uuid;

#[derive(Serialize)]
pub struct HealthResponse {
    pub ok: bool,
    pub service: &'static str,
    pub version: &'static str,
    pub mode: &'static str,
    pub setup_completed: bool,
    pub devices_connected: i64,
    pub devices_total: i64,
}

#[derive(Serialize)]
pub struct AuthStatusResponse {
    pub setup_completed: bool,
    pub password_required: bool,
    pub authenticated: bool,
    pub wa_device_name: String,
    pub api_keys_count: i64,
}

#[derive(Serialize)]
pub struct CreatedApiKeyResponse {
    pub key: ApiKeyPublic,
    pub raw_key: String,
}

#[derive(Serialize)]
pub struct CompleteSetupResponse {
    #[serde(flatten)]
    pub settings: SettingsPublic,
    pub initial_api_key: Option<CreatedApiKeyResponse>,
}

#[derive(Serialize)]
pub struct PaginatedMessages {
    pub items: Vec<Message>,
    pub total: i64,
    pub limit: i64,
    pub offset: i64,
}

#[derive(Serialize)]
pub struct BulkEnqueueResponse {
    pub campaign: Campaign,
    pub enqueued: usize,
    pub rejected: Vec<RejectedRecipient>,
}

#[derive(Serialize)]
pub struct RejectedRecipient {
    pub phone: String,
    pub reason: String,
}

pub async fn health(State(state): State<AppState>) -> AppResult<Json<HealthResponse>> {
    let settings = db::get_settings(&state.pool).await?;
    let (devices_total, devices_connected): (i64, i64) = sqlx::query_as(
        "SELECT COUNT(*), COALESCE(SUM(CASE WHEN gowa_state = 'logged_in' THEN 1 ELSE 0 END), 0) FROM devices",
    )
    .fetch_one(&state.pool)
    .await?;
    Ok(Json(HealthResponse {
        ok: true,
        service: "al-blaster",
        version: env!("CARGO_PKG_VERSION"),
        mode: "pure-rust",
        setup_completed: settings.setup_completed,
        devices_connected,
        devices_total,
    }))
}

pub async fn auth_status(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> AppResult<Json<AuthStatusResponse>> {
    let settings = db::get_settings(&state.pool).await?;
    let password_required = !settings.admin_password_hash.is_empty();
    let api_keys_count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM api_keys WHERE enabled = 1")
            .fetch_one(&state.pool)
            .await?;

    // Dashboard session relies strictly on the HttpOnly password session cookie — never API keys.
    let authenticated = if !settings.setup_completed {
        false
    } else if !password_required {
        true
    } else {
        has_valid_web_session(&state.pool, &headers).await?
    };

    Ok(Json(AuthStatusResponse {
        setup_completed: settings.setup_completed,
        password_required,
        authenticated,
        wa_device_name: settings.wa_device_name,
        api_keys_count,
    }))
}

async fn issue_session_cookie_headers(
    pool: &sqlx::SqlitePool,
    req_headers: &HeaderMap,
) -> AppResult<HeaderMap> {
    let raw_token = auth::generate_random_token("", 32);
    let token_hash = auth::sha256_hex(&raw_token);
    let now = Utc::now();
    let created_at = now.to_rfc3339_opts(SecondsFormat::Secs, true);
    let expires_at = (now + Duration::seconds(auth::SESSION_TTL_SECS))
        .to_rfc3339_opts(SecondsFormat::Secs, true);
    let user_agent = req_headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.chars().take(180).collect::<String>())
        .unwrap_or_default();

    let _ = sqlx::query("DELETE FROM web_sessions WHERE expires_at <= ?")
        .bind(&created_at)
        .execute(pool)
        .await;

    sqlx::query(
        "INSERT INTO web_sessions (token_hash, created_at, expires_at, user_agent) VALUES (?, ?, ?, ?)",
    )
    .bind(&token_hash)
    .bind(&created_at)
    .bind(&expires_at)
    .bind(&user_agent)
    .execute(pool)
    .await?;

    let cookie_val = auth::build_session_cookie(
        &raw_token,
        auth::SESSION_TTL_SECS,
        auth::is_https_request(req_headers),
    );
    let mut out = HeaderMap::new();
    let header_val = HeaderValue::from_str(&cookie_val)
        .map_err(|e| AppError::Internal(format!("Invalid cookie header: {e}")))?;
    out.insert(header::SET_COOKIE, header_val);
    Ok(out)
}

pub async fn login(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<LoginRequest>,
) -> AppResult<(HeaderMap, Json<Value>)> {
    let settings = db::get_settings(&state.pool).await?;
    if !settings.setup_completed {
        return Err(AppError::Conflict(
            "Initial setup is not completed yet — please complete the setup wizard first".to_string(),
        ));
    }
    if settings.admin_password_hash.is_empty() {
        return Err(AppError::Conflict(
            "Dashboard password is not configured in Settings".to_string(),
        ));
    }
    if !auth::verify_password(req.password, settings.admin_password_hash).await? {
        return Err(AppError::Unauthorized(
            "Incorrect dashboard password (API Keys are for REST API access only, not dashboard login)"
                .to_string(),
        ));
    }

    let resp_headers = issue_session_cookie_headers(&state.pool, &headers).await?;
    state
        .log_activity("info", "auth", None, "Admin logged in to Web Dashboard", None)
        .await;
    Ok((resp_headers, Json(json!({ "ok": true }))))
}

pub async fn logout(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> AppResult<(HeaderMap, Json<Value>)> {
    if let Some(raw_token) = auth::extract_session_cookie(&headers) {
        let token_hash = auth::sha256_hex(&raw_token);
        let _ = sqlx::query("DELETE FROM web_sessions WHERE token_hash = ?")
            .bind(&token_hash)
            .execute(&state.pool)
            .await;
    }

    let cookie_val = auth::build_clear_session_cookie(auth::is_https_request(&headers));
    let mut out = HeaderMap::new();
    if let Ok(hv) = HeaderValue::from_str(&cookie_val) {
        out.insert(header::SET_COOKIE, hv);
    }
    Ok((out, Json(json!({ "ok": true }))))
}

pub async fn change_password(
    State(state): State<AppState>,
    Extension(auth_ctx): Extension<AuthContext>,
    headers: HeaderMap,
    Json(req): Json<ChangePasswordRequest>,
) -> AppResult<Json<Value>> {
    require_web_admin(&auth_ctx)?;
    let mut s = db::get_settings(&state.pool).await?;

    if !s.admin_password_hash.is_empty() {
        let current = req.current_password.unwrap_or_default();
        if !auth::verify_password(current, s.admin_password_hash.clone()).await? {
            return Err(AppError::Unauthorized(
                "Current password does not match".to_string(),
            ));
        }
    }

    validate_admin_password(&req.new_password)?;
    let new_hash = auth::hash_password(req.new_password).await?;
    let now = Utc::now().to_rfc3339();
    s.admin_password_hash = new_hash.clone();
    s.updated_at = now.clone();

    sqlx::query("UPDATE settings SET admin_password_hash = ?, updated_at = ? WHERE id = 1")
        .bind(&new_hash)
        .bind(&now)
        .execute(&state.pool)
        .await?;

    if let Some(current_cookie) = auth::extract_session_cookie(&headers) {
        let current_hash = auth::sha256_hex(&current_cookie);
        let _ = sqlx::query("DELETE FROM web_sessions WHERE token_hash != ?")
            .bind(&current_hash)
            .execute(&state.pool)
            .await;
    }

    state
        .log_activity("info", "auth", None, "Admin dashboard password updated", None)
        .await;
    Ok(Json(json!({ "ok": true })))
}

fn validate_admin_password(password: &str) -> AppResult<()> {
    let char_len = password.chars().count();
    if char_len < 6 {
        return Err(AppError::BadRequest(
            "Dashboard password must be at least 6 characters".to_string(),
        ));
    }
    if char_len > 128 {
        return Err(AppError::BadRequest(
            "Dashboard password must be at most 128 characters".to_string(),
        ));
    }
    Ok(())
}

pub async fn get_setup(State(state): State<AppState>) -> AppResult<Json<Value>> {
    let settings = db::get_settings(&state.pool).await?;
    if settings.setup_completed {
        return Err(AppError::Conflict("Initial setup is already completed".to_string()));
    }
    Ok(Json(json!({
        "setup_completed": false,
        "defaults": SettingsPublic::from(&settings),
    })))
}

pub async fn complete_setup(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<CompleteSetupRequest>,
) -> AppResult<(HeaderMap, Json<CompleteSetupResponse>)> {
    let mut s = db::get_settings(&state.pool).await?;
    if s.setup_completed {
        return Err(AppError::Conflict(
            "Initial setup is already completed — use /api/settings to update configuration".to_string(),
        ));
    }

    validate_admin_password(&req.admin_password)?;
    s.admin_password_hash = auth::hash_password(req.admin_password).await?;

    let update = UpdateSettingsRequest {
        gowa_default_device_id: req.gowa_default_device_id,
        api_key: None,
        clear_api_key: None,
        wa_device_name: req.wa_device_name,
        webhook_timeout_sec: req.webhook_timeout_sec,
        default_country_code: req.default_country_code,
        queue_paused: Some(false),
        delay_min_ms: req.delay_min_ms,
        delay_max_ms: req.delay_max_ms,
        batch_size: req.batch_size,
        batch_cooldown_min_sec: req.batch_cooldown_min_sec,
        batch_cooldown_max_sec: req.batch_cooldown_max_sec,
        daily_limit_per_device: req.daily_limit_per_device,
        active_hours_enabled: req.active_hours_enabled,
        active_hour_start: req.active_hour_start,
        active_hour_end: req.active_hour_end,
        timezone: req.timezone,
        high_priority_bypass_hours: None,
        simulate_typing: req.simulate_typing,
        check_number_before_send: req.check_number_before_send,
        max_retries: None,
        auto_pause_error_threshold: None,
    };

    apply_and_persist_settings(&state, &mut s, update, true).await?;

    let initial_api_key = if let Some(key_name) = req
        .initial_api_key_name
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
    {
        Some(create_api_key_record(&state.pool, key_name, "master", vec![]).await?)
    } else {
        None
    };

    let resp_headers = issue_session_cookie_headers(&state.pool, &headers).await?;
    state
        .log_activity(
            "info",
            "setup",
            None,
            "Initial setup via Web UI completed (dashboard password enabled)",
            None,
        )
        .await;
    state.notify_worker();

    Ok((
        resp_headers,
        Json(CompleteSetupResponse {
            settings: SettingsPublic::from(&s),
            initial_api_key,
        }),
    ))
}

fn to_json_val<T: Serialize>(value: T) -> AppResult<Json<Value>> {
    serde_json::to_value(value)
        .map(Json)
        .map_err(|e| AppError::Internal(e.to_string()))
}

fn clean_filter_opt(raw: Option<String>) -> Option<String> {
    raw.map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && s != "all")
}

fn like_pattern(raw: Option<String>) -> Option<String> {
    raw.map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(|s| format!("%{s}%"))
}

fn sort_dir_sql(raw: Option<&str>) -> &'static str {
    if raw
        .map(|s| s.trim().eq_ignore_ascii_case("asc"))
        .unwrap_or(false)
    {
        "ASC"
    } else {
        "DESC"
    }
}

pub async fn list_api_keys(
    State(state): State<AppState>,
    Extension(auth_ctx): Extension<AuthContext>,
    Query(q): Query<ApiKeyFilterQuery>,
) -> AppResult<Json<Value>> {
    require_web_admin(&auth_ctx)?;
    let use_paginated = q.paginated.unwrap_or(false)
        || q.limit.is_some()
        || q.offset.is_some()
        || q.role.is_some()
        || q.enabled.is_some()
        || q.search.is_some()
        || q.sort_by.is_some();

    if !use_paginated {
        let rows = sqlx::query_as::<_, ApiKeyRecord>(
            "SELECT * FROM api_keys ORDER BY created_at DESC",
        )
        .fetch_all(&state.pool)
        .await?;
        let items: Vec<ApiKeyPublic> = rows.iter().map(ApiKeyPublic::from).collect();
        return to_json_val(items);
    }

    let limit = q.limit.unwrap_or(25).clamp(1, 200);
    let offset = q.offset.unwrap_or(0).max(0);
    let role = clean_filter_opt(q.role);
    let enabled = q.enabled;
    let search = like_pattern(q.search);
    let sort_col = match q.sort_by.as_deref() {
        Some("name") => "name",
        Some("role") => "role",
        Some("enabled") => "enabled",
        Some("last_used_at") => "COALESCE(last_used_at, '')",
        _ => "created_at",
    };
    let sort_dir = sort_dir_sql(q.sort_dir.as_deref());

    let build_where = |qb: &mut QueryBuilder<'_, sqlx::Sqlite>| {
        qb.push(" WHERE 1 = 1 ");
        if let Some(ref r) = role {
            qb.push(" AND role = ").push_bind(r.clone());
        }
        if let Some(en) = enabled {
            qb.push(" AND enabled = ").push_bind(en);
        }
        if let Some(ref s) = search {
            qb.push(" AND (name LIKE ")
                .push_bind(s.clone())
                .push(" OR key_prefix LIKE ")
                .push_bind(s.clone())
                .push(")");
        }
    };

    let mut total_qb = QueryBuilder::<sqlx::Sqlite>::new("SELECT COUNT(*) FROM api_keys");
    build_where(&mut total_qb);
    let total: i64 = total_qb.build_query_scalar().fetch_one(&state.pool).await?;

    let mut list_qb = QueryBuilder::<sqlx::Sqlite>::new("SELECT * FROM api_keys");
    build_where(&mut list_qb);
    list_qb
        .push(" ORDER BY ")
        .push(sort_col)
        .push(" ")
        .push(sort_dir)
        .push(", id DESC LIMIT ")
        .push_bind(limit)
        .push(" OFFSET ")
        .push_bind(offset);
    let rows: Vec<ApiKeyRecord> = list_qb.build_query_as().fetch_all(&state.pool).await?;
    let items: Vec<ApiKeyPublic> = rows.iter().map(ApiKeyPublic::from).collect();

    to_json_val(PaginatedList {
        items,
        total,
        limit,
        offset,
    })
}

pub async fn create_api_key(
    State(state): State<AppState>,
    Extension(auth_ctx): Extension<AuthContext>,
    Json(req): Json<CreateApiKeyRequest>,
) -> AppResult<(StatusCode, Json<CreatedApiKeyResponse>)> {
    require_web_admin(&auth_ctx)?;
    let created = create_api_key_record(
        &state.pool,
        &req.name,
        &req.role,
        req.allowed_device_ids,
    )
    .await?;
    state
        .log_activity(
            "info",
            "api_keys",
            None,
            &format!(
                "New API Key created: {} (role: {})",
                created.key.name, created.key.role
            ),
            None,
        )
        .await;
    Ok((StatusCode::CREATED, Json(created)))
}

pub async fn update_api_key(
    State(state): State<AppState>,
    Extension(auth_ctx): Extension<AuthContext>,
    Path(id): Path<String>,
    Json(req): Json<UpdateApiKeyRequest>,
) -> AppResult<Json<ApiKeyPublic>> {
    require_web_admin(&auth_ctx)?;
    let existing = sqlx::query_as::<_, ApiKeyRecord>("SELECT * FROM api_keys WHERE id = ?")
        .bind(&id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("API Key '{id}' not found")))?;

    let name = match req.name {
        Some(n) => validate_api_key_name(&n)?,
        None => existing.name.clone(),
    };
    let role = match req.role {
        Some(r) => validate_api_key_role(&r)?,
        None => existing.role.clone(),
    };
    let enabled = req.enabled.unwrap_or(existing.enabled);

    let current_ids =
        serde_json::from_str::<Vec<String>>(&existing.allowed_device_ids_json).unwrap_or_default();
    let allowed_device_ids = if role == "master" {
        Vec::new()
    } else {
        let raw_ids = req.allowed_device_ids.unwrap_or(current_ids);
        normalize_allowed_device_ids(&state.pool, raw_ids).await?
    };

    let allowed_json = serde_json::to_string(&allowed_device_ids)
        .map_err(|e| AppError::Internal(format!("Failed to serialize allowed_device_ids: {e}")))?;
    let now = Utc::now().to_rfc3339();

    let updated = sqlx::query_as::<_, ApiKeyRecord>(
        r#"
        UPDATE api_keys
        SET name = ?, role = ?, allowed_device_ids_json = ?, enabled = ?, updated_at = ?
        WHERE id = ?
        RETURNING *
        "#,
    )
    .bind(&name)
    .bind(&role)
    .bind(&allowed_json)
    .bind(enabled)
    .bind(&now)
    .bind(&id)
    .fetch_one(&state.pool)
    .await?;

    state
        .log_activity(
            "info",
            "api_keys",
            None,
            &format!("API Key updated: {} (enabled: {})", updated.name, updated.enabled),
            None,
        )
        .await;
    Ok(Json(ApiKeyPublic::from(&updated)))
}

pub async fn delete_api_key(
    State(state): State<AppState>,
    Extension(auth_ctx): Extension<AuthContext>,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    require_web_admin(&auth_ctx)?;
    let existing = sqlx::query_as::<_, ApiKeyRecord>("SELECT * FROM api_keys WHERE id = ?")
        .bind(&id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("API Key '{id}' not found")))?;

    sqlx::query("DELETE FROM api_keys WHERE id = ?")
        .bind(&id)
        .execute(&state.pool)
        .await?;

    state
        .log_activity(
            "info",
            "api_keys",
            None,
            &format!("API Key revoked/deleted: {}", existing.name),
            None,
        )
        .await;
    Ok(Json(json!({ "deleted": true, "id": id })))
}

fn validate_api_key_name(raw: &str) -> AppResult<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().count() > 80 {
        return Err(AppError::BadRequest(
            "API Key name must be between 1 and 80 characters".to_string(),
        ));
    }
    Ok(trimmed.to_string())
}

fn validate_api_key_role(raw: &str) -> AppResult<String> {
    let normalized = raw.trim().to_ascii_lowercase();
    match normalized.as_str() {
        "master" | "scoped" => Ok(normalized),
        _ => Err(AppError::BadRequest(
            "API Key role must be 'master' or 'scoped'".to_string(),
        )),
    }
}

async fn normalize_allowed_device_ids(
    pool: &sqlx::SqlitePool,
    raw_ids: Vec<String>,
) -> AppResult<Vec<String>> {
    let settings = db::get_settings(pool).await?;
    let devices = db::list_devices(pool).await?;
    let mut resolved = Vec::new();

    for spec in raw_ids {
        let trimmed = spec.trim();
        if trimmed.is_empty() {
            continue;
        }
        let dev = db::find_device_by_spec(&devices, trimmed, &settings.default_country_code)
            .ok_or_else(|| {
                AppError::BadRequest(format!("Device '{trimmed}' not found"))
            })?;
        if !resolved.contains(&dev.id) {
            resolved.push(dev.id.clone());
        }
    }

    if resolved.is_empty() {
        return Err(AppError::BadRequest(
            "A 'scoped' API Key must select at least 1 WhatsApp device".to_string(),
        ));
    }
    Ok(resolved)
}

async fn create_api_key_record(
    pool: &sqlx::SqlitePool,
    raw_name: &str,
    raw_role: &str,
    raw_allowed_device_ids: Vec<String>,
) -> AppResult<CreatedApiKeyResponse> {
    let name = validate_api_key_name(raw_name)?;
    let role = validate_api_key_role(raw_role)?;
    let allowed_device_ids = if role == "master" {
        Vec::new()
    } else {
        normalize_allowed_device_ids(pool, raw_allowed_device_ids).await?
    };

    let allowed_json = serde_json::to_string(&allowed_device_ids)
        .map_err(|e| AppError::Internal(format!("Failed to serialize allowed_device_ids: {e}")))?;

    let id = Uuid::new_v4().to_string();
    let raw_key = auth::generate_random_token("alb_", 20);
    let key_prefix = auth::mask_api_key_prefix(&raw_key);
    let key_hash = auth::sha256_hex(&raw_key);
    let now = Utc::now().to_rfc3339();

    let rec = sqlx::query_as::<_, ApiKeyRecord>(
        r#"
        INSERT INTO api_keys (
            id, name, key_prefix, key_hash, role, allowed_device_ids_json,
            enabled, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
        RETURNING *
        "#,
    )
    .bind(&id)
    .bind(&name)
    .bind(&key_prefix)
    .bind(&key_hash)
    .bind(&role)
    .bind(&allowed_json)
    .bind(&now)
    .bind(&now)
    .fetch_one(pool)
    .await?;

    Ok(CreatedApiKeyResponse {
        key: ApiKeyPublic::from(&rec),
        raw_key,
    })
}

pub async fn events_stream(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Sse<impl Stream<Item = Result<Event, Infallible>>>> {
    require_full_access(&auth)?;
    let rx = state.events_tx.subscribe();
    let mut shutdown_rx = state.subscribe_shutdown();
    let stream = futures::StreamExt::take_until(
        BroadcastStream::new(rx).filter_map(|item| match item {
            Ok(ev) => {
                let json = serde_json::to_string(&ev).unwrap_or_else(|_| "{}".to_string());
                Some(Ok(Event::default().data(json)))
            }
            Err(_) => None,
        }),
        async move {
            crate::worker::wait_for_shutdown(&mut shutdown_rx).await;
        },
    );

    Ok(Sse::new(stream).keep_alive(KeepAlive::default()))
}

fn scoped_device_ids(auth: &AuthContext) -> Option<&[String]> {
    match &auth.role {
        AuthRole::WebAdmin | AuthRole::MasterApi => None,
        AuthRole::ScopedApi(ids) => Some(ids.as_slice()),
    }
}

fn push_in_list(qb: &mut QueryBuilder<'_, sqlx::Sqlite>, col: &str, ids: &[String]) {
    if ids.is_empty() {
        qb.push("1 = 0");
        return;
    }
    qb.push(col).push(" IN (");
    {
        let mut sep = qb.separated(", ");
        for id in ids {
            sep.push_bind(id.clone());
        }
    }
    qb.push(")");
}

fn push_message_scope_clause(qb: &mut QueryBuilder<'_, sqlx::Sqlite>, ids: &[String]) {
    if ids.is_empty() {
        qb.push("1 = 0");
        return;
    }
    qb.push("(");
    push_in_list(qb, "requested_device_id", ids);
    qb.push(" OR ");
    push_in_list(qb, "device_id_used", ids);
    qb.push(")");
}

pub async fn get_stats(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Json<DashboardStats>> {
    let scoped_devs = scoped_device_ids(&auth);
    let settings = db::get_settings(&state.pool).await?;
    let now = Utc::now();
    let hours = check_active_hours(
        settings.active_hours_enabled,
        &settings.active_hour_start,
        &settings.active_hour_end,
        &settings.timezone,
        now,
    );

    let mut active_qb = QueryBuilder::<sqlx::Sqlite>::new(
        r#"
        SELECT
            COALESCE(SUM(CASE WHEN status = 'queued' THEN 1 ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN status = 'processing' THEN 1 ELSE 0 END), 0)
        FROM messages
        "#,
    );
    if let Some(ids) = scoped_devs {
        active_qb.push(" WHERE ");
        push_message_scope_clause(&mut active_qb, ids);
    }
    let (queued, processing): (i64, i64) = active_qb
        .build_query_as()
        .fetch_one(&state.pool)
        .await?;

    let mut hist_qb = QueryBuilder::<sqlx::Sqlite>::new(
        r#"
        SELECT
            COALESCE(SUM(sent_count), 0),
            COALESCE(SUM(failed_count), 0),
            COALESCE(SUM(skipped_count), 0)
        FROM daily_stats
        "#,
    );
    if let Some(ids) = scoped_devs {
        hist_qb.push(" WHERE ");
        push_in_list(&mut hist_qb, "device_id", ids);
    }
    let (hist_sent, hist_failed, hist_skipped): (i64, i64, i64) = hist_qb
        .build_query_as()
        .fetch_one(&state.pool)
        .await?;

    let mut dev_qb = QueryBuilder::<sqlx::Sqlite>::new(
        r#"
        SELECT
            COUNT(*),
            COALESCE(SUM(CASE WHEN enabled = 1 AND gowa_state != 'disconnected' THEN 1 ELSE 0 END), 0),
            COALESCE(SUM(sent_today), 0)
        FROM devices
        "#,
    );
    if let Some(ids) = scoped_devs {
        dev_qb.push(" WHERE ");
        push_in_list(&mut dev_qb, "id", ids);
    }
    let (devices_total, devices_ready, sent_today): (i64, i64, i64) = dev_qb
        .build_query_as()
        .fetch_one(&state.pool)
        .await?;

    let mut camp_qb = QueryBuilder::<sqlx::Sqlite>::new(
        "SELECT COUNT(*) FROM campaigns WHERE status IN ('running', 'paused')",
    );
    if let Some(ids) = scoped_devs {
        camp_qb.push(" AND ");
        push_in_list(&mut camp_qb, "requested_device_id", ids);
    }
    let active_campaigns: i64 = camp_qb
        .build_query_scalar()
        .fetch_one(&state.pool)
        .await?;

    let tz: chrono_tz::Tz = settings
        .timezone
        .parse()
        .unwrap_or(chrono_tz::Tz::UTC);
    let local_today = now.with_timezone(&tz).date_naive();
    let local_today_str = local_today.format("%Y-%m-%d").to_string();
    let chart_start_str = (local_today - Duration::days(6)).format("%Y-%m-%d").to_string();

    let mut chart_qb = QueryBuilder::<sqlx::Sqlite>::new(
        r#"
        SELECT
            stat_date,
            COALESCE(SUM(sent_count), 0) AS sent_count,
            COALESCE(SUM(failed_count), 0) AS failed_count,
            COALESCE(SUM(skipped_count), 0) AS skipped_count,
            COALESCE(SUM(webhook_forwarded_count), 0) AS webhook_forwarded_count,
            COALESCE(SUM(webhook_failed_count), 0) AS webhook_failed_count
        FROM daily_stats
        WHERE stat_date >= 
        "#,
    );
    chart_qb.push_bind(&chart_start_str);
    if let Some(ids) = scoped_devs {
        chart_qb.push(" AND ");
        push_in_list(&mut chart_qb, "device_id", ids);
    }
    chart_qb.push(" GROUP BY stat_date");

    let stat_rows: Vec<DailyStatAggregate> = chart_qb
        .build_query_as()
        .fetch_all(&state.pool)
        .await?;

    let mut by_date: HashMap<String, &DailyStatAggregate> = HashMap::new();
    for row in &stat_rows {
        by_date.insert(row.stat_date.clone(), row);
    }

    let mut daily_chart = Vec::with_capacity(7);
    for offset in (0..7).rev() {
        let d = local_today - Duration::days(offset);
        let date_str = d.format("%Y-%m-%d").to_string();
        let row = by_date.get(&date_str);
        daily_chart.push(DailyStatPoint {
            date: date_str,
            label: d.format("%d %b").to_string(),
            sent: row.map(|r| r.sent_count).unwrap_or(0),
            failed: row.map(|r| r.failed_count + r.skipped_count).unwrap_or(0),
        });
    }

    let today_agg = by_date.get(&local_today_str);
    let webhook_forwarded_today = today_agg.map(|r| r.webhook_forwarded_count).unwrap_or(0);
    let webhook_failed_today = today_agg.map(|r| r.webhook_failed_count).unwrap_or(0);

    let mut worker = state.worker_snapshot.read().await.clone();
    worker.within_active_hours = hours.is_open;
    worker.queue_paused = settings.queue_paused;

    Ok(Json(DashboardStats {
        counts: QueueCounts {
            queued,
            processing,
            sent: hist_sent,
            failed: hist_failed,
            cancelled: 0,
            skipped: hist_skipped,
            sent_today,
        },
        worker,
        devices_total,
        devices_ready,
        active_campaigns,
        webhook_forwarded_today,
        webhook_failed_today,
        daily_chart,
        server_time: now.to_rfc3339(),
    }))
}

pub async fn get_settings(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Json<SettingsPublic>> {
    require_full_access(&auth)?;
    let settings = db::get_settings(&state.pool).await?;
    Ok(Json(SettingsPublic::from(&settings)))
}

pub async fn update_settings(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
    Json(req): Json<UpdateSettingsRequest>,
) -> AppResult<Json<SettingsPublic>> {
    require_full_access(&auth)?;
    let mut s = db::get_settings(&state.pool).await?;
    apply_and_persist_settings(&state, &mut s, req, false).await?;

    state
        .log_activity("info", "api", None, "System & anti-ban settings updated", None)
        .await;
    state.notify_worker();

    Ok(Json(SettingsPublic::from(&s)))
}

async fn apply_and_persist_settings(
    state: &AppState,
    s: &mut Settings,
    req: UpdateSettingsRequest,
    mark_setup_completed: bool,
) -> AppResult<()> {
    if let Some(d) = req.gowa_default_device_id {
        s.gowa_default_device_id = d.trim().to_string();
    }
    if req.clear_api_key.unwrap_or(false) {
        s.api_key.clear();
    } else if let Some(k) = req.api_key {
        if !k.trim().is_empty() {
            s.api_key = k.trim().to_string();
        }
    }
    if let Some(dn) = req.wa_device_name {
        let trimmed = dn.trim();
        if trimmed.is_empty() || trimmed.len() > 64 {
            return Err(AppError::BadRequest(
                "WhatsApp device name must be between 1 and 64 characters".to_string(),
            ));
        }
        s.wa_device_name = trimmed.to_string();
    }
    if let Some(wt) = req.webhook_timeout_sec {
        if !(3..=60).contains(&wt) {
            return Err(AppError::BadRequest(
                "Webhook timeout must be between 3 and 60 seconds".to_string(),
            ));
        }
        s.webhook_timeout_sec = wt;
    }
    if let Some(cc) = req.default_country_code {
        let digits: String = cc.chars().filter(|c| c.is_ascii_digit()).collect();
        if digits.is_empty() {
            return Err(AppError::BadRequest("Invalid default country code".to_string()));
        }
        s.default_country_code = digits;
    }
    if let Some(paused) = req.queue_paused {
        s.queue_paused = paused;
    }
    if let Some(min_ms) = req.delay_min_ms {
        if min_ms < 500 {
            return Err(AppError::BadRequest("Minimum message delay is 500 ms".to_string()));
        }
        s.delay_min_ms = min_ms;
    }
    if let Some(max_ms) = req.delay_max_ms {
        s.delay_max_ms = max_ms;
    }
    if s.delay_max_ms < s.delay_min_ms {
        return Err(AppError::BadRequest(
            "Maximum delay must be >= minimum delay".to_string(),
        ));
    }
    if let Some(bs) = req.batch_size {
        if bs < 0 {
            return Err(AppError::BadRequest("Batch size cannot be negative".to_string()));
        }
        s.batch_size = bs;
    }
    if let Some(cd_min) = req.batch_cooldown_min_sec {
        if cd_min < 5 {
            return Err(AppError::BadRequest("Minimum cooldown is 5 seconds".to_string()));
        }
        s.batch_cooldown_min_sec = cd_min;
    }
    if let Some(cd_max) = req.batch_cooldown_max_sec {
        s.batch_cooldown_max_sec = cd_max;
    }
    if s.batch_cooldown_max_sec < s.batch_cooldown_min_sec {
        return Err(AppError::BadRequest(
            "Maximum cooldown must be >= minimum cooldown".to_string(),
        ));
    }
    if let Some(cap) = req.daily_limit_per_device {
        if cap < 0 {
            return Err(AppError::BadRequest("Daily quota cannot be negative".to_string()));
        }
        s.daily_limit_per_device = cap;
    }
    if let Some(ah) = req.active_hours_enabled {
        s.active_hours_enabled = ah;
    }
    if let Some(start) = req.active_hour_start {
        validate_hhmm(&start)?;
        s.active_hour_start = start;
    }
    if let Some(end) = req.active_hour_end {
        validate_hhmm(&end)?;
        s.active_hour_end = end;
    }
    if let Some(tz) = req.timezone {
        let trimmed = tz.trim();
        trimmed
            .parse::<chrono_tz::Tz>()
            .map_err(|_| AppError::BadRequest(format!("Invalid IANA timezone: {trimmed}")))?;
        s.timezone = trimmed.to_string();
    }
    if let Some(v) = req.high_priority_bypass_hours {
        s.high_priority_bypass_hours = v;
    }
    if let Some(v) = req.simulate_typing {
        s.simulate_typing = v;
    }
    if let Some(v) = req.check_number_before_send {
        s.check_number_before_send = v;
    }
    if let Some(r) = req.max_retries {
        if !(1..=10).contains(&r) {
            return Err(AppError::BadRequest("Max retries must be between 1 and 10".to_string()));
        }
        s.max_retries = r;
    }
    if let Some(th) = req.auto_pause_error_threshold {
        if !(0..=50).contains(&th) {
            return Err(AppError::BadRequest(
                "Auto-pause error threshold must be between 0 and 50".to_string(),
            ));
        }
        s.auto_pause_error_threshold = th;
    }
    if mark_setup_completed {
        s.setup_completed = true;
    }

    let now = Utc::now().to_rfc3339();
    s.updated_at = now.clone();

    sqlx::query(
        r#"
        UPDATE settings SET
            gowa_default_device_id = ?, api_key = ?, default_country_code = ?, queue_paused = ?,
            delay_min_ms = ?, delay_max_ms = ?, batch_size = ?,
            batch_cooldown_min_sec = ?, batch_cooldown_max_sec = ?,
            daily_limit_per_device = ?, active_hours_enabled = ?,
            active_hour_start = ?, active_hour_end = ?, timezone = ?,
            high_priority_bypass_hours = ?, simulate_typing = ?,
            check_number_before_send = ?, max_retries = ?,
            auto_pause_error_threshold = ?, setup_completed = ?,
            wa_device_name = ?, webhook_timeout_sec = ?, admin_password_hash = ?, updated_at = ?
        WHERE id = 1
        "#,
    )
    .bind(&s.gowa_default_device_id)
    .bind(&s.api_key)
    .bind(&s.default_country_code)
    .bind(s.queue_paused)
    .bind(s.delay_min_ms)
    .bind(s.delay_max_ms)
    .bind(s.batch_size)
    .bind(s.batch_cooldown_min_sec)
    .bind(s.batch_cooldown_max_sec)
    .bind(s.daily_limit_per_device)
    .bind(s.active_hours_enabled)
    .bind(&s.active_hour_start)
    .bind(&s.active_hour_end)
    .bind(&s.timezone)
    .bind(s.high_priority_bypass_hours)
    .bind(s.simulate_typing)
    .bind(s.check_number_before_send)
    .bind(s.max_retries)
    .bind(s.auto_pause_error_threshold)
    .bind(s.setup_completed)
    .bind(&s.wa_device_name)
    .bind(s.webhook_timeout_sec)
    .bind(&s.admin_password_hash)
    .bind(&now)
    .execute(&state.pool)
    .await?;

    Ok(())
}

fn validate_hhmm(value: &str) -> AppResult<()> {
    chrono::NaiveTime::parse_from_str(value.trim(), "%H:%M")
        .map(|_| ())
        .map_err(|_| AppError::BadRequest(format!("Time format must be HH:MM (e.g. 08:00): {value}")))
}

pub async fn list_devices(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Json<Vec<DevicePublic>>> {
    let devices = db::list_devices(&state.pool).await?;
    let filtered: Vec<DevicePublic> = match scoped_device_ids(&auth) {
        None => devices.into_iter().map(DevicePublic::from).collect(),
        Some(ids) => devices
            .into_iter()
            .filter(|d| ids.iter().any(|allowed| allowed == &d.id))
            .map(DevicePublic::from)
            .collect(),
    };
    Ok(Json(filtered))
}

pub async fn sync_devices(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Json<Vec<DevicePublic>>> {
    require_full_access(&auth)?;
    let devices = sync_devices_runtime(&state)
        .await
        .map_err(AppError::CourierError)?;
    state
        .log_activity(
            "info",
            "whatsapp",
            None,
            &format!("WhatsApp device status refreshed ({} devices)", devices.len()),
            None,
        )
        .await;
    state.notify_worker();
    Ok(Json(devices.into_iter().map(DevicePublic::from).collect()))
}

pub async fn create_device(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
    Json(req): Json<CreateDeviceRequest>,
) -> AppResult<(StatusCode, Json<DevicePublic>)> {
    require_full_access(&auth)?;
    let id = match req.id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(custom) => {
            if custom.len() > 64
                || !custom
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
            {
                return Err(AppError::BadRequest(
                    "Device ID can only contain letters, digits, '-' or '_' (max 64 characters)".to_string(),
                ));
            }
            custom.to_string()
        }
        None => format!("wa-{}", &Uuid::new_v4().simple().to_string()[..8]),
    };

    let existing: Option<i64> = sqlx::query_scalar("SELECT 1 FROM devices WHERE id = ?")
        .bind(&id)
        .fetch_optional(&state.pool)
        .await?;
    if existing.is_some() {
        return Err(AppError::Conflict(format!("Device '{id}' is already registered")));
    }

    let webhook_url = crate::webhook::validate_webhook_url(
        req.webhook_url.as_deref().unwrap_or(""),
    )
    .map_err(AppError::BadRequest)?;
    let webhook_enabled = req.webhook_enabled.unwrap_or(false);
    if webhook_enabled && webhook_url.is_empty() {
        return Err(AppError::BadRequest(
            "Webhook URL is required when enabling webhook".to_string(),
        ));
    }

    let device_api_key = req
        .device_api_key
        .as_deref()
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    ensure_unique_device_api_key(&state.pool, &id, &device_api_key).await?;

    let webhook_api_key = req
        .webhook_api_key
        .as_deref()
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    let webhook_secret = req
        .webhook_secret
        .as_deref()
        .map(str::trim)
        .unwrap_or("")
        .to_string();

    let settings = db::get_settings(&state.pool).await?;
    let now = Utc::now();
    let now_str = now.to_rfc3339();
    let today = current_date_in_tz(&settings.timezone, now);
    let label = req
        .label
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&id)
        .to_string();
    let auto_connect = req.auto_connect.unwrap_or(true);
    let initial_state = if auto_connect {
        "connecting"
    } else {
        "disconnected"
    };

    let device: Device = sqlx::query_as(
        r#"
        INSERT INTO devices (
            id, label, phone_number, jid, omit_device_header, enabled, gowa_state,
            sent_today, sent_today_date,
            device_api_key, webhook_enabled, webhook_url, webhook_api_key, webhook_secret,
            created_at, updated_at
        ) VALUES (?, ?, '', '', 0, 1, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?)
        RETURNING *
        "#,
    )
    .bind(&id)
    .bind(&label)
    .bind(initial_state)
    .bind(&today)
    .bind(&device_api_key)
    .bind(webhook_enabled)
    .bind(&webhook_url)
    .bind(&webhook_api_key)
    .bind(&webhook_secret)
    .bind(&now_str)
    .bind(&now_str)
    .fetch_one(&state.pool)
    .await?;

    state
        .log_activity(
            "info",
            "whatsapp",
            Some(&device.id),
            &format!("New device added: {} ({})", device.label, device.id),
            None,
        )
        .await;
    state.emit(LiveEvent::DevicesChanged);

    if auto_connect {
        let pair_phone = req
            .phone_number
            .map(|p| p.trim().to_string())
            .filter(|p| !p.is_empty());
        state
            .wa
            .start_session(&device.id, pair_phone)
            .await
            .map_err(AppError::CourierError)?;
    }

    Ok((StatusCode::CREATED, Json(DevicePublic::from(device))))
}

async fn ensure_unique_device_api_key(
    pool: &sqlx::SqlitePool,
    device_id: &str,
    candidate: &str,
) -> AppResult<()> {
    if candidate.is_empty() {
        return Ok(());
    }
    let settings = db::get_settings(pool).await?;
    if !settings.api_key.is_empty() && auth::constant_time_eq(candidate, &settings.api_key) {
        return Err(AppError::Conflict(
            "Device API Key cannot be the same as the Master API Key".to_string(),
        ));
    }
    let candidate_hash = auth::sha256_hex(candidate);
    let dup_key: Option<String> =
        sqlx::query_scalar("SELECT name FROM api_keys WHERE key_hash = ?")
            .bind(&candidate_hash)
            .fetch_optional(pool)
            .await?;
    if let Some(name) = dup_key {
        return Err(AppError::Conflict(format!(
            "API Key conflicts with existing key '{name}'"
        )));
    }
    let dup: Option<String> = sqlx::query_scalar(
        "SELECT id FROM devices WHERE device_api_key = ? AND id != ?",
    )
    .bind(candidate)
    .bind(device_id)
    .fetch_optional(pool)
    .await?;
    if let Some(other) = dup {
        return Err(AppError::Conflict(format!(
            "Device API Key is already used by device '{other}'"
        )));
    }
    Ok(())
}

async fn ensure_device_exists(pool: &sqlx::SqlitePool, id: &str) -> AppResult<Device> {
    sqlx::query_as::<_, Device>("SELECT * FROM devices WHERE id = ?")
        .bind(id)
        .fetch_optional(pool)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Device '{id}' not found")))
}

pub async fn connect_device(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
    Path(id): Path<String>,
) -> AppResult<Json<PairingSnapshot>> {
    require_full_access(&auth)?;
    let _dev = ensure_device_exists(&state.pool, &id).await?;
    state
        .wa
        .start_session(&id, None)
        .await
        .map_err(AppError::CourierError)?;

    let snap = state
        .wa
        .get_pairing_state(&id)
        .await
        .unwrap_or_else(|| PairingSnapshot {
            device_id: id,
            status: "connecting".to_string(),
            qr_code: None,
            qr_svg: None,
            pair_code: None,
            expires_at: None,
            error: None,
            updated_at: Utc::now().to_rfc3339(),
        });
    Ok(Json(snap))
}

pub async fn disconnect_device(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    require_full_access(&auth)?;
    let _dev = ensure_device_exists(&state.pool, &id).await?;
    state
        .wa
        .disconnect_session(&id)
        .await
        .map_err(AppError::CourierError)?;
    state.notify_worker();
    Ok(Json(json!({ "disconnected": true, "id": id })))
}

pub async fn logout_device(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    require_full_access(&auth)?;
    let _dev = ensure_device_exists(&state.pool, &id).await?;
    state
        .wa
        .logout_session(&id)
        .await
        .map_err(AppError::CourierError)?;
    state.notify_worker();
    Ok(Json(json!({ "logged_out": true, "id": id })))
}

pub async fn delete_device(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    require_full_access(&auth)?;
    let dev = ensure_device_exists(&state.pool, &id).await?;
    state
        .wa
        .delete_session(&id)
        .await
        .map_err(AppError::CourierError)?;

    sqlx::query("DELETE FROM devices WHERE id = ?")
        .bind(&id)
        .execute(&state.pool)
        .await?;

    // Prune deleted device ID from any scoped multi-device API keys.
    let scoped_keys =
        sqlx::query_as::<_, ApiKeyRecord>("SELECT * FROM api_keys WHERE role = 'scoped'")
            .fetch_all(&state.pool)
            .await?;
    for key in scoped_keys {
        let mut ids =
            serde_json::from_str::<Vec<String>>(&key.allowed_device_ids_json).unwrap_or_default();
        let before = ids.len();
        ids.retain(|d| d != &id);
        if ids.len() != before
            && let Ok(updated_json) = serde_json::to_string(&ids)
        {
            let _ = sqlx::query("UPDATE api_keys SET allowed_device_ids_json = ? WHERE id = ?")
                .bind(&updated_json)
                .bind(&key.id)
                .execute(&state.pool)
                .await;
        }
    }

    state
        .log_activity(
            "info",
            "whatsapp",
            Some(&id),
            &format!("Device deleted: {} ({})", dev.label, dev.id),
            None,
        )
        .await;
    state.emit(LiveEvent::DevicesChanged);
    state.notify_worker();
    Ok(Json(json!({ "deleted": true, "id": id })))
}

pub async fn pair_code_device(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
    Path(id): Path<String>,
    Json(req): Json<PairCodeRequest>,
) -> AppResult<Json<Value>> {
    require_full_access(&auth)?;
    let _dev = ensure_device_exists(&state.pool, &id).await?;
    let phone = req.phone_number.trim();
    if phone.is_empty() {
        return Err(AppError::BadRequest(
            "Phone number is required for pairing code".to_string(),
        ));
    }

    let code = state
        .wa
        .request_pair_code(&id, phone, req.custom_code)
        .await
        .map_err(AppError::CourierError)?;
    let pairing = state.wa.get_pairing_state(&id).await;
    Ok(Json(json!({
        "device_id": id,
        "pairing_code": code,
        "pairing": pairing,
    })))
}

pub async fn get_device_pairing(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
    Path(id): Path<String>,
) -> AppResult<Json<PairingSnapshot>> {
    if let Some(ids) = scoped_device_ids(&auth)
        && !ids.iter().any(|allowed| allowed == &id)
    {
        return Err(AppError::Forbidden(
            "Access to another device's pairing is denied".to_string(),
        ));
    }
    let dev = ensure_device_exists(&state.pool, &id).await?;
    let snap = state
        .wa
        .get_pairing_state(&id)
        .await
        .unwrap_or_else(|| PairingSnapshot {
            device_id: dev.id,
            status: if dev.gowa_state == "logged_in" {
                "connected".to_string()
            } else if dev.gowa_state == "disconnected" {
                "idle".to_string()
            } else {
                dev.gowa_state
            },
            qr_code: None,
            qr_svg: None,
            pair_code: None,
            expires_at: None,
            error: dev.last_error,
            updated_at: dev.updated_at,
        });
    Ok(Json(snap))
}

pub async fn update_device(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
    Path(id): Path<String>,
    Json(req): Json<UpdateDeviceRequest>,
) -> AppResult<Json<DevicePublic>> {
    require_full_access(&auth)?;
    let existing: Device = sqlx::query_as("SELECT * FROM devices WHERE id = ?")
        .bind(&id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Device '{id}' not found")))?;

    let now = Utc::now().to_rfc3339();
    let label = req.label.unwrap_or(existing.label);
    let enabled = req.enabled.unwrap_or(existing.enabled);
    let daily_limit_override = match req.daily_limit_override {
        Some(v) => v,
        None => existing.daily_limit_override,
    };
    let (cooldown_until, cooldown_reason) = if req.clear_cooldown.unwrap_or(false) {
        (None, String::new())
    } else {
        (existing.cooldown_until, existing.cooldown_reason)
    };
    let timelock_until = if req.clear_timelock.unwrap_or(false) {
        None
    } else {
        existing.timelock_until
    };
    let (consecutive_errors, last_error) = if req.reset_errors.unwrap_or(false) {
        (0, None)
    } else {
        (existing.consecutive_errors, existing.last_error)
    };

    let device_api_key = if req.clear_device_api_key.unwrap_or(false) {
        String::new()
    } else if let Some(ref k) = req.device_api_key {
        let trimmed = k.trim().to_string();
        if !trimmed.is_empty() {
            ensure_unique_device_api_key(&state.pool, &id, &trimmed).await?;
            trimmed
        } else {
            existing.device_api_key
        }
    } else {
        existing.device_api_key
    };

    let webhook_url = if let Some(ref u) = req.webhook_url {
        crate::webhook::validate_webhook_url(u).map_err(AppError::BadRequest)?
    } else {
        existing.webhook_url
    };
    let webhook_enabled = req.webhook_enabled.unwrap_or(existing.webhook_enabled);
    if webhook_enabled && webhook_url.is_empty() {
        return Err(AppError::BadRequest(
            "Webhook URL is required when enabling webhook".to_string(),
        ));
    }

    let webhook_api_key = if req.clear_webhook_api_key.unwrap_or(false) {
        String::new()
    } else if let Some(ref k) = req.webhook_api_key {
        let trimmed = k.trim().to_string();
        if !trimmed.is_empty() {
            trimmed
        } else {
            existing.webhook_api_key
        }
    } else {
        existing.webhook_api_key
    };

    let webhook_secret = if req.clear_webhook_secret.unwrap_or(false) {
        String::new()
    } else if let Some(ref s) = req.webhook_secret {
        let trimmed = s.trim().to_string();
        if !trimmed.is_empty() {
            trimmed
        } else {
            existing.webhook_secret
        }
    } else {
        existing.webhook_secret
    };

    let webhook_include_from_me = req
        .webhook_include_from_me
        .unwrap_or(existing.webhook_include_from_me);
    let webhook_include_groups = req
        .webhook_include_groups
        .unwrap_or(existing.webhook_include_groups);

    let updated = sqlx::query_as::<_, Device>(
        r#"
        UPDATE devices
        SET label = ?,
            enabled = ?,
            daily_limit_override = ?,
            cooldown_until = ?,
            cooldown_reason = ?,
            timelock_until = ?,
            consecutive_errors = ?,
            last_error = ?,
            device_api_key = ?,
            webhook_enabled = ?,
            webhook_url = ?,
            webhook_api_key = ?,
            webhook_secret = ?,
            webhook_include_from_me = ?,
            webhook_include_groups = ?,
            updated_at = ?
        WHERE id = ?
        RETURNING *
        "#,
    )
    .bind(label)
    .bind(enabled)
    .bind(daily_limit_override)
    .bind(cooldown_until)
    .bind(cooldown_reason)
    .bind(timelock_until)
    .bind(consecutive_errors)
    .bind(last_error)
    .bind(device_api_key)
    .bind(webhook_enabled)
    .bind(webhook_url)
    .bind(webhook_api_key)
    .bind(webhook_secret)
    .bind(webhook_include_from_me)
    .bind(webhook_include_groups)
    .bind(&now)
    .bind(&id)
    .fetch_one(&state.pool)
    .await?;

    state.emit(LiveEvent::DevicesChanged);
    state.notify_worker();
    Ok(Json(DevicePublic::from(updated)))
}

pub async fn test_device_webhook(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    require_full_access(&auth)?;
    let dev = ensure_device_exists(&state.pool, &id).await?;
    if dev.webhook_url.trim().is_empty() {
        return Err(AppError::BadRequest(
            "Webhook URL is not configured for this device".to_string(),
        ));
    }

    let settings = db::get_settings(&state.pool).await?;
    let payload_json = crate::webhook::build_test_webhook_payload(&dev);
    let now_str = Utc::now().to_rfc3339();

    let res = crate::webhook::send_webhook_once(
        crate::webhook::http_client(),
        settings.webhook_timeout_sec,
        &dev.id,
        &dev.webhook_url,
        &dev.webhook_api_key,
        &dev.webhook_secret,
        "webhook.test",
        &payload_json,
    )
    .await;

    match res {
        Ok(code) => {
            let status_txt = format!("Test OK ({code})");
            let _ = sqlx::query(
                "UPDATE devices SET webhook_last_status = ?, webhook_last_at = ?, updated_at = ? WHERE id = ?",
            )
            .bind(&status_txt)
            .bind(&now_str)
            .bind(&now_str)
            .bind(&dev.id)
            .execute(&state.pool)
            .await;

            state.emit(LiveEvent::DevicesChanged);
            Ok(Json(json!({
                "ok": true,
                "http_status": code,
                "detail": format!("Test webhook accepted by endpoint (HTTP {code})"),
            })))
        }
        Err((code_opt, err_msg)) => {
            let status_txt = format!("Test Failed: {err_msg}");
            let _ = sqlx::query(
                "UPDATE devices SET webhook_last_status = ?, webhook_last_at = ?, updated_at = ? WHERE id = ?",
            )
            .bind(&status_txt)
            .bind(&now_str)
            .bind(&now_str)
            .bind(&dev.id)
            .execute(&state.pool)
            .await;

            state.emit(LiveEvent::DevicesChanged);
            Ok(Json(json!({
                "ok": false,
                "http_status": code_opt,
                "detail": err_msg,
            })))
        }
    }
}

pub async fn enqueue_message(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
    Json(req): Json<EnqueueMessageRequest>,
) -> AppResult<(StatusCode, Json<Value>)> {
    let settings = db::get_settings(&state.pool).await?;

    if let Some(ref key) = req.idempotency_key {
        let trimmed_key = key.trim();
        if !trimmed_key.is_empty() {
            if let Some(existing) = sqlx::query_as::<_, Message>(
                "SELECT * FROM messages WHERE idempotency_key = ?",
            )
            .bind(trimmed_key)
            .fetch_optional(&state.pool)
            .await?
            {
                ensure_message_scope(&auth, &existing)?;
                return Ok((
                    StatusCode::OK,
                    Json(serde_json::to_value(existing).unwrap_or(Value::Null)),
                ));
            }
            if db::has_idempotency_key(&state.pool, trimmed_key).await? {
                return Ok((
                    StatusCode::OK,
                    Json(json!({
                        "duplicate": true,
                        "status": "already_processed",
                        "idempotency_key": trimmed_key,
                    })),
                ));
            }
        }
    }

    let normalized = normalize_recipient(&req.phone, &settings.default_country_code)
        .map_err(AppError::BadRequest)?;
    validate_message_payload(&req.message_type, &req.message, &req.media_url)?;
    let scheduled_at = validate_optional_rfc3339(req.scheduled_at.as_deref())?;

    let now = Utc::now().to_rfc3339();
    let msg_uuid = Uuid::new_v4().to_string();
    let vars_json = serde_json::to_string(&req.variables)
        .map_err(|e| AppError::BadRequest(format!("Invalid variables: {e}")))?;
    let idemp = req
        .idempotency_key
        .map(|k| k.trim().to_string())
        .filter(|k| !k.is_empty());

    let (requested_device_id, auto_failover) = enforce_scoped_sender(
        &state.pool,
        &auth,
        req.device_id,
        req.auto_failover,
        &settings.default_country_code,
    )
    .await?;

    let inserted = sqlx::query_as::<_, Message>(
        r#"
        INSERT INTO messages (
            uuid, idempotency_key, recipient, raw_recipient, message_type, template_text,
            variables_json, media_url, priority, bypass_active_hours, requested_device_id,
            auto_failover, status, max_attempts, scheduled_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?)
        RETURNING *
        "#,
    )
    .bind(&msg_uuid)
    .bind(idemp)
    .bind(&normalized)
    .bind(req.phone.trim())
    .bind(req.message_type.trim())
    .bind(&req.message)
    .bind(&vars_json)
    .bind(req.media_url.trim())
    .bind(req.priority)
    .bind(req.bypass_active_hours)
    .bind(requested_device_id)
    .bind(auto_failover)
    .bind(settings.max_retries)
    .bind(scheduled_at)
    .bind(&now)
    .bind(&now)
    .fetch_one(&state.pool)
    .await?;

    state.emit(LiveEvent::QueueChanged);
    state.notify_worker();

    Ok((
        StatusCode::CREATED,
        Json(serde_json::to_value(inserted).unwrap_or(Value::Null)),
    ))
}

pub async fn bulk_enqueue(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
    Json(req): Json<BulkEnqueueRequest>,
) -> AppResult<(StatusCode, Json<BulkEnqueueResponse>)> {
    let campaign_req = CreateCampaignRequest {
        name: req
            .campaign_name
            .unwrap_or_else(|| format!("Blast {}", Utc::now().format("%d %b %H:%M"))),
        template_text: req.template_text,
        media_type: req.message_type,
        media_url: req.media_url,
        priority: req.priority,
        requested_device_id: req.device_id,
        auto_failover: req.auto_failover,
        scheduled_at: req.scheduled_at,
        recipients: req.recipients,
    };

    create_campaign_internal(state, auth, campaign_req).await
}

pub async fn create_campaign(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
    Json(req): Json<CreateCampaignRequest>,
) -> AppResult<(StatusCode, Json<BulkEnqueueResponse>)> {
    create_campaign_internal(state, auth, req).await
}

async fn create_campaign_internal(
    state: AppState,
    auth: AuthContext,
    req: CreateCampaignRequest,
) -> AppResult<(StatusCode, Json<BulkEnqueueResponse>)> {
    if req.name.trim().is_empty() {
        return Err(AppError::BadRequest("Campaign name cannot be empty".to_string()));
    }
    if req.recipients.is_empty() {
        return Err(AppError::BadRequest("Recipients list cannot be empty".to_string()));
    }
    if req.recipients.len() > 10_000 {
        return Err(AppError::BadRequest(
            "Maximum 10,000 recipients per campaign request".to_string(),
        ));
    }

    validate_message_payload(&req.media_type, &req.template_text, &req.media_url)?;
    let scheduled_at = validate_optional_rfc3339(req.scheduled_at.as_deref())?;
    let settings = db::get_settings(&state.pool).await?;

    let mut valid_items = Vec::with_capacity(req.recipients.len());
    let mut rejected = Vec::new();

    for rec in req.recipients {
        match normalize_recipient(&rec.phone, &settings.default_country_code) {
            Ok(norm) => valid_items.push((norm, rec.phone, rec.variables)),
            Err(reason) => rejected.push(RejectedRecipient {
                phone: rec.phone,
                reason,
            }),
        }
    }

    if valid_items.is_empty() {
        return Err(AppError::BadRequest(
            "No valid recipient phone numbers to enqueue".to_string(),
        ));
    }

    let now = Utc::now().to_rfc3339();
    let campaign_id = Uuid::new_v4().to_string();
    let total = valid_items.len() as i64;
    let (req_device, auto_failover) = enforce_scoped_sender(
        &state.pool,
        &auth,
        req.requested_device_id,
        req.auto_failover,
        &settings.default_country_code,
    )
    .await?;

    let mut tx = state.pool.begin().await?;

    let campaign = sqlx::query_as::<_, Campaign>(
        r#"
        INSERT INTO campaigns (
            id, name, template_text, media_type, media_url, priority,
            requested_device_id, auto_failover, status, total_count, scheduled_at, created_at, updated_at
        ) VALUES (?, ?, '', ?, '', ?, ?, ?, 'running', ?, ?, ?, ?)
        RETURNING *
        "#,
    )
    .bind(&campaign_id)
    .bind(req.name.trim())
    .bind(req.media_type.trim())
    .bind(req.priority)
    .bind(&req_device)
    .bind(auto_failover)
    .bind(total)
    .bind(&scheduled_at)
    .bind(&now)
    .bind(&now)
    .fetch_one(&mut *tx)
    .await?;

    for (norm_phone, raw_phone, vars) in &valid_items {
        let vars_json = serde_json::to_string(vars).unwrap_or_else(|_| "{}".to_string());
        let msg_uuid = Uuid::new_v4().to_string();
        sqlx::query(
            r#"
            INSERT INTO messages (
                uuid, campaign_id, recipient, raw_recipient, message_type, template_text,
                variables_json, media_url, priority, requested_device_id, auto_failover,
                status, max_attempts, scheduled_at, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?)
            "#,
        )
        .bind(&msg_uuid)
        .bind(&campaign_id)
        .bind(norm_phone)
        .bind(raw_phone.trim())
        .bind(req.media_type.trim())
        .bind(&req.template_text)
        .bind(&vars_json)
        .bind(req.media_url.trim())
        .bind(req.priority)
        .bind(&req_device)
        .bind(auto_failover)
        .bind(settings.max_retries)
        .bind(&scheduled_at)
        .bind(&now)
        .bind(&now)
        .execute(&mut *tx)
        .await?;
    }

    tx.commit().await?;

    state
        .log_activity(
            "info",
            "campaign",
            None,
            &format!(
                "Campaign '{}' created with {} messages ({} rejected)",
                campaign.name,
                valid_items.len(),
                rejected.len()
            ),
            None,
        )
        .await;
    state.emit(LiveEvent::QueueChanged);
    state.notify_worker();

    Ok((
        StatusCode::CREATED,
        Json(BulkEnqueueResponse {
            campaign,
            enqueued: valid_items.len(),
            rejected,
        }),
    ))
}

fn validate_message_payload(message_type: &str, text: &str, media_url: &str) -> AppResult<()> {
    match message_type.trim() {
        "text" => {
            if text.trim().is_empty() {
                return Err(AppError::BadRequest("Text message content cannot be empty".to_string()));
            }
        }
        "image" | "file" => {
            let trimmed = media_url.trim();
            if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
                return Err(AppError::BadRequest(
                    "media_url must be a valid http:// or https:// URL".to_string(),
                ));
            }
        }
        other => {
            return Err(AppError::BadRequest(format!(
                "Unsupported message_type '{other}' (use text, image, or file)"
            )));
        }
    }
    Ok(())
}

fn validate_optional_rfc3339(value: Option<&str>) -> AppResult<Option<String>> {
    match value.map(str::trim).filter(|s| !s.is_empty()) {
        None => Ok(None),
        Some(raw) => {
            let dt = DateTime::parse_from_rfc3339(raw)
                .map_err(|_| AppError::BadRequest(format!("Invalid RFC3339 timestamp: {raw}")))?;
            Ok(Some(dt.with_timezone(&Utc).to_rfc3339()))
        }
    }
}

fn validate_required_rfc3339(value: &str) -> AppResult<String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err(AppError::BadRequest(
            "scheduled_at is required (RFC3339 timestamp)".to_string(),
        ));
    }
    let dt = DateTime::parse_from_rfc3339(trimmed)
        .map_err(|_| AppError::BadRequest(format!("Invalid RFC3339 timestamp: {trimmed}")))?;
    Ok(dt.with_timezone(&Utc).to_rfc3339())
}

fn ensure_scheduled_message_scope(
    auth: &AuthContext,
    msg: &ScheduledMessageRecord,
) -> AppResult<()> {
    match &auth.role {
        AuthRole::WebAdmin | AuthRole::MasterApi => Ok(()),
        AuthRole::ScopedApi(allowed_ids) => {
            let owned = msg
                .requested_device_id
                .as_deref()
                .map(|id| allowed_ids.iter().any(|a| a == id))
                .unwrap_or(false);
            if owned {
                Ok(())
            } else {
                Err(AppError::Forbidden(
                    "This scheduled message does not belong to any device permitted by this API Key"
                        .to_string(),
                ))
            }
        }
    }
}

pub async fn list_scheduled_messages(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
    Query(q): Query<ScheduledMessageFilterQuery>,
) -> AppResult<Json<PaginatedList<ScheduledMessage>>> {
    let scoped_devs = scoped_device_ids(&auth);
    let limit = q.limit.unwrap_or(50).clamp(1, 200);
    let offset = q.offset.unwrap_or(0).max(0);
    let device_id = clean_filter_opt(q.device_id);
    let priority = q.priority;
    let search = like_pattern(q.search);
    let sort_col = match q.sort_by.as_deref() {
        Some("recipient") => "recipient",
        Some("priority") => "priority",
        Some("created_at") => "created_at",
        _ => "scheduled_at",
    };
    let sort_dir = match q.sort_dir.as_deref() {
        Some("desc") | Some("DESC") => "DESC",
        _ => "ASC",
    };

    let build_where = |qb: &mut QueryBuilder<'_, sqlx::Sqlite>| {
        qb.push(" WHERE 1 = 1 ");
        if let Some(ids) = scoped_devs {
            qb.push(" AND ");
            push_in_list(qb, "requested_device_id", ids);
        }
        if let Some(ref did) = device_id {
            qb.push(" AND requested_device_id = ").push_bind(did.clone());
        }
        if let Some(prio) = priority {
            qb.push(" AND priority = ").push_bind(prio);
        }
        if let Some(ref s) = search {
            qb.push(" AND (recipient LIKE ")
                .push_bind(s.clone())
                .push(" OR message_text LIKE ")
                .push_bind(s.clone())
                .push(" OR COALESCE(requested_device_id, '') LIKE ")
                .push_bind(s.clone())
                .push(")");
        }
    };

    let mut total_qb =
        QueryBuilder::<sqlx::Sqlite>::new("SELECT COUNT(*) FROM scheduled_messages");
    build_where(&mut total_qb);
    let total: i64 = total_qb.build_query_scalar().fetch_one(&state.pool).await?;

    let mut list_qb =
        QueryBuilder::<sqlx::Sqlite>::new("SELECT * FROM scheduled_messages");
    build_where(&mut list_qb);
    list_qb
        .push(" ORDER BY ")
        .push(sort_col)
        .push(" ")
        .push(sort_dir)
        .push(", id ASC LIMIT ")
        .push_bind(limit)
        .push(" OFFSET ")
        .push_bind(offset);
    let rows: Vec<ScheduledMessageRecord> = list_qb.build_query_as().fetch_all(&state.pool).await?;
    let items: Vec<ScheduledMessage> = rows.into_iter().map(Into::into).collect();

    Ok(Json(PaginatedList {
        items,
        total,
        limit,
        offset,
    }))
}

pub async fn get_scheduled_message(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
    Path(id): Path<i64>,
) -> AppResult<Json<ScheduledMessage>> {
    let row = sqlx::query_as::<_, ScheduledMessageRecord>(
        "SELECT * FROM scheduled_messages WHERE id = ?",
    )
    .bind(id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("Scheduled message #{id} not found")))?;
    ensure_scheduled_message_scope(&auth, &row)?;
    Ok(Json(row.into()))
}

pub async fn create_scheduled_message(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
    Json(req): Json<CreateScheduledMessageRequest>,
) -> AppResult<(StatusCode, Json<ScheduledMessage>)> {
    let settings = db::get_settings(&state.pool).await?;
    let normalized = normalize_recipient(&req.phone, &settings.default_country_code)
        .map_err(AppError::BadRequest)?;
    validate_message_payload(&req.message_type, &req.message, &req.media_url)?;
    let scheduled_at = validate_required_rfc3339(&req.scheduled_at)?;

    let (requested_device_id, auto_failover) = enforce_scoped_sender(
        &state.pool,
        &auth,
        req.device_id,
        req.auto_failover,
        &settings.default_country_code,
    )
    .await?;

    let vars_json = serde_json::to_string(&req.variables)
        .map_err(|e| AppError::BadRequest(format!("Invalid variables: {e}")))?;
    let now = Utc::now().to_rfc3339();
    let msg_uuid = Uuid::new_v4().to_string();

    let inserted = sqlx::query_as::<_, ScheduledMessageRecord>(
        r#"
        INSERT INTO scheduled_messages (
            uuid, recipient, raw_recipient, message_type, message_text, variables_json,
            media_url, priority, bypass_active_hours, requested_device_id, auto_failover,
            scheduled_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        RETURNING *
        "#,
    )
    .bind(&msg_uuid)
    .bind(&normalized)
    .bind(req.phone.trim())
    .bind(req.message_type.trim())
    .bind(&req.message)
    .bind(&vars_json)
    .bind(req.media_url.trim())
    .bind(req.priority)
    .bind(req.bypass_active_hours)
    .bind(requested_device_id)
    .bind(auto_failover)
    .bind(&scheduled_at)
    .bind(&now)
    .bind(&now)
    .fetch_one(&state.pool)
    .await?;

    state.emit(LiveEvent::ScheduledChanged);
    state.notify_worker();

    Ok((StatusCode::CREATED, Json(inserted.into())))
}

pub async fn update_scheduled_message(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
    Path(id): Path<i64>,
    Json(req): Json<UpdateScheduledMessageRequest>,
) -> AppResult<Json<ScheduledMessage>> {
    let existing = sqlx::query_as::<_, ScheduledMessageRecord>(
        "SELECT * FROM scheduled_messages WHERE id = ?",
    )
    .bind(id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| {
        AppError::NotFound(format!(
            "Scheduled message #{id} not found (it may already have been sent or deleted)"
        ))
    })?;
    ensure_scheduled_message_scope(&auth, &existing)?;

    let settings = db::get_settings(&state.pool).await?;

    let (recipient, raw_recipient) = match req.phone {
        Some(ref p) => {
            let norm = normalize_recipient(p, &settings.default_country_code)
                .map_err(AppError::BadRequest)?;
            (norm, p.trim().to_string())
        }
        None => (existing.recipient.clone(), existing.raw_recipient.clone()),
    };

    let message_type = req
        .message_type
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|| existing.message_type.clone());
    let message_text = req.message.unwrap_or_else(|| existing.message_text.clone());
    let media_url = req
        .media_url
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|| existing.media_url.clone());

    validate_message_payload(&message_type, &message_text, &media_url)?;

    let variables_json = match req.variables {
        Some(v) => serde_json::to_string(&v)
            .map_err(|e| AppError::BadRequest(format!("Invalid variables: {e}")))?,
        None => existing.variables_json.clone(),
    };

    let priority = req.priority.unwrap_or(existing.priority);
    let bypass_active_hours = req
        .bypass_active_hours
        .unwrap_or(existing.bypass_active_hours);
    let scheduled_at = match req.scheduled_at {
        Some(ref ts) => validate_required_rfc3339(ts)?,
        None => existing.scheduled_at.clone(),
    };

    let (requested_device_id, auto_failover) =
        if req.clear_device_id.unwrap_or(false) || req.device_id.is_some() || req.auto_failover.is_some() {
            let target_dev = if req.clear_device_id.unwrap_or(false) {
                None
            } else {
                req.device_id.or_else(|| existing.requested_device_id.clone())
            };
            let target_failover = req.auto_failover.unwrap_or(existing.auto_failover);
            enforce_scoped_sender(
                &state.pool,
                &auth,
                target_dev,
                target_failover,
                &settings.default_country_code,
            )
            .await?
        } else {
            (existing.requested_device_id.clone(), existing.auto_failover)
        };

    let now = Utc::now().to_rfc3339();
    let updated = sqlx::query_as::<_, ScheduledMessageRecord>(
        r#"
        UPDATE scheduled_messages
        SET recipient = ?,
            raw_recipient = ?,
            message_type = ?,
            message_text = ?,
            variables_json = ?,
            media_url = ?,
            priority = ?,
            bypass_active_hours = ?,
            requested_device_id = ?,
            auto_failover = ?,
            scheduled_at = ?,
            updated_at = ?
        WHERE id = ?
        RETURNING *
        "#,
    )
    .bind(&recipient)
    .bind(&raw_recipient)
    .bind(&message_type)
    .bind(&message_text)
    .bind(&variables_json)
    .bind(&media_url)
    .bind(priority)
    .bind(bypass_active_hours)
    .bind(&requested_device_id)
    .bind(auto_failover)
    .bind(&scheduled_at)
    .bind(&now)
    .bind(id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| {
        AppError::NotFound(format!(
            "Scheduled message #{id} was already sent or deleted before update could apply"
        ))
    })?;

    state.emit(LiveEvent::ScheduledChanged);
    state.notify_worker();

    Ok(Json(updated.into()))
}

pub async fn delete_scheduled_message(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
    Path(id): Path<i64>,
) -> AppResult<StatusCode> {
    let existing = sqlx::query_as::<_, ScheduledMessageRecord>(
        "SELECT * FROM scheduled_messages WHERE id = ?",
    )
    .bind(id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| {
        AppError::NotFound(format!(
            "Scheduled message #{id} not found (it may already have been sent or deleted)"
        ))
    })?;
    ensure_scheduled_message_scope(&auth, &existing)?;

    let res = sqlx::query("DELETE FROM scheduled_messages WHERE id = ?")
        .bind(id)
        .execute(&state.pool)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound(format!(
            "Scheduled message #{id} not found (it may already have been sent or deleted)"
        )));
    }

    state.emit(LiveEvent::ScheduledChanged);
    Ok(StatusCode::NO_CONTENT)
}

pub async fn list_messages(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
    Query(q): Query<MessageFilterQuery>,
) -> AppResult<Json<PaginatedMessages>> {
    let scoped_devs = scoped_device_ids(&auth);
    let limit = q.limit.unwrap_or(50).clamp(1, 200);
    let offset = q.offset.unwrap_or(0).max(0);
    let status = clean_filter_opt(q.status);
    let campaign_id = clean_filter_opt(q.campaign_id);
    let device_id = clean_filter_opt(q.device_id);
    let priority = q.priority;
    let search = like_pattern(q.search);
    let sort_col = match q.sort_by.as_deref() {
        Some("recipient") => "recipient",
        Some("status") => "status",
        Some("priority") => "priority",
        Some("scheduled_at") => "COALESCE(scheduled_at, created_at)",
        Some("created_at") => "created_at",
        _ => "id",
    };
    let sort_dir = sort_dir_sql(q.sort_dir.as_deref());

    let build_where = |qb: &mut QueryBuilder<'_, sqlx::Sqlite>| {
        qb.push(" WHERE 1 = 1 ");
        if let Some(ids) = scoped_devs {
            qb.push(" AND ");
            push_message_scope_clause(qb, ids);
        }
        if let Some(ref st) = status {
            qb.push(" AND status = ").push_bind(st.clone());
        }
        if let Some(ref cid) = campaign_id {
            qb.push(" AND campaign_id = ").push_bind(cid.clone());
        }
        if let Some(ref did) = device_id {
            qb.push(" AND (requested_device_id = ")
                .push_bind(did.clone())
                .push(" OR device_id_used = ")
                .push_bind(did.clone())
                .push(")");
        }
        if let Some(prio) = priority {
            qb.push(" AND priority = ").push_bind(prio);
        }
        if let Some(ref s) = search {
            qb.push(" AND (recipient LIKE ")
                .push_bind(s.clone())
                .push(" OR COALESCE(last_error, '') LIKE ")
                .push_bind(s.clone())
                .push(" OR COALESCE(device_id_used, requested_device_id, '') LIKE ")
                .push_bind(s.clone())
                .push(")");
        }
    };

    let mut total_qb = QueryBuilder::<sqlx::Sqlite>::new("SELECT COUNT(*) FROM messages");
    build_where(&mut total_qb);
    let total: i64 = total_qb.build_query_scalar().fetch_one(&state.pool).await?;

    let mut list_qb = QueryBuilder::<sqlx::Sqlite>::new("SELECT * FROM messages");
    build_where(&mut list_qb);
    list_qb
        .push(" ORDER BY ")
        .push(sort_col)
        .push(" ")
        .push(sort_dir)
        .push(", id DESC LIMIT ")
        .push_bind(limit)
        .push(" OFFSET ")
        .push_bind(offset);
    let items: Vec<Message> = list_qb.build_query_as().fetch_all(&state.pool).await?;

    Ok(Json(PaginatedMessages {
        items,
        total,
        limit,
        offset,
    }))
}

pub async fn retry_message(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
    Path(id): Path<i64>,
) -> AppResult<Json<Message>> {
    let msg = db::get_message_by_id(&state.pool, id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Message #{id} not found")))?;
    ensure_message_scope(&auth, &msg)?;

    if msg.status == "processing" || msg.status == "sent" {
        return Err(AppError::Conflict(format!(
            "Message with status '{}' cannot be retried",
            msg.status
        )));
    }

    let now = Utc::now().to_rfc3339();
    let updated = sqlx::query_as::<_, Message>(
        r#"
        UPDATE messages
        SET status = 'queued',
            attempts = 0,
            next_retry_at = NULL,
            last_error = NULL,
            updated_at = ?
        WHERE id = ?
        RETURNING *
        "#,
    )
    .bind(&now)
    .bind(id)
    .fetch_one(&state.pool)
    .await?;

    state.emit(LiveEvent::MessageUpdated {
        message_id: id,
        status: "queued".to_string(),
    });
    state.emit(LiveEvent::QueueChanged);
    state.notify_worker();
    Ok(Json(updated))
}

pub async fn cancel_message(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
    Path(id): Path<i64>,
) -> AppResult<Json<Value>> {
    let msg = db::get_message_by_id(&state.pool, id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Message #{id} not found")))?;
    ensure_message_scope(&auth, &msg)?;

    if msg.status != "queued" {
        return Err(AppError::Conflict(format!(
            "Only 'queued' messages can be cancelled (current: '{}')",
            msg.status
        )));
    }

    sqlx::query("DELETE FROM messages WHERE id = ?")
        .bind(id)
        .execute(&state.pool)
        .await?;

    if let Some(ref cid) = msg.campaign_id {
        let _ = db::record_campaign_finish(&state.pool, cid, db::CampaignOutcome::Cancelled, 1).await;
    }

    state.emit(LiveEvent::MessageUpdated {
        message_id: id,
        status: "cancelled".to_string(),
    });
    state.emit(LiveEvent::QueueChanged);
    Ok(Json(json!({ "id": id, "status": "cancelled" })))
}

pub async fn delete_message(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
    Path(id): Path<i64>,
) -> AppResult<StatusCode> {
    let msg = db::get_message_by_id(&state.pool, id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Message #{id} not found")))?;
    ensure_message_scope(&auth, &msg)?;

    if msg.status == "processing" {
        return Err(AppError::Conflict(
            "Message is currently sending, please wait until it finishes".to_string(),
        ));
    }

    sqlx::query("DELETE FROM messages WHERE id = ?")
        .bind(id)
        .execute(&state.pool)
        .await?;

    if let Some(ref cid) = msg.campaign_id {
        let _ = db::record_campaign_finish(&state.pool, cid, db::CampaignOutcome::Cancelled, 1).await;
    }

    state.emit(LiveEvent::QueueChanged);
    Ok(StatusCode::NO_CONTENT)
}

pub async fn pause_queue(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Json<Value>> {
    require_full_access(&auth)?;
    set_queue_paused(&state, true).await?;
    Ok(Json(json!({ "queue_paused": true })))
}

pub async fn resume_queue(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Json<Value>> {
    require_full_access(&auth)?;
    set_queue_paused(&state, false).await?;
    Ok(Json(json!({ "queue_paused": false })))
}

async fn set_queue_paused(state: &AppState, paused: bool) -> AppResult<()> {
    let now = Utc::now().to_rfc3339();
    sqlx::query("UPDATE settings SET queue_paused = ?, updated_at = ? WHERE id = 1")
        .bind(paused)
        .bind(&now)
        .execute(&state.pool)
        .await?;

    let msg = if paused {
        "Send queue paused by operator"
    } else {
        "Send queue resumed by operator"
    };
    state.log_activity("info", "worker", None, msg, None).await;
    state.emit(LiveEvent::QueueChanged);
    state.notify_worker();
    Ok(())
}

pub async fn retry_all_failed(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Json<Value>> {
    require_full_access(&auth)?;
    let now = Utc::now().to_rfc3339();
    let res = sqlx::query(
        r#"
        UPDATE messages
        SET status = 'queued',
            attempts = 0,
            next_retry_at = NULL,
            last_error = NULL,
            updated_at = ?
        WHERE status = 'failed'
        "#,
    )
    .bind(&now)
    .execute(&state.pool)
    .await?;

    let affected = res.rows_affected();
    if affected > 0 {
        state
            .log_activity(
                "info",
                "worker",
                None,
                &format!("{affected} failed messages requeued"),
                None,
            )
            .await;
        state.emit(LiveEvent::QueueChanged);
        state.notify_worker();
    }

    Ok(Json(json!({ "requeued": affected })))
}

pub async fn clear_finished_messages(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Json<Value>> {
    require_full_access(&auth)?;
    let res = sqlx::query(
        "DELETE FROM messages WHERE status IN ('sent', 'cancelled', 'skipped')",
    )
    .execute(&state.pool)
    .await?;

    let deleted = res.rows_affected();
    state.emit(LiveEvent::QueueChanged);
    Ok(Json(json!({ "deleted": deleted })))
}

pub async fn list_campaigns(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
    Query(q): Query<CampaignFilterQuery>,
) -> AppResult<Json<Value>> {
    let scoped = scoped_device_ids(&auth);
    let use_paginated = q.paginated.unwrap_or(false)
        || q.limit.is_some()
        || q.offset.is_some()
        || q.status.is_some()
        || q.search.is_some()
        || q.sort_by.is_some();

    if !use_paginated {
        let mut qb = QueryBuilder::<sqlx::Sqlite>::new("SELECT * FROM campaigns");
        if let Some(ids) = scoped {
            qb.push(" WHERE ");
            push_in_list(&mut qb, "requested_device_id", ids);
        }
        qb.push(" ORDER BY created_at DESC LIMIT 100");
        let rows: Vec<Campaign> = qb.build_query_as().fetch_all(&state.pool).await?;
        return to_json_val(rows);
    }

    let limit = q.limit.unwrap_or(25).clamp(1, 200);
    let offset = q.offset.unwrap_or(0).max(0);
    let status = clean_filter_opt(q.status);
    let search = like_pattern(q.search);
    let sort_col = match q.sort_by.as_deref() {
        Some("name") => "name",
        Some("status") => "status",
        Some("total_count") => "total_count",
        _ => "created_at",
    };
    let sort_dir = sort_dir_sql(q.sort_dir.as_deref());

    let build_where = |qb: &mut QueryBuilder<'_, sqlx::Sqlite>| {
        qb.push(" WHERE 1 = 1 ");
        if let Some(ids) = scoped {
            qb.push(" AND ");
            push_in_list(qb, "requested_device_id", ids);
        }
        if let Some(ref st) = status {
            qb.push(" AND status = ").push_bind(st.clone());
        }
        if let Some(ref s) = search {
            qb.push(" AND name LIKE ").push_bind(s.clone());
        }
    };

    let mut total_qb = QueryBuilder::<sqlx::Sqlite>::new("SELECT COUNT(*) FROM campaigns");
    build_where(&mut total_qb);
    let total: i64 = total_qb.build_query_scalar().fetch_one(&state.pool).await?;

    let mut list_qb = QueryBuilder::<sqlx::Sqlite>::new("SELECT * FROM campaigns");
    build_where(&mut list_qb);
    list_qb
        .push(" ORDER BY ")
        .push(sort_col)
        .push(" ")
        .push(sort_dir)
        .push(" LIMIT ")
        .push_bind(limit)
        .push(" OFFSET ")
        .push_bind(offset);
    let items: Vec<Campaign> = list_qb.build_query_as().fetch_all(&state.pool).await?;

    to_json_val(PaginatedList {
        items,
        total,
        limit,
        offset,
    })
}

pub async fn pause_campaign(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
    Path(id): Path<String>,
) -> AppResult<Json<Campaign>> {
    require_full_access(&auth)?;
    update_campaign_status(&state, &id, "paused").await
}

pub async fn resume_campaign(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
    Path(id): Path<String>,
) -> AppResult<Json<Campaign>> {
    require_full_access(&auth)?;
    update_campaign_status(&state, &id, "running").await
}

pub async fn cancel_campaign(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
    Path(id): Path<String>,
) -> AppResult<Json<Campaign>> {
    require_full_access(&auth)?;
    let existing = db::get_campaign(&state.pool, &id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Campaign '{id}' not found")))?;
    let _ = existing;

    let now = Utc::now().to_rfc3339();
    let mut tx = state.pool.begin().await?;
    let del_res = sqlx::query(
        "DELETE FROM messages WHERE campaign_id = ? AND status = 'queued'",
    )
    .bind(&id)
    .execute(&mut *tx)
    .await?;
    let cancelled_delta = del_res.rows_affected() as i64;

    sqlx::query(
        "UPDATE campaigns SET status = 'cancelled', cancelled_count = cancelled_count + ?, updated_at = ? WHERE id = ?",
    )
    .bind(cancelled_delta)
    .bind(&now)
    .bind(&id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    let updated = db::get_campaign(&state.pool, &id)
        .await?
        .ok_or_else(|| AppError::NotFound(id))?;

    state.emit(LiveEvent::QueueChanged);
    state.notify_worker();
    Ok(Json(updated))
}

pub async fn delete_campaign(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
    Path(id): Path<String>,
) -> AppResult<StatusCode> {
    require_full_access(&auth)?;
    let mut tx = state.pool.begin().await?;
    sqlx::query("DELETE FROM messages WHERE campaign_id = ?")
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    let res = sqlx::query("DELETE FROM campaigns WHERE id = ?")
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;

    if res.rows_affected() == 0 {
        return Err(AppError::NotFound(format!("Campaign '{id}' not found")));
    }

    state.emit(LiveEvent::QueueChanged);
    Ok(StatusCode::NO_CONTENT)
}

async fn update_campaign_status(
    state: &AppState,
    id: &str,
    new_status: &str,
) -> AppResult<Json<Campaign>> {
    let existing = db::get_campaign(&state.pool, id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Campaign '{id}' not found")))?;

    if existing.status == "cancelled" || existing.status == "completed" {
        return Err(AppError::Conflict(format!(
            "Campaign with status '{}' cannot be modified",
            existing.status
        )));
    }

    let now = Utc::now().to_rfc3339();
    let updated = sqlx::query_as::<_, Campaign>(
        "UPDATE campaigns SET status = ?, updated_at = ? WHERE id = ? RETURNING *",
    )
    .bind(new_status)
    .bind(&now)
    .bind(id)
    .fetch_one(&state.pool)
    .await?;

    state.emit(LiveEvent::QueueChanged);
    state.notify_worker();
    Ok(Json(updated))
}

pub async fn list_logs(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
    Query(q): Query<LogFilterQuery>,
) -> AppResult<Json<Value>> {
    require_full_access(&auth)?;
    let _ = db::prune_old_activity_logs(&state.pool).await;
    let use_paginated = q.paginated.unwrap_or(false)
        || q.limit.is_some()
        || q.offset.is_some()
        || q.level.is_some()
        || q.category.is_some()
        || q.device_id.is_some()
        || q.search.is_some()
        || q.sort_by.is_some();

    if !use_paginated {
        let rows = sqlx::query_as::<_, ActivityLog>(
            "SELECT * FROM activity_logs ORDER BY id DESC LIMIT 100",
        )
        .fetch_all(&state.pool)
        .await?;
        return to_json_val(rows);
    }

    let limit = q.limit.unwrap_or(25).clamp(1, 200);
    let offset = q.offset.unwrap_or(0).max(0);
    let level = clean_filter_opt(q.level);
    let category = clean_filter_opt(q.category);
    let device_id = clean_filter_opt(q.device_id);
    let search = like_pattern(q.search);
    let sort_col = match q.sort_by.as_deref() {
        Some("level") => "level",
        Some("category") => "category",
        Some("device_id") => "COALESCE(device_id, '')",
        _ => "id",
    };
    let sort_dir = sort_dir_sql(q.sort_dir.as_deref());

    let build_where = |qb: &mut QueryBuilder<'_, sqlx::Sqlite>| {
        qb.push(" WHERE 1 = 1 ");
        if let Some(ref lv) = level {
            qb.push(" AND level = ").push_bind(lv.clone());
        }
        if let Some(ref cat) = category {
            qb.push(" AND category = ").push_bind(cat.clone());
        }
        if let Some(ref did) = device_id {
            qb.push(" AND device_id = ").push_bind(did.clone());
        }
        if let Some(ref s) = search {
            qb.push(" AND (message LIKE ")
                .push_bind(s.clone())
                .push(" OR category LIKE ")
                .push_bind(s.clone())
                .push(" OR COALESCE(device_id, '') LIKE ")
                .push_bind(s.clone())
                .push(")");
        }
    };

    let mut total_qb = QueryBuilder::<sqlx::Sqlite>::new("SELECT COUNT(*) FROM activity_logs");
    build_where(&mut total_qb);
    let total: i64 = total_qb.build_query_scalar().fetch_one(&state.pool).await?;

    let mut list_qb = QueryBuilder::<sqlx::Sqlite>::new("SELECT * FROM activity_logs");
    build_where(&mut list_qb);
    list_qb
        .push(" ORDER BY ")
        .push(sort_col)
        .push(" ")
        .push(sort_dir)
        .push(", id DESC LIMIT ")
        .push_bind(limit)
        .push(" OFFSET ")
        .push_bind(offset);
    let items: Vec<ActivityLog> = list_qb.build_query_as().fetch_all(&state.pool).await?;

    to_json_val(PaginatedList {
        items,
        total,
        limit,
        offset,
    })
}

async fn enforce_scoped_sender(
    pool: &sqlx::SqlitePool,
    auth: &AuthContext,
    raw_device_id: Option<String>,
    raw_auto_failover: bool,
    default_country_code: &str,
) -> AppResult<(Option<String>, bool)> {
    let resolved = resolve_requested_device_id(pool, raw_device_id, default_country_code).await?;
    match &auth.role {
        AuthRole::WebAdmin | AuthRole::MasterApi => Ok((resolved, raw_auto_failover)),
        AuthRole::ScopedApi(allowed_ids) => {
            if allowed_ids.is_empty() {
                return Err(AppError::Forbidden(
                    "This API Key does not have any permitted WhatsApp devices".to_string(),
                ));
            }
            if let Some(ref req_dev) = resolved {
                if !allowed_ids.iter().any(|id| id == req_dev) {
                    return Err(AppError::Forbidden(format!(
                        "This API Key is not permitted to use device '{req_dev}' (allowed: {})",
                        allowed_ids.join(", ")
                    )));
                }
                return Ok((Some(req_dev.clone()), false));
            }
            Ok((Some(allowed_ids[0].clone()), false))
        }
    }
}

fn ensure_message_scope(auth: &AuthContext, msg: &Message) -> AppResult<()> {
    match &auth.role {
        AuthRole::WebAdmin | AuthRole::MasterApi => Ok(()),
        AuthRole::ScopedApi(allowed_ids) => {
            let owned = msg
                .requested_device_id
                .as_deref()
                .map(|id| allowed_ids.iter().any(|a| a == id))
                .unwrap_or(false)
                || msg
                    .device_id_used
                    .as_deref()
                    .map(|id| allowed_ids.iter().any(|a| a == id))
                    .unwrap_or(false);
            if owned {
                Ok(())
            } else {
                Err(AppError::Forbidden(
                    "This message does not belong to any device permitted by this API Key".to_string(),
                ))
            }
        }
    }
}

async fn resolve_requested_device_id(
    pool: &sqlx::SqlitePool,
    raw: Option<String>,
    default_country_code: &str,
) -> AppResult<Option<String>> {
    let Some(trimmed) = raw.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let devices = db::list_devices(pool).await?;
    if let Some(dev) = db::find_device_by_spec(&devices, &trimmed, default_country_code) {
        return Ok(Some(dev.id.clone()));
    }
    Ok(Some(trimmed))
}

#[derive(Debug, Deserialize)]
pub struct UpdateCheckQuery {
    pub force: Option<bool>,
}

const UPDATE_CMD: &str = "sudo apt-get update && sudo apt-get install --only-upgrade al-blaster";
const DOCKER_UPDATE_CMD: &str = "docker compose pull && docker compose up -d";

fn is_running_in_docker() -> bool {
    std::env::var("RUNNING_IN_DOCKER").as_deref() == Ok("1")
        || std::path::Path::new("/.dockerenv").exists()
}

pub async fn check_system_update(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
    Query(q): Query<UpdateCheckQuery>,
) -> AppResult<Json<UpdateStatus>> {
    require_web_admin(&auth)?;

    let force = q.force.unwrap_or(false);
    if !force {
        let guard = state.update_cache.read().await;
        if let Some(ref cached) = *guard {
            let ttl_secs = if cached.status.check_error.is_none() {
                3600
            } else {
                300
            };
            if cached.fetched_at.elapsed() < std::time::Duration::from_secs(ttl_secs) {
                return Ok(Json(cached.status.clone()));
            }
        }
    }

    let current = env!("CARGO_PKG_VERSION").to_string();
    let checked_at = Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true);
    let (latest_opt, check_error) = fetch_latest_published_version(&current).await;

    let latest_version = latest_opt.unwrap_or_else(|| current.clone());
    let update_available = is_newer_version(&latest_version, &current);
    let release_url = if update_available || latest_version != current {
        format!(
            "https://github.com/kucingcoder/al-blaster-gowa/releases/tag/v{}",
            latest_version.trim_start_matches(['v', 'V'])
        )
    } else {
        "https://github.com/kucingcoder/al-blaster-gowa/releases/latest".to_string()
    };

    let status = UpdateStatus {
        current_version: current,
        latest_version,
        update_available,
        release_url,
        update_command: if is_running_in_docker() {
            DOCKER_UPDATE_CMD.to_string()
        } else {
            UPDATE_CMD.to_string()
        },
        checked_at,
        check_error,
    };

    {
        let mut guard = state.update_cache.write().await;
        *guard = Some(CachedUpdateCheck {
            status: status.clone(),
            fetched_at: std::time::Instant::now(),
        });
    }

    Ok(Json(status))
}

async fn fetch_latest_published_version(current_version: &str) -> (Option<String>, Option<String>) {
    let Ok(client) = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(5))
        .user_agent(format!("al-blaster/{current_version}"))
        .build()
    else {
        return (None, Some("Failed to build HTTP client".to_string()));
    };

    let arch_dir = if std::env::consts::ARCH == "aarch64" {
        "binary-arm64"
    } else {
        "binary-amd64"
    };
    let apt_url = format!(
        "https://kucingcoder.github.io/al-blaster-gowa/apt/dists/stable/main/{arch_dir}/Packages"
    );

    let mut errors: Vec<String> = Vec::new();
    match client.get(&apt_url).send().await {
        Ok(resp) if resp.status().is_success() => {
            if let Ok(body) = resp.text().await
                && let Some(ver) = parse_apt_packages_latest_version(&body)
            {
                return (Some(ver), None);
            }
            errors.push("APT index did not list an al-blaster version".to_string());
        }
        Ok(resp) => errors.push(format!("APT index HTTP {}", resp.status())),
        Err(err) => errors.push(format!("APT check failed: {err}")),
    }

    let gh_url = "https://api.github.com/repos/kucingcoder/al-blaster-gowa/releases/latest";
    match client
        .get(gh_url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
    {
        Ok(resp) if resp.status().is_success() => {
            if let Ok(json) = resp.json::<Value>().await
                && let Some(tag) = json.get("tag_name").and_then(Value::as_str)
            {
                let clean = normalize_version_str(tag);
                if !clean.is_empty() {
                    return (Some(clean), None);
                }
            }
            errors.push("GitHub release metadata missing tag_name".to_string());
        }
        Ok(resp) => errors.push(format!("GitHub API HTTP {}", resp.status())),
        Err(err) => errors.push(format!("GitHub check failed: {err}")),
    }

    (None, Some(errors.join("; ")))
}

fn normalize_version_str(raw: &str) -> String {
    let trimmed = raw.trim().trim_start_matches(['v', 'V']);
    let without_debian_rev = trimmed.split(['-', '+']).next().unwrap_or(trimmed);
    without_debian_rev.trim().to_string()
}

fn parse_version_parts(raw: &str) -> Vec<u64> {
    normalize_version_str(raw)
        .split('.')
        .filter(|s| !s.is_empty())
        .map(|s| s.parse::<u64>().unwrap_or(0))
        .collect()
}

pub fn compare_versions(a: &str, b: &str) -> std::cmp::Ordering {
    let pa = parse_version_parts(a);
    let pb = parse_version_parts(b);
    let len = pa.len().max(pb.len());
    for i in 0..len {
        let va = *pa.get(i).unwrap_or(&0);
        let vb = *pb.get(i).unwrap_or(&0);
        match va.cmp(&vb) {
            std::cmp::Ordering::Equal => continue,
            ord => return ord,
        }
    }
    std::cmp::Ordering::Equal
}

pub fn is_newer_version(latest: &str, current: &str) -> bool {
    compare_versions(latest, current) == std::cmp::Ordering::Greater
}

pub fn parse_apt_packages_latest_version(packages_txt: &str) -> Option<String> {
    let mut best: Option<String> = None;
    for stanza in packages_txt.split("\n\n") {
        let mut pkg_name = None;
        let mut version = None;
        for line in stanza.lines() {
            if let Some(val) = line.strip_prefix("Package:") {
                pkg_name = Some(val.trim());
            } else if let Some(val) = line.strip_prefix("Version:") {
                version = Some(normalize_version_str(val));
            }
        }
        if pkg_name == Some("al-blaster")
            && let Some(ver) = version
            && !ver.is_empty()
        {
            if best
                .as_deref()
                .is_none_or(|cur| is_newer_version(&ver, cur))
            {
                best = Some(ver);
            }
        }
    }
    best
}

#[cfg(test)]
mod update_tests {
    use super::*;

    #[test]
    fn parses_apt_packages_and_compares_semver() {
        let sample = "\
Package: al-blaster
Version: 1.26.11
Architecture: amd64

Package: other-pkg
Version: 9.9.9

Package: al-blaster
Version: 1.26.13
Architecture: amd64
";
        assert_eq!(
            parse_apt_packages_latest_version(sample),
            Some("1.26.13".to_string())
        );
        assert!(is_newer_version("v1.26.13", "1.26.12"));
        assert!(is_newer_version("1.27.0", "1.26.12"));
        assert!(!is_newer_version("1.26.12", "1.26.12"));
        assert!(!is_newer_version("1.26.11", "1.26.12"));
    }
}
