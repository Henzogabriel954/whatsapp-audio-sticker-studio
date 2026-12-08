pub mod converter;
pub mod magic;
pub mod waveform;
pub mod webp;

pub use converter::{
    build_sticker_filter, check_ffmpeg_available, clamp_percent, probe_media, ActiveSlotGuard,
    AudioSource, ConversionQueue, ConvertRequest, ConvertedSticker, MediaProbe, QueueStats,
    StickerFit, StickerMetrics, DEFAULT_MAX_CONCURRENT, DEFAULT_MAX_DURATION_SEC,
    DEFAULT_MAX_QUEUE_DEPTH, DEFAULT_MIN_DURATION_SEC, MAX_ANIMATED_WEBP_BYTES,
    MAX_STATIC_WEBP_BYTES,
};
pub use magic::{validate_audio_magic, validate_visual_magic, AudioKind, VisualKind};
pub use waveform::{compute_waveform, waveform_from_pcm, DEFAULT_WAVEFORM_BARS};
pub use webp::{build_whatsapp_exif, inject_sticker_exif, parse_webp, ExifMetadata, WebpInfo};
