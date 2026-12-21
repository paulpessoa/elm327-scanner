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

/**
 * Ao vivo e tokens do MCP (docs/ao-vivo-mcp.md, seções 4 e 5). O servidor impõe o orçamento, não o cliente:
 * estourar o plano grátis da Vercel ou do Neon derruba o app inteiro, não só o ao vivo.
 */
export const LIVE = {
  batchMs: 2000,              // intervalo pedido ao celular (resposta `nextInMs`)
  pulseS: 15,                 // sem mudança, um pulso a cada 15 s
  maxSessionS: 4 * 3600,      // sessão de no máximo 4 h, contada pelo relógio do servidor
  idleS: 120,                 // sem lote há 120 s, a sessão conta como encerrada (idle)
  framesPerBatch: 30,
  batchBytes: 16_384,
  frameMaxSeq: 100_000,
  keysBytes: 16_384,
  batchesPerMinute: 40,       // balde próprio 'l:<sub>', separado do 'w:<sub>' das outras escritas
  sessionWritesPerMinute: 20, // abrir e encerrar: balde 's:<sub>', para a fila de pedaços não bloquear o /end
  eventsPerFrame: 50,
  eventBytes: 2000,           // o banco corta em 2048
  userMinutesPerDay: 240,
  globalMinutesPerDay: 600,
  eventsInStatus: 50,
  stateKeys: 200,             // chaves novas no estado param de entrar acima disto (o mesmo 200 em app.live_append)
  framesPage: 200,
  eventsPage: 200,
  sessionsPage: 20,
  endReasons: ['trip_end', 'disconnected', 'user', 'max', 'idle', 'quota', 'server'],
  eventKinds: ['acc', 'brk', 'crv', 'alert', 'dtc', 'link', 'trip'],
};

export const TOKENS = {
  maxActive: 5,
  days: [7, 30, 90],
  prefix: 'elm_pat_',
  callsPerMinute: 30,         // por token, no caminho do MCP
  touchEveryS: 60,            // last_used_at no máximo 1 vez por minuto
};

export const CONSENT_VERSION = 2;

/**
 * Mecânico IA (pago). Cada pergunta custa dinheiro do dono, então os tetos são impostos pelo servidor e tudo
 * falha fechado. Dinheiro em micro-dólar: tokens × preço em US$ por milhão já dá micro-dólar.
 */
export const AI = {
  termsVersion: 2,            // termo próprio (termos.html); não mexe no CONSENT_VERSION
  questionsPerMinute: 3,
  userDayQuestions: 10,
  questionChars: 1000,
  snapshotBytes: 24_576,      // o mesmo teto em js/mechanic.js
  bodyBytes: 65_536,
  historyTurns: 6,            // mensagens guardadas que voltam ao modelo
  answerChars: 8000,          // o mesmo teto em db/003_ai.sql
  titleChars: 120,
  conversationsMax: 50,       // as mais antigas saem
  conversationQuestions: 10,
  maxTokens: 12_000,          // o pensamento do modelo conta aqui
  timeoutMs: 90_000,          // abaixo do maxDuration do vercel.json
  userMonthUsd: 1.5,
  globalDayUsd: 5,
  globalMonthUsd: 40,
};
const AI_PRICES = {           // US$ por milhão de tokens [entrada, saída]; o pensamento conta como saída
  'gemini-3.8-flash': [1.5, 7.5],   // preço de 2027; até 31/12/2026 é a metade
};

/**
 * Configuração do Mecânico IA, ou null se desligado. Falha fechado: sem `AI_ENABLED=1`, sem chave ou com
 * qualquer valor inválido, ninguém pergunta.
 */
export function aiGate(env = {}) {
  if (env.AI_ENABLED !== '1' || !env.GEMINI_API_KEY) return null;
  const model = env.AI_MODEL || 'gemini-3.8-flash';
  const effort = env.AI_EFFORT || 'low';
  const [listIn, listOut] = AI_PRICES[model] ?? [];
  const num = (v, dflt) => (v === undefined || v === '' ? dflt : Number(v));
  const priceIn = num(env.AI_PRICE_IN_PER_MTOK, listIn), priceOut = num(env.AI_PRICE_OUT_PER_MTOK, listOut);
  const usd = [num(env.AI_USER_MONTH_USD, AI.userMonthUsd), num(env.AI_GLOBAL_DAY_USD, AI.globalDayUsd),
    num(env.AI_GLOBAL_MONTH_USD, AI.globalMonthUsd)];
  if (![priceIn, priceOut, ...usd].every(n => Number.isFinite(n) && n > 0) || !['low', 'medium', 'high'].includes(effort)) return null;
  const [userMonthMicro, globDayMicro, globMonthMicro] = usd.map(n => Math.round(n * 1e6));
  return { model, effort, priceIn, priceOut, userMonthMicro, globDayMicro, globMonthMicro };
}

/**
 * Quem vê o Mecânico IA (assinante ou BYOK): e-mail em `AI_ALLOWED_EMAILS` ou `user_id` em `AI_ALLOWED_USERS`,
 * separados por vírgula. Falha fechado: lista ausente ou malformada não libera ninguém. Não depende de `aiGate`.
 * @returns {(user: {id?: string, email?: string|null, emailVerified?: boolean}) => boolean}
 */
export function aiAllowed(env = {}) {
  const list = (raw, ok) => {
    const parts = typeof raw === 'string' ? raw.split(',').map(s => s.trim()) : [];
    return new Set(parts.every(p => ok.test(p)) ? parts : []);
  };
  const emails = list(env.AI_ALLOWED_EMAILS?.toLowerCase(), /^[^\s@]+@[^\s@]+$/);
  const ids = list(env.AI_ALLOWED_USERS, /^[A-Za-z0-9_.:@-]{1,128}$/);
  return user => ids.has(user?.id)
    || (typeof user?.email === 'string' && user.emailVerified !== false && emails.has(user.email.trim().toLowerCase()));
}

/**
 * Quem pode transmitir ao vivo. Falha fechado: `LIVE_ENABLED` diferente de "1" ou lista vazia, malformada ou
 * ausente em `LIVE_ALLOWED_USERS` = ninguém. A lista é de `user_id` separados por vírgula (sem curinga).
 * @returns {(userId: string) => boolean}
 */
export function liveGate(env = {}) {
  if (env.LIVE_ENABLED !== '1') return () => false;
  const raw = typeof env.LIVE_ALLOWED_USERS === 'string' ? env.LIVE_ALLOWED_USERS : '';
  const ids = raw.split(',').map(s => s.trim());
  // Qualquer pedaço vazio ou estranho invalida a lista inteira: melhor ninguém do que a pessoa errada
  if (!raw.trim() || ids.some(id => !/^[A-Za-z0-9_.:@-]{1,128}$/.test(id)))return () => false;
  const allowed = new Set(ids);
  return userId => typeof userId === 'string' && allowed.has(userId);
}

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
