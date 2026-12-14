/* Session length: default 7 days, configurable 1..90, sliding window, hard 90-day cap from sign-in. */
import assert from 'node:assert/strict';
import { createSession, getSession, getSessionDays, setSessionDays, MAX_SESSION_DAYS } from '../src/server/auth';

const DAY = 24 * 3600 * 1000;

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
  async list() {
    return { keys: [...this.data.keys()].map((name) => ({ name })), list_complete: true, cursor: undefined };
  }
}

const kv = new MemoryKV();
const env = { CLOUDNOTES_KV: kv, SESSION_SECRET: 'test-secret-test-secret-test-secret' } as never;

const cookieOf = (setCookie: string) => setCookie.split(';')[0];
const reqWith = (setCookie: string) => new Request('https://x.test/api', { headers: { Cookie: cookieOf(setCookie) } });
const sidOf = (setCookie: string) => cookieOf(setCookie).split('=')[1].split('.')[0];
const rec = async (setCookie: string) => JSON.parse(kv.data.get(`session:${sidOf(setCookie)}`)!.value) as { created: number; exp: number; slide?: number };
const ttl = (setCookie: string) => kv.data.get(`session:${sidOf(setCookie)}`)!.ttl!;
const near = (a: number, b: number, tol = 5000) => assert.ok(Math.abs(a - b) <= tol, `${a} is not within ${tol} of ${b}`);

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
await test('default session length is 7 days', async () => {
  assert.equal(await getSessionDays(env), 7);
  const c = await createSession(env);
  const r = await rec(c);
  assert.equal(r.slide, 7 * DAY);
  near(r.exp, Date.now() + 7 * DAY);
  assert.equal(ttl(c), 7 * 24 * 3600);
});

await test('a changed length applies to the current session at once and to new sign-ins', async () => {
  const c = await createSession(env);
  const out = await setSessionDays(reqWith(c), env, 30);
  assert.equal(out.days, 30);
  assert.ok(out.setCookie?.includes(`Max-Age=${30 * 24 * 3600}`) || out.setCookie?.includes('Max-Age=2592'));
  const r = await rec(c);
  assert.equal(r.slide, 30 * DAY);
  near(r.exp, Date.now() + 30 * DAY);
  assert.equal(await getSessionDays(env), 30);
  const next = await createSession(env);
  assert.equal((await rec(next)).slide, 30 * DAY);
});

await test('a shorter length shortens the current session', async () => {
  const c = await createSession(env);
  await setSessionDays(reqWith(c), env, 1);
  near((await rec(c)).exp, Date.now() + DAY);
  assert.ok(await getSession(reqWith(c), env), 'still signed in');
});

await test('the 90-day cap counted from sign-in always wins', async () => {
  const c = await createSession(env);
  const key = `session:${sidOf(c)}`;
  const created = Date.now() - 80 * DAY;
  kv.data.set(key, { value: JSON.stringify({ created, exp: Date.now() + DAY, slide: 7 * DAY }) });
  await setSessionDays(reqWith(c), env, 90);
  const r = await rec(c);
  assert.ok(r.exp <= created + MAX_SESSION_DAYS * DAY + 1000, 'not past the cap');
  near(r.exp, created + 90 * DAY);
  // and a session older than the cap is refused
  kv.data.set(key, { value: JSON.stringify({ created: Date.now() - 91 * DAY, exp: Date.now() + DAY, slide: 90 * DAY }) });
  assert.equal(await getSession(reqWith(c), env), null);
});

await test('values outside 1..90 are clamped', async () => {
  const c = await createSession(env);
  assert.equal((await setSessionDays(reqWith(c), env, 500)).days, 90);
  assert.equal((await setSessionDays(reqWith(c), env, 0)).days, 1);
  assert.equal((await setSessionDays(reqWith(c), env, Number.NaN)).days, 7);
});

await test('a session made before the setting existed keeps the 7-day window and slides', async () => {
  const c = await createSession(env);
  const key = `session:${sidOf(c)}`;
  const created = Date.now() - 2 * DAY;
  kv.data.set(key, { value: JSON.stringify({ created, exp: Date.now() + 2 * DAY }) }); // no "slide"
  const s = await getSession(reqWith(c), env);
  assert.ok(s?.setCookie, 'refreshed');
  near((await rec(c)).exp, Date.now() + 7 * DAY);
});

console.log(`${passed}/6 session tests passed`);
}
void main();
