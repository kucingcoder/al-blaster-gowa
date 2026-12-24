CREATE TABLE IF NOT EXISTS scheduled_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    uuid TEXT NOT NULL UNIQUE,
    recipient TEXT NOT NULL,
    raw_recipient TEXT NOT NULL,
    message_type TEXT NOT NULL DEFAULT 'text',
    message_text TEXT NOT NULL,
    variables_json TEXT NOT NULL DEFAULT '{}',
    media_url TEXT NOT NULL DEFAULT '',
    priority INTEGER NOT NULL DEFAULT 0,
    bypass_active_hours INTEGER NOT NULL DEFAULT 0,
    requested_device_id TEXT,
    auto_failover INTEGER NOT NULL DEFAULT 0,
    scheduled_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_scheduled_messages_due
    ON scheduled_messages(scheduled_at ASC, id ASC);
