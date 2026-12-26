// A conversa com o carro, do jeito que ela falha de verdade (ver test/fake-car.js)
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadApp, fakeCar } = require('./fake-car.js');

// Desconecta sempre no fim: um laço vivo não deixaria o node terminar quando o teste falha
const open = (t, saved) => { const app = loadApp(saved); t.after(() => app.disconnect()); return app; };
const reads = app => app.value('p05') === 83 && app.value('p0C') === 800 && app.value('p0D') === 40;

// Log real de 20/12/2026, C3 2010, clone v1.5: "SEARCHING... | OK | NO DATA". O app trocava de protocolo e desistia
test('central aceita a conexão e ignora os primeiros pedidos: insiste no mesmo protocolo', async t => {
  const app = open(t), car = await app.connect(fakeCar({ silent: 2 }));
  assert.ok(await app.until(() => reads(app), 15000), app.log());
  assert.match(app.log(), /SEARCHING\.\.\. \| OK \| NO DATA/);
  assert.ok(!car.sent.some(([, c]) => /^ATSP[1-9]/.test(c)), 'trocou de protocolo');
});

test('central ignora a sessão inteira: espera 5 s de silêncio e abre de novo no protocolo que ela aceitou', async t => {
  const app = open(t), car = await app.connect(fakeCar({ mute: 1 }));
  assert.ok(await app.until(() => reads(app), 40000), app.log());
  const cmds = car.sent.filter(([, c]) => /^ATSP[1-9]/.test(c)).map(([, c]) => c);
  assert.equal(cmds[0], 'ATSP5');
  const i = car.sent.findIndex(([, c]) => c === 'ATSP5'), last = car.sent.slice(0, i).filter(([, c]) => c.startsWith('01')).pop();
  assert.ok(car.sent[i][0] - last[0] > 5000, 'não esperou o silêncio');
  assert.match(app.log(), /BUS INIT: OK \| 4100/);
});

test('chave desligada ao conectar e ligada depois: volta a ler sozinho, sem reconectar', async t => {
  const app = open(t), car = await app.connect(fakeCar({ key: false }));
  assert.ok(await app.until(() => app.value('atrv') === 13, 40000), 'sem voltagem');
  await app.sleep(60000);
  assert.equal(app.pids(), null);
  assert.ok(app.value('atrv') === 13 || await app.until(() => app.value('atrv') === 13, 8000), 'a voltagem parou');
  car.setKey(true);
  assert.ok(await app.until(() => reads(app), 90000), app.log());
  assert.equal(car.stopped, 0, 'interrompeu o adaptador');
});

test('chave desligada e religada no meio: nenhum sensor fica morto', async t => {
  const app = open(t), car = await app.connect(fakeCar());
  assert.ok(await app.until(() => reads(app), 15000), app.log());
  car.setKey(false);
  assert.ok(await app.until(() => app.pids() === null, 40000), app.log());
  car.setKey(true);
  assert.ok(await app.until(() => reads(app), 90000), app.log());
});

test('reconectar: a falha anterior não fica guardada', async t => {
  const app = open(t);
  await app.connect(fakeCar({ key: false }));
  await app.sleep(20000);
  await app.disconnect();
  await app.connect(fakeCar());
  assert.ok(await app.until(() => reads(app), 30000), app.log());
});

for (const [name, opt] of [
  ['busca de 12 s na primeira resposta', { searchMs: 12000 }],
  ['aviso colado na resposta (SEARCHING...4100…)', { proto: '6', glue: true }],
  ['aviso colado na linha K', { glue: true, silent: 1 }],
  ['0x00 no meio da resposta', { nul: true }],
  ['resposta em pedaços de 3 bytes', { chunk: 3 }],
  ['carro que não informa a lista de PIDs', { noList: true }],
  ['CAN', { proto: '6' }],
  ['CAN com adaptador que corta respostas longas', { proto: '6', cut: true }],
]) test('lê os sensores: ' + name, async t => {
  const app = open(t), car = await app.connect(fakeCar(opt));
  assert.ok(await app.until(() => reads(app), 40000), app.log());
  assert.equal(car.stopped, 0, 'interrompeu o adaptador');
  await app.sleep(10000);
  assert.ok(await app.until(() => reads(app), 6000), 'parou de ler');
});

test('o log diz quando não veio resposta e sobrevive a fechar o app', async t => {
  const app = open(t);
  await app.connect(fakeCar({ searchMs: 17000 }));
  assert.ok(await app.until(() => /← \(sem resposta em 15 s\)/.test(app.log()), 30000), app.log());
  await app.disconnect();
  const again = loadApp(app.disk);
  assert.match(again.log(), /sem resposta em 15 s/);
  assert.match(again.log(), /app aberto em/);
});
