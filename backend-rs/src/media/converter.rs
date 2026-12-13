use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use tokio::fs;
use tokio::process::Command;
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

use crate::error::AppError;
use crate::media::waveform::compute_waveform;
use crate::media::webp::{inject_sticker_exif, parse_webp, ExifMetadata};

const STICKER_SIZE: u32 = 512;
const FFMPEG_TIMEOUT: Duration = Duration::from_secs(60);
const CAPABILITY_TIMEOUT: Duration = Duration::from_secs(10);

pub const DEFAULT_MAX_CONCURRENT: usize = 2;
pub const DEFAULT_MAX_QUEUE_DEPTH: usize = 20;
pub const MAX_STATIC_WEBP_BYTES: usize = 100 * 1024;
pub const MAX_ANIMATED_WEBP_BYTES: usize = 500 * 1024;
pub const DEFAULT_MIN_DURATION_SEC: f64 = 0.5;
pub const DEFAULT_MAX_DURATION_SEC: f64 = 10.0;
pub const MIN_ZOOM: f64 = 0.5;
pub const MAX_ZOOM: f64 = 3.0;
pub const DEFAULT_ZOOM: f64 = 1.0;

const STATIC_WEBP_QUALITIES: &[u8] = &[75, 55, 35, 20];
const ANIMATED_WEBP_LADDER: &[(u32, u8)] = &[
    (15, 65),
    (12, 48),
    (12, 32),
    (10, 20),
    (8, 10),
];

const IMAGE_CODECS: &[&str] = &["mjpeg", "png", "bmp", "tiff", "ppm"];

/// Source of audio for the converted sticker.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AudioSource {
    Video,
    Upload,
}

impl AudioSource {
    pub fn parse(value: &str) -> Result<Self, AppError> {
        match value.trim().to_ascii_lowercase().as_str() {
            "video" => Ok(Self::Video),
            "upload" => Ok(Self::Upload),
            _ => Err(AppError::bad_request(
                "INVALID_AUDIO_SOURCE",
                "Origem de áudio inválida. Escolha \"video\" ou \"upload\".",
            )),
        }
    }
}

/// Visual framing mode for the 512x512 sticker canvas.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StickerFit {
    Cover,
    Contain,
}

impl StickerFit {
    pub fn parse(value: &str) -> Result<Self, AppError> {
        match value.trim().to_ascii_lowercase().as_str() {
            "cover" => Ok(Self::Cover),
            "contain" => Ok(Self::Contain),
            _ => Err(AppError::bad_request(
                "INVALID_FIT",
                "Enquadramento inválido. Escolha \"cover\" ou \"contain\".",
            )),
        }
    }
}

/// Live conversion queue metrics.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct QueueStats {
    pub active: usize,
    pub queued: usize,
    pub max_concurrent: usize,
    pub max_queue_depth: usize,
}

/// Input parameters for converting visual + audio media into a WhatsApp audio sticker.
#[derive(Debug, Clone)]
pub struct ConvertRequest {
    pub visual_path: PathBuf,
    pub audio_path: Option<PathBuf>,
    pub audio_source: AudioSource,
    pub start_sec: f64,
    pub duration_sec: f64,
    pub audio_start_sec: f64,
    pub fit: StickerFit,
    pub crop_x: f64,
    pub crop_y: f64,
    pub zoom: f64,
    pub pack_name: String,
    pub pack_author: String,
    pub job_dir: PathBuf,
    pub min_duration_sec: f64,
    pub max_duration_sec: f64,
}

/// Output metrics describing the generated WebP sticker and OGG/Opus audio.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StickerMetrics {
    pub webp_bytes: usize,
    pub ogg_bytes: usize,
    pub duration_ms: u32,
    pub duration_sec: f64,
    pub fps: u32,
    pub quality: u8,
    pub frames: u32,
    pub animated: bool,
    pub is_still_source: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub crop_x: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub crop_y: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub zoom: Option<f64>,
}

