import path from 'node:path';

function parseInteger(value, fallback, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (value === undefined || value === '') return fallback;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    throw new Error(`Variável de ambiente numérica inválida: "${value}"`);
  }
  return parsed;
}

function parseFloatRange(value, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (value === undefined || value === '') return fallback;
  const parsed = Number.parseFloat(String(value));
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    throw new Error(`Variável de ambiente decimal inválida: "${value}"`);
  }
  return parsed;
}

function parseTrustProxy(value) {
  if (value === undefined || value === '') return 1;
  if (value === 'true') return true;
  if (value === 'false') return false;
  const asNum = Number.parseInt(value, 10);
  return Number.isFinite(asNum) ? asNum : value;
}

const ALLOWED_VERIFICATION_MODES = new Set(['buttons', 'text', 'poll']);

function parseVerificationMode(value) {
  if (value === undefined || value === '') return 'text';
  const normalized = String(value).trim().toLowerCase();
  if (!ALLOWED_VERIFICATION_MODES.has(normalized)) {
    throw new Error(
      `VERIFICATION_MESSAGE_MODE inválido: "${value}". Use buttons, text ou poll.`
    );
  }
  return normalized;
}

export function loadConfig(env = process.env) {
  const adminEmail = String(env.ADMIN_EMAIL ?? '').trim().toLowerCase();
  const adminPassword = String(env.ADMIN_PASSWORD ?? '');
  const requireAdminAuthRaw = String(env.REQUIRE_ADMIN_AUTH ?? '').trim();
  const requireAdminAuth = requireAdminAuthRaw
    ? requireAdminAuthRaw.toLowerCase() === 'true'
    : Boolean(adminEmail || adminPassword);

  if (requireAdminAuth && (!adminEmail || !adminPassword)) {
    throw new Error(
      'REQUIRE_ADMIN_AUTH=true exige que ADMIN_EMAIL e ADMIN_PASSWORD estejam definidos.'
    );
  }

  const minDurationSec = parseFloatRange(env.MIN_DURATION_SEC, 0.5, { min: 0.2, max: 5 });
  const maxDurationSec = parseFloatRange(env.MAX_DURATION_SEC, 10, { min: minDurationSec, max: 15 });
  const defaultDurationSec = parseFloatRange(env.DEFAULT_DURATION_SEC, 5, {
    min: minDurationSec,
    max: maxDurationSec
  });
  const maxUploadMb = parseInteger(env.MAX_UPLOAD_MB, 25, { min: 1, max: 100 });
  const timezone = String(env.TZ_QUOTA || env.TZ || 'America/Sao_Paulo').trim() || 'America/Sao_Paulo';

  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date());
  } catch {
    throw new Error(`Timezone inválido para cota diária: "${timezone}"`);
  }

  return Object.freeze({
    nodeEnv: env.NODE_ENV || 'development',
    port: parseInteger(env.PORT, 3000, { min: 1, max: 65535 }),
    adminPort: parseInteger(env.ADMIN_PORT, 3001, { min: 1, max: 65535 }),
    host: env.HOST || '0.0.0.0',
    trustProxy: parseTrustProxy(env.TRUST_PROXY),
    authDir: path.resolve(env.AUTH_DIR || './auth'),
    tmpDir: path.resolve(env.TMP_DIR || './tmp'),
    dataDir: path.resolve(env.DATA_DIR || './data'),
    minDurationSec,
    maxDurationSec,
    defaultDurationSec,
    maxUploadMb,
    maxUploadBytes: maxUploadMb * 1024 * 1024,
    maxWebpBytes: 495 * 1024,
    rateLimitWindowMs: parseInteger(env.RATE_LIMIT_WINDOW_MS, 600_000, { min: 1000 }),
    rateLimitMax: parseInteger(env.RATE_LIMIT_MAX, 10, { min: 1, max: 1000 }),
    defaultDailyLimit: parseInteger(env.DEFAULT_DAILY_LIMIT, 2, { min: 1, max: 1000 }),
    timezone,
    registrationTtlMs: parseInteger(env.REGISTRATION_TTL_MS, 10 * 60 * 1000, { min: 30_000 }),
    phoneCooldownMs: parseInteger(env.PHONE_COOLDOWN_MS, 60 * 1000, { min: 5_000 }),
    phoneRejectionBlockMs: parseInteger(env.PHONE_REJECTION_BLOCK_MS, 30 * 60 * 1000, { min: 60_000 }),
    verificationMessageMode: parseVerificationMode(env.VERIFICATION_MESSAGE_MODE),
    sessionSecret: String(env.SESSION_SECRET ?? '').trim(),
    requireAdminAuth,
    adminEmail,
    adminPassword
  });
}

export const config = loadConfig();
