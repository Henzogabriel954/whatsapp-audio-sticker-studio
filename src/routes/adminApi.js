import express from 'express';
import { config } from '../config/env.js';
import {
  clearAdminSessionCookie,
  isAdminAuthenticated,
  requireAdminAuth,
  setAdminSessionCookie,
  verifyPinValue
} from '../middleware/accessControl.js';
import { pinVerifyLimiter } from '../middleware/rateLimit.js';

export function createAdminApiRouter({ whatsapp, ffmpegStatus, store }) {
  const router = express.Router();

  router.get('/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'admin',
      ffmpeg: ffmpegStatus.ok,
      whatsappConnected: whatsapp.getStatus().connected
    });
  });

  router.get('/auth/check', (req, res) => {
    res.json({
      ok: true,
      pinRequired: config.requireAccessPin,
      authenticated: isAdminAuthenticated(req)
    });
  });

  router.post('/auth/verify', pinVerifyLimiter, express.json(), (req, res) => {
    if (!config.requireAccessPin) {
      res.json({ ok: true, authenticated: true });
      return;
    }

    const pin = String(req.body?.pin ?? '');
    if (!verifyPinValue(pin)) {
      res.status(401).json({
        ok: false,
        code: 'INVALID_PIN',
        error: 'PIN administrativo incorreto.'
      });
      return;
    }

    setAdminSessionCookie(req, res);
    res.json({ ok: true, authenticated: true });
  });

  router.post('/auth/logout', (req, res) => {
    clearAdminSessionCookie(req, res);
    res.json({ ok: true });
  });

  router.use(requireAdminAuth);

  router.get('/status', (_req, res) => {
    res.json({
      ok: true,
      whatsapp: whatsapp.getStatus(),
      ffmpeg: ffmpegStatus
    });
  });

  router.get('/qr', (_req, res) => {
    res.json({
      ok: true,
      ...whatsapp.getQr()
    });
  });

  router.post('/whatsapp/reconnect', async (_req, res, next) => {
    try {
      await whatsapp.reconnect();
      res.json({
        ok: true,
        whatsapp: whatsapp.getStatus()
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/whatsapp/logout', async (_req, res, next) => {
    try {
      await whatsapp.logout();
      res.json({
        ok: true,
        whatsapp: whatsapp.getStatus()
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/overview', (_req, res) => {
    res.json({
      ok: true,
      whatsapp: whatsapp.getStatus(),
      ffmpeg: ffmpegStatus,
      ...store.getOverview()
    });
  });

  router.patch('/accounts/:id', express.json(), async (req, res, next) => {
    try {
      const account = await store.updateAccount(req.params.id, {
        status: req.body?.status,
        dailyLimit: req.body?.dailyLimit
      });
      res.json({ ok: true, account });
    } catch (err) {
      next(err);
    }
  });

  router.post('/accounts/:id/reset-quota', async (req, res, next) => {
    try {
      const account = await store.resetAccountTodayQuota(req.params.id);
      res.json({ ok: true, account });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/accounts/:id', async (req, res, next) => {
    try {
      const result = await store.deleteAccount(req.params.id);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/pending/:id/cancel', async (req, res, next) => {
    try {
      const pending = await store.cancelPendingRegistration(req.params.id);
      res.json({ ok: true, pending });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
