use crate::db;
use crate::models::{LiveEvent, PairingSnapshot};
use async_trait::async_trait;
use chrono::{DateTime, Duration, Utc};
use qrcode::QrCode;
use qrcode::render::svg;
use sqlx::SqlitePool;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::sync::{Notify, RwLock, broadcast};
use tracing::{error, info, warn};
use whatsapp_rust::media::{self, DocumentOptions, ImageOptions};
use whatsapp_rust::pair_code::PairCodeOptions;
use whatsapp_rust::prelude::*;
use whatsapp_rust::upload::UploadOptions;
use whatsapp_rust::wacore::download::MediaType;
use whatsapp_rust::wacore::store::DevicePropsOverride;
use whatsapp_rust::wacore::types::events::EventKind;
use whatsapp_rust::waproto::whatsapp::device_props::PlatformType;
use whatsapp_rust_sqlite_storage::SqliteStore;

const MAX_MEDIA_BYTES: usize = 25 * 1024 * 1024;

#[derive(Debug, Clone)]
pub struct WaSendSuccess {
    pub message_id: Option<String>,
}

#[derive(Debug, Clone)]
pub enum WaSendError {
    DeviceDisconnected(String),
    RateLimitedOrTimelock(String),
    InvalidPayload(String),
    Transient(String),
}

impl std::fmt::Display for WaSendError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            WaSendError::DeviceDisconnected(m) => write!(f, "Perangkat terputus/logout: {m}"),
            WaSendError::RateLimitedOrTimelock(m) => write!(f, "Rate limit / timelock: {m}"),
            WaSendError::InvalidPayload(m) => write!(f, "Payload/tujuan tidak valid: {m}"),
            WaSendError::Transient(m) => write!(f, "Gangguan sementara WhatsApp: {m}"),
        }
    }
}

#[derive(Debug, Clone)]
pub struct DeviceRuntimeSnapshot {
    pub state: String,
    pub phone_number: String,
    pub jid: String,
}

#[async_trait]
pub trait WaGateway: Send + Sync {
    async fn check_number(&self, device_id: &str, phone: &str) -> Result<bool, WaSendError>;
    async fn send_typing(&self, device_id: &str, recipient: &str, composing: bool);
    async fn send_message(
        &self,
        device_id: &str,
        recipient: &str,
        message_type: &str,
        text: &str,
        media_url: &str,
    ) -> Result<WaSendSuccess, WaSendError>;

    async fn list_runtime_states(&self) -> HashMap<String, DeviceRuntimeSnapshot>;
    async fn start_session(
        &self,
        device_id: &str,
        phone_for_pair_code: Option<String>,
    ) -> Result<(), String>;
    async fn request_pair_code(&self, device_id: &str, phone: &str, custom_code: Option<String>) -> Result<String, String>;
    async fn disconnect_session(&self, device_id: &str) -> Result<(), String>;
    async fn logout_session(&self, device_id: &str) -> Result<(), String>;
    async fn delete_session(&self, device_id: &str) -> Result<(), String>;
    async fn get_pairing_state(&self, device_id: &str) -> Option<PairingSnapshot>;
    async fn shutdown_all(&self);
}

struct ManagedSession {
    client: Arc<Client>,
    handle: BotHandle,
}

#[derive(Clone)]
pub struct NativeWaGateway {
    pool: SqlitePool,
    sessions_dir: PathBuf,
    device_display_name: String,
    wake: Arc<Notify>,
    events_tx: broadcast::Sender<LiveEvent>,
    http: reqwest::Client,
    sessions: Arc<RwLock<HashMap<String, ManagedSession>>>,
    pairing: Arc<RwLock<HashMap<String, PairingSnapshot>>>,
}

impl NativeWaGateway {
    pub fn new(
        pool: SqlitePool,
        sessions_dir: PathBuf,
        device_display_name: String,
        wake: Arc<Notify>,
        events_tx: broadcast::Sender<LiveEvent>,
    ) -> Self {
        let http = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(30))
            .connect_timeout(std::time::Duration::from_secs(10))
            .build()
            .expect("reqwest media client builds");

