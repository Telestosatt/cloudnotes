/* A cloud storage connection can be renamed, get a new password and a new top-folder label; its address, user name and folder never change. */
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
  async list() {
    return { keys: [...this.data.keys()].map((name) => ({ name })), list_complete: true, cursor: undefined };
  }
}
const kv = new MemoryKV();
const PW = 'correct horse battery';
const env = { CLOUDNOTES_KV: kv, SESSION_SECRET: 'test-secret-test-secret-test-secret', MASTER_PASSWORD: PW } as never;
const ORIGIN = 'https://x.test';
let cookie = '';
async function call(method: string, path: string, body?: unknown) {
  const res = await worker.fetch(
    new Request(ORIGIN + path, { method, headers: { 'Content-Type': 'application/json', Origin: ORIGIN, 'CF-Connecting-IP': '1.2.3.4', ...(cookie ? { Cookie: cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) }),
    env,
    {} as never,
  );
  return { status: res.status, body: (await res.json()) as Record<string, any>, setCookie: res.headers.get('Set-Cookie') };
}

async function main() {
  cookie = (await call('POST', '/api/auth/login', { password: PW })).setCookie!.split(';')[0];
  const made = await call('POST', '/api/webdav/profiles', { name: 'One', url: 'https://one.example.test/dav', username: 'u', password: 'p', baseFolder: '/Notes' });
  assert.equal(made.status, 201);
  const second = await call('POST', '/api/webdav/profiles', { name: 'Two', url: 'https://two.example.test/dav', username: 'u2', password: 'p2', baseFolder: '/More' });
  const id = second.body.profile.id as string;
  const active = (await call('GET', '/api/webdav/profiles')).body.activeId;
  assert.equal(active, made.body.profile.id, 'the first one is the active one');

  // allowed: name, password, display name of the top folder; the active one does not change
  const ok = await call('PUT', `/api/webdav/profiles/${id}`, { name: 'Renamed', password: 'new-app-password', rootLabel: 'My Vault' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.profile.name, 'Renamed');
  assert.equal(ok.body.profile.rootLabel, 'My Vault');
  assert.equal((await call('GET', '/api/webdav/profiles')).body.activeId, active, 'editing never changes the active one');
  // the same address, user and folder sent again is fine (a form may do that)
  assert.equal((await call('PUT', `/api/webdav/profiles/${id}`, { name: 'Renamed', url: 'https://two.example.test/dav/', username: 'u2', baseFolder: '/More' })).status, 200);
  // refused: a different address, user or folder
  for (const change of [{ url: 'https://three.example.test/dav' }, { username: 'someone-else' }, { baseFolder: '/Other' }, { baseFolder: '/More/Sub' }]) {
    const r = await call('PUT', `/api/webdav/profiles/${id}`, { name: 'Renamed', ...change });
    assert.equal(r.status, 400, JSON.stringify(change));
    assert.match(r.body.error, /cannot be changed/);
  }
  const listed = (await call('GET', '/api/webdav/profiles')).body.profiles.find((p: { id: string }) => p.id === id);
  assert.equal(listed.url, 'https://two.example.test/dav');
  assert.equal(listed.username, 'u2');
  assert.equal(listed.baseFolder, '/More');
  assert.ok(!JSON.stringify(listed).includes('new-app-password'), 'the password is never sent back');
  console.log('profile edit limits: ok');
}
main().catch((e) => {
  console.log('FAIL: profile edit limits\n', e.stack);
  process.exit(1);
});
