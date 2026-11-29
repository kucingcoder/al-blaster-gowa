use crate::config::AppConfig;
use crate::error::AppResult;
use crate::models::{ActivityLog, Campaign, Device, Message, Settings};
use chrono::Utc;
use sqlx::{
    SqlitePool,
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous},
};
use std::str::FromStr;

/// Open SQLite connection pool with WAL mode, foreign keys, and busy timeout,
/// then run embedded migrations and ensure the default `settings` row exists.
pub async fn init_pool(config: &AppConfig) -> AppResult<SqlitePool> {
    let options = SqliteConnectOptions::from_str(&config.database_url)?
        .create_if_missing(true)
        .journal_mode(SqliteJournalMode::Wal)
        .synchronous(SqliteSynchronous::Normal)
        .foreign_keys(true)
        .busy_timeout(std::time::Duration::from_secs(5));

    let pool = SqlitePoolOptions::new()
        .max_connections(8)
        .connect_with(options)
        .await?;

    sqlx::migrate!("./migrations")
        .run(&pool)
        .await
        .map_err(|e| crate::error::AppError::Internal(format!("Migrasi database gagal: {e}")))?;
    ensure_initial_settings(&pool, config).await?;
    recover_stuck_processing(&pool).await?;

    Ok(pool)
}

async fn ensure_initial_settings(pool: &SqlitePool, config: &AppConfig) -> AppResult<()> {
    let existing: Option<i64> = sqlx::query_scalar("SELECT id FROM settings WHERE id = 1")
        .fetch_optional(pool)
        .await?;

    if existing.is_none() {
        let now = Utc::now().to_rfc3339();
        sqlx::query(
            r#"
            INSERT INTO settings (
                id, gowa_base_url, gowa_username, gowa_password, gowa_default_device_id,
                api_key, webhook_secret, updated_at
            ) VALUES (1, ?, ?, ?, ?, ?, ?, ?)
            "#,
        )
        .bind(&config.initial_gowa_base_url)
        .bind(&config.initial_gowa_username)
        .bind(&config.initial_gowa_password)
        .bind(&config.initial_gowa_default_device_id)
        .bind(&config.initial_api_key)
        .bind(&config.initial_webhook_secret)
        .bind(&now)
        .execute(pool)
        .await?;
    }

    Ok(())
}

/// If the server crashed or restarted mid-dispatch, return `processing` messages to `queued`.
pub async fn recover_stuck_processing(pool: &SqlitePool) -> AppResult<u64> {
    let now = Utc::now().to_rfc3339();
    let res = sqlx::query(
        "UPDATE messages SET status = 'queued', updated_at = ? WHERE status = 'processing'",
    )
    .bind(&now)
    .execute(pool)
    .await?;
    Ok(res.rows_affected())
}

pub async fn get_settings(pool: &SqlitePool) -> AppResult<Settings> {
    let settings = sqlx::query_as::<_, Settings>("SELECT * FROM settings WHERE id = 1")
        .fetch_one(pool)
        .await?;
    Ok(settings)
}

pub async fn insert_activity_log(
    pool: &SqlitePool,
    level: &str,
    category: &str,
    device_id: Option<&str>,
    message: &str,
    details_json: Option<&str>,
) -> AppResult<ActivityLog> {
    let now = Utc::now().to_rfc3339();
    let row = sqlx::query_as::<_, ActivityLog>(
        r#"
        INSERT INTO activity_logs (level, category, device_id, message, details_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
        RETURNING *
        "#,
    )
    .bind(level)
    .bind(category)
    .bind(device_id)
    .bind(message)
    .bind(details_json)
    .bind(&now)
    .fetch_one(pool)
    .await?;
    Ok(row)
}

pub async fn list_devices(pool: &SqlitePool) -> AppResult<Vec<Device>> {
    let rows = sqlx::query_as::<_, Device>(
        "SELECT * FROM devices ORDER BY enabled DESC, created_at ASC, id ASC",
    )
    .fetch_all(pool)
    .await?;
    Ok(rows)
}

/// Normalize a phone/JID/device identifier string into canonical digit sequence for phone matching.
pub fn canonical_phone_digits(raw: &str, default_country_code: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }

    let before_at = trimmed.split('@').next().unwrap_or(trimmed);
    let before_colon = before_at.split(':').next().unwrap_or(before_at);
    let digits: String = before_colon.chars().filter(|c| c.is_ascii_digit()).collect();
    if digits.len() < 7 || digits.len() > 16 {
        return None;
    }

    let cc: String = default_country_code
        .chars()
        .filter(|c| c.is_ascii_digit())
        .collect();

    if let Some(rest) = digits.strip_prefix('0')
        && !cc.is_empty()
    {
        return Some(format!("{cc}{rest}"));
    }

    Some(digits)
}

