use std::env;

/// Runtime bootstrap configuration loaded from environment variables.
#[derive(Debug, Clone)]
pub struct AppConfig {
    pub host: String,
    pub port: u16,
    pub database_url: String,
    pub initial_api_key: String,
    pub initial_gowa_base_url: String,
    pub initial_gowa_username: String,
    pub initial_gowa_password: String,
    pub initial_gowa_default_device_id: String,
    pub initial_webhook_secret: String,
}

impl AppConfig {
    /// Load configuration from environment variables (with sensible defaults for local runs).
    pub fn from_env() -> Self {
        let host = env::var("HOST").unwrap_or_else(|_| "0.0.0.0".to_string());
        let port = env::var("PORT")
            .ok()
            .and_then(|v| v.parse::<u16>().ok())
            .unwrap_or(16969);
        let database_url =
            env::var("DATABASE_URL").unwrap_or_else(|_| "sqlite://al-blaster.db?mode=rwc".to_string());

        Self {
            host,
            port,
            database_url,
            initial_api_key: env::var("AL_API_KEY").unwrap_or_default(),
            initial_gowa_base_url: env::var("GOWA_BASE_URL")
                .unwrap_or_else(|_| "http://localhost:3000".to_string()),
            initial_gowa_username: env::var("GOWA_USERNAME").unwrap_or_default(),
            initial_gowa_password: env::var("GOWA_PASSWORD").unwrap_or_default(),
            initial_gowa_default_device_id: env::var("GOWA_DEFAULT_DEVICE_ID").unwrap_or_default(),
            initial_webhook_secret: env::var("GOWA_WEBHOOK_SECRET").unwrap_or_default(),
        }
    }
}
