use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::http::{
    header::{HeaderName, HeaderValue, RETRY_AFTER},
    HeaderMap,
};
use dashmap::DashMap;

use crate::error::AppError;

const DEFAULT_MAX_ENTRIES: usize = 50_000;
const DEFAULT_PRUNE_INTERVAL_MS: u64 = 60_000;

static HEADER_RATELIMIT_LIMIT: HeaderName = HeaderName::from_static("x-ratelimit-limit");
static HEADER_RATELIMIT_REMAINING: HeaderName = HeaderName::from_static("x-ratelimit-remaining");
static HEADER_RATELIMIT_RESET: HeaderName = HeaderName::from_static("x-ratelimit-reset");

/// Rate limiting policy defining request quota and sliding window duration.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RateLimitPolicy {
    pub name: &'static str,
    pub max_requests: u32,
    pub window_sec: u64,
}

/// Result of evaluating a request against a [`RateLimitPolicy`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RateLimitDecision {
    pub allowed: bool,
    pub limit: u32,
    pub remaining: u32,
    pub reset_epoch_sec: u64,
    pub retry_after_sec: u64,
}

impl RateLimitDecision {
    /// Converts a denied decision into a standard 429 [`AppError`] with `Retry-After`.
    pub fn to_error(&self, policy: RateLimitPolicy) -> AppError {
        AppError::too_many_requests(
            "RATE_LIMITED",
            format!(
                "Too many requests for '{}'. Please retry after {} seconds.",
                policy.name,
                self.retry_after_sec.max(1)
            ),
            self.retry_after_sec.max(1),
        )
    }
}

/// Built-in HStick rate-limit policies.
pub const GLOBAL_IP: RateLimitPolicy = RateLimitPolicy {
    name: "global_ip",
    max_requests: 120,
    window_sec: 60,
};

pub const LOGIN_IP: RateLimitPolicy = RateLimitPolicy {
    name: "login_ip",
    max_requests: 8,
    window_sec: 600,
};

pub const ADMIN_LOGIN_IP: RateLimitPolicy = RateLimitPolicy {
    name: "admin_login_ip",
    max_requests: 8,
    window_sec: 600,
};

pub const REGISTER_IP: RateLimitPolicy = RateLimitPolicy {
    name: "register_ip",
    max_requests: 5,
    window_sec: 900,
};

/// Composite per authenticated account so multiple users behind the same Wi-Fi/NAT are not blocked.
pub const SEND_ACCOUNT: RateLimitPolicy = RateLimitPolicy {
    name: "send_account",
    max_requests: 6,
    window_sec: 60,
};

/// High ceiling per IP for media send operations.
pub const SEND_IP: RateLimitPolicy = RateLimitPolicy {
    name: "send_ip",
    max_requests: 40,
    window_sec: 600,
};

#[derive(Debug)]
struct SlidingWindowEntry {
    timestamps_ms: VecDeque<u64>,
    window_ms: u64,
    last_seen_ms: u64,
}

/// Concurrent in-memory sliding-window rate limiter with bounded memory under flood.
pub struct RateLimiter {
    entries: DashMap<String, SlidingWindowEntry>,
    max_entries: usize,
    last_prune_ms: AtomicU64,
    prune_interval_ms: u64,
}

impl Default for RateLimiter {
    fn default() -> Self {
        Self::new()
    }
}

impl RateLimiter {
    /// Creates a new [`RateLimiter`] with default entry capacity and prune interval.
    pub fn new() -> Self {
        Self::with_config(DEFAULT_MAX_ENTRIES, DEFAULT_PRUNE_INTERVAL_MS)
    }

    /// Creates a new [`RateLimiter`] with a custom maximum entry cap.
    pub fn with_max_entries(max_entries: usize) -> Self {
        Self::with_config(max_entries.max(1), DEFAULT_PRUNE_INTERVAL_MS)
    }

    /// Creates a new [`RateLimiter`] with custom capacity and periodic prune interval.
    pub fn with_config(max_entries: usize, prune_interval_ms: u64) -> Self {
        Self {
            entries: DashMap::new(),
            max_entries: max_entries.max(1),
            last_prune_ms: AtomicU64::new(now_epoch_ms()),
            prune_interval_ms: prune_interval_ms.max(1_000),
        }
    }

    /// Evaluates and records a request against `policy` under `bucket` and `key`.
    pub fn check(&self, bucket: &str, key: &str, policy: RateLimitPolicy) -> RateLimitDecision {
        self.check_at(bucket, key, policy, now_epoch_ms())
    }

