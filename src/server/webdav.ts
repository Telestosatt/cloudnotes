import { Env, HttpError } from './env';
import { b64, decryptJson, encryptJson } from './crypto';
import { cleanSegments } from './storage/path';

export interface DavProfile {
  id: string;
  name: string;
  url: string;
  username: string;
  password: string;
  baseFolder: string;
  /** Optional name shown for the top folder in the app. Display only: never part of a path, a cache key or an index key. */
  rootLabel?: string;
  /** Not stored: set for one request, it is told how long each call to the storage took (see timing.ts). */
  timer?: (ms: number, info?: { m: string; p: string; s: number; e?: string }) => void;
}
export interface DavStore {
  activeId: string | null;
  profiles: DavProfile[];
}
export const publicProfile = (p: DavProfile) => ({
  id: p.id,
  name: p.name,
  url: p.url,
  username: p.username,
  baseFolder: p.baseFolder,
  rootLabel: p.rootLabel ?? '',
  hasPassword: p.password.length > 0,
});

const KEY = 'webdav_profiles';
const bad = (m: string) => new HttpError(400, m);
const te = new TextEncoder();

export async function loadStore(env: Env): Promise<DavStore> {
  const raw = await env.CLOUDNOTES_KV.get(KEY);
  if (!raw) return { activeId: null, profiles: [] };
  try {
    return await decryptJson<DavStore>(env.SESSION_SECRET, raw);
  } catch {
    throw new HttpError(
      500,
      'Stored WebDAV profiles could not be decrypted (was SESSION_SECRET changed?). Delete the "webdav_profiles" KV key and add the profiles again.',
    );
  }
}
export async function saveStore(env: Env, store: DavStore): Promise<void> {
  await env.CLOUDNOTES_KV.put(KEY, await encryptJson(env.SESSION_SECRET, store));
}

// ---------- Validation / SSRF + path-traversal guards ----------
function isBlockedHost(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  if (h.includes(':')) return true; // IPv6 literals
  if (h === 'localhost' || /\.(localhost|local|internal|lan|home\.arpa|corp)$/.test(h)) return true;
  const m = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    return (
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }
  return !h.includes('.'); // single-label names
}

export function normalizeBaseUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw bad('WebDAV Url must be a full URL, e.g. https://app.koofr.net/dav/Koofr');
  }
  if (u.protocol !== 'https:') throw bad('WebDAV Url must use https.');
  if (u.username || u.password) throw bad('Do not put credentials in the URL; use the Username and Password fields.');
  if (u.search || u.hash) throw bad('WebDAV Url must not contain a query string or fragment.');
  if (isBlockedHost(u.hostname)) throw bad('That WebDAV host is not allowed.');
  return u;
}

function build(base: URL, segs: string[], collection = false): URL {
  const prefix = base.pathname.replace(/\/+$/, '');
  return new URL(base.origin + prefix + segs.map((s) => '/' + encodeURIComponent(s)).join('') + (collection ? '/' : ''));
}

/** The only way later milestones should build a WebDAV URL: always confined to WebDAV Url + Notes Base Folder. */
export function davUrl(p: Pick<DavProfile, 'url' | 'baseFolder'>, rel = '', collection = false): URL {
  const base = normalizeBaseUrl(p.url);
  const folder = cleanSegments(p.baseFolder, 'Notes Base Folder');
  const relSegs = cleanSegments(rel, 'Path');
  const rootPath = build(base, folder).pathname.replace(/\/+$/, '');
  const target = build(base, [...folder, ...relSegs], collection);
  const ok =
    target.origin === base.origin &&
    (target.pathname === rootPath || target.pathname === rootPath + '/' || target.pathname.startsWith(rootPath + '/'));
  if (!ok) throw bad('Path escapes the Notes Base Folder.');
  return target;
}

