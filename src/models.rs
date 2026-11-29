use serde::{Deserialize, Serialize};
use sqlx::FromRow;
use std::collections::HashMap;

/// Persistent system & anti-ban settings stored in SQLite (`settings.id = 1`).
#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct Settings {
    pub id: i64,
    pub gowa_base_url: String,
    pub gowa_username: String,
    pub gowa_password: String,
    pub gowa_default_device_id: String,
    pub api_key: String,
    pub webhook_secret: String,
    pub default_country_code: String,
    pub queue_paused: bool,
    pub delay_min_ms: i64,
    pub delay_max_ms: i64,
    pub batch_size: i64,
    pub batch_cooldown_min_sec: i64,
    pub batch_cooldown_max_sec: i64,
    pub daily_limit_per_device: i64,
    pub active_hours_enabled: bool,
    pub active_hour_start: String,
    pub active_hour_end: String,
    pub timezone: String,
    pub high_priority_bypass_hours: bool,
    pub simulate_typing: bool,
    pub check_number_before_send: bool,
    pub max_retries: i64,
    pub auto_pause_error_threshold: i64,
    pub updated_at: String,
}

/// Safe view of Settings returned to the Web UI (masks secrets unless editing).
#[derive(Debug, Clone, Serialize)]
pub struct SettingsPublic {
    pub gowa_base_url: String,
    pub gowa_username: String,
    pub has_gowa_password: bool,
    pub gowa_default_device_id: String,
    pub has_api_key: bool,
    pub has_webhook_secret: bool,
    pub default_country_code: String,
    pub queue_paused: bool,
    pub delay_min_ms: i64,
    pub delay_max_ms: i64,
    pub batch_size: i64,
    pub batch_cooldown_min_sec: i64,
    pub batch_cooldown_max_sec: i64,
    pub daily_limit_per_device: i64,
    pub active_hours_enabled: bool,
    pub active_hour_start: String,
    pub active_hour_end: String,
    pub timezone: String,
    pub high_priority_bypass_hours: bool,
    pub simulate_typing: bool,
    pub check_number_before_send: bool,
    pub max_retries: i64,
    pub auto_pause_error_threshold: i64,
    pub updated_at: String,
}

impl From<&Settings> for SettingsPublic {
    fn from(s: &Settings) -> Self {
        Self {
            gowa_base_url: s.gowa_base_url.clone(),
            gowa_username: s.gowa_username.clone(),
            has_gowa_password: !s.gowa_password.is_empty(),
            gowa_default_device_id: s.gowa_default_device_id.clone(),
            has_api_key: !s.api_key.is_empty(),
            has_webhook_secret: !s.webhook_secret.is_empty(),
            default_country_code: s.default_country_code.clone(),
            queue_paused: s.queue_paused,
            delay_min_ms: s.delay_min_ms,
            delay_max_ms: s.delay_max_ms,
            batch_size: s.batch_size,
            batch_cooldown_min_sec: s.batch_cooldown_min_sec,
            batch_cooldown_max_sec: s.batch_cooldown_max_sec,
            daily_limit_per_device: s.daily_limit_per_device,
            active_hours_enabled: s.active_hours_enabled,
            active_hour_start: s.active_hour_start.clone(),
            active_hour_end: s.active_hour_end.clone(),
            timezone: s.timezone.clone(),
            high_priority_bypass_hours: s.high_priority_bypass_hours,
            simulate_typing: s.simulate_typing,
            check_number_before_send: s.check_number_before_send,
            max_retries: s.max_retries,
            auto_pause_error_threshold: s.auto_pause_error_threshold,
            updated_at: s.updated_at.clone(),
        }
    }
}

/// Partial update payload for settings. Empty password/secret fields leave existing values intact
/// unless explicitly cleared via `clear_*` flags.
#[derive(Debug, Deserialize)]
pub struct UpdateSettingsRequest {
    pub gowa_base_url: Option<String>,
    pub gowa_username: Option<String>,
    pub gowa_password: Option<String>,
    pub clear_gowa_password: Option<bool>,
    pub gowa_default_device_id: Option<String>,
    pub api_key: Option<String>,
    pub clear_api_key: Option<bool>,
    pub webhook_secret: Option<String>,
    pub clear_webhook_secret: Option<bool>,
    pub default_country_code: Option<String>,
    pub queue_paused: Option<bool>,
    pub delay_min_ms: Option<i64>,
    pub delay_max_ms: Option<i64>,
    pub batch_size: Option<i64>,
    pub batch_cooldown_min_sec: Option<i64>,
    pub batch_cooldown_max_sec: Option<i64>,
    pub daily_limit_per_device: Option<i64>,
    pub active_hours_enabled: Option<bool>,
    pub active_hour_start: Option<String>,
    pub active_hour_end: Option<String>,
    pub timezone: Option<String>,
    pub high_priority_bypass_hours: Option<bool>,
    pub simulate_typing: Option<bool>,
    pub check_number_before_send: Option<bool>,
    pub max_retries: Option<i64>,
    pub auto_pause_error_threshold: Option<i64>,
}

