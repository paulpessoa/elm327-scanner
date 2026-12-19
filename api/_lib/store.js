// Store em memória (some quando o processo morre). A implementação Neon deve ter a mesma interface;
// todo método de dados recebe o userId e só enxerga o que é dele.
export function createMemoryStore() {
  const consents = new Map();   // userId -> consent
  const items = new Map();      // itemId -> {userId, item, chunks: Map<seq, {body, bytes, lines}>}
  const shares = new Map();     // id (sha256 do token) -> share
  const hits = new Map();       // chave -> {start, n}

  const own = (userId, id) => {
    const e = items.get(id);
    return e && e.userId === userId ? e : null;
  };
  const view = e => ({ ...e.item, bytes: [...e.chunks.values()].reduce((a, c) => a + c.bytes, 0) });
  const mine = userId => [...items.values()].filter(e => e.userId === userId);

  return {
    kind: 'memory',
    async getConsent(userId) { return consents.get(userId) ?? null; },
    async putConsent(userId, consent) { consents.set(userId, consent); },

    async listItems(userId) { return mine(userId).map(view).reverse(); },
    async getItem(userId, id) { const e = own(userId, id); return e ? view(e) : null; },
    async findByClientId(userId, clientId) {
      const e = mine(userId).find(x => x.item.clientId === clientId);
      return e ? view(e) : null;
    },
    async insertItem(userId, item) { items.set(item.id, { userId, item, chunks: new Map() }); },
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
    async putChunk(userId, itemId, seq, chunk) { own(userId, itemId)?.chunks.set(seq, chunk); },

    async insertShare(share) { shares.set(share.id, share); },
    async getShare(id) { return shares.get(id) ?? null; },
    async listShares(userId) { return [...shares.values()].filter(s => s.userId === userId).reverse(); },
    async revokeShare(userId, id, at) {
      const s = shares.get(id);
      if (!s || s.userId !== userId) return false;
      s.revokedAt ??= at;
      return true;
    },
    async countView(id) { const s = shares.get(id); if (s) s.views++; },

    async deleteUser(userId) {
      consents.delete(userId);
      for (const [id, e] of items) if (e.userId === userId) items.delete(id);
      for (const [key, s] of shares) if (s.userId === userId) shares.delete(key);
    },

    /** Janela fixa. Devolve 0 se pode, ou os segundos até liberar. */
    async hit(key, limit, windowMs, now) {
      let h = hits.get(key);
      if (!h || now - h.start >= windowMs) hits.set(key, h = { start: now, n: 0 });
      return ++h.n > limit ? Math.ceil((h.start + windowMs - now) / 1000) : 0;
    },
  };
}
