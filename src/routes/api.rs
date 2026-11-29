use crate::anti_ban::{check_active_hours, normalize_recipient};
use crate::db;
use crate::error::{AppError, AppResult};
use crate::models::{
    ActivityLog, BulkEnqueueRequest, Campaign, CreateCampaignRequest, DashboardStats, Device,
    EnqueueMessageRequest, LiveEvent, Message, MessageFilterQuery, QueueCounts, SettingsPublic,
    UpdateDeviceRequest, UpdateSettingsRequest,
};
use crate::worker::{AppState, sync_devices_from_gowa};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::sse::{Event, KeepAlive, Sse},
};
use chrono::{DateTime, Duration, Utc};
use futures::stream::Stream;
use hmac::{Hmac, Mac};
use serde::Serialize;
use serde_json::{Value, json};
use sha2::Sha256;
use std::convert::Infallible;
use tokio_stream::{StreamExt, wrappers::BroadcastStream};
use uuid::Uuid;

type HmacSha256 = Hmac<Sha256>;

#[derive(Serialize)]
pub struct HealthResponse {
    pub ok: bool,
    pub service: &'static str,
    pub version: &'static str,
    pub gowa_base_url: String,
}

#[derive(Serialize)]
pub struct AuthStatusResponse {
    pub auth_required: bool,
    pub authorized: bool,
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
    Ok(Json(HealthResponse {
        ok: true,
        service: "al-blaster",
        version: env!("CARGO_PKG_VERSION"),
        gowa_base_url: settings.gowa_base_url,
    }))
}

