import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import { config } from './config/env.js';
import { checkFfmpegCapabilities } from './media/converter.js';
import { errorHandler } from './middleware/errorHandler.js';
import { createAdminApiRouter } from './routes/adminApi.js';
import { createPublicApiRouter } from './routes/publicApi.js';
import { createStore } from './storage/store.js';
import { createWhatsAppClient } from './whatsapp/client.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../public');
const ADMIN_PUBLIC_DIR = path.resolve(__dirname, '../admin-public');

async function cleanStaleTmpDirs(tmpDir) {
  await fs.mkdir(tmpDir, { recursive: true });
  const entries = await fs.readdir(tmpDir).catch(() => []);
  await Promise.all(
    entries
      .filter((name) => name.startsWith('job_'))
      .map((name) => fs.rm(path.join(tmpDir, name), { recursive: true, force: true }).catch(() => {}))
  );
}

function createAppInstance({ apiMountPath, apiRouter, staticDir }) {
  const app = express();
  app.set('trust proxy', config.trustProxy);
  app.disable('x-powered-by');

  app.use(
    helmet({
      hsts: false,
      crossOriginOpenerPolicy: false,
      originAgentCluster: false,
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", 'https://fonts.googleapis.com', "'unsafe-inline'"],
          fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
          imgSrc: ["'self'", 'data:', 'blob:'],
          mediaSrc: ["'self'", 'blob:'],
          connectSrc: ["'self'"],
          frameAncestors: ["'none'"],
          upgradeInsecureRequests: null
        }
      }
    })
  );

  app.use(apiMountPath, apiRouter);
  app.use('/api', (_req, res) => {
    res.status(404).json({ ok: false, code: 'NOT_FOUND', error: 'Endpoint não encontrado.' });
  });
  app.use(express.static(staticDir));
  app.use(errorHandler);

  return app;
}

function wireVerificationDecisionHandler({ whatsapp, store }) {
  whatsapp.setVerificationHandlers({
    findPendingById: (pendingId) => store.findPendingById(pendingId),
    findPendingByVerificationMsgId: (msgId) => store.findPendingByVerificationMsgId(msgId),
    findPendingByPollMsgId: (pollMsgId) => store.findPendingByPollMsgId(pollMsgId),
    findLatestPendingByCandidates: (candidates) => store.findLatestPendingByCandidates(candidates),
    onVerificationDecision: async ({ pending, decision, via, replyJid }) => {
      const result = await store.applyVerificationDecision({
        pendingId: pending.id,
        decision,
        via
      });
      if (!result.ok) return;

      const targetJid = replyJid || pending.jid;
      if (result.action === 'approved') {
        const limit = result.account?.effectiveDailyLimit ?? config.defaultDailyLimit;
        await whatsapp
          .sendText(
            targetJid,
            `Conta confirmada no HStick. Você já pode entrar no site e gerar até ${limit} figurinha(s) com áudio por dia para este número.`
          )
          .catch(() => {});
      } else if (result.action === 'rejected') {
        await whatsapp
          .sendText(
            targetJid,
            'Cadastro cancelado no HStick. Nenhuma conta foi criada e este número ficará bloqueado para novos cadastros por 30 minutos.'
          )
          .catch(() => {});
      }
    }
  });
}

async function bootstrap() {
  await fs.mkdir(config.authDir, { recursive: true });
  await cleanStaleTmpDirs(config.tmpDir);

  const store = createStore({
    dataDir: config.dataDir,
    envSessionSecret: config.sessionSecret,
    defaultDailyLimit: config.defaultDailyLimit,
    timezone: config.timezone,
    registrationTtlMs: config.registrationTtlMs,
    phoneCooldownMs: config.phoneCooldownMs,
    phoneRejectionBlockMs: config.phoneRejectionBlockMs
  });
  await store.init();
  console.log(
    `[DATA] Store inicializado em ${config.dataDir} (cota padrão: ${config.defaultDailyLimit}/dia, tz=${config.timezone}).`
  );

  let ffmpegStatus = { ok: false, error: null };
  try {
    ffmpegStatus = await checkFfmpegCapabilities();
    console.log('[MEDIA] FFmpeg (libwebp + libopus) e FFprobe verificados.');
  } catch (err) {
    ffmpegStatus = { ok: false, error: err.message };
    console.warn(`[MEDIA] Aviso: ${err.message}`);
  }

  const whatsapp = createWhatsAppClient();
  wireVerificationDecisionHandler({ whatsapp, store });
  console.log('[WA] Patch Protobuf Audio Sticker (134 -> 1 -> 26 -> 26) verificado.');

  const publicApp = createAppInstance({
    apiMountPath: '/api',
    apiRouter: createPublicApiRouter({ whatsapp, ffmpegStatus, store }),
    staticDir: PUBLIC_DIR
  });

  const adminApp = createAppInstance({
    apiMountPath: '/api/admin',
    apiRouter: createAdminApiRouter({ whatsapp, ffmpegStatus, store }),
    staticDir: ADMIN_PUBLIC_DIR
  });

  const publicServer = publicApp.listen(config.port, config.host, () => {
    console.log(`[HTTP] Site público ouvindo em http://${config.host}:${config.port}`);
  });

  const adminServer = adminApp.listen(config.adminPort, config.host, () => {
    console.log(
      `[ADMIN] Painel administrativo ouvindo em http://${config.host}:${config.adminPort} (auth=${config.requireAdminAuth ? 'ativo' : 'desativado'})`
    );
  });

  whatsapp.start().catch((err) => {
    console.error('[WA] Erro fatal ao iniciar cliente WhatsApp:', err);
  });

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[SYS] Recebido ${signal}. Encerrando servidores e sessão...`);
    await Promise.allSettled([
      new Promise((resolve) => publicServer.close(() => resolve())),
      new Promise((resolve) => adminServer.close(() => resolve())),
      whatsapp.stop()
    ]);
    process.exit(0);
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

bootstrap().catch((err) => {
  console.error('[BOOT ERROR]', err);
  process.exit(1);
});
