ALTER TABLE settings ADD COLUMN setup_completed INTEGER NOT NULL DEFAULT 0;
ALTER TABLE settings ADD COLUMN wa_device_name TEXT NOT NULL DEFAULT 'al-blaster';
ALTER TABLE settings ADD COLUMN webhook_timeout_sec INTEGER NOT NULL DEFAULT 15;

UPDATE settings
SET setup_completed = 1
WHERE id = 1
  AND (
    EXISTS (SELECT 1 FROM devices)
    OR api_key != ''
    OR gowa_default_device_id != ''
  );

ALTER TABLE devices ADD COLUMN device_api_key TEXT NOT NULL DEFAULT '';
ALTER TABLE devices ADD COLUMN webhook_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE devices ADD COLUMN webhook_url TEXT NOT NULL DEFAULT '';
ALTER TABLE devices ADD COLUMN webhook_api_key TEXT NOT NULL DEFAULT '';
ALTER TABLE devices ADD COLUMN webhook_secret TEXT NOT NULL DEFAULT '';
ALTER TABLE devices ADD COLUMN webhook_include_from_me INTEGER NOT NULL DEFAULT 0;
ALTER TABLE devices ADD COLUMN webhook_include_groups INTEGER NOT NULL DEFAULT 1;
ALTER TABLE devices ADD COLUMN webhook_last_status TEXT;
ALTER TABLE devices ADD COLUMN webhook_last_at TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_devices_api_key
    ON devices(device_api_key)
    WHERE device_api_key != '';

CREATE TABLE IF NOT EXISTS inbound_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id TEXT NOT NULL,
    wa_message_id TEXT NOT NULL,
    chat_jid TEXT NOT NULL,
    sender_jid TEXT NOT NULL,
    sender_phone TEXT NOT NULL DEFAULT '',
    push_name TEXT NOT NULL DEFAULT '',
    is_group INTEGER NOT NULL DEFAULT 0,
    is_from_me INTEGER NOT NULL DEFAULT 0,
    message_type TEXT NOT NULL DEFAULT 'text',
    text_body TEXT NOT NULL DEFAULT '',
    payload_json TEXT NOT NULL,
    webhook_status TEXT NOT NULL DEFAULT 'not_configured',
    webhook_attempts INTEGER NOT NULL DEFAULT 0,
    webhook_http_status INTEGER,
    webhook_error TEXT,
    received_at TEXT NOT NULL,
    delivered_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_inbound_device_time
    ON inbound_messages(device_id, id DESC);