pub async fn auth_status(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> AppResult<Json<AuthStatusResponse>> {
    let settings = db::get_settings(&state.pool).await?;
    let auth_required = !settings.api_key.is_empty();
    let authorized = !auth_required || header_matches_api_key(&headers, &settings.api_key);
    Ok(Json(AuthStatusResponse {
        auth_required,
        authorized,
    }))
}

pub fn header_matches_api_key(headers: &HeaderMap, expected: &str) -> bool {
    if expected.is_empty() {
        return true;
    }
    if let Some(val) = headers.get("x-api-key").and_then(|v| v.to_str().ok()) {
        if constant_time_eq(val.trim(), expected) {
            return true;
        }
    }
    if let Some(auth) = headers.get("authorization").and_then(|v| v.to_str().ok()) {
        if let Some(bearer) = auth.strip_prefix("Bearer ").or_else(|| auth.strip_prefix("bearer ")) {
            if constant_time_eq(bearer.trim(), expected) {
                return true;
            }
        }
    }
    false
}

pub fn constant_time_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in ab.iter().zip(bb.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

pub async fn events_stream(
    State(state): State<AppState>,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let rx = state.events_tx.subscribe();
    let stream = BroadcastStream::new(rx).filter_map(|item| match item {
        Ok(ev) => {
            let json = serde_json::to_string(&ev).unwrap_or_else(|_| "{}".to_string());
            Some(Ok(Event::default().data(json)))
        }
        Err(_) => None,
    });

    Sse::new(stream).keep_alive(KeepAlive::default())
}

pub async fn get_stats(State(state): State<AppState>) -> AppResult<Json<DashboardStats>> {
    let settings = db::get_settings(&state.pool).await?;
    let now = Utc::now();
    let hours = check_active_hours(
        settings.active_hours_enabled,
        &settings.active_hour_start,
        &settings.active_hour_end,
        &settings.timezone,
        now,
    );

    let counts: (i64, i64, i64, i64, i64, i64) = sqlx::query_as(
        r#"
        SELECT
            COALESCE(SUM(CASE WHEN status = 'queued' THEN 1 ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN status = 'processing' THEN 1 ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN status = 'skipped' THEN 1 ELSE 0 END), 0)
        FROM messages
        "#,
    )
    .fetch_one(&state.pool)
    .await?;

    let (devices_total, devices_ready, sent_today): (i64, i64, i64) = sqlx::query_as(
        r#"
        SELECT
            COUNT(*),
            COALESCE(SUM(CASE WHEN enabled = 1 AND gowa_state != 'disconnected' THEN 1 ELSE 0 END), 0),
            COALESCE(SUM(sent_today), 0)
        FROM devices
        "#,
    )
    .fetch_one(&state.pool)
    .await?;

    let active_campaigns: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM campaigns WHERE status IN ('running', 'paused')",
    )
    .fetch_one(&state.pool)
    .await?;

    let mut worker = state.worker_snapshot.read().await.clone();
    worker.within_active_hours = hours.is_open;
    worker.queue_paused = settings.queue_paused;

    Ok(Json(DashboardStats {
        counts: QueueCounts {
            queued: counts.0,
            processing: counts.1,
            sent: counts.2,
            failed: counts.3,
            cancelled: counts.4,
            skipped: counts.5,
            sent_today,
        },
        worker,
        devices_total,
        devices_ready,
        active_campaigns,
        server_time: now.to_rfc3339(),
    }))
}

pub async fn get_settings(State(state): State<AppState>) -> AppResult<Json<SettingsPublic>> {
    let settings = db::get_settings(&state.pool).await?;
    Ok(Json(SettingsPublic::from(&settings)))
}

pub async fn update_settings(
    State(state): State<AppState>,
    Json(req): Json<UpdateSettingsRequest>,
) -> AppResult<Json<SettingsPublic>> {
    let mut s = db::get_settings(&state.pool).await?;

    if let Some(url) = req.gowa_base_url {
        let trimmed = url.trim().trim_end_matches('/').to_string();
        if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
            return Err(AppError::BadRequest(
                "URL GoWA harus diawali http:// atau https://".to_string(),
            ));
        }
        s.gowa_base_url = trimmed;
    }
    if let Some(u) = req.gowa_username {
        s.gowa_username = u.trim().to_string();
    }
    if req.clear_gowa_password.unwrap_or(false) {
        s.gowa_password.clear();
    } else if let Some(p) = req.gowa_password {
        if !p.is_empty() {
            s.gowa_password = p;
        }
    }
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
    if req.clear_webhook_secret.unwrap_or(false) {
        s.webhook_secret.clear();
    } else if let Some(w) = req.webhook_secret {
        if !w.trim().is_empty() {
            s.webhook_secret = w.trim().to_string();
        }
    }
    if let Some(cc) = req.default_country_code {
        let digits: String = cc.chars().filter(|c| c.is_ascii_digit()).collect();
        if digits.is_empty() {
            return Err(AppError::BadRequest("Kode negara default tidak valid".to_string()));
        }
        s.default_country_code = digits;
    }
    if let Some(paused) = req.queue_paused {
        s.queue_paused = paused;
    }
    if let Some(min_ms) = req.delay_min_ms {
        if min_ms < 500 {
            return Err(AppError::BadRequest("Minimal jeda pesan adalah 500 ms".to_string()));
        }
        s.delay_min_ms = min_ms;
    }
    if let Some(max_ms) = req.delay_max_ms {
        s.delay_max_ms = max_ms;
    }
    if s.delay_max_ms < s.delay_min_ms {
        return Err(AppError::BadRequest(
            "Jeda maksimal harus >= jeda minimal".to_string(),
        ));
    }
    if let Some(bs) = req.batch_size {
        if bs < 0 {
            return Err(AppError::BadRequest("Ukuran batch tidak boleh negatif".to_string()));
        }
        s.batch_size = bs;
    }
    if let Some(cd_min) = req.batch_cooldown_min_sec {
        if cd_min < 5 {
            return Err(AppError::BadRequest("Cooldown minimal 5 detik".to_string()));
        }
        s.batch_cooldown_min_sec = cd_min;
    }
    if let Some(cd_max) = req.batch_cooldown_max_sec {
        s.batch_cooldown_max_sec = cd_max;
    }
    if s.batch_cooldown_max_sec < s.batch_cooldown_min_sec {
        return Err(AppError::BadRequest(
            "Cooldown maksimal harus >= cooldown minimal".to_string(),
        ));
    }
    if let Some(cap) = req.daily_limit_per_device {
        if cap < 0 {
            return Err(AppError::BadRequest("Kuota harian tidak boleh negatif".to_string()));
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
            .map_err(|_| AppError::BadRequest(format!("Timezone IANA tidak valid: {trimmed}")))?;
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
            return Err(AppError::BadRequest("Max retries harus antara 1 sampai 10".to_string()));
        }
        s.max_retries = r;
    }
    if let Some(th) = req.auto_pause_error_threshold {
        if !(0..=50).contains(&th) {
            return Err(AppError::BadRequest(
                "Auto-pause error threshold harus antara 0 sampai 50".to_string(),
            ));
        }
        s.auto_pause_error_threshold = th;
    }

    let now = Utc::now().to_rfc3339();
    s.updated_at = now.clone();

    sqlx::query(
        r#"
        UPDATE settings SET
            gowa_base_url = ?, gowa_username = ?, gowa_password = ?, gowa_default_device_id = ?,
            api_key = ?, webhook_secret = ?, default_country_code = ?, queue_paused = ?,
            delay_min_ms = ?, delay_max_ms = ?, batch_size = ?,
            batch_cooldown_min_sec = ?, batch_cooldown_max_sec = ?,
            daily_limit_per_device = ?, active_hours_enabled = ?,
            active_hour_start = ?, active_hour_end = ?, timezone = ?,
            high_priority_bypass_hours = ?, simulate_typing = ?,
            check_number_before_send = ?, max_retries = ?,
            auto_pause_error_threshold = ?, updated_at = ?
        WHERE id = 1
        "#,
    )
    .bind(&s.gowa_base_url)
    .bind(&s.gowa_username)
    .bind(&s.gowa_password)
    .bind(&s.gowa_default_device_id)
    .bind(&s.api_key)
    .bind(&s.webhook_secret)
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
    .bind(&now)
    .execute(&state.pool)
    .await?;

    state
        .log_activity("info", "api", None, "Pengaturan sistem & anti-ban diperbarui", None)
        .await;
    state.notify_worker();

    Ok(Json(SettingsPublic::from(&s)))
}

