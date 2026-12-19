/* Browser note cache: two timelines (opened / saved), size limit, wipe, separate per storage. */
import assert from 'node:assert/strict';
import { pictureCache, parseMediaUrl } from '../src/client/picture-cache';
import { cacheStore, isFresh, noteCache, setCacheBackend, wipeNoteCache, type CachePolicy } from '../src/client/note-cache';
import type { NoteFull } from '../src/client/api';

const DAY = 86_400_000;
const policy: CachePolicy = { openedDays: 14, savedDays: 7, maxBytes: 300 * 1024 * 1024 };
const note = (id: string, updatedDaysAgo: number, body = 'text'): NoteFull => ({
  id, title: id, folder: '', created: '', updated: new Date(Date.now() - updatedDaysAgo * DAY).toISOString(), starred: false, body,
});

let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  try {
    await wipeNoteCache();
    await fn();
    passed++;
  } catch (e) {
    console.error('FAIL:', name, '\n', e);
    process.exitCode = 1;
  }
}

async function main() {
  // plain memory backend in Node
  setCacheBackend((await import('../src/client/note-cache')).__memoryForTests());

  await test('a note stays while EITHER timeline applies', async () => {
    const now = Date.now();
    assert.equal(isFresh({ opened: now - 13 * DAY, note: note('NT-1', 100) }, policy), true, 'opened 13 days ago');
    assert.equal(isFresh({ opened: now - 15 * DAY, note: note('NT-1', 100) }, policy), false, 'opened 15 days ago, saved long ago');
    assert.equal(isFresh({ opened: 0, note: note('NT-1', 6) }, policy), true, 'saved 6 days ago');
    assert.equal(isFresh({ opened: 0, note: note('NT-1', 8) }, policy), false, 'saved 8 days ago, never opened');
    assert.equal(isFresh({ opened: now - 15 * DAY, note: note('NT-1', 3) }, policy), true, 'saved recently, opened long ago');
  });

  await test('put / get / markOpened / remove, and the policy is applied on read', async () => {
    await noteCache.use('profile-a');
    await noteCache.put(note('NT-1', 100), { opened: true });
    assert.equal((await noteCache.get('NT-1', policy))?.note.body, 'text');
    assert.equal(await noteCache.get('NT-1', { ...policy, openedDays: 0 }), null, 'opened timeline too short, saved long ago');
    await noteCache.put(note('NT-2', 100)); // never opened here, saved long ago
    assert.equal(await noteCache.get('NT-2', policy), null);
    await noteCache.put(note('NT-3', 2)); // saved 2 days ago
    assert.ok(await noteCache.get('NT-3', policy));
    await noteCache.remove('NT-3');
    assert.equal(await noteCache.get('NT-3', policy), null);
    await noteCache.put(note('NT-4', 100));
    await noteCache.markOpened('NT-4');
    assert.ok(await noteCache.get('NT-4', policy));
  });

  await test('prune drops stale copies, then the oldest while over the size limit', async () => {
    await noteCache.use('profile-b');
    await noteCache.put(note('OLD', 100)); // stale on both timelines
    for (let i = 0; i < 5; i++) {
      await noteCache.put(note(`N${i}`, 1, 'x'.repeat(1000)), { opened: true });
      await new Promise((r) => setTimeout(r, 2));
    }
    const left = await noteCache.prune({ ...policy, maxBytes: 5000 });
    assert.equal(await noteCache.get('OLD', policy), null);
    assert.ok(left.bytes <= 5000);
    assert.equal(await noteCache.get('N0', policy), null, 'the oldest copy went first');
    assert.ok(await noteCache.get('N4', policy), 'the newest stays');
  });

  await test('another storage erases the cache; wipe and clear empty it', async () => {
    await noteCache.use('profile-c');
    await noteCache.put(note('NT-1', 1), { opened: true });
    await noteCache.use('profile-d');
    assert.equal(await noteCache.get('NT-1', policy), null, 'a cache made for another storage is erased');
    await noteCache.put(note('NT-2', 1), { opened: true });
    assert.equal((await noteCache.stats()).notes, 1);
    await noteCache.clear();
    assert.equal((await noteCache.stats()).notes, 0);
    await noteCache.put(note('NT-3', 1), { opened: true });
    await wipeNoteCache();
    await noteCache.use('profile-d');
    assert.equal((await noteCache.stats()).notes, 0);
  });

  const png = (n: number) => new Blob([new Uint8Array(n)], { type: 'image/png' });
  const putPic = (noteId: string, file: string, bytes: number, last = Date.now()) =>
    cacheStore.backend().put('media', { key: `${noteId}|${file}`, noteId, file, blob: png(bytes), bytes, last });

  await test('parseMediaUrl only accepts our picture requests (not downloads, not other URLs)', async () => {
    const base = 'http://localhost';
    (globalThis as { window?: unknown }).window = { location: new URL(base) };
    assert.deepEqual(parseMediaUrl('/api/notes/media?folder=A%2FB&id=NT-1&name=a%20b.png&bundle=x'), { folder: 'A/B', id: 'NT-1', file: 'a b.png', bundle: 'x' });
    assert.equal(parseMediaUrl('/api/notes/media?folder=&id=NT-1&name=a.png&download=1'), null);
    assert.equal(parseMediaUrl('https://evil.test/api/notes/media?id=NT-1&name=a.png'), null);
    assert.equal(parseMediaUrl('blob:http://localhost/abc'), null);
    assert.equal(parseMediaUrl('/api/other?id=1&name=a'), null);
  });

  await test('a picture is kept only when it is an image of a sensible size; preload makes it usable; remove forgets it', async () => {
    await noteCache.use('pics');
    await noteCache.put(note('NT-1', 1), { opened: true });
    const real = globalThis.fetch;
    const respond = (blob: Blob, status = 200) => async () => new Response(blob, { status, headers: { 'Content-Type': blob.type } });
    try {
      globalThis.fetch = respond(png(1000)) as never;
      await pictureCache.keep('NT-1', 'a.png', '/api/notes/media?id=NT-1&name=a.png', 300 * 1024 * 1024);
      globalThis.fetch = respond(new Blob(['x'], { type: 'text/html' })) as never;
      await pictureCache.keep('NT-1', 'page.html', '/x', 300 * 1024 * 1024);
      globalThis.fetch = respond(png(2000)) as never;
      await pictureCache.keep('NT-1', 'toobig.png', '/x', 3000); // bigger than half the limit
      globalThis.fetch = respond(png(500), 404) as never;
      await pictureCache.keep('NT-1', 'gone.png', '/x', 300 * 1024 * 1024);
    } finally {
      globalThis.fetch = real;
    }
    const st = await noteCache.stats();
    assert.equal(st.images, 1, 'only the real, small-enough image was kept');
    assert.equal(pictureCache.urlFor('NT-1', 'a.png'), undefined, 'not usable before preload');
    await pictureCache.preload('NT-1');
    const u = pictureCache.urlFor('NT-1', 'a.png');
    assert.match(u ?? '', /^blob:/);
    assert.equal(pictureCache.sizeOfUrl(u!), 1000);
    await pictureCache.remove('NT-1', 'a.png');
    assert.equal(pictureCache.urlFor('NT-1', 'a.png'), undefined);
    assert.equal((await noteCache.stats()).images, 0);
  });

  await test('prune: pictures follow their note; over the limit the oldest note goes with its pictures; clearImages keeps the notes', async () => {
    await noteCache.use('pics2');
    await noteCache.put(note('NT-OLD', 1), { opened: true });
    await new Promise((r) => setTimeout(r, 3));
    await noteCache.put(note('NT-NEW', 1), { opened: true });
    await putPic('NT-OLD', 'a.png', 4000);
    await putPic('NT-NEW', 'b.png', 4000);
    await putPic('NT-STALE', 'c.png', 100); // its note is not cached at all
    let left = await noteCache.prune(policy);
    assert.equal(left.images, 2, 'a picture without a cached note is removed');
    left = await noteCache.prune({ ...policy, maxBytes: 5000 });
    assert.equal(await noteCache.get('NT-OLD', policy), null, 'the oldest note went');
    assert.ok(await noteCache.get('NT-NEW', policy));
    assert.equal(left.images, 1, 'with its picture');
    await noteCache.clearImages();
    const st = await noteCache.stats();
    assert.deepEqual([st.notes, st.images], [1, 0]);
  });

  console.log(`note-cache: ${passed} passed`);
}
main();
