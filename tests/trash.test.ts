/* Tests of the real server-side trash logic (src/server/notes.ts) against an in-memory WebDAV stand-in. */
import assert from 'node:assert/strict';
import * as Notes from '../src/server/notes';
import { MemoryDav, STORAGE } from './dav-fake';

const queue: Array<[string, () => Promise<void>]> = [];
const test = (name: string, fn: () => Promise<void>) => queue.push([name, fn]);
const B = '/dav/Notes';

async function setup() {
  const dav = new MemoryDav();
  await Notes.ensureBase(STORAGE);
  return dav;
}
const mk = async (path: string) => {
  const segs = path.split('/').filter(Boolean);
  for (let i = 0; i < segs.length; i++) {
    const parent = segs.slice(0, i);
    const kids = await Notes.listFolders(STORAGE, parent);
    if (!kids.some((k) => k.name === segs[i])) await Notes.createFolder(STORAGE, parent, segs[i]);
  }
};
const note = async (folder: string, title: string, body = 'body') => {
  await mk(folder);
  return Notes.createNote(STORAGE, folder.split('/').filter(Boolean), title, body);
};
const segs = (p: string) => p.split('/').filter(Boolean);

test('trashing a note records where it came from; Restore puts it back', async () => {
  const dav = await setup();
  const n = await note('SAP/FI', 'Keep me');
  await Notes.trashNote(STORAGE, segs('SAP/FI'), n.id);
  assert.equal(dav.exists(`${B}/SAP/FI/${n.id}_Keep me.note`), false);
  const t = await Notes.listTrash(STORAGE, []);
  assert.equal(t.notes.length, 1);
  assert.equal(t.notes[0].id, n.id);
  assert.ok(t.notes[0].trashed, 'has a deleted date');
  const back = await Notes.restoreTrashedNote(STORAGE, [], n.id);
  assert.equal(back.folder, 'SAP/FI');
  assert.equal(back.body, 'body');
  assert.ok(dav.exists(`${B}/SAP/FI/${n.id}_Keep me.note/${n.id}.md`));
  assert.equal((await Notes.listTrash(STORAGE, [])).notes.length, 0);
  assert.ok(!dav.read(`${B}/SAP/FI/${n.id}_Keep me.note/${n.id}.md`)!.includes('trashed'), 'trash markers removed');
});

test('a note whose folder was deleted meanwhile is restored into a recreated folder', async () => {
  const dav = await setup();
  const n = await note('Proj/Alpha', 'Orphan');
  await Notes.trashNote(STORAGE, segs('Proj/Alpha'), n.id);
  await Notes.deleteFolder(STORAGE, segs('Proj/Alpha')); // empty folder: deleted outright
  await Notes.deleteFolder(STORAGE, segs('Proj'));
  assert.equal(dav.exists(`${B}/Proj`), false);
  const back = await Notes.restoreTrashedNote(STORAGE, [], n.id);
  assert.equal(back.folder, 'Proj/Alpha');
  assert.ok(dav.exists(`${B}/Proj/Alpha/${n.id}_Orphan.note`));
});

test('deleting a folder with notes keeps its origin; the trash lists it with its original name', async () => {
  const dav = await setup();
  await note('SAP/FI', 'One');
  await note('SAP/FI', 'Two');
  const r = await Notes.deleteFolder(STORAGE, segs('SAP/FI'));
  assert.equal(r.trashed, true);
  const t = await Notes.listTrash(STORAGE, []);
  assert.equal(t.folders.length, 1);
  assert.equal(t.folders[0].label, 'FI');
  assert.equal(t.folders[0].from, 'SAP/FI');
  assert.ok(dav.exists(`${B}/SAP`), 'the parent stays');
  const inside = await Notes.listTrash(STORAGE, [t.folders[0].name]);
  assert.deepEqual(inside.notes.map((x) => x.title).sort(), ['One', 'Two']);
});

test('deleting the same folder name twice keeps both copies, shown under the same name', async () => {
  await setup();
  await note('SAP', 'First');
  await Notes.deleteFolder(STORAGE, segs('SAP'));
  await note('SAP', 'Second');
  await Notes.deleteFolder(STORAGE, segs('SAP'));
  const t = await Notes.listTrash(STORAGE, []);
  assert.equal(t.folders.length, 2);
  assert.deepEqual(t.folders.map((f) => f.label), ['SAP', 'SAP']);
  assert.notEqual(t.folders[0].name, t.folders[1].name);
  assert.ok(t.folders.some((f) => /\(\d{14}\)$/.test(f.name)), 'second one got a time stamp');
});

