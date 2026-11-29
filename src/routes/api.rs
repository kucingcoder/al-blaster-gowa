use crate::anti_ban::{check_active_hours, current_date_in_tz, normalize_recipient};
use crate::db;
use crate::error::{AppError, AppResult};
use crate::models::{
    ActivityLog, BulkEnqueueRequest, Campaign, CompleteSetupRequest, CreateCampaignRequest,
    CreateDeviceRequest, DailyStatPoint, DashboardStats, Device, DevicePublic,
    EnqueueMessageRequest, InboundFilterQuery, InboundMessage, LiveEvent, Message,
    MessageFilterQuery, PairCodeRequest, PairingSnapshot, QueueCounts, Settings, SettingsPublic,
    UpdateDeviceRequest, UpdateSettingsRequest,
};
use crate::routes::{AuthContext, AuthRole, extract_candidate_api_key, require_master};
use crate::worker::{AppState, sync_devices_runtime};
use axum::{
    Extension, Json,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::sse::{Event, KeepAlive, Sse},
};
use chrono::{DateTime, Duration, Utc};
use futures::stream::Stream;
use serde::Serialize;
use serde_json::{Value, json};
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
    pub auth_required: bool,
    pub authorized: bool,
    pub access_scope: &'static str,
    pub scoped_device_id: Option<String>,
    pub wa_device_name: String,
}

#[derive(Serialize)]
pub struct PaginatedInboundMessages {
    pub items: Vec<InboundMessage>,
    pub total: i64,
    pub limit: i64,
    pub offset: i64,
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
    let auth_required = !settings.api_key.is_empty();
    let candidate = extract_candidate_api_key(&headers, None);

    let (authorized, access_scope, scoped_device_id) = match candidate {
        Some(ref key) if !settings.api_key.is_empty() && constant_time_eq(key, &settings.api_key) => {
            (true, "master", None)
        }
        Some(ref key) => {
            let scoped_id: Option<String> = sqlx::query_scalar(
                "SELECT id FROM devices WHERE device_api_key != '' AND device_api_key = ?",
            )
            .bind(key)
            .fetch_optional(&state.pool)
            .await?;
            if let Some(did) = scoped_id {
                (true, "device", Some(did))
            } else {
                (!auth_required, if !auth_required { "open" } else { "none" }, None)
            }
        }
        None => {
            if !auth_required {
                (true, "open", None)
            } else {
                (false, "none", None)
            }
        }
    };

    Ok(Json(AuthStatusResponse {
        setup_completed: settings.setup_completed,
        auth_required,
        authorized,
        access_scope,
        scoped_device_id,
        wa_device_name: settings.wa_device_name,
    }))
}

pub async fn get_setup(State(state): State<AppState>) -> AppResult<Json<Value>> {
    let settings = db::get_settings(&state.pool).await?;
    if settings.setup_completed {
        return Err(AppError::Conflict("Setup awal sudah diselesaikan".to_string()));
    }
    Ok(Json(json!({
        "setup_completed": false,
        "defaults": SettingsPublic::from(&settings),
    })))
}

