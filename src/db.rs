use crate::auth;
use crate::config::AppConfig;
use crate::error::AppResult;
use crate::models::{ActivityLog, Campaign, Device, Message, Settings};
use chrono::{DateTime, Duration, SecondsFormat, Utc};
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
        .map_err(|e| crate::error::AppError::Internal(format!("Database migration failed: {e}")))?;
    ensure_initial_settings(&pool, config).await?;
    recover_stuck_processing(&pool).await?;
    let _ = prune_old_activity_logs(&pool).await;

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
                api_key, webhook_secret, setup_completed, wa_device_name, webhook_timeout_sec, updated_at
            ) VALUES (1, '', '', '', ?, ?, '', 0, ?, 15, ?)
            "#,
        )
        .bind(&config.initial_default_device_id)
        .bind(&config.initial_api_key)
        .bind(&config.wa_device_name)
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

pub const ACTIVITY_LOG_RETENTION_DAYS: i64 = 7;

/// Delete activity logs older than 7 days to avoid unbounded database growth.
pub async fn prune_old_activity_logs(pool: &SqlitePool) -> AppResult<u64> {
    let cutoff = (Utc::now() - Duration::days(ACTIVITY_LOG_RETENTION_DAYS)).to_rfc3339();
    let res = sqlx::query("DELETE FROM activity_logs WHERE created_at < ?")
        .bind(&cutoff)
        .execute(pool)
        .await?;
    Ok(res.rows_affected())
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

#[derive(Clone, Copy, Debug)]
pub enum StatOutcome {
    Sent,
    Failed,
    Skipped,
    WebhookForwarded,
    WebhookFailed,
}

pub async fn record_daily_stat(
    pool: &SqlitePool,
    stat_date: &str,
    device_id: &str,
    outcome: StatOutcome,
) -> AppResult<()> {
    let (s, f, k, wf, wfail) = match outcome {
        StatOutcome::Sent => (1i64, 0, 0, 0, 0),
        StatOutcome::Failed => (0, 1i64, 0, 0, 0),
        StatOutcome::Skipped => (0, 0, 1i64, 0, 0),
        StatOutcome::WebhookForwarded => (0, 0, 0, 1i64, 0),
        StatOutcome::WebhookFailed => (0, 0, 0, 0, 1i64),
    };
    sqlx::query(
        r#"
        INSERT INTO daily_stats (
            stat_date, device_id, sent_count, failed_count, skipped_count,
            webhook_forwarded_count, webhook_failed_count
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(stat_date, device_id) DO UPDATE SET
            sent_count = daily_stats.sent_count + excluded.sent_count,
            failed_count = daily_stats.failed_count + excluded.failed_count,
            skipped_count = daily_stats.skipped_count + excluded.skipped_count,
            webhook_forwarded_count = daily_stats.webhook_forwarded_count + excluded.webhook_forwarded_count,
            webhook_failed_count = daily_stats.webhook_failed_count + excluded.webhook_failed_count
        "#,
    )
    .bind(stat_date)
    .bind(device_id)
    .bind(s)
    .bind(f)
    .bind(k)
    .bind(wf)
    .bind(wfail)
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn store_idempotency_key(pool: &SqlitePool, raw_key: Option<&str>) -> AppResult<()> {
    let Some(trimmed) = raw_key.map(str::trim).filter(|v| !v.is_empty()) else {
        return Ok(());
    };
    let key_hash = auth::sha256_hex(trimmed);
    let now = Utc::now();
    let now_iso = now.to_rfc3339_opts(SecondsFormat::Secs, true);
    let expires_iso = (now + Duration::hours(24)).to_rfc3339_opts(SecondsFormat::Secs, true);

    let _ = sqlx::query("DELETE FROM idempotency_cache WHERE expires_at <= ?")
        .bind(&now_iso)
        .execute(pool)
        .await;

    sqlx::query(
        r#"
        INSERT INTO idempotency_cache (key_hash, expires_at)
        VALUES (?, ?)
        ON CONFLICT(key_hash) DO UPDATE SET expires_at = excluded.expires_at
        "#,
    )
    .bind(&key_hash)
    .bind(&expires_iso)
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn has_idempotency_key(pool: &SqlitePool, raw_key: &str) -> AppResult<bool> {
    let key_hash = auth::sha256_hex(raw_key.trim());
    let expires_at: Option<String> = sqlx::query_scalar(
        "SELECT expires_at FROM idempotency_cache WHERE key_hash = ?",
    )
    .bind(&key_hash)
    .fetch_optional(pool)
    .await?;
    let Some(exp) = expires_at else {
        return Ok(false);
    };
    Ok(DateTime::parse_from_rfc3339(&exp)
        .map(|dt| dt > Utc::now())
        .unwrap_or(false))
}

#[derive(Clone, Copy, Debug)]
pub enum CampaignOutcome {
    Sent,
    Failed,
    Cancelled,
}

pub async fn record_campaign_finish(
    pool: &SqlitePool,
    campaign_id: &str,
    outcome: CampaignOutcome,
    delta: i64,
) -> AppResult<()> {
    let now = Utc::now().to_rfc3339();
    let (s, f, c) = match outcome {
        CampaignOutcome::Sent => (delta, 0, 0),
        CampaignOutcome::Failed => (0, delta, 0),
        CampaignOutcome::Cancelled => (0, 0, delta),
    };
    let remaining: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM messages WHERE campaign_id = ?")
            .bind(campaign_id)
            .fetch_one(pool)
            .await?;

    sqlx::query(
        r#"
        UPDATE campaigns
        SET sent_count = sent_count + ?,
            failed_count = failed_count + ?,
            cancelled_count = cancelled_count + ?,
            status = CASE
                WHEN status = 'cancelled' THEN 'cancelled'
                WHEN ? = 0 AND total_count > 0 THEN 'completed'
                ELSE status
            END,
            updated_at = ?
        WHERE id = ?
        "#,
    )
    .bind(s)
    .bind(f)
    .bind(c)
    .bind(remaining)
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

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn prune_old_activity_logs_keeps_only_last_7_days() {
        let cfg = AppConfig {
            host: "127.0.0.1".to_string(),
            port: 0,
            database_url: "sqlite::memory:".to_string(),
            sessions_dir: std::env::temp_dir().join("al-blaster-test-prune-logs"),
            wa_device_name: "test".to_string(),
            initial_api_key: String::new(),
            initial_default_device_id: String::new(),
        };
        let pool = init_pool(&cfg).await.expect("init memory db");

        let now = Utc::now();
        let old_8d = (now - Duration::days(8)).to_rfc3339();
        let old_7d_1m = (now - Duration::days(7) - Duration::minutes(1)).to_rfc3339();
        let recent_6d = (now - Duration::days(6)).to_rfc3339();
        let recent_now = now.to_rfc3339();

        for (msg, ts) in [
            ("too old 8d", old_8d),
            ("too old 7d1m", old_7d_1m),
            ("keep 6d", recent_6d),
            ("keep now", recent_now),
        ] {
            sqlx::query(
                "INSERT INTO activity_logs (level, category, message, created_at) VALUES ('info', 'worker', ?, ?)",
            )
            .bind(msg)
            .bind(ts)
            .execute(&pool)
            .await
            .expect("insert log");
        }

        let deleted = prune_old_activity_logs(&pool).await.expect("prune logs");
        assert_eq!(deleted, 2);

        let remaining: Vec<String> =
            sqlx::query_scalar("SELECT message FROM activity_logs ORDER BY id ASC")
                .fetch_all(&pool)
                .await
                .expect("fetch remaining");
        assert_eq!(remaining, vec!["keep 6d", "keep now"]);
    }
}
