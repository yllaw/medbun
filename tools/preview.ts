import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSite } from '../build_site.ts';

const dir = mkdtempSync(join(tmpdir(), 'medbun-preview-'));
process.on('exit', () => rmSync(dir, {recursive: true, force: true}));
await buildSite(dir);
const files = new Map(readdirSync(dir).map(name => ['/' + name, Bun.file(join(dir, name))]));
for (const path of ['/aot/', '/docs/']) files.set(path, Bun.file(join(dir, path, 'index.html')));
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 8000,
  fetch(request) {
    const path = new URL(request.url).pathname;
    const file = files.get(path === '/' ? '/index.html' : path);
    return file ? new Response(file) : new Response(null, {status: 404});
  },
});
console.log(server.url.href);
