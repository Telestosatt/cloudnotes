/* The note routes of the Worker itself (src/index.ts): create, open and save a note with the folder-name hint the
   browser sends, against an in-memory WebDAV stand-in. (A save once failed only at this level: a route used a
   value it did not have.) */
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
const env = { CLOUDNOTES_KV: new MemoryKV(), SESSION_SECRET: 'test-secret-test-secret-test-secret', MASTER_PASSWORD: PW } as never;
const pending: Promise<unknown>[] = [];
const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p), passThroughOnException: () => undefined } as never;
let cookie = '';

async function call(method: string, path: string, body?: unknown, withCtx = true) {
  const res = await worker.fetch(
    new Request(ORIGIN + path, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN, 'CF-Connecting-IP': '1.2.3.4', ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env,
    withCtx ? ctx : (undefined as never),
  );
  return { status: res.status, body: (await res.json()) as Record<string, any>, setCookie: res.headers.get('Set-Cookie'), timing: res.headers.get('Server-Timing') };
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
  const dav = new MemoryDav();
  await saveStore(env, { activeId: PROFILE.id, profiles: [PROFILE] });
  cookie = (await call('POST', '/api/auth/login', { password: PW })).setCookie!.split(';')[0];

  await test('create, open with the folder-name hint, save with the hint: every route answers and the saved text is there', async () => {
    const made = await call('POST', '/api/notes', { folder: '', title: 'Route note', body: 'first' });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const n = made.body.note;
    const opened = await call('GET', `/api/notes/${n.id}?folder=&bundle=${encodeURIComponent(n.bundle)}`);
    assert.equal(opened.status, 200, JSON.stringify(opened.body));
    assert.equal(opened.body.note.body, 'first');
    await new Promise((r) => setTimeout(r, 5));
    const saved = await call('PUT', `/api/notes/${n.id}`, { folder: '', title: 'Route note', body: `see [x](note:${n.id}) and >>>NT-1`, starred: false, baseUpdated: n.updated, bundle: n.bundle });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.note.bundle, n.bundle);
    assert.deepEqual(saved.body.note.body.includes('see [x]'), true);
    const links = JSON.parse(dav.read('/dav/Notes/.cloudnotes-links.json') ?? '{}').links ?? {};
    assert.deepEqual(links[n.id], ['NT-1'], 'the link index is updated before the save answers');
    assert.ok(dav.read(`/dav/Notes/${n.bundle}/${n.id}.md`)!.includes('see [x]'));
  });

  await test('a save without a folder-name hint (an older page) still works', async () => {
    const made = await call('POST', '/api/notes', { folder: '', title: 'No ctx', body: 'a' });
    const n = made.body.note;
    await new Promise((r) => setTimeout(r, 5));
    const saved = await call('PUT', `/api/notes/${n.id}`, { folder: '', title: 'No ctx', body: 'b', starred: false, baseUpdated: n.updated }, false);
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.note.body, 'b');
  });

  await test('signed-in API answers say where the time went (Server-Timing: durations and call counts only), the login does not', async () => {
    const opened = await call('GET', '/api/notes?folder=&light=1');
    assert.match(opened.timing ?? '', /^kv;dur=\d+;desc="\d+ calls?", storage;dur=\d+;desc="\d+ calls?", total;dur=\d+$/);
    const session = await call('GET', '/api/auth/session');
    assert.match(session.timing ?? '', /kv;dur=\d+.*total;dur=\d+/);
    const bad = await call('POST', '/api/auth/login', { password: 'wrong wrong wrong' });
    assert.equal(bad.timing, null, 'nothing is added to a failed sign-in');
    const out = await (async () => {
      const saved = cookie;
      cookie = '';
      const r = await call('GET', '/api/auth/session');
      cookie = saved;
      return r;
    })();
    assert.equal(out.timing, null, 'nor when not signed in');
    assert.ok(!(opened.timing ?? '').includes(PW) && !(opened.timing ?? '').includes('Route'), 'no names or secrets in it');
  });

  await test('a note over the 10 MB limit gets the clear "too large" answer (413), whatever its size past the limit; a small bad body is still "Invalid JSON"', async () => {
    const made = await call('POST', '/api/notes', { folder: '', title: 'Big', body: 'a' });
    const n = made.body.note;
    for (const size of [10_000_001, 10_200_000, 12_000_000]) {
      const put = await call('PUT', `/api/notes/${n.id}`, { folder: '', title: 'Big', body: 'x'.repeat(size), baseUpdated: n.updated });
      assert.equal(put.status, 413, `save of ${size} characters`);
      assert.match(put.body.error ?? put.body.message ?? JSON.stringify(put.body), /too large to save \(limit 10 MB of text\)/);
      const post = await call('POST', '/api/notes', { folder: '', title: 'Big2', body: 'x'.repeat(size) });
      assert.equal(post.status, 413, `create with ${size} characters`);
    }
    const res = await worker.fetch(
      new Request(ORIGIN + '/api/notes', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN, Cookie: cookie }, body: '{not json' }),
      env,
      ctx,
    );
    assert.equal(res.status, 400);
    assert.match(JSON.stringify(await res.json()), /Invalid JSON body/);
  });

  await test('the note limit follows Settings (Media → Note): a bigger number lets a bigger note save, a smaller one refuses sooner; bad values fall back to 10', async () => {
    const made = await call('POST', '/api/notes', { folder: '', title: 'Limit', body: 'a' });
    const n = made.body.note;
    let base = n.updated;
    const putBody = async (len: number) => {
      await new Promise((r) => setTimeout(r, 5));
      const r = await call('PUT', `/api/notes/${n.id}`, { folder: '', title: 'Limit', body: 'x'.repeat(len), baseUpdated: base });
      if (r.status === 200) base = r.body.note.updated;
      return r;
    };
    const setMb = (v: unknown) => call('PUT', '/api/settings', { settings: { noteMaxMb: v } });
    assert.equal((await setMb(15)).body.settings.noteMaxMb, 15);
    assert.equal((await putBody(10_500_000)).status, 200, 'over 10 MB but within the chosen 15 MB');
    const over = await putBody(15_000_001);
    assert.equal(over.status, 413);
    assert.match(over.body.error, /limit 15 MB of text/);
    const top = await putBody(26_000_000);
    assert.equal(top.status, 413, 'past the highest allowed limit');
    assert.match(top.body.error, /limit 25 MB of text/);
    assert.equal((await setMb(2)).body.settings.noteMaxMb, 2);
    const small = await putBody(2_000_001);
    assert.equal(small.status, 413);
    assert.match(small.body.error, /limit 2 MB of text/);
    assert.equal((await putBody(900_000)).status, 200, 'a normal note is never affected');
    for (const bad of [0, 26, 1.5, '12', null]) assert.equal((await setMb(bad)).body.settings.noteMaxMb, 10, `bad value ${JSON.stringify(bad)} falls back to 10`);
  });

  console.log(`${passed}/5 save-route tests passed`);
  process.exit(process.exitCode ?? 0);
}
void main();
