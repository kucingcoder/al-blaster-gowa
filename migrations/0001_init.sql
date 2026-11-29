CREATE TABLE IF NOT EXISTS settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    gowa_base_url TEXT NOT NULL DEFAULT 'http://localhost:3000',
    gowa_username TEXT NOT NULL DEFAULT '',
    gowa_password TEXT NOT NULL DEFAULT '',
    gowa_default_device_id TEXT NOT NULL DEFAULT '',
    api_key TEXT NOT NULL DEFAULT '',
    webhook_secret TEXT NOT NULL DEFAULT '',
    default_country_code TEXT NOT NULL DEFAULT '62',
    queue_paused INTEGER NOT NULL DEFAULT 0,
    delay_min_ms INTEGER NOT NULL DEFAULT 4000,
    delay_max_ms INTEGER NOT NULL DEFAULT 12000,
    batch_size INTEGER NOT NULL DEFAULT 20,
    batch_cooldown_min_sec INTEGER NOT NULL DEFAULT 90,
    batch_cooldown_max_sec INTEGER NOT NULL DEFAULT 180,
    daily_limit_per_device INTEGER NOT NULL DEFAULT 250,
    active_hours_enabled INTEGER NOT NULL DEFAULT 1,
    active_hour_start TEXT NOT NULL DEFAULT '08:00',
    active_hour_end TEXT NOT NULL DEFAULT '21:00',
    timezone TEXT NOT NULL DEFAULT 'Asia/Jakarta',
    high_priority_bypass_hours INTEGER NOT NULL DEFAULT 1,
    simulate_typing INTEGER NOT NULL DEFAULT 1,
    check_number_before_send INTEGER NOT NULL DEFAULT 0,
    max_retries INTEGER NOT NULL DEFAULT 3,
    auto_pause_error_threshold INTEGER NOT NULL DEFAULT 5,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS devices (
    id TEXT PRIMARY KEY,
    label TEXT NOT NULL DEFAULT '',
    phone_number TEXT NOT NULL DEFAULT '',
    jid TEXT NOT NULL DEFAULT '',
    omit_device_header INTEGER NOT NULL DEFAULT 0,
    enabled INTEGER NOT NULL DEFAULT 1,
    gowa_state TEXT NOT NULL DEFAULT 'unknown',
    daily_limit_override INTEGER,
    sent_today INTEGER NOT NULL DEFAULT 0,
    sent_today_date TEXT NOT NULL DEFAULT '',
    batch_sent_count INTEGER NOT NULL DEFAULT 0,
    consecutive_errors INTEGER NOT NULL DEFAULT 0,
    last_sent_at TEXT,
    cooldown_until TEXT,
    timelock_until TEXT,
    last_error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS campaigns (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    template_text TEXT NOT NULL,
    media_type TEXT NOT NULL DEFAULT 'text',
    media_url TEXT NOT NULL DEFAULT '',
    priority INTEGER NOT NULL DEFAULT 0,
    requested_device_id TEXT,
    status TEXT NOT NULL DEFAULT 'running',
    total_count INTEGER NOT NULL DEFAULT 0,
    sent_count INTEGER NOT NULL DEFAULT 0,
    failed_count INTEGER NOT NULL DEFAULT 0,
    cancelled_count INTEGER NOT NULL DEFAULT 0,
    scheduled_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    uuid TEXT NOT NULL UNIQUE,
    campaign_id TEXT REFERENCES campaigns(id) ON DELETE SET NULL,
    idempotency_key TEXT UNIQUE,
    recipient TEXT NOT NULL,
    raw_recipient TEXT NOT NULL,
    message_type TEXT NOT NULL DEFAULT 'text',
    template_text TEXT NOT NULL,
    variables_json TEXT NOT NULL DEFAULT '{}',
    rendered_text TEXT,
    media_url TEXT NOT NULL DEFAULT '',
    priority INTEGER NOT NULL DEFAULT 0,
    bypass_active_hours INTEGER NOT NULL DEFAULT 0,
    requested_device_id TEXT,
    device_id_used TEXT,
    status TEXT NOT NULL DEFAULT 'queued',
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 3,
    scheduled_at TEXT,
    next_retry_at TEXT,
    gowa_message_id TEXT,
    last_error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    sent_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_messages_dispatch
    ON messages(status, priority DESC, scheduled_at, next_retry_at, id);

CREATE INDEX IF NOT EXISTS idx_messages_campaign
    ON messages(campaign_id, status);

CREATE INDEX IF NOT EXISTS idx_messages_created
    ON messages(created_at DESC);

CREATE TABLE IF NOT EXISTS activity_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    level TEXT NOT NULL DEFAULT 'info',
    category TEXT NOT NULL,
    device_id TEXT,
    message TEXT NOT NULL,
    details_json TEXT,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_activity_created
    ON activity_logs(created_at DESC);
