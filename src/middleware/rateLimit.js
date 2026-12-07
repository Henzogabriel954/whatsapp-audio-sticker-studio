import rateLimit from 'express-rate-limit';
import { config } from '../config/env.js';

export const sendStickerLimiter = rateLimit({
  windowMs: config.rateLimitWindowMs,
  limit: config.rateLimitMax,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: {
    ok: false,
    code: 'RATE_LIMITED',
    error: 'Muitos envios seguidos deste IP. Aguarde alguns minutos antes de enviar novas figurinhas.'
  }
});

export const pinVerifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 12,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: {
    ok: false,
    code: 'RATE_LIMITED',
    error: 'Muitas tentativas de PIN incorreto. Aguarde 15 minutos.'
  }
});