test('restoring one note from a deleted folder recreates its path; the others stay in the trash', async () => {
  const dav = await setup();
  const a = await note('SAP/FI', 'Alpha');
  await note('SAP/FI', 'Beta');
  await Notes.deleteFolder(STORAGE, segs('SAP'));
  const slot = (await Notes.listTrash(STORAGE, [])).folders[0].name;
  // inside the trashed SAP: FI is a sub-folder
  const level1 = await Notes.listTrash(STORAGE, [slot]);
  assert.deepEqual(level1.folders.map((f) => f.name), ['FI']);
  const back = await Notes.restoreTrashedNote(STORAGE, [slot, 'FI'], a.id);
  assert.equal(back.folder, 'SAP/FI');
  assert.ok(dav.exists(`${B}/SAP/FI/${a.id}_Alpha.note/${a.id}.md`));
  const left = await Notes.listTrash(STORAGE, [slot, 'FI']);
  assert.deepEqual(left.notes.map((x) => x.title), ['Beta']);
});

test('restoring a whole folder puts it back under the same parent and removes the marker', async () => {
  const dav = await setup();
  const a = await note('SAP/FI', 'Alpha');
  await note('SAP/FI/Deep', 'Nested');
  await Notes.deleteFolder(STORAGE, segs('SAP/FI'));
  const slot = (await Notes.listTrash(STORAGE, [])).folders[0].name;
  const r = await Notes.restoreTrashedFolder(STORAGE, [slot]);
  assert.deepEqual(r, { path: 'SAP/FI', merged: false });
  assert.ok(dav.exists(`${B}/SAP/FI/${a.id}_Alpha.note`));
  assert.ok(dav.exists(`${B}/SAP/FI/Deep`));
  assert.equal(dav.exists(`${B}/SAP/FI/.trashed.json`), false);
  assert.equal((await Notes.listTrash(STORAGE, [])).folders.length, 0);
});

test('a sub-folder of a deleted folder can be restored on its own', async () => {
  const dav = await setup();
  const a = await note('SAP/FI/Deep', 'Nested');
  await note('SAP/Other', 'Stays');
  await Notes.deleteFolder(STORAGE, segs('SAP'));
  const slot = (await Notes.listTrash(STORAGE, [])).folders[0].name;
  const r = await Notes.restoreTrashedFolder(STORAGE, [slot, 'FI']);
  assert.deepEqual(r, { path: 'SAP/FI', merged: false });
  assert.ok(dav.exists(`${B}/SAP/FI/Deep/${a.id}_Nested.note`));
  const left = await Notes.listTrash(STORAGE, [slot]);
  assert.deepEqual(left.folders.map((f) => f.name), ['Other']);
});

test('restoring a folder whose name exists again merges the contents without overwriting', async () => {
  const dav = await setup();
  const old = await note('SAP', 'Shared name', 'old text');
  await note('SAP/Sub', 'Only old');
  await Notes.deleteFolder(STORAGE, segs('SAP'));
  const fresh = await note('SAP', 'Shared name', 'new text');
  await note('SAP/Sub', 'Only new');
  const slot = (await Notes.listTrash(STORAGE, [])).folders[0].name;
  const r = await Notes.restoreTrashedFolder(STORAGE, [slot]);
  assert.equal(r.merged, true);
  assert.equal(r.path, 'SAP');
  assert.ok(dav.exists(`${B}/SAP/${fresh.id}_Shared name.note`), 'new note untouched');
  assert.ok(dav.exists(`${B}/SAP/${old.id}_Shared name.note`), 'old note restored (different ID)');
  assert.equal(dav.read(`${B}/SAP/${fresh.id}_Shared name.note/${fresh.id}.md`)!.includes('new text'), true);
  const sub = (await Notes.listNotes(STORAGE, segs('SAP/Sub'))).notes.map((n) => n.title).sort();
  assert.deepEqual(sub, ['Only new', 'Only old']);
  assert.equal((await Notes.listTrash(STORAGE, [])).folders.length, 0, 'the trash slot is gone');
});

