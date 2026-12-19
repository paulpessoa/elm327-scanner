// Login de mentira para desenvolver e testar: qualquer e-mail, código 000000. Só liga via config.js.
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { signJwt, verifyJwt } from './jwt.js';
import { ApiError } from './http.js';
import { LIMITS } from './limits.js';

const ISSUER = 'elm327-stub', AUDIENCE = 'elm327-api', KID = 'stub-1';
export const STUB_CODE = '000000';

export function createStubAuth({ now = Date.now } = {}) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const keys = new Map([[KID, publicKey]]);
  const otps = new Map();       // email -> {sentAt, expiresAt, attempts}
  const sessions = new Map();   // token de sessão -> {user, expiresAt}
  const userId = email => 'stub_' + createHash('sha256').update(email).digest('hex').slice(0, 24);

  function live(sessionToken) {
    const s = sessions.get(sessionToken);
    return s && s.expiresAt > now() ? s : null;
  }

  return {
    kind: 'stub',
    sendOtp(email) {
      const last = otps.get(email);
      const wait = last ? last.sentAt + LIMITS.otpCooldownS * 1000 - now() : 0;
      if (wait > 0) {
        throw new ApiError(429, 'rate_limited', 'Espere um pouco para pedir outro código.', { 'Retry-After': String(Math.ceil(wait / 1000)) });
      }
      otps.set(email, { sentAt: now(), expiresAt: now() + LIMITS.otpTtlS * 1000, attempts: 0 });
    },

    signIn(email, otp) {
      const pending = otps.get(email);
      if (!pending) throw new ApiError(400, 'invalid_otp', 'Código inválido.');
      if (pending.expiresAt <= now()) throw new ApiError(400, 'otp_expired', 'O código venceu. Peça outro.');
      if (pending.attempts >= LIMITS.otpAttempts) throw new ApiError(429, 'too_many_attempts', 'Muitas tentativas. Peça outro código.');
      if (otp !== STUB_CODE) {
        pending.attempts++;
        throw new ApiError(400, 'invalid_otp', 'Código inválido.');
      }
      otps.delete(email);
      const token = randomBytes(32).toString('base64url');
      const user = { id: userId(email), email };
      sessions.set(token, { user, expiresAt: now() + LIMITS.sessionTtlS * 1000 });
      return { token, user };
    },

    session(sessionToken) {
      const s = live(sessionToken);
      return s ? { user: s.user, session: { expiresAt: new Date(s.expiresAt).toISOString() } } : null;
    },

    jwt(sessionToken) {
      const s = live(sessionToken);
      if (!s) return null;
      const iat = Math.floor(now() / 1000), exp = iat + LIMITS.jwtTtlS;
      const token = signJwt({ sub: s.user.id, email: s.user.email, iss: ISSUER, aud: AUDIENCE, iat, exp }, privateKey, KID);
      return { token, expiresAt: new Date(exp * 1000).toISOString() };
    },

    verify: token => verifyJwt(token, { keys, issuer: ISSUER, audience: AUDIENCE, now: now() }),
    signOut(sessionToken) { sessions.delete(sessionToken); },
    deleteUser(id) {
      for (const [token, s] of sessions) if (s.user.id === id) sessions.delete(token);
    },
  };
}
