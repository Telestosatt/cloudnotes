/* App Lock: PIN stored hashed in KV, attempts/cooldown enforced on the server, lock flag survives on the session. */
import assert from 'node:assert/strict';
import { timingSafeEqual } from 'node:crypto';
import worker from '../src/index';

// Workers have crypto.subtle.timingSafeEqual; Node does not.
(crypto.subtle as unknown as { timingSafeEqual: (a: Uint8Array, b: Uint8Array) => boolean }).timingSafeEqual ??= (a, b) =>
  a.length === b.length && timingSafeEqual(a, b);

class MemoryKV {
  data = new Map<string, { value: string; ttl?: number }>();
  async get(key: string, type?: 'json') {
    const v = this.data.get(key)?.value;
    if (v === undefined) return null;
    return type === 'json' ? JSON.parse(v) : v;
  }
  async put(key: string, value: string, opts?: { expirationTtl?: number }) {
    this.data.set(key, { value, ttl: opts?.expirationTtl });
  }
  async delete(key: string) {
    this.data.delete(key);
  }
  async list(o?: { prefix?: string }) {
    return { keys: [...this.data.keys()].filter((k) => k.startsWith(o?.prefix ?? '')).map((name) => ({ name })), list_complete: true, cursor: undefined };
  }
}
const kv = new MemoryKV();
const env = { CLOUDNOTES_KV: kv, SESSION_SECRET: 'test-secret-test-secret-test-secret', MASTER_PASSWORD: 'correct horse battery' } as never;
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
  const login = await call('POST', '/api/auth/login', { password: 'correct horse battery' });
  const cookie = login.setCookie!.split(';')[0];
  const PW = 'correct horse battery';

  await test('off by default; a fresh session is not locked', async () => {
    const s = await call('GET', '/api/applock/status', undefined, cookie);
    assert.equal(s.body.enabled, false);
    assert.equal(s.body.locked, false);
    assert.equal(s.body.config.maxAttempts, 5);
    assert.equal(s.body.config.cooldownSec, 60);
    assert.equal((await call('POST', '/api/applock/lock', {}, cookie)).status, 409);
  });

  await test('turning it on needs the app password and a 4–8 digit PIN', async () => {
    assert.equal((await call('POST', '/api/applock/enable', { currentPassword: PW, pin: '12ab' }, cookie)).status, 400);
    assert.equal((await call('POST', '/api/applock/enable', { currentPassword: PW, pin: '123' }, cookie)).status, 400);
    assert.equal((await call('POST', '/api/applock/enable', { currentPassword: PW, pin: '123456789' }, cookie)).status, 400);
    assert.equal((await call('POST', '/api/applock/enable', { currentPassword: 'nope nope nope', pin: '4821' }, cookie)).status, 403);
    assert.equal((await call('POST', '/api/applock/enable', { currentPassword: PW, pin: '4821' }, cookie)).status, 200);
    assert.equal((await call('GET', '/api/applock/status', undefined, cookie)).body.enabled, true);
  });

  await test('the PIN is stored encrypted + salted + hashed, never as digits, never in settings', async () => {
    const raw = kv.data.get('applock_pin')!.value;
    assert.ok(!raw.includes('4821'));
    assert.ok(!raw.includes('"hash"'), 'record is encrypted');
    assert.equal(kv.data.get('settings'), undefined);
  });

  await test('locking sets a flag on the session that survives reloads and refreshes', async () => {
    assert.equal((await call('POST', '/api/applock/lock', {}, cookie)).status, 200);
    const s = await call('GET', '/api/auth/session', undefined, cookie);
    assert.deepEqual([s.body.authenticated, s.body.locked], [true, true]);
    // the hourly session refresh rewrites the record: the flag must stay
    const key = [...kv.data.keys()].find((k) => k.startsWith('session:'))!;
    const rec = JSON.parse(kv.data.get(key)!.value);
    rec.exp -= 2 * 3600 * 1000;
    kv.data.set(key, { value: JSON.stringify(rec), ttl: 1000 });
    assert.equal((await call('GET', '/api/auth/session', undefined, cookie)).body.locked, true);
    assert.equal(JSON.parse(kv.data.get(key)!.value).locked, true);
  });

  await test('a wrong PIN reports attempts left; the right PIN unlocks', async () => {
    const w = await call('POST', '/api/applock/unlock', { pin: '0000' }, cookie);
    assert.equal(w.status, 403);
    assert.equal(w.body.attemptsLeft, 4);
    assert.equal((await call('GET', '/api/applock/status', undefined, cookie)).body.attemptsLeft, 4);
    assert.equal((await call('POST', '/api/applock/unlock', { pin: '4821' }, cookie)).status, 200);
    const s = await call('GET', '/api/auth/session', undefined, cookie);
    assert.equal(s.body.locked, false);
    assert.equal((await call('GET', '/api/applock/status', undefined, cookie)).body.attemptsLeft, 5);
  });

  await test('after the limit a cooldown starts, even the right PIN is refused during it', async () => {
    await call('POST', '/api/applock/lock', {}, cookie);
    let last: Awaited<ReturnType<typeof call>> | undefined;
    for (let i = 0; i < 5; i++) last = await call('POST', '/api/applock/unlock', { pin: '1111' }, cookie);
    assert.equal(last!.status, 429);
    assert.ok(last!.body.retryAfter > 55 && last!.body.retryAfter <= 60);
    const right = await call('POST', '/api/applock/unlock', { pin: '4821' }, cookie);
    assert.equal(right.status, 429);
    const st = await call('GET', '/api/applock/status', undefined, cookie);
    assert.ok(st.body.retryAfter > 0);
    // cooldown over → counter starts again
    const s = JSON.parse(kv.data.get('applock_state')!.value);
    s.lockedUntil = Date.now() - 1;
    kv.data.set('applock_state', { value: JSON.stringify(s) });
    assert.equal((await call('POST', '/api/applock/unlock', { pin: '1111' }, cookie)).body.attemptsLeft, 4);
    assert.equal((await call('POST', '/api/applock/unlock', { pin: '4821' }, cookie)).status, 200);
    assert.equal(kv.data.get('applock_state'), undefined, 'a correct PIN clears the counters');
  });

  await test('changing limits needs the current PIN; values are clamped to the allowed choices', async () => {
    assert.equal((await call('POST', '/api/applock/config', { currentPin: '9999', maxAttempts: 3 }, cookie)).status, 403);
    const ok = await call('POST', '/api/applock/config', { currentPin: '4821', maxAttempts: 99, cooldownSec: 77, growing: true, idleMin: 5, hiddenMin: 10 }, cookie);
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body.config, { maxAttempts: 10, cooldownSec: 60, growing: true, idleMin: 5, hiddenMin: 10 });
    const low = await call('POST', '/api/applock/config', { currentPin: '4821', maxAttempts: 1, cooldownSec: 30, growing: true, idleMin: 5, hiddenMin: 10 }, cookie);
    assert.equal(low.body.config.maxAttempts, 3);
    assert.equal(low.body.config.cooldownSec, 30);
  });

  await test('growing cooldown doubles each lock-out', async () => {
    // limits: 3 attempts, 30 s, growing
    const burst = async () => {
      let r: Awaited<ReturnType<typeof call>> | undefined;
      for (let i = 0; i < 3; i++) r = await call('POST', '/api/applock/unlock', { pin: '0001' }, cookie);
      return r!;
    };
    const first = await burst();
    assert.equal(first.status, 429);
    assert.ok(first.body.retryAfter <= 30);
    const s = JSON.parse(kv.data.get('applock_state')!.value);
    s.lockedUntil = Date.now() - 1;
    kv.data.set('applock_state', { value: JSON.stringify(s) });
    const second = await burst();
    assert.ok(second.body.retryAfter > 30 && second.body.retryAfter <= 60, `got ${second.body.retryAfter}`);
    kv.data.delete('applock_state');
  });

  await test('change PIN needs the current PIN; the old one stops working', async () => {
    assert.equal((await call('POST', '/api/applock/pin', { currentPin: '0000', newPin: '556677' }, cookie)).status, 403);
    assert.equal((await call('POST', '/api/applock/pin', { currentPin: '4821', newPin: 'abcd' }, cookie)).status, 400);
    assert.equal((await call('POST', '/api/applock/pin', { currentPin: '4821', newPin: '556677' }, cookie)).status, 200);
    await call('POST', '/api/applock/lock', {}, cookie);
    assert.equal((await call('POST', '/api/applock/unlock', { pin: '4821' }, cookie)).status, 403);
    assert.equal((await call('POST', '/api/applock/unlock', { pin: '556677' }, cookie)).status, 200);
  });

  await test('Forgot PIN: the app password unlocks in place (still signed in) and sets a new PIN', async () => {
    await call('POST', '/api/applock/lock', {}, cookie);
    assert.equal((await call('POST', '/api/applock/reset', { password: 'wrong wrong wrong', newPin: '2468' }, cookie)).status, 403);
    assert.equal((await call('POST', '/api/applock/reset', { password: PW, newPin: '12' }, cookie)).status, 400);
    assert.equal((await call('POST', '/api/applock/reset', { password: PW, newPin: '2468' }, cookie)).status, 200);
    const s = await call('GET', '/api/auth/session', undefined, cookie);
    assert.deepEqual([s.body.authenticated, s.body.locked], [true, false]);
    await call('POST', '/api/applock/lock', {}, cookie);
    assert.equal((await call('POST', '/api/applock/unlock', { pin: '2468' }, cookie)).status, 200);
  });

  await test('a fresh sign-in is not locked and does not ask for the PIN', async () => {
    const l2 = await call('POST', '/api/auth/login', { password: PW });
    assert.equal(l2.status, 200);
    const c2 = l2.setCookie!.split(';')[0];
    assert.equal((await call('GET', '/api/auth/session', undefined, c2)).body.locked, false);
  });

  await test('turning it off needs the PIN, clears everything and unlocks all sessions', async () => {
    await call('POST', '/api/applock/lock', {}, cookie);
    assert.equal((await call('POST', '/api/applock/disable', { currentPin: '1111' }, cookie)).status, 403);
    assert.equal((await call('POST', '/api/applock/disable', { currentPin: '2468' }, cookie)).status, 200);
    assert.equal(kv.data.get('applock_pin'), undefined);
    const s = await call('GET', '/api/auth/session', undefined, cookie);
    assert.equal(s.body.locked, false);
    assert.equal((await call('GET', '/api/applock/status', undefined, cookie)).body.enabled, false);
  });

  await test('App Lock routes need a signed-in session', async () => {
    assert.equal((await call('GET', '/api/applock/status')).status, 401);
  });

  console.log(`applock: ${passed} passed`);
}
main();
