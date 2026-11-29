use crate::error::{AppError, AppResult};
use axum::http::HeaderMap;
use hmac::{Hmac, Mac};
use rand::RngCore;
use sha2::{Digest, Sha256};

type HmacSha256 = Hmac<Sha256>;

pub const SESSION_COOKIE_NAME: &str = "al_blaster_session";
pub const SESSION_TTL_SECS: i64 = 7 * 24 * 60 * 60;
const PBKDF2_ITERATIONS: u32 = 100_000;
const PBKDF2_SCHEME: &str = "pbkdf2-sha256";

/// Compute SHA-256 hex digest of an arbitrary input string (used for session tokens and API keys).
pub fn sha256_hex(input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    hex::encode(hasher.finalize())
}

/// Generate a cryptographically random hex token with an optional human-readable prefix.
pub fn generate_random_token(prefix: &str, random_bytes: usize) -> String {
    let mut buf = vec![0u8; random_bytes];
    rand::rngs::OsRng.fill_bytes(&mut buf);
    format!("{}{}", prefix, hex::encode(buf))
}

/// Format a non-secret display prefix for an API key (shown in UI lists).
pub fn mask_api_key_prefix(raw_key: &str) -> String {
    let chars: Vec<char> = raw_key.chars().collect();
    if chars.len() <= 16 {
        return raw_key.to_string();
    }
    let head: String = chars.iter().take(12).collect();
    let tail: String = chars.iter().skip(chars.len() - 4).collect();
    format!("{head}...{tail}")
}

