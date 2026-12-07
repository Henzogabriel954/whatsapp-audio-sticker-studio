import express from 'express';
import { config } from '../config/env.js';
import {
  clearAdminSessionCookie,
  isAdminAuthenticated,
  requireAdminAuth,
  setAdminSessionCookie,
  verifyAdminCredentials
} from '../middleware/accessControl.js';
import { adminLoginLimiter } from '../middleware/rateLimit.js';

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
    const authenticated = isAdminAuthenticated(req);
    res.json({
      ok: true,
      authRequired: config.requireAdminAuth,
      authenticated,
      adminEmail: authenticated && config.requireAdminAuth ? config.adminEmail : null
    });
  });

  router.post('/auth/login', adminLoginLimiter, express.json(), (req, res) => {
    if (!config.requireAdminAuth) {
      res.json({ ok: true, authenticated: true });
      return;
    }

    const email = String(req.body?.email ?? '');
    const password = String(req.body?.password ?? '');
    if (!verifyAdminCredentials(email, password)) {
      res.status(401).json({
        ok: false,
        code: 'INVALID_ADMIN_CREDENTIALS',
        error: 'E-mail ou senha administrativos incorretos.'
      });
      return;
    }

    setAdminSessionCookie(req, res, config.adminEmail);
    res.json({ ok: true, authenticated: true, adminEmail: config.adminEmail });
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
