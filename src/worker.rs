use crate::anti_ban::{
    check_active_hours, compute_batch_cooldown_sec, compute_send_delay_ms, current_date_in_tz,
    render_message,
};
use crate::db;
use crate::gowa::{GowaClient, GowaSendError};
use crate::models::{Device, LiveEvent, Message, Settings, WorkerSnapshot};
use chrono::{DateTime, Duration, Utc};
use rand::Rng;
use rand::SeedableRng;
use rand::rngs::StdRng;
use sqlx::SqlitePool;
use std::collections::HashMap;
use std::sync::Arc;
use tokio::sync::{Notify, RwLock, broadcast};
use tracing::{error, info, warn};

/// Shared runtime coordination state between HTTP handlers and the background queue dispatcher.
#[derive(Clone)]
pub struct AppState {
    pub pool: SqlitePool,
    pub gowa: GowaClient,
    pub wake: Arc<Notify>,
    pub events_tx: broadcast::Sender<LiveEvent>,
    pub worker_snapshot: Arc<RwLock<WorkerSnapshot>>,
}

impl AppState {
    pub fn new(pool: SqlitePool, gowa: GowaClient) -> Self {
        let (events_tx, _) = broadcast::channel(256);
        let worker_snapshot = Arc::new(RwLock::new(WorkerSnapshot {
            state: "starting".to_string(),
            detail: "Menginisialisasi dispatcher".to_string(),
            next_action_at: None,
            within_active_hours: true,
            queue_paused: false,
        }));

        Self {
            pool,
            gowa,
            wake: Arc::new(Notify::new()),
            events_tx,
            worker_snapshot,
        }
    }

    pub fn notify_worker(&self) {
        self.wake.notify_one();
    }

    pub fn emit(&self, event: LiveEvent) {
        let _ = self.events_tx.send(event);
    }

    pub async fn set_worker_snapshot(&self, snapshot: WorkerSnapshot) {
        {
            let mut guard = self.worker_snapshot.write().await;
            if guard.state == snapshot.state
                && guard.detail == snapshot.detail
                && guard.next_action_at == snapshot.next_action_at
                && guard.within_active_hours == snapshot.within_active_hours
                && guard.queue_paused == snapshot.queue_paused
            {
                return;
            }
            *guard = snapshot.clone();
        }
        self.emit(LiveEvent::WorkerState { worker: snapshot });
    }

    pub async fn log_activity(
        &self,
        level: &str,
        category: &str,
        device_id: Option<&str>,
        message: &str,
        details_json: Option<&str>,
    ) {
        if let Ok(log) =
            db::insert_activity_log(&self.pool, level, category, device_id, message, details_json)
                .await
        {
            self.emit(LiveEvent::ActivityLogged { log });
        }
    }
}

/// Sync GoWA device slots into local `devices` table while preserving anti-ban counters and user toggles.
pub async fn sync_devices_from_gowa(state: &AppState) -> Result<Vec<Device>, String> {
    let settings = db::get_settings(&state.pool)
        .await
        .map_err(|e| e.to_string())?;
    let remote = state.gowa.list_devices(&settings).await?;
    let now = Utc::now();
    let now_str = now.to_rfc3339();
    let today = current_date_in_tz(&settings.timezone, now);

    for dev in &remote {
        let existing: Option<Device> =
            sqlx::query_as("SELECT * FROM devices WHERE id = ?")
                .bind(&dev.id)
                .fetch_optional(&state.pool)
                .await
                .map_err(|e| e.to_string())?;

        if existing.is_some() {
            sqlx::query(
                r#"
                UPDATE devices
                SET phone_number = CASE WHEN ? != '' THEN ? ELSE phone_number END,
                    jid = CASE WHEN ? != '' THEN ? ELSE jid END,
                    label = CASE WHEN label = '' THEN ? ELSE label END,
                    omit_device_header = ?,
                    gowa_state = ?,
                    updated_at = ?
                WHERE id = ?
                "#,
            )
            .bind(&dev.phone_number)
            .bind(&dev.phone_number)
            .bind(&dev.jid)
            .bind(&dev.jid)
            .bind(&dev.label)
            .bind(dev.omit_device_header)
            .bind(&dev.state)
            .bind(&now_str)
            .bind(&dev.id)
            .execute(&state.pool)
            .await
            .map_err(|e| e.to_string())?;
        } else {
            sqlx::query(
                r#"
                INSERT INTO devices (
                    id, label, phone_number, jid, omit_device_header, enabled, gowa_state,
                    sent_today, sent_today_date, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, 1, ?, 0, ?, ?, ?)
                "#,
            )
            .bind(&dev.id)
            .bind(&dev.label)
            .bind(&dev.phone_number)
            .bind(&dev.jid)
            .bind(dev.omit_device_header)
            .bind(&dev.state)
            .bind(&today)
            .bind(&now_str)
            .bind(&now_str)
            .execute(&state.pool)
            .await
            .map_err(|e| e.to_string())?;
        }
    }

    let devices = db::list_devices(&state.pool)
        .await
        .map_err(|e| e.to_string())?;
    state.emit(LiveEvent::DevicesChanged);
    Ok(devices)
}

