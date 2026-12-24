use crate::anti_ban::{
    check_active_hours, compute_batch_cooldown_sec, compute_send_delay_ms, current_date_in_tz,
    render_message,
};
use crate::db;
use crate::models::{
    Device, LiveEvent, Message, ScheduledMessageRecord, Settings, UpdateStatus, WorkerSnapshot,
};
use crate::wa_gateway::{WaGateway, WaSendError};
use chrono::{DateTime, Duration, Utc};
use rand::Rng;
use rand::SeedableRng;
use rand::rngs::StdRng;
use sqlx::SqlitePool;
use std::collections::HashMap;
use std::sync::Arc;
use tokio::sync::{Notify, RwLock, broadcast, watch};
use tracing::{error, info, warn};

#[derive(Clone, Debug)]
pub struct CachedUpdateCheck {
    pub status: UpdateStatus,
    pub fetched_at: std::time::Instant,
}

/// Shared runtime coordination state between HTTP handlers and the background queue dispatcher.
#[derive(Clone)]
pub struct AppState {
    pub pool: SqlitePool,
    pub wa: Arc<dyn WaGateway>,
    pub wake: Arc<Notify>,
    pub events_tx: broadcast::Sender<LiveEvent>,
    pub worker_snapshot: Arc<RwLock<WorkerSnapshot>>,
    pub shutdown_tx: watch::Sender<bool>,
    pub update_cache: Arc<RwLock<Option<CachedUpdateCheck>>>,
}

impl AppState {
    pub fn with_parts(
        pool: SqlitePool,
        wa: Arc<dyn WaGateway>,
        wake: Arc<Notify>,
        events_tx: broadcast::Sender<LiveEvent>,
    ) -> Self {
        let worker_snapshot = Arc::new(RwLock::new(WorkerSnapshot {
            state: "starting".to_string(),
            detail: "Initializing dispatcher".to_string(),
            next_action_at: None,
            within_active_hours: true,
            queue_paused: false,
        }));
        let (shutdown_tx, _) = watch::channel(false);

        Self {
            pool,
            wa,
            wake,
            events_tx,
            worker_snapshot,
            shutdown_tx,
            update_cache: Arc::new(RwLock::new(None)),
        }
    }

    pub fn subscribe_shutdown(&self) -> watch::Receiver<bool> {
        self.shutdown_tx.subscribe()
    }

    pub fn is_shutting_down(&self) -> bool {
        *self.shutdown_tx.borrow()
    }

    pub fn trigger_shutdown(&self) {
        let _ = self.shutdown_tx.send(true);
        self.wake.notify_waiters();
    }

    #[allow(dead_code)]
    pub fn new(pool: SqlitePool, wa: Arc<dyn WaGateway>) -> Self {
        let (events_tx, _) = broadcast::channel(256);
        Self::with_parts(pool, wa, Arc::new(Notify::new()), events_tx)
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

/// Refresh local `devices` table rows using live runtime states from the built-in WhatsApp gateway.
pub async fn sync_devices_runtime(state: &AppState) -> Result<Vec<Device>, String> {
    let settings = db::get_settings(&state.pool)
        .await
        .map_err(|e| e.to_string())?;
    let runtime = state.wa.list_runtime_states().await;
    let now = Utc::now();
    let now_str = now.to_rfc3339();
    let today = current_date_in_tz(&settings.timezone, now);

    for (id, snap) in &runtime {
        let existing: Option<Device> =
            sqlx::query_as("SELECT * FROM devices WHERE id = ?")
                .bind(id)
                .fetch_optional(&state.pool)
                .await
                .map_err(|e| e.to_string())?;

        if existing.is_some() {
            sqlx::query(
                r#"
                UPDATE devices
                SET phone_number = CASE WHEN ? != '' THEN ? ELSE phone_number END,
                    jid = CASE WHEN ? != '' THEN ? ELSE jid END,
                    gowa_state = ?,
                    updated_at = ?
                WHERE id = ?
                "#,
            )
            .bind(&snap.phone_number)
            .bind(&snap.phone_number)
            .bind(&snap.jid)
            .bind(&snap.jid)
            .bind(&snap.state)
            .bind(&now_str)
            .bind(id)
            .execute(&state.pool)
            .await
            .map_err(|e| e.to_string())?;
        } else {
            sqlx::query(
                r#"
                INSERT INTO devices (
                    id, label, phone_number, jid, omit_device_header, enabled, gowa_state,
                    sent_today, sent_today_date, created_at, updated_at
                ) VALUES (?, ?, ?, ?, 0, 1, ?, 0, ?, ?, ?)
                "#,
            )
            .bind(id)
            .bind(id)
            .bind(&snap.phone_number)
            .bind(&snap.jid)
            .bind(&snap.state)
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
    let mut shutdown_rx = state.subscribe_shutdown();
    let mut last_log_prune = std::time::Instant::now();

    loop {
        if state.is_shutting_down() {
            break;
        }
        if last_log_prune.elapsed() >= std::time::Duration::from_secs(3600) {
            if let Err(err) = db::prune_old_activity_logs(&state.pool).await {
                warn!("Failed to prune old activity logs: {err}");
            }
            last_log_prune = std::time::Instant::now();
        }
        if let Err(err) = dispatch_iteration(&state, &mut rng).await {
            error!("Dispatcher loop error: {err}");
            tokio::select! {
                _ = wait_for_shutdown(&mut shutdown_rx) => break,
                _ = tokio::time::sleep(std::time::Duration::from_secs(3)) => {}
            }
        }
    }
    info!("al-blaster smart dispatcher stopped");
}

async fn dispatch_iteration(state: &AppState, rng: &mut StdRng) -> Result<(), String> {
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
                detail: "Send queue is paused".to_string(),
                next_action_at: None,
                within_active_hours: hours.is_open,
                queue_paused: true,
            })
            .await;
        wait_or_wake(&state, std::time::Duration::from_secs(15)).await;
        return Ok(());
    }

    let promoted = promote_due_scheduled_messages(state, &settings, now).await?;
    if promoted > 0 {
        state.emit(LiveEvent::ScheduledChanged);
        state.emit(LiveEvent::QueueChanged);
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
        let next_msg_scheduled: Option<String> = sqlx::query_scalar(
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

        let next_standalone_scheduled: Option<String> =
            sqlx::query_scalar("SELECT MIN(scheduled_at) FROM scheduled_messages")
                .fetch_one(&state.pool)
                .await
                .map_err(|e| e.to_string())?;

        let next_scheduled = match (next_msg_scheduled, next_standalone_scheduled) {
            (Some(a), Some(b)) => Some(if a <= b { a } else { b }),
            (Some(a), None) => Some(a),
            (None, Some(b)) => Some(b),
            (None, None) => None,
        };

        let (detail, sleep_sec) = match next_scheduled {
            Some(ref ts) => {
                let secs = parse_utc(ts)
                    .map(|dt| (dt - now).num_seconds().clamp(1, 15) as u64)
                    .unwrap_or(5);
                ("Waiting for scheduled send / next retry time".to_string(), secs)
            }
            None => ("Queue is empty — ready to accept messages".to_string(), 15),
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

        wait_or_wake(&state, std::time::Duration::from_secs(sleep_sec)).await;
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
                    "Outside active sending hours ({}-{} {})",
                    settings.active_hour_start, settings.active_hour_end, settings.timezone
                ),
                next_action_at: next_open_str,
                within_active_hours: false,
                queue_paused: false,
            })
            .await;

        wait_or_wake(&state, std::time::Duration::from_secs(wait_secs)).await;
        return Ok(());
    }

