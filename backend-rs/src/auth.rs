use crate::config::AppConfig;
use crate::error::AppError;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use chrono::Utc;
use hmac::{Hmac, Mac};
use rand::{rngs::OsRng, RngCore};
use scrypt::{scrypt, Params};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use subtle::ConstantTimeEq;

type HmacSha256 = Hmac<Sha256>;

const SCRYPT_PREFIX: &str = "scrypt$";
const SCRYPT_LOG_N: u8 = 14;
const SCRYPT_R: u32 = 8;
const SCRYPT_P: u32 = 1;
const SCRYPT_KEY_LEN: usize = 64;
const MAX_VERIFY_KEY_LEN: usize = 256;

const ADMIN_SIGNING_DOMAIN: &[u8] = b"audio-sticker-studio-admin-session-v1";

pub const ADMIN_COOKIE_NAME: &str = "studio_admin_session";
pub const USER_COOKIE_NAME: &str = "studio_user_session";

pub const ADMIN_SESSION_MAX_AGE_SEC: u64 = 12 * 60 * 60;
pub const USER_SESSION_MAX_AGE_SEC: u64 = 7 * 24 * 60 * 60;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TokenPayload {
    pub scope: String,
    pub sub: String,
    pub tv: u64,
    pub exp: i64,
    pub n: String,
}

pub fn validate_password_strength(password: &str) -> Result<(), AppError> {
    let char_count = password.chars().count();
    if char_count < 6 {
        return Err(AppError::bad_request(
            "INVALID_PASSWORD",
            "A senha deve ter pelo menos 6 caracteres.",
        ));
    }
    if char_count > 128 {
        return Err(AppError::bad_request(
            "INVALID_PASSWORD",
            "A senha deve ter no máximo 128 caracteres.",
        ));
    }
    Ok(())
}

/// Hashes a password with scrypt (`log_n=14, r=8, p=1`, 64-byte key) in the exact
/// `scrypt$<32-hex-salt>$<128-hex-derived>` format produced by Node.js `crypto.scrypt`
/// where the salt is passed as UTF-8 hex bytes.
pub fn hash_password(password: &str) -> Result<String, AppError> {
    validate_password_strength(password)?;

    let mut salt_raw = [0u8; 16];
    OsRng.fill_bytes(&mut salt_raw);
    let salt_hex = hex::encode(salt_raw);

    let params = Params::new(SCRYPT_LOG_N, SCRYPT_R, SCRYPT_P, SCRYPT_KEY_LEN)
        .map_err(|_| AppError::internal("Parâmetros scrypt inválidos."))?;
    let mut derived = [0u8; SCRYPT_KEY_LEN];
    scrypt(password.as_bytes(), salt_hex.as_bytes(), &params, &mut derived)
        .map_err(|_| AppError::internal("Falha ao gerar hash da senha."))?;

    Ok(format!(
        "{SCRYPT_PREFIX}{salt_hex}${}",
        hex::encode(derived)
    ))
}

/// Verifies a password against a stored `scrypt$<hex-salt>$<hex-derived>` hash in constant time.
pub fn verify_password(password: &str, stored_hash: &str) -> bool {
    let Some(rest) = stored_hash.strip_prefix(SCRYPT_PREFIX) else {
        return false;
    };
    let mut parts = rest.split('$');
    let (Some(salt), Some(expected_hex), None) = (parts.next(), parts.next(), parts.next()) else {
        return false;
    };
    if salt.is_empty() || expected_hex.is_empty() || expected_hex.len() % 2 != 0 {
        return false;
    }

    let Ok(expected_buf) = hex::decode(expected_hex) else {
        return false;
    };
    if expected_buf.is_empty() || expected_buf.len() > MAX_VERIFY_KEY_LEN {
        return false;
    }

    let Ok(params) = Params::new(SCRYPT_LOG_N, SCRYPT_R, SCRYPT_P, expected_buf.len()) else {
        return false;
    };
    let mut derived = vec![0u8; expected_buf.len()];
    if scrypt(password.as_bytes(), salt.as_bytes(), &params, &mut derived).is_err() {
        return false;
    }

    bool::from(derived.ct_eq(&expected_buf))
}

pub fn hash_sha256_hex(value: &str) -> String {
    hex::encode(Sha256::digest(value.as_bytes()))
}

pub fn constant_time_match(a: &str, b: &str) -> bool {
    let hash_a = Sha256::digest(a.as_bytes());
    let hash_b = Sha256::digest(b.as_bytes());
    bool::from(hash_a.as_slice().ct_eq(hash_b.as_slice()))
}

