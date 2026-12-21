// A instância usada pelas Functions (api/router.js e api/health.js). Monta as dependências uma vez por
// instância, conforme o ambiente. Se o modo Neon não carregar (pacote ausente, variável faltando), cai no padrão
// (memória + stub), que o app.js recusa fora do localhost: falha fechado com 503.
import { createApi } from './app.js';
import { neonReady } from './config.js';
import { createNeonAuthWebhook } from './neon-webhook.js';
import { createPurge } from './purge.js';
import { createStripeWebhook } from './stripe-webhook.js';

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

// Depois do rewrite do vercel.json a URL pode chegar como /api/router?path=...
const isPath = (url, path) => url.pathname === '/api/' + path
  || (url.pathname === '/api/router' && url.searchParams.getAll('path').join('/') === path);

let api;
const purge = createPurge({ env: process.env });
// Fora do createApi: precisa do corpo cru (assinatura) e não depende do banco nem do login estarem prontos
const webhook = createNeonAuthWebhook({ env: process.env });
const stripeWebhook = createStripeWebhook({ env: process.env });

export async function handle(req) {
  const url = new URL(req.url);
  if (isPath(url, 'cron/purge')) return purge(req);
  if (isPath(url, 'webhooks/neon-auth')) return webhook(req);
  if (isPath(url, 'webhooks/stripe')) return stripeWebhook(req);
  // Se a montagem falhar de um jeito inesperado, a próxima requisição tenta de novo
  api ??= buildApi(process.env).catch(e => { api = undefined; throw e; });
  return (await api)(req);
}
