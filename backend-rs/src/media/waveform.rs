use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use tokio::process::Command;

use crate::error::AppError;

const WAVEFORM_TIMEOUT: Duration = Duration::from_secs(30);
pub const DEFAULT_WAVEFORM_BARS: usize = 64;

/// Reduces signed 16-bit LE mono PCM audio into normalized `0..=100` loudness bars.
pub fn waveform_from_pcm(pcm: &[u8], bars: usize) -> Vec<u8> {
    if bars == 0 {
        return Vec::new();
    }

    let sample_count = pcm.len() / 2;
    if sample_count == 0 {
        return vec![0u8; bars];
    }

    let samples_per_bar = (sample_count / bars).max(1);
    let mut levels = vec![0.0_f64; bars];

    for (bar, level) in levels.iter_mut().enumerate() {
        let start = bar * samples_per_bar;
        if start >= sample_count {
            break;
        }
        let end = sample_count.min(start + samples_per_bar);
        let mut sum = 0.0_f64;
        for i in start..end {
            let sample = i16::from_le_bytes([pcm[i * 2], pcm[i * 2 + 1]]);
            sum += f64::from(i32::from(sample).abs());
        }
        *level = sum / (end - start) as f64;
    }

    let peak = levels.iter().copied().fold(0.0_f64, f64::max);
    let divisor = if peak > 0.0 { peak } else { 1.0 };

    levels
        .into_iter()
        .map(|value| ((value / divisor) * 100.0).round().clamp(0.0, 100.0) as u8)
        .collect()
}

/// Extracts 8 kHz mono PCM via FFmpeg and computes a 64-bar WhatsApp audio waveform.
pub async fn compute_waveform(audio_path: &Path) -> Result<Vec<u8>, AppError> {
    let mut cmd = Command::new("ffmpeg");
    cmd.arg("-v")
        .arg("error")
        .arg("-i")
        .arg(audio_path)
        .arg("-vn")
        .arg("-f")
        .arg("s16le")
        .arg("-ac")
        .arg("1")
        .arg("-ar")
        .arg("8000")
        .arg("-")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let output = tokio::time::timeout(WAVEFORM_TIMEOUT, cmd.output())
        .await
        .map_err(|_| AppError::internal("Tempo esgotado ao calcular waveform do áudio."))?
        .map_err(|err| AppError::internal(format!("Falha ao executar ffmpeg para waveform: {err}")))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let tail: String = stderr.chars().rev().take(400).collect::<String>().chars().rev().collect();
        return Err(AppError::internal(format!(
            "Falha ao extrair PCM para waveform: {tail}"
        )));
    }

    Ok(waveform_from_pcm(&output.stdout, DEFAULT_WAVEFORM_BARS))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_pcm_returns_zero_bars() {
        assert_eq!(waveform_from_pcm(&[], 64), vec![0u8; 64]);
        assert_eq!(waveform_from_pcm(&[0x01], 64), vec![0u8; 64]);
        assert!(waveform_from_pcm(&[0x00, 0x10], 0).is_empty());
    }

    #[test]
    fn normalizes_pcm_amplitude_to_0_100() {
        // 4 bars, 2 samples per bar: amplitudes 0, 8192, 16384, -32768
        let samples: [i16; 8] = [0, 0, 8192, -8192, 16384, -16384, i16::MIN, i16::MIN];
        let mut pcm = Vec::with_capacity(samples.len() * 2);
        for s in samples {
            pcm.extend_from_slice(&s.to_le_bytes());
        }

        let bars = waveform_from_pcm(&pcm, 4);
        assert_eq!(bars, vec![0, 25, 50, 100]);
    }

    #[test]
    fn handles_fewer_samples_than_bars() {
        let samples: [i16; 2] = [1000, 2000];
        let mut pcm = Vec::new();
        for s in samples {
            pcm.extend_from_slice(&s.to_le_bytes());
        }
        let bars = waveform_from_pcm(&pcm, 64);
        assert_eq!(bars.len(), 64);
        assert_eq!(bars[0], 50);
        assert_eq!(bars[1], 100);
        assert!(bars[2..].iter().all(|&b| b == 0));
    }
}
