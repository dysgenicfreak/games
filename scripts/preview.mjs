/** Preview the built site or a fresh checkout. Accept --dir, --base and --port; serve only public assets over HTTP. */
import { createReadStream, existsSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const PROJECT = resolve(fileURLToPath(new URL('../', import.meta.url)));
const DEFAULT_ROOT = existsSync(resolve(PROJECT, 'dist/index.html')) ? resolve(PROJECT, 'dist') : PROJECT;
const PUBLIC_FILES = new Set(['index.html', 'catalogue.json', 'artwork-sources.json', 'LICENSE']);
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.webp': 'image/webp', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
};

export function previewServer(base = '/', directory = DEFAULT_ROOT) {
  if (!/^\/(?:[a-zA-Z0-9._-]+\/)*$/.test(base)) throw new Error('Use a base path such as / or /canon-vault/.');
  const root = resolve(directory);
  return createServer(async (request, response) => {
    if (!['GET', 'HEAD'].includes(request.method)) {
      response.writeHead(405, { Allow: 'GET, HEAD' }).end();
      return;
    }
    let url;
    let pathname;
    try {
      url = new URL(request.url, 'http://localhost');
      pathname = decodeURIComponent(url.pathname);
    } catch { response.writeHead(400).end(); return; }
    if (base !== '/' && pathname === base.slice(0, -1)) {
      response.writeHead(308, { Location: base + url.search }).end();
      return;
    }
    if (!pathname.startsWith(base)) { response.writeHead(404).end(); return; }
    const relative = pathname.slice(base.length) || 'index.html';
    if (relative.includes('\\') || (!PUBLIC_FILES.has(relative) && !relative.startsWith('assets/'))) {
      response.writeHead(404).end();
      return;
    }
    const path = resolve(root, relative);
    if (!path.startsWith(`${root}${sep}`) || relative.split('/').some((part) => part.startsWith('.'))) {
      response.writeHead(404).end();
      return;
    }
    const details = await stat(path).catch(() => null);
    if (!details?.isFile()) { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'Content-Type': TYPES[extname(path)] ?? 'application/octet-stream', 'Content-Length': details.size });
    if (request.method === 'HEAD') response.end();
    else createReadStream(path).on('error', () => response.destroy()).pipe(response);
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { values } = parseArgs({ options: { port: { type: 'string', default: '4173' }, base: { type: 'string', default: '/' }, dir: { type: 'string', default: DEFAULT_ROOT } } });
    const port = Number(values.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Choose a port from 1 to 65535.');
    await stat(resolve(values.dir, 'index.html')).catch(() => { throw new Error('The selected directory needs an index.html. Run npm run build to create dist/.'); });
    const server = previewServer(values.base, values.dir);
    server.on('error', (error) => { console.error(error.message); process.exitCode = 1; });
    server.listen(port, '127.0.0.1', () => console.log(`Canon Vault is available at http://127.0.0.1:${port}${values.base}`));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
