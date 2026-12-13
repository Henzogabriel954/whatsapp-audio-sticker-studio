import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { config } from '../config/env.js';
import { computeWaveform } from './waveform.js';
import { injectStickerExif, parseWebp } from './webp.js';

const execFileAsync = promisify(execFile);

const STICKER_SIZE = 512;
const FFMPEG_TIMEOUT_MS = 60_000;

const IMAGE_CODECS = new Set(['mjpeg', 'png', 'bmp', 'tiff', 'ppm']);

const VIDEO_WEBP_LADDER = Object.freeze([
  { fps: 15, quality: 70 },
  { fps: 15, quality: 52 },
  { fps: 12, quality: 45 },
  { fps: 12, quality: 30 },
  { fps: 10, quality: 28 },
  { fps: 10, quality: 18 },
  { fps: 10, quality: 10 },
  { fps: 8, quality: 10 },
  { fps: 6, quality: 8 }
]);

const STATIC_WEBP_QUALITIES = Object.freeze([75, 55, 35, 20]);

async function runBin(bin, args) {
  try {
    return await execFileAsync(bin, args, {
      timeout: FFMPEG_TIMEOUT_MS,
      maxBuffer: 10 * 1024 * 1024
    });
  } catch (err) {
    const stderr = err.stderr ? String(err.stderr).slice(-400) : err.message;
    const wrapped = new Error(`Falha ao processar mídia (${bin}): ${stderr}`);
    wrapped.cause = err;
    throw wrapped;
  }
}

/**
 * Checks that ffmpeg (with libwebp + libopus) and ffprobe are available on PATH.
 */
export async function checkFfmpegCapabilities() {
  await runBin('ffprobe', ['-version']);
  const { stdout } = await runBin('ffmpeg', ['-hide_banner', '-encoders']);
  const hasWebp = /\blibwebp\b/.test(stdout);
  const hasOpus = /\blibopus\b/.test(stdout);
  if (!hasWebp || !hasOpus) {
    throw new Error(
      `FFmpeg encontrado, porém faltam encoders obrigatórios (libwebp=${hasWebp}, libopus=${hasOpus}).`
    );
  }
  return { ok: true, libwebp: hasWebp, libopus: hasOpus };
}

/**
 * Inspects a media file with ffprobe.
 *
 * @param {string} filePath
 */
export async function probeMedia(filePath) {
  const { stdout } = await runBin('ffprobe', [
    '-v', 'error',
    '-print_format', 'json',
    '-show_format',
    '-show_streams',
    filePath
  ]);

  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    const err = new Error('Não foi possível ler os metadados da mídia enviada.');
    err.statusCode = 400;
    throw err;
  }

  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const videoStream = streams.find((s) => s.codec_type === 'video');
  const audioStream = streams.find((s) => s.codec_type === 'audio');
  const rawDuration = Number.parseFloat(parsed.format?.duration || videoStream?.duration || '0');
  const durationSec = Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : 0;

  let isStillImage = false;
  if (videoStream) {
    const codec = String(videoStream.codec_name || '').toLowerCase();
    const nbFrames = Number.parseInt(videoStream.nb_frames || '0', 10);
    if (IMAGE_CODECS.has(codec)) {
      isStillImage = true;
    } else if (codec === 'webp' || codec === 'gif') {
      const headerBuf = await fs.readFile(filePath).catch(() => null);
      if (codec === 'webp' && headerBuf) {
        const webpMeta = parseWebp(headerBuf);
        isStillImage = !(webpMeta?.animated);
      } else if (nbFrames === 1 || (durationSec === 0 && nbFrames <= 1)) {
        isStillImage = true;
      }
    }
  }

  return {
    hasVideo: Boolean(videoStream),
    hasAudio: Boolean(audioStream),
    isStillImage,
    durationSec,
    videoCodec: videoStream?.codec_name || null,
    audioCodec: audioStream?.codec_name || null
  };
}

export function clampPercent(value, fallback = 50) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.min(100, num));
}

export function clampZoom(value, fallback = 1) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0.5, Math.min(3.0, num));
}

