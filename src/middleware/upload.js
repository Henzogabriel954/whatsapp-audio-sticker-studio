import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import multer from 'multer';
import { config } from '../config/env.js';

const VISUAL_EXTENSIONS = new Set([
  '.mp4', '.mov', '.webm', '.mkv', '.avi', '.m4v', '.gif', '.webp', '.png', '.jpg', '.jpeg', '.bmp'
]);
const AUDIO_EXTENSIONS = new Set([
  '.mp3', '.wav', '.ogg', '.opus', '.m4a', '.aac', '.flac', '.webm'
]);

function safeExtension(filename, allowedSet, fallback) {
  const ext = path.extname(String(filename || '')).toLowerCase();
  return allowedSet.has(ext) ? ext : fallback;
}

export async function cleanupJobDir(jobDir) {
  if (!jobDir) return;
  await fsp.rm(jobDir, { recursive: true, force: true }).catch(() => {});
}

export function attachJobDir(req, res, next) {
  const jobDir = path.join(config.tmpDir, `job_${crypto.randomUUID()}`);
  req.jobDir = jobDir;
  fs.mkdirSync(jobDir, { recursive: true });
  res.on('close', () => {
    if (!res.writableEnded) {
      void cleanupJobDir(jobDir);
    }
  });
  next();
}

const storage = multer.diskStorage({
  destination(req, file, cb) {
    if (!req.jobDir) {
      req.jobDir = path.join(config.tmpDir, `job_${crypto.randomUUID()}`);
      fs.mkdirSync(req.jobDir, { recursive: true });
    }
    cb(null, req.jobDir);
  },
  filename(req, file, cb) {
    if (file.fieldname === 'visual') {
      const ext = safeExtension(file.originalname, VISUAL_EXTENSIONS, '.bin');
      return cb(null, `input_visual${ext}`);
    }
    const ext = safeExtension(file.originalname, AUDIO_EXTENSIONS, '.bin');
    return cb(null, `input_audio${ext}`);
  }
});

function fileFilter(req, file, cb) {
  const mime = String(file.mimetype || '').toLowerCase();
  const ext = path.extname(String(file.originalname || '')).toLowerCase();

  if (file.fieldname === 'visual') {
    const validMime = mime.startsWith('video/') || mime.startsWith('image/');
    const validExt = VISUAL_EXTENSIONS.has(ext);
    if (validMime || validExt) {
      return cb(null, true);
    }
    const err = new Error('Formato visual não suportado. Envie vídeo (MP4/WebM/MOV), GIF ou imagem (PNG/JPG/WebP).');
    err.statusCode = 400;
    return cb(err);
  }

  if (file.fieldname === 'audio') {
    const validMime = mime.startsWith('audio/') || mime === 'application/ogg' || mime === 'video/webm';
    const validExt = AUDIO_EXTENSIONS.has(ext);
    if (validMime || validExt) {
      return cb(null, true);
    }
    const err = new Error('Formato de áudio não suportado. Envie MP3, WAV, OGG, M4A ou AAC.');
    err.statusCode = 400;
    return cb(err);
  }

  const err = new Error(`Campo de upload inesperado: ${file.fieldname}`);
  err.statusCode = 400;
  return cb(err);
}

const multerMiddleware = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: config.maxUploadBytes,
    files: 2,
    fields: 12
  }
}).fields([
  { name: 'visual', maxCount: 1 },
  { name: 'audio', maxCount: 1 }
]);

export function uploadStickerAssets(req, res, next) {
  multerMiddleware(req, res, async (err) => {
    if (err) {
      await cleanupJobDir(req.jobDir);
      return next(err);
    }
    return next();
  });
}
