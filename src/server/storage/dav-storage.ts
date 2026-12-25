import { HttpError } from '../env';
import { b64 } from '../crypto';
import { davUrl, testConnection, type DavProfile } from '../webdav';
import type { ByteRange, Storage, StorageEntry, StorageRead } from './types';

/**
 * The WebDAV adapter: everything that speaks WebDAV (requests, listings, status codes) is here and nowhere else.
 * Every URL is built through davUrl(), so nothing can leave WebDAV Url + Notes Base Folder.
 */

const te = new TextEncoder();
const conflict = (m: string, extra: Record<string, unknown> = {}) => new HttpError(409, m, extra);

async function dav(
  p: DavProfile,
  method: string,
  segs: string[],
  o: { dir?: boolean; headers?: Record<string, string>; body?: string | ArrayBuffer | ReadableStream; timeoutMs?: number } = {},
): Promise<Response> {
  const url = davUrl(p, segs.join('/'), o.dir ?? false);
  const started = Date.now();
  let status = 0;
  let why: string | undefined;
  try {
    const res = await fetch(url.toString(), {
      method,
      headers: { Authorization: 'Basic ' + b64(te.encode(`${p.username}:${p.password}`)), ...o.headers },
      body: o.body,
      redirect: 'manual', // never follow redirects
      signal: AbortSignal.timeout(o.timeoutMs ?? 20000),
    });
    status = res.status;
    return res;
  } catch (e) {
    // Name the request that failed, so "did not respond" can be traced to one step (for example PUT .cloudnotes.json).
    const step = `${method} ${segs.join('/') || '/'}`;
    const timedOut = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
    why = timedOut ? 'timeout' : e instanceof Error ? e.message.slice(0, 80) : 'failed';
    if (timedOut) throw new HttpError(504, `Cloud storage did not respond in time (${step}).`, { step });
    const detail = e instanceof Error && e.message ? `: ${e.message.slice(0, 120)}` : '';
    throw new HttpError(504, `Cloud storage connection failed (${step}${detail}).`, { step });
  } finally {
    p.timer?.(Date.now() - started, { m: method, p: segs.join('/') || '(notes folder)', s: status, ...(why ? { e: why } : {}) });
  }
}

async function drain(r: Response) {
  try {
    await r.body?.cancel();
  } catch {
    /* ignore */
  }
}

function davError(status: number, what: string): HttpError {
  if (status === 401 || status === 403) return new HttpError(502, `Cloud storage refused to ${what} (permission denied).`);
  if (status === 404) return new HttpError(404, `Not found while trying to ${what}.`);
  if (status === 405 || status === 409 || status === 412) return conflict(`Cloud storage could not ${what} (conflict ${status}).`);
  if (status === 507) return new HttpError(507, 'Cloud storage is full.');
  return new HttpError(502, `Cloud storage answered ${status} while trying to ${what}.`);
}

const decodeXml = (s: string) =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const safeDecode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};
const trimSlash = (s: string) => s.replace(/\/+$/, '');
/** Decodes a URL path one segment at a time, so one stray `%` in a name cannot leave the whole path undecoded. */
const decodePath = (s: string) => s.split('/').map(safeDecode).join('/');

/**
 * The path of a listing entry. WebDAV servers should percent-encode names in hrefs, but some write a `#` or `?`
 * as is; read as URL syntax, "Note #2.note" would be cut to "Note ". So the path is taken from the href as text
 * (only the scheme and host are dropped) instead of being parsed as a URL.
 */
