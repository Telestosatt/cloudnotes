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

  await test('the cloud request list is kept only when asked for, keeps the latest 60, and fits in a header', () => {
    const off = new Timing();
    off.addStorage(5, { m: 'GET', p: 'a', s: 200 });
    assert.deepEqual(off.traceCalls(), [], 'not asked: nothing is kept');
    const t = new Timing(true);
    t.addStorage(12.4, { m: 'PUT', p: 'Notes/.cloudnotes.json', s: 201 });
    t.addStorage(20000, { m: 'GET', p: 'Notes/x', s: 0, e: 'timeout' });
    assert.deepEqual(
      t.traceCalls().map(({ t: _t, ...c }) => c),
      [
        { m: 'PUT', p: 'Notes/.cloudnotes.json', s: 201, ms: 12 },
        { m: 'GET', p: 'Notes/x', s: 0, e: 'timeout', ms: 20000 },
      ],
    );
    assert.ok(t.traceCalls().every((c) => Number.isInteger(c.t) && c.t >= 0), 'each has its start, never before the call began');
    assert.deepEqual(JSON.parse(decodeURIComponent(t.traceHeader())), t.traceCalls());
    const many = new Timing(true);
    for (let i = 0; i < 100; i++) many.addStorage(1, { m: 'GET', p: `n${i}`, s: 200 });
    assert.equal(many.traceCalls().length, 60);
    assert.equal(many.traceCalls()[59].p, 'n99', 'the latest are kept');
    const long = new Timing(true);
    for (let i = 0; i < 60; i++) long.addStorage(1, { m: 'PROPFIND', p: 'ä'.repeat(150) + i, s: 207 });
    assert.ok(long.traceHeader().length <= 6000, 'cut from the front until it fits');
    assert.ok(JSON.parse(decodeURIComponent(long.traceHeader())).length >= 1);
  });

  await test('each cloud request carries when it began, counted from the start of the call', async () => {
    const t = new Timing(true);
    await new Promise((r) => setTimeout(r, 60));
    t.addStorage(10, { m: 'GET', p: 'a', s: 200 }); // it ended now, so it began about 10 ms ago
    const [c] = t.traceCalls();
    assert.ok(c.t >= 35 && c.t <= 80, `began about 50 ms into the call, not at ${c.t}`);
    assert.ok(t.elapsed() >= 55);
  });

  await test('withTiming adds X-Cn-Trace only when there is a list', () => {
    const t = new Timing(true);
    assert.equal(withTiming(new Response('x'), t).headers.get('X-Cn-Trace'), null);
    t.addStorage(3, { m: 'GET', p: 'a', s: 200 });
    const res = withTiming(new Response('x'), t);
    assert.deepEqual(JSON.parse(decodeURIComponent(res.headers.get('X-Cn-Trace')!)), t.traceCalls());
    assert.equal(t.traceCalls()[0].p, 'a');
    const fixed = withTiming(Response.redirect('https://x.test/', 302), t);
    assert.ok(fixed.headers.get('X-Cn-Trace'), 'a response with fixed headers is copied');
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
