export const LIMITS = {
  chunkBytes: 512_000,
  jsonBytes: 16_384,          // demais rotas
  itemBytes: 20 * 1024 * 1024,
  accountBytes: 100 * 1024 * 1024,
  items: 200,
  maxSeq: 1999,
  logLines: 2000,
  writesPerMinute: 60,
  authPerMinutePerIp: 20,
  opensPerMinutePerIp: 120,
  otpTtlS: 600,
  otpAttempts: 5,
  otpCooldownS: 30,
  jwtTtlS: 900,
  sessionTtlS: 7 * 86400,
  shareDays: [1, 7, 30],
};

export const CONSENT_VERSION = 1;

/**
 * Bytes que o Postgres conta para um corpo (`octet_length(body::text)` do jsonb, como no gatilho de app.chunk):
 * o texto do jsonb põe um espaço depois de cada `,` e `:` fora das strings. Recebe o JSON compacto (JSON.stringify).
 * Usado no store em memória para o stub recusar o mesmo que a produção recusa. Mesma conta em js/cloud.js.
 */
export function jsonbTextBytes(text) {
  let extra = 0, inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (inString) {
      if (c === 92) i++;                 // \ escapa o próximo
      else if (c === 34) inString = false;
    } else if (c === 34) inString = true;
    else if (c === 44 || c === 58) extra++;
  }
  return Buffer.byteLength(text) + extra;
}

/** O Postgres não aceita o caractere NUL em text nem em jsonb (\u0000): erro de banco, não de rede. */
export function hasNul(value) {
  if (typeof value === 'string') return value.includes('\0');
  if (value === null || typeof value !== 'object') return false;
  return Object.entries(value).some(([k, v]) => (!Array.isArray(value) && k.includes('\0')) || hasNul(v));
}
