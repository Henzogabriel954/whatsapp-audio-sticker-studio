pub mod antispam;
pub mod headers;
pub mod rate_limit;

pub use antispam::{
    extract_client_ip, AntiSpamGuard, BanInfo, SecurityEvent, SecuritySnapshot,
};
pub use headers::{apply_security_headers, security_headers_middleware, CSP_POLICY};
pub use rate_limit::{
    apply_headers, RateLimitDecision, RateLimitPolicy, RateLimiter, ADMIN_LOGIN_IP, GLOBAL_IP,
    LOGIN_IP, REGISTER_IP, SEND_ACCOUNT, SEND_IP,
};
