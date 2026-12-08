import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import { config } from '../src/config/env.js';
import { createWhatsAppClient } from '../src/whatsapp/client.js';

const BRIDGE_HOST = '127.0.0.1';
const BRIDGE_PORT = Number.parseInt(process.env.WA_BRIDGE_PORT || '3099', 10) || 3099;
const BRIDGE_TOKEN = (process.env.WA_BRIDGE_TOKEN || '').trim();
if (!BRIDGE_TOKEN) {
  console.error('[WA-BRIDGE] WA_BRIDGE_TOKEN is required; refusing to start without an internal bridge secret.');
  process.exit(1);
}
const ADMIN_PORT = Number.parseInt(process.env.ADMIN_PORT || '3001', 10) || 3001;
const RUST_INTERNAL_BASE = `http://127.0.0.1:${ADMIN_PORT}`;
const MAX_BODY_BYTES = 16 * 1024 * 1024; // 16 MB for base64 media payloads

/**
 * Lightweight in-memory read-only mirror of active pending verifications so
 * `src/whatsapp/client.js` synchronous lookup handlers work unchanged while
 * Rust's `Store` remains the single source of truth for resolution & persistence.
 */
const pendingCache = new Map();

function constantTimeTokenMatch(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  const a = crypto.createHash('sha256').update(provided).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

function pruneExpiredPending() {
  const now = Date.now();
  for (const [id, entry] of pendingCache.entries()) {
    if (entry.expiresAt && now > entry.expiresAt) {
      pendingCache.delete(id);
    }
  }
}

function cachePendingEntry(entry) {
  if (!entry || !entry.id) return;
  pruneExpiredPending();
  // Expire any older entries for the same phone
  if (entry.phone) {
    for (const [existingId, existing] of pendingCache.entries()) {
      if (existing.phone === entry.phone && existingId !== entry.id) {
        pendingCache.delete(existingId);
      }
    }
  }
  pendingCache.set(entry.id, entry);
}

function findPendingById(pendingId) {
  if (!pendingId) return null;
  pruneExpiredPending();
  const entry = pendingCache.get(pendingId);
  if (!entry) return null;
  if (entry.expiresAt && Date.now() > entry.expiresAt) {
    pendingCache.delete(pendingId);
    return null;
  }
  return entry;
}

function findPendingByVerificationMsgId(msgId) {
  if (!msgId) return null;
  pruneExpiredPending();
  const now = Date.now();
  for (const entry of pendingCache.values()) {
    if (entry.expiresAt && now > entry.expiresAt) continue;
    if (entry.verificationMsgId === msgId || entry.pollMsgId === msgId) {
      return entry;
    }
  }
  return null;
}

function findPendingByPollMsgId(pollMsgId) {
  if (!pollMsgId) return null;
  pruneExpiredPending();
  const now = Date.now();
  for (const entry of pendingCache.values()) {
    if (entry.expiresAt && now > entry.expiresAt) continue;
    if (entry.pollMsgId === pollMsgId) {
      return entry;
    }
  }
  return null;
}

function findLatestPendingByCandidates({ phones = [], jids = [] } = {}) {
  if (phones.length === 0 && jids.length === 0) return null;
  pruneExpiredPending();
  const now = Date.now();
  const phoneSet = new Set(phones);
  const jidSet = new Set(jids);

  let best = null;
  for (const entry of pendingCache.values()) {
    if (entry.expiresAt && now > entry.expiresAt) continue;
    if (jidSet.has(entry.jid) || phoneSet.has(entry.phone)) {
      if (!best || (entry.createdAt || 0) > (best.createdAt || 0)) {
        best = entry;
      }
    }
  }
  return best;
}

async function syncPendingFromRust() {
  try {
    const res = await fetch(`${RUST_INTERNAL_BASE}/api/internal/wa-pending`, {
      method: 'GET',
      headers: {
        'x-bridge-token': BRIDGE_TOKEN
      },
      signal: AbortSignal.timeout(5000)
    });
    if (!res.ok) return;
    const data = await res.json().catch(() => null);
    if (data && Array.isArray(data.pending)) {
      for (const item of data.pending) {
        cachePendingEntry(item);
      }
      if (data.pending.length > 0) {
        console.log(`[WA-BRIDGE] Sincronizadas ${data.pending.length} verificação(ões) pendente(s) do backend Rust.`);
      }
    }
  } catch {
    // Rust backend may still be starting up; normal during concurrent boot.
  }
}

async function forwardDecisionToRust({ pending, decision, via, replyJid }) {
  try {
    const res = await fetch(`${RUST_INTERNAL_BASE}/api/internal/wa-decision`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-bridge-token': BRIDGE_TOKEN
      },
      body: JSON.stringify({
        pendingId: pending.id,
        decision,
        via,
        replyJid: replyJid || pending.jid
      }),
      signal: AbortSignal.timeout(10000)
    });

    if (res.ok) {
      pendingCache.delete(pending.id);
    } else {
      const text = await res.text().catch(() => '');
      console.warn(`[WA-BRIDGE] Backend Rust retornou HTTP ${res.status} para decisão ${pending.id}: ${text}`);
    }
  } catch (err) {
    console.error(`[WA-BRIDGE] Erro ao encaminhar decisão ${pending.id} para backend Rust:`, err.message || err);
  }
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body)
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;

    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        const err = new Error('Payload excede o limite máximo da ponte interna.');
        err.statusCode = 413;
        err.code = 'PAYLOAD_TOO_LARGE';
        req.destroy(err);
        reject(err);
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        const err = new Error('JSON inválido.');
        err.statusCode = 400;
        err.code = 'INVALID_JSON';
        reject(err);
      }
    });

    req.on('error', (err) => reject(err));
  });
}

