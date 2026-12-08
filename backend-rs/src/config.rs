use chrono_tz::Tz;
use std::collections::HashMap;
use std::path::PathBuf;
use thiserror::Error;

pub const ALLOWED_VERIFICATION_MODES: [&str; 3] = ["buttons", "text", "poll"];

#[derive(Debug, Error)]
pub enum ConfigError {
    #[error("Variável de ambiente numérica inválida para {key}: \"{value}\"")]
    InvalidInteger { key: &'static str, value: String },

    #[error("Variável de ambiente decimal inválida para {key}: \"{value}\"")]
    InvalidFloat { key: &'static str, value: String },

    #[error("VERIFICATION_MESSAGE_MODE inválido: \"{0}\". Use buttons, text ou poll.")]
    InvalidVerificationMode(String),

    #[error("REQUIRE_ADMIN_AUTH=true exige que ADMIN_EMAIL e ADMIN_PASSWORD estejam definidos.")]
    MissingAdminCredentials,

    #[error("Timezone inválido para cota diária: \"{0}\"")]
    InvalidTimezone(String),
}

#[derive(Debug, Clone)]
pub struct AppConfig {
    pub node_env: String,
    pub port: u16,
    pub admin_port: u16,
    pub host: String,
    pub trust_proxy: u32,
    pub auth_dir: PathBuf,
    pub tmp_dir: PathBuf,
    pub data_dir: PathBuf,
    pub public_dir: PathBuf,
    pub admin_public_dir: PathBuf,
    pub wa_bridge_url: String,
    pub wa_bridge_token: String,
    pub require_admin_auth: bool,
    pub admin_email: String,
    pub admin_password: String,
    pub session_secret: String,
    pub default_daily_limit: u32,
    pub timezone: String,
    pub tz: Tz,
    pub verification_message_mode: String,
    pub min_duration_sec: f64,
    pub max_duration_sec: f64,
    pub default_duration_sec: f64,
    pub max_upload_mb: u64,
    pub max_upload_bytes: u64,
    pub max_webp_bytes: usize,
    pub rate_limit_window_ms: u64,
    pub rate_limit_max: u32,
    pub max_concurrent_conversions: usize,
    pub max_queue_depth: usize,
    pub registration_ttl_ms: i64,
    pub phone_cooldown_ms: i64,
    pub phone_rejection_block_ms: i64,
}

impl AppConfig {
    pub fn from_env() -> Result<Self, ConfigError> {
        Self::from_lookup(|key| std::env::var(key).ok())
    }

    pub fn from_map(map: &HashMap<String, String>) -> Result<Self, ConfigError> {
        Self::from_lookup(|key| map.get(key).cloned())
    }

    pub fn trusts_proxy(&self) -> bool {
        self.trust_proxy > 0
    }

    fn from_lookup<F>(get: F) -> Result<Self, ConfigError>
    where
        F: Fn(&str) -> Option<String>,
    {
        let admin_email = get("ADMIN_EMAIL")
            .unwrap_or_default()
            .trim()
            .to_lowercase();
        let admin_password = get("ADMIN_PASSWORD").unwrap_or_default();

        let require_admin_auth_raw = get("REQUIRE_ADMIN_AUTH").unwrap_or_default();
        let require_admin_auth_trimmed = require_admin_auth_raw.trim();
        let require_admin_auth = if !require_admin_auth_trimmed.is_empty() {
            require_admin_auth_trimmed.eq_ignore_ascii_case("true")
        } else {
            !admin_email.is_empty() || !admin_password.is_empty()
        };

        if require_admin_auth && (admin_email.is_empty() || admin_password.is_empty()) {
            return Err(ConfigError::MissingAdminCredentials);
        }

        let min_duration_sec = parse_float_range(
            "MIN_DURATION_SEC",
            get("MIN_DURATION_SEC").as_deref(),
            1.0,
            0.2,
            5.0,
        )?;
        let max_duration_sec = parse_float_range(
            "MAX_DURATION_SEC",
            get("MAX_DURATION_SEC").as_deref(),
            10.0,
            min_duration_sec,
            15.0,
        )?;
        let default_duration_sec = parse_float_range(
            "DEFAULT_DURATION_SEC",
            get("DEFAULT_DURATION_SEC").as_deref(),
            5.0_f64.clamp(min_duration_sec, max_duration_sec),
            min_duration_sec,
            max_duration_sec,
        )?;

        let max_upload_mb = parse_u64_range(
            "MAX_UPLOAD_MB",
            get("MAX_UPLOAD_MB").as_deref(),
            25,
            1,
            100,
        )?;

        let tz_raw = get("TZ_QUOTA")
            .filter(|v| !v.trim().is_empty())
            .or_else(|| get("TZ").filter(|v| !v.trim().is_empty()))
            .unwrap_or_else(|| "America/Sao_Paulo".to_string());
        let timezone = tz_raw.trim().to_string();
        let tz: Tz = timezone
            .parse()
            .map_err(|_| ConfigError::InvalidTimezone(timezone.clone()))?;

        let port = parse_u64_range("PORT", get("PORT").as_deref(), 3000, 1, 65535)? as u16;
        let admin_port =
            parse_u64_range("ADMIN_PORT", get("ADMIN_PORT").as_deref(), 3001, 1, 65535)? as u16;

        let host = non_empty_or(get("HOST"), "0.0.0.0");
        let node_env = non_empty_or(get("NODE_ENV"), "development");
        let trust_proxy = parse_trust_proxy(get("TRUST_PROXY").as_deref());

        let auth_dir = PathBuf::from(non_empty_or(get("AUTH_DIR"), "/app/auth"));
        let tmp_dir = PathBuf::from(non_empty_or(get("TMP_DIR"), "/app/tmp"));
        let data_dir = PathBuf::from(non_empty_or(get("DATA_DIR"), "/app/data"));
        let public_dir = PathBuf::from(non_empty_or(get("PUBLIC_DIR"), "/app/public"));
        let admin_public_dir =
            PathBuf::from(non_empty_or(get("ADMIN_PUBLIC_DIR"), "/app/admin-public"));

        let wa_bridge_url = non_empty_or(get("WA_BRIDGE_URL"), "http://127.0.0.1:3099")
            .trim_end_matches('/')
            .to_string();
        let wa_bridge_token = get("WA_BRIDGE_TOKEN").unwrap_or_default().trim().to_string();
        let session_secret = get("SESSION_SECRET").unwrap_or_default().trim().to_string();

        let default_daily_limit = parse_u64_range(
            "DEFAULT_DAILY_LIMIT",
            get("DEFAULT_DAILY_LIMIT").as_deref(),
            2,
            1,
            1000,
        )? as u32;

        let verification_message_mode =
            parse_verification_mode(get("VERIFICATION_MESSAGE_MODE").as_deref())?;

        let rate_limit_window_ms = parse_u64_range(
            "RATE_LIMIT_WINDOW_MS",
            get("RATE_LIMIT_WINDOW_MS").as_deref(),
            600_000,
            1_000,
            u64::MAX,
        )?;
        let rate_limit_max = parse_u64_range(
            "RATE_LIMIT_MAX",
            get("RATE_LIMIT_MAX").as_deref(),
            10,
            1,
            1000,
        )? as u32;

        let max_concurrent_conversions = parse_u64_range(
            "MAX_CONCURRENT_CONVERSIONS",
            get("MAX_CONCURRENT_CONVERSIONS").as_deref(),
            2,
            1,
            64,
        )? as usize;
        let max_queue_depth = parse_u64_range(
            "MAX_QUEUE_DEPTH",
            get("MAX_QUEUE_DEPTH").as_deref(),
            20,
            1,
            500,
        )? as usize;

        let registration_ttl_ms = parse_u64_range(
            "REGISTRATION_TTL_MS",
            get("REGISTRATION_TTL_MS").as_deref(),
            10 * 60 * 1000,
            30_000,
            i64::MAX as u64,
        )? as i64;
        let phone_cooldown_ms = parse_u64_range(
            "PHONE_COOLDOWN_MS",
            get("PHONE_COOLDOWN_MS").as_deref(),
            60 * 1000,
            5_000,
            i64::MAX as u64,
        )? as i64;
        let phone_rejection_block_ms = parse_u64_range(
            "PHONE_REJECTION_BLOCK_MS",
            get("PHONE_REJECTION_BLOCK_MS").as_deref(),
            30 * 60 * 1000,
            60_000,
            i64::MAX as u64,
        )? as i64;

        Ok(Self {
            node_env,
            port,
            admin_port,
            host,
            trust_proxy,
            auth_dir,
            tmp_dir,
            data_dir,
            public_dir,
            admin_public_dir,
            wa_bridge_url,
            wa_bridge_token,
            require_admin_auth,
            admin_email,
            admin_password,
            session_secret,
            default_daily_limit,
            timezone,
            tz,
            verification_message_mode,
            min_duration_sec,
            max_duration_sec,
            default_duration_sec,
            max_upload_mb,
            max_upload_bytes: max_upload_mb * 1024 * 1024,
            max_webp_bytes: 495 * 1024,
            rate_limit_window_ms,
            rate_limit_max,
            max_concurrent_conversions,
            max_queue_depth,
            registration_ttl_ms,
            phone_cooldown_ms,
            phone_rejection_block_ms,
        })
    }
}

fn non_empty_or(value: Option<String>, fallback: &str) -> String {
    match value {
        Some(v) if !v.trim().is_empty() => v.trim().to_string(),
        _ => fallback.to_string(),
    }
}

fn parse_u64_range(
    key: &'static str,
    raw: Option<&str>,
    fallback: u64,
    min: u64,
    max: u64,
) -> Result<u64, ConfigError> {
    let Some(val) = raw.map(str::trim).filter(|v| !v.is_empty()) else {
        return Ok(fallback);
    };
    let parsed = val.parse::<u64>().map_err(|_| ConfigError::InvalidInteger {
        key,
        value: val.to_string(),
    })?;
    if parsed < min || parsed > max {
        return Err(ConfigError::InvalidInteger {
            key,
            value: val.to_string(),
        });
    }
    Ok(parsed)
}

fn parse_float_range(
    key: &'static str,
    raw: Option<&str>,
    fallback: f64,
    min: f64,
    max: f64,
) -> Result<f64, ConfigError> {
    let Some(val) = raw.map(str::trim).filter(|v| !v.is_empty()) else {
        return Ok(fallback);
    };
    let parsed = val.parse::<f64>().map_err(|_| ConfigError::InvalidFloat {
        key,
        value: val.to_string(),
    })?;
    if !parsed.is_finite() || parsed < min || parsed > max {
        return Err(ConfigError::InvalidFloat {
            key,
            value: val.to_string(),
        });
    }
    Ok(parsed)
}

fn parse_trust_proxy(raw: Option<&str>) -> u32 {
    let Some(val) = raw.map(str::trim).filter(|v| !v.is_empty()) else {
        return 1;
    };
    if val.eq_ignore_ascii_case("true") {
        return 1;
    }
    if val.eq_ignore_ascii_case("false") {
        return 0;
    }
    val.parse::<u32>().unwrap_or(1)
}

fn parse_verification_mode(raw: Option<&str>) -> Result<String, ConfigError> {
    let Some(val) = raw.map(str::trim).filter(|v| !v.is_empty()) else {
        return Ok("text".to_string());
    };
    let normalized = val.to_lowercase();
    if !ALLOWED_VERIFICATION_MODES.contains(&normalized.as_str()) {
        return Err(ConfigError::InvalidVerificationMode(val.to_string()));
    }
    Ok(normalized)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loads_defaults_when_env_is_empty() {
        let map = HashMap::new();
        let cfg = AppConfig::from_map(&map).expect("defaults should load");
        assert_eq!(cfg.port, 3000);
        assert_eq!(cfg.admin_port, 3001);
        assert_eq!(cfg.host, "0.0.0.0");
        assert_eq!(cfg.trust_proxy, 1);
        assert!(cfg.trusts_proxy());
        assert_eq!(cfg.auth_dir, PathBuf::from("/app/auth"));
        assert_eq!(cfg.tmp_dir, PathBuf::from("/app/tmp"));
        assert_eq!(cfg.data_dir, PathBuf::from("/app/data"));
        assert_eq!(cfg.public_dir, PathBuf::from("/app/public"));
        assert_eq!(cfg.admin_public_dir, PathBuf::from("/app/admin-public"));
        assert_eq!(cfg.wa_bridge_url, "http://127.0.0.1:3099");
        assert_eq!(cfg.wa_bridge_token, "");
        assert!(!cfg.require_admin_auth);
        assert_eq!(cfg.default_daily_limit, 2);
        assert_eq!(cfg.timezone, "America/Sao_Paulo");
        assert_eq!(cfg.verification_message_mode, "text");
        assert_eq!(cfg.min_duration_sec, 1.0);
        assert_eq!(cfg.max_duration_sec, 10.0);
        assert_eq!(cfg.default_duration_sec, 5.0);
        assert_eq!(cfg.max_upload_mb, 25);
        assert_eq!(cfg.max_upload_bytes, 25 * 1024 * 1024);
        assert_eq!(cfg.max_webp_bytes, 495 * 1024);
        assert_eq!(cfg.rate_limit_window_ms, 600_000);
        assert_eq!(cfg.rate_limit_max, 10);
        assert_eq!(cfg.max_concurrent_conversions, 2);
        assert_eq!(cfg.max_queue_depth, 20);
    }

    #[test]
    fn parses_custom_values_and_admin_auth() {
        let mut map = HashMap::new();
        map.insert("PORT".into(), "8080".into());
        map.insert("ADMIN_PORT".into(), "8081".into());
        map.insert("TRUST_PROXY".into(), "false".into());
        map.insert("ADMIN_EMAIL".into(), "  Admin@Example.com ".into());
        map.insert("ADMIN_PASSWORD".into(), "supersecret".into());
        map.insert("VERIFICATION_MESSAGE_MODE".into(), "POLL".into());
        map.insert("WA_BRIDGE_URL".into(), "http://127.0.0.1:4000/".into());
        map.insert("MAX_CONCURRENT_CONVERSIONS".into(), "4".into());
        map.insert("MAX_QUEUE_DEPTH".into(), "50".into());

        let cfg = AppConfig::from_map(&map).expect("custom config should parse");
        assert_eq!(cfg.port, 8080);
        assert_eq!(cfg.admin_port, 8081);
        assert_eq!(cfg.trust_proxy, 0);
        assert!(!cfg.trusts_proxy());
        assert!(cfg.require_admin_auth);
        assert_eq!(cfg.admin_email, "admin@example.com");
        assert_eq!(cfg.admin_password, "supersecret");
        assert_eq!(cfg.verification_message_mode, "poll");
        assert_eq!(cfg.wa_bridge_url, "http://127.0.0.1:4000");
        assert_eq!(cfg.max_concurrent_conversions, 4);
        assert_eq!(cfg.max_queue_depth, 50);
    }

    #[test]
    fn rejects_require_admin_auth_without_credentials() {
        let mut map = HashMap::new();
        map.insert("REQUIRE_ADMIN_AUTH".into(), "true".into());
        let err = AppConfig::from_map(&map).unwrap_err();
        assert!(matches!(err, ConfigError::MissingAdminCredentials));
    }

    #[test]
    fn rejects_invalid_timezone_and_verification_mode() {
        let mut map = HashMap::new();
        map.insert("TZ_QUOTA".into(), "Not/A_Timezone".into());
        assert!(matches!(
            AppConfig::from_map(&map),
            Err(ConfigError::InvalidTimezone(_))
        ));

        let mut map2 = HashMap::new();
        map2.insert("VERIFICATION_MESSAGE_MODE".into(), "sms".into());
        assert!(matches!(
            AppConfig::from_map(&map2),
            Err(ConfigError::InvalidVerificationMode(_))
        ));
    }
}
