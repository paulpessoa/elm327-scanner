// Front + API na mesma origem, sem Vercel e sem npm install. Só para desenvolvimento (escuta em 127.0.0.1).
//   node scripts/dev.mjs --stub     login de mentira: qualquer e-mail, código 000000
//   node scripts/dev.mjs            sem login: o app se comporta como no github.io
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createApi } from '../api/_lib/app.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const port = Number(process.env.PORT || 3000);
const env = process.argv.includes('--stub') ? { ...process.env, AUTH_MODE: 'stub' } : process.env;
const api = createApi({ env });
const { headers } = JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8'));
// Lista do que pode ser servido: nada de .env, código da API ou testes
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript',
  '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
const HIDDEN = new Set(['api', 'test', 'scripts', 'node_modules']);

async function serveApi(req, res, url) {
  const h = new Headers();
  for (const [k, v] of Object.entries(req.headers)) h.set(k, Array.isArray(v) ? v.join(', ') : v);
  h.set('x-real-ip', req.socket.remoteAddress);
  h.delete('x-forwarded-for');
  h.delete('x-forwarded-proto');
  const body = req.method === 'GET' || req.method === 'HEAD' ? {} : { body: Readable.toWeb(req), duplex: 'half' };
  const response = await api(new Request(url, { method: req.method, headers: h, ...body }));
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
}

async function serveFile(res, url) {
  const path = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname).slice(1);
  const parts = path.split('/');
  const type = TYPES[extname(path)];
  if (!type || /[\\:]/.test(path) || parts.some(p => p.startsWith('.')) || HIDDEN.has(parts[0].toLowerCase())) throw new Error('hidden');
  const data = await readFile(join(root, ...parts));
  res.writeHead(200, { 'Content-Type': type });
  res.end(data);
}

createServer(async (req, res) => {
  try {
    const url = new URL('http://localhost' + req.url);
    for (const rule of headers) {
      if (new RegExp('^' + rule.source + '$').test(url.pathname)) for (const h of rule.headers) res.setHeader(h.key, h.value);
    }
    await (url.pathname.startsWith('/api/') ? serveApi(req, res, url) : serveFile(res, url));
  } catch {
    if (!res.headersSent) res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
  }
}).listen(port, '127.0.0.1', () => {
  console.log(`http://localhost:${port}` + (env.AUTH_MODE === 'stub' ? '  (login stub, código 000000)' : '  (sem login; use --stub)'));
});