        Self {
            pool,
            sessions_dir,
            device_display_name,
            wake,
            events_tx,
            http,
            sessions: Arc::new(RwLock::new(HashMap::new())),
            pairing: Arc::new(RwLock::new(HashMap::new())),
        }
    }

    pub async fn bootstrap_existing_sessions(&self) {
        if let Err(err) = tokio::fs::create_dir_all(&self.sessions_dir).await {
            error!(
                "Gagal membuat direktori session WhatsApp {}: {err}",
                self.sessions_dir.display()
            );
            return;
        }

        let devices = match db::list_devices(&self.pool).await {
            Ok(d) => d,
            Err(err) => {
                error!("Gagal membaca daftar perangkat saat startup: {err}");
                return;
            }
        };

        for dev in devices {
            let session_db = self.session_db_path(&dev.id);
            if dev.enabled && session_db.is_file() {
                if let Err(err) = self.start_session(&dev.id, None).await {
                    warn!("Gagal auto-start session perangkat {}: {err}", dev.id);
                }
            } else if dev.gowa_state != "disconnected" {
                let now = Utc::now().to_rfc3339();
                let _ = sqlx::query(
                    "UPDATE devices SET gowa_state = 'disconnected', updated_at = ? WHERE id = ?",
                )
                .bind(&now)
                .bind(&dev.id)
                .execute(&self.pool)
                .await;
            }
        }
    }

    fn session_db_path(&self, device_id: &str) -> PathBuf {
        self.sessions_dir.join(format!("{device_id}.db"))
    }

    fn emit(&self, event: LiveEvent) {
        let _ = self.events_tx.send(event);
    }

    async fn log_activity(
        &self,
        level: &str,
        category: &str,
        device_id: Option<&str>,
        message: &str,
    ) {
        if let Ok(log) =
            db::insert_activity_log(&self.pool, level, category, device_id, message, None).await
        {
            self.emit(LiveEvent::ActivityLogged { log });
        }
    }

    async fn set_pairing_snapshot(&self, snap: PairingSnapshot) {
        {
            let mut guard = self.pairing.write().await;
            guard.insert(snap.device_id.clone(), snap.clone());
        }
        self.emit(LiveEvent::PairingUpdated { pairing: snap });
    }

    async fn get_active_client(&self, device_id: &str) -> Result<Arc<Client>, WaSendError> {
        let guard = self.sessions.read().await;
        let session = guard.get(device_id).ok_or_else(|| {
            WaSendError::DeviceDisconnected(format!(
                "Sesi perangkat '{device_id}' belum aktif — silakan hubungkan di menu Perangkat WA"
            ))
        })?;
        Ok(Arc::clone(&session.client))
    }

    async fn stop_existing_session(&self, device_id: &str) {
        let prev = {
            let mut guard = self.sessions.write().await;
            guard.remove(device_id)
        };
        if let Some(session) = prev {
            session.client.disconnect().await;
            session.handle.abort();
        }
    }

    async fn remove_session_files(&self, device_id: &str) {
        let base = self.session_db_path(device_id);
        for suffix in ["", "-wal", "-shm"] {
            let mut path_os = base.as_os_str().to_os_string();
            path_os.push(suffix);
            let p = PathBuf::from(path_os);
            if p.exists() {
                let _ = tokio::fs::remove_file(p).await;
            }
        }
    }
}

#[async_trait]
impl WaGateway for NativeWaGateway {
    async fn check_number(&self, device_id: &str, phone: &str) -> Result<bool, WaSendError> {
        let client = self.get_active_client(device_id).await?;
        if !client.is_connected() || !client.is_logged_in() {
            return Err(WaSendError::DeviceDisconnected(
                "Perangkat belum terhubung ke WhatsApp".to_string(),
            ));
        }

        let jid = parse_target_jid(phone)?;
        if !jid.is_pn() && !jid.is_lid() {
            return Ok(true);
        }

        let results = client
            .contacts()
            .is_on_whatsapp(&[jid])
            .await
            .map_err(|e| WaSendError::Transient(format!("Gagal cek nomor WhatsApp: {e}")))?;
        Ok(results.first().map(|r| r.is_registered).unwrap_or(true))
    }

    async fn send_typing(&self, device_id: &str, recipient: &str, composing: bool) {
        let Ok(client) = self.get_active_client(device_id).await else {
            return;
        };
        if !client.is_connected() || !client.is_logged_in() {
            return;
        }
        let Ok(jid) = parse_target_jid(recipient) else {
            return;
        };
        if composing {
            let _ = client.chatstate().send_composing(&jid).await;
        } else {
            let _ = client.chatstate().send_paused(&jid).await;
        }
    }

