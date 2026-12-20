// A instância usada pelas Functions (api/router.js e api/health.js). Monta as dependências uma vez por
// instância, conforme o ambiente. Se o modo Neon não carregar (pacote ausente, variável faltando), cai no padrão
// (memória + stub), que o app.js recusa fora do localhost: falha fechado com 503.
import { createApi } from './app.js';
import { neonReady } from './config.js';
import { createPurge } from './purge.js';

/** Monta o handler da API para este ambiente. Exportado para os testes. */
export async function buildApi(env = process.env, loaders = {}) {
  if (neonReady(env)) {
    try {
      const { loadStore = () => import('./neon-store.js'), loadAuth = () => import('./neon-auth.js') } = loaders;
      const [{ createNeonStore }, { createNeonAuth }] = await Promise.all([loadStore(), loadAuth()]);
      const [store, auth] = await Promise.all([createNeonStore({ url: env.DATABASE_URL_APP }), createNeonAuth({ env })]);
      return createApi({ env, store, auth });
    } catch (e) {
      console.error('api: modo neon não carregou', e?.name, e?.code ?? '');
    }
  }
  return createApi({ env });
}

const isCron = url => url.pathname === '/api/cron/purge'
  || (url.pathname === '/api/router' && url.searchParams.getAll('path').join('/') === 'cron/purge');

let api;
const purge = createPurge({ env: process.env });

export async function handle(req) {
  if (isCron(new URL(req.url))) return purge(req);
  // Se a montagem falhar de um jeito inesperado, a próxima requisição tenta de novo
  api ??= buildApi(process.env).catch(e => { api = undefined; throw e; });
  return (await api)(req);
}