fn validate_hhmm(value: &str) -> AppResult<()> {
    chrono::NaiveTime::parse_from_str(value.trim(), "%H:%M")
        .map(|_| ())
        .map_err(|_| AppError::BadRequest(format!("Format jam harus HH:MM (contoh 08:00): {value}")))
}

pub async fn test_gowa_connection(
    State(state): State<AppState>,
) -> AppResult<Json<crate::gowa::GowaHealthResult>> {
    let settings = db::get_settings(&state.pool).await?;
    let probe = state.gowa.probe_health(&settings).await;
    if probe.reachable && !probe.devices.is_empty() {
        let _ = sync_devices_from_gowa(&state).await;
    }
    Ok(Json(probe))
}

pub async fn list_devices(State(state): State<AppState>) -> AppResult<Json<Vec<Device>>> {
    let devices = db::list_devices(&state.pool).await?;
    Ok(Json(devices))
}

pub async fn sync_devices(State(state): State<AppState>) -> AppResult<Json<Vec<Device>>> {
    let devices = sync_devices_from_gowa(&state)
        .await
        .map_err(AppError::CourierError)?;
    state
        .log_activity(
            "info",
            "gowa",
            None,
            &format!("Sinkronisasi GoWA berhasil ({} perangkat)", devices.len()),
            None,
        )
        .await;
    state.notify_worker();
    Ok(Json(devices))
}

