/* The size of a note (its text plus its media files), kept in note.md and counted again only when files change. */
import assert from 'node:assert/strict';
import * as Notes from '../src/server/notes';
import { MemoryDav, STORAGE } from './dav-fake';

const queue: Array<[string, () => Promise<void>]> = [];
const test = (name: string, fn: () => Promise<void>) => queue.push([name, fn]);
const te = new TextEncoder();
const bytes = (n: number) => new Uint8Array(n).fill(7).buffer as ArrayBuffer;

async function setup() {
  const dav = new MemoryDav();
  await Notes.ensureBase(STORAGE);
  await Notes.listFolders(STORAGE, []); // re-makes the base folder in this fresh stand-in (ensureBase remembers the earlier one)
  return dav;
}
const save = (id: string, patch: Notes.NotePatch, base: string) => Notes.updateNote(STORAGE, [], id, patch, base);

test('a new note is its text only; a text edit reuses the last media size and costs no media count', async () => {
  const dav = await setup();
  const n = await Notes.createNote(STORAGE, [], 'One', 'hello');
  assert.equal(n.mediaBytes, 0);
  assert.ok(n.size! > 0);
  await Notes.putMedia(STORAGE, [], n.id, 'a.png', bytes(1000));
  const counted = await Notes.measureNote(STORAGE, [], n.id);
  assert.equal(counted.mediaBytes, 1000);
  const again = await Notes.getNote(STORAGE, [], n.id);
  assert.equal(again.size, counted.size);
  assert.equal(again.updated, n.updated, 'counting is not an edit');
  // a text-only save: the media folder is not listed again (no PROPFIND of media/)
  const before = dav.calls;
  const s1 = await save(n.id, { body: 'hello world, a longer text' }, again.updated);
  const textOnly = dav.calls - before;
  assert.equal(s1.mediaBytes, 1000);
  assert.equal(s1.size, te.encode(dav.read(`/dav/Notes/${n.id}_One.note/${n.id}.md`)!).length + 1000);
  const b2 = dav.calls;
  await save(n.id, { body: 'hello world, a longer text!', mediaChanged: true }, s1.updated);
  assert.ok(dav.calls - b2 > textOnly, 'a save with changed files counts the media folder once more');
});

test('files added or removed change the size; a file about to be deleted is left out', async () => {
  const dav = await setup();
  void dav;
  const n = await Notes.createNote(STORAGE, [], 'Two', 'x');
  await Notes.putMedia(STORAGE, [], n.id, 'a.png', bytes(500));
  await Notes.putMedia(STORAGE, [], n.id, 'b.mp3', bytes(2500));
  const s = await save(n.id, { body: 'x ', mediaChanged: true }, n.updated);
  assert.equal(s.mediaBytes, 3000);
  const r = await save(n.id, { body: 'x', mediaChanged: true, removedMedia: ['b.mp3'] }, s.updated);
  assert.equal(r.mediaBytes, 500, 'b.mp3 is about to be deleted, so it is not counted');
});

test('the pieces of a split file are counted once, and a file about to be deleted is left out', async () => {
  const dav = await setup();
  void dav;
  const n = await Notes.createNote(STORAGE, [], 'Split', 'x');
  await Notes.putMedia(STORAGE, [], n.id, 'big.mp4', bytes(6), { part: { index: 1, parts: 2, partSize: 6, total: 10 } });
  await Notes.putMedia(STORAGE, [], n.id, 'big.mp4', bytes(4), { part: { index: 2, parts: 2, partSize: 6, total: 10 } });
  await Notes.putMedia(STORAGE, [], n.id, 'a.png', bytes(100));
  assert.equal((await Notes.measureNote(STORAGE, [], n.id)).mediaBytes, 110);
  const r = await save(n.id, { body: 'x', mediaChanged: true, removedMedia: ['big.mp4'] }, n.updated);
  assert.equal(r.mediaBytes, 100);
});

test('a note from before sizes existed has no size until it is counted; its next text save counts it once', async () => {
  const dav = await setup();
  const n = await Notes.createNote(STORAGE, [], 'Old', 'x');
  const file = `/dav/Notes/${n.id}_Old.note/${n.id}.md`;
  dav.entries.set(file, { ...dav.entries.get(file)!, text: dav.read(file)!.replace(/mediaBytes: 0\n/, '') });
  await Notes.putMedia(STORAGE, [], n.id, 'a.png', bytes(700));
  const old = await Notes.getNote(STORAGE, [], n.id);
  assert.equal(old.size, undefined);
  const s = await save(n.id, { body: 'x y' }, old.updated);
  assert.equal(s.mediaBytes, 700);
});

test('moving a note keeps its counted size', async () => {
  const dav = await setup();
  void dav;
  await Notes.createFolder(STORAGE, [], 'Dest');
  const n = await Notes.createNote(STORAGE, [], 'Move', 'x');
  await Notes.putMedia(STORAGE, [], n.id, 'a.png', bytes(1234));
  await Notes.measureNote(STORAGE, [], n.id);
  const moved = await Notes.moveNote(STORAGE, [], n.id, ['Dest']);
  assert.equal(moved.mediaBytes, 1234);
});

test('the search index gets each note\'s file size and (once counted) its media size', async () => {
  const dav = await setup();
  void dav;
  const a = await Notes.createNote(STORAGE, [], 'Idx A', 'abc');
  await Notes.putMedia(STORAGE, [], a.id, 'a.png', bytes(300));
  await Notes.measureNote(STORAGE, [], a.id);
  const b = await Notes.createNote(STORAGE, [], 'Idx B', 'def');
  const got = await Notes.readNotesForIndex(STORAGE, [{ folder: [], id: a.id }, { folder: [], id: b.id }]);
  const ga = got.find((n) => n.id === a.id)!;
  const gb = got.find((n) => n.id === b.id)!;
  assert.equal(ga.mediaBytes, 300);
  assert.ok(ga.textBytes > 3);
  assert.equal(gb.mediaBytes, 0);
});

(async () => {
  let passed = 0;
  for (const [name, fn] of queue) {
    try {
      await fn();
      passed++;
    } catch (e) {
      console.error(`FAIL: ${name}\n`, e);
      process.exitCode = 1;
    }
  }
  console.log(`${passed}/${queue.length} note size tests passed`);
  process.exit(process.exitCode ?? 0);
})();
