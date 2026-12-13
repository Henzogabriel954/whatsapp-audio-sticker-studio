use std::path::PathBuf;

use axum::{
    extract::{DefaultBodyLimit, Multipart, Path, Query, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use tokio::fs;
use tokio::io::AsyncWriteExt;
use tower_http::services::{ServeDir, ServeFile};
use uuid::Uuid;

use crate::auth::{
    build_clear_cookie_header, build_set_cookie_header, create_signed_token, hash_password,
    parse_cookies, validate_password_strength, verify_signed_token, USER_COOKIE_NAME,
    USER_SESSION_MAX_AGE_SEC,
};
use crate::error::AppError;
use crate::media::{
    validate_audio_magic, validate_visual_magic, AudioSource, ConvertRequest, StickerFit,
};
use crate::phone::normalize_whatsapp_phone;
use crate::routes::{
    api_not_found, is_https_request, ClientIp, POLL_NO_OPTION, POLL_YES_OPTION,
};
use crate::security::{apply_headers, LOGIN_IP, REGISTER_IP, SEND_ACCOUNT, SEND_IP};
use crate::store::{PublicAccount, StartPendingInput};
use crate::wa_client::{SendAudioStickerRequest, SendVerificationRequest};
use crate::AppState;

/// Builds the public-facing Axum router (API + static site).
pub fn public_router(state: AppState) -> Router {
    let max_multipart_bytes =
        (state.config.max_upload_bytes.saturating_mul(2) + 2 * 1024 * 1024) as usize;

    let upload_route = Router::new()
        .route("/send-audio-sticker", post(send_audio_sticker))
        .layer(DefaultBodyLimit::max(max_multipart_bytes));

    let api_router = Router::new()
        .route("/health", get(health))
        .route("/config", get(public_config))
        .route("/auth/me", get(auth_me))
        .route("/accounts/register-start", post(register_start))
        .route(
            "/accounts/register-status/{pending_id}",
            get(register_status),
        )
        .route("/accounts/register-claim", post(register_claim))
        .route("/accounts/login", post(login))
        .route("/accounts/logout", post(logout))
        .merge(upload_route)
        .fallback(api_not_found);

    let index_path = state.config.public_dir.join("index.html");
    let static_service = ServeDir::new(&state.config.public_dir)
        .not_found_service(ServeFile::new(index_path));

    Router::new()
        .nest("/api", api_router)
        .fallback_service(static_service)
        .with_state(state)
}

async fn get_authenticated_account(
    headers: &HeaderMap,
    state: &AppState,
) -> Option<PublicAccount> {
    let cookie_header = headers.get(header::COOKIE)?.to_str().ok()?;
    let cookies = parse_cookies(cookie_header);
    let token = cookies.get(USER_COOKIE_NAME)?;
    let secret = state.store.get_session_secret();
    let payload = verify_signed_token(token, "user", &secret)?;
    state.store.validate_token_account(&payload).await
}

async fn health(State(state): State<AppState>) -> Json<serde_json::Value> {
    let wa = state.wa_client.get_status().await;
    Json(json!({
        "ok": true,
        "ffmpeg": state.ffmpeg_ok,
        "whatsappConnected": wa.connected,
        "whatsappPhase": wa.phase
    }))
}

async fn public_config(State(state): State<AppState>) -> Json<serde_json::Value> {
    let cfg = &state.config;
    Json(json!({
        "ok": true,
        "minDurationSec": cfg.min_duration_sec,
        "maxDurationSec": cfg.max_duration_sec,
        "defaultDurationSec": cfg.default_duration_sec,
        "maxUploadMb": cfg.max_upload_mb,
        "defaultDailyLimit": cfg.default_daily_limit,
        "timezone": cfg.timezone,
        "verificationMode": cfg.verification_message_mode,
        "pollYesOption": POLL_YES_OPTION,
        "pollNoOption": POLL_NO_OPTION
    }))
}

async fn auth_me(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Json<serde_json::Value> {
    let wa = state.wa_client.get_status().await;
    let account = get_authenticated_account(&headers, &state).await;
    Json(json!({
        "ok": true,
        "authenticated": account.is_some(),
        "account": account,
        "whatsapp": {
            "connected": wa.connected,
            "phase": wa.phase
        }
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RegisterStartBody {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    phone: Option<String>,
    #[serde(default)]
    password: Option<String>,
    #[serde(default)]
    website: Option<String>,
    #[serde(default)]
    form_loaded_at: Option<i64>,
}

async fn register_start(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    Json(body): Json<RegisterStartBody>,
) -> Result<Response, AppError> {
    state.antispam.ensure_ip_allowed(&ip)?;

    let rl = state.rate_limiter.check("register_ip", &ip, REGISTER_IP);
    if !rl.allowed {
        state.antispam.record_blocked_request();
        let mut resp = rl.to_error(REGISTER_IP).into_response();
        apply_headers(resp.headers_mut(), &rl);
        return Ok(resp);
    }

    state.antispam.check_honeypot(&ip, body.website.as_deref())?;
    state.antispam.check_form_timing(&ip, body.form_loaded_at)?;

    let name = body.name.unwrap_or_default().trim().to_string();
    let name_len = name.chars().count();
    if !(2..=60).contains(&name_len) {
        return Err(AppError::bad_request(
            "INVALID_NAME",
            "Informe um nome entre 2 e 60 caracteres.",
        ));
    }

    let phone_info = normalize_whatsapp_phone(body.phone.as_deref().unwrap_or(""))?;
    let password = body.password.unwrap_or_default();
    validate_password_strength(&password)?;

    if !state.wa_client.get_status().await.connected {
        return Err(AppError::service_unavailable(
            "WHATSAPP_DISCONNECTED",
            "O bot do WhatsApp está desconectado no momento. Avise o administrador para gerar um novo QR Code.",
            Some(5),
        ));
    }

    state
        .store
        .check_registration_eligibility(&phone_info.normalized)
        .await?;

    let pw_clone = password.clone();
    let password_hash = tokio::task::spawn_blocking(move || hash_password(&pw_clone))
        .await
        .map_err(|_| AppError::internal("Falha ao processar senha."))??;

    let ttl_minutes = ((state.config.registration_ttl_ms as f64 / 60_000.0).round() as u64).max(1);
    let pending_id = state.store.generate_pending_id();

    let prompt_meta = state
        .wa_client
        .send_verification(&SendVerificationRequest {
            pending_id: pending_id.clone(),
            phone: phone_info.normalized.clone(),
            name: name.clone(),
            formatted_phone: phone_info.formatted.clone(),
            ttl_minutes,
            mode: state.config.verification_message_mode.clone(),
        })
        .await?;

    let created = state
        .store
        .start_pending_registration(StartPendingInput {
            pending_id: Some(pending_id),
            name,
            phone: phone_info.normalized,
            formatted_phone: phone_info.formatted,
            jid: prompt_meta.recipient_jid,
            password_hash,
            verification_mode: prompt_meta.verification_mode,
            verification_msg_id: prompt_meta.verification_msg_id,
            poll_msg_id: prompt_meta.poll_msg_id,
            poll_creator_jid: prompt_meta.poll_creator_jid,
            poll_enc_key_b64: prompt_meta.poll_enc_key_b64,
        })
        .await?;

    let mut resp = (
        StatusCode::CREATED,
        Json(json!({
            "ok": true,
            "pending": created.pending,
            "claimToken": created.claim_token,
            "pollYesOption": POLL_YES_OPTION,
            "pollNoOption": POLL_NO_OPTION
        })),
    )
        .into_response();
    apply_headers(resp.headers_mut(), &rl);
    Ok(resp)
}

#[derive(Debug, Deserialize)]
struct RegisterStatusQuery {
    #[serde(default)]
    token: Option<String>,
}

async fn register_status(
    State(state): State<AppState>,
    Path(pending_id): Path<String>,
    Query(query): Query<RegisterStatusQuery>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>, AppError> {
    let claim_token = query
        .token
        .filter(|s| !s.is_empty())
        .or_else(|| {
            headers
                .get("x-claim-token")
                .and_then(|v| v.to_str().ok())
                .map(String::from)
        })
        .unwrap_or_default();

    let pending = state
        .store
        .get_pending_registration_status(&pending_id, &claim_token)
        .await?;

    Ok(Json(json!({
        "ok": true,
        "pending": pending
    })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RegisterClaimBody {
    #[serde(default)]
    pending_id: Option<String>,
    #[serde(default)]
    claim_token: Option<String>,
}

async fn register_claim(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<RegisterClaimBody>,
) -> Result<Response, AppError> {
    let pending_id = body.pending_id.unwrap_or_default().trim().to_string();
    let claim_token = body.claim_token.unwrap_or_default().trim().to_string();

    let claimed = state
        .store
        .claim_verified_registration(&pending_id, &claim_token)
        .await?;

    let token = create_signed_token(
        "user",
        &claimed.account.id,
        claimed.token_version,
        USER_SESSION_MAX_AGE_SEC,
        &state.store.get_session_secret(),
    )?;
    let cookie = build_set_cookie_header(
        USER_COOKIE_NAME,
        &token,
        USER_SESSION_MAX_AGE_SEC,
        is_https_request(&headers),
    );

    let mut resp = Json(json!({
        "ok": true,
        "account": claimed.account
    }))
    .into_response();
    if let Ok(val) = HeaderValue::from_str(&cookie) {
        resp.headers_mut().append(header::SET_COOKIE, val);
    }
    Ok(resp)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LoginBody {
    #[serde(default)]
    phone: Option<String>,
    #[serde(default)]
    password: Option<String>,
    #[serde(default)]
    website: Option<String>,
    #[serde(default)]
    form_loaded_at: Option<i64>,
}

async fn login(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    Json(body): Json<LoginBody>,
) -> Result<Response, AppError> {
    state.antispam.ensure_ip_allowed(&ip)?;

    let rl = state.rate_limiter.check("login_ip", &ip, LOGIN_IP);
    if !rl.allowed {
        state.antispam.record_blocked_request();
        let mut resp = rl.to_error(LOGIN_IP).into_response();
        apply_headers(resp.headers_mut(), &rl);
        return Ok(resp);
    }

    state.antispam.check_honeypot(&ip, body.website.as_deref())?;
    state.antispam.check_form_timing(&ip, body.form_loaded_at)?;

    let phone_info = normalize_whatsapp_phone(body.phone.as_deref().unwrap_or(""))?;
    let password = body.password.unwrap_or_default();
    if password.is_empty() {
        return Err(AppError::bad_request(
            "MISSING_PASSWORD",
            "Informe sua senha.",
        ));
    }

    let auth_result = match state
        .store
        .authenticate_account(&phone_info.normalized, &password)
        .await
    {
        Ok(res) => res,
        Err(err) => {
            if err.code == "INVALID_CREDENTIALS" {
                state.antispam.record_strike(&ip, "bad_login");
            }
            return Err(err);
        }
    };

    let token = create_signed_token(
        "user",
        &auth_result.account.id,
        auth_result.token_version,
        USER_SESSION_MAX_AGE_SEC,
        &state.store.get_session_secret(),
    )?;
    let cookie = build_set_cookie_header(
        USER_COOKIE_NAME,
        &token,
        USER_SESSION_MAX_AGE_SEC,
        is_https_request(&headers),
    );

    let mut resp = Json(json!({
        "ok": true,
        "account": auth_result.account
    }))
    .into_response();
    if let Ok(val) = HeaderValue::from_str(&cookie) {
        resp.headers_mut().append(header::SET_COOKIE, val);
    }
    apply_headers(resp.headers_mut(), &rl);
    Ok(resp)
}

async fn logout(headers: HeaderMap) -> Response {
    let cookie = build_clear_cookie_header(USER_COOKIE_NAME, is_https_request(&headers));
    let mut resp = Json(json!({ "ok": true })).into_response();
    if let Ok(val) = HeaderValue::from_str(&cookie) {
        resp.headers_mut().append(header::SET_COOKIE, val);
    }
    resp
}

struct UploadedFile {
    path: PathBuf,
    head: Vec<u8>,
    sha256_hex: String,
}

async fn stream_multipart_file(
    mut field: axum::extract::multipart::Field<'_>,
    dest_path: PathBuf,
    max_bytes: u64,
) -> Result<UploadedFile, AppError> {
    let mut file = fs::File::create(&dest_path)
        .await
        .map_err(|e| AppError::internal(format!("Falha ao criar arquivo temporário: {e}")))?;

    let mut hasher = Sha256::new();
    let mut head = Vec::with_capacity(32);
    let mut total: u64 = 0;

    while let Some(chunk) = field.chunk().await.map_err(|e| {
        AppError::bad_request(
            "UPLOAD_ERROR",
            format!("Falha ao ler arquivo enviado: {e}"),
        )
    })? {
        total = total.saturating_add(chunk.len() as u64);
        if total > max_bytes {
            return Err(AppError::new(
                StatusCode::PAYLOAD_TOO_LARGE,
                "FILE_TOO_LARGE",
                format!(
                    "Arquivo excede o limite máximo permitido ({} MB).",
                    max_bytes / (1024 * 1024)
                ),
            ));
        }
        if head.len() < 32 {
            let need = (32 - head.len()).min(chunk.len());
            head.extend_from_slice(&chunk[..need]);
        }
        hasher.update(&chunk);
        file.write_all(&chunk)
            .await
            .map_err(|e| AppError::internal(format!("Falha ao gravar arquivo temporário: {e}")))?;
    }

    file.flush()
        .await
        .map_err(|e| AppError::internal(format!("Falha ao finalizar arquivo temporário: {e}")))?;

    Ok(UploadedFile {
        path: dest_path,
        head,
        sha256_hex: hex::encode(hasher.finalize()),
    })
}

async fn send_audio_sticker(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    mut multipart: Multipart,
) -> Result<Response, AppError> {
    let account = get_authenticated_account(&headers, &state)
        .await
        .ok_or_else(|| {
            AppError::unauthorized(
                "ACCOUNT_AUTH_REQUIRED",
                "Entre ou crie uma conta verificada no WhatsApp antes de gerar figurinhas.",
            )
        })?;

    state.antispam.ensure_ip_allowed(&ip)?;

    let rl_account = state
        .rate_limiter
        .check("send_account", &account.id, SEND_ACCOUNT);
    if !rl_account.allowed {
        state.antispam.record_blocked_request();
        let mut resp = rl_account.to_error(SEND_ACCOUNT).into_response();
        apply_headers(resp.headers_mut(), &rl_account);
        return Ok(resp);
    }

    let rl_ip = state.rate_limiter.check("send_ip", &ip, SEND_IP);
    if !rl_ip.allowed {
        state.antispam.record_blocked_request();
        let mut resp = rl_ip.to_error(SEND_IP).into_response();
        apply_headers(resp.headers_mut(), &rl_ip);
        return Ok(resp);
    }

    let job_dir = state.config.tmp_dir.join(format!("job_{}", Uuid::new_v4()));
    fs::create_dir_all(&job_dir)
        .await
        .map_err(|e| AppError::internal(format!("Falha ao criar diretório temporário: {e}")))?;

    let result = send_audio_sticker_inner(&state, &account, &job_dir, &mut multipart).await;
    let _ = fs::remove_dir_all(&job_dir).await;

    let mut resp = result?.into_response();
    apply_headers(resp.headers_mut(), &rl_account);
    Ok(resp)
}

async fn send_audio_sticker_inner(
    state: &AppState,
    account: &PublicAccount,
    job_dir: &PathBuf,
    multipart: &mut Multipart,
) -> Result<Json<serde_json::Value>, AppError> {
    let mut visual_file: Option<UploadedFile> = None;
    let mut audio_file: Option<UploadedFile> = None;

    let mut audio_source_raw = "video".to_string();
    let mut fit_raw = "contain".to_string();
    let mut crop_x: f64 = 50.0;
    let mut crop_y: f64 = 50.0;
    let mut zoom: f64 = 1.0;
    let mut start_time: f64 = 0.0;
    let mut audio_start_time: f64 = 0.0;
    let mut duration: f64 = state.config.default_duration_sec;
    let mut pack_name = String::new();
    let mut pack_author = String::new();

    while let Some(field) = multipart.next_field().await.map_err(|e| {
        AppError::bad_request(
            "MULTIPART_ERROR",
            format!("Falha ao processar formulário multipart: {e}"),
        )
    })? {
        let field_name = field.name().unwrap_or("").to_string();
        match field_name.as_str() {
            "visual" => {
                let path = job_dir.join("visual.bin");
                visual_file =
                    Some(stream_multipart_file(field, path, state.config.max_upload_bytes).await?);
            }
            "audio" => {
                let path = job_dir.join("audio.bin");
                audio_file =
                    Some(stream_multipart_file(field, path, state.config.max_upload_bytes).await?);
            }
            "audioSource" => {
                if let Ok(val) = field.text().await {
                    let trimmed = val.trim();
                    if !trimmed.is_empty() {
                        audio_source_raw = trimmed.to_string();
                    }
                }
            }
            "fit" => {
                if let Ok(val) = field.text().await {
                    let trimmed = val.trim();
                    if !trimmed.is_empty() {
                        fit_raw = trimmed.to_string();
                    }
                }
            }
            "cropX" => {
                if let Ok(val) = field.text().await {
                    if let Ok(parsed) = val.trim().parse::<f64>() {
                        crop_x = parsed;
                    }
                }
            }
            "cropY" => {
                if let Ok(val) = field.text().await {
                    if let Ok(parsed) = val.trim().parse::<f64>() {
                        crop_y = parsed;
                    }
                }
            }
            "zoom" => {
                if let Ok(val) = field.text().await {
                    if let Ok(parsed) = val.trim().parse::<f64>() {
                        zoom = parsed;
                    }
                }
            }
            "startTime" => {
                if let Ok(val) = field.text().await {
                    if let Ok(parsed) = val.trim().parse::<f64>() {
                        start_time = parsed;
                    }
                }
            }
            "audioStartTime" => {
                if let Ok(val) = field.text().await {
                    if let Ok(parsed) = val.trim().parse::<f64>() {
                        audio_start_time = parsed;
                    }
                }
            }
            "duration" => {
                if let Ok(val) = field.text().await {
                    if let Ok(parsed) = val.trim().parse::<f64>() {
                        duration = parsed;
                    }
                }
            }
            "packName" => {
                if let Ok(val) = field.text().await {
                    pack_name = val.trim().chars().take(64).collect();
                }
            }
            "packAuthor" => {
                if let Ok(val) = field.text().await {
                    pack_author = val.trim().chars().take(64).collect();
                }
            }
            _ => {}
        }
    }

    let visual = visual_file.ok_or_else(|| {
        AppError::bad_request(
            "MISSING_VISUAL",
            "Envie um vídeo, GIF ou imagem para gerar a figurinha.",
        )
    })?;

    let visual_kind = validate_visual_magic(&visual.head)?;
    let visual_ext_path = job_dir.join(format!("visual.{}", visual_kind.extension()));
    fs::rename(&visual.path, &visual_ext_path)
        .await
        .map_err(|e| AppError::internal(format!("Falha ao preparar arquivo visual: {e}")))?;

    let (audio_ext_path, audio_hash) = if let Some(audio) = audio_file {
        let audio_kind = validate_audio_magic(&audio.head)?;
        let ext_path = job_dir.join(format!("audio.{}", audio_kind.extension()));
        fs::rename(&audio.path, &ext_path)
            .await
            .map_err(|e| AppError::internal(format!("Falha ao preparar arquivo de áudio: {e}")))?;
        (Some(ext_path), audio.sha256_hex)
    } else {
        (None, String::new())
    };

    if !state.wa_client.get_status().await.connected {
        return Err(AppError::service_unavailable(
            "WHATSAPP_DISCONNECTED",
            "WhatsApp está desconectado no momento. Avise o administrador.",
            Some(5),
        ));
    }

    let audio_source = AudioSource::parse(&audio_source_raw)?;
    let fit = StickerFit::parse(&fit_raw)?;

    state.antispam.check_media_duplicate(
        &account.id,
        &account.phone,
        &visual.sha256_hex,
        &audio_hash,
    )?;

    let reserved = state.store.reserve_daily_quota(&account.id).await?;
    let reservation_id = reserved.reservation_id;

    let convert_req = ConvertRequest {
        visual_path: visual_ext_path,
        audio_path: audio_ext_path,
        audio_source,
        start_sec: start_time,
        duration_sec: duration,
        audio_start_sec: audio_start_time,
        fit,
        crop_x,
        crop_y,
        zoom,
        pack_name,
        pack_author,
        job_dir: job_dir.clone(),
        min_duration_sec: state.config.min_duration_sec,
        max_duration_sec: state.config.max_duration_sec,
    };

    let converted = match state
        .conversion_queue
        .convert_to_audio_sticker(convert_req)
        .await
    {
        Ok(c) => c,
        Err(err) => {
            let _ = state
                .store
                .release_daily_quota(&account.id, &reservation_id)
                .await;
            return Err(err);
        }
    };

    let send_req = SendAudioStickerRequest {
        phone: account.phone.clone(),
        jid: account.jid.clone(),
        webp_base64: BASE64_STANDARD.encode(&converted.webp_bytes),
        ogg_base64: BASE64_STANDARD.encode(&converted.ogg_bytes),
        duration_sec: converted.metrics.duration_sec,
        is_animated: converted.metrics.animated,
        waveform: if converted.waveform.is_empty() {
            None
        } else {
            Some(converted.waveform)
        },
    };

    let sent = match state.wa_client.send_audio_sticker(&send_req).await {
        Ok(s) => s,
        Err(err) => {
            let _ = state
                .store
                .release_daily_quota(&account.id, &reservation_id)
                .await;
            return Err(err);
        }
    };

    let detail = format!(
        "Enviado para {} ({}s)",
        account.formatted_phone, converted.metrics.duration_sec
    );
    let updated_account = state
        .store
        .commit_daily_quota(&account.id, &reservation_id, Some(&detail))
        .await?;

    Ok(Json(json!({
        "ok": true,
        "messageId": sent.message_id,
        "recipientJid": sent.recipient_jid,
        "recipientPhone": account.formatted_phone,
        "normalizedPhone": account.phone,
        "account": updated_account,
        "metrics": converted.metrics,
        "wireCheck": sent.wire_check,
        "mobileNote": "Enviado! O WhatsApp Web costuma não reproduzir áudio de figurinhas — abra a figurinha no app mobile (Android/iOS) para validar o som."
    })))
}