pub async fn update_device(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<UpdateDeviceRequest>,
) -> AppResult<Json<Device>> {
    let existing: Device = sqlx::query_as("SELECT * FROM devices WHERE id = ?")
        .bind(&id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Perangkat '{id}' tidak ditemukan")))?;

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
    .bind(&now)
    .bind(&id)
    .fetch_one(&state.pool)
    .await?;

    state.emit(LiveEvent::DevicesChanged);
    state.notify_worker();
    Ok(Json(updated))
}

pub async fn enqueue_message(
    State(state): State<AppState>,
    Json(req): Json<EnqueueMessageRequest>,
) -> AppResult<(StatusCode, Json<Message>)> {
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
                return Ok((StatusCode::OK, Json(existing)));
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
        .map_err(|e| AppError::BadRequest(format!("Variables tidak valid: {e}")))?;
    let idemp = req
        .idempotency_key
        .map(|k| k.trim().to_string())
        .filter(|k| !k.is_empty());

    let requested_device_id = resolve_requested_device_id(
        &state.pool,
        req.device_id,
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
    .bind(req.auto_failover)
    .bind(settings.max_retries)
    .bind(scheduled_at)
    .bind(&now)
    .bind(&now)
    .fetch_one(&state.pool)
    .await?;

    state.emit(LiveEvent::QueueChanged);
    state.notify_worker();

    Ok((StatusCode::CREATED, Json(inserted)))
}

pub async fn bulk_enqueue(
    State(state): State<AppState>,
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

    create_campaign_internal(state, campaign_req).await
}

pub async fn create_campaign(
    State(state): State<AppState>,
    Json(req): Json<CreateCampaignRequest>,
) -> AppResult<(StatusCode, Json<BulkEnqueueResponse>)> {
    create_campaign_internal(state, req).await
}

async fn create_campaign_internal(
    state: AppState,
    req: CreateCampaignRequest,
) -> AppResult<(StatusCode, Json<BulkEnqueueResponse>)> {
    if req.name.trim().is_empty() {
        return Err(AppError::BadRequest("Nama campaign tidak boleh kosong".to_string()));
    }
    if req.recipients.is_empty() {
        return Err(AppError::BadRequest("Daftar penerima tidak boleh kosong".to_string()));
    }
    if req.recipients.len() > 10_000 {
        return Err(AppError::BadRequest(
            "Maksimal 10.000 penerima per request campaign".to_string(),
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
            "Tidak ada nomor tujuan valid yang bisa dimasukkan ke antrian".to_string(),
        ));
    }

    let now = Utc::now().to_rfc3339();
    let campaign_id = Uuid::new_v4().to_string();
    let total = valid_items.len() as i64;
    let req_device = resolve_requested_device_id(
        &state.pool,
        req.requested_device_id,
        &settings.default_country_code,
    )
    .await?;

    let mut tx = state.pool.begin().await?;

    let campaign = sqlx::query_as::<_, Campaign>(
        r#"
        INSERT INTO campaigns (
            id, name, template_text, media_type, media_url, priority,
            requested_device_id, auto_failover, status, total_count, scheduled_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?)
        RETURNING *
        "#,
    )
    .bind(&campaign_id)
    .bind(req.name.trim())
    .bind(&req.template_text)
    .bind(req.media_type.trim())
    .bind(req.media_url.trim())
    .bind(req.priority)
    .bind(&req_device)
    .bind(req.auto_failover)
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
        .bind(req.auto_failover)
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
                "Campaign '{}' dibuat dengan {} pesan ({} ditolak)",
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
                return Err(AppError::BadRequest("Isi pesan teks tidak boleh kosong".to_string()));
            }
        }
        "image" | "file" => {
            let trimmed = media_url.trim();
            if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
                return Err(AppError::BadRequest(
                    "media_url harus berupa URL http:// atau https:// yang valid".to_string(),
                ));
            }
        }
        other => {
            return Err(AppError::BadRequest(format!(
                "message_type '{other}' tidak didukung (gunakan text, image, atau file)"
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
                .map_err(|_| AppError::BadRequest(format!("Format waktu RFC3339 invalid: {raw}")))?;
            Ok(Some(dt.with_timezone(&Utc).to_rfc3339()))
        }
    }
}

pub async fn list_messages(
    State(state): State<AppState>,
    Query(q): Query<MessageFilterQuery>,
) -> AppResult<Json<PaginatedMessages>> {
    let limit = q.limit.unwrap_or(50).clamp(1, 200);
    let offset = q.offset.unwrap_or(0).max(0);
    let status = q.status.map(|s| s.trim().to_string()).filter(|s| !s.is_empty() && s != "all");
    let campaign_id = q.campaign_id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let search = q
        .search
        .map(|s| format!("%{}%", s.trim()))
        .filter(|s| s != "%%");

    let total: i64 = sqlx::query_scalar(
        r#"
        SELECT COUNT(*) FROM messages
        WHERE (? IS NULL OR status = ?)
          AND (? IS NULL OR campaign_id = ?)
          AND (? IS NULL OR recipient LIKE ? OR template_text LIKE ? OR COALESCE(rendered_text, '') LIKE ?)
        "#,
    )
    .bind(&status)
    .bind(&status)
    .bind(&campaign_id)
    .bind(&campaign_id)
    .bind(&search)
    .bind(&search)
    .bind(&search)
    .bind(&search)
    .fetch_one(&state.pool)
    .await?;

    let items: Vec<Message> = sqlx::query_as(
        r#"
        SELECT * FROM messages
        WHERE (? IS NULL OR status = ?)
          AND (? IS NULL OR campaign_id = ?)
          AND (? IS NULL OR recipient LIKE ? OR template_text LIKE ? OR COALESCE(rendered_text, '') LIKE ?)
        ORDER BY id DESC
        LIMIT ? OFFSET ?
        "#,
    )
    .bind(&status)
    .bind(&status)
    .bind(&campaign_id)
    .bind(&campaign_id)
    .bind(&search)
    .bind(&search)
    .bind(&search)
    .bind(&search)
    .bind(limit)
    .bind(offset)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(PaginatedMessages {
        items,
        total,
        limit,
        offset,
    }))
}