/// Registered / synced GoWA sender device slot with quota and anti-ban tracking.
#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct Device {
    pub id: String,
    pub label: String,
    pub phone_number: String,
    pub jid: String,
    pub omit_device_header: bool,
    pub enabled: bool,
    pub gowa_state: String,
    pub daily_limit_override: Option<i64>,
    pub sent_today: i64,
    pub sent_today_date: String,
    pub batch_sent_count: i64,
    pub consecutive_errors: i64,
    pub last_sent_at: Option<String>,
    pub cooldown_until: Option<String>,
    pub cooldown_reason: String,
    pub timelock_until: Option<String>,
    pub last_error: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Deserialize)]
pub struct UpdateDeviceRequest {
    pub label: Option<String>,
    pub enabled: Option<bool>,
    pub daily_limit_override: Option<Option<i64>>,
    pub clear_cooldown: Option<bool>,
    pub clear_timelock: Option<bool>,
    pub reset_errors: Option<bool>,
}

/// Campaign grouping multiple recipient messages for blast tracking and pause/resume control.
#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct Campaign {
    pub id: String,
    pub name: String,
    pub template_text: String,
    pub media_type: String,
    pub media_url: String,
    pub priority: i64,
    pub requested_device_id: Option<String>,
    pub auto_failover: bool,
    pub status: String,
    pub total_count: i64,
    pub sent_count: i64,
    pub failed_count: i64,
    pub cancelled_count: i64,
    pub scheduled_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CampaignRecipientInput {
    pub phone: String,
    #[serde(default)]
    pub variables: HashMap<String, String>,
}

#[derive(Debug, Deserialize)]
pub struct CreateCampaignRequest {
    pub name: String,
    pub template_text: String,
    #[serde(default = "default_message_type")]
    pub media_type: String,
    #[serde(default)]
    pub media_url: String,
    #[serde(default)]
    pub priority: i64,
    #[serde(alias = "device_id", alias = "sender", alias = "sender_phone")]
    pub requested_device_id: Option<String>,
    #[serde(default)]
    pub auto_failover: bool,
    pub scheduled_at: Option<String>,
    pub recipients: Vec<CampaignRecipientInput>,
}

/// Outbound queued/sent message record.
#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct Message {
    pub id: i64,
    pub uuid: String,
    pub campaign_id: Option<String>,
    pub idempotency_key: Option<String>,
    pub recipient: String,
    pub raw_recipient: String,
    pub message_type: String,
    pub template_text: String,
    pub variables_json: String,
    pub rendered_text: Option<String>,
    pub media_url: String,
    pub priority: i64,
    pub bypass_active_hours: bool,
    pub requested_device_id: Option<String>,
    pub auto_failover: bool,
    pub device_id_used: Option<String>,
    pub status: String,
    pub attempts: i64,
    pub max_attempts: i64,
    pub scheduled_at: Option<String>,
    pub next_retry_at: Option<String>,
    pub gowa_message_id: Option<String>,
    pub last_error: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub sent_at: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct EnqueueMessageRequest {
    pub phone: String,
    #[serde(default)]
    pub message: String,
    #[serde(default = "default_message_type")]
    pub message_type: String,
    #[serde(default)]
    pub media_url: String,
    #[serde(default)]
    pub variables: HashMap<String, String>,
    #[serde(default)]
    pub priority: i64,
    #[serde(default)]
    pub bypass_active_hours: bool,
    #[serde(alias = "requested_device_id", alias = "sender", alias = "sender_phone")]
    pub device_id: Option<String>,
    #[serde(default)]
    pub auto_failover: bool,
    pub scheduled_at: Option<String>,
    pub idempotency_key: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct BulkEnqueueRequest {
    pub campaign_name: Option<String>,
    pub template_text: String,
    #[serde(default = "default_message_type")]
    pub message_type: String,
    #[serde(default)]
    pub media_url: String,
    #[serde(default)]
    pub priority: i64,
    #[serde(alias = "requested_device_id", alias = "sender", alias = "sender_phone")]
    pub device_id: Option<String>,
    #[serde(default)]
    pub auto_failover: bool,
    pub scheduled_at: Option<String>,
    pub recipients: Vec<CampaignRecipientInput>,
}

#[derive(Debug, Deserialize)]
pub struct MessageFilterQuery {
    pub status: Option<String>,
    pub campaign_id: Option<String>,
    pub search: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct ActivityLog {
    pub id: i64,
    pub level: String,
    pub category: String,
    pub device_id: Option<String>,
    pub message: String,
    pub details_json: Option<String>,
    pub created_at: String,
}

/// Real-time worker snapshot & queue statistics returned by `/api/stats`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkerSnapshot {
    pub state: String,
    pub detail: String,
    pub next_action_at: Option<String>,
    pub within_active_hours: bool,
    pub queue_paused: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct QueueCounts {
    pub queued: i64,
    pub processing: i64,
    pub sent: i64,
    pub failed: i64,
    pub cancelled: i64,
    pub skipped: i64,
    pub sent_today: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct DashboardStats {
    pub counts: QueueCounts,
    pub worker: WorkerSnapshot,
    pub devices_total: i64,
    pub devices_ready: i64,
    pub active_campaigns: i64,
    pub server_time: String,
}

/// Server-Sent Events emitted to connected Web UI clients.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum LiveEvent {
    WorkerState { worker: WorkerSnapshot },
    MessageUpdated { message_id: i64, status: String },
    QueueChanged,
    DevicesChanged,
    ActivityLogged { log: ActivityLog },
}

fn default_message_type() -> String {
    "text".to_string()
}
