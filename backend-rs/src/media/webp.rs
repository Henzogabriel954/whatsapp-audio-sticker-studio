use serde_json::json;

use crate::error::AppError;

const WEBP_HEADER_SIZE: usize = 12;

/// Parsed metadata from a RIFF WebP container.
#[derive(Debug, Clone, PartialEq)]
pub struct WebpInfo {
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub animated: bool,
    pub has_alpha: bool,
    pub frames: u32,
    pub duration_ms: u32,
    pub duration: f64,
}

/// WhatsApp sticker EXIF attribution metadata.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ExifMetadata {
    pub pack_id: Option<String>,
    pub pack_name: String,
    pub pack_author: String,
    pub emojis: Vec<String>,
}

fn read_u24_le(bytes: &[u8]) -> u32 {
    u32::from(bytes[0]) | (u32::from(bytes[1]) << 8) | (u32::from(bytes[2]) << 16)
}

fn write_u24_le(dst: &mut [u8], value: u32) {
    dst[0] = (value & 0xFF) as u8;
    dst[1] = ((value >> 8) & 0xFF) as u8;
    dst[2] = ((value >> 16) & 0xFF) as u8;
}

/// Parses a RIFF WebP buffer to inspect canvas dimensions, animation state, frame count, and duration.
pub fn parse_webp(buffer: &[u8]) -> Option<WebpInfo> {
    if buffer.len() < WEBP_HEADER_SIZE {
        return None;
    }
    if &buffer[0..4] != b"RIFF" || &buffer[8..12] != b"WEBP" {
        return None;
    }

    let mut info = WebpInfo {
        width: None,
        height: None,
        animated: false,
        has_alpha: false,
        frames: 0,
        duration_ms: 0,
        duration: 0.0,
    };

    let mut offset = WEBP_HEADER_SIZE;
    while offset + 8 <= buffer.len() {
        let chunk_id = &buffer[offset..offset + 4];
        let chunk_size = u32::from_le_bytes([
            buffer[offset + 4],
            buffer[offset + 5],
            buffer[offset + 6],
            buffer[offset + 7],
        ]) as usize;
        let data_start = offset + 8;
        let Some(data_end) = data_start.checked_add(chunk_size) else {
            break;
        };
        if data_end > buffer.len() {
            break;
        }

        if chunk_id == b"VP8X" && chunk_size >= 10 {
            let flags = buffer[data_start];
            info.animated = (flags & 0x02) != 0;
            info.has_alpha = (flags & 0x10) != 0;
            info.width = Some(1 + read_u24_le(&buffer[data_start + 4..data_start + 7]));
            info.height = Some(1 + read_u24_le(&buffer[data_start + 7..data_start + 10]));
        } else if chunk_id == b"VP8L" && chunk_size >= 5 && buffer[data_start] == 0x2F {
            let b1 = buffer[data_start + 1];
            let b2 = buffer[data_start + 2];
            let b3 = buffer[data_start + 3];
            let b4 = buffer[data_start + 4];
            info.width = Some(1 + (u32::from(b1) | (u32::from(b2 & 0x3F) << 8)));
            info.height = Some(
                1 + (u32::from(b2 >> 6) | (u32::from(b3) << 2) | (u32::from(b4 & 0x0F) << 10)),
            );
            info.has_alpha = (b4 & 0x10) != 0;
        } else if chunk_id == b"VP8 "
            && chunk_size >= 10
            && buffer[data_start + 3] == 0x9D
            && buffer[data_start + 4] == 0x01
            && buffer[data_start + 5] == 0x2A
        {
            let w = u16::from_le_bytes([buffer[data_start + 6], buffer[data_start + 7]]) & 0x3FFF;
            let h = u16::from_le_bytes([buffer[data_start + 8], buffer[data_start + 9]]) & 0x3FFF;
            info.width = Some(u32::from(w));
            info.height = Some(u32::from(h));
        } else if chunk_id == b"ALPH" {
            info.has_alpha = true;
        } else if chunk_id == b"ANIM" {
            info.animated = true;
        } else if chunk_id == b"ANMF" && chunk_size >= 16 {
            info.frames = info.frames.saturating_add(1);
            info.duration_ms = info
                .duration_ms
                .saturating_add(read_u24_le(&buffer[data_start + 12..data_start + 15]));
        }

        let Some(next_offset) = data_end.checked_add(chunk_size & 1) else {
            break;
        };
        offset = next_offset;
    }

    info.duration = f64::from(info.duration_ms) / 1000.0;
    Some(info)
}