async function bootstrap() {
  await fs.mkdir(config.authDir, { recursive: true });

  const whatsapp = createWhatsAppClient();
  whatsapp.setVerificationHandlers({
    findPendingById,
    findPendingByVerificationMsgId,
    findPendingByPollMsgId,
    findLatestPendingByCandidates,
    onVerificationDecision: forwardDecisionToRust
  });

  const server = http.createServer(async (req, res) => {
    const providedToken = req.headers['x-bridge-token'];
    if (!constantTimeTokenMatch(String(providedToken || ''), BRIDGE_TOKEN)) {
      sendJson(res, 401, {
        ok: false,
        code: 'BRIDGE_UNAUTHORIZED',
        error: 'Token da ponte interna inválido.'
      });
      return;
    }

    const url = new URL(req.url || '/', `http://${BRIDGE_HOST}:${BRIDGE_PORT}`);
    const pathname = url.pathname;
    const method = (req.method || 'GET').toUpperCase();

    try {
      if (method === 'GET' && pathname === '/internal/status') {
        sendJson(res, 200, whatsapp.getStatus());
        return;
      }

      if (method === 'GET' && pathname === '/internal/qr') {
        sendJson(res, 200, whatsapp.getQr());
        return;
      }

      if (method === 'POST' && pathname === '/internal/reconnect') {
        await whatsapp.reconnect();
        sendJson(res, 200, { ok: true, whatsapp: whatsapp.getStatus() });
        return;
      }

      if (method === 'POST' && pathname === '/internal/logout') {
        await whatsapp.logout();
        sendJson(res, 200, { ok: true, whatsapp: whatsapp.getStatus() });
        return;
      }

      if (method === 'POST' && pathname === '/internal/send-verification') {
        const body = await readJsonBody(req);
        const pendingId = String(body.pendingId || '').trim();
        const phone = String(body.phone || '').trim();
        const name = String(body.name || '').trim();
        const formattedPhone = String(body.formattedPhone || '').trim();
        const ttlMinutes = Number(body.ttlMinutes) || 10;
        const mode = String(body.mode || config.verificationMessageMode || 'text').trim();

        const promptMeta = await whatsapp.sendVerificationPrompt({
          pendingId,
          phone,
          name,
          formattedPhone,
          ttlMinutes,
          mode
        });

        const now = Date.now();
        cachePendingEntry({
          id: pendingId,
          phone,
          jid: promptMeta.recipientJid,
          verificationMsgId: promptMeta.verificationMsgId || null,
          pollMsgId: promptMeta.pollMsgId || null,
          pollCreatorJid: promptMeta.pollCreatorJid || null,
          pollEncKeyB64: promptMeta.pollEncKeyB64 || null,
          createdAt: now,
          expiresAt: now + Math.max(1, ttlMinutes) * 60_000
        });

        sendJson(res, 200, { ok: true, ...promptMeta });
        return;
      }

      if (method === 'POST' && pathname === '/internal/send-text') {
        const body = await readJsonBody(req);
        const jid = String(body.jid || '').trim();
        const text = String(body.text || '');
        if (!jid || !text) {
          sendJson(res, 400, {
            ok: false,
            code: 'INVALID_PAYLOAD',
            error: 'Campos jid e text são obrigatórios.'
          });
          return;
        }
        const sent = await whatsapp.sendText(jid, text);
        sendJson(res, 200, { ok: true, sent: Boolean(sent) });
        return;
      }

      if (method === 'POST' && pathname === '/internal/send-audio-sticker') {
        const body = await readJsonBody(req);
        const phone = body.phone ? String(body.phone) : undefined;
        const jid = body.jid ? String(body.jid) : undefined;
        const webpBase64 = String(body.webpBase64 || '');
        const oggBase64 = String(body.oggBase64 || '');
        const durationSec = Number(body.durationSec) || 5;
        const isAnimated = body.isAnimated !== undefined ? Boolean(body.isAnimated) : true;
        const waveform = Array.isArray(body.waveform) ? Uint8Array.from(body.waveform) : undefined;

        if (!webpBase64 || !oggBase64) {
          sendJson(res, 400, {
            ok: false,
            code: 'INVALID_MEDIA_PAYLOAD',
            error: 'webpBase64 e oggBase64 são obrigatórios.'
          });
          return;
        }

        const webpBuffer = Buffer.from(webpBase64, 'base64');
        const oggBuffer = Buffer.from(oggBase64, 'base64');

        const sent = await whatsapp.sendAudioSticker({
          phone,
          jid,
          webpBuffer,
          oggBuffer,
          durationSec,
          isAnimated,
          waveform
        });

        sendJson(res, 200, { ok: true, ...sent });
        return;
      }

      sendJson(res, 404, {
        ok: false,
        code: 'NOT_FOUND',
        error: 'Endpoint interno não encontrado.'
      });
    } catch (err) {
      const status = Number.isInteger(err?.statusCode) ? err.statusCode : 500;
      const code = err?.code || (status === 503 ? 'WHATSAPP_DISCONNECTED' : 'WA_BRIDGE_ERROR');
      const message = err?.message || 'Erro interno na ponte WhatsApp.';
      sendJson(res, status, { ok: false, code, error: message });
    }
  });

  server.listen(BRIDGE_PORT, BRIDGE_HOST, () => {
    console.log(`[WA-BRIDGE] Worker interno ouvindo em http://${BRIDGE_HOST}:${BRIDGE_PORT}`);
  });

  // Sync any active pendings from Rust (best effort)
  setTimeout(() => {
    syncPendingFromRust().catch(() => {});
  }, 1500);

  whatsapp.start().catch((err) => {
    console.error('[WA-BRIDGE] Erro fatal ao iniciar cliente WhatsApp:', err);
  });

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[WA-BRIDGE] Recebido ${signal}. Encerrando ponte WhatsApp...`);
    await Promise.allSettled([
      new Promise((resolve) => server.close(() => resolve())),
      whatsapp.stop()
    ]);
    process.exit(0);
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

bootstrap().catch((err) => {
  console.error('[WA-BRIDGE BOOT ERROR]', err);
  process.exit(1);
});