/// Long-running intelligent queue dispatcher task.
pub async fn run_dispatcher(state: AppState) {
    info!("al-blaster smart dispatcher started");
    let mut rng = StdRng::from_entropy();
    let mut initial_sync_attempted = false;

    loop {
        if let Err(err) = dispatch_iteration(&state, &mut rng, &mut initial_sync_attempted).await {
            error!("Dispatcher loop error: {err}");
            tokio::time::sleep(std::time::Duration::from_secs(3)).await;
        }
    }
}

async fn dispatch_iteration(
    state: &AppState,
    rng: &mut StdRng,
    initial_sync_attempted: &mut bool,
) -> Result<(), String> {
    let settings = db::get_settings(&state.pool)
        .await
        .map_err(|e| e.to_string())?;
    let now = Utc::now();
    let today = current_date_in_tz(&settings.timezone, now);

    rollover_daily_counters(&state.pool, &today, now).await?;

    let hours = check_active_hours(
        settings.active_hours_enabled,
        &settings.active_hour_start,
        &settings.active_hour_end,
        &settings.timezone,
        now,
    );

    if settings.queue_paused {
        state
            .set_worker_snapshot(WorkerSnapshot {
                state: "paused".to_string(),
                detail: "Antrian pengiriman sedang dijeda".to_string(),
                next_action_at: None,
                within_active_hours: hours.is_open,
                queue_paused: true,
            })
            .await;
        wait_or_wake(&state.wake, std::time::Duration::from_secs(15)).await;
        return Ok(());
    }

    if !*initial_sync_attempted {
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM devices")
            .fetch_one(&state.pool)
            .await
            .map_err(|e| e.to_string())?;
        *initial_sync_attempted = true;
        if count == 0 {
            let _ = sync_devices_from_gowa(state).await;
        }
    }

    let now_str = now.to_rfc3339();
    let candidates: Vec<Message> = sqlx::query_as(
        r#"
        SELECT m.*
        FROM messages m
        LEFT JOIN campaigns c ON c.id = m.campaign_id
        WHERE m.status = 'queued'
          AND (m.scheduled_at IS NULL OR m.scheduled_at <= ?)
          AND (m.next_retry_at IS NULL OR m.next_retry_at <= ?)
          AND (m.campaign_id IS NULL OR c.status = 'running')
        ORDER BY m.priority DESC, COALESCE(m.scheduled_at, m.created_at) ASC, m.id ASC
        LIMIT 50
        "#,
    )
    .bind(&now_str)
    .bind(&now_str)
    .fetch_all(&state.pool)
    .await
    .map_err(|e| e.to_string())?;

    if candidates.is_empty() {
        let next_scheduled: Option<String> = sqlx::query_scalar(
            r#"
            SELECT MIN(COALESCE(m.next_retry_at, m.scheduled_at))
            FROM messages m
            LEFT JOIN campaigns c ON c.id = m.campaign_id
            WHERE m.status = 'queued'
              AND (m.campaign_id IS NULL OR c.status = 'running')
            "#,
        )
        .fetch_one(&state.pool)
        .await
        .map_err(|e| e.to_string())?;

        let (detail, sleep_sec) = match next_scheduled {
            Some(ref ts) => {
                let secs = parse_utc(ts)
                    .map(|dt| (dt - now).num_seconds().clamp(1, 15) as u64)
                    .unwrap_or(5);
                ("Menunggu jadwal kirim / waktu retry berikutnya".to_string(), secs)
            }
            None => ("Antrian kosong — siap menerima pesan".to_string(), 15),
        };

        state
            .set_worker_snapshot(WorkerSnapshot {
                state: "idle".to_string(),
                detail,
                next_action_at: next_scheduled,
                within_active_hours: hours.is_open,
                queue_paused: false,
            })
            .await;

        wait_or_wake(&state.wake, std::time::Duration::from_secs(sleep_sec)).await;
        return Ok(());
    }

    // Filter messages allowed right now based on active hours
    let hour_eligible: Vec<Message> = candidates
        .into_iter()
        .filter(|m| {
            hours.is_open
                || m.bypass_active_hours
                || (settings.high_priority_bypass_hours && m.priority >= 10)
        })
        .collect();

    if hour_eligible.is_empty() {
        let next_open_str = hours.next_open_at.map(|d| d.to_rfc3339());
        let wait_secs = hours
            .next_open_at
            .map(|d| (d - now).num_seconds().clamp(1, 30) as u64)
            .unwrap_or(15);

        state
            .set_worker_snapshot(WorkerSnapshot {
                state: "outside_active_hours".to_string(),
                detail: format!(
                    "Di luar jam kirim aktif ({}-{} {})",
                    settings.active_hour_start, settings.active_hour_end, settings.timezone
                ),
                next_action_at: next_open_str,
                within_active_hours: false,
                queue_paused: false,
            })
            .await;

        wait_or_wake(&state.wake, std::time::Duration::from_secs(wait_secs)).await;
        return Ok(());
    }

    let devices = db::list_devices(&state.pool)
        .await
        .map_err(|e| e.to_string())?;

    if let Some((msg, device)) = pick_message_and_device(&hour_eligible, &devices, &settings, now) {
        process_selected_job(state, &settings, msg, device, rng).await?;
        return Ok(());
    }

    // No healthy/unthrottled device available right now; describe why and sleep briefly.
    let (wait_state, detail, next_at, sleep_secs) =
        diagnose_device_wait(&devices, &settings, now);
    state
        .set_worker_snapshot(WorkerSnapshot {
            state: wait_state,
            detail,
            next_action_at: next_at,
            within_active_hours: hours.is_open,
            queue_paused: false,
        })
        .await;

    wait_or_wake(&state.wake, std::time::Duration::from_secs(sleep_secs)).await;
    Ok(())
}

