/** Exercise the files a static host delivers, including nested Pages URLs and the checked-in catalogue. */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { compileCatalogue } from '../scripts/catalogue.mjs';
import { previewServer } from '../scripts/preview.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (file) => readFile(new URL('../' + file, import.meta.url), 'utf8');

test('the checked-in catalogue exactly matches the offline build', async () => {
  const { catalogue } = await compileCatalogue();
  assert.equal(await read('catalogue.json'), JSON.stringify(catalogue), 'Run npm run build and commit catalogue.json');
});

for (const base of ['/', '/games/']) {
  test(`fresh checkout serves all public dependencies at ${base}`, async (t) => {
    const server = previewServer(base, root);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const home = new URL(base, `http://127.0.0.1:${server.address().port}`);
    const status = async (url) => {
      const response = await fetch(url);
      assert.equal(response.status, 200, String(url));
      return response;
    };
    const html = await (await status(home)).text();
    const resources = new Set([...html.matchAll(/(?:href|src)="(\.\/[^"#]+)(?:#[^"]*)?"/g)].map((match) => new URL(match[1], home).href));
    for (const url of resources) {
      const response = await status(url);
      if (url.endsWith('.css')) {
        for (const [, path] of (await response.text()).matchAll(/url\("([^"]+)"\)/g)) resources.add(new URL(path, url).href);
      } else if (url.endsWith('.js')) {
        const js = await response.text();
        for (const [, path] of js.matchAll(/(?:from |import\(|new URL\()['"](\.\.?\/[^'"]+)['"]/g)) resources.add(new URL(path, url).href);
      } else await response.arrayBuffer();
    }
    assert.ok(resources.has(new URL('catalogue.json', home).href));
    assert.ok(resources.has(new URL('assets/arcade.js', home).href));
    const { games } = await (await status(new URL('catalogue.json', home))).json();
    const art = await (await status(new URL('artwork-sources.json', home))).json();
    assert.deepEqual(games.filter(({ cover }) => cover).map(({ id }) => id).sort(), Object.keys(art).sort());
    for (const id of Object.keys(art)) {
      const url = new URL(`assets/covers/${id}.webp`, home);
      const response = await fetch(url, { method: 'HEAD' });
      assert.equal(response.status, 200, url.href);
      assert.equal(response.headers.get('content-type'), 'image/webp');
    }
    for (const missing of ['data/snapshot.json', 'scripts/build.mjs', 'missing.webp']) {
      assert.equal((await fetch(new URL(missing, home))).status, 404);
    }
    if (base !== '/') {
      const bare = new URL(base.slice(0, -1) + '?q=test', home);
      const redirect = await fetch(bare, { redirect: 'manual' });
      assert.equal(redirect.status, 308);
      assert.equal(redirect.headers.get('location'), base + '?q=test');
      assert.equal((await fetch(new URL('/catalogue.json', home))).status, 404);
    }
  });
}
