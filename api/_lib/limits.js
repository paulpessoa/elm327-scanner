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