export const ROOT_LABEL_MAX = 40;
/** The top-folder display name: one line, no slashes or control characters, at most 40 characters. */
export function cleanRootLabel(v: string): string {
  const one = v.replace(/[\u0000-\u001f\u007f\u2028\u2029/\\]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (one.length > ROOT_LABEL_MAX) throw bad(`Display name of the top folder can be up to ${ROOT_LABEL_MAX} characters.`);
  return one;
}

/** Merge request body over an existing profile (blank password keeps the stored one) and validate. */
export function resolveProfileInput(body: Record<string, unknown>, existing?: DavProfile): Omit<DavProfile, 'id'> {
  const s = (v: unknown, fb: string) => (typeof v === 'string' ? v : fb);
  const name = s(body.name, existing?.name ?? '').trim();
  const username = s(body.username, existing?.username ?? '').trim();
  const typedPw = s(body.password, '');
  const password = typedPw !== '' ? typedPw : (existing?.password ?? '');
  const folderRaw = s(body.baseFolder, existing?.baseFolder ?? '/CloudNotes').trim() || '/';
  const base = normalizeBaseUrl(s(body.url, existing?.url ?? ''));
  const rootLabel = cleanRootLabel(s(body.rootLabel, existing?.rootLabel ?? ''));

  if (!name || name.length > 60) throw bad('Cloud Storage Name is required (max 60 characters).');
  if (!username || username.length > 256 || username.includes(':')) throw bad('Username is required and cannot contain ":".');
  if (!password || password.length > 512) throw bad('Password is required.');
  if (!folderRaw.startsWith('/')) throw bad('Notes Base Folder must start with "/".');
  const folder = cleanSegments(folderRaw, 'Notes Base Folder');

  return {
    name,
    url: base.origin + base.pathname.replace(/\/+$/, ''),
    username,
    password,
    baseFolder: '/' + folder.join('/'),
    ...(rootLabel ? { rootLabel } : {}),
  };
}

/** The request's path for the Logs tab (never the host, user name or password). */
function safePath(url: URL): string {
  try {
    return decodeURIComponent(url.pathname);
  } catch {
    return url.pathname;
  }
}

// ---------- WebDAV requests ----------
async function davFetch(p: Pick<DavProfile, 'username' | 'password' | 'timer'>, method: string, url: URL, headers: Record<string, string> = {}, body?: string) {
  const started = Date.now();
  let s = 0;
  let e: string | undefined;
  try {
    const res = await fetch(url.toString(), {
      method,
      headers: { Authorization: 'Basic ' + b64(te.encode(`${p.username}:${p.password}`)), ...headers },
      body,
      redirect: 'manual', // never follow redirects (SSRF / credential leakage)
      signal: AbortSignal.timeout(15000),
    });
    s = res.status;
    return res;
  } catch (err) {
    e = err instanceof Error ? (err.name === 'TimeoutError' ? 'timeout' : err.message.slice(0, 80)) : 'failed';
    throw err;
  } finally {
    p.timer?.(Date.now() - started, { m: method, p: safePath(url), s, ...(e ? { e } : {}) });
  }
}
const PROPFIND_BODY =
  '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>';
async function propfind(p: DavProfile, url: URL) {
  const r = await davFetch(p, 'PROPFIND', url, { Depth: '0', 'Content-Type': 'application/xml' }, PROPFIND_BODY);
  await r.body?.cancel();
  return r.status;
}
const isOk = (status: number) => status === 207 || status === 200;

export interface TestResult {
  ok: boolean;
  message: string;
  created?: boolean;
}

/** PROPFIND Depth:0 on the Notes Base Folder (one request when it exists); otherwise checks the URL and each folder level, creating missing folders with MKCOL. */
export async function testConnection(p: DavProfile): Promise<TestResult> {
  const fail = (message: string): TestResult => ({ ok: false, message });
  try {
    const base = normalizeBaseUrl(p.url);
    const folder = cleanSegments(p.baseFolder, 'Notes Base Folder');

    // Fast path: when the base folder can be read, every folder above it exists and the sign-in works, so one request is enough.
    // Anything else (missing folder, rejected sign-in, wrong URL...) goes through the step-by-step check below for its exact message.
    if (folder.length > 0 && isOk(await propfind(p, build(base, folder, true)))) {
      return { ok: true, created: false, message: `Connected. ${p.baseFolder} is ready.` };
    }

    const rootStatus = await propfind(p, build(base, [], true));
    if (rootStatus === 401 || rootStatus === 403) return fail('Sign-in was rejected. Check the username and password.');
    if (rootStatus === 404) return fail('WebDAV Url was not found (404). Check the URL.');
    if (rootStatus >= 300 && rootStatus < 400) return fail('The server redirected the request. Use the final WebDAV Url.');
    if (!isOk(rootStatus)) return fail(`The server answered ${rootStatus} to PROPFIND. Is this a WebDAV endpoint?`);

    let created = false;
    for (let i = 1; i <= folder.length; i++) {
      const u = build(base, folder.slice(0, i), true);
      const st = await propfind(p, u);
      if (st === 404) {
        const mk = await davFetch(p, 'MKCOL', u);
        await mk.body?.cancel();
        if (mk.status !== 201 && mk.status !== 200) {
          return fail(`Could not create folder "/${folder.slice(0, i).join('/')}" (MKCOL answered ${mk.status}).`);
        }
        created = true;
      } else if (!isOk(st)) {
        return fail(`Folder "/${folder.slice(0, i).join('/')}" answered ${st}.`);
      }
    }
    if (created) {
      const st = await propfind(p, davUrl(p, '', true));
      if (!isOk(st)) return fail(`Created the folder but it could not be read back (${st}).`);
    }
    return { ok: true, created, message: created ? `Connected. Created ${p.baseFolder}.` : `Connected. ${p.baseFolder} is ready.` };
  } catch (e) {
    if (e instanceof HttpError) return fail(e.message);
    const timeout = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
    return fail(timeout ? 'The server did not respond within 15 seconds.' : 'Could not reach the server.');
  }
}
