use crate::auth::{constant_time_match, hash_sha256_hex, verify_password, TokenPayload};
use crate::config::AppConfig;
use crate::error::AppError;
use chrono::{TimeZone, Utc};
use chrono_tz::Tz;
use rand::{rngs::OsRng, RngCore};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, RwLock as StdRwLock};
use tokio::fs;
use tokio::io::AsyncWriteExt;
use tokio::sync::RwLock;

const STORE_FILENAME: &str = "store.json";
const SESSION_SECRET_FILENAME: &str = ".session-secret";
const MAX_AUDIT_LOGS: usize = 300;
const STALE_PENDING_GRACE_MS: i64 = 24 * 60 * 60 * 1000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoreState {
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default)]
    pub accounts: HashMap<String, Account>,
    #[serde(default)]
    pub phone_to_account_id: HashMap<String, String>,
    #[serde(default)]
    pub pending_registrations: HashMap<String, PendingRegistration>,
    #[serde(default)]
    pub phone_blocks: HashMap<String, PhoneBlock>,
    #[serde(default)]
    pub audit_logs: Vec<AuditLog>,
}

fn default_version() -> u32 {
    1
}

impl Default for StoreState {
    fn default() -> Self {
        Self {
            version: 1,
            accounts: HashMap::new(),
            phone_to_account_id: HashMap::new(),
            pending_registrations: HashMap::new(),
            phone_blocks: HashMap::new(),
            audit_logs: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageRecord {
    #[serde(default)]
    pub date: String,
    #[serde(default)]
    pub count: u32,
    #[serde(default)]
    pub active_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: String,
    pub name: String,
    pub phone: String,
    pub formatted_phone: String,
    pub jid: String,
    pub password_hash: String,
    #[serde(default)]
    pub daily_limit: Option<u32>,
    #[serde(default = "default_active_status")]
    pub status: String,
    #[serde(default = "default_token_version")]
    pub token_version: u64,
    #[serde(default)]
    pub verified_at: i64,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub updated_at: i64,
    #[serde(default)]
    pub usage: Option<UsageRecord>,
    #[serde(default)]
    pub total_sent: u64,
    #[serde(default)]
    pub last_sent_at: Option<i64>,
}

fn default_active_status() -> String {
    "active".to_string()
}

fn default_token_version() -> u64 {
    1
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingRegistration {
    pub id: String,
    pub name: String,
    pub phone: String,
    pub formatted_phone: String,
    pub jid: String,
    pub password_hash: String,
    pub claim_token_hash: String,
    #[serde(default = "default_verification_mode")]
    pub verification_mode: String,
    #[serde(default)]
    pub verification_msg_id: Option<String>,
    #[serde(default)]
    pub poll_msg_id: Option<String>,
    #[serde(default)]
    pub poll_creator_jid: Option<String>,
    #[serde(default)]
    pub poll_enc_key_b64: Option<String>,
    #[serde(default = "default_pending_status")]
    pub status: String,
    #[serde(default)]
    pub account_id: Option<String>,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub expires_at: i64,
    #[serde(default)]
    pub decided_at: Option<i64>,
    #[serde(default)]
    pub decided_via: Option<String>,
}

fn default_verification_mode() -> String {
    "text".to_string()
}

fn default_pending_status() -> String {
    "awaiting_confirmation".to_string()
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PhoneBlock {
    #[serde(default)]
    pub last_poll_at: Option<i64>,
    #[serde(default)]
    pub blocked_until: Option<i64>,
    #[serde(default)]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditLog {
    pub id: String,
    pub ts: i64,
    #[serde(rename = "type")]
    pub event_type: String,
    #[serde(default)]
    pub account_id: Option<String>,
    #[serde(default)]
    pub phone: Option<String>,
    #[serde(default)]
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotaInfo {
    pub date: String,
    pub used: u32,
    pub limit: u32,
    pub remaining: u32,
    pub timezone: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicAccount {
    pub id: String,
    pub name: String,
    pub phone: String,
    pub formatted_phone: String,
    pub jid: String,
    pub status: String,
    pub daily_limit: Option<u32>,
    pub effective_daily_limit: u32,
    pub quota: QuotaInfo,
    pub total_sent: u64,
    pub last_sent_at: Option<i64>,
    pub created_at: i64,
    pub verified_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicPending {
    pub id: String,
    pub name: String,
    pub phone: String,
    pub formatted_phone: String,
    pub status: String,
    pub account_id: Option<String>,
    pub decided_via: Option<String>,
    pub created_at: i64,
    pub expires_at: i64,
    pub decided_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicPendingWithAccount {
    #[serde(flatten)]
    pub pending: PublicPending,
    pub account: Option<PublicAccount>,
}

#[derive(Debug, Clone)]
pub struct StartPendingInput {
    pub pending_id: Option<String>,
    pub name: String,
    pub phone: String,
    pub formatted_phone: String,
    pub jid: String,
    pub password_hash: String,
    pub verification_mode: String,
    pub verification_msg_id: Option<String>,
    pub poll_msg_id: Option<String>,
    pub poll_creator_jid: Option<String>,
    pub poll_enc_key_b64: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartPendingResult {
    pub pending: PublicPending,
    pub claim_token: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthAccountResult {
    pub account: PublicAccount,
    pub token_version: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvePendingResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub action: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account: Option<PublicAccount>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pending: Option<PublicPending>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotaReservation {
    pub reservation_id: String,
    pub account: PublicAccount,
}

#[derive(Debug, Clone, Default)]
pub struct UpdateAccountPatch {
    pub status: Option<String>,
    /// `None` = do not change; `Some(None)` = reset to default; `Some(Some(n))` = set explicit limit.
    pub daily_limit: Option<Option<i64>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteAccountResult {
    pub ok: bool,
    pub deleted_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminSummary {
    pub total_accounts: usize,
    pub active_accounts: usize,
    pub blocked_accounts: usize,
    pub pending_verifications: usize,
    pub sent_today: u64,
    pub total_sent_all_time: u64,
    pub default_daily_limit: u32,
    pub timezone: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminOverview {
    pub summary: AdminSummary,
    pub accounts: Vec<PublicAccount>,
    pub pending_registrations: Vec<PublicPending>,
    pub audit_logs: Vec<AuditLog>,
}

struct StoreInner {
    data_dir: PathBuf,
    store_path: PathBuf,
    secret_path: PathBuf,
    env_session_secret: String,
    default_daily_limit: u32,
    timezone: String,
    tz: Tz,
    registration_ttl_ms: i64,
    phone_cooldown_ms: i64,
    phone_rejection_block_ms: i64,
    state: RwLock<StoreState>,
    session_secret: StdRwLock<String>,
}

#[derive(Clone)]
pub struct Store {
    inner: Arc<StoreInner>,
}

pub fn format_date_key(ts_ms: i64, tz: Tz) -> String {
    let dt = Utc
        .timestamp_millis_opt(ts_ms)
        .single()
        .unwrap_or_else(Utc::now);
    dt.with_timezone(&tz).format("%Y-%m-%d").to_string()
}

fn random_hex(num_bytes: usize) -> String {
    let mut buf = vec![0u8; num_bytes];
    OsRng.fill_bytes(&mut buf);
    hex::encode(buf)
}

fn now_ms() -> i64 {
    Utc::now().timestamp_millis()
}

impl Store {
    pub fn new(config: &AppConfig) -> Self {
        let data_dir = config.data_dir.clone();
        let store_path = data_dir.join(STORE_FILENAME);
        let secret_path = data_dir.join(SESSION_SECRET_FILENAME);

        Self {
            inner: Arc::new(StoreInner {
                data_dir,
                store_path,
                secret_path,
                env_session_secret: config.session_secret.clone(),
                default_daily_limit: config.default_daily_limit,
                timezone: config.timezone.clone(),
                tz: config.tz,
                registration_ttl_ms: config.registration_ttl_ms,
                phone_cooldown_ms: config.phone_cooldown_ms,
                phone_rejection_block_ms: config.phone_rejection_block_ms,
                state: RwLock::new(StoreState::default()),
                session_secret: StdRwLock::new(config.session_secret.clone()),
            }),
        }
    }

    pub async fn init(&self) -> Result<(), AppError> {
        fs::create_dir_all(&self.inner.data_dir)
            .await
            .map_err(|e| AppError::internal(format!("Falha ao criar data_dir: {e}")))?;

        // Load or generate .session-secret
        let mut secret = self.inner.env_session_secret.trim().to_string();
        if secret.is_empty() {
            match fs::read_to_string(&self.inner.secret_path).await {
                Ok(content) => secret = content.trim().to_string(),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => {
                    return Err(AppError::internal(format!(
                        "Falha ao ler .session-secret: {e}"
                    )));
                }
            }
            if secret.is_empty() {
                secret = random_hex(32);
                write_file_restricted(&self.inner.secret_path, format!("{secret}\n").as_bytes())
                    .await?;
            }
        }
        {
            let mut guard = self
                .inner
                .session_secret
                .write()
                .expect("session_secret lock poisoned");
            *guard = secret;
        }

        // Load or initialize store.json
        let mut state = self.inner.state.write().await;
        let mut needs_save = false;
        match fs::read_to_string(&self.inner.store_path).await {
            Ok(raw) => {
                let parsed: StoreState = serde_json::from_str(&raw).map_err(|e| {
                    AppError::internal(format!("Falha ao interpretar store.json: {e}"))
                })?;
                *state = parsed;
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                *state = StoreState::default();
                needs_save = true;
            }
            Err(e) => {
                return Err(AppError::internal(format!("Falha ao ler store.json: {e}")));
            }
        }

        // Reconcile any uncompleted in-flight quota reservations from a prior crash
        let now = now_ms();
        let today = self.date_key(now);
        for account in state.accounts.values_mut() {
            if let Some(usage) = account.usage.as_mut() {
                if !usage.active_ids.is_empty() {
                    if usage.date == today {
                        usage.count = usage.count.saturating_sub(usage.active_ids.len() as u32);
                    }
                    usage.active_ids.clear();
                    needs_save = true;
                }
            }
        }

        if self.prune_old_records(&mut state, now) {
            needs_save = true;
        }
        if needs_save {
            self.save_state(&state).await?;
        }
        Ok(())
    }

    pub fn get_session_secret(&self) -> String {
        self.inner
            .session_secret
            .read()
            .expect("session_secret lock poisoned")
            .clone()
    }

    pub fn generate_pending_id(&self) -> String {
        format!("reg_{}", random_hex(10))
    }

    pub fn date_key(&self, ts_ms: i64) -> String {
        format_date_key(ts_ms, self.inner.tz)
    }

    fn effective_limit(&self, account: &Account) -> u32 {
        account.daily_limit.unwrap_or(self.inner.default_daily_limit)
    }

    fn to_public_account(&self, account: &Account, now: i64) -> PublicAccount {
        let today = self.date_key(now);
        let used = match &account.usage {
            Some(u) if u.date == today => u.count,
            _ => 0,
        };
        let limit = self.effective_limit(account);
        PublicAccount {
            id: account.id.clone(),
            name: account.name.clone(),
            phone: account.phone.clone(),
            formatted_phone: account.formatted_phone.clone(),
            jid: account.jid.clone(),
            status: account.status.clone(),
            daily_limit: account.daily_limit,
            effective_daily_limit: limit,
            quota: QuotaInfo {
                date: today,
                used,
                limit,
                remaining: limit.saturating_sub(used),
                timezone: self.inner.timezone.clone(),
            },
            total_sent: account.total_sent,
            last_sent_at: account.last_sent_at,
            created_at: account.created_at,
            verified_at: account.verified_at,
        }
    }

    fn to_public_pending(&self, pending: &PendingRegistration, now: i64) -> PublicPending {
        let status = if pending.status == "awaiting_confirmation" && now > pending.expires_at {
            "expired".to_string()
        } else {
            pending.status.clone()
        };
        PublicPending {
            id: pending.id.clone(),
            name: pending.name.clone(),
            phone: pending.phone.clone(),
            formatted_phone: pending.formatted_phone.clone(),
            status,
            account_id: pending.account_id.clone(),
            decided_via: pending.decided_via.clone(),
            created_at: pending.created_at,
            expires_at: pending.expires_at,
            decided_at: pending.decided_at,
        }
    }

    fn push_audit_log(
        state: &mut StoreState,
        now: i64,
        event_type: &str,
        account_id: Option<String>,
        phone: Option<String>,
        detail: &str,
    ) {
        let truncated: String = detail.chars().take(240).collect();
        state.audit_logs.insert(
            0,
            AuditLog {
                id: format!("log_{}", random_hex(6)),
                ts: now,
                event_type: event_type.to_string(),
                account_id,
                phone,
                detail: truncated,
            },
        );
        if state.audit_logs.len() > MAX_AUDIT_LOGS {
            state.audit_logs.truncate(MAX_AUDIT_LOGS);
        }
    }

    fn prune_old_records(&self, state: &mut StoreState, now: i64) -> bool {
        let mut changed = false;
        let mut remove_pending = Vec::new();
        for (id, pending) in state.pending_registrations.iter_mut() {
            if pending.status == "awaiting_confirmation" && now > pending.expires_at {
                pending.status = "expired".to_string();
                changed = true;
            }
            let age_base = pending
                .decided_at
                .unwrap_or(pending.expires_at.max(pending.created_at));
            if pending.status != "awaiting_confirmation" && now - age_base > STALE_PENDING_GRACE_MS
            {
                remove_pending.push(id.clone());
            }
        }
        for id in remove_pending {
            state.pending_registrations.remove(&id);
            changed = true;
        }

        let mut remove_blocks = Vec::new();
        for (phone, block) in state.phone_blocks.iter() {
            let blocked_until = block.blocked_until.unwrap_or(0);
            let poll_until = block.last_poll_at.unwrap_or(0) + self.inner.phone_cooldown_ms;
            let stale_until = blocked_until.max(poll_until);
            if now > stale_until + STALE_PENDING_GRACE_MS {
                remove_blocks.push(phone.clone());
            }
        }
        for phone in remove_blocks {
            state.phone_blocks.remove(&phone);
            changed = true;
        }

        changed
    }

    async fn save_state(&self, state: &StoreState) -> Result<(), AppError> {
        fs::create_dir_all(&self.inner.data_dir)
            .await
            .map_err(|e| AppError::internal(format!("Falha ao criar data_dir: {e}")))?;

        let serialized = serde_json::to_vec_pretty(state)
            .map_err(|e| AppError::internal(format!("Falha ao serializar store.json: {e}")))?;

        let temp_name = format!(
            ".{STORE_FILENAME}.{}.{}.tmp",
            std::process::id(),
            random_hex(6)
        );
        let temp_path = self.inner.data_dir.join(temp_name);

        if let Err(e) = write_file_restricted(&temp_path, &serialized).await {
            let _ = fs::remove_file(&temp_path).await;
            return Err(e);
        }

        if let Err(e) = fs::rename(&temp_path, &self.inner.store_path).await {
            let _ = fs::remove_file(&temp_path).await;
            return Err(AppError::internal(format!(
                "Falha ao gravar store.json atomicamente: {e}"
            )));
        }

        Ok(())
    }

    pub async fn check_registration_eligibility(&self, phone: &str) -> Result<(), AppError> {
        let state = self.inner.state.read().await;
        let now = now_ms();

        if state.phone_to_account_id.contains_key(phone) {
            return Err(AppError::conflict(
                "ACCOUNT_EXISTS",
                "Este número já possui uma conta cadastrada. Faça login.",
            ));
        }

        if let Some(block) = state.phone_blocks.get(phone) {
            if let Some(blocked_until) = block.blocked_until {
                if now < blocked_until {
                    let secs_left = ((blocked_until - now + 999) / 1000).max(1) as u64;
                    let mins_left = ((blocked_until - now + 59_999) / 60_000).max(1);
                    return Err(AppError::too_many_requests(
                        "PHONE_REJECTED_COOLDOWN",
                        format!(
                            "Este número recusou uma verificação recentemente. Aguarde {mins_left} min antes de tentar de novo."
                        ),
                        secs_left,
                    ));
                }
            }
            if let Some(last_poll_at) = block.last_poll_at {
                if now - last_poll_at < self.inner.phone_cooldown_ms {
                    let secs_left =
                        ((last_poll_at + self.inner.phone_cooldown_ms - now + 999) / 1000).max(1)
                            as u64;
                    return Err(AppError::too_many_requests(
                        "PHONE_POLL_COOLDOWN",
                        format!(
                            "Uma mensagem de confirmação já foi enviada há pouco. Responda no WhatsApp ou aguarde {secs_left}s."
                        ),
                        secs_left,
                    ));
                }
            }
        }

        Ok(())
    }

    pub async fn start_pending_registration(
        &self,
        input: StartPendingInput,
    ) -> Result<StartPendingResult, AppError> {
        let mut state = self.inner.state.write().await;
        let now = now_ms();

        if state.phone_to_account_id.contains_key(&input.phone) {
            return Err(AppError::conflict(
                "ACCOUNT_EXISTS",
                "Este número já possui uma conta cadastrada. Faça login.",
            ));
        }

        // Expire previous awaiting registrations for the same phone
        for pending in state.pending_registrations.values_mut() {
            if pending.phone == input.phone && pending.status == "awaiting_confirmation" {
                pending.status = "expired".to_string();
                pending.decided_at = Some(now);
            }
        }

        let pending_id = input
            .pending_id
            .filter(|id| !id.trim().is_empty())
            .unwrap_or_else(|| self.generate_pending_id());
        let claim_token = random_hex(24);
        let resolved_msg_id = input
            .verification_msg_id
            .clone()
            .or_else(|| input.poll_msg_id.clone());

        let pending = PendingRegistration {
            id: pending_id.clone(),
            name: input.name.clone(),
            phone: input.phone.clone(),
            formatted_phone: input.formatted_phone.clone(),
            jid: input.jid,
            password_hash: input.password_hash,
            claim_token_hash: hash_sha256_hex(&claim_token),
            verification_mode: input.verification_mode.clone(),
            verification_msg_id: resolved_msg_id,
            poll_msg_id: input.poll_msg_id,
            poll_creator_jid: input.poll_creator_jid,
            poll_enc_key_b64: input.poll_enc_key_b64,
            status: "awaiting_confirmation".to_string(),
            account_id: None,
            created_at: now,
            expires_at: now + self.inner.registration_ttl_ms,
            decided_at: None,
            decided_via: None,
        };

        let public_pending = self.to_public_pending(&pending, now);
        state.pending_registrations.insert(pending_id, pending);

        let block = state.phone_blocks.entry(input.phone.clone()).or_default();
        block.last_poll_at = Some(now);

        Self::push_audit_log(
            &mut state,
            now,
            "VERIFICATION_SENT",
            None,
            Some(input.phone),
            &format!(
                "Confirmação ({}) enviada para {} ({})",
                input.verification_mode, input.formatted_phone, input.name
            ),
        );
        self.prune_old_records(&mut state, now);
        self.save_state(&state).await?;

        Ok(StartPendingResult {
            pending: public_pending,
            claim_token,
        })
    }

    pub async fn get_pending_registration_status(
        &self,
        pending_id: &str,
        claim_token: &str,
    ) -> Result<PublicPendingWithAccount, AppError> {
        let mut state = self.inner.state.write().await;
        let now = now_ms();

        let pending = state
            .pending_registrations
            .get_mut(pending_id)
            .ok_or_else(|| {
                AppError::not_found(
                    "PENDING_NOT_FOUND",
                    "Solicitação de verificação não encontrada.",
                )
            })?;

        if claim_token.is_empty()
            || !constant_time_match(&hash_sha256_hex(claim_token), &pending.claim_token_hash)
        {
            return Err(AppError::forbidden(
                "INVALID_CLAIM_TOKEN",
                "Token de verificação inválido para esta solicitação.",
            ));
        }

        let mut expired_now = false;
        if pending.status == "awaiting_confirmation" && now > pending.expires_at {
            pending.status = "expired".to_string();
            pending.decided_at = Some(now);
            expired_now = true;
        }

        let public_pending = self.to_public_pending(pending, now);
        let account_id = pending.account_id.clone();

        if expired_now {
            self.save_state(&state).await?;
        }

        let account = account_id
            .as_deref()
            .and_then(|id| state.accounts.get(id))
            .map(|acc| self.to_public_account(acc, now));

        Ok(PublicPendingWithAccount {
            pending: public_pending,
            account,
        })
    }

    pub async fn find_pending_by_id(&self, pending_id: &str) -> Option<PendingRegistration> {
        if pending_id.is_empty() {
            return None;
        }
        let state = self.inner.state.read().await;
        let now = now_ms();
        let pending = state.pending_registrations.get(pending_id)?;
        if pending.status != "awaiting_confirmation" || now > pending.expires_at {
            return None;
        }
        Some(pending.clone())
    }

    pub async fn find_pending_by_verification_msg_id(
        &self,
        msg_id: &str,
    ) -> Option<PendingRegistration> {
        if msg_id.is_empty() {
            return None;
        }
        let state = self.inner.state.read().await;
        let now = now_ms();
        state
            .pending_registrations
            .values()
            .find(|p| {
                p.status == "awaiting_confirmation"
                    && now <= p.expires_at
                    && (p.verification_msg_id.as_deref() == Some(msg_id)
                        || p.poll_msg_id.as_deref() == Some(msg_id))
            })
            .cloned()
    }

    pub async fn find_latest_pending_by_candidates(
        &self,
        phones: &[String],
        jids: &[String],
    ) -> Option<PendingRegistration> {
        if phones.is_empty() && jids.is_empty() {
            return None;
        }
        let phone_set: HashSet<&str> = phones.iter().map(String::as_str).collect();
        let jid_set: HashSet<&str> = jids.iter().map(String::as_str).collect();

        let state = self.inner.state.read().await;
        let now = now_ms();
        state
            .pending_registrations
            .values()
            .filter(|p| {
                p.status == "awaiting_confirmation"
                    && now <= p.expires_at
                    && (jid_set.contains(p.jid.as_str()) || phone_set.contains(p.phone.as_str()))
            })
            .max_by_key(|p| p.created_at)
            .cloned()
    }

    pub async fn resolve_pending_registration(
        &self,
        pending_id: &str,
        decision: &str,
        via: &str,
    ) -> Result<ResolvePendingResult, AppError> {
        let mut state = self.inner.state.write().await;
        let now = now_ms();

        let Some(pending_snapshot) = state.pending_registrations.get(pending_id).cloned() else {
            return Ok(ResolvePendingResult {
                ok: false,
                action: None,
                reason: Some("not_found".to_string()),
                account: None,
                pending: None,
            });
        };

        if pending_snapshot.status != "awaiting_confirmation" {
            return Ok(ResolvePendingResult {
                ok: false,
                action: None,
                reason: Some(format!("already_{}", pending_snapshot.status)),
                account: None,
                pending: None,
            });
        }

        if now > pending_snapshot.expires_at {
            if let Some(p) = state.pending_registrations.get_mut(pending_id) {
                p.status = "expired".to_string();
                p.decided_at = Some(now);
            }
            self.save_state(&state).await?;
            return Ok(ResolvePendingResult {
                ok: false,
                action: None,
                reason: Some("expired".to_string()),
                account: None,
                pending: None,
            });
        }

        let via_label = match via {
            "button" => "botão",
            "poll" => "enquete",
            _ => "texto",
        };

        match decision {
            "approve" => {
                if state.phone_to_account_id.contains_key(&pending_snapshot.phone) {
                    if let Some(p) = state.pending_registrations.get_mut(pending_id) {
                        p.status = "expired".to_string();
                        p.decided_at = Some(now);
                    }
                    self.save_state(&state).await?;
                    return Ok(ResolvePendingResult {
                        ok: false,
                        action: None,
                        reason: Some("account_exists".to_string()),
                        account: None,
                        pending: None,
                    });
                }

                let account_id = format!("acc_{}", random_hex(8));
                let today = self.date_key(now);
                let account = Account {
                    id: account_id.clone(),
                    name: pending_snapshot.name.clone(),
                    phone: pending_snapshot.phone.clone(),
                    formatted_phone: pending_snapshot.formatted_phone.clone(),
                    jid: pending_snapshot.jid.clone(),
                    password_hash: pending_snapshot.password_hash.clone(),
                    daily_limit: None,
                    status: "active".to_string(),
                    token_version: 1,
                    verified_at: now,
                    created_at: now,
                    updated_at: now,
                    usage: Some(UsageRecord {
                        date: today,
                        count: 0,
                        active_ids: Vec::new(),
                    }),
                    total_sent: 0,
                    last_sent_at: None,
                };

                let public_account = self.to_public_account(&account, now);
                state.accounts.insert(account_id.clone(), account);
                state
                    .phone_to_account_id
                    .insert(pending_snapshot.phone.clone(), account_id.clone());

                let public_pending = {
                    let p = state
                        .pending_registrations
                        .get_mut(pending_id)
                        .expect("pending exists");
                    p.status = "verified".to_string();
                    p.account_id = Some(account_id.clone());
                    p.decided_at = Some(now);
                    p.decided_via = Some(via.to_string());
                    self.to_public_pending(p, now)
                };

                state.phone_blocks.remove(&pending_snapshot.phone);

                Self::push_audit_log(
                    &mut state,
                    now,
                    "ACCOUNT_VERIFIED",
                    Some(account_id),
                    Some(pending_snapshot.phone),
                    &format!(
                        "Conta confirmada via {via_label}: {}",
                        pending_snapshot.formatted_phone
                    ),
                );
                self.save_state(&state).await?;

                Ok(ResolvePendingResult {
                    ok: true,
                    action: Some("approved".to_string()),
                    reason: None,
                    account: Some(public_account),
                    pending: Some(public_pending),
                })
            }
            "reject" => {
                let public_pending = {
                    let p = state
                        .pending_registrations
                        .get_mut(pending_id)
                        .expect("pending exists");
                    p.status = "rejected".to_string();
                    p.decided_at = Some(now);
                    p.decided_via = Some(via.to_string());
                    self.to_public_pending(p, now)
                };

                let block = state
                    .phone_blocks
                    .entry(pending_snapshot.phone.clone())
                    .or_default();
                block.blocked_until = Some(now + self.inner.phone_rejection_block_ms);
                block.reason = Some("rejected_by_owner".to_string());

                Self::push_audit_log(
                    &mut state,
                    now,
                    "REGISTRATION_REJECTED",
                    None,
                    Some(pending_snapshot.phone),
                    &format!(
                        "Dono do número recusou via {via_label}: {}",
                        pending_snapshot.formatted_phone
                    ),
                );
                self.save_state(&state).await?;

                Ok(ResolvePendingResult {
                    ok: true,
                    action: Some("rejected".to_string()),
                    reason: None,
                    account: None,
                    pending: Some(public_pending),
                })
            }
            _ => Ok(ResolvePendingResult {
                ok: false,
                action: None,
                reason: Some("unknown_decision".to_string()),
                account: None,
                pending: None,
            }),
        }
    }

    pub async fn claim_verified_registration(
        &self,
        pending_id: &str,
        claim_token: &str,
    ) -> Result<AuthAccountResult, AppError> {
        let mut state = self.inner.state.write().await;
        let now = now_ms();

        let (account_id, token_version, public_account) = {
            let pending = state
                .pending_registrations
                .get(pending_id)
                .ok_or_else(|| {
                    AppError::not_found(
                        "PENDING_NOT_FOUND",
                        "Solicitação de verificação não encontrada.",
                    )
                })?;

            if claim_token.is_empty()
                || !constant_time_match(&hash_sha256_hex(claim_token), &pending.claim_token_hash)
            {
                return Err(AppError::forbidden(
                    "INVALID_CLAIM_TOKEN",
                    "Token de verificação inválido.",
                ));
            }

            if pending.status != "verified" || pending.account_id.is_none() {
                return Err(AppError::conflict(
                    "NOT_VERIFIED_YET",
                    "A confirmação no WhatsApp ainda não foi aprovada.",
                ));
            }

            let acc_id = pending.account_id.clone().unwrap();
            let account = state.accounts.get(&acc_id).ok_or_else(|| {
                AppError::forbidden("ACCOUNT_UNAVAILABLE", "Conta não disponível para login.")
            })?;
            if account.status != "active" {
                return Err(AppError::forbidden(
                    "ACCOUNT_UNAVAILABLE",
                    "Conta não disponível para login.",
                ));
            }

            (
                acc_id,
                if account.token_version == 0 {
                    1
                } else {
                    account.token_version
                },
                self.to_public_account(account, now),
            )
        };

        let _ = account_id;
        if let Some(pending) = state.pending_registrations.get_mut(pending_id) {
            pending.status = "claimed".to_string();
        }
        self.save_state(&state).await?;

        Ok(AuthAccountResult {
            account: public_account,
            token_version,
        })
    }

    pub async fn authenticate_account(
        &self,
        phone: &str,
        password: &str,
    ) -> Result<AuthAccountResult, AppError> {
        const DUMMY_SCRYPT_HASH: &str = "scrypt$00000000000000000000000000000000$00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000";

        let (account_opt, now) = {
            let state = self.inner.state.read().await;
            let now = now_ms();
            let account = state
                .phone_to_account_id
                .get(phone)
                .and_then(|id| state.accounts.get(id))
                .cloned();
            (account, now)
        };

        // Always run scrypt on the blocking pool to avoid timing-based account enumeration
        let pw = password.to_string();
        let stored_hash = account_opt
            .as_ref()
            .map(|a| a.password_hash.clone())
            .unwrap_or_else(|| DUMMY_SCRYPT_HASH.to_string());
        let matches = tokio::task::spawn_blocking(move || verify_password(&pw, &stored_hash))
            .await
            .map_err(|_| AppError::internal("Falha ao verificar credenciais."))?;

        let Some(account_snapshot) = account_opt else {
            return Err(AppError::unauthorized(
                "INVALID_CREDENTIALS",
                "Número ou senha inválidos.",
            ));
        };

        if !matches {
            return Err(AppError::unauthorized(
                "INVALID_CREDENTIALS",
                "Número ou senha inválidos.",
            ));
        }

        if account_snapshot.status == "blocked" {
            return Err(AppError::forbidden(
                "ACCOUNT_BLOCKED",
                "Esta conta está bloqueada pelo administrador.",
            ));
        }

        let token_version = if account_snapshot.token_version == 0 {
            1
        } else {
            account_snapshot.token_version
        };

        Ok(AuthAccountResult {
            account: self.to_public_account(&account_snapshot, now),
            token_version,
        })
    }

    pub async fn validate_token_account(&self, payload: &TokenPayload) -> Option<PublicAccount> {
        if payload.sub.is_empty() {
            return None;
        }
        let state = self.inner.state.read().await;
        let account = state.accounts.get(&payload.sub)?;
        if account.status != "active" {
            return None;
        }
        let acc_tv = if account.token_version == 0 {
            1
        } else {
            account.token_version
        };
        let tok_tv = if payload.tv == 0 { 1 } else { payload.tv };
        if acc_tv != tok_tv {
            return None;
        }
        Some(self.to_public_account(account, now_ms()))
    }

    pub async fn get_account_by_id(&self, account_id: &str) -> Option<Account> {
        let state = self.inner.state.read().await;
        state.accounts.get(account_id).cloned()
    }

    pub async fn get_public_account(&self, account_id: &str) -> Option<PublicAccount> {
        let state = self.inner.state.read().await;
        state
            .accounts
            .get(account_id)
            .map(|acc| self.to_public_account(acc, now_ms()))
    }

    pub async fn reserve_daily_quota(&self, account_id: &str) -> Result<QuotaReservation, AppError> {
        let mut state = self.inner.state.write().await;
        let now = now_ms();
        let today = self.date_key(now);

        let account = state
            .accounts
            .get_mut(account_id)
            .ok_or_else(|| AppError::not_found("ACCOUNT_NOT_FOUND", "Conta não encontrada."))?;

        if account.status != "active" {
            return Err(AppError::forbidden(
                "ACCOUNT_BLOCKED",
                "Conta bloqueada pelo administrador.",
            ));
        }

        let limit = account.daily_limit.unwrap_or(self.inner.default_daily_limit);
        let usage = match account.usage.as_mut() {
            Some(u) if u.date == today => u,
            _ => {
                account.usage = Some(UsageRecord {
                    date: today.clone(),
                    count: 0,
                    active_ids: Vec::new(),
                });
                account.usage.as_mut().unwrap()
            }
        };

        if usage.count >= limit {
            return Err(AppError::too_many_requests(
                "DAILY_QUOTA_EXCEEDED",
                format!(
                    "Limite diário atingido ({}/{limit} figurinhas hoje). Volte após a meia-noite.",
                    usage.count
                ),
                60,
            )
            .with_details(json!({
                "used": usage.count,
                "limit": limit,
                "date": usage.date,
                "timezone": self.inner.timezone,
            })));
        }

        let reservation_id = format!("res_{}", random_hex(6));
        usage.count += 1;
        usage.active_ids.push(reservation_id.clone());
        account.updated_at = now;

        let public_account = self.to_public_account(account, now);
        self.save_state(&state).await?;

        Ok(QuotaReservation {
            reservation_id,
            account: public_account,
        })
    }

    pub async fn commit_daily_quota(
        &self,
        account_id: &str,
        reservation_id: &str,
        detail: Option<&str>,
    ) -> Result<Option<PublicAccount>, AppError> {
        let mut state = self.inner.state.write().await;
        let now = now_ms();

        let (phone, formatted_phone, public_account) = {
            let Some(account) = state.accounts.get_mut(account_id) else {
                return Ok(None);
            };
            if let Some(usage) = account.usage.as_mut() {
                usage.active_ids.retain(|id| id != reservation_id);
            }
            account.total_sent += 1;
            account.last_sent_at = Some(now);
            account.updated_at = now;

            let pub_acc = self.to_public_account(account, now);
            (account.phone.clone(), account.formatted_phone.clone(), pub_acc)
        };

        let log_detail = detail
            .filter(|d| !d.is_empty())
            .map(String::from)
            .unwrap_or_else(|| format!("Figurinha enviada para {formatted_phone}"));

        Self::push_audit_log(
            &mut state,
            now,
            "STICKER_SENT",
            Some(account_id.to_string()),
            Some(phone),
            &log_detail,
        );
        self.save_state(&state).await?;

        Ok(Some(public_account))
    }

    pub async fn release_daily_quota(
        &self,
        account_id: &str,
        reservation_id: &str,
    ) -> Result<Option<PublicAccount>, AppError> {
        let mut state = self.inner.state.write().await;
        let now = now_ms();

        let (changed, public_account) = {
            let Some(account) = state.accounts.get_mut(account_id) else {
                return Ok(None);
            };
            let Some(usage) = account.usage.as_mut() else {
                return Ok(None);
            };
            if let Some(pos) = usage.active_ids.iter().position(|id| id == reservation_id) {
                usage.active_ids.remove(pos);
                usage.count = usage.count.saturating_sub(1);
                account.updated_at = now;
                (true, self.to_public_account(account, now))
            } else {
                (false, self.to_public_account(account, now))
            }
        };

        if changed {
            self.save_state(&state).await?;
        }
        Ok(Some(public_account))
    }

    pub async fn get_admin_overview(&self) -> AdminOverview {
        let state = self.inner.state.read().await;
        let now = now_ms();
        let today = self.date_key(now);

        let mut accounts: Vec<PublicAccount> = state
            .accounts
            .values()
            .map(|acc| self.to_public_account(acc, now))
            .collect();
        accounts.sort_by(|a, b| b.created_at.cmp(&a.created_at));

        let mut pending_registrations: Vec<PublicPending> = state
            .pending_registrations
            .values()
            .map(|item| self.to_public_pending(item, now))
            .filter(|item| item.status == "awaiting_confirmation" || item.status == "verified")
            .collect();
        pending_registrations.sort_by(|a, b| b.created_at.cmp(&a.created_at));

        let mut active_accounts = 0;
        let mut blocked_accounts = 0;
        let mut sent_today: u64 = 0;
        let mut total_sent_all_time: u64 = 0;

        for acc in &accounts {
            if acc.status == "active" {
                active_accounts += 1;
            } else {
                blocked_accounts += 1;
            }
            if acc.quota.date == today {
                sent_today += acc.quota.used as u64;
            }
            total_sent_all_time += acc.total_sent;
        }

        let pending_verifications = pending_registrations
            .iter()
            .filter(|p| p.status == "awaiting_confirmation")
            .count();

        let audit_logs = state.audit_logs.iter().take(60).cloned().collect();

        AdminOverview {
            summary: AdminSummary {
                total_accounts: accounts.len(),
                active_accounts,
                blocked_accounts,
                pending_verifications,
                sent_today,
                total_sent_all_time,
                default_daily_limit: self.inner.default_daily_limit,
                timezone: self.inner.timezone.clone(),
            },
            accounts,
            pending_registrations,
            audit_logs,
        }
    }

    pub async fn update_account(
        &self,
        account_id: &str,
        patch: UpdateAccountPatch,
    ) -> Result<PublicAccount, AppError> {
        let mut state = self.inner.state.write().await;
        let now = now_ms();

        let (phone, formatted_phone, changes, public_account) = {
            let account = state
                .accounts
                .get_mut(account_id)
                .ok_or_else(|| AppError::not_found("ACCOUNT_NOT_FOUND", "Conta não encontrada."))?;

            let mut changes = Vec::new();
            if let Some(status) = patch.status {
                if status != "active" && status != "blocked" {
                    return Err(AppError::bad_request(
                        "INVALID_STATUS",
                        "Status inválido. Use \"active\" ou \"blocked\".",
                    ));
                }
                if account.status != status {
                    account.status = status.clone();
                    if status == "blocked" {
                        account.token_version = account.token_version.max(1) + 1;
                    }
                    changes.push(format!("status={status}"));
                }
            }

            if let Some(daily_limit_patch) = patch.daily_limit {
                match daily_limit_patch {
                    None => {
                        account.daily_limit = None;
                        changes.push(format!("limite=padrão({})", self.inner.default_daily_limit));
                    }
                    Some(val) => {
                        if !(0..=1000).contains(&val) {
                            return Err(AppError::bad_request(
                                "INVALID_DAILY_LIMIT",
                                "Limite diário deve ser um inteiro entre 0 e 1000.",
                            ));
                        }
                        account.daily_limit = Some(val as u32);
                        changes.push(format!("limite={val}"));
                    }
                }
            }

            account.updated_at = now;
            let pub_acc = self.to_public_account(account, now);
            (
                account.phone.clone(),
                account.formatted_phone.clone(),
                changes,
                pub_acc,
            )
        };

        if !changes.is_empty() {
            Self::push_audit_log(
                &mut state,
                now,
                "ADMIN_ACCOUNT_UPDATED",
                Some(account_id.to_string()),
                Some(phone),
                &format!("{formatted_phone}: {}", changes.join(", ")),
            );
        }
        self.save_state(&state).await?;

        Ok(public_account)
    }

    pub async fn reset_account_quota(&self, account_id: &str) -> Result<PublicAccount, AppError> {
        let mut state = self.inner.state.write().await;
        let now = now_ms();
        let today = self.date_key(now);

        let (phone, formatted_phone, public_account) = {
            let account = state
                .accounts
                .get_mut(account_id)
                .ok_or_else(|| AppError::not_found("ACCOUNT_NOT_FOUND", "Conta não encontrada."))?;
            account.usage = Some(UsageRecord {
                date: today.clone(),
                count: 0,
                active_ids: Vec::new(),
            });
            account.updated_at = now;
            (
                account.phone.clone(),
                account.formatted_phone.clone(),
                self.to_public_account(account, now),
            )
        };

        Self::push_audit_log(
            &mut state,
            now,
            "ADMIN_QUOTA_RESET",
            Some(account_id.to_string()),
            Some(phone),
            &format!("Cota diária zerada para {formatted_phone} ({today})"),
        );
        self.save_state(&state).await?;

        Ok(public_account)
    }

    pub async fn revoke_account_sessions(
        &self,
        account_id: &str,
    ) -> Result<PublicAccount, AppError> {
        let mut state = self.inner.state.write().await;
        let now = now_ms();

        let (phone, formatted_phone, public_account) = {
            let account = state
                .accounts
                .get_mut(account_id)
                .ok_or_else(|| AppError::not_found("ACCOUNT_NOT_FOUND", "Conta não encontrada."))?;
            account.token_version = account.token_version.max(1) + 1;
            account.updated_at = now;
            (
                account.phone.clone(),
                account.formatted_phone.clone(),
                self.to_public_account(account, now),
            )
        };

        Self::push_audit_log(
            &mut state,
            now,
            "ADMIN_SESSIONS_REVOKED",
            Some(account_id.to_string()),
            Some(phone),
            &format!("Sessões revogadas para {formatted_phone}"),
        );
        self.save_state(&state).await?;

        Ok(public_account)
    }

    pub async fn delete_account(&self, account_id: &str) -> Result<DeleteAccountResult, AppError> {
        let mut state = self.inner.state.write().await;
        let now = now_ms();

        let account = state
            .accounts
            .remove(account_id)
            .ok_or_else(|| AppError::not_found("ACCOUNT_NOT_FOUND", "Conta não encontrada."))?;

        if state
            .phone_to_account_id
            .get(&account.phone)
            .map(String::as_str)
            == Some(account_id)
        {
            state.phone_to_account_id.remove(&account.phone);
        }

        Self::push_audit_log(
            &mut state,
            now,
            "ADMIN_ACCOUNT_DELETED",
            Some(account_id.to_string()),
            Some(account.phone),
            &format!("Conta excluída: {} ({})", account.name, account.formatted_phone),
        );
        self.save_state(&state).await?;

        Ok(DeleteAccountResult {
            ok: true,
            deleted_id: account_id.to_string(),
        })
    }

    pub async fn cancel_pending_registration(
        &self,
        pending_id: &str,
    ) -> Result<PublicPending, AppError> {
        let mut state = self.inner.state.write().await;
        let now = now_ms();

        let (phone, formatted_phone, public_pending) = {
            let pending = state
                .pending_registrations
                .get_mut(pending_id)
                .ok_or_else(|| {
                    AppError::not_found(
                        "PENDING_NOT_FOUND",
                        "Verificação pendente não encontrada.",
                    )
                })?;
            pending.status = "expired".to_string();
            pending.decided_at = Some(now);
            (
                pending.phone.clone(),
                pending.formatted_phone.clone(),
                self.to_public_pending(pending, now),
            )
        };

        Self::push_audit_log(
            &mut state,
            now,
            "ADMIN_PENDING_CANCELLED",
            None,
            Some(phone),
            &format!("Verificação cancelada pelo admin ({formatted_phone})"),
        );
        self.save_state(&state).await?;

        Ok(public_pending)
    }

    pub async fn append_audit_log(
        &self,
        event_type: &str,
        account_id: Option<&str>,
        phone: Option<&str>,
        detail: &str,
    ) -> Result<(), AppError> {
        let mut state = self.inner.state.write().await;
        let now = now_ms();
        Self::push_audit_log(
            &mut state,
            now,
            event_type,
            account_id.map(String::from),
            phone.map(String::from),
            detail,
        );
        self.save_state(&state).await
    }
}

async fn write_file_restricted(path: &PathBuf, bytes: &[u8]) -> Result<(), AppError> {
    let mut opts = fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        opts.mode(0o600);
    }
    let mut file = opts
        .open(path)
        .await
        .map_err(|e| AppError::internal(format!("Falha ao abrir arquivo para escrita: {e}")))?;
    file.write_all(bytes)
        .await
        .map_err(|e| AppError::internal(format!("Falha ao gravar arquivo: {e}")))?;
    file.flush()
        .await
        .map_err(|e| AppError::internal(format!("Falha ao sincronizar arquivo: {e}")))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::hash_password;
    use tempfile::TempDir;

    fn test_config(dir: &TempDir) -> AppConfig {
        let mut map = HashMap::new();
        map.insert("DATA_DIR".into(), dir.path().to_string_lossy().into_owned());
        map.insert("DEFAULT_DAILY_LIMIT".into(), "2".into());
        AppConfig::from_map(&map).unwrap()
    }

    #[tokio::test]
    async fn full_registration_auth_quota_and_persistence_lifecycle() {
        let dir = TempDir::new().unwrap();
        let cfg = test_config(&dir);
        let store = Store::new(&cfg);
        store.init().await.unwrap();

        let secret = store.get_session_secret();
        assert_eq!(secret.len(), 64);

        // Start pending registration
        let pw_hash = hash_password("secret123").unwrap();
        let started = store
            .start_pending_registration(StartPendingInput {
                pending_id: Some(store.generate_pending_id()),
                name: "Maria".into(),
                phone: "5543999998888".into(),
                formatted_phone: "+55 (43) 99999-8888".into(),
                jid: "5543999998888@s.whatsapp.net".into(),
                password_hash: pw_hash,
                verification_mode: "text".into(),
                verification_msg_id: Some("MSG_001".into()),
                poll_msg_id: None,
                poll_creator_jid: None,
                poll_enc_key_b64: None,
            })
            .await
            .unwrap();

        assert_eq!(started.pending.status, "awaiting_confirmation");
        assert!(store
            .find_pending_by_verification_msg_id("MSG_001")
            .await
            .is_some());
        assert!(store
            .find_latest_pending_by_candidates(&["5543999998888".into()], &[])
            .await
            .is_some());

        // Approve registration
        let resolved = store
            .resolve_pending_registration(&started.pending.id, "approve", "text")
            .await
            .unwrap();
        assert!(resolved.ok);
        assert_eq!(resolved.action.as_deref(), Some("approved"));
        let account_id = resolved.account.as_ref().unwrap().id.clone();

        // Claim verified registration
        let claimed = store
            .claim_verified_registration(&started.pending.id, &started.claim_token)
            .await
            .unwrap();
        assert_eq!(claimed.account.id, account_id);
        assert_eq!(claimed.token_version, 1);

        // Authenticate account
        let authed = store
            .authenticate_account("5543999998888", "secret123")
            .await
            .unwrap();
        assert_eq!(authed.account.id, account_id);
        assert!(store
            .authenticate_account("5543999998888", "wrong")
            .await
            .is_err());

        // Quota reserve -> commit -> reserve -> release -> reserve -> commit -> exceed
        let r1 = store.reserve_daily_quota(&account_id).await.unwrap();
        assert_eq!(r1.account.quota.used, 1);
        let committed = store
            .commit_daily_quota(&account_id, &r1.reservation_id, Some("test sticker 1"))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(committed.total_sent, 1);
        assert_eq!(committed.quota.remaining, 1);

        let r2 = store.reserve_daily_quota(&account_id).await.unwrap();
        assert_eq!(r2.account.quota.used, 2);
        let released = store
            .release_daily_quota(&account_id, &r2.reservation_id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(released.quota.used, 1);

        let r3 = store.reserve_daily_quota(&account_id).await.unwrap();
        assert_eq!(r3.account.quota.used, 2);
        // Limit is 2 -> next reserve must fail with DAILY_QUOTA_EXCEEDED
        let err = store.reserve_daily_quota(&account_id).await.unwrap_err();
        assert_eq!(err.code, "DAILY_QUOTA_EXCEEDED");

        // Reload store from disk to verify persistence and crash reconciliation of active r3
        let store2 = Store::new(&cfg);
        store2.init().await.unwrap();
        assert_eq!(store2.get_session_secret(), secret);
        let reloaded = store2.get_public_account(&account_id).await.unwrap();
        // r3 was never committed, so init() reconciles active_ids and brings used back to 1
        assert_eq!(reloaded.quota.used, 1);
        assert_eq!(reloaded.total_sent, 1);

        // Revoke sessions increments token_version
        let _ = store2.revoke_account_sessions(&account_id).await.unwrap();
        let raw_acc = store2.get_account_by_id(&account_id).await.unwrap();
        assert_eq!(raw_acc.token_version, 2);

        // Admin overview & delete
        let overview = store2.get_admin_overview().await;
        assert_eq!(overview.summary.total_accounts, 1);
        let del = store2.delete_account(&account_id).await.unwrap();
        assert!(del.ok);
        assert!(store2.get_account_by_id(&account_id).await.is_none());
    }

    #[tokio::test]
    async fn loads_legacy_nodejs_store_json_format() {
        let dir = TempDir::new().unwrap();
        let legacy_json = r#"{
            "version": 1,
            "accounts": {
                "acc_legacy1": {
                    "id": "acc_legacy1",
                    "name": "Carlos",
                    "phone": "5511988887777",
                    "formattedPhone": "+55 (11) 98888-7777",
                    "jid": "5511988887777@s.whatsapp.net",
                    "passwordHash": "scrypt$0123456789abcdef0123456789abcdef$44df4e76de50c0521dc2eea6b658774b88c2bfe98d147d3b1fc5088054c6a90b6fb0801b8751e15a0659d2c92958a1ffab20b1476ad7e83473b13ea274cbe4d9",
                    "dailyLimit": 5,
                    "status": "active",
                    "tokenVersion": 1,
                    "verifiedAt": 1700000000000,
                    "createdAt": 1700000000000,
                    "updatedAt": 1700000000000,
                    "usage": { "date": "2020-01-01", "count": 3, "activeIds": [] },
                    "totalSent": 12,
                    "lastSentAt": 1700000000000
                }
            },
            "phoneToAccountId": { "5511988887777": "acc_legacy1" },
            "pendingRegistrations": {},
            "phoneBlocks": {},
            "auditLogs": []
        }"#;
        fs::write(dir.path().join("store.json"), legacy_json)
            .await
            .unwrap();

        let cfg = test_config(&dir);
        let store = Store::new(&cfg);
        store.init().await.unwrap();

        // Existing Node.js user can log in seamlessly with their scrypt hash!
        let auth = store
            .authenticate_account("5511988887777", "S3nhaForte!2026")
            .await
            .unwrap();
        assert_eq!(auth.account.id, "acc_legacy1");
        assert_eq!(auth.account.effective_daily_limit, 5);
        assert_eq!(auth.account.total_sent, 12);
    }
}