    async fn send_message(
        &self,
        device_id: &str,
        recipient: &str,
        message_type: &str,
        text: &str,
        media_url: &str,
    ) -> Result<WaSendSuccess, WaSendError> {
        let client = self.get_active_client(device_id).await?;
        if !client.is_connected() || !client.is_logged_in() {
            return Err(WaSendError::DeviceDisconnected(
                "Perangkat belum login atau sedang terputus".to_string(),
            ));
        }

        let to = parse_target_jid(recipient)?;
        let wa_msg = match message_type {
            "image" => {
                if media_url.trim().is_empty() {
                    return Err(WaSendError::InvalidPayload(
                        "media_url wajib diisi untuk pesan gambar".to_string(),
                    ));
                }
                let (bytes, mime, _) = download_media(&self.http, media_url.trim(), "image/jpeg").await?;
                let uploaded = client
                    .upload(bytes, MediaType::Image, UploadOptions::default())
                    .await
                    .map_err(|e| WaSendError::Transient(format!("Upload gambar ke WhatsApp gagal: {e}")))?;
                media::image_message(
                    uploaded,
                    ImageOptions {
                        caption: (!text.is_empty()).then(|| text.to_string()),
                        mimetype: Some(mime),
                        ..Default::default()
                    },
                )
            }
            "file" => {
                if media_url.trim().is_empty() {
                    return Err(WaSendError::InvalidPayload(
                        "media_url wajib diisi untuk pesan dokumen/file".to_string(),
                    ));
                }
                let (bytes, mime, filename) =
                    download_media(&self.http, media_url.trim(), "application/octet-stream").await?;
                let uploaded = client
                    .upload(bytes, MediaType::Document, UploadOptions::default())
                    .await
                    .map_err(|e| WaSendError::Transient(format!("Upload dokumen ke WhatsApp gagal: {e}")))?;
                media::document_message(
                    uploaded,
                    DocumentOptions {
                        mimetype: Some(mime),
                        file_name: filename,
                        caption: (!text.is_empty()).then(|| text.to_string()),
                        ..Default::default()
                    },
                )
            }
            _ => wa::Message::text(text),
        };

        let res = client
            .send_message(to, wa_msg)
            .await
            .map_err(classify_send_error)?;

        Ok(WaSendSuccess {
            message_id: Some(res.message_id),
        })
    }

    async fn list_runtime_states(&self) -> HashMap<String, DeviceRuntimeSnapshot> {
        let guard = self.sessions.read().await;
        let pairing_guard = self.pairing.read().await;
        let mut out = HashMap::new();

        for (id, sess) in guard.iter() {
            let state = if sess.client.is_connected() && sess.client.is_logged_in() {
                "logged_in".to_string()
            } else if pairing_guard
                .get(id)
                .is_some_and(|p| p.status == "qr_ready" || p.status == "pair_code_ready" || p.status == "connecting")
            {
                "pairing".to_string()
            } else if sess.client.is_connected() {
                "connected".to_string()
            } else {
                "disconnected".to_string()
            };

            let pn_jid = sess.client.pn();
            let phone_number = pn_jid.as_ref().map(|j| j.user.to_string()).unwrap_or_default();
            let jid = pn_jid.as_ref().map(|j| j.to_string()).unwrap_or_default();

            out.insert(
                id.clone(),
                DeviceRuntimeSnapshot {
                    state,
                    phone_number,
                    jid,
                },
            );
        }
        out
    }

    async fn start_session(
        &self,
        device_id: &str,
        phone_for_pair_code: Option<String>,
    ) -> Result<(), String> {
        let device_id = device_id.trim().to_string();
        if device_id.is_empty() {
            return Err("device_id tidak boleh kosong".to_string());
        }

        tokio::fs::create_dir_all(&self.sessions_dir)
            .await
            .map_err(|e| format!("Gagal membuat folder sessions: {e}"))?;

        self.stop_existing_session(&device_id).await;

        let db_path = self.session_db_path(&device_id);
        let db_path_str = db_path
            .to_str()
            .ok_or_else(|| "Path file session tidak valid UTF-8".to_string())?;

        let store = SqliteStore::new(db_path_str)
            .await
            .map_err(|e| format!("Gagal membuka session store SQLite untuk '{device_id}': {e}"))?;

        let now_str = Utc::now().to_rfc3339();
        let _ = sqlx::query("UPDATE devices SET gowa_state = 'connecting', updated_at = ? WHERE id = ?")
            .bind(&now_str)
            .bind(&device_id)
            .execute(&self.pool)
            .await;

        self.set_pairing_snapshot(PairingSnapshot {
            device_id: device_id.clone(),
            status: "connecting".to_string(),
            qr_code: None,
            qr_svg: None,
            pair_code: None,
            expires_at: None,
            error: None,
            updated_at: now_str,
        })
        .await;
        self.emit(LiveEvent::DevicesChanged);

        let live_device_name = db::get_settings(&self.pool)
            .await
            .ok()
            .map(|s| s.wa_device_name.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| self.device_display_name.clone());

        let mut builder = Bot::builder()
            .with_backend(store)
            .with_device_props(
                DevicePropsOverride::new()
                    .with_os(live_device_name)
                    .with_platform_type(PlatformType::CHROME),
            )
            .skip_history_sync()
            .with_event_delivery(EventDelivery::Ordered { capacity: 128 });

        if let Some(phone) = phone_for_pair_code
            .map(|p| sanitize_pair_phone(&p))
            .filter(|p| !p.is_empty())
        {
            builder = builder.with_pair_code(PairCodeOptions {
                phone_number: phone,
                ..Default::default()
            });
        }

        let gw = self.clone();
        let dev_id = device_id.clone();
        let interesting_events = [
            EventKind::Connected,
            EventKind::Disconnected,
            EventKind::PairSuccess,
            EventKind::PairError,
            EventKind::LoggedOut,
            EventKind::PairingQrCode,
            EventKind::PairingCode,
            EventKind::PairingCodeRefresh,
            EventKind::PairingCodeError,
            EventKind::PairingQrCodesExhausted,
            EventKind::TemporaryBan,
            EventKind::ConnectFailure,
            EventKind::StreamReplaced,
            EventKind::StreamError,
            EventKind::ServerAck,
            EventKind::Messages,
        ];

        builder = builder.on_event_for(&interesting_events, move |event, client| {
            let gw = gw.clone();
            let dev_id = dev_id.clone();
            async move {
                gw.handle_wa_event(&dev_id, &event, &client).await;
            }
        });

        let bot = builder
            .build()
            .await
            .map_err(|e| format!("Gagal membangun client WhatsApp untuk '{device_id}': {e}"))?;

        let client = bot.client();
        let handle = bot.spawn();

        let prev = {
            let mut guard = self.sessions.write().await;
            guard.insert(device_id.clone(), ManagedSession { client, handle })
        };
        if let Some(prev) = prev {
            prev.client.disconnect().await;
            prev.handle.abort();
        }

        info!("Session WhatsApp '{device_id}' dimulai");
        Ok(())
    }