/// Final converted sticker artifacts ready for delivery.
#[derive(Debug, Clone)]
pub struct ConvertedSticker {
    pub webp_bytes: Vec<u8>,
    pub ogg_bytes: Vec<u8>,
    pub waveform: Vec<u8>,
    pub metrics: StickerMetrics,
}

/// Probed media metadata from `ffprobe`.
#[derive(Debug, Clone)]
pub struct MediaProbe {
    pub has_video: bool,
    pub has_audio: bool,
    pub is_still_image: bool,
    pub duration_sec: f64,
    pub video_codec: Option<String>,
    pub audio_codec: Option<String>,
}

/// RAII guard for a task waiting in the queue before acquiring a semaphore permit.
struct QueuedGuard {
    queued: Arc<AtomicUsize>,
    released: bool,
}

impl QueuedGuard {
    fn release(&mut self) {
        if !self.released {
            self.released = true;
            self.queued.fetch_sub(1, Ordering::AcqRel);
        }
    }
}

impl Drop for QueuedGuard {
    fn drop(&mut self) {
        if !self.released {
            self.queued.fetch_sub(1, Ordering::AcqRel);
        }
    }
}

/// RAII guard for an actively running conversion slot.
pub struct ActiveSlotGuard {
    active: Arc<AtomicUsize>,
    _permit: OwnedSemaphorePermit,
}

impl Drop for ActiveSlotGuard {
    fn drop(&mut self) {
        self.active.fetch_sub(1, Ordering::AcqRel);
    }
}

/// Bounded concurrency queue for FFmpeg media conversions.
#[derive(Clone)]
pub struct ConversionQueue {
    semaphore: Arc<Semaphore>,
    active: Arc<AtomicUsize>,
    queued: Arc<AtomicUsize>,
    max_concurrent: usize,
    max_queue_depth: usize,
}

impl Default for ConversionQueue {
    fn default() -> Self {
        Self::new(DEFAULT_MAX_CONCURRENT, DEFAULT_MAX_QUEUE_DEPTH)
    }
}

impl ConversionQueue {
    pub fn new(max_concurrent: usize, max_queue_depth: usize) -> Self {
        let max_concurrent = max_concurrent.max(1);
        Self {
            semaphore: Arc::new(Semaphore::new(max_concurrent)),
            active: Arc::new(AtomicUsize::new(0)),
            queued: Arc::new(AtomicUsize::new(0)),
            max_concurrent,
            max_queue_depth,
        }
    }

    pub fn stats(&self) -> QueueStats {
        QueueStats {
            active: self.active.load(Ordering::Acquire),
            queued: self.queued.load(Ordering::Acquire),
            max_concurrent: self.max_concurrent,
            max_queue_depth: self.max_queue_depth,
        }
    }

    /// Acquires a bounded execution slot, rejecting immediately if the queue is full.
    pub async fn acquire_slot(&self) -> Result<ActiveSlotGuard, AppError> {
        // Atomically reserve a waiting slot up to max_queue_depth.
        loop {
            let current = self.queued.load(Ordering::Acquire);
            if current >= self.max_queue_depth {
                return Err(AppError::service_unavailable(
                    "QUEUE_FULL",
                    "Servidor ocupado convertendo figurinhas. Tente novamente em alguns segundos.",
                    Some(5),
                ));
            }
            if self
                .queued
                .compare_exchange_weak(
                    current,
                    current + 1,
                    Ordering::AcqRel,
                    Ordering::Acquire,
                )
                .is_ok()
            {
                break;
            }
        }

        let mut queued_guard = QueuedGuard {
            queued: Arc::clone(&self.queued),
            released: false,
        };

        let permit = Arc::clone(&self.semaphore)
            .acquire_owned()
            .await
            .map_err(|_| AppError::internal("Fila de conversão encerrada inesperadamente."))?;

        queued_guard.release();
        self.active.fetch_add(1, Ordering::AcqRel);

        Ok(ActiveSlotGuard {
            active: Arc::clone(&self.active),
            _permit: permit,
        })
    }