export function buildStickerFilter(fit, fps, { cropX = 50, cropY = 50, zoom = 1 } = {}) {
  const safeZoom = clampZoom(zoom);
  const scaled = Math.max(64, Math.min(2048, Math.round(STICKER_SIZE * safeZoom)));
  const aspectMode = fit === 'cover' ? 'increase' : 'decrease';
  const fx = clampPercent(cropX) / 100;
  const fy = clampPercent(cropY) / 100;
  return `fps=${fps},format=rgba,scale=${scaled}:${scaled}:force_original_aspect_ratio=${aspectMode},pad=max(iw\\,${STICKER_SIZE}):max(ih\\,${STICKER_SIZE}):(ow-iw)/2:(oh-ih)/2:color=0x00000000,crop=${STICKER_SIZE}:${STICKER_SIZE}:trunc((iw-ow)*${fx.toFixed(4)}):trunc((ih-oh)*${fy.toFixed(4)})`;
}

async function encodeSingleWebp({
  visualPath,
  outWebpPath,
  isStillImage,
  startTime,
  duration,
  fps,
  quality,
  fit,
  cropX,
  cropY,
  zoom,
  metadata
}) {
  const inputArgs = isStillImage
    ? ['-loop', '1', '-i', visualPath]
    : ['-ss', startTime.toFixed(3), '-i', visualPath];

  await runBin('ffmpeg', [
    '-y',
    ...inputArgs,
    '-t', duration.toFixed(3),
    '-vf', buildStickerFilter(fit, fps, { cropX, cropY, zoom }),
    '-vcodec', 'libwebp',
    '-lossless', '0',
    '-compression_level', '4',
    '-q:v', String(quality),
    '-loop', '0',
    '-preset', 'picture',
    '-an',
    '-vsync', '0',
    outWebpPath
  ]);

  let buffer = await fs.readFile(outWebpPath);
  if (metadata) {
    buffer = injectStickerExif(buffer, metadata);
    await fs.writeFile(outWebpPath, buffer);
  }
  return buffer;
}

/**
 * Converts visual + audio inputs into a WhatsApp-compliant animated WebP (<500 KB)
 * and a millisecond-matched OGG/Opus audio file (48 kHz, mono, 64 kbps).
 */
