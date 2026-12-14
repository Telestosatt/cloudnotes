/* A tiny in-memory WebDAV "server" that replaces global fetch, so the real server code (src/server/notes.ts)
   can be tested without any network. It implements only what CloudNotes uses: PROPFIND (Depth 1), MKCOL, GET, PUT,
   DELETE and MOVE, with the same status codes real servers give. */
import type { DavProfile } from '../src/server/webdav';
import { davStorage } from '../src/server/storage/dav-storage';

interface Entry {
  dir: boolean;
  text: string;
  modified: number;
  /** Binary content (media files); text files use `text`. */
  bytes?: Uint8Array;
}

export const PROFILE: DavProfile = { id: 'p1', name: 'Fake', url: 'https://dav.test/dav', username: 'u', password: 'p', baseFolder: 'Notes' };
/** The storage the notes code works on (the WebDAV adapter for the fake server's profile). */
export const STORAGE = davStorage(PROFILE);

export class MemoryDav {
  entries = new Map<string, Entry>([['/dav', { dir: true, text: '', modified: 0 }]]);
  clock = Date.UTC(2026, 0, 1);
  calls = 0;
  /** Biggest binary upload seen, in bytes. */
  maxBody = 0;

  constructor() {
    (globalThis as { fetch: unknown }).fetch = (input: string | URL, init: RequestInit = {}) => this.handle(String(input), init);
  }

  private tick() {
    return (this.clock += 1000);
  }
  private path(u: string) {
    return decodeURIComponent(new URL(u).pathname).replace(/\/+$/, '');
  }
  private parent(p: string) {
    return p.slice(0, p.lastIndexOf('/'));
  }
  private res(status: number, body = '', headers: Record<string, string> = {}) {
    return new Response(body || null, { status, headers });
  }
  /** Paths (files and folders) below `p`, for tests that want to inspect the tree. */
  list(prefix = '/dav/Notes') {
    return [...this.entries.keys()].filter((k) => k === prefix || k.startsWith(prefix + '/')).sort();
  }
  exists(p: string) {
    return this.entries.has(p);
  }
  bytesOf(p: string) {
    return this.entries.get(p)?.bytes ?? null;
  }
  read(p: string) {
    return this.entries.get(p)?.text ?? null;
  }

  async handle(url: string, init: RequestInit): Promise<Response> {
    this.calls++;
    const method = (init.method ?? 'GET').toUpperCase();
    const p = this.path(url);
    const e = this.entries.get(p);
    const headers = (init.headers ?? {}) as Record<string, string>;
    switch (method) {
      case 'PROPFIND': {
        // hrefs are percent-encoded per segment, as WebDAV requires (a '#' or '?' in a name must not read as URL syntax)
        if (!e || !e.dir) return this.res(404);
        const row = (path: string, x: Entry) =>
          `<d:response><d:href>${path.split('/').map(encodeURIComponent).join('/')}${x.dir ? '/' : ''}</d:href><d:propstat><d:prop><d:resourcetype>${x.dir ? '<d:collection/>' : ''}</d:resourcetype><d:getlastmodified>${new Date(x.modified).toUTCString()}</d:getlastmodified>${x.dir ? '' : `<d:getcontentlength>${x.bytes?.length ?? new TextEncoder().encode(x.text).length}</d:getcontentlength>`}</d:prop></d:propstat></d:response>`;
        let xml = '<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">' + row(p, e);
        for (const [k, v] of this.entries) if (k.startsWith(p + '/') && !k.slice(p.length + 1).includes('/')) xml += row(k, v);
        return this.res(207, xml + '</d:multistatus>', { 'Content-Type': 'application/xml' });
      }
      case 'MKCOL': {
        if (e) return this.res(405);
        if (!this.entries.get(this.parent(p))?.dir) return this.res(409);
        this.entries.set(p, { dir: true, text: '', modified: this.tick() });
        return this.res(201);
      }
      case 'GET': {
        if (!e || e.dir) return this.res(404);
        if (e.bytes) {
          const m = /^bytes=(\d*)-(\d*)$/.exec(headers.Range ?? '');
          if (!m) return new Response(e.bytes, { status: 200 });
          const total = e.bytes.length;
          const start = m[1] ? Number(m[1]) : Math.max(0, total - Number(m[2]));
          const end = m[1] && m[2] ? Math.min(total - 1, Number(m[2])) : total - 1;
          if (start > end) return this.res(416);
          return new Response(e.bytes.slice(start, end + 1), { status: 206, headers: { 'Content-Range': `bytes ${start}-${end}/${total}` } });
        }
        return this.res(200, e.text || ' ');
      }
      case 'PUT': {
        if (!this.entries.get(this.parent(p))?.dir) return this.res(409);
        const had = !!e;
        const b = init.body as unknown;
        if (b instanceof ArrayBuffer || b instanceof ReadableStream) {
          const bytes = new Uint8Array(b instanceof ArrayBuffer ? b : await new Response(b).arrayBuffer());
          this.maxBody = Math.max(this.maxBody, bytes.length);
          this.entries.set(p, { dir: false, text: '', bytes, modified: this.tick() });
        } else this.entries.set(p, { dir: false, text: String(init.body ?? ''), modified: this.tick() });
        return this.res(had ? 204 : 201);
      }
      case 'DELETE': {
        if (!e) return this.res(404);
        for (const k of [...this.entries.keys()]) if (k === p || k.startsWith(p + '/')) this.entries.delete(k);
        return this.res(204);
      }
      case 'MOVE': {
        if (!e) return this.res(404);
        const to = this.path(headers.Destination);
        if (this.entries.has(to)) return this.res(412);
        if (!this.entries.get(this.parent(to))?.dir) return this.res(409);
        const moved: [string, Entry][] = [];
        for (const [k, v] of this.entries) if (k === p || k.startsWith(p + '/')) moved.push([k, v]);
        for (const [k] of moved) this.entries.delete(k);
        for (const [k, v] of moved) this.entries.set(to + k.slice(p.length), { ...v, modified: k === p ? this.tick() : v.modified });
        return this.res(201);
      }
      default:
        return this.res(405);
    }
  }
}