    /// Converts visual + audio inputs into a WhatsApp-compliant WebP sticker and OGG/Opus audio.
    pub async fn convert_to_audio_sticker(
        &self,
        req: ConvertRequest,
    ) -> Result<ConvertedSticker, AppError> {
        let _slot = self.acquire_slot().await?;
        convert_to_audio_sticker_inner(req).await
    }
}

/// Checks whether `ffprobe` and `ffmpeg` (with `libwebp` and `libopus`) are available on `PATH`.
pub async fn check_ffmpeg_available() -> bool {
    let ffprobe_ok = run_bin_with_timeout("ffprobe", &["-version"], CAPABILITY_TIMEOUT)
        .await
        .is_ok();
    if !ffprobe_ok {
        return false;
    }

    match run_bin_with_timeout("ffmpeg", &["-hide_banner", "-encoders"], CAPABILITY_TIMEOUT).await {
        Ok(stdout) => {
            let text = String::from_utf8_lossy(&stdout);
            text.contains("libwebp") && text.contains("libopus")
        }
        Err(_) => false,
    }
}

pub fn clamp_percent(value: f64, fallback: f64) -> f64 {
    if !value.is_finite() {
        return fallback;
    }
    value.clamp(0.0, 100.0)
}

pub fn clamp_zoom(value: f64) -> f64 {
    if !value.is_finite() {
        return DEFAULT_ZOOM;
    }
    value.clamp(MIN_ZOOM, MAX_ZOOM)
}

pub fn build_sticker_filter(
    fit: StickerFit,
    fps: Option<u32>,
    crop_x: f64,
    crop_y: f64,
    zoom: f64,
) -> String {
    let prefix = match fps {
        Some(rate) => format!("fps={rate},"),
        None => String::new(),
    };
    let safe_zoom = clamp_zoom(zoom);
    let scaled = ((STICKER_SIZE as f64) * safe_zoom)
        .round()
        .clamp(64.0, 2048.0) as u32;
    let aspect_mode = match fit {
        StickerFit::Cover => "increase",
        StickerFit::Contain => "decrease",
    };
    let fx = clamp_percent(crop_x, 50.0) / 100.0;
    let fy = clamp_percent(crop_y, 50.0) / 100.0;
    format!(
        "{prefix}format=rgba,scale={scaled}:{scaled}:force_original_aspect_ratio={aspect_mode},pad=max(iw\\,{STICKER_SIZE}):max(ih\\,{STICKER_SIZE}):(ow-iw)/2:(oh-ih)/2:color=0x00000000,crop={STICKER_SIZE}:{STICKER_SIZE}:trunc((iw-ow)*{fx:.4}):trunc((ih-oh)*{fy:.4})"
    )
}

#[derive(Deserialize)]
struct FfprobeOutput {
    #[serde(default)]
    streams: Vec<FfprobeStream>,
    format: Option<FfprobeFormat>,
}

#[derive(Deserialize)]
struct FfprobeStream {
    codec_type: Option<String>,
    codec_name: Option<String>,
    duration: Option<String>,
    nb_frames: Option<String>,
}

#[derive(Deserialize)]
struct FfprobeFormat {
    duration: Option<String>,
}

