// Servidor estático mínimo, sem cabeçalhos especiais e num subcaminho, como o
// GitHub Pages: serve `dist/` em http://127.0.0.1:<porta>/Relevo/. Usado pelos
// testes para confirmar que o site funciona só com ficheiros estáticos (o
// isolamento entre origens tem de vir do service worker da app).
// Uso: node scripts/static-server.mjs [porta] [subcaminho]
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const port = Number(process.argv[2] ?? 4174);
const base = `/${(process.argv[3] ?? 'Relevo').replace(/^\/|\/$/g, '')}/`;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.gba': 'application/octet-stream',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
};

createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (!url.pathname.startsWith(base)) {
    res.writeHead(url.pathname === base.slice(0, -1) ? 301 : 404, { Location: base }).end();
    return;
  }
  const relative = normalize(decodeURIComponent(url.pathname.slice(base.length)) || 'index.html');
  let file = join(root, relative);
  if (file !== root && !file.startsWith(root + sep)) {
    res.writeHead(403).end();
    return;
  }
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
  if (!existsSync(file) || !statSync(file).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('404');
    return;
  }
  res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'max-age=600' });
  createReadStream(file).pipe(res);
}).listen(port, '127.0.0.1', () => console.log(`dist/ em http://127.0.0.1:${port}${base}`));
