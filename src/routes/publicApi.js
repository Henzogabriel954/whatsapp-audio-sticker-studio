import express from 'express';
import { config } from '../config/env.js';
import { convertToAudioSticker } from '../media/converter.js';
import {
  clearUserSessionCookie,
  getAuthenticatedAccount,
  requireUserAuth,
  setUserSessionCookie
} from '../middleware/accessControl.js';
import {
  loginLimiter,
  registerLimiter,
  sendStickerLimiter
} from '../middleware/rateLimit.js';
import { attachJobDir, cleanupJobDir, uploadStickerAssets } from '../middleware/upload.js';
import { hashPassword, validatePasswordStrength } from '../utils/password.js';
import { normalizeWhatsAppPhone } from '../utils/phone.js';
import { POLL_NO_OPTION, POLL_YES_OPTION } from '../whatsapp/poll.js';

function createHttpError(message, statusCode = 400, code = 'BAD_REQUEST') {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  return err;
}

export function createPublicApiRouter({ whatsapp, ffmpegStatus, store }) {
  const router = express.Router();

  router.get('/health', (_req, res) => {
    const wa = whatsapp.getStatus();
    res.json({
      ok: true,
      ffmpeg: ffmpegStatus.ok,
      whatsappConnected: wa.connected,
      whatsappPhase: wa.phase
    });
  });

  router.get('/config', (_req, res) => {
    res.json({
      ok: true,
      minDurationSec: config.minDurationSec,
      maxDurationSec: config.maxDurationSec,
      defaultDurationSec: config.defaultDurationSec,
      maxUploadMb: config.maxUploadMb,
      defaultDailyLimit: config.defaultDailyLimit,
      timezone: config.timezone,
      verificationMode: config.verificationMessageMode,
      pollYesOption: POLL_YES_OPTION,
      pollNoOption: POLL_NO_OPTION
    });
  });

  router.get('/auth/me', (req, res) => {
    const wa = whatsapp.getStatus();
    const account = getAuthenticatedAccount(req, store);
    res.json({
      ok: true,
      authenticated: Boolean(account),
      account,
      whatsapp: {
        connected: wa.connected,
        phase: wa.phase
      }
    });
  });

  router.post('/accounts/register-start', registerLimiter, express.json(), async (req, res, next) => {
    try {
      const name = String(req.body?.name ?? '').trim();
      if (name.length < 2 || name.length > 60) {
        throw createHttpError('Informe um nome entre 2 e 60 caracteres.', 400, 'INVALID_NAME');
      }

      const phoneInfo = normalizeWhatsAppPhone(req.body?.phone);
      const password = String(req.body?.password ?? '');
      const pwCheck = validatePasswordStrength(password);
      if (!pwCheck.valid) {
        throw createHttpError(pwCheck.error, 400, 'INVALID_PASSWORD');
      }

      if (!whatsapp.getStatus().connected) {
        throw createHttpError(
          'O bot do WhatsApp está desconectado no momento. Avise o administrador para gerar um novo QR Code.',
          503,
          'WHATSAPP_DISCONNECTED'
        );
      }

      store.checkRegistrationEligibility(phoneInfo.normalized);
      const passwordHash = await hashPassword(password);

      const ttlMinutes = Math.max(1, Math.round(config.registrationTtlMs / 60_000));
      const pendingId = store.generatePendingId();
      const promptMeta = await whatsapp.sendVerificationPrompt({
        pendingId,
        phone: phoneInfo.normalized,
        name,
        formattedPhone: phoneInfo.formatted,
        ttlMinutes,
        mode: config.verificationMessageMode
      });

      const created = await store.startPendingRegistration({
        pendingId,
        name,
        phone: phoneInfo.normalized,
        formattedPhone: phoneInfo.formatted,
        jid: promptMeta.recipientJid,
        passwordHash,
        verificationMode: promptMeta.verificationMode,
        verificationMsgId: promptMeta.verificationMsgId,
        pollMsgId: promptMeta.pollMsgId,
        pollCreatorJid: promptMeta.pollCreatorJid,
        pollEncKeyB64: promptMeta.pollEncKeyB64
      });

      res.status(201).json({
        ok: true,
        pending: created.pending,
        claimToken: created.claimToken,
        pollYesOption: POLL_YES_OPTION,
        pollNoOption: POLL_NO_OPTION
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/accounts/register-status/:pendingId', async (req, res, next) => {
    try {
      const claimToken = String(req.query?.token || req.get('x-claim-token') || '');
      const pending = await store.getPendingRegistrationStatus(req.params.pendingId, claimToken);
      res.json({
        ok: true,
        pending
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/accounts/register-claim', express.json(), async (req, res, next) => {
    try {
      const pendingId = String(req.body?.pendingId ?? '').trim();
      const claimToken = String(req.body?.claimToken ?? '').trim();
      const claimed = await store.claimVerifiedRegistration(pendingId, claimToken);

      setUserSessionCookie(req, res, {
        accountId: claimed.account.id,
        tokenVersion: claimed.tokenVersion,
        secret: store.getSessionSecret()
      });

      res.json({
        ok: true,
        account: claimed.account
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/accounts/login', loginLimiter, express.json(), async (req, res, next) => {
    try {
      const phoneInfo = normalizeWhatsAppPhone(req.body?.phone);
      const password = String(req.body?.password ?? '');
      if (!password) {
        throw createHttpError('Informe sua senha.', 400, 'MISSING_PASSWORD');
      }

      const authResult = await store.authenticateAccount({
        phone: phoneInfo.normalized,
        password
      });

      setUserSessionCookie(req, res, {
        accountId: authResult.account.id,
        tokenVersion: authResult.tokenVersion,
        secret: store.getSessionSecret()
      });

      res.json({
        ok: true,
        account: authResult.account
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/accounts/logout', (req, res) => {
    clearUserSessionCookie(req, res);
    res.json({ ok: true });
  });

  router.post(
    '/send-audio-sticker',
    requireUserAuth(store),
    sendStickerLimiter,
    attachJobDir,
    uploadStickerAssets,
    async (req, res, next) => {
      let reservationId = null;
      const account = req.userAccount;

      try {
        const visualFile = req.files?.visual?.[0];
        const audioFile = req.files?.audio?.[0];

        if (!visualFile) {
          throw createHttpError(
            'Envie um vídeo, GIF ou imagem para gerar a figurinha.',
            400,
            'MISSING_VISUAL'
          );
        }

        const waStatus = whatsapp.getStatus();
        if (!waStatus.connected) {
          throw createHttpError(
            'WhatsApp está desconectado no momento. Avise o administrador.',
            503,
            'WHATSAPP_DISCONNECTED'
          );
        }

        const audioSource = String(req.body?.audioSource || 'video').trim();
        const fit = String(req.body?.fit || 'contain').trim();
        const cropX = req.body?.cropX !== undefined ? Number.parseFloat(req.body.cropX) : 50;
        const cropY = req.body?.cropY !== undefined ? Number.parseFloat(req.body.cropY) : 50;
        const zoom = req.body?.zoom !== undefined ? Number.parseFloat(req.body.zoom) : 1;
        const startTime = Number.parseFloat(req.body?.startTime ?? '0') || 0;
        const audioStartTime = Number.parseFloat(req.body?.audioStartTime ?? '0') || 0;
        const duration = Number.parseFloat(
          req.body?.duration ?? String(config.defaultDurationSec)
        );
        const packName = String(req.body?.packName || '').trim().slice(0, 64);
        const packAuthor = String(req.body?.packAuthor || '').trim().slice(0, 64);

        const reserved = await store.reserveStickerQuota(account.id);
        reservationId = reserved.reservationId;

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
          zoom,
          packName,
          packAuthor,
          jobDir: req.jobDir
        });

        // Destination is locked strictly to the verified account's WhatsApp number/JID
        const sent = await whatsapp.sendAudioSticker({
          phone: account.phone,
          jid: account.jid,
          webpBuffer: converted.webpBuffer,
          oggBuffer: converted.oggBuffer,
          durationSec: converted.metrics.durationSec,
          isAnimated: converted.metrics.animated,
          waveform: converted.waveform
        });

        const updatedAccount = await store.commitStickerQuota(
          account.id,
          reservationId,
          `Enviado para ${account.formattedPhone} (${converted.metrics.durationSec}s)`
        );
        reservationId = null;

        return res.json({
          ok: true,
          messageId: sent.messageId,
          recipientJid: sent.recipientJid,
          recipientPhone: account.formattedPhone,
          normalizedPhone: account.phone,
          account: updatedAccount,
          metrics: converted.metrics,
          wireCheck: sent.wireCheck,
          mobileNote:
            'Enviado! O WhatsApp Web costuma não reproduzir áudio de figurinhas — abra a figurinha no app mobile (Android/iOS) para validar o som.'
        });
      } catch (err) {
        if (reservationId) {
          await store.releaseStickerQuota(account.id, reservationId).catch(() => {});
        }
        return next(err);
      } finally {
        await cleanupJobDir(req.jobDir);
      }
    }
  );

  return router;
}
