import multer from 'multer';
import { config } from '../config/env.js';

export function errorHandler(err, req, res, _next) {
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({
        ok: false,
        code: 'FILE_TOO_LARGE',
        error: `Cada arquivo deve ter no máximo ${config.maxUploadMb} MB.`
      });
    }
    return res.status(400).json({
      ok: false,
      code: err.code || 'UPLOAD_ERROR',
      error: 'Erro ao receber os arquivos enviados.'
    });
  }

  const rawStatus = err?.statusCode ?? err?.status;
  const statusCode = Number.isInteger(rawStatus) ? rawStatus : 500;
  if (statusCode >= 500) {
    console.error('[API ERROR]', err);
    return res.status(statusCode).json({
      ok: false,
      code: 'INTERNAL_ERROR',
      error: 'Ocorreu um erro interno ao processar a solicitação. Tente novamente.'
    });
  }

  return res.status(statusCode).json({
    ok: false,
    code: err.code || 'BAD_REQUEST',
    error: err.message || 'Requisição inválida.',
    ...(err.details ? { details: err.details } : {})
  });
}
