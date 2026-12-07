import crypto, { webcrypto } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';

if (!globalThis.crypto) {
  globalThis.crypto = webcrypto;
}

const { generateWAMessageFromContent, proto } = await import('@whiskeysockets/baileys');
const { aesEncryptGCM, hmacSign } = await import('@whiskeysockets/baileys/lib/Utils/crypto.js');
const {
  POLL_NO_OPTION,
  POLL_YES_OPTION,
  buildVerificationButtonId,
  classifyPollSelectedOptions,
  classifyTextDecision,
  extractInteractiveButtonReply,
  parseVerificationButtonId,
  tryDecryptVerificationVote
} = await import('../src/whatsapp/poll.js');

function encryptMockPollVote({ optionName, pollMsgId, pollCreatorJid, pollEncKey, voterJid }) {
  const optionHash = crypto.createHash('sha256').update(optionName).digest();
  const payload = proto.Message.PollVoteMessage.encode({ selectedOptions: [optionHash] }).finish();

  const sign = Buffer.concat([
    Buffer.from(pollMsgId),
    Buffer.from(pollCreatorJid),
    Buffer.from(voterJid),
    Buffer.from('Poll Vote'),
    new Uint8Array([1])
  ]);
  const key0 = hmacSign(pollEncKey, new Uint8Array(32), 'sha256');
  const encKey = hmacSign(sign, key0, 'sha256');
  const iv = crypto.randomBytes(12);
  const aad = Buffer.from(`${pollMsgId}\u0000${voterJid}`);
  const encPayload = aesEncryptGCM(payload, encKey, iv, aad);

  return { encPayload, encIv: iv };
}

test('classifyTextDecision handles accent-insensitive replies and ignores normal chat', () => {
  assert.equal(classifyTextDecision('Sim'), 'approve');
  assert.equal(classifyTextDecision('  SIM, SOU EU  '), 'approve');
  assert.equal(classifyTextDecision('1'), 'approve');
  assert.equal(classifyTextDecision('Não'), 'reject');
  assert.equal(classifyTextDecision('nao fui eu'), 'reject');
  assert.equal(classifyTextDecision('2'), 'reject');
  assert.equal(classifyTextDecision('oi tudo bem?'), null);
  assert.equal(classifyTextDecision('simulado'), null);
});

test('button ID helpers encode and parse HStick verification decisions strictly', () => {
  const approveId = buildVerificationButtonId('approve', 'reg_abc123');
  const rejectId = buildVerificationButtonId('reject', 'reg_abc123');

  assert.equal(approveId, 'hstick_reg:approve:reg_abc123');
  assert.equal(rejectId, 'hstick_reg:reject:reg_abc123');
  assert.deepEqual(parseVerificationButtonId(approveId), {
    decision: 'approve',
    pendingId: 'reg_abc123'
  });
  assert.deepEqual(parseVerificationButtonId(rejectId), {
    decision: 'reject',
    pendingId: 'reg_abc123'
  });
  assert.equal(parseVerificationButtonId('hstick_reg:other:reg_abc123'), null);
  assert.equal(parseVerificationButtonId('random_id'), null);
});

test('extractInteractiveButtonReply parses nativeFlow, template, and legacy button replies', () => {
  const nativeReply = extractInteractiveButtonReply({
    interactiveResponseMessage: {
      body: { text: 'Sim' },
      nativeFlowResponseMessage: {
        paramsJson: JSON.stringify({ id: 'hstick_reg:approve:reg_111' })
      },
      contextInfo: { stanzaId: 'ORIG_MSG_1' }
    }
  });
  assert.deepEqual(nativeReply, {
    buttonId: 'hstick_reg:approve:reg_111',
    displayText: 'Sim',
    stanzaId: 'ORIG_MSG_1',
    parsedId: { decision: 'approve', pendingId: 'reg_111' }
  });

  const templateReply = extractInteractiveButtonReply({
    templateButtonReplyMessage: {
      selectedId: 'hstick_reg:reject:reg_222',
      selectedDisplayText: 'Não',
      contextInfo: { stanzaId: 'ORIG_MSG_2' }
    }
  });
  assert.deepEqual(templateReply?.parsedId, { decision: 'reject', pendingId: 'reg_222' });
  assert.equal(templateReply?.stanzaId, 'ORIG_MSG_2');

  const legacyReply = extractInteractiveButtonReply({
    buttonsResponseMessage: {
      selectedButtonId: 'custom',
      selectedDisplayText: 'Não',
      contextInfo: { stanzaId: 'ORIG_MSG_3' }
    }
  });
  assert.equal(legacyReply?.displayText, 'Não');
  assert.equal(legacyReply?.parsedId, null);
  assert.equal(extractInteractiveButtonReply({ conversation: 'Sim' }), null);
});

