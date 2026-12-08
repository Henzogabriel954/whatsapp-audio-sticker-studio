pub mod admin;
pub mod public;

use std::convert::Infallible;
use std::net::SocketAddr;

use axum::{
    extract::{ConnectInfo, FromRequestParts, Request, State},
    http::{request::Parts, HeaderMap, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::json;

use crate::config::AppConfig;
use crate::security::{apply_headers, extract_client_ip, GLOBAL_IP};
use crate::AppState;

pub const POLL_YES_OPTION: &str = "Sim";
pub const POLL_NO_OPTION: &str = "Não";

/// Axum extractor that resolves the client IP from trusted proxy headers or peer `ConnectInfo`.
#[derive(Debug, Clone)]
pub struct ClientIp(pub String);

impl FromRequestParts<AppState> for ClientIp {
    type Rejection = Infallible;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let peer = parts
            .extensions
            .get::<ConnectInfo<SocketAddr>>()
            .map(|ci| ci.0);
        Ok(ClientIp(extract_request_ip(
            &parts.headers,
            peer,
            &state.config,
        )))
    }
}

/// Extracts the client IP from request headers and optional peer `SocketAddr`.
pub fn extract_request_ip(
    headers: &HeaderMap,
    peer: Option<SocketAddr>,
    config: &AppConfig,
) -> String {
    let hops = config.trust_proxy.min(u8::MAX as u32) as u8;
    extract_client_ip(headers, peer.map(|a| a.ip()), hops)
}

/// Checks whether the incoming request arrived over HTTPS (via rightmost `X-Forwarded-Proto`).
pub fn is_https_request(headers: &HeaderMap) -> bool {
    headers
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.rsplit(',').next())
        .map(|proto| proto.trim().eq_ignore_ascii_case("https"))
        .unwrap_or(false)
}

/// Standard JSON 404 handler for unmatched `/api/*` routes.
pub async fn api_not_found() -> impl IntoResponse {
    (
        StatusCode::NOT_FOUND,
        Json(json!({
            "ok": false,
            "code": "NOT_FOUND",
            "error": "Endpoint não encontrado."
        })),
    )
}

/// Global middleware enforcing IP bans and `GLOBAL_IP` sliding-window rate limits.
/// Skips internal bridge routes (`/api/internal/*`) which authenticate via `x-bridge-token`.
pub async fn global_ip_guard(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> Response {
    if req.uri().path().starts_with("/api/internal/") {
        return next.run(req).await;
    }

    let peer = req
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .map(|ci| ci.0);
    let ip = extract_request_ip(req.headers(), peer, &state.config);

    if let Err(err) = state.antispam.ensure_ip_allowed(&ip) {
        return err.into_response();
    }

    let decision = state.rate_limiter.check("global", &ip, GLOBAL_IP);
    if !decision.allowed {
        state.antispam.record_blocked_request();
        let mut resp = decision.to_error(GLOBAL_IP).into_response();
        apply_headers(resp.headers_mut(), &decision);
        return resp;
    }

    let mut resp = next.run(req).await;
    if !resp.headers().contains_key("x-ratelimit-limit") {
        apply_headers(resp.headers_mut(), &decision);
    }
    resp
}
