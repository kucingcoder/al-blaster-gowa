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
use whatsapp_rust::{CacheConfig, CacheEntryConfig};
use whatsapp_rust_sqlite_storage::SqliteStore;

const MAX_MEDIA_BYTES: usize = 25 * 1024 * 1024;

#[derive(Debug, Clone)]
pub struct WaSendSuccess {
    #[allow(dead_code)]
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
            WaSendError::DeviceDisconnected(m) => write!(f, "Device disconnected/logged out: {m}"),
            WaSendError::RateLimitedOrTimelock(m) => write!(f, "Rate limit / timelock: {m}"),
            WaSendError::InvalidPayload(m) => write!(f, "Invalid payload/recipient: {m}"),
            WaSendError::Transient(m) => write!(f, "Temporary WhatsApp error: {m}"),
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
                "Failed to create WhatsApp sessions directory {}: {err}",
                self.sessions_dir.display()
            );
            return;
        }

        let devices = match db::list_devices(&self.pool).await {
            Ok(d) => d,
            Err(err) => {
                error!("Failed to read device list at startup: {err}");
                return;
            }
        };

        for dev in devices {
            let session_db = self.session_db_path(&dev.id);
            if dev.enabled && session_db.is_file() {
                if let Err(err) = self.start_session(&dev.id, None).await {
                    warn!("Failed to auto-start device session {}: {err}", dev.id);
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
                "Device session '{device_id}' is not active — please connect it in WA Devices"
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
            let _ = session.client.shutdown().await;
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
        if !client.is_socket_connected() || !client.is_logged_in() {
            return Err(WaSendError::DeviceDisconnected(
                "Device is not connected to WhatsApp".to_string(),
            ));
        }

        let jid = parse_target_jid(phone)?;
        if !jid.is_pn() && !jid.is_lid() {
            return Ok(true);
        }

        let results = client
            .contacts()
            .is_on_whatsapp(std::slice::from_ref(&jid))
            .await
            .map_err(|e| WaSendError::Transient(format!("Failed to check WhatsApp number: {e}")))?;

        match evaluate_registration_result(&jid, &results, phone)? {
            true => Ok(true),
            false => {
                // Cross-check local LID/PN cache before treating the number as unregistered.
                if let Ok(Some(_)) = client.get_lid_pn_entry(&jid).await {
                    return Ok(true);
                }
                Ok(false)
            }
        }
    }

    async fn send_typing(&self, device_id: &str, recipient: &str, composing: bool) {
        let Ok(client) = self.get_active_client(device_id).await else {
            return;
        };
        if !client.is_socket_connected() || !client.is_logged_in() {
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
        if !client.is_socket_connected() || !client.is_logged_in() {
            return Err(WaSendError::DeviceDisconnected(
                "Device is not logged in or is currently disconnected".to_string(),
            ));
        }

        let to = parse_target_jid(recipient)?;
        let wa_msg = match message_type {
            "image" => {
                if media_url.trim().is_empty() {
                    return Err(WaSendError::InvalidPayload(
                        "media_url is required for image messages".to_string(),
                    ));
                }
                let (bytes, mime, _) = download_media(&self.http, media_url.trim(), "image/jpeg").await?;
                let uploaded = client
                    .upload(bytes, MediaType::Image, UploadOptions::default())
                    .await
                    .map_err(|e| WaSendError::Transient(format!("Failed to upload image to WhatsApp: {e}")))?;
                let mut opts = ImageOptions::default().with_mimetype(mime);
                if !text.is_empty() {
                    opts = opts.with_caption(text.to_string());
                }
                media::image_message(uploaded, opts)
            }
            "file" => {
                if media_url.trim().is_empty() {
                    return Err(WaSendError::InvalidPayload(
                        "media_url is required for document/file messages".to_string(),
                    ));
                }
                let (bytes, mime, filename) =
                    download_media(&self.http, media_url.trim(), "application/octet-stream").await?;
                let uploaded = client
                    .upload(bytes, MediaType::Document, UploadOptions::default())
                    .await
                    .map_err(|e| WaSendError::Transient(format!("Failed to upload document to WhatsApp: {e}")))?;
                let mut opts = DocumentOptions::default().with_mimetype(mime);
                if let Some(name) = filename {
                    opts = opts.with_file_name(name);
                }
                if !text.is_empty() {
                    opts = opts.with_caption(text.to_string());
                }
                media::document_message(uploaded, opts)
            }
            _ => wa::Message::text(text),
        };

        let res = client
            .send_message(to, wa_msg)
            .await
            .map_err(classify_send_error)?;

        Ok(WaSendSuccess {
            message_id: Some(res.message_id.to_string()),
        })
    }

    async fn list_runtime_states(&self) -> HashMap<String, DeviceRuntimeSnapshot> {
        let guard = self.sessions.read().await;
        let pairing_guard = self.pairing.read().await;
        let mut out = HashMap::new();

        for (id, sess) in guard.iter() {
            let state = if sess.client.is_socket_connected() && sess.client.is_logged_in() {
                "logged_in".to_string()
            } else if pairing_guard
                .get(id)
                .is_some_and(|p| p.status == "qr_ready" || p.status == "pair_code_ready" || p.status == "connecting")
            {
                "pairing".to_string()
            } else if sess.client.is_socket_connected() {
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
            return Err("device_id cannot be empty".to_string());
        }

        tokio::fs::create_dir_all(&self.sessions_dir)
            .await
            .map_err(|e| format!("Failed to create sessions directory: {e}"))?;

        self.stop_existing_session(&device_id).await;

        let db_path = self.session_db_path(&device_id);
        let db_path_str = db_path
            .to_str()
            .ok_or_else(|| "Session file path is not valid UTF-8".to_string())?;

        let raw_store = SqliteStore::open(db_path_str)
            .await
            .map_err(|e| format!("Failed to open SQLite session store for '{device_id}': {e}"))?;
        // Remove any legacy stored sent/pending protocol message payloads while preserving Signal credentials.
        {
            use whatsapp_rust::wacore::store::traits::ProtocolStore as _;
            let _ = raw_store.delete_expired_sent_messages(i64::MAX).await;
            let _ = raw_store.delete_expired_pending_inbound(i64::MAX).await;
        }
        let store = NoMessageDiskBackend(raw_store);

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

        let mut cache_config = CacheConfig::default();
        // Keep short-lived E2EE retry payload strictly in RAM so nothing touches disk.
        cache_config.recent_messages =
            CacheEntryConfig::new(Some(std::time::Duration::from_secs(300)), 500);

        let mut no_history_config = wa::device_props::HistorySyncConfig::default();
        no_history_config.full_sync_days_limit = Some(0);
        no_history_config.full_sync_size_mb_limit = Some(0);
        no_history_config.storage_quota_mb = Some(0);
        no_history_config.recent_sync_days_limit = Some(0);
        no_history_config.inline_initial_payload_in_e2_ee_msg = Some(false);
        no_history_config.support_call_log_history = Some(false);
        no_history_config.support_bot_user_agent_chat_history = Some(false);
        no_history_config.support_cag_reactions_and_polls = Some(false);
        no_history_config.support_biz_hosted_msg = Some(false);
        no_history_config.support_recent_sync_chunk_message_count_tuning = Some(false);
        no_history_config.support_hosted_group_msg = Some(false);
        no_history_config.support_fbid_bot_chat_history = Some(false);

        let mut builder = Bot::builder()
            .with_backend(store)
            .with_cache_config(cache_config)
            .with_device_props(
                DevicePropsOverride::new()
                    .with_os(live_device_name)
                    .with_platform_type(PlatformType::CHROME)
                    .with_require_full_sync(false)
                    .with_history_sync_config(no_history_config),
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
            .map_err(|e| format!("Failed to build WhatsApp client for '{device_id}': {e}"))?;

        let client = bot.client();
        let handle = bot.spawn();

        let prev = {
            let mut guard = self.sessions.write().await;
            guard.insert(device_id.clone(), ManagedSession { client, handle })
        };
        if let Some(prev) = prev {
            let _ = prev.client.shutdown().await;
            prev.handle.abort();
        }

        info!("WhatsApp session '{device_id}' started");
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
            return Err("Invalid WhatsApp phone number for pairing code".to_string());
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
            return Err("This device is already connected to WhatsApp".to_string());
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
            .map_err(|e| format!("Failed to request pairing code: {e}"))?;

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
            let _ = session.client.logout().await;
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
            &format!("Device '{device_id}' logged out & session reset"),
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

        futures::future::join_all(sessions.into_iter().map(|(id, mut session)| async move {
            info!("Gracefully closing WhatsApp session '{id}'...");
            let _ = tokio::time::timeout(
                std::time::Duration::from_secs(2),
                session.client.shutdown(),
            )
            .await;
            if tokio::time::timeout(std::time::Duration::from_secs(1), &mut session.handle)
                .await
                .is_err()
            {
                session.handle.abort();
            }
        }))
        .await;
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
                    error: Some("Pairing code expired — please request a new one if not yet linked".to_string()),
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
                    error: Some("QR code expired. Click Connect to generate a new QR code.".to_string()),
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
                    &format!("Device '{device_id}' successfully linked to {phone}"),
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
                    &format!("Failed to link device '{device_id}': {}", pe.error),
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
                        "Device '{device_id}' connected to WhatsApp{}",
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
                        &format!("WhatsApp connection '{device_id}' disconnected: {}", disc.reason),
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
                    &format!("Device '{device_id}' logged out from WhatsApp: {reason}"),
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
                    &format!("WhatsApp temporary ban on '{device_id}' until {until}: {msg}"),
                )
                .await;
                self.emit(LiveEvent::DevicesChanged);
            }
            Event::StreamReplaced(_) => {
                let msg = "StreamReplaced: session opened elsewhere".to_string();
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
                                "Device '{dev_id}' hit timelock/rate-limit (nack {code}) — paused until {until_str}"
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
                // Only inspect/forward live incoming batches if this device explicitly configured a webhook.
                let has_webhook: bool = sqlx::query_scalar(
                    "SELECT CASE WHEN webhook_enabled = 1 AND webhook_url != '' THEN 1 ELSE 0 END FROM devices WHERE id = ?",
                )
                .bind(device_id)
                .fetch_optional(&self.pool)
                .await
                .ok()
                .flatten()
                .unwrap_or(0)
                    == 1;

                if has_webhook {
                    crate::webhook::forward_inbound_batch(
                        self.pool.clone(),
                        self.http.clone(),
                        self.events_tx.clone(),
                        device_id.to_string(),
                        batch,
                    )
                    .await;
                }
            }
            _ => {}
        }
    }
}

fn evaluate_registration_result(
    queried: &Jid,
    results: &[whatsapp_rust::features::IsOnWhatsAppResult],
    phone: &str,
) -> Result<bool, WaSendError> {
    let entry = results
        .iter()
        .find(|r| {
            r.jid.user == queried.user
                || r.pn_jid.as_ref().is_some_and(|p| p.user == queried.user)
        })
        .or_else(|| (results.len() == 1).then(|| &results[0]));

    let Some(res) = entry else {
        // Incomplete response: fail-open so we don't skip a valid number.
        return Ok(true);
    };

    // Any positive identity signal proves the account exists on WhatsApp.
    if res.is_registered || res.lid.is_some() || res.is_business || res.verified_name.is_some() {
        return Ok(true);
    }

    // Subprotocol errors (e.g. rate limit/timeout/privacy) must NOT be treated as unregistered.
    if let Some(err) = &res.contact_error {
        return Err(WaSendError::Transient(format!(
            "WhatsApp contact check returned error for {phone}: {err:?}"
        )));
    }
    if let Some(err) = &res.lid_error {
        return Err(WaSendError::Transient(format!(
            "WhatsApp LID check returned error for {phone}: {err:?}"
        )));
    }

    Ok(false)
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
            "Recipient phone/JID is empty".to_string(),
        ));
    }
    if trimmed.eq_ignore_ascii_case("status@broadcast") {
        return Ok(Jid::status_broadcast());
    }
    if trimmed.contains('@') {
        return trimmed
            .parse::<Jid>()
            .map_err(|e| WaSendError::InvalidPayload(format!("Invalid recipient JID '{trimmed}': {e}")));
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
        .map_err(|e| WaSendError::Transient(format!("Failed to download media from URL: {e}")))?;

    let status = resp.status();
    if status.is_client_error() {
        return Err(WaSendError::InvalidPayload(format!(
            "Media URL returned HTTP {} ({url})",
            status.as_u16()
        )));
    }
    if !status.is_success() {
        return Err(WaSendError::Transient(format!(
            "Media server returned HTTP {}",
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
        .map_err(|e| WaSendError::Transient(format!("Failed to read media body: {e}")))?;
    if bytes.len() > MAX_MEDIA_BYTES {
        return Err(WaSendError::InvalidPayload(format!(
            "Media size too large ({} bytes, max 25 MB)",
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
        SendError::NotLoggedIn => WaSendError::DeviceDisconnected("Device is not logged in".to_string()),
        SendError::InvalidRequest(msg) => WaSendError::InvalidPayload(msg),
        SendError::Client(ClientError::NotConnected) | SendError::Client(ClientError::NotLoggedIn) => {
            WaSendError::DeviceDisconnected("Device is not connected".to_string())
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

/// Delegating backend wrapper that persists Noise/Signal session keys & device identity
/// while keeping sent/inbound message payloads & message secrets off disk completely.
struct NoMessageDiskBackend(SqliteStore);

use whatsapp_rust::bytes::Bytes;
use whatsapp_rust::wacore::appstate::hash::HashState;
use whatsapp_rust::wacore::appstate::processor::AppStateMutationMAC;
use whatsapp_rust::wacore::store::Device as WacoreDevice;
use whatsapp_rust::wacore::store::error::Result as StoreResult;
use whatsapp_rust::wacore::store::traits::{
    AppStateSyncKey, AppSyncStore, DeviceListRecord, DeviceStore, LidPnMappingEntry,
    MsgSecretEntry, MsgSecretStore, PendingInboundKey, PendingInboundRow, ProtocolStore,
    SignalStore, StoredMessageSecret, TcTokenEntry,
};
use whatsapp_rust::wacore::types::labels::LabelCommit;

#[async_trait]
impl SignalStore for NoMessageDiskBackend {
    async fn put_identity(&self, address: &str, key: [u8; 32]) -> StoreResult<()> {
        self.0.put_identity(address, key).await
    }
    async fn put_identities_batch(&self, identities: &[(Arc<str>, [u8; 32])]) -> StoreResult<()> {
        self.0.put_identities_batch(identities).await
    }
    async fn load_identity(&self, address: &str) -> StoreResult<Option<[u8; 32]>> {
        self.0.load_identity(address).await
    }
    async fn delete_identity(&self, address: &str) -> StoreResult<()> {
        self.0.delete_identity(address).await
    }
    async fn get_session(&self, address: &str) -> StoreResult<Option<Bytes>> {
        self.0.get_session(address).await
    }
    async fn put_session(&self, address: &str, session: &[u8]) -> StoreResult<()> {
        self.0.put_session(address, session).await
    }
    async fn put_sessions_batch(&self, sessions: &[(Arc<str>, Bytes)]) -> StoreResult<()> {
        self.0.put_sessions_batch(sessions).await
    }
    async fn delete_session(&self, address: &str) -> StoreResult<()> {
        self.0.delete_session(address).await
    }
    async fn has_session(&self, address: &str) -> StoreResult<bool> {
        self.0.has_session(address).await
    }
    async fn has_signal_state_for_user(&self, user: &str) -> StoreResult<bool> {
        self.0.has_signal_state_for_user(user).await
    }
    async fn store_prekey(&self, id: u32, record: &[u8], uploaded: bool) -> StoreResult<()> {
        self.0.store_prekey(id, record, uploaded).await
    }
    async fn store_prekeys_batch(&self, keys: &[(u32, Bytes)], uploaded: bool) -> StoreResult<()> {
        self.0.store_prekeys_batch(keys, uploaded).await
    }
    async fn load_prekey(&self, id: u32) -> StoreResult<Option<Bytes>> {
        self.0.load_prekey(id).await
    }
    async fn load_prekeys_batch(&self, ids: &[u32]) -> StoreResult<Vec<(u32, Bytes)>> {
        self.0.load_prekeys_batch(ids).await
    }
    async fn mark_prekeys_uploaded(&self, ids: &[u32]) -> StoreResult<()> {
        self.0.mark_prekeys_uploaded(ids).await
    }
    async fn remove_prekey(&self, id: u32) -> StoreResult<()> {
        self.0.remove_prekey(id).await
    }
    async fn get_max_prekey_id(&self) -> StoreResult<u32> {
        self.0.get_max_prekey_id().await
    }
    async fn store_signed_prekey(&self, id: u32, record: &[u8]) -> StoreResult<()> {
        self.0.store_signed_prekey(id, record).await
    }
    async fn load_signed_prekey(&self, id: u32) -> StoreResult<Option<Vec<u8>>> {
        self.0.load_signed_prekey(id).await
    }
    async fn load_all_signed_prekeys(&self) -> StoreResult<Vec<(u32, Vec<u8>)>> {
        self.0.load_all_signed_prekeys().await
    }
    async fn remove_signed_prekey(&self, id: u32) -> StoreResult<()> {
        self.0.remove_signed_prekey(id).await
    }
    async fn put_sender_key(&self, address: &str, record: &[u8]) -> StoreResult<()> {
        self.0.put_sender_key(address, record).await
    }
    async fn put_sender_keys_batch(&self, sender_keys: &[(Arc<str>, Bytes)]) -> StoreResult<()> {
        self.0.put_sender_keys_batch(sender_keys).await
    }
    async fn get_sender_key(&self, address: &str) -> StoreResult<Option<Vec<u8>>> {
        self.0.get_sender_key(address).await
    }
    async fn delete_sender_key(&self, address: &str) -> StoreResult<()> {
        self.0.delete_sender_key(address).await
    }
}

#[async_trait]
impl AppSyncStore for NoMessageDiskBackend {
    async fn get_sync_key(&self, key_id: &[u8]) -> StoreResult<Option<AppStateSyncKey>> {
        self.0.get_sync_key(key_id).await
    }
    async fn set_sync_key(&self, key_id: &[u8], key: AppStateSyncKey) -> StoreResult<()> {
        self.0.set_sync_key(key_id, key).await
    }
    async fn get_version(&self, name: &str) -> StoreResult<Option<HashState>> {
        self.0.get_version(name).await
    }
    async fn delete_version(&self, name: &str) -> StoreResult<()> {
        self.0.delete_version(name).await
    }
    async fn set_version(&self, name: &str, state: HashState) -> StoreResult<()> {
        self.0.set_version(name, state).await
    }
    async fn put_mutation_macs(
        &self,
        name: &str,
        version: u64,
        mutations: &[AppStateMutationMAC],
    ) -> StoreResult<()> {
        self.0.put_mutation_macs(name, version, mutations).await
    }
    async fn get_mutation_mac(&self, name: &str, index_mac: &[u8]) -> StoreResult<Option<Vec<u8>>> {
        self.0.get_mutation_mac(name, index_mac).await
    }
    async fn get_mutation_macs(
        &self,
        name: &str,
        index_macs: &[[u8; 32]],
    ) -> StoreResult<HashMap<[u8; 32], Vec<u8>>> {
        self.0.get_mutation_macs(name, index_macs).await
    }
    async fn delete_mutation_macs(&self, name: &str, index_macs: &[Vec<u8>]) -> StoreResult<()> {
        self.0.delete_mutation_macs(name, index_macs).await
    }
    async fn commit_patch(
        &self,
        name: &str,
        state: HashState,
        removed_index_macs: &[Vec<u8>],
        added: &[AppStateMutationMAC],
    ) -> StoreResult<()> {
        self.0
            .commit_patch(name, state, removed_index_macs, added)
            .await
    }
    async fn clear_mutation_macs(&self, name: &str) -> StoreResult<()> {
        self.0.clear_mutation_macs(name).await
    }
    async fn get_latest_sync_key_id(&self) -> StoreResult<Option<Vec<u8>>> {
        self.0.get_latest_sync_key_id().await
    }
    async fn commit_snapshot_with_labels(
        &self,
        name: &str,
        state: HashState,
        mutation_macs: &[AppStateMutationMAC],
        label_commit: Option<LabelCommit<'_>>,
    ) -> StoreResult<()> {
        self.0
            .commit_snapshot_with_labels(name, state, mutation_macs, label_commit)
            .await
    }
}

#[async_trait]
impl ProtocolStore for NoMessageDiskBackend {
    async fn get_sender_key_devices(&self, group_jid: &str) -> StoreResult<Vec<(String, bool)>> {
        self.0.get_sender_key_devices(group_jid).await
    }
    async fn set_sender_key_status(&self, group_jid: &str, entries: &[(&str, bool)]) -> StoreResult<()> {
        self.0.set_sender_key_status(group_jid, entries).await
    }
    async fn clear_sender_key_devices(&self, group_jid: &str) -> StoreResult<()> {
        self.0.clear_sender_key_devices(group_jid).await
    }
    async fn delete_sender_key_device_rows(&self, device_jids: &[&str]) -> StoreResult<()> {
        self.0.delete_sender_key_device_rows(device_jids).await
    }
    async fn clear_all_sender_key_devices(&self) -> StoreResult<()> {
        self.0.clear_all_sender_key_devices().await
    }
    async fn get_lid_mapping(&self, lid: &str) -> StoreResult<Option<LidPnMappingEntry>> {
        self.0.get_lid_mapping(lid).await
    }
    async fn get_pn_mapping(&self, phone: &str) -> StoreResult<Option<LidPnMappingEntry>> {
        self.0.get_pn_mapping(phone).await
    }
    async fn put_lid_mapping(&self, entry: &LidPnMappingEntry) -> StoreResult<()> {
        self.0.put_lid_mapping(entry).await
    }
    async fn put_lid_mappings(&self, entries: &[LidPnMappingEntry]) -> StoreResult<()> {
        self.0.put_lid_mappings(entries).await
    }
    async fn get_all_lid_mappings(&self) -> StoreResult<Vec<LidPnMappingEntry>> {
        self.0.get_all_lid_mappings().await
    }
    async fn save_base_key(&self, address: &str, message_id: &str, base_key: &[u8]) -> StoreResult<()> {
        self.0.save_base_key(address, message_id, base_key).await
    }
    async fn has_same_base_key(
        &self,
        address: &str,
        message_id: &str,
        current_base_key: &[u8],
    ) -> StoreResult<bool> {
        self.0.has_same_base_key(address, message_id, current_base_key).await
    }
    async fn delete_base_key(&self, address: &str, message_id: &str) -> StoreResult<()> {
        self.0.delete_base_key(address, message_id).await
    }
    async fn update_device_list(&self, record: DeviceListRecord) -> StoreResult<()> {
        self.0.update_device_list(record).await
    }
    async fn update_device_lists(&self, records: Vec<DeviceListRecord>) -> StoreResult<()> {
        self.0.update_device_lists(records).await
    }
    async fn get_devices(&self, user: &str) -> StoreResult<Option<DeviceListRecord>> {
        self.0.get_devices(user).await
    }
    async fn delete_devices(&self, user: &str) -> StoreResult<()> {
        self.0.delete_devices(user).await
    }
    async fn get_group_metadata(&self, group_jid: &str) -> StoreResult<Option<Vec<u8>>> {
        self.0.get_group_metadata(group_jid).await
    }
    async fn put_group_metadata(&self, group_jid: &str, blob: &[u8]) -> StoreResult<()> {
        self.0.put_group_metadata(group_jid, blob).await
    }
    async fn delete_group_metadata(&self, group_jid: &str) -> StoreResult<()> {
        self.0.delete_group_metadata(group_jid).await
    }
    async fn get_tc_token(&self, jid: &str) -> StoreResult<Option<TcTokenEntry>> {
        self.0.get_tc_token(jid).await
    }
    async fn put_tc_token(&self, jid: &str, entry: &TcTokenEntry) -> StoreResult<()> {
        self.0.put_tc_token(jid, entry).await
    }
    async fn delete_tc_token(&self, jid: &str) -> StoreResult<()> {
        self.0.delete_tc_token(jid).await
    }
    async fn get_all_tc_token_jids(&self) -> StoreResult<Vec<String>> {
        self.0.get_all_tc_token_jids().await
    }
    async fn delete_expired_tc_tokens(&self, token_cutoff: i64, sender_cutoff: i64) -> StoreResult<u32> {
        self.0.delete_expired_tc_tokens(token_cutoff, sender_cutoff).await
    }
    async fn touch_tc_token_sender_timestamp(&self, jid: &str, sender_timestamp: i64) -> StoreResult<()> {
        self.0.touch_tc_token_sender_timestamp(jid, sender_timestamp).await
    }
    async fn store_received_tc_token(&self, jid: &str, token: &[u8], token_timestamp: i64) -> StoreResult<()> {
        self.0.store_received_tc_token(jid, token, token_timestamp).await
    }
    async fn store_sent_message(&self, _chat_jid: &str, _message_id: &str, _payload: &[u8]) -> StoreResult<()> {
        // Never write sent message payloads to SQLite session store; L1 RAM cache handles short retries.
        Ok(())
    }
    async fn take_sent_message(&self, _chat_jid: &str, _message_id: &str) -> StoreResult<Option<Vec<u8>>> {
        Ok(None)
    }
    async fn delete_expired_sent_messages(&self, _cutoff_timestamp: i64) -> StoreResult<u32> {
        Ok(0)
    }
    async fn store_pending_inbound(&self, _chat: &str, _sender: &str, _id: &str, _message: &[u8]) -> StoreResult<()> {
        Ok(())
    }
    async fn get_pending_inbound(&self, _chat: &str, _sender: &str, _id: &str) -> StoreResult<Option<Vec<u8>>> {
        Ok(None)
    }
    async fn delete_pending_inbound(&self, _chat: &str, _sender: &str, _id: &str) -> StoreResult<()> {
        Ok(())
    }
    async fn delete_expired_pending_inbound(&self, _cutoff_timestamp: i64) -> StoreResult<u32> {
        Ok(0)
    }
    async fn store_pending_inbound_batch(&self, _rows: &[PendingInboundRow<'_>]) -> StoreResult<()> {
        Ok(())
    }
    async fn delete_pending_inbound_batch(&self, _keys: &[PendingInboundKey<'_>]) -> StoreResult<()> {
        Ok(())
    }
}

#[async_trait]
impl DeviceStore for NoMessageDiskBackend {
    async fn save(&self, device: &WacoreDevice) -> StoreResult<()> {
        self.0.save(device).await
    }
    async fn load(&self) -> StoreResult<Option<WacoreDevice>> {
        self.0.load().await
    }
    async fn exists(&self) -> StoreResult<bool> {
        self.0.exists().await
    }
    async fn create(&self) -> StoreResult<i32> {
        self.0.create().await
    }
    async fn snapshot_db(&self, _name: &str, _extra_content: Option<&[u8]>) -> StoreResult<()> {
        Ok(())
    }
}

#[async_trait]
impl MsgSecretStore for NoMessageDiskBackend {
    async fn put_msg_secrets(&self, entries: Vec<MsgSecretEntry>) -> StoreResult<usize> {
        // Never persist per-message secrets/metadata to session storage.
        Ok(entries.len())
    }
    async fn get_stored_msg_secret(
        &self,
        _chat: &str,
        _sender: &str,
        _msg_id: &str,
    ) -> StoreResult<Option<StoredMessageSecret>> {
        Ok(None)
    }
    async fn get_msg_secret(&self, _chat: &str, _sender: &str, _msg_id: &str) -> StoreResult<Option<Vec<u8>>> {
        Ok(None)
    }
    async fn delete_expired_msg_secrets(&self, _cutoff_timestamp: i64) -> StoreResult<u32> {
        Ok(0)
    }
}
