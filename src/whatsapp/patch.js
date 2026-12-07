import { createRequire } from 'node:module';
import { TtlCache } from '../utils/ttlCache.js';

const require = createRequire(import.meta.url);
const protobuf = require('protobufjs/minimal');

export const FUTURE_PROOF_FIELD = 134;
export const FUTURE_PROOF_MESSAGE_FIELD = 1;
export const MESSAGE_STICKER_FIELD = 26;
export const STICKER_AUDIO_FIELD = 26;

export const FUTURE_PROOF_TAG = (FUTURE_PROOF_FIELD << 3) | 2;
export const FUTURE_PROOF_MESSAGE_TAG = (FUTURE_PROOF_MESSAGE_FIELD << 3) | 2;
export const MESSAGE_STICKER_TAG = (MESSAGE_STICKER_FIELD << 3) | 2;
export const STICKER_AUDIO_TAG = (STICKER_AUDIO_FIELD << 3) | 2;

export const AUDIO_PATCH_TTL_MS = 60 * 60 * 1000;
const PATCHED_SYMBOL = Symbol.for('audio-sticker-studio.message-encode-patched');

function parseFields(buffer) {
  const fields = [];
  const reader = protobuf.Reader.create(buffer);
  while (reader.pos < reader.len) {
    const tag = reader.uint32();
    const field = tag >>> 3;
    const wire = tag & 7;
    if (field === 0) {
      throw new Error('Número de campo protobuf inválido (0)');
    }
    if (wire === 2) {
      const payload = Buffer.from(reader.bytes());
      fields.push({ field, wire, payload });
    } else {
      reader.skipType(wire);
      fields.push({ field, wire, payload: null });
    }
  }
  return fields;
}

/**
 * Inspects raw encoded protobuf bytes to confirm the WhatsApp Audio Sticker structure:
 * Message (#134) -> FutureProofMessage (#1) -> Message (#26) -> StickerMessage (#26: AudioMessage).
 *
 * @param {Uint8Array | Buffer} encodedBuf
 */
export function inspectAudioStickerWire(encodedBuf) {
  try {
    const buf = Buffer.from(encodedBuf);
    const rootFields = parseFields(buf);
    const fpField = rootFields.find((f) => f.field === FUTURE_PROOF_FIELD && f.wire === 2);
    if (!fpField?.payload) {
      return { valid: false, reason: 'missing_tag_134' };
    }

    const fpFields = parseFields(fpField.payload);
    const innerMsgField = fpFields.find((f) => f.field === FUTURE_PROOF_MESSAGE_FIELD && f.wire === 2);
    if (!innerMsgField?.payload) {
      return { valid: false, reason: 'missing_tag_1_inside_134' };
    }

    const innerFields = parseFields(innerMsgField.payload);
    const stickerField = innerFields.find((f) => f.field === MESSAGE_STICKER_FIELD && f.wire === 2);
    if (!stickerField?.payload) {
      return { valid: false, reason: 'missing_tag_26_sticker' };
    }

    const stickerFields = parseFields(stickerField.payload);
    const audioField = stickerFields.find((f) => f.field === STICKER_AUDIO_FIELD && f.wire === 2);
    if (!audioField?.payload || audioField.payload.length === 0) {
      return { valid: false, reason: 'missing_tag_26_audio' };
    }

    return {
      valid: true,
      futureProofLen: fpField.payload.length,
      innerLen: innerMsgField.payload.length,
      stickerLen: stickerField.payload.length,
      audioLen: audioField.payload.length
    };
  } catch (err) {
    return { valid: false, reason: err.message };
  }
}

/**
 * Creates an isolated Audio Sticker protobuf encoder patch instance.
 */