function hrefPath(rawHref: string, requested: URL): string {
  let p: string;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(rawHref)) p = rawHref.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, '') || '/';
  else if (rawHref.startsWith('/')) p = rawHref;
  else p = new URL(rawHref.replace(/[#?]/g, (c) => (c === '#' ? '%23' : '%3F')), requested).pathname; // relative href (rare)
  return trimSlash(decodePath(p));
}

const PROPFIND_BODY =
  '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getlastmodified/><d:getcontentlength/></d:prop></d:propfind>';

function parseMultiStatus(xml: string, requested: URL): StorageEntry[] {
  const entries: { path: string; isDir: boolean; modified: string | null; size?: number }[] = [];
  const blocks = xml.match(/<(?:[\w-]+:)?response[\s>][\s\S]*?<\/(?:[\w-]+:)?response>/gi) ?? [];
  for (const b of blocks) {
    const href = b.match(/<(?:[\w-]+:)?href[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?href>/i)?.[1];
    if (!href) continue;
    const rawHref = decodeXml(href.trim());
    let path: string;
    try {
      path = hrefPath(rawHref, requested);
    } catch {
      continue;
    }
    // A collection is marked by <collection/> in resourcetype. Servers may add attributes to that tag
    // (e.g. <D:collection xmlns:D="DAV:"/>), so allow them, and also honour the WebDAV convention
    // that collection hrefs end with a slash.
    const isDir = /<(?:[\w-]+:)?collection\b[^>]*>/i.test(b) || rawHref.endsWith('/');
    const lm = b.match(/<(?:[\w-]+:)?getlastmodified[^>]*>([\s\S]*?)</i)?.[1]?.trim();
    const d = lm ? new Date(decodeXml(lm)) : null;
    const len = b.match(/<(?:[\w-]+:)?getcontentlength[^>]*>\s*(\d+)\s*</i)?.[1];
    entries.push({ path, isDir, modified: d && !Number.isNaN(d.getTime()) ? d.toISOString() : null, ...(len !== undefined && !isDir ? { size: Number(len) } : {}) });
  }
  if (entries.length === 0) return [];

  // Some servers report paths under a different prefix than the URL we requested (for example a
  // "/content" mount). Use the requested path when the server echoes it; otherwise treat the
  // shallowest entry, which is always the collection itself, as the parent.
  const wanted = trimSlash(decodePath(requested.pathname));
  const selfPath = entries.some((e) => e.path === wanted)
    ? wanted
    : entries.reduce((a, b) => (b.path.length < a.path.length ? b : a)).path;

  const out: StorageEntry[] = [];
  for (const e of entries) {
    if (!e.path.startsWith(selfPath + '/')) continue;
    const name = e.path.slice(selfPath.length + 1);
    if (!name || name.includes('/')) continue;
    out.push({ name, isDir: e.isDir, modified: e.modified, ...(e.size !== undefined ? { size: e.size } : {}) });
  }
  return out;
}

const ensured = new Set<string>();

export class DavStorage implements Storage {
  constructor(private readonly p: DavProfile) {}

  /** Creates WebDAV Url + Notes Base Folder if needed (cached per isolate). */
  async ensureReady(force = false): Promise<void> {
    const p = this.p;
    if (force) ensured.clear();
    const key = `${p.id}|${p.url}|${p.baseFolder}|${p.username}`;
    if (ensured.has(key)) return;
    const r = await testConnection(p);
    if (!r.ok) throw new HttpError(502, r.message);
    ensured.add(key);
  }

  /** Direct children of a folder, or null when the folder does not exist. */
  async list(segs: string[]): Promise<StorageEntry[] | null> {
    const p = this.p;
    const res = await dav(p, 'PROPFIND', segs, {
      dir: true,
      headers: { Depth: '1', 'Content-Type': 'application/xml' },
      body: PROPFIND_BODY,
    });
    if (res.status === 404) {
      await drain(res);
      return null;
    }
    if (res.status !== 207 && res.status !== 200) {
      await drain(res);
      throw davError(res.status, 'list a folder');
    }
    const self = davUrl(p, segs.join('/'), true);
    return parseMultiStatus(await res.text(), self);
  }

  async readText(segs: string[], rangeBytes?: number): Promise<string | null> {
    const res = await dav(this.p, 'GET', segs, rangeBytes ? { headers: { Range: `bytes=0-${rangeBytes - 1}` } } : {});
    if (res.status === 404) {
      await drain(res);
      return null;
    }
    if (res.status === 416) {
      await drain(res);
      return '';
    }
    if (res.status !== 200 && res.status !== 206) {
      await drain(res);
      throw davError(res.status, 'read a file');
    }
    return res.text();
  }

  async writeText(segs: string[], text: string): Promise<void> {
    const res = await dav(this.p, 'PUT', segs, { headers: { 'Content-Type': 'text/markdown; charset=utf-8' }, body: text });
    await drain(res);
    if (res.status === 200 || res.status === 201 || res.status === 204) return;
    throw davError(res.status, 'save a file');
  }

  async readFile(segs: string[], range?: ByteRange, timeoutMs = 5 * 60_000): Promise<StorageRead> {
    const headers: Record<string, string> = range ? { Range: `bytes=${range.from ?? ''}-${range.to ?? ''}` } : {};
    const res = await dav(this.p, 'GET', segs, { headers, timeoutMs });
    if (res.status === 404) {
      await drain(res);
      return { status: 'notFound' };
    }
    if (res.status === 416) {
      await drain(res);
      return { status: 'badRange' };
    }
    if (res.status !== 200 && res.status !== 206) {
      await drain(res);
      return { status: 'error', error: davError(res.status, 'read the file') };
    }
    return { status: 'ok', partial: res.status === 206, body: res.body, length: res.headers.get('Content-Length'), contentRange: res.headers.get('Content-Range') };
  }

  async writeFile(segs: string[], body: ArrayBuffer | ReadableStream, contentType: string, timeoutMs = 10 * 60_000): Promise<void> {
    const res = await dav(this.p, 'PUT', segs, { headers: { 'Content-Type': contentType }, body, timeoutMs });
    await drain(res);
    if (res.status === 200 || res.status === 201 || res.status === 204) return;
    throw davError(res.status, 'save the file');
  }

  async makeDir(segs: string[]): Promise<void> {
    const res = await dav(this.p, 'MKCOL', segs, { dir: true });
    await drain(res);
    if (res.status === 201 || res.status === 200) return;
    if (res.status === 405) throw conflict('That name is already taken.');
    if (res.status === 409) throw new HttpError(404, 'The parent folder no longer exists. Refresh the folder tree.');
    throw davError(res.status, 'create a folder');
  }

  async ensureDir(segs: string[], what: string): Promise<void> {
    // "already there" (405) is fine
    const mk = await dav(this.p, 'MKCOL', segs, { dir: true });
    await drain(mk);
    if (![201, 200, 405].includes(mk.status)) throw davError(mk.status, what);
  }

  async remove(segs: string[], dir: boolean): Promise<void> {
    const res = await dav(this.p, 'DELETE', segs, { dir });
    await drain(res);
    if (res.status === 200 || res.status === 204 || res.status === 404) return;
    throw davError(res.status, 'delete an item');
  }

  async move(from: string[], to: string[], dir: boolean): Promise<void> {
    const p = this.p;
    const destination = davUrl(p, to.join('/'), dir).toString();
    const res = await dav(p, 'MOVE', from, { dir, headers: { Destination: destination, Overwrite: 'F' } });
    await drain(res);
    if (res.status === 200 || res.status === 201 || res.status === 204) return;
    if (res.status === 412) throw conflict('Something with that name already exists at the destination.');
    throw davError(res.status, 'move an item');
  }
}

/** The storage for a saved WebDAV profile. */
export const davStorage = (p: DavProfile): Storage => new DavStorage(p);
