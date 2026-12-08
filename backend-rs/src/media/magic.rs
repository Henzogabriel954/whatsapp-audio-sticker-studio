use crate::error::AppError;

/// Supported visual container/image formats validated by magic bytes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VisualKind {
    Png,
    Jpeg,
    Gif,
    Webp,
    Mp4,
    Webm,
}

impl VisualKind {
    pub fn extension(self) -> &'static str {
        match self {
            Self::Png => "png",
            Self::Jpeg => "jpg",
            Self::Gif => "gif",
            Self::Webp => "webp",
            Self::Mp4 => "mp4",
            Self::Webm => "webm",
        }
    }

    pub fn mime(self) -> &'static str {
        match self {
            Self::Png => "image/png",
            Self::Jpeg => "image/jpeg",
            Self::Gif => "image/gif",
            Self::Webp => "image/webp",
            Self::Mp4 => "video/mp4",
            Self::Webm => "video/webm",
        }
    }
}

/// Supported audio container/codec formats validated by magic bytes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AudioKind {
    Mp3,
    Ogg,
    Wav,
    Flac,
    M4a,
    Webm,
    Aac,
}

impl AudioKind {
    pub fn extension(self) -> &'static str {
        match self {
            Self::Mp3 => "mp3",
            Self::Ogg => "ogg",
            Self::Wav => "wav",
            Self::Flac => "flac",
            Self::M4a => "m4a",
            Self::Webm => "webm",
            Self::Aac => "aac",
        }
    }

    pub fn mime(self) -> &'static str {
        match self {
            Self::Mp3 => "audio/mpeg",
            Self::Ogg => "audio/ogg",
            Self::Wav => "audio/wav",
            Self::Flac => "audio/flac",
            Self::M4a => "audio/mp4",
            Self::Webm => "audio/webm",
            Self::Aac => "audio/aac",
        }
    }
}

/// Validates visual media magic bytes (PNG, JPEG, GIF87a/89a, WebP, MP4/MOV, WebM/MKV).
pub fn validate_visual_magic(bytes: &[u8]) -> Result<VisualKind, AppError> {
    if bytes.len() >= 8 && bytes[..8] == [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A] {
        return Ok(VisualKind::Png);
    }

    if bytes.len() >= 3 && bytes[..3] == [0xFF, 0xD8, 0xFF] {
        return Ok(VisualKind::Jpeg);
    }

    if bytes.len() >= 6 && (&bytes[..6] == b"GIF87a" || &bytes[..6] == b"GIF89a") {
        return Ok(VisualKind::Gif);
    }

    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Ok(VisualKind::Webp);
    }

    if bytes.len() >= 8 && &bytes[4..8] == b"ftyp" {
        return Ok(VisualKind::Mp4);
    }

    if bytes.len() >= 4 && bytes[..4] == [0x1A, 0x45, 0xDF, 0xA3] {
        return Ok(VisualKind::Webm);
    }

    Err(AppError::bad_request(
        "INVALID_MEDIA_TYPE",
        "Tipo de mídia visual inválido ou arquivo corrompido. Envie PNG, JPEG, GIF, WebP, MP4, MOV ou WebM.",
    ))
}

