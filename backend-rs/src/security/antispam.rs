use std::collections::VecDeque;
use std::net::IpAddr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use axum::http::HeaderMap;
use chrono::{DateTime, Utc};
use dashmap::DashMap;
use serde::Serialize;
use sha2::{Digest, Sha256};

use crate::error::AppError;

const STRIKE_WINDOW_MS: u64 = 10 * 60 * 1_000; // 10 minutes
const AUTO_BAN_THRESHOLD: usize = 5;
const AUTO_BAN_DURATION_SEC: u64 = 15 * 60; // 15 minutes
const MIN_FORM_FILL_MS: i64 = 800;
const MEDIA_DEDUP_WINDOW_MS: u64 = 30 * 1_000; // 30 seconds
const MAX_RECENT_EVENTS: usize = 50;
const MAX_TRACKED_ENTRIES: usize = 50_000;
const PRUNE_INTERVAL_MS: u64 = 60_000;

/// Metadata for an active IP ban.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BanInfo {
    pub ip: String,
    pub reason: String,
    pub banned_at: String,
    pub expires_at: String,
    pub expires_epoch_sec: u64,
    pub remaining_sec: u64,
    pub strike_count: u32,
}

/// Bounded security audit event exposed to the Admin UI.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SecurityEvent {
    pub timestamp: String,
    pub kind: String,
    pub ip: String,
    pub detail: String,
}

/// Snapshot of anti-spam and abuse-mitigation state for Admin UI observability.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SecuritySnapshot {
    pub active_bans: Vec<BanInfo>,
    pub total_strikes: u64,
    pub total_blocked_requests: u64,
    pub recent_events: Vec<SecurityEvent>,
}

#[derive(Debug, Clone)]
struct BanRecord {
    reason: String,
    banned_at_ms: u64,
    expires_at_ms: u64,
    strike_count: u32,
}

#[derive(Debug)]
struct StrikeRecord {
    timestamps_ms: VecDeque<u64>,
    last_seen_ms: u64,
}

/// Multi-layer anti-spam guard: strike/auto-ban, honeypot, form-timing, and media deduplication.
pub struct AntiSpamGuard {
    strikes: DashMap<String, StrikeRecord>,
    bans: DashMap<String, BanRecord>,
    media_dedup: DashMap<String, u64>,
    total_strikes: AtomicU64,
    total_blocked_requests: AtomicU64,
    recent_events: Mutex<VecDeque<SecurityEvent>>,
    last_prune_ms: AtomicU64,
}

impl Default for AntiSpamGuard {
    fn default() -> Self {
        Self::new()
    }
}

impl AntiSpamGuard {
    /// Creates a new [`AntiSpamGuard`].
    pub fn new() -> Self {
        Self {
            strikes: DashMap::new(),
            bans: DashMap::new(),
            media_dedup: DashMap::new(),
            total_strikes: AtomicU64::new(0),
            total_blocked_requests: AtomicU64::new(0),
            recent_events: Mutex::new(VecDeque::with_capacity(MAX_RECENT_EVENTS)),
            last_prune_ms: AtomicU64::new(now_epoch_ms()),
        }
    }

    /// Records a strike against `ip`. Auto-bans for 15 minutes when `>= 5` strikes
    /// accumulate within a 10-minute sliding window. Returns `true` if the IP is auto-banned.
    pub fn record_strike(&self, ip: &str, reason: &str) -> bool {
        self.record_strike_at(ip, reason, now_epoch_ms())
    }

    /// Checks whether `ip` currently has an active ban, pruning expired bans automatically.
    pub fn check_ip_banned(&self, ip: &str) -> Option<BanInfo> {
        self.check_ip_banned_at(ip, now_epoch_ms())
    }

    /// Convenience guard that returns an `IP_BANNED` error (and counts the blocked request)
    /// when `ip` is currently banned.
    pub fn ensure_ip_allowed(&self, ip: &str) -> Result<(), AppError> {
        if let Some(ban) = self.check_ip_banned(ip) {
            self.total_blocked_requests.fetch_add(1, Ordering::Relaxed);
            self.push_event(
                "ip_blocked",
                ip,
                format!("Blocked banned IP ({})", ban.reason),
                now_epoch_ms(),
            );
            return Err(AppError::forbidden(
                "IP_BANNED",
                "Access temporarily restricted due to suspicious activity.",
            )
            .with_retry_after(ban.remaining_sec.max(1)));
        }
        Ok(())
    }

