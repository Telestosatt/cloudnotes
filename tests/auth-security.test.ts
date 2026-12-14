/* Sign-in security against the real Worker with in-memory KV: lockout, two-step sign-in (code reuse, recovery codes,
   expired and mismatched sign-in steps), cross-origin blocking and sign-out. */
import assert from 'node:assert/strict';
import { timingSafeEqual } from 'node:crypto';
import worker from '../src/index';
import { saveStore } from '../src/server/webdav';
import { base32Decode, verifyTotp, normalizeRecovery } from '../src/server/totp';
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
const kv = new MemoryKV();
const env = {
  CLOUDNOTES_KV: kv,
  SESSION_SECRET: 'test-secret-test-secret-test-secret',
  MASTER_PASSWORD: PW,
  ASSETS: { fetch: async () => new Response('<!doctype html><html><body><div id="root"></div></body></html>', { headers: { 'Content-Type': 'text/html' } }) },
} as never;
const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined } as never;

let ip = '1.2.3.4';
let cookie = '';
async function raw(method: string, path: string, opts: { body?: unknown; headers?: Record<string, string>; cookie?: string | null } = {}) {
  const c = opts.cookie === undefined ? cookie : opts.cookie;
  const res = await worker.fetch(
    new Request(ORIGIN + path, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN, 'CF-Connecting-IP': ip, ...(c ? { Cookie: c } : {}), ...(opts.headers ?? {}) },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    }),
    env,
    ctx,
  );
  const text = await res.text();
  let json: Record<string, any> = {};
  try {
    json = JSON.parse(text);
  } catch {
    /* not json */
  }
  return { status: res.status, json, text, headers: res.headers };
}
const login = (body: unknown) => raw('POST', '/api/auth/login', { body, cookie: null });
const cookieOf = (r: { headers: Headers }) => r.headers.get('Set-Cookie')!.split(';')[0];