    let devices = db::list_devices(&state.pool)
        .await
        .map_err(|e| e.to_string())?;

    if let Some((msg, device, failover_from)) =
        pick_message_and_device(&hour_eligible, &devices, &settings, now)
    {
        if let Some(reason) = failover_from {
            state
                .log_activity(
                    "warn",
                    "antiban",
                    Some(&device.id),
                    &format!(
                        "Auto-failover: message #{} routed to {} because {}",
                        msg.id, device.label, reason
                    ),
                    None,
                )
                .await;
        }
        process_selected_job(state, &settings, msg, device, rng).await?;
        return Ok(());
    }

    // No healthy/unthrottled device available right now; describe why and sleep briefly.
    let (wait_state, detail, next_at, sleep_secs) =
        diagnose_device_wait(&hour_eligible, &devices, &settings, now);
    state
        .set_worker_snapshot(WorkerSnapshot {
            state: wait_state,
            detail,
            next_action_at: next_at,
            within_active_hours: hours.is_open,
            queue_paused: false,
        })
        .await;

    wait_or_wake(&state, std::time::Duration::from_secs(sleep_secs)).await;
    Ok(())
}

async fn promote_due_scheduled_messages(
    state: &AppState,
    settings: &Settings,
    now: DateTime<Utc>,
) -> Result<u64, String> {
    let now_str = now.to_rfc3339();
    let mut tx = state.pool.begin().await.map_err(|e| e.to_string())?;

    let due: Vec<ScheduledMessageRecord> = sqlx::query_as(
        r#"
        SELECT *
        FROM scheduled_messages
        WHERE scheduled_at <= ?
        ORDER BY scheduled_at ASC, id ASC
        LIMIT 50
        "#,
    )
    .bind(&now_str)
    .fetch_all(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;

    if due.is_empty() {
        return Ok(0);
    }

    let mut promoted = 0u64;
    for row in &due {
        let del = sqlx::query("DELETE FROM scheduled_messages WHERE id = ?")
            .bind(row.id)
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
        if del.rows_affected() == 0 {
            continue;
        }

        sqlx::query(
            r#"
            INSERT INTO messages (
                uuid, recipient, raw_recipient, message_type, template_text,
                variables_json, media_url, priority, bypass_active_hours,
                requested_device_id, auto_failover, status, max_attempts,
                scheduled_at, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?)
            "#,
        )
        .bind(&row.uuid)
        .bind(&row.recipient)
        .bind(&row.raw_recipient)
        .bind(&row.message_type)
        .bind(&row.message_text)
        .bind(&row.variables_json)
        .bind(&row.media_url)
        .bind(row.priority)
        .bind(row.bypass_active_hours)
        .bind(&row.requested_device_id)
        .bind(row.auto_failover)
        .bind(settings.max_retries)
        .bind(&row.scheduled_at)
        .bind(&now_str)
        .bind(&now_str)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

        promoted += 1;
    }

    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(promoted)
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

fn sort_devices_deterministically(devices: &[Device]) -> Vec<&Device> {
    let mut ordered: Vec<&Device> = devices.iter().collect();
    ordered.sort_by(|a, b| {
        a.created_at
            .cmp(&b.created_at)
            .then_with(|| a.id.cmp(&b.id))
    });
    ordered
}

fn find_device_in_ordered<'a>(
    ordered_devices: &[&'a Device],
    spec: &str,
    default_country_code: &str,
) -> Option<&'a Device> {
    let spec = spec.trim();
    if spec.is_empty() {
        return None;
    }

    ordered_devices
        .iter()
        .copied()
        .find(|d| d.id == spec)
        .or_else(|| {
            ordered_devices
                .iter()
                .copied()
                .find(|d| db::device_matches_spec(d, spec, default_country_code))
        })
}

fn is_error_cooldown_active(dev: &Device, settings: &Settings, now: DateTime<Utc>) -> bool {
    let in_cooldown = dev
        .cooldown_until
        .as_deref()
        .and_then(parse_utc)
        .is_some_and(|dt| dt > now);
    if !in_cooldown {
        return false;
    }
    if dev.cooldown_reason == "error" {
        return true;
    }
    dev.cooldown_reason.is_empty()
        && settings.auto_pause_error_threshold > 0
        && dev.consecutive_errors >= settings.auto_pause_error_threshold
}

fn device_issue_reason(
    dev: &Device,
    settings: &Settings,
    now: DateTime<Utc>,
) -> Option<&'static str> {
    if !dev.enabled {
        return Some("is disabled");
    }
    if dev.gowa_state == "disconnected" {
        return Some("is disconnected / not connected to WhatsApp");
    }
    if dev
        .timelock_until
        .as_deref()
        .and_then(parse_utc)
        .is_some_and(|dt| dt > now)
    {
        return Some("hit timelock/rate-limit");
    }
    if is_error_cooldown_active(dev, settings, now) {
        return Some("entered auto-cooldown due to consecutive errors");
    }
    let cap = dev
        .daily_limit_override
        .unwrap_or(settings.daily_limit_per_device);
    if cap > 0 && dev.sent_today >= cap {
        return Some("daily quota is exhausted");
    }
    None
}

