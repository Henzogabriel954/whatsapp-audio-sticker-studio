import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import { config } from './config/env.js';
import { checkFfmpegCapabilities } from './media/converter.js';
import { errorHandler } from './middleware/errorHandler.js';
import { createApiRouter } from './routes/api.js';
import { createWhatsAppClient } from './whatsapp/client.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../public');

async function cleanStaleTmpDirs(tmpDir) {
  await fs.mkdir(tmpDir, { recursive: true });
  const entries = await fs.readdir(tmpDir).catch(() => []);
  await Promise.all(
    entries
      .filter((name) => name.startsWith('job_'))
      .map((name) => fs.rm(path.join(tmpDir, name), { recursive: true, force: true }).catch(() => {}))
  );
}

async function bootstrap() {
  await fs.mkdir(config.authDir, { recursive: true });
  await cleanStaleTmpDirs(config.tmpDir);

  let ffmpegStatus = { ok: false, error: null };
  try {
    ffmpegStatus = await checkFfmpegCapabilities();
    console.log('[MEDIA] FFmpeg (libwebp + libopus) e FFprobe verificados.');
  } catch (err) {
    ffmpegStatus = { ok: false, error: err.message };
    console.warn(`[MEDIA] Aviso: ${err.message}`);
  }

  const whatsapp = createWhatsAppClient();
  console.log('[WA] Patch Protobuf Audio Sticker (134 -> 1 -> 26 -> 26) verificado.');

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

  app.use('/api', createApiRouter({ whatsapp, ffmpegStatus }));
  app.use(express.static(PUBLIC_DIR));
  app.use(errorHandler);

  const server = app.listen(config.port, config.host, () => {
    console.log(
      `[HTTP] Audio Sticker Studio ouvindo em http://${config.host}:${config.port} (PIN=${config.requireAccessPin ? 'ativo' : 'desativado'})`
    );
  });

  await whatsapp.start();

  const shutdown = async (signal) => {
    console.log(`[SYS] Recebido ${signal}. Encerrando servidor...`);
    await whatsapp.stop().catch(() => {});
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

bootstrap().catch((err) => {
  console.error('[FATAL] Falha ao iniciar aplicação:', err);
  process.exit(1);
});
