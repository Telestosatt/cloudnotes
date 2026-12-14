/* The Docker stand-in for Cloudflare KV: values, JSON, lifetimes, prefix lists and surviving a restart. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SqliteKV } from '../docker/kv';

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
const make = () => {
  const clock = { t: 1_000_000 };
  const kv = new SqliteKV(':memory:', () => clock.t);
  return { kv, clock };
};

async function main() {
  await test('text and json values; a missing key is null; put replaces', async () => {
    const { kv } = make();
    assert.equal(await kv.get('a'), null);
    await kv.put('a', 'hello');
    assert.equal(await kv.get('a'), 'hello');
    assert.equal(await kv.get('a', 'text'), 'hello');
    await kv.put('j', JSON.stringify({ n: 1, list: ['x'] }));
    assert.deepEqual(await kv.get('j', 'json'), { n: 1, list: ['x'] });
    assert.deepEqual(await kv.get('j', { type: 'json' }), { n: 1, list: ['x'] });
    await kv.put('a', 'again');
    assert.equal(await kv.get('a'), 'again');
    kv.close();
  });

  await test('delete removes a key and a missing key is fine', async () => {
    const { kv } = make();
    await kv.put('a', '1');
    await kv.delete('a');
    await kv.delete('never-there');
    assert.equal(await kv.get('a'), null);
    kv.close();
  });

  await test('a key with a lifetime disappears when it runs out; a new put without one makes it permanent', async () => {
    const { kv, clock } = make();
    await kv.put('s', 'x', { expirationTtl: 60 });
    clock.t += 59_000;
    assert.equal(await kv.get('s'), 'x');
    clock.t += 2_000;
    assert.equal(await kv.get('s'), null, 'expired');
    await kv.put('s', 'y', { expirationTtl: 60 });
    await kv.put('s', 'z'); // no lifetime now
    clock.t += 10 * 24 * 3600 * 1000;
    assert.equal(await kv.get('s'), 'z');
    await kv.put('e', 'v', { expiration: Math.floor(clock.t / 1000) + 30 }); // an absolute time
    clock.t += 31_000;
    assert.equal(await kv.get('e'), null);
    kv.close();
  });

  await test('list: prefix only, alphabetical, expired keys left out', async () => {
    const { kv, clock } = make();
    for (const k of ['session:b', 'session:a', 'sessions-not', 'other', 'session:c']) await kv.put(k, '1');
    await kv.put('session:old', '1', { expirationTtl: 5 });
    clock.t += 6_000;
    const l = await kv.list({ prefix: 'session:' });
    assert.deepEqual(l.keys.map((k) => k.name), ['session:a', 'session:b', 'session:c']);
    assert.equal(l.list_complete, true);
    assert.equal(l.cursor, undefined);
    assert.equal((await kv.list()).keys.length, 5, 'no prefix lists everything that is left');
    kv.close();
  });

  await test('list: prefix characters like % and _ are plain characters', async () => {
    const { kv } = make();
    for (const k of ['a%b:1', 'a_b:1', 'axb:1', 'a%b:2']) await kv.put(k, '1');
    assert.deepEqual((await kv.list({ prefix: 'a%b:' })).keys.map((k) => k.name), ['a%b:1', 'a%b:2']);
    assert.deepEqual((await kv.list({ prefix: 'a_b:' })).keys.map((k) => k.name), ['a_b:1']);
    kv.close();
  });

  await test('list pages with a cursor until complete', async () => {
    const { kv } = make();
    for (let i = 0; i < 7; i++) await kv.put(`k${i}`, '1');
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const l = await kv.list({ prefix: 'k', limit: 3, cursor });
      seen.push(...l.keys.map((k) => k.name));
      cursor = l.list_complete ? undefined : l.cursor;
      pages++;
    } while (cursor);
    assert.deepEqual(seen, ['k0', 'k1', 'k2', 'k3', 'k4', 'k5', 'k6']);
    assert.equal(pages, 3);
    kv.close();
  });

  await test('purge removes expired rows and reports how many', async () => {
    const { kv, clock } = make();
    await kv.put('a', '1', { expirationTtl: 10 });
    await kv.put('b', '1', { expirationTtl: 10 });
    await kv.put('c', '1');
    clock.t += 11_000;
    assert.equal(kv.purge(), 2);
    assert.equal(kv.purge(), 0);
    assert.equal(await kv.get('c'), '1');
    kv.close();
  });

  await test('values survive closing and reopening the file (a container restart)', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cn-kv-'));
    try {
      const file = path.join(dir, 'state.db');
      const a = new SqliteKV(file);
      await a.put('settings', JSON.stringify({ x: 1 }));
      await a.put('session:1', 'x', { expirationTtl: 3600 });
      a.close();
      const b = new SqliteKV(file);
      assert.deepEqual(await b.get('settings', 'json'), { x: 1 });
      assert.equal(await b.get('session:1'), 'x');
      b.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  await test('unicode and large values are kept exactly', async () => {
    const { kv } = make();
    const big = 'é日本語🙂'.repeat(100_000);
    await kv.put('big', big);
    assert.equal(await kv.get('big'), big);
    kv.close();
  });

  console.log(`${passed}/9 docker-kv tests passed`);
  if (passed !== 9) process.exitCode = 1;
}
main();