/// Inspects a media file using `ffprobe`.
pub async fn probe_media(file_path: &Path) -> Result<MediaProbe, AppError> {
    let path_str = file_path.to_string_lossy();
    let stdout = run_bin(
        "ffprobe",
        &[
            "-v",
            "error",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
            &path_str,
        ],
    )
    .await?;

    let parsed: FfprobeOutput = serde_json::from_slice(&stdout).map_err(|_| {
        AppError::bad_request(
            "INVALID_MEDIA_METADATA",
            "Não foi possível ler os metadados da mídia enviada.",
        )
    })?;

    let video_stream = parsed
        .streams
        .iter()
        .find(|s| s.codec_type.as_deref() == Some("video"));
    let audio_stream = parsed
        .streams
        .iter()
        .find(|s| s.codec_type.as_deref() == Some("audio"));

    let raw_duration = parsed
        .format
        .as_ref()
        .and_then(|f| f.duration.as_deref())
        .or_else(|| video_stream.and_then(|s| s.duration.as_deref()))
        .and_then(|s| s.parse::<f64>().ok())
        .unwrap_or(0.0);
    let duration_sec = if raw_duration.is_finite() && raw_duration > 0.0 {
        raw_duration
    } else {
        0.0
    };

    let mut is_still_image = false;
    if let Some(vs) = video_stream {
        let codec = vs.codec_name.as_deref().unwrap_or("").to_ascii_lowercase();
        let nb_frames = vs
            .nb_frames
            .as_deref()
            .and_then(|n| n.parse::<u32>().ok())
            .unwrap_or(0);

        if IMAGE_CODECS.contains(&codec.as_str()) {
            is_still_image = true;
        } else if codec == "webp" {
            if let Ok(bytes) = fs::read(file_path).await {
                let webp_meta = parse_webp(&bytes);
                is_still_image = !webp_meta.map(|m| m.animated).unwrap_or(false);
            }
        } else if codec == "gif" && (nb_frames == 1 || (duration_sec == 0.0 && nb_frames <= 1)) {
            is_still_image = true;
        }
    }

    Ok(MediaProbe {
        has_video: video_stream.is_some(),
        has_audio: audio_stream.is_some(),
        is_still_image,
        duration_sec,
        video_codec: video_stream.and_then(|s| s.codec_name.clone()),
        audio_codec: audio_stream.and_then(|s| s.codec_name.clone()),
    })
}

async fn run_bin(bin: &str, args: &[&str]) -> Result<Vec<u8>, AppError> {
    run_bin_with_timeout(bin, args, FFMPEG_TIMEOUT).await
}

async fn run_bin_with_timeout(
    bin: &str,
    args: &[&str],
    timeout: Duration,
) -> Result<Vec<u8>, AppError> {
    let mut cmd = Command::new(bin);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let output = tokio::time::timeout(timeout, cmd.output())
        .await
        .map_err(|_| {
            AppError::internal(format!(
                "Tempo esgotado ao processar mídia ({bin}, limite {}s).",
                timeout.as_secs()
            ))
        })?
        .map_err(|err| AppError::internal(format!("Falha ao executar {bin}: {err}")))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let tail: String = stderr
            .chars()
            .rev()
            .take(400)
            .collect::<String>()
            .chars()
            .rev()
            .collect();
        return Err(AppError::internal(format!(
            "Falha ao processar mídia ({bin}): {tail}"
        )));
    }

    Ok(output.stdout)
}

#[allow(clippy::too_many_arguments)]
async fn encode_static_webp(
    visual_path: &Path,
    out_webp_path: &Path,
    quality: u8,
    fit: StickerFit,
    crop_x: f64,
    crop_y: f64,
    zoom: f64,
    metadata: &ExifMetadata,
) -> Result<Vec<u8>, AppError> {
    let visual_str = visual_path.to_string_lossy();
    let out_str = out_webp_path.to_string_lossy();
    let filter = build_sticker_filter(fit, None, crop_x, crop_y, zoom);
    let q_str = quality.to_string();

    run_bin(
        "ffmpeg",
        &[
            "-y",
            "-i",
            &visual_str,
            "-frames:v",
            "1",
            "-vf",
            &filter,
            "-vcodec",
            "libwebp",
            "-lossless",
            "0",
            "-compression_level",
            "2",
            "-q:v",
            &q_str,
            "-preset",
            "picture",
            "-an",
            &out_str,
        ],
    )
    .await?;

    let raw = fs::read(out_webp_path)
        .await
        .map_err(|err| AppError::internal(format!("Falha ao ler WebP gerado: {err}")))?;
    let with_exif = inject_sticker_exif(&raw, metadata)?;
    fs::write(out_webp_path, &with_exif)
        .await
        .map_err(|err| AppError::internal(format!("Falha ao gravar EXIF no WebP: {err}")))?;
    Ok(with_exif)
}

