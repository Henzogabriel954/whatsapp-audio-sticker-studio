import dns from 'node:dns';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  makeCacheableSignalKeyStore,
  prepareWAMessageMedia,
  proto,
  useMultiFileAuthState
} from '@whiskeysockets/baileys';
import pino from 'pino';
import QRCode from 'qrcode';
import { config } from '../config/env.js';
import { TtlCache } from '../utils/ttlCache.js';
import {
  attachAudio,
  inspectAudioStickerWire,
  installAudioStickerPatch,
  verifyPatchSelfTest
} from './patch.js';

dns.setDefaultResultOrder('ipv4first');

const AUDIO_MIMETYPE = 'audio/ogg; codecs=opus';
const QR_EXPIRED_RETRY_MS = 5 * 60 * 1000;
const BACKOFF_BASE_MS = 1000;
const BACKOFF_MAX_MS = 60_000;

function backoffDelay(attempt) {
  const exp = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.min(attempt, 16));
  return Math.round(exp * (0.8 + 0.4 * Math.random()));
}

async function clearDirectoryContents(dirPath) {
  const entries = await fs.readdir(dirPath).catch(() => []);
  await Promise.all(
    entries.map((entry) =>
      fs.rm(path.join(dirPath, entry), { recursive: true, force: true }).catch(() => {})
    )
  );
}

