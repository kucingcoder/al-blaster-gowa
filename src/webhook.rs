use crate::db;
use crate::models::{Device, InboundMessage, LiveEvent};
use chrono::{DateTime, Utc};
use hmac::{Hmac, Mac};
use serde_json::{Value, json};
use sha2::Sha256;
use sqlx::SqlitePool;
use tokio::sync::broadcast;
use tracing::{info, warn};
use whatsapp_rust::proto_helpers::MessageExt;
use whatsapp_rust::wacore::types::events::MessageBatch;
use whatsapp_rust::wacore_binary::JidExt;
use whatsapp_rust::waproto::whatsapp as wa;

type HmacSha256 = Hmac<Sha256>;

static WEBHOOK_HTTP: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();

pub fn http_client() -> &'static reqwest::Client {
    WEBHOOK_HTTP.get_or_init(|| {
        reqwest::Client::builder()
            .connect_timeout(std::time::Duration::from_secs(10))
            .build()
            .expect("webhook reqwest client builds")
    })
}

/// Compute lowercase hex `sha256=<hmac>` signature over `body`.
pub fn sign_webhook_payload(secret: &str, body: &[u8]) -> Option<String> {
    let trimmed = secret.trim();
    if trimmed.is_empty() {
        return None;
    }
    let mut mac = HmacSha256::new_from_slice(trimmed.as_bytes()).ok()?;
    mac.update(body);
    let result = mac.finalize().into_bytes();
    Some(format!("sha256={}", hex::encode(result)))
}

pub fn validate_webhook_url(url: &str) -> Result<String, String> {
    let trimmed = url.trim().to_string();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return Err("Webhook URL harus diawali http:// atau https://".to_string());
    }
    Ok(trimmed)
}

/// Extract normalized message type, readable text/caption preview, and structured fields
/// from a decrypted WhatsApp protobuf message.
pub fn extract_inbound_summary(msg: &wa::Message) -> (&'static str, String, Option<String>) {
    let base = msg.get_base_message();
    let text = msg.text_content().map(str::trim).filter(|s| !s.is_empty());
    let caption = msg.get_caption().map(str::trim).filter(|s| !s.is_empty());

    if let Some(t) = text {
        return ("text", t.to_string(), None);
    }
    if base.image_message.is_set() {
        let preview = caption.unwrap_or("[Gambar]").to_string();
        return ("image", preview, caption.map(str::to_string));
    }
    if base.video_message.is_set() || base.ptv_message.is_set() {
        let preview = caption.unwrap_or("[Video]").to_string();
        return ("video", preview, caption.map(str::to_string));
    }
    if base.audio_message.is_set() {
        return ("audio", "[Pesan Suara / Audio]".to_string(), None);
    }
    if let Some(doc) = base.document_message.as_option() {
        let name = doc
            .file_name
            .as_deref()
            .filter(|s| !s.is_empty())
            .or(caption)
            .unwrap_or("[Dokumen]");
        return ("document", name.to_string(), caption.map(str::to_string));
    }
    if base.sticker_message.is_set() {
        return ("sticker", "[Stiker]".to_string(), None);
    }
    if base.location_message.is_set() || base.live_location_message.is_set() {
        return ("location", "[Lokasi]".to_string(), None);
    }
    if base.contact_message.is_set() || base.contacts_array_message.is_set() {
        return ("contact", "[Kontak]".to_string(), None);
    }
    if let Some(react) = base.reaction_message.as_option() {
        let emoji = react.text.as_deref().unwrap_or("");
        return ("reaction", format!("[Reaksi: {emoji}]"), None);
    }

    ("other", "[Pesan Non-Teks]".to_string(), None)
}

