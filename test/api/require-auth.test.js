// Autenticação: o token pessoal (MCP) e o login do app (JWT) não se misturam.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { agentTokenHash, requireAgentToken } from '../../api/_lib/app.js';
import { createStubAuth } from '../../api/_lib/stub-auth.js';
import { setup } from './helpers.js';

const PAT = 'elm_pat_' + 'A'.repeat(43);
const ctx = authorization => ({ req: new Request('http://localhost/api/mcp', { headers: authorization ? { authorization } : {} }) });

test('token pessoal não vale como login e nem chega no verificador do JWT', async () => {
  let verified = 0;
  const auth = createStubAuth();
  const { call } = setup(undefined, { auth: { ...auth, verify: token => (verified++, { sub: 'x' }) } });
  for (const [method, path] of [['GET', '/api/items'], ['POST', '/api/items'], ['GET', '/api/account']]) {
    const res = await call(method, path, { token: PAT, ...(method === 'POST' && { body: {} }) });
    assert.equal(res.status, 401);
  }
  assert.equal(verified, 0);
});

test('requireAgentToken: só o formato elm_pat_ com 43 caracteres; devolve o hash do token inteiro', () => {
  const hash = createHash('sha256').update(PAT).digest('hex');
  assert.deepEqual(requireAgentToken(ctx('Bearer ' + PAT)), { hash });
  assert.equal(agentTokenHash(PAT), hash);
  for (const bad of [undefined, PAT, 'Basic ' + PAT, 'Bearer ' + PAT + 'A', 'Bearer ' + PAT.slice(0, -1),
    'Bearer ' + PAT + ' x', 'Bearer eyJhbGciOiJFZERTQSJ9.e30.c2ln']) {
    assert.throws(() => requireAgentToken(ctx(bad)), { status: 401 });
  }
});