export async function convertToAudioSticker({
  visualPath,
  audioPath,
  audioSource,
  startTime,
  duration,
  audioStartTime,
  fit,
  cropX = 50,
  cropY = 50,
  zoom = 1,
  packName = '',
  packAuthor = '',
  jobDir
}) {
  if (!['video', 'upload'].includes(audioSource)) {
    const err = new Error('Origem de áudio inválida. Escolha "video" ou "upload".');
    err.statusCode = 400;
    throw err;
  }
  if (!['cover', 'contain'].includes(fit)) {
    const err = new Error('Enquadramento inválido. Escolha "cover" ou "contain".');
    err.statusCode = 400;
    throw err;
  }

  const safeStart = Math.max(0, Number(startTime) || 0);
  const safeAudioStart = Math.max(0, Number(audioStartTime) || 0);
  const safeCropX = clampPercent(cropX);
  const safeCropY = clampPercent(cropY);
  const safeZoom = clampZoom(zoom);
  const safeDuration = Number(duration);
  if (
    !Number.isFinite(safeDuration) ||
    safeDuration < config.minDurationSec ||
    safeDuration > config.maxDurationSec
  ) {
    const err = new Error(
      `Duração deve ficar entre ${config.minDurationSec}s e ${config.maxDurationSec}s.`
    );
    err.statusCode = 400;
    throw err;
  }

  const visualMeta = await probeMedia(visualPath);
  if (!visualMeta.hasVideo) {
    const err = new Error('O arquivo visual enviado não contém imagem ou vídeo válido.');
    err.statusCode = 400;
    throw err;
  }

  let effectiveAudioPath;
  let effectiveAudioStart;

  if (audioSource === 'video') {
    if (!visualMeta.hasAudio) {
      const err = new Error(
        'A mídia visual enviada não possui faixa de áudio. Envie um arquivo de áudio separado (MP3/WAV/OGG).'
      );
      err.statusCode = 400;
      throw err;
    }
    effectiveAudioPath = visualPath;
    effectiveAudioStart = safeStart;
  } else {
    if (!audioPath) {
      const err = new Error('Selecione um arquivo de áudio (MP3, WAV ou OGG) para esta opção.');
      err.statusCode = 400;
      throw err;
    }
    const audioMeta = await probeMedia(audioPath);
    if (!audioMeta.hasAudio) {
      const err = new Error('O arquivo de áudio enviado não possui faixa de áudio válida.');
      err.statusCode = 400;
      throw err;
    }
    if (audioMeta.durationSec > 0 && safeAudioStart >= audioMeta.durationSec) {
      const err = new Error(
        `O início do áudio (${safeAudioStart.toFixed(1)}s) ultrapassa a duração do arquivo (${audioMeta.durationSec.toFixed(1)}s).`
      );
      err.statusCode = 400;
      throw err;
    }
    effectiveAudioPath = audioPath;
    effectiveAudioStart = safeAudioStart;
  }

  if (!visualMeta.isStillImage && visualMeta.durationSec > 0 && safeStart >= visualMeta.durationSec) {
    const err = new Error(
      `O tempo inicial (${safeStart.toFixed(1)}s) ultrapassa a duração do vídeo (${visualMeta.durationSec.toFixed(1)}s).`
    );
    err.statusCode = 400;
    throw err;
  }

  const metadata = packName || packAuthor ? { packName, packAuthor } : null;
  const outWebpPath = path.join(jobDir, 'sticker.webp');
  const outWavPath = path.join(jobDir, 'audio_sync.wav');
  const outOggPath = path.join(jobDir, 'audio.ogg');

  const ladder = visualMeta.isStillImage
    ? STATIC_WEBP_QUALITIES.map((quality) => ({ fps: 2, quality }))
    : VIDEO_WEBP_LADDER;

  let webpBuffer = null;
  let chosenProfile = ladder[0];

  for (const profile of ladder) {
    chosenProfile = profile;
    webpBuffer = await encodeSingleWebp({
      visualPath,
      outWebpPath,
      isStillImage: visualMeta.isStillImage,
      startTime: safeStart,
      duration: safeDuration,
      fps: profile.fps,
      quality: profile.quality,
      fit,
      cropX: safeCropX,
      cropY: safeCropY,
      zoom: safeZoom,
      metadata
    });

    if (webpBuffer.length <= config.maxWebpBytes) {
      break;
    }
  }

  if (!webpBuffer || webpBuffer.length > 500 * 1024) {
    const err = new Error(
      'Não foi possível comprimir a figurinha abaixo de 500 KB. Reduza a duração do corte e tente novamente.'
    );
    err.statusCode = 422;
    throw err;
  }

  const webpInfo = parseWebp(webpBuffer);
  const exactDurationMs =
    webpInfo && webpInfo.durationMs > 0 ? webpInfo.durationMs : Math.round(safeDuration * 1000);
  const exactDurationSec = exactDurationMs / 1000;
  const exactSecStr = exactDurationSec.toFixed(3);

  // Stage 1: decode to exact-length 48 kHz mono PCM so OGG matches WebP down to the millisecond
  await runBin('ffmpeg', [
    '-y',
    '-ss', effectiveAudioStart.toFixed(3),
    '-i', effectiveAudioPath,
    '-vn',
    '-map', '0:a:0',
    '-af', `aresample=48000:first_pts=0,apad=whole_dur=${exactSecStr}`,
    '-ac', '1',
    '-c:a', 'pcm_s16le',
    '-t', exactSecStr,
    outWavPath
  ]);

  // Stage 2: encode synchronized PCM into OGG/Opus 64k 48kHz mono
  await runBin('ffmpeg', [
    '-y',
    '-i', outWavPath,
    '-c:a', 'libopus',
    '-b:a', '64k',
    '-ac', '1',
    '-ar', '48000',
    '-map_metadata', '-1',
    outOggPath
  ]);

  const [oggBuffer, waveform] = await Promise.all([
    fs.readFile(outOggPath),
    computeWaveform(outWavPath)
  ]);

  return {
    webpBuffer,
    oggBuffer,
    waveform,
    metrics: {
      webpBytes: webpBuffer.length,
      oggBytes: oggBuffer.length,
      durationMs: exactDurationMs,
      durationSec: exactDurationSec,
      fps: chosenProfile.fps,
      quality: chosenProfile.quality,
      frames: webpInfo?.frames || 1,
      animated: Boolean(webpInfo?.animated ?? true),
      isStillSource: visualMeta.isStillImage,
      zoom: safeZoom,
      ...(fit === 'cover' ? { cropX: safeCropX, cropY: safeCropY } : {})
    }
  };
}
