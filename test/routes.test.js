import { webcrypto } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

if (!globalThis.crypto) {
  globalThis.crypto = webcrypto;
}
process.env.REQUIRE_ADMIN_AUTH = 'true';
process.env.ADMIN_EMAIL = 'admin@test.local';
process.env.ADMIN_PASSWORD = 'UnitTestAdminPassword123';

const { errorHandler } = await import('../src/middleware/errorHandler.js');
const { createAdminApiRouter } = await import('../src/routes/adminApi.js');
const { createPublicApiRouter } = await import('../src/routes/publicApi.js');
const { createStore } = await import('../src/storage/store.js');

function startTestApp(mountPath, router) {
  const app = express();
  app.use(mountPath, router);
  app.use('/api', (_req, res) => {
    res.status(404).json({ ok: false, code: 'NOT_FOUND' });
  });
  app.use(errorHandler);
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(() => r()))
      });
    });
  });
}

test('public and admin routers isolate QR, admin email/password auth, registration claim, and account routes', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sticker-routes-test-'));
  const store = createStore({ dataDir: dir, defaultDailyLimit: 2 });
  await store.init();

  const whatsappMock = {
    getStatus: () => ({ phase: 'open', connected: true, me: { id: '554388339954:1@s.whatsapp.net' } }),
    getQr: () => ({ phase: 'open', connected: true, qrDataUrl: null }),
    reconnect: async () => {},
    logout: async () => {},
    sendVerificationPrompt: async ({ phone }) => ({
      recipientJid: `${phone}@s.whatsapp.net`,
      verificationMode: 'text',
      verificationMsgId: 'TEXT_ROUTE_1',
      pollMsgId: null,
      pollCreatorJid: null,
      pollEncKeyB64: null
    })
  };

  const publicSrv = await startTestApp(
    '/api',
    createPublicApiRouter({ whatsapp: whatsappMock, ffmpegStatus: { ok: true }, store })
  );
  const adminSrv = await startTestApp(
    '/api/admin',
    createAdminApiRouter({ whatsapp: whatsappMock, ffmpegStatus: { ok: true }, store })
  );

  try {
    // Public config reflects text mode cleanly
    const cfgRes = await fetch(`${publicSrv.baseUrl}/api/config`);
    const cfgJson = await cfgRes.json();
    assert.equal(cfgJson.verificationMode, 'text');
    assert.equal(cfgJson.pollYesOption, 'Sim');
    assert.equal(cfgJson.pollNoOption, 'Não');

    // Public site must NOT expose QR or admin routes
    const qrOnPublic = await fetch(`${publicSrv.baseUrl}/api/qr`);
    assert.equal(qrOnPublic.status, 404);

    // Public send must require logged-in verified user BEFORE upload
    const unauthSend = await fetch(`${publicSrv.baseUrl}/api/send-audio-sticker`, { method: 'POST' });
    assert.equal(unauthSend.status, 401);

    // Admin site must enforce email/password auth
    const unauthAdmin = await fetch(`${adminSrv.baseUrl}/api/admin/overview`);
    assert.equal(unauthAdmin.status, 401);

    const wrongAdminLogin = await fetch(`${adminSrv.baseUrl}/api/admin/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@test.local', password: 'wrong-password' })
    });
    assert.equal(wrongAdminLogin.status, 401);

    const validAdminLogin = await fetch(`${adminSrv.baseUrl}/api/admin/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'ADMIN@TEST.LOCAL', password: 'UnitTestAdminPassword123' })
    });
    assert.equal(validAdminLogin.status, 200);
    const adminCookie = validAdminLogin.headers.get('set-cookie').split(';')[0];

    // User registration + simulated WhatsApp Poll approval + browser claim
    const regRes = await fetch(`${publicSrv.baseUrl}/api/accounts/register-start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Ana',
        phone: '43999994444',
        password: 'password123'
      })
    });
    assert.equal(regRes.status, 201);
    const regData = await regRes.json();

    await store.applyVerificationDecision({
      pendingId: regData.pending.id,
      decision: 'approve',
      via: 'text'
    });

    const claimRes = await fetch(`${publicSrv.baseUrl}/api/accounts/register-claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pendingId: regData.pending.id,
        claimToken: regData.claimToken
      })
    });
    assert.equal(claimRes.status, 200);
    const userCookie = claimRes.headers.get('set-cookie').split(';')[0];

    // Admin cookie MUST NOT authenticate on public user routes and vice versa
    const crossPublic = await fetch(`${publicSrv.baseUrl}/api/auth/me`, {
      headers: { cookie: adminCookie }
    });
    const crossPublicJson = await crossPublic.json();
    assert.equal(crossPublicJson.authenticated, false);

    const crossAdmin = await fetch(`${adminSrv.baseUrl}/api/admin/overview`, {
      headers: { cookie: userCookie }
    });
    assert.equal(crossAdmin.status, 401);

    // Legit user sees their verified account & 2/day quota
    const meRes = await fetch(`${publicSrv.baseUrl}/api/auth/me`, {
      headers: { cookie: userCookie }
    });
    const meJson = await meRes.json();
    assert.equal(meJson.authenticated, true);
    assert.equal(meJson.account.phone, '5543999994444');
    assert.equal(meJson.account.quota.limit, 2);

    // Legit admin manages quota via admin port
    const adminOverview = await fetch(`${adminSrv.baseUrl}/api/admin/overview`, {
      headers: { cookie: adminCookie }
    });
    assert.equal(adminOverview.status, 200);
    const ovJson = await adminOverview.json();
    assert.equal(ovJson.accounts.length, 1);

    const updateLimit = await fetch(
      `${adminSrv.baseUrl}/api/admin/accounts/${meJson.account.id}`,
      {
        method: 'PATCH',
        headers: { cookie: adminCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ dailyLimit: 5 })
      }
    );
    assert.equal(updateLimit.status, 200);
    const updJson = await updateLimit.json();
    assert.equal(updJson.account.quota.limit, 5);
  } finally {
    await publicSrv.close();
    await adminSrv.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
