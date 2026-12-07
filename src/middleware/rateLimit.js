import rateLimit from 'express-rate-limit';
import { config } from '../config/env.js';

function createLimiter({ windowMs, limit, code, error }) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: {
      ok: false,
      code,
      error
    }
  });
}

export const sendStickerLimiter = createLimiter({
  windowMs: config.rateLimitWindowMs,
  limit: config.rateLimitMax,
  code: 'RATE_LIMITED',
  error: 'Muitos envios seguidos deste IP. Aguarde alguns minutos antes de enviar novas figurinhas.'
});

export const adminLoginLimiter = createLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 12,
  code: 'RATE_LIMITED',
  error: 'Muitas tentativas de login administrativo incorretas. Aguarde 15 minutos.'
});

export const registerLimiter = createLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 12,
  code: 'RATE_LIMITED',
  error: 'Muitas solicitações de cadastro seguidas deste IP. Aguarde alguns minutos.'
});

export const loginLimiter = createLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 25,
  code: 'RATE_LIMITED',
  error: 'Muitas tentativas de login seguidas. Aguarde alguns minutos.'
});