    /// Manually bans `ip` for `duration_sec` seconds.
    pub fn ban_ip(&self, ip: &str, reason: &str, duration_sec: u64) {
        self.ban_ip_at(ip, reason, duration_sec, now_epoch_ms());
    }

    /// Removes an active ban for `ip` (and clears its strike window). Returns `true` if a ban existed.
    pub fn unban_ip(&self, ip: &str) -> bool {
        let key = normalize_key(ip);
        self.strikes.remove(&key);
        let removed = self.bans.remove(&key).is_some();
        if removed {
            self.push_event("ip_unbanned", &key, "Manual unban".to_string(), now_epoch_ms());
        }
        removed
    }

    /// Rejects requests that populate a hidden honeypot field, recording 2 strikes and returning
    /// a generic 400 error without revealing the trap.
    pub fn check_honeypot(&self, ip: &str, honeypot_value: Option<&str>) -> Result<(), AppError> {
        let Some(val) = honeypot_value else {
            return Ok(());
        };
        if val.trim().is_empty() {
            return Ok(());
        }

        let now_ms = now_epoch_ms();
        self.total_blocked_requests.fetch_add(1, Ordering::Relaxed);
        self.record_strike_at(ip, "honeypot_triggered", now_ms);
        self.record_strike_at(ip, "honeypot_triggered", now_ms);
        Err(AppError::bad_request("INVALID_REQUEST", "Invalid request."))
    }

    /// Rejects form submissions completed in less than 800ms since form load.
    pub fn check_form_timing(
        &self,
        ip: &str,
        form_loaded_at_ms: Option<i64>,
    ) -> Result<(), AppError> {
        self.check_form_timing_at(ip, form_loaded_at_ms, now_epoch_ms())
    }

    /// Blocks identical media sends from the same account to the same recipient within 30 seconds.
    pub fn check_media_duplicate(
        &self,
        account_id: &str,
        recipient: &str,
        visual_hash: &str,
        audio_hash: &str,
    ) -> Result<(), AppError> {
        self.check_media_duplicate_at(account_id, recipient, visual_hash, audio_hash, now_epoch_ms())
    }

    /// Records a blocked request metric (for callers enforcing external blocks).
    pub fn record_blocked_request(&self) {
        self.total_blocked_requests.fetch_add(1, Ordering::Relaxed);
    }

    /// Returns a point-in-time [`SecuritySnapshot`] for Admin UI observability.
    pub fn snapshot(&self) -> SecuritySnapshot {
        let now_ms = now_epoch_ms();
        self.prune_at(now_ms);

        let mut active_bans: Vec<BanInfo> = self
            .bans
            .iter()
            .filter_map(|entry| {
                let rec = entry.value();
                if rec.expires_at_ms > now_ms {
                    Some(ban_record_to_info(entry.key(), rec, now_ms))
                } else {
                    None
                }
            })
            .collect();
        active_bans.sort_by(|a, b| b.expires_epoch_sec.cmp(&a.expires_epoch_sec));

        let recent_events = self
            .recent_events
            .lock()
            .map(|guard| guard.iter().rev().cloned().collect())
            .unwrap_or_default();

        SecuritySnapshot {
            active_bans,
            total_strikes: self.total_strikes.load(Ordering::Relaxed),
            total_blocked_requests: self.total_blocked_requests.load(Ordering::Relaxed),
            recent_events,
        }
    }