/// Builds the EXIF payload recognized by WhatsApp for sticker pack attribution.
pub fn build_whatsapp_exif(
    pack_id: Option<&str>,
    pack_name: &str,
    pack_author: &str,
    emojis: &[String],
) -> Vec<u8> {
    let resolved_pack_id = match pack_id {
        Some(id) if !id.is_empty() => id.to_string(),
        _ => {
            let encoded = hex::encode(format!("{pack_name}|{pack_author}"));
            let suffix = if encoded.is_empty() {
                "default"
            } else {
                &encoded[..encoded.len().min(12)]
            };
            format!("com.audiosticker.studio.{suffix}")
        }
    };

    let safe_name: String = pack_name.chars().take(64).collect();
    let safe_author: String = pack_author.chars().take(64).collect();
    let resolved_emojis: Vec<&str> = if emojis.is_empty() {
        vec!["🎧"]
    } else {
        emojis.iter().map(String::as_str).collect()
    };

    let json_payload = serde_json::to_vec(&json!({
        "sticker-pack-id": resolved_pack_id,
        "sticker-pack-name": safe_name,
        "sticker-pack-publisher": safe_author,
        "emojis": resolved_emojis,
    }))
    .unwrap_or_default();

    let mut tiff_header: [u8; 22] = [
        0x49, 0x49, 0x2A, 0x00,
        0x08, 0x00, 0x00, 0x00,
        0x01, 0x00,
        0x41, 0x57, 0x07, 0x00,
        0x00, 0x00, 0x00, 0x00,
        0x16, 0x00, 0x00, 0x00,
    ];
    tiff_header[14..18].copy_from_slice(&(json_payload.len() as u32).to_le_bytes());

    let mut out = Vec::with_capacity(tiff_header.len() + json_payload.len());
    out.extend_from_slice(&tiff_header);
    out.extend_from_slice(&json_payload);
    out
}