fn sign_payload(payload_b64: &str, secret: &str) -> Option<String> {
    let mut mac = HmacSha256::new_from_slice(secret.as_bytes()).ok()?;
    mac.update(payload_b64.as_bytes());
    let result = mac.finalize().into_bytes();
    Some(URL_SAFE_NO_PAD.encode(result))
}

pub fn create_signed_token(
    scope: &str,
    sub: &str,
    token_version: u64,
    max_age_sec: u64,
    secret: &str,
) -> Result<String, AppError> {
    if secret.is_empty() {
        return Err(AppError::internal("Segredo de assinatura ausente."));
    }
    let expires_at = Utc::now().timestamp_millis() + (max_age_sec as i64) * 1000;
    let mut nonce_raw = [0u8; 8];
    OsRng.fill_bytes(&mut nonce_raw);

    let payload = TokenPayload {
        scope: scope.to_string(),
        sub: sub.to_string(),
        tv: if token_version == 0 { 1 } else { token_version },
        exp: expires_at,
        n: hex::encode(nonce_raw),
    };

    let json_bytes = serde_json::to_vec(&payload)
        .map_err(|_| AppError::internal("Falha ao serializar token de sessão."))?;
    let payload_b64 = URL_SAFE_NO_PAD.encode(json_bytes);
    let sig = sign_payload(&payload_b64, secret)
        .ok_or_else(|| AppError::internal("Falha ao assinar token de sessão."))?;

    Ok(format!("{payload_b64}.{sig}"))
}

pub fn verify_signed_token(token: &str, expected_scope: &str, secret: &str) -> Option<TokenPayload> {
    if token.is_empty() || secret.is_empty() {
        return None;
    }
    let dot_idx = token.find('.')?;
    if dot_idx == 0 {
        return None;
    }
    let payload_b64 = &token[..dot_idx];
    let sig = &token[dot_idx + 1..];

    let expected_sig = sign_payload(payload_b64, secret)?;
    if !bool::from(sig.as_bytes().ct_eq(expected_sig.as_bytes())) {
        return None;
    }

    let payload_bytes = URL_SAFE_NO_PAD.decode(payload_b64).ok()?;
    let decoded: TokenPayload = serde_json::from_slice(&payload_bytes).ok()?;
    if decoded.scope != expected_scope {
        return None;
    }
    if decoded.exp <= Utc::now().timestamp_millis() {
        return None;
    }
    Some(decoded)
}

pub fn admin_signing_secret(config: &AppConfig) -> String {
    let base_secret = if !config.session_secret.is_empty() {
        config.session_secret.clone()
    } else {
        format!("{}:{}", config.admin_email, config.admin_password)
    };
    let mut mac =
        HmacSha256::new_from_slice(ADMIN_SIGNING_DOMAIN).expect("HMAC accepts any key size");
    mac.update(base_secret.as_bytes());
    hex::encode(mac.finalize().into_bytes())
}

pub fn verify_admin_credentials(config: &AppConfig, email: &str, password: &str) -> bool {
    if !config.require_admin_auth {
        return true;
    }
    let normalized_email = email.trim().to_lowercase();
    if normalized_email.is_empty() || password.is_empty() {
        return false;
    }
    constant_time_match(&normalized_email, &config.admin_email)
        && constant_time_match(password, &config.admin_password)
}

pub fn parse_cookies(cookie_header: &str) -> HashMap<String, String> {
    let mut cookies = HashMap::new();
    for part in cookie_header.split(';') {
        let Some(idx) = part.find('=') else {
            continue;
        };
        let key = part[..idx].trim();
        let raw_val = part[idx + 1..].trim();
        if key.is_empty() {
            continue;
        }
        let decoded = percent_decode(raw_val).unwrap_or_else(|| raw_val.to_string());
        cookies.insert(key.to_string(), decoded);
    }
    cookies
}

pub fn build_set_cookie_header(
    name: &str,
    value: &str,
    max_age_sec: u64,
    secure: bool,
) -> String {
    let encoded = percent_encode_component(value);
    let mut header = format!(
        "{name}={encoded}; Path=/; HttpOnly; SameSite=Strict; Max-Age={max_age_sec}"
    );
    if secure {
        header.push_str("; Secure");
    }
    header
}

pub fn build_clear_cookie_header(name: &str, secure: bool) -> String {
    build_set_cookie_header(name, "", 0, secure)
}