    fn record_strike_at(&self, ip: &str, reason: &str, now_ms: u64) -> bool {
        self.maybe_prune(now_ms);
        let key = normalize_key(ip);
        let reason_clean = sanitize_detail(reason);

        self.total_strikes.fetch_add(1, Ordering::Relaxed);
        self.push_event("strike", &key, reason_clean.clone(), now_ms);

        if !self.strikes.contains_key(&key) && self.strikes.len() >= MAX_TRACKED_ENTRIES {
            self.prune_at(now_ms);
        }

        let cutoff_ms = now_ms.saturating_sub(STRIKE_WINDOW_MS);
        let strike_count = {
            let mut entry = self.strikes.entry(key.clone()).or_insert_with(|| StrikeRecord {
                timestamps_ms: VecDeque::with_capacity(AUTO_BAN_THRESHOLD + 1),
                last_seen_ms: now_ms,
            });
            entry.last_seen_ms = now_ms;
            while let Some(&oldest) = entry.timestamps_ms.front() {
                if oldest <= cutoff_ms {
                    entry.timestamps_ms.pop_front();
                } else {
                    break;
                }
            }
            entry.timestamps_ms.push_back(now_ms);
            entry.timestamps_ms.len()
        };

        if strike_count >= AUTO_BAN_THRESHOLD {
            self.ban_ip_internal(
                &key,
                &format!("auto_ban: {reason_clean}"),
                AUTO_BAN_DURATION_SEC,
                strike_count as u32,
                now_ms,
            );
            return true;
        }
        false
    }

    fn check_ip_banned_at(&self, ip: &str, now_ms: u64) -> Option<BanInfo> {
        let key = normalize_key(ip);
        if let Some(entry) = self.bans.get(&key) {
            let rec = entry.value();
            if rec.expires_at_ms > now_ms {
                return Some(ban_record_to_info(&key, rec, now_ms));
            }
        } else {
            return None;
        }
        // Expired: clean up entry.
        self.bans.remove_if(&key, |_, rec| rec.expires_at_ms <= now_ms);
        None
    }

    fn ban_ip_at(&self, ip: &str, reason: &str, duration_sec: u64, now_ms: u64) {
        let key = normalize_key(ip);
        let strike_count = self
            .strikes
            .get(&key)
            .map(|s| s.timestamps_ms.len() as u32)
            .unwrap_or(0);
        self.ban_ip_internal(&key, &sanitize_detail(reason), duration_sec, strike_count, now_ms);
    }

    fn ban_ip_internal(
        &self,
        key: &str,
        reason: &str,
        duration_sec: u64,
        strike_count: u32,
        now_ms: u64,
    ) {
        let effective_duration_sec = duration_sec.max(1);
        let expires_at_ms = now_ms.saturating_add(effective_duration_sec.saturating_mul(1_000));

        if !self.bans.contains_key(key) && self.bans.len() >= MAX_TRACKED_ENTRIES {
            self.prune_at(now_ms);
        }

        self.bans.insert(
            key.to_string(),
            BanRecord {
                reason: reason.to_string(),
                banned_at_ms: now_ms,
                expires_at_ms,
                strike_count,
            },
        );
        self.push_event(
            "ip_banned",
            key,
            format!("{reason} ({effective_duration_sec}s)"),
            now_ms,
        );
    }

    fn check_form_timing_at(
        &self,
        ip: &str,
        form_loaded_at_ms: Option<i64>,
        now_ms: u64,
    ) -> Result<(), AppError> {
        let Some(loaded_ms) = form_loaded_at_ms else {
            return Ok(());
        };
        let elapsed_ms = (now_ms as i64).saturating_sub(loaded_ms);
        if elapsed_ms < MIN_FORM_FILL_MS {
            self.total_blocked_requests.fetch_add(1, Ordering::Relaxed);
            self.record_strike_at(ip, "bot_timing_rejected", now_ms);
            return Err(AppError::bad_request(
                "BOT_TIMING_REJECTED",
                "Submission was too fast. Please wait a moment and try again.",
            ));
        }
        Ok(())
    }