export function createAudioStickerPatch({ ttlMs = AUDIO_PATCH_TTL_MS, maxEntries = 200 } = {}) {
  const pendingAudio = new TtlCache({ maxEntries, ttlMs });
  const keyOf = (fileSha256) => Buffer.from(fileSha256).toString('base64');

  function attachAudio(fileSha256, audioMessage) {
    if (!fileSha256 || !audioMessage) {
      throw new Error('fileSha256 e audioMessage são obrigatórios para registrar o áudio.');
    }
    pendingAudio.set(keyOf(fileSha256), audioMessage);
  }

  function detachAudio(fileSha256) {
    if (!fileSha256) return false;
    return pendingAudio.del(keyOf(fileSha256));
  }

  function installAudioStickerPatch(proto) {
    const Message = proto?.Message;
    if (!Message?.encode || !Message?.StickerMessage?.encode || !Message?.AudioMessage?.encode) {
      throw new Error('Objeto proto.Message inválido para instalar patch de Audio Sticker.');
    }
    if (Message.encode[PATCHED_SYMBOL]) {
      return;
    }

    // Ensure protobufjs Type.setup() runs first so lazy JIT compilation never overwrites our hook
    for (const type of [Message, Message.StickerMessage, Message.AudioMessage]) {
      if (typeof type.setup === 'function') {
        type.setup();
      }
    }

    const origEncode = Message.encode;
    const patchedEncode = function patchedMessageEncode(message, writer) {
      const sha = message?.stickerMessage?.fileSha256;
      const key = sha ? keyOf(sha) : null;

      if (key && pendingAudio.has(key)) {
        const audioMsg = pendingAudio.get(key);
        const w = writer || protobuf.Writer.create();

        const stickerBuf = Message.StickerMessage.encode(message.stickerMessage).finish();
        const audioBuf = Message.AudioMessage.encode(audioMsg).finish();

        const stickerWithAudio = Buffer.concat([
          stickerBuf,
          protobuf.Writer.create().uint32(STICKER_AUDIO_TAG).bytes(audioBuf).finish()
        ]);

        const innerMessage = protobuf.Writer.create()
          .uint32(MESSAGE_STICKER_TAG)
          .bytes(stickerWithAudio)
          .finish();

        const futureProof = protobuf.Writer.create()
          .uint32(FUTURE_PROOF_MESSAGE_TAG)
          .bytes(innerMessage)
          .finish();

        w.uint32(FUTURE_PROOF_TAG).bytes(futureProof);

        const rest = { ...message };
        delete rest.stickerMessage;
        origEncode.call(Message, rest, w);

        return w;
      }

      return origEncode.call(Message, message, writer);
    };

    patchedEncode[PATCHED_SYMBOL] = true;
    Message.encode = patchedEncode;
  }

  function verifyPatchSelfTest(proto) {
    installAudioStickerPatch(proto);

    const syntheticSha = Buffer.from('0123456789abcdef0123456789abcdef');
    const stickerMessage = proto.Message.StickerMessage.create({
      url: 'https://mmg.whatsapp.net/test-sticker',
      mimetype: 'image/webp',
      fileSha256: syntheticSha,
      fileLength: 1234,
      width: 512,
      height: 512,
      isAnimated: true
    });
    const audioMessage = proto.Message.AudioMessage.create({
      url: 'https://mmg.whatsapp.net/test-audio',
      mimetype: 'audio/ogg; codecs=opus',
      fileSha256: syntheticSha,
      fileLength: 567,
      seconds: 3,
      ptt: false
    });

    attachAudio(syntheticSha, audioMessage);
    try {
      const encodedWithAudio = proto.Message.encode({ stickerMessage }).finish();
      const check = inspectAudioStickerWire(encodedWithAudio);
      if (!check.valid) {
        throw new Error(`Auto-teste do patch Protobuf falhou: ${check.reason}`);
      }
    } finally {
      detachAudio(syntheticSha);
    }

    const encodedPlain = proto.Message.encode({ stickerMessage }).finish();
    const plainFields = parseFields(encodedPlain);
    if (plainFields.some((f) => f.field === FUTURE_PROOF_FIELD)) {
      throw new Error('Auto-teste do patch Protobuf falhou: sticker comum recebeu tag 134.');
    }

    return true;
  }

  return {
    attachAudio,
    detachAudio,
    installAudioStickerPatch,
    inspectAudioStickerWire,
    verifyPatchSelfTest
  };
}

const defaultPatch = createAudioStickerPatch();
export const {
  attachAudio,
  detachAudio,
  installAudioStickerPatch,
  verifyPatchSelfTest
} = defaultPatch;