test('interactiveMessage quick_reply prompt encodes clean HStick payload without emojis in Baileys 7.0.2', () => {
  const promptText =
    'Foi pedido o cadastro de uma conta no HStick. Foi você que realizou esse pedido?';
  const msg = generateWAMessageFromContent(
    '5543999991111@s.whatsapp.net',
    {
      viewOnceMessage: {
        message: {
          messageContextInfo: {
            deviceListMetadata: {},
            deviceListMetadataVersion: 2
          },
          interactiveMessage: proto.Message.InteractiveMessage.create({
            body: proto.Message.InteractiveMessage.Body.create({ text: promptText }),
            footer: proto.Message.InteractiveMessage.Footer.create({
              text: 'HStick · Ou responda SIM ou NAO'
            }),
            nativeFlowMessage: proto.Message.InteractiveMessage.NativeFlowMessage.create({
              buttons: [
                {
                  name: 'quick_reply',
                  buttonParamsJson: JSON.stringify({
                    display_text: POLL_YES_OPTION,
                    id: buildVerificationButtonId('approve', 'reg_test1')
                  })
                },
                {
                  name: 'quick_reply',
                  buttonParamsJson: JSON.stringify({
                    display_text: POLL_NO_OPTION,
                    id: buildVerificationButtonId('reject', 'reg_test1')
                  })
                }
              ]
            })
          })
        }
      }
    },
    { userJid: '554388339954@s.whatsapp.net' }
  );

  const bytes = proto.Message.encode(msg.message).finish();
  const decoded = proto.Message.decode(bytes);
  const interactive = decoded.viewOnceMessage.message.interactiveMessage;
  assert.equal(interactive.body.text, promptText);
  assert.equal(/\p{Extended_Pictographic}/u.test(interactive.body.text), false);
  const parsedBtns = interactive.nativeFlowMessage.buttons.map((b) => JSON.parse(b.buttonParamsJson));
  assert.deepEqual(parsedBtns, [
    { display_text: 'Sim', id: 'hstick_reg:approve:reg_test1' },
    { display_text: 'Não', id: 'hstick_reg:reject:reg_test1' }
  ]);
});

test('tryDecryptVerificationVote decrypts real PollVoteMessage even when voter uses LID JID', () => {
  const pollEncKey = crypto.randomBytes(32);
  const pollMsgId = '3EB0TESTPOLL123';
  const pollCreatorJid = '554388339954@s.whatsapp.net';
  const voterLidJid = '1999888777666@lid';

  const yesEnc = encryptMockPollVote({
    optionName: POLL_YES_OPTION,
    pollMsgId,
    pollCreatorJid,
    pollEncKey,
    voterJid: voterLidJid
  });

  const yesResult = tryDecryptVerificationVote({
    voteEncValue: yesEnc,
    pollMsgId,
    pollEncKey,
    pollCreatorCandidates: [pollCreatorJid],
    voterJidCandidates: ['5543999991111@s.whatsapp.net', voterLidJid]
  });

  assert.ok(yesResult);
  assert.equal(yesResult.voterJid, voterLidJid);
  assert.equal(classifyPollSelectedOptions(yesResult.voteMsg.selectedOptions), 'approve');

  const noEnc = encryptMockPollVote({
    optionName: POLL_NO_OPTION,
    pollMsgId,
    pollCreatorJid,
    pollEncKey,
    voterJid: '5543999991111@s.whatsapp.net'
  });

  const noResult = tryDecryptVerificationVote({
    voteEncValue: noEnc,
    pollMsgId,
    pollEncKey,
    pollCreatorCandidates: [pollCreatorJid],
    voterJidCandidates: ['5543999991111@s.whatsapp.net']
  });

  assert.ok(noResult);
  assert.equal(classifyPollSelectedOptions(noResult.voteMsg.selectedOptions), 'reject');
  assert.equal(classifyPollSelectedOptions([]), null);
});
