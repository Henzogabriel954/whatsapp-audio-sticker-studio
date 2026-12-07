import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { constantTimeMatch, hashSha256Hex, verifyPassword } from '../utils/password.js';

const STORE_FILENAME = 'store.json';
const SESSION_SECRET_FILENAME = '.session-secret';
const MAX_AUDIT_LOGS = 300;
const STALE_PENDING_GRACE_MS = 24 * 60 * 60 * 1000;

export class StoreError extends Error {
  constructor(message, { status = 400, code = 'STORE_ERROR', details = null } = {}) {
    super(message);
    this.name = 'StoreError';
    this.status = status;
    this.statusCode = status;
    this.code = code;
    this.details = details;
  }
}

function createEmptyState() {
  return {
    version: 1,
    accounts: {},
    phoneToAccountId: {},
    pendingRegistrations: {},
    phoneBlocks: {},
    auditLogs: []
  };
}

export function formatDateKey(ts = Date.now(), timezone = 'America/Sao_Paulo') {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date(ts));
}

function normalizeStoreShape(raw) {
  const empty = createEmptyState();
  if (!raw || typeof raw !== 'object') return empty;
  return {
    version: 1,
    accounts: raw.accounts && typeof raw.accounts === 'object' ? raw.accounts : {},
    phoneToAccountId:
      raw.phoneToAccountId && typeof raw.phoneToAccountId === 'object' ? raw.phoneToAccountId : {},
    pendingRegistrations:
      raw.pendingRegistrations && typeof raw.pendingRegistrations === 'object'
        ? raw.pendingRegistrations
        : {},
    phoneBlocks: raw.phoneBlocks && typeof raw.phoneBlocks === 'object' ? raw.phoneBlocks : {},
    auditLogs: Array.isArray(raw.auditLogs) ? raw.auditLogs : []
  };
}

