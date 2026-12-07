import dns from 'node:dns';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  generateWAMessageFromContent,
  jidNormalizedUser,
  makeCacheableSignalKeyStore,
  normalizeMessageContent,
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
import {
  POLL_NO_OPTION,
  POLL_YES_OPTION,
  buildVerificationButtonId,
  classifyPollSelectedOptions,
  classifyTextDecision,
  extractInteractiveButtonReply,
  tryDecryptVerificationVote
} from './poll.js';

const VERIFICATION_TEXT =
  'Foi pedido o cadastro de uma conta no HStick. Foi você que realizou esse pedido?';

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

function extractDigitsFromJid(jid) {
  if (!jid || typeof jid !== 'string') return '';
  return jid.split('@')[0].split(':')[0].replace(/\D/g, '');
}

function expandBrazilPhoneDigits(digits) {
  const results = [];
  if (!digits) return results;
  results.push(digits);
  if (digits.startsWith('55') && digits.length === 13) {
    results.push(digits.slice(0, 4) + digits.slice(5));
  } else if (digits.startsWith('55') && digits.length === 12) {
    results.push(`${digits.slice(0, 4)}9${digits.slice(4)}`);
  }
  return results;
}

export function createWhatsAppClient(initialHandlers = {}) {
  installAudioStickerPatch(proto);
  verifyPatchSelfTest(proto);

  const silentLogger = pino({ level: 'silent' });
  const msgRetryCounterCache = new TtlCache({ maxEntries: 5000, ttlMs: 60 * 60 * 1000 });
  const sentMessages = new TtlCache({ maxEntries: 500, ttlMs: 60 * 60 * 1000 });
  const sentBotMessageIds = new TtlCache({ maxEntries: 500, ttlMs: 60 * 60 * 1000 });
  const handlers = {
    findPendingById: initialHandlers.findPendingById || null,
    findPendingByVerificationMsgId: initialHandlers.findPendingByVerificationMsgId || null,
    findPendingByPollMsgId: initialHandlers.findPendingByPollMsgId || null,
    findLatestPendingByCandidates: initialHandlers.findLatestPendingByCandidates || null,
    onVerificationDecision: initialHandlers.onVerificationDecision || null
  };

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

      nextSock.ev.on('messages.upsert', (event) => {
        if (socketGen !== generation || stopped) return;
        const list = Array.isArray(event?.messages) ? event.messages : [];
        for (const msg of list) {
          handleIncomingMessage(nextSock, msg).catch((err) => {
            console.warn('[WA] Erro ao processar mensagem recebida:', err.message);
          });
        }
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
            console.log('[WA] Novo QR Code disponível no painel administrativo.');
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

  async function resolveKeyPhoneAndJidCandidates(activeSock, key) {
    const jids = [];
    const phones = [];
    const rawJids = [key?.remoteJid, key?.remoteJidAlt, key?.participant, key?.participantAlt];

    for (const raw of rawJids) {
      if (!raw || typeof raw !== 'string') continue;
      if (raw.endsWith('@g.us') || raw.endsWith('@broadcast') || raw === 'status@broadcast') continue;
      jids.push(raw);
      try {
        jids.push(jidNormalizedUser(raw));
      } catch {
        // ignore invalid JID formatting
      }
      if (raw.endsWith('@lid')) {
        try {
          const pnJid = await activeSock?.signalRepository?.lidMapping?.getPNForLID?.(raw);
          if (pnJid) {
            jids.push(pnJid, jidNormalizedUser(pnJid));
            for (const d of expandBrazilPhoneDigits(extractDigitsFromJid(pnJid))) {
              phones.push(d);
            }
          }
        } catch {
          // ignore LID lookup error
        }
      } else {
        for (const d of expandBrazilPhoneDigits(extractDigitsFromJid(raw))) {
          phones.push(d);
        }
      }
    }

    return {
      jids: [...new Set(jids)],
      phones: [...new Set(phones)]
    };
  }

  async function handleIncomingMessage(activeSock, msg) {
    if (!msg?.message || !msg?.key) return;
    const remoteJid = msg.key.remoteJid || '';
    if (remoteJid.endsWith('@g.us') || remoteJid.endsWith('@broadcast') || remoteJid === 'status@broadcast') {
      return;
    }

    const content = normalizeMessageContent(msg.message) || msg.message;

    if (content?.pollUpdateMessage) {
      const creationKey = content.pollUpdateMessage.pollCreationMessageKey;
      const pollMsgId = creationKey?.id;
      const pending = handlers.findPendingByPollMsgId?.(pollMsgId);
      if (!pending || !pending.pollEncKeyB64 || !content.pollUpdateMessage.vote) {
        return;
      }

      let pendingLid = null;
      try {
        pendingLid = await activeSock?.signalRepository?.lidMapping?.getLIDForPN?.(pending.jid);
      } catch {
        pendingLid = null;
      }
      const keyCandidates = await resolveKeyPhoneAndJidCandidates(activeSock, msg.key);

      const decrypted = tryDecryptVerificationVote({
        voteEncValue: content.pollUpdateMessage.vote,
        pollMsgId,
        pollEncKey: Buffer.from(pending.pollEncKeyB64, 'base64'),
        pollCreatorCandidates: [
          pending.pollCreatorJid,
          creationKey?.participant,
          creationKey?.remoteJid,
          activeSock.user?.id,
          activeSock.user?.lid
        ],
        voterJidCandidates: [
          ...keyCandidates.jids,
          pending.jid,
          pendingLid,
          activeSock.user?.id,
          activeSock.user?.lid
        ]
      });

      if (!decrypted) {
        console.warn(`[WA] Falha ao descriptografar voto da enquete ${pollMsgId}.`);
        return;
      }

      const decision = classifyPollSelectedOptions(decrypted.voteMsg?.selectedOptions);
      if (!decision) return;

      await handlers.onVerificationDecision?.({
        pending,
        decision,
        via: 'poll',
        replyJid: msg.key.remoteJid || pending.jid
      });
      return;
    }

    if (sentBotMessageIds.get(msg.key.id)) {
      return;
    }

    const buttonReply = extractInteractiveButtonReply(content);
    if (buttonReply) {
      const candidates = await resolveKeyPhoneAndJidCandidates(activeSock, msg.key);
      let pending = null;
      let decision = null;

      if (buttonReply.parsedId) {
        const candidatePending = handlers.findPendingById?.(buttonReply.parsedId.pendingId);
        const matchesSender =
          candidatePending &&
          (candidates.jids.includes(candidatePending.jid) ||
            candidates.phones.includes(candidatePending.phone) ||
            (buttonReply.stanzaId && buttonReply.stanzaId === candidatePending.verificationMsgId));
        if (matchesSender) {
          pending = candidatePending;
          decision = buttonReply.parsedId.decision;
        }
      }

      if (!pending && buttonReply.stanzaId) {
        pending = handlers.findPendingByVerificationMsgId?.(buttonReply.stanzaId) || null;
        decision = classifyTextDecision(buttonReply.displayText);
      }

      if (!pending) {
        pending = handlers.findLatestPendingByCandidates?.(candidates) || null;
        decision = decision || classifyTextDecision(buttonReply.displayText);
      }

      if (pending && decision) {
        await handlers.onVerificationDecision?.({
          pending,
          decision,
          via: 'button',
          replyJid: msg.key.remoteJid || pending.jid
        });
      }
      return;
    }

    const rawText = content?.conversation || content?.extendedTextMessage?.text || '';
    const decision = classifyTextDecision(rawText);
    if (!decision) return;

    const candidates = await resolveKeyPhoneAndJidCandidates(activeSock, msg.key);
    const pending = handlers.findLatestPendingByCandidates?.(candidates);
    if (!pending) return;

    await handlers.onVerificationDecision?.({
      pending,
      decision,
      via: 'text',
      replyJid: msg.key.remoteJid || pending.jid
    });
  }

  return {
    setVerificationHandlers(nextHandlers = {}) {
      if ('findPendingById' in nextHandlers) {
        handlers.findPendingById = nextHandlers.findPendingById;
      }
      if ('findPendingByVerificationMsgId' in nextHandlers) {
        handlers.findPendingByVerificationMsgId = nextHandlers.findPendingByVerificationMsgId;
      }
      if ('findPendingByPollMsgId' in nextHandlers) {
        handlers.findPendingByPollMsgId = nextHandlers.findPendingByPollMsgId;
      }
      if ('findLatestPendingByCandidates' in nextHandlers) {
        handlers.findLatestPendingByCandidates = nextHandlers.findLatestPendingByCandidates;
      }
      if ('onVerificationDecision' in nextHandlers) {
        handlers.onVerificationDecision = nextHandlers.onVerificationDecision;
      }
    },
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

    async sendVerificationPrompt({
      pendingId,
      phone,
      ttlMinutes = 10,
      mode = config.verificationMessageMode
    }) {
      if (!sock || !connected) {
        const err = new Error('WhatsApp não está conectado no momento para enviar confirmação.');
        err.statusCode = 503;
        throw err;
      }

      const rawJid = await resolveRecipientJid(phone);
      const recipientJid = jidNormalizedUser(rawJid) || rawJid;

      if (mode === 'text') {
        const sent = await sock.sendMessage(recipientJid, {
          text: `${VERIFICATION_TEXT}\n\nResponda SIM para confirmar ou NAO para cancelar.`
        });
        if (sent?.key?.id) {
          sentMessages.set(sent.key.id, sent.message);
          sentBotMessageIds.set(sent.key.id, true);
        }
        return {
          recipientJid,
          verificationMode: 'text',
          verificationMsgId: sent?.key?.id || null,
          pollMsgId: null,
          pollCreatorJid: null,
          pollEncKeyB64: null
        };
      }

      if (mode === 'poll') {
        const pollName = `${VERIFICATION_TEXT}\n(Ou responda SIM / NAO em até ${ttlMinutes} min)`;
        const sent = await sock.sendMessage(recipientJid, {
          poll: {
            name: pollName,
            values: [POLL_YES_OPTION, POLL_NO_OPTION],
            selectableCount: 1
          }
        });

        const pollMsgId = sent?.key?.id;
        const pollEncKey = sent?.message?.messageContextInfo?.messageSecret;
        if (!pollMsgId || !pollEncKey) {
          const err = new Error('Não foi possível obter os metadados criptográficos da enquete.');
          err.statusCode = 500;
          throw err;
        }

        sentMessages.set(pollMsgId, sent.message);
        sentBotMessageIds.set(pollMsgId, true);

        return {
          recipientJid,
          verificationMode: 'poll',
          verificationMsgId: pollMsgId,
          pollMsgId,
          pollCreatorJid: sock.user?.id ? jidNormalizedUser(sock.user.id) : null,
          pollEncKeyB64: Buffer.from(pollEncKey).toString('base64')
        };
      }

      const userJid = sock.user?.id ? jidNormalizedUser(sock.user.id) : undefined;
      const fullMsg = generateWAMessageFromContent(
        recipientJid,
        {
          viewOnceMessage: {
            message: {
              messageContextInfo: {
                deviceListMetadata: {},
                deviceListMetadataVersion: 2
              },
              interactiveMessage: proto.Message.InteractiveMessage.create({
                body: proto.Message.InteractiveMessage.Body.create({
                  text: VERIFICATION_TEXT
                }),
                footer: proto.Message.InteractiveMessage.Footer.create({
                  text: 'HStick · Ou responda SIM ou NAO'
                }),
                nativeFlowMessage: proto.Message.InteractiveMessage.NativeFlowMessage.create({
                  buttons: [
                    {
                      name: 'quick_reply',
                      buttonParamsJson: JSON.stringify({
                        display_text: POLL_YES_OPTION,
                        id: buildVerificationButtonId('approve', pendingId)
                      })
                    },
                    {
                      name: 'quick_reply',
                      buttonParamsJson: JSON.stringify({
                        display_text: POLL_NO_OPTION,
                        id: buildVerificationButtonId('reject', pendingId)
                      })
                    }
                  ]
                })
              })
            }
          }
        },
        userJid ? { userJid } : {}
      );

      await sock.relayMessage(recipientJid, fullMsg.message, {
        messageId: fullMsg.key.id,
        additionalNodes: [
          {
            tag: 'biz',
            attrs: {},
            content: [
              {
                tag: 'interactive',
                attrs: { type: 'native_flow', v: '1' },
                content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }]
              }
            ]
          },
          {
            tag: 'bot',
            attrs: { biz_bot: '1' }
          }
        ]
      });

      sentMessages.set(fullMsg.key.id, fullMsg.message);
      sentBotMessageIds.set(fullMsg.key.id, true);

      return {
        recipientJid,
        verificationMode: 'buttons',
        verificationMsgId: fullMsg.key.id,
        pollMsgId: null,
        pollCreatorJid: null,
        pollEncKeyB64: null
      };
    },

    async sendVerificationPoll(opts) {
      return this.sendVerificationPrompt({ ...opts, mode: 'poll' });
    },

    async sendText(jid, text) {
      if (!sock || !connected || !jid || !text) return null;
      const sent = await sock.sendMessage(jid, { text });
      if (sent?.key?.id) {
        sentBotMessageIds.set(sent.key.id, true);
      }
      return sent;
    },

    async sendAudioSticker({ phone, jid, webpBuffer, oggBuffer, durationSec, isAnimated = true, waveform }) {
      if (!sock || !connected) {
        const err = new Error('WhatsApp não está conectado. Escaneie o QR Code antes de enviar.');
        err.statusCode = 503;
        throw err;
      }

      const recipientJid = jid || (await resolveRecipientJid(phone));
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