/// Match a device against its GoWA device ID, JID, or WhatsApp phone number.
pub fn device_matches_spec(dev: &Device, spec: &str, default_country_code: &str) -> bool {
    let spec = spec.trim();
    if spec.is_empty() {
        return false;
    }

    if dev.id == spec {
        return true;
    }

    if !dev.jid.is_empty() && dev.jid.eq_ignore_ascii_case(spec) {
        return true;
    }

    let Some(spec_phone) = canonical_phone_digits(spec, default_country_code) else {
        return false;
    };

    if canonical_phone_digits(&dev.phone_number, default_country_code).as_deref()
        == Some(spec_phone.as_str())
    {
        return true;
    }

    canonical_phone_digits(&dev.jid, default_country_code).as_deref() == Some(spec_phone.as_str())
}

/// Find the first device matching a GoWA device ID, JID, or WhatsApp phone number.
pub fn find_device_by_spec<'a>(
    devices: &'a [Device],
    spec: &str,
    default_country_code: &str,
) -> Option<&'a Device> {
    let spec = spec.trim();
    if spec.is_empty() {
        return None;
    }

    devices
        .iter()
        .find(|d| d.id == spec)
        .or_else(|| devices.iter().find(|d| device_matches_spec(d, spec, default_country_code)))
}

pub async fn get_campaign(pool: &SqlitePool, id: &str) -> AppResult<Option<Campaign>> {
    let row = sqlx::query_as::<_, Campaign>("SELECT * FROM campaigns WHERE id = ?")
        .bind(id)
        .fetch_optional(pool)
        .await?;
    Ok(row)
}

pub async fn refresh_campaign_counters(pool: &SqlitePool, campaign_id: &str) -> AppResult<()> {
    let now = Utc::now().to_rfc3339();

    let (total, sent, failed, cancelled, remaining): (i64, i64, i64, i64, i64) = sqlx::query_as(
        r#"
        SELECT
            COUNT(*) AS total,
            COALESCE(SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END), 0) AS sent,
            COALESCE(SUM(CASE WHEN status IN ('failed', 'skipped') THEN 1 ELSE 0 END), 0) AS failed,
            COALESCE(SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END), 0) AS cancelled,
            COALESCE(SUM(CASE WHEN status IN ('queued', 'processing') THEN 1 ELSE 0 END), 0) AS remaining
        FROM messages
        WHERE campaign_id = ?
        "#,
    )
    .bind(campaign_id)
    .fetch_one(pool)
    .await?;

    sqlx::query(
        r#"
        UPDATE campaigns
        SET total_count = ?,
            sent_count = ?,
            failed_count = ?,
            cancelled_count = ?,
            status = CASE
                WHEN status = 'cancelled' THEN 'cancelled'
                WHEN ? = 0 AND ? > 0 THEN 'completed'
                ELSE status
            END,
            updated_at = ?
        WHERE id = ?
        "#,
    )
    .bind(total)
    .bind(sent)
    .bind(failed)
    .bind(cancelled)
    .bind(remaining)
    .bind(total)
    .bind(&now)
    .bind(campaign_id)
    .execute(pool)
    .await?;

    Ok(())
}

pub async fn get_message_by_id(pool: &SqlitePool, id: i64) -> AppResult<Option<Message>> {
    let row = sqlx::query_as::<_, Message>("SELECT * FROM messages WHERE id = ?")
        .bind(id)
        .fetch_optional(pool)
        .await?;
    Ok(row)
}