async fn rollover_daily_counters(
    pool: &SqlitePool,
    today: &str,
    now: DateTime<Utc>,
) -> Result<(), String> {
    let now_str = now.to_rfc3339();
    sqlx::query(
        r#"
        UPDATE devices
        SET sent_today = 0,
            sent_today_date = ?,
            batch_sent_count = 0,
            updated_at = ?
        WHERE sent_today_date != ?
        "#,
    )
    .bind(today)
    .bind(&now_str)
    .bind(today)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn is_device_available(dev: &Device, settings: &Settings, now: DateTime<Utc>) -> bool {
    if !dev.enabled {
        return false;
    }
    if dev.gowa_state == "disconnected" {
        return false;
    }
    if let Some(ref until) = dev.timelock_until {
        if parse_utc(until).is_some_and(|dt| dt > now) {
            return false;
        }
    }
    if let Some(ref until) = dev.cooldown_until {
        if parse_utc(until).is_some_and(|dt| dt > now) {
            return false;
        }
    }
    let cap = dev
        .daily_limit_override
        .unwrap_or(settings.daily_limit_per_device);
    if cap > 0 && dev.sent_today >= cap {
        return false;
    }
    true
}

fn pick_message_and_device(
    messages: &[Message],
    devices: &[Device],
    settings: &Settings,
    now: DateTime<Utc>,
) -> Option<(Message, Device)> {
    let mut ready_devices: Vec<&Device> = devices
        .iter()
        .filter(|d| is_device_available(d, settings, now))
        .collect();

    // Load-balance across healthy devices by fewest sent today, then oldest last_sent_at.
    ready_devices.sort_by(|a, b| {
        a.sent_today
            .cmp(&b.sent_today)
            .then_with(|| a.last_sent_at.cmp(&b.last_sent_at))
    });

    if ready_devices.is_empty() {
        return None;
    }

    for msg in messages {
        if let Some(ref req_id) = msg.requested_device_id {
            if let Some(dev) = ready_devices.iter().find(|d| &d.id == req_id) {
                return Some((msg.clone(), (*dev).clone()));
            }
        } else if let Some(dev) = ready_devices.first() {
            return Some((msg.clone(), (*dev).clone()));
        }
    }

    None
}

fn diagnose_device_wait(
    devices: &[Device],
    settings: &Settings,
    now: DateTime<Utc>,
) -> (String, String, Option<String>, u64) {
    let enabled: Vec<&Device> = devices.iter().filter(|d| d.enabled).collect();
    if enabled.is_empty() {
        return (
            "no_healthy_device".to_string(),
            "Belum ada perangkat GoWA yang aktif/tersinkron".to_string(),
            None,
            10,
        );
    }

    let earliest_cooldown = enabled
        .iter()
        .filter_map(|d| d.cooldown_until.as_deref().and_then(parse_utc))
        .filter(|dt| *dt > now)
        .min();

    if let Some(dt) = earliest_cooldown {
        let secs = (dt - now).num_seconds().clamp(1, 20) as u64;
        return (
            "cooldown".to_string(),
            "Perangkat sedang dalam jeda batch cooldown anti-ban".to_string(),
            Some(dt.to_rfc3339()),
            secs,
        );
    }

    let earliest_timelock = enabled
        .iter()
        .filter_map(|d| d.timelock_until.as_deref().and_then(parse_utc))
        .filter(|dt| *dt > now)
        .min();

    if let Some(dt) = earliest_timelock {
        let secs = (dt - now).num_seconds().clamp(1, 20) as u64;
        return (
            "cooldown".to_string(),
            "Perangkat dalam jeda pengamanan timelock".to_string(),
            Some(dt.to_rfc3339()),
            secs,
        );
    }

    let all_capped = enabled.iter().all(|d| {
        let cap = d
            .daily_limit_override
            .unwrap_or(settings.daily_limit_per_device);
        cap > 0 && d.sent_today >= cap
    });

    if all_capped {
        return (
            "daily_cap_reached".to_string(),
            "Batas kuota harian seluruh perangkat telah tercapai".to_string(),
            None,
            30,
        );
    }

    (
        "no_healthy_device".to_string(),
        "Semua perangkat aktif sedang terputus di GoWA".to_string(),
        None,
        10,
    )
}

async fn process_selected_job(
    state: &AppState,
    settings: &Settings,
    msg: Message,
    device: Device,
    rng: &mut StdRng,
) -> Result<(), String> {
    let now = Utc::now();

    // Compute smart jitter delay since this device's last send.
    let target_delay_ms = if msg.priority >= 10 {
        // Urgent/OTP still respects a brief anti-burst safety floor.
        compute_send_delay_ms(
            settings.delay_min_ms.min(1500),
            settings.delay_max_ms.min(3000),
            msg.template_text.len(),
            rng,
        )
    } else {
        compute_send_delay_ms(
            settings.delay_min_ms,
            settings.delay_max_ms,
            msg.template_text.len(),
            rng,
        )
    };

    let elapsed_ms = device
        .last_sent_at
        .as_deref()
        .and_then(parse_utc)
        .map(|last| (now - last).num_milliseconds().max(0) as u64)
        .unwrap_or(target_delay_ms);

    if elapsed_ms < target_delay_ms {
        let remaining_ms = target_delay_ms - elapsed_ms;
        let next_send_at = now + Duration::milliseconds(remaining_ms as i64);

        state
            .set_worker_snapshot(WorkerSnapshot {
                state: "waiting_delay".to_string(),
                detail: format!(
                    "Jeda anti-ban {:.1} dtk sebelum kirim ke {}",
                    (remaining_ms as f64) / 1000.0,
                    msg.recipient
                ),
                next_action_at: Some(next_send_at.to_rfc3339()),
                within_active_hours: true,
                queue_paused: false,
            })
            .await;

        let woken = wait_or_wake(&state.wake, std::time::Duration::from_millis(remaining_ms)).await;
        if woken {
            // Re-evaluate priority/pause/cancellations if woken early.
            let latest = db::get_settings(&state.pool)
                .await
                .map_err(|e| e.to_string())?;
            if latest.queue_paused {
                return Ok(());
            }
        }
    }

    // Atomically claim the message so cancellations/edits during delay are respected.
    let claim_time = Utc::now().to_rfc3339();
    let claimed = sqlx::query(
        r#"
        UPDATE messages
        SET status = 'processing',
            attempts = attempts + 1,
            updated_at = ?
        WHERE id = ? AND status = 'queued'
        "#,
    )
    .bind(&claim_time)
    .bind(msg.id)
    .execute(&state.pool)
    .await
    .map_err(|e| e.to_string())?;

    if claimed.rows_affected() == 0 {
        return Ok(());
    }

    let variables: HashMap<String, String> =
        serde_json::from_str(&msg.variables_json).unwrap_or_default();
    let rendered = render_message(&msg.template_text, &variables, rng);

    sqlx::query("UPDATE messages SET rendered_text = ?, updated_at = ? WHERE id = ?")
        .bind(&rendered)
        .bind(&claim_time)
        .bind(msg.id)
        .execute(&state.pool)
        .await
        .map_err(|e| e.to_string())?;

    state.emit(LiveEvent::MessageUpdated {
        message_id: msg.id,
        status: "processing".to_string(),
    });

    state
        .set_worker_snapshot(WorkerSnapshot {
            state: "sending".to_string(),
            detail: format!("Mengirim pesan #{} ke {} via {}", msg.id, msg.recipient, device.label),
            next_action_at: None,
            within_active_hours: true,
            queue_paused: false,
        })
        .await;

    let gowa_device_header = if device.omit_device_header {
        None
    } else {
        Some(device.id.as_str())
    };

    // Optional pre-flight WhatsApp registration check
    if settings.check_number_before_send && !msg.recipient.contains('@') {
        if let Ok(false) = state
            .gowa
            .check_number(settings, gowa_device_header, &msg.recipient)
            .await
        {
            let finish_time = Utc::now().to_rfc3339();
            sqlx::query(
                r#"
                UPDATE messages
                SET status = 'skipped',
                    last_error = 'Nomor tidak terdaftar di WhatsApp',
                    updated_at = ?
                WHERE id = ?
                "#,
            )
            .bind(&finish_time)
            .bind(msg.id)
            .execute(&state.pool)
            .await
            .map_err(|e| e.to_string())?;

            if let Some(ref cid) = msg.campaign_id {
                let _ = db::refresh_campaign_counters(&state.pool, cid).await;
            }
            state
                .log_activity(
                    "warn",
                    "antiban",
                    Some(&device.id),
                    &format!("Pesan #{} dilewati: {} tidak terdaftar di WhatsApp", msg.id, msg.recipient),
                    None,
                )
                .await;
            state.emit(LiveEvent::MessageUpdated {
                message_id: msg.id,
                status: "skipped".to_string(),
            });
            state.emit(LiveEvent::QueueChanged);
            return Ok(());
        }
    }

    // Optional human typing presence indicator
    if settings.simulate_typing && msg.recipient != "status@broadcast" {
        state
            .gowa
            .send_typing_presence(settings, gowa_device_header, &msg.recipient, "start")
            .await;
        let typing_ms = rng.gen_range(1000..=2400);
        tokio::time::sleep(std::time::Duration::from_millis(typing_ms)).await;
        state
            .gowa
            .send_typing_presence(settings, gowa_device_header, &msg.recipient, "stop")
            .await;
    }

    let send_res = state
        .gowa
        .send_message(
            settings,
            gowa_device_header,
            &msg.recipient,
            &msg.message_type,
            &rendered,
            &msg.media_url,
        )
        .await;

    let done_at = Utc::now();
    let done_str = done_at.to_rfc3339();

    match send_res {
        Ok(ok) => {
            sqlx::query(
                r#"
                UPDATE messages
                SET status = 'sent',
                    device_id_used = ?,
                    gowa_message_id = ?,
                    last_error = NULL,
                    sent_at = ?,
                    updated_at = ?
                WHERE id = ?
                "#,
            )
            .bind(&device.id)
            .bind(&ok.message_id)
            .bind(&done_str)
            .bind(&done_str)
            .bind(msg.id)
            .execute(&state.pool)
            .await
            .map_err(|e| e.to_string())?;

            let next_batch_count = device.batch_sent_count + 1;
            let enter_cooldown =
                settings.batch_size > 0 && next_batch_count >= settings.batch_size;

            let (final_batch_count, cooldown_until_str) = if enter_cooldown {
                let cd_sec = compute_batch_cooldown_sec(
                    settings.batch_cooldown_min_sec,
                    settings.batch_cooldown_max_sec,
                    rng,
                );
                let cd_at = (done_at + Duration::seconds(cd_sec)).to_rfc3339();
                state
                    .log_activity(
                        "info",
                        "antiban",
                        Some(&device.id),
                        &format!(
                            "Batch cooldown aktif untuk {} ({} pesan terkirim, istirahat {} detik)",
                            device.label, next_batch_count, cd_sec
                        ),
                        None,
                    )
                    .await;
                (0, Some(cd_at))
            } else {
                (next_batch_count, None)
            };

            sqlx::query(
                r#"
                UPDATE devices
                SET sent_today = sent_today + 1,
                    batch_sent_count = ?,
                    consecutive_errors = 0,
                    gowa_state = CASE WHEN gowa_state = 'unknown' THEN 'logged_in' ELSE gowa_state END,
                    last_sent_at = ?,
                    cooldown_until = COALESCE(?, cooldown_until),
                    last_error = NULL,
                    updated_at = ?
                WHERE id = ?
                "#,
            )
            .bind(final_batch_count)
            .bind(&done_str)
            .bind(&cooldown_until_str)
            .bind(&done_str)
            .bind(&device.id)
            .execute(&state.pool)
            .await
            .map_err(|e| e.to_string())?;

            if let Some(ref cid) = msg.campaign_id {
                let _ = db::refresh_campaign_counters(&state.pool, cid).await;
            }

            state.emit(LiveEvent::MessageUpdated {
                message_id: msg.id,
                status: "sent".to_string(),
            });
            state.emit(LiveEvent::QueueChanged);
            state.emit(LiveEvent::DevicesChanged);
        }
        Err(err) => {
            handle_send_error(state, settings, &msg, &device, err, rng, done_at).await?;
        }
    }

    Ok(())
}

async fn handle_send_error(
    state: &AppState,
    settings: &Settings,
    msg: &Message,
    device: &Device,
    err: GowaSendError,
    rng: &mut StdRng,
    now: DateTime<Utc>,
) -> Result<(), String> {
    let now_str = now.to_rfc3339();
    let err_msg = err.to_string();
    let current_attempts = msg.attempts + 1;

    match err {
        GowaSendError::RateLimitedOrTimelock(_) => {
            let timelock_until = (now + Duration::minutes(15)).to_rfc3339();
            sqlx::query(
                r#"
                UPDATE devices
                SET timelock_until = ?,
                    consecutive_errors = consecutive_errors + 1,
                    last_error = ?,
                    updated_at = ?
                WHERE id = ?
                "#,
            )
            .bind(&timelock_until)
            .bind(&err_msg)
            .bind(&now_str)
            .bind(&device.id)
            .execute(&state.pool)
            .await
            .map_err(|e| e.to_string())?;

            let retry_at = (now + Duration::seconds(45)).to_rfc3339();
            sqlx::query(
                r#"
                UPDATE messages
                SET status = 'queued',
                    attempts = MAX(0, attempts - 1),
                    next_retry_at = ?,
                    last_error = ?,
                    updated_at = ?
                WHERE id = ?
                "#,
            )
            .bind(&retry_at)
            .bind(&err_msg)
            .bind(&now_str)
            .bind(msg.id)
            .execute(&state.pool)
            .await
            .map_err(|e| e.to_string())?;

            warn!("Device {} hit rate limit/timelock: {}", device.id, err_msg);
            state
                .log_activity(
                    "warn",
                    "antiban",
                    Some(&device.id),
                    &format!(
                        "Device {} terkena rate limit/timelock — jeda pengamanan 15 menit",
                        device.label
                    ),
                    None,
                )
                .await;
        }
        GowaSendError::DeviceDisconnected(_) => {
            sqlx::query(
                r#"
                UPDATE devices
                SET gowa_state = 'disconnected',
                    consecutive_errors = consecutive_errors + 1,
                    last_error = ?,
                    updated_at = ?
                WHERE id = ?
                "#,
            )
            .bind(&err_msg)
            .bind(&now_str)
            .bind(&device.id)
            .execute(&state.pool)
            .await
            .map_err(|e| e.to_string())?;

            let retry_at = (now + Duration::seconds(15)).to_rfc3339();
            sqlx::query(
                r#"
                UPDATE messages
                SET status = 'queued',
                    attempts = MAX(0, attempts - 1),
                    next_retry_at = ?,
                    last_error = ?,
                    updated_at = ?
                WHERE id = ?
                "#,
            )
            .bind(&retry_at)
            .bind(&err_msg)
            .bind(&now_str)
            .bind(msg.id)
            .execute(&state.pool)
            .await
            .map_err(|e| e.to_string())?;

            state
                .log_activity(
                    "error",
                    "gowa",
                    Some(&device.id),
                    &format!("Device {} terputus di GoWA: {}", device.label, err_msg),
                    None,
                )
                .await;
        }
        GowaSendError::Unauthorized(_) => {
            sqlx::query("UPDATE settings SET queue_paused = 1, updated_at = ? WHERE id = 1")
                .bind(&now_str)
                .execute(&state.pool)
                .await
                .map_err(|e| e.to_string())?;

            sqlx::query(
                r#"
                UPDATE messages
                SET status = 'queued',
                    attempts = MAX(0, attempts - 1),
                    last_error = ?,
                    updated_at = ?
                WHERE id = ?
                "#,
            )
            .bind(&err_msg)
            .bind(&now_str)
            .bind(msg.id)
            .execute(&state.pool)
            .await
            .map_err(|e| e.to_string())?;

            state
                .log_activity(
                    "error",
                    "gowa",
                    Some(&device.id),
                    "Autentikasi Basic Auth ke GoWA gagal — antrian dijeda otomatis",
                    None,
                )
                .await;
        }
        GowaSendError::InvalidPayload(_) => {
            sqlx::query(
                r#"
                UPDATE messages
                SET status = 'failed',
                    last_error = ?,
                    updated_at = ?
                WHERE id = ?
                "#,
            )
            .bind(&err_msg)
            .bind(&now_str)
            .bind(msg.id)
            .execute(&state.pool)
            .await
            .map_err(|e| e.to_string())?;

            if let Some(ref cid) = msg.campaign_id {
                let _ = db::refresh_campaign_counters(&state.pool, cid).await;
            }
            state
                .log_activity(
                    "error",
                    "worker",
                    Some(&device.id),
                    &format!("Pesan #{} gagal permanen: {}", msg.id, err_msg),
                    None,
                )
                .await;
        }
        GowaSendError::Transient(_) => {
            let new_err_count = device.consecutive_errors + 1;
            let should_cooldown = settings.auto_pause_error_threshold > 0
                && new_err_count >= settings.auto_pause_error_threshold;
            let cooldown_until = if should_cooldown {
                Some((now + Duration::minutes(5)).to_rfc3339())
            } else {
                None
            };

            sqlx::query(
                r#"
                UPDATE devices
                SET consecutive_errors = ?,
                    cooldown_until = COALESCE(?, cooldown_until),
                    last_error = ?,
                    updated_at = ?
                WHERE id = ?
                "#,
            )
            .bind(new_err_count)
            .bind(&cooldown_until)
            .bind(&err_msg)
            .bind(&now_str)
            .bind(&device.id)
            .execute(&state.pool)
            .await
            .map_err(|e| e.to_string())?;

            if should_cooldown {
                state
                    .log_activity(
                        "warn",
                        "antiban",
                        Some(&device.id),
                        &format!(
                            "Auto-cooldown 5 menit untuk {} setelah {} error beruntun",
                            device.label, new_err_count
                        ),
                        None,
                    )
                    .await;
            }

            if current_attempts < msg.max_attempts {
                let base_backoff = 20_i64 * (1_i64 << (current_attempts.min(5) as u32));
                let jitter = rng.gen_range(2..=15);
                let retry_at = (now + Duration::seconds(base_backoff + jitter)).to_rfc3339();

                sqlx::query(
                    r#"
                    UPDATE messages
                    SET status = 'queued',
                        next_retry_at = ?,
                        last_error = ?,
                        updated_at = ?
                    WHERE id = ?
                    "#,
                )
                .bind(&retry_at)
                .bind(&err_msg)
                .bind(&now_str)
                .bind(msg.id)
                .execute(&state.pool)
                .await
                .map_err(|e| e.to_string())?;

                state
                    .log_activity(
                        "warn",
                        "worker",
                        Some(&device.id),
                        &format!(
                            "Pesan #{} gagal (percobaan {}/{}), retry dalam {} dtk",
                            msg.id, current_attempts, msg.max_attempts, base_backoff + jitter
                        ),
                        None,
                    )
                    .await;
            } else {
                sqlx::query(
                    r#"
                    UPDATE messages
                    SET status = 'failed',
                        last_error = ?,
                        updated_at = ?
                    WHERE id = ?
                    "#,
                )
                .bind(&err_msg)
                .bind(&now_str)
                .bind(msg.id)
                .execute(&state.pool)
                .await
                .map_err(|e| e.to_string())?;

                if let Some(ref cid) = msg.campaign_id {
                    let _ = db::refresh_campaign_counters(&state.pool, cid).await;
                }
                state
                    .log_activity(
                        "error",
                        "worker",
                        Some(&device.id),
                        &format!("Pesan #{} gagal setelah {} percobaan: {}", msg.id, current_attempts, err_msg),
                        None,
                    )
                    .await;
            }
        }
    }

    state.emit(LiveEvent::MessageUpdated {
        message_id: msg.id,
        status: "updated".to_string(),
    });
    state.emit(LiveEvent::QueueChanged);
    state.emit(LiveEvent::DevicesChanged);
    Ok(())
}

fn parse_utc(s: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(s)
        .ok()
        .map(|d| d.with_timezone(&Utc))
}

async fn wait_or_wake(notify: &Notify, duration: std::time::Duration) -> bool {
    tokio::select! {
        _ = notify.notified() => true,
        _ = tokio::time::sleep(duration) => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::AppConfig;
    use axum::{Router, extract::State as AxumState, http::HeaderMap, routing::{get, post}};
    use serde_json::{Value, json};
    use tokio::net::TcpListener;
    use tokio::sync::Mutex;

    #[derive(Clone, Default)]
    struct MockGowaStore {
        sent: Arc<Mutex<Vec<(String, String, String)>>>,
    }

    async fn mock_devices() -> axum::Json<Value> {
        axum::Json(json!({
            "code": "SUCCESS",
            "results": [
                { "id": "dev-a", "phone_number": "628111", "display_name": "Device A", "state": "logged_in", "jid": "628111@s.whatsapp.net" },
                { "id": "dev-b", "phone_number": "628222", "display_name": "Device B", "state": "logged_in", "jid": "628222@s.whatsapp.net" }
            ]
        }))
    }

    async fn mock_send(
        AxumState(store): AxumState<MockGowaStore>,
        headers: HeaderMap,
        axum::Json(payload): axum::Json<Value>,
    ) -> axum::Json<Value> {
        let dev = headers
            .get("x-device-id")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("unknown")
            .to_string();
        let phone = payload["phone"].as_str().unwrap_or("").to_string();
        let msg = payload["message"].as_str().unwrap_or("").to_string();
        let mut guard = store.sent.lock().await;
        let idx = guard.len() + 1;
        guard.push((dev, phone, msg));
        axum::Json(json!({
            "code": "SUCCESS",
            "results": { "message_id": format!("GOWA-{idx}"), "status": "Message sent" }
        }))
    }

    #[tokio::test]
    async fn dispatcher_delivers_and_load_balances_via_mock_gowa() {
        let store = MockGowaStore::default();
        let mock_router = Router::new()
            .route("/devices", get(mock_devices))
            .route("/send/message", post(mock_send))
            .with_state(store.clone());

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, mock_router).await;
        });

        let cfg = AppConfig {
            host: "127.0.0.1".to_string(),
            port: 0,
            database_url: "sqlite::memory:".to_string(),
            initial_api_key: String::new(),
            initial_gowa_base_url: format!("http://{addr}"),
            initial_gowa_username: String::new(),
            initial_gowa_password: String::new(),
            initial_gowa_default_device_id: String::new(),
            initial_webhook_secret: String::new(),
        };
        let pool = db::init_pool(&cfg).await.unwrap();
        sqlx::query(
            "UPDATE settings SET delay_min_ms = 500, delay_max_ms = 500, batch_size = 5, active_hours_enabled = 0, simulate_typing = 0 WHERE id = 1",
        )
        .execute(&pool)
        .await
        .unwrap();

        let state = AppState::new(pool.clone(), GowaClient::new());
        let devs = sync_devices_from_gowa(&state).await.unwrap();
        assert_eq!(devs.len(), 2);

        let now = Utc::now().to_rfc3339();
        for (i, name) in ["Andi", "Budi", "Citra"].iter().enumerate() {
            let vars = json!({ "name": name }).to_string();
            sqlx::query(
                r#"
                INSERT INTO messages (
                    uuid, recipient, raw_recipient, message_type, template_text,
                    variables_json, priority, status, max_attempts, created_at, updated_at
                ) VALUES (?, ?, ?, 'text', '{Halo|Hai} {{name}}', ?, 0, 'queued', 3, ?, ?)
                "#,
            )
            .bind(format!("uuid-{i}"))
            .bind(format!("62812345678{i}"))
            .bind(format!("0812345678{i}"))
            .bind(vars)
            .bind(&now)
            .bind(&now)
            .execute(&pool)
            .await
            .unwrap();
        }

        let handle = tokio::spawn(run_dispatcher(state.clone()));

        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(6);
        loop {
            let sent_count: i64 =
                sqlx::query_scalar("SELECT COUNT(*) FROM messages WHERE status = 'sent'")
                    .fetch_one(&pool)
                    .await
                    .unwrap();
            if sent_count == 3 {
                break;
            }
            if tokio::time::Instant::now() >= deadline {
                panic!("Dispatcher timed out before sending all 3 messages (sent={sent_count})");
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        handle.abort();

        let recorded = store.sent.lock().await;
        assert_eq!(recorded.len(), 3);
        assert!(recorded.iter().any(|(d, _, _)| d == "dev-a"));
        assert!(recorded.iter().any(|(d, _, _)| d == "dev-b"));
        for (_, _, text) in recorded.iter() {
            assert!(text.starts_with("Halo ") || text.starts_with("Hai "));
            assert!(!text.contains('|'));
            assert!(!text.contains("{{"));
        }
    }

    #[tokio::test]
    async fn idle_dispatch_handles_empty_queue_cleanly() {
        let cfg = AppConfig {
            host: "127.0.0.1".to_string(),
            port: 0,
            database_url: "sqlite::memory:".to_string(),
            initial_api_key: String::new(),
            initial_gowa_base_url: "http://127.0.0.1:9".to_string(),
            initial_gowa_username: String::new(),
            initial_gowa_password: String::new(),
            initial_gowa_default_device_id: String::new(),
            initial_webhook_secret: String::new(),
        };
        let pool = db::init_pool(&cfg).await.unwrap();
        let state = AppState::new(pool, GowaClient::new());
        let mut rng = StdRng::seed_from_u64(1);
        let mut synced = true;

        // Wake the select immediately so the iteration returns right after updating snapshot
        state.notify_worker();
        dispatch_iteration(&state, &mut rng, &mut synced)
            .await
            .expect("empty queue dispatch succeeds");

        let snap = state.worker_snapshot.read().await.clone();
        assert_eq!(snap.state, "idle");
    }
}
