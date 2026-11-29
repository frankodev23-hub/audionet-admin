import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { readFile } from 'node:fs/promises';
import { handle } from './api.mjs';

const origin = process.env.ADMIN_ORIGIN || 'http://localhost:8888';
const files = new Map([
  ['/', ['index.html', 'text/html']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/styles.css', ['styles.css', 'text/css']],
]);

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, origin);
    if (url.pathname.startsWith('/api/')) {
      const options = { method: req.method, headers: req.headers };
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        options.body = Readable.toWeb(req);
        options.duplex = 'half';
      }
      const response = await handle(new Request(url, options));
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
      return;
    }
    const file = files.get(url.pathname);
    if (!file) { res.writeHead(404).end(); return; }
    const content = await readFile(new URL('../public/' + file[0], import.meta.url));
    res.writeHead(200, {
      'Content-Type': file[1] + '; charset=utf-8',
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Robots-Tag': 'noindex, nofollow',
    }).end(content);
  } catch {
    res.writeHead(500).end();
  }
}).listen(Number(process.env.PORT ?? 8888), 'localhost', () => console.log(`AudioNet Admin · ${origin}`));