    fn check_media_duplicate_at(
        &self,
        account_id: &str,
        recipient: &str,
        visual_hash: &str,
        audio_hash: &str,
        now_ms: u64,
    ) -> Result<(), AppError> {
        self.maybe_prune(now_ms);

        let digest_key = media_dedup_key(account_id, recipient, visual_hash, audio_hash);

        if let Some(prev_ms) = self.media_dedup.get(&digest_key).map(|v| *v) {
            let elapsed_ms = now_ms.saturating_sub(prev_ms);
            if elapsed_ms < MEDIA_DEDUP_WINDOW_MS {
                let retry_after_sec = MEDIA_DEDUP_WINDOW_MS
                    .saturating_sub(elapsed_ms)
                    .div_ceil(1_000)
                    .max(1);
                self.total_blocked_requests.fetch_add(1, Ordering::Relaxed);
                self.push_event(
                    "duplicate_send",
                    account_id,
                    format!("Duplicate media send blocked for recipient {recipient}"),
                    now_ms,
                );
                return Err(AppError::too_many_requests(
                    "DUPLICATE_SEND",
                    "Identical media was already sent recently. Please wait before resending.",
                    retry_after_sec,
                ));
            }
        }

        if !self.media_dedup.contains_key(&digest_key)
            && self.media_dedup.len() >= MAX_TRACKED_ENTRIES
        {
            self.prune_at(now_ms);
            if self.media_dedup.len() >= MAX_TRACKED_ENTRIES {
                let overflow = self.media_dedup.len() - MAX_TRACKED_ENTRIES + 1;
                let victims: Vec<String> = self
                    .media_dedup
                    .iter()
                    .take(overflow.max(64))
                    .map(|e| e.key().clone())
                    .collect();
                for key in victims {
                    self.media_dedup.remove(&key);
                }
            }
        }

        self.media_dedup.insert(digest_key, now_ms);
        Ok(())
    }

    fn push_event(&self, kind: &str, ip: &str, detail: String, now_ms: u64) {
        if let Ok(mut guard) = self.recent_events.lock() {
            if guard.len() >= MAX_RECENT_EVENTS {
                guard.pop_front();
            }
            guard.push_back(SecurityEvent {
                timestamp: format_epoch_ms(now_ms),
                kind: kind.to_string(),
                ip: sanitize_detail(ip),
                detail: sanitize_detail(&detail),
            });
        }
    }

    fn maybe_prune(&self, now_ms: u64) {
        let last = self.last_prune_ms.load(Ordering::Relaxed);
        if now_ms.saturating_sub(last) < PRUNE_INTERVAL_MS {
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
        let strike_cutoff = now_ms.saturating_sub(STRIKE_WINDOW_MS);
        self.strikes.retain(|_, rec| {
            while let Some(&oldest) = rec.timestamps_ms.front() {
                if oldest <= strike_cutoff {
                    rec.timestamps_ms.pop_front();
                } else {
                    break;
                }
            }
            !rec.timestamps_ms.is_empty()
        });

        self.bans.retain(|_, rec| rec.expires_at_ms > now_ms);

        let dedup_cutoff = now_ms.saturating_sub(MEDIA_DEDUP_WINDOW_MS);
        self.media_dedup.retain(|_, &mut ts| ts > dedup_cutoff);
    }
}

/// Safely extracts the client IP address from HTTP headers and peer socket address.
///
/// Only trusts `X-Forwarded-For` (and `X-Real-IP` fallback) when `trust_proxy > 0`,
/// selecting the right-to-left hop matching the configured number of trusted proxies
/// so client-supplied spoofed prefixes cannot forge the IP.
pub fn extract_client_ip(headers: &HeaderMap, peer_ip: Option<IpAddr>, trust_proxy: u8) -> String {
    if trust_proxy > 0 {
        let mut hops: Vec<IpAddr> = Vec::new();
        for header_val in headers.get_all("x-forwarded-for") {
            if let Ok(raw) = header_val.to_str() {
                for part in raw.split(',') {
                    let candidate = part.trim();
                    if let Ok(ip) = candidate.parse::<IpAddr>() {
                        hops.push(ip);
                    }
                }
            }
        }

        if !hops.is_empty() {
            let hops_count = trust_proxy as usize;
            let idx = hops.len().saturating_sub(hops_count);
            return normalize_ip(hops[idx]);
        }

        if let Some(real_ip) = headers
            .get("x-real-ip")
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.trim().parse::<IpAddr>().ok())
        {
            return normalize_ip(real_ip);
        }
    }

    peer_ip
        .map(normalize_ip)
        .unwrap_or_else(|| "unknown".to_string())
}