#[allow(clippy::too_many_arguments)]
async fn encode_animated_webp(
    visual_path: &Path,
    out_webp_path: &Path,
    start_sec: f64,
    duration_sec: f64,
    fps: u32,
    quality: u8,
    fit: StickerFit,
    crop_x: f64,
    crop_y: f64,
    zoom: f64,
    metadata: &ExifMetadata,
) -> Result<Vec<u8>, AppError> {
    let visual_str = visual_path.to_string_lossy();
    let out_str = out_webp_path.to_string_lossy();
    let start_str = format!("{start_sec:.3}");
    let dur_str = format!("{duration_sec:.3}");
    let filter = build_sticker_filter(fit, Some(fps), crop_x, crop_y, zoom);
    let q_str = quality.to_string();

    run_bin(
        "ffmpeg",
        &[
            "-y",
            "-ss",
            &start_str,
            "-i",
            &visual_str,
            "-t",
            &dur_str,
            "-vf",
            &filter,
            "-vcodec",
            "libwebp",
            "-lossless",
            "0",
            "-compression_level",
            "2",
            "-q:v",
            &q_str,
            "-loop",
            "0",
            "-preset",
            "picture",
            "-an",
            "-vsync",
            "0",
            &out_str,
        ],
    )
    .await?;

    let raw = fs::read(out_webp_path)
        .await
        .map_err(|err| AppError::internal(format!("Falha ao ler WebP gerado: {err}")))?;
    let with_exif = inject_sticker_exif(&raw, metadata)?;
    fs::write(out_webp_path, &with_exif)
        .await
        .map_err(|err| AppError::internal(format!("Falha ao gravar EXIF no WebP: {err}")))?;
    Ok(with_exif)
}

