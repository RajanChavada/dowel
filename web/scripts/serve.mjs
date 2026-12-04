// Serves the Pages build at /dowel/ and the root build at /, the way GitHub Pages does:
// directory URLs get index.html, a directory without its slash redirects, anything else is the 404 page.
import { createServer } from 'node:http';
import { readFileSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = fileURLToPath(new URL('../', import.meta.url));
const mounts = [['/dowel/', join(web, 'dist')], ['/', join(web, 'dist-root')]];
const types = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.xml': 'application/xml',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json', '.txt': 'text/plain',
};
const isFile = (p) => { try { return statSync(p).isFile(); } catch { return false; } };
const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };

export function start(port = Number(process.env.PORT ?? 4400)) {
  const server = createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    const [mount, root] = mounts.find(([m]) => pathname.startsWith(m) || pathname === m.slice(0, -1));
    if (pathname === mount.slice(0, -1)) return res.writeHead(301, { Location: mount }).end();
    const rel = normalize(decodeURIComponent(pathname.slice(mount.length))).replace(/^(\.\.[/\\])+/, '');
    let file = join(root, rel);
    if (isDir(file)) {
      if (!pathname.endsWith('/')) return res.writeHead(301, { Location: pathname + '/' }).end();
      file = join(file, 'index.html');
    }
    const found = isFile(file);
    const body = readFileSync(found ? file : join(root, '404.html'));
    res.writeHead(found ? 200 : 404, { 'Content-Type': types[found ? extname(file) : '.html'] ?? 'application/octet-stream' }).end(body);
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const server = await start();
  console.log(`Serving on http://127.0.0.1:${server.address().port}/ and /dowel/`);
}
