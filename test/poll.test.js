import crypto, { webcrypto } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';

if (!globalThis.crypto) {
  globalThis.crypto = webcrypto;
}

const { proto } = await import('@whiskeysockets/baileys');
const { aesEncryptGCM, hmacSign } = await import('@whiskeysockets/baileys/lib/Utils/crypto.js');
const {
  POLL_NO_OPTION,
  POLL_YES_OPTION,
  classifyPollSelectedOptions,
  classifyTextDecision,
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
