/* The Server-Timing header: what it says, how KV calls are counted, and that a response with fixed headers still gets it. */
import assert from 'node:assert/strict';
import { Timing, timedKv, withTiming } from '../src/server/timing';

let passed = 0;
const test = async (name: string, fn: () => void | Promise<void>) => {
  try {
    await fn();
    passed++;
  } catch (e) {
    console.error('FAIL', name);
    throw e;
  }
};

async function main() {
  await test('the header lists kv and storage only when they were used, and always the total', () => {
    const t = new Timing();
    assert.match(t.header(Date.now() + 25), /^total;dur=(2[0-9]|3[0-9])$/);
    t.addKv(10.4);
    t.addKv(2);
    t.addStorage(840);
    assert.match(t.header(Date.now()), /^kv;dur=12;desc="2 calls", storage;dur=840;desc="1 call", total;dur=\d+$/);
    const only = new Timing();
    only.addKv(5);
    assert.match(only.header(), /^kv;dur=5;desc="1 call", total;dur=\d+$/);
  });

  await test('timedKv times every call and passes the answers straight through', async () => {
    const data = new Map<string, string>();
    const kv = {
      marker: 'plain value',
      async get(k: string) {
        await new Promise((r) => setTimeout(r, 12));
        return data.get(k) ?? null;
      },
      async put(k: string, v: string) {
        data.set(k, v);
      },
    } as unknown as KVNamespace;
    const t = new Timing();
    const w = timedKv(kv, t);
    await w.put('a', '1');
    assert.equal(await w.get('a'), '1');
    assert.equal(await w.get('missing'), null);
    assert.equal((w as unknown as { marker: string }).marker, 'plain value');
    assert.match(t.header(), /kv;dur=(2[0-9]|3[0-9]|4[0-9]);desc="3 calls"/);
  });

  await test('a failing KV call is still counted and still fails', async () => {
    const kv = { async get() { throw new Error('kv down'); } } as unknown as KVNamespace;
    const t = new Timing();
    await assert.rejects(() => timedKv(kv, t).get('x'), /kv down/);
    assert.match(t.header(), /kv;dur=\d+;desc="1 call"/);
  });

  await test('withTiming adds the header, also to a response whose headers cannot be changed', async () => {
    const t = new Timing();
    const normal = withTiming(new Response('x'), t);
    assert.match(normal.headers.get('Server-Timing') ?? '', /total;dur=\d+/);
    const fixed = Response.redirect('https://x.test/', 302);
    assert.throws(() => fixed.headers.set('a', 'b'));
    const copy = withTiming(fixed, t);
    assert.match(copy.headers.get('Server-Timing') ?? '', /total;dur=\d+/);
    assert.equal(copy.status, 302);
    assert.equal(copy.headers.get('Location'), 'https://x.test/');
    const body = withTiming(new Response('streamed body'), t);
    assert.equal(await body.text(), 'streamed body');
  });

  console.log(`${passed} timing tests passed`);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
