use crate::models::Settings;
use reqwest::{Client, StatusCode, multipart};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::time::Duration;

/// HTTP client communicating with the external GoWA (`go-whatsapp-web-multidevice`) server.
#[derive(Clone)]
pub struct GowaClient {
    http: Client,
}

#[derive(Debug, Clone, Serialize)]
pub struct GowaDeviceSummary {
    pub id: String,
    pub label: String,
    pub phone_number: String,
    pub jid: String,
    pub state: String,
    pub omit_device_header: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct GowaHealthResult {
    pub reachable: bool,
    pub status_code: u16,
    pub version: Option<String>,
    pub devices: Vec<GowaDeviceSummary>,
    pub detail: String,
}

#[derive(Debug, Clone)]
pub struct GowaSendSuccess {
    pub message_id: Option<String>,
}

#[derive(Debug, Clone)]
pub enum GowaSendError {
    /// Device logged out or disconnected in GoWA.
    DeviceDisconnected(String),
    /// WhatsApp/GoWA rate limit or timelock signal.
    RateLimitedOrTimelock(String),
    /// Invalid request / recipient / media payload (permanent failure).
    InvalidPayload(String),
    /// Basic auth mismatch or unauthorized on GoWA.
    Unauthorized(String),
    /// Network timeout, 5xx, or transient gateway error.
    Transient(String),
}

impl std::fmt::Display for GowaSendError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            GowaSendError::DeviceDisconnected(m) => write!(f, "Device terputus/logout: {m}"),
            GowaSendError::RateLimitedOrTimelock(m) => write!(f, "Rate limit / timelock: {m}"),
            GowaSendError::InvalidPayload(m) => write!(f, "Payload/tujuan tidak valid: {m}"),
            GowaSendError::Unauthorized(m) => write!(f, "Auth GoWA gagal: {m}"),
            GowaSendError::Transient(m) => write!(f, "Gangguan sementara GoWA: {m}"),
        }
    }
}

#[derive(Debug, Deserialize)]
struct GowaEnvelope<T> {
    #[allow(dead_code)]
    code: Option<String>,
    #[allow(dead_code)]
    message: Option<String>,
    results: Option<T>,
}

