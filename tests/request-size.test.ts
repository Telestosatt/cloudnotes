/* Request bodies are refused as soon as they are too big: from the announced Content-Length, or while they stream in
   (they are never read whole first). Texts within the limit, including non-English text, still go through. */
import assert from 'node:assert/strict';
import { timingSafeEqual } from 'node:crypto';
import worker from '../src/index';
import { saveStore } from '../src/server/webdav';
import { MemoryDav, PROFILE } from './dav-fake';

(crypto.subtle as unknown as { timingSafeEqual: (a: Uint8Array, b: Uint8Array) => boolean }).timingSafeEqual ??= (a, b) =>
  a.length === b.length && timingSafeEqual(a, b);

class MemoryKV {
  data = new Map<string, string>();
  async get(key: string, type?: 'json') {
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

const ORIGIN = 'https://x.test';
const PW = 'correct horse battery';
const env = {
  CLOUDNOTES_KV: new MemoryKV(),
  SESSION_SECRET: 'test-secret-test-secret-test-secret',
  MASTER_PASSWORD: PW,
  ASSETS: { fetch: async () => new Response('<!doctype html><html><body></body></html>', { headers: { 'Content-Type': 'text/html' } }) },
} as never;
const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined } as never;
let n = 0;
const send = async (path: string, body: BodyInit, headers: Record<string, string> = {}, cookie = '') => {
  const res = await worker.fetch(
    new Request(ORIGIN + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN, 'CF-Connecting-IP': `10.0.${Math.floor(++n / 250)}.${n % 250}`, ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body,
      duplex: 'half',
    } as RequestInit),
    env,
    ctx,
  );
  const text = await res.text();
  return { status: res.status, text, headers: res.headers };
};

/** A body that is produced piece by piece and counts how many pieces were asked for (like a slow upload). */
function endlessBody(piece: string, pieces: number) {
  const state = { pulled: 0 };
  const bytes = new TextEncoder().encode(piece);
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (state.pulled >= pieces) return controller.close();
      state.pulled++;
      controller.enqueue(bytes);
    },
  });
  return { stream, state };
}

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
const login = (password: string) => JSON.stringify({ password });

async function main() {
  new MemoryDav();
  await saveStore(env, { activeId: PROFILE.id, profiles: [{ ...PROFILE }] });

  await test('a body over the limit is refused from its announced size without being read', async () => {
    const r = await send('/api/auth/login', login('x'), { 'Content-Length': '5000000' });
    assert.equal(r.status, 413);
  });

  await test('a body with no announced size is cut off while it streams in', async () => {
    const { stream, state } = endlessBody('a'.repeat(10_000), 1000); // 10 MB offered
    const r = await send('/api/auth/login', stream);
    assert.equal(r.status, 413);
    assert.ok(state.pulled < 20, `only the first pieces should be read, read ${state.pulled}`);
  });

  await test('the limit of a normal route is exact: 20,000 characters pass, 20,001 do not', async () => {
    const wrap = login('').length; // JSON around the password
    const fits = await send('/api/auth/login', login('a'.repeat(20_000 - wrap)));
    assert.equal(fits.status, 401, 'read fully, then a wrong password');
    const over = await send('/api/auth/login', login('a'.repeat(20_001 - wrap)));
    assert.equal(over.status, 413);
  });

  await test('non-English text within the limit is not refused (3 bytes per character)', async () => {
    const r = await send('/api/auth/login', login('日本語'.repeat(6000))); // 18,000 characters, 54,000 bytes
    assert.equal(r.status, 401);
  });

  await test('an empty body and a broken body still get their own answers', async () => {
    assert.equal((await send('/api/auth/login', '')).status, 401, 'empty body = no password');
    assert.equal((await send('/api/auth/login', '{nope')).status, 400);
  });

  await test('AI rewrite: over 1,000,000 bytes is refused even with no announced size; a small broken body is not refused as too big', async () => {
    const signed = await send('/api/auth/login', login(PW));
    const cookie = signed.headers.get('Set-Cookie')!.split(';')[0];
    const { stream, state } = endlessBody('a'.repeat(100_000), 100); // 10 MB offered
    const big = await send('/api/ai/rewrite', stream, {}, cookie);
    assert.equal(big.status, 413);
    assert.match(big.text, /too long/);
    assert.ok(state.pulled < 20, `read ${state.pulled} pieces`);
    const small = await send('/api/ai/rewrite', '{nope', {}, cookie);
    assert.notEqual(small.status, 413);
  });

  console.log(`${passed}/6 request-size tests passed`);
  if (passed !== 6) process.exitCode = 1;
}
main();