/// Injects WhatsApp sticker EXIF metadata into an existing RIFF WebP buffer.
pub fn inject_sticker_exif(
    webp_buffer: &[u8],
    metadata: &ExifMetadata,
) -> Result<Vec<u8>, AppError> {
    let parsed = parse_webp(webp_buffer).ok_or_else(|| {
        AppError::bad_request(
            "INVALID_WEBP",
            "Buffer inválido: não é um arquivo WebP RIFF.",
        )
    })?;

    let mut chunks: Vec<([u8; 4], Vec<u8>)> = Vec::new();
    let mut offset = WEBP_HEADER_SIZE;
    while offset + 8 <= webp_buffer.len() {
        let id: [u8; 4] = webp_buffer[offset..offset + 4].try_into().unwrap();
        let size = u32::from_le_bytes([
            webp_buffer[offset + 4],
            webp_buffer[offset + 5],
            webp_buffer[offset + 6],
            webp_buffer[offset + 7],
        ]) as usize;
        let data_start = offset + 8;
        let Some(data_end) = data_start.checked_add(size) else {
            break;
        };
        if data_end > webp_buffer.len() {
            break;
        }
        if &id != b"EXIF" {
            chunks.push((id, webp_buffer[data_start..data_end].to_vec()));
        }
        let Some(next_offset) = data_end.checked_add(size & 1) else {
            break;
        };
        offset = next_offset;
    }

    if let Some((_, vp8x_data)) = chunks.iter_mut().find(|(id, _)| id == b"VP8X") {
        if !vp8x_data.is_empty() {
            vp8x_data[0] |= 0x08;
        }
    } else {
        let w = parsed.width.unwrap_or(512).max(1);
        let h = parsed.height.unwrap_or(512).max(1);
        let mut vp8x_data = vec![0u8; 10];
        let mut flags: u32 = 0x08; // EXIF flag
        if parsed.has_alpha {
            flags |= 0x10;
        }
        if parsed.animated {
            flags |= 0x02;
        }
        if chunks.iter().any(|(id, _)| id == b"ICCP") {
            flags |= 0x20;
        }
        if chunks.iter().any(|(id, _)| id == b"XMP ") {
            flags |= 0x04;
        }
        vp8x_data[0..4].copy_from_slice(&flags.to_le_bytes());
        write_u24_le(&mut vp8x_data[4..7], w - 1);
        write_u24_le(&mut vp8x_data[7..10], h - 1);
        chunks.insert(0, (*b"VP8X", vp8x_data));
    }

    let exif_data = build_whatsapp_exif(
        metadata.pack_id.as_deref(),
        &metadata.pack_name,
        &metadata.pack_author,
        &metadata.emojis,
    );
    chunks.push((*b"EXIF", exif_data));

    let mut body = Vec::new();
    body.extend_from_slice(b"WEBP");
    for (id, data) in &chunks {
        body.extend_from_slice(id);
        body.extend_from_slice(&(data.len() as u32).to_le_bytes());
        body.extend_from_slice(data);
        if data.len() % 2 == 1 {
            body.push(0x00);
        }
    }

    let mut result = Vec::with_capacity(8 + body.len());
    result.extend_from_slice(b"RIFF");
    result.extend_from_slice(&(body.len() as u32).to_le_bytes());
    result.extend_from_slice(&body);
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_riff_webp(chunks: &[(&[u8; 4], &[u8])]) -> Vec<u8> {
        let mut body = b"WEBP".to_vec();
        for (id, data) in chunks {
            body.extend_from_slice(*id);
            body.extend_from_slice(&(data.len() as u32).to_le_bytes());
            body.extend_from_slice(data);
            if data.len() % 2 == 1 {
                body.push(0x00);
            }
        }
        let mut out = Vec::with_capacity(8 + body.len());
        out.extend_from_slice(b"RIFF");
        out.extend_from_slice(&(body.len() as u32).to_le_bytes());
        out.extend_from_slice(&body);
        out
    }

    #[test]
    fn parses_static_vp8_and_injects_exif_round_trip() {
        // Minimal VP8 keyframe chunk with 512x512 dimensions
        let mut vp8 = vec![0u8; 10];
        vp8[3] = 0x9D;
        vp8[4] = 0x01;
        vp8[5] = 0x2A;
        vp8[6..8].copy_from_slice(&512u16.to_le_bytes());
        vp8[8..10].copy_from_slice(&512u16.to_le_bytes());

        let raw = make_riff_webp(&[(b"VP8 ", &vp8)]);
        let info = parse_webp(&raw).expect("valid webp");
        assert_eq!(info.width, Some(512));
        assert_eq!(info.height, Some(512));
        assert!(!info.animated);
        assert_eq!(info.frames, 0);

        let meta = ExifMetadata {
            pack_id: Some("com.hstick.test".to_string()),
            pack_name: "Meu Pack".to_string(),
            pack_author: "HStick".to_string(),
            emojis: vec!["🔥".to_string()],
        };
        let with_exif = inject_sticker_exif(&raw, &meta).expect("inject exif");
        let reparsed = parse_webp(&with_exif).expect("reparsed webp");
        assert_eq!(reparsed.width, Some(512));
        assert_eq!(reparsed.height, Some(512));
        assert!(!reparsed.animated);

        // Verify EXIF chunk payload contains our JSON fields
        let exif_pos = with_exif
            .windows(4)
            .position(|w| w == b"EXIF")
            .expect("EXIF chunk present");
        let exif_len = u32::from_le_bytes(
            with_exif[exif_pos + 4..exif_pos + 8].try_into().unwrap(),
        ) as usize;
        let exif_payload = &with_exif[exif_pos + 8..exif_pos + 8 + exif_len];
        assert_eq!(&exif_payload[0..4], b"II*\0");
        let json_len = u32::from_le_bytes(exif_payload[14..18].try_into().unwrap()) as usize;
        let json_bytes = &exif_payload[22..22 + json_len];
        let parsed_json: serde_json::Value = serde_json::from_slice(json_bytes).unwrap();
        assert_eq!(parsed_json["sticker-pack-id"], "com.hstick.test");
        assert_eq!(parsed_json["sticker-pack-name"], "Meu Pack");
        assert_eq!(parsed_json["sticker-pack-publisher"], "HStick");
        assert_eq!(parsed_json["emojis"][0], "🔥");
    }

    #[test]
    fn parses_animated_webp_with_anmf_duration() {
        let mut vp8x = vec![0u8; 10];
        vp8x[0] = 0x02 | 0x10; // animated + alpha
        write_u24_le(&mut vp8x[4..7], 511);
        write_u24_le(&mut vp8x[7..10], 511);

        let mut anmf1 = vec![0u8; 16];
        write_u24_le(&mut anmf1[12..15], 100);
        let mut anmf2 = vec![0u8; 16];
        write_u24_le(&mut anmf2[12..15], 250);

        let raw = make_riff_webp(&[(b"VP8X", &vp8x), (b"ANIM", &[0; 6]), (b"ANMF", &anmf1), (b"ANMF", &anmf2)]);
        let info = parse_webp(&raw).expect("valid animated webp");
        assert_eq!(info.width, Some(512));
        assert_eq!(info.height, Some(512));
        assert!(info.animated);
        assert!(info.has_alpha);
        assert_eq!(info.frames, 2);
        assert_eq!(info.duration_ms, 350);
        assert!((info.duration - 0.35).abs() < 1e-6);
    }

    #[test]
    fn rejects_non_webp_buffer() {
        assert!(parse_webp(b"not a webp").is_none());
        let err = inject_sticker_exif(b"not a webp", &ExifMetadata::default()).unwrap_err();
        assert_eq!(err.code, "INVALID_WEBP");
    }
}
