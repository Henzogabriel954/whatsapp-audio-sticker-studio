import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(crypto.scrypt);
const SCRYPT_PREFIX = 'scrypt$';
const KEY_LENGTH = 64;

export function validatePasswordStrength(password) {
  if (typeof password !== 'string') {
    return { valid: false, error: 'Informe uma senha válida.' };
  }
  if (password.length < 6) {
    return { valid: false, error: 'A senha deve ter pelo menos 6 caracteres.' };
  }
  if (password.length > 128) {
    return { valid: false, error: 'A senha deve ter no máximo 128 caracteres.' };
  }
  return { valid: true };
}

export async function hashPassword(password) {
  const check = validatePasswordStrength(password);
  if (!check.valid) {
    throw new Error(check.error);
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = await scryptAsync(password, salt, KEY_LENGTH);
  return `${SCRYPT_PREFIX}${salt}$${Buffer.from(derived).toString('hex')}`;
}

export async function verifyPassword(password, storedHash) {
  if (typeof password !== 'string' || typeof storedHash !== 'string') {
    return false;
  }
  if (!storedHash.startsWith(SCRYPT_PREFIX)) {
    return false;
  }
  const parts = storedHash.slice(SCRYPT_PREFIX.length).split('$');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex || expectedHex.length % 2 !== 0) return false;

  try {
    const expectedBuf = Buffer.from(expectedHex, 'hex');
    const derived = Buffer.from(await scryptAsync(password, salt, expectedBuf.length));
    if (derived.length !== expectedBuf.length) return false;
    return crypto.timingSafeEqual(derived, expectedBuf);
  } catch {
    return false;
  }
}

export function hashSha256Hex(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

export function constantTimeMatch(a, b) {
  const bufA = crypto.createHash('sha256').update(String(a)).digest();
  const bufB = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(bufA, bufB);
}

function signPayload(payloadB64, secret) {
  return crypto.createHmac('sha256', secret).update(payloadB64).digest('base64url');
}

export function createSignedToken({ scope, sub, tokenVersion = 1, maxAgeSec, secret }) {
  if (!secret) {
    throw new Error('Segredo de assinatura ausente.');
  }
  const expiresAt = Date.now() + maxAgeSec * 1000;
  const payload = {
    scope,
    sub: String(sub),
    tv: Number(tokenVersion) || 1,
    exp: expiresAt,
    n: crypto.randomBytes(8).toString('hex')
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${payloadB64}.${signPayload(payloadB64, secret)}`;
}

export function verifySignedToken(token, { scope, secret }) {
  if (!token || typeof token !== 'string' || !secret) return null;
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0) return null;
  const payloadB64 = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  const expectedSig = signPayload(payloadB64, secret);
  const bufSig = Buffer.from(sig);
  const bufExpected = Buffer.from(expectedSig);
  if (bufSig.length !== bufExpected.length || !crypto.timingSafeEqual(bufSig, bufExpected)) {
    return null;
  }
  try {
    const decoded = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (!decoded || decoded.scope !== scope) return null;
    if (Number(decoded.exp) <= Date.now()) return null;
    return decoded;
  } catch {
    return null;
  }
}

export function parseCookies(cookieHeader = '') {
  const cookies = Object.create(null);
  for (const part of String(cookieHeader).split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(rawVal);
    } catch {
      cookies[key] = rawVal;
    }
  }
  return cookies;
}

export function buildSetCookieHeader({
  name,
  value,
  maxAgeSec,
  secure = false,
  path = '/',
  sameSite = 'Strict'
}) {
  const attrs = [
    `${name}=${encodeURIComponent(value)}`,
    `Path=${path}`,
    'HttpOnly',
    `SameSite=${sameSite}`,
    `Max-Age=${maxAgeSec}`
  ];
  if (secure) {
    attrs.push('Secure');
  }
  return attrs.join('; ');
}