/// Constant-time comparison for secret tokens/hashes.
pub fn constant_time_eq(a: &str, b: &str) -> bool {
    let a_bytes = a.as_bytes();
    let b_bytes = b.as_bytes();
    if a_bytes.len() != b_bytes.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a_bytes.iter().zip(b_bytes.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn pbkdf2_hmac_sha256(password: &[u8], salt: &[u8], iterations: u32) -> [u8; 32] {
    let mut u = {
        let mut mac = HmacSha256::new_from_slice(password).expect("HMAC accepts any key size");
        mac.update(salt);
        mac.update(&1u32.to_be_bytes());
        let mut block = [0u8; 32];
        block.copy_from_slice(&mac.finalize().into_bytes());
        block
    };
    let mut t = u;
    for _ in 1..iterations {
        let mut mac = HmacSha256::new_from_slice(password).expect("HMAC accepts any key size");
        mac.update(&u);
        u.copy_from_slice(&mac.finalize().into_bytes());
        for (dst, src) in t.iter_mut().zip(u.iter()) {
            *dst ^= *src;
        }
    }
    t
}

fn hash_password_sync(password: &str) -> String {
    let mut salt = [0u8; 16];
    rand::rngs::OsRng.fill_bytes(&mut salt);
    let dk = pbkdf2_hmac_sha256(password.as_bytes(), &salt, PBKDF2_ITERATIONS);
    format!(
        "{}${}${}${}",
        PBKDF2_SCHEME,
        PBKDF2_ITERATIONS,
        hex::encode(salt),
        hex::encode(dk)
    )
}

fn verify_password_sync(password: &str, encoded: &str) -> bool {
    let mut parts = encoded.split('$');
    let (Some(scheme), Some(iter_str), Some(salt_hex), Some(dk_hex), None) = (
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
    ) else {
        return false;
    };
    if scheme != PBKDF2_SCHEME {
        return false;
    }
    let Ok(iterations) = iter_str.parse::<u32>() else {
        return false;
    };
    if !(10_000..=1_000_000).contains(&iterations) {
        return false;
    }
    let (Ok(salt), Ok(expected_dk)) = (hex::decode(salt_hex), hex::decode(dk_hex)) else {
        return false;
    };
    if expected_dk.len() != 32 {
        return false;
    }
    let actual_dk = pbkdf2_hmac_sha256(password.as_bytes(), &salt, iterations);
    let mut diff = 0u8;
    for (&a, &b) in actual_dk.iter().zip(expected_dk.iter()) {
        diff |= a ^ b;
    }
    diff == 0
}

/// Hash a dashboard admin password with PBKDF2-HMAC-SHA256 on a blocking thread.
pub async fn hash_password(password: String) -> AppResult<String> {
    tokio::task::spawn_blocking(move || hash_password_sync(&password))
        .await
        .map_err(|e| AppError::Internal(format!("Gagal membuat hash password: {e}")))
}

/// Verify a dashboard admin password against stored PBKDF2-HMAC-SHA256 hash on a blocking thread.
pub async fn verify_password(password: String, encoded: String) -> AppResult<bool> {
    if encoded.trim().is_empty() {
        return Ok(false);
    }
    tokio::task::spawn_blocking(move || verify_password_sync(&password, &encoded))
        .await
        .map_err(|e| AppError::Internal(format!("Gagal verifikasi password: {e}")))
}

/// Extract raw session token from `Cookie` request headers.
pub fn extract_session_cookie(headers: &HeaderMap) -> Option<String> {
    for val in headers.get_all(axum::http::header::COOKIE) {
        let Ok(raw) = val.to_str() else {
            continue;
        };
        for pair in raw.split(';') {
            let trimmed = pair.trim();
            if let Some((name, value)) = trimmed.split_once('=') {
                if name.trim() == SESSION_COOKIE_NAME {
                    let token = value.trim().trim_matches('"');
                    if !token.is_empty() {
                        return Some(token.to_string());
                    }
                }
            }
        }
    }
    None
}

/// Detect whether the request arrived via HTTPS (e.g., behind TLS reverse proxy).
pub fn is_https_request(headers: &HeaderMap) -> bool {
    if let Some(proto) = headers
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
    {
        if proto
            .split(',')
            .next()
            .map(|p| p.trim().eq_ignore_ascii_case("https"))
            .unwrap_or(false)
        {
            return true;
        }
    }
    if let Some(forwarded) = headers.get("forwarded").and_then(|v| v.to_str().ok()) {
        if forwarded.to_ascii_lowercase().contains("proto=https") {
            return true;
        }
    }
    false
}

/// Build an HttpOnly SameSite=Lax Set-Cookie header value for dashboard login sessions.
pub fn build_session_cookie(token: &str, max_age_secs: i64, secure: bool) -> String {
    let mut cookie = format!(
        "{}={}; Path=/; HttpOnly; SameSite=Lax; Max-Age={}",
        SESSION_COOKIE_NAME, token, max_age_secs
    );
    if secure {
        cookie.push_str("; Secure");
    }
    cookie
}

/// Build a Set-Cookie header value that immediately clears the dashboard session cookie.
pub fn build_clear_session_cookie(secure: bool) -> String {
    let mut cookie = format!(
        "{}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0",
        SESSION_COOKIE_NAME
    );
    if secure {
        cookie.push_str("; Secure");
    }
    cookie
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    #[test]
    fn pbkdf2_roundtrip_and_rfc6070_style_verification() {
        let hash = hash_password_sync("RahasiaSuper123!");
        assert!(hash.starts_with("pbkdf2-sha256$100000$"));
        assert!(verify_password_sync("RahasiaSuper123!", &hash));
        assert!(!verify_password_sync("RahasiaSalah!", &hash));
        assert!(!verify_password_sync("RahasiaSuper123!", "invalid"));
    }

    #[test]
    fn session_cookie_extraction_and_formatting_work() {
        let mut headers = HeaderMap::new();
        headers.insert(
            axum::http::header::COOKIE,
            HeaderValue::from_static("foo=bar; al_blaster_session=abc123def; other=1"),
        );
        assert_eq!(
            extract_session_cookie(&headers),
            Some("abc123def".to_string())
        );

        let cookie = build_session_cookie("tok99", 60, false);
        assert!(cookie.contains("al_blaster_session=tok99"));
        assert!(cookie.contains("HttpOnly"));
        assert!(cookie.contains("SameSite=Lax"));
        assert!(!cookie.contains("Secure"));

        let secure_cookie = build_session_cookie("tok99", 60, true);
        assert!(secure_cookie.contains("; Secure"));
    }
}
