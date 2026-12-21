import { sanitizeSettings, type Settings } from '../src/shared/settings';
import { makeSnippet } from '../src/shared/snippet';
import { extractLinkIds } from '../src/shared/links';

// ---------------------------------------------------------------------------
// In-memory fake of the CloudNotes API (shared by the jsdom tests and the real-browser check)
// ---------------------------------------------------------------------------
export interface N {
  id: string;
  title: string;
  folder: string;
  created: string;
  updated: string;
  starred: boolean;
  body: string;
  titleAlign?: 'left' | 'center' | 'right';
}

export class Fake {
  notes = new Map<string, N>();
  links: Record<string, string[]> = {};
  counter = 1001;
  bookmarkPrefix = 'BM-';
  bookmarkCounter = 1000;
  clock = 0;
  log: string[] = [];
  stamp() {
    return new Date(Date.UTC(2026, 0, 1, 0, 0, ++this.clock)).toISOString();
  }
  seed(title: string, body: string, opts: { folder?: string; starred?: boolean } = {}) {
    const id = `NT-${this.counter++}`;
    const t = this.stamp();
    this.notes.set(id, { id, title, folder: opts.folder ?? '', created: t, updated: t, starred: !!opts.starred, body });
    this.links[id] = extractLinkIds(body, id);
    return id;
  }
  /** Sub-folders implied by the notes' folder paths (plus any in `extraFolders`). */
  extraFolders: string[] = [];
  /** Folders whose listing answers 404, as if they were deleted on the server. */
  goneFolders = new Set<string>();
  recent: string[] = [];
  /** The server's copy of the app settings (null = never saved). */
  settings: Settings | null = null;
  sessionDays = 7;
  /** Media files by `<note id>/<file>` -> size. `failMedia` makes the next uploads fail. */
  media = new Map<string, number>();
  /** Every media upload request (query part included), so tests can prove what was or was not sent. */
  mediaPuts: string[] = [];
  failMedia = false;
  /** Media files' storage times by `<note id>/<file>`: set when a file is uploaded here (files put straight into `media` have none, like a storage that gives no time). */
  mediaModified = new Map<string, string>();
  mediaLists = 0;
  mediaTick = 0;
  /** While set, deleting a media file waits for it (to look at the screen during a slow clean-up). */
  deleteGate: Promise<void> | null = null;
  /** Transcribe: the language of every piece received, a hold-back for the answers, and a way to make them fail. */
  transcribed: string[] = [];
  transcribeHold: Promise<void> | null = null;
  transcribeError: { status: number; message: string } | null = null;
  /** Tidy up / Summarize / Bullet points: what was asked, a way to hold the answer back, and a way to make it fail. */
  rewrites: { mode: string; text: string; model?: string }[] = [];
  rewriteHold: Promise<void> | null = null;
  rewriteModel = '@cf/ibm-granite/granite-4.0-h-micro';
  rewriteError: { status: number; message: string } | null = null;
  /** What GET /api/ai/usage returns, and whether each ask was a Refresh. */
  usage: Record<string, unknown> = { configured: false };
  usageAsked: boolean[] = [];
  /** Real audio bytes to serve for a media file name (a browser can decode and play them). */
  audioFiles = new Map<string, Uint8Array>();
  /** Notes whose media size was counted (like the server's `mediaBytes` in note.md): id -> bytes. A seeded note is not counted yet. */
  counted = new Map<string, number>();
  /** Bodies of the saves (PUT) received, so tests can check what the app told the server. */
  saves: Record<string, any>[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
  mediaSum(id: string, leave: string[] = []) {
    let n = 0;
    for (const [k, v] of this.media) if (k.startsWith(`${id}/`) && !leave.includes(k.slice(id.length + 1))) n += v;
    return n;
  }
  /** A note as the server sends it: with its size once counted. */
  out(n: N) {
    const m = this.counted.get(n.id);
    return m === undefined ? n : { ...n, size: new TextEncoder().encode(n.body).length + m, mediaBytes: m };
  }
  activeProfile = 'a';
  rootLabels: Record<string, string> = {};
  profileSaves: Array<Record<string, unknown>> = [];
  trashedNotes = new Map<string, { note: N; trashed: string; origin: string }>();
  purgeCalls = 0;
  trashedFolders: { name: string; label: string; from: string; deleted: string; notes: N[] }[] = [];
  /** Puts a deleted folder (with notes) straight into the trash. */
  trashFolder(from: string, titles: string[]) {
    const notes = titles.map((t) => {
      const id = this.seed(t, `${t} body`, { folder: from });
      const n = this.notes.get(id)!;
      this.notes.delete(id);
      return n;
    });
    this.trashedFolders.push({ name: from, label: from.split('/').pop()!, from, deleted: this.stamp(), notes });
  }
  childFolders(path: string) {
    const prefix = path ? `${path}/` : '';
    const names = new Set<string>();
    for (const f of [...[...this.notes.values()].map((n) => n.folder), ...this.extraFolders]) {
      if (f.startsWith(prefix) && f !== path) names.add(f.slice(prefix.length).split('/')[0]);
    }
    return [...names].sort().map((name) => ({ name, path: prefix + name }));
  }
  summary(n: N) {
    const { body, ...rest } = n;
    return { ...rest, snippet: makeSnippet(body) };
  }
  json(data: unknown, status = 200) {
    return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
  }
  writes() {
    return this.log.filter((l) => !l.startsWith('GET ') && !l.startsWith('POST /api/index') && !l.startsWith('POST /api/links') && !l.startsWith('POST /api/recent') && l !== 'POST /api/trash/purge' && !l.includes('/api/settings'));
  }
  // ---- App Lock (the real rules are tested against the Worker in applock.test.ts) ----
  alPin = '';
  /** false = the session check says "not signed in", so the login screen is shown. */
  authenticated = true;
  alLocked = false;
  alFails = 0;
  alCooldown = 0;
  alCfg = { maxAttempts: 5, cooldownSec: 60, growing: false, idleMin: 0, hiddenMin: 0 };
  alTotp = false;
  /** Slow or failing note reads (to test opening from the saved copy). */
  getDelay = 0;
  getFails = false;
  /** A slow server: the lock is stored only after this many ms (the lock screen's own status request must not undo the lock). */
  alLockDelay = 0;
  applock(route: string, body: Record<string, any>): Response { // eslint-disable-line @typescript-eslint/no-explicit-any
    const wrong = () => {
      this.alFails++;
      if (this.alFails >= this.alCfg.maxAttempts) {
        this.alFails = 0;
        this.alCooldown = Date.now() + this.alCfg.cooldownSec * 1000;
        return this.json({ error: 'Too many wrong PINs.', retryAfter: this.alCfg.cooldownSec }, 429);
      }
      return this.json({ error: 'That PIN is not correct.', attemptsLeft: this.alCfg.maxAttempts - this.alFails }, 403);
    };
    const pinCheck = (pin: unknown) => {
      if (this.alCooldown > Date.now()) return this.json({ error: 'Too many wrong PINs.', retryAfter: Math.ceil((this.alCooldown - Date.now()) / 1000) }, 429);
      if (pin !== this.alPin) return wrong();
      this.alFails = 0;
      return null;
    };
    switch (route) {
      case 'GET /api/applock/status':
        return this.json({
          enabled: !!this.alPin, config: this.alCfg, locked: !!this.alPin && this.alLocked, attemptsLeft: this.alCfg.maxAttempts - this.alFails,
          retryAfter: this.alCooldown > Date.now() ? Math.ceil((this.alCooldown - Date.now()) / 1000) : 0, totpEnabled: this.alTotp,
        });
      case 'POST /api/applock/lock':
        this.alLocked = true;
        return this.json({ ok: true });
      case 'POST /api/applock/unlock': {
        const bad = pinCheck(body.pin);
        if (bad) return bad;
        this.alLocked = false;
        return this.json({ ok: true });
      }
      case 'POST /api/applock/enable':
        if (body.currentPassword !== 'right-password') return this.json({ error: 'Current password is incorrect.' }, 403);
        this.alPin = body.pin;
        this.alCfg = { ...this.alCfg, ...(body.config ?? {}) };
        return this.json({ ok: true });
      case 'POST /api/applock/config': {
        const bad = pinCheck(body.currentPin);
        if (bad) return bad;
        const { currentPin: _p, ...c } = body;
        this.alCfg = { ...this.alCfg, ...c };
        return this.json({ ok: true, config: this.alCfg });
      }
      case 'POST /api/applock/pin': {
        const bad = pinCheck(body.currentPin);
        if (bad) return bad;
        this.alPin = body.newPin;
        return this.json({ ok: true });
      }
      case 'POST /api/applock/disable': {
        const bad = pinCheck(body.currentPin);
        if (bad) return bad;
        this.alPin = '';
        this.alLocked = false;
        return this.json({ ok: true });
      }
      case 'POST /api/applock/reset':
        if (body.password !== 'right-password') return this.json({ error: 'Current password is incorrect.' }, 403);
        this.alPin = body.newPin;
        this.alLocked = false;
        return this.json({ ok: true });
    }
    return this.json({ error: 'Not found.' }, 404);
  }
  fetch = async (input: string, init: RequestInit = {}): Promise<Response> => {
    const u = new URL(input, 'http://localhost');
    const method = (init.method ?? 'GET').toUpperCase();
    const body = typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, any>) : {}; // eslint-disable-line @typescript-eslint/no-explicit-any
    const route = `${method} ${u.pathname}`;
    this.log.push(route);
    const noteId = /^\/api\/notes\/(NT-\d+)$/.exec(u.pathname)?.[1];

    if (route === 'GET /api/auth/session') return this.json({ authenticated: this.authenticated, locked: this.alLocked && !!this.alPin });
    if (route === 'POST /api/applock/lock' && this.alLockDelay) await new Promise((r) => setTimeout(r, this.alLockDelay));
    if (route.startsWith('GET /api/applock/') || route.startsWith('POST /api/applock/')) return this.applock(route, body);
    if (route === 'GET /api/webdav/status') return this.json({ configured: true, name: 'Fake', baseFolder: '/Notes', rootLabel: this.rootLabels[this.activeProfile] ?? '', ok: true, message: 'ok' });
    if (route === 'GET /api/notes/config') return this.json({ idPrefix: 'NT', nextNumber: this.counter });
    if (route === 'GET /api/bookmarks/config') return this.json({ idPrefix: this.bookmarkPrefix, nextNumber: this.bookmarkCounter });
    if (route === 'PUT /api/bookmarks/config') {
      this.bookmarkPrefix = String(body.idPrefix ?? this.bookmarkPrefix);
      return this.json({ idPrefix: this.bookmarkPrefix, nextNumber: this.bookmarkCounter });
    }
    if (route === 'POST /api/bookmarks/allocate') {
      const id = `${this.bookmarkPrefix}${this.bookmarkCounter++}`;
      return this.json({ id }, 201);
    }
    if (route === 'GET /api/folders') {
      const path = u.searchParams.get('path') ?? '';
      return this.json({ path, folders: this.childFolders(path) });
    }
    if (route === 'POST /api/folders') {
      const path = body.parent ? `${body.parent}/${body.name}` : String(body.name);
      if (!this.extraFolders.includes(path)) this.extraFolders.push(path);
      return this.json({ folder: { name: String(body.name), path } }, 201);
    }
    if (route === 'GET /api/notes') {
      const f = u.searchParams.get('folder') ?? '';
      if (this.goneFolders.has(f)) return this.json({ error: 'Not found' }, 404); // like the Worker for a folder that no longer exists
      const list = [...this.notes.values()].filter((n) => n.folder === f).sort((a, b) => b.updated.localeCompare(a.updated));
      return this.json({ notes: list.map((n) => (u.searchParams.get('light') ? { ...this.summary(n), snippet: '' } : this.summary(n))), truncated: false });
    }
    if (route === 'POST /api/notes') {
      const id = `NT-${this.counter++}`;
      const t = this.stamp();
      const n: N = { id, title: String(body.title || 'Untitled'), folder: String(body.folder ?? ''), created: t, updated: t, starred: !!body.starred, body: String(body.body ?? '') };
      if (body.titleAlign === 'center' || body.titleAlign === 'right') n.titleAlign = body.titleAlign;
      this.notes.set(id, n);
      this.counted.set(id, 0);
      this.links[id] = extractLinkIds(n.body, id);
      return this.json({ note: this.out(n) });
    }
    if (route === 'POST /api/notes/size') {
      const n = this.notes.get(String(body.id));
      if (!n) return this.json({ error: 'Note not found.' }, 404);
      this.counted.set(n.id, this.mediaSum(n.id));
      return this.json({ note: this.out(n) });
    }
    if (method === 'GET' && noteId) {
      if (this.getDelay) await new Promise((r) => setTimeout(r, this.getDelay));
      if (this.getFails) return this.json({ error: 'Cloud storage did not respond in time.' }, 504);
      const n = this.notes.get(noteId);
      return n ? this.json({ note: this.out(n) }) : this.json({ error: 'Note not found.' }, 404);
    }
    if (method === 'PUT' && noteId) {
      const n = this.notes.get(noteId);
      if (!n) return this.json({ error: 'Note not found.' }, 404);
      if (body.baseUpdated !== n.updated) return this.json({ error: 'This note changed elsewhere.', code: 'stale' }, 409);
      n.title = String(body.title || 'Untitled');
      n.body = String(body.body ?? '');
      n.starred = !!body.starred;
      if (body.titleAlign === 'center' || body.titleAlign === 'right') n.titleAlign = body.titleAlign;
      else delete n.titleAlign;
      n.updated = this.stamp();
      this.saves.push(body);
      if (body.mediaChanged === true || !this.counted.has(n.id)) this.counted.set(n.id, this.mediaSum(n.id, Array.isArray(body.removedMedia) ? body.removedMedia : []));
      this.links[n.id] = extractLinkIds(n.body, n.id);
      return this.json({ note: this.out(n) });
    }
    if (route === 'POST /api/ai/rewrite') {
      const b = body as { mode: string; text: string; model?: string };
      this.rewrites.push({ mode: b.mode, text: b.text, model: b.model });
      if (this.rewriteHold) await this.rewriteHold;
      if (this.rewriteError) return this.json({ error: this.rewriteError.message }, this.rewriteError.status);
      const out = b.mode === 'tidy' ? b.text.replace(/\bum,? ?/g, '') : b.mode === 'summarize' ? 'Short version.' : '- first point\n- second point';
      return this.json({ text: out, model: b.model ?? this.rewriteModel });
    }
    if (route === 'GET /api/ai/usage') {
      this.usageAsked.push(u.searchParams.get('refresh') === '1');
      return this.json(this.usage);
    }
    if (route === 'POST /api/transcribe') {
      this.transcribed.push(u.searchParams.get('lang') ?? '');
      if (this.transcribeHold) await this.transcribeHold;
      if (this.transcribeError) return this.json({ error: this.transcribeError.message }, this.transcribeError.status);
      return this.json({ text: `Fake transcript ${this.transcribed.length}.` });
    }
    if (route === 'GET /api/media/limits') return this.json({ maxRequestBytes: 95 * 1024 * 1024, maxParts: 32 });
    if (route === 'PUT /api/notes/media') {
      const id = u.searchParams.get('id') ?? '';
      const name = u.searchParams.get('name') ?? '';
      if (this.failMedia) return this.json({ error: 'Cloud storage answered 502 while trying to save the recording.' }, 502);
      if (!this.notes.has(id)) return this.json({ error: 'Note not found.' }, 404);
      const size = init.body instanceof Blob ? init.body.size : 0;
      this.mediaPuts.push(`${id}/${name}${u.searchParams.get('part') ? `#${u.searchParams.get('part')}/${u.searchParams.get('parts')}` : ''}`);
      const total = Number(u.searchParams.get('total')) || size;
      if (!u.searchParams.get('part') || u.searchParams.get('part') === u.searchParams.get('parts')) {
        this.media.set(`${id}/${name}`, total);
        this.mediaModified.set(`${id}/${name}`, new Date(Date.UTC(2026, 0, 1) + ++this.mediaTick * 1000).toISOString());
      }
      return this.json({ ok: true, name, size: total });
    }
    if (route === 'GET /api/notes/media-list') {
      this.mediaLists++;
      const id = u.searchParams.get('id') ?? '';
      const files = [...this.media.entries()].filter(([k]) => k.startsWith(`${id}/`)).map(([k, size]) => ({ name: k.slice(id.length + 1), size, modified: this.mediaModified.get(k) ?? null }));
      return this.json({ files });
    }
    if (route === 'DELETE /api/notes/media') {
      if (this.deleteGate) await this.deleteGate;
      this.media.delete(`${u.searchParams.get('id')}/${u.searchParams.get('name')}`);
      return this.json({ ok: true });
    }
    if (route === 'GET /api/notes/media') {
      if (/\.png$/i.test(u.searchParams.get('name') ?? '')) {
        const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
        return new Response(png, { status: 200, headers: { 'Content-Type': 'image/png' } });
      }
      const real = this.audioFiles.get(u.searchParams.get('name') ?? '');
      if (real) return new Response(real, { status: 200, headers: { 'Content-Type': 'audio/wav', 'Accept-Ranges': 'bytes', 'Content-Length': String(real.length) } });
      return new Response('audio', { status: 200, headers: { 'Content-Type': 'audio/webm' } });
    }
    if (route === 'POST /api/auth/logout') return this.json({ ok: true });
    if (route === 'GET /api/webdav/profiles') {
      const mk = (id: string, name: string) => ({ id, name, url: 'https://dav.example/', username: 'u', baseFolder: '/Notes', rootLabel: this.rootLabels[id] ?? '', hasPassword: true });
      return this.json({ activeId: this.activeProfile, profiles: [mk('a', 'Fake'), mk('b', 'Second')] });
    }
    if (route === 'POST /api/webdav/test') return this.json({ ok: true, message: 'Connected. /Notes is ready.' });
    const pm = /^PUT \/api\/webdav\/profiles\/(\w+)$/.exec(route);
    if (pm) {
      this.rootLabels[pm[1]] = typeof body.rootLabel === 'string' ? body.rootLabel.trim() : (this.rootLabels[pm[1]] ?? '');
      this.profileSaves.push(body);
      return this.json({ profile: { id: pm[1], name: body.name, url: body.url, username: body.username, baseFolder: body.baseFolder, rootLabel: this.rootLabels[pm[1]], hasPassword: true } });
    }
    if (route === 'PUT /api/webdav/active') {
      this.activeProfile = body.id;
      return this.json({ ok: true });
    }
    if (route === 'GET /api/settings') return this.json({ settings: this.settings });
    if (route === 'PUT /api/settings') {
      this.settings = sanitizeSettings(body.settings);
      return this.json({ settings: this.settings });
    }
    if (route === 'GET /api/security/status') {
      return this.json({ totpEnabled: false, recoveryCodesRemaining: 0, passwordSource: 'master', sessionDays: this.sessionDays, maxSessionDays: 90 });
    }
    if (route === 'POST /api/security/session') {
      if (body.currentPassword !== 'right-password') return this.json({ error: 'Current password is incorrect.' }, 403);
      this.sessionDays = body.days;
      return this.json({ ok: true, sessionDays: this.sessionDays });
    }
    if (route === 'GET /api/recent') return this.json({ ids: this.recent });
    if (route === 'POST /api/recent') {
      this.recent = [body.id, ...this.recent.filter((x) => x !== body.id)].slice(0, 30);
      return this.json({ ids: this.recent });
    }
    if (route === 'POST /api/notes/trash') {
      const n = this.notes.get(body.id);
      if (n) this.trashedNotes.set(n.id, { note: n, trashed: this.stamp(), origin: n.folder });
      this.notes.delete(body.id);
      delete this.links[body.id];
      return this.json({ ok: true });
    }
    if (route === 'GET /api/trash') {
      const path = u.searchParams.get('path') ?? '';
      if (path === '') {
        const notes = [...this.trashedNotes.values()].map((t) => ({ ...this.summary(t.note), folder: '_Trash', trashed: t.trashed }));
        return this.json({ path, notes, folders: this.trashedFolders.map(({ notes: _n, ...f }) => ({ ...f, path: f.name })) });
      }
      const f = this.trashedFolders.find((x) => x.name === path);
      if (!f) return this.json({ error: 'Not in the trash.' }, 404);
      return this.json({ path, folders: [], notes: f.notes.map((n) => ({ ...this.summary(n), folder: `_Trash/${f.name}`, trashed: f.deleted })) });
    }
    if (route === 'GET /api/trash/note') {
      const id = u.searchParams.get('id') ?? '';
      const n = this.trashedNotes.get(id)?.note ?? this.trashedFolders.flatMap((f) => f.notes).find((x) => x.id === id);
      return n ? this.json({ note: n }) : this.json({ error: 'Note not found.' }, 404);
    }
    if (route === 'POST /api/trash/restore') {
      if (body.kind === 'note') {
        const t = this.trashedNotes.get(body.id);
        if (t) {
          this.trashedNotes.delete(body.id);
          t.note.folder = t.origin;
          this.notes.set(t.note.id, t.note);
          return this.json({ ok: true, note: t.note });
        }
        const f = this.trashedFolders.find((x) => x.notes.some((n) => n.id === body.id));
        const n = f?.notes.find((x) => x.id === body.id);
        if (!f || !n) return this.json({ error: 'Not in the trash.' }, 404);
        f.notes = f.notes.filter((x) => x !== n);
        n.folder = f.from;
        this.notes.set(n.id, n);
        return this.json({ ok: true, note: n });
      }
      const f = this.trashedFolders.find((x) => x.name === body.path);
      if (!f) return this.json({ error: 'Not in the trash.' }, 404);
      for (const n of f.notes) {
        n.folder = f.from;
        this.notes.set(n.id, n);
      }
      this.extraFolders.push(f.from);
      this.trashedFolders = this.trashedFolders.filter((x) => x !== f);
      return this.json({ ok: true, path: f.from, merged: false });
    }
    if (route === 'POST /api/trash/delete') {
      if (body.kind === 'note') this.trashedNotes.delete(body.id);
      else this.trashedFolders = this.trashedFolders.filter((x) => x.name !== body.path);
      return this.json({ ok: true });
    }
    if (route === 'POST /api/trash/purge') {
      this.purgeCalls++;
      return this.json({ ok: true, removed: 0 });
    }
    if (route === 'POST /api/trash/empty') {
      this.trashedNotes.clear();
      this.trashedFolders = [];
      return this.json({ ok: true });
    }
    if (route === 'POST /api/notes/move') {
      const n = this.notes.get(body.id);
      if (!n) return this.json({ error: 'Note not found.' }, 404);
      n.folder = body.destination;
      return this.json({ note: n });
    }
    if (route === 'POST /api/index/folders') {
      const fs: string[] = body.folders ?? [];
      const next = fs.flatMap((f) => this.childFolders(f).map((c) => c.path));
      return this.json({ notes: [...this.notes.values()].filter((n) => fs.includes(n.folder)).map(({ id, title, folder, updated }) => ({ id, title, folder, modified: updated })), next });
    }
    if (route === 'POST /api/index/notes') {
      const out = (body.notes ?? [])
        .map((x: { id: string }) => this.notes.get(x.id))
        .filter(Boolean)
        .map((n: N) => ({ ...n, textBytes: new TextEncoder().encode(n.body).length + 100, ...(this.counted.has(n.id) ? { mediaBytes: this.counted.get(n.id) } : {}) }));
      return this.json({ notes: out });
    }
    if (route === 'GET /api/links') return this.json({ links: this.links });
    if (route === 'POST /api/links/index') {
      const out: Record<string, string[]> = {};
      for (const { id } of body.notes ?? []) {
        const n = this.notes.get(id);
        if (n) out[id] = this.links[id] = extractLinkIds(n.body, id);
      }
      return this.json({ links: out });
    }
    return this.json({ error: `unhandled ${route}` }, 500);
  };
}

