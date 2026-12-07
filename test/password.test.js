import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSetCookieHeader,
  createSignedToken,
  hashPassword,
  parseCookies,
  validatePasswordStrength,
  verifyPassword,
  verifySignedToken
} from '../src/utils/password.js';

test('validatePasswordStrength enforces minimum and maximum bounds', () => {
  assert.equal(validatePasswordStrength('12345').valid, false);
  assert.equal(validatePasswordStrength('123456').valid, true);
  assert.equal(validatePasswordStrength('a'.repeat(129)).valid, false);
});

test('hashPassword + verifyPassword uses salted scrypt and constant-time check', async () => {
  const hashA = await hashPassword('segredo-forte');
  const hashB = await hashPassword('segredo-forte');

  assert.notEqual(hashA, hashB);
  assert.equal(hashA.startsWith('scrypt$'), true);
  assert.equal(await verifyPassword('segredo-forte', hashA), true);
  assert.equal(await verifyPassword('senha-errada', hashA), false);
  assert.equal(await verifyPassword('segredo-forte', 'invalid-hash'), false);
});

test('signed tokens enforce scope isolation, expiry, and integrity', async () => {
  const secret = 'test-signing-secret-123';
  const userToken = createSignedToken({
    scope: 'user',
    sub: 'acc_123',
    tokenVersion: 2,
    maxAgeSec: 60,
    secret
  });

  const decodedUser = verifySignedToken(userToken, { scope: 'user', secret });
  assert.equal(decodedUser.sub, 'acc_123');
  assert.equal(decodedUser.tv, 2);

  // Scoped cross-validation must reject admin check using user token
  assert.equal(verifySignedToken(userToken, { scope: 'admin', secret }), null);
  assert.equal(verifySignedToken(userToken, { scope: 'user', secret: 'wrong-secret' }), null);
  assert.equal(verifySignedToken(`${userToken}tamper`, { scope: 'user', secret }), null);

  const expiredToken = createSignedToken({
    scope: 'user',
    sub: 'acc_123',
    maxAgeSec: -1,
    secret
  });
  assert.equal(verifySignedToken(expiredToken, { scope: 'user', secret }), null);
});

test('parseCookies and buildSetCookieHeader handle cookie encoding cleanly', () => {
  const header = buildSetCookieHeader({
    name: 'studio_user_session',
    value: 'abc.def+123',
    maxAgeSec: 3600,
    secure: false
  });
  assert.match(header, /HttpOnly/);
  assert.match(header, /SameSite=Strict/);
  assert.doesNotMatch(header, /; Secure/);

  const parsed = parseCookies(`foo=bar; studio_user_session=${encodeURIComponent('abc.def+123')}`);
  assert.equal(parsed.foo, 'bar');
  assert.equal(parsed.studio_user_session, 'abc.def+123');
});
