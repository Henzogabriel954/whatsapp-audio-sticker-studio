/**
 * Normalizes a Brazilian or international phone number to WhatsApp digits (e.g. 55 + DDD + number).
 *
 * @param {string} input
 * @returns {{ normalized: string, formatted: string, fallbackJid: string }}
 */
export function normalizeWhatsAppPhone(input) {
  const raw = String(input ?? '').trim();
  const hasExplicitPlus = raw.startsWith('+');
  let digits = raw.replace(/\D/g, '');
  const hasInternationalZeroZero = digits.startsWith('00');

  // Strip international call prefix 00 if supplied
  if (hasInternationalZeroZero) {
    digits = digits.slice(2);
  }

  // Strip a single trunk leading 0 (e.g. 043999999999 -> 43999999999)
  if (!hasExplicitPlus && !hasInternationalZeroZero && digits.startsWith('0')) {
    digits = digits.slice(1);
  }

  if (!digits) {
    const err = new Error('Informe um número de WhatsApp válido com DDD.');
    err.statusCode = 400;
    throw err;
  }

  // Brazilian local format with DDD (10 or 11 digits, no explicit international prefix) -> prepend 55
  if (!hasExplicitPlus && !hasInternationalZeroZero && (digits.length === 10 || digits.length === 11) && !digits.startsWith('55')) {
    digits = `55${digits}`;
  }

  if (digits.startsWith('55') && (digits.length < 12 || digits.length > 13)) {
    const err = new Error('Número brasileiro inválido. Use DDD + número (ex: 43999999999).');
    err.statusCode = 400;
    throw err;
  }

  if (digits.length < 10 || digits.length > 15) {
    const err = new Error('Número de telefone inválido. Informe entre 10 e 15 dígitos.');
    err.statusCode = 400;
    throw err;
  }

  return {
    normalized: digits,
    formatted: formatWhatsAppPhone(digits),
    fallbackJid: `${digits}@s.whatsapp.net`
  };
}

export function formatWhatsAppPhone(digits) {
  if (digits.startsWith('55') && digits.length === 13) {
    return `+55 (${digits.slice(2, 4)}) ${digits.slice(4, 9)}-${digits.slice(9)}`;
  }
  if (digits.startsWith('55') && digits.length === 12) {
    return `+55 (${digits.slice(2, 4)}) ${digits.slice(4, 8)}-${digits.slice(8)}`;
  }
  return `+${digits}`;
}
