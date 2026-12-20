// Tokens pessoais do MCP (docs/ao-vivo-mcp.md, seção 4.2): criar, listar e revogar, sempre com o login do app.
import { randomBytes } from 'node:crypto';
import { ApiError, json, readJson } from './http.js';
import { LIMITS, TOKENS } from './limits.js';
import { bad, bool, text } from './validate.js';

/**
 * Rotas de /api/tokens. O login e o termo vêm do app.js, para existir um só jeito de autenticar.
 * O token em claro sai uma única vez, na criação; o store só recebe o hash.
 */
export function createTokenRoutes({ store, requireUser, requireConsent, hash, canLive }) {
  return {
    async list(ctx) {
      const user = await requireUser(ctx);
      return json(200, { tokens: await store.listAgentTokens(user.id) });
    },
    async create(ctx) {
      const user = await requireUser(ctx);
      // Cada chamada de agente gasta o plano grátis de todos: só cria quem está na lista. Listar e revogar valem sempre.
      if (!canLive(user.id)) throw new ApiError(403, 'live_disabled', 'O ao vivo não está liberado para esta conta.');
      await requireConsent(user.id); // dar acesso a um agente é tratamento de dados: só com o termo atual
      const { value } = await readJson(ctx.req, LIMITS.jsonBytes);
      const name = text(value.name, 'name', 60);
      if (!TOKENS.days.includes(value.days)) throw bad('Validade deve ser 7, 30 ou 90 dias.');
      const includeGps = bool(value.includeGps ?? false, 'includeGps');
      const token = TOKENS.prefix + randomBytes(32).toString('base64url');
      const info = await store.insertAgentToken(user.id, { hash: hash(token), name, days: value.days, includeGps });
      return json(201, { token, info });
    },
    async revoke(ctx, id) {
      const user = await requireUser(ctx);
      if (!(await store.revokeAgentToken(user.id, id))) throw new ApiError(404, 'not_found', 'Não encontrado.');
      return json(200, { success: true });
    },
  };
}