fn resolve_primary_device<'a>(
    msg: &Message,
    ordered_devices: &[&'a Device],
    settings: &Settings,
) -> Option<&'a Device> {
    if let Some(ref req_spec) = msg.requested_device_id {
        let trimmed = req_spec.trim();
        if !trimmed.is_empty() {
            return find_device_in_ordered(
                ordered_devices,
                trimmed,
                &settings.default_country_code,
            );
        }
    }

    let default_spec = settings.gowa_default_device_id.trim();
    if !default_spec.is_empty() {
        return find_device_in_ordered(
            ordered_devices,
            default_spec,
            &settings.default_country_code,
        );
    }

    ordered_devices.iter().copied().find(|d| d.enabled)
}

fn pick_message_and_device(
    messages: &[Message],
    devices: &[Device],
    settings: &Settings,
    now: DateTime<Utc>,
) -> Option<(Message, Device, Option<String>)> {
    let ordered = sort_devices_deterministically(devices);
    if ordered.is_empty() {
        return None;
    }

    for msg in messages {
        let primary = resolve_primary_device(msg, &ordered, settings);

        if let Some(primary_dev) = primary {
            if is_device_available(primary_dev, settings, now) {
                return Some((msg.clone(), primary_dev.clone(), None));
            }

            if !msg.auto_failover {
                continue;
            }

            let Some(issue) = device_issue_reason(primary_dev, settings, now) else {
                // Only normal anti-ban batch cooldown is active; wait for primary device.
                continue;
            };

            if let Some(fallback_dev) = ordered
                .iter()
                .copied()
                .find(|d| d.id != primary_dev.id && is_device_available(d, settings, now))
            {
                let label = if primary_dev.label.is_empty() {
                    &primary_dev.id
                } else {
                    &primary_dev.label
                };
                return Some((
                    msg.clone(),
                    fallback_dev.clone(),
                    Some(format!("{label} {issue}")),
                ));
            }
        } else if msg.auto_failover {
            let explicit_target = msg
                .requested_device_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .or_else(|| {
                    let s = settings.gowa_default_device_id.trim();
                    if s.is_empty() { None } else { Some(s) }
                });

            if let Some(target_spec) = explicit_target
                && let Some(fallback_dev) = ordered
                    .iter()
                    .copied()
                    .find(|d| is_device_available(d, settings, now))
            {
                return Some((
                    msg.clone(),
                    fallback_dev.clone(),
                    Some(format!("device '{target_spec}' was not found")),
                ));
            }
        }
    }

    None
}