export function createStore({
  dataDir,
  envSessionSecret = '',
  defaultDailyLimit = 2,
  timezone = 'America/Sao_Paulo',
  registrationTtlMs = 10 * 60 * 1000,
  phoneCooldownMs = 60 * 1000,
  phoneRejectionBlockMs = 30 * 60 * 1000,
  nowFn = () => Date.now()
} = {}) {
  const resolvedDataDir = path.resolve(dataDir || './data');
  const storePath = path.join(resolvedDataDir, STORE_FILENAME);
  const secretPath = path.join(resolvedDataDir, SESSION_SECRET_FILENAME);

  let state = createEmptyState();
  let sessionSecret = String(envSessionSecret || '').trim();
  let initialized = false;
  let queue = Promise.resolve();

  function withLock(task) {
    const run = queue.then(() => task());
    queue = run.catch(() => {});
    return run;
  }

  function getDateKey(ts = nowFn()) {
    return formatDateKey(ts, timezone);
  }

  function getEffectiveLimit(account) {
    if (
      account &&
      account.dailyLimit !== null &&
      account.dailyLimit !== undefined &&
      Number.isInteger(account.dailyLimit) &&
      account.dailyLimit >= 0
    ) {
      return account.dailyLimit;
    }
    return defaultDailyLimit;
  }

  function syncAccountUsageDay(account, now = nowFn()) {
    const today = getDateKey(now);
    if (!account.usage || account.usage.date !== today) {
      account.usage = {
        date: today,
        count: 0,
        activeIds: []
      };
    } else if (!Array.isArray(account.usage.activeIds)) {
      account.usage.activeIds = [];
    }
    return account.usage;
  }

  function appendAuditLog({ type, accountId = null, phone = null, detail = '' }) {
    state.auditLogs.unshift({
      id: `log_${crypto.randomBytes(6).toString('hex')}`,
      ts: nowFn(),
      type,
      accountId,
      phone,
      detail: String(detail || '').slice(0, 240)
    });
    if (state.auditLogs.length > MAX_AUDIT_LOGS) {
      state.auditLogs.length = MAX_AUDIT_LOGS;
    }
  }

  function pruneOldRecords(now = nowFn()) {
    let changed = false;
    for (const [id, pending] of Object.entries(state.pendingRegistrations)) {
      if (pending.status === 'awaiting_confirmation' && now > pending.expiresAt) {
        pending.status = 'expired';
        changed = true;
      }
      const ageBase = pending.decidedAt || pending.expiresAt || pending.createdAt || now;
      if (pending.status !== 'awaiting_confirmation' && now - ageBase > STALE_PENDING_GRACE_MS) {
        delete state.pendingRegistrations[id];
        changed = true;
      }
    }
    for (const [phone, block] of Object.entries(state.phoneBlocks)) {
      const staleUntil = Math.max(block.blockedUntil || 0, (block.lastPollAt || 0) + phoneCooldownMs);
      if (now > staleUntil + STALE_PENDING_GRACE_MS) {
        delete state.phoneBlocks[phone];
        changed = true;
      }
    }
    return changed;
  }

  async function saveState() {
    await fs.mkdir(resolvedDataDir, { recursive: true });
    const tempPath = path.join(
      resolvedDataDir,
      `.${STORE_FILENAME}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`
    );
    await fs.writeFile(tempPath, JSON.stringify(state, null, 2), { encoding: 'utf8', mode: 0o600 });
    await fs.rename(tempPath, storePath);
  }

  function toPublicAccount(account, now = nowFn()) {
    if (!account) return null;
    const today = getDateKey(now);
    const used = account.usage && account.usage.date === today ? Number(account.usage.count) || 0 : 0;
    const limit = getEffectiveLimit(account);
    return {
      id: account.id,
      name: account.name,
      phone: account.phone,
      formattedPhone: account.formattedPhone,
      jid: account.jid,
      status: account.status,
      dailyLimit: account.dailyLimit ?? null,
      effectiveDailyLimit: limit,
      quota: {
        date: today,
        used,
        limit,
        remaining: Math.max(0, limit - used),
        timezone
      },
      totalSent: Number(account.totalSent) || 0,
      lastSentAt: account.lastSentAt || null,
      createdAt: account.createdAt,
      verifiedAt: account.verifiedAt
    };
  }

  function toPublicPending(pending, now = nowFn()) {
    return {
      id: pending.id,
      name: pending.name,
      phone: pending.phone,
      formattedPhone: pending.formattedPhone,
      status:
        pending.status === 'awaiting_confirmation' && now > pending.expiresAt
          ? 'expired'
          : pending.status,
      accountId: pending.accountId || null,
      decidedVia: pending.decidedVia || null,
      createdAt: pending.createdAt,
      expiresAt: pending.expiresAt,
      decidedAt: pending.decidedAt || null
    };
  }

  async function init() {
    return withLock(async () => {
      await fs.mkdir(resolvedDataDir, { recursive: true });

      if (!sessionSecret) {
        try {
          sessionSecret = (await fs.readFile(secretPath, 'utf8')).trim();
        } catch (err) {
          if (err.code !== 'ENOENT') throw err;
        }
        if (!sessionSecret) {
          sessionSecret = crypto.randomBytes(32).toString('hex');
          await fs.writeFile(secretPath, `${sessionSecret}\n`, { encoding: 'utf8', mode: 0o600 });
        }
      }

      let needsSave = false;
      try {
        const raw = await fs.readFile(storePath, 'utf8');
        state = normalizeStoreShape(JSON.parse(raw));
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
        state = createEmptyState();
        needsSave = true;
      }

      // Reconcile any uncompleted in-flight quota reservations from a prior crash
      const today = getDateKey(nowFn());
      for (const account of Object.values(state.accounts)) {
        if (account.usage && Array.isArray(account.usage.activeIds) && account.usage.activeIds.length > 0) {
          if (account.usage.date === today) {
            account.usage.count = Math.max(0, (account.usage.count || 0) - account.usage.activeIds.length);
          }
          account.usage.activeIds = [];
          needsSave = true;
        }
      }

      if (pruneOldRecords(nowFn())) {
        needsSave = true;
      }
      if (needsSave) {
        await saveState();
      }
      initialized = true;
    });
  }

  function assertInitialized() {
    if (!initialized) {
      throw new Error('Store não inicializado. Chame store.init() primeiro.');
    }
  }

  return {
    init,

    generatePendingId() {
      return `reg_${crypto.randomBytes(10).toString('hex')}`;
    },

    getSessionSecret() {
      return sessionSecret;
    },

    getDateKey,

    getAccountById(accountId) {
      assertInitialized();
      const account = state.accounts[accountId];
      return account ? { ...account } : null;
    },

    getAccountPublicById(accountId) {
      assertInitialized();
      return toPublicAccount(state.accounts[accountId], nowFn());
    },

    getAccountByPhone(phone) {
      assertInitialized();
      const accountId = state.phoneToAccountId[phone];
      return accountId ? toPublicAccount(state.accounts[accountId], nowFn()) : null;
    },

    validateTokenAccount(decoded) {
      assertInitialized();
      if (!decoded?.sub) return null;
      const account = state.accounts[decoded.sub];
      if (!account || account.status !== 'active') return null;
      if ((Number(account.tokenVersion) || 1) !== (Number(decoded.tv) || 1)) return null;
      return toPublicAccount(account, nowFn());
    },

    async authenticateAccount({ phone, password }) {
      assertInitialized();
      const accountId = state.phoneToAccountId[phone];
      const account = accountId ? state.accounts[accountId] : null;
      if (!account) {
        throw new StoreError('Número ou senha inválidos.', {
          status: 401,
          code: 'INVALID_CREDENTIALS'
        });
      }
      if (account.status === 'blocked') {
        throw new StoreError('Esta conta está bloqueada pelo administrador.', {
          status: 403,
          code: 'ACCOUNT_BLOCKED'
        });
      }
      const matches = await verifyPassword(password, account.passwordHash);
      if (!matches) {
        throw new StoreError('Número ou senha inválidos.', {
          status: 401,
          code: 'INVALID_CREDENTIALS'
        });
      }
      return {
        account: toPublicAccount(account, nowFn()),
        tokenVersion: account.tokenVersion || 1
      };
    },

    checkRegistrationEligibility(phone) {
      assertInitialized();
      const now = nowFn();
      if (state.phoneToAccountId[phone]) {
        throw new StoreError('Este número já possui uma conta cadastrada. Faça login.', {
          status: 409,
          code: 'ACCOUNT_EXISTS'
        });
      }
      const block = state.phoneBlocks[phone];
      if (block?.blockedUntil && now < block.blockedUntil) {
        const minsLeft = Math.max(1, Math.ceil((block.blockedUntil - now) / 60_000));
        throw new StoreError(
          `Este número recusou uma verificação recentemente. Aguarde ${minsLeft} min antes de tentar de novo.`,
          { status: 429, code: 'PHONE_REJECTED_COOLDOWN' }
        );
      }
      if (block?.lastPollAt && now - block.lastPollAt < phoneCooldownMs) {
        const secsLeft = Math.max(1, Math.ceil((block.lastPollAt + phoneCooldownMs - now) / 1000));
        throw new StoreError(
          `Uma mensagem de confirmação já foi enviada há pouco. Responda no WhatsApp ou aguarde ${secsLeft}s.`,
          { status: 429, code: 'PHONE_POLL_COOLDOWN' }
        );
      }
    },

    async startPendingRegistration({
      pendingId: providedPendingId = null,
      name,
      phone,
      formattedPhone,
      jid,
      passwordHash,
      verificationMode = 'buttons',
      verificationMsgId = null,
      pollMsgId = null,
      pollCreatorJid = null,
      pollEncKeyB64 = null
    }) {
      return withLock(async () => {
        assertInitialized();
        const now = nowFn();

        if (state.phoneToAccountId[phone]) {
          throw new StoreError('Este número já possui uma conta cadastrada. Faça login.', {
            status: 409,
            code: 'ACCOUNT_EXISTS'
          });
        }

        // Expire previous awaiting registrations for the same phone once cooldown allows re-send
        for (const pending of Object.values(state.pendingRegistrations)) {
          if (pending.phone === phone && pending.status === 'awaiting_confirmation') {
            pending.status = 'expired';
            pending.decidedAt = now;
          }
        }

        const pendingId = providedPendingId || `reg_${crypto.randomBytes(10).toString('hex')}`;
        const claimToken = crypto.randomBytes(24).toString('hex');
        const resolvedMsgId = verificationMsgId || pollMsgId || null;
        const pending = {
          id: pendingId,
          name,
          phone,
          formattedPhone,
          jid,
          passwordHash,
          claimTokenHash: hashSha256Hex(claimToken),
          verificationMode,
          verificationMsgId: resolvedMsgId,
          pollMsgId: pollMsgId || null,
          pollCreatorJid: pollCreatorJid || null,
          pollEncKeyB64: pollEncKeyB64 || null,
          status: 'awaiting_confirmation',
          accountId: null,
          createdAt: now,
          expiresAt: now + registrationTtlMs,
          decidedAt: null,
          decidedVia: null
        };

        state.pendingRegistrations[pendingId] = pending;
        state.phoneBlocks[phone] = {
          ...(state.phoneBlocks[phone] || {}),
          lastPollAt: now
        };

        appendAuditLog({
          type: 'VERIFICATION_SENT',
          phone,
          detail: `Confirmação (${verificationMode}) enviada para ${formattedPhone} (${name})`
        });
        pruneOldRecords(now);
        await saveState();

        return {
          pending: toPublicPending(pending, now),
          claimToken
        };
      });
    },

    async getPendingRegistrationStatus(pendingId, claimToken) {
      return withLock(async () => {
        assertInitialized();
        const now = nowFn();
        const pending = state.pendingRegistrations[pendingId];
        if (!pending) {
          throw new StoreError('Solicitação de verificação não encontrada.', {
            status: 404,
            code: 'PENDING_NOT_FOUND'
          });
        }
        if (!claimToken || !constantTimeMatch(hashSha256Hex(claimToken), pending.claimTokenHash)) {
          throw new StoreError('Token de verificação inválido para esta solicitação.', {
            status: 403,
            code: 'INVALID_CLAIM_TOKEN'
          });
        }
        if (pending.status === 'awaiting_confirmation' && now > pending.expiresAt) {
          pending.status = 'expired';
          pending.decidedAt = now;
          await saveState();
        }
        const account = pending.accountId ? toPublicAccount(state.accounts[pending.accountId], now) : null;
        return {
          ...toPublicPending(pending, now),
          account
        };
      });
    },

    async claimVerifiedRegistration(pendingId, claimToken) {
      return withLock(async () => {
        assertInitialized();
        const now = nowFn();
        const pending = state.pendingRegistrations[pendingId];
        if (!pending) {
          throw new StoreError('Solicitação de verificação não encontrada.', {
            status: 404,
            code: 'PENDING_NOT_FOUND'
          });
        }
        if (!claimToken || !constantTimeMatch(hashSha256Hex(claimToken), pending.claimTokenHash)) {
          throw new StoreError('Token de verificação inválido.', {
            status: 403,
            code: 'INVALID_CLAIM_TOKEN'
          });
        }
        if (pending.status !== 'verified' || !pending.accountId) {
          throw new StoreError('A confirmação no WhatsApp ainda não foi aprovada.', {
            status: 409,
            code: 'NOT_VERIFIED_YET'
          });
        }
        const account = state.accounts[pending.accountId];
        if (!account || account.status !== 'active') {
          throw new StoreError('Conta não disponível para login.', {
            status: 403,
            code: 'ACCOUNT_UNAVAILABLE'
          });
        }
        pending.status = 'claimed';
        await saveState();
        return {
          account: toPublicAccount(account, now),
          tokenVersion: account.tokenVersion || 1
        };
      });
    },

    findPendingById(pendingId) {
      assertInitialized();
      if (!pendingId) return null;
      const now = nowFn();
      const pending = state.pendingRegistrations[pendingId];
      if (!pending || pending.status !== 'awaiting_confirmation' || now > pending.expiresAt) {
        return null;
      }
      return { ...pending };
    },

    findPendingByVerificationMsgId(msgId) {
      assertInitialized();
      if (!msgId) return null;
      const now = nowFn();
      for (const pending of Object.values(state.pendingRegistrations)) {
        if (
          pending.status === 'awaiting_confirmation' &&
          now <= pending.expiresAt &&
          (pending.verificationMsgId === msgId || pending.pollMsgId === msgId)
        ) {
          return { ...pending };
        }
      }
      return null;
    },

    findPendingByPollMsgId(pollMsgId) {
      assertInitialized();
      if (!pollMsgId) return null;
      const now = nowFn();
      for (const pending of Object.values(state.pendingRegistrations)) {
        if (
          pending.status === 'awaiting_confirmation' &&
          now <= pending.expiresAt &&
          pending.pollMsgId === pollMsgId
        ) {
          return { ...pending };
        }
      }
      return null;
    },

    findLatestPendingByPhone(phone) {
      assertInitialized();
      if (!phone) return null;
      const now = nowFn();
      const matches = Object.values(state.pendingRegistrations)
        .filter(
          (pending) =>
            pending.status === 'awaiting_confirmation' &&
            now <= pending.expiresAt &&
            pending.phone === phone
        )
        .sort((a, b) => b.createdAt - a.createdAt);
      return matches[0] ? { ...matches[0] } : null;
    },

    findLatestPendingByCandidates({ phones = [], jids = [] } = {}) {
      assertInitialized();
      const phoneSet = new Set(phones);
      const jidSet = new Set(jids);
      if (phoneSet.size === 0 && jidSet.size === 0) return null;
      const now = nowFn();
      const matches = Object.values(state.pendingRegistrations)
        .filter((pending) => {
          if (pending.status !== 'awaiting_confirmation' || now > pending.expiresAt) return false;
          if (jidSet.has(pending.jid)) return true;
          return phoneSet.has(pending.phone);
        })
        .sort((a, b) => b.createdAt - a.createdAt);
      return matches[0] ? { ...matches[0] } : null;
    },

    async applyVerificationDecision({ pendingId, decision, via = 'poll' }) {
      return withLock(async () => {
        assertInitialized();
        const now = nowFn();
        const pending = state.pendingRegistrations[pendingId];
        if (!pending) return { ok: false, reason: 'not_found' };
        if (pending.status !== 'awaiting_confirmation') {
          return { ok: false, reason: `already_${pending.status}` };
        }
        if (now > pending.expiresAt) {
          pending.status = 'expired';
          pending.decidedAt = now;
          await saveState();
          return { ok: false, reason: 'expired' };
        }

        const viaLabel = via === 'button' ? 'botão' : via === 'poll' ? 'enquete' : 'texto';

        if (decision === 'approve') {
          if (state.phoneToAccountId[pending.phone]) {
            pending.status = 'expired';
            pending.decidedAt = now;
            await saveState();
            return { ok: false, reason: 'account_exists' };
          }
          const accountId = `acc_${crypto.randomBytes(8).toString('hex')}`;
          const today = getDateKey(now);
          const account = {
            id: accountId,
            name: pending.name,
            phone: pending.phone,
            formattedPhone: pending.formattedPhone,
            jid: pending.jid,
            passwordHash: pending.passwordHash,
            dailyLimit: null,
            status: 'active',
            tokenVersion: 1,
            verifiedAt: now,
            createdAt: now,
            updatedAt: now,
            usage: {
              date: today,
              count: 0,
              activeIds: []
            },
            totalSent: 0,
            lastSentAt: null
          };
          state.accounts[accountId] = account;
          state.phoneToAccountId[pending.phone] = accountId;
          pending.status = 'verified';
          pending.accountId = accountId;
          pending.decidedAt = now;
          pending.decidedVia = via;
          delete state.phoneBlocks[pending.phone];

          appendAuditLog({
            type: 'ACCOUNT_VERIFIED',
            accountId,
            phone: pending.phone,
            detail: `Conta confirmada via ${viaLabel}: ${pending.formattedPhone}`
          });
          await saveState();
          return {
            ok: true,
            action: 'approved',
            account: toPublicAccount(account, now),
            pending: toPublicPending(pending, now)
          };
        }

        if (decision === 'reject') {
          pending.status = 'rejected';
          pending.decidedAt = now;
          pending.decidedVia = via;
          state.phoneBlocks[pending.phone] = {
            ...(state.phoneBlocks[pending.phone] || {}),
            blockedUntil: now + phoneRejectionBlockMs,
            reason: 'rejected_by_owner'
          };
          appendAuditLog({
            type: 'REGISTRATION_REJECTED',
            phone: pending.phone,
            detail: `Dono do número recusou via ${viaLabel}: ${pending.formattedPhone}`
          });
          await saveState();
          return {
            ok: true,
            action: 'rejected',
            pending: toPublicPending(pending, now)
          };
        }

        return { ok: false, reason: 'unknown_decision' };
      });
    },

    async reserveStickerQuota(accountId) {
      return withLock(async () => {
        assertInitialized();
        const now = nowFn();
        const account = state.accounts[accountId];
        if (!account) {
          throw new StoreError('Conta não encontrada.', { status: 404, code: 'ACCOUNT_NOT_FOUND' });
        }
        if (account.status !== 'active') {
          throw new StoreError('Conta bloqueada pelo administrador.', {
            status: 403,
            code: 'ACCOUNT_BLOCKED'
          });
        }
        const usage = syncAccountUsageDay(account, now);
        const limit = getEffectiveLimit(account);
        if (usage.count >= limit) {
          throw new StoreError(
            `Limite diário atingido (${usage.count}/${limit} figurinhas hoje). Volte após a meia-noite.`,
            {
              status: 429,
              code: 'DAILY_QUOTA_EXCEEDED',
              details: { used: usage.count, limit, date: usage.date, timezone }
            }
          );
        }
        const reservationId = `res_${crypto.randomBytes(6).toString('hex')}`;
        usage.count += 1;
        usage.activeIds.push(reservationId);
        account.updatedAt = now;
        await saveState();

        return {
          reservationId,
          account: toPublicAccount(account, now)
        };
      });
    },

    async commitStickerQuota(accountId, reservationId, detail = '') {
      return withLock(async () => {
        assertInitialized();
        const now = nowFn();
        const account = state.accounts[accountId];
        if (!account) return null;
        if (account.usage && Array.isArray(account.usage.activeIds)) {
          account.usage.activeIds = account.usage.activeIds.filter((id) => id !== reservationId);
        }
        account.totalSent = (Number(account.totalSent) || 0) + 1;
        account.lastSentAt = now;
        account.updatedAt = now;
        appendAuditLog({
          type: 'STICKER_SENT',
          accountId,
          phone: account.phone,
          detail: detail || `Figurinha enviada para ${account.formattedPhone}`
        });
        await saveState();
        return toPublicAccount(account, now);
      });
    },

    async releaseStickerQuota(accountId, reservationId) {
      return withLock(async () => {
        assertInitialized();
        const now = nowFn();
        const account = state.accounts[accountId];
        if (!account || !account.usage || !Array.isArray(account.usage.activeIds)) return null;
        const idx = account.usage.activeIds.indexOf(reservationId);
        if (idx === -1) return toPublicAccount(account, now);
        account.usage.activeIds.splice(idx, 1);
        account.usage.count = Math.max(0, (Number(account.usage.count) || 0) - 1);
        account.updatedAt = now;
        await saveState();
        return toPublicAccount(account, now);
      });
    },

    async updateAccount(accountId, { status, dailyLimit }) {
      return withLock(async () => {
        assertInitialized();
        const now = nowFn();
        const account = state.accounts[accountId];
        if (!account) {
          throw new StoreError('Conta não encontrada.', { status: 404, code: 'ACCOUNT_NOT_FOUND' });
        }
        const changes = [];
        if (status !== undefined) {
          if (status !== 'active' && status !== 'blocked') {
            throw new StoreError('Status inválido. Use "active" ou "blocked".', {
              status: 400,
              code: 'INVALID_STATUS'
            });
          }
          if (account.status !== status) {
            account.status = status;
            if (status === 'blocked') {
              account.tokenVersion = (Number(account.tokenVersion) || 1) + 1;
            }
            changes.push(`status=${status}`);
          }
        }
        if (dailyLimit !== undefined) {
          if (dailyLimit === null || dailyLimit === '') {
            account.dailyLimit = null;
            changes.push(`limite=padrão(${defaultDailyLimit})`);
          } else {
            const parsed = Number(dailyLimit);
            if (!Number.isInteger(parsed) || parsed < 0 || parsed > 1000) {
              throw new StoreError('Limite diário deve ser um inteiro entre 0 e 1000.', {
                status: 400,
                code: 'INVALID_DAILY_LIMIT'
              });
            }
            account.dailyLimit = parsed;
            changes.push(`limite=${parsed}`);
          }
        }
        account.updatedAt = now;
        if (changes.length > 0) {
          appendAuditLog({
            type: 'ADMIN_ACCOUNT_UPDATED',
            accountId,
            phone: account.phone,
            detail: `${account.formattedPhone}: ${changes.join(', ')}`
          });
        }
        await saveState();
        return toPublicAccount(account, now);
      });
    },

    async resetAccountTodayQuota(accountId) {
      return withLock(async () => {
        assertInitialized();
        const now = nowFn();
        const account = state.accounts[accountId];
        if (!account) {
          throw new StoreError('Conta não encontrada.', { status: 404, code: 'ACCOUNT_NOT_FOUND' });
        }
        const today = getDateKey(now);
        account.usage = {
          date: today,
          count: 0,
          activeIds: []
        };
        account.updatedAt = now;
        appendAuditLog({
          type: 'ADMIN_QUOTA_RESET',
          accountId,
          phone: account.phone,
          detail: `Cota diária zerada para ${account.formattedPhone} (${today})`
        });
        await saveState();
        return toPublicAccount(account, now);
      });
    },

    async deleteAccount(accountId) {
      return withLock(async () => {
        assertInitialized();
        const account = state.accounts[accountId];
        if (!account) {
          throw new StoreError('Conta não encontrada.', { status: 404, code: 'ACCOUNT_NOT_FOUND' });
        }
        delete state.accounts[accountId];
        if (state.phoneToAccountId[account.phone] === accountId) {
          delete state.phoneToAccountId[account.phone];
        }
        appendAuditLog({
          type: 'ADMIN_ACCOUNT_DELETED',
          accountId,
          phone: account.phone,
          detail: `Conta excluída: ${account.name} (${account.formattedPhone})`
        });
        await saveState();
        return { ok: true, deletedId: accountId };
      });
    },

    async cancelPendingRegistration(pendingId) {
      return withLock(async () => {
        assertInitialized();
        const now = nowFn();
        const pending = state.pendingRegistrations[pendingId];
        if (!pending) {
          throw new StoreError('Verificação pendente não encontrada.', {
            status: 404,
            code: 'PENDING_NOT_FOUND'
          });
        }
        pending.status = 'expired';
        pending.decidedAt = now;
        appendAuditLog({
          type: 'ADMIN_PENDING_CANCELLED',
          phone: pending.phone,
          detail: `Verificação cancelada pelo admin (${pending.formattedPhone})`
        });
        await saveState();
        return toPublicPending(pending, now);
      });
    },

    getOverview() {
      assertInitialized();
      const now = nowFn();
      const today = getDateKey(now);
      const accounts = Object.values(state.accounts)
        .map((acc) => toPublicAccount(acc, now))
        .sort((a, b) => b.createdAt - a.createdAt);

      const pendingRegistrations = Object.values(state.pendingRegistrations)
        .map((item) => toPublicPending(item, now))
        .filter((item) => item.status === 'awaiting_confirmation' || item.status === 'verified')
        .sort((a, b) => b.createdAt - a.createdAt);

      let activeAccounts = 0;
      let blockedAccounts = 0;
      let sentToday = 0;
      let totalSentAllTime = 0;

      for (const acc of accounts) {
        if (acc.status === 'active') activeAccounts += 1;
        else blockedAccounts += 1;
        if (acc.quota.date === today) sentToday += acc.quota.used;
        totalSentAllTime += acc.totalSent;
      }

      return {
        summary: {
          totalAccounts: accounts.length,
          activeAccounts,
          blockedAccounts,
          pendingVerifications: pendingRegistrations.filter(
            (p) => p.status === 'awaiting_confirmation'
          ).length,
          sentToday,
          totalSentAllTime,
          defaultDailyLimit,
          timezone
        },
        accounts,
        pendingRegistrations,
        auditLogs: state.auditLogs.slice(0, 60)
      };
    }
  };
}