fn normalize_ip(ip: IpAddr) -> String {
    match ip {
        IpAddr::V4(v4) => v4.to_string(),
        IpAddr::V6(v6) => {
            if let Some(mapped_v4) = v6.to_ipv4_mapped() {
                mapped_v4.to_string()
            } else {
                v6.to_string()
            }
        }
    }
}

fn normalize_key(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        "unknown".to_string()
    } else if let Ok(ip) = trimmed.parse::<IpAddr>() {
        normalize_ip(ip)
    } else {
        trimmed.to_string()
    }
}

fn sanitize_detail(input: &str) -> String {
    input
        .chars()
        .filter(|c| !c.is_control())
        .take(200)
        .collect()
}

fn media_dedup_key(account_id: &str, recipient: &str, visual_hash: &str, audio_hash: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(account_id.as_bytes());
    hasher.update(b"\x1f");
    hasher.update(recipient.as_bytes());
    hasher.update(b"\x1f");
    hasher.update(visual_hash.as_bytes());
    hasher.update(b"\x1f");
    hasher.update(audio_hash.as_bytes());
    hex::encode(hasher.finalize())
}

fn ban_record_to_info(ip: &str, rec: &BanRecord, now_ms: u64) -> BanInfo {
    let remaining_sec = rec.expires_at_ms.saturating_sub(now_ms).div_ceil(1_000);
    BanInfo {
        ip: ip.to_string(),
        reason: rec.reason.clone(),
        banned_at: format_epoch_ms(rec.banned_at_ms),
        expires_at: format_epoch_ms(rec.expires_at_ms),
        expires_epoch_sec: rec.expires_at_ms.div_ceil(1_000),
        remaining_sec,
        strike_count: rec.strike_count,
    }
}