    /// Evaluates and records a request at a specific epoch timestamp (in milliseconds).
    pub fn check_at(
        &self,
        bucket: &str,
        key: &str,
        policy: RateLimitPolicy,
        now_ms: u64,
    ) -> RateLimitDecision {
        let window_ms = policy.window_sec.saturating_mul(1_000).max(1_000);

        if policy.max_requests == 0 {
            let reset_ms = now_ms.saturating_add(window_ms);
            return RateLimitDecision {
                allowed: false,
                limit: 0,
                remaining: 0,
                reset_epoch_sec: ms_to_ceil_sec(reset_ms),
                retry_after_sec: policy.window_sec.max(1),
            };
        }

        self.maybe_prune(now_ms);

        let normalized_key = key.trim();
        let effective_key = if normalized_key.is_empty() {
            "unknown"
        } else {
            normalized_key
        };
        let composite_key = format!("{bucket}:{effective_key}");

        // Enforce entry cap before inserting a brand-new key.
        if !self.entries.contains_key(&composite_key) && self.entries.len() >= self.max_entries {
            self.prune_and_evict(now_ms);
        }

        let cutoff_ms = now_ms.saturating_sub(window_ms);
        let mut entry = self
            .entries
            .entry(composite_key)
            .or_insert_with(|| SlidingWindowEntry {
                timestamps_ms: VecDeque::with_capacity(
                    (policy.max_requests as usize).min(128),
                ),
                window_ms,
                last_seen_ms: now_ms,
            });

        entry.window_ms = window_ms;
        entry.last_seen_ms = now_ms;

        while let Some(&oldest) = entry.timestamps_ms.front() {
            if oldest <= cutoff_ms {
                entry.timestamps_ms.pop_front();
            } else {
                break;
            }
        }

        if entry.timestamps_ms.len() < policy.max_requests as usize {
            entry.timestamps_ms.push_back(now_ms);
            let used = entry.timestamps_ms.len() as u32;
            let remaining = policy.max_requests.saturating_sub(used);
            let oldest = entry.timestamps_ms.front().copied().unwrap_or(now_ms);
            let reset_ms = oldest.saturating_add(window_ms);

            RateLimitDecision {
                allowed: true,
                limit: policy.max_requests,
                remaining,
                reset_epoch_sec: ms_to_ceil_sec(reset_ms),
                retry_after_sec: 0,
            }
        } else {
            let oldest = entry.timestamps_ms.front().copied().unwrap_or(now_ms);
            let reset_ms = oldest.saturating_add(window_ms);
            let retry_ms = reset_ms.saturating_sub(now_ms);

            RateLimitDecision {
                allowed: false,
                limit: policy.max_requests,
                remaining: 0,
                reset_epoch_sec: ms_to_ceil_sec(reset_ms),
                retry_after_sec: ms_to_ceil_sec(retry_ms).max(1),
            }
        }
    }

    /// Applies standard `X-RateLimit-*` (and `Retry-After` when denied) headers.
    pub fn apply_headers(headers: &mut HeaderMap, decision: &RateLimitDecision) {
        apply_headers(headers, decision);
    }

    /// Removes expired entries immediately.
    pub fn prune(&self) {
        self.prune_at(now_epoch_ms());
    }

    /// Returns the current number of tracked sliding-window keys.
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// Returns `true` if no keys are currently tracked.
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    fn maybe_prune(&self, now_ms: u64) {
        let last = self.last_prune_ms.load(Ordering::Relaxed);
        if now_ms.saturating_sub(last) < self.prune_interval_ms {
            return;
        }
        if self
            .last_prune_ms
            .compare_exchange(last, now_ms, Ordering::AcqRel, Ordering::Relaxed)
            .is_ok()
        {
            self.prune_at(now_ms);
        }
    }

    fn prune_at(&self, now_ms: u64) {
        self.entries.retain(|_, entry| {
            let cutoff = now_ms.saturating_sub(entry.window_ms);
            while let Some(&oldest) = entry.timestamps_ms.front() {
                if oldest <= cutoff {
                    entry.timestamps_ms.pop_front();
                } else {
                    break;
                }
            }
            !entry.timestamps_ms.is_empty()
        });
    }

    fn prune_and_evict(&self, now_ms: u64) {
        self.prune_at(now_ms);
        self.last_prune_ms.store(now_ms, Ordering::Relaxed);

        if self.entries.len() < self.max_entries {
            return;
        }

        // Under flood with active keys, evict the stalest keys to stay strictly bounded.
        let target_len = (self.max_entries * 3 / 4).min(self.max_entries.saturating_sub(1));
        let to_remove = self.entries.len().saturating_sub(target_len).max(1);

        let mut candidates: Vec<(String, u64)> = self
            .entries
            .iter()
            .map(|r| (r.key().clone(), r.value().last_seen_ms))
            .collect();
        candidates.sort_unstable_by_key(|(_, last_seen)| *last_seen);

        for (key, _) in candidates.into_iter().take(to_remove) {
            self.entries.remove(&key);
        }
    }
}