test('restoring a note whose title is taken again adds "(restored)" and keeps both', async () => {
  const dav = await setup();
  const a = await note('Docs', 'Plan', 'first');
  await Notes.trashNote(STORAGE, segs('Docs'), a.id);
  await note('Docs', 'Plan', 'second');
  const back = await Notes.restoreTrashedNote(STORAGE, [], a.id);
  assert.equal(back.title, 'Plan (restored)');
  assert.equal(back.body, 'first');
  assert.equal(dav.list(`${B}/Docs`).filter((p) => p.endsWith('.note')).length, 2);
});

test('Delete forever removes one note or one folder; Empty trash removes everything', async () => {
  const dav = await setup();
  const a = await note('A', 'Gone');
  const b = await note('B', 'Also gone');
  await note('C', 'Folder note');
  await Notes.trashNote(STORAGE, segs('A'), a.id);
  await Notes.trashNote(STORAGE, segs('B'), b.id);
  await Notes.deleteFolder(STORAGE, segs('C'));
  await Notes.deleteTrashed(STORAGE, [], a.id);
  let t = await Notes.listTrash(STORAGE, []);
  assert.equal(t.notes.length, 1);
  assert.equal(t.folders.length, 1);
  await Notes.deleteTrashed(STORAGE, [t.folders[0].name]);
  t = await Notes.listTrash(STORAGE, []);
  assert.equal(t.folders.length, 0);
  await Notes.emptyTrash(STORAGE);
  t = await Notes.listTrash(STORAGE, []);
  assert.deepEqual([t.folders.length, t.notes.length], [0, 0]);
  assert.equal(dav.exists(`${B}/_Trash`), false);
  // the trash comes back by itself the next time something is deleted
  const c = await note('D', 'Later');
  await Notes.trashNote(STORAGE, segs('D'), c.id);
  assert.equal((await Notes.listTrash(STORAGE, [])).notes.length, 1);
});

test('purgeTrash deletes only items older than the number of days, and never with 0 days', async () => {
  const dav = await setup();
  const oldN = await note('A', 'Old note');
  const newN = await note('B', 'New note');
  await note('C', 'Old folder note');
  await Notes.trashNote(STORAGE, segs('A'), oldN.id);
  await Notes.trashNote(STORAGE, segs('B'), newN.id);
  await Notes.deleteFolder(STORAGE, segs('C'));
  const later = Date.now() + 31 * 86_400_000;
  assert.equal(await Notes.purgeTrash(STORAGE, 0, later), 0, '0 days = never');
  assert.equal((await Notes.listTrash(STORAGE, [])).notes.length, 2);
  assert.equal(await Notes.purgeTrash(STORAGE, 30, Date.now()), 0, 'nothing is older than 30 days yet');
  assert.equal(await Notes.purgeTrash(STORAGE, 30, later), 3, 'all three are 31 days old by then');
  const t = await Notes.listTrash(STORAGE, []);
  assert.deepEqual([t.folders.length, t.notes.length], [0, 0]);
  assert.equal(dav.exists(`${B}/A`), true, 'live folders are untouched');
});

test('a trashed note can be read while it is in the trash', async () => {
  await setup();
  const n = await note('Read', 'Peek', 'hello **there**');
  await Notes.trashNote(STORAGE, segs('Read'), n.id);
  const got = await Notes.getNote(STORAGE, Notes.trashSegs(''), n.id);
  assert.equal(got.body, 'hello **there**');
});

test('trash paths cannot escape or point at hidden entries', async () => {
  assert.deepEqual(Notes.trashSegs(''), ['_Trash']);
  assert.deepEqual(Notes.trashSegs('SAP (2026)/FI'), ['_Trash', 'SAP (2026)', 'FI']);
  assert.throws(() => Notes.trashSegs('../x'));
  assert.throws(() => Notes.trashSegs('.trashed.json'));
});

test('an empty or missing trash lists as empty', async () => {
  await setup();
  assert.deepEqual(await Notes.listTrash(STORAGE, []), { path: '', folders: [], notes: [] });
});

