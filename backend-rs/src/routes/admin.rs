use axum::{
    extract::{Path, Request, State},
    http::{header, HeaderMap, HeaderValue},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{delete, get, patch, post},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use tower_http::services::{ServeDir, ServeFile};

use crate::auth::{
    admin_signing_secret, build_clear_cookie_header, build_set_cookie_header, constant_time_match,
    create_signed_token, parse_cookies, verify_admin_credentials, verify_signed_token,
    ADMIN_COOKIE_NAME, ADMIN_SESSION_MAX_AGE_SEC,
};
use crate::error::AppError;
use crate::routes::{api_not_found, is_https_request, ClientIp};
use crate::security::{apply_headers, ADMIN_LOGIN_IP};
use crate::store::UpdateAccountPatch;
use crate::AppState;

/// Builds the Admin Panel Axum router (Admin API + Internal Bridge Webhook + Admin Static UI).
pub fn admin_router(state: AppState) -> Router {
    let protected_admin = Router::new()
        .route("/status", get(admin_status))
        .route("/overview", get(admin_overview))
        .route("/qr", get(admin_qr))
        .route("/reconnect", post(admin_reconnect))
        .route("/whatsapp/reconnect", post(admin_reconnect))
        .route("/logout", post(admin_wa_logout))
        .route("/whatsapp/logout", post(admin_wa_logout))
        .route("/accounts/{id}", patch(admin_update_account))
        .route("/accounts/{id}", delete(admin_delete_account))
        .route("/accounts/{id}/reset-quota", post(admin_reset_quota))
        .route(
            "/accounts/{id}/revoke-sessions",
            post(admin_revoke_sessions),
        )
        .route("/pending/{id}", delete(admin_cancel_pending))
        .route("/pending/{id}/cancel", post(admin_cancel_pending))
        .route("/security", get(admin_security))
        .route("/security/unban", post(admin_security_unban))
        .route("/security/ban", post(admin_security_ban))
        .route_layer(middleware::from_fn_with_state(
            state.clone(),
            require_admin_auth,
        ));

    let admin_api = Router::new()
        .route("/health", get(admin_health))
        .route("/auth/check", get(admin_auth_check))
        .route("/auth/login", post(admin_auth_login))
        .route("/auth/logout", post(admin_auth_logout))
        .merge(protected_admin)
        .fallback(api_not_found);

    let internal_api = Router::new()
        .route("/wa-decision", post(internal_wa_decision))
        .route("/wa-pending", get(internal_wa_pending))
        .route_layer(middleware::from_fn_with_state(
            state.clone(),
            require_bridge_token,
        ));

    let api_router = Router::new()
        .nest("/admin", admin_api)
        .nest("/internal", internal_api)
        .fallback(api_not_found);

    let index_path = state.config.admin_public_dir.join("index.html");
    let static_service = ServeDir::new(&state.config.admin_public_dir)
        .not_found_service(ServeFile::new(index_path));

    Router::new()
        .nest("/api", api_router)
        .fallback_service(static_service)
        .with_state(state)
}

fn derive_admin_secret(state: &AppState) -> String {
    let store_secret = state.store.get_session_secret();
    if !store_secret.is_empty() {
        return crate::auth::hash_sha256_hex(&format!("hstick-admin-session-v2:{store_secret}"));
    }
    admin_signing_secret(&state.config)
}

fn is_admin_authenticated(headers: &HeaderMap, state: &AppState) -> bool {
    if !state.config.require_admin_auth {
        return true;
    }
    let Some(cookie_header) = headers.get(header::COOKIE).and_then(|v| v.to_str().ok()) else {
        return false;
    };
    let cookies = parse_cookies(cookie_header);
    let Some(token) = cookies.get(ADMIN_COOKIE_NAME) else {
        return false;
    };
    let secret = derive_admin_secret(state);
    let current_tv = state
        .admin_token_version
        .load(std::sync::atomic::Ordering::Acquire);
    match verify_signed_token(token, "admin", &secret) {
        Some(payload) => payload.tv == current_tv,
        None => false,
    }
}

async fn require_admin_auth(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> Response {
    if is_admin_authenticated(req.headers(), &state) {
        return next.run(req).await;
    }
    AppError::unauthorized(
        "ADMIN_AUTH_REQUIRED",
        "Informe e-mail e senha de administrador para acessar o painel.",
    )
    .into_response()
}

async fn require_bridge_token(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> Response {
    // Reject non-loopback peers when ConnectInfo is present (live TCP listener)
    if let Some(ci) = req
        .extensions()
        .get::<axum::extract::ConnectInfo<std::net::SocketAddr>>()
    {
        if !ci.0.ip().is_loopback() {
            return AppError::forbidden(
                "BRIDGE_LOOPBACK_ONLY",
                "Endpoint interno acessível apenas localmente.",
            )
            .into_response();
        }
    }
    let expected = state.wa_client.bridge_token();
    let provided = req
        .headers()
        .get("x-bridge-token")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if !expected.is_empty() && constant_time_match(provided, expected) {
        return next.run(req).await;
    }
    AppError::unauthorized("BRIDGE_UNAUTHORIZED", "Token da ponte interna inválido.")
        .into_response()
}

async fn admin_health(State(state): State<AppState>) -> Json<Value> {
    let wa = state.wa_client.get_status().await;
    Json(json!({
        "ok": true,
        "service": "admin",
        "ffmpeg": state.ffmpeg_ok,
        "whatsappConnected": wa.connected
    }))
}

async fn admin_auth_check(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Json<Value> {
    let authenticated = is_admin_authenticated(&headers, &state);
    let admin_email = if authenticated && state.config.require_admin_auth {
        Some(state.config.admin_email.clone())
    } else {
        None
    };
    Json(json!({
        "ok": true,
        "authRequired": state.config.require_admin_auth,
        "authenticated": authenticated,
        "adminEmail": admin_email
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AdminLoginBody {
    #[serde(default)]
    email: Option<String>,
    #[serde(default)]
    password: Option<String>,
    #[serde(default)]
    website: Option<String>,
    #[serde(default)]
    form_loaded_at: Option<i64>,
}

async fn admin_auth_login(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    Json(body): Json<AdminLoginBody>,
) -> Result<Response, AppError> {
    state.antispam.ensure_ip_allowed(&ip)?;

    let rl = state
        .rate_limiter
        .check("admin_login_ip", &ip, ADMIN_LOGIN_IP);
    if !rl.allowed {
        state.antispam.record_blocked_request();
        let mut resp = rl.to_error(ADMIN_LOGIN_IP).into_response();
        apply_headers(resp.headers_mut(), &rl);
        return Ok(resp);
    }

    state.antispam.check_honeypot(&ip, body.website.as_deref())?;
    state.antispam.check_form_timing(&ip, body.form_loaded_at)?;

    if !state.config.require_admin_auth {
        let mut resp = Json(json!({ "ok": true, "authenticated": true })).into_response();
        apply_headers(resp.headers_mut(), &rl);
        return Ok(resp);
    }

    let email = body.email.unwrap_or_default();
    let password = body.password.unwrap_or_default();
    if !verify_admin_credentials(&state.config, &email, &password) {
        state.antispam.record_strike(&ip, "bad_admin_login");
        return Err(AppError::unauthorized(
            "INVALID_ADMIN_CREDENTIALS",
            "E-mail ou senha administrativos incorretos.",
        ));
    }

    let sub = if state.config.admin_email.is_empty() {
        "admin"
    } else {
        &state.config.admin_email
    };
    let secret = derive_admin_secret(&state);
    let tv = state
        .admin_token_version
        .load(std::sync::atomic::Ordering::Acquire);
    let token = create_signed_token("admin", sub, tv, ADMIN_SESSION_MAX_AGE_SEC, &secret)?;
    let cookie = build_set_cookie_header(
        ADMIN_COOKIE_NAME,
        &token,
        ADMIN_SESSION_MAX_AGE_SEC,
        is_https_request(&headers),
    );

    let mut resp = Json(json!({
        "ok": true,
        "authenticated": true,
        "adminEmail": state.config.admin_email
    }))
    .into_response();
    if let Ok(val) = HeaderValue::from_str(&cookie) {
        resp.headers_mut().append(header::SET_COOKIE, val);
    }
    apply_headers(resp.headers_mut(), &rl);
    Ok(resp)
}

async fn admin_auth_logout(State(state): State<AppState>, headers: HeaderMap) -> Response {
    if is_admin_authenticated(&headers, &state) {
        state
            .admin_token_version
            .fetch_add(1, std::sync::atomic::Ordering::AcqRel);
    }
    let cookie = build_clear_cookie_header(ADMIN_COOKIE_NAME, is_https_request(&headers));
    let mut resp = Json(json!({ "ok": true })).into_response();
    if let Ok(val) = HeaderValue::from_str(&cookie) {
        resp.headers_mut().append(header::SET_COOKIE, val);
    }
    resp
}

async fn admin_status(State(state): State<AppState>) -> Json<Value> {
    let wa = state.wa_client.get_status().await;
    Json(json!({
        "ok": true,
        "whatsapp": wa,
        "ffmpeg": {
            "ok": state.ffmpeg_ok,
            "error": if state.ffmpeg_ok { Value::Null } else { Value::String("FFmpeg/FFprobe indisponível.".to_string()) }
        }
    }))
}

async fn admin_overview(State(state): State<AppState>) -> Json<Value> {
    let wa = state.wa_client.get_status().await;
    let overview = state.store.get_admin_overview().await;
    let security = state.antispam.snapshot();
    let queue = state.conversion_queue.stats();

    Json(json!({
        "ok": true,
        "whatsapp": wa,
        "ffmpeg": {
            "ok": state.ffmpeg_ok,
            "error": if state.ffmpeg_ok { Value::Null } else { Value::String("FFmpeg/FFprobe indisponível.".to_string()) }
        },
        "summary": overview.summary,
        "accounts": overview.accounts,
        "pendingRegistrations": overview.pending_registrations,
        "auditLogs": overview.audit_logs,
        "security": security,
        "queue": queue
    }))
}

async fn admin_qr(State(state): State<AppState>) -> Json<Value> {
    let qr = state.wa_client.get_qr().await;
    Json(json!({
        "ok": true,
        "phase": qr.phase,
        "connected": qr.connected,
        "me": qr.me,
        "qrAvailable": qr.qr_available,
        "qrSvg": qr.qr_svg,
        "qrDataUrl": qr.qr_data_url,
        "updatedAt": qr.updated_at
    }))
}

async fn admin_reconnect(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let wa = state.wa_client.reconnect().await?;
    Ok(Json(json!({
        "ok": true,
        "whatsapp": wa
    })))
}

async fn admin_wa_logout(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let wa = state.wa_client.logout().await?;
    Ok(Json(json!({
        "ok": true,
        "whatsapp": wa
    })))
}

async fn admin_update_account(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, AppError> {
    let mut patch = UpdateAccountPatch::default();
    if let Some(obj) = body.as_object() {
        if let Some(status_val) = obj.get("status") {
            if let Some(s) = status_val.as_str() {
                patch.status = Some(s.to_string());
            } else if !status_val.is_null() {
                return Err(AppError::bad_request(
                    "INVALID_STATUS",
                    "Status inválido. Use \"active\" ou \"blocked\".",
                ));
            }
        }
        if let Some(limit_val) = obj.get("dailyLimit") {
            if limit_val.is_null() {
                patch.daily_limit = Some(None);
            } else if let Some(n) = limit_val.as_i64() {
                patch.daily_limit = Some(Some(n));
            } else {
                return Err(AppError::bad_request(
                    "INVALID_DAILY_LIMIT",
                    "Limite diário deve ser um inteiro entre 0 e 1000.",
                ));
            }
        }
    }

    let account = state.store.update_account(&id, patch).await?;
    Ok(Json(json!({ "ok": true, "account": account })))
}

async fn admin_reset_quota(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, AppError> {
    let account = state.store.reset_account_quota(&id).await?;
    Ok(Json(json!({ "ok": true, "account": account })))
}

async fn admin_revoke_sessions(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, AppError> {
    let account = state.store.revoke_account_sessions(&id).await?;
    Ok(Json(json!({ "ok": true, "account": account })))
}

async fn admin_delete_account(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, AppError> {
    let result = state.store.delete_account(&id).await?;
    Ok(Json(json!({
        "ok": result.ok,
        "deletedId": result.deleted_id
    })))
}

async fn admin_cancel_pending(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, AppError> {
    let pending = state.store.cancel_pending_registration(&id).await?;
    Ok(Json(json!({ "ok": true, "pending": pending })))
}

async fn admin_security(State(state): State<AppState>) -> Json<Value> {
    Json(json!({
        "ok": true,
        "security": state.antispam.snapshot(),
        "queue": state.conversion_queue.stats()
    }))
}

#[derive(Debug, Deserialize)]
struct UnbanBody {
    ip: String,
}

async fn admin_security_unban(
    State(state): State<AppState>,
    Json(body): Json<UnbanBody>,
) -> Result<Json<Value>, AppError> {
    let ip = body.ip.trim().to_string();
    if ip.is_empty() {
        return Err(AppError::bad_request("INVALID_IP", "Informe o IP para desbanir."));
    }
    let removed = state.antispam.unban_ip(&ip);
    Ok(Json(json!({
        "ok": true,
        "ip": ip,
        "removed": removed
    })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BanBody {
    ip: String,
    #[serde(default)]
    reason: Option<String>,
    #[serde(default)]
    duration_sec: Option<u64>,
}

async fn admin_security_ban(
    State(state): State<AppState>,
    Json(body): Json<BanBody>,
) -> Result<Json<Value>, AppError> {
    let ip = body.ip.trim().to_string();
    if ip.is_empty() {
        return Err(AppError::bad_request("INVALID_IP", "Informe o IP para banir."));
    }
    let reason = body
        .reason
        .filter(|r| !r.trim().is_empty())
        .unwrap_or_else(|| "manual_admin_ban".to_string());
    let duration_sec = body.duration_sec.unwrap_or(900).clamp(1, 30 * 24 * 3600);

    state.antispam.ban_ip(&ip, &reason, duration_sec);
    let ban = state.antispam.check_ip_banned(&ip);
    Ok(Json(json!({
        "ok": true,
        "ip": ip,
        "ban": ban
    })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WaDecisionBody {
    pending_id: String,
    decision: String,
    #[serde(default)]
    via: Option<String>,
    #[serde(default)]
    reply_jid: Option<String>,
}

async fn internal_wa_decision(
    State(state): State<AppState>,
    Json(body): Json<WaDecisionBody>,
) -> Result<Json<Value>, AppError> {
    let via = body.via.as_deref().unwrap_or("text");
    let result = state
        .store
        .resolve_pending_registration(&body.pending_id, &body.decision, via)
        .await?;

    if result.ok {
        let target_jid = body
            .reply_jid
            .as_deref()
            .filter(|s| !s.is_empty())
            .or_else(|| result.account.as_ref().map(|a| a.jid.as_str()));

        if let Some(jid) = target_jid {
            match result.action.as_deref() {
                Some("approved") => {
                    let limit = result
                        .account
                        .as_ref()
                        .map(|a| a.effective_daily_limit)
                        .unwrap_or(state.config.default_daily_limit);
                    let msg = format!(
                        "Conta confirmada no HStick. Você já pode entrar no site e gerar até {limit} figurinha(s) com áudio por dia para este número."
                    );
                    let _ = state.wa_client.send_text(jid, &msg).await;
                }
                Some("rejected") => {
                    let msg = "Cadastro cancelado no HStick. Nenhuma conta foi criada e este número ficará bloqueado para novos cadastros por 30 minutos.";
                    let _ = state.wa_client.send_text(jid, msg).await;
                }
                _ => {}
            }
        }
    }

    Ok(Json(json!({
        "ok": result.ok,
        "action": result.action,
        "reason": result.reason
    })))
}

async fn internal_wa_pending() -> Json<Value> {
    Json(json!({
        "ok": true,
        "pending": []
    }))
}
