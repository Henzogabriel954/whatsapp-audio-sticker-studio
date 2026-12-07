import crypto from 'node:crypto';
import { config } from '../config/env.js';

const COOKIE_NAME = 'studio_pin_session';
const SESSION_MAX_AGE_SEC = 12 * 60 * 60;

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest();
}

function getSigningSecret() {
  return crypto
    .createHmac('sha256', 'audio-sticker-studio-session-v1')
    .update(config.accessPin || 'open-mode')
    .digest();
}

function signToken(payloadB64) {
  return crypto
    .createHmac('sha256', getSigningSecret())
    .update(payloadB64)
    .digest('base64url');
}

function constantTimeMatch(a, b) {
  const bufA = sha256(a);
  const bufB = sha256(b);
  return crypto.timingSafeEqual(bufA, bufB);
}

export function verifyPinValue(candidate) {
  if (!config.requireAccessPin) return true;
  if (typeof candidate !== 'string' || !candidate.trim()) return false;
  return constantTimeMatch(candidate.trim(), config.accessPin);
}

function parseCookies(cookieHeader = '') {
  const cookies = Object.create(null);
  for (const part of String(cookieHeader).split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) cookies[key] = decodeURIComponent(val);
  }
  return cookies;
}

export function createSessionToken() {
  const expiresAt = Date.now() + SESSION_MAX_AGE_SEC * 1000;
  const nonce = crypto.randomBytes(8).toString('hex');
  const payload = Buffer.from(JSON.stringify({ exp: expiresAt, n: nonce })).toString('base64url');
  return `${payload}.${signToken(payload)}`;
}

export function isValidSessionToken(token) {
  if (!token || typeof token !== 'string') return false;
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0) return false;
  const payload = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  const expectedSig = signToken(payload);
  const bufSig = Buffer.from(sig);
  const bufExpected = Buffer.from(expectedSig);
  if (bufSig.length !== bufExpected.length || !crypto.timingSafeEqual(bufSig, bufExpected)) {
    return false;
  }
  try {
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return Number(decoded.exp) > Date.now();
  } catch {
    return false;
  }
}

export function isRequestAuthenticated(req) {
  if (!config.requireAccessPin) return true;
  const headerPin = req.get('x-access-pin');
  if (headerPin && verifyPinValue(headerPin)) {
    return true;
  }
  const cookies = parseCookies(req.get('cookie'));
  return isValidSessionToken(cookies[COOKIE_NAME]);
}

export function setSessionCookie(req, res) {
  const token = createSessionToken();
  const isHttps = req.secure || req.get('x-forwarded-proto') === 'https';
  const attrs = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${SESSION_MAX_AGE_SEC}`
  ];
  if (isHttps) {
    attrs.push('Secure');
  }
  res.setHeader('Set-Cookie', attrs.join('; '));
}

export function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`);
}

export function requireAccessPin(req, res, next) {
  if (isRequestAuthenticated(req)) {
    return next();
  }
  if (req.path === '/qr' && req.accepts(['html', 'json']) === 'html' && req.query.format !== 'json') {
    return res.status(401).type('html').send(`<!doctype html>
<html lang="pt-BR">
<head><meta charset="utf-8"><title>PIN necessário</title><style>body{font-family:system-ui,sans-serif;background:#f6f5f1;color:#16191d;display:grid;place-items:center;min-height:100vh;margin:0;padding:24px}.card{background:#fff;border:1px solid #e4e1d8;border-radius:16px;padding:24px;max-width:420px}a{color:#128c55;font-weight:600}</style></head>
<body><div class="card"><h1>Acesso protegido por PIN</h1><p>Faça login na tela principal para visualizar o QR Code desta instância.</p><p><a href="/">Ir para o Audio Sticker Studio</a></p></div></body>
</html>`);
  }
  return res.status(401).json({
    ok: false,
    code: 'PIN_REQUIRED',
    error: 'PIN de acesso obrigatório ou sessão expirada.'
  });
}