test('the note file is named after the ID and keeps that name when the title changes, the note moves or is trashed and restored', async () => {
  const dav = await setup();
  const n = await note('SAP/FI', 'First title');
  const file = (folder: string, title: string) => `${B}/${folder}/${n.id}_${title}.note/${n.id}.md`;
  assert.ok(dav.exists(file('SAP/FI', 'First title')), 'created as <ID>.md');
  assert.ok(!dav.exists(`${B}/SAP/FI/${n.id}_First title.note/note.md`), 'no note.md any more');
  await Notes.updateNote(STORAGE, segs('SAP/FI'), n.id, { title: 'Second title', body: 'changed' });
  assert.ok(dav.exists(file('SAP/FI', 'Second title')), 'folder renamed, file name unchanged');
  assert.equal((await Notes.getNote(STORAGE, segs('SAP/FI'), n.id)).body, 'changed');
  await mk('Other');
  await Notes.moveNote(STORAGE, segs('SAP/FI'), n.id, segs('Other'));
  assert.ok(dav.exists(file('Other', 'Second title')));
  await Notes.trashNote(STORAGE, segs('Other'), n.id);
  const back = await Notes.restoreTrashedNote(STORAGE, [], n.id);
  assert.equal(back.body, 'changed');
  assert.ok(dav.exists(file('Other', 'Second title')));
});

test('media files: any file can be stored, only players, pictures and PDFs open in the browser, the rest is download-only', async () => {
  await setup();
  const n = await note('SAP/FI', 'Files');
  const f = segs('SAP/FI');
  const bytes = new Uint8Array([1, 2, 3]).buffer;
  const head = async (name: string, download = false) => {
    await Notes.putMedia(STORAGE, f, n.id, name, bytes);
    const r = await Notes.getMedia(STORAGE, f, n.id, name, null, download);
    return { type: r.headers.get('Content-Type'), disp: r.headers.get('Content-Disposition') ?? '', csp: r.headers.get('Content-Security-Policy'), nosniff: r.headers.get('X-Content-Type-Options') };
  };
  const mp4 = await head('Clip 1.mp4');
  assert.equal(mp4.type, 'video/mp4');
  assert.match(mp4.disp, /^inline; filename="Clip 1\.mp4"/);
  assert.equal(mp4.csp, "default-src 'none'; media-src 'self'", 'no sandbox: a browser refuses to play a sandboxed video opened in its own tab');
  assert.doesNotMatch((await head('Voice 1.weba')).csp ?? '', /sandbox/, 'the same for a recording');
  assert.match((await head('shot.png')).csp ?? '', /^sandbox/, 'pictures keep the sandbox');
  assert.equal(mp4.nosniff, 'nosniff');
  const pdf = await head('Bericht für Müller.pdf');
  assert.equal(pdf.type, 'application/pdf');
  assert.match(pdf.disp, /^inline; filename="Bericht f_r M_ller\.pdf"; filename\*=UTF-8''Bericht%20f%C3%BCr%20M%C3%BCller\.pdf$/);
  assert.equal(pdf.csp, null, 'the browser PDF viewer cannot run inside a sandbox');
  for (const risky of ['page.html', 'vector.svg', 'run.exe', 'Budget.xlsx']) {
    const h = await head(risky);
    assert.equal(h.type, 'application/octet-stream', risky);
    assert.match(h.disp, /^attachment;/, risky);
  }
  assert.match((await head('Clip 1.mp4', true)).disp, /^attachment;/, 'Download always downloads');
  await assert.rejects(Notes.putMedia(STORAGE, f, n.id, '../x.pdf', bytes), /not a supported media file name/);
  await assert.rejects(Notes.putMedia(STORAGE, f, n.id, 'a.pdf', new ArrayBuffer(0)), /empty/);
  await assert.rejects(Notes.putMedia(STORAGE, f, n.id, 'big.mp4', new ArrayBuffer(96 * 1024 * 1024)), /too big for one piece/);
  await Notes.deleteMedia(STORAGE, f, n.id, 'Budget.xlsx');
  await assert.rejects(Notes.getMedia(STORAGE, f, n.id, 'Budget.xlsx', null), /not in the note/);
});

