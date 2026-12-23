// Páginas por público: o HTML no git tem de ser o que o gerador produz, e cada uma precisa de redirect e sitemap
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PAGINAS, BASE, render } = require('../scripts/paginas.js');

const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8').replace(/\r\n/g, '\n');

for (const p of PAGINAS) test('página ' + p.slug + ': gerada em dia, com redirect, sitemap, imagem e tela que existe', () => {
  assert.equal(read(p.slug + '/index.html'), render(p), 'rode node scripts/paginas.js');
  const redirects = JSON.parse(read('vercel.json')).redirects;
  assert.ok(redirects.some(r => r.source === '/' + p.slug && r.destination === '/' + p.slug + '/'), 'falta o redirect sem barra');
  assert.ok(read('sitemap.xml').includes('<loc>' + BASE + '/' + p.slug + '/</loc>'), 'falta no sitemap');
  assert.ok(fs.existsSync(path.join(root, p.og)), 'falta ' + p.og);
  assert.ok(read('index.html').includes('<section id="' + p.tela + '" class="tab"'), 'tela ' + p.tela + ' não existe no app');
});
