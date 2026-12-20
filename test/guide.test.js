// O guia do primeiro acesso só aparece para quem é novo: configuração salva sem o campo é de quem já usa
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = fs.readFileSync(path.join(__dirname, '..', 'js', 'config.js'), 'utf8');
const load = saved => vm.runInNewContext(src + '\ncfg.guide', { localStorage: { getItem: k => k === 'elm327.cfg.v1' ? saved : null } });

test('guia: novo vê, quem já usa não vê, e o visto fica guardado', () => {
  assert.equal(load(null), false);
  assert.equal(load('{"v":1,"simple":true}'), true);
  assert.equal(load('{"v":1,"guide":false}'), false);
  assert.equal(load('{"v":1,"guide":true}'), true);
});
