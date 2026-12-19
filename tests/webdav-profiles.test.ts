/* Cloud Storage profiles: there is no fixed number of profiles you can keep. */
import assert from 'node:assert/strict';
import { timingSafeEqual } from 'node:crypto';
import worker from '../src/index';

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
  async list(o?: { prefix?: string }) {
    return { keys: [...this.data.keys()].filter((k) => k.startsWith(o?.prefix ?? '')).map((name) => ({ name })), list_complete: true, cursor: undefined };
  }
}
const kv = new MemoryKV();
const PW = 'correct horse battery';
const env = { CLOUDNOTES_KV: kv, SESSION_SECRET: 'test-secret-test-secret-test-secret', MASTER_PASSWORD: PW } as never;
const ORIGIN = 'https://x.test';

async function call(method: string, path: string, body?: unknown, cookie?: string) {
  const res = await worker.fetch(
    new Request(ORIGIN + path, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN, 'CF-Connecting-IP': '1.2.3.4', ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env,
    {} as never,
  );
  return { status: res.status, body: (await res.json()) as Record<string, any>, setCookie: res.headers.get('Set-Cookie') };
}

async function main() {
  const login = await call('POST', '/api/auth/login', { password: PW });
  const cookie = login.setCookie!.split(';')[0];
  for (let i = 1; i <= 25; i++) {
    const r = await call('POST', '/api/webdav/profiles', { name: `Cloud ${i}`, url: `https://dav${i}.example.test/remote.php/webdav`, username: 'u', password: 'p', baseFolder: '/CloudNotes' }, cookie);
    assert.equal(r.status, 201, `profile ${i} is accepted: ${JSON.stringify(r.body)}`);
  }
  const list = await call('GET', '/api/webdav/profiles', undefined, cookie);
  assert.equal(list.body.profiles.length, 25, 'all 25 are kept');
  console.log('webdav profiles: 25 profiles kept');
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
