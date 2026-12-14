/* The two Node stand-ins for Cloudflare-only features. The comparison guards sign-in, so it is tested hard. */
import assert from 'node:assert/strict';
import { installShims } from '../docker/shims';
import { safeEqual, hashPassword, verifyPassword } from '../src/server/crypto';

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
  const original = globalThis.fetch;
  installShims();
  const cmp = (crypto.subtle as unknown as { timingSafeEqual(a: unknown, b: unknown): boolean }).timingSafeEqual;

  await test('timingSafeEqual: ArrayBuffers and typed arrays, equal, different, different size', async () => {
    const a = new Uint8Array([1, 2, 3]);
    assert.equal(cmp(a, new Uint8Array([1, 2, 3])), true);
    assert.equal(cmp(a, new Uint8Array([1, 2, 4])), false);
    assert.equal(cmp(a, new Uint8Array([1, 2])), false);
    assert.equal(cmp(a.buffer, new Uint8Array([1, 2, 3]).buffer), true);
    assert.equal(cmp(a.buffer, new Uint8Array([9, 9, 9]).buffer), false, 'ArrayBuffers must really be compared');
    assert.equal(cmp(new Uint8Array([0, 1, 2, 3]).subarray(1), a), true, 'a view into a bigger buffer');
    assert.equal(cmp(new Uint8Array(0), new Uint8Array(0)), true);
  });

  await test('the app\'s own comparisons accept the right secret and refuse every wrong one', async () => {
    assert.equal(await safeEqual('abc', 'abc'), true);
    assert.equal(await safeEqual('abc', 'abd'), false);
    assert.equal(await safeEqual('abc', ''), false);
    const rec = await hashPassword('hunter2 hunter2');
    assert.equal(await verifyPassword('hunter2 hunter2', rec), true);
    assert.equal(await verifyPassword('hunter3 hunter3', rec), false);
    assert.equal(await verifyPassword('', rec), false);
  });

  await test('fetch: a streamed request body gets duplex half; plain bodies are left alone; installing twice wraps once', async () => {
    let seen: RequestInit | undefined;
    (globalThis as { fetch: unknown }).fetch = async (_u: unknown, init?: RequestInit) => {
      seen = init;
      return new Response('ok');
    };
    // a fresh install on top of a fake fetch
    installShims();
    const stream = new ReadableStream({ start: (c) => (c.enqueue(new Uint8Array([1])), c.close()) });
    await fetch('https://x.test', { method: 'PUT', body: stream });
    assert.equal((seen as { duplex?: string }).duplex, 'half');
    await fetch('https://x.test', { method: 'PUT', body: 'text' });
    assert.equal((seen as { duplex?: string }).duplex, undefined);
    const wrapped = globalThis.fetch;
    installShims();
    assert.equal(globalThis.fetch, wrapped);
    globalThis.fetch = original;
  });

  console.log(`${passed}/3 docker-shims tests passed`);
  if (passed !== 3) process.exitCode = 1;
}
main();
