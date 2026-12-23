/**
 * Serves `out/` the way Caddy does in production (deploy/vps/Caddyfile):
 * `{path}`, then `{path}.html`, then `{path}/index.html`, else `404.html`
 * with status 404. Used by the Playwright suite and for a local look at the
 * export: `node scripts/serve-out.mjs [port]`.
 */
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..', 'out');
const PORT = Number(process.argv[2] ?? process.env.PORT ?? 3101);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function file(path) {
  return existsSync(path) && statSync(path).isFile() ? path : null;
}

createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://localhost');
  const safe = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '');
  const base = join(ROOT, safe);
  if (!base.startsWith(ROOT)) {
    response.writeHead(400).end();
    return;
  }
  const found = file(base) ?? file(`${base}.html`) ?? file(join(base, 'index.html'));
  const path = found ?? join(ROOT, '404.html');
  response.writeHead(found ? 200 : 404, { 'Content-Type': TYPES[extname(path)] ?? 'application/octet-stream' });
  createReadStream(path).pipe(response);
}).listen(PORT, () => {
  process.stdout.write(`Serving ${ROOT} on http://localhost:${PORT}\n`);
});
