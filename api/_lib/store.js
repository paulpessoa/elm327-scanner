// Store em memória (some quando o processo morre). O store do Neon (neon-store.js) tem a mesma interface:
// todo método de dados recebe o userId e só enxerga o que é dele; o link público entra só pelo hash do token.
// As cotas ficam no store porque no Neon quem as garante, de forma atômica, são os gatilhos do banco.
import { ApiError } from './http.js';
import { LIMITS } from './limits.js';

export const quotaError = {
  chunk: () => new ApiError(413, 'payload_too_large', 'Envio grande demais.'),
  item: () => new ApiError(413, 'item_too_large', 'Este envio passou do tamanho máximo.'),
  account: () => new ApiError(413, 'account_quota', 'Sua conta está cheia.'),
  items: () => new ApiError(413, 'item_quota', 'Limite de envios da conta atingido.'),
};

export function createMemoryStore({ now = Date.now } = {}) {
  const consents = new Map();   // userId -> consent
  const items = new Map();      // itemId -> {userId, item, chunks: Map<seq, {body, bytes, lines}>}
  const shares = new Map();     // id (sha256 do token, hex) -> share
  const hits = new Map();       // chave -> {start, n}

  const own = (userId, id) => {
    const e = items.get(id);
    return e && e.userId === userId ? e : null;
  };
  const bytesOf = e => [...e.chunks.values()].reduce((a, c) => a + c.bytes, 0);
  const view = e => ({ ...e.item, bytes: bytesOf(e) });
  const mine = userId => [...items.values()].filter(e => e.userId === userId);
  const chunkList = e => [...e.chunks].map(([seq, c]) => ({ seq, bytes: c.bytes })).sort((a, b) => a.seq - b.seq);
  const publicShare = ({ userId, ...s }) => ({ ...s });
  const live = s => s && !s.revokedAt && Date.parse(s.expiresAt) > now();

  return {
    kind: 'memory',
    async getConsent(userId) { return consents.get(userId) ?? null; },
    async putConsent(userId, consent) { consents.set(userId, consent); return consent; },

    async usage(userId) {
      const list = mine(userId);
      return { items: list.length, bytes: list.reduce((a, e) => a + bytesOf(e), 0) };
    },
    async listItems(userId) { return mine(userId).map(view).reverse(); },
    async getItem(userId, id) { const e = own(userId, id); return e ? view(e) : null; },
    /** Devolve o item gravado; se o clientId já existe, o que já estava lá (sem atualizar). */
    async insertItem(userId, item) {
      const found = mine(userId).find(x => x.item.clientId === item.clientId);
      if (found) return view(found);
      if (mine(userId).length >= LIMITS.items) throw quotaError.items();
      const e = { userId, item, chunks: new Map() };
      items.set(item.id, e);
      return view(e);
    },
    async deleteItem(userId, id) {
      if (!own(userId, id)) return false;
      items.delete(id);
      for (const [key, s] of shares) if (s.itemId === id) shares.delete(key);
      return true;
    },

    async listChunks(userId, itemId) {
      const e = own(userId, itemId);
      return e ? [...e.chunks].map(([seq, c]) => ({ seq, bytes: c.bytes, lines: c.lines })).sort((a, b) => a.seq - b.seq) : [];
    },
    async getChunk(userId, itemId, seq) { return own(userId, itemId)?.chunks.get(seq)?.body ?? null; },
    /** Grava ou substitui; devolve os bytes contados. Lança 404 se o item não é do usuário. */
    async putChunk(userId, itemId, seq, chunk) {
      const e = own(userId, itemId);
      if (!e) throw new ApiError(404, 'not_found', 'Não encontrado.');
      if (chunk.bytes > LIMITS.chunkBytes) throw quotaError.chunk();
      const delta = chunk.bytes - (e.chunks.get(seq)?.bytes ?? 0);
      if (bytesOf(e) + delta > LIMITS.itemBytes) throw quotaError.item();
      if ((await this.usage(userId)).bytes + delta > LIMITS.accountBytes) throw quotaError.account();
      e.chunks.set(seq, chunk);
      return chunk.bytes;
    },

    async insertShare(userId, { id, itemId, hideGps, hideVin, days }) {
      if (!own(userId, itemId)) throw new ApiError(404, 'not_found', 'Não encontrado.');
      const share = {
        id, itemId, userId, hideGps, hideVin,
        expiresAt: new Date(now() + days * 86400_000).toISOString(),
        revokedAt: null, createdAt: new Date(now()).toISOString(), views: 0,
      };
      shares.set(id, share);
      return publicShare(share);
    },
    async listShares(userId) {
      return [...shares.values()].filter(s => s.userId === userId).reverse().map(publicShare);
    },
    async revokeShare(userId, id) {
      const s = shares.get(id);
      if (!s || s.userId !== userId) return false;
      s.revokedAt ??= new Date(now()).toISOString();
      return true;
    },
    /** Abre o link (conta uma visita). Nada aqui usa o contexto do dono. */
    async openShare(hash) {
      const s = shares.get(hash);
      const e = live(s) ? items.get(s.itemId) : null;
      if (!e) return null;
      s.views++;
      return { item: view(e), chunks: chunkList(e), hideGps: s.hideGps, hideVin: s.hideVin, expiresAt: s.expiresAt };
    },
    async sharedChunk(hash, seq) {
      const s = shares.get(hash);
      const body = live(s) ? items.get(s.itemId)?.chunks.get(seq)?.body : undefined;
      return body === undefined ? null : { body, hideGps: s.hideGps, hideVin: s.hideVin };
    },

    /** Tudo do usuário de uma vez (sem o conteúdo dos pedaços). */
    async exportUser(userId) {
      return {
        consent: consents.get(userId) ?? null,
        items: mine(userId).reverse().map(e => ({ ...view(e), chunks: chunkList(e) })),
        shares: await this.listShares(userId),
      };
    },
    async deleteUser(userId) {
      consents.delete(userId);
      for (const [id, e] of items) if (e.userId === userId) items.delete(id);
      for (const [key, s] of shares) if (s.userId === userId) shares.delete(key);
    },

    /** Janela fixa. Devolve 0 se pode, ou os segundos até liberar. */
    async hit(key, limit, windowMs) {
      const t = now();
      let h = hits.get(key);
      if (!h || t - h.start >= windowMs) hits.set(key, h = { start: t, n: 0 });
      return ++h.n > limit ? Math.ceil((h.start + windowMs - t) / 1000) : 0;
    },
  };
}
