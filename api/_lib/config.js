// Decide o que pode ligar a partir do ambiente. Falha fechado: na dúvida, sem login.
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Qualquer sinal de deploy (preview também: a URL é pública e o código do stub é conhecido). */
export function isDeployed(env) {
  if (env.VERCEL_ENV && env.VERCEL_ENV !== 'development') return true;
  if (env.VERCEL && env.VERCEL_ENV !== 'development') return true;
  return env.NODE_ENV === 'production' || Boolean(env.AWS_LAMBDA_FUNCTION_NAME);
}

/** @returns {{auth: 'stub'|'off', store: 'memory'|'none'}} */
export function readConfig(env, host) {
  const off = { auth: 'off', store: 'none' };
  // O store do Neon ainda não existe: com banco configurado não caímos para a memória.
  if (env.AUTH_MODE !== 'stub' || isDeployed(env) || env.DATABASE_URL) return off;
  let hostname = '';
  try { hostname = new URL('http://' + host).hostname; } catch { /* host inválido */ }
  return LOOPBACK.has(hostname) ? { auth: 'stub', store: 'memory' } : off;
}