#[derive(Debug, Deserialize)]
struct GowaDeviceItemV8 {
    id: String,
    phone_number: Option<String>,
    display_name: Option<String>,
    state: Option<String>,
    jid: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GowaAppDeviceItem {
    name: Option<String>,
    device: String,
    jid: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GowaAppInfo {
    version: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GowaAppStatus {
    is_connected: Option<bool>,
    is_logged_in: Option<bool>,
    device_id: Option<String>,
    jid: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GowaSendResult {
    message_id: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GowaUserCheckResult {
    is_on_whatsapp: Option<bool>,
}

impl GowaClient {
    pub fn new() -> Self {
        let http = Client::builder()
            .timeout(Duration::from_secs(25))
            .connect_timeout(Duration::from_secs(8))
            .build()
            .expect("reqwest client builds");

        Self { http }
    }

    fn base_url(settings: &Settings) -> String {
        settings.gowa_base_url.trim().trim_end_matches('/').to_string()
    }

    fn apply_auth(
        req: reqwest::RequestBuilder,
        settings: &Settings,
        device_id: Option<&str>,
    ) -> reqwest::RequestBuilder {
        let mut req = if !settings.gowa_username.is_empty() || !settings.gowa_password.is_empty() {
            req.basic_auth(&settings.gowa_username, Some(&settings.gowa_password))
        } else {
            req
        };

        if let Some(id) = device_id.filter(|d| !d.is_empty()) {
            req = req.header("X-Device-Id", id);
        }

        req
    }

    /// Test GoWA health, server version (`/app/info`), and enumerate available devices.
    pub async fn probe_health(&self, settings: &Settings) -> GowaHealthResult {
        let base = Self::base_url(settings);
        if base.is_empty() {
            return GowaHealthResult {
                reachable: false,
                status_code: 0,
                version: None,
                devices: vec![],
                detail: "URL GoWA belum dikonfigurasi".to_string(),
            };
        }

        let health_resp = self.http.get(format!("{base}/health")).send().await;
        let status_code = match health_resp {
            Ok(resp) => resp.status().as_u16(),
            Err(err) => {
                return GowaHealthResult {
                    reachable: false,
                    status_code: 0,
                    version: None,
                    devices: vec![],
                    detail: format!("Tidak dapat menghubungi GoWA di {base}: {err}"),
                };
            }
        };

        let version = self.fetch_version(settings).await;
        match self.list_devices(settings).await {
            Ok(devices) => GowaHealthResult {
                reachable: true,
                status_code,
                version,
                detail: format!("Terhubung ke GoWA ({} perangkat ditemukan)", devices.len()),
                devices,
            },
            Err(err) => GowaHealthResult {
                reachable: status_code > 0,
                status_code,
                version,
                devices: vec![],
                detail: format!("GoWA merespons HTTP {status_code}, tetapi gagal mengambil perangkat: {err}"),
            },
        }
    }

    async fn fetch_version(&self, settings: &Settings) -> Option<String> {
        let base = Self::base_url(settings);
        let req = Self::apply_auth(self.http.get(format!("{base}/app/info")), settings, None);
        let resp = req.send().await.ok()?;
        if !resp.status().is_success() {
            return None;
        }
        let body: GowaEnvelope<GowaAppInfo> = resp.json().await.ok()?;
        body.results.and_then(|r| r.version)
    }

    /// Fetch devices from GoWA v8+ `GET /devices`, falling back to `GET /app/devices`
    /// and `GET /app/status` for single-device setups.
    pub async fn list_devices(&self, settings: &Settings) -> Result<Vec<GowaDeviceSummary>, String> {
        let base = Self::base_url(settings);

        let v8_resp = Self::apply_auth(self.http.get(format!("{base}/devices")), settings, None)
            .send()
            .await
            .map_err(|e| format!("Koneksi gagal: {e}"))?;

        if v8_resp.status() == StatusCode::UNAUTHORIZED {
            return Err("Autentikasi Basic Auth GoWA ditolak (401 Unauthorized)".to_string());
        }

        if v8_resp.status().is_success() {
            let parsed: GowaEnvelope<Vec<GowaDeviceItemV8>> = v8_resp
                .json()
                .await
                .map_err(|e| format!("Format respons /devices tidak sesuai: {e}"))?;
            let items = parsed.results.unwrap_or_default();
            if !items.is_empty() {
                return Ok(items
                    .into_iter()
                    .map(|d| GowaDeviceSummary {
                        label: d
                            .display_name
                            .filter(|s| !s.is_empty())
                            .or_else(|| d.phone_number.clone())
                            .unwrap_or_else(|| d.id.clone()),
                        phone_number: d.phone_number.unwrap_or_default(),
                        jid: d.jid.unwrap_or_default(),
                        state: d.state.unwrap_or_else(|| "unknown".to_string()),
                        id: d.id,
                        omit_device_header: false,
                    })
                    .collect());
            }
        }

        // Fallback to `/app/devices`
        let app_resp = Self::apply_auth(
            self.http.get(format!("{base}/app/devices")),
            settings,
            None,
        )
        .send()
        .await
        .map_err(|e| format!("Koneksi /app/devices gagal: {e}"))?;

        if app_resp.status().is_success() {
            if let Ok(parsed) = app_resp.json::<GowaEnvelope<Vec<GowaAppDeviceItem>>>().await {
                let items = parsed.results.unwrap_or_default();
                if !items.is_empty() {
                    return Ok(items
                        .into_iter()
                        .map(|d| {
                            let phone = d
                                .jid
                                .as_deref()
                                .and_then(|j| j.split('@').next())
                                .unwrap_or("")
                                .to_string();
                            GowaDeviceSummary {
                                label: d.name.filter(|s| !s.is_empty()).unwrap_or_else(|| d.device.clone()),
                                phone_number: phone,
                                jid: d.jid.unwrap_or_default(),
                                state: "logged_in".to_string(),
                                id: d.device,
                                omit_device_header: false,
                            }
                        })
                        .collect());
                }
            }
        }

        // Fallback to single-device `/app/status` (using optional gowa_default_device_id)
        let default_id = settings.gowa_default_device_id.trim();
        let header_id = if default_id.is_empty() {
            None
        } else {
            Some(default_id)
        };
        let status_resp = Self::apply_auth(
            self.http.get(format!("{base}/app/status")),
            settings,
            header_id,
        )
        .send()
        .await
        .map_err(|e| format!("Koneksi /app/status gagal: {e}"))?;

        if status_resp.status().is_success() {
            if let Ok(parsed) = status_resp.json::<GowaEnvelope<GowaAppStatus>>().await {
                if let Some(st) = parsed.results {
                    let is_logged_in = st.is_logged_in.unwrap_or(false);
                    let is_connected = st.is_connected.unwrap_or(false);
                    let state = if is_logged_in {
                        "logged_in"
                    } else if is_connected {
                        "connected"
                    } else {
                        "disconnected"
                    };

                    let resolved_id = st
                        .device_id
                        .filter(|s| !s.is_empty())
                        .or_else(|| {
                            if default_id.is_empty() {
                                None
                            } else {
                                Some(default_id.to_string())
                            }
                        })
                        .unwrap_or_else(|| "default".to_string());

                    let omit_header = resolved_id == "default" && default_id.is_empty();
                    let phone = st
                        .jid
                        .as_deref()
                        .and_then(|j| j.split('@').next())
                        .unwrap_or("")
                        .to_string();

                    return Ok(vec![GowaDeviceSummary {
                        id: resolved_id,
                        label: if phone.is_empty() {
                            "Default GoWA Device".to_string()
                        } else {
                            phone.clone()
                        },
                        phone_number: phone,
                        jid: st.jid.unwrap_or_default(),
                        state: state.to_string(),
                        omit_device_header: omit_header,
                    }]);
                }
            }
        }

        Ok(vec![])
    }

    /// Check whether a recipient phone number is registered on WhatsApp (`GET /user/check`).
    pub async fn check_number(
        &self,
        settings: &Settings,
        device_id: Option<&str>,
        phone: &str,
    ) -> Result<bool, GowaSendError> {
        let base = Self::base_url(settings);
        let req = Self::apply_auth(
            self.http
                .get(format!("{base}/user/check"))
                .query(&[("phone", phone)]),
            settings,
            device_id,
        );

        let resp = req
            .send()
            .await
            .map_err(|e| GowaSendError::Transient(e.to_string()))?;

        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();

        if !status.is_success() {
            return Err(classify_error(status, &text));
        }

        let parsed: GowaEnvelope<GowaUserCheckResult> = serde_json::from_str(&text)
            .map_err(|e| GowaSendError::Transient(format!("Respons /user/check invalid: {e}")))?;

        Ok(parsed
            .results
            .and_then(|r| r.is_on_whatsapp)
            .unwrap_or(true))
    }

    /// Best-effort typing indicator (`POST /send/chat-presence`). Never aborts sending if unsupported.
    pub async fn send_typing_presence(
        &self,
        settings: &Settings,
        device_id: Option<&str>,
        phone: &str,
        action: &str,
    ) {
        let base = Self::base_url(settings);
        let req = Self::apply_auth(
            self.http.post(format!("{base}/send/chat-presence")).json(&serde_json::json!({
                "phone": phone,
                "action": action,
            })),
            settings,
            device_id,
        );
        let _ = req.send().await;
    }

    /// Send a text, image URL, or file URL message via GoWA.
    pub async fn send_message(
        &self,
        settings: &Settings,
        device_id: Option<&str>,
        phone: &str,
        message_type: &str,
        text: &str,
        media_url: &str,
    ) -> Result<GowaSendSuccess, GowaSendError> {
        let base = Self::base_url(settings);
        if base.is_empty() {
            return Err(GowaSendError::Transient("URL GoWA kosong".to_string()));
        }

        let resp = match message_type {
            "image" => {
                if media_url.trim().is_empty() {
                    return Err(GowaSendError::InvalidPayload(
                        "image_url wajib diisi untuk pesan gambar".to_string(),
                    ));
                }
                let form = multipart::Form::new()
                    .text("phone", phone.to_string())
                    .text("caption", text.to_string())
                    .text("image_url", media_url.trim().to_string());
                Self::apply_auth(
                    self.http.post(format!("{base}/send/image")).multipart(form),
                    settings,
                    device_id,
                )
                .send()
                .await
            }
            "file" => {
                if media_url.trim().is_empty() {
                    return Err(GowaSendError::InvalidPayload(
                        "file_url wajib diisi untuk pesan file".to_string(),
                    ));
                }
                let form = multipart::Form::new()
                    .text("phone", phone.to_string())
                    .text("caption", text.to_string())
                    .text("file_url", media_url.trim().to_string());
                Self::apply_auth(
                    self.http.post(format!("{base}/send/file")).multipart(form),
                    settings,
                    device_id,
                )
                .send()
                .await
            }
            _ => {
                Self::apply_auth(
                    self.http
                        .post(format!("{base}/send/message"))
                        .json(&serde_json::json!({
                            "phone": phone,
                            "message": text,
                        })),
                    settings,
                    device_id,
                )
                .send()
                .await
            }
        }
        .map_err(|e| GowaSendError::Transient(format!("Gagal mengirim request ke GoWA: {e}")))?;

        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();

        if !status.is_success() {
            return Err(classify_error(status, &body));
        }

        let parsed = serde_json::from_str::<GowaEnvelope<GowaSendResult>>(&body).ok();
        let message_id = parsed.and_then(|e| e.results).and_then(|r| r.message_id);

        Ok(GowaSendSuccess { message_id })
    }
}

fn extract_gowa_error_message(body: &str) -> String {
    if let Ok(v) = serde_json::from_str::<Value>(body) {
        if let Some(msg) = v.get("message").and_then(|m| m.as_str()) {
            return msg.to_string();
        }
    }
    let trimmed = body.trim();
    if trimmed.is_empty() {
        "Respons kosong dari GoWA".to_string()
    } else {
        trimmed.chars().take(240).collect()
    }
}

fn classify_error(status: StatusCode, body: &str) -> GowaSendError {
    let msg = extract_gowa_error_message(body);
    let lower = msg.to_ascii_lowercase();

    if status == StatusCode::UNAUTHORIZED || status == StatusCode::FORBIDDEN {
        return GowaSendError::Unauthorized(msg);
    }

    if lower.contains("timelock")
        || lower.contains("rate limit")
        || lower.contains("too many")
        || status == StatusCode::TOO_MANY_REQUESTS
    {
        return GowaSendError::RateLimitedOrTimelock(msg);
    }

    if lower.contains("not loggin")
        || lower.contains("not logged")
        || lower.contains("disconnected")
        || lower.contains("websocket")
        || lower.contains("client is not connected")
    {
        return GowaSendError::DeviceDisconnected(msg);
    }

    if status == StatusCode::BAD_REQUEST || status == StatusCode::NOT_FOUND {
        return GowaSendError::InvalidPayload(msg);
    }

    GowaSendError::Transient(format!("HTTP {}: {msg}", status.as_u16()))
}
