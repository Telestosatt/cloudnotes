/* The storage connection check: one request when the base folder exists; the step-by-step check (with its exact messages
   and folder creation) when it does not. */
import assert from 'node:assert/strict';
import { testConnection, type DavProfile } from '../src/server/webdav';
import { MemoryDav, PROFILE } from './dav-fake';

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
const deep = (baseFolder: string): DavProfile => ({ ...PROFILE, baseFolder });

async function main() {
  await test('an existing nested base folder is confirmed with a single request', async () => {
    const dav = new MemoryDav();
    for (const d of ['/dav/a', '/dav/a/b', '/dav/a/b/c']) dav.entries.set(d, { dir: true, text: '', modified: 0 });
    dav.calls = 0;
    const r = await testConnection(deep('a/b/c'));
    assert.deepEqual([r.ok, r.created, r.message], [true, false, 'Connected. a/b/c is ready.']);
    assert.equal(dav.calls, 1);
  });

  await test('a missing nested folder is created step by step, and the next check is one request', async () => {
    const dav = new MemoryDav();
    const r = await testConnection(deep('x/y/z'));
    assert.deepEqual([r.ok, r.created, r.message], [true, true, 'Connected. Created x/y/z.']);
    assert.ok(dav.exists('/dav/x') && dav.exists('/dav/x/y') && dav.exists('/dav/x/y/z'));
    dav.calls = 0;
    assert.equal((await testConnection(deep('x/y/z'))).created, false);
    assert.equal(dav.calls, 1);
  });

  await test('a wrong URL, a rejected sign-in and a server that is not WebDAV keep their exact messages', async () => {
    const dav = new MemoryDav();
    const real = dav.handle.bind(dav);
    const answer = (status: number) => (globalThis as { fetch: unknown }).fetch = async () => new Response(null, { status });
    answer(404);
    assert.equal((await testConnection(deep('Notes'))).message, 'WebDAV Url was not found (404). Check the URL.');
    answer(401);
    assert.equal((await testConnection(deep('Notes'))).message, 'Sign-in was rejected. Check the username and password.');
    answer(403);
    assert.equal((await testConnection(deep('a/b'))).message, 'Sign-in was rejected. Check the username and password.');
    answer(301);
    assert.equal((await testConnection(deep('Notes'))).message, 'The server redirected the request. Use the final WebDAV Url.');
    answer(405);
    assert.match((await testConnection(deep('Notes'))).message, /answered 405 to PROPFIND/);
    (globalThis as { fetch: unknown }).fetch = (input: string | URL, init: RequestInit = {}) => real(String(input), init);
  });

  await test('an unreachable server and a timeout give their messages', async () => {
    new MemoryDav();
    (globalThis as { fetch: unknown }).fetch = async () => {
      throw new TypeError('network');
    };
    assert.equal((await testConnection(deep('a/b'))).message, 'Could not reach the server.');
    (globalThis as { fetch: unknown }).fetch = async () => {
      throw new DOMException('t', 'TimeoutError');
    };
    assert.equal((await testConnection(deep('a/b'))).message, 'The server did not respond within 15 seconds.');
  });

  await test('a base folder that is a file, or an unsafe folder name, is still refused', async () => {
    const dav = new MemoryDav();
    dav.entries.set('/dav/f', { dir: false, text: 'x', modified: 0 });
    const r = await testConnection(deep('f/sub'));
    assert.equal(r.ok, false);
    const bad = await testConnection(deep('../etc'));
    assert.equal(bad.ok, false);
  });

  console.log(`${passed}/5 status-check tests passed`);
  if (passed !== 5) process.exitCode = 1;
}
main();
