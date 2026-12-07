import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createStore } from '../src/storage/store.js';
import { hashPassword } from '../src/utils/password.js';

async function withTempStore({ nowStart = Date.UTC(2026, 11, 7, 15, 0, 0), defaultDailyLimit = 2 } = {}, fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sticker-store-test-'));
  let now = nowStart;
  const makeStore = () =>
    createStore({
      dataDir: dir,
      defaultDailyLimit,
      timezone: 'America/Sao_Paulo',
      registrationTtlMs: 10 * 60 * 1000,
      phoneCooldownMs: 60 * 1000,
      phoneRejectionBlockMs: 30 * 60 * 1000,
      nowFn: () => now
    });

  const store = makeStore();
  await store.init();
  try {
    await fn({
      dir,
      store,
      makeStore,
      advanceMs: (ms) => {
        now += ms;
      }
    });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test('account verification via poll activates account, prevents hijacked claim, and locks 2/day quota', async () => {
  await withTempStore({}, async ({ store, advanceMs }) => {
    const pwHash = await hashPassword('minha-senha-123');
    store.checkRegistrationEligibility('5543999991111');

    const pendingId = store.generatePendingId();
    const { pending, claimToken } = await store.startPendingRegistration({
      pendingId,
      name: 'Maria',
      phone: '5543999991111',
      formattedPhone: '+55 (43) 99999-1111',
      jid: '5543999991111@s.whatsapp.net',
      passwordHash: pwHash,
      verificationMode: 'buttons',
      verificationMsgId: 'BTN_MSG_1'
    });

    assert.equal(pending.id, pendingId);
    assert.equal(pending.status, 'awaiting_confirmation');
    assert.ok(store.findPendingById(pendingId));
    assert.ok(store.findPendingByVerificationMsgId('BTN_MSG_1'));
    assert.ok(store.findLatestPendingByCandidates({ phones: ['5543999991111'] }));

    await assert.rejects(
      () => store.getPendingRegistrationStatus(pending.id, 'wrong-token'),
      (err) => err.statusCode === 403
    );

    const decision = await store.applyVerificationDecision({
      pendingId: pending.id,
      decision: 'approve',
      via: 'button'
    });
    assert.equal(decision.ok, true);
    assert.equal(decision.action, 'approved');
    assert.equal(decision.pending.decidedVia, 'button');
    assert.equal(decision.account.quota.limit, 2);

    // Duplicate registration blocked for already verified phone
    assert.throws(
      () => store.checkRegistrationEligibility('5543999991111'),
      (err) => err.statusCode === 409
    );

    const claimed = await store.claimVerifiedRegistration(pending.id, claimToken);
    assert.equal(claimed.account.phone, '5543999991111');

    // Double claim rejected cleanly
    await assert.rejects(
      () => store.claimVerifiedRegistration(pending.id, claimToken),
      (err) => err.statusCode === 409
    );

    // Reserve + fail + release refunds slot
    const r1 = await store.reserveStickerQuota(claimed.account.id);
    assert.equal(r1.account.quota.used, 1);
    await store.releaseStickerQuota(claimed.account.id, r1.reservationId);
    assert.equal(store.getAccountPublicById(claimed.account.id).quota.used, 0);

    // Send 2 stickers -> hit 2/day limit on 3rd
    const s1 = await store.reserveStickerQuota(claimed.account.id);
    await store.commitStickerQuota(claimed.account.id, s1.reservationId, 'Sticker 1');
    const s2 = await store.reserveStickerQuota(claimed.account.id);
    await store.commitStickerQuota(claimed.account.id, s2.reservationId, 'Sticker 2');

    await assert.rejects(
      () => store.reserveStickerQuota(claimed.account.id),
      (err) => err.code === 'DAILY_QUOTA_EXCEEDED' && err.statusCode === 429
    );

    // Advance 24h -> quota resets automatically on next Sao Paulo calendar day
    advanceMs(24 * 60 * 60 * 1000);
    assert.equal(store.getAccountPublicById(claimed.account.id).quota.remaining, 2);
  });
});

test('rejection via "Não fui eu" blocks phone for 30 minutes', async () => {
  await withTempStore({}, async ({ store, advanceMs }) => {
    const pwHash = await hashPassword('senha-teste');
    const { pending } = await store.startPendingRegistration({
      name: 'Intruso',
      phone: '5543999992222',
      formattedPhone: '+55 (43) 99999-2222',
      jid: '5543999992222@s.whatsapp.net',
      passwordHash: pwHash,
      pollMsgId: 'POLL_MSG_2',
      pollCreatorJid: '554388339954@s.whatsapp.net',
      pollEncKeyB64: Buffer.alloc(32, 9).toString('base64')
    });

    const decision = await store.applyVerificationDecision({
      pendingId: pending.id,
      decision: 'reject',
      via: 'poll'
    });
    assert.equal(decision.ok, true);
    assert.equal(decision.action, 'rejected');
    assert.equal(store.getAccountByPhone('5543999992222'), null);

    assert.throws(
      () => store.checkRegistrationEligibility('5543999992222'),
      (err) => err.code === 'PHONE_REJECTED_COOLDOWN'
    );

    advanceMs(31 * 60 * 1000);
    assert.doesNotThrow(() => store.checkRegistrationEligibility('5543999992222'));
  });
});

test('admin controls, crash quota recovery, and persistence survive reload', async () => {
  await withTempStore({}, async ({ store, makeStore }) => {
    const pwHash = await hashPassword('senha-admin-test');
    const { pending } = await store.startPendingRegistration({
      name: 'Carlos',
      phone: '5543999993333',
      formattedPhone: '+55 (43) 99999-3333',
      jid: '5543999993333@s.whatsapp.net',
      passwordHash: pwHash,
      pollMsgId: 'POLL_MSG_3',
      pollCreatorJid: 'bot@s.whatsapp.net',
      pollEncKeyB64: Buffer.alloc(32, 3).toString('base64')
    });
    const { account } = await store.applyVerificationDecision({
      pendingId: pending.id,
      decision: 'approve',
      via: 'text'
    });

    // Simulate uncompleted reservation left on disk when process restarts
    await store.reserveStickerQuota(account.id);
    const reloaded = makeStore();
    await reloaded.init();
    assert.equal(reloaded.getAccountPublicById(account.id).quota.used, 0);

    // Override custom limit + reset + block bumps tokenVersion
    await reloaded.updateAccount(account.id, { dailyLimit: 5 });
    assert.equal(reloaded.getAccountPublicById(account.id).quota.limit, 5);

    const r = await reloaded.reserveStickerQuota(account.id);
    await reloaded.commitStickerQuota(account.id, r.reservationId);
    assert.equal(reloaded.getAccountPublicById(account.id).quota.used, 1);

    await reloaded.resetAccountTodayQuota(account.id);
    assert.equal(reloaded.getAccountPublicById(account.id).quota.used, 0);

    await reloaded.updateAccount(account.id, { status: 'blocked' });
    assert.equal(reloaded.validateTokenAccount({ sub: account.id, tv: 1 }), null);

    await reloaded.deleteAccount(account.id);
    assert.equal(reloaded.getAccountPublicById(account.id), null);
  });
});