// An authenticator app's code (RFC 6238, SHA-1, 6 digits, 30 s) for a base32 secret.
async function codeFor(secret: string, stepOffset = 0, now = Date.now()) {
  const key = await crypto.subtle.importKey('raw', base32Decode(secret), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const counter = Math.floor(now / 30000) + stepOffset;
  const buf = new ArrayBuffer(8);
  const dv = new DataView(buf);
  dv.setUint32(0, Math.floor(counter / 2 ** 32));
  dv.setUint32(4, counter >>> 0);
  const h = new Uint8Array(await crypto.subtle.sign('HMAC', key, buf));
  const o = h[19] & 15;
  const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1e6).padStart(6, '0');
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

async function main() {
  new MemoryDav(); // replaces global fetch with an in-memory storage server
  await saveStore(env, { activeId: PROFILE.id, profiles: [{ ...PROFILE }] });

  await test('RFC 6238 test vector: the known code is accepted, a wrong or malformed one is not', async () => {
    const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // "12345678901234567890"
    assert.equal(await verifyTotp(secret, '287082', 59_000), 1); // step 1 at t = 59 s
    assert.equal(await verifyTotp(secret, '287083', 59_000), null);
    assert.equal(await verifyTotp(secret, '28708', 59_000), null);
    assert.equal(await verifyTotp(secret, '2870820', 59_000), null);
    assert.equal(await verifyTotp(secret, 'abcdef', 59_000), null);
    assert.equal(await verifyTotp(secret, '287082', 59_000 + 5 * 30_000), null, 'far outside the allowed drift');
  });

  await test('recovery codes ignore spaces, dashes and case', async () => {
    assert.equal(normalizeRecovery('AbCd-12 34'), 'abcd1234');
  });

  await test('wrong password: locked after 5 failures, even the right password is refused, others are unaffected', async () => {
    ip = '6.6.6.6';
    const statuses: number[] = [];
    let last = await login({ password: 'wrong-0' });
    statuses.push(last.status);
    for (let i = 1; i < 7; i++) {
      last = await login({ password: 'wrong-' + i });
      statuses.push(last.status);
    }
    assert.deepEqual(statuses.slice(0, 4), [401, 401, 401, 401]);
    assert.ok(statuses.slice(4).every((s) => s === 429), 'locked from the 5th failure: ' + statuses.join(','));
    assert.ok(last.headers.get('Retry-After'));
    assert.equal((await login({ password: PW })).status, 429, 'right password still refused while locked');
    ip = '1.2.3.4';
    assert.equal((await login({ password: PW })).status, 200, 'a different address can sign in');
  });

  await test('a successful sign-in clears earlier failures', async () => {
    ip = '7.7.7.7';
    for (let i = 0; i < 3; i++) await login({ password: 'nope' });
    assert.equal((await login({ password: PW })).status, 200);
    for (let i = 0; i < 4; i++) assert.equal((await login({ password: 'nope' })).status, 401, 'counter started over');
    ip = '1.2.3.4';
  });

  await test('protected routes refuse missing, garbage and tampered cookies; sign-out kills the old cookie', async () => {
    assert.equal((await raw('GET', '/api/notes?folder=', { cookie: null })).status, 401);
    assert.equal((await raw('GET', '/api/notes?folder=', { cookie: 'cn_session=garbage.value' })).status, 401);
    const ok = await login({ password: PW });
    cookie = cookieOf(ok);
    assert.equal((await raw('GET', '/api/notes?folder=')).status, 200);
    assert.equal((await raw('GET', '/api/notes?folder=', { cookie: cookie.slice(0, -3) + 'AAA' })).status, 401, 'tampered signature');
    assert.equal((await raw('POST', '/api/auth/logout', { body: {} })).status, 200);
    assert.equal((await raw('GET', '/api/notes?folder=')).status, 401, 'old cookie refused after sign-out');
  });

  await test('cross-origin changes are blocked, same-origin ones are not', async () => {
    cookie = cookieOf(await login({ password: PW }));
    const evil = await raw('POST', '/api/notes', { body: { folder: '', title: 'evil' }, headers: { Origin: 'https://evil.test' } });
    assert.equal(evil.status, 403);
    const same = await raw('POST', '/api/notes', { body: { folder: '', title: 'fine', body: 'x' } });
    assert.equal(same.status, 201);
  });

  await test('two-step sign-in: a code is single use, a recovery code works once, a wrong code counts as a failure', async () => {
    cookie = cookieOf(await login({ password: PW }));
    const setup = await raw('POST', '/api/security/totp/setup', { body: {} });
    assert.equal(setup.status, 200);
    const secret = setup.json.secret as string;
    const enable = await raw('POST', '/api/security/totp/enable', { body: { code: await codeFor(secret) } });
    assert.equal(enable.status, 200);
    const recovery: string[] = enable.json.recoveryCodes;
    assert.ok(recovery.length >= 8);

    // password alone no longer signs in: only a challenge comes back, no session cookie
    const step1 = await login({ password: PW });
    assert.ok(step1.json.needsTotp && step1.json.challenge);
    assert.equal(step1.headers.get('Set-Cookie'), null);

    // the code that was used to switch 2FA on cannot be used again
    assert.equal((await login({ challenge: step1.json.challenge, code: await codeFor(secret) })).status, 401);

    // a fresh code (next 30 s step) signs in; the same code twice does not
    const next = await login({ password: PW });
    const good = await login({ challenge: next.json.challenge, code: await codeFor(secret, 1) });
    assert.equal(good.status, 200);
    assert.ok(good.headers.get('Set-Cookie'));
    const again = await login({ password: PW });
    assert.equal((await login({ challenge: again.json.challenge, code: await codeFor(secret, 1) })).status, 401, 'replay refused');

    // recovery code: works once, even typed with different spacing/case
    const rc1 = await login({ password: PW });
    const messy = recovery[0].toUpperCase().replace(/(.{4})/g, '$1 ');
    assert.equal((await login({ challenge: rc1.json.challenge, code: messy })).status, 200);
    const rc2 = await login({ password: PW });
    assert.equal((await login({ challenge: rc2.json.challenge, code: recovery[0] })).status, 401, 'recovery code is single use');
    const rc3 = await login({ password: PW });
    assert.equal((await login({ challenge: rc3.json.challenge, code: recovery[1] })).status, 200, 'the other recovery codes still work');
  });

  await test('sign-in step 2: made-up, expired and other-address challenges are refused; wrong codes lock out', async () => {
    const fake = await login({ challenge: 'x.y.z', code: '123456' });
    assert.equal(fake.status, 401);
    assert.equal(fake.json.restart, true, 'tells the page to start again');

    const c = (await login({ password: PW })).json.challenge as string;
    const realNow = Date.now;
    try {
      Date.now = () => realNow() + 6 * 60 * 1000; // challenges last 5 minutes
      const late = await login({ challenge: c, code: '123456' });
      assert.equal(late.status, 401);
      assert.equal(late.json.restart, true);
    } finally {
      Date.now = realNow;
    }

    const c2 = (await login({ password: PW })).json.challenge as string;
    ip = '9.9.9.9';
    const other = await login({ challenge: c2, code: '123456' });
    assert.equal(other.status, 401);
    assert.equal(other.json.restart, true, 'a challenge is tied to the address it was issued to');
    ip = '1.2.3.4';

    // five wrong codes lock this address out, and then even the right password is refused
    ip = '8.8.8.8';
    const c3 = (await login({ password: PW })).json.challenge as string;
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push((await login({ challenge: c3, code: '000000' })).status);
    assert.ok(codes.includes(429), 'locked: ' + codes.join(','));
    assert.equal((await login({ password: PW })).status, 429);
    ip = '1.2.3.4';
  });

  console.log(`${passed}/8 auth-security tests passed`);
  if (passed !== 8) process.exitCode = 1;
}
main();
