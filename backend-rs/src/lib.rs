pub mod auth;
pub mod config;
pub mod error;
pub mod media;
pub mod phone;
pub mod routes;
pub mod security;
pub mod store;
pub mod wa_client;

use std::sync::{
    atomic::AtomicU64,
    Arc,
};

use axum::{middleware, Router};
use tower_http::compression::CompressionLayer;
use tower_http::trace::TraceLayer;

use crate::config::AppConfig;
use crate::media::ConversionQueue;
use crate::routes::{admin::admin_router, global_ip_guard, public::public_router};
use crate::security::{security_headers_middleware, AntiSpamGuard, RateLimiter};
use crate::store::Store;
use crate::wa_client::WaBridgeClient;

/// Shared application state across both public and admin Axum servers.
#[derive(Clone)]
pub struct AppState {
    pub config: Arc<AppConfig>,
    pub store: Store,
    pub wa_client: WaBridgeClient,
    pub rate_limiter: Arc<RateLimiter>,
    pub antispam: Arc<AntiSpamGuard>,
    pub conversion_queue: ConversionQueue,
    pub ffmpeg_ok: bool,
    pub admin_token_version: Arc<AtomicU64>,
}

impl AppState {
    pub fn new(config: AppConfig, store: Store, ffmpeg_ok: bool) -> Self {
        let wa_client = WaBridgeClient::new(&config);
        let conversion_queue = ConversionQueue::new(
            config.max_concurrent_conversions,
            config.max_queue_depth,
        );
        Self {
            config: Arc::new(config),
            store,
            wa_client,
            rate_limiter: Arc::new(RateLimiter::new()),
            antispam: Arc::new(AntiSpamGuard::new()),
            conversion_queue,
            ffmpeg_ok,
            admin_token_version: Arc::new(AtomicU64::new(1)),
        }
    }
}

/// Builds the full public Axum application with security headers, global IP guard,
/// compression, and tracing.
pub fn build_public_app(state: AppState) -> Router {
    public_router(state.clone())
        .layer(middleware::from_fn_with_state(state, global_ip_guard))
        .layer(middleware::from_fn(security_headers_middleware))
        .layer(CompressionLayer::new())
        .layer(TraceLayer::new_for_http())
}

