// Stub do contrato de docs/ao-vivo-mcp.md (seções 4.1 e 4.2) por cima da API stub, para o cliente ser
// testado enquanto as rotas de verdade não existem. O resto vai para o createApi normal.
// Termo: o cliente é da versão 2; enquanto api/_lib/limits.js disser 1, este arquivo traduz.
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const esm = f => import(pathToFileURL(path.join(__dirname, '..', f)).href);

async function createStub({ env = { AUTH_MODE: 'stub' }, now = Date.now } = {}){
  const { createApi } = await esm('api/_lib/app.js');
  const { CONSENT_VERSION } = await esm('api/_lib/limits.js');
  const { containsVin } = await esm('api/_lib/privacy.js');
  const base = createApi({ env, now });
  const state = { sessions: new Map(), tokens: [], frames: [], events: [], ends: [], liveError: null };
  let n = 0;

  const reply = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
  const fail = (status, code) => reply(status, { error: { code, message: code } });

  async function consentApi(req){
    if (CONSENT_VERSION === 2) return base(req);
    let inner = req;
    if (req.method === 'PUT'){
      const body = await req.json();
      inner = new Request(req.url, { method: 'PUT', headers: req.headers, body: JSON.stringify({ ...body, version: body.version === 2 ? CONSENT_VERSION : body.version }) });
    }
    const res = await base(inner), data = await res.json();
    if (data.consent?.version === CONSENT_VERSION) data.consent.version = 2;
    if (data.currentVersion === CONSENT_VERSION) data.currentVersion = 2;
    return reply(res.status, data);
  }

  async function handle(req){
    const url = new URL(req.url), p = url.pathname.replace(/^\/api\//, '');
    if (p === 'consent') return consentApi(req);
    if (!/^(live|tokens)(\/|$)/.test(p)) return base(req);
    const check = await consentApi(new Request(new URL('/api/consent', url), { headers: { authorization: req.headers.get('authorization') || '', host: url.host } }));
    if (check.status !== 200) return check;
    const { consent } = await check.json();
    const owner = JSON.parse(Buffer.from(req.headers.get('authorization').split('.')[1], 'base64url')).sub;
    const text = req.method === 'GET' || req.method === 'DELETE' ? '' : await req.text();
    const body = text ? JSON.parse(text) : {};

    if (p.startsWith('tokens')){
      const mine = () => state.tokens.filter(t => t.owner === owner);
      const info = ({ owner: _, ...t }) => t;
      if (req.method === 'GET') return reply(200, { tokens: mine().map(info) });
      if (req.method === 'DELETE'){
        const t = mine().find(t => t.id === p.split('/')[1]);
        if (!t) return fail(404, 'not_found');
        t.revokedAt = new Date(now()).toISOString();
        return reply(200, { success: true });
      }
      if (mine().filter(t => !t.revokedAt).length >= 5) return reply(409, { error: { code: 'token_limit', message: 'Você já tem 5 acessos ativos. Revogue um.' } });
      const t = { owner, id: 'tok' + ++n, name: body.name, includeGps: !!body.includeGps, createdAt: new Date(now()).toISOString(),
        expiresAt: new Date(now() + body.days * 86400000).toISOString(), lastUsedAt: null, revokedAt: null };
      state.tokens.push(t);
      return reply(201, { token: 'elm_pat_' + 'x'.repeat(39) + n, info: info(t) });
    }

    if (state.liveError) return fail(...state.liveError);
    if (p === 'live' && req.method === 'GET') return reply(200, { session: null, state: {}, events: [] });
    if (consent?.version !== 2) return fail(403, 'consent_required');
    const [, , id, action] = p.split('/');
    if (!id){
      const open = [...state.sessions.values()].find(s => s.owner === owner && !s.ended);
      if (open && open.clientId === body.clientId) return reply(200, answer(open));
      if ([...state.sessions.values()].some(s => s.owner === owner && s.clientId === body.clientId)) return fail(409, 'live_ended');
      if (open) open.ended = 'server';
      const s = { id: 's' + ++n, owner, ...body, includeGps: consent.gps === true, lastSeq: -1, state: {}, ended: null };
      state.sessions.set(s.id, s);
      return reply(201, answer(s));
    }
    const s = state.sessions.get(id);
    if (!s || s.owner !== owner) return fail(404, 'not_found');
    if (s.ended) return fail(409, 'live_ended');
    if (action === 'end'){ s.ended = body.reason; state.ends.push(body.reason); return reply(200, { success: true }); }
    if (!(body.frames?.length >= 1 && body.frames.length <= 30) || Buffer.byteLength(text) > 16384) return fail(400, 'invalid_request');
    if (body.frames.some(f => f.g) && !(consent.gps && s.includeGps)) return fail(422, 'gps_not_allowed');
    if (containsVin(body.frames)) return fail(422, 'vin_not_allowed');
    for (const f of body.frames){
      if (f.seq <= s.lastSeq) continue;
      s.lastSeq = f.seq;
      Object.assign(s.state, f.v);
      state.frames.push(f);
      state.events.push(...(f.e || []));
    }
    return reply(200, { ack: s.lastSeq, nextInMs: 2000 });
  }
  const answer = s => ({ session: { id: s.id, startedAt: s.startedAt, maxEndsAt: new Date(now() + 14400000).toISOString(),
    lastSeq: s.lastSeq, includeGps: s.includeGps },
    policy: { batchMs: 2000, pulseS: 15, maxS: 14400 } });

  return Object.assign(handle, { kind: base.kind, state });
}
module.exports = { createStub };