fn diagnose_device_wait(
    messages: &[Message],
    devices: &[Device],
    settings: &Settings,
    now: DateTime<Utc>,
) -> (String, String, Option<String>, u64) {
    let ordered = sort_devices_deterministically(devices);
    if ordered.is_empty() {
        return (
            "no_healthy_device".to_string(),
            "No WhatsApp devices added/enabled yet".to_string(),
            None,
            10,
        );
    }

    if let Some(first_msg) = messages.first() {
        if let Some(primary) = resolve_primary_device(first_msg, &ordered, settings) {
            if !first_msg.auto_failover || device_issue_reason(primary, settings, now).is_none() {
                if let Some(dt) = primary
                    .cooldown_until
                    .as_deref()
                    .and_then(parse_utc)
                    .filter(|dt| *dt > now)
                {
                    let secs = (dt - now).num_seconds().clamp(1, 20) as u64;
                    let kind = if is_error_cooldown_active(primary, settings, now) {
                        "error auto-cooldown"
                    } else {
                        "anti-ban batch cooldown"
                    };
                    return (
                        "cooldown".to_string(),
                        format!("Device {} is in {}", primary.label, kind),
                        Some(dt.to_rfc3339()),
                        secs,
                    );
                }

                if let Some(dt) = primary
                    .timelock_until
                    .as_deref()
                    .and_then(parse_utc)
                    .filter(|dt| *dt > now)
                {
                    let secs = (dt - now).num_seconds().clamp(1, 20) as u64;
                    return (
                        "cooldown".to_string(),
                        format!("Device {} is in timelock safety cooldown", primary.label),
                        Some(dt.to_rfc3339()),
                        secs,
                    );
                }

                let cap = primary
                    .daily_limit_override
                    .unwrap_or(settings.daily_limit_per_device);
                if cap > 0 && primary.sent_today >= cap {
                    return (
                        "daily_cap_reached".to_string(),
                        format!("Daily quota reached for device {}", primary.label),
                        None,
                        30,
                    );
                }

                if !primary.enabled {
                    return (
                        "no_healthy_device".to_string(),
                        format!("Target device {} is currently disabled", primary.label),
                        None,
                        10,
                    );
                }

                if primary.gowa_state == "disconnected" {
                    return (
                        "no_healthy_device".to_string(),
                        format!("Device {} is disconnected from WhatsApp", primary.label),
                        None,
                        10,
                    );
                }
            }
        } else {
            let missing_spec = first_msg
                .requested_device_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .or_else(|| {
                    let s = settings.gowa_default_device_id.trim();
                    if s.is_empty() { None } else { Some(s) }
                });
            if let Some(spec) = missing_spec {
                return (
                    "no_healthy_device".to_string(),
                    format!("Target device '{spec}' not found in device list"),
                    None,
                    10,
                );
            }
        }
    }

    let enabled: Vec<&Device> = devices.iter().filter(|d| d.enabled).collect();
    if enabled.is_empty() {
        return (
            "no_healthy_device".to_string(),
            "No WhatsApp devices added/enabled yet".to_string(),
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
            "Devices are in anti-ban cooldown".to_string(),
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
            "Devices are in timelock safety cooldown".to_string(),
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
            "Daily quota reached across all devices".to_string(),
            None,
            30,
        );
    }

    (
        "no_healthy_device".to_string(),
        "All enabled devices are currently disconnected from WhatsApp".to_string(),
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
                    "Anti-ban delay {:.1}s before sending to {}",
                    (remaining_ms as f64) / 1000.0,
                    msg.recipient
                ),
                next_action_at: Some(next_send_at.to_rfc3339()),
                within_active_hours: true,
                queue_paused: false,
            })
            .await;

        let woken = wait_or_wake(state, std::time::Duration::from_millis(remaining_ms)).await;
        if state.is_shutting_down() {
            return Ok(());
        }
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
    // Render strictly in memory — never persist rendered text to SQLite.
    let rendered = render_message(&msg.template_text, &variables, rng);

    state.emit(LiveEvent::MessageUpdated {
        message_id: msg.id,
        status: "processing".to_string(),
    });

    state
        .set_worker_snapshot(WorkerSnapshot {
            state: "sending".to_string(),
            detail: format!("Sending message #{} to {} via {}", msg.id, msg.recipient, device.label),
            next_action_at: None,
            within_active_hours: true,
            queue_paused: false,
        })
        .await;

    // Optional pre-flight WhatsApp registration check
    if settings.check_number_before_send && !msg.recipient.contains('@') {
        if let Ok(false) = state
            .wa
            .check_number(&device.id, &msg.recipient)
            .await
        {
            let finish_now = Utc::now();
            finalize_pass_through_message(
                state,
                settings,
                &msg,
                &device.id,
                db::StatOutcome::Skipped,
                finish_now,
            )
            .await?;

            state
                .log_activity(
                    "warn",
                    "antiban",
                    Some(&device.id),
                    &format!("Message #{} skipped: {} is not registered on WhatsApp", msg.id, msg.recipient),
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
            .wa
            .send_typing(&device.id, &msg.recipient, true)
            .await;
        let typing_ms = rng.gen_range(1000..=2400);
        tokio::time::sleep(std::time::Duration::from_millis(typing_ms)).await;
        state
            .wa
            .send_typing(&device.id, &msg.recipient, false)
            .await;
    }

    let send_res = state
        .wa
        .send_message(
            &device.id,
            &msg.recipient,
            &msg.message_type,
            &rendered,
            &msg.media_url,
        )
        .await;
    drop(rendered);

    let done_at = Utc::now();
    let done_str = done_at.to_rfc3339();

    match send_res {
        Ok(_ok) => {
            finalize_pass_through_message(
                state,
                settings,
                &msg,
                &device.id,
                db::StatOutcome::Sent,
                done_at,
            )
            .await?;

            let next_batch_count = device.batch_sent_count + 1;
            let enter_cooldown =
                settings.batch_size > 0 && next_batch_count >= settings.batch_size;

            let (final_batch_count, cooldown_until_str, cooldown_reason_str) = if enter_cooldown {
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
                            "Batch cooldown active for {} ({} messages sent, resting {}s)",
                            device.label, next_batch_count, cd_sec
                        ),
                        None,
                    )
                    .await;
                (0, Some(cd_at), "batch")
            } else {
                (next_batch_count, None, "")
            };

            sqlx::query(
                r#"
                UPDATE devices
                SET sent_today = sent_today + 1,
                    batch_sent_count = ?,
                    consecutive_errors = 0,
                    gowa_state = CASE WHEN gowa_state = 'unknown' THEN 'logged_in' ELSE gowa_state END,
                    last_sent_at = ?,
                    cooldown_until = ?,
                    cooldown_reason = ?,
                    last_error = NULL,
                    updated_at = ?
                WHERE id = ?
                "#,
            )
            .bind(final_batch_count)
            .bind(&done_str)
            .bind(&cooldown_until_str)
            .bind(cooldown_reason_str)
            .bind(&done_str)
            .bind(&device.id)
            .execute(&state.pool)
            .await
            .map_err(|e| e.to_string())?;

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
    err: WaSendError,
    rng: &mut StdRng,
    now: DateTime<Utc>,
) -> Result<(), String> {
    let now_str = now.to_rfc3339();
    let err_msg = err.to_string();
    let current_attempts = msg.attempts + 1;

    match err {
        WaSendError::RateLimitedOrTimelock(_) => {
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

            let retry_delay_sec = if msg.auto_failover { 1 } else { 45 };
            let retry_at = (now + Duration::seconds(retry_delay_sec)).to_rfc3339();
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
                        "Device {} hit rate limit/timelock — 15-minute safety cooldown",
                        device.label
                    ),
                    None,
                )
                .await;
        }
        WaSendError::DeviceDisconnected(_) => {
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

            let retry_delay_sec = if msg.auto_failover { 1 } else { 15 };
            let retry_at = (now + Duration::seconds(retry_delay_sec)).to_rfc3339();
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
                    "whatsapp",
                    Some(&device.id),
                    &format!("Device {} disconnected from WhatsApp: {}", device.label, err_msg),
                    None,
                )
                .await;
        }
        WaSendError::InvalidPayload(_) => {
            finalize_pass_through_message(
                state,
                settings,
                msg,
                &device.id,
                db::StatOutcome::Failed,
                now,
            )
            .await?;

            state
                .log_activity(
                    "error",
                    "worker",
                    Some(&device.id),
                    &format!("Message #{} to {} permanently failed: {}", msg.id, msg.recipient, err_msg),
                    None,
                )
                .await;
        }
        WaSendError::Transient(_) => {
            let new_err_count = device.consecutive_errors + 1;
            let should_cooldown = settings.auto_pause_error_threshold > 0
                && new_err_count >= settings.auto_pause_error_threshold;
            let (cooldown_until, cooldown_reason) = if should_cooldown {
                (Some((now + Duration::minutes(5)).to_rfc3339()), Some("error"))
            } else {
                (None, None)
            };

            sqlx::query(
                r#"
                UPDATE devices
                SET consecutive_errors = ?,
                    cooldown_until = COALESCE(?, cooldown_until),
                    cooldown_reason = COALESCE(?, cooldown_reason),
                    last_error = ?,
                    updated_at = ?
                WHERE id = ?
                "#,
            )
            .bind(new_err_count)
            .bind(&cooldown_until)
            .bind(cooldown_reason)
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
                            "Auto-cooldown 5 minutes for {} after {} consecutive errors",
                            device.label, new_err_count
                        ),
                        None,
                    )
                    .await;
            }

            if current_attempts < msg.max_attempts {
                let wait_sec = if should_cooldown && msg.auto_failover {
                    1
                } else {
                    let base_backoff = 20_i64 * (1_i64 << (current_attempts.min(5) as u32));
                    let jitter = rng.gen_range(2..=15);
                    base_backoff + jitter
                };
                let retry_at = (now + Duration::seconds(wait_sec)).to_rfc3339();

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
                            "Message #{} failed (attempt {}/{}), retrying in {}s",
                            msg.id, current_attempts, msg.max_attempts, wait_sec
                        ),
                        None,
                    )
                    .await;
            } else {
                finalize_pass_through_message(
                    state,
                    settings,
                    msg,
                    &device.id,
                    db::StatOutcome::Failed,
                    now,
                )
                .await?;

                state
                    .log_activity(
                        "error",
                        "worker",
                        Some(&device.id),
                        &format!(
                            "Message #{} to {} failed after {} attempts: {}",
                            msg.id, msg.recipient, current_attempts, err_msg
                        ),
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

/// Record aggregate delivery outcome, persist optional idempotency hash, update campaign progress,
/// and delete the finished message row immediately so no message content remains in SQLite.
async fn finalize_pass_through_message(
    state: &AppState,
    settings: &Settings,
    msg: &Message,
    device_id: &str,
    outcome: db::StatOutcome,
    now: DateTime<Utc>,
) -> Result<(), String> {
    let stat_date = current_date_in_tz(&settings.timezone, now);
    db::record_daily_stat(&state.pool, &stat_date, device_id, outcome)
        .await
        .map_err(|e| e.to_string())?;
    db::store_idempotency_key(&state.pool, msg.idempotency_key.as_deref())
        .await
        .map_err(|e| e.to_string())?;

    sqlx::query("DELETE FROM messages WHERE id = ?")
        .bind(msg.id)
        .execute(&state.pool)
        .await
        .map_err(|e| e.to_string())?;

    if let Some(ref cid) = msg.campaign_id {
        let camp_outcome = match outcome {
            db::StatOutcome::Sent => db::CampaignOutcome::Sent,
            db::StatOutcome::Failed | db::StatOutcome::Skipped => db::CampaignOutcome::Failed,
            db::StatOutcome::WebhookForwarded | db::StatOutcome::WebhookFailed => {
                db::CampaignOutcome::Sent
            }
        };
        let _ = db::record_campaign_finish(&state.pool, cid, camp_outcome, 1).await;
    }
    Ok(())
}

fn parse_utc(s: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(s)
        .ok()
        .map(|d| d.with_timezone(&Utc))
}

pub async fn wait_for_shutdown(rx: &mut watch::Receiver<bool>) {
    while !*rx.borrow_and_update() {
        if rx.changed().await.is_err() {
            break;
        }
    }
}

async fn wait_or_wake(state: &AppState, duration: std::time::Duration) -> bool {
    if state.is_shutting_down() {
        return true;
    }
    let mut shutdown_rx = state.subscribe_shutdown();
    tokio::select! {
        _ = state.wake.notified() => true,
        _ = wait_for_shutdown(&mut shutdown_rx) => true,
        _ = tokio::time::sleep(duration) => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::AppConfig;
    use crate::models::PairingSnapshot;
    use crate::wa_gateway::{DeviceRuntimeSnapshot, WaSendSuccess};
    use async_trait::async_trait;
    use serde_json::json;
    use std::collections::HashSet;
    use std::path::PathBuf;
    use tokio::sync::Mutex;

    #[derive(Clone, Default)]
    struct MockWaGateway {
        sent: Arc<Mutex<Vec<(String, String, String)>>>,
        disconnected_devices: Arc<Mutex<HashSet<String>>>,
        runtime: Arc<Mutex<HashMap<String, DeviceRuntimeSnapshot>>>,
    }

    impl MockWaGateway {
        async fn seed_two_logged_in(&self) {
            let mut rt = self.runtime.lock().await;
            rt.insert(
                "dev-a".to_string(),
                DeviceRuntimeSnapshot {
                    state: "logged_in".to_string(),
                    phone_number: "628111".to_string(),
                    jid: "628111@s.whatsapp.net".to_string(),
                },
            );
            rt.insert(
                "dev-b".to_string(),
                DeviceRuntimeSnapshot {
                    state: "logged_in".to_string(),
                    phone_number: "628222".to_string(),
                    jid: "628222@s.whatsapp.net".to_string(),
                },
            );
        }
    }

    #[async_trait]
    impl WaGateway for MockWaGateway {
        async fn check_number(&self, _device_id: &str, _phone: &str) -> Result<bool, WaSendError> {
            Ok(true)
        }

        async fn send_typing(&self, _device_id: &str, _recipient: &str, _composing: bool) {}

        async fn send_message(
            &self,
            device_id: &str,
            recipient: &str,
            _message_type: &str,
            text: &str,
            _media_url: &str,
        ) -> Result<WaSendSuccess, WaSendError> {
            if self.disconnected_devices.lock().await.contains(device_id) {
                return Err(WaSendError::DeviceDisconnected(
                    "device is not logged in".to_string(),
                ));
            }
            let mut guard = self.sent.lock().await;
            let idx = guard.len() + 1;
            guard.push((
                device_id.to_string(),
                recipient.to_string(),
                text.to_string(),
            ));
            Ok(WaSendSuccess {
                message_id: Some(format!("WA-{idx}")),
            })
        }

        async fn list_runtime_states(&self) -> HashMap<String, DeviceRuntimeSnapshot> {
            self.runtime.lock().await.clone()
        }

        async fn start_session(
            &self,
            _device_id: &str,
            _phone_for_pair_code: Option<String>,
        ) -> Result<(), String> {
            Ok(())
        }

        async fn request_pair_code(
            &self,
            _device_id: &str,
            _phone: &str,
            _custom_code: Option<String>,
        ) -> Result<String, String> {
            Ok("ABCD-EFGH".to_string())
        }

        async fn disconnect_session(&self, _device_id: &str) -> Result<(), String> {
            Ok(())
        }

        async fn logout_session(&self, _device_id: &str) -> Result<(), String> {
            Ok(())
        }

        async fn delete_session(&self, _device_id: &str) -> Result<(), String> {
            Ok(())
        }

        async fn get_pairing_state(&self, _device_id: &str) -> Option<PairingSnapshot> {
            None
        }

        async fn shutdown_all(&self) {}
    }

    fn test_config(default_device: &str) -> AppConfig {
        AppConfig {
            host: "127.0.0.1".to_string(),
            port: 0,
            database_url: "sqlite::memory:".to_string(),
            sessions_dir: PathBuf::from("/tmp/al-blaster-test-sessions"),
            wa_device_name: "al-blaster".to_string(),
            initial_api_key: String::new(),
            initial_default_device_id: default_device.to_string(),
        }
    }

    #[tokio::test]
    async fn dispatcher_uses_pinned_default_without_switching_by_default() {
        let gw = Arc::new(MockWaGateway::default());
        gw.seed_two_logged_in().await;

        let cfg = test_config("");
        let pool = db::init_pool(&cfg).await.unwrap();
        sqlx::query(
            "UPDATE settings SET delay_min_ms = 500, delay_max_ms = 500, batch_size = 5, active_hours_enabled = 0, simulate_typing = 0 WHERE id = 1",
        )
        .execute(&pool)
        .await
        .unwrap();

        let state = AppState::new(pool.clone(), gw.clone());
        let devs = sync_devices_runtime(&state).await.unwrap();
        assert_eq!(devs.len(), 2);

        let now = Utc::now().to_rfc3339();
        for (i, name) in ["Alice", "Bob", "Carol"].iter().enumerate() {
            let vars = json!({ "name": name }).to_string();
            sqlx::query(
                r#"
                INSERT INTO messages (
                    uuid, recipient, raw_recipient, message_type, template_text,
                    variables_json, priority, status, max_attempts, created_at, updated_at
                ) VALUES (?, ?, ?, 'text', '{Hello|Hi} {{name}}', ?, 0, 'queued', 3, ?, ?)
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
            let sent_count: i64 = sqlx::query_scalar(
                "SELECT COALESCE(SUM(sent_count), 0) FROM daily_stats",
            )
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

        // Zero-retention guarantee: finished messages must not remain in SQLite
        let remaining_rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM messages")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(remaining_rows, 0);

        let recorded = gw.sent.lock().await;
        assert_eq!(recorded.len(), 3);
        assert!(recorded.iter().all(|(d, _, _)| d == "dev-a"));
        for (_, _, text) in recorded.iter() {
            assert!(text.starts_with("Hello ") || text.starts_with("Hi "));
            assert!(!text.contains('|'));
            assert!(!text.contains("{{"));
        }
    }

    #[tokio::test]
    async fn dispatcher_fails_over_when_requested_on_device_disconnect() {
        let gw = Arc::new(MockWaGateway::default());
        gw.seed_two_logged_in().await;
        gw.disconnected_devices.lock().await.insert("dev-a".to_string());

        let cfg = test_config("dev-a");
        let pool = db::init_pool(&cfg).await.unwrap();
        sqlx::query(
            "UPDATE settings SET delay_min_ms = 500, delay_max_ms = 500, active_hours_enabled = 0, simulate_typing = 0 WHERE id = 1",
        )
        .execute(&pool)
        .await
        .unwrap();

        let state = AppState::new(pool.clone(), gw.clone());
        sync_devices_runtime(&state).await.unwrap();

        let now = Utc::now().to_rfc3339();
        sqlx::query(
            r#"
            INSERT INTO messages (
                uuid, recipient, raw_recipient, message_type, template_text,
                variables_json, priority, requested_device_id, auto_failover,
                status, max_attempts, created_at, updated_at
            ) VALUES ('uuid-fo', '628123456789', '08123456789', 'text', 'Hello failover', '{}', 0, 'dev-a', 1, 'queued', 3, ?, ?)
            "#,
        )
        .bind(&now)
        .bind(&now)
        .execute(&pool)
        .await
        .unwrap();

        let handle = tokio::spawn(run_dispatcher(state.clone()));
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(6);
        loop {
            let sent_count: i64 = sqlx::query_scalar(
                "SELECT COALESCE(SUM(sent_count), 0) FROM daily_stats",
            )
            .fetch_one(&pool)
            .await
            .unwrap();
            if sent_count == 1 {
                break;
            }
            if tokio::time::Instant::now() >= deadline {
                panic!("Dispatcher timed out before failing over to dev-b");
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        handle.abort();

        let remaining_rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM messages")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(remaining_rows, 0);

        let recorded = gw.sent.lock().await;
        assert_eq!(recorded.len(), 1);
        assert_eq!(recorded[0].0, "dev-b");
    }

    #[test]
    fn pick_device_respects_strict_pinning_and_opt_in_failover() {
        let now = Utc::now();
        let make_dev = |id: &str, phone: &str, created_at: &str| Device {
            id: id.to_string(),
            label: id.to_string(),
            phone_number: phone.to_string(),
            jid: format!("{phone}@s.whatsapp.net"),
            omit_device_header: false,
            enabled: true,
            gowa_state: "logged_in".to_string(),
            daily_limit_override: None,
            sent_today: 0,
            sent_today_date: "2026-11-29".to_string(),
            batch_sent_count: 0,
            consecutive_errors: 0,
            last_sent_at: None,
            cooldown_until: None,
            cooldown_reason: String::new(),
            timelock_until: None,
            last_error: None,
            device_api_key: String::new(),
            webhook_enabled: false,
            webhook_url: String::new(),
            webhook_api_key: String::new(),
            webhook_secret: String::new(),
            webhook_include_from_me: false,
            webhook_include_groups: true,
            webhook_last_status: None,
            webhook_last_at: None,
            created_at: created_at.to_string(),
            updated_at: created_at.to_string(),
        };

        let mut settings = Settings {
            id: 1,
            gowa_base_url: String::new(),
            gowa_username: String::new(),
            gowa_password: String::new(),
            gowa_default_device_id: "08222000111".to_string(),
            api_key: String::new(),
            webhook_secret: String::new(),
            default_country_code: "62".to_string(),
            queue_paused: false,
            delay_min_ms: 4000,
            delay_max_ms: 12000,
            batch_size: 20,
            batch_cooldown_min_sec: 90,
            batch_cooldown_max_sec: 180,
            daily_limit_per_device: 250,
            active_hours_enabled: false,
            active_hour_start: "08:00".to_string(),
            active_hour_end: "21:00".to_string(),
            timezone: "Asia/Jakarta".to_string(),
            high_priority_bypass_hours: true,
            simulate_typing: false,
            check_number_before_send: false,
            max_retries: 3,
            auto_pause_error_threshold: 5,
            setup_completed: true,
            wa_device_name: "al-blaster".to_string(),
            webhook_timeout_sec: 15,
            admin_password_hash: String::new(),
            updated_at: now.to_rfc3339(),
        };

        let make_msg = |req_dev: Option<&str>, auto_failover: bool| Message {
            id: 1,
            uuid: "u1".to_string(),
            campaign_id: None,
            idempotency_key: None,
            recipient: "628999".to_string(),
            raw_recipient: "08999".to_string(),
            message_type: "text".to_string(),
            template_text: "hi".to_string(),
            variables_json: "{}".to_string(),
            rendered_text: None,
            media_url: String::new(),
            priority: 0,
            bypass_active_hours: false,
            requested_device_id: req_dev.map(str::to_string),
            auto_failover,
            device_id_used: None,
            status: "queued".to_string(),
            attempts: 0,
            max_attempts: 3,
            scheduled_at: None,
            next_retry_at: None,
            gowa_message_id: None,
            last_error: None,
            created_at: now.to_rfc3339(),
            updated_at: now.to_rfc3339(),
            sent_at: None,
        };

        let dev_a = make_dev("dev-a", "628111000111", "2026-11-29T01:00:00Z");
        let dev_b = make_dev("dev-b", "628222000111", "2026-11-29T02:00:00Z");

        // 1. Default device matched by phone number (`08222000111` -> `dev-b`)
        let picked = pick_message_and_device(
            &[make_msg(None, false)],
            &[dev_a.clone(), dev_b.clone()],
            &settings,
            now,
        )
        .unwrap();
        assert_eq!(picked.1.id, "dev-b");
        assert!(picked.2.is_none());

        // 2. If `dev-b` enters normal batch cooldown, EVEN with `auto_failover = true` it waits for `dev-b`
        let mut dev_b_batch = dev_b.clone();
        dev_b_batch.cooldown_until = Some((now + Duration::minutes(2)).to_rfc3339());
        dev_b_batch.cooldown_reason = "batch".to_string();
        assert!(
            pick_message_and_device(
                &[make_msg(Some("628222000111"), true)],
                &[dev_a.clone(), dev_b_batch],
                &settings,
                now,
            )
            .is_none()
        );

        // 3. If `dev-b` is disconnected: strict mode (`auto_failover = false`) waits; opt-in (`true`) switches to `dev-a`
        let mut dev_b_down = dev_b.clone();
        dev_b_down.gowa_state = "disconnected".to_string();
        assert!(
            pick_message_and_device(
                &[make_msg(None, false)],
                &[dev_a.clone(), dev_b_down.clone()],
                &settings,
                now,
            )
            .is_none()
        );
        let failover_pick = pick_message_and_device(
            &[make_msg(None, true)],
            &[dev_a.clone(), dev_b_down],
            &settings,
            now,
        )
        .unwrap();
        assert_eq!(failover_pick.1.id, "dev-a");
        assert!(failover_pick.2.is_some());

        // 4. Error cooldown triggers failover when `auto_failover = true`
        let mut dev_b_err = dev_b.clone();
        dev_b_err.cooldown_until = Some((now + Duration::minutes(5)).to_rfc3339());
        dev_b_err.cooldown_reason = "error".to_string();
        dev_b_err.consecutive_errors = 5;
        let err_pick = pick_message_and_device(
            &[make_msg(Some("dev-b"), true)],
            &[dev_a.clone(), dev_b_err],
            &settings,
            now,
        )
        .unwrap();
        assert_eq!(err_pick.1.id, "dev-a");

        // 5. Daily cap triggers failover when `auto_failover = true`, stays pinned when `false`
        settings.gowa_default_device_id = String::new();
        let mut dev_a_capped = dev_a.clone();
        dev_a_capped.sent_today = 250;
        assert!(
            pick_message_and_device(
                &[make_msg(None, false)],
                &[dev_a_capped.clone(), dev_b.clone()],
                &settings,
                now,
            )
            .is_none()
        );
        let cap_pick = pick_message_and_device(
            &[make_msg(None, true)],
            &[dev_a_capped, dev_b],
            &settings,
            now,
        )
        .unwrap();
        assert_eq!(cap_pick.1.id, "dev-b");
    }

    #[tokio::test]
    async fn idle_dispatch_handles_empty_queue_cleanly() {
        let gw = Arc::new(MockWaGateway::default());
        let cfg = test_config("");
        let pool = db::init_pool(&cfg).await.unwrap();
        let state = AppState::new(pool, gw);
        let mut rng = StdRng::seed_from_u64(1);

        // Wake the select immediately so the iteration returns right after updating snapshot
        state.notify_worker();
        dispatch_iteration(&state, &mut rng)
            .await
            .expect("empty queue dispatch succeeds");

        let snap = state.worker_snapshot.read().await.clone();
        assert_eq!(snap.state, "idle");
    }

    #[tokio::test]
    async fn due_scheduled_message_is_promoted_and_future_remains() {
        let gw = Arc::new(MockWaGateway::default());
        let cfg = test_config("");
        let pool = db::init_pool(&cfg).await.unwrap();
        let settings = db::get_settings(&pool).await.unwrap();
        let state = AppState::new(pool.clone(), gw);

        let now = Utc::now();
        let due_ts = (now - Duration::seconds(10)).to_rfc3339();
        let future_ts = (now + Duration::hours(2)).to_rfc3339();
        let now_str = now.to_rfc3339();

        sqlx::query(
            r#"
            INSERT INTO scheduled_messages (
                uuid, recipient, raw_recipient, message_type, message_text,
                variables_json, media_url, priority, bypass_active_hours,
                requested_device_id, auto_failover, scheduled_at, created_at, updated_at
            ) VALUES
                ('sched-due-1', '628111111111', '08111111111', 'text', 'Due msg', '{}', '', 0, 0, NULL, 0, ?, ?, ?),
                ('sched-fut-2', '628222222222', '08222222222', 'text', 'Future msg', '{}', '', 0, 0, NULL, 0, ?, ?, ?)
            "#,
        )
        .bind(&due_ts)
        .bind(&now_str)
        .bind(&now_str)
        .bind(&future_ts)
        .bind(&now_str)
        .bind(&now_str)
        .execute(&pool)
        .await
        .unwrap();

        let promoted = promote_due_scheduled_messages(&state, &settings, now)
            .await
            .expect("promote due scheduled messages");
        assert_eq!(promoted, 1);

        let remaining_uuids: Vec<String> =
            sqlx::query_scalar("SELECT uuid FROM scheduled_messages ORDER BY id ASC")
                .fetch_all(&pool)
                .await
                .unwrap();
        assert_eq!(remaining_uuids, vec!["sched-fut-2".to_string()]);

        let queued_uuids: Vec<String> =
            sqlx::query_scalar("SELECT uuid FROM messages ORDER BY id ASC")
                .fetch_all(&pool)
                .await
                .unwrap();
        assert_eq!(queued_uuids, vec!["sched-due-1".to_string()]);
    }
}