/// Persist decrypted inbound WhatsApp messages and spawn secure webhook delivery for each qualifying message.
pub async fn handle_inbound_batch(
    pool: SqlitePool,
    http: reqwest::Client,
    events_tx: broadcast::Sender<LiveEvent>,
    device_id: String,
    batch: &MessageBatch,
) {
    let device: Option<Device> = match sqlx::query_as("SELECT * FROM devices WHERE id = ?")
        .bind(&device_id)
        .fetch_optional(&pool)
        .await
    {
        Ok(d) => d,
        Err(err) => {
            warn!("Gagal membaca data device '{device_id}' untuk pesan masuk: {err}");
            return;
        }
    };
    let Some(device) = device else {
        return;
    };

    let timeout_sec = db::get_settings(&pool)
        .await
        .map(|s| s.webhook_timeout_sec.clamp(3, 60))
        .unwrap_or(15);

    for inbound in batch.iter() {
        let info = &inbound.info;
        if info.source.chat.is_status_broadcast() || info.source.chat.is_newsletter() {
            continue;
        }
        if info.source.is_from_me && !device.webhook_include_from_me {
            continue;
        }
        if info.source.is_group && !device.webhook_include_groups {
            continue;
        }

        let (msg_type, text_body, caption) = extract_inbound_summary(&inbound.message);
        let chat_jid = info.source.chat.to_string();
        let sender_jid = info.source.sender.to_string();

        let sender_phone = if info.source.sender.is_pn() {
            info.source.sender.user.to_string()
        } else if let Some(ref alt) = info.source.sender_alt
            && alt.is_pn()
        {
            alt.user.to_string()
        } else {
            info.source.sender.user.to_string()
        };

        let received_at = Utc::now().to_rfc3339();
        let msg_ts = info.timestamp.to_rfc3339();
        let wa_message_id = info.id.to_string();

        let payload = json!({
            "event": "message.received",
            "device_id": device.id,
            "device_phone": device.phone_number,
            "device_label": device.label,
            "timestamp": received_at,
            "message": {
                "id": wa_message_id,
                "chat_jid": chat_jid,
                "sender_jid": sender_jid,
                "sender_phone": sender_phone,
                "push_name": info.push_name,
                "is_group": info.source.is_group,
                "is_from_me": info.source.is_from_me,
                "is_offline": info.is_offline,
                "type": msg_type,
                "text": text_body,
                "caption": caption,
                "timestamp": msg_ts,
            }
        });
        let payload_json = payload.to_string();

        let initial_wh_status = if device.webhook_enabled && !device.webhook_url.is_empty() {
            "pending"
        } else {
            "not_configured"
        };

        let row: InboundMessage = match sqlx::query_as(
            r#"
            INSERT INTO inbound_messages (
                device_id, wa_message_id, chat_jid, sender_jid, sender_phone,
                push_name, is_group, is_from_me, message_type, text_body,
                payload_json, webhook_status, received_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            RETURNING *
            "#,
        )
        .bind(&device.id)
        .bind(&wa_message_id)
        .bind(&chat_jid)
        .bind(&sender_jid)
        .bind(&sender_phone)
        .bind(&info.push_name)
        .bind(info.source.is_group)
        .bind(info.source.is_from_me)
        .bind(msg_type)
        .bind(&text_body)
        .bind(&payload_json)
        .bind(initial_wh_status)
        .bind(&received_at)
        .fetch_one(&pool)
        .await
        {
            Ok(r) => r,
            Err(err) => {
                warn!("Gagal menyimpan inbound message '{}': {err}", device.id);
                continue;
            }
        };

        // Trim old inbound rows beyond latest 1000 to keep SQLite compact
        let _ = sqlx::query(
            "DELETE FROM inbound_messages WHERE id NOT IN (SELECT id FROM inbound_messages ORDER BY id DESC LIMIT 1000)",
        )
        .execute(&pool)
        .await;

        let _ = events_tx.send(LiveEvent::InboundReceived {
            inbound: row.clone(),
        });

        if device.webhook_enabled && !device.webhook_url.is_empty() {
            let pool_c = pool.clone();
            let http_c = http.clone();
            let tx_c = events_tx.clone();
            let dev_c = device.clone();
            tokio::spawn(async move {
                deliver_inbound_with_retries(&pool_c, &http_c, &tx_c, &dev_c, row.id, &payload_json, timeout_sec)
                    .await;
            });
        }
    }
}

/// Send one HTTP POST webhook request signed with optional HMAC-SHA256 & API Key headers.
pub async fn send_webhook_once(
    http: &reqwest::Client,
    timeout_sec: i64,
    device_id: &str,
    webhook_url: &str,
    webhook_api_key: &str,
    webhook_secret: &str,
    event_name: &str,
    payload_json: &str,
) -> Result<u16, (Option<u16>, String)> {
    let url = webhook_url.trim();
    if url.is_empty() {
        return Err((None, "Webhook URL belum dikonfigurasi".to_string()));
    }
    let ts = Utc::now().timestamp().to_string();

    let mut req = http
        .post(url)
        .timeout(std::time::Duration::from_secs(timeout_sec.clamp(3, 60) as u64))
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .header(reqwest::header::USER_AGENT, concat!("al-blaster/", env!("CARGO_PKG_VERSION")))
        .header("X-Webhook-Event", event_name)
        .header("X-Webhook-Device-Id", device_id)
        .header("X-Webhook-Timestamp", &ts);

    if let Some(sig) = sign_webhook_payload(webhook_secret, payload_json.as_bytes()) {
        req = req
            .header("X-Webhook-Signature-256", &sig)
            .header("X-Hub-Signature-256", &sig);
    }

    let api_key = webhook_api_key.trim();
    if !api_key.is_empty() {
        req = req
            .header("X-API-Key", api_key)
            .header("X-Webhook-API-Key", api_key)
            .header(reqwest::header::AUTHORIZATION, format!("Bearer {api_key}"));
    }

    let resp = req
        .body(payload_json.to_string())
        .send()
        .await
        .map_err(|e| (None, format!("Gagal menghubungi webhook URL: {e}")))?;

    let status = resp.status();
    let code = status.as_u16();
    if status.is_success() {
        Ok(code)
    } else {
        let snippet = resp
            .text()
            .await
            .unwrap_or_default()
            .chars()
            .take(200)
            .collect::<String>();
        let detail = if snippet.is_empty() {
            format!("HTTP {code}")
        } else {
            format!("HTTP {code}: {snippet}")
        };
        Err((Some(code), detail))
    }
}

pub async fn deliver_inbound_with_retries(
    pool: &SqlitePool,
    http: &reqwest::Client,
    events_tx: &broadcast::Sender<LiveEvent>,
    device: &Device,
    inbound_id: i64,
    payload_json: &str,
    timeout_sec: i64,
) {
    let delays = [0u64, 2, 5];
    let mut attempts = 0i64;
    let mut final_res: Result<u16, (Option<u16>, String)> = Err((None, "Unknown error".to_string()));

    for delay_sec in delays {
        if delay_sec > 0 {
            tokio::time::sleep(std::time::Duration::from_secs(delay_sec)).await;
        }
        attempts += 1;
        final_res = send_webhook_once(
            http,
            timeout_sec,
            &device.id,
            &device.webhook_url,
            &device.webhook_api_key,
            &device.webhook_secret,
            "message.received",
            payload_json,
        )
        .await;

        match &final_res {
            Ok(_) => break,
            Err((Some(code), _)) if (400..500).contains(code) && *code != 408 && *code != 429 => {
                // Do not retry permanent 4xx errors other than timeout/rate-limit
                break;
            }
            Err(_) => {}
        }
    }

    let now_str = Utc::now().to_rfc3339();
    match final_res {
        Ok(code) => {
            let status_summary = format!("OK ({code})");
            let _ = sqlx::query(
                r#"
                UPDATE inbound_messages
                SET webhook_status = 'delivered',
                    webhook_attempts = ?,
                    webhook_http_status = ?,
                    webhook_error = NULL,
                    delivered_at = ?
                WHERE id = ?
                "#,
            )
            .bind(attempts)
            .bind(code as i64)
            .bind(&now_str)
            .bind(inbound_id)
            .execute(pool)
            .await;

            let _ = sqlx::query(
                "UPDATE devices SET webhook_last_status = ?, webhook_last_at = ?, updated_at = ? WHERE id = ?",
            )
            .bind(&status_summary)
            .bind(&now_str)
            .bind(&now_str)
            .bind(&device.id)
            .execute(pool)
            .await;

            info!(
                "Webhook pesan masuk #{} device '{}' terkirim (HTTP {})",
                inbound_id, device.id, code
            );
        }
        Err((code_opt, err_msg)) => {
            let status_summary = format!("Gagal: {err_msg}");
            let _ = sqlx::query(
                r#"
                UPDATE inbound_messages
                SET webhook_status = 'failed',
                    webhook_attempts = ?,
                    webhook_http_status = ?,
                    webhook_error = ?
                WHERE id = ?
                "#,
            )
            .bind(attempts)
            .bind(code_opt.map(|c| c as i64))
            .bind(&err_msg)
            .bind(inbound_id)
            .execute(pool)
            .await;

            let _ = sqlx::query(
                "UPDATE devices SET webhook_last_status = ?, webhook_last_at = ?, updated_at = ? WHERE id = ?",
            )
            .bind(&status_summary)
            .bind(&now_str)
            .bind(&now_str)
            .bind(&device.id)
            .execute(pool)
            .await;

            if let Ok(log) = db::insert_activity_log(
                pool,
                "warn",
                "webhook",
                Some(&device.id),
                &format!("Gagal meneruskan pesan masuk #{inbound_id} ke webhook: {err_msg}"),
                None,
            )
            .await
            {
                let _ = events_tx.send(LiveEvent::ActivityLogged { log });
            }
        }
    }

    if let Ok(updated) = sqlx::query_as::<_, InboundMessage>("SELECT * FROM inbound_messages WHERE id = ?")
        .bind(inbound_id)
        .fetch_one(pool)
        .await
    {
        let _ = events_tx.send(LiveEvent::InboundReceived { inbound: updated });
    }
    let _ = events_tx.send(LiveEvent::DevicesChanged);
}

pub fn build_test_webhook_payload(device: &Device) -> String {
    let now: DateTime<Utc> = Utc::now();
    let payload: Value = json!({
        "event": "webhook.test",
        "device_id": device.id,
        "device_phone": device.phone_number,
        "device_label": device.label,
        "timestamp": now.to_rfc3339(),
        "message": {
            "id": "TEST-MSG-0001",
            "chat_jid": "6281234567890@s.whatsapp.net",
            "sender_jid": "6281234567890@s.whatsapp.net",
            "sender_phone": "6281234567890",
            "push_name": "Pelanggan Uji",
            "is_group": false,
            "is_from_me": false,
            "type": "text",
            "text": "Halo, ini pesan simulasi test webhook dari al-blaster.",
            "caption": null,
            "timestamp": now.to_rfc3339(),
        }
    });
    payload.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{Router, body::Bytes, extract::State as AxumState, http::HeaderMap, routing::post};
    use std::sync::Arc;
    use tokio::net::TcpListener;
    use tokio::sync::Mutex;

    #[test]
    fn hmac_signature_is_deterministic_hex() {
        let sig = sign_webhook_payload("supersecret", b"{\"hello\":\"world\"}").unwrap();
        assert!(sig.starts_with("sha256="));
        assert_eq!(sig.len(), 7 + 64);
        assert!(sign_webhook_payload("", b"abc").is_none());
    }

    #[tokio::test]
    async fn send_webhook_once_includes_hmac_and_api_key_headers() {
        #[derive(Clone, Default)]
        struct Capture {
            headers: Arc<Mutex<Vec<(String, String)>>>,
            body: Arc<Mutex<String>>,
        }

        let cap = Capture::default();
        let router = Router::new()
            .route(
                "/hook",
                post(
                    |AxumState(c): AxumState<Capture>, hdrs: HeaderMap, body: Bytes| async move {
                        let mut out = c.headers.lock().await;
                        for (k, v) in hdrs.iter() {
                            if let Ok(s) = v.to_str() {
                                out.push((k.as_str().to_string(), s.to_string()));
                            }
                        }
                        *c.body.lock().await = String::from_utf8_lossy(&body).to_string();
                        "ok"
                    },
                ),
            )
            .with_state(cap.clone());

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, router).await;
        });

        let client = reqwest::Client::new();
        let payload = r#"{"event":"message.received"}"#;
        let code = send_webhook_once(
            &client,
            10,
            "wa-1",
            &format!("http://{addr}/hook"),
            "dev-wh-key-123",
            "wh-secret-abc",
            "message.received",
            payload,
        )
        .await
        .unwrap();
        assert_eq!(code, 200);

        let hdrs = cap.headers.lock().await;
        let expected_sig = sign_webhook_payload("wh-secret-abc", payload.as_bytes()).unwrap();
        assert!(hdrs.iter().any(|(k, v)| k == "x-webhook-signature-256" && v == &expected_sig));
        assert!(hdrs.iter().any(|(k, v)| k == "x-webhook-api-key" && v == "dev-wh-key-123"));
        assert!(hdrs.iter().any(|(k, v)| k == "authorization" && v == "Bearer dev-wh-key-123"));
        assert!(hdrs.iter().any(|(k, v)| k == "x-webhook-device-id" && v == "wa-1"));
        assert_eq!(&*cap.body.lock().await, payload);
    }
}
