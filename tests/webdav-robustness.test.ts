/* Robustness of the note open / save / create paths against WebDAV servers that behave less politely than the
   in-memory stand-in: case-insensitive names (Koofr is), odd status codes, failures and lost connections, special
   characters in titles, and concurrency. Each test builds a fresh store with a configurable "strict" layer in
   front of MemoryDav. */
import assert from 'node:assert/strict';
import * as Notes from '../src/server/notes';
import { MemoryDav, PROFILE, STORAGE } from './dav-fake';
import { davStorage } from '../src/server/storage/dav-storage';

const queue: Array<[string, () => Promise<void>]> = [];
const test = (name: string, fn: () => Promise<void>) => queue.push([name, fn]);
const B = '/dav/Notes';

type Fault = (method: string, path: string) => Response | 'throw' | undefined;

/** MemoryDav plus server quirks, all off by default. */
class StrictDav {
  dav = new MemoryDav();
  caseInsensitive = false;
  /** Some servers answer 409 (not 404) for a GET whose parent folder does not exist. */
  getMissingParent409 = false;
  latencyMs = 0;
  /** Write names in listing hrefs as is (`#`, `?`, `%`, spaces…) instead of percent-encoded, as some servers do. */
  rawHrefs = false;
  fault?: Fault;
  log: string[] = [];

  constructor() {
    const inner = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL, init: RequestInit = {}) => {
      const method = (init.method ?? 'GET').toUpperCase();
      const u = new URL(String(input));
      const trailing = u.pathname.endsWith('/');
      let p = decodeURIComponent(u.pathname).replace(/\/+$/, '');
      if (this.latencyMs) await new Promise((r) => setTimeout(r, this.latencyMs));
      this.log.push(`${method} ${p}`);
      const f = this.fault?.(method, p);
      if (f === 'throw') throw new TypeError('fetch failed');
      if (f) return f;
      const headers = { ...((init.headers ?? {}) as Record<string, string>) };
      if (this.caseInsensitive) {
        p = this.resolve(p);
        if (method === 'MOVE' && headers.Destination) {
          const d = new URL(headers.Destination);
          const dp = decodeURIComponent(d.pathname).replace(/\/+$/, '');
          const rd = this.resolve(dp);
          if (this.dav.exists(rd)) return new Response(null, { status: 412 }); // a name that differs only in case is "taken"
          d.pathname = this.encode(rd) + (d.pathname.endsWith('/') ? '/' : '');
          headers.Destination = d.toString();
        }
        u.pathname = this.encode(p) + (trailing ? '/' : '');
      }
      if (this.getMissingParent409 && method === 'GET' && !this.dav.exists(p.slice(0, p.lastIndexOf('/')))) {
        return new Response(null, { status: 409 });
      }
      const res = await inner(u.toString(), { ...init, headers });
      if (!this.rawHrefs || method !== 'PROPFIND') return res;
      const xml = (await res.text()).replace(/<d:href>([\s\S]*?)<\/d:href>/g, (_m, h: string) => {
        let raw = h;
        try {
          raw = decodeURIComponent(h);
        } catch {
          /* keep */
        }
        return `<d:href>${raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</d:href>`;
      });
      return new Response(xml, { status: res.status, headers: res.headers });
    }) as typeof fetch;
  }
  private encode(p: string) {
    return p.split('/').map((s) => encodeURIComponent(s)).join('/');
  }
  /** The stored spelling of a path, matching each segment without regard to case. */
  private resolve(p: string) {
    const segs = p.split('/');
    let cur = '';
    for (let i = 1; i < segs.length; i++) {
      const want = `${cur}/${segs[i]}`;
      if (this.dav.exists(want)) {
        cur = want;
        continue;
      }
      const hit = [...this.dav.entries.keys()].find((k) => k.toLowerCase() === want.toLowerCase());
      cur = hit ?? want;
    }
    return cur;
  }
  count(method: string) {
    return this.log.filter((l) => l.startsWith(method + ' ')).length;
  }
}

async function setup() {
  const s = new StrictDav();
  await Notes.ensureBase(STORAGE);
  return s;
}
const segs = (p: string) => p.split('/').filter(Boolean);
async function mk(path: string) {
  const parts = segs(path);
  for (let i = 0; i < parts.length; i++) {
    const parent = parts.slice(0, i);
    const kids = await Notes.listFolders(STORAGE, parent);
    if (!kids.some((k) => k.name === parts[i])) await Notes.createFolder(STORAGE, parent, parts[i]);
  }
}
const tick = () => new Promise((r) => setTimeout(r, 5)); // saves in the same millisecond share one `updated` stamp

// ---------------------------------------------------------------------------------------------------------------
// Folder-name hint (open / save)
// ---------------------------------------------------------------------------------------------------------------