test('media with the .note folder name as a hint: one storage call fewer; a stale hint (renamed note) still finds the file', async () => {
  const dav = await setup();
  const n = await note('SAP/FI', 'Hinted');
  const f = segs('SAP/FI');
  assert.match(n.bundle ?? '', new RegExp(`^${n.id}_Hinted\\.note$`), 'a new note reports its .note folder');
  assert.equal((await Notes.getNote(STORAGE, f, n.id)).bundle, n.bundle);
  await Notes.putMedia(STORAGE, f, n.id, 'p.png', new Uint8Array([9, 8, 7]).buffer);
  const slowStart = dav.calls;
  assert.equal((await Notes.getMedia(STORAGE, f, n.id, 'p.png', null)).status, 200);
  const slow = dav.calls - slowStart;
  const fastStart = dav.calls;
  const fast = await Notes.getMedia(STORAGE, f, n.id, 'p.png', null, false, n.bundle);
  assert.equal(fast.status, 200);
  assert.deepEqual([...new Uint8Array(await fast.arrayBuffer())], [9, 8, 7]);
  assert.ok(dav.calls - fastStart < slow, `fewer storage calls with the hint (${dav.calls - fastStart} vs ${slow})`);
  // a wrong or hostile hint is ignored
  for (const bad of ['NT-9999_Other.note', `${n.id}_../x.note`, 'whatever']) {
    assert.equal((await Notes.getMedia(STORAGE, f, n.id, 'p.png', null, false, bad)).status, 200, bad);
  }
  // renamed: the old hint no longer exists, the file is still found
  const renamed = await Notes.updateNote(STORAGE, f, n.id, { title: 'Hinted again' });
  assert.notEqual(renamed.bundle, n.bundle);
  assert.equal((await Notes.getMedia(STORAGE, f, n.id, 'p.png', null, false, n.bundle)).status, 200);
  assert.equal((await Notes.getMedia(STORAGE, f, n.id, 'p.png', null, false, renamed.bundle)).status, 200);
});

test('open and save with the .note folder name as a hint: no folder listing; wrong, stale or hostile hints still work', async () => {
  const dav = await setup();
  const n = await note('SAP/FI', 'Quick open', 'first');
  const f = segs('SAP/FI');
  // open: fewer storage calls with the hint, same result
  let at = dav.calls;
  const slow = await Notes.getNote(STORAGE, f, n.id);
  const slowCalls = dav.calls - at;
  at = dav.calls;
  const fast = await Notes.getNote(STORAGE, f, n.id, n.bundle);
  const fastCalls = dav.calls - at;
  assert.deepEqual(fast, slow);
  assert.ok(fastCalls < slowCalls, `open: fewer storage calls with the hint (${fastCalls} vs ${slowCalls})`);
  // save: same
  await new Promise((r) => setTimeout(r, 5)); // saves in the same millisecond share one `updated` stamp
  at = dav.calls;
  const a = await Notes.updateNote(STORAGE, f, n.id, { body: 'second' }, slow.updated);
  const saveSlow = dav.calls - at;
  await new Promise((r) => setTimeout(r, 5));
  at = dav.calls;
  const b = await Notes.updateNote(STORAGE, f, n.id, { body: 'third' }, a.updated, n.bundle);
  const saveFast = dav.calls - at;
  assert.equal(b.body, 'third');
  assert.equal(b.bundle, n.bundle);
  assert.ok(saveFast < saveSlow, `save: fewer storage calls with the hint (${saveFast} vs ${saveSlow})`);
  assert.equal(dav.read(`${B}/SAP/FI/${n.bundle}/${n.id}.md`)!.includes('third'), true);
  // the stale-edit check still works through the hint
  await assert.rejects(() => Notes.updateNote(STORAGE, f, n.id, { body: 'late' }, slow.updated, n.bundle), /changed somewhere else/);
  // wrong or hostile hints are ignored: the note is still found and nothing outside it is touched
  for (const bad of ['NT-9999_Other.note', `${n.id}_../x.note`, `${n.id}_a/b.note`, 'whatever', `${n.id}_Missing.note`]) {
    assert.equal((await Notes.getNote(STORAGE, f, n.id, bad)).body, 'third', bad);
  }
  // a rename through the hint still renames the folder and still checks for a name clash
  await note('SAP/FI', 'Taken');
  await assert.rejects(() => Notes.updateNote(STORAGE, f, n.id, { title: 'taken' }, undefined, n.bundle), /already exists/);
  const r = await Notes.updateNote(STORAGE, f, n.id, { title: 'Renamed' }, undefined, n.bundle);
  assert.equal(r.bundle, `${n.id}_Renamed.note`);
  assert.equal(dav.exists(`${B}/SAP/FI/${n.bundle}`), false);
  // the old name as a hint after the rename is stale: the note is found anyway
  assert.equal((await Notes.getNote(STORAGE, f, n.id, n.bundle)).title, 'Renamed');
  assert.equal((await Notes.updateNote(STORAGE, f, n.id, { body: 'after rename' }, undefined, n.bundle)).bundle, r.bundle);
});

