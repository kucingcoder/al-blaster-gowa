use serde::{Deserialize, Serialize};
use sqlx::FromRow;
use std::collections::HashMap;

/// Persistent system & anti-ban settings stored in SQLite (`settings.id = 1`).
#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct Settings {
    pub id: i64,
    #[serde(skip_serializing)]
    #[allow(dead_code)]
    pub gowa_base_url: String,
    #[serde(skip_serializing)]
    #[allow(dead_code)]
    pub gowa_username: String,
    #[serde(skip_serializing)]
    #[allow(dead_code)]
    pub gowa_password: String,
    pub gowa_default_device_id: String,
    pub api_key: String,
    #[serde(skip_serializing)]
    #[allow(dead_code)]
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
    pub setup_completed: bool,
    pub wa_device_name: String,
    pub webhook_timeout_sec: i64,
    #[serde(skip_serializing)]
    pub admin_password_hash: String,
    pub updated_at: String,
}

/// Safe view of Settings returned to the Web UI (masks secrets unless editing).
#[derive(Debug, Clone, Serialize)]
pub struct SettingsPublic {
    pub gowa_default_device_id: String,
    pub has_api_key: bool,
    pub has_admin_password: bool,
    pub setup_completed: bool,
    pub wa_device_name: String,
    pub webhook_timeout_sec: i64,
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
            gowa_default_device_id: s.gowa_default_device_id.clone(),
            has_api_key: !s.api_key.is_empty(),
            has_admin_password: !s.admin_password_hash.is_empty(),
            setup_completed: s.setup_completed,
            wa_device_name: s.wa_device_name.clone(),
            webhook_timeout_sec: s.webhook_timeout_sec,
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

/// Partial update payload for settings. Empty secret fields leave existing values intact
/// unless explicitly cleared via `clear_*` flags.
#[derive(Debug, Deserialize)]
pub struct UpdateSettingsRequest {
    #[serde(alias = "default_device_id")]
    pub gowa_default_device_id: Option<String>,
    pub api_key: Option<String>,
    pub clear_api_key: Option<bool>,
    pub wa_device_name: Option<String>,
    pub webhook_timeout_sec: Option<i64>,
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

/// One-time setup wizard payload (valid only while `setup_completed = 0`).
#[derive(Debug, Deserialize)]
pub struct CompleteSetupRequest {
    pub admin_password: String,
    pub wa_device_name: Option<String>,
    pub default_country_code: Option<String>,
    pub timezone: Option<String>,
    pub initial_api_key_name: Option<String>,
    #[serde(alias = "default_device_id")]
    pub gowa_default_device_id: Option<String>,
    pub webhook_timeout_sec: Option<i64>,
    pub delay_min_ms: Option<i64>,
    pub delay_max_ms: Option<i64>,
    pub batch_size: Option<i64>,
    pub batch_cooldown_min_sec: Option<i64>,
    pub batch_cooldown_max_sec: Option<i64>,
    pub daily_limit_per_device: Option<i64>,
    pub active_hours_enabled: Option<bool>,
    pub active_hour_start: Option<String>,
    pub active_hour_end: Option<String>,
    pub simulate_typing: Option<bool>,
    pub check_number_before_send: Option<bool>,
}

/// Registered WhatsApp sender device slot with quota, anti-ban, and per-device webhook/API key config.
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
    #[serde(skip_serializing)]
    pub device_api_key: String,
    pub webhook_enabled: bool,
    pub webhook_url: String,
    #[serde(skip_serializing)]
    pub webhook_api_key: String,
    #[serde(skip_serializing)]
    pub webhook_secret: String,
    pub webhook_include_from_me: bool,
    pub webhook_include_groups: bool,
    pub webhook_last_status: Option<String>,
    pub webhook_last_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct DevicePublic {
    #[serde(flatten)]
    pub device: Device,
    pub has_device_api_key: bool,
    pub device_api_key_hint: Option<String>,
    pub has_webhook_api_key: bool,
    pub webhook_api_key_hint: Option<String>,
    pub has_webhook_secret: bool,
    pub webhook_secret_hint: Option<String>,
}

impl From<Device> for DevicePublic {
    fn from(device: Device) -> Self {
        let has_device_api_key = !device.device_api_key.is_empty();
        let device_api_key_hint = mask_secret_hint(&device.device_api_key);
        let has_webhook_api_key = !device.webhook_api_key.is_empty();
        let webhook_api_key_hint = mask_secret_hint(&device.webhook_api_key);
        let has_webhook_secret = !device.webhook_secret.is_empty();
        let webhook_secret_hint = mask_secret_hint(&device.webhook_secret);
        Self {
            device,
            has_device_api_key,
            device_api_key_hint,
            has_webhook_api_key,
            webhook_api_key_hint,
            has_webhook_secret,
            webhook_secret_hint,
        }
    }
}

pub fn mask_secret_hint(secret: &str) -> Option<String> {
    let trimmed = secret.trim();
    if trimmed.is_empty() {
        return None;
    }
    let count = trimmed.chars().count();
    if count <= 8 {
        return Some("••••".to_string());
    }
    let prefix: String = trimmed.chars().take(4).collect();
    let suffix: String = trimmed
        .chars()
        .rev()
        .take(4)
        .collect::<String>()
        .chars()
        .rev()
        .collect();
    Some(format!("{prefix}••••{suffix}"))
}

#[derive(Debug, Deserialize)]
pub struct UpdateDeviceRequest {
    pub label: Option<String>,
    pub enabled: Option<bool>,
    pub daily_limit_override: Option<Option<i64>>,
    pub clear_cooldown: Option<bool>,
    pub clear_timelock: Option<bool>,
    pub reset_errors: Option<bool>,
    pub device_api_key: Option<String>,
    pub clear_device_api_key: Option<bool>,
    pub webhook_enabled: Option<bool>,
    pub webhook_url: Option<String>,
    pub webhook_api_key: Option<String>,
    pub clear_webhook_api_key: Option<bool>,
    pub webhook_secret: Option<String>,
    pub clear_webhook_secret: Option<bool>,
    pub webhook_include_from_me: Option<bool>,
    pub webhook_include_groups: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct CreateDeviceRequest {
    pub id: Option<String>,
    pub label: Option<String>,
    /// Optional phone number to immediately request an 8-character pairing code alongside QR.
    pub phone_number: Option<String>,
    pub auto_connect: Option<bool>,
    pub device_api_key: Option<String>,
    pub webhook_enabled: Option<bool>,
    pub webhook_url: Option<String>,
    pub webhook_api_key: Option<String>,
    pub webhook_secret: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct PairCodeRequest {
    pub phone_number: String,
    pub custom_code: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PairingSnapshot {
    pub device_id: String,
    /// `idle` | `connecting` | `qr_ready` | `pair_code_ready` | `connected` | `expired` | `logged_out` | `error`
    pub status: String,
    pub qr_code: Option<String>,
    pub qr_svg: Option<String>,
    pub pair_code: Option<String>,
    pub expires_at: Option<String>,
    pub error: Option<String>,
    pub updated_at: String,
}

/// Campaign grouping multiple recipient messages for blast tracking and pause/resume control.
#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct Campaign {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing)]
    #[allow(dead_code)]
    pub template_text: String,
    pub media_type: String,
    #[serde(skip_serializing)]
    #[allow(dead_code)]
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
    #[serde(skip_serializing)]
    pub template_text: String,
    #[serde(skip_serializing)]
    pub variables_json: String,
    #[serde(skip_serializing)]
    #[allow(dead_code)]
    pub rendered_text: Option<String>,
    #[serde(skip_serializing)]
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
    pub device_id: Option<String>,
    pub priority: Option<i64>,
    pub search: Option<String>,
    pub sort_by: Option<String>,
    pub sort_dir: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct ApiKeyFilterQuery {
    pub role: Option<String>,
    pub enabled: Option<bool>,
    pub search: Option<String>,
    pub sort_by: Option<String>,
    pub sort_dir: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
    pub paginated: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct CampaignFilterQuery {
    pub status: Option<String>,
    pub search: Option<String>,
    pub sort_by: Option<String>,
    pub sort_dir: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
    pub paginated: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct LogFilterQuery {
    pub level: Option<String>,
    pub category: Option<String>,
    pub device_id: Option<String>,
    pub search: Option<String>,
    pub sort_by: Option<String>,
    pub sort_dir: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
    pub paginated: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PaginatedList<T> {
    pub items: Vec<T>,
    pub total: i64,
    pub limit: i64,
    pub offset: i64,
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
pub struct DailyStatPoint {
    pub date: String,
    pub label: String,
    pub sent: i64,
    pub failed: i64,
}

#[derive(Debug, Clone, FromRow)]
pub struct DailyStatAggregate {
    pub stat_date: String,
    pub sent_count: i64,
    pub failed_count: i64,
    pub skipped_count: i64,
    pub webhook_forwarded_count: i64,
    pub webhook_failed_count: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct DashboardStats {
    pub counts: QueueCounts,
    pub worker: WorkerSnapshot,
    pub devices_total: i64,
    pub devices_ready: i64,
    pub active_campaigns: i64,
    pub webhook_forwarded_today: i64,
    pub webhook_failed_today: i64,
    pub daily_chart: Vec<DailyStatPoint>,
    pub server_time: String,
}

/// Server-Sent Events emitted to connected Web UI clients.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum LiveEvent {
    WorkerState { worker: WorkerSnapshot },
    MessageUpdated { message_id: i64, status: String },
    QueueChanged,
    ScheduledChanged,
    DevicesChanged,
    PairingUpdated { pairing: PairingSnapshot },
    ActivityLogged { log: ActivityLog },
}

fn default_message_type() -> String {
    "text".to_string()
}

fn default_api_key_role() -> String {
    "scoped".to_string()
}

#[derive(Debug, Deserialize)]
pub struct LoginRequest {
    pub password: String,
}

#[derive(Debug, Deserialize)]
pub struct ChangePasswordRequest {
    pub current_password: Option<String>,
    pub new_password: String,
}

/// Stored API key metadata and SHA-256 hash for external REST API authentication.
#[derive(Debug, Clone, FromRow)]
pub struct ApiKeyRecord {
    pub id: String,
    pub name: String,
    pub key_prefix: String,
    #[allow(dead_code)]
    pub key_hash: String,
    pub role: String,
    pub allowed_device_ids_json: String,
    pub enabled: bool,
    pub last_used_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

/// Public API key metadata returned to the Web Dashboard (never exposes raw token or hash).
#[derive(Debug, Clone, Serialize)]
pub struct ApiKeyPublic {
    pub id: String,
    pub name: String,
    pub key_prefix: String,
    pub role: String,
    pub allowed_device_ids: Vec<String>,
    pub enabled: bool,
    pub last_used_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

impl From<&ApiKeyRecord> for ApiKeyPublic {
    fn from(r: &ApiKeyRecord) -> Self {
        let allowed_device_ids =
            serde_json::from_str::<Vec<String>>(&r.allowed_device_ids_json).unwrap_or_default();
        Self {
            id: r.id.clone(),
            name: r.name.clone(),
            key_prefix: r.key_prefix.clone(),
            role: r.role.clone(),
            allowed_device_ids,
            enabled: r.enabled,
            last_used_at: r.last_used_at.clone(),
            created_at: r.created_at.clone(),
            updated_at: r.updated_at.clone(),
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct CreateApiKeyRequest {
    pub name: String,
    #[serde(default = "default_api_key_role")]
    pub role: String,
    #[serde(default)]
    pub allowed_device_ids: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateApiKeyRequest {
    pub name: Option<String>,
    pub role: Option<String>,
    pub allowed_device_ids: Option<Vec<String>>,
    pub enabled: Option<bool>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct UpdateStatus {
    pub current_version: String,
    pub latest_version: String,
    pub update_available: bool,
    pub release_url: String,
    pub update_command: String,
    pub checked_at: String,
    pub check_error: Option<String>,
}

/// Standalone one-time scheduled message row stored in `scheduled_messages`.
#[derive(Debug, Clone, FromRow)]
pub struct ScheduledMessageRecord {
    pub id: i64,
    pub uuid: String,
    pub recipient: String,
    pub raw_recipient: String,
    pub message_type: String,
    pub message_text: String,
    pub variables_json: String,
    pub media_url: String,
    pub priority: i64,
    pub bypass_active_hours: bool,
    pub requested_device_id: Option<String>,
    pub auto_failover: bool,
    pub scheduled_at: String,
    pub created_at: String,
    pub updated_at: String,
}

/// Public representation of a scheduled message returned by `/api/scheduled-messages`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScheduledMessage {
    pub id: i64,
    pub uuid: String,
    pub recipient: String,
    pub raw_recipient: String,
    pub message_type: String,
    pub message: String,
    pub variables: HashMap<String, String>,
    pub media_url: String,
    pub priority: i64,
    pub bypass_active_hours: bool,
    pub requested_device_id: Option<String>,
    pub auto_failover: bool,
    pub scheduled_at: String,
    pub created_at: String,
    pub updated_at: String,
}

impl From<ScheduledMessageRecord> for ScheduledMessage {
    fn from(r: ScheduledMessageRecord) -> Self {
        let variables =
            serde_json::from_str::<HashMap<String, String>>(&r.variables_json).unwrap_or_default();
        Self {
            id: r.id,
            uuid: r.uuid,
            recipient: r.recipient,
            raw_recipient: r.raw_recipient,
            message_type: r.message_type,
            message: r.message_text,
            variables,
            media_url: r.media_url,
            priority: r.priority,
            bypass_active_hours: r.bypass_active_hours,
            requested_device_id: r.requested_device_id,
            auto_failover: r.auto_failover,
            scheduled_at: r.scheduled_at,
            created_at: r.created_at,
            updated_at: r.updated_at,
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct CreateScheduledMessageRequest {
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
    pub scheduled_at: String,
}

#[derive(Debug, Deserialize)]
pub struct UpdateScheduledMessageRequest {
    pub phone: Option<String>,
    pub message: Option<String>,
    pub message_type: Option<String>,
    pub media_url: Option<String>,
    pub variables: Option<HashMap<String, String>>,
    pub priority: Option<i64>,
    pub bypass_active_hours: Option<bool>,
    #[serde(alias = "requested_device_id", alias = "sender", alias = "sender_phone")]
    pub device_id: Option<String>,
    pub clear_device_id: Option<bool>,
    pub auto_failover: Option<bool>,
    pub scheduled_at: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ScheduledMessageFilterQuery {
    pub device_id: Option<String>,
    pub priority: Option<i64>,
    pub search: Option<String>,
    pub sort_by: Option<String>,
    pub sort_dir: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}