pub async fn complete_setup(
    State(state): State<AppState>,
    Json(req): Json<CompleteSetupRequest>,
) -> AppResult<Json<SettingsPublic>> {
    let mut s = db::get_settings(&state.pool).await?;
    if s.setup_completed {
        return Err(AppError::Conflict(
            "Setup awal sudah selesai — gunakan /api/settings untuk mengubah konfigurasi".to_string(),
        ));
    }

    let update = UpdateSettingsRequest {
        gowa_default_device_id: req.gowa_default_device_id,
        api_key: req.api_key,
        clear_api_key: req.clear_api_key,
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
    state
        .log_activity("info", "setup", None, "Setup awal melalui Web UI selesai diterapkan", None)
        .await;
    state.notify_worker();

    Ok(Json(SettingsPublic::from(&s)))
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
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Sse<impl Stream<Item = Result<Event, Infallible>>>> {
    require_master(&auth)?;
    let rx = state.events_tx.subscribe();
    let stream = BroadcastStream::new(rx).filter_map(|item| match item {
        Ok(ev) => {
            let json = serde_json::to_string(&ev).unwrap_or_else(|_| "{}".to_string());
            Some(Ok(Event::default().data(json)))
        }
        Err(_) => None,
    });

    Ok(Sse::new(stream).keep_alive(KeepAlive::default()))
}

pub async fn get_stats(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Json<DashboardStats>> {
    let scoped_dev = match &auth.role {
        AuthRole::Master => None,
        AuthRole::DeviceScoped(did) => Some(did.clone()),
    };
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
        WHERE (? IS NULL OR requested_device_id = ? OR device_id_used = ?)
        "#,
    )
    .bind(&scoped_dev)
    .bind(&scoped_dev)
    .bind(&scoped_dev)
    .fetch_one(&state.pool)
    .await?;

    let (devices_total, devices_ready, sent_today): (i64, i64, i64) = sqlx::query_as(
        r#"
        SELECT
            COUNT(*),
            COALESCE(SUM(CASE WHEN enabled = 1 AND gowa_state != 'disconnected' THEN 1 ELSE 0 END), 0),
            COALESCE(SUM(sent_today), 0)
        FROM devices
        WHERE (? IS NULL OR id = ?)
        "#,
    )
    .bind(&scoped_dev)
    .bind(&scoped_dev)
    .fetch_one(&state.pool)
    .await?;

    let active_campaigns: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM campaigns WHERE status IN ('running', 'paused') AND (? IS NULL OR requested_device_id = ?)",
    )
    .bind(&scoped_dev)
    .bind(&scoped_dev)
    .fetch_one(&state.pool)
    .await?;

    // Compute 7-day chart in configured timezone
    let tz: chrono_tz::Tz = settings
        .timezone
        .parse()
        .unwrap_or(chrono_tz::Tz::UTC);
    let local_today = now.with_timezone(&tz).date_naive();
    let cutoff_utc = (now - Duration::days(8)).to_rfc3339();

    let recent_rows: Vec<(String, Option<String>, String)> = sqlx::query_as(
        r#"
        SELECT status, sent_at, updated_at
        FROM messages
        WHERE status IN ('sent', 'failed', 'skipped')
          AND updated_at >= ?
          AND (? IS NULL OR requested_device_id = ? OR device_id_used = ?)
        "#,
    )
    .bind(&cutoff_utc)
    .bind(&scoped_dev)
    .bind(&scoped_dev)
    .bind(&scoped_dev)
    .fetch_all(&state.pool)
    .await?;

    let mut day_sent: HashMap<chrono::NaiveDate, i64> = HashMap::new();
    let mut day_failed: HashMap<chrono::NaiveDate, i64> = HashMap::new();

    for (status, sent_at, updated_at) in recent_rows {
        let ts_raw = if status == "sent" {
            sent_at.as_deref().unwrap_or(&updated_at)
        } else {
            &updated_at
        };
        if let Ok(dt) = DateTime::parse_from_rfc3339(ts_raw) {
            let d = dt.with_timezone(&tz).date_naive();
            if status == "sent" {
                *day_sent.entry(d).or_insert(0) += 1;
            } else {
                *day_failed.entry(d).or_insert(0) += 1;
            }
        }
    }

    let mut daily_chart = Vec::with_capacity(7);
    for offset in (0..7).rev() {
        let d = local_today - Duration::days(offset);
        daily_chart.push(DailyStatPoint {
            date: d.format("%Y-%m-%d").to_string(),
            label: d.format("%d %b").to_string(),
            sent: *day_sent.get(&d).unwrap_or(&0),
            failed: *day_failed.get(&d).unwrap_or(&0),
        });
    }

    let today_start_utc = now
        .with_timezone(&tz)
        .date_naive()
        .and_hms_opt(0, 0, 0)
        .and_then(|ndt| ndt.and_local_timezone(tz).single())
        .map(|dt| dt.with_timezone(&Utc).to_rfc3339())
        .unwrap_or_else(|| (now - Duration::hours(24)).to_rfc3339());

    let (inbound_today, webhook_failed_today): (i64, i64) = sqlx::query_as(
        r#"
        SELECT
            COUNT(*),
            COALESCE(SUM(CASE WHEN webhook_status = 'failed' THEN 1 ELSE 0 END), 0)
        FROM inbound_messages
        WHERE received_at >= ?
          AND (? IS NULL OR device_id = ?)
        "#,
    )
    .bind(&today_start_utc)
    .bind(&scoped_dev)
    .bind(&scoped_dev)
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
        inbound_today,
        webhook_failed_today,
        daily_chart,
        server_time: now.to_rfc3339(),
    }))
}

