import express from 'express';
import { config } from '../config/env.js';
import { convertToAudioSticker } from '../media/converter.js';
import {
  clearSessionCookie,
  isRequestAuthenticated,
  requireAccessPin,
  setSessionCookie,
  verifyPinValue
} from '../middleware/accessControl.js';
import { pinVerifyLimiter, sendStickerLimiter } from '../middleware/rateLimit.js';
import { attachJobDir, cleanupJobDir, uploadStickerAssets } from '../middleware/upload.js';
import { normalizeWhatsAppPhone } from '../utils/phone.js';

function renderQrHtmlPage({ phase, connected, qrDataUrl, me }) {
  const title = connected ? 'WhatsApp Conectado' : 'Conectar WhatsApp — QR Code';
  const bodyContent = connected
    ? `<div class="badge ok">Conectado</div>
       <h1>Sessão ativa</h1>
       <p>Conectado como <strong>${escapeHtml(me?.name || me?.id || 'Aparelho vinculado')}</strong>.</p>
       <p><a class="btn" href="/">Voltar ao Estúdio</a></p>`
    : qrDataUrl
      ? `<div class="badge wait">Aguardando leitura</div>
         <h1>Escaneie o QR Code</h1>
         <p>No WhatsApp do celular, abra <strong>Aparelhos conectados &gt; Conectar aparelho</strong>.</p>
         <div class="qr-box"><img src="${qrDataUrl}" alt="QR Code do WhatsApp" width="280" height="280"></div>
         <p class="hint">Esta página atualiza automaticamente a cada 4 segundos. <a href="/">Ir ao Estúdio</a></p>`
      : `<div class="badge wait">Inicializando</div>
         <h1>Gerando QR Code...</h1>
         <p>Estado atual: <strong>${escapeHtml(phase)}</strong>. Aguarde alguns segundos.</p>
         <p class="hint">Atualizando automaticamente a cada 4 segundos. <a href="/">Ir ao Estúdio</a></p>`;

  const refreshTag = connected ? '' : '<meta http-equiv="refresh" content="4">';
  return `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  ${refreshTag}
  <title>${title}</title>
  <style>
    body{font-family:system-ui,-apple-system,sans-serif;background:#f6f5f1;color:#16191d;margin:0;min-height:100vh;display:grid;place-items:center;padding:24px}
    .card{background:#fff;border:1px solid #e4e1d8;border-radius:20px;padding:28px;max-width:400px;width:100%;text-align:center;box-shadow:0 12px 30px rgba(22,25,29,.06)}
    .badge{display:inline-block;padding:4px 12px;border-radius:999px;font-size:13px;font-weight:600;margin-bottom:12px}
    .badge.ok{background:#e3f5ec;color:#128c55}
    .badge.wait{background:#fef3c7;color:#92400e}
    h1{margin:0 0 8px;font-size:22px}
    p{margin:0 0 16px;color:#5a626e;font-size:14px;line-height:1.5}
    .qr-box{display:inline-block;padding:12px;border:1px solid #e4e1d8;border-radius:16px;background:#fff;margin-bottom:16px}
    .qr-box img{display:block;max-width:100%;height:auto}
    .btn{display:inline-block;background:#128c55;color:#fff;text-decoration:none;padding:10px 18px;border-radius:10px;font-weight:600;font-size:14px}
    .hint a{color:#128c55;font-weight:600}
  </style>
</head>
<body><main class="card">${bodyContent}</main></body>
</html>`;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function createApiRouter({ whatsapp, ffmpegStatus }) {
  const router = express.Router();

  router.get('/health', (_req, res) => {
    const waStatus = whatsapp.getStatus();
    res.json({
      ok: true,
      whatsapp: waStatus.phase,
      connected: waStatus.connected,
      ffmpeg: Boolean(ffmpegStatus?.ok)
    });
  });

  router.get('/auth/check', (req, res) => {
    res.json({
      ok: true,
      pinRequired: config.requireAccessPin,
      authenticated: isRequestAuthenticated(req)
    });
  });

  router.post('/auth/verify', pinVerifyLimiter, express.json({ limit: '4kb' }), (req, res) => {
    if (!config.requireAccessPin) {
      return res.json({ ok: true, pinRequired: false, authenticated: true });
    }
    const pin = typeof req.body?.pin === 'string' ? req.body.pin : '';
    if (!verifyPinValue(pin)) {
      return res.status(401).json({
        ok: false,
        code: 'INVALID_PIN',
        error: 'PIN incorreto.'
      });
    }
    setSessionCookie(req, res);
    return res.json({ ok: true, pinRequired: true, authenticated: true });
  });

  router.post('/auth/logout', (_req, res) => {
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  router.use(requireAccessPin);

  router.get('/status', (_req, res) => {
    const status = whatsapp.getStatus();
    res.json({
      ok: true,
      ...status,
      limits: {
        minDurationSec: config.minDurationSec,
        maxDurationSec: config.maxDurationSec,
        defaultDurationSec: config.defaultDurationSec,
        maxUploadMb: config.maxUploadMb
      }
    });
  });

  router.get('/qr', (req, res) => {
    const qrInfo = whatsapp.getQr();
    const wantsHtml = req.accepts(['html', 'json']) === 'html' && req.query.format !== 'json';
    if (wantsHtml) {
      return res.type('html').send(renderQrHtmlPage(qrInfo));
    }
    return res.json({ ok: true, ...qrInfo });
  });

  router.post('/whatsapp/reconnect', async (_req, res, next) => {
    try {
      await whatsapp.reconnect();
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  router.post('/whatsapp/logout', async (_req, res, next) => {
    try {
      await whatsapp.logout();
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/send-audio-sticker',
    sendStickerLimiter,
    attachJobDir,
    uploadStickerAssets,
    async (req, res, next) => {
      try {
        const visualFile = req.files?.visual?.[0];
        const audioFile = req.files?.audio?.[0];

        if (!visualFile) {
          const err = new Error('Envie um vídeo, GIF ou imagem para gerar a figurinha.');
          err.statusCode = 400;
          throw err;
        }

        const phoneInfo = normalizeWhatsAppPhone(req.body?.phone);
        const audioSource = String(req.body?.audioSource || 'video').trim();
        const fit = String(req.body?.fit || 'contain').trim();
        const cropX = req.body?.cropX !== undefined ? Number.parseFloat(req.body.cropX) : 50;
        const cropY = req.body?.cropY !== undefined ? Number.parseFloat(req.body.cropY) : 50;
        const startTime = Number.parseFloat(req.body?.startTime ?? '0') || 0;
        const audioStartTime = Number.parseFloat(req.body?.audioStartTime ?? '0') || 0;
        const duration = Number.parseFloat(
          req.body?.duration ?? String(config.defaultDurationSec)
        );
        const packName = String(req.body?.packName || '').trim().slice(0, 64);
        const packAuthor = String(req.body?.packAuthor || '').trim().slice(0, 64);

        const waStatus = whatsapp.getStatus();
        if (!waStatus.connected) {
          const err = new Error(
            'WhatsApp ainda não está conectado. Escaneie o QR Code antes de enviar.'
          );
          err.statusCode = 503;
          throw err;
        }

        const converted = await convertToAudioSticker({
          visualPath: visualFile.path,
          audioPath: audioFile?.path || null,
          audioSource,
          startTime,
          duration,
          audioStartTime,
          fit,
          cropX,
          cropY,
          packName,
          packAuthor,
          jobDir: req.jobDir
        });

        const sent = await whatsapp.sendAudioSticker({
          phone: phoneInfo.normalized,
          webpBuffer: converted.webpBuffer,
          oggBuffer: converted.oggBuffer,
          durationSec: converted.metrics.durationSec,
          isAnimated: converted.metrics.animated,
          waveform: converted.waveform
        });

        return res.json({
          ok: true,
          messageId: sent.messageId,
          recipientJid: sent.recipientJid,
          recipientPhone: phoneInfo.formatted,
          normalizedPhone: phoneInfo.normalized,
          metrics: converted.metrics,
          wireCheck: sent.wireCheck,
          mobileNote:
            'Enviado! O WhatsApp Web costuma não reproduzir áudio de figurinhas — abra a figurinha no app mobile (Android/iOS) para validar o som.'
        });
      } catch (err) {
        return next(err);
      } finally {
        await cleanupJobDir(req.jobDir);
      }
    }
  );

  return router;
}