test('case-insensitive server: a hint in the wrong letter case does not make a save rename the note folder', async () => {
  const s = await setup();
  await mk('SAP');
  const n = await Notes.createNote(STORAGE, ['SAP'], 'Test Note', 'a');
  s.caseInsensitive = true;
  const wrong = `${n.id}_test note.note`;
  const opened = await Notes.getNote(STORAGE, ['SAP'], n.id, wrong);
  assert.equal(opened.body, 'a');
  await tick();
  const before = s.count('MOVE');
  const saved = await Notes.updateNote(STORAGE, ['SAP'], n.id, { title: 'Test Note', body: 'b' }, opened.updated, opened.bundle);
  assert.equal(s.count('MOVE') - before, 0, 'no rename (MOVE) for a hint that only differs in case');
  assert.equal(saved.bundle, n.bundle, 'the server answers with the real folder name');
  assert.ok(s.dav.read(`${B}/SAP/${n.bundle}/${n.id}.md`)!.includes('\nb') || s.dav.read(`${B}/SAP/${n.bundle}/${n.id}.md`)!.endsWith('b'));
  assert.equal(s.dav.list(`${B}/SAP`).some((k) => k.includes('.cn-tmp-')), false, 'no temporary folder is left');
});

test('case-insensitive server: a real case-only rename still works through the hint', async () => {
  const s = await setup();
  await mk('SAP');
  const n = await Notes.createNote(STORAGE, ['SAP'], 'Mixed Case', 'a');
  s.caseInsensitive = true;
  const r = await Notes.updateNote(STORAGE, ['SAP'], n.id, { title: 'mixed case' }, undefined, n.bundle);
  assert.equal(r.bundle, `${n.id}_mixed case.note`);
  assert.ok(s.dav.exists(`${B}/SAP/${n.id}_mixed case.note/${n.id}.md`));
  assert.equal(s.dav.exists(`${B}/SAP/${n.bundle}`), false);
});

test('a server that answers 409 (not 404) for a stale hint: open and save fall back to the folder listing', async () => {
  const s = await setup();
  await mk('SAP');
  const n = await Notes.createNote(STORAGE, ['SAP'], 'Strict', 'a');
  s.getMissingParent409 = true;
  const stale = `${n.id}_Old name.note`;
  assert.equal((await Notes.getNote(STORAGE, ['SAP'], n.id, stale)).body, 'a');
  await tick();
  assert.equal((await Notes.updateNote(STORAGE, ['SAP'], n.id, { body: 'b' }, undefined, stale)).body, 'b');
});

test('the quick read via the hint fails (500, lost connection): open and save still work the normal way', async () => {
  const s = await setup();
  await mk('SAP');
  const n = await Notes.createNote(STORAGE, ['SAP'], 'Flaky', 'a');
  for (const failure of [new Response(null, { status: 500 }), 'throw' as const, new Response(null, { status: 403 })]) {
    let once = true;
    s.fault = (m, p) => (m === 'GET' && p.endsWith(`/${n.bundle}/${n.id}.md`) && once ? ((once = false), failure instanceof Response ? failure.clone() : failure) : undefined);
    assert.equal((await Notes.getNote(STORAGE, ['SAP'], n.id, n.bundle)).body, 'a', String(failure));
    once = true;
    await tick();
    assert.equal((await Notes.updateNote(STORAGE, ['SAP'], n.id, { body: 'a' }, undefined, n.bundle)).body, 'a', String(failure));
  }
  s.fault = undefined;
});

