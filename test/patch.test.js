import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createAudioStickerPatch, inspectAudioStickerWire } from '../src/whatsapp/patch.js';

const require = createRequire(import.meta.url);
const protobuf = require('protobufjs');

function createSyntheticProto() {
  const root = protobuf.Root.fromJSON({
    nested: {
      wa: {
        nested: {
          Message: {
            fields: {
              conversation: { type: 'string', id: 1 },
              audioMessage: { type: 'AudioMessage', id: 8 },
              stickerMessage: { type: 'StickerMessage', id: 26 },
              futureProofMessage: { type: 'FutureProofMessage', id: 134 }
            },
            nested: {
              StickerMessage: {
                fields: {
                  url: { type: 'string', id: 1 },
                  fileSha256: { type: 'bytes', id: 2 },
                  mimetype: { type: 'string', id: 4 },
                  width: { type: 'uint32', id: 7 },
                  height: { type: 'uint32', id: 6 },
                  isAnimated: { type: 'bool', id: 13 }
                }
              },
              AudioMessage: {
                fields: {
                  url: { type: 'string', id: 1 },
                  mimetype: { type: 'string', id: 2 },
                  fileSha256: { type: 'bytes', id: 3 },
                  seconds: { type: 'uint32', id: 5 },
                  ptt: { type: 'bool', id: 6 }
                }
              },
              FutureProofMessage: {
                fields: {
                  message: { type: 'Message', id: 1 }
                }
              }
            }
          }
        }
      }
    }
  });
  return { Message: root.lookupType('wa.Message') };
}

test('patch wraps registered stickerMessage in 134 -> 1 -> 26 -> [Sticker + 26: Audio]', () => {
  const proto = createSyntheticProto();
  const patch = createAudioStickerPatch();
  patch.installAudioStickerPatch(proto);

  const sha = Buffer.from('aabbccddeeff00112233445566778899', 'hex');
  const stickerMessage = proto.Message.StickerMessage.create({
    url: 'https://mmg.whatsapp.net/s/test',
    fileSha256: sha,
    mimetype: 'image/webp',
    width: 512,
    height: 512,
    isAnimated: true
  });
  const audioMessage = proto.Message.AudioMessage.create({
    url: 'https://mmg.whatsapp.net/a/test',
    mimetype: 'audio/ogg; codecs=opus',
    fileSha256: sha,
    seconds: 4,
    ptt: false
  });

  patch.attachAudio(sha, audioMessage);

  // Encode twice to simulate WhatsApp Signal retry re-encryption
  const firstEncoded = proto.Message.encode({ stickerMessage }).finish();
  const secondEncoded = proto.Message.encode({ stickerMessage }).finish();

  const wire1 = inspectAudioStickerWire(firstEncoded);
  const wire2 = inspectAudioStickerWire(secondEncoded);

  assert.equal(wire1.valid, true);
  assert.equal(wire2.valid, true);
  assert.ok(wire1.audioLen > 10);

  // Detaching removes the wrapper and sends a normal sticker
  patch.detachAudio(sha);
  const plainEncoded = proto.Message.encode({ stickerMessage }).finish();
  const plainWire = inspectAudioStickerWire(plainEncoded);
  assert.equal(plainWire.valid, false);
  assert.equal(plainWire.reason, 'missing_tag_134');
});

test('verifyPatchSelfTest succeeds and leaves non-registered stickers untouched', () => {
  const proto = createSyntheticProto();
  const patch = createAudioStickerPatch();
  assert.equal(patch.verifyPatchSelfTest(proto), true);
});