pub async fn retry_message(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> AppResult<Json<Message>> {
    let msg = db::get_message_by_id(&state.pool, id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Pesan #{id} tidak ditemukan")))?;

    if msg.status == "processing" || msg.status == "sent" {
        return Err(AppError::Conflict(format!(
            "Pesan dengan status '{}' tidak dapat di-retry",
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

    if let Some(ref cid) = updated.campaign_id {
        let _ = db::refresh_campaign_counters(&state.pool, cid).await;
    }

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
    Path(id): Path<i64>,
) -> AppResult<Json<Message>> {
    let msg = db::get_message_by_id(&state.pool, id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Pesan #{id} tidak ditemukan")))?;

    if msg.status != "queued" {
        return Err(AppError::Conflict(format!(
            "Hanya pesan 'queued' yang bisa dibatalkan (saat ini: '{}')",
            msg.status
        )));
    }

    let now = Utc::now().to_rfc3339();
    let updated = sqlx::query_as::<_, Message>(
        "UPDATE messages SET status = 'cancelled', updated_at = ? WHERE id = ? RETURNING *",
    )
    .bind(&now)
    .bind(id)
    .fetch_one(&state.pool)
    .await?;

    if let Some(ref cid) = updated.campaign_id {
        let _ = db::refresh_campaign_counters(&state.pool, cid).await;
    }

    state.emit(LiveEvent::MessageUpdated {
        message_id: id,
        status: "cancelled".to_string(),
    });
    state.emit(LiveEvent::QueueChanged);
    Ok(Json(updated))
}

pub async fn delete_message(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> AppResult<StatusCode> {
    let msg = db::get_message_by_id(&state.pool, id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Pesan #{id} tidak ditemukan")))?;

    if msg.status == "processing" {
        return Err(AppError::Conflict(
            "Pesan sedang dikirim, tunggu hingga selesai".to_string(),
        ));
    }

    sqlx::query("DELETE FROM messages WHERE id = ?")
        .bind(id)
        .execute(&state.pool)
        .await?;

    if let Some(ref cid) = msg.campaign_id {
        let _ = db::refresh_campaign_counters(&state.pool, cid).await;
    }

    state.emit(LiveEvent::QueueChanged);
    Ok(StatusCode::NO_CONTENT)
}

pub async fn pause_queue(State(state): State<AppState>) -> AppResult<Json<Value>> {
    set_queue_paused(&state, true).await?;
    Ok(Json(json!({ "queue_paused": true })))
}

pub async fn resume_queue(State(state): State<AppState>) -> AppResult<Json<Value>> {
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
        "Antrian pengiriman dijeda oleh operator"
    } else {
        "Antrian pengiriman dilanjutkan kembali"
    };
    state.log_activity("info", "worker", None, msg, None).await;
    state.emit(LiveEvent::QueueChanged);
    state.notify_worker();
    Ok(())
}

pub async fn retry_all_failed(State(state): State<AppState>) -> AppResult<Json<Value>> {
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
                &format!("{affected} pesan gagal dimasukkan kembali ke antrian"),
                None,
            )
            .await;
        state.emit(LiveEvent::QueueChanged);
        state.notify_worker();
    }

    Ok(Json(json!({ "requeued": affected })))
}

pub async fn clear_finished_messages(State(state): State<AppState>) -> AppResult<Json<Value>> {
    let res = sqlx::query(
        "DELETE FROM messages WHERE status IN ('sent', 'cancelled', 'skipped')",
    )
    .execute(&state.pool)
    .await?;

    let deleted = res.rows_affected();
    state.emit(LiveEvent::QueueChanged);
    Ok(Json(json!({ "deleted": deleted })))
}

pub async fn list_campaigns(State(state): State<AppState>) -> AppResult<Json<Vec<Campaign>>> {
    let rows = sqlx::query_as::<_, Campaign>("SELECT * FROM campaigns ORDER BY created_at DESC LIMIT 100")
        .fetch_all(&state.pool)
        .await?;
    Ok(Json(rows))
}

pub async fn pause_campaign(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> AppResult<Json<Campaign>> {
    update_campaign_status(&state, &id, "paused").await
}

pub async fn resume_campaign(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> AppResult<Json<Campaign>> {
    update_campaign_status(&state, &id, "running").await
}

pub async fn cancel_campaign(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> AppResult<Json<Campaign>> {
    let existing = db::get_campaign(&state.pool, &id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Campaign '{id}' tidak ditemukan")))?;
    let _ = existing;

    let now = Utc::now().to_rfc3339();
    let mut tx = state.pool.begin().await?;
    sqlx::query(
        "UPDATE messages SET status = 'cancelled', updated_at = ? WHERE campaign_id = ? AND status = 'queued'",
    )
    .bind(&now)
    .bind(&id)
    .execute(&mut *tx)
    .await?;

    sqlx::query("UPDATE campaigns SET status = 'cancelled', updated_at = ? WHERE id = ?")
        .bind(&now)
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;

    db::refresh_campaign_counters(&state.pool, &id).await?;
    let updated = db::get_campaign(&state.pool, &id)
        .await?
        .ok_or_else(|| AppError::NotFound(id))?;

    state.emit(LiveEvent::QueueChanged);
    state.notify_worker();
    Ok(Json(updated))
}

pub async fn delete_campaign(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> AppResult<StatusCode> {
    let now = Utc::now().to_rfc3339();
    let mut tx = state.pool.begin().await?;
    sqlx::query(
        "UPDATE messages SET status = 'cancelled', updated_at = ? WHERE campaign_id = ? AND status = 'queued'",
    )
    .bind(&now)
    .bind(&id)
    .execute(&mut *tx)
    .await?;
    let res = sqlx::query("DELETE FROM campaigns WHERE id = ?")
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;

    if res.rows_affected() == 0 {
        return Err(AppError::NotFound(format!("Campaign '{id}' tidak ditemukan")));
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
        .ok_or_else(|| AppError::NotFound(format!("Campaign '{id}' tidak ditemukan")))?;

    if existing.status == "cancelled" || existing.status == "completed" {
        return Err(AppError::Conflict(format!(
            "Campaign dengan status '{}' tidak dapat diubah",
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

pub async fn list_logs(State(state): State<AppState>) -> AppResult<Json<Vec<ActivityLog>>> {
    let rows = sqlx::query_as::<_, ActivityLog>(
        "SELECT * FROM activity_logs ORDER BY id DESC LIMIT 100",
    )
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows))
}

/// Optional GoWA webhook listener for real-time `device.reachout_timelock` & disconnect protection.
pub async fn gowa_webhook(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> AppResult<Json<Value>> {
    let settings = db::get_settings(&state.pool).await?;

    if !settings.webhook_secret.is_empty() {
        let sig_header = headers
            .get("x-hub-signature-256")
            .and_then(|v| v.to_str().ok())
            .ok_or_else(|| AppError::Unauthorized("Signature webhook tidak ditemukan".to_string()))?;
        let hex_sig = sig_header.strip_prefix("sha256=").unwrap_or(sig_header);
        let sig_bytes = hex::decode(hex_sig)
            .map_err(|_| AppError::Unauthorized("Format signature webhook invalid".to_string()))?;

        let mut mac = HmacSha256::new_from_slice(settings.webhook_secret.as_bytes())
            .map_err(|_| AppError::Internal("Webhook secret invalid".to_string()))?;
        mac.update(&body);
        mac.verify_slice(&sig_bytes)
            .map_err(|_| AppError::Unauthorized("Verifikasi HMAC webhook gagal".to_string()))?;
    }

    let payload: Value = serde_json::from_slice(&body)
        .map_err(|e| AppError::BadRequest(format!("JSON webhook tidak valid: {e}")))?;

    let event_name = payload
        .get("event")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let device_id = payload
        .get("device_id")
        .and_then(|v| v.as_str())
        .map(str::to_string);

    let now = Utc::now();
    let now_str = now.to_rfc3339();

    if event_name.contains("timelock") || event_name.contains("reachout") {
        let timelock_until = (now + Duration::minutes(30)).to_rfc3339();
        if let Some(ref did) = device_id {
            sqlx::query(
                "UPDATE devices SET timelock_until = ?, last_error = 'Webhook timelock GoWA', updated_at = ? WHERE id = ?",
            )
            .bind(&timelock_until)
            .bind(&now_str)
            .bind(did)
            .execute(&state.pool)
            .await?;
        }
        state
            .log_activity(
                "error",
                "webhook",
                device_id.as_deref(),
                "GoWA melaporkan reachout_timelock — perangkat dihentikan sementara 30 menit",
                Some(&payload.to_string()),
            )
            .await;
        state.emit(LiveEvent::DevicesChanged);
        state.notify_worker();
    } else if event_name.contains("disconnect") || event_name.contains("logout") {
        if let Some(ref did) = device_id {
            sqlx::query(
                "UPDATE devices SET gowa_state = 'disconnected', last_error = 'Webhook disconnect GoWA', updated_at = ? WHERE id = ?",
            )
            .bind(&now_str)
            .bind(did)
            .execute(&state.pool)
            .await?;
        }
        state
            .log_activity(
                "warn",
                "webhook",
                device_id.as_deref(),
                &format!("Webhook GoWA: event '{event_name}' diterima"),
                None,
            )
            .await;
        state.emit(LiveEvent::DevicesChanged);
        state.notify_worker();
    }

    Ok(Json(json!({ "received": true, "event": event_name })))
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
