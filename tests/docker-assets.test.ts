/* The static files of the Docker version: files, headers from _headers, page fallback, 404s, conditional requests and path safety. */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createAssets, parseHeaders } from '../docker/assets';

let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    passed++;
  } catch (e) {
    console.error('FAIL:', name, '\n', e);
    process.exitCode = 1;
  }
}
const get = (a: { fetch(r: Request): Promise<Response> }, p: string, headers: Record<string, string> = {}, method = 'GET') =>
  a.fetch(new Request('https://x.test' + p, { method, headers }));

async function main() {
  const dir = mkdtempSync(path.join(tmpdir(), 'cn-assets-'));
  const dist = path.join(dir, 'dist');
  mkdirSync(path.join(dist, 'assets'), { recursive: true });
  writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>app</title>');
  writeFileSync(path.join(dist, 'sw.js'), 'self.x=1');
  writeFileSync(path.join(dist, 'assets', 'app-abc.js'), 'console.log(1)');
  writeFileSync(path.join(dist, 'assets', 'app-abc.css'), 'a{}');
  writeFileSync(path.join(dist, 'manifest.webmanifest'), '{}');
  writeFileSync(path.join(dist, '.secret'), 'no');
  writeFileSync(path.join(dist, '_headers'), '/*\n  X-Content-Type-Options: nosniff\n  X-Frame-Options: DENY\n\n/assets/*\n  X-Assets: yes\n');
  writeFileSync(path.join(dir, 'outside.txt'), 'outside');
  const a = await createAssets(dist);
  try {
    await test('parseHeaders: patterns, wildcards and placeholders', async () => {
      const r = parseHeaders('# c\n/*\n  A: 1\n/docs/:name/x\n  B: 2\n/a.b\n  C: 3\n');
      assert.equal(r.length, 3);
      assert.ok(r[0].test.test('/anything/at/all'));
      assert.ok(r[1].test.test('/docs/foo/x') && !r[1].test.test('/docs/foo/bar/x'));
      assert.ok(r[2].test.test('/a.b') && !r[2].test.test('/aXb'), 'a dot is a dot');
    });

    await test('a file is served with its type, cache rule, ETag and the rules of _headers', async () => {
      const r = await get(a, '/assets/app-abc.js');
      assert.equal(r.status, 200);
      assert.equal(await r.text(), 'console.log(1)');
      assert.equal(r.headers.get('Content-Type'), 'text/javascript');
      assert.equal(r.headers.get('Cache-Control'), 'public, max-age=0, must-revalidate');
      assert.equal(r.headers.get('X-Content-Type-Options'), 'nosniff');
      assert.equal(r.headers.get('X-Frame-Options'), 'DENY');
      assert.equal(r.headers.get('X-Assets'), 'yes', 'a second matching rule adds its headers');
      assert.ok(r.headers.get('ETag'));
      assert.equal((await get(a, '/manifest.webmanifest')).headers.get('Content-Type'), 'application/manifest+json');
      assert.equal((await get(a, '/assets/app-abc.css')).headers.get('Content-Type'), 'text/css');
    });

    await test('the same ETag gives 304 without a body; HEAD has no body', async () => {
      const first = await get(a, '/sw.js');
      const etag = first.headers.get('ETag')!;
      const again = await get(a, '/sw.js', { 'If-None-Match': etag });
      assert.equal(again.status, 304);
      assert.equal(await again.text(), '');
      assert.equal(again.headers.get('X-Frame-Options'), 'DENY');
      const head = await get(a, '/sw.js', {}, 'HEAD');
      assert.equal(head.status, 200);
      assert.equal(await head.text(), '');
      assert.equal(head.headers.get('Content-Length'), '8');
    });

    await test('/ is index.html; an app address in a browser gets index.html; the same for a script or fetch is a 404', async () => {
      const root = await get(a, '/');
      assert.equal(root.status, 200);
      assert.match(await root.text(), /<title>app<\/title>/);
      const nav = await get(a, '/some/deep/page', { 'Sec-Fetch-Mode': 'navigate', Accept: 'text/html' });
      assert.equal(nav.status, 200);
      assert.equal(nav.headers.get('Content-Type'), 'text/html');
      const byAccept = await get(a, '/other', { Accept: 'text/html,application/xhtml+xml' });
      assert.equal(byAccept.status, 200);
      const miss = await get(a, '/assets/missing.js', { 'Sec-Fetch-Mode': 'no-cors', Accept: '*/*' });
      assert.equal(miss.status, 404);
      assert.equal(miss.headers.get('X-Content-Type-Options'), 'nosniff');
    });

    await test('only GET and HEAD are answered', async () => {
      const r = await get(a, '/', {}, 'POST');
      assert.equal(r.status, 405);
      assert.equal(r.headers.get('Allow'), 'GET, HEAD');
    });

    await test('nothing outside dist, no dot files and no config files are ever served', async () => {
      const probes = ['/../outside.txt', '/%2e%2e/outside.txt', '/assets/../../outside.txt', '/%2e%2e%2foutside.txt', '/.secret', '/_headers', '/%5cwindows', '/a%00b', '/..%5coutside.txt', '/%'];
      for (const p of probes) {
        const r = await get(a, p, { 'Sec-Fetch-Mode': 'no-cors' });
        assert.equal(r.status, 404, `${p} -> ${r.status}`);
        assert.doesNotMatch(await r.text(), /outside|^no$/);
      }
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  console.log(`${passed}/6 docker-assets tests passed`);
  if (passed !== 6) process.exitCode = 1;
}
main();