    async fn request_pair_code(
        &self,
        device_id: &str,
        phone: &str,
        custom_code: Option<String>,
    ) -> Result<String, String> {
        let clean_phone = sanitize_pair_phone(phone);
        if clean_phone.len() < 7 {
            return Err("Nomor WhatsApp tidak valid untuk pairing code".to_string());
        }

        let maybe_client = {
            let guard = self.sessions.read().await;
            guard.get(device_id).map(|s| Arc::clone(&s.client))
        };

        let Some(client) = maybe_client else {
            self.start_session(device_id, Some(clean_phone)).await?;
            return Ok("REQUESTED".to_string());
        };

        if client.is_logged_in() {
            return Err("Perangkat ini sudah terhubung ke WhatsApp".to_string());
        }

        let _ = client.cancel_pair_code().await;
        let opts = PairCodeOptions {
            phone_number: clean_phone,
            custom_code: custom_code
                .map(|c| c.trim().to_string())
                .filter(|c| !c.is_empty()),
            ..Default::default()
        };
        let code = client
            .pair_with_code(opts)
            .await
            .map_err(|e| format!("Gagal meminta pairing code: {e}"))?;

        Ok(code)
    }

    async fn disconnect_session(&self, device_id: &str) -> Result<(), String> {
        self.stop_existing_session(device_id).await;
        let now = Utc::now().to_rfc3339();
        let _ = sqlx::query(
            "UPDATE devices SET gowa_state = 'disconnected', updated_at = ? WHERE id = ?",
        )
        .bind(&now)
        .bind(device_id)
        .execute(&self.pool)
        .await;

        self.set_pairing_snapshot(PairingSnapshot {
            device_id: device_id.to_string(),
            status: "idle".to_string(),
            qr_code: None,
            qr_svg: None,
            pair_code: None,
            expires_at: None,
            error: None,
            updated_at: now,
        })
        .await;
        self.emit(LiveEvent::DevicesChanged);
        Ok(())
    }

    async fn logout_session(&self, device_id: &str) -> Result<(), String> {
        let prev = {
            let mut guard = self.sessions.write().await;
            guard.remove(device_id)
        };
        if let Some(session) = prev {
            session.client.logout().await;
            session.handle.abort();
        }
        self.remove_session_files(device_id).await;

        let now = Utc::now().to_rfc3339();
        let _ = sqlx::query(
            "UPDATE devices SET gowa_state = 'disconnected', phone_number = '', jid = '', last_error = NULL, updated_at = ? WHERE id = ?",
        )
        .bind(&now)
        .bind(device_id)
        .execute(&self.pool)
        .await;

        self.set_pairing_snapshot(PairingSnapshot {
            device_id: device_id.to_string(),
            status: "logged_out".to_string(),
            qr_code: None,
            qr_svg: None,
            pair_code: None,
            expires_at: None,
            error: None,
            updated_at: now,
        })
        .await;
        self.log_activity(
            "info",
            "whatsapp",
            Some(device_id),
            &format!("Perangkat '{device_id}' logout & sesi direset"),
        )
        .await;
        self.emit(LiveEvent::DevicesChanged);
        Ok(())
    }

    async fn delete_session(&self, device_id: &str) -> Result<(), String> {
        self.stop_existing_session(device_id).await;
        self.remove_session_files(device_id).await;
        {
            let mut guard = self.pairing.write().await;
            guard.remove(device_id);
        }
        Ok(())
    }

    async fn get_pairing_state(&self, device_id: &str) -> Option<PairingSnapshot> {
        let guard = self.pairing.read().await;
        guard.get(device_id).cloned()
    }

