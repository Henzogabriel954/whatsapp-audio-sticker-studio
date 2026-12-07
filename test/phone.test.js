import assert from 'node:assert/strict';
import test from 'node:test';
import { formatWhatsAppPhone, normalizeWhatsAppPhone } from '../src/utils/phone.js';

test('normalizes 11-digit Brazilian mobile with DDD to 55 + DDD + number', () => {
  const result = normalizeWhatsAppPhone('43999999999');
  assert.equal(result.normalized, '5543999999999');
  assert.equal(result.fallbackJid, '5543999999999@s.whatsapp.net');
  assert.equal(result.formatted, '+55 (43) 99999-9999');
});

test('normalizes formatted Brazilian number with +55 and punctuation', () => {
  const result = normalizeWhatsAppPhone('+55 (43) 99888-7766');
  assert.equal(result.normalized, '5543998887766');
});

test('strips leading zero from trunk-prefixed Brazilian number', () => {
  const result = normalizeWhatsAppPhone('043999999999');
  assert.equal(result.normalized, '5543999999999');
});

test('normalizes 10-digit Brazilian landline number', () => {
  const result = normalizeWhatsAppPhone('(43) 3322-1100');
  assert.equal(result.normalized, '554333221100');
  assert.equal(formatWhatsAppPhone(result.normalized), '+55 (43) 3322-1100');
});

test('preserves valid international numbers', () => {
  const result = normalizeWhatsAppPhone('+1 415 555 2671');
  assert.equal(result.normalized, '14155552671');
});

test('rejects invalid or empty numbers with statusCode 400', () => {
  assert.throws(() => normalizeWhatsAppPhone(''), (err) => err.statusCode === 400);
  assert.throws(() => normalizeWhatsAppPhone('12345'), (err) => err.statusCode === 400);
  assert.throws(() => normalizeWhatsAppPhone('5543999'), (err) => err.statusCode === 400);
});