/// Applies `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`,
/// and (when rate-limited) `Retry-After` to an HTTP [`HeaderMap`].
pub fn apply_headers(headers: &mut HeaderMap, decision: &RateLimitDecision) {
    if let Ok(val) = HeaderValue::from_str(&decision.limit.to_string()) {
        headers.insert(HEADER_RATELIMIT_LIMIT.clone(), val);
    }
    if let Ok(val) = HeaderValue::from_str(&decision.remaining.to_string()) {
        headers.insert(HEADER_RATELIMIT_REMAINING.clone(), val);
    }
    if let Ok(val) = HeaderValue::from_str(&decision.reset_epoch_sec.to_string()) {
        headers.insert(HEADER_RATELIMIT_RESET.clone(), val);
    }
    if !decision.allowed && decision.retry_after_sec > 0 {
        if let Ok(val) = HeaderValue::from_str(&decision.retry_after_sec.to_string()) {
            headers.insert(RETRY_AFTER, val);
        }
    }
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn ms_to_ceil_sec(ms: u64) -> u64 {
    ms.div_ceil(1_000)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sliding_window_allows_up_to_limit_and_recovers_after_window() {
        let limiter = RateLimiter::new();
        let policy = RateLimitPolicy {
            name: "test_policy",
            max_requests: 3,
            window_sec: 10,
        };

        let t0 = 1_700_000_000_000u64;
        let d1 = limiter.check_at("api", "10.0.0.1", policy, t0);
        assert!(d1.allowed);
        assert_eq!(d1.limit, 3);
        assert_eq!(d1.remaining, 2);
        assert_eq!(d1.retry_after_sec, 0);

        let d2 = limiter.check_at("api", "10.0.0.1", policy, t0 + 2_000);
        assert!(d2.allowed);
        assert_eq!(d2.remaining, 1);

        let d3 = limiter.check_at("api", "10.0.0.1", policy, t0 + 4_000);
        assert!(d3.allowed);
        assert_eq!(d3.remaining, 0);

        // 4th request at t0 + 5s should be denied; oldest expires at t0 + 10s -> retry_after = 5s.
        let d4 = limiter.check_at("api", "10.0.0.1", policy, t0 + 5_000);
        assert!(!d4.allowed);
        assert_eq!(d4.remaining, 0);
        assert_eq!(d4.retry_after_sec, 5);
        assert_eq!(d4.reset_epoch_sec, (t0 + 10_000) / 1_000);

        // At t0 + 10s, the first timestamp (t0) slides out -> allowed again.
        let d5 = limiter.check_at("api", "10.0.0.1", policy, t0 + 10_000);
        assert!(d5.allowed);
        assert_eq!(d5.remaining, 0);
    }

    #[test]
    fn separate_buckets_and_keys_are_isolated() {
        let limiter = RateLimiter::new();
        let policy = RateLimitPolicy {
            name: "strict",
            max_requests: 1,
            window_sec: 60,
        };
        let t0 = 1_700_000_000_000u64;

        assert!(limiter.check_at("login", "1.1.1.1", policy, t0).allowed);
        assert!(!limiter.check_at("login", "1.1.1.1", policy, t0 + 100).allowed);
        // Different key in same bucket
        assert!(limiter.check_at("login", "2.2.2.2", policy, t0 + 100).allowed);
        // Same key in different bucket
        assert!(limiter.check_at("register", "1.1.1.1", policy, t0 + 100).allowed);
    }

    #[test]
    fn bounded_memory_evicts_under_flood() {
        let limiter = RateLimiter::with_max_entries(10);
        let t0 = 1_700_000_000_000u64;

        for i in 0..50u64 {
            let ip = format!("192.0.2.{i}");
            let decision = limiter.check_at("global", &ip, GLOBAL_IP, t0 + i * 10);
            assert!(decision.allowed);
            assert!(limiter.len() <= 10, "limiter exceeded max_entries cap");
        }
    }

    #[test]
    fn apply_headers_sets_expected_values() {
        let mut headers = HeaderMap::new();
        let denied = RateLimitDecision {
            allowed: false,
            limit: 8,
            remaining: 0,
            reset_epoch_sec: 1_700_000_600,
            retry_after_sec: 42,
        };

        RateLimiter::apply_headers(&mut headers, &denied);

        assert_eq!(headers.get("x-ratelimit-limit").unwrap(), "8");
        assert_eq!(headers.get("x-ratelimit-remaining").unwrap(), "0");
        assert_eq!(headers.get("x-ratelimit-reset").unwrap(), "1700000600");
        assert_eq!(headers.get(RETRY_AFTER).unwrap(), "42");
    }

    #[test]
    fn builtin_policies_match_hstick_spec() {
        assert_eq!(GLOBAL_IP.max_requests, 120);
        assert_eq!(GLOBAL_IP.window_sec, 60);
        assert_eq!(LOGIN_IP.max_requests, 8);
        assert_eq!(LOGIN_IP.window_sec, 600);
        assert_eq!(ADMIN_LOGIN_IP.max_requests, 8);
        assert_eq!(ADMIN_LOGIN_IP.window_sec, 600);
        assert_eq!(REGISTER_IP.max_requests, 5);
        assert_eq!(REGISTER_IP.window_sec, 900);
        assert_eq!(SEND_ACCOUNT.max_requests, 6);
        assert_eq!(SEND_ACCOUNT.window_sec, 60);
        assert_eq!(SEND_IP.max_requests, 40);
        assert_eq!(SEND_IP.window_sec, 600);
    }
}