/// Validates audio magic bytes (MP3, OGG, WAV, FLAC, M4A/MP4, WebM/MKV, AAC/ADTS).
pub fn validate_audio_magic(bytes: &[u8]) -> Result<AudioKind, AppError> {
    if bytes.len() >= 3 && &bytes[..3] == b"ID3" {
        return Ok(AudioKind::Mp3);
    }

    if bytes.len() >= 4 && &bytes[..4] == b"OggS" {
        return Ok(AudioKind::Ogg);
    }

    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WAVE" {
        return Ok(AudioKind::Wav);
    }

    if bytes.len() >= 4 && &bytes[..4] == b"fLaC" {
        return Ok(AudioKind::Flac);
    }

    if bytes.len() >= 8 && &bytes[4..8] == b"ftyp" {
        return Ok(AudioKind::M4a);
    }

    if bytes.len() >= 4 && bytes[..4] == [0x1A, 0x45, 0xDF, 0xA3] {
        return Ok(AudioKind::Webm);
    }

    // AAC ADTS frame sync: 12-bit 0xFFF syncword + MPEG-4/MPEG-2 ID + layer 00
    if bytes.len() >= 2 && bytes[0] == 0xFF && (bytes[1] & 0xF6) == 0xF0 {
        return Ok(AudioKind::Aac);
    }

    // MP3 raw frame sync (MPEG1/2/2.5 Layer III or generic 0xFF 0xE0 sync)
    if bytes.len() >= 2
        && bytes[0] == 0xFF
        && matches!(bytes[1], 0xFB | 0xFA | 0xF3 | 0xF2 | 0xE3 | 0xE2 | 0xE0)
    {
        return Ok(AudioKind::Mp3);
    }

    Err(AppError::bad_request(
        "INVALID_AUDIO_TYPE",
        "Tipo de áudio inválido ou arquivo corrompido. Envie MP3, OGG, WAV, FLAC, M4A, WebM ou AAC.",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::StatusCode;

    #[test]
    fn validates_all_supported_visual_formats() {
        assert_eq!(
            validate_visual_magic(&[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00]).unwrap(),
            VisualKind::Png
        );
        assert_eq!(
            validate_visual_magic(&[0xFF, 0xD8, 0xFF, 0xE0]).unwrap(),
            VisualKind::Jpeg
        );
        assert_eq!(validate_visual_magic(b"GIF87a\x00\x00").unwrap(), VisualKind::Gif);
        assert_eq!(validate_visual_magic(b"GIF89a\x00\x00").unwrap(), VisualKind::Gif);
        assert_eq!(
            validate_visual_magic(b"RIFF\x24\x00\x00\x00WEBP").unwrap(),
            VisualKind::Webp
        );
        assert_eq!(
            validate_visual_magic(b"\x00\x00\x00\x18ftypisom").unwrap(),
            VisualKind::Mp4
        );
        assert_eq!(
            validate_visual_magic(&[0x1A, 0x45, 0xDF, 0xA3, 0x9F]).unwrap(),
            VisualKind::Webm
        );
    }

    #[test]
    fn rejects_invalid_or_spoofed_visual_files() {
        let err = validate_visual_magic(b"<html>not an image</html>").unwrap_err();
        assert_eq!(err.status, StatusCode::BAD_REQUEST);
        assert_eq!(err.code, "INVALID_MEDIA_TYPE");

        let wav_as_visual = validate_visual_magic(b"RIFF\x24\x00\x00\x00WAVE").unwrap_err();
        assert_eq!(wav_as_visual.code, "INVALID_MEDIA_TYPE");

        assert!(validate_visual_magic(&[]).is_err());
    }

    #[test]
    fn validates_all_supported_audio_formats() {
        assert_eq!(validate_audio_magic(b"ID3\x04\x00").unwrap(), AudioKind::Mp3);
        assert_eq!(validate_audio_magic(&[0xFF, 0xFB, 0x90, 0x00]).unwrap(), AudioKind::Mp3);
        assert_eq!(validate_audio_magic(&[0xFF, 0xF3, 0x44, 0x00]).unwrap(), AudioKind::Mp3);
        assert_eq!(validate_audio_magic(&[0xFF, 0xF2, 0x44, 0x00]).unwrap(), AudioKind::Mp3);
        assert_eq!(validate_audio_magic(&[0xFF, 0xE0, 0x00, 0x00]).unwrap(), AudioKind::Mp3);
        assert_eq!(validate_audio_magic(b"OggS\x00\x02").unwrap(), AudioKind::Ogg);
        assert_eq!(
            validate_audio_magic(b"RIFF\x24\x00\x00\x00WAVE").unwrap(),
            AudioKind::Wav
        );
        assert_eq!(validate_audio_magic(b"fLaC\x00\x00").unwrap(), AudioKind::Flac);
        assert_eq!(
            validate_audio_magic(b"\x00\x00\x00\x20ftypM4A ").unwrap(),
            AudioKind::M4a
        );
        assert_eq!(
            validate_audio_magic(&[0x1A, 0x45, 0xDF, 0xA3, 0x01]).unwrap(),
            AudioKind::Webm
        );
        assert_eq!(validate_audio_magic(&[0xFF, 0xF1, 0x50, 0x80]).unwrap(), AudioKind::Aac);
        assert_eq!(validate_audio_magic(&[0xFF, 0xF9, 0x50, 0x80]).unwrap(), AudioKind::Aac);
    }

    #[test]
    fn rejects_invalid_or_spoofed_audio_files() {
        let err = validate_audio_magic(b"\x89PNG\r\n\x1a\n").unwrap_err();
        assert_eq!(err.status, StatusCode::BAD_REQUEST);
        assert_eq!(err.code, "INVALID_AUDIO_TYPE");

        let webp_as_audio = validate_audio_magic(b"RIFF\x24\x00\x00\x00WEBP").unwrap_err();
        assert_eq!(webp_as_audio.code, "INVALID_AUDIO_TYPE");

        assert!(validate_audio_magic(&[0xFF, 0xFF, 0xFF, 0xFF]).is_err());
        assert!(validate_audio_magic(&[]).is_err());
    }
}
