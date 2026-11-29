use std::env;
use std::path::{Path, PathBuf};

/// Runtime bootstrap configuration loaded from environment variables.
#[derive(Debug, Clone)]
pub struct AppConfig {
    pub host: String,
    pub port: u16,
    pub database_url: String,
    pub sessions_dir: PathBuf,
    pub wa_device_name: String,
    pub initial_api_key: String,
    pub initial_default_device_id: String,
}

impl AppConfig {
    /// Load configuration from environment variables (with sensible defaults for local runs).
    pub fn from_env() -> Self {
        let host = env::var("HOST")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "0.0.0.0".to_string());
        let port = env::var("PORT")
            .ok()
            .and_then(|v| v.trim().parse::<u16>().ok())
            .unwrap_or(16969);
        let database_url =
            env::var("DATABASE_URL").unwrap_or_else(|_| "sqlite://al-blaster.db?mode=rwc".to_string());

        let sessions_dir = env::var("SESSIONS_DIR")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| derive_sessions_dir(&database_url));

        let wa_device_name = env::var("WA_DEVICE_NAME")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "al-blaster".to_string());

        let initial_default_device_id = env::var("DEFAULT_DEVICE_ID")
            .or_else(|_| env::var("GOWA_DEFAULT_DEVICE_ID"))
            .unwrap_or_default();

        Self {
            host,
            port,
            database_url,
            sessions_dir,
            wa_device_name,
            initial_api_key: env::var("AL_API_KEY").unwrap_or_default(),
            initial_default_device_id,
        }
    }
}

fn derive_sessions_dir(database_url: &str) -> PathBuf {
    if database_url.contains(":memory:") {
        return std::env::temp_dir().join("al-blaster-sessions");
    }

    let without_scheme = database_url
        .strip_prefix("sqlite://")
        .or_else(|| database_url.strip_prefix("sqlite:"))
        .unwrap_or(database_url);
    let path_part = without_scheme.split('?').next().unwrap_or(without_scheme);
    let db_path = Path::new(path_part);

    match db_path.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent.join("sessions"),
        _ => PathBuf::from("sessions"),
    }
}
