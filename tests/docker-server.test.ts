/* The Docker web server end to end over real HTTP: the same Worker code, sign-in, client addresses, origin check, notes and uploads. */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createAssets } from '../docker/assets';
import { SqliteKV } from '../docker/kv';
import { createServer } from '../docker/server';
import { installShims } from '../docker/shims';
import { saveStore } from '../src/server/webdav';
import { MemoryDav, PROFILE } from './dav-fake';

const realFetch = globalThis.fetch; // the fake storage server replaces the global one below; this stays the real one for talking to our server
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

const PW = 'correct horse battery';
const SECRET = 'test-secret-test-secret-test-secret';

async function main() {
  const dir = mkdtempSync(path.join(tmpdir(), 'cn-server-'));
  const dist = path.join(dir, 'dist');
  mkdirSync(dist);
  writeFileSync(path.join(dist, 'index.html'), '<!doctype html><html><head><title>t</title></head><body><div id="root"></div></body></html>');
  writeFileSync(path.join(dist, 'app.js'), 'x');
  writeFileSync(path.join(dist, '_headers'), '/*\n  X-Content-Type-Options: nosniff\n');
  const assets = await createAssets(dist);

  const dav = new MemoryDav(); // replaces global fetch
  installShims();
  const kv = new SqliteKV(':memory:');
  await saveStore({ CLOUDNOTES_KV: kv, SESSION_SECRET: SECRET } as never, { activeId: PROFILE.id, profiles: [{ ...PROFILE }] });

  async function start(opts: { trustProxy: boolean; publicUrl?: string }) {
    const server = createServer({ kv, assets, trustProxy: opts.trustProxy, publicUrl: opts.publicUrl, vars: { MASTER_PASSWORD: PW, SESSION_SECRET: SECRET } });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const call = (method: string, p: string, o: { body?: BodyInit; headers?: Record<string, string> } = {}) =>
      realFetch(base + p, { method, headers: o.headers, body: o.body });
    return { server, base, call, close: () => new Promise<void>((r) => server.close(() => r())) };
  }
  const json = (o: unknown) => JSON.stringify(o);
  const wipeFailures = async () => {
    for (const k of (await kv.list({ prefix: 'fail:' })).keys) await kv.delete(k.name);
  };

  try {
    await test('health check, the app page with its security rules, a static file and a missing file', async () => {
      const s = await start({ trustProxy: false });
      assert.equal(await (await s.call('GET', '/healthz')).text(), 'ok');
      const page = await s.call('GET', '/');
      assert.equal(page.status, 200);
      assert.match(page.headers.get('Content-Security-Policy') ?? '', /default-src/);
      assert.match(await page.text(), /id="root"/);
      const js = await s.call('GET', '/app.js');
      assert.equal(await js.text(), 'x');
      assert.equal(js.headers.get('X-Content-Type-Options'), 'nosniff');
      assert.equal((await s.call('GET', '/nope.png')).status, 404);
      assert.equal((await s.call('GET', '/api/auth/session')).status, 200);
      assert.equal((await s.call('GET', '/api/notes')).status, 401);
      await s.close();
    });

    await test('behind the proxy (public address set): sign in, create a note, read it back; wrong origin refused', async () => {
      const PUB = 'https://notes.test';
      const s = await start({ trustProxy: true, publicUrl: PUB });
      const h = { 'Content-Type': 'application/json', Origin: PUB, 'X-Forwarded-For': '9.9.9.9', 'X-Forwarded-Proto': 'https' };
      const bad = await s.call('POST', '/api/auth/login', { headers: { ...h, Origin: 'https://evil.test' }, body: json({ password: PW }) });
      assert.equal(bad.status, 403);
      const ok = await s.call('POST', '/api/auth/login', { headers: h, body: json({ password: PW }) });
      assert.equal(ok.status, 200);
      const setCookie = ok.headers.get('Set-Cookie')!;
      assert.match(setCookie, /HttpOnly/);
      assert.match(setCookie, /Secure/);
      const cookie = setCookie.split(';')[0];
      const auth = { ...h, Cookie: cookie };
      assert.equal((await (await s.call('GET', '/api/auth/session', { headers: auth })).json() as { authenticated: boolean }).authenticated, true);
      const made = await s.call('POST', '/api/notes', { headers: auth, body: json({ folder: '', title: 'Hello', body: '<p>from docker</p>' }) });
      assert.equal(made.status, 201);
      const list = (await (await s.call('GET', '/api/notes?folder=', { headers: auth })).json()) as { notes?: { title: string }[] } | { title: string }[];
      const titles = (Array.isArray(list) ? list : list.notes ?? []).map((n) => n.title);
      assert.ok(titles.includes('Hello'), JSON.stringify(list).slice(0, 200));
      assert.ok([...dav.entries.keys()].some((k) => k.startsWith('/dav/Notes/')), 'the note reached the storage server');
      await s.close();
      await wipeFailures();
    });

    await test('a spoofed CF-Connecting-IP is ignored: five wrong passwords lock the real address whatever it claims', async () => {
      await wipeFailures();
      const s = await start({ trustProxy: false, publicUrl: 'https://notes.test' });
      const codes: number[] = [];
      for (let i = 0; i < 7; i++) {
        const r = await s.call('POST', '/api/auth/login', {
          headers: { 'Content-Type': 'application/json', Origin: 'https://notes.test', 'CF-Connecting-IP': `10.0.0.${i}`, 'X-Forwarded-For': `10.1.0.${i}` },
          body: json({ password: 'wrong-' + i }),
        });
        codes.push(r.status);
      }
      assert.ok(codes.slice(4).every((c) => c === 429), codes.join(','));
      const right = await s.call('POST', '/api/auth/login', { headers: { 'Content-Type': 'application/json', Origin: 'https://notes.test', 'CF-Connecting-IP': '10.9.9.9' }, body: json({ password: PW }) });
      assert.equal(right.status, 429, 'the right password is refused while locked');
      await s.close();
      await wipeFailures();
    });

    await test('with a trusted proxy the address comes from X-Forwarded-For (last entry): a lockout stays with one visitor', async () => {
      await wipeFailures();
      const s = await start({ trustProxy: true, publicUrl: 'https://notes.test' });
      const login = (ip: string, pw: string) =>
        s.call('POST', '/api/auth/login', { headers: { 'Content-Type': 'application/json', Origin: 'https://notes.test', 'X-Forwarded-For': `1.1.1.1, ${ip}` }, body: json({ password: pw }) });
      for (let i = 0; i < 6; i++) await login('7.7.7.7', 'nope' + i);
      assert.equal((await login('7.7.7.7', PW)).status, 429, 'locked');
      assert.equal((await login('8.8.8.8', PW)).status, 200, 'another visitor is fine');
      await s.close();
      await wipeFailures();
    });

    await test('without a public address: the origin is worked out from the proxy headers, and a different one is refused', async () => {
      const s = await start({ trustProxy: true });
      const base = { 'Content-Type': 'application/json', Host: 'cn.test', 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '5.5.5.5' };
      // fetch cannot set Host, so use the real network layer
      const http = await import('node:http');
      const send = (origin: string) =>
        new Promise<number>((resolve, reject) => {
          const port = Number(new URL(s.base).port);
          const rq = http.request({ host: '127.0.0.1', port, path: '/api/auth/login', method: 'POST', headers: { ...base, Origin: origin } }, (r) => {
            r.resume();
            resolve(r.statusCode ?? 0);
          });
          rq.on('error', reject);
          rq.end(json({ password: PW }));
        });
      assert.equal(await send('https://cn.test'), 200);
      assert.equal(await send('http://cn.test'), 403, 'plain http origin does not match https');
      assert.equal(await send('https://other.test'), 403);
      await s.close();
      await wipeFailures();
    });

    await test('a file is uploaded as a stream through the server to the storage, and read back', async () => {
      const PUB = 'https://notes.test';
      const s = await start({ trustProxy: true, publicUrl: PUB });
      const h = { 'Content-Type': 'application/json', Origin: PUB, 'X-Forwarded-For': '4.4.4.4' };
      const ok = await s.call('POST', '/api/auth/login', { headers: h, body: json({ password: PW }) });
      const cookie = ok.headers.get('Set-Cookie')!.split(';')[0];
      const auth = { ...h, Cookie: cookie };
      const made = (await (await s.call('POST', '/api/notes', { headers: auth, body: json({ folder: '', title: 'Media', body: '' }) })).json()) as { note: { id: string } };
      const bytes = new Uint8Array(3 * 1024 * 1024).map((_, i) => (i * 7) & 255);
      const put = await s.call('PUT', `/api/notes/media?folder=&id=${made.note.id}&name=pic.png`, { headers: { ...auth, 'Content-Type': 'application/octet-stream' }, body: bytes });
      assert.equal(put.status, 200, await put.clone().text());
      const got = await s.call('GET', `/api/notes/media?folder=&id=${made.note.id}&name=pic.png`, { headers: auth });
      assert.equal(got.status, 200);
      const back = new Uint8Array(await got.arrayBuffer());
      assert.equal(back.length, bytes.length);
      assert.ok(Buffer.compare(Buffer.from(back), Buffer.from(bytes)) === 0, 'same bytes');
      const ranged = await s.call('GET', `/api/notes/media?folder=&id=${made.note.id}&name=pic.png`, { headers: { ...auth, Range: 'bytes=10-19' } });
      assert.equal(ranged.status, 206);
      assert.equal((await ranged.arrayBuffer()).byteLength, 10);
      await s.close();
    });

    await test('AI tools say they are not set up when no Cloudflare key is given (as on a Worker without the binding)', async () => {
      const PUB = 'https://notes.test';
      const s = await start({ trustProxy: true, publicUrl: PUB });
      const h = { 'Content-Type': 'application/json', Origin: PUB, 'X-Forwarded-For': '3.3.3.3' };
      const ok = await s.call('POST', '/api/auth/login', { headers: h, body: json({ password: PW }) });
      const auth = { ...h, Cookie: ok.headers.get('Set-Cookie')!.split(';')[0] };
      const r = await s.call('POST', '/api/ai/rewrite', { headers: auth, body: json({ text: 'hi', mode: 'tidy' }) });
      assert.equal(r.status, 503);
      await s.close();
    });
  } finally {
    kv.close();
    rmSync(dir, { recursive: true, force: true });
  }

  console.log(`${passed}/7 docker-server tests passed`);
  if (passed !== 7) process.exitCode = 1;
}
main();