async fn convert_to_audio_sticker_inner(req: ConvertRequest) -> Result<ConvertedSticker, AppError> {
    let safe_start = if req.start_sec.is_finite() {
        req.start_sec.max(0.0)
    } else {
        0.0
    };
    let safe_audio_start = if req.audio_start_sec.is_finite() {
        req.audio_start_sec.max(0.0)
    } else {
        0.0
    };
    let safe_crop_x = clamp_percent(req.crop_x, 50.0);
    let safe_crop_y = clamp_percent(req.crop_y, 50.0);
    let safe_zoom = clamp_zoom(req.zoom);
    let min_dur = if req.min_duration_sec > 0.0 {
        req.min_duration_sec
    } else {
        DEFAULT_MIN_DURATION_SEC
    };
    let max_dur = if req.max_duration_sec >= min_dur {
        req.max_duration_sec
    } else {
        DEFAULT_MAX_DURATION_SEC
    };

    if !req.duration_sec.is_finite() || req.duration_sec < min_dur || req.duration_sec > max_dur {
        return Err(AppError::bad_request(
            "INVALID_DURATION",
            format!("Duração deve ficar entre {min_dur}s e {max_dur}s."),
        ));
    }

    let visual_meta = probe_media(&req.visual_path).await?;
    if !visual_meta.has_video {
        return Err(AppError::bad_request(
            "INVALID_VISUAL_MEDIA",
            "O arquivo visual enviado não contém imagem ou vídeo válido.",
        ));
    }

    let (effective_audio_path, effective_audio_start) = match req.audio_source {
        AudioSource::Video => {
            if !visual_meta.has_audio {
                return Err(AppError::bad_request(
                    "MISSING_VIDEO_AUDIO",
                    "A mídia visual enviada não possui faixa de áudio. Envie um arquivo de áudio separado (MP3/WAV/OGG).",
                ));
            }
            (req.visual_path.clone(), safe_start)
        }
        AudioSource::Upload => {
            let audio_path = req.audio_path.as_ref().ok_or_else(|| {
                AppError::bad_request(
                    "MISSING_AUDIO_FILE",
                    "Selecione um arquivo de áudio (MP3, WAV ou OGG) para esta opção.",
                )
            })?;
            let audio_meta = probe_media(audio_path).await?;
            if !audio_meta.has_audio {
                return Err(AppError::bad_request(
                    "INVALID_AUDIO_STREAM",
                    "O arquivo de áudio enviado não possui faixa de áudio válida.",
                ));
            }
            if audio_meta.duration_sec > 0.0 && safe_audio_start >= audio_meta.duration_sec {
                return Err(AppError::bad_request(
                    "INVALID_AUDIO_START",
                    format!(
                        "O início do áudio ({safe_audio_start:.1}s) ultrapassa a duração do arquivo ({:.1}s).",
                        audio_meta.duration_sec
                    ),
                ));
            }
            (audio_path.clone(), safe_audio_start)
        }
    };

    if !visual_meta.is_still_image
        && visual_meta.duration_sec > 0.0
        && safe_start >= visual_meta.duration_sec
    {
        return Err(AppError::bad_request(
            "INVALID_START_TIME",
            format!(
                "O tempo inicial ({safe_start:.1}s) ultrapassa a duração do vídeo ({:.1}s).",
                visual_meta.duration_sec
            ),
        ));
    }

    let exif_meta = ExifMetadata {
        pack_id: None,
        pack_name: req.pack_name,
        pack_author: req.pack_author,
        emojis: vec!["🎧".to_string()],
    };

    let out_webp_path = req.job_dir.join("sticker.webp");
    let out_ogg_path = req.job_dir.join("audio.ogg");

    let (webp_bytes, chosen_fps, chosen_quality) = if visual_meta.is_still_image {
        let mut best_buf = Vec::new();
        let mut best_q = STATIC_WEBP_QUALITIES[0];
        for &q in STATIC_WEBP_QUALITIES {
            best_q = q;
            best_buf = encode_static_webp(
                &req.visual_path,
                &out_webp_path,
                q,
                req.fit,
                safe_crop_x,
                safe_crop_y,
                safe_zoom,
                &exif_meta,
            )
            .await?;
            if best_buf.len() <= MAX_STATIC_WEBP_BYTES {
                break;
            }
        }
        if best_buf.is_empty() || best_buf.len() > MAX_STATIC_WEBP_BYTES {
            return Err(AppError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "STICKER_TOO_LARGE",
                "Não foi possível comprimir a figurinha estática abaixo de 100 KB.",
            ));
        }
        (best_buf, 1, best_q)
    } else {
        let mut best_buf = Vec::new();
        let mut best_profile = ANIMATED_WEBP_LADDER[0];
        for &(fps, q) in ANIMATED_WEBP_LADDER {
            best_profile = (fps, q);
            best_buf = encode_animated_webp(
                &req.visual_path,
                &out_webp_path,
                safe_start,
                req.duration_sec,
                fps,
                q,
                req.fit,
                safe_crop_x,
                safe_crop_y,
                safe_zoom,
                &exif_meta,
            )
            .await?;
            if best_buf.len() <= MAX_ANIMATED_WEBP_BYTES {
                break;
            }
        }
        if best_buf.is_empty() || best_buf.len() > MAX_ANIMATED_WEBP_BYTES {
            return Err(AppError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "STICKER_TOO_LARGE",
                "Não foi possível comprimir a figurinha abaixo de 500 KB. Reduza a duração do corte e tente novamente.",
            ));
        }
        (best_buf, best_profile.0, best_profile.1)
    };

    let webp_info = parse_webp(&webp_bytes);
    let exact_duration_ms = webp_info
        .as_ref()
        .filter(|info| info.duration_ms > 0)
        .map(|info| info.duration_ms)
        .unwrap_or_else(|| (req.duration_sec * 1000.0).round() as u32);
    let exact_duration_sec = f64::from(exact_duration_ms) / 1000.0;
    let exact_sec_str = format!("{exact_duration_sec:.3}");
    let audio_start_str = format!("{effective_audio_start:.3}");
    let audio_in_str = effective_audio_path.to_string_lossy();
    let audio_out_str = out_ogg_path.to_string_lossy();
    let audio_filter = format!("aresample=48000:first_pts=0,apad=whole_dur={exact_sec_str}");

    run_bin(
        "ffmpeg",
        &[
            "-y",
            "-ss",
            &audio_start_str,
            "-i",
            &audio_in_str,
            "-vn",
            "-map",
            "0:a:0",
            "-af",
            &audio_filter,
            "-t",
            &exact_sec_str,
            "-c:a",
            "libopus",
            "-b:a",
            "48k",
            "-ac",
            "1",
            "-ar",
            "48000",
            "-map_metadata",
            "-1",
            &audio_out_str,
        ],
    )
    .await?;

    let read_ogg = async {
        fs::read(&out_ogg_path)
            .await
            .map_err(|err| AppError::internal(format!("Falha ao ler áudio OGG gerado: {err}")))
    };
    let (ogg_bytes, waveform) = tokio::try_join!(read_ogg, compute_waveform(&out_ogg_path))?;

    let metrics = StickerMetrics {
        webp_bytes: webp_bytes.len(),
        ogg_bytes: ogg_bytes.len(),
        duration_ms: exact_duration_ms,
        duration_sec: exact_duration_sec,
        fps: chosen_fps,
        quality: chosen_quality,
        frames: webp_info.as_ref().map(|i| i.frames.max(1)).unwrap_or(1),
        animated: webp_info
            .as_ref()
            .map(|i| i.animated)
            .unwrap_or(!visual_meta.is_still_image),
        is_still_source: visual_meta.is_still_image,
        crop_x: (req.fit == StickerFit::Cover).then_some(safe_crop_x),
        crop_y: (req.fit == StickerFit::Cover).then_some(safe_crop_y),
        zoom: Some(safe_zoom),
    };

    Ok(ConvertedSticker {
        webp_bytes,
        ogg_bytes,
        waveform,
        metrics,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::sync::Notify;

    #[tokio::test]
    async fn conversion_queue_enforces_concurrency_and_queue_full() {
        // 1 concurrent worker, max 1 waiting in queue
        let queue = ConversionQueue::new(1, 1);
        assert_eq!(
            queue.stats(),
            QueueStats {
                active: 0,
                queued: 0,
                max_concurrent: 1,
                max_queue_depth: 1,
            }
        );

        let slot1 = queue.acquire_slot().await.expect("slot 1 acquired");
        assert_eq!(queue.stats().active, 1);
        assert_eq!(queue.stats().queued, 0);

        // Spawn a second waiter that will sit in the queue
        let queue_clone = queue.clone();
        let acquired_notify = Arc::new(Notify::new());
        let notify_clone = Arc::clone(&acquired_notify);
        let waiter = tokio::spawn(async move {
            let slot2 = queue_clone.acquire_slot().await.expect("slot 2 acquired");
            notify_clone.notify_one();
            slot2
        });

        // Wait until waiter has incremented `queued`
        tokio::time::timeout(Duration::from_secs(2), async {
            while queue.stats().queued < 1 {
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("waiter should enter queue");

        assert_eq!(queue.stats().active, 1);
        assert_eq!(queue.stats().queued, 1);

        // Third request must immediately fail with 503 QUEUE_FULL
        let err = match queue.acquire_slot().await {
            Ok(_) => panic!("expected QUEUE_FULL error"),
            Err(e) => e,
        };
        assert_eq!(err.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(err.code, "QUEUE_FULL");
        assert_eq!(err.retry_after_sec, Some(5));

        // Release slot1 -> waiter should become active
        drop(slot1);
        tokio::time::timeout(Duration::from_secs(2), acquired_notify.notified())
            .await
            .expect("waiter should acquire slot after release");

        assert_eq!(queue.stats().active, 1);
        assert_eq!(queue.stats().queued, 0);

        let slot2 = waiter.await.expect("waiter task succeeded");
        drop(slot2);

        assert_eq!(queue.stats().active, 0);
        assert_eq!(queue.stats().queued, 0);
    }

    #[tokio::test]
    async fn conversion_queue_decrements_queued_on_cancellation() {
        let queue = ConversionQueue::new(1, 1);
        let slot1 = queue.acquire_slot().await.expect("slot 1");

        let queue_clone = queue.clone();
        let handle = tokio::spawn(async move {
            let _ = queue_clone.acquire_slot().await;
        });

        tokio::time::timeout(Duration::from_secs(2), async {
            while queue.stats().queued < 1 {
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("task should be queued");

        // Cancel the waiting task; RAII guard must restore queued to 0
        handle.abort();
        let _ = handle.await;

        assert_eq!(queue.stats().queued, 0);
        assert_eq!(queue.stats().active, 1);

        drop(slot1);
        assert_eq!(queue.stats().active, 0);
    }

    #[test]
    fn builds_expected_sticker_filters() {
        let contain = build_sticker_filter(StickerFit::Contain, None, 50.0, 50.0, 1.0);
        assert!(contain.contains("format=rgba,scale=512:512:force_original_aspect_ratio=decrease"));
        assert!(contain.contains("pad=max(iw\\,512):max(ih\\,512):(ow-iw)/2:(oh-ih)/2:color=0x00000000"));
        assert!(contain.contains("crop=512:512:trunc((iw-ow)*0.5000):trunc((ih-oh)*0.5000)"));
        assert!(!contain.starts_with("fps="));

        let cover = build_sticker_filter(StickerFit::Cover, Some(15), 25.0, 75.0, 1.0);
        assert!(cover.starts_with("fps=15,"));
        assert!(cover.contains("format=rgba,scale=512:512:force_original_aspect_ratio=increase"));
        assert!(cover.contains("pad=max(iw\\,512):max(ih\\,512):(ow-iw)/2:(oh-ih)/2:color=0x00000000"));
        assert!(cover.contains("crop=512:512:trunc((iw-ow)*0.2500):trunc((ih-oh)*0.7500)"));
    }

    #[test]
    fn builds_zoomed_sticker_filters_and_clamps_zoom() {
        let zoomed_out = build_sticker_filter(StickerFit::Contain, None, 50.0, 50.0, 0.5);
        assert!(zoomed_out.contains("scale=256:256:force_original_aspect_ratio=decrease"));
        assert!(zoomed_out.contains("pad=max(iw\\,512):max(ih\\,512):(ow-iw)/2:(oh-ih)/2:color=0x00000000"));

        let default_zoom = build_sticker_filter(StickerFit::Cover, None, 50.0, 50.0, 1.0);
        assert!(default_zoom.contains("scale=512:512:force_original_aspect_ratio=increase"));

        let zoomed_in = build_sticker_filter(StickerFit::Cover, Some(12), 10.0, 90.0, 2.0);
        assert!(zoomed_in.starts_with("fps=12,"));
        assert!(zoomed_in.contains("scale=1024:1024:force_original_aspect_ratio=increase"));
        assert!(zoomed_in.contains("crop=512:512:trunc((iw-ow)*0.1000):trunc((ih-oh)*0.9000)"));

        // Out-of-range and non-finite zoom values are clamped safely
        assert_eq!(clamp_zoom(0.1), MIN_ZOOM);
        assert_eq!(clamp_zoom(5.0), MAX_ZOOM);
        assert_eq!(clamp_zoom(f64::NAN), DEFAULT_ZOOM);
        assert_eq!(clamp_zoom(f64::INFINITY), DEFAULT_ZOOM);
        assert_eq!(clamp_zoom(f64::NEG_INFINITY), DEFAULT_ZOOM);

        let clamped_low = build_sticker_filter(StickerFit::Contain, None, 50.0, 50.0, 0.01);
        assert!(clamped_low.contains("scale=256:256:force_original_aspect_ratio=decrease"));

        let clamped_high = build_sticker_filter(StickerFit::Cover, None, 50.0, 50.0, 99.0);
        assert!(clamped_high.contains("scale=1536:1536:force_original_aspect_ratio=increase"));
    }
}