test('the link index is up to date when a save answers; quick successive saves (even overlapping ones) end with the latest links', async () => {
  await setup();
  const a = await note('SAP/FI', 'Linker');
  const t = await note('SAP/FI', 'Target');
  const u = await note('SAP/FI', 'Other target');
  const f = segs('SAP/FI');
  const s1 = await Notes.updateNote(STORAGE, f, a.id, { body: `see [t](note:${t.id})` }, undefined, a.bundle);
  assert.deepEqual((await Notes.readLinks(STORAGE))[a.id], [t.id], 'already recorded when the save returned');
  await new Promise((r) => setTimeout(r, 5));
  const s2 = await Notes.updateNote(STORAGE, f, a.id, { body: `see >>>${u.id}` }, s1.updated, a.bundle);
  assert.deepEqual((await Notes.readLinks(STORAGE))[a.id], [u.id]);
  // two different notes saved at the same moment (two tabs): neither entry is lost
  await Promise.all([
    Notes.updateNote(STORAGE, f, a.id, { body: `>>>${t.id}` }, s2.updated, a.bundle),
    Notes.updateNote(STORAGE, f, t.id, { body: `>>>${u.id}` }, undefined, t.bundle),
  ]);
  const links = await Notes.readLinks(STORAGE);
  assert.deepEqual([links[a.id], links[t.id]], [[t.id], [u.id]]);
});

