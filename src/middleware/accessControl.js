import crypto from 'node:crypto';
import { config } from '../config/env.js';
import {
  buildSetCookieHeader,
  constantTimeMatch,
  createSignedToken,
  parseCookies,
  verifySignedToken
} from '../utils/password.js';

export const ADMIN_COOKIE_NAME = 'studio_admin_session';
export const USER_COOKIE_NAME = 'studio_user_session';

const ADMIN_SESSION_MAX_AGE_SEC = 12 * 60 * 60;
const USER_SESSION_MAX_AGE_SEC = 7 * 24 * 60 * 60;

function getAdminSigningSecret() {
  const baseSecret = config.sessionSecret || `${config.adminEmail}:${config.adminPassword}` || 'open-admin-mode';
  return crypto
    .createHmac('sha256', 'audio-sticker-studio-admin-session-v1')
    .update(baseSecret)
    .digest('hex');
}

function isHttpsRequest(req) {
  return Boolean(req.secure || req.get('x-forwarded-proto') === 'https');
}

export function verifyAdminCredentials(email, password) {
  if (!config.requireAdminAuth) return true;
  if (typeof email !== 'string' || typeof password !== 'string') return false;
  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail || !password) return false;
  return (
    constantTimeMatch(normalizedEmail, config.adminEmail) &&
    constantTimeMatch(password, config.adminPassword)
  );
}

export function isAdminAuthenticated(req) {
  if (!config.requireAdminAuth) return true;
  const cookies = parseCookies(req.get('cookie'));
  const decoded = verifySignedToken(cookies[ADMIN_COOKIE_NAME], {
    scope: 'admin',
    secret: getAdminSigningSecret()
  });
  return Boolean(decoded);
}

export function setAdminSessionCookie(req, res, email = config.adminEmail) {
  const token = createSignedToken({
    scope: 'admin',
    sub: email || 'admin',
    maxAgeSec: ADMIN_SESSION_MAX_AGE_SEC,
    secret: getAdminSigningSecret()
  });
  res.append(
    'Set-Cookie',
    buildSetCookieHeader({
      name: ADMIN_COOKIE_NAME,
      value: token,
      maxAgeSec: ADMIN_SESSION_MAX_AGE_SEC,
      secure: isHttpsRequest(req)
    })
  );
}

export function clearAdminSessionCookie(req, res) {
  res.append(
    'Set-Cookie',
    buildSetCookieHeader({
      name: ADMIN_COOKIE_NAME,
      value: '',
      maxAgeSec: 0,
      secure: isHttpsRequest(req)
    })
  );
}

export function requireAdminAuth(req, res, next) {
  if (isAdminAuthenticated(req)) {
    next();
    return;
  }
  res.status(401).json({
    ok: false,
    code: 'ADMIN_AUTH_REQUIRED',
    error: 'Informe e-mail e senha de administrador para acessar o painel.'
  });
}

export function setUserSessionCookie(req, res, { accountId, tokenVersion = 1, secret }) {
  const token = createSignedToken({
    scope: 'user',
    sub: accountId,
    tokenVersion,
    maxAgeSec: USER_SESSION_MAX_AGE_SEC,
    secret
  });
  res.append(
    'Set-Cookie',
    buildSetCookieHeader({
      name: USER_COOKIE_NAME,
      value: token,
      maxAgeSec: USER_SESSION_MAX_AGE_SEC,
      secure: isHttpsRequest(req)
    })
  );
}

export function clearUserSessionCookie(req, res) {
  res.append(
    'Set-Cookie',
    buildSetCookieHeader({
      name: USER_COOKIE_NAME,
      value: '',
      maxAgeSec: 0,
      secure: isHttpsRequest(req)
    })
  );
}

export function getAuthenticatedAccount(req, store) {
  const cookies = parseCookies(req.get('cookie'));
  const token = cookies[USER_COOKIE_NAME];
  if (!token) return null;
  const decoded = verifySignedToken(token, {
    scope: 'user',
    secret: store.getSessionSecret()
  });
  if (!decoded) return null;
  return store.validateTokenAccount(decoded);
}

export function requireUserAuth(store) {
  return (req, res, next) => {
    const account = getAuthenticatedAccount(req, store);
    if (!account) {
      res.status(401).json({
        ok: false,
        code: 'ACCOUNT_AUTH_REQUIRED',
        error: 'Entre ou crie uma conta verificada no WhatsApp antes de gerar figurinhas.'
      });
      return;
    }
    req.userAccount = account;
    next();
  };
}