    async fn shutdown_all(&self) {
        let sessions: Vec<(String, ManagedSession)> = {
            let mut guard = self.sessions.write().await;
            guard.drain().collect()
        };

        for (id, session) in sessions {
            info!("Menutup sesi WhatsApp '{id}' dengan aman...");
            session.client.disconnect().await;
            let _ = tokio::time::timeout(
                std::time::Duration::from_secs(3),
                session.handle.shutdown(),
            )
            .await;
        }
    }
}

impl NativeWaGateway {
    async fn handle_wa_event(&self, device_id: &str, event: &Event, client: &Arc<Client>) {
        let now = Utc::now();
        let now_str = now.to_rfc3339();

        match event {
            Event::PairingQrCode(qr) => {
                let qr_svg = render_qr_svg(&qr.code);
                let expires_at = (now
                    + Duration::from_std(qr.timeout).unwrap_or_else(|_| Duration::seconds(20)))
                .to_rfc3339();
                let _ = sqlx::query(
                    "UPDATE devices SET gowa_state = 'pairing', updated_at = ? WHERE id = ?",
                )
                .bind(&now_str)
                .bind(device_id)
                .execute(&self.pool)
                .await;

                self.set_pairing_snapshot(PairingSnapshot {
                    device_id: device_id.to_string(),
                    status: "qr_ready".to_string(),
                    qr_code: Some(qr.code.clone()),
                    qr_svg,
                    pair_code: None,
                    expires_at: Some(expires_at),
                    error: None,
                    updated_at: now_str,
                })
                .await;
                self.emit(LiveEvent::DevicesChanged);
            }
            Event::PairingCode(pc) => {
                let expires_at = (now
                    + Duration::from_std(pc.timeout).unwrap_or_else(|_| Duration::seconds(180)))
                .to_rfc3339();
                let _ = sqlx::query(
                    "UPDATE devices SET gowa_state = 'pairing', updated_at = ? WHERE id = ?",
                )
                .bind(&now_str)
                .bind(device_id)
                .execute(&self.pool)
                .await;

                let existing = self.get_pairing_state(device_id).await;
                self.set_pairing_snapshot(PairingSnapshot {
                    device_id: device_id.to_string(),
                    status: "pair_code_ready".to_string(),
                    qr_code: existing.as_ref().and_then(|s| s.qr_code.clone()),
                    qr_svg: existing.and_then(|s| s.qr_svg),
                    pair_code: Some(pc.code.clone()),
                    expires_at: Some(expires_at),
                    error: None,
                    updated_at: now_str,
                })
                .await;
                self.emit(LiveEvent::DevicesChanged);
            }
            Event::PairingCodeError(err) => {
                let existing = self.get_pairing_state(device_id).await;
                self.set_pairing_snapshot(PairingSnapshot {
                    device_id: device_id.to_string(),
                    status: existing
                        .as_ref()
                        .map(|s| s.status.clone())
                        .unwrap_or_else(|| "error".to_string()),
                    qr_code: existing.as_ref().and_then(|s| s.qr_code.clone()),
                    qr_svg: existing.and_then(|s| s.qr_svg),
                    pair_code: None,
                    expires_at: None,
                    error: Some(err.error.clone()),
                    updated_at: now_str,
                })
                .await;
            }
            Event::PairingCodeRefresh(_) => {
                let existing = self.get_pairing_state(device_id).await;
                self.set_pairing_snapshot(PairingSnapshot {
                    device_id: device_id.to_string(),
                    status: existing
                        .as_ref()
                        .map(|s| s.status.clone())
                        .unwrap_or_else(|| "pairing".to_string()),
                    qr_code: existing.as_ref().and_then(|s| s.qr_code.clone()),
                    qr_svg: existing.and_then(|s| s.qr_svg),
                    pair_code: None,
                    expires_at: None,
                    error: Some("Pairing code kedaluwarsa — silakan minta ulang jika belum tertaut".to_string()),
                    updated_at: now_str,
                })
                .await;
            }
            Event::PairingQrCodesExhausted(_) => {
                let _ = sqlx::query(
                    "UPDATE devices SET gowa_state = 'disconnected', updated_at = ? WHERE id = ?",
                )
                .bind(&now_str)
                .bind(device_id)
                .execute(&self.pool)
                .await;

                self.set_pairing_snapshot(PairingSnapshot {
                    device_id: device_id.to_string(),
                    status: "expired".to_string(),
                    qr_code: None,
                    qr_svg: None,
                    pair_code: None,
                    expires_at: None,
                    error: Some("QR code kedaluwarsa. Klik Hubungkan untuk membuat QR baru.".to_string()),
                    updated_at: now_str,
                })
                .await;
                self.emit(LiveEvent::DevicesChanged);
            }
            Event::PairSuccess(ps) => {
                let phone = ps.id.user.to_string();
                let jid = ps.id.to_string();
                let fallback_label = if ps.business_name.trim().is_empty() {
                    phone.clone()
                } else {
                    ps.business_name.clone()
                };

                let _ = sqlx::query(
                    r#"
                    UPDATE devices
                    SET phone_number = ?,
                        jid = ?,
                        label = CASE WHEN label = '' OR label = id THEN ? ELSE label END,
                        gowa_state = 'logged_in',
                        last_error = NULL,
                        updated_at = ?
                    WHERE id = ?
                    "#,
                )
                .bind(&phone)
                .bind(&jid)
                .bind(&fallback_label)
                .bind(&now_str)
                .bind(device_id)
                .execute(&self.pool)
                .await;

                self.set_pairing_snapshot(PairingSnapshot {
                    device_id: device_id.to_string(),
                    status: "connected".to_string(),
                    qr_code: None,
                    qr_svg: None,
                    pair_code: None,
                    expires_at: None,
                    error: None,
                    updated_at: now_str,
                })
                .await;
                self.log_activity(
                    "success",
                    "whatsapp",
                    Some(device_id),
                    &format!("Perangkat '{device_id}' berhasil tertaut ke {phone}"),
                )
                .await;
                self.emit(LiveEvent::DevicesChanged);
                self.wake.notify_one();
            }
            Event::PairError(pe) => {
                let _ = sqlx::query(
                    "UPDATE devices SET gowa_state = 'disconnected', last_error = ?, updated_at = ? WHERE id = ?",
                )
                .bind(&pe.error)
                .bind(&now_str)
                .bind(device_id)
                .execute(&self.pool)
                .await;

                self.set_pairing_snapshot(PairingSnapshot {
                    device_id: device_id.to_string(),
                    status: "error".to_string(),
                    qr_code: None,
                    qr_svg: None,
                    pair_code: None,
                    expires_at: None,
                    error: Some(pe.error.clone()),
                    updated_at: now_str,
                })
                .await;
                self.log_activity(
                    "error",
                    "whatsapp",
                    Some(device_id),
                    &format!("Gagal menautkan perangkat '{device_id}': {}", pe.error),
                )
                .await;
                self.emit(LiveEvent::DevicesChanged);
            }
            Event::Connected(_) => {
                let pn = client.pn();
                let phone = pn.as_ref().map(|j| j.user.to_string()).unwrap_or_default();
                let jid = pn.as_ref().map(|j| j.to_string()).unwrap_or_default();
                let push = client.push_name();
                let fallback_label = if !push.trim().is_empty() {
                    push
                } else {
                    phone.clone()
                };

                let _ = sqlx::query(
                    r#"
                    UPDATE devices
                    SET phone_number = CASE WHEN ? != '' THEN ? ELSE phone_number END,
                        jid = CASE WHEN ? != '' THEN ? ELSE jid END,
                        label = CASE WHEN (label = '' OR label = id) AND ? != '' THEN ? ELSE label END,
                        gowa_state = 'logged_in',
                        last_error = NULL,
                        updated_at = ?
                    WHERE id = ?
                    "#,
                )
                .bind(&phone)
                .bind(&phone)
                .bind(&jid)
                .bind(&jid)
                .bind(&fallback_label)
                .bind(&fallback_label)
                .bind(&now_str)
                .bind(device_id)
                .execute(&self.pool)
                .await;

                self.set_pairing_snapshot(PairingSnapshot {
                    device_id: device_id.to_string(),
                    status: "connected".to_string(),
                    qr_code: None,
                    qr_svg: None,
                    pair_code: None,
                    expires_at: None,
                    error: None,
                    updated_at: now_str,
                })
                .await;
                self.log_activity(
                    "info",
                    "whatsapp",
                    Some(device_id),
                    &format!(
                        "Perangkat '{device_id}' terhubung ke WhatsApp{}",
                        if phone.is_empty() {
                            String::new()
                        } else {
                            format!(" ({phone})")
                        }
                    ),
                )
                .await;
                self.emit(LiveEvent::DevicesChanged);
                self.wake.notify_one();
            }
            Event::Disconnected(disc) => {
                let _ = sqlx::query(
                    "UPDATE devices SET gowa_state = 'disconnected', updated_at = ? WHERE id = ?",
                )
                .bind(&now_str)
                .bind(device_id)
                .execute(&self.pool)
                .await;

                if !disc.reason.is_clean_shutdown() {
                    self.log_activity(
                        "warn",
                        "whatsapp",
                        Some(device_id),
                        &format!("Koneksi WhatsApp '{device_id}' terputus: {}", disc.reason),
                    )
                    .await;
                }
                self.emit(LiveEvent::DevicesChanged);
            }
            Event::LoggedOut(info) => {
                let reason = format!("Logged out ({:?})", info.reason);
                let _ = sqlx::query(
                    "UPDATE devices SET gowa_state = 'disconnected', last_error = ?, updated_at = ? WHERE id = ?",
                )
                .bind(&reason)
                .bind(&now_str)
                .bind(device_id)
                .execute(&self.pool)
                .await;

                self.set_pairing_snapshot(PairingSnapshot {
                    device_id: device_id.to_string(),
                    status: "logged_out".to_string(),
                    qr_code: None,
                    qr_svg: None,
                    pair_code: None,
                    expires_at: None,
                    error: Some(reason.clone()),
                    updated_at: now_str,
                })
                .await;
                self.log_activity(
                    "error",
                    "whatsapp",
                    Some(device_id),
                    &format!("Perangkat '{device_id}' logout dari WhatsApp: {reason}"),
                )
                .await;
                self.emit(LiveEvent::DevicesChanged);
            }
            Event::TemporaryBan(ban) => {
                let until = (now + ban.expire).to_rfc3339();
                let msg = format!("TemporaryBan ({})", ban.code);
                let _ = sqlx::query(
                    "UPDATE devices SET timelock_until = ?, last_error = ?, updated_at = ? WHERE id = ?",
                )
                .bind(&until)
                .bind(&msg)
                .bind(&now_str)
                .bind(device_id)
                .execute(&self.pool)
                .await;

                self.log_activity(
                    "error",
                    "antiban",
                    Some(device_id),
                    &format!("WhatsApp temporary ban pada '{device_id}' hingga {until}: {msg}"),
                )
                .await;
                self.emit(LiveEvent::DevicesChanged);
            }
            Event::StreamReplaced(_) => {
                let msg = "StreamReplaced: sesi dibuka di tempat lain".to_string();
                let _ = sqlx::query(
                    "UPDATE devices SET gowa_state = 'disconnected', last_error = ?, updated_at = ? WHERE id = ?",
                )
                .bind(&msg)
                .bind(&now_str)
                .bind(device_id)
                .execute(&self.pool)
                .await;
                self.log_activity("warn", "whatsapp", Some(device_id), &msg)
                    .await;
                self.emit(LiveEvent::DevicesChanged);
            }
            Event::ConnectFailure(cf) => {
                let msg = cf
                    .message
                    .clone()
                    .unwrap_or_else(|| format!("ConnectFailure ({:?})", cf.reason));
                let _ = sqlx::query(
                    "UPDATE devices SET gowa_state = 'disconnected', last_error = ?, updated_at = ? WHERE id = ?",
                )
                .bind(&msg)
                .bind(&now_str)
                .bind(device_id)
                .execute(&self.pool)
                .await;

                if cf.reason.is_logged_out() {
                    self.set_pairing_snapshot(PairingSnapshot {
                        device_id: device_id.to_string(),
                        status: "logged_out".to_string(),
                        qr_code: None,
                        qr_svg: None,
                        pair_code: None,
                        expires_at: None,
                        error: Some(msg.clone()),
                        updated_at: now_str,
                    })
                    .await;
                }
                self.log_activity("error", "whatsapp", Some(device_id), &msg)
                    .await;
                self.emit(LiveEvent::DevicesChanged);
            }
            Event::StreamError(se) => {
                let msg = format!("StreamError: {}", se.code);
                self.log_activity("warn", "whatsapp", Some(device_id), &msg)
                    .await;
            }
            Event::ServerAck(ack) => {
                if let Some(ref code) = ack.error
                    && (code == "463" || code == "429")
                {
                    let pool = self.pool.clone();
                    let events_tx = self.events_tx.clone();
                    let client = Arc::clone(client);
                    let dev_id = device_id.to_string();
                    let code = code.clone();

                    tokio::spawn(async move {
                        let timelock_until = match client.mex().fetch_reachout_timelock().await {
                            Ok(tl) if tl.is_active == Some(true) => tl
                                .time_enforcement_ends
                                .as_deref()
                                .and_then(parse_enforcement_end)
                                .unwrap_or_else(|| Utc::now() + Duration::minutes(30)),
                            Ok(_) if code == "429" => Utc::now() + Duration::minutes(15),
                            Ok(_) => return,
                            Err(_) if code == "429" => Utc::now() + Duration::minutes(15),
                            Err(_) => return,
                        };

                        let until_str = timelock_until.to_rfc3339();
                        let now_str = Utc::now().to_rfc3339();
                        let msg = format!("Reachout timelock / rate-limit (nack {code})");
                        let _ = sqlx::query(
                            "UPDATE devices SET timelock_until = ?, last_error = ?, updated_at = ? WHERE id = ?",
                        )
                        .bind(&until_str)
                        .bind(&msg)
                        .bind(&now_str)
                        .bind(&dev_id)
                        .execute(&pool)
                        .await;

                        if let Ok(log) = db::insert_activity_log(
                            &pool,
                            "error",
                            "antiban",
                            Some(&dev_id),
                            &format!(
                                "Perangkat '{dev_id}' terkena timelock/rate-limit (nack {code}) — jeda hingga {until_str}"
                            ),
                            None,
                        )
                        .await
                        {
                            let _ = events_tx.send(LiveEvent::ActivityLogged { log });
                        }
                        let _ = events_tx.send(LiveEvent::DevicesChanged);
                    });
                }
            }
            Event::Messages(batch) => {
                crate::webhook::handle_inbound_batch(
                    self.pool.clone(),
                    self.http.clone(),
                    self.events_tx.clone(),
                    device_id.to_string(),
                    batch,
                )
                .await;
            }
            _ => {}
        }
    }
}