fn format_epoch_ms(ms: u64) -> String {
    DateTime::<Utc>::from_timestamp_millis(ms as i64)
        .unwrap_or_else(Utc::now)
        .to_rfc3339()
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::{HeaderValue, StatusCode};
    use std::net::{Ipv4Addr, Ipv6Addr};

    #[test]
    fn strike_system_auto_bans_on_fifth_strike_within_window() {
        let guard = AntiSpamGuard::new();
        let t0 = 1_700_000_000_000u64;

        for i in 0..4u64 {
            let banned = guard.record_strike_at("203.0.113.10", "bad_login", t0 + i * 1_000);
            assert!(!banned);
            assert!(guard.check_ip_banned_at("203.0.113.10", t0 + i * 1_000).is_none());
        }

        // 5th strike triggers 15-minute auto-ban
        let banned = guard.record_strike_at("203.0.113.10", "bad_login", t0 + 5_000);
        assert!(banned);

        let info = guard
            .check_ip_banned_at("203.0.113.10", t0 + 5_000)
            .expect("IP should be banned");
        assert_eq!(info.remaining_sec, 900);
        assert_eq!(info.strike_count, 5);

        // Expires after 15 minutes
        assert!(guard
            .check_ip_banned_at("203.0.113.10", t0 + 5_000 + 900_000)
            .is_none());
    }

    #[test]
    fn manual_ban_and_unban_work() {
        let guard = AntiSpamGuard::new();
        guard.ban_ip("198.51.100.7", "manual_block", 300);
        assert!(guard.check_ip_banned("198.51.100.7").is_some());
        assert!(guard.unban_ip("198.51.100.7"));
        assert!(guard.check_ip_banned("198.51.100.7").is_none());
        assert!(!guard.unban_ip("198.51.100.7"));
    }

    #[test]
    fn honeypot_allows_empty_and_penalizes_populated_with_two_strikes() {
        let guard = AntiSpamGuard::new();
        assert!(guard.check_honeypot("198.51.100.1", None).is_ok());
        assert!(guard.check_honeypot("198.51.100.1", Some("   ")).is_ok());

        let err = guard
            .check_honeypot("198.51.100.1", Some("spam-bot-value"))
            .unwrap_err();
        assert_eq!(err.status, StatusCode::BAD_REQUEST);
        assert_eq!(err.code, "INVALID_REQUEST");

        let snap = guard.snapshot();
        assert_eq!(snap.total_strikes, 2);
        assert_eq!(snap.total_blocked_requests, 1);
    }

    #[test]
    fn form_timing_guard_rejects_fast_submissions() {
        let guard = AntiSpamGuard::new();
        let now_ms = 1_700_000_000_000u64;

        // None is allowed
        assert!(guard.check_form_timing_at("198.51.100.2", None, now_ms).is_ok());

        // >= 800ms is allowed
        assert!(guard
            .check_form_timing_at("198.51.100.2", Some((now_ms - 800) as i64), now_ms)
            .is_ok());

        // < 800ms is rejected with BOT_TIMING_REJECTED
        let err = guard
            .check_form_timing_at("198.51.100.2", Some((now_ms - 500) as i64), now_ms)
            .unwrap_err();
        assert_eq!(err.status, StatusCode::BAD_REQUEST);
        assert_eq!(err.code, "BOT_TIMING_REJECTED");

        // Future timestamp (negative elapsed) is also rejected
        let err_future = guard
            .check_form_timing_at("198.51.100.2", Some((now_ms + 5_000) as i64), now_ms)
            .unwrap_err();
        assert_eq!(err_future.code, "BOT_TIMING_REJECTED");
    }

    #[test]
    fn media_dedup_blocks_within_30s_and_allows_after() {
        let guard = AntiSpamGuard::new();
        let t0 = 1_700_000_000_000u64;

        assert!(guard
            .check_media_duplicate_at("acc1", "5511999999999", "vis_abc", "aud_123", t0)
            .is_ok());

        let err = guard
            .check_media_duplicate_at("acc1", "5511999999999", "vis_abc", "aud_123", t0 + 10_000)
            .unwrap_err();
        assert_eq!(err.status, StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(err.code, "DUPLICATE_SEND");
        assert_eq!(err.retry_after_sec, Some(20));

        // Different recipient is allowed
        assert!(guard
            .check_media_duplicate_at("acc1", "5511888888888", "vis_abc", "aud_123", t0 + 10_000)
            .is_ok());

        // Same payload after 30s is allowed
        assert!(guard
            .check_media_duplicate_at("acc1", "5511999999999", "vis_abc", "aud_123", t0 + 30_000)
            .is_ok());
    }

    #[test]
    fn snapshot_keeps_recent_events_bounded_to_50() {
        let guard = AntiSpamGuard::new();
        for i in 0..75u64 {
            guard.record_strike_at(&format!("10.0.0.{}", i % 20), "probe", 1_700_000_000_000 + i);
        }
        let snap = guard.snapshot();
        assert_eq!(snap.recent_events.len(), 50);
        assert_eq!(snap.total_strikes, 75);
    }

    #[test]
    fn extract_client_ip_respects_trust_proxy_hops() {
        let mut headers = HeaderMap::new();
        headers.insert(
            "x-forwarded-for",
            HeaderValue::from_static("1.2.3.4, 5.6.7.8, 10.0.0.1"),
        );
        let peer = Some(IpAddr::V4(Ipv4Addr::new(127, 0, 0, 1)));

        // trust_proxy = 0 ignores X-Forwarded-For completely
        assert_eq!(extract_client_ip(&headers, peer, 0), "127.0.0.1");

        // trust_proxy = 1 picks rightmost hop added by the single trusted proxy
        assert_eq!(extract_client_ip(&headers, peer, 1), "10.0.0.1");

        // trust_proxy = 2 skips 1 downstream proxy hop and picks real client
        assert_eq!(extract_client_ip(&headers, peer, 2), "5.6.7.8");

        // trust_proxy > hops clamps to leftmost valid hop
        assert_eq!(extract_client_ip(&headers, peer, 5), "1.2.3.4");

        // IPv4-mapped IPv6 peer address is normalized to IPv4
        let mapped_v6 = Some(IpAddr::V6(Ipv6Addr::new(0, 0, 0, 0, 0, 0xffff, 0xc000, 0x0201)));
        assert_eq!(extract_client_ip(&HeaderMap::new(), mapped_v6, 0), "192.0.2.1");
    }
}
