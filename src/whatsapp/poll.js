import crypto from 'node:crypto';
import { decryptPollVote, jidNormalizedUser } from '@whiskeysockets/baileys';

export const POLL_YES_OPTION = 'Sim, sou eu';
export const POLL_NO_OPTION = 'Não fui eu';

const YES_OPTION_HASH_HEX = crypto.createHash('sha256').update(POLL_YES_OPTION).digest('hex');
const NO_OPTION_HASH_HEX = crypto.createHash('sha256').update(POLL_NO_OPTION).digest('hex');

const APPROVE_TEXT_SET = new Set([
  'sim',
  's',
  '1',
  'yes',
  'sim, sou eu',
  'sim sou eu',
  'confirmar',
  'confirmo'
]);

const REJECT_TEXT_SET = new Set([
  'nao',
  'n',
  '2',
  'no',
  'nao fui eu',
  'recusar',
  'recuso',
  'bloquear'
]);

export function uniqueNormalizedJids(candidates = []) {
  const seen = new Set();
  const result = [];
  for (const raw of candidates) {
    if (!raw || typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    let normalized = trimmed;
    try {
      normalized = jidNormalizedUser(trimmed) || trimmed;
    } catch {
      normalized = trimmed;
    }
    if (!seen.has(normalized)) {
      seen.add(normalized);
      result.push(normalized);
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      result.push(trimmed);
    }
  }
  return result;
}

export function classifyPollSelectedOptions(selectedOptions = []) {
  if (!Array.isArray(selectedOptions) || selectedOptions.length === 0) {
    return null;
  }

  let hasYes = false;
  let hasNo = false;

  for (const optionHash of selectedOptions) {
    if (!optionHash) continue;
    const hex = Buffer.from(optionHash).toString('hex');
    if (hex === NO_OPTION_HASH_HEX) hasNo = true;
    if (hex === YES_OPTION_HASH_HEX) hasYes = true;
  }

  if (hasNo) return 'reject';
  if (hasYes) return 'approve';
  return null;
}

export function classifyTextDecision(rawText) {
  if (typeof rawText !== 'string') return null;
  const normalized = rawText
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();

  if (!normalized) return null;
  if (REJECT_TEXT_SET.has(normalized)) return 'reject';
  if (APPROVE_TEXT_SET.has(normalized)) return 'approve';
  return null;
}

export function tryDecryptVerificationVote({
  voteEncValue,
  pollMsgId,
  pollEncKey,
  pollCreatorCandidates = [],
  voterJidCandidates = [],
  decryptFn = decryptPollVote
}) {
  if (!voteEncValue || !pollMsgId || !pollEncKey) return null;

  const creators = uniqueNormalizedJids(pollCreatorCandidates);
  const voters = uniqueNormalizedJids(voterJidCandidates);

  for (const pollCreatorJid of creators) {
    for (const voterJid of voters) {
      try {
        const voteMsg = decryptFn(voteEncValue, {
          pollCreatorJid,
          pollMsgId,
          pollEncKey,
          voterJid
        });
        return {
          pollCreatorJid,
          voterJid,
          voteMsg
        };
      } catch {
        // GCM tag mismatch for this JID pair; try next candidate pair.
      }
    }
  }

  return null;
}
