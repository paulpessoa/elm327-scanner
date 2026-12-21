// O prompt do BYOK (js/byok.js, no navegador) tem de ser o mesmo do servidor
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { SYSTEM } from '../../api/_lib/ai.js';

test('byok.js: SYSTEM igual ao do servidor', () => {
  const ctx = { window: {} };
  vm.runInNewContext(readFileSync(new URL('../../js/byok.js', import.meta.url), 'utf8'), ctx);
  assert.equal(ctx.window.byok.SYSTEM, SYSTEM);
});
