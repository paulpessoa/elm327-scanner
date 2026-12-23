// Veredito da vistoria: não pode afirmar o que o carro não informou
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const stub = () => new Proxy(function () {}, {
  get: (_, k) => (k === Symbol.toPrimitive ? () => '' : k === 'length' ? 0 : stub()),
  set: () => true, apply: () => stub(), construct: () => stub(),
});
const ctx = {
  console, setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {}, TextEncoder, TextDecoder, Promise,
  document: stub(), navigator: { userAgent: '' }, location: { hash: '' }, indexedDB: {}, Notification: {},
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }), EXPORTS: {},
};
ctx.window = ctx;
vm.createContext(ctx);
for (const f of ['config', 'engine', 'core', 'health', 'inspect']) {
  const src = fs.readFileSync(path.join(__dirname, '..', 'js', f + '.js'), 'utf8');
  vm.runInContext(src, ctx, { filename: f + '.js' });
}

const car = extra => ({ motor: {}, luzInjecao: false, monitores: {}, armazenados: [], pendentes: [], permanentes: null,
  kmDesdeLimpeza: 5000, aquecimentosDesdeLimpeza: 100, ...extra });
const judge = d => {
  ctx.d = d;
  return JSON.parse(vm.runInContext('(() => { const i = inspJudge(d); return JSON.stringify({ v: inspVerdict(i), t: i.map(x => x[1]) }); })()', ctx));
};

test('vistoria: com tudo informado e sem falha, o veredito é verde', () => {
  assert.equal(judge(car()).v[0], 'ok');
});

test('vistoria: sem os contadores, não diz que os códigos apagados estão em ordem', () => {
  const { v, t } = judge(car({ kmDesdeLimpeza: null, aquecimentosDesdeLimpeza: null }));
  assert.equal(v[0], 'warn');
  assert.match(v[2], /Não deu para conferir se os códigos foram apagados há pouco\./);
  assert.doesNotMatch(v[2], /em ordem/);
  assert.ok(t.includes('Não dá para saber se apagaram os códigos'));
});

test('vistoria: sem resposta da luz e dos códigos, diz o que faltou', () => {
  const { v, t } = judge(car({ luzInjecao: null, armazenados: null, pendentes: null }));
  assert.equal(v[0], 'warn');
  assert.match(v[2], /a luz de injeção, os códigos armazenados e as falhas em observação/);
  assert.ok(!t.includes('Nenhum código de falha'));
});

test('vistoria: sem as falhas em observação, o item fala só das armazenadas', () => {
  const { t } = judge(car({ pendentes: null }));
  assert.ok(t.includes('Nenhum código armazenado'));
  assert.ok(!t.includes('Nenhum código de falha'));
});

test('vistoria: sinal grave continua grave e também diz o que faltou', () => {
  const { v } = judge(car({ luzInjecao: true, kmDesdeLimpeza: null, aquecimentosDesdeLimpeza: null }));
  assert.equal(v[0], 'bad');
  assert.match(v[2], /Não deu para conferir/);
});
