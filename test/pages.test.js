// Páginas e service worker: o que as páginas pedem tem de existir e estar no cache (senão o addAll falha)
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const csp = f => read(f).match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
const files = [...read('sw.js').match(/const FILES = \[([^\]]*)\]/)[1].matchAll(/'([^']+)'/g)].map(m => m[1]);

test('share.html: mesma CSP do app, noindex e só o share.js', () => {
  assert.equal(csp('share.html'), csp('index.html'));
  assert.match(read('share.html'), /<meta name="robots" content="noindex">/);
  assert.deepEqual([...read('share.html').matchAll(/<script src="([^"?]+)[^"]*"/g)].map(m => m[1]), ['js/share.js']);
});

test('scripts das páginas e share.html estão no FILES do sw.js', () => {
  const used = ['index.html', 'share.html'].flatMap(f => [...read(f).matchAll(/<script src="([^"?]+)[^"]*"/g)].map(m => m[1]));
  for (const f of [...used, 'share.html']){
    assert.ok(files.includes(f), f + ' fora do FILES');
    assert.ok(fs.existsSync(path.join(root, f)), f + ' não existe');
  }
});

test('?v= das páginas é o mesmo número do CACHE do sw.js (sobem juntos)', () => {
  const v = read('sw.js').match(/const CACHE = 'elm327-v(\d+)'/)[1];
  for (const page of ['index.html', 'share.html', 'privacidade.html']){
    const html = read(page);
    const urls = [...html.matchAll(/<script src="([^"]+)"/g), ...html.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)]
      .map(m => m[1]).filter(u => !/^https?:/.test(u));
    assert.ok(urls.length, page);
    for (const u of urls) assert.ok(u.endsWith('?v=' + v), page + ': ' + u + ' deveria terminar em ?v=' + v);
  }
});

test('instalação do service worker ignora o cache HTTP', async () => {
  const on = {};
  let added, done;
  vm.runInNewContext(read('sw.js'), {
    Request: class { constructor(url, opts){ Object.assign(this, { url }, opts); } },
    caches: { open: async () => ({ addAll: async list => { added = list; } }) },
    self: { addEventListener: (t, f) => on[t] = f, skipWaiting() {} },
  });
  on.install({ waitUntil: p => done = p });
  await done;
  assert.deepEqual(Array.from(added, r => r.url), files);
  assert.ok(added.every(r => r.cache === 'reload'));
});

test('deploy da raiz (outputDirectory ".") não publica .env nem os testes', () => {
  assert.equal(JSON.parse(read('vercel.json')).outputDirectory, '.');
  const ignored = read('.vercelignore').split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'));
  for (const p of ['.env*', '.vercel', 'test', 'scripts']) assert.ok(ignored.includes(p), p + ' fora do .vercelignore');
  assert.ok(!ignored.some(p => /^!|^api\b/.test(p)), 'api/ precisa subir');
});