test('special characters in titles: create, open with the guessed hint, save with the hint, rename', async () => {
  await setup();
  await mk('SAP');
  const titles = ['Plan #2 & more', '100% done', 'Q? A!', 'a+b=c', 'Café crème', 'Emoji 🚀 note', "It's (fine) [ok] {x}", 'Tabs\tand  spaces', 'Ends with dot.', 'Wildcard * name', 'Pipe | name', 'Colon: name'];
  for (const t of titles) {
    const n = await Notes.createNote(STORAGE, ['SAP'], t, `body of ${t}`);
    const hint = /[\\/:*?"<>|\u0000-\u001f\u007f]/.test(n.title) ? undefined : `${n.id}_${n.title}.note`;
    const opened = await Notes.getNote(STORAGE, ['SAP'], n.id, hint);
    assert.equal(opened.body, `body of ${t}`, t);
    await tick();
    const saved = await Notes.updateNote(STORAGE, ['SAP'], n.id, { body: 'changed' }, opened.updated, opened.bundle);
    assert.equal(saved.body, 'changed', t);
    const renamed = await Notes.updateNote(STORAGE, ['SAP'], n.id, { title: `${t} v2` }, undefined, saved.bundle);
    assert.equal((await Notes.getNote(STORAGE, ['SAP'], n.id, renamed.bundle)).title, renamed.title, t);
  }
});

test('names with #, ?, % and & are listed, open and rename, whether the server encodes listing names or writes them raw', async () => {
  for (const raw of [false, true]) {
    const s = await setup();
    await mk('SAP');
    const titles = ['Note #2', 'Plan #2 & more', '100% #1 done', '50% off', 'Café #3', 'A&B', 'Hash#NoSpace', '#Leading'];
    const made: Notes.NoteFull[] = [];
    for (const t of titles) made.push(await Notes.createNote(STORAGE, ['SAP'], t, `body ${t}`));
    s.rawHrefs = raw;
    const listed = (await Notes.listNotes(STORAGE, ['SAP'], true)).notes;
    for (const n of made) {
      const hit = listed.find((x) => x.id === n.id);
      assert.ok(hit, `${raw ? 'raw' : 'encoded'} listing shows "${n.title}"`);
      assert.equal(hit.title, n.title);
      assert.equal((await Notes.getNote(STORAGE, ['SAP'], n.id)).body, `body ${n.title}`, `open "${n.title}" without a hint`);
      await tick();
      const r = await Notes.updateNote(STORAGE, ['SAP'], n.id, { title: `${n.title} v2` }, undefined, n.bundle);
      assert.equal(r.title, `${n.title} v2`);
      assert.equal((await Notes.getNote(STORAGE, ['SAP'], n.id)).title, `${n.title} v2`);
    }
    // folders with such names are listed too
    await Notes.createFolder(STORAGE, ['SAP'], 'Team #1');
    assert.ok((await Notes.listFolders(STORAGE, ['SAP'])).some((f) => f.name === 'Team #1'), `${raw ? 'raw' : 'encoded'} folder listing`);
  }
});

test('hostile hints never reach outside the note folder and never break a normal open', async () => {
  const s = await setup();
  await mk('SAP');
  await mk('Other');
  const n = await Notes.createNote(STORAGE, ['SAP'], 'Target', 'mine');
  const o = await Notes.createNote(STORAGE, ['Other'], 'Secret', 'secret');
  const hostile = [`${n.id}_..%2F..%2FOther%2F${o.bundle}.note`, `${n.id}_%2e%2e.note`, `${o.bundle}`, `${n.id}_x\\..\\y.note`, `${n.id}_${'x'.repeat(300)}.note`, `${n.id}_\u0000.note`];
  for (const h of hostile) {
    const r = await Notes.getNote(STORAGE, ['SAP'], n.id, h).then((x) => x.body, (e) => `error ${e.status}`);
    assert.ok(r === 'mine' || /^error 40\d$/.test(r), `${JSON.stringify(h)} → ${r}`);
    assert.notEqual(r, 'secret');
  }
  assert.equal(s.log.some((l) => l.includes('/Other/') && l.startsWith('GET ')), false, 'nothing was read in another folder');
});

// ---------------------------------------------------------------------------------------------------------------
// Creating notes
// ---------------------------------------------------------------------------------------------------------------

test('creating a note when the ID counter cannot be written: no note is left, and no ID is ever handed out twice', async () => {
  const s = await setup();
  await mk('SAP');
  await Notes.createNote(STORAGE, ['SAP'], 'Warm up'); // builds the counter file
  const next = (await Notes.loadConfig(STORAGE)).nextNumber;
  // the counter write fails, and so does every attempt to tidy up afterwards (the storage is having a bad moment)
  s.fault = (m, p) => ((m === 'PUT' && p.endsWith('/.cloudnotes.json')) || m === 'DELETE' ? new Response(null, { status: 503 }) : undefined);
  await assert.rejects(() => Notes.createNote(STORAGE, ['SAP'], 'Doomed', 'x'));
  s.fault = undefined;
  const a = await Notes.createNote(STORAGE, ['SAP'], 'After', 'y');
  const ids = s.dav
    .list(`${B}/SAP`)
    .map((k) => /\/([A-Za-z][A-Za-z0-9]*-\d+)_[^/]+\.note$/.exec(k)?.[1])
    .filter((x): x is string => !!x);
  assert.equal(new Set(ids).size, ids.length, `every note folder has its own ID: ${ids.join(', ')}`);
  assert.ok(Number(a.id.split('-')[1]) >= next);
});

test('a cloud that never answers or drops the connection: the error names the request that failed', async () => {
  const s = await setup();
  await mk('SAP');
  // the connection drops on the counter file
  s.fault = (m, p) => (m === 'PUT' && p.endsWith('/.cloudnotes.json') ? 'throw' : undefined);
  await assert.rejects(
    () => Notes.createNote(STORAGE, ['SAP'], 'Lost', 'x'),
    (e: unknown) => {
      const err = e as Error & { status?: number; extra?: { step?: string } };
      assert.equal(err.status, 504);
      assert.match(err.message, /^Cloud storage connection failed \(PUT \.cloudnotes\.json: fetch failed\)\.$/);
      assert.equal(err.extra?.step, 'PUT .cloudnotes.json');
      return true;
    },
  );
  // a request that times out says so, with the same step
  s.fault = (m, p) => {
    if (m === 'PUT' && p.endsWith('/.cloudnotes.json')) throw Object.assign(new Error('timed out'), { name: 'TimeoutError' });
    return undefined;
  };
  await assert.rejects(
    () => Notes.createNote(STORAGE, ['SAP'], 'Slow', 'x'),
    (e: unknown) => /^Cloud storage did not respond in time \(PUT \.cloudnotes\.json\)\.$/.test((e as Error).message),
  );
});

test('every cloud request is reported to the timer with its method, path and answer (or why there was none)', async () => {
  const s = await setup();
  await mk('SAP');
  const seen: Array<{ m: string; p: string; s: number; e?: string }> = [];
  const timed = davStorage({ ...PROFILE, timer: (_ms, info) => info && seen.push(info) });
  await Notes.createNote(timed, ['SAP'], 'Reported', 'x');
  assert.ok(seen.some((c) => c.m === 'PUT' && c.p.endsWith('.cloudnotes.json') && c.s >= 200 && c.s < 300), JSON.stringify(seen));
  assert.ok(seen.every((c) => !/dav\.test|\bu:p\b|Basic/.test(JSON.stringify(c))), 'never the host or the login');
  seen.length = 0;
  s.fault = (m, p) => (m === 'GET' && p.endsWith('/.cloudnotes.json') ? 'throw' : undefined);
  await assert.rejects(() => Notes.createNote(timed, ['SAP'], 'Broken', 'x'));
  const lost = seen.find((c) => c.s === 0);
  assert.ok(lost && lost.m === 'GET' && /fetch failed/.test(lost.e ?? ''), JSON.stringify(seen));
});

test('creating a note when making its folder or note.md fails: nothing half-made is left behind', async () => {
  const s = await setup();
  await mk('SAP');
  await Notes.createNote(STORAGE, ['SAP'], 'Warm up');
  for (const bad of ['MKCOL', 'PUT'] as const) {
    s.fault = (m, p) => (m === bad && p.includes('_Broken.note') ? new Response(null, { status: 507 }) : undefined);
    await assert.rejects(() => Notes.createNote(STORAGE, ['SAP'], 'Broken', 'x'));
    s.fault = undefined;
    assert.equal(s.dav.list(`${B}/SAP`).some((k) => k.includes('_Broken.note')), false, bad);
  }
});

test('a new note has no media folder; its first upload creates it, and the note can be moved, trashed and restored', async () => {
  const s = await setup();
  await mk('SAP');
  await mk('Archive');
  const n = await Notes.createNote(STORAGE, ['SAP'], 'Bare', 'x');
  assert.equal(s.dav.exists(`${B}/SAP/${n.bundle}/media`), false);
  const moved = await Notes.moveNote(STORAGE, ['SAP'], n.id, ['Archive']);
  assert.equal(moved.body, 'x');
  await Notes.trashNote(STORAGE, ['Archive'], n.id);
  const back = await Notes.restoreTrashedNote(STORAGE, [], n.id);
  assert.equal(back.folder, 'Archive');
  await Notes.putMedia(STORAGE, ['Archive'], n.id, 'a.png', new Uint8Array([1]).buffer);
  await Notes.putMedia(STORAGE, ['Archive'], n.id, 'b.png', new Uint8Array([2]).buffer); // media/ now exists: MKCOL answers 405, which is fine
  assert.equal((await Notes.getMedia(STORAGE, ['Archive'], n.id, 'b.png', null)).status, 200);
});

// ---------------------------------------------------------------------------------------------------------------
// Link index
// ---------------------------------------------------------------------------------------------------------------

test('the link index failing to update never fails the save', async () => {
  const s = await setup();
  await mk('SAP');
  const t = await Notes.createNote(STORAGE, ['SAP'], 'T', 'x');
  const n = await Notes.createNote(STORAGE, ['SAP'], 'L', 'x');
  s.fault = (m, p) => (p.endsWith('/.cloudnotes-links.json') || p.endsWith('links.json') ? new Response(null, { status: 500 }) : undefined);
  await tick();
  const saved = await Notes.updateNote(STORAGE, ['SAP'], n.id, { body: `>>>${t.id}` }, undefined, n.bundle);
  assert.equal(saved.body, `>>>${t.id}`);
  s.fault = undefined;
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
  console.log(`${passed}/${queue.length} webdav-robustness tests passed`);
  process.exit(process.exitCode ?? 0);
})();
