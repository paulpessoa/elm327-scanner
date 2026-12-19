// Decide o que pode ligar a partir do ambiente. Falha fechado: na dúvida, sem login.
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
const OFF = Object.freeze({ auth: 'off', store: 'none' });

/** Qualquer sinal de deploy (preview também: a URL é pública e o código do stub é conhecido). */
export function isDeployed(env) {
  if (env.VERCEL_ENV && env.VERCEL_ENV !== 'development') return true;
  if (env.VERCEL && env.VERCEL_ENV !== 'development') return true;
  return env.NODE_ENV === 'production' || Boolean(env.AWS_LAMBDA_FUNCTION_NAME);
}

/** Usuário de uma URL postgres://, ou null se não for uma. */
export function pgUser(url) {
  try {
    const u = new URL(url);
    return /^postgres(ql)?:$/.test(u.protocol) && u.username ? decodeURIComponent(u.username) : null;
  } catch { return null; }
}

const httpsUrl = url => {
  try { return new URL(url).protocol === 'https:'; } catch { return false; }
};

/**
 * Modo de produção: só com AUTH_MODE=neon e tudo o que ele precisa. Nunca usa DATABASE_URL:
 * a do marketplace é a dona das tabelas e passaria por cima da RLS.
 */
export function neonReady(env) {
  if (env.AUTH_MODE !== 'neon') return false;
  const appUser = pgUser(env.DATABASE_URL_APP);
  if (!appUser) return false;
  // Mesmo usuário da URL do dono (ou do cron): recusa, senão a RLS vira decoração
  if ([env.DATABASE_URL, env.DATABASE_URL_UNPOOLED, env.DATABASE_URL_MAINT].some(u => u && pgUser(u) === appUser)) return false;
  if (!httpsUrl(env.NEON_AUTH_BASE_URL) || !httpsUrl(env.NEON_AUTH_JWKS_URL)) return false;
  return typeof env.IP_HASH_SALT === 'string' && env.IP_HASH_SALT.length >= 16;
}

/** @returns {{auth: 'stub'|'neon'|'off', store: 'memory'|'neon'|'none'}} */
export function readConfig(env, host) {
  if (env.AUTH_MODE === 'neon') return neonReady(env) ? { auth: 'neon', store: 'neon' } : OFF;
  // Com banco configurado o stub não liga: não caímos para a memória.
  if (env.AUTH_MODE !== 'stub' || isDeployed(env) || env.DATABASE_URL || env.DATABASE_URL_APP) return OFF;
  let hostname = '';
  try { hostname = new URL('http://' + host).hostname; } catch { /* host inválido */ }
  return LOOPBACK.has(hostname) ? { auth: 'stub', store: 'memory' } : OFF;
}

/** Cron de retenção: segredo forte e a URL do app_maint (nunca a do dono), senão não roda. */
export function cronReady(env) {
  if (typeof env.CRON_SECRET !== 'string' || env.CRON_SECRET.length < 16) return false;
  const maint = pgUser(env.DATABASE_URL_MAINT);
  return Boolean(maint) && !(env.DATABASE_URL && pgUser(env.DATABASE_URL) === maint);
}
