import crypto from 'node:crypto';
import { decryptPollVote, jidNormalizedUser } from '@whiskeysockets/baileys';

export const POLL_YES_OPTION = 'Sim';
export const POLL_NO_OPTION = 'Não';
export const BUTTON_ID_PREFIX = 'hstick_reg:';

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

export function buildVerificationButtonId(decision, pendingId) {
  if (decision !== 'approve' && decision !== 'reject') {
    throw new Error(`Decisão de botão inválida: "${decision}"`);
  }
  if (!pendingId || typeof pendingId !== 'string') {
    throw new Error('pendingId obrigatório para gerar ID de botão.');
  }
  return `${BUTTON_ID_PREFIX}${decision}:${pendingId}`;
}

export function parseVerificationButtonId(rawId) {
  if (typeof rawId !== 'string' || !rawId.startsWith(BUTTON_ID_PREFIX)) return null;
  const rest = rawId.slice(BUTTON_ID_PREFIX.length);
  const colonIdx = rest.indexOf(':');
  if (colonIdx <= 0) return null;
  const decision = rest.slice(0, colonIdx);
  const pendingId = rest.slice(colonIdx + 1).trim();
  if ((decision !== 'approve' && decision !== 'reject') || !pendingId) {
    return null;
  }
  return { decision, pendingId };
}

export function extractInteractiveButtonReply(content) {
  if (!content || typeof content !== 'object') return null;

  if (content.interactiveResponseMessage) {
    const ir = content.interactiveResponseMessage;
    const stanzaId = ir.contextInfo?.stanzaId || null;
    const paramsJsonStr = ir.nativeFlowResponseMessage?.paramsJson || '';
    let buttonId = '';
    if (paramsJsonStr) {
      try {
        const parsedParams = JSON.parse(paramsJsonStr);
        buttonId = String(parsedParams?.id || parsedParams?.selectedId || '').trim();
      } catch {
        buttonId = '';
      }
    }
    const displayText = String(ir.body?.text || '').trim();
    return {
      buttonId,
      displayText,
      stanzaId,
      parsedId: parseVerificationButtonId(buttonId)
    };
  }

  if (content.templateButtonReplyMessage) {
    const tr = content.templateButtonReplyMessage;
    const buttonId = String(tr.selectedId || '').trim();
    const displayText = String(tr.selectedDisplayText || '').trim();
    const stanzaId = tr.contextInfo?.stanzaId || null;
    return {
      buttonId,
      displayText,
      stanzaId,
      parsedId: parseVerificationButtonId(buttonId)
    };
  }

  if (content.buttonsResponseMessage) {
    const br = content.buttonsResponseMessage;
    const buttonId = String(br.selectedButtonId || '').trim();
    const displayText = String(br.selectedDisplayText || '').trim();
    const stanzaId = br.contextInfo?.stanzaId || null;
    return {
      buttonId,
      displayText,
      stanzaId,
      parsedId: parseVerificationButtonId(buttonId)
    };
  }

  return null;
}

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