test('creating a note: fewer rounds of storage calls, no empty media folder, unique IDs, and a failed counter write leaves nothing behind', async () => {
  const dav = await setup();
  await mk('SAP/FI');
  const f = segs('SAP/FI');
  const realFetch = globalThis.fetch;
  const withLatency = (ms: number, failPut?: RegExp) => {
    globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
      await new Promise((r) => setTimeout(r, ms));
      if (failPut && init?.method === 'PUT' && failPut.test(String(input))) return new Response(null, { status: 507 });
      return realFetch(input, init);
    }) as typeof fetch;
  };
  try {
    // timing: with 60 ms per storage call, the old eight calls one after another took 480 ms; reading the folder and
    // the counter together and not making an empty media folder leaves six rounds
    await Notes.createNote(STORAGE, f, 'Warm up'); // the very first note of a store also builds the counter file: not what is timed
    withLatency(60);
    const t0 = Date.now();
    const n = await Notes.createNote(STORAGE, f, 'Fast one', 'hello');
    const took = Date.now() - t0;
    assert.ok(took < 450, `created in ${took} ms (the old way: about 480 ms)`);
    globalThis.fetch = realFetch;
    assert.ok(dav.exists(`${B}/SAP/FI/${n.bundle}/${n.id}.md`));
    assert.equal(dav.exists(`${B}/SAP/FI/${n.bundle}/media`), false, 'no empty media folder is made up front');
    assert.deepEqual((await Notes.readLinks(STORAGE))[n.id], [], 'the link index still got its entry');
    // the first upload makes the media folder; reading and deleting media of a note without one are fine
    const other = await Notes.createNote(STORAGE, f, 'Plain one', 'x');
    assert.equal((await Notes.getMedia(STORAGE, f, other.id, 'nothing.png', null).catch((e) => e.status)), 404);
    await Notes.deleteMedia(STORAGE, f, other.id, 'nothing.png');
    await Notes.putMedia(STORAGE, f, other.id, 'p.png', new Uint8Array([1, 2, 3]).buffer);
    assert.equal((await Notes.getMedia(STORAGE, f, other.id, 'p.png', null)).status, 200);
    // IDs are handed out one after the other, never twice
    const ids = new Set([n.id, other.id]);
    for (const t of ['Third', 'Fourth']) ids.add((await Notes.createNote(STORAGE, f, t)).id);
    assert.equal(ids.size, 4);
    // a rejected title (duplicate) does not use up an ID
    const next = Number((await Notes.loadConfig(STORAGE)).nextNumber);
    await assert.rejects(() => Notes.createNote(STORAGE, f, 'third'), /already exists/);
    assert.equal((await Notes.loadConfig(STORAGE)).nextNumber, next);
    // the counter cannot be written: the note is undone, and the next note gets the same ID as this one would have
    withLatency(0, /\.cloudnotes\.json$/);
    await assert.rejects(() => Notes.createNote(STORAGE, f, 'Doomed'));
    globalThis.fetch = realFetch;
    assert.equal(dav.list(`${B}/SAP/FI`).some((x) => /Doomed/.test(x)), false, 'no half-made note is left');
    assert.equal((await Notes.loadConfig(STORAGE)).nextNumber, next);
    assert.equal((await Notes.createNote(STORAGE, f, 'After')).id.endsWith(`-${next}`), true);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('big files: streamed as one file up to 95 MB; bigger ones are stored as parts, joined on the fly (with Range), and removed together', async () => {
  const dav = await setup();
  const n = await note('SAP/FI', 'Big');
  const f = segs('SAP/FI');
  const MB = 1024 * 1024;
  const pattern = (len: number) => Uint8Array.from({ length: len }, (_, i) => (i * 7 + (i >> 16)) % 251);
  // 1) a stream goes straight to the storage as one real file
  const small = pattern(3 * MB);
  await Notes.putMedia(STORAGE, f, n.id, 'Clip.mp4', new Blob([small]).stream(), { size: small.length });
  const bundle = dav.list().find((k) => k.endsWith('.note'))!;
  assert.deepEqual([...dav.bytesOf(`${bundle}/media/Clip.mp4`)!.slice(0, 5)], [...small.slice(0, 5)]);
  assert.equal(dav.bytesOf(`${bundle}/media/Clip.mp4`)!.length, small.length);
  // 2) a split file: 4 parts of 25 MB (the last one smaller)
  const total = 95 * MB + 123;
  const big = pattern(total);
  const parts = 4;
  const send = (i: number) => {
    const piece = big.slice((i - 1) * 25 * MB, Math.min(i * 25 * MB, total));
    return Notes.putMedia(STORAGE, f, n.id, 'Movie.mp4', new Blob([piece]).stream(), { size: piece.length, part: { index: i, parts, total, partSize: 25 * MB } });
  };
  await send(1);
  await send(2);
  await assert.rejects(Notes.getMedia(STORAGE, f, n.id, 'Movie.mp4', null), /not in the note/, 'an unfinished upload is invisible');
  await send(3);
  await send(4);
  assert.ok(dav.exists(`${bundle}/media/_parts/Movie.mp4/manifest.json`));
  assert.ok(!dav.exists(`${bundle}/media/Movie.mp4`), 'no second copy of the file is kept');
  const whole = await Notes.getMedia(STORAGE, f, n.id, 'Movie.mp4', null);
  assert.equal(whole.status, 200);
  assert.equal(whole.headers.get('Content-Length'), String(total));
  assert.match(whole.headers.get('Content-Disposition') ?? '', /^inline;/);
  const got = new Uint8Array(await whole.arrayBuffer());
  assert.equal(got.length, total);
  let same = true;
  for (let i = 0; i < total; i += 4099) if (got[i] !== big[i]) same = false;
  assert.ok(same && got[total - 1] === big[total - 1], 'the joined file equals the original');
  // a Range that crosses a part border
  const a = 25 * MB - 10;
  const r = await Notes.getMedia(STORAGE, f, n.id, 'Movie.mp4', `bytes=${a}-${a + 19}`);
  assert.equal(r.status, 206);
  assert.equal(r.headers.get('Content-Range'), `bytes ${a}-${a + 19}/${total}`);
  assert.deepEqual([...new Uint8Array(await r.arrayBuffer())], [...big.slice(a, a + 20)]);
  const tail = await Notes.getMedia(STORAGE, f, n.id, 'Movie.mp4', 'bytes=0-0');
  assert.equal(tail.headers.get('Content-Range'), `bytes 0-0/${total}`);
  await tail.arrayBuffer();
  assert.equal((await Notes.getMedia(STORAGE, f, n.id, 'Movie.mp4', `bytes=${total + 5}-`)).status, 416);
  // wrong sizes / sums are refused
  await assert.rejects(
    Notes.putMedia(STORAGE, f, n.id, 'Bad.mp4', new Blob([big.slice(0, MB)]).stream(), { size: MB, part: { index: 1, parts, total, partSize: 25 * MB } }),
    /wrong size/,
  );
  await assert.rejects(Notes.putMedia(STORAGE, f, n.id, 'Bad.mp4', new ArrayBuffer(MB), { part: { index: 1, parts: 3, total: 40 * MB, partSize: 25 * MB } }), /do not add up/);
  // another part size: 10 MB parts for a 96 MB file = 10 parts; more than 32 parts is refused
  await assert.rejects(Notes.putMedia(STORAGE, f, n.id, 'Bad.mp4', new ArrayBuffer(MB), { part: { index: 1, parts: 40, total: 400 * MB, partSize: 10 * MB } }), /too large for this part size/);
  const tenMb = pattern(96 * MB);
  for (let i = 1; i <= 10; i++) {
    const piece = tenMb.slice((i - 1) * 10 * MB, Math.min(i * 10 * MB, tenMb.length));
    await Notes.putMedia(STORAGE, f, n.id, 'Ten.mp4', new Blob([piece]).stream(), { size: piece.length, part: { index: i, parts: 10, total: tenMb.length, partSize: 10 * MB } });
  }
  const ten = await Notes.getMedia(STORAGE, f, n.id, 'Ten.mp4', `bytes=${10 * MB - 2}-${10 * MB + 1}`);
  assert.deepEqual([...new Uint8Array(await ten.arrayBuffer())], [...tenMb.slice(10 * MB - 2, 10 * MB + 2)], 'the manifest remembers its own part size');
  await Notes.deleteMedia(STORAGE, f, n.id, 'Ten.mp4');
  // splitting below 95 MB is allowed (the user may lower the single-file limit): 30 MB in 10 MB parts
  const thirty = pattern(30 * MB);
  for (let i = 1; i <= 3; i++) {
    const piece = thirty.slice((i - 1) * 10 * MB, i * 10 * MB);
    await Notes.putMedia(STORAGE, f, n.id, 'Thirty.mp4', new Blob([piece]).stream(), { size: piece.length, part: { index: i, parts: 3, total: thirty.length, partSize: 10 * MB } });
  }
  assert.equal((await Notes.getMedia(STORAGE, f, n.id, 'Thirty.mp4', null)).headers.get('Content-Length'), String(30 * MB));
  await Notes.deleteMedia(STORAGE, f, n.id, 'Thirty.mp4');
  // a server of your own can raise the limits (MEDIA_MAX_REQUEST_MB / MEDIA_MAX_PARTS)
  const mine = { maxRequestBytes: 4 * MB, maxParts: 3 };
  await assert.rejects(Notes.putMedia(STORAGE, f, n.id, 'Own.bin', new ArrayBuffer(5 * MB), { limits: mine }), /accepts 4 MB per request/);
  await assert.rejects(Notes.putMedia(STORAGE, f, n.id, 'Own.bin', new ArrayBuffer(4 * MB), { limits: mine, part: { index: 1, parts: 4, total: 13 * MB, partSize: 4 * MB } }), /at most 3 parts/);
  await assert.rejects(Notes.putMedia(STORAGE, f, n.id, 'Own.bin', new ArrayBuffer(5 * MB), { limits: mine, part: { index: 1, parts: 2, total: 9 * MB, partSize: 5 * MB } }), /do not add up/);
  for (const [i, len] of [[1, 4 * MB], [2, 4 * MB], [3, MB]] as const)
    await Notes.putMedia(STORAGE, f, n.id, 'Own.bin', new ArrayBuffer(len), { limits: mine, part: { index: i, parts: 3, total: 9 * MB, partSize: 4 * MB } });
  assert.equal((await Notes.getMedia(STORAGE, f, n.id, 'Own.bin', null)).headers.get('Content-Length'), String(9 * MB));
  await Notes.deleteMedia(STORAGE, f, n.id, 'Own.bin');
  // trash + restore carries the parts along; deleting the file removes them
  await Notes.trashNote(STORAGE, f, n.id);
  const back = await Notes.restoreTrashedNote(STORAGE, [], n.id);
  const again = await Notes.getMedia(STORAGE, segs(back.folder), n.id, 'Movie.mp4', 'bytes=5-9');
  assert.deepEqual([...new Uint8Array(await again.arrayBuffer())], [...big.slice(5, 10)]);
  await Notes.deleteMedia(STORAGE, segs(back.folder), n.id, 'Movie.mp4');
  assert.ok(!dav.list().some((k) => k.includes('/_parts')), 'the parts and the empty _parts folder are gone');
  await assert.rejects(Notes.putMedia(STORAGE, segs(back.folder), n.id, '_Parts', new ArrayBuffer(3)), /not a supported media file name/);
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
  console.log(`${passed}/${queue.length} trash tests passed`);
  process.exit(process.exitCode ?? 0);
})();