export function createWhatsAppClient() {
  installAudioStickerPatch(proto);
  verifyPatchSelfTest(proto);

  const silentLogger = pino({ level: 'silent' });
  const msgRetryCounterCache = new TtlCache({ maxEntries: 5000, ttlMs: 60 * 60 * 1000 });
  const sentMessages = new TtlCache({ maxEntries: 500, ttlMs: 60 * 60 * 1000 });

  let sock = null;
  let generation = 0;
  let connecting = false;
  let stopped = false;
  let reconnectTimer = null;
  let qrExpiredTimer = null;
  let attempts = 0;

  let phase = 'connecting';
  let connected = false;
  let me = null;
  let currentQr = '';
  let currentQrSvg = '';
  let currentQrDataUrl = '';
  let qrUpdatedAt = 0;
  let lastDisconnect = null;

  function clearTimers() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (qrExpiredTimer) {
      clearTimeout(qrExpiredTimer);
      qrExpiredTimer = null;
    }
  }

  function scheduleReconnect(delayMs) {
    if (stopped || reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void connect();
    }, delayMs);
  }

  async function resolveWaVersion() {
    try {
      const waWeb = await fetchLatestWaWebVersion();
      if (Array.isArray(waWeb?.version) && !waWeb?.error) {
        return waWeb.version;
      }
    } catch {
      // Fallback below
    }
    try {
      const latest = await fetchLatestBaileysVersion();
      if (Array.isArray(latest?.version)) {
        return latest.version;
      }
    } catch {
      // Fallback to bundled default
    }
    return undefined;
  }

  async function renderQrFormats(qrText) {
    const [svg, dataUrl] = await Promise.all([
      QRCode.toString(qrText, { type: 'svg', margin: 2, width: 300 }),
      QRCode.toDataURL(qrText, { margin: 2, width: 300 })
    ]);
    return { svg, dataUrl };
  }

  async function connect() {
    if (stopped || connecting) return;
    connecting = true;
    const socketGen = ++generation;

    if (sock) {
      try {
        sock.end(undefined);
      } catch {
        // ignore
      }
      sock = null;
    }

    try {
      await fs.mkdir(config.authDir, { recursive: true });
      const { state, saveCreds } = await useMultiFileAuthState(config.authDir);
      const version = await resolveWaVersion();

      if (socketGen !== generation || stopped) return;

      const nextSock = makeWASocket({
        ...(version ? { version } : {}),
        auth: {
          creds: state.creds,
          keys: makeCacheableSignalKeyStore(state.keys, silentLogger)
        },
        logger: silentLogger,
        browser: ['Ubuntu', 'Chrome', '22.0.04'],
        markOnlineOnConnect: false,
        syncFullHistory: false,
        msgRetryCounterCache,
        getMessage: async (key) => sentMessages.get(key.id)
      });

      sock = nextSock;

      nextSock.ev.on('creds.update', () => {
        Promise.resolve()
          .then(() => saveCreds())
          .catch((err) => console.error('[WA] Falha ao salvar credenciais:', err.message));
      });

      nextSock.ev.on('connection.update', async (update) => {
        if (socketGen !== generation || stopped) return;
        const { connection, lastDisconnect: disconnectPayload, qr } = update;

        if (qr) {
          try {
            const rendered = await renderQrFormats(qr);
            if (socketGen !== generation) return;
            currentQr = qr;
            currentQrSvg = rendered.svg;
            currentQrDataUrl = rendered.dataUrl;
            qrUpdatedAt = Date.now();
            phase = 'qr';
            connected = false;
            me = null;
            console.log('[WA] Novo QR Code disponível em /api/qr e no painel web.');
          } catch (err) {
            console.error('[WA] Erro ao renderizar QR Code:', err.message);
          }
        } else if (connection === 'connecting' && phase !== 'qr') {
          phase = 'connecting';
        }

        if (connection === 'open') {
          clearTimers();
          attempts = 0;
          connected = true;
          phase = 'open';
          currentQr = '';
          currentQrSvg = '';
          currentQrDataUrl = '';
          qrUpdatedAt = 0;
          lastDisconnect = null;
          me = nextSock.user
            ? { id: nextSock.user.id || '', name: nextSock.user.name || '' }
            : null;
          console.log(`[WA] Conectado com sucesso${me?.id ? ` (${me.id})` : ''}.`);
        }

        if (connection === 'close') {
          connected = false;
          me = null;
          const statusCode = disconnectPayload?.error?.output?.statusCode;
          const reason = disconnectPayload?.error?.message || 'desconhecido';
          lastDisconnect = { code: statusCode || null, reason, at: Date.now() };

          if (statusCode === DisconnectReason.timedOut && reason.includes('QR refs attempts ended')) {
            phase = 'qr_expired';
            currentQr = '';
            currentQrSvg = '';
            currentQrDataUrl = '';
            console.warn('[WA] QR Code expirado. Aguardando renovação manual ou tentativa automática em 5 min.');
            clearTimers();
            qrExpiredTimer = setTimeout(() => {
              qrExpiredTimer = null;
              if (!stopped && !connected && phase === 'qr_expired') {
                phase = 'connecting';
                void connect();
              }
            }, QR_EXPIRED_RETRY_MS);
            return;
          }

          currentQr = '';
          currentQrSvg = '';
          currentQrDataUrl = '';

          if (statusCode === DisconnectReason.loggedOut || statusCode === DisconnectReason.multideviceMismatch) {
            phase = 'logged_out';
            sock = null;
            console.warn(`[WA] Sessão encerrada (${statusCode}). Limpando ${config.authDir} e gerando novo QR...`);
            await clearDirectoryContents(config.authDir);
            scheduleReconnect(1000);
            return;
          }

          if (statusCode === DisconnectReason.connectionReplaced) {
            phase = 'replaced';
            console.error('[WA] Sessão substituída (440). Feche outra instância que esteja usando a mesma pasta ./auth.');
            return;
          }

          if (statusCode === DisconnectReason.restartRequired) {
            phase = 'connecting';
            console.log('[WA] Restart solicitado pelo WhatsApp. Reconectando imediatamente...');
            scheduleReconnect(200);
            return;
          }

          phase = 'connecting';
          const delay = backoffDelay(attempts++);
          console.warn(`[WA] Conexão fechada (code=${statusCode ?? 'net'}: ${reason}). Reconectando em ${(delay / 1000).toFixed(1)}s...`);
          scheduleReconnect(delay);
        }
      });
    } catch (err) {
      phase = 'connecting';
      const delay = backoffDelay(attempts++);
      console.error(`[WA] Erro ao iniciar conexão: ${err.message}. Tentando novamente em ${(delay / 1000).toFixed(1)}s...`);
      scheduleReconnect(delay);
    } finally {
      connecting = false;
    }
  }

  async function resolveRecipientJid(normalizedPhone) {
    if (!sock || !connected) {
      const err = new Error('WhatsApp não conectado.');
      err.statusCode = 503;
      throw err;
    }

    const candidates = [normalizedPhone];
    if (normalizedPhone.startsWith('55') && normalizedPhone.length === 13) {
      candidates.push(normalizedPhone.slice(0, 4) + normalizedPhone.slice(5));
    }

    for (const candidate of candidates) {
      try {
        const lookup = await sock.onWhatsApp(candidate);
        const match = Array.isArray(lookup) ? lookup.find((entry) => entry?.exists && entry?.jid) : null;
        if (match?.jid) {
          return match.jid;
        }
      } catch {
        // try next candidate
      }
    }

    const err = new Error(`O número +${normalizedPhone} não foi encontrado no WhatsApp.`);
    err.statusCode = 400;
    throw err;
  }

  return {
    async start() {
      stopped = false;
      await connect();
    },

    async stop() {
      stopped = true;
      clearTimers();
      connected = false;
      if (sock) {
        try {
          sock.end(undefined);
        } catch {
          // ignore
        }
        sock = null;
      }
    },

    async reconnect() {
      clearTimers();
      attempts = 0;
      phase = 'connecting';
      connected = false;
      currentQr = '';
      currentQrSvg = '';
      currentQrDataUrl = '';
      await connect();
    },

    async logout() {
      clearTimers();
      attempts = 0;
      connected = false;
      me = null;
      currentQr = '';
      currentQrSvg = '';
      currentQrDataUrl = '';
      if (sock) {
        try {
          await sock.logout();
        } catch {
          try {
            sock.end(undefined);
          } catch {
            // ignore
          }
        }
        sock = null;
      }
      await clearDirectoryContents(config.authDir);
      phase = 'connecting';
      await connect();
    },

    getStatus() {
      return {
        phase,
        connected,
        me,
        qrAvailable: Boolean(currentQr),
        qrUpdatedAt,
        lastDisconnect
      };
    },

    getQr() {
      return {
        phase,
        connected,
        me,
        qrAvailable: Boolean(currentQr),
        qrSvg: currentQrSvg || null,
        qrDataUrl: currentQrDataUrl || null,
        updatedAt: qrUpdatedAt
      };
    },

    async sendAudioSticker({ phone, webpBuffer, oggBuffer, durationSec, isAnimated = true, waveform }) {
      if (!sock || !connected) {
        const err = new Error('WhatsApp não está conectado. Escaneie o QR Code antes de enviar.');
        err.statusCode = 503;
        throw err;
      }

      const recipientJid = await resolveRecipientJid(phone);
      const seconds = Math.max(1, Math.round(durationSec));

      const [stickerMedia, audioMedia] = await Promise.all([
        prepareWAMessageMedia(
          { sticker: webpBuffer, isAnimated: Boolean(isAnimated) },
          { upload: sock.waUploadToServer }
        ),
        prepareWAMessageMedia(
          { audio: oggBuffer, mimetype: AUDIO_MIMETYPE, ptt: false, seconds },
          { upload: sock.waUploadToServer }
        )
      ]);

      const stickerMessage = stickerMedia.stickerMessage;
      stickerMessage.width = 512;
      stickerMessage.height = 512;
      stickerMessage.isAnimated = Boolean(isAnimated);
      stickerMessage.stickerSentTs = Date.now();
      stickerMessage.isAvatar = false;
      stickerMessage.isAiSticker = false;
      stickerMessage.isLottie = false;

      const audioSrc = audioMedia.audioMessage;
      const audioMessage = proto.Message.AudioMessage.create({
        url: audioSrc.url,
        mimetype: AUDIO_MIMETYPE,
        fileSha256: audioSrc.fileSha256,
        fileLength: audioSrc.fileLength,
        seconds,
        ptt: false,
        mediaKey: audioSrc.mediaKey,
        fileEncSha256: audioSrc.fileEncSha256,
        directPath: audioSrc.directPath,
        mediaKeyTimestamp: audioSrc.mediaKeyTimestamp || Math.floor(Date.now() / 1000),
        ...(waveform ? { waveform } : {})
      });

      attachAudio(stickerMessage.fileSha256, audioMessage);

      const preflightEncoded = proto.Message.encode({ stickerMessage }).finish();
      const wireCheck = inspectAudioStickerWire(preflightEncoded);
      if (!wireCheck.valid) {
        const err = new Error(`Falha ao empacotar Audio Sticker em Protobuf: ${wireCheck.reason}`);
        err.statusCode = 500;
        throw err;
      }

      const messageId = `3EB0${crypto.randomBytes(9).toString('hex').toUpperCase()}`;
      sentMessages.set(messageId, { stickerMessage });

      await sock.relayMessage(recipientJid, { stickerMessage }, { messageId });

      return {
        messageId,
        recipientJid,
        wireCheck
      };
    }
  };
}
