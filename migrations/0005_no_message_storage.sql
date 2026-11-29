-- Enforce zero-retention pass-through mode: aggregate counters only, no saved messages or conversations.

CREATE TABLE IF NOT EXISTS daily_stats (
    stat_date TEXT NOT NULL,
    device_id TEXT NOT NULL DEFAULT '',
    sent_count INTEGER NOT NULL DEFAULT 0,
    failed_count INTEGER NOT NULL DEFAULT 0,
    skipped_count INTEGER NOT NULL DEFAULT 0,
    webhook_forwarded_count INTEGER NOT NULL DEFAULT 0,
    webhook_failed_count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (stat_date, device_id)
);

CREATE TABLE IF NOT EXISTS idempotency_cache (
    key_hash TEXT PRIMARY KEY,
    expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_idempotency_cache_expires
    ON idempotency_cache(expires_at);

-- Preserve aggregate 7-day / historical delivery counts before purging saved message bodies.
INSERT INTO daily_stats (stat_date, device_id, sent_count, failed_count, skipped_count)
SELECT
    substr(COALESCE(sent_at, updated_at, created_at), 1, 10) AS stat_date,
    COALESCE(device_id_used, requested_device_id, '') AS device_id,
    SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END) AS sent_count,
    SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed_count,
    SUM(CASE WHEN status = 'skipped' THEN 1 ELSE 0 END) AS skipped_count
FROM messages
WHERE status IN ('sent', 'failed', 'skipped')
GROUP BY 1, 2
ON CONFLICT(stat_date, device_id) DO UPDATE SET
    sent_count = daily_stats.sent_count + excluded.sent_count,
    failed_count = daily_stats.failed_count + excluded.failed_count,
    skipped_count = daily_stats.skipped_count + excluded.skipped_count;

-- Purge all completed message contents, scrub saved campaign templates, and remove inbound message storage.
DELETE FROM messages WHERE status IN ('sent', 'failed', 'cancelled', 'skipped');
UPDATE campaigns SET template_text = '';
DROP TABLE IF EXISTS inbound_messages;