/// Builds the full admin Axum application with security headers, global IP guard
/// (skipping `/api/internal/*`), compression, and tracing.
pub fn build_admin_app(state: AppState) -> Router {
    admin_router(state.clone())
        .layer(middleware::from_fn_with_state(state, global_ip_guard))
        .layer(middleware::from_fn(security_headers_middleware))
        .layer(CompressionLayer::new())
        .layer(TraceLayer::new_for_http())
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        body::Body,
        http::{header, Request, StatusCode},
    };
    use http_body_util::BodyExt;
    use serde_json::{json, Value};
    use std::collections::HashMap;
    use tempfile::TempDir;
    use tower::ServiceExt;

    async fn create_test_state(require_admin_auth: bool) -> (AppState, TempDir) {
        let tmp = TempDir::new().expect("tempdir");
        let data_dir = tmp.path().join("data");
        let tmp_dir = tmp.path().join("tmp");
        let public_dir = tmp.path().join("public");
        let admin_dir = tmp.path().join("admin-public");
        tokio::fs::create_dir_all(&public_dir).await.unwrap();
        tokio::fs::create_dir_all(&admin_dir).await.unwrap();
        tokio::fs::write(public_dir.join("index.html"), "<html>public</html>")
            .await
            .unwrap();
        tokio::fs::write(admin_dir.join("index.html"), "<html>admin</html>")
            .await
            .unwrap();

        let mut env_map = HashMap::new();
        env_map.insert("DATA_DIR".into(), data_dir.to_string_lossy().into_owned());
        env_map.insert("TMP_DIR".into(), tmp_dir.to_string_lossy().into_owned());
        env_map.insert(
            "PUBLIC_DIR".into(),
            public_dir.to_string_lossy().into_owned(),
        );
        env_map.insert(
            "ADMIN_PUBLIC_DIR".into(),
            admin_dir.to_string_lossy().into_owned(),
        );
        // Point WA bridge to an unused local port to test graceful degradation
        env_map.insert("WA_BRIDGE_URL".into(), "http://127.0.0.1:1".into());
        env_map.insert("WA_BRIDGE_TOKEN".into(), "test-bridge-token".into());
        env_map.insert("SESSION_SECRET".into(), "test-session-secret-0123456789".into());
        if require_admin_auth {
            env_map.insert("REQUIRE_ADMIN_AUTH".into(), "true".into());
            env_map.insert("ADMIN_EMAIL".into(), "admin@hstick.test".into());
            env_map.insert("ADMIN_PASSWORD".into(), "SuperSecret123!".into());
        } else {
            env_map.insert("REQUIRE_ADMIN_AUTH".into(), "false".into());
        }

        let config = AppConfig::from_map(&env_map).expect("config");
        let store = Store::new(&config);
        store.init().await.expect("store init");

        let state = AppState::new(config, store, true);
        (state, tmp)
    }

    async fn body_json(resp: axum::response::Response) -> Value {
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        serde_json::from_slice(&bytes).expect("valid json response")
    }

    #[tokio::test]
    async fn public_health_and_config_work_with_security_headers() {
        let (state, _tmp) = create_test_state(false).await;
        let app = build_public_app(state);

        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/health")
                    .header("x-forwarded-for", "198.51.100.10")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers().get(header::X_CONTENT_TYPE_OPTIONS).unwrap(),
            "nosniff"
        );
        assert_eq!(resp.headers().get(header::X_FRAME_OPTIONS).unwrap(), "DENY");
        assert!(resp.headers().contains_key("x-ratelimit-limit"));

        let health = body_json(resp).await;
        assert_eq!(health["ok"], true);
        assert_eq!(health["ffmpeg"], true);
        assert_eq!(health["whatsappConnected"], false);
        assert_eq!(health["whatsappPhase"], "connecting");

        let cfg_resp = app
            .oneshot(
                Request::builder()
                    .uri("/api/config")
                    .header("x-forwarded-for", "198.51.100.10")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(cfg_resp.status(), StatusCode::OK);
        let cfg = body_json(cfg_resp).await;
        assert_eq!(cfg["ok"], true);
        assert_eq!(cfg["pollYesOption"], "Sim");
        assert_eq!(cfg["pollNoOption"], "Não");
        assert_eq!(cfg["defaultDailyLimit"], 2);
        assert_eq!(cfg["verificationMode"], "text");
    }

    #[tokio::test]
    async fn admin_overview_requires_auth_then_succeeds_after_login() {
        let (state, _tmp) = create_test_state(true).await;
        let app = build_admin_app(state);

        // 1. Unauthenticated overview -> 401
        let unauth_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/admin/overview")
                    .header("x-forwarded-for", "198.51.100.20")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(unauth_resp.status(), StatusCode::UNAUTHORIZED);
        let unauth_json = body_json(unauth_resp).await;
        assert_eq!(unauth_json["code"], "ADMIN_AUTH_REQUIRED");

        // 2. Login with valid credentials
        let login_body = json!({
            "email": "admin@hstick.test",
            "password": "SuperSecret123!"
        })
        .to_string();
        let login_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/admin/auth/login")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("x-forwarded-for", "198.51.100.20")
                    .body(Body::from(login_body))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(login_resp.status(), StatusCode::OK);

        let set_cookie = login_resp
            .headers()
            .get(header::SET_COOKIE)
            .expect("Set-Cookie header")
            .to_str()
            .unwrap()
            .to_string();
        let cookie_pair = set_cookie.split(';').next().unwrap().to_string();
        assert!(cookie_pair.starts_with("studio_admin_session="));

        // 3. Authenticated overview -> 200 with security & queue stats
        let authed_resp = app
            .oneshot(
                Request::builder()
                    .uri("/api/admin/overview")
                    .header(header::COOKIE, cookie_pair)
                    .header("x-forwarded-for", "198.51.100.20")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(authed_resp.status(), StatusCode::OK);
        let overview = body_json(authed_resp).await;
        assert_eq!(overview["ok"], true);
        assert!(overview["whatsapp"].is_object());
        assert!(overview["summary"].is_object());
        assert!(overview["security"].is_object());
        assert!(overview["queue"].is_object());
    }

    #[tokio::test]
    async fn honeypot_blocks_request_and_records_strikes() {
        let (state, _tmp) = create_test_state(false).await;
        let antispam = Arc::clone(&state.antispam);
        let app = build_public_app(state);

        let body = json!({
            "phone": "43999998888",
            "password": "password123",
            "website": "https://spam-bot.example"
        })
        .to_string();

        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/accounts/login")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("x-forwarded-for", "198.51.100.30")
                    .body(Body::from(body))
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        let json_body = body_json(resp).await;
        assert_eq!(json_body["code"], "INVALID_REQUEST");
        assert_eq!(antispam.snapshot().total_strikes, 2);
    }

    #[tokio::test]
    async fn rate_limit_returns_429_with_retry_after() {
        let (state, _tmp) = create_test_state(false).await;
        let app = build_public_app(state);

        // REGISTER_IP allows 5 requests per 900s; 6th request must be 429 + Retry-After
        let payload = json!({
            "name": "A",
            "phone": "43999998888",
            "password": "password123"
        })
        .to_string();

        for _ in 0..5 {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/accounts/register-start")
                        .header(header::CONTENT_TYPE, "application/json")
                        .header("x-forwarded-for", "198.51.100.40")
                        .body(Body::from(payload.clone()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        }

        let limited = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/accounts/register-start")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("x-forwarded-for", "198.51.100.40")
                    .body(Body::from(payload))
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(limited.status(), StatusCode::TOO_MANY_REQUESTS);
        assert!(limited.headers().contains_key(header::RETRY_AFTER));
        assert_eq!(
            limited.headers().get("x-ratelimit-remaining").unwrap(),
            "0"
        );
        let limited_json = body_json(limited).await;
        assert_eq!(limited_json["code"], "RATE_LIMITED");
    }

    #[tokio::test]
    async fn internal_wa_decision_enforces_bridge_token() {
        let (state, _tmp) = create_test_state(true).await;
        let app = build_admin_app(state);

        let body = json!({
            "pendingId": "reg_nonexistent",
            "decision": "approve",
            "via": "text"
        })
        .to_string();

        let bad_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/internal/wa-decision")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("x-bridge-token", "wrong-token")
                    .body(Body::from(body.clone()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_resp.status(), StatusCode::UNAUTHORIZED);

        let ok_resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/internal/wa-decision")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("x-bridge-token", "test-bridge-token")
                    .body(Body::from(body))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ok_resp.status(), StatusCode::OK);
        let ok_json = body_json(ok_resp).await;
        assert_eq!(ok_json["ok"], false);
        assert_eq!(ok_json["reason"], "not_found");
    }
}