fn render_qr_svg(code: &str) -> Option<String> {
    QrCode::new(code.as_bytes()).ok().map(|qr| {
        qr.render::<svg::Color>()
            .min_dimensions(220, 220)
            .dark_color(svg::Color("#0f172a"))
            .light_color(svg::Color("#ffffff"))
            .build()
    })
}

fn sanitize_pair_phone(raw: &str) -> String {
    let digits: String = raw.chars().filter(|c| c.is_ascii_digit()).collect();
    if let Some(rest) = digits.strip_prefix('0') {
        format!("62{rest}")
    } else {
        digits
    }
}

fn parse_target_jid(recipient: &str) -> Result<Jid, WaSendError> {
    let trimmed = recipient.trim();
    if trimmed.is_empty() {
        return Err(WaSendError::InvalidPayload(
            "Nomor/JID tujuan kosong".to_string(),
        ));
    }
    if trimmed.eq_ignore_ascii_case("status@broadcast") {
        return Ok(Jid::status_broadcast());
    }
    if trimmed.contains('@') {
        return trimmed
            .parse::<Jid>()
            .map_err(|e| WaSendError::InvalidPayload(format!("JID tujuan tidak valid '{trimmed}': {e}")));
    }
    Ok(Jid::pn(trimmed))
}

fn parse_enforcement_end(raw: &str) -> Option<DateTime<Utc>> {
    if let Ok(ts) = raw.trim().parse::<i64>() {
        return DateTime::from_timestamp(ts, 0);
    }
    DateTime::parse_from_rfc3339(raw.trim())
        .ok()
        .map(|d| d.with_timezone(&Utc))
}

