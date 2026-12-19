// Páginas e service worker: o que as páginas pedem tem de existir e estar no cache (senão o addAll falha)
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const csp = f => read(f).match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
const files = [...read('sw.js').match(/const FILES = \[([^\]]*)\]/)[1].matchAll(/'([^']+)'/g)].map(m => m[1]);

test('share.html: mesma CSP do app, noindex e só o share.js', () => {
  assert.equal(csp('share.html'), csp('index.html'));
  assert.match(read('share.html'), /<meta name="robots" content="noindex">/);
  assert.deepEqual([...read('share.html').matchAll(/<script src="([^"]+)"/g)].map(m => m[1]), ['js/share.js']);
});

test('scripts das páginas e share.html estão no FILES do sw.js', () => {
  const used = ['index.html', 'share.html'].flatMap(f => [...read(f).matchAll(/<script src="([^"]+)"/g)].map(m => m[1]));
  for (const f of [...used, 'share.html']){
    assert.ok(files.includes(f), f + ' fora do FILES');
    assert.ok(fs.existsSync(path.join(root, f)), f + ' não existe');
  }
});

test('deploy da raiz (outputDirectory ".") não publica .env nem os testes', () => {
  assert.equal(JSON.parse(read('vercel.json')).outputDirectory, '.');
  const ignored = read('.vercelignore').split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'));
  for (const p of ['.env*', '.vercel', 'test', 'scripts']) assert.ok(ignored.includes(p), p + ' fora do .vercelignore');
  assert.ok(!ignored.some(p => /^!|^api\b/.test(p)), 'api/ precisa subir');
});