fn percent_encode_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        let unreserved = byte.is_ascii_alphanumeric()
            || matches!(byte, b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')');
        if unreserved {
            out.push(byte as char);
        } else {
            out.push('%');
            out.push_str(&format!("{byte:02X}"));
        }
    }
    out
}

fn percent_decode(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return None;
            }
            let hi = (bytes[i + 1] as char).to_digit(16)?;
            let lo = (bytes[i + 2] as char).to_digit(16)?;
            out.push(((hi << 4) | lo) as u8);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scrypt_matches_nodejs_byte_for_byte() {
        // Generated with Node.js:
        // crypto.scryptSync("S3nhaForte!2026", "0123456789abcdef0123456789abcdef", 64)
        let node_hash = "scrypt$0123456789abcdef0123456789abcdef$44df4e76de50c0521dc2eea6b658774b88c2bfe98d147d3b1fc5088054c6a90b6fb0801b8751e15a0659d2c92958a1ffab20b1476ad7e83473b13ea274cbe4d9";
        assert!(verify_password("S3nhaForte!2026", node_hash));
        assert!(!verify_password("wrong-password", node_hash));
        assert!(!verify_password("S3nhaForte!2026", "invalid-format"));
    }

    #[test]
    fn hash_and_verify_round_trip() {
        let hashed = hash_password("my-strong-pass").unwrap();
        assert!(hashed.starts_with("scrypt$"));
        let parts: Vec<&str> = hashed.split('$').collect();
        assert_eq!(parts.len(), 3);
        assert_eq!(parts[1].len(), 32);
        assert_eq!(parts[2].len(), 128);
        assert!(verify_password("my-strong-pass", &hashed));
        assert!(!verify_password("my-other-pass", &hashed));
    }

    #[test]
    fn validates_password_strength() {
        assert!(validate_password_strength("12345").is_err());
        assert!(validate_password_strength("123456").is_ok());
        assert!(validate_password_strength(&"a".repeat(129)).is_err());
    }

    #[test]
    fn signed_token_round_trip_and_tamper_rejection() {
        let secret = "super-secret-signing-key";
        let token = create_signed_token("user", "acc_123", 2, 3600, secret).unwrap();
        let payload = verify_signed_token(&token, "user", secret).expect("valid token");
        assert_eq!(payload.scope, "user");
        assert_eq!(payload.sub, "acc_123");
        assert_eq!(payload.tv, 2);

        // Wrong scope
        assert!(verify_signed_token(&token, "admin", secret).is_none());
        // Wrong secret
        assert!(verify_signed_token(&token, "user", "wrong-secret").is_none());
        // Tampered token
        let tampered = format!("{token}x");
        assert!(verify_signed_token(&tampered, "user", secret).is_none());
    }

    #[test]
    fn cookie_parse_and_build() {
        let header = build_set_cookie_header(USER_COOKIE_NAME, "abc.def_123", 3600, true);
        assert_eq!(
            header,
            "studio_user_session=abc.def_123; Path=/; HttpOnly; SameSite=Strict; Max-Age=3600; Secure"
        );
        let clear = build_clear_cookie_header(ADMIN_COOKIE_NAME, false);
        assert_eq!(
            clear,
            "studio_admin_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0"
        );

        let parsed = parse_cookies("foo=bar; studio_user_session=abc.def_123; encoded=hello%20world");
        assert_eq!(parsed.get("foo").map(String::as_str), Some("bar"));
        assert_eq!(
            parsed.get(USER_COOKIE_NAME).map(String::as_str),
            Some("abc.def_123")
        );
        assert_eq!(parsed.get("encoded").map(String::as_str), Some("hello world"));
    }

    #[test]
    fn admin_credentials_and_signing_secret() {
        let mut map = HashMap::new();
        map.insert("REQUIRE_ADMIN_AUTH".into(), "true".into());
        map.insert("ADMIN_EMAIL".into(), "Admin@Hstick.Local".into());
        map.insert("ADMIN_PASSWORD".into(), "top-secret".into());
        let cfg = AppConfig::from_map(&map).unwrap();

        assert!(verify_admin_credentials(&cfg, "  admin@hstick.local ", "top-secret"));
        assert!(!verify_admin_credentials(&cfg, "admin@hstick.local", "wrong"));
        assert!(!verify_admin_credentials(&cfg, "other@hstick.local", "top-secret"));

        let sec = admin_signing_secret(&cfg);
        assert_eq!(sec.len(), 64);
    }
}
