/* The app's page (/) is sent by the Worker with its security rules: the fixed rules of public/_headers, plus the sites
   allowed for embeds (Settings → Security) as frame-src — for a signed-in browser only. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import worker from '../src/index';
import { BASE_CSP, EMBED_META, OTHER_SECURITY_HEADERS, pageCsp, withEmbedMeta } from '../src/shared/page-security';

(crypto.subtle as unknown as { timingSafeEqual: (a: Uint8Array, b: Uint8Array) => boolean }).timingSafeEqual ??= (a, b) =>
  a.length === b.length && timingSafeEqual(a, b);

class MemoryKV {
  data = new Map<string, string>();
  fail = false;
  async get(key: string, type?: 'json') {
    if (this.fail && key === 'settings') throw new Error('KV down');
    const v = this.data.get(key);
    if (v === undefined) return null;
    return type === 'json' ? JSON.parse(v) : v;
  }
  async put(key: string, value: string) {
    this.data.set(key, value);
  }
  async delete(key: string) {
    this.data.delete(key);
  }
  async list() {
    return { keys: [...this.data.keys()].map((name) => ({ name })), list_complete: true, cursor: undefined };
  }
}

const PAGE = '<!doctype html>\n<html>\n  <head>\n    <title>CloudNotes</title>\n  </head>\n  <body><div id="root"></div></body>\n</html>\n';
const assetCalls: Request[] = [];
const ASSETS = {
  async fetch(req: Request) {
    assetCalls.push(req);
    const path = new URL(req.url).pathname;
    if (path === '/') return new Response(PAGE, { headers: { 'Content-Type': 'text/html; charset=utf-8', ETag: '"abc"', 'Content-Security-Policy': BASE_CSP } });
    return new Response('x', { headers: { 'Content-Type': 'text/javascript' } });
  },
};
const ORIGIN = 'https://x.test';
const PW = 'correct horse battery';
const kv = new MemoryKV();
const env = { CLOUDNOTES_KV: kv, SESSION_SECRET: 'test-secret-test-secret-test-secret', MASTER_PASSWORD: PW, ASSETS } as never;
const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined } as never;

const get = (path: string, cookie = '', extra: Record<string, string> = {}) =>
  worker.fetch(new Request(ORIGIN + path, { headers: { ...(cookie ? { Cookie: cookie } : {}), ...extra } }), env, ctx);

let passed = 0;
let total = 0;
async function test(name: string, fn: () => Promise<void>) {
  total++;
  try {
    await fn();
    passed++;
  } catch (e) {
    console.error('FAIL:', name, '\n', e);
    process.exitCode = 1;
  }
}

async function main() {
  await test('the fixed rules here are word for word those of public/_headers', async () => {
    const file = readFileSync('public/_headers', 'utf8');
    const header = (name: string) => new RegExp(`^\\s*${name}:\\s*(.+)$`, 'm').exec(file)?.[1].trim();
    assert.equal(header('Content-Security-Policy'), BASE_CSP);
    for (const [k, v] of Object.entries(OTHER_SECURITY_HEADERS)) assert.equal(header(k), v, k);
    assert.equal(pageCsp([]), BASE_CSP, 'no site: no frame-src (frames stay blocked by default-src)');
    assert.equal(pageCsp(['youtube.com', 'x;y']), `${BASE_CSP}; frame-src https://youtube.com https://*.youtube.com`);
    assert.match(withEmbedMeta(PAGE, ['youtube.com', 'bad site']), new RegExp(`<meta name="${EMBED_META}" content="youtube.com" />\\n  </head>`));
  });

  const cookie = (
    await worker.fetch(
      new Request(`${ORIGIN}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN, 'CF-Connecting-IP': '1.2.3.4' }, body: JSON.stringify({ password: PW }) }),
      env,
      ctx,
    )
  ).headers.get('Set-Cookie')!.split(';')[0];
  kv.data.set('settings', JSON.stringify({ version: 1, settings: { embedSites: ['youtube.com', 'cloudsilo.tarkle.tech'] } }));

  await test('signed in: the page allows the listed sites as frames and names them for the app', async () => {
    const res = await get('/', cookie, { 'If-None-Match': '"abc"' });
    assert.equal(res.status, 200, 'always the whole page, never "304 unchanged"');
    const csp = res.headers.get('Content-Security-Policy')!;
    assert.equal(csp, `${BASE_CSP}; frame-src https://youtube.com https://*.youtube.com https://cloudsilo.tarkle.tech https://*.cloudsilo.tarkle.tech`);
    for (const [k, v] of Object.entries(OTHER_SECURITY_HEADERS)) assert.equal(res.headers.get(k), v, k);
    assert.equal(res.headers.get('ETag'), null);
    assert.equal(res.headers.get('Cache-Control'), 'no-cache');
    assert.ok(!assetCalls.at(-1)!.headers.has('If-None-Match'), 'the page is fetched without the browser\'s "unchanged?" question');
    const html = await res.text();
    assert.ok(html.includes(`<meta name="${EMBED_META}" content="youtube.com cloudsilo.tarkle.tech" />`));
    assert.ok(html.includes('<div id="root"></div>'));
    const idx = await get('/index.html', cookie);
    assert.equal(idx.headers.get('Content-Security-Policy'), csp, '/index.html too');
  });

  await test('not signed in (the sign-in page): no site is allowed', async () => {
    const res = await get('/');
    assert.equal(res.headers.get('Content-Security-Policy'), BASE_CSP);
    assert.ok((await res.text()).includes(`<meta name="${EMBED_META}" content="" />`));
  });

  await test('settings that cannot be read, or a damaged list: the fixed rules, the page still loads', async () => {
    kv.fail = true;
    let res = await get('/', cookie);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('Content-Security-Policy'), BASE_CSP);
    kv.fail = false;
    kv.data.set('settings', JSON.stringify({ version: 1, settings: { embedSites: ["evil.com; script-src *", 'ok.example.org'] } }));
    res = await get('/', cookie);
    assert.equal(res.headers.get('Content-Security-Policy'), `${BASE_CSP}; frame-src https://ok.example.org https://*.ok.example.org`);
  });

  await test('other files are passed through untouched; HEAD has no body', async () => {
    const js = await get('/assets/app.js', cookie);
    assert.equal(js.headers.get('Content-Type'), 'text/javascript');
    assert.equal(js.headers.get('Content-Security-Policy'), null, 'its rules come from public/_headers');
    const head = await worker.fetch(new Request(`${ORIGIN}/`, { method: 'HEAD', headers: { Cookie: cookie } }), env, ctx);
    assert.equal(head.status, 200);
    assert.equal(await head.text(), '');
  });

  console.log(`${passed}/${total} page-security tests passed`);
  process.exit(process.exitCode ?? 0);
}
void main();