pub async fn get_settings(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Json<SettingsPublic>> {
    require_master(&auth)?;
    let settings = db::get_settings(&state.pool).await?;
    Ok(Json(SettingsPublic::from(&settings)))
}

pub async fn update_settings(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
    Json(req): Json<UpdateSettingsRequest>,
) -> AppResult<Json<SettingsPublic>> {
    require_master(&auth)?;
    let mut s = db::get_settings(&state.pool).await?;
    apply_and_persist_settings(&state, &mut s, req, false).await?;

    state
        .log_activity("info", "api", None, "Pengaturan sistem & anti-ban diperbarui", None)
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
                "Nama perangkat WhatsApp harus antara 1 sampai 64 karakter".to_string(),
            ));
        }
        s.wa_device_name = trimmed.to_string();
    }
    if let Some(wt) = req.webhook_timeout_sec {
        if !(3..=60).contains(&wt) {
            return Err(AppError::BadRequest(
                "Timeout webhook harus antara 3 sampai 60 detik".to_string(),
            ));
        }
        s.webhook_timeout_sec = wt;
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
            wa_device_name = ?, webhook_timeout_sec = ?, updated_at = ?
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
    .bind(&now)
    .execute(&state.pool)
    .await?;

    Ok(())
}

fn validate_hhmm(value: &str) -> AppResult<()> {
    chrono::NaiveTime::parse_from_str(value.trim(), "%H:%M")
        .map(|_| ())
        .map_err(|_| AppError::BadRequest(format!("Format jam harus HH:MM (contoh 08:00): {value}")))
}

