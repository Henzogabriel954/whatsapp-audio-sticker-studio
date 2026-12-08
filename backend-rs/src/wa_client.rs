use std::time::Duration;

use axum::http::StatusCode;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tracing::warn;

use crate::config::AppConfig;
use crate::error::AppError;

pub const DEFAULT_BRIDGE_TOKEN: &str = "hstick-internal-bridge";
const FAST_TIMEOUT: Duration = Duration::from_secs(10);
const MEDIA_TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WaStatus {
    pub phase: String,
    pub connected: bool,
    #[serde(default)]
    pub me: Option<Value>,
    #[serde(default)]
    pub qr_available: bool,
    #[serde(default)]
    pub qr_updated_at: Option<i64>,
    #[serde(default)]
    pub last_disconnect: Option<Value>,
}

impl WaStatus {
    pub fn disconnected_fallback() -> Self {
        Self {
            phase: "connecting".to_string(),
            connected: false,
            me: None,
            qr_available: false,
            qr_updated_at: None,
            last_disconnect: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WaQr {
    pub phase: String,
    pub connected: bool,
    #[serde(default)]
    pub me: Option<Value>,
    #[serde(default)]
    pub qr_available: bool,
    #[serde(default)]
    pub qr_svg: Option<String>,
    #[serde(default)]
    pub qr_data_url: Option<String>,
    #[serde(default)]
    pub updated_at: Option<i64>,
}

impl WaQr {
    pub fn unavailable_fallback() -> Self {
        Self {
            phase: "connecting".to_string(),
            connected: false,
            me: None,
            qr_available: false,
            qr_svg: None,
            qr_data_url: None,
            updated_at: None,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SendVerificationRequest {
    pub pending_id: String,
    pub phone: String,
    pub name: String,
    pub formatted_phone: String,
    pub ttl_minutes: u64,
    pub mode: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendVerificationResponse {
    pub recipient_jid: String,
    pub verification_mode: String,
    #[serde(default)]
    pub verification_msg_id: Option<String>,
    #[serde(default)]
    pub poll_msg_id: Option<String>,
    #[serde(default)]
    pub poll_creator_jid: Option<String>,
    #[serde(default)]
    pub poll_enc_key_b64: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SendAudioStickerRequest {
    pub phone: String,
    pub jid: String,
    pub webp_base64: String,
    pub ogg_base64: String,
    pub duration_sec: f64,
    pub is_animated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub waveform: Option<Vec<u8>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendAudioStickerResponse {
    pub message_id: String,
    pub recipient_jid: String,
    #[serde(default)]
    pub wire_check: Value,
}

#[derive(Debug, Deserialize)]
struct BridgeActionStatusResponse {
    whatsapp: WaStatus,
}

#[derive(Debug, Deserialize)]
struct BridgeErrorBody {
    #[serde(default)]
    code: Option<String>,
    #[serde(default)]
    error: Option<String>,
}

/// HTTP client talking to the local `wa-bridge` Node.js Baileys worker.
#[derive(Clone)]
pub struct WaBridgeClient {
    base_url: String,
    bridge_token: String,
    fast_client: Client,
    media_client: Client,
}

impl WaBridgeClient {
    pub fn new(config: &AppConfig) -> Self {
        let token = if config.wa_bridge_token.trim().is_empty() {
            DEFAULT_BRIDGE_TOKEN.to_string()
        } else {
            config.wa_bridge_token.trim().to_string()
        };

        let fast_client = Client::builder()
            .timeout(FAST_TIMEOUT)
            .build()
            .expect("failed to build fast reqwest client");
        let media_client = Client::builder()
            .timeout(MEDIA_TIMEOUT)
            .build()
            .expect("failed to build media reqwest client");

        Self {
            base_url: config.wa_bridge_url.trim_end_matches('/').to_string(),
            bridge_token: token,
            fast_client,
            media_client,
        }
    }

    pub fn bridge_token(&self) -> &str {
        &self.bridge_token
    }

    /// Fetches WhatsApp bridge status. Gracefully degrades to `connecting` if bridge is unreachable.
    pub async fn get_status(&self) -> WaStatus {
        let url = format!("{}/internal/status", self.base_url);
        let resp = match self
            .fast_client
            .get(&url)
            .header("x-bridge-token", &self.bridge_token)
            .send()
            .await
        {
            Ok(r) => r,
            Err(err) => {
                warn!(error = %err, "wa-bridge /internal/status unreachable; degrading gracefully");
                return WaStatus::disconnected_fallback();
            }
        };

        if !resp.status().is_success() {
            warn!(status = %resp.status(), "wa-bridge /internal/status returned non-success");
            return WaStatus::disconnected_fallback();
        }

        resp.json::<WaStatus>()
            .await
            .unwrap_or_else(|_| WaStatus::disconnected_fallback())
    }

    /// Fetches current QR code state. Gracefully degrades if bridge is temporarily starting up.
    pub async fn get_qr(&self) -> WaQr {
        let url = format!("{}/internal/qr", self.base_url);
        let resp = match self
            .fast_client
            .get(&url)
            .header("x-bridge-token", &self.bridge_token)
            .send()
            .await
        {
            Ok(r) => r,
            Err(err) => {
                warn!(error = %err, "wa-bridge /internal/qr unreachable; degrading gracefully");
                return WaQr::unavailable_fallback();
            }
        };

        if !resp.status().is_success() {
            return WaQr::unavailable_fallback();
        }

        resp.json::<WaQr>()
            .await
            .unwrap_or_else(|_| WaQr::unavailable_fallback())
    }

    pub async fn reconnect(&self) -> Result<WaStatus, AppError> {
        let url = format!("{}/internal/reconnect", self.base_url);
        let resp = self
            .fast_client
            .post(&url)
            .header("x-bridge-token", &self.bridge_token)
            .send()
            .await
            .map_err(|e| {
                AppError::service_unavailable(
                    "WA_BRIDGE_UNAVAILABLE",
                    format!("Ponte do WhatsApp indisponível: {e}"),
                    Some(3),
                )
            })?;

        let parsed: BridgeActionStatusResponse = parse_bridge_response(resp).await?;
        Ok(parsed.whatsapp)
    }

    pub async fn logout(&self) -> Result<WaStatus, AppError> {
        let url = format!("{}/internal/logout", self.base_url);
        let resp = self
            .fast_client
            .post(&url)
            .header("x-bridge-token", &self.bridge_token)
            .send()
            .await
            .map_err(|e| {
                AppError::service_unavailable(
                    "WA_BRIDGE_UNAVAILABLE",
                    format!("Ponte do WhatsApp indisponível: {e}"),
                    Some(3),
                )
            })?;

        let parsed: BridgeActionStatusResponse = parse_bridge_response(resp).await?;
        Ok(parsed.whatsapp)
    }

    pub async fn send_verification(
        &self,
        payload: &SendVerificationRequest,
    ) -> Result<SendVerificationResponse, AppError> {
        let url = format!("{}/internal/send-verification", self.base_url);
        let resp = self
            .fast_client
            .post(&url)
            .header("x-bridge-token", &self.bridge_token)
            .json(payload)
            .send()
            .await
            .map_err(|e| {
                AppError::service_unavailable(
                    "WA_BRIDGE_UNAVAILABLE",
                    format!("Não foi possível contactar a ponte do WhatsApp: {e}"),
                    Some(3),
                )
            })?;

        parse_bridge_response(resp).await
    }

    pub async fn send_text(&self, jid: &str, text: &str) -> Result<(), AppError> {
        let url = format!("{}/internal/send-text", self.base_url);
        let resp = self
            .fast_client
            .post(&url)
            .header("x-bridge-token", &self.bridge_token)
            .json(&serde_json::json!({ "jid": jid, "text": text }))
            .send()
            .await
            .map_err(|e| {
                AppError::service_unavailable(
                    "WA_BRIDGE_UNAVAILABLE",
                    format!("Não foi possível enviar mensagem de texto via ponte WhatsApp: {e}"),
                    Some(3),
                )
            })?;

        let _: Value = parse_bridge_response(resp).await?;
        Ok(())
    }

    pub async fn send_audio_sticker(
        &self,
        payload: &SendAudioStickerRequest,
    ) -> Result<SendAudioStickerResponse, AppError> {
        let url = format!("{}/internal/send-audio-sticker", self.base_url);
        let resp = self
            .media_client
            .post(&url)
            .header("x-bridge-token", &self.bridge_token)
            .json(payload)
            .send()
            .await
            .map_err(|e| {
                AppError::service_unavailable(
                    "WA_BRIDGE_UNAVAILABLE",
                    format!("Falha ao enviar figurinha pela ponte do WhatsApp: {e}"),
                    Some(3),
                )
            })?;

        parse_bridge_response(resp).await
    }
}

async fn parse_bridge_response<T: for<'de> Deserialize<'de>>(
    resp: reqwest::Response,
) -> Result<T, AppError> {
    let status = resp.status();
    if status.is_success() {
        return resp
            .json::<T>()
            .await
            .map_err(|e| AppError::internal(format!("Resposta inválida da ponte WhatsApp: {e}")));
    }

    let axum_status =
        StatusCode::from_u16(status.as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let body = resp.json::<BridgeErrorBody>().await.ok();
    let code = body
        .as_ref()
        .and_then(|b| b.code.clone())
        .unwrap_or_else(|| {
            if axum_status == StatusCode::SERVICE_UNAVAILABLE {
                "WHATSAPP_DISCONNECTED".to_string()
            } else {
                "WA_BRIDGE_ERROR".to_string()
            }
        });
    let message = body
        .and_then(|b| b.error)
        .unwrap_or_else(|| format!("Erro na ponte WhatsApp (HTTP {axum_status})."));

    Err(AppError::new(axum_status, code, message))
}