async fn download_media(
    http: &reqwest::Client,
    url: &str,
    default_mime: &str,
) -> Result<(Vec<u8>, String, Option<String>), WaSendError> {
    let resp = http
        .get(url)
        .send()
        .await
        .map_err(|e| WaSendError::Transient(format!("Gagal mengunduh media dari URL: {e}")))?;

    let status = resp.status();
    if status.is_client_error() {
        return Err(WaSendError::InvalidPayload(format!(
            "URL media mengembalikan HTTP {} ({url})",
            status.as_u16()
        )));
    }
    if !status.is_success() {
        return Err(WaSendError::Transient(format!(
            "Server media mengembalikan HTTP {}",
            status.as_u16()
        )));
    }

    let header_mime = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split(';').next())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let filename = url
        .split('?')
        .next()
        .and_then(|p| p.rsplit('/').next())
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.contains('.'))
        .map(str::to_string);

    let guessed_mime = filename
        .as_deref()
        .and_then(|name| mime_guess::from_path(name).first_raw())
        .map(str::to_string);

    let bytes = resp
        .bytes()
        .await
        .map_err(|e| WaSendError::Transient(format!("Gagal membaca body media: {e}")))?;
    if bytes.len() > MAX_MEDIA_BYTES {
        return Err(WaSendError::InvalidPayload(format!(
            "Ukuran media terlalu besar ({} bytes, maks 25 MB)",
            bytes.len()
        )));
    }

    let mime = header_mime
        .or(guessed_mime)
        .unwrap_or_else(|| default_mime.to_string());

    Ok((bytes.to_vec(), mime, filename))
}

fn classify_send_error(err: SendError) -> WaSendError {
    match err {
        SendError::NotLoggedIn => WaSendError::DeviceDisconnected("Perangkat belum login".to_string()),
        SendError::InvalidRequest(msg) => WaSendError::InvalidPayload(msg),
        SendError::Client(ClientError::NotConnected) | SendError::Client(ClientError::NotLoggedIn) => {
            WaSendError::DeviceDisconnected("Perangkat tidak terhubung".to_string())
        }
        other => {
            let msg = other.to_string();
            let lower = msg.to_ascii_lowercase();
            if lower.contains("429")
                || lower.contains("rate")
                || lower.contains("timelock")
                || lower.contains("463")
            {
                WaSendError::RateLimitedOrTimelock(msg)
            } else if lower.contains("not connected")
                || lower.contains("not logged")
                || lower.contains("disconnected")
            {
                WaSendError::DeviceDisconnected(msg)
            } else {
                WaSendError::Transient(msg)
            }
        }
    }
}