pub async fn list_devices(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Json<Vec<DevicePublic>>> {
    let devices = db::list_devices(&state.pool).await?;
    let filtered: Vec<DevicePublic> = match &auth.role {
        AuthRole::Master => devices.into_iter().map(DevicePublic::from).collect(),
        AuthRole::DeviceScoped(did) => devices
            .into_iter()
            .filter(|d| &d.id == did)
            .map(DevicePublic::from)
            .collect(),
    };
    Ok(Json(filtered))
}

pub async fn sync_devices(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Json<Vec<DevicePublic>>> {
    require_master(&auth)?;
    let devices = sync_devices_runtime(&state)
        .await
        .map_err(AppError::CourierError)?;
    state
        .log_activity(
            "info",
            "whatsapp",
            None,
            &format!("Status perangkat WhatsApp diperbarui ({} perangkat)", devices.len()),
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
    require_master(&auth)?;
    let id = match req.id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(custom) => {
            if custom.len() > 64
                || !custom
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
            {
                return Err(AppError::BadRequest(
                    "ID perangkat hanya boleh huruf, angka, '-' atau '_' (maks 64 karakter)".to_string(),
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
        return Err(AppError::Conflict(format!("Perangkat '{id}' sudah terdaftar")));
    }

    let webhook_url = crate::webhook::validate_webhook_url(
        req.webhook_url.as_deref().unwrap_or(""),
    )
    .map_err(AppError::BadRequest)?;
    let webhook_enabled = req.webhook_enabled.unwrap_or(false);
    if webhook_enabled && webhook_url.is_empty() {
        return Err(AppError::BadRequest(
            "Webhook URL wajib diisi saat mengaktifkan webhook".to_string(),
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
            &format!("Perangkat baru ditambahkan: {} ({})", device.label, device.id),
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
    if !settings.api_key.is_empty() && constant_time_eq(candidate, &settings.api_key) {
        return Err(AppError::Conflict(
            "Device API Key tidak boleh sama dengan Master API Key".to_string(),
        ));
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
            "Device API Key sudah digunakan oleh perangkat '{other}'"
        )));
    }
    Ok(())
}

async fn ensure_device_exists(pool: &sqlx::SqlitePool, id: &str) -> AppResult<Device> {
    sqlx::query_as::<_, Device>("SELECT * FROM devices WHERE id = ?")
        .bind(id)
        .fetch_optional(pool)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Perangkat '{id}' tidak ditemukan")))
}

pub async fn connect_device(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
    Path(id): Path<String>,
) -> AppResult<Json<PairingSnapshot>> {
    require_master(&auth)?;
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
    require_master(&auth)?;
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
    require_master(&auth)?;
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
    require_master(&auth)?;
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

    state
        .log_activity(
            "info",
            "whatsapp",
            Some(&id),
            &format!("Perangkat dihapus: {} ({})", dev.label, dev.id),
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
    require_master(&auth)?;
    let _dev = ensure_device_exists(&state.pool, &id).await?;
    let phone = req.phone_number.trim();
    if phone.is_empty() {
        return Err(AppError::BadRequest(
            "Nomor HP wajib diisi untuk pairing code".to_string(),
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
    if let AuthRole::DeviceScoped(ref did) = auth.role
        && did != &id
    {
        return Err(AppError::Forbidden(
            "Akses pairing perangkat lain ditolak".to_string(),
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
    require_master(&auth)?;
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
            "Webhook URL wajib diisi saat mengaktifkan webhook".to_string(),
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
    require_master(&auth)?;
    let dev = ensure_device_exists(&state.pool, &id).await?;
    if dev.webhook_url.trim().is_empty() {
        return Err(AppError::BadRequest(
            "Webhook URL belum diatur untuk perangkat ini".to_string(),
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
                "detail": format!("Webhook test berhasil diterima endpoint (HTTP {code})"),
            })))
        }
        Err((code_opt, err_msg)) => {
            let status_txt = format!("Test Gagal: {err_msg}");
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

pub async fn list_inbound(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
    Query(q): Query<InboundFilterQuery>,
) -> AppResult<Json<PaginatedInboundMessages>> {
    let limit = q.limit.unwrap_or(50).clamp(1, 200);
    let offset = q.offset.unwrap_or(0).max(0);
    let device_id = match &auth.role {
        AuthRole::Master => q.device_id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
        AuthRole::DeviceScoped(did) => Some(did.clone()),
    };
    let status = q.status.map(|s| s.trim().to_string()).filter(|s| !s.is_empty() && s != "all");
    let search = q
        .search
        .map(|s| format!("%{}%", s.trim()))
        .filter(|s| s != "%%");

    let total: i64 = sqlx::query_scalar(
        r#"
        SELECT COUNT(*) FROM inbound_messages
        WHERE (? IS NULL OR device_id = ?)
          AND (? IS NULL OR webhook_status = ?)
          AND (? IS NULL OR sender_phone LIKE ? OR push_name LIKE ? OR text_body LIKE ?)
        "#,
    )
    .bind(&device_id)
    .bind(&device_id)
    .bind(&status)
    .bind(&status)
    .bind(&search)
    .bind(&search)
    .bind(&search)
    .bind(&search)
    .fetch_one(&state.pool)
    .await?;

    let items: Vec<InboundMessage> = sqlx::query_as(
        r#"
        SELECT * FROM inbound_messages
        WHERE (? IS NULL OR device_id = ?)
          AND (? IS NULL OR webhook_status = ?)
          AND (? IS NULL OR sender_phone LIKE ? OR push_name LIKE ? OR text_body LIKE ?)
        ORDER BY id DESC
        LIMIT ? OFFSET ?
        "#,
    )
    .bind(&device_id)
    .bind(&device_id)
    .bind(&status)
    .bind(&status)
    .bind(&search)
    .bind(&search)
    .bind(&search)
    .bind(&search)
    .bind(limit)
    .bind(offset)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(PaginatedInboundMessages {
        items,
        total,
        limit,
        offset,
    }))
}

pub async fn retry_inbound_webhook(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
    Path(id): Path<i64>,
) -> AppResult<Json<InboundMessage>> {
    require_master(&auth)?;
    let row: InboundMessage = sqlx::query_as("SELECT * FROM inbound_messages WHERE id = ?")
        .bind(id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Pesan masuk #{id} tidak ditemukan")))?;

    let dev = ensure_device_exists(&state.pool, &row.device_id).await?;
    if dev.webhook_url.trim().is_empty() {
        return Err(AppError::BadRequest(
            "Webhook URL belum diatur untuk perangkat penerima ini".to_string(),
        ));
    }

    let settings = db::get_settings(&state.pool).await?;
    let now_str = Utc::now().to_rfc3339();
    let res = crate::webhook::send_webhook_once(
        crate::webhook::http_client(),
        settings.webhook_timeout_sec,
        &dev.id,
        &dev.webhook_url,
        &dev.webhook_api_key,
        &dev.webhook_secret,
        "message.received",
        &row.payload_json,
    )
    .await;

    let updated = match res {
        Ok(code) => {
            sqlx::query_as::<_, InboundMessage>(
                r#"
                UPDATE inbound_messages
                SET webhook_status = 'delivered',
                    webhook_attempts = webhook_attempts + 1,
                    webhook_http_status = ?,
                    webhook_error = NULL,
                    delivered_at = ?
                WHERE id = ?
                RETURNING *
                "#,
            )
            .bind(code as i64)
            .bind(&now_str)
            .bind(id)
            .fetch_one(&state.pool)
            .await?
        }
        Err((code_opt, err_msg)) => {
            sqlx::query_as::<_, InboundMessage>(
                r#"
                UPDATE inbound_messages
                SET webhook_status = 'failed',
                    webhook_attempts = webhook_attempts + 1,
                    webhook_http_status = ?,
                    webhook_error = ?
                WHERE id = ?
                RETURNING *
                "#,
            )
            .bind(code_opt.map(|c| c as i64))
            .bind(&err_msg)
            .bind(id)
            .fetch_one(&state.pool)
            .await?
        }
    };

    state.emit(LiveEvent::InboundReceived {
        inbound: updated.clone(),
    });
    Ok(Json(updated))
}

pub async fn enqueue_message(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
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
                ensure_message_scope(&auth, &existing)?;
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

    Ok((StatusCode::CREATED, Json(inserted)))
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
    Extension(auth): Extension<AuthContext>,
    Query(q): Query<MessageFilterQuery>,
) -> AppResult<Json<PaginatedMessages>> {
    let scoped_dev = match &auth.role {
        AuthRole::Master => None,
        AuthRole::DeviceScoped(did) => Some(did.clone()),
    };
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
        WHERE (? IS NULL OR requested_device_id = ? OR device_id_used = ?)
          AND (? IS NULL OR status = ?)
          AND (? IS NULL OR campaign_id = ?)
          AND (? IS NULL OR recipient LIKE ? OR template_text LIKE ? OR COALESCE(rendered_text, '') LIKE ?)
        "#,
    )
    .bind(&scoped_dev)
    .bind(&scoped_dev)
    .bind(&scoped_dev)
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
        WHERE (? IS NULL OR requested_device_id = ? OR device_id_used = ?)
          AND (? IS NULL OR status = ?)
          AND (? IS NULL OR campaign_id = ?)
          AND (? IS NULL OR recipient LIKE ? OR template_text LIKE ? OR COALESCE(rendered_text, '') LIKE ?)
        ORDER BY id DESC
        LIMIT ? OFFSET ?
        "#,
    )
    .bind(&scoped_dev)
    .bind(&scoped_dev)
    .bind(&scoped_dev)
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
    Extension(auth): Extension<AuthContext>,
    Path(id): Path<i64>,
) -> AppResult<Json<Message>> {
    let msg = db::get_message_by_id(&state.pool, id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Pesan #{id} tidak ditemukan")))?;
    ensure_message_scope(&auth, &msg)?;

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
    Extension(auth): Extension<AuthContext>,
    Path(id): Path<i64>,
) -> AppResult<Json<Message>> {
    let msg = db::get_message_by_id(&state.pool, id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Pesan #{id} tidak ditemukan")))?;
    ensure_message_scope(&auth, &msg)?;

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
    Extension(auth): Extension<AuthContext>,
    Path(id): Path<i64>,
) -> AppResult<StatusCode> {
    let msg = db::get_message_by_id(&state.pool, id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Pesan #{id} tidak ditemukan")))?;
    ensure_message_scope(&auth, &msg)?;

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

pub async fn pause_queue(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Json<Value>> {
    require_master(&auth)?;
    set_queue_paused(&state, true).await?;
    Ok(Json(json!({ "queue_paused": true })))
}

pub async fn resume_queue(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Json<Value>> {
    require_master(&auth)?;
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

pub async fn retry_all_failed(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Json<Value>> {
    require_master(&auth)?;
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

pub async fn clear_finished_messages(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Json<Value>> {
    require_master(&auth)?;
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
) -> AppResult<Json<Vec<Campaign>>> {
    let scoped_dev = match &auth.role {
        AuthRole::Master => None,
        AuthRole::DeviceScoped(did) => Some(did.clone()),
    };
    let rows = sqlx::query_as::<_, Campaign>(
        "SELECT * FROM campaigns WHERE (? IS NULL OR requested_device_id = ?) ORDER BY created_at DESC LIMIT 100",
    )
    .bind(&scoped_dev)
    .bind(&scoped_dev)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows))
}

pub async fn pause_campaign(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
    Path(id): Path<String>,
) -> AppResult<Json<Campaign>> {
    require_master(&auth)?;
    update_campaign_status(&state, &id, "paused").await
}

pub async fn resume_campaign(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
    Path(id): Path<String>,
) -> AppResult<Json<Campaign>> {
    require_master(&auth)?;
    update_campaign_status(&state, &id, "running").await
}

pub async fn cancel_campaign(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
    Path(id): Path<String>,
) -> AppResult<Json<Campaign>> {
    require_master(&auth)?;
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
    Extension(auth): Extension<AuthContext>,
    Path(id): Path<String>,
) -> AppResult<StatusCode> {
    require_master(&auth)?;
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

pub async fn list_logs(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Json<Vec<ActivityLog>>> {
    require_master(&auth)?;
    let rows = sqlx::query_as::<_, ActivityLog>(
        "SELECT * FROM activity_logs ORDER BY id DESC LIMIT 100",
    )
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows))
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
        AuthRole::Master => Ok((resolved, raw_auto_failover)),
        AuthRole::DeviceScoped(scoped_id) => {
            if let Some(ref req_dev) = resolved
                && req_dev != scoped_id
            {
                return Err(AppError::Forbidden(format!(
                    "Device API Key terkunci pada perangkat '{scoped_id}' dan tidak boleh memakai '{req_dev}'"
                )));
            }
            Ok((Some(scoped_id.clone()), false))
        }
    }
}

fn ensure_message_scope(auth: &AuthContext, msg: &Message) -> AppResult<()> {
    match &auth.role {
        AuthRole::Master => Ok(()),
        AuthRole::DeviceScoped(scoped_id) => {
            let owned = msg.requested_device_id.as_deref() == Some(scoped_id.as_str())
                || msg.device_id_used.as_deref() == Some(scoped_id.as_str());
            if owned {
                Ok(())
            } else {
                Err(AppError::Forbidden(
                    "Pesan ini bukan milik perangkat terkait Device API Key".to_string(),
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
