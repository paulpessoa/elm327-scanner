// Cron diário da Vercel (vercel.json -> crons): retenção de 12 meses, links vencidos e limites velhos.
// Roda como app_maint (DATABASE_URL_MAINT), nunca como o dono. A Vercel manda `Authorization: Bearer <CRON_SECRET>`.
import { createHash, timingSafeEqual } from 'node:crypto';
import { cronReady } from './config.js';
import { ApiError, errorResponse, json } from './http.js';

const digest = s => createHash('sha256').update(String(s)).digest();

/** Compara em tempo constante (os dois lados viram 32 bytes antes). */
export function sameSecret(given, expected) {
  return typeof given === 'string' && typeof expected === 'string' && timingSafeEqual(digest(given), digest(expected));
}

/**
 * @param {{env: object, sql?: Function}} opts `sql` é a função do `neon()` ou um dublê; sem ele conecta em DATABASE_URL_MAINT.
 */
export function createPurge({ env = process.env, sql } = {}) {
  return async function purge(req) {
    try {
      if (req.method !== 'GET') throw new ApiError(405, 'method_not_allowed', 'Método não permitido.', { Allow: 'GET' });
      if (!cronReady(env)) throw new ApiError(503, 'cron_unavailable', 'Retenção não configurada.');
      const [scheme, token, extra] = (req.headers.get('authorization') || '').split(' ');
      if (scheme !== 'Bearer' || extra !== undefined || !sameSecret(token, env.CRON_SECRET)) {
        throw new ApiError(401, 'unauthorized', 'Não autorizado.');
      }
      if (!sql) {
        const { neon } = await import('@neondatabase/serverless');
        sql = neon(env.DATABASE_URL_MAINT);
      }
      const [[row]] = await sql.transaction([sql`select items_deleted, shares_deleted, rate_rows_deleted from app.purge_stale()`]);
      const counts = {
        itemsDeleted: Number(row.items_deleted), sharesDeleted: Number(row.shares_deleted), rateRowsDeleted: Number(row.rate_rows_deleted),
      };
      console.log('cron purge', JSON.stringify(counts));   // só contagens
      return json(200, { ok: true, ...counts });
    } catch (e) {
      if (e instanceof ApiError) return errorResponse(e);
      console.error('cron purge:', e?.name, e?.code ?? '');
      return errorResponse(new ApiError(500, 'internal_error', 'Erro interno.'));
    }
  };
}
