// Serve the real production output below a project URL, as GitHub Pages does.
// This intentionally does not supply Vite's development module fallbacks.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';

const directory = resolve('dist');
const mime = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.wasm': 'application/wasm',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.bin': 'application/octet-stream',
};
createServer(async (request, response) => {
  try {
    const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    if (pathname.endsWith('/favicon.ico')) { response.writeHead(204); response.end(); return; }
    if (pathname === '/esper') { response.writeHead(302, { location: '/esper/' }); response.end(); return; }
    if (!pathname.startsWith('/esper/')) { response.writeHead(404); response.end(); return; }
    const relative = pathname.slice('/esper/'.length) || 'index.html';
    let file = resolve(directory, relative);
    if (!file.startsWith(directory + sep)) { response.writeHead(403); response.end(); return; }
    if ((await stat(file)).isDirectory()) file = resolve(file, 'index.html');
    const data = await readFile(file);
    response.writeHead(200, { 'content-type': mime[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    response.end(data);
  } catch { response.writeHead(404); response.end(); }
}).listen(Number(process.env.ESPER_TEST_PORT ?? 4177), '127.0.0.1');
