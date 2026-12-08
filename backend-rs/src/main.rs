use std::net::SocketAddr;
use std::path::Path;

use tokio::fs;
use tokio::net::TcpListener;
use tokio::signal;
use tracing::{error, info, warn};
use tracing_subscriber::{fmt, EnvFilter};

use hstick_backend::config::AppConfig;
use hstick_backend::media::check_ffmpeg_available;
use hstick_backend::store::Store;
use hstick_backend::{build_admin_app, build_public_app, AppState};

async fn clean_stale_tmp_dirs(tmp_dir: &Path) {
    if let Err(err) = fs::create_dir_all(tmp_dir).await {
        warn!(error = %err, dir = %tmp_dir.display(), "Falha ao criar diretório temporário");
        return;
    }
    let Ok(mut entries) = fs::read_dir(tmp_dir).await else {
        return;
    };
    while let Ok(Some(entry)) = entries.next_entry().await {
        let name = entry.file_name();
        if name.to_string_lossy().starts_with("job_") {
            let _ = fs::remove_dir_all(entry.path()).await;
        }
    }
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        match signal::unix::signal(signal::unix::SignalKind::terminate()) {
            Ok(mut sig) => {
                sig.recv().await;
            }
            Err(_) => std::future::pending::<()>().await,
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {
            info!("Recebido SIGINT. Iniciando encerramento gracioso...");
        }
        _ = terminate => {
            info!("Recebido SIGTERM. Iniciando encerramento gracioso...");
        }
    }
}

#[tokio::main]
async fn main() {
    let filter = EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| EnvFilter::new("info,tower_http=info"));
    fmt().with_env_filter(filter).init();

    let config = match AppConfig::from_env() {
        Ok(cfg) => cfg,
        Err(err) => {
            error!(error = %err, "Erro de configuração ao iniciar HStick Rust backend");
            std::process::exit(1);
        }
    };

    clean_stale_tmp_dirs(&config.tmp_dir).await;

    let store = Store::new(&config);
    if let Err(err) = store.init().await {
        error!(error = %err, "Falha ao inicializar Store");
        std::process::exit(1);
    }
    info!(
        data_dir = %config.data_dir.display(),
        daily_limit = config.default_daily_limit,
        timezone = %config.timezone,
        "Store inicializado"
    );

    let ffmpeg_ok = check_ffmpeg_available().await;
    if ffmpeg_ok {
        info!("FFmpeg (libwebp + libopus) e FFprobe verificados");
    } else {
        warn!("FFmpeg/FFprobe com libwebp + libopus não detectado no PATH");
    }

    let public_addr = format!("{}:{}", config.host, config.port);
    let admin_addr = format!("{}:{}", config.host, config.admin_port);
    let admin_auth_enabled = config.require_admin_auth;

    let state = AppState::new(config, store, ffmpeg_ok);
    let public_app = build_public_app(state.clone());
    let admin_app = build_admin_app(state);

    let public_listener = match TcpListener::bind(&public_addr).await {
        Ok(l) => l,
        Err(err) => {
            error!(addr = %public_addr, error = %err, "Falha ao abrir porta pública");
            std::process::exit(1);
        }
    };
    let admin_listener = match TcpListener::bind(&admin_addr).await {
        Ok(l) => l,
        Err(err) => {
            error!(addr = %admin_addr, error = %err, "Falha ao abrir porta admin");
            std::process::exit(1);
        }
    };

    info!(addr = %public_addr, "Site público ouvindo");
    info!(addr = %admin_addr, auth = admin_auth_enabled, "Painel administrativo ouvindo");

    let (tx, mut rx_public) = tokio::sync::watch::channel(false);
    let mut rx_admin = tx.subscribe();

    let public_server = axum::serve(
        public_listener,
        public_app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(async move {
        let _ = rx_public.changed().await;
    });

    let admin_server = axum::serve(
        admin_listener,
        admin_app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(async move {
        let _ = rx_admin.changed().await;
    });

    let shutdown_task = tokio::spawn(async move {
        shutdown_signal().await;
        let _ = tx.send(true);
    });

    let (pub_res, adm_res) = tokio::join!(public_server, admin_server);
    let _ = shutdown_task.await;

    if let Err(err) = pub_res {
        error!(error = %err, "Servidor público encerrado com erro");
    }
    if let Err(err) = adm_res {
        error!(error = %err, "Servidor admin encerrado com erro");
    }
    info!("Servidores HStick encerrados.");
}
