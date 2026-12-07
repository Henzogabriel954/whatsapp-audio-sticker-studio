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
  const parsed = parseFloat(String(value));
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

export function loadConfig(env = process.env) {
  const requireAccessPin = String(env.REQUIRE_ACCESS_PIN ?? 'false').toLowerCase() === 'true';
  const accessPin = String(env.ACCESS_PIN ?? '').trim();

  if (requireAccessPin && !accessPin) {
    throw new Error(
      'REQUIRE_ACCESS_PIN=true exige que ACCESS_PIN esteja definido com um valor não vazio.'
    );
  }

  const minDurationSec = parseFloatRange(env.MIN_DURATION_SEC, 0.5, { min: 0.2, max: 5 });
  const maxDurationSec = parseFloatRange(env.MAX_DURATION_SEC, 10, { min: minDurationSec, max: 15 });
  const defaultDurationSec = parseFloatRange(env.DEFAULT_DURATION_SEC, 5, {
    min: minDurationSec,
    max: maxDurationSec
  });
  const maxUploadMb = parseInteger(env.MAX_UPLOAD_MB, 25, { min: 1, max: 100 });

  return Object.freeze({
    nodeEnv: env.NODE_ENV || 'development',
    port: parseInteger(env.PORT, 3000, { min: 1, max: 65535 }),
    host: env.HOST || '0.0.0.0',
    trustProxy: parseTrustProxy(env.TRUST_PROXY),
    authDir: path.resolve(env.AUTH_DIR || './auth'),
    tmpDir: path.resolve(env.TMP_DIR || './tmp'),
    minDurationSec,
    maxDurationSec,
    defaultDurationSec,
    maxUploadMb,
    maxUploadBytes: maxUploadMb * 1024 * 1024,
    maxWebpBytes: 495 * 1024,
    rateLimitWindowMs: parseInteger(env.RATE_LIMIT_WINDOW_MS, 600_000, { min: 1000 }),
    rateLimitMax: parseInteger(env.RATE_LIMIT_MAX, 10, { min: 1, max: 1000 }),
    requireAccessPin,
    accessPin
  });
}

export const config = loadConfig();
